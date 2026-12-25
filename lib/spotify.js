// Spotify. Two programs per signed-in person, started when they're needed:
//   - Spotify's own web player in a Chrome nobody sees (a pretend screen, a pretend sound
//     card). It is the only thing Spotify lets play, so it makes the sound, which is
//     recorded from the sound card and sent to the car like any other song.
//   - a small control player (go-librespot, GPL-3.0) for what the web page can't be asked:
//     search, the library, and telling the web player what to play.
// TesFlix keeps the queue itself (the car's music player does): each song is one stream,
// started by telling the web player to play that song, and ended when it has played.
// Signing in happens on a phone, on a live picture of the hidden Chrome (see view()).
// Each person signs in with their own Spotify Premium account; nothing is shared.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import WebSocket from 'ws';
import * as config from './config.js';
import * as who from './who.js';
import * as browser from './browser.js';
import * as log from './log.js';
import { tap } from './mirror.js';
import { child, soundEnv } from './browser.js';

const { settings } = config;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const fail = (message, status = 502, code) => Object.assign(new Error(message), { status, code });
const BIN = {
  ctl: process.env.SPOTIFY_CTL || 'go-librespot', chrome: process.env.SPOTIFY_CHROME || 'google-chrome-stable',
  xvfb: 'Xvfb', pulseaudio: 'pulseaudio', pactl: 'pactl', parec: 'parec',
};
// A stand-in for Spotify's web player, its control player and the sound card (test/spotify-standin.mjs), so a song's
// stream below runs as it is with no Spotify account: set only by a test script, in its own process.
let standIn = null;
export function _standIn(s) { standIn = s; }

// Is everything Spotify needs in this build? (Only the Linux image has it.)
// Chrome isn't part of the image (Google's terms don't let it be passed on): the container
// fetches it from Google as it starts (docker-entrypoint.sh), which takes a minute the first
// time. So "no" is asked again every few seconds until it is there; "yes" is kept.
/** Why it isn't available, in words for the person. */
export function whyNot() {
  if (process.env.SPOTIFY === '0') return 'Spotify is switched off on this server (SPOTIFY=0).';
  if (browser.chromeComing() || browser.settling()) return 'TesFlix was just updated or restarted, and Spotify is still getting ready. It takes a minute or two.';
  return 'Spotify isn’t in this build of TesFlix.';
}
/** Not there yet, and on its way: the server was just updated or restarted (a page waits for it instead of saying no). */
export const soon = () => process.platform === 'linux' && process.env.SPOTIFY !== '0' && !available() && (browser.chromeComing() || browser.settling());
let has = null, hasAt = 0;
export function available() {
  if (standIn) return true;
  if (process.platform !== 'linux' || process.env.SPOTIFY === '0') return false;
  if (!has && Date.now() - hasAt > 2000) { // (a "no" is kept two seconds only, as lib/browser.js keeps its own: kept ten, it outlives Chrome's arrival)
    hasAt = Date.now();
    has = Object.values(BIN).every(b => spawnSync('sh', ['-c', `command -v ${b}`], { stdio: 'ignore' }).status === 0);
  }
  return !!has;
}

// ---- Who is signed in (kept in /config) -------------------------------------------------

const state = () => config.get().spotify || {};
const saved = (uid) => state()[uid] || null;
function save(uid, fields) {
  const all = { ...state() };
  if (fields === null) delete all[uid]; else all[uid] = { ...(all[uid] || {}), ...fields };
  config.update({ spotify: all });
}
const uidNow = () => who.ctx().uid;
export const signedIn = (uid = uidNow()) => !!(saved(uid) && saved(uid).on);
export const account = (uid = uidNow()) => (saved(uid) || {}).label || (saved(uid) || {}).name || ''; // (label: the account's email or its name as Spotify shows it; name: its username, which for many accounts is a string of letters nobody knows)
const dirOf = (uid) => path.join(settings.configDir, 'spotify', String(uid).replace(/[^\w-]/g, '_'));

// ---- The two programs --------------------------------------------------------------------

const MAX = browser.MAX;        // people using Spotify at once: as many as there may be browsers (BROWSER_MEMORY_GB, BROWSERS_MAX)
const BROWSER_IDLE = browser.IDLE; // Chrome stops this long after the last song (an hour, as every service's: lib/browser.js)
const CTL_IDLE = 60 * 60e3;     // the control player, after the last request
const inst = new Map();         // uid -> instance

function instance(uid) {
  let it = inst.get(uid);
  if (it) return it;
  if (!available()) throw fail(whyNot(), 404, 'NOT_READY');
  const used = new Set([...inst.values()].map(x => x.n));
  let n = 0;
  while (used.has(n)) n++;
  if (n >= MAX) throw fail('Too many people are using Spotify right now. Try again in a while.', 503);
  it = { uid, n, dir: dirOf(uid), ctlPort: 36780 + n, b: null, display: '', sink: '', // (b: the person's Chrome, lib/browser.js, with its screen and sound card)
    ctl: null, ctlUp: null, browserUp: null, cdp: null, device: '', playing: null, paused: false, parked: false, busyAt: Date.now(),
    usedAt: Date.now(), playedAt: Date.now() };
  inst.set(uid, it);
  return it;
}

