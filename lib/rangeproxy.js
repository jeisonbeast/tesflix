// YouTube's video servers refuse a request for a big piece of a file (403):
// they only hand out about a megabyte per request. ffmpeg asks for the whole
// file in one go, so it gets refused. This relay sits between them: ffmpeg
// reads from http://127.0.0.1:<port>/_relay/<token> as one ordinary file
// (seeking with Range works as usual) and the relay fetches YouTube in small
// pieces, one after the other, and streams them on.
//
// Only reachable from this machine, and only with an unguessable token.
import crypto from 'node:crypto';

export const CHUNK = 1024 * 1024;
const TTL = 6 * 3600 * 1000;
const entries = new Map(); // token -> {url, headers, size, at}
let port = 0;

export function setPort(p) { port = p; }

// headers: 'Name: value\r\n…' as ffmpeg takes them.
export function register(url, headers = '') {
  const now = Date.now();
  for (const [k, v] of entries) if (now - v.at > TTL) entries.delete(k);
  const token = crypto.randomBytes(18).toString('base64url');
  const h = {};
  for (const line of String(headers).split('\r\n')) {
    const i = line.indexOf(':');
    if (i > 0) h[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  const clen = Number(new URL(url).searchParams.get('clen')) || 0;
  entries.set(token, { url, headers: h, size: clen, at: now });
  return `http://127.0.0.1:${port}/_relay/${token}`;
}

// A short text made here (a playlist cut to start partway in), read by ffmpeg the same way.
export function registerText(text, type = 'application/vnd.apple.mpegurl') {
  const now = Date.now();
  for (const [k, v] of entries) if (now - v.at > TTL) entries.delete(k);
  const token = crypto.randomBytes(18).toString('base64url');
  entries.set(token, { text: String(text), type, at: now });
  return `http://127.0.0.1:${port}/_relay/${token}`;
}

const isLoopback = (a) => a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';

async function fetchPiece(e, from, to, signal) {
  let last;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await fetch(e.url, { headers: { ...e.headers, Range: `bytes=${from}-${to}` }, signal });
      if (r.status === 206 || r.status === 200) return r;
      last = new Error(`upstream ${r.status}`);
      await r.body?.cancel().catch(() => {});
      if (r.status === 403 || r.status === 404 || r.status === 410) break;
    } catch (err) { if (signal.aborted) throw err; last = err; }
    await new Promise(res => setTimeout(res, 300 * (attempt + 1)));
  }
  throw last;
}

// The start of a file likely to be played next (X's next videos, lib/xfiles.js), fetched ahead and kept a few minutes, so its
// first pictures wait on nothing. In memory: at most HEADS of them, each HEAD_BYTES long.
const HEADS = 6, HEAD_BYTES = 3 * CHUNK, HEAD_TTL = 5 * 60e3;
const heads = new Map(); // url -> {at, size, buf, wait}
const headOf = (url) => { const h = heads.get(url); if (h && Date.now() - h.at > HEAD_TTL) { heads.delete(url); return null; } return h || null; };
/** Fetch the start of `url` now, unless it is held or on its way. Settles when it has it, or couldn't. */
export function ahead(url) {
  const had = headOf(url);
  if (had) { had.at = Date.now(); return had.wait; }
  const h = { at: Date.now(), size: 0, buf: null, wait: null };
  heads.set(url, h);
  while (heads.size > HEADS) heads.delete(heads.keys().next().value);
  h.wait = (async () => {
    try {
      const r = await fetchPiece({ url, headers: {} }, 0, HEAD_BYTES - 1, AbortSignal.timeout(20e3));
      const total = /\/(\d+)$/.exec(r.headers.get('content-range') || '');
      if (r.status !== 206 || !total) { await r.body?.cancel().catch(() => {}); throw new Error('no ranges'); } // (a whole file isn't taken into memory)
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length !== Math.min(HEAD_BYTES, Number(total[1]))) throw new Error('cut short');
      h.size = Number(total[1]); h.buf = buf;
    } catch { if (heads.get(url) === h) heads.delete(url); } // (played as any other then)
  })();
  return h.wait;
}

export async function handle(req, res) {
  if (!isLoopback(req.socket.remoteAddress)) return res.status(404).end();
  const e = entries.get(req.params.token);
  if (!e) return res.status(404).end();
  e.at = Date.now();
  if (e.text !== undefined) return res.type(e.type).send(e.text);
  const abort = new AbortController();
  req.on('close', () => abort.abort());
  try {
    // Learn the size from the first piece if the URL didn't say.
    const m = /bytes=(\d*)-(\d*)/.exec(req.get('range') || '');
    let from = m && m[1] ? Number(m[1]) : 0;
    let first = null;
    const head = headOf(e.url);
    if (head && from < HEAD_BYTES) await Promise.race([head.wait, new Promise(ok => req.once('close', ok))]); // (on its way: waited for, not asked twice)
    if (abort.signal.aborted) return;
    const held = head && head.buf && from < head.buf.length ? head.buf : null;
    if (held) e.size = head.size;
    if (!e.size) {
      first = await fetchPiece(e, from, from + CHUNK - 1, abort.signal);
      const total = /\/(\d+)$/.exec(first.headers.get('content-range') || '');
      e.size = total ? Number(total[1]) : Number(first.headers.get('content-length')) || 0;
    }
    const end = Math.min(m && m[2] ? Number(m[2]) : e.size - 1, e.size - 1);
    if (from > end) { res.status(416).set('Content-Range', `bytes */${e.size}`).end(); return; }
    // The first piece before answering: a link YouTube no longer takes (403, 404, 410) is said to ffmpeg as that, so the
    // stream route can tell a refused link (looked up again) from anything else.
    if (!first && !held) first = await fetchPiece(e, from, Math.min(from + CHUNK - 1, end), abort.signal);
    res.status(206).set({
      'Content-Type': 'application/octet-stream',
      'Accept-Ranges': 'bytes',
      'Content-Range': `bytes ${from}-${end}/${e.size}`,
      'Content-Length': String(end - from + 1),
    });
    if (held) {
      const piece = held.subarray(from, end + 1);
      from += piece.length;
      if (!res.write(piece)) await new Promise(ok => { res.once('drain', ok); res.once('close', ok); });
    }
    while (from <= end && !abort.signal.aborted) {
      const to = Math.min(from + CHUNK - 1, end);
      const r = first || await fetchPiece(e, from, to, abort.signal);
      first = null;
      for await (const buf of r.body) {
        if (abort.signal.aborted) break;
        const piece = buf.length > to - from + 1 ? buf.subarray(0, to - from + 1) : buf;
        if (!res.write(piece)) await new Promise(ok => res.once('drain', ok));
        from += piece.length;
        if (from > to) break;
      }
      if (from <= to) throw new Error('upstream ended early');
    }
    res.end();
  } catch (err) {
    if (abort.signal.aborted) return;
    console.error('relay:', err.message);
    const up = Number((/^upstream (\d{3})$/.exec(err.message) || [])[1]);
    if (!res.headersSent) res.status([403, 404, 410].includes(up) ? up : 502).end(); else res.destroy();
  }
}
