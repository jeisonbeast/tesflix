// A video playing on a page in Browser (lib/devbrowse.js), played by TesFlix's own player instead: "Play in TesFlix" in
// Browser's bar (public/browse.js). The page's tab is watched for a video that plays, large enough to be the one being
// watched; what it plays is found (its file, the HLS list the page asked for, or the YouTube video it is), read once to see
// that it plays here, and only then is the button shown. Left in the page: a protected video (DRM, or a list with keys),
// one from a home network, and any whose file or list can't be found or read.
//
// Everything is fetched through lib/guardrelay.js, whoever browses: a page names the addresses, so none may lead to this
// machine or the home network. The page's address and the browser's name go with a request, as the site expects; its
// cookies never do. Kept in memory for the person whose page it was, and given to nobody else.
import crypto from 'node:crypto';
import { guardedFetch, readCapped, webUrl } from './netguard.js';
import * as guard from './guardrelay.js';
import * as relay from './rangeproxy.js';
import { leadsHome } from './homeaddr.js';
import { probe } from './probe.js';

const MAX_LIST = 2 * 1024 * 1024, MAX_KEPT = 200, KEPT_MS = 6 * 3600e3, LISTS = 24;
const kept = new Map(); // id -> {uid, at, …what plays}

/** The YouTube video a page (or a player set in one) shows, by its address: its id, or ''. */
export function ytOf(url) {
  let u = null; try { u = new URL(url); } catch { return ''; }
  const h = u.hostname.toLowerCase().replace(/^(www|m)\./, '');
  const id = h === 'youtube.com' && u.pathname === '/watch' ? u.searchParams.get('v') : ['youtube.com', 'youtube-nocookie.com'].includes(h) ? (/^\/(?:embed|shorts|live)\/([\w-]{11})(?:\/|$)/.exec(u.pathname) || [])[1] : '';
  return /^[\w-]{11}$/.test(id || '') ? id : '';
}

