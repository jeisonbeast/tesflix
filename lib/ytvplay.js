// YouTube TV, the part that plays (lib/youtubetv.js is the part that signs in with a code and reads the guide).
//
// A channel is protected video: it plays only where there is a player with the keys for it. So it plays in the person's
// own hidden Chrome on the server (lib/browser.js), and what that tab shows is recorded to the vehicle's player, as
// Netflix's films are (lib/netflix.js: the same recording).
//
// What plays it there is YouTube TV's own app for TVs (youtube.com/tv/upg), which Chrome loads when it says it is a TV.
// That app signs in the way TesFlix already has: with the code approved at google.com/device. So the sign-in the person
// gave when they added YouTube TV is handed to the app (it keeps its sign-in in the page's own storage), and nothing
// more is asked of them. (Until 2026-12-07 this used YouTube TV's website, which needs Google signed in to the browser
// itself: a second sign-in, on Google's page. The code is enough.)
import { kbpsFor } from './ffmpeg-args.js';
import { spawn } from 'node:child_process';
import * as config from './config.js';
import * as who from './who.js';
import * as browser from './browser.js';
import * as log from './log.js';
import * as ytv from './youtubetv.js';
import { tap } from './mirror.js';
import { soundEnv } from './browser.js';
import { SCRIPTS as NF, filmArgs } from './netflix.js';
import * as pace from './pace.js';

const { settings } = config;
const { PIXELS } = browser;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const fail = (message, status = 502, code) => Object.assign(new Error(message), { status, code });
const IDLE = browser.IDLE; // the tab is let go this long after anyone last used it (an hour: lib/browser.js)
const YT = 'https://www.youtube.com';
const APP = `${YT}/tv/upg`; // YouTube TV's app for TVs
const PARKED = `${YT}/robots.txt`; // where the tab waits: a page of the same site that plays nothing (and where the sign-in is handed in)
// What Chrome says it is in this tab: a TV. (With Chrome's own name, youtube.com/tv/upg sends the browser to the website.)
const TV_UA = 'Mozilla/5.0 (SMART-TV; LINUX; Tizen 6.5) AppleWebKit/537.36 (KHTML, like Gecko) 85.0.4183.93/6.5 TV Safari/537.36';
const VIDEO = /^[A-Za-z0-9_-]{6,20}$/;
const HEIGHTS = [1080, 720, 480, 360];

export const available = () => process.env.YOUTUBETV !== '0' && browser.available();
export function whyNot() {
  if (process.env.YOUTUBETV === '0') return 'YouTube TV is switched off on this server (YOUTUBETV=0).';
  if (browser.chromeComing() || browser.settling()) return 'TesFlix was just updated or restarted, and YouTube TV is still getting ready. It takes a minute or two.';
  return 'YouTube TV can’t play in this build of TesFlix.';
}

/** May this tab load that page? The page itself is Google's or YouTube's only; nothing inside it is from the server's own network. */
const GOOGLE = /(^|\.)(google|youtube|gstatic|googleusercontent)\.com$/i;
export function mayOpen(url, top) {
  let u; try { u = new URL(String(url)); } catch { return false; }
  if (u.protocol === 'about:') return true;
  const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (top) return u.protocol === 'https:' && GOOGLE.test(h);
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return u.protocol === 'data:' || u.protocol === 'blob:';
  const local = h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.lan') || h.endsWith('.internal') || !h.includes('.') || h.includes(':')
    || /^(127|10|0)\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h);
  return !local;
}

const inst = new Map(); // person -> their YouTube TV tab
const uidNow = () => who.ctx().uid;

