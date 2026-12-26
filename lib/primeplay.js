// Amazon Prime Video, the part that plays (lib/prime.js is the part that signs in with a code).
//
// Prime Video's video is protected: it plays only where there is a browser with the keys for it and a
// sign-in to the account. So it plays in the person's own hidden Chrome on the server (lib/browser.js),
// and what that tab shows is recorded to the vehicle's player, as YouTube TV's channels and Netflix's
// films are (the same recording, lib/netflix.js filmArgs).
//
// The sign-in the person gave by code (lib/prime.js) is a set of website cookies. They are handed to the
// tab over the debugging port (handIn()), on a benign Amazon page so the origin matches, and Chrome is
// then signed in to primevideo.com with nothing more asked of the person.
//
// TesFlix never stores what plays and never touches Prime Video's copy protection: the video is decoded
// by Chrome's own protected player, as in any browser.
//
// This whole module is inert while lib/prime.js on() is false (PRIMEVIDEO=0, or a server that isn’t Linux).
import { kbpsFor } from './ffmpeg-args.js';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import * as config from './config.js';
import * as who from './who.js';
import * as browser from './browser.js';
import * as log from './log.js';
import * as prime from './prime.js';
import { tap } from './mirror.js';
import { soundEnv } from './browser.js';
import { filmArgs, inputOf } from './netflix.js';
import { endWatch, NO_TIPS, seeker } from './seek.js';
import { subtitler } from './subtitles.js';
import { HOME_JS, genresFor, genresOf, gridJs, gridMoreJs, gridMoreOf, gridOf, moreJs, pageOf } from './prime-home.js';
import { LIVE_JS, liveMoreJs, liveOf, programmeAt, stationUrl, stationsMoreJs, stationsMoreOf } from './prime-live.js';
import { picUrl, primeName } from './relayed.js';
import * as pace from './pace.js';

const { settings } = config;
const { PIXELS, SCREEN } = browser;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const fail = (message, status = 502, code) => Object.assign(new Error(message), { status, code });
const IDLE = browser.IDLE; // the tab is let go this long after anyone last used it (an hour: lib/browser.js)
// Where the tab waits, and where the sign-in cookies are handed in: a benign Amazon page that plays
// nothing, so the origin is amazon.com's before the cookies are set.
const PARKED = 'https://www.amazon.com/robots.txt';
// A title on Prime Video, asked to play at once (`autoplay=1`, as its own Play button asks): Prime Video's player opens
// over the whole window, from where the person left off. The title's page without that plays its trailer on the page
// itself, with the real player waiting unseen behind it: the trailer was what got recorded, with the real player's sound
// (an advert, the first time it was tried on a real server, 2026-12-07).
// (It starts from the person's own place in it, as Prime Video keeps it: a film from Continue watching resumes with nothing
//  more asked, seen 2026-12-07. Prime Video's own card adds the place as `&t=`; that is left out here, as the place in a
//  page read minutes ago can be behind the one Prime Video keeps, and would take the person back.)
// A live event plays the same way, from its own page's id (proved 2026-12-08). A live channel has no page of its own: it
// plays from /station/<its id>, which goes on to Prime Video's guide and starts it there (lib/prime-live.js stationUrl).
const watchUrl = (id) => stationUrl(id) || `https://www.primevideo.com/detail/${encodeURIComponent(id)}/?autoplay=1`;
const TITLE = /^[A-Za-z0-9._-]{1,40}$/;
const HEIGHTS = [1080, 720, 480, 360];

export const available = () => prime.on() && browser.available();
export function whyNot() {
  if (!prime.on()) return 'Amazon Prime Video isn’t turned on on this server.';
  if (browser.chromeComing() || browser.settling()) return 'TesFlix was just updated or restarted, and Amazon Prime Video is still getting ready. It takes a minute or two.';
  return 'Amazon Prime Video can’t play in this build of TesFlix.';
}

/** May this tab load that page? Only Amazon's and Prime Video's own https pages; nothing from the server's own network. */
const PRIME = /(^|\.)(amazon|primevideo)\.com$/i;
export function mayOpen(url, top) {
  let u; try { u = new URL(String(url)); } catch { return false; }
  if (u.protocol === 'about:') return true;
  const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (top) return u.protocol === 'https:' && PRIME.test(h);
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return u.protocol === 'data:' || u.protocol === 'blob:';
  const local = h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.lan') || h.endsWith('.internal') || !h.includes('.') || h.includes(':')
    || /^(127|10|0)\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h);
  return !local;
}

const inst = new Map(); // person -> their Prime Video tab
const uidNow = () => who.ctx().uid;

// What each person's pages said of the titles, channels and events on them (lib/relayed.js primeName), by id: a phone or Up
// Next opens one by its id alone, and the player still shows its name, a channel's name under it, LIVE for an event and its
// picture. Kept per person, apart from their tab (which is let go when idle), and only in memory.
const names = new Map(); // person -> Map(id -> {t, st, air, pic})
function remember(uid, list) {
  let m = names.get(uid);
  if (!m) names.set(uid, m = new Map());
  for (const x of Array.isArray(list) ? list : []) { const n = primeName(x); if (!n || !n.t) continue; m.delete(x.id); m.set(x.id, n); }
  while (m.size > 3000) m.delete(m.keys().next().value);
}
const rowsNamed = (uid, rows) => { for (const r of Array.isArray(rows) ? rows : []) if (r) remember(uid, r.items); };
/** What is known of one of this person's Prime Video ids from their pages read lately: {t, st, air, pic}, or null. */
export const known = (id) => ((names.get(uidNow()) || new Map()).get(String(id || ''))) || null;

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
  if (b) browser.release(b, 'prime');
}
export function shutdown() { for (const it of [...inst.values()]) stop(it); }
export function close() { const it = inst.get(uidNow()); if (it) stop(it); }
browser.onGone('prime', (uid) => { const it = inst.get(uid); if (it && it.b) { it.b = null; stop(it); } });
// Another of the person's services has taken the screen and the sound: what was playing here stops.
browser.onLose('prime', (uid) => { const it = inst.get(uid); if (it) { if (it.endFilm) it.endFilm(); it.now = ''; park(it); } });
function park(it) { if (it.cdp && !it.filming) it.cdp.send('Page.navigate', { url: PARKED }).catch(() => {}); }