const attrs = (line) => Object.fromEntries([...line.matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/g)].map(m => [m[1], m[2].replace(/^"|"$/g, '')]));
/** An HLS list read: {variants: [{url, h, bw, audio}]} for one that names several sizes, else {secs, live}; `locked` for either with keys. */
export function readList(text, base) {
  const lines = String(text).split(/\r\n|\r|\n/).map(l => l.trim()), at = (ref) => { try { return new URL(ref, base).href; } catch { return ''; } };
  if (!/^\uFEFF?#EXTM3U/.test(lines[0] || '')) return null;
  const locked = lines.some(l => /^#EXT-X-(SESSION-)?KEY:/.test(l) && attrs(l).METHOD !== 'NONE');
  const sound = {}, variants = [];
  for (const l of lines) if (l.startsWith('#EXT-X-MEDIA:')) { const a = attrs(l); if (a.TYPE === 'AUDIO' && a.URI && (!sound[a['GROUP-ID']] || a.DEFAULT === 'YES')) sound[a['GROUP-ID']] = at(a.URI); }
  lines.forEach((l, i) => {
    if (!l.startsWith('#EXT-X-STREAM-INF:')) return;
    const a = attrs(l), uri = lines.slice(i + 1).find(x => x && !x.startsWith('#')), url = uri && at(uri);
    if (url) variants.push({ url, h: Number((/x(\d+)$/.exec(a.RESOLUTION || '') || [])[1]) || 0, bw: Number(a.BANDWIDTH) || 0, audio: sound[a.AUDIO] || '' });
  });
  if (variants.length) return { variants, locked };
  return { secs: lines.reduce((n, l) => n + (Number((/^#EXTINF:([\d.]+)/.exec(l) || [])[1]) || 0), 0), live: !lines.includes('#EXT-X-ENDLIST'), locked };
}
/** The size to play: the largest no taller than `max`, else the smallest; one with no height is a guess, so it comes last. */
export function variantFor(variants, max) {
  const known = variants.filter(v => v.h), fit = known.filter(v => v.h <= max);
  if (fit.length) return fit.sort((a, b) => b.h - a.h || b.bw - a.bw)[0];
  if (known.length) return known.sort((a, b) => a.h - b.h || a.bw - b.bw)[0];
  return [...variants].sort((a, b) => b.bw - a.bw)[0];
}

async function list(url, headers) {
  const h = {}; for (const l of headers.split('\r\n')) { const i = l.indexOf(':'); if (i > 0) h[l.slice(0, i)] = l.slice(i + 1).trim(); }
  const r = await guardedFetch(url, { headers: h, signal: AbortSignal.timeout(8000) });
  if (!r.ok) return null;
  return readList((await readCapped(r, MAX_LIST)).toString('utf8'), r.url || url);
}
const same = (l, secs) => (secs > 0 ? !l.live && Math.abs(l.secs - secs) <= Math.max(2, secs * 0.02) : l.live);

/**
 * What a page's video plays, if it can be played here, else null: `v` {src, secs (0: live), h}, `lists` the HLS lists the
 * page asked for, newest first [{url, headers}], `headers` for its own file. A page can ask for several lists (an
 * advertisement's, another video's): the one meant is as long as the video playing, or live as it is.
 */
export async function resolve(v, lists, headers = '') {
  const file = webUrl(v.src), asked = file && /\.m3u8?(\?|$)/i.test(file) ? [{ url: file, headers }, ...lists] : lists;
  let hit = null;
  if (file && asked === lists) hit = { url: file, headers, hls: false, live: false, secs: v.secs };
  else for (const x of asked.slice(0, 8)) {
    try {
      if (!webUrl(x.url) || await leadsHome(x.url)) continue;
      const l = await list(x.url, x.headers);
      if (!l || l.locked) continue;
      if (l.variants) {
        const inner = await list(variantFor(l.variants, 1080).url, x.headers);
        if (inner && !inner.variants && !inner.locked && same(inner, v.secs)) { hit = { variants: l.variants, headers: x.headers, hls: true, live: inner.live, secs: v.secs }; break; }
      } else if (!hit && same(l, v.secs)) hit = { url: x.url, headers: x.headers, hls: true, live: l.live, secs: v.secs }; // (one size alone: taken only if no list of sizes fits)
    } catch {}
  }
  return hit && !(await leadsHome(hit.url || hit.variants[0].url)) ? hit : null; // (nor from this home's own address: lib/homeaddr.js)
}
const addressOf = (hit, max) => { const s = hit.variants ? variantFor(hit.variants, max) : { url: hit.url, audio: '' }; return { url: guard.wrap(s.url, hit.headers), audio: s.audio ? guard.wrap(s.audio, hit.headers) : '' }; };
const look = (hit, max) => probe(addressOf(hit, max).url, { live: hit.live, hls: hit.hls });

/** Keep a video for person `uid`: its id for the player (lib/sources.js, 'pagevideo'). */
export function keep(uid, hit, { title = '', host = '', w = 0, h = 0 } = {}) {
  const id = crypto.randomBytes(16).toString('base64url');
  kept.set(id, { ...hit, uid: String(uid), title: String(title).replace(/\s+/g, ' ').trim().slice(0, 200) || host, host, w, h, at: Date.now() });
  while (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value);
  return id;
}
/** The person's kept video, or null: someone else's is nobody's. */
export function get(uid, id) { const v = kept.get(String(id)); return v && v.uid === String(uid) && Date.now() - v.at < KEPT_MS ? v : null; }
/** A list from the piece that holds `start` (ffmpeg gives nothing when it is started partway into a piece of the newer, MP4 kind): {text, start}. */
export function cut(text, start) {
  const out = []; let t = 0, began = null, piece = [], secs = 0, end = 0;
  for (const l of String(text).split(/\r\n|\r|\n/).map(x => x.trim()).filter(Boolean)) {
    if (/^#EXTM3U|^#EXT-X-(VERSION|TARGETDURATION|PLAYLIST-TYPE|INDEPENDENT-SEGMENTS|MAP)/.test(l)) { out.push(l); continue; }
    if (/^#EXT-X-(MEDIA-SEQUENCE|DISCONTINUITY-SEQUENCE|ENDLIST|START)/.test(l)) continue;
    if (l.startsWith('#EXTINF:')) secs = parseFloat(l.slice(8)) || 0;
    // (A piece that is part of one long file can leave out where it begins: right after the one before, which may be cut away.)
    const b = /^#EXT-X-BYTERANGE:(\d+)(?:@(\d+))?/.exec(l);
    if (b) { const from = b[2] === undefined ? end : Number(b[2]); end = from + Number(b[1]); piece.push(`#EXT-X-BYTERANGE:${b[1]}@${from}`); continue; }
    piece.push(l);
    if (l.startsWith('#')) continue;
    if (t + secs > start) { if (began === null) began = t; out.push(...piece); }
    t += secs; piece = []; secs = 0;
  }
  return { text: [...out, '#EXT-X-ENDLIST', ''].join('\n'), start: began === null ? 0 : began };
}
// The picture's list and the sound's, where it is apart, as one address: ffmpeg's own reading keeps the two in step.
const joined = (video, audio) => (audio ? relay.registerText(`#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="a",DEFAULT=YES,AUTOSELECT=YES,URI="${audio}"\n#EXT-X-STREAM-INF:BANDWIDTH=1000000,AUDIO="a"\n${video}\n`) : video);
async function from(a, start) {
  const part = async (url, at) => { const r = await fetch(url, { signal: AbortSignal.timeout(12000) }); if (!r.ok) throw Object.assign(new Error('The site didn’t give that video. Open its page in Browser again.'), { status: 502 }); return cut(await r.text(), at); }; // (the relay's own address on this machine: its list comes with every address in it sent through there)
  const v = await part(a.url, start), s = a.audio ? await part(a.audio, v.start + 0.25) : null; // (its pieces end a few hundredths off the picture's)
  return { url: joined(relay.registerText(v.text), s ? relay.registerText(s.text) : ''), start: s ? Math.min(v.start, s.start) : v.start };
}
/** For the stream route: what ffmpeg reads (lib/sources.js playable). */
export async function playable(v, maxHeight) {
  const a = addressOf(v, maxHeight), info = await look(v, maxHeight).catch(() => ({}));
  return { title: v.title, url: joined(a.url, a.audio), headers: '', inputHls: v.hls, live: v.live, duration: v.live ? 0 : v.secs || info.duration || 0, extraInputs: [],
    fromTime: v.hls && !v.live ? (t) => from(a, t) : null, videoCodec: info.videoCodec, height: info.height, bitrateKbps: info.bitrateKbps, interlaced: info.interlaced, bitDepth: info.bitDepth, hdr: info.hdr, profile: info.profile };
}

// In every frame of the page, in a world of its own (the page can't see it): the video being watched, said as it changes.
// One that has played and is still on the page stays the one, so it can be paused first; the largest where there are several.
export const PAGE_JS = `(() => {
  if (globalThis.tfVideoOf) return;
  const played = new Set(), locked = new WeakSet(); let was = '';
  const shown = (v) => { const r = v.getBoundingClientRect(); return v.isConnected && r.width >= 240 && r.height >= 130 && r.bottom > 0 && r.top < innerHeight ? r.width * r.height : 0; };
  globalThis.tfVideoOf = () => { let best = null, n = 0; for (const v of played) { if (!v.isConnected) { played.delete(v); continue; } const a = shown(v) * (v.paused ? 1 : 4); if (a > n) { n = a; best = v; } } return best; };
  const say = () => {
    const v = tfVideoOf(), secs = v && Number.isFinite(v.duration) ? Math.round(v.duration * 10) / 10 : 0;
    const now = JSON.stringify(v && v.currentSrc && v.readyState && !(secs && secs < 5) ? { on: 1, src: v.currentSrc.slice(0, 4000), secs, w: v.videoWidth, h: v.videoHeight, locked: !!v.mediaKeys || locked.has(v), page: location.href.slice(0, 2000) } : { on: 0 });
    if (now !== was) { was = now; try { tfVideo(now); } catch {} }
  };
  const seen = () => { for (const v of document.querySelectorAll('video')) if (!v.paused && v.readyState > 1) played.add(v); say(); };
  document.addEventListener('playing', seen, true);
  document.addEventListener('encrypted', (e) => { locked.add(e.target); say(); }, true);
  setInterval(seen, 1500);
})();`;

const NAMES = new Set(['user-agent', 'referer', 'origin']);
const linesOf = (h) => Object.entries(h || {}).filter(([k, v]) => NAMES.has(k.toLowerCase()) && !/[\r\n]/.test(String(v))).map(([k, v]) => `${k}: ${v}`).join('\r\n');
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };

/**
 * Watch a tab (`c`, a connection of its own to it: lib/browser.js Cdp) for a video to play here. `say(on)` as there is one
 * or not; `yt()`: may a YouTube video open as one (the person has YouTube)? Answers {take()}: the video now, paused on its
 * page, as {sk, id, at (seconds)}, or null.
 */
export async function watch(c, { uid, say, yt = () => false }) {
  const asked = new Map(), sent = new Map(), frames = new Map(); // the lists asked for (url -> headers), requests' headers, sessions' videos
  let now = null, turn = 0, told = false;
  const tell = (on) => { if (on !== told) { told = on; say(on); } };
  const decide = async () => {
    const mine = ++turn, best = [...frames.values()].filter(f => f.on).sort((a, b) => b.w * b.h - a.w * a.h)[0];
    if (!best) { now = null; return tell(false); }
    const key = `${best.src}|${best.secs}|${best.locked}`;
    if (now && now.key === key) return;
    now = null; tell(false);
    const id = ytOf(best.page) || ytOf(top);
    if (id && yt()) { now = { key, from: best, yt: id }; return tell(true); }
    if (best.locked) return;
    for (const wait of [0, 2500, 6000]) { // (its list can come after it is first said, or an advertisement's before it)
      await new Promise(r => setTimeout(r, wait));
      if (mine !== turn) return;
      const hit = await resolve(best, [...asked].reverse().map(([url, headers]) => ({ url, headers })), sent.get(best.src) || '').catch(() => null);
      if (mine !== turn) return;
      if (hit) { now = { key, from: best, hit }; return tell(true); }
    }
  };
  let top = '', main = '';
  c.on['Runtime.bindingCalled'] = (p, session = '') => {
    if (p.name !== 'tfVideo') return;
    let v = null; try { v = JSON.parse(p.payload); } catch { return; }
    const k = `${session}|${p.executionContextId}`;
    if (v.on) frames.set(k, { on: true, src: String(v.src || ''), secs: Number(v.secs) || 0, w: Number(v.w) || 0, h: Number(v.h) || 0, locked: !!v.locked, page: String(v.page || ''), session, ctx: p.executionContextId }); else frames.delete(k);
    decide();
  };
  const gone = (session, ctx) => { let any = false; for (const k of frames.keys()) if (k.startsWith(`${session}|`) && (ctx === undefined || k === `${session}|${ctx}`)) { frames.delete(k); any = true; } if (any) decide(); };
  c.on['Runtime.executionContextDestroyed'] = (p, session = '') => gone(session, p.executionContextId);
  c.on['Runtime.executionContextsCleared'] = (p, session = '') => gone(session);
  c.on['Target.detachedFromTarget'] = (p) => gone(p.sessionId);
  c.on['Page.frameNavigated'] = (p, session = '') => { const f = p.frame || {}; if (session || f.parentId) return; main = f.id; top = f.url || ''; asked.clear(); sent.clear(); };
  c.on['Page.navigatedWithinDocument'] = (p, session = '') => { if (!session && p.frameId === main) top = p.url || top; };
  c.on['Network.requestWillBeSent'] = (p) => {
    const r = p.request || {}, isList = /\.m3u8?(\?|$)/i.test(r.url || '');
    if (!isList && p.type !== 'Media') return;
    const h = linesOf({ ...(p.documentURL ? { Referer: new URL(p.documentURL).origin + '/' } : {}), ...r.headers });
    sent.set(r.url, h); while (sent.size > 60) sent.delete(sent.keys().next().value);
    if (isList) listed(r.url, h);
  };
  const listed = (url, h) => { if (asked.has(url)) return; asked.set(url, h); while (asked.size > LISTS) asked.delete(asked.keys().next().value); };
  c.on['Network.responseReceived'] = (p) => { const r = p.response || {}; if (/mpegurl/i.test(r.mimeType || '')) listed(r.url, sent.get(r.url) || linesOf(r.requestHeaders)); };
  const join = async (session) => {
    const s = (m, a) => c.send(m, a, session).catch(() => {});
    await s('Network.enable', { maxTotalBufferSize: 1, maxResourceBufferSize: 1 });
    await s('Page.enable'); await s('Runtime.enable');
    await s('Runtime.addBinding', { name: 'tfVideo', executionContextName: 'tfvideo' });
    await s('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_JS, worldName: 'tfvideo', runImmediately: true });
    await s('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }); // (a player set in the page from another site is a target of its own)
  };
  c.on['Target.attachedToTarget'] = (p) => { if ((p.targetInfo || {}).type === 'iframe') join(p.sessionId); };
  try { const f = (await c.send('Page.getFrameTree')).frameTree.frame; main = f.id; top = f.url || ''; } catch {}
  await join();
  const ask = async (expression, f) => { try { return (await c.send('Runtime.evaluate', { expression, returnByValue: true, ...(f ? { contextId: f.ctx } : {}) }, f ? f.session || undefined : undefined)).result.value; } catch { return undefined; } };
  return {
    showing: () => told,
    async take() {
      const n = now; if (!n) return null;
      // (The file itself is looked into only now, once asked for: ffmpeg reads nothing a page merely shows.)
      if (!n.yt && !((await look(n.hit, 1080).catch(() => null)) || {}).videoCodec) return null;
      const at = Number(await ask('(() => { const v = tfVideoOf(); if (!v) return 0; const t = v.currentTime; v.pause(); return t; })()', n.from)) || 0;
      if (n.yt) return { sk: 'youtube', id: n.yt, at };
      const title = await ask(`((document.querySelector('meta[property="og:title"]') || {}).content || document.title || '')`);
      return { sk: 'pagevideo', id: keep(uid, n.hit, { title: title || '', host: hostOf(top), w: n.from.w, h: n.from.h }), at: n.hit.live ? 0 : at };
    },
  };
}