function instance(uid) {
  let it = inst.get(uid);
  if (it) return it;
  if (!available()) throw fail(whyNot(), 404, 'NOT_READY');
  it = { uid, b: null, display: '', sink: '', up: null, cdp: null, usedAt: Date.now(), timer: null, filming: false, now: '' };
  inst.set(uid, it);
  return it;
}
function stop(it) {
  clearInterval(it.timer); clearTimeout(it.parking);
  if (it.endFilm) it.endFilm();
  const b = it.b;
  it.b = null; it.cdp = null; it.up = null;
  if (inst.get(it.uid) === it) inst.delete(it.uid);
  if (b) browser.release(b, 'ytv');
}
export function shutdown() { for (const it of [...inst.values()]) stop(it); }
export function close() { const it = inst.get(uidNow()); if (it) stop(it); }
browser.onGone('ytv', (uid) => { const it = inst.get(uid); if (it && it.b) { it.b = null; stop(it); } });
// Another of the person's services has taken the screen and the sound: what was playing here stops.
browser.onLose('ytv', (uid) => { const it = inst.get(uid); if (it) { if (it.endFilm) it.endFilm(); it.now = ''; park(it); } });
function park(it) { if (it.cdp && !it.filming) it.cdp.send('Page.navigate', { url: PARKED }).catch(() => {}); }
browser.onUsing('ytv', (uid) => { const it = inst.get(uid); return !!it && !!(it.opening || it.filming || it.now); }); // (another service's read may take the screen from YouTube TV only when no channel is opening, open or recording)