function start(it) {
  if (it.up) return it.up;
  it.up = (async () => {
    const b = await browser.start(it.uid, 'prime');
    it.b = b; it.display = b.display; it.sink = b.sink;
    it.cdp = await browser.tab(b, 'prime', 'about:blank');
    const cdp = it.cdp;
    await cdp.send('Page.enable');
    await cdp.send('Network.enable').catch(() => {});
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

// ---- Handing the tab the person's sign-in ---------------------------------------------------------
// The sign-in is a set of website cookies (lib/prime.js). Each is set on .amazon.com, and a copy on
// .primevideo.com; a Prime Video account's "-main" cookies also get a "-av" twin on .primevideo.com
// (Sandmann79's rule). The cookies are set over the debugging port, from a parked Amazon page.
/** The cookies to set in Chrome, from the stored {name, value} pairs. */
export function cookiesFor(stored) {
  const out = [];
  for (const c of Array.isArray(stored) ? stored : []) {
    const name = String((c && c.name) || ''), value = String((c && c.value) == null ? '' : c.value);
    if (!name) continue;
    out.push({ name, value, domain: '.amazon.com', path: '/', secure: true });
    out.push({ name, value, domain: '.primevideo.com', path: '/', secure: true });
    if (name.endsWith('-main')) out.push({ name: `${name}-av`, value, domain: '.primevideo.com', path: '/', secure: true });
  }
  return out;
}
async function handIn(it) {
  const cred = prime.credentials();
  if (!cred || !cred.cookies.length) throw fail('Sign in to Amazon Prime Video again. Open Settings → Sources and add it.', 401, 'PRIME_SIGNED_OUT');
  // (The cookies are the site's: a page of amazon.com is loaded first so the origin matches.)
  let at = ''; try { at = String(await evalIn(it, 'location.hostname')); } catch {}
  if (!/(^|\.)amazon\.com$/i.test(at)) await go(it, PARKED, 900);
  await it.cdp.send('Network.enable').catch(() => {});
  const cookies = cookiesFor(cred.cookies);
  for (const c of cookies) await it.cdp.send('Network.setCookie', c).catch(() => {});
  it.out = false; // (a sign-in handed in: one Amazon ended before is gone with it)
  return cookies.length;
}
// Amazon no longer takes the sign-in: Prime Video's page shows its own Sign In in the header (seen signed out 2026-12-08;
// signed in, it has none), or Amazon's sign-in page itself is showing. Its "check it's you" page (/ap/cvf) isn't that.
const OUT_JS = `(() => { const h = location.hostname, p = location.pathname;
  if (h === 'www.primevideo.com') return !!document.querySelector('a[data-testid="pv-nav-sign-in"]');
  return /(^|\\.)amazon\\.com$/.test(h) && /^\\/(ap|gp)\\/signin/.test(p); })()`;
// Believed only when the page says so twice, a second apart (one look when it doesn't, so a read is not slowed).
async function signedOutHere(it) {
  for (let i = 0; i < 2; i++) { if (i) await sleep(1000); if ((await evalIn(it, OUT_JS).catch(() => false)) !== true) return false; }
  return true;
}
// Amazon ended it: forgotten here and the person told (lib/prime.js ended); what was read of their pages goes with it.
function endedHere(it) {
  it.out = true; it.browses = new Map(); it.lives = new Map(); it.handedIn = false;
  prime.ended(it.uid === 'owner' ? 'owner' : `f:${it.uid}`);
}
// Found ended elsewhere (Amazon's renewal, lib/prime.js proveSignin): what was handed in and read goes the same way, so a
// sign-in made again is handed to the tab afresh rather than its page read with the old one and taken for an ending.
prime.setOnEnded((key) => { const it = inst.get(key === 'owner' ? 'owner' : String(key).replace(/^f:/, '')); if (it) { it.browses = new Map(); it.lives = new Map(); it.handedIn = false; } });

// ---- Playing a title -----------------------------------------------------------------------------
// Run in Prime Video's page: is a player showing a picture, and at what size? `out`: Amazon is asking
// to sign in instead.
// (Only the video of Prime Video's own player counts, #dv-web-player: the page's trailer is a video too.)
const WATCH = `(() => {
  const v = [...document.querySelectorAll('#dv-web-player video')].sort((a, b) => b.videoWidth - a.videoWidth)[0] || null;
  try { if (v && v.paused) v.play().catch(() => {}); if (v && v.muted) v.muted = false; } catch {}
  const out = /\\/ap\\/signin|\\/gp\\/signin/i.test(location.pathname) || !!document.querySelector('#ap_email, input[name="email"][type="email"], a[data-testid="pv-nav-sign-in"]');
  const check = /\\/ap\\/cvf/i.test(location.pathname); // (Amazon asking to confirm it's the person: not an ended sign-in)
  return JSON.stringify({ out, check, has: !!v && v.videoWidth > 0, playing: !!v && !v.paused && v.readyState >= 2, t: v ? v.currentTime : 0, w: v ? v.videoWidth : 0, h: v ? v.videoHeight : 0 });
})()`;
// Run in Prime Video's page: press the title's play control, so the detail page starts the player. (On the guide a channel
// was sent to, its row's own Play. Never the Watchlist: its label starts with "Watch" too, and it was what got pressed.)
const PLAY = `(() => {
  const sel = ['a[data-testid="dp-atf-play-button"]', '[data-testid="playButton"]', 'a[data-testid="play-button"]', '.dv-node-dp-play', '[data-testid="station-carousel"] [data-testid="play"]', '[aria-label^="Play" i]', '[aria-label^="Watch" i]:not([aria-label*="watchlist" i])'];
  for (const s of sel) { const e = document.querySelector(s); if (e) { try { e.click(); return 'click'; } catch {} } }
  return 'none';
})()`;
// Run in Prime Video's page before it is recorded: wait for its player to be showing a picture over the whole window.
// Nothing is hidden or moved: the player already fills the window, puts its own controls away, and says so itself when
// an advert is playing (which is wanted on the picture).
const STAGE_ON = `(async () => {
  for (let i = 0; i < 40; i++) {
    const p = document.getElementById('dv-web-player'), v = p && [...p.querySelectorAll('video')].find(x => x.videoWidth);
    if (v && p.getBoundingClientRect().width >= innerWidth - 4) { try { if (v.paused) v.play().catch(() => {}); v.muted = false; } catch {} return true; }
    await new Promise(r => setTimeout(r, 250));
  }
  return false;
})()`;
/** What WATCH said, checked. */
export function watchOf(v) {
  let j = {}; try { j = JSON.parse(v) || {}; } catch {}
  const n = (x) => (Number.isFinite(Number(x)) ? Number(x) : 0);
  return { out: !!j.out, check: !!j.check, has: !!j.has, playing: !!j.playing, t: n(j.t), w: n(j.w), h: n(j.h) };
}
export async function playing() { const it = inst.get(uidNow()); if (!it || !it.cdp) return watchOf(''); try { return watchOf(await evalIn(it, WATCH)); } catch { return watchOf(''); } }
// Moved about with its own seek bar: its video moved by its time alone plays on once, then stands still (seen with the engine's player, 2026-12-07).
const VIDEO = "[...document.querySelectorAll('#dv-web-player video')].filter(x => x.videoWidth).sort((a, b) => b.videoWidth - a.videoWidth)[0]";
// Its player, over the title's page: controls are looked for only in it, never on the page underneath (the page's trailer has a
// subtitles button and a mute button of its own, which were pressed for the player's, 2026-12-07).
const ROOT = "document.getElementById('dv-web-player')";
const moves = seeker({ name: 'Amazon Prime Video', video: VIDEO, byPlayer: true, size: () => SCREEN, root: ROOT });
const cc = subtitler({ name: 'Amazon Prime Video', video: VIDEO, size: () => SCREEN, root: ROOT }); // (its player is never laid over: its controls come up over the picture)
// Its player's own mute: a title that began without a tap of the person's can start muted, and the player keeps that (its button
// said "Unmute" and the vehicle heard nothing, 2026-12-07). Pressed with a real press: a script's click doesn't let a page make sound.
const MUTED = `(() => { const R = ${ROOT}; if (!R) return null; const b = [...R.querySelectorAll('button, [role=button]')].find(e => /^unmute$/i.test((e.getAttribute('aria-label') || '').trim()) && e.getBoundingClientRect().width > 2); if (!b) return null; const r = b.getBoundingClientRect(); return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2 }); })()`;
async function unmute(it) {
  for (const x of [SCREEN.w / 2 - 12, SCREEN.w / 2 + 12]) await it.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(x), y: Math.round(SCREEN.h / 2) }).catch(() => {});
  await sleep(400); // (its controls, the mute among them, come up when the mouse moves)
  let b = null; try { b = JSON.parse(await evalIn(it, MUTED)); } catch {}
  if (!b) return false;
  for (const [method, params] of [...inputOf({ t: 'down', x: b.x, y: b.y }, SCREEN), ...inputOf({ t: 'up', x: b.x, y: b.y }, SCREEN)]) await it.cdp.send(method, params).catch(() => {});
  await it.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(SCREEN.w / 2), y: Math.round(SCREEN.h / 2) }).catch(() => {});
  return true;
}
// Is its player over the whole window, and if not, what is the page and the player's size (for the log)?
const UP = `(() => { const p = ${ROOT}, r = p && p.getBoundingClientRect(); const up = !!r && r.width >= innerWidth - 4 && r.height >= innerHeight * 0.9; return JSON.stringify({ up, page: location.pathname.slice(0, 80), player: r ? [Math.round(r.width), Math.round(r.height)] : null, window: [innerWidth, innerHeight] }); })()`;
// A paused title is kept (not let go after the recording ends, nor taken by a read of the catalogue) until the tab itself is let go.
const held = (it) => !!it.held && Date.now() - it.held < IDLE;
const playingNow = (id) => { const it = inst.get(uidNow()); if (!it || !it.cdp || !it.now || it.now !== String(id)) throw fail('Open the title first.', 409, 'PRIME_IDLE'); it.usedAt = Date.now(); return it; };
/** How the player should treat the title: a film or episode with its length and the place it is at; a live channel or event, live. */
export async function timing(id) {
  const it = inst.get(uidNow());
  if (!it || !it.cdp || it.now !== String(id) || it.onAir) return { live: true, duration: 0, viewOffset: 0 };
  const at = await moves.whereSoon(it);
  return at.dur > 0 ? { live: false, duration: at.dur, viewOffset: at.t } : { live: true, duration: 0, viewOffset: 0 };
}
/** Move the title to `t` seconds: {t} where it went. */
export async function seek(id, t) { return moves.seek(playingNow(id), t); }
/** Play or pause the title (a pause ends the recording; Play asks for it again from there). */
export async function control(id, on) { const it = playingNow(id); it.held = on ? 0 : Date.now(); await moves.play(it, on); return { ok: true }; }
/** The subtitles and audio languages its player offers for the title: {subs, audio, off, how} (lib/subtitles.js). */
export async function subs(id, fresh = false) { return cc.list(playingNow(id), String(id), fresh); }
/** Choose one of them (`kind` 'subs' or 'audio'; `choice` from subs(), or 'off'). */
export async function setSubs(id, kind, choice) { return cc.choose(playingNow(id), String(id), kind, choice); }

