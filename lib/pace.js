// How a service recorded as it plays (Netflix, Disney+, …: an answer with X-Realtime) got out of the server, for the admin
// page's Sessions. When such a video stalls there are two places to look: the recording stopped giving pictures and sound,
// or it gave them and the connection didn't take them. Only counts are kept, in memory, until the session is reported.
const GAP_MS = 1000;   // (a recording gives a piece about five times a second)
const KEEP = 200, KEEP_MS = 24 * 3600e3;
const PART_MS = 30e3;   // (the pictures are added up half a minute at a time: a bad stretch shows beside the average)
let list = [];         // {key, at, gaps, gapMax, waited, waitMax, stuck, parts, size}, a stream each, the oldest first
const byRes = new WeakMap(); // (an answer → its stream)

/** Count `res` (an Express answer) as it is written, for `key` (the person and the screen). */
export function watch(res, key, now = Date.now) {
  let s = null, last = 0;
  const write = res.write;
  const free = () => { if (!s || !s.stuck) return; const ms = now() - s.stuck; s.stuck = 0; s.waited += ms; s.waitMax = Math.max(s.waitMax, ms); last = now(); };
  res.write = function (...a) {
    if (!s && String(res.getHeader('X-Realtime') || '') === '1') {
      s = { key, at: now(), gaps: 0, gapMax: 0, waited: 0, waitMax: 0, stuck: 0, parts: [], size: '', took: 0, endAt: 0, by: '' };
      byRes.set(res, s);
      list = list.filter(x => now() - x.at < KEEP_MS).slice(-(KEEP - 1)).concat(s);
      res.on('drain', free);
      // (How it ended: by the server, or by the vehicle letting go; and how long the connection had taken nothing by then.)
      res.on('close', () => { s.took = s.stuck ? now() - s.stuck : 0; free(); s.endAt = now(); s.by = res.writableEnded ? 'server' : 'vehicle'; });
    }
    const ok = write.apply(this, a);
    if (!s) return ok;
    const t = now(), gap = last && !s.stuck ? t - last : 0;
    if (gap > GAP_MS) { s.gaps++; s.gapMax = Math.max(s.gapMax, gap); }
    last = t;
    if (ok === false && !s.stuck) s.stuck = t;
    return ok;
  };
}
// How many pictures the service's own player has shown, asked of its page. Reads only; players kept in shadow roots are looked at too when none outside is being heard.
export const SHOWN_JS = `(() => {
  // (The one being heard, then the biggest: a page's own moving picture behind a title is muted, and can be bigger than its player.)
  const best = (l) => l.filter(v => v.videoWidth).sort((a, b) => (a.muted - b.muted) || (b.videoWidth - a.videoWidth))[0];
  const deep = (r) => [...r.querySelectorAll('*')].flatMap(e => [...(e.tagName === 'VIDEO' ? [e] : []), ...(e.shadowRoot ? deep(e.shadowRoot) : [])]);
  let v = best([...document.querySelectorAll('video')]);
  if (!v || v.muted) v = best(deep(document));
  if (!v) return null;
  const q = v.getVideoPlaybackQuality();
  return { n: q.totalVideoFrames, d: q.droppedVideoFrames, w: v.videoWidth, h: v.videoHeight, paused: v.paused };
})()`;
/** The recording sent as `res` has made `n` pictures (its ffmpeg says so every 2 s). The service's page (`cdp`) is asked at the
 *  same moment how many it has shown, so the two can be told apart: a service sending few, or a recording losing some. */
export async function frames(res, n, cdp, now = Date.now) {
  const s = byRes.get(res), at = now();
  if (!s || s.asking) return;
  s.asking = true;
  let v = null;
  try { const r = await cdp.send('Runtime.evaluate', { expression: SHOWN_JS, returnByValue: true }); v = (r && r.result && r.result.value) || null; } catch {}
  s.asking = false;
  const was = s.look; s.look = { at, n, v };
  if (v) s.size = `${v.w}×${v.h}`;
  // (Paused at either end, or counted afresh by another recorder: not a stretch to judge.)
  if (!was || n < was.n || at <= was.at || (v && v.paused) || (was.v && was.v.paused)) return;
  let p = s.parts[s.parts.length - 1];
  if (!p || p.ms >= PART_MS) s.parts.push(p = { ms: 0, rec: 0, srcMs: 0, src: 0, lost: 0 });
  p.ms += at - was.at; p.rec += n - was.n;
  if (v && was.v && v.n >= was.v.n && v.d >= was.v.d) { p.srcMs += at - was.at; p.src += v.n - was.v.n; p.lost += v.d - was.v.d; } // (fewer than before: another video)
}
const rate = (n, ms) => (ms > 0 ? Math.round(n / ms * 1e4) / 10 : null);
/** The pictures of `streams`: a second as sent by the service (`src`) and as recorded (`rec`), those its browser dropped (`lost`), and the half minute with the fewest recorded; null when none were counted. */
function pictures(streams) {
  const parts = streams.flatMap(s => s.parts), sum = (k) => parts.reduce((n, p) => n + p[k], 0);
  if (!sum('ms')) return null;
  const low = parts.filter(p => p.ms >= PART_MS / 2).sort((a, b) => a.rec / a.ms - b.rec / b.ms)[0];
  return { size: (streams.filter(s => s.size).pop() || {}).size || '', src: rate(sum('src'), sum('srcMs')), rec: rate(sum('rec'), sum('ms')), lost: sum('lost'),
    ...(low ? { low: rate(low.rec, low.ms), lowSrc: rate(low.src, low.srcMs) } : {}) };
}
/** Every stream of `key` begun since `from`, added up; null when none was a recording. */
export function since(key, from, now = Date.now()) {
  const a = list.filter(s => s.key === key && s.at >= from);
  if (!a.length) return null;
  const out = { gaps: 0, gapMax: 0, waited: 0, waitMax: 0 };
  for (const s of a) {
    const open = s.stuck ? now - s.stuck : 0; // (still waiting)
    out.gaps += s.gaps; out.gapMax = Math.max(out.gapMax, s.gapMax); out.waited += s.waited + open; out.waitMax = Math.max(out.waitMax, s.waitMax, open);
  }
  const pics = pictures(a);
  if (pics) out.pics = pics;
  // (Each stream beside the reasons its page gives: whether the server was still sending while the vehicle got nothing.)
  if (a.length > 1) out.runs = a.slice(-12).map(s => ({ at: s.at, ms: (s.endAt || now) - s.at, by: s.by, took: s.took }));
  return out;
}