function start(it) {
  if (it.up) return it.up;
  it.up = (async () => {
    const b = await browser.start(it.uid, 'ytv');
    it.b = b; it.display = b.display; it.sink = b.sink;
    it.cdp = await browser.tab(b, 'ytv', 'about:blank');
    const cdp = it.cdp;
    await cdp.send('Page.enable');
    await cdp.send('Emulation.setUserAgentOverride', { userAgent: TV_UA });
    let main = '';
    try { main = ((await cdp.send('Page.getFrameTree')).frameTree.frame || {}).id || ''; } catch {}
    cdp.on['Fetch.requestPaused'] = (p) => {
      const ok = mayOpen((p.request || {}).url, !main || p.frameId === main);
      (ok ? cdp.send('Fetch.continueRequest', { requestId: p.requestId }) : cdp.send('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: 204 })).catch(() => {});
    };
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*', resourceType: 'Document' }] }).catch(() => {});
    await cdp.send('Page.setDownloadBehavior', { behavior: 'deny' }).catch(() => {});
    cdp.on['Page.frameNavigated'] = (p) => {
      const f = p.frame || {};
      if (f.parentId) return;
      main = f.id || main;
      if (!mayOpen(f.url, true)) cdp.send('Page.navigate', { url: PARKED }).catch(() => {});
    };
    it.timer = setInterval(() => {
      if (it.filming) { it.usedAt = Date.now(); return; }
      if (Date.now() - it.usedAt > IDLE) stop(it);
    }, 10000);
    it.timer.unref();
    return it;
  })();
  it.up.catch(() => stop(it));
  return it.up;
}
const evalIn = async (it, expression) => { const r = await it.cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); return (r.result || {}).value; };
const go = async (it, url, ms = 1200) => { await it.cdp.send('Page.navigate', { url }).catch(() => {}); await sleep(ms); };

// ---- Handing the app the person's sign-in ---------------------------------------------------------
// The app keeps who is signed in under two names in the page's own storage: the one in use, and all of them by Google's
// id for the account. What it keeps there is what a code sign-in gives: the renewing token, and which account it is.
/** What the app keeps for a sign-in: {used, all} as it writes them, from {refresh, gaia}; null when either is missing. */
export function identityFor(c) {
  if (!c || typeof c.refresh !== 'string' || c.refresh.length < 20 || !/^[0-9]{10,30}$/.test(String(c.gaia || ''))) return null;
  const one = { identityType: 'CORE_ID', gaiaDelegationType: 1, ownerObfuscatedGaiaId: String(c.gaia), effectiveObfuscatedGaiaId: String(c.gaia),
    identityCredentials: { refreshToken: c.refresh, clientIdName: 0, scopes: ['https://www.googleapis.com/auth/youtube'], lateDelegationEnabled: false } };
  return { used: { data: one }, all: { data: { [one.ownerObfuscatedGaiaId]: one } } };
}
const KEY = 'yt.tv.upg::';
// Run on a page of youtube.com: is this sign-in the one the app holds? If not, everything the app kept is cleared and this one is put in.
const HAND_IN = (id) => `(() => { const want = ${JSON.stringify(id)}; let had = null; try { had = JSON.parse(localStorage.getItem('${KEY}last-identity-used')).data; } catch {}
  if (had && had.ownerObfuscatedGaiaId === want.used.data.ownerObfuscatedGaiaId && had.identityCredentials && had.identityCredentials.refreshToken === want.used.data.identityCredentials.refreshToken) return 'kept';
  for (const k of Object.keys(localStorage)) if (k.startsWith('${KEY}')) localStorage.removeItem(k);
  localStorage.setItem('${KEY}last-identity-used', JSON.stringify(want.used)); localStorage.setItem('${KEY}available-identities', JSON.stringify(want.all)); return 'set'; })()`;
const FORGET = `(() => { for (const k of Object.keys(localStorage)) if (k.startsWith('${KEY}')) localStorage.removeItem(k); return 1; })()`;
async function handIn(it) {
  const id = identityFor(await ytv.credentials());
  if (!id) throw fail('YouTube TV needs signing in again', 401, 'YTV_SIGNED_OUT');
  let at = ''; try { at = String(await evalIn(it, 'location.origin')); } catch {}
  if (at !== YT) await go(it, PARKED, 900); // (the storage is the site's: a page of it has to be showing)
  return evalIn(it, HAND_IN(id));
}

/** {available, soon, running, filming}: starts nothing. */
export function status() {
  const it = inst.get(uidNow());
  return { available: available(), error: available() ? undefined : whyNot(), soon: !available() && (browser.chromeComing() || browser.settling()), running: !!(it && it.cdp), filming: !!(it && it.filming) };
}

// ---- Playing a channel -----------------------------------------------------------------------------
// Run in the app's page: is its player showing a picture, and at what size? `out`: the app is showing its sign-in page.
const WATCH = `(() => {
  const v = [...document.querySelectorAll('video')].sort((a, b) => b.videoWidth - a.videoWidth)[0] || null;
  try { if (v && v.paused) v.play().catch(() => {}); if (v && v.muted) v.muted = false; } catch {}
  let shown = null; try { const q = v.getVideoPlaybackQuality(); shown = { n: q.totalVideoFrames, d: q.droppedVideoFrames }; } catch {}
  return JSON.stringify({ watch: location.hash.startsWith('#/watch'), out: location.hash.includes('FEunplugged_welcome'), has: !!v && v.videoWidth > 0, playing: !!v && !v.paused && v.readyState >= 2, t: v ? v.currentTime : 0, w: v ? v.videoWidth : 0, h: v ? v.videoHeight : 0, shown });
})()`;
/** What WATCH said, checked. */
export function watchOf(v) {
  let j = {}; try { j = JSON.parse(v) || {}; } catch {}
  const n = (x) => (Number.isFinite(Number(x)) ? Number(x) : 0);
  return { watch: !!j.watch, out: !!j.out, has: !!j.has, playing: !!j.playing, t: n(j.t), w: n(j.w), h: n(j.h), shown: j.shown && typeof j.shown === 'object' ? { n: n(j.shown.n), d: n(j.shown.d) } : null };
}
export async function playing() { const it = inst.get(uidNow()); if (!it || !it.cdp) return watchOf(''); try { return watchOf(await evalIn(it, WATCH)); } catch { return watchOf(''); } }

/** Open a channel or programme in this person's tab and wait for its picture. */
export async function open(id) {
  id = String(id || '');
  if (!VIDEO.test(id)) throw fail('Not a YouTube TV channel', 400);
  const timed = log.timer('ytv', 'channel first picture');
  let it = null;
  try {
    it = await start(instance(uidNow()));
    it.opening = true; // (said to lib/browser.js: the screen isn't to be taken while a channel opens)
    clearTimeout(it.parking);
    if (it.endFilm) it.endFilm();
    await browser.use(it.b, 'ytv');
    it.usedAt = Date.now();
    timed.step('browser ready');
    const handed = await handIn(it);
    timed.step(`sign-in ${handed}`);
    // (Another channel while the app is up: its own address changes and it goes there. From anywhere else, the app is loaded at it.)
    await go(it, PARKED, 300);
    await go(it, `${APP}#/watch?v=${id}`, 800);
    let w = watchOf('');
    for (let i = 0; i < 70; i++) { // (up to 35 s for the first picture: the app itself loads first)
      w = watchOf(await evalIn(it, WATCH).catch(() => ''));
      if (w.watch && w.has && w.playing) break;
      if (i > 16 && w.out) { // (the app's welcome page, where the channel should be: Google is asked whether the sign-in still holds)
        await evalIn(it, FORGET).catch(() => {}); // (the app is handed it afresh next time)
        if (!(await ytv.proveSignin().catch(() => true))) throw fail('YouTube TV signed you out.', 401, 'YTV_SIGNED_OUT'); // (ended: cleared and told, lib/youtubetv.js)
        throw fail('YouTube TV didn’t take the sign-in just now. Try again.', 502, 'YTV_NO_PICTURE'); // (it holds with Google: no code screen to send the person round to)
      }
      await sleep(500);
    }
    if (!(w.watch && w.has && w.playing)) throw fail('YouTube TV didn’t start this channel. Try again.', 502, 'YTV_NO_PICTURE');
    // (It begins small and sharpens within a few seconds: waited for briefly, so the recording doesn't open on the small picture.)
    for (let i = 0; i < 12 && w.h < 720; i++) { await sleep(500); w = watchOf(await evalIn(it, WATCH).catch(() => '')); }
    it.now = id; it.usedAt = Date.now();
    timed.end();
    return { ok: true, w: w.w, h: w.h };
  } catch (err) { timed.fail(err); throw err; }
  finally { if (it) it.opening = false; }
}
/** The player was closed: the channel stops (a tab left playing would hold one of the membership's streams). */
export function leave() { const it = inst.get(uidNow()); if (!it) return; if (it.endFilm) it.endFilm(); it.now = ''; park(it); }

// ---- Going back in a channel --------------------------------------------------------------------
// YouTube TV lets a live channel be gone back in as far as about when it was opened, and forward
// again as far as live: its own player says how far (seekableStart to seekableEnd) and is moved by
// its own seekTo, as its back and forward buttons move it. The recording carries on from there.
export const BACK = 3 * 3600; // (the most the vehicle's player will ask for, s: YouTube TV's own limit is what holds)
const OWN = `[...document.querySelectorAll('.html5-video-player')].find(e => typeof e.getProgressState === 'function' && typeof e.seekTo === 'function')`;
const REACH = `(() => { const p = ${OWN}; if (!p) return ''; const s = p.getProgressState(); return JSON.stringify({ cur: s.current, start: s.seekableStart, end: s.seekableEnd }); })()`;
const MOVE = (behind) => `(() => { const p = ${OWN}; if (!p) return false; try { const s = p.getProgressState(); if (${Number(behind) || 0} < 8) p.seekToLiveHead(); else p.seekTo(Math.max(s.seekableStart + 2, s.seekableEnd - ${Number(behind) || 0}), true); } catch { return false; } return true; })()`;
/** What REACH said, checked: how far behind live the channel is, and how far back it can go (s). Null when its player can't be asked. */
export function reachOf(v) {
  let j = {}; try { j = JSON.parse(v) || {}; } catch {}
  const n = (x) => (Number.isFinite(Number(x)) ? Number(x) : 0), end = n(j.end);
  return end > 0 ? { behind: Math.max(0, end - n(j.cur)), back: Math.max(0, end - n(j.start)) } : null;
}
const reach = async (it) => reachOf(await evalIn(it, REACH).catch(() => ''));
/** Move the channel to `behind` seconds behind live; answers how far behind it really is. */
async function moveTo(it, behind) {
  const was = await reach(it);
  if (!was) return 0;
  if (Math.abs(was.behind - behind) < 4) return was.behind;
  if (!(await evalIn(it, MOVE(behind)).catch(() => false))) return was.behind;
  let last = -1;
  for (let i = 0; i < 24; i++) { // (up to about 10 s for the picture there)
    await sleep(400);
    const w = watchOf(await evalIn(it, WATCH).catch(() => ''));
    if (w.playing && last >= 0 && w.t > last + 0.1) break;
    last = w.t;
  }
  return ((await reach(it)) || was).behind;
}
/** The earliest moment (ms) the channel being watched can be gone back to, or 0. */
export async function from() { const it = inst.get(uidNow()); if (!it || !it.cdp || !it.now) return 0; const r = await reach(it); return r ? Date.now() - Math.round(r.back * 1000) : 0; }

let first = '', firstAt = 0; // (the way of recording that worked, once one has had to be given up, and when)
// What a recording does first, for the vehicle's player (stream) or a multi-view's tile (hold), in one place: any recording
// before it ended, the picture edge to edge, and the channel moved to `behindWanted` seconds behind live where its player
// lets it go back. `rec` is the recording's: {tile (a multi-view's), cut() (the channel taken from it: another recording, the
// tab put away or let go), bind(end) (what else ends it), ended() (what goes with it)}. Answers {canGoBack, behind, end,
// over()} (end: the page put back, nothing recorded, the channel let go a little later unless asked for again), or null when
// it was ended meanwhile. While a tile has the tab (`it.tile`, said at once) a recording for a screen is refused.
const QUIET_TIMER = { step() {}, end() {}, fail() {} };
const inTile = () => fail('YouTube TV is playing in the multi-view.', 409, 'IN_TILE');
async function prepare(it, rec, behindWanted = 0, timer = QUIET_TIMER) {
  if (!rec.tile && it.tile) throw inTile();
  if (rec.tile) it.tile = true;
  try {
    clearTimeout(it.parking);
    await browser.use(it.b, 'ytv');
    if (!rec.tile && it.tile) throw inTile();
    if (it.endFilm) it.endFilm(); // (one recording at a time)
    let over = false;
    const end = () => {
      if (over) return;
      over = true;
      if (it.endFilm === cut) it.endFilm = null;
      if (rec.tile) it.tile = false;
      if (rec.ended) rec.ended();
      if (it.tile) return; // (a tile has the page now: its staging is the tile's)
      if (it.cdp) it.cdp.send('Runtime.evaluate', { expression: NF.STAGE_OFF }).catch(() => {});
      it.usedAt = Date.now();
      it.filming = false;
      // (Nothing asked for again within a little while, a change of quality or a reconnection: the channel is let go.)
      clearTimeout(it.parking); it.parking = setTimeout(() => { if (!it.filming) { it.now = ''; park(it); } }, 25000); it.parking.unref();
    };
    const cut = (why) => { end(); rec.cut(why); };
    rec.bind(end);
    it.filming = true;
    const full = await it.cdp.send('Runtime.evaluate', { awaitPromise: true, returnByValue: true, expression: NF.STAGE_ON }).then(r => !!(r.result || {}).value, () => false);
    if (over) return null;
    if (!full) { end(); throw fail('YouTube TV’s picture couldn’t be shown. Try again.', 502, 'YTV_STAGE'); }
    it.endFilm = cut;
    timer.step('picture framed');
    const canGoBack = !!(await reach(it).catch(() => null));
    const behind = canGoBack ? await moveTo(it, Math.max(0, Math.min(Number(behindWanted) || 0, BACK - 30))).catch(() => 0) : 0;
    if (over) return null;
    if (behind >= 4) timer.step(`${Math.round(behind)} s behind live`);
    return { canGoBack, behind, end, over: () => over };
  } catch (err) {
    // (A tile that didn't take it: and a recording that ended as it began, which left the page to the tile, put back too.)
    if (rec.tile) { it.tile = false; if (!it.endFilm) { if (it.cdp) it.cdp.send('Runtime.evaluate', { expression: NF.STAGE_OFF }).catch(() => {}); it.filming = false; } }
    throw err;
  }
}

/** A multi-view's tile takes the channel open in the tab (`id`; lib/multiview/services.js): readied as a recording is
 *  (prepare), at live, and kept so until release(). `lost()`: the channel was taken from it. Always live, never paused (its
 *  app plays on: WATCH). Answers what the tile records and steers it by. */
export async function hold({ id, lost = () => {} } = {}) {
  const it = inst.get(uidNow());
  if (!it || !it.cdp || it.now !== String(id)) throw fail('Open the channel first.', 409, 'YTV_IDLE');
  const film = await prepare(it, { tile: true, cut: (why) => lost(why), bind: () => {} }, 0);
  if (!film) throw fail('YouTube TV stopped.', 409, 'YTV_IDLE');
  return { display: it.display, sink: it.sink, size: { ...PIXELS }, at: { t: 0, dur: 0 }, live: true, title: '',
    where: async () => { const w = watchOf(await evalIn(it, WATCH).catch(() => '')); return { has: w.has && w.watch, playing: w.playing, t: 0, dur: 0, title: '' }; },
    play: async () => {}, seek: async () => {}, toLive: () => moveTo(it, 0).catch(() => 0),
    release: async () => film.end() };
}

/** Record what the tab is playing to the vehicle's player (fragmented MP4, picture and sound). Always live. */
export async function stream(req, res, id) {
  const it = inst.get(uidNow());
  if (!it || !it.cdp || it.now !== String(id)) throw fail('Open the channel first.', 409, 'YTV_IDLE');
  const firstPicture = log.timer('ytv', 'recording first picture');
  const q = Number(req.query.q), h = Math.min(PIXELS.h, HEIGHTS.includes(q) ? q : PIXELS.h);
  let enc = null;
  const film = await prepare(it, {
    cut: () => { if (!res.headersSent && !res.destroyed) res.status(409).json({ error: 'Stopped' }); else if (!res.destroyed) res.end(); },
    bind: (end) => res.on('close', end),
    ended: () => { if (enc) { const e = enc; try { e.kill('SIGTERM'); } catch {} setTimeout(() => { try { e.kill('SIGKILL'); } catch {} }, 3000).unref(); } },
  }, req.query.behind, firstPicture);
  if (!film) return;
  const { canGoBack, behind, end } = film, over = film.over;
  const record = (encoder) => {
    const wall0 = (Date.now() / 1000).toFixed(3), v = filmArgs(encoder, h, wall0, kbpsFor(h, settings));
    let said = '', sent = false;
    it.rec = null;
    enc = spawn(settings.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-copyts', '-progress', 'pipe:2', '-stats_period', '2', ...v.pre,
      '-thread_queue_size', '512', '-f', 'x11grab', '-framerate', String(v.fps), '-video_size', `${PIXELS.w}x${PIXELS.h}`, '-draw_mouse', '0', '-i', it.display,
      '-thread_queue_size', '512', '-f', 'pulse', '-i', `${it.sink}.monitor`,
      ...v.enc, '-af', `asetpts=(T-${wall0})/TB`, '-c:a', 'aac', '-b:a', '256k', '-ac', '2', '-ar', '48000', '-avoid_negative_ts', 'disabled',
      '-f', 'mp4', '-movflags', '+empty_moov+default_base_moof+frag_discont', '-frag_duration', '200000', 'pipe:1'],
    { stdio: ['ignore', 'pipe', 'pipe'], env: { ...soundEnv(), DISPLAY: it.display } });
    const me = enc;
    me.stderr.on('data', d => {
      for (const line of String(d).split('\n')) {
        const m = /^(\w+)=(.*)$/.exec(line.trim());
        if (!m) { if (line.trim()) said = (said + line + '\n').slice(-400); continue; }
        const r = it.rec || (it.rec = { fps: 0, drop: 0, dup: 0, speed: 0, by: encoder, h });
        if (m[1] === 'fps') r.fps = Number(m[2]) || 0; else if (m[1] === 'drop_frames') r.drop = Number(m[2]) || 0; else if (m[1] === 'dup_frames') r.dup = Number(m[2]) || 0; else if (m[1] === 'speed') r.speed = parseFloat(m[2]) || 0;
        else if (m[1] === 'frame') r.n = Number(m[2]) || 0; else if (m[1] === 'progress') pace.frames(res, r.n || 0, it.cdp); // (the last line of each report)
      }
    });
    me.on('error', end);
    me.stdout.once('data', (chunk) => {
      if (res.destroyed || over()) return;
      sent = true; firstPicture.step(`recording by ${encoder}`); firstPicture.end();
      res.status(200).set({ 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no', 'X-Video': `ytv:${encoder}`, 'X-Live': '1', 'X-Dvr': String(canGoBack ? BACK : 0), 'X-Behind': String(Math.round(behind)), 'X-Duration': '0', 'X-Start': '0', 'X-Height': String(h), 'X-Realtime': '1' });
      res.write(chunk);
      tap(req, res, chunk, me.stdout); // (a rear screen following this vehicle's front: lib/mirror.js)
      me.stdout.pipe(res);
    });
    me.on('close', (code) => {
      if (over()) return;
      const next = encoder === 'h264_vaapi' ? 'h264_vaapi:qp' : 'libx264';
      if (!sent && encoder !== 'libx264') { console.warn(`YouTube TV: ${encoder} didn’t start (${said.trim().split('\n').pop().slice(0, 160)}); trying ${next}.`); first = next; firstAt = Date.now(); return record(next); }
      if (code && said) console.warn(`YouTube TV: ${said.trim().split('\n').pop().slice(0, 200)}`);
      end();
      if (!res.headersSent && !res.destroyed) res.status(502).json({ error: 'YouTube TV’s picture didn’t come. Try again.', ref: log.fail({ svc: 'ytv', op: 'channel', error: `the recording ended with no picture sent (${encoder})`, detail: said.trim().split('\n').pop() }) }); else if (!res.destroyed) res.end();
    });
  };
  if (first && Date.now() - firstAt > 30 * 60e3) first = '';
  record(first || (['h264_vaapi', 'h264_nvenc'].includes(settings.encoder) ? settings.encoder : 'libx264'));
}

/** YouTube TV is signed out for this person: the app in their Chrome forgets them too. */
export async function signOut() {
  const uid = uidNow(), it = inst.get(uid);
  if (it && it.cdp) { try { if (String(await evalIn(it, 'location.origin')) !== YT) await go(it, PARKED, 900); await evalIn(it, FORGET); } catch {} }
  if (it) stop(it);
}
export function forget(uid) { const it = inst.get(uid); if (it) stop(it); }
/** What is run inside the app's page, for the tests to check each is sound JavaScript. */
export const SCRIPTS = { WATCH, FORGET, HAND_IN: HAND_IN({ used: { data: { ownerObfuscatedGaiaId: '1', identityCredentials: { refreshToken: 'x' } } }, all: {} }) };