/** {signedIn, playing, w, h}: whether this person is signed in, and what the tab is showing. Starts nothing. */
export async function status() {
  const signedIn = prime.signedIn();
  const it = inst.get(uidNow());
  if (!it || !it.cdp) return { signedIn, playing: false, w: 0, h: 0 };
  const w = await playing();
  return { signedIn, playing: w.playing, w: w.w, h: w.h };
}

/** The tallest picture recorded from it (Prime Video's SD picture is never made bigger than this): the player offers nothing above it. */
export const TOP = 540;
/** Open one title in this person's tab and wait for its picture. Returns {ok, w, h} (the playing resolution). `named`: the title as the card tapped for it named it;
 *  `station`: for a live channel ("st-…"), its name, shown under it; `onAir`: a live event (both are marked LIVE in the player). */
export async function open(id, named = '', station = '', onAir = false) {
  id = String(id || '');
  if (!TITLE.test(id)) throw fail('Not an Amazon Prime Video title', 400);
  // (Opened by its id alone, from a phone or Up Next: what the person's pages said of it.)
  const k = known(id) || {};
  if (!named) named = k.t || ''; if (!station) station = k.st || ''; if (!onAir) onAir = !!k.air;
  const timed = log.timer('prime', 'title first picture');
  let it = null;
  try {
    it = await start(instance(uidNow()));
    it.opening = true; // (a read of the catalogue going on behind stops at once: the tab is the title's now)
    it.held = 0;
    clearTimeout(it.parking);
    if (it.endFilm) it.endFilm();
    await browser.use(it.b, 'prime');
    it.usedAt = Date.now();
    timed.step('browser ready');
    const handed = await handIn(it);
    it.handedIn = true;
    timed.step(`sign-in handed in (${handed} cookies)`);
    await go(it, watchUrl(id), 1500);
    let w = watchOf('');
    for (let i = 0; i < 90; i++) { // (up to about 45 s: the page and then the player load)
      w = watchOf(await evalIn(it, WATCH).catch(() => ''));
      if (w.has && w.playing) break;
      if (i > 10 && w.out && await signedOutHere(it)) { endedHere(it); throw fail('Amazon signed you out of Prime Video.', 401, 'PRIME_SIGNED_OUT'); }
      if (i > 10 && w.check) throw fail('Amazon wants to confirm it’s you before this plays. Try again later.', 409, 'PRIME_CHECK');
      if (!w.playing && i > 12 && i % 8 === 7) await evalIn(it, PLAY).catch(() => {}); // (it didn't start by itself: its Play button is pressed)
      await sleep(500);
    }
    if (!(w.has && w.playing)) throw fail('Amazon Prime Video didn’t start this title. Try again.', 502, 'PRIME_NO_PICTURE');
    // (It begins small and sharpens within a few seconds: waited for briefly, so the recording doesn't open on the small picture.)
    for (let i = 0; i < 4 && w.h < 360; i++) { await sleep(500); w = watchOf(await evalIn(it, WATCH).catch(() => '')); }
    await unmute(it).catch(() => false);
    it.now = id; it.grows = null; it.lateFor = ''; it.ending = null; it.nowAt = Date.now(); it.usedAt = Date.now(); it.named = String(named || '').replace(/\s+/g, ' ').trim().slice(0, 200);
    it.station = String(station || '').replace(/\s+/g, ' ').trim().slice(0, 120); it.onAir = !!stationUrl(id) || !!onAir;
    it.bar = null; it.window = null; it.moved = false;
    // (A live one: Prime Video's own bar is read for how far back it can go. It may not be drawn yet with the first picture.)
    for (let i = 0; it.onAir && i < 4 && !(await readBar(it).catch(() => null)); i++) await sleep(600);
    if (it.onAir) timed.step(`its own bar read (${it.window == null ? 'no bar' : `${Math.round(it.window)} s can be gone back`})`);
    for (const p of (it.browses || new Map()).values()) p.at = Math.min(p.at, Date.now() - BROWSE_FOR); // (Continue watching has moved: each page is read again, behind, the next time it is opened)
    timed.end();
    return { ok: true, w: w.w, h: w.h };
  } catch (err) { timed.fail(err); throw err; }
  finally { if (it) it.opening = false; }
}
/** The title being played, as the player's item details show it: {} when none is known. A live channel or event also says
 *  what is on at `at` (ms, now when 0): its programme's name, start and end ({b, e}), and what comes next ({t, b, e}). */
export function info(id, at = 0) {
  const it = inst.get(uidNow());
  if (!it || !it.now || it.now !== String(id)) return {};
  // (A live channel or event: on the air, its channel's name under it, and a LIVE mark in the player.)
  const pic = picUrl('prime', (known(id) || {}).pic || ''); // (its picture, for the phone's Now playing and the vehicle's own card)
  const out = { ...(it.named ? { title: it.named } : {}), ...(it.station ? { station: it.station } : {}), ...(it.onAir ? { onAir: true } : {}), ...(pic ? { thumb: pic, art: pic } : {}) };
  if (!it.onAir) return out;
  // (A channel's programmes are its guide's, as read for our pages: the tab is not read for them. Failing that, and for an
  //  event, what Prime Video's own bar said when it was opened.)
  const when = Number(at) > 0 ? Number(at) : Date.now();
  const p = (stationUrl(id) && programmeAt(airsOf(it, String(id)), when)) || barProg(it, when);
  return { ...out, guided: true, ...(p ? { title: p.title || out.title, prog: p.prog, next: p.next } : {}) };
}
// Every programme known for a channel: wherever it was seen in a guide or a live page read for this person.
function airsOf(it, id) {
  const all = [];
  const take = (s) => { if (s && s.id === id && Array.isArray(s.airs)) all.push(...s.airs); };
  for (const g of (it.guides || new Map()).values()) for (const page of g.pages) page.forEach(take);
  for (const l of (it.lives || new Map()).values()) {
    (l.featured || []).forEach(take);
    for (const r of [...(l.rows || []), ...(l.parts || []).flat()]) if (r && r.kind === 'station') (r.items || []).forEach(take);
  }
  return all;
}
// The programme as Prime Video's own bar showed it (its length, and how far into it the picture was), when `when` is in it.
function barProg(it, when) {
  const b = it.bar;
  if (!b || !b.prog || when < b.prog.b || when >= b.prog.e) return null;
  return { title: b.title || it.named, prog: b.prog, next: b.next ? { t: b.next } : null };
}
/** The player was closed: the title stops. */
export function leave() { const it = inst.get(uidNow()); if (!it) return; if (it.endFilm) it.endFilm(); it.now = ''; it.held = 0; park(it); }

// ---- Going back in a live channel or event ------------------------------------------------------
// Prime Video's own player decides, channel by channel (seen 2026-12-08). Its bar is the programme, with the part that
// can be gone back to drawn on it: about the last hour on some channels (LiveNOW from FOX: 59.5 min, sliding along with
// live, whenever the channel was opened), none on others (NFL Channel, ABC News Live: back, pause and forward greyed
// out, nothing drawn). Back is also greyed out while an advert break is on at live. Its controls are there only while
// the mouse has just moved (about 2 s), so each read moves the mouse first and the recording waits for them to go.
// It is moved with its own controls only: Go Live, back and forward 10 s, and a click on its bar (a click outside the part
// drawn is ignored by it). Setting the video's clock directly also moves it, even where Prime Video greys going back out,
// and once out of reach it stalls the player for good: that is never done.
// Run in Prime Video's page, its controls showing: what its bar says. JSON text; '' with no player.
const BAR = `(() => {
  const p = document.getElementById('dv-web-player');
  if (!p) return '';
  const txt = (sel) => { const e = p.querySelector(sel); return e ? e.textContent.trim() : ''; };
  const nx = [...p.querySelectorAll('span')].find(e => /^next up:?$/i.test(e.textContent.trim()));
  const out = { title: txt('.atvwebplayersdk-title-text'), next: nx && nx.nextElementSibling ? nx.nextElementSibling.textContent.trim() : '' };
  const s = [...p.querySelectorAll('input[type="range"]')].sort((a, b) => b.getBoundingClientRect().width - a.getBoundingClientRect().width)[0];
  if (!s) return JSON.stringify(out);
  const r = s.getBoundingClientRect();
  const spans = [...s.parentElement.children].filter(e => e !== s && /width:/.test(e.getAttribute('style') || '')).map(e => [parseFloat(e.style.left), parseFloat(e.style.width)]);
  let row = s; for (let i = 0; i < 8 && row && row.getBoundingClientRect().width < r.width + 40; i++) row = row.parentElement;
  const leaves = row ? [...row.querySelectorAll('div, span')].filter(e => !e.children.length) : [];
  const times = leaves.filter(e => /^\\d{1,2}(:\\d\\d){1,2}$/.test(e.textContent.trim())).map(e => e.textContent.trim());
  const mark = leaves.find(e => e.textContent.trim() === 'LIVE' && /left:/.test(e.getAttribute('style') || ''));
  const btn = (re) => { const b = [...p.querySelectorAll('button')].find(b => re.test(b.getAttribute('aria-label') || b.textContent.trim())); return b ? (b.disabled ? 'off' : 'on') : ''; };
  return JSON.stringify({ ...out, val: Number(s.value), max: Number(s.max), spans, times, mark: mark ? parseFloat(mark.style.left) : null, x: r.left, y: r.top + r.height / 2, w: r.width, back: btn(/^skip back/i), fwd: btn(/^skip forward/i), live: btn(/^go live$/i) });
})()`;
// Run in Prime Video's page, its controls showing: press one of them (back, fwd or live), if it is there and not greyed out.
const PRESS = (which) => `(() => { const re = ${({ back: '/^skip back/i', fwd: '/^skip forward/i', live: '/^go live$/i' })[which] || '/^$/'};
  const b = [...document.querySelectorAll('#dv-web-player button')].find(b => re.test(b.getAttribute('aria-label') || b.textContent.trim()));
  if (!b || b.disabled) return false; b.click(); return true; })()`;