const ctlUrl = (it, p) => `http://127.0.0.1:${it.ctlPort}${p}`;
async function ctl(it, p, body) {
  if (standIn) return standIn.ctl(it, p, body);
  if (it.refused && signedIn(it.uid)) { signedOut(it.uid); throw fail('Spotify signed you out.', 401, 'SPOTIFY_SIGNED_OUT'); } // (see startCtl)
  it.usedAt = Date.now();
  const r = await fetch(ctlUrl(it, p), body === undefined ? { signal: AbortSignal.timeout(15000) }
    : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
  if (r.status === 204) return null;
  const text = await r.text();
  if (!r.ok) { console.warn(`Spotify: ${p.split('?')[0]} answered ${r.status}${text ? `: ${text.slice(0, 160)}` : ''}`); throw fail(r.status === 429 ? 'Spotify is asking us to slow down. Try again in a minute.' : 'Spotify didn’t answer. Try again.', 502); }
  try { return JSON.parse(text); } catch { return null; }
}

// The control player: started on the first request, ready when its local interface answers.
function startCtl(it) {
  if (it.ctlUp) return it.ctlUp;
  if (standIn) return (it.ctlUp = Promise.resolve());
  it.ctlUp = (async () => {
    const dir = path.join(it.dir, 'ctl');
    fs.mkdirSync(dir, { recursive: true });
    const fifo = path.join(dir, 'audio');
    if (!fs.existsSync(fifo)) spawnSync('mkfifo', [fifo]); // it never plays (Spotify won't let it), but wants somewhere to write
    fs.writeFileSync(path.join(dir, 'config.yml'), [
      'log_level: warn', 'device_name: TesFlix', 'zeroconf_enabled: false', 'credentials:', '  type: device_auth',
      'server:', '  enabled: true', '  address: 127.0.0.1', `  port: ${it.ctlPort}`, 'search:', '  enabled: true',
      'metadata:', '  enabled: true', '  max_tracks: 800', 'audio_backend: pipe', `audio_output_pipe: ${fifo}`, 'audio_output_pipe_format: s16le', '',
    ].join('\n'));
    // (One that was slow to answer last time is still there: it is waited for, not started twice.)
    if (!it.ctl) {
      const me = it.ctl = child('the control player', BIN.ctl, ['--config_dir', dir]);
      for (const ev of ['exit', 'error']) me.on(ev, () => { if (it.ctl === me) { it.ctl = null; it.ctlUp = null; } }); // (one that couldn't start says 'error' and never 'exit')
      // Spotify refusing the kept sign-in (revoked, the password changed) is said by the control player itself: Spotify's
      // own "BadCredentials". Nothing else it says (no network, a timeout) ends the sign-in.
      it.refused = false;
      if (me.stderr) me.stderr.on('data', (d) => { if (/BadCredentials/.test(String(d))) it.refused = true; });
    }
    for (let i = 0; i < 120; i++) {
      if (it.refused && signedIn(it.uid)) { signedOut(it.uid); throw fail('Spotify signed you out.', 401, 'SPOTIFY_SIGNED_OUT'); }
      try {
        const r = await fetch(ctlUrl(it, '/status'), { signal: AbortSignal.timeout(1500) });
        // Answering isn't enough when there's a saved sign-in: until it has connected as that
        // person (a few seconds), the library comes back empty.
        if (r.status < 500 && (!signedIn(it.uid) || i > 40 || ((await r.json().catch(() => null)) || {}).username)) return;
      } catch {}
      await sleep(250);
    }
    throw fail('Spotify didn’t start on the server.');
  })().catch(err => { it.ctlUp = null; if (it.ctl) it.ctl.stop(); throw err; }); // (half a minute without an answer: the next try starts a fresh one)
  return it.ctlUp;
}
// Signed in on the control player? (Its name for the account, or '' when not.)
async function ctlUser(it) { try { return ((await ctl(it, '/status')) || {}).username || ''; } catch { return ''; } }

const PLAYER_PAGE = 'https://open.spotify.com/';
// The web player says which Spotify device it is when it registers itself; that's the one
// TesFlix steers (the account may have other web players open elsewhere). The id is the one in its
// track-playback address; its connect-state address carries a shortened form.
const DEVICE_RE = /track-playback\/v1\/devices\/([0-9a-f]{40})(?:\/|$|\?)/;

// The web player: the tab of the person's Chrome for Spotify (lib/browser.js: a Chrome a service).
function startBrowser(it) {
  if (it.browserUp) return it.browserUp;
  it.browserUp = (async () => {
    const b = await browser.start(it.uid, 'spotify');
    it.b = b; it.display = b.display; it.sink = b.sink;
    it.cdp = await browser.tab(b, 'spotify', PLAYER_PAGE);
    if (!b.front) await browser.use(b, 'spotify'); // (in front unless the person's Netflix has the screen)
    // The web player's name with Spotify: in what it sends when it registers, and in the
    // address of everything after. (When a page is left it takes its name back: not ours any more.)
    it.cdp.on['Network.requestWillBeSent'] = (p) => {
      const r = p.request || {}, m = DEVICE_RE.exec(r.url || '');
      if (it.tap) it.tap('req', p);
      if (m) { if (r.method === 'DELETE') { if (it.device === m[1]) it.device = ''; } else it.device = m[1]; return; }
      if (r.method === 'POST' && /track-playback\/v1\/devices(\?|$)/.test(r.url || '') && r.postData) { const d = /"device_id"\s*:\s*"([0-9a-f]{40})"/.exec(r.postData); if (d) it.device = d[1]; }
    };
    it.cdp.on['Network.loadingFinished'] = (p) => { if (it.tap) it.tap('done', p); };
    await it.cdp.send('Network.enable');
    await it.cdp.send('Page.enable');
    await it.cdp.send('Page.reload').catch(() => {}); // so the registration above is seen even if the page loaded first
    it.playedAt = Date.now();
  })().catch(err => { stopBrowser(it); throw err; });
  return it.browserUp;
}
function stopBrowser(it) {
  if (it.playing) it.playing.stop();
  const b = it.b;
  it.b = null; it.cdp = null;
  it.browserUp = null; it.device = ''; it.parked = false;
  if (b) browser.release(b, 'spotify'); // (its tab closed, and its Chrome with it)
}
// Chrome stopped by itself, or the person's other service has taken the screen and the sound.
browser.onGone('spotify', (uid) => { const it = inst.get(uid); if (it && it.b) { it.b = null; stopBrowser(it); } });
browser.onParked('spotify', (uid) => { const it = inst.get(uid); return !!it && it.parked; }); // (for the memory kept of its Chrome, lib/browsermem.js)
browser.onLose('spotify', (uid) => { const it = inst.get(uid); if (!it) return; if (it.playing) it.playing.stop(); park(it); });
function stopAll(it) {
  stopBrowser(it);
  if (it.ctl) it.ctl.stop();
  inst.delete(it.uid);
}
/** Stop everything (the server is closing). */
export function shutdown() { for (const it of [...inst.values()]) stopAll(it); }

// While nothing is playing in TesFlix the web player isn't one of the person's Spotify
// devices at all: left there, Spotify treats it as the place they last listened, and their
// own Spotify (phone, browser) connects to it instead of playing. So half a minute after the
// last song or the last look through Spotify's pages, its page is put away (which takes the
// device off their account); Chrome stays, and the page is back in about 3 s when wanted.
const KEEP = 5;
/** At start: the control players of the people signed in (`pick` chooses which, the most recently here), so their first look at Spotify doesn't wait for one. */
export function warm(pick = (uids) => uids.slice(0, KEEP)) {
  if (!available()) return;
  for (const uid of pick(Object.keys(state()).filter(u => (state()[u] || {}).on))) {
    try { const it = instance(uid); startCtl(it).then(() => ctlUser(it)).then(u => tracksOf(it, uriOf('liked', u))).then(l => { likedCount.set(uid, l.length); }).catch(() => {}); } catch {}
  }
}
const PARK_AFTER = Number(process.env.SPOTIFY_PARK_MS) || 30e3;
function park(it) {
  if (!it.cdp || it.parked || it.playing) return;
  if (it.settling) { it.settling.then(() => park(it)); return; } // (an episode's speed is being put back: that needs Spotify's page)
  it.parked = true; it.device = '';
  it.cdp.send('Page.navigate', { url: 'about:blank' }).catch(() => {});
}
function unpark(it) {
  it.busyAt = Date.now();
  if (!it.parked || !it.cdp) return;
  it.parked = false; it.device = '';
  it.cdp.send('Page.navigate', { url: PLAYER_PAGE }).catch(() => {});
}
setInterval(() => { const now = Date.now(); for (const it of inst.values()) if (it.browserUp && !it.playing && !it.parked && now - it.busyAt > PARK_AFTER) park(it); }, 5e3).unref();

setInterval(() => {
  const now = Date.now();
  for (const it of [...inst.values()]) {
    if (it.playing) continue;
    if (it.browserUp && now - it.playedAt > BROWSER_IDLE) stopBrowser(it);
    // The control player is small (the web player is the heavy one): it stays for the first few
    // people, so Spotify's pages open at once, and only goes when many are signed in.
    if (!it.browserUp && now - it.usedAt > CTL_IDLE && inst.size > KEEP) stopAll(it);
  }
}, 60e3).unref();

const signedInBrowser = async (it) => ((await it.cdp.send('Network.getCookies', { urls: [PLAYER_PAGE] })).cookies || []).some(c => c.name === 'sp_dc');

// The signed-in control player for this person (for search and the library).
// Whose account it is, for Settings: asked of Spotify once with the control player's own pass
// (the email if Spotify gives it, else the name on the profile), and kept.
async function learnLabel(it) {
  if (it.labelTried || (saved(it.uid) || {}).label) return;
  it.labelTried = true;
  try {
    const tok = (await ctl(it, '/token', {})) || {}, bearer = tok.token || tok.access_token;
    if (!bearer) { it.labelTried = false; return; }
    const ask = async (url) => { try { const r = await fetch(url, { headers: { authorization: `Bearer ${bearer}`, accept: 'application/json' }, signal: AbortSignal.timeout(8000) }); return r.ok ? await r.json() : null; } catch { return null; } };
    const me = (await ask('https://api.spotify.com/v1/me')) || {};
    let label = me.email || me.display_name || '';
    if (!label) { const user = await ctlUser(it); if (user) label = ((await ask(`https://spclient.wg.spotify.com/user-profile-view/v3/profile/${encodeURIComponent(user)}`)) || {}).name || ''; }
    label = String(label || '').replace(/[<>]/g, '').trim().slice(0, 80);
    if (label) save(it.uid, { label });
  } catch { /* the username stays */ }
}
async function ready(uid = uidNow()) {
  if (!signedIn(uid)) throw fail('Sign in to Spotify first.', 401, 'SPOTIFY_SIGNED_OUT');
  const it = instance(uid);
  await startCtl(it);
  learnLabel(it).catch(() => {});
  return it;
}
// The same for someone looking through Spotify's pages (not a search of everything, which
// asks Spotify too): they are about to play something, so the web player is started now (it
// takes 5 s or more from cold), not when they press a song.
async function browsing(uid = uidNow()) {
  const it = await ready(uid);
  it.busyAt = Date.now();
  if (!it.browserUp) { it.playedAt = Date.now(); startBrowser(it).catch(() => {}); }
  else unpark(it);
  return it;
}
// …and their web player, known to Spotify as a device (for playing).
// How things stood when something was asked for, kept with its timing so the two can be told apart over days: 'cold' (no
// browser running for this person: it has to start), 'parked' (running, the player's page put away) or 'warm' (ready).
const startOf = (uid) => { const it = inst.get(uid); return !it || !it.browserUp ? 'cold' : it.parked ? 'parked' : 'warm'; };
async function player(uid = uidNow()) {
  // How long each step of getting the player ready took (lib/log.js): the first song after a rest is the slow one.
  if (!available()) throw fail(whyNot(), 404, 'NOT_READY'); // (not timed: a server still starting is not a failed start)
  if (standIn) return standIn.player(instance(uid));
  const timed = log.timer('spotify', 'player ready', { start: startOf(uid) });
  try { return await playerNow(uid, timed); } catch (err) { timed.fail(err); throw err; }
}
async function playerNow(uid, timed) {
  const it = await ready(uid);
  timed.step('control player');
  await startBrowser(it);
  timed.step('browser and web player page');
  // The web player's own sign-in can lapse (its cookie doesn't always outlive a restart of
  // Chrome) while the control player's holds: it is handed the session again, without a word.
  let handed = true;
  if (!(await signedInBrowserNow(it)) && !it.handing) {
    it.handing = true;
    try { await handOverToBrowser(it); } catch { handed = false; } finally { it.handing = false; }
    timed.step(handed ? 'sign-in handed to the page' : 'sign-in hand-over failed');
  }
  unpark(it);
  let list = [];
  for (let i = 0; i < 100; i++) {
    if (it.device) {
      list = ((await ctl(it, '/connect/devices').catch(() => null)) || {}).devices || [];
      if (list.some(d => d.id === it.device)) { timed.step('listed as a device'); timed.end(); return it; }
    }
    if ((i === 27 || i === 65) && it.cdp && !it.device) { it.device = ''; it.cdp.send('Page.reload').catch(() => {}); } // 8 s with nothing (it takes 3): the page registers again, this time watched from the start
    if (i === 40 && !(await signedInBrowser(it).catch(() => true))) {
      // Handing it the session failed on the way (Spotify or the network, for a moment): that isn't Spotify ending the sign-in,
      // which the control player still holds. Saved as signed out, only signing in again from a phone brought it back.
      if (!handed) throw fail('Spotify didn’t get ready. Try again.');
      signedOut(uid); throw fail('Spotify needs signing in again.', 401, 'SPOTIFY_SIGNED_OUT');
    }
    await sleep(300);
  }
  console.warn(`Spotify: the web player didn’t get ready (its own name ${it.device ? 'seen' : 'not seen'}, ${list.length} devices listed)`); // (not their names: a device is often called after a person)
  throw fail('Spotify’s player didn’t get ready. Try again.');
}
const command = (it, endpoint, extra = {}) => ctl(it, '/connect/command', { device_id: it.device, endpoint, ...extra });

let onSignedOut = () => {};
/** fn(uid): this person's Spotify sign-in ended by itself. */
export const setOnSignedOut = (fn) => { onSignedOut = fn; };
function signedOut(uid) {
  save(uid, { on: false });
  try { onSignedOut(uid); } catch {}
}

/** Forget this person's Spotify: stop their programs and delete their saved sign-in. */
export function signOut(uid = uidNow()) {
  const it = inst.get(uid);
  if (it) stopAll(it);
  save(uid, null);
  try { fs.rmSync(dirOf(uid), { recursive: true, force: true }); } catch {}
  browser.forget(uid, ['spotify.com']).catch(() => {}); // (taken out of each of the person's Chrome profiles, which began as copies of one: only Spotify's)
}

// ---- Signing in, on a phone -----------------------------------------------------------------
// The phone opens Spotify's own pages in its own browser — no picture of anything, nothing of
// the person's passing through TesFlix. The car shows a code; the phone, signed in to its own
// Spotify, presses Pair on Spotify's "pair a device" page (the control player's code is already
// in the link). That signs the control player in. The server then signs its hidden web player
// into the same account with Spotify's own "move my session here" pass, the way the apps hand a
// session to a new device, so the web player needs no sign-in page of its own.

// The signed-in web player carries this cookie.
const signedInBrowserNow = (it) => it.cdp ? signedInBrowser(it).catch(() => false) : Promise.resolve(false);

// Sign the hidden web player into the account the control player already holds. Spotify mints a
// one-time pass from the control player's session and the web player redeems it — no password,
// no login page. Returns true once the web player carries the sign-in.
async function handOverToBrowser(it) {
  await startBrowser(it);
  if (await signedInBrowserNow(it)) return true;
  const tok = (await ctl(it, '/token', {}).catch(() => null)) || {}; // (a POST)
  const bearer = tok.token || tok.access_token;
  if (!bearer) return false;
  let pass = null;
  try {
    const r = await fetch('https://spclient.wg.spotify.com/sessiontransfer/v1/token', {
      method: 'POST', headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
      body: JSON.stringify({ url: PLAYER_PAGE }), signal: AbortSignal.timeout(8000),
    });
    pass = ((await r.json()) || {}).token;
  } catch {}
  if (!pass) return false;
  await it.cdp.send('Page.navigate', { url: `https://accounts.spotify.com/login/ott/v2#token=${encodeURIComponent(pass)}` }).catch(() => {});
  for (let i = 0; i < 24 && !(await signedInBrowserNow(it)); i++) await sleep(500);
  await it.cdp.send('Page.navigate', { url: PLAYER_PAGE }).catch(() => {});
  it.device = '';
  return signedInBrowserNow(it);
}

/**
 * One step of signing in, for the phone to poll. Safe to call again and again: it moves things
 * on by at most one step and says where they stand.
 *   { state: 'login', url }  — open Spotify's pair page (the phone shows a button to it)
 *   { state: 'finishing' }   — control player signed in; the web player is being handed the session
 *   { state: 'done', name }  — both signed in
 */
export async function signInStep(uid) {
  const it = instance(uid);
  await startCtl(it);
  const name = await ctlUser(it);
  if (!name) {
    // Chrome isn't started until there's an account to hand it, so the phone stays light until Pair.
    const code = await ctl(it, '/auth/code').catch(() => null);
    return { state: 'login', url: (code && code.url) || '' };
  }
  it.refused = false; // (signed in again on the control player: Spotify's refusal of the sign-in before is over)
  if (!(await signedInBrowserNow(it))) {
    // One hand-over at a time: the phone asks again every two seconds, and this takes longer.
    if (it.handing) return { state: 'finishing', name };
    it.handing = true;
    let ok = false;
    try { ok = await handOverToBrowser(it); } finally { it.handing = false; }
    if (!ok) return { state: 'finishing', name };
  }
  if ((saved(uid) || {}).name !== name) { save(uid, { label: '' }); it.labelTried = false; } // (another account than before: its own name is looked up afresh)
  save(uid, { on: true, name, at: Date.now() });
  learnLabel(it).catch(() => {});
  it.playedAt = Date.now();
  return { state: 'done', name };
}

// ---- Podcasts ---------------------------------------------------------------------------------
// Three sources, because no one of them has it all. The shows a person follows: Spotify's
// collection service, asked as the control player asks for saved albums (a small protobuf
// message, written and read by hand here). A show's episodes, newest first, with how far each
// has been played: what Spotify's own page asks for when it shows that show, so the hidden
// web player is taken to the show's page and its answer is read (the public API refuses our
// sessions, and the control player lists a show oldest first, 800 at most). Search: the
// control player.
const pbVarint = (n) => { const o = []; while (n > 127) { o.push((n & 127) | 128); n >>>= 7; } o.push(n); return Buffer.from(o); };
const pbString = (f, s) => { const b = Buffer.from(String(s)); return Buffer.concat([Buffer.from([(f << 3) | 2]), pbVarint(b.length), b]); };
export function pbFields(buf) {
  const out = []; let p = 0;
  const rv = () => { let n = 0, s = 0, b; do { b = buf[p++]; n += (b & 127) * 2 ** s; s += 7; } while (b & 128 && p < buf.length); return n; };
  while (p < buf.length) {
    const k = rv(), f = k >>> 3, w = k & 7;
    if (w === 0) out.push([f, rv()]);
    else if (w === 2) { const l = rv(); out.push([f, buf.subarray(p, p + l)]); p += l; }
    else if (w === 1) p += 8; else if (w === 5) p += 4; else break;
  }
  return out;
}
/** The uris in one of the person's collections ("show": the shows they follow). */
async function collection(it, set) {
  const user = await ctlUser(it), tok = (await ctl(it, '/token', {}).catch(() => null)) || {};
  const bearer = tok.token || tok.access_token;
  if (!user || !bearer) return [];
  const r = await fetch('https://spclient.wg.spotify.com/collection/v2/paging', {
    method: 'POST', signal: AbortSignal.timeout(10000),
    headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/vnd.collection-v2.spotify.proto', accept: 'application/vnd.collection-v2.spotify.proto' },
    body: Buffer.concat([pbString(1, user), pbString(2, set), Buffer.from([4 << 3]), pbVarint(200)]),
  });
  if (!r.ok) { console.warn(`Spotify: the ${set} collection answered ${r.status}`); return []; }
  return pbFields(Buffer.from(await r.arrayBuffer())).filter(([f, v]) => f === 1 && Buffer.isBuffer(v)).map(([, b]) => {
    const x = pbFields(b);
    return { uri: String((x.find(y => y[0] === 1) || [])[1] || ''), at: Number((x.find(y => y[0] === 2) || [])[1]) || 0, removed: !!(x.find(y => y[0] === 3) || [])[1] };
  }).filter(x => x.uri && !x.removed);
}
const showCard = (id, name, pic, publisher) => keep({ sk: SK, id, type: 'podcast', title: name || 'Podcast', artist: publisher || '', cover: img(pic), thumb: img(pic) });
// A show's name and picture, kept in the config so the Podcasts tab opens at once next time.
function rememberShow(uid, id, t, p, by) {
  const all = { ...((saved(uid) || {}).shows || {}) };
  if (!t || (all[id] && all[id].t === t && all[id].p === p && (all[id].by || '') === (by || ''))) return;
  all[id] = { t, p: p || '', by: by || undefined };
  const ids = Object.keys(all); if (ids.length > 200) delete all[ids[0]];
  save(uid, { shows: all });
}
async function followedShows(it) {
  const list = (await collection(it, 'show')).filter(x => /^spotify:show:/.test(x.uri)).sort((a, b) => b.at - a.at);
  return (await Promise.all(list.map(async (x) => {
    const id = `sh.${tail(x.uri)}`;
    if (known.has(id)) return known.get(id);
    // Its name and picture. Remembered from before (config), or read off Spotify's public
    // player for the show, the one other sites embed: no sign-in is sent, and it names the
    // show under its latest episode. Failing that, any one of its episodes from the control
    // player, which takes some seconds to look a show up.
    const had = ((saved(it.uid) || {}).shows || {})[id];
    if (had && had.t) return showCard(id, had.t, had.p, had.by);
    try {
      const r = await fetch(`https://open.spotify.com/embed/show/${tail(x.uri)}`, { headers: { 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(7000) });
      const m = r.ok ? /<script id="__NEXT_DATA__"[^>]*>(.*?)<\/script>/s.exec(await r.text()) : null;
      const e = m ? (((((JSON.parse(m[1]).props || {}).pageProps || {}).state || {}).data || {}).entity || {}) : {};
      const name = e.type === 'show' ? e.name || e.title : e.subtitle;
      const pic = bigPic(((e.visualIdentity || {}).image || []).map(y => ({ url: y.url, width: y.maxWidth }))) || bigPic((e.coverArt || {}).sources);
      if (name) { rememberShow(it.uid, id, name, pic); return showCard(id, name, pic); }
    } catch {}
    for (let i = 0; i < 20; i++) {
      const r = (await ctl(it, `/context/tracks?uri=${encodeURIComponent(x.uri)}`).catch(() => null)) || {};
      const t = ((r.tracks || [])[0] || {}).track;
      if (t) { rememberShow(it.uid, id, t.album_name, t.album_cover_url); return showCard(id, t.album_name, t.album_cover_url); }
      if (r.ready && !r.length) break;
      await sleep(350);
    }
    return null;
  }))).filter(Boolean);
}

// What Spotify's own page asked for and was told, on being taken to `pathname`: { name of the
// question: its answer }. One at a time for each person's web player.
async function pageData(it, pathname, want) {
  const prev = it.pageLock || Promise.resolve();
  let release; it.pageLock = new Promise(r => { release = r; });
  await prev.catch(() => {});
  try {
    await startBrowser(it);
    if (!(await signedInBrowserNow(it)) && !it.handing) { it.handing = true; try { await handOverToBrowser(it); } catch {} finally { it.handing = false; } }
    it.busyAt = Date.now();
    const got = {}, ids = new Map();
    let finish; const done = new Promise(r => { finish = r; });
    it.tap = async (kind, p) => {
      if (kind === 'req') {
        const r = p.request || {};
        if (!/pathfinder/.test(r.url || '') || !r.postData) return;
        let b; try { b = JSON.parse(r.postData); } catch { return; }
        if (b.operationName in want && (b.variables || {}).uri === want[b.operationName]) ids.set(p.requestId, b.operationName);
      } else if (ids.has(p.requestId)) {
        const op = ids.get(p.requestId); ids.delete(p.requestId);
        try { got[op] = JSON.parse((await it.cdp.send('Network.getResponseBody', { requestId: p.requestId })).body).data; } catch {}
        if (Object.keys(want).every(k => got[k])) finish();
      }
    };
    const full = new URL(pathname, PLAYER_PAGE).href;
    const at = await it.cdp.send('Runtime.evaluate', { expression: 'location.host + location.pathname', returnByValue: true }).then(r => r.result.value, () => '');
    if (it.parked || !String(at).startsWith(new URL(PLAYER_PAGE).host)) { it.parked = false; it.device = ''; await it.cdp.send('Page.navigate', { url: full }).catch(() => {}); }
    else {
      // Inside Spotify's page, the way its own links move about: whatever is playing carries on.
      const go = (p) => `history.pushState({}, '', ${JSON.stringify(p)}); window.dispatchEvent(new PopStateEvent('popstate', { state: {} }))`;
      if (String(at).endsWith(pathname)) { await it.cdp.send('Runtime.evaluate', { expression: go('/') }).catch(() => {}); await sleep(400); }
      await it.cdp.send('Runtime.evaluate', { expression: go(pathname) }).catch(() => {});
    }
    await Promise.race([done, sleep(8000)]);
    if (!Object.keys(want).every(k => got[k]) && !it.playing) { it.device = ''; await it.cdp.send('Page.navigate', { url: full }).catch(() => {}); await Promise.race([done, sleep(10000)]); }
    return got;
  } finally { it.tap = null; release(); }
}
const bigPic = (sources) => ((sources || []).slice().sort((a, b) => (b.width || 0) - (a.width || 0))[0] || {}).url || '';
/** An episode as the music player's queue takes it (a song with a place to carry on from). */
export function episodeOf(x, show) {
  const d = (x && x.entity && x.entity.data) || (x && x.data) || x || {};
  const uri = (x && x.entity && x.entity._uri) || d.uri || '';
  if (!/^spotify:episode:/.test(uri) || !d.name) return null;
  const length = Math.round(((d.duration || {}).totalMilliseconds || 0) / 1000), ps = d.playedState || {};
  const done = ps.state === 'COMPLETED', at = done ? 0 : Math.round((ps.playPositionMilliseconds || 0) / 1000);
  const pic = img(bigPic((d.coverArt || {}).sources)) || (show || {}).cover || null;
  return keep({ sk: SK, id: `ep.${tail(uri)}`, type: 'track', episode: true, title: d.name, artist: (show || {}).title || '', album: (show || {}).title || '', albumId: (show || {}).id,
    cover: pic, thumb: pic, duration: length, resume: at > 5 && at < length - 20 ? at : 0, played: done, video: (d.mediaTypes || []).includes('VIDEO'),
    date: String(((d.releaseDate || {}).isoString) || '').slice(0, 10) || undefined, about: String(d.description || '').slice(0, 600) });
}
const showPages = new Map(); // "uid show id" -> { at, page }: asked of Spotify's page at most every two minutes
async function showPage(it, id) {
  const key = `${it.uid} ${id}`, was = showPages.get(key);
  if (was && !who.fresh() && Date.now() - was.at < 120e3) return was.page;
  const uri = uriOf(id);
  const got = await pageData(it, `/show/${tail(uri)}`, { queryShowMetadataV2: uri, queryPodcastEpisodes: uri });
  const m = (got.queryShowMetadataV2 || {}).podcastUnionV2 || {}, e = ((got.queryPodcastEpisodes || {}).podcastUnionV2 || {}).episodesV2 || {};
  if (!m.name && !(e.items || []).length) { if (was) return was.page; throw fail('Spotify didn’t show this podcast. Try again.'); }
  const show = showCard(id, m.name || (known.get(id) || {}).title, bigPic((m.coverArt || {}).sources), (m.publisher || {}).name);
  rememberShow(it.uid, id, show.title, bigPic((m.coverArt || {}).sources), (m.publisher || {}).name);
  const page = { title: show.title, show: { ...show, about: String(m.description || '').slice(0, 900), total: e.totalCount || 0 }, items: (e.items || []).map(x => episodeOf(x, show)).filter(Boolean) };
  if (showPages.size > 300) showPages.clear();
  showPages.set(key, { at: Date.now(), page });
  return page;
}

// ---- Search and the library, shaped like the other music sources ---------------------------

const SK = 'spotify';
const tail = (uri) => String(uri || '').split(':').pop();
const img = (u) => u ? `/api/src/${SK}/img?u=${encodeURIComponent(u)}` : null;
const known = new Map(); // id -> the item as last listed (for a page opened from a card)
// What is a person's own about an episode (where they left it, whether they finished it) is kept per person: `known`
// is one list for everybody, and one listener's place used to be handed to the next who opened the same episode.
const places = new Map(); // `${uid}|${id}` -> {resume, played}
function keep(it) {
  if (known.size > 6000) known.clear();
  if (places.size > 6000) places.clear();
  known.set(it.id, it);
  if (it.episode) places.set(`${uidNow()}|${it.id}`, { resume: it.resume || 0, played: !!it.played });
  return it;
}
export function shape(kind, x) {
  if (!x) return null;
  if (kind === 'track') {
    const cover = img(x.album_cover_url);
    return keep({ sk: SK, id: `tr.${tail(x.uri)}`, type: 'track', title: x.name, artist: (x.artist_names || []).join(', '), album: x.album_name || '',
      albumId: x.album_uri ? `al.${tail(x.album_uri)}` : undefined, artistId: (x.artist_uris || [])[0] ? `ar.${tail(x.artist_uris[0])}` : undefined,
      cover, thumb: cover, duration: Math.round((x.duration || 0) / 1000), index: x.track_number || undefined, year: Number(String(x.release_date || '').slice(0, 4)) || undefined });
  }
  if (kind === 'show') return showCard(`sh.${tail(x.uri)}`, x.name, x.image_url, x.publisher);
  if (kind === 'episode') { const c = img(x.album_cover_url); return keep({ sk: SK, id: `ep.${tail(x.uri)}`, type: 'track', episode: true, title: x.name, artist: x.album_name || '', album: x.album_name || '', albumId: x.album_uri ? `sh.${tail(x.album_uri)}` : undefined, cover: c, thumb: c, duration: Math.round((x.duration || 0) / 1000) }); }
  const pic = img(x.image_url);
  if (kind === 'album') return keep({ sk: SK, id: `al.${tail(x.uri)}`, type: 'album', title: x.name, artist: (x.artist_names || []).join(', '), year: x.year || undefined, cover: pic, thumb: pic });
  if (kind === 'artist') return keep({ sk: SK, id: `ar.${tail(x.uri)}`, type: 'artist', title: x.name, cover: pic, thumb: pic });
  return keep({ sk: SK, id: `pl.${tail(x.uri)}`, type: 'mplaylist', title: x.name, count: x.length || 0, cover: pic, thumb: pic });
}
const likedCount = new Map(); // uid -> how many songs they've liked
const LIKED = { sk: SK, id: 'liked', type: 'mplaylist', title: 'Liked Songs', count: 0, cover: null, thumb: null };

/** The Spotify address an id stands for ("al.<id>" an album, "liked" the person's Liked Songs). */
export function uriOf(id, user = '') {
  if (id === 'liked') return user ? `spotify:user:${user}:collection` : '';
  const m = /^(tr|al|ar|pl|sh|ep)\.([A-Za-z0-9]{22})$/.exec(String(id));
  return m ? `spotify:${{ tr: 'track', al: 'album', ar: 'artist', pl: 'playlist', sh: 'show', ep: 'episode' }[m[1]]}:${m[2]}` : '';
}

const page = async (it, p, kind) => { const r = (await ctl(it, p)) || {}; return { total: r.total || 0, items: (r.items || []).map(x => shape(kind, x)).filter(Boolean) }; };
// The songs of an album, artist, playlist or Liked Songs. The control player looks them up
// in the background, so it's asked again until it has them (or most of them).
async function tracksOf(it, uri) {
  if (!uri) throw fail('That isn’t on Spotify any more.', 404);
  let r = null;
  for (let i = 0; i < 30; i++) {
    r = (await ctl(it, `/context/tracks?uri=${encodeURIComponent(uri)}`)) || {};
    if (r.ready && (r.cached >= r.length || i >= 14)) break;
    await sleep(350);
  }
  return (r.tracks || []).map(t => shape('track', t.track)).filter(Boolean);
}

export async function musicHome() {
  const it = await browsing();
  startBrowser(it).catch(() => {}); // someone opened Spotify: have the player ready before they press Play
  const [pl, al, ar] = await Promise.all([page(it, '/library/playlists', 'playlist'), page(it, '/library/albums?limit=24', 'album').catch(() => ({ items: [] })), page(it, '/library/artists?limit=30', 'artist').catch(() => ({ items: [] }))]);
  // How many Liked Songs: counted in the background, for the next time the page is drawn.
  // How many songs are liked: counted again each time (in the background), and waited for the
  // first time, so the card never says "0 songs" of a list that has hundreds.
  const counting = ctlUser(it).then(u => tracksOf(it, uriOf('liked', u))).then(l => { likedCount.set(it.uid, l.length); }).catch(() => {});
  if (!likedCount.has(it.uid)) await Promise.race([counting, sleep(3000)]);
  return { rows: al.items.length ? [{ title: 'Your albums', items: al.items }] : [], artists: ar.items, playlists: [{ ...LIKED, count: likedCount.get(it.uid) }, ...pl.items] };
}
export async function musicList(what, start = 0, size = 48) {
  const it = await browsing();
  if (what === 'tracks') { const all = await tracksOf(it, uriOf('liked', await ctlUser(it))); return { total: all.length, start, items: all.slice(start, start + size) }; }
  if (what === 'podcasts') { const all = start ? [] : await followedShows(it); return { total: all.length, start, items: all }; }
  const r = await page(it, `/library/${what === 'artists' ? 'artists' : 'albums'}?limit=${Math.min(50, size)}&offset=${start}`, what === 'artists' ? 'artist' : 'album');
  return { total: r.total, start, items: r.items };
}
export async function playlistItems(id) {
  const it = await browsing();
  const items = await tracksOf(it, uriOf(id, id === 'liked' ? await ctlUser(it) : ''));
  return { title: id === 'liked' ? LIKED.title : (known.get(id) || {}).title || 'Playlist', total: items.length, items: items.slice(0, 500) };
}
// An album's songs; an artist's albums (Spotify is searched by the artist's name, and only
// albums that name them are kept).
export async function children(id) {
  const it = await browsing();
  if (/^al\./.test(id)) return { title: (known.get(id) || {}).title || '', items: await tracksOf(it, uriOf(id)) };
  if (/^sh\./.test(id)) return showPage(it, id);
  if (/^ar\./.test(id)) {
    const name = (await item(id)).title;
    if (!name) return { title: '', items: [] };
    const r = await page(it, `/search/albums?q=${encodeURIComponent(name)}&limit=30`, 'album');
    return { title: name, items: r.items.filter(a => a.artist.toLowerCase().split(', ').includes(name.toLowerCase())) };
  }
  throw fail('That isn’t on Spotify any more.', 404);
}
export async function allTracks(id) { const it = await browsing(); return { items: (await tracksOf(it, uriOf(id))).slice(0, 200) }; }
export async function item(id) {
  if (id === 'liked') return LIKED;
  const hit = known.get(id);
  if (hit && hit.episode) { const mine = places.get(`${uidNow()}|${id}`) || { resume: 0, played: false }; return { ...hit, ...mine, viewOffset: mine.resume, year: hit.artist || undefined }; }
  if (hit) return hit; // (the video player's words for where to carry on, and for its second line)
  if (/^ep\./.test(id)) return { sk: SK, id, type: 'track', episode: true, title: '', duration: 0 };
  if (/^sh\./.test(id)) return (await showPage(await browsing(), id)).show;
  // Opened without being listed first (a restart, a link): work it out from its songs.
  const it = await ready();
  const songs = await tracksOf(it, uriOf(id)).catch(() => []);
  const s = songs[0];
  if (/^al\./.test(id) && s) return keep({ sk: SK, id, type: 'album', title: s.album, artist: s.artist, year: s.year, cover: s.cover, thumb: s.cover });
  if (/^ar\./.test(id) && s) return keep({ sk: SK, id, type: 'artist', title: (songs.find(x => x.artistId === id) || s).artist.split(', ')[0], cover: null, thumb: s.cover });
  throw fail('That isn’t on Spotify any more.', 404);
}
export async function search(q) {
  const it = await ready();
  const e = encodeURIComponent(String(q).slice(0, 200));
  const [tr, al, ar, pl, sh, ep] = await Promise.all([
    page(it, `/search/tracks?q=${e}&limit=10`, 'track'), page(it, `/search/albums?q=${e}&limit=8`, 'album'),
    page(it, `/search/artists?q=${e}&limit=6`, 'artist'), page(it, `/search/playlists?q=${e}&limit=6`, 'playlist'),
    page(it, `/search/shows?q=${e}&limit=6`, 'show'), page(it, `/search/episodes?q=${e}&limit=6`, 'episode'),
  ].map(p => p.catch(() => ({ items: [] }))));
  return { items: [...tr.items, ...al.items, ...ar.items, ...pl.items, ...sh.items, ...ep.items] };
}
// Covers come from Spotify's picture servers only.
export function image(q) {
  let u; try { u = new URL(String(q.u || '')); } catch { throw fail('Bad image', 400); }
  if (u.protocol !== 'https:' || !/(^|\.)(scdn\.co|spotifycdn\.com)$/.test(u.hostname)) throw fail('Bad image', 400);
  return fetch(u, { signal: AbortSignal.timeout(10000) });
}

// ---- Playing a song --------------------------------------------------------------------------

const LAG = 0; // how far Spotify's place in a song runs ahead of the sound recorded (s)
const RATE = 44100, BYTES_PER_S = RATE * 4; // what the sound card is recorded as: 16-bit stereo
// Where sound starts in a piece of the recording (a frame's first byte), or -1 if it's all quiet.
export function soundAt(buf) {
  for (let i = 0; i + 1 < buf.length; i += 2) { const v = buf.readInt16LE(i); if (v > 40 || v < -40) return i - (i % 4); }
  return -1;
}

/** Is this song among the person's Liked Songs? */
export async function liked(id) {
  const uri = /^tr\./.test(id) ? uriOf(id) : '';
  if (!uri) throw fail('That isn’t a Spotify song.', 404);
  const it = await ready();
  const r = await ctl(it, `/library/liked?uris=${encodeURIComponent(uri)}`);
  return { liked: !!(((r || {}).items || [])[0] || {}).liked };
}
/** Add the song to their Liked Songs, or take it out. */
export async function setLiked(id, on) {
  const uri = /^tr\./.test(id) ? uriOf(id) : '';
  if (!uri) throw fail('That isn’t a Spotify song.', 404);
  const it = await ready();
  const was = (await liked(id)).liked;
  await ctl(it, '/library/liked', { liked: !!on, uris: [uri] });
  if (likedCount.has(it.uid) && was !== !!on) likedCount.set(it.uid, Math.max(0, likedCount.get(it.uid) + (on ? 1 : -1)));
  return { liked: !!on };
}

/** Picture on or off for the episode that is playing with its video. */
export async function picture(on, uid = uidNow()) {
  const it = inst.get(uid), job = it && it.playing;
  if (!job || !job.video || !it.cdp) return { on: !!on };
  await it.cdp.send('Runtime.evaluate', { expression: DARK(!on) }).catch(() => {});
  return { on: !!on };
}

/**
 * Another place in what is playing, without starting the stream again: Spotify's player is
 * moved while the recording carries on (sound from the old place isn't passed on meanwhile),
 * and the car is told where it now is. A skip past an advert then costs under a second,
 * not the three of opening the stream again.
 */
export async function seek(t, uid = uidNow()) {
  const it = inst.get(uid), job = it && it.playing;
  if (!job || job.seeking || !it.device) throw fail('Nothing to move.', 409);
  const want = Math.max(0, Math.round(Number(t) * 1000) || 0);
  job.seeking = true; job.hold = true;
  try {
    let at = want;
    // Asked, then looked at every 120 ms until Spotify's player says it is there (usually the
    // first or second look); asked again if a second goes by.
    let there = false;
    for (let k = 0; k < 3 && !there; k++) {
      await command(it, 'seek_to', { position: want });
      for (let i = 0; i < 8 && !there; i++) {
        await sleep(120);
        const n = ((await ctl(it, '/connect/devices').catch(() => null)) || {}).now_playing || {};
        if (n.paused && !it.paused) { await command(it, 'resume').catch(() => {}); continue; }
        // (Within 3 s past it: Spotify plays on from there. Not the 8 s a start is given (an episode starts where it was left):
        // "previous" 3 to 8 s into a song took the old place, before the move, for the new one. Found with test/spotify-standin.mjs.)
        if ((n.position || 0) >= want - 1500 && (n.position || 0) <= want + 3000) { at = n.position; there = true; }
      }
    }
    if (it.playing !== job) throw fail('It stopped.', 409);
    job.moved(at / 1000);
    return { t: at / 1000 };
  } finally { job.hold = false; job.seeking = false; }
}

/** A new speed for the episode that is playing as sound, without starting it again. */
export async function speed(v, uid = uidNow()) {
  const it = inst.get(uid), job = it && it.playing;
  if (!job || !job.episode || job.video) throw fail('Nothing to change the speed of.', 409);
  const r = epSpeed(v);
  if (!(await setSpeed(it, r))) throw fail('Spotify didn’t change the speed.');
  job.speed = r;
  return { speed: r };
}

/** Stop was pressed in the car: the song ends and the web player leaves the person's Spotify devices at once (not after the usual half minute). */
export function release(uid = uidNow()) {
  const it = inst.get(uid);
  if (!it) return;
  if (it.playing) it.playing.stop(false);
  park(it);
}

/** The car reported play, pause or stop for the song it's on: the web player follows. */
export function progress(state, uid = uidNow()) {
  const it = inst.get(uid);
  if (!it || !it.playing || !it.device) return;
  if (state === 'paused' && !it.paused) {
    it.paused = true; command(it, 'pause').catch(() => {});
    // (Sound is simply held back while paused. A recording of the screen can't be: it ends, and
    // the car's player asks for the episode again from the same second when Play is pressed.)
    if (it.playing.video) it.playing.stop(true);
  }
  else if (state === 'playing' && it.paused) { it.paused = false; command(it, 'resume').catch(() => {}); }
}

// Tell the web player to play this, from `start` seconds in. Returns the length it reports (s), or 0.
// `ctx`: the album it is played as part of (Spotify then goes on to the album's next song by itself).
async function cue(it, uri, start, always, isOver, ctx) {
  let length = 0;
  await command(it, 'play', ctx ? { uri: ctx, skip_to_uri: uri } : { uri });
  if (start > 0.5 || always) {
    // From part-way in (or an episode, which Spotify starts where it was left): once the web
    // player is playing it, move it there, and only then start passing sound on.
    const now = async () => ((await ctl(it, '/connect/devices').catch(() => null)) || {}).now_playing || {};
    for (let i = 0; i < 40 && !isOver(); i++) { const n = await now(); if (n.track_uri === uri && n.playing) { if (n.duration) length = Math.round(n.duration / 1000); break; } await sleep(250); } // (playing: the same song may still be loaded from before)
    // Asked too soon the move is ignored, and it can leave the song paused: so it's checked,
    // and asked again or started again as needed.
    const want = Math.round(start * 1000);
    await sleep(500);
    for (let k = 0; k < 4 && !isOver(); k++) {
      await command(it, 'seek_to', { position: want });
      await sleep(600);
      const n = await now();
      if (n.paused) { await command(it, 'resume').catch(() => {}); await sleep(300); }
      if ((n.position || 0) >= want - 1500 && (n.position || 0) <= want + 8000) break; // (an episode starts where it was left: far from 0 until the move takes)
    }
  }
  return length;
}

// An episode's speed, set the way a person would: Spotify's own speed button and its menu
// (a speed put straight on its player is put back by Spotify within seconds). Spotify
// stretches the sound itself, at the same pitch. Songs have no speed.
export const EP_SPEEDS = [0.8, 1, 1.2, 1.5, 1.8, 2];
export const epSpeed = (v) => EP_SPEEDS.includes(Number(v)) ? Number(v) : 1;
async function setSpeed(it, speed) {
  const ev = async (expression) => ((await it.cdp.send('Runtime.evaluate', { expression, returnByValue: true, userGesture: true })).result || {}).value;
  const SHOWN = `((document.querySelector('[data-testid="control-button-playback-speed"]') || {}).textContent || '').replace(/[^0-9.]/g, '')`;
  for (let tries = 0; tries < 3; tries++) {
    const shown = await ev(SHOWN);
    if (shown && Number(shown) === speed) { it.rate = speed; return true; }
    const at = await ev(`(() => { const b = document.querySelector('[data-testid="control-button-playback-speed"]'); if (!b) return null; const r = b.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
    if (!at) { await sleep(600); continue; } // (the button comes with the episode)
    for (const type of ['mousePressed', 'mouseReleased']) await it.cdp.send('Input.dispatchMouseEvent', { type, x: at[0], y: at[1], button: 'left', clickCount: 1 });
    await sleep(500);
    await ev(`(() => { const e = [...document.querySelectorAll('[role="menuitemradio"]')].find(e => e.textContent.trim().replace(/x$/i, '') === ${JSON.stringify(String(speed))}); if (e) e.click(); return !!e; })()`);
    await sleep(400);
  }
  return false;
}

// An episode with its picture: the web player's video is made to fill the pretend screen, and
// the screen and the sound card are recorded together. The picture's times (and the sound's)
// are counted in the episode's own seconds, so at a speed the car's player runs its clock
// faster, as it does for any video (public/player.js).
const VIDEO = { w: 1280, h: 720, fps: 30 };
// Run in Spotify's page: wait for the episode's video, then show nothing but it, edge to
// edge. Everything else is hidden, and whatever on the way up from the video would hold it in
// a box (a transform, a clip, a stacking order) is switched off. STAGE_OFF puts the page back.
const STAGE_ON = `(async () => {
  let v = null;
  for (let i = 0; i < 32 && !v; i++) { v = [...document.querySelectorAll('video')].find(x => x.videoWidth); if (!v) await new Promise(r => setTimeout(r, 250)); }
  if (!v) return false;
  document.querySelectorAll('.tc-v, .tc-up').forEach(e => e.classList.remove('tc-v', 'tc-up'));
  const old = document.getElementById('tc-stage'); if (old) old.remove();
  {
    const s = document.createElement('style'); s.id = 'tc-stage';
    s.textContent = 'html.tc-on, html.tc-on body { background: #000 !important; overflow: hidden !important; cursor: none !important; }'
      + ' html.tc-on body * { visibility: hidden !important; }'
      + ' html.tc-on .tc-up { visibility: visible !important; transform: none !important; translate: none !important; rotate: none !important; scale: none !important; animation: none !important; transition: none !important; container-type: normal !important; filter: none !important; backdrop-filter: none !important; perspective: none !important; contain: none !important; clip-path: none !important; overflow: visible !important; opacity: 1 !important; will-change: auto !important; z-index: 2147483646 !important; background: #000 !important; mask: none !important; }'
      + ' html.tc-on video.tc-v { visibility: visible !important; position: fixed !important; left: 0 !important; top: 0 !important; width: 100vw !important; height: 100vh !important; max-width: none !important; max-height: none !important; margin: 0 !important; object-fit: contain !important; background: #000 !important; z-index: 2147483647 !important; transform: none !important; border-radius: 0 !important; }'
      + ' html.tc-on.tc-dark video.tc-v { visibility: hidden !important; }'
      + ' video::-webkit-media-controls { display: none !important; }';
    document.head.appendChild(s);
  }
  v.classList.add('tc-v');
  for (let e = v.parentElement; e && e !== document.documentElement; e = e.parentElement) e.classList.add('tc-up');
  document.documentElement.classList.add('tc-on');
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  const b = v.getBoundingClientRect();
  return b.width >= innerWidth - 2 && b.height >= innerHeight - 2 && b.left <= 1 && b.top <= 1;
})()`;
const STAGE_OFF = `document.documentElement.classList.remove('tc-on', 'tc-dark'); document.querySelectorAll('.tc-v, .tc-up').forEach(e => e.classList.remove('tc-v', 'tc-up'));`;
// The picture off (the car wants the sound alone for now): the same recording carries on, of a
// black screen, which costs about a sixth of the data (330 kb/s against 2,000, measured).
const DARK = (on) => `document.documentElement.classList.${on ? 'add' : 'remove'}('tc-dark')`;
async function streamVideo(req, res, it, id, uri, start, speed, dark, timed = null) {
  let length = (known.get(id) || {}).duration || 0;
  let over = false, watch = null, enc = null;
  const t0 = Date.now();
  const job = { video: true, stop: (replaced) => end(replaced), moved: () => {} };
  it.playing = job;
  function end(replaced) {
    if (over) return;
    over = true;
    clearInterval(watch);
    if (enc) { try { enc.kill('SIGTERM'); } catch {} setTimeout(() => { try { enc.kill('SIGKILL'); } catch {} }, 3000).unref(); }
    it.playedAt = it.busyAt = Date.now();
    if (it.cdp) it.cdp.send('Runtime.evaluate', { expression: STAGE_OFF }).catch(() => {});
    if (it.playing === job) {
      it.playing = null;
      // (Their own Spotify gets its ordinary speed back: the speed is Spotify's setting, not only ours.)
      if (!replaced) { const done = command(it, 'pause').catch(() => {}).then(() => { if (speed !== 1 && !it.playing) return setSpeed(it, 1); }).catch(() => {}).then(() => { if (it.settling === done) it.settling = null; }); it.settling = done; }
    }
  }
  res.on('close', () => end(false));
  try {
    const found = await cue(it, uri, start, true, () => over);
    if (!length && found) length = found;
    await setSpeed(it, speed).catch(() => {});
    // The video is laid over the whole page by style alone. (The browser's own full screen
    // would put its "press Esc" notice and its own play controls in the picture.)
    const full = await it.cdp.send('Runtime.evaluate', { awaitPromise: true, returnByValue: true, expression: STAGE_ON }).then(r => !!(r.result || {}).value, () => false);
    if (full && dark) await it.cdp.send('Runtime.evaluate', { expression: DARK(true) }).catch(() => {});
    if (over) return;
    if (!full) { end(false); throw fail('This episode has no video to show. Play it as sound.', 404, 'NO_VIDEO'); }
    await sleep(150);
  } catch (err) { end(false); if (!res.headersSent) throw err; return; }
  const left = length ? Math.max(1, length - start) : 0;
  // Picture and sound keep the clock times they were recorded at (-copyts) and are counted from
  // one shared moment: left to itself ffmpeg starts each from its own zero, and the sound came
  // out 120 ms ahead of the picture (measured with a flash-and-beep clip; 28 ms this way).
  const wall0 = (Date.now() / 1000).toFixed(3);
  enc = spawn(settings.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-copyts',
    '-thread_queue_size', '512', '-f', 'x11grab', '-framerate', String(VIDEO.fps), '-video_size', `${browser.PIXELS.w}x${browser.PIXELS.h}`, '-draw_mouse', '0', '-i', it.display,
    '-thread_queue_size', '512', '-f', 'pulse', '-i', `${it.sink}.monitor`,
    '-vf', `setpts=(T-${wall0})*${speed}/TB,scale=${VIDEO.w}:${VIDEO.h},format=yuv420p`, '-af', `asetpts=(T-${wall0})*${speed}/TB`,
    '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-crf', '23', '-maxrate', '4500k', '-bufsize', '9000k', '-profile:v', 'high', '-g', String(VIDEO.fps / 2), '-r', String(VIDEO.fps), // (a keyframe every half second: after a skip the picture is back that much sooner)
    '-c:a', 'aac', '-b:a', '256k', '-ac', '2', '-ar', '48000',
    ...(left ? ['-t', left.toFixed(3)] : []),
    '-output_ts_offset', start.toFixed(3), '-avoid_negative_ts', 'disabled',
    '-f', 'mp4', '-movflags', '+empty_moov+default_base_moof+frag_discont', '-frag_duration', '200000', 'pipe:1'], // (small pieces: it arrives only as fast as it plays)
  { stdio: ['ignore', 'pipe', 'pipe'], env: { ...soundEnv(), DISPLAY: it.display } });
  let said = '';
  enc.stderr.on('data', d => { said = (said + d).slice(-400); });
  enc.on('error', () => end(false));
  enc.stdout.once('data', (chunk) => {
    if (res.destroyed) return;
    res.status(200).set({ 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no',
      'X-Duration': String(length || 0), 'X-Start': String(start || 0), 'X-Video': 'spotify', 'X-Live': '0', 'X-Height': String(VIDEO.h), 'X-Realtime': '1', 'X-Speed': String(speed) });
    res.write(chunk);
    if (timed) { timed.step('recorded'); timed.end(); }
    tap(req, res, chunk, enc.stdout); // (a rear screen following this vehicle's front: lib/mirror.js)
    enc.stdout.pipe(res);
  });
  enc.on('close', (code) => {
    if (code && !over && said) console.warn(`Spotify video: ${said.trim().split('\n').pop().slice(0, 200)}`);
    end(false);
    if (!res.headersSent && !res.destroyed) res.status(502).json({ error: 'Spotify didn’t start this episode. Try again.', ref: log.fail({ svc: 'spotify', op: 'episode video', item: id, error: 'no picture came from the recording' }) }); else if (!res.destroyed) res.end();
  });
  let seen = false;
  watch = setInterval(async () => {
    const now = ((await ctl(it, '/connect/devices').catch(() => null)) || {}).now_playing || {};
    if (over) return;
    if (now.track_uri === uri) seen = true;
    else if (seen && now.track_uri) end(false);
    else if (!seen && Date.now() - t0 > 25000) end(false);
  }, 1500);
}

/**
 * One song, as a sound-only stream from `start` seconds in. The web player is told to play
 * it; its sound card is recorded, and what's recorded goes to the car from the first sound
 * until the song's length has passed.
 */
export async function stream(req, res, id, start = 0, opts = {}) {
  const uri = /^(tr|ep)\./.test(id) ? uriOf(id) : '';
  if (!uri) throw fail('That isn’t a Spotify song.', 404);
  const episode = /^ep\./.test(id), speed = episode ? epSpeed(opts.speed) : 1;
  const firstSound = log.timer('spotify', episode && opts.video ? 'episode first picture' : 'first sound', { item: id, start: startOf(uidNow()) }); // (the wait to start on Admin → Sessions)
  const it = await player();
  firstSound.step('player ready');
  if (it.b) await browser.use(it.b, 'spotify'); // (its tab in front of its own Chrome: the person's other services play on in theirs)
  // One song into the next without a gap. Only one song can be loaded at a time, so the next
  // can't be made ready as other music is. Instead the song is played as part of its album
  // (`ctx`), Spotify goes on to the album's next song by itself, and the recording is never
  // stopped: the car asks for the next song while this one plays (`after`), that request
  // waits, and at the song's last sample the sound goes to it instead (take() below).
  const ctx = !episode && /^al\./.test(String(opts.ctx || '')) ? uriOf(opts.ctx) : '';
  const lead = it.playing;
  const follows = !!opts.after && !!ctx && !start && !!lead && lead.id === opts.after && lead.ctx === ctx && !lead.next && !lead.video && !it.paused;
  // (A request to follow that can't: refused, never a takeover of the song that is playing.)
  if (opts.after && !follows) throw fail('That song isn’t up next.', 409);
  if (lead && !follows) lead.stop(true);
  if (!follows) it.paused = false;
  it.playedAt = Date.now();
  if (episode && opts.video) return streamVideo(req, res, it, id, uri, start, speed, !!opts.dark, firstSound);
  let length = (known.get(id) || {}).duration || 0; // seconds; asked of the player below if it isn't known
  let over = false, live = false, armed = false, sent = 0, watch = null, played = 0; // armed: the web player is where the car asked to start
  let exact = length; // the length to the millisecond, once the web player has said it
  let t0 = Date.now();
  let cap = follows ? null : standIn ? standIn.recorder(it) : spawn(BIN.parec, [`--device=${it.sink}.monitor`, '--format=s16le', `--rate=${RATE}`, '--channels=2', '--raw', '--latency-msec=40'], { stdio: ['ignore', 'pipe', 'ignore'], env: soundEnv() });
  const enc = spawn(settings.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-probesize', '32', '-analyzeduration', '0', '-fflags', 'nobuffer', '-f', 's16le', '-ar', String(RATE), '-ac', '2', '-i', 'pipe:0', // (plain sound: nothing to look at first, so the first piece goes out at once)
    '-c:a', 'aac', '-b:a', '320k', '-ar', '48000', '-output_ts_offset', start.toFixed(3), '-avoid_negative_ts', 'disabled', // (or the mp4 muxer drops the offset again)
    '-f', 'mp4', '-movflags', '+empty_moov+default_base_moof+frag_discont', '-frag_duration', '100000', 'pipe:1'], { stdio: ['pipe', 'pipe', 'ignore'] });
  enc.stdin.on('error', () => {});
  const job = { id, uri, ctx, next: null, episode, speed, stop: (replaced) => end(replaced), moved: (sec) => { played = sec - start; } }; // (speed, moved: changed while it plays by speed() and seek() above)
  if (follows) lead.next = job; else it.playing = job;
  // The song is over, or the car went away: stop recording, let what's encoded go out.
  // `handed`: the recording goes on, for the song that follows.
  function end(replaced, handed) {
    if (over) return;
    over = true;
    clearInterval(watch);
    if (lead && lead.next === job) lead.next = null; // (it was still waiting its turn)
    if (job.next) { const n = job.next; job.next = null; if (!handed) n.stop(true); } // (no sound will be passed on: the car starts that song the usual way)
    if (cap && !handed) { try { cap.kill('SIGKILL'); } catch {} }
    try { enc.stdin.end(); } catch {}
    setTimeout(() => { try { enc.kill('SIGKILL'); } catch {} }, 4000).unref();
    it.playedAt = it.busyAt = Date.now();
    if (it.playing === job) {
      it.playing = null;
      // (Their own Spotify gets its ordinary speed back: the speed is Spotify's setting, not only ours.)
      if (!replaced && !handed) { const done = command(it, 'pause').catch(() => {}).then(() => { if (job.speed !== 1 && !it.playing) return setSpeed(it, 1); }).catch(() => {}).then(() => { if (it.settling === done) it.settling = null; }); it.settling = done; }
    }
  }
  res.on('close', () => end(false));
  const wire = (c) => {
    c.removeAllListeners('error'); c.removeAllListeners('exit'); c.stdout.removeAllListeners('data'); // (the song before had it)
    c.on('error', () => end(false));
    c.on('exit', () => end(false)); // the recorder stopped: nothing more will come
    c.stdout.on('data', onData);
  };
  if (!follows) setTimeout(() => { if (!live) end(false); }, 20000).unref(); // no sound at all: say so instead of waiting for ever
  enc.on('error', () => end(false));
  // The song before reached its last sample: the recording is this song's from here.
  job.take = (c, first) => {
    if (over) { try { c.kill('SIGKILL'); } catch {} return; }
    cap = c; t0 = Date.now(); live = true; armed = true;
    it.playing = job; it.playedAt = Date.now();
    wire(c);
    if (first && first.length) onData(first);
    watching();
  };
  const hand = (rest) => { const n = job.next; job.next = null; end(false, true); n.take(cap, rest); };
  function onData(b) {
    if (over || it.paused || !armed || job.hold) return; // (hold: Spotify's player is being moved, see seek())
    if (!live) {
      const at = soundAt(b);
      if (at < 0 && Date.now() - t0 < 12000) return; // still loading the song
      live = true;
      if (at > 0) b = b.subarray(at);
    }
    // How much of the song or episode this is: at a speed, each second of sound is that many of it.
    // The song's last sample: what comes after it in this piece belongs to the next song.
    let rest = null;
    const len = exact || length;
    if (len) {
      const room = Math.max(0, Math.floor((len - start - played) / job.speed * BYTES_PER_S / 4) * 4);
      if (b.length >= room) { rest = b.subarray(room); b = b.subarray(0, room); }
    }
    played += b.length / BYTES_PER_S * job.speed;
    sent += b.length;
    if (b.length) enc.stdin.write(b);
    if (rest) { if (job.next && !it.paused) hand(rest); else end(false); }
  }
  if (cap) wire(cap);
  enc.stdout.once('data', (chunk) => {
    firstSound.step('song started and recorded'); firstSound.end();
    if (res.destroyed) return;
    res.status(200).set({ 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no',
      'X-Duration': String(length || 0), 'X-Start': String(start || 0), 'X-Video': 'audio', 'X-Live': '0', 'X-Height': '', 'X-Realtime': '1', 'X-Speed': String(speed) });
    res.write(chunk);
    // (A following screen with its sound on hears it from the splitter, on this stream's own clock: lib/mirror.js.
    // Its times count only the sound passed on, from `start`: a pause or a move adds none.)
    tap(req, res, chunk, enc.stdout);
    enc.stdout.pipe(res);
  });
  enc.on('close', () => { end(false); if (!res.headersSent && !res.destroyed) res.status(502).json({ error: 'Spotify didn’t start this song. Try again.', ref: log.fail({ svc: 'spotify', op: 'song', item: id, error: 'the recording ended with no sound sent' }) }); else if (!res.destroyed) res.end(); });

  // What the web player says it's on: the song's length if we didn't have it, and a stop if
  // it has moved to another song (Spotify carries on with something similar by itself).
  function watching() {
    let seen = false;
    watch = setInterval(async () => {
      const now = ((await ctl(it, '/connect/devices').catch(() => null)) || {}).now_playing || {};
      if (over) return;
      if (now.track_uri === uri) {
        seen = true;
        if (!length && now.duration) length = Math.round(now.duration / 1000);
        if (ctx && now.duration) exact = now.duration / 1000;
        // Played as part of an album, the song must end where Spotify ends it: our count of
        // the sound (which starts at the first sound heard) is put right by Spotify's own.
        if (ctx && live && !it.paused && !job.hold && now.position != null) { const off = now.position / 1000 - LAG - (start + played); if (Math.abs(off) > 0.15 && Math.abs(off) < 4) played += off; }
        if (process.env.SPOTIFY_DEBUG && now.position != null) console.log(`spotify ${id.slice(-6)}: at ${(start + played).toFixed(2)} s by our count, ${(now.position / 1000).toFixed(2)} by Spotify, of ${exact}`);
      }
      else if (now.track_uri && job.next && now.track_uri === job.next.uri) hand(null); // (Spotify is already on the next song: our count was late)
      else if (seen && now.track_uri) end(false);
      else if (!seen && Date.now() - t0 > (follows ? 6000 : 20000)) end(false);
    }, 1500);
  }
  if (follows) return; // (it waits for take())
  try {
    const found = await cue(it, uri, start, episode, () => over, ctx);
    if (!length && found) length = found;
    if (episode) await setSpeed(it, speed).catch(() => {});
    armed = true;
  } catch (err) { end(false); if (!res.headersSent) throw err; return; }
  watching();
}

// What Diagnostics shows: who has Spotify running (never names).
export const running = () => ({ people: inst.size, playing: [...inst.values()].filter(x => x.playing).length });
