// cictnardc.net Worker. Static assets are served directly; only /r/* reaches this script.
//
// /r/<token>            private feedback form for a client (checklist page)
// /r/<token>/data       GET: the form and the saved answers
// /r/<token>/answers    POST: merge changed answers  { set: { id: value, ... } }
// /r/<token>/file       GET: optional file shared with the client (stored in parts, see below)
//
// Forms and answers live in the RETOURS KV namespace under the SHA-256 of the token,
// so the token itself is never stored. Nothing about a client is in this repository:
// a form is uploaded with `wrangler kv key put "form:<hash>" --path form.json`.
// A file is split into parts of at most 25 MiB (the KV value limit): "file:<hash>" holds
// { name, type, size, parts } and "file:<hash>:0" … ":<parts-1>" hold the bytes.
import PAGE from './retours.html';

const TOKEN = /^[A-Za-z0-9_-]{32,64}$/;
const MAX_VALUE = 2000;        // characters per answer
const MAX_ANSWERS = 64 * 1024; // bytes for all answers of one form

const PRIVATE = {
  'Cache-Control': 'no-store',
  'X-Robots-Tag': 'noindex, nofollow',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const m = url.pathname.match(/^\/r\/([^/]+)(\/data|\/answers|\/file)?\/?$/);
    if (!m) return env.ASSETS.fetch(request);
    const [, token, action = ''] = m;
    if (!TOKEN.test(token) || !env.RETOURS) return notFound();

    const key = await sha256(token);
    const form = await env.RETOURS.get(`form:${key}`);
    if (!form) return notFound();

    if (action === '' && request.method === 'GET') {
      return new Response(PAGE, { headers: { ...PRIVATE, 'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; script-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'" } });
    }
    if (action === '/data' && request.method === 'GET') {
      const saved = (await env.RETOURS.get(`answers:${key}`, 'json')) || { answers: {}, updatedAt: null };
      const file = await env.RETOURS.get(`file:${key}`, 'json');
      return json({ form: JSON.parse(form), ...saved, file: file ? { name: file.name, size: file.size } : null });
    }
    if (action === '/file' && (request.method === 'GET' || request.method === 'HEAD')) {
      const file = await env.RETOURS.get(`file:${key}`, 'json');
      if (!file || !(file.parts > 0)) return notFound();
      const headers = { ...PRIVATE, 'Content-Type': file.type || 'application/octet-stream', 'Content-Length': String(file.size),
        'Content-Disposition': `attachment; filename="${String(file.name).replace(/[^\w.() -]/g, '_')}"` };
      if (request.method === 'HEAD') return new Response(null, { headers });
      const { readable, writable } = new FixedLengthStream(file.size);
      (async () => {
        try {
          for (let i = 0; i < file.parts; i++) {
            const part = await env.RETOURS.get(`file:${key}:${i}`, 'stream');
            if (!part) throw new Error('missing part ' + i);
            await part.pipeTo(writable, { preventClose: true });
          }
          await writable.close();
        } catch (e) { await writable.abort(e); }
      })();
      return new Response(readable, { headers });
    }
    if (action === '/answers' && request.method === 'POST') {
      if (request.headers.get('Content-Type')?.split(';')[0] !== 'application/json') return json({ error: 'type' }, 415);
      let body;
      try { body = await request.json(); } catch { return json({ error: 'json' }, 400); }
      const set = body && typeof body.set === 'object' && !Array.isArray(body.set) ? body.set : null;
      if (!set) return json({ error: 'set' }, 400);
      const saved = (await env.RETOURS.get(`answers:${key}`, 'json')) || { answers: {} };
      for (const [id, value] of Object.entries(set)) {
        if (!/^[a-z0-9_.-]{1,64}$/i.test(id)) return json({ error: 'id' }, 400);
        if (value === null || value === '') delete saved.answers[id];
        else if (typeof value === 'string' && value.length <= MAX_VALUE) saved.answers[id] = value;
        else return json({ error: 'value' }, 400);
      }
      saved.updatedAt = new Date().toISOString();
      const out = JSON.stringify(saved);
      if (out.length > MAX_ANSWERS) return json({ error: 'size' }, 413);
      await env.RETOURS.put(`answers:${key}`, out);
      return json(saved);
    }
    return new Response('Method not allowed', { status: 405, headers: PRIVATE });
  },
};

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { ...PRIVATE, 'Content-Type': 'application/json; charset=utf-8' } });
const notFound = () => new Response('Not found', { status: 404, headers: { ...PRIVATE, 'Content-Type': 'text/plain' } });

async function sha256(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}