// Run in Prime Video's page: are its controls put away?
const SHOWN = `!!document.querySelector('#dv-web-player button')`;
const hms = (t) => String(t).split(':').reduce((a, x) => a * 60 + Number(x), 0);
/** What BAR said, checked: {title, next} and, where its bar was there, {bar: true, len (the programme, s), into (how far into
 *  it the picture is, s), behind (s behind its live), back (how far behind its live it can go, s), pct, live, start (the
 *  picture, live and the earliest reachable, as % of the bar), x, y, w (the bar on the page), can: {back, fwd, live}}. */
export function barOf(v) {
  let j = null; try { j = JSON.parse(v); } catch {}
  if (!j || typeof j !== 'object') return null;
  const s = (x) => (typeof x === 'string' ? x.replace(/\s+/g, ' ').trim().slice(0, 200) : '');
  const out = { title: s(j.title), next: s(j.next), bar: false };
  const times = Array.isArray(j.times) ? j.times.filter(t => typeof t === 'string' && /^\d{1,2}(:\d\d){1,2}$/.test(t)) : [];
  const val = Number(j.val), max = Number(j.max) || 100;
  if (!Number.isFinite(val) || times.length < 2) return out;
  // (Its first time is how far into the programme the picture is, its last how much is left after it.)
  const into = hms(times[0]), len = into + hms(times[times.length - 1]);
  if (!(len >= 60 && len <= 24 * 3600)) return out;
  const pct = Math.max(0, Math.min(100, val / max * 100));
  const spans = (Array.isArray(j.spans) ? j.spans : []).filter(x => Array.isArray(x) && x.every(Number.isFinite) && x[0] >= 0 && x[1] >= 0 && x[0] + x[1] <= 100.5);
  // (Behind live, live is its LIVE mark on the bar; at live, the picture itself. What can be gone back to is drawn on the
  //  bar from its earliest point; nothing is drawn where it can't go back at all.)
  const mark = Number(j.mark), live = Number.isFinite(mark) && j.mark !== null && mark > pct && mark <= 100 ? mark : pct;
  const start = spans.length ? Math.min(live, ...spans.map(x => x[0])) : live;
  const n = (x) => (Number.isFinite(Number(x)) ? Number(x) : 0), on = (x) => x === 'on';
  return { ...out, bar: true, len, into, behind: (live - pct) / 100 * len, back: (live - start) / 100 * len, pct, live, start,
    x: n(j.x), y: n(j.y), w: n(j.w), can: { back: on(j.back), fwd: on(j.fwd), live: on(j.live) } };
}
const mouse = async (it, type, x, y) => it.cdp.send('Input.dispatchMouseEvent', { type, x: Math.round(x), y: Math.round(y), ...(type === 'mouseMoved' ? {} : { button: 'left', clickCount: 1 }) });
// Prime Video's controls brought up, as a moved mouse does.
async function wake(it) { await mouse(it, 'mouseMoved', 600, 300); await sleep(60); await mouse(it, 'mouseMoved', 612, 312); await sleep(250); }
/** Read Prime Video's own bar (its controls are brought up for it), and keep what it says of the programme and how far back
 *  it can go. Null when there is no bar. */
async function readBar(it) {
  await wake(it);
  const b = barOf(await evalIn(it, BAR).catch(() => ''));
  if (!b || !b.bar) return null;
  const at = Date.now() - (b.behind + b.into) * 1000;
  it.bar = { title: b.title, next: b.next, prog: { b: Math.round(at), e: Math.round(at + b.len * 1000) } };
  it.window = b.back;
  return b;
}
/** Move the channel to `want` seconds behind its live with Prime Video's own controls; answers how far behind it is then. */
async function place(it, want) {
  let b = await readBar(it);
  if (!b) return 0;
  const d = Math.min(want, b.back - 30) - b.behind; // (never to the very edge: it moves on with live)
  if (want < 4) {
    if (b.behind < 4) return b.behind;
    if (!(b.can.live && await evalIn(it, PRESS('live')).catch(() => false))) return b.behind;
  } else if (b.back < 60 || Math.abs(d) < 8) return b.behind;
  else if (Math.abs(d) <= 45) {
    // (A few seconds: its back or forward 10 s, a press at a time. Pressed quickly it takes only the first.)
    const which = d > 0 ? 'back' : 'fwd';
    for (let i = Math.round(Math.abs(d) / 10); i > 0; i--) { await wake(it); if (!(await evalIn(it, PRESS(which)).catch(() => false))) break; if (i > 1) await sleep(600); }
  } else {
    // (Further: a click on its bar where that is, as a finger would.)
    const to = b.live - (b.behind + d) / b.len * 100, x = b.x + to / 100 * b.w;
    await wake(it); await mouse(it, 'mouseMoved', x, b.y); await mouse(it, 'mousePressed', x, b.y); await mouse(it, 'mouseReleased', x, b.y);
  }
  let last = -1;
  for (let i = 0; i < 24; i++) { // (up to about 10 s for the picture there)
    await sleep(400);
    const w = watchOf(await evalIn(it, WATCH).catch(() => ''));
    if (w.playing && last >= 0 && w.t > last + 0.1) break;
    last = w.t;
  }
  b = await readBar(it);
  it.moved = !!b && b.behind >= 4;
  return b ? b.behind : 0;
}
// Wait (up to about 4 s) for Prime Video's controls to be put away, so they aren't in the picture recorded.
async function tidy(it) { for (let i = 0; i < 16 && await evalIn(it, SHOWN).catch(() => false); i++) await sleep(250); }

let first = '', firstAt = 0; // (the way of recording that worked, once one has had to be given up, and when)
// What a recording does first, for the vehicle's player (stream) or a multi-view's tile (hold), in one place: any recording
// before it ended, a film moved to `want` (a live channel or event to `behind` seconds behind its live, with Prime Video's
// own controls, which are then let go), its player over the window, unmuted, and watched for staying so. `rec` is the
// recording's: {tile (a multi-view's), cut() (the title taken from it: another recording, the tab put away or let go),
// bind(end) (what else ends it), ended() (what goes with it), gone() (its asker went meanwhile)}. Answers {at, behind, dvr,
// end, over()} (end: nothing recorded, the title let go a little later unless asked for again), or null when it was ended
// meanwhile. While a tile has the tab (`it.tile`, said at once) a recording for a screen is refused.
const QUIET_TIMER = { step() {}, end() {}, fail() {} };
const inTile = () => fail('Amazon Prime Video is playing in the multi-view.', 409, 'IN_TILE');
async function prepare(it, rec, { want, behindWanted = 0 }, timer = QUIET_TIMER) {
  if (!rec.tile && it.tile) throw inTile();
  if (rec.tile) it.tile = true;
  try {
    clearTimeout(it.parking);
    await browser.use(it.b, 'prime');
    if (!rec.tile && it.tile) throw inTile();
    if (it.endFilm) it.endFilm(); // (one recording at a time)
    let over = false, watchUp = null, unwatch = () => {};
    const end = () => {
      if (over) return;
      over = true;
      clearInterval(watchUp); unwatch();
      if (it.endFilm === cut) it.endFilm = null;
      if (rec.tile) it.tile = false;
      if (rec.ended) rec.ended();
      if (it.tile) return; // (a tile has the tab now)
      it.usedAt = Date.now(); it.nowAt = Date.now(); // (no read of the catalogue takes the tab while the title may be asked for again)
      it.filming = false;
      // (Nothing asked for again within a little while, a change of quality or a reconnection: the title is let go.)
      clearTimeout(it.parking); it.parking = setTimeout(() => { if (!it.filming && !held(it)) { it.now = ''; park(it); } }, 25000); it.parking.unref();
    };
    const cut = (why) => { end(); rec.cut(why); };
    // (A film or episode is recorded from the place asked for, with its length; a live channel or event, live.)
    let at = { t: 0, dur: 0 };
    if (!it.onAir) {
      at = await moves.whereSoon(it);
      if (at.dur > 0 && want >= 0 && Math.abs(want - at.t) > 4 && want < at.dur - 1) at = { ...at, ...(await moves.seek(it, want).catch(() => ({}))) };
      await moves.backToLive(it, it.now, at);
    }
    if (rec.gone()) { end(); return null; } // (the vehicle went while the place was found)
    it.held = 0;
    rec.bind(end);
    it.filming = true; it.nowAt = Date.now();
    const full = await it.cdp.send('Runtime.evaluate', { awaitPromise: true, returnByValue: true, expression: STAGE_ON }).then(r => !!(r.result || {}).value, () => false);
    if (over) return null;
    if (!full) { end(); throw fail('Amazon Prime Video’s picture couldn’t be shown. Try again.', 502, 'PRIME_STAGE'); }
    it.endFilm = cut;
    if (!rec.tile && !it.onAir) unwatch = endWatch(it, () => moves.where(it), cut);
    await evalIn(it, NO_TIPS).catch(() => {});
    if (await unmute(it).catch(() => false)) console.warn('Amazon Prime Video: its player was muted; its Unmute was pressed');
    timer.step('picture framed');
    // A live channel or event: moved to where it was asked for (the bar is read again only when it has to be), and Prime
    // Video's controls let go before the recording starts.
    let behind = 0;
    if (it.onAir) {
      const back = Math.max(0, Math.min(Number(behindWanted) || 0, 6 * 3600));
      if (back >= 4 || it.moved || it.window == null) behind = await place(it, back).catch(() => 0);
      if (over) return null;
      await tidy(it);
      if (over) return null;
      if (behind >= 4) timer.step(`${Math.round(behind)} s behind live`);
    }
    const dvr = it.onAir && it.window >= 90 ? Math.round(it.window) : 0;
    // (Said once a recording, when its player stops covering the window: what is recorded then is the title's page, not the title.)
    let told = false;
    watchUp = setInterval(async () => {
      if (over || !it.cdp) { clearInterval(watchUp); return; }
      if (told || it.seeking) return;
      let u = {}; try { u = JSON.parse(await evalIn(it, UP)) || {}; } catch {}
      if (u.up === false) { told = true; console.warn(`Amazon Prime Video: its player isn’t over the window while recorded (${JSON.stringify(u)})`); }
    }, 3000);
    watchUp.unref();
    return { at, behind, dvr, end, over: () => over };
  } catch (err) {
    // (A tile that didn't take it: and a recording that ended as it began, which left the page to the tile, put back too.)
    if (rec.tile) { it.tile = false; if (!it.endFilm) { it.filming = false; } }
    throw err;
  }
}

/** A multi-view's tile takes the title open in the tab (`id`; lib/multiview/services.js): readied as a recording is
 *  (prepare), a film from second `at` when it is a number, a live channel or event at its live, and kept so until
 *  release(). `lost()`: the title was taken from it. Answers what the tile records and steers it by (a live one: toLive;
 *  its pause and moves are its films' only, as its own player has them). */
export async function hold({ id, at: want, lost = () => {} } = {}) {
  const it = inst.get(uidNow());
  if (!it || !it.cdp || it.now !== String(id)) throw fail('Open the title first.', 409, 'PRIME_IDLE');
  const film = await prepare(it, { tile: true, cut: (why) => lost(why), bind: () => {}, gone: () => false }, { want: Number(want) });
  if (!film) throw fail('Amazon Prime Video stopped.', 409, 'PRIME_IDLE');
  const live = !(film.at.dur > 0), i = info(id);
  return { display: it.display, sink: it.sink, size: { ...PIXELS }, at: { t: live ? 0 : Number(film.at.t) || 0, dur: live ? 0 : Number(film.at.dur) || 0 }, live, title: i.title || '', art: i.art || '',
    where: async () => { const w = watchOf(await evalIn(it, WATCH).catch(() => '')); if (live) return { has: w.has, playing: w.playing, t: 0, dur: 0, title: info(id).title || '' }; return { ...(await moves.where(it)), title: info(id).title || '' }; },
    play: async (on) => { if (live) return; it.held = on ? 0 : Date.now(); await moves.play(it, on); }, seek: (t) => (live ? null : moves.seek(it, t)),
    toLive: async () => { if (!live) return; await place(it, 0).catch(() => 0); await tidy(it); },
    release: async () => film.end() };
}

/** Has the title that was recorded finished (lib/seek.js endingOf)? {over}: asked by the player as its recording ends. */
export function finished() { const it = inst.get(uidNow()); return { over: !!(it && it.ending && it.ending.over) }; }
/** Record what the tab is playing to the vehicle's player (fragmented MP4, picture and sound). Always live; a live channel
 *  or event from `behind` seconds behind its live, where Prime Video's own player lets it go back. */
export async function stream(req, res, id) {
  const it = inst.get(uidNow());
  if (!it || !it.cdp || it.now !== String(id)) throw fail('Open the title first.', 409, 'PRIME_IDLE');
  const firstPicture = log.timer('prime', 'recording first picture');
  // Prime Video on Linux only ever delivers about 540p (software Widevine L3 is held to SD, confirmed
  // 2026-12-07), so never record taller than that: anything more would only upscale an SD picture.
  const q = Number(req.query.q), h = Math.min(TOP, PIXELS.h, HEIGHTS.includes(q) ? q : PIXELS.h);
  let enc = null;
  const film = await prepare(it, {
    cut: () => { if (!res.headersSent && !res.destroyed) res.status(409).json({ error: 'Stopped' }); else if (!res.destroyed) res.end(); },
    bind: (end) => res.on('close', end), gone: () => res.destroyed,
    ended: () => { if (enc) { const e = enc; try { e.kill('SIGTERM'); } catch {} setTimeout(() => { try { e.kill('SIGKILL'); } catch {} }, 3000).unref(); } },
  }, { want: Number(req.query.t), behindWanted: req.query.behind }, firstPicture);
  if (!film) return;
  const { at, behind, dvr, end } = film, over = film.over;
  const record = (encoder) => {
    const wall0 = (Date.now() / 1000).toFixed(3), v = filmArgs(encoder, h, wall0, kbpsFor(h, settings));
    let said = '', sent = false;
    it.rec = null;
    enc = spawn(settings.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-copyts', '-progress', 'pipe:2', '-stats_period', '2', ...v.pre,
      '-thread_queue_size', '512', '-f', 'x11grab', '-framerate', String(v.fps), '-video_size', `${PIXELS.w}x${PIXELS.h}`, '-draw_mouse', '0', '-i', it.display,
      '-thread_queue_size', '512', '-f', 'pulse', '-i', `${it.sink}.monitor`,
      ...v.enc, '-af', `asetpts=(T-${wall0})/TB`, '-c:a', 'aac', '-b:a', '256k', '-ac', '2', '-ar', '48000',
      '-output_ts_offset', (at.dur > 0 ? at.t : 0).toFixed(3), '-avoid_negative_ts', 'disabled',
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
      // (a film: its length and where it starts, for the time bar; a channel or event: live, with how far back it can go)
      const film = at.dur > 0;
      res.status(200).set({ 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no', 'X-Video': `prime:${encoder}`, 'X-Live': film ? '0' : '1', 'X-Dvr': film ? '0' : String(dvr), 'X-Behind': String(!film && dvr ? Math.round(behind) : 0), 'X-Duration': String(film ? at.dur : 0), 'X-Start': String(film ? at.t : 0), 'X-Height': String(h), 'X-Realtime': '1' });
      res.write(chunk);
      tap(req, res, chunk, me.stdout); // (a rear screen following this vehicle's front: lib/mirror.js)
      me.stdout.pipe(res);
    });
    me.on('close', (code) => {
      if (over()) return;
      const next = encoder === 'h264_vaapi' ? 'h264_vaapi:qp' : 'libx264';
      if (!sent && encoder !== 'libx264') { console.warn(`Amazon Prime Video: ${encoder} didn’t start (${said.trim().split('\n').pop().slice(0, 160)}); trying ${next}.`); first = next; firstAt = Date.now(); return record(next); }
      if (code && said) console.warn(`Amazon Prime Video: ${said.trim().split('\n').pop().slice(0, 200)}`);
      end();
      if (!res.headersSent && !res.destroyed) res.status(502).json({ error: 'Amazon Prime Video’s picture didn’t come. Try again.', ref: log.fail({ svc: 'prime', op: 'title', error: `the recording ended with no picture sent (${encoder})`, detail: said.trim().split('\n').pop() }) }); else if (!res.destroyed) res.end();
    });
  };
  if (first && Date.now() - firstAt > 30 * 60e3) first = '';
  record(first || (['h264_vaapi', 'h264_nvenc'].includes(settings.encoder) ? settings.encoder : 'libx264'));
}

// ---- The catalogue as data, for TesFlix's own pages of it (lib/prime-home.js) --------------------
// Prime Video's catalogue pages carry their first rows in the page's own data, and ask for the rest from inside the page
// as it is scrolled; both are read the same way here, in the background, without taking the person's screen or sound
// (open() is the only thing that does that). What is read is kept a short while per person and page, and read again
// behind when it gets on, so the page opens at once and still freshens. Prime Video's own addresses for the next rows
// and for a row's own page stay here: the page of ours is told a page number or a short id of ours, never them.
const PAGES = { home: '/', movie: '/movie/', tv: '/tv/' };
const siteUrl = (p) => `https://www.primevideo.com${p}`;
const BROWSE_FOR = 5 * 60e3;   // what was read is fresh for this long
const BROWSE_OLD = 90 * 60e3;  // …and still shown, while it is read again behind, for this long
const MAX_PAGES = 8;           // a page of ours is let grow to this many of Prime Video's parts…
const MAX_ROWS = 200;          // …and this many rows
// Busy with something a read must not disturb: a title opening or being recorded, or one opened in the last minute (its
// recording is about to be asked for). A title left open with nothing recording is let go after that.
const busy = (it) => !!(it.opening || it.filming || held(it) || (it.now && Date.now() - (it.nowAt || 0) < 60e3));
browser.onUsing('prime', (uid) => { const it = inst.get(uid); return !!it && busy(it); }); // (another service's read may take the screen from Prime Video only when it is idle)
// One read of the tab at a time (there is the one tab): `fn` is run once the one before it is done.
async function oneRead(it, fn) {
  while (it.reading) await it.reading.catch(() => {});
  it.reading = (async () => fn())();
  try { return await it.reading; } finally { it.reading = null; }
}
const onSite = async (it) => { try { return String(await evalIn(it, 'location.hostname')) === 'www.primevideo.com'; } catch { return false; } };

// Load a Prime Video page and read its rows (lib/prime-home.js pageOf). The data is in the page's DOM JSON, so a
// background read (the tab need not be in front) usually works; if it comes back with nothing, the tab is brought up once
// and the page read again, as Netflix's pages that must render are.
async function readPage(it, path, js = HOME_JS) {
  if (!it.handedIn) { try { await handIn(it); it.handedIn = true; } catch { return null; } }
  let data = await loadRows(it, path, js);
  if (!data && !busy(it) && !it.out) {
    // (Nothing read in the background: hand the sign-in in again in case it lapsed, bring the tab up unless another of the
    //  person's services is being seen or heard (lib/browser.js mayTake), and read once more.)
    try { await handIn(it); it.handedIn = true; } catch {}
    if (browser.mayTake(it.b, 'prime')) await browser.use(it.b, 'prime').catch(() => {}); // (never over another service being seen or heard: a recording of it would end)
    data = await loadRows(it, path, js);
  }
  return data;
}
async function loadRows(it, path, js = HOME_JS) {
  if (busy(it)) return null;
  it.now = ''; // (the tab leaves any title it was left on)
  await go(it, siteUrl(path), 0);
  for (let i = 0; i < 40; i++) { // (up to about 12 s for the page to carry its data)
    await sleep(i ? 300 : 200);
    if (busy(it)) return null;
    const raw = await evalIn(it, js).catch(() => null);
    // (Signed out, Prime Video's page still carries rows, a visitor's: the page is asked first whether Amazon took the sign-in.)
    if (raw) { if (await signedOutHere(it)) { endedHere(it); return null; } return raw; }
  }
  if (!busy(it) && await signedOutHere(it)) endedHere(it);
  return null;
}
// Run a script that asks Prime Video's own service from inside its page; the tab is on one of Prime Video's pages first
// (`path`: the one to load when it isn't). The script's JSON text, or null.
async function askIn(it, js, path) {
  if (busy(it)) return null;
  if (!(await onSite(it))) { const raw = await readPage(it, path); if (!raw || busy(it)) return null; }
  it.usedAt = Date.now();
  return await evalIn(it, js).catch(() => null);
}

// A row's own page (See more) is given to our page as a short id of ours, kept with Prime Video's address for it.
const rowId = (url) => `r${crypto.createHash('sha1').update(url).digest('hex').slice(0, 16)}`;
function withIds(it, rows) {
  rowsNamed(it.uid, rows); // (every row given to a page of ours passes here: its titles' names are kept)
  const ids = it.rowIds || (it.rowIds = new Map());
  return rows.map(r => {
    const out = { title: r.title, kind: r.kind, items: r.items };
    if (r.more) { const id = rowId(r.more); ids.delete(id); ids.set(id, { url: r.more, title: r.title }); out.more = id; }
    if (ids.size > 400) ids.delete(ids.keys().next().value);
    return out;
  });
}
// Genres are kept per person by title (the featured titles carry none of their own: they are found in rows read since).
function noteGenres(it, raw) {
  try { const j = typeof raw === 'string' ? JSON.parse(raw) : raw; const g = it.genres || (it.genres = new Map()); for (const [k, v] of genresOf(j && j.containers)) { g.delete(k); g.set(k, v); } while (g.size > 3000) g.delete(g.keys().next().value); } catch {}
}
const withGenres = (it, featured) => featured.map(f => { const g = !f.genres.length && genresFor(it.genres, f); return g ? { ...f, genres: g } : f; });

// What is kept of one of the person's pages: the first answer and each further part read, the address of the next part,
// and the names of the rows given (a row Prime Video gives twice is drawn once).
function firstOf(it, tab, raw) {
  noteGenres(it, raw);
  const seen = new Set(), d = pageOf(raw, seen);
  if (!d || (!d.featured.length && !d.rows.length)) return null;
  remember(it.uid, d.featured);
  const page = { at: Date.now(), featured: d.featured, rows: withIds(it, d.rows), parts: [], next: d.next, seen, count: d.rows.length };
  (it.browses || (it.browses = new Map())).set(tab, page);
  return page;
}
// Is there a part after part `i` (1 the first answer): one read already, or one Prime Video still has and the caps allow?
const further = (p, i) => i < p.parts.length + 1 || (!!p.next && p.parts.length + 1 < MAX_PAGES && p.count < MAX_ROWS);
const answer = (it, p) => ({ featured: withGenres(it, p.featured), rows: p.rows, more: further(p, 1) });

// Nothing could be read and nothing is kept: said as `wait` (the page asks again by itself, and never shows it as an empty
// Prime Video), and noted for the Admin page when no title is the reason, at most once in five minutes for a person.
async function unread(it, tab) {
  if (!busy(it) && Date.now() - (it.unreadAt || 0) > 5 * 60e3) {
    it.unreadAt = Date.now();
    let f = {}; try { f = JSON.parse(await evalIn(it, FACTS_JS)) || {}; } catch {}
    log.fail({ svc: 'prime', op: 'catalogue', error: 'Prime Video: catalogue empty', detail: factsOf(it, tab, f) }); // (the same title every time: lib/tickets.js keeps one ticket for it, the facts go with each time)
  }
  return { wait: true };
}
// Run in Prime Video's page: where it is (the path only) and what it carries, for the Admin page. Fixed words and numbers only.
const FACTS_JS = `(() => JSON.stringify({ h: location.hostname, p: location.pathname.slice(0, 60), data: !!document.getElementById('dv-web-page-hydration-data'), signIn: !!document.querySelector('a[data-testid="pv-nav-sign-in"]'), shown: document.visibilityState === 'visible' }))()`;
/** What the Admin page is told of a read that came to nothing, on one line: how long the browser had been up, the page asked
 *  for and where the tab was, whether that page carried its rows' data, whether it was in front, and Amazon's Sign In. */
export function factsOf(it, tab, f) {
  const up = it.b && it.b.at ? `${Math.round((Date.now() - it.b.at) / 1000)} s` : 'not known';
  const at = f && f.h === 'www.primevideo.com' ? String(f.p || '/').slice(0, 60) : f && f.h ? 'not Prime Video’s' : 'not known';
  return `browser up ${up}; page ${tab}; tab on ${at}${f && f.shown === false ? ', behind another service’s' : ''}; its rows’ data: ${f && f.data ? 'there, no rows read' : 'not there'}; sign-in: ${f && f.signIn ? 'Amazon’s Sign In shown' : 'no Sign In shown'}`;
}
/** One of this person's Prime Video pages (home, movie, tv): {signedIn: false} when they aren't signed in, else
 *  {signedIn: true, featured, rows, more}: its first part, `more` while there are further parts to ask for (more()).
 *  Reads in the background; never while a title is opening, open or being recorded (what was read last is given then). */
export async function browse(tab = 'home', fresh = false) {
  fresh = fresh || who.fresh(); // (pulled down to refresh)
  if (LIVE[tab]) return browseLive(tab, fresh);
  if (!PAGES[tab]) tab = 'home';
  if (!prime.signedIn()) return { signedIn: false };
  const it = await start(instance(uidNow()));
  it.usedAt = Date.now();
  it.browses = it.browses || new Map();
  const kept = it.browses.get(tab), age = kept ? Date.now() - kept.at : Infinity;
  if (kept && !fresh && age < BROWSE_OLD) {
    if (age > BROWSE_FOR && !it.reading && !busy(it)) browse(tab, true).catch(() => {}); // (getting on: read again behind for next time)
    return { signedIn: true, ...answer(it, kept) };
  }
  const page = await oneRead(it, async () => {
    const again = it.browses.get(tab);
    if (again && Date.now() - again.at < (fresh ? 20e3 : BROWSE_FOR)) return again;
    const raw = await readPage(it, PAGES[tab]);
    const p = raw && firstOf(it, tab, raw);
    // (The featured titles carry no genres of their own: where none is known for one yet, Prime Video's next part, whose
    //  rows name them, is read before answering. It is kept for when the page is scrolled to it.)
    if (p && p.next && p.featured.some(f => !f.genres.length && !genresFor(it.genres, f))) await readPart(it, tab, p).catch(() => false);
    return p || again || null;
  });
  if (it.out || !prime.signedIn()) return { signedIn: false }; // (Amazon ended the sign-in while the page was read: its sign-in page, not a wait)
  if (!page) return { signedIn: true, featured: [], rows: [], more: false, ...(await unread(it, tab)) };
  // (Prime Video's next part read ahead, behind: it is there when the page is scrolled to it, and its rows name the
  //  genres of the featured titles.)
  if (page.next && !page.parts.length && !fresh) setTimeout(() => more(tab, 2).catch(() => {}), 50);
  return { signedIn: true, ...answer(it, page) };
}

/** The next part of one of this person's pages: {signedIn, page, rows, more, genres}. `page` is the part given (2 for the
 *  first further part); `rows` the new rows (none repeated); `genres` the featured titles' genres found so far. With a
 *  title opening, open or recording nothing is read: {rows: [], more: true, wait: true}, to be asked again later. */
export async function more(tab = 'home', n = 2) {
  if (LIVE[tab]) return moreLive(tab, n);
  if (!PAGES[tab]) tab = 'home';
  if (!prime.signedIn()) return { signedIn: false };
  n = Math.max(2, Math.min(MAX_PAGES, Math.floor(Number(n)) || 2));
  const it = await start(instance(uidNow()));
  it.usedAt = Date.now();
  const out = (p, i) => ({ signedIn: true, page: i, rows: p.parts[i - 2] || [], more: further(p, i), genres: Object.fromEntries(withGenres(it, p.featured).filter(f => f.genres.length).map(f => [f.id, f.genres])) });
  const page = (it.browses || new Map()).get(tab);
  if (!page) return { signedIn: true, page: n, rows: [], more: false };
  if (n - 2 < page.parts.length) return out(page, n); // (read already)
  return await oneRead(it, async () => {
    const p = (it.browses || new Map()).get(tab);
    if (!p) return { signedIn: true, page: n, rows: [], more: false };
    const i = p.parts.length + 2; // (the next part to read, whichever was asked: parts come in order)
    if (n < i) return out(p, n);
    if (!further(p, i - 1)) return { ...out(p, i), more: false };
    if (!(await readPart(it, tab, p))) return { signedIn: true, page: i, rows: [], more: true, wait: true };
    return out(p, i);
  });
}
// Read the next part of a page (inside oneRead): its rows kept with the page's; false when it couldn't be read just now.
async function readPart(it, tab, p) {
  const raw = await askIn(it, moreJs(p.next), PAGES[tab]);
  if (!raw) return false;
  noteGenres(it, raw);
  const d = pageOf(raw, p.seen);
  if (!d) return false;
  const rows = withIds(it, d.rows.filter(r => r.kind !== 'cw').slice(0, MAX_ROWS - p.count));
  p.parts.push(rows); p.count += rows.length; p.next = d.next;
  return true;
}

/** One row's own page (See more), by the short id its row was given: {signedIn, title, kind, items, page, more}. Its next
 *  titles with `n` 2, 3…, as Prime Video's own page asks for them as it is scrolled. Kept a while as the pages are. */
export async function row(id, n = 1) {
  if (!prime.signedIn()) return { signedIn: false };
  n = Math.max(1, Math.min(12, Math.floor(Number(n)) || 1));
  const it = await start(instance(uidNow()));
  it.usedAt = Date.now();
  const known = (it.rowIds || new Map()).get(String(id || ''));
  if (!known) throw fail('That row of Prime Video’s isn’t here any more. Go back and open it again.', 404, 'PRIME_ROW');
  const grids = it.grids || (it.grids = new Map());
  const out = (g, i) => ({ signedIn: true, title: g.title || known.title, kind: g.kind, items: g.parts[i - 1] || [], page: i, more: i < g.parts.length || (!!g.next && g.had.size < 400) });
  const had = grids.get(id);
  if (had && !who.fresh() && Date.now() - had.at < BROWSE_FOR && n - 1 < had.parts.length) return out(had, n);
  return await oneRead(it, async () => {
    let g = grids.get(id);
    if (!g || Date.now() - g.at >= BROWSE_FOR) {
      if (n > 1) return { signedIn: true, title: known.title, kind: 'wide', items: [], page: n, more: false };
      const d = gridOf(await askIn(it, gridJs(known.url), PAGES.home));
      if (!d) throw fail('Prime Video didn’t answer. Try again in a moment.', 502, 'PRIME_ROW_READ');
      remember(it.uid, d.items);
      g = { at: Date.now(), title: d.title || known.title, kind: d.kind, parts: [d.items], next: d.next, had: new Set(d.items.map(x => x.id)) };
      grids.set(id, g);
      if (grids.size > 20) grids.delete(grids.keys().next().value);
      return out(g, 1);
    }
    const i = g.parts.length + 1;
    if (n < i) return out(g, n);
    if (!g.next) return { ...out(g, i), more: false };
    const raw = await askIn(it, gridMoreJs(g.next), PAGES.home);
    if (!raw) return { signedIn: true, title: g.title, kind: g.kind, items: [], page: i, more: true, wait: true };
    const d = gridMoreOf(raw, g.had, g.kind);
    remember(it.uid, d.items);
    g.parts.push(d.items); g.next = d.items.length ? d.next : null; // (nothing new in a part: the grid is taken as whole)
    return out(g, i);
  });
}

/** Titles Prime Video finds for these words: {signedIn, rows}. (Only the newest search is answered.) */
export async function search(q) {
  q = String(q || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!prime.signedIn()) return { signedIn: false };
  if (!q) return { signedIn: true, rows: [] };
  const it = await start(instance(uidNow()));
  it.usedAt = Date.now();
  const seq = it.searching = (it.searching || 0) + 1;
  while (it.reading) await it.reading.catch(() => {});
  if (seq !== it.searching) return { signedIn: true, rows: [], old: true }; // (typed on since)
  if (busy(it)) return { signedIn: true, rows: [], busy: true };
  const raw = await oneRead(it, () => readPage(it, `/search/?phrase=${encodeURIComponent(q)}`));
  const d = raw && pageOf(raw);
  return { signedIn: true, rows: d ? withIds(it, d.rows.filter(r => r.kind !== 'cw')) : [], ...(raw ? {} : { busy: busy(it) }) };
}

// ---- Prime Video's live pages (lib/prime-live.js): Sports, News, and Live TV with its guide ------------------------
// Read as the catalogue pages are (one read at a time, never while a title is opening, open or being recorded), and kept a
// shorter while: what is on changes. The guide's channels are kept per category chip, a part at a time as the guide is
// scrolled down; the chips' addresses and the guide's paging values stay here (the page of ours is told the chip's short id).
const LIVE = { sports: '/sports', news: '/news', live: '/livetv' };
const LIVE_FOR = 60e3;        // what was read is fresh for this long (an event's LIVE mark must not outlast the event by much)
const LIVE_OLD = 3 * 60e3;    // …and still shown, while it is read again behind, for this long
const GUIDE_MAX = 300;        // channels in one category's guide, at most
const CHIP = /^[a-z0-9_-]{1,40}$/;

function setGuide(it, chip, stations, paging) {
  remember(it.uid, stations);
  const g = { at: Date.now(), pages: [stations], next: paging || null, had: new Set(stations.map(s => s.id)) };
  (it.guides || (it.guides = new Map())).set(chip, g);
  if (it.guides.size > 12) it.guides.delete(it.guides.keys().next().value);
  return g;
}
const guideOut = (g, chip, i) => ({ chip, stations: g.pages[i - 1] || [], page: i, more: i < g.pages.length || (!!g.next && g.had.size < GUIDE_MAX) });
function liveAnswer(it, tab, p) {
  const out = { signedIn: true, now: Date.now(), featured: p.featured, rows: p.rows, more: further(p, 1) };
  if (tab === 'live') { const g = (it.guides || new Map()).get(p.chip); out.guide = { ...(g ? guideOut(g, p.chip, 1) : { chip: p.chip, stations: [], page: 1, more: false }), chips: p.chips }; }
  return out;
}

async function browseLive(tab, fresh = false) {
  if (!prime.signedIn()) return { signedIn: false };
  const it = await start(instance(uidNow()));
  it.usedAt = Date.now();
  const lives = it.lives || (it.lives = new Map());
  const kept = lives.get(tab), age = kept ? Date.now() - kept.at : Infinity;
  if (kept && !fresh && age < LIVE_OLD) {
    if (age > LIVE_FOR && !it.reading && !busy(it)) browseLive(tab, true).catch(() => {}); // (getting on: read again behind for next time)
    return liveAnswer(it, tab, kept);
  }
  const page = await oneRead(it, async () => {
    const again = lives.get(tab);
    if (again && Date.now() - again.at < (fresh ? 20e3 : LIVE_FOR)) return again;
    const raw = await readPage(it, LIVE[tab], LIVE_JS);
    const seen = new Set(), d = raw && liveOf(raw, Date.now(), seen);
    if (!d || (!d.featured.length && !d.rows.length && !d.stations.length)) return again || null;
    remember(it.uid, d.featured);
    const p = { at: Date.now(), featured: d.featured, rows: withIds(it, d.rows), parts: [], next: d.next, seen, count: d.rows.length };
    if (tab === 'live') {
      // (Live TV's further parts are only the paid add-ons' channels: there is nothing more to read of it.)
      p.next = '';
      p.chip = (d.chips.find(c => c.on) || {}).id || 'all';
      p.chips = d.chips.map(c => ({ id: c.id, label: c.label }));
      const hrefs = it.chipHrefs || (it.chipHrefs = new Map());
      for (const c of d.chips) hrefs.set(c.id, c.href);
      setGuide(it, p.chip, d.stations, d.paging);
    }
    lives.set(tab, p);
    return p;
  });
  if (it.out || !prime.signedIn()) return { signedIn: false };
  if (!page) return { signedIn: true, now: Date.now(), featured: [], rows: [], more: false, ...(tab === 'live' ? { guide: { chip: 'all', chips: [], stations: [], page: 1, more: false } } : {}), ...(await unread(it, tab)) };
  return liveAnswer(it, tab, page);
}

async function moreLive(tab, n = 2) {
  if (!prime.signedIn()) return { signedIn: false };
  n = Math.max(2, Math.min(MAX_PAGES, Math.floor(Number(n)) || 2));
  const it = await start(instance(uidNow()));
  it.usedAt = Date.now();
  const out = (p, i) => ({ signedIn: true, page: i, rows: p.parts[i - 2] || [], more: further(p, i), genres: {} });
  const page = (it.lives || new Map()).get(tab);
  if (!page) return { signedIn: true, page: n, rows: [], more: false };
  if (n - 2 < page.parts.length) return out(page, n);
  return await oneRead(it, async () => {
    const p = (it.lives || new Map()).get(tab);
    if (!p) return { signedIn: true, page: n, rows: [], more: false };
    const i = p.parts.length + 2;
    if (n < i) return out(p, n);
    if (!further(p, i - 1)) return { ...out(p, i), more: false };
    const raw = await askIn(it, liveMoreJs(p.next), LIVE[tab]);
    const d = raw && liveOf(raw, Date.now(), p.seen);
    if (!d) return { signedIn: true, page: i, rows: [], more: true, wait: true };
    const rows = withIds(it, d.rows.filter(r => r.kind !== 'cw').slice(0, MAX_ROWS - p.count));
    p.parts.push(rows); p.count += rows.length; p.next = d.next;
    return out(p, i);
  });
}

/** Live TV's guide for one category chip (`chip`: its short id, 'all' the whole of it): {signedIn, now, chip, stations,
 *  page, more}; its next channels with `n` 2, 3…, as Prime Video's own guide asks for them as it is scrolled. Each
 *  channel {id, name, logo, airs: [{b, e, t, pic}]}. {wait: true} while a title is opening, open or recording. */
export async function guide(chip = 'all', n = 1) {
  if (!prime.signedIn()) return { signedIn: false };
  chip = CHIP.test(String(chip || '')) ? String(chip) : 'all';
  n = Math.max(1, Math.min(40, Math.floor(Number(n)) || 1));
  const it = await start(instance(uidNow()));
  it.usedAt = Date.now();
  const fresh = (g) => g && Date.now() - g.at < LIVE_OLD;
  const had = (it.guides || new Map()).get(chip);
  if (fresh(had) && n - 1 < had.pages.length) return { signedIn: true, now: Date.now(), ...guideOut(had, chip, n) };
  if (!it.chipHrefs || (!it.chipHrefs.has(chip) && chip !== 'all')) await browseLive('live').catch(() => null); // (the chips are known from Live TV's own page)
  if (chip !== 'all' && !(it.chipHrefs || new Map()).has(chip)) throw fail('That category isn’t in Prime Video’s guide any more.', 404, 'PRIME_CHIP');
  return await oneRead(it, async () => {
    let g = (it.guides || new Map()).get(chip);
    if (!fresh(g)) {
      if (n > 1) return { signedIn: true, now: Date.now(), chip, stations: [], page: n, more: false };
      const href = (it.chipHrefs || new Map()).get(chip);
      const raw = href ? await askIn(it, liveMoreJs(href), LIVE.live) : await readPage(it, LIVE.live, LIVE_JS);
      const d = raw && liveOf(raw, Date.now());
      if (!d) return { signedIn: true, now: Date.now(), chip, stations: [], page: 1, more: true, wait: true };
      g = setGuide(it, chip, d.stations, d.paging);
      return { signedIn: true, now: Date.now(), ...guideOut(g, chip, 1) };
    }
    const i = g.pages.length + 1;
    if (n < i) return { signedIn: true, now: Date.now(), ...guideOut(g, chip, n) };
    // (A part can hold only paid channels, which are left out: up to three parts are read for one with something in it.)
    for (let k = 0; k < 3 && g.next && g.had.size < GUIDE_MAX; k++) {
      const raw = await askIn(it, stationsMoreJs(g.next), LIVE.live);
      if (!raw) return { signedIn: true, now: Date.now(), chip, stations: [], page: i, more: true, wait: true };
      const d = stationsMoreOf(raw, g.had);
      g.next = d.next;
      if (d.stations.length) { remember(it.uid, d.stations); g.pages.push(d.stations); break; }
    }
    if (g.pages.length < i) return { signedIn: true, now: Date.now(), chip, stations: [], page: i, more: false };
    return { signedIn: true, now: Date.now(), ...guideOut(g, chip, i) };
  });
}

/** Amazon Prime Video is signed out for this person: their tab stops and its cookies leave their Chrome profile. */
export async function signOut() {
  const uid = uidNow(), it = inst.get(uid);
  if (it) stop(it);
  names.delete(uid);
  await browser.forget(uid, ['amazon.com', 'primevideo.com']);
}
export function forget(uid) { const it = inst.get(uid); if (it) stop(it); names.delete(String(uid)); }
/** What is run inside Prime Video's page, for the tests to check each is sound JavaScript. */
export const SCRIPTS = { WATCH, PLAY, STAGE_ON, BAR, SHOWN, PRESS_BACK: PRESS('back'), PRESS_FWD: PRESS('fwd'), PRESS_LIVE: PRESS('live'), WHERE: moves.WHERE, UP };
