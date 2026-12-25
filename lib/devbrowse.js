// Browser: a Chrome on the server, its tab drawn live on a canvas in the vehicle's browser and steered by touch (the
// Browser tab in the dock, /browse, public/browse.js). Each person adds it for themselves under Settings → Sources; until
// they do, the app shows no way to it and nothing of it starts for them. BROWSER=0 takes it off this server.
//
// It opens any site, so it is kept apart from everything else here:
//   - its Chrome runs in Chrome's own sandbox, the only one here that does. A server whose container can't give it one
//     doesn't offer Browser (lib/browser.js sandboxed(); Admin → Server says what to add);
//   - its only way out is a proxy of its own (lib/devproxy.js), which reaches the internet's web ports and nothing at
//     home, for everyone, the owner too. The same goes for the address box, favorites and the start page;
//   - it starts with nobody signed in anywhere. A person may have it signed in to their TesFlix services too (Settings →
//     Browser, off until they turn it on: share()).
//
// One Chrome for it for each person (lib/browser.js, as `devbrowse`: counted with the others and by the memory
// kept of them), with a profile of its own for each person, its cookies kept until they clear them (the bar's Clear
// cookies), its downloads refused, its pages shown as to a touch tablet at the size the vehicle asked for. Its picture and
// sound are encoded and carried by a process of its own (lib/devbrowse-media.mjs), by WebRTC or over the page's socket, as
// the page asks. When the page closes, the encoding stops at once.
//
// Kept ready (the owner's choice of 2026-12-21): while one of the person's screens has TesFlix open, their Chrome for
// this is started behind, on the page they were last on (else their start page), so Browser opens on it at once; it is
// let go 10 minutes after their screens were last seen with no Browser open (present(), below).
//
// Kept: the page's figures every 5 s, one JSON line each, in <config>/stats/devbrowse.jsonl (no address visited and
// nothing typed). Who added it is in the config (`browse`). Each person's start page and the page they were last on are kept
// in their own Chrome profile, beside its cookies and history (keptOf): Clear cookies forgets the last page, as it forgets
// the rest of what Chrome keeps.
import fs from 'node:fs';
import path from 'node:path';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { WebSocketServer } from 'ws';
import * as config from './config.js';
import { settings } from './config.js';
import { stage } from './stage.js';
import { webUrl } from './netguard.js';
import * as auth from './auth.js';
import * as friends from './friends.js';
import * as browser from './browser.js';
import * as devproxy from './devproxy.js';
import * as pagevideo from './pagevideo.js';
import * as youtube from './youtube.js';
import * as who from './who.js';
import { WEB } from './webservices.js';

const NAME = 'devbrowse';
/** Is Browser offered on this server: not turned off (BROWSER=0), and its Chrome can have its sandbox. */
export const on = () => stage('BROWSER') !== 'off' && browser.sandboxed();
const choices = () => (config.get().browse || {}).people || {};
/** What person `uid` ('owner', or a friend's) chose: {on: they added it, share: signed in to their TesFlix services here too}. */
export function chosen(uid) { const c = choices()[String(uid)] || {}; return { on: c.on === true, share: c.share === true }; }
function choose(uid, patch) { config.update({ browse: { ...(config.get().browse || {}), people: { ...choices(), [String(uid)]: { ...chosen(uid), ...patch } } } }); }
/** Does this person have it: offered here, and added by them? */
export const has = (uid) => on() && chosen(uid).on;
/** A friend who is switched off or declined: their choice goes, and their Browser stops. */
export function forget(uid) {
  uid = String(uid); shut(uid);
  if (!choices()[uid]) return;
  const people = { ...choices() }; delete people[uid];
  config.update({ browse: { ...(config.get().browse || {}), people } });
}
const here = path.dirname(fileURLToPath(import.meta.url));
const env = (k) => process.env[`BROWSER_${k}`] || process.env[`DEVBROWSE_${k}`]; // (DEVBROWSE_…: their names while this was a trial)
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
// The largest page the vehicle may ask for (its screen is about 1280×800 less the strip): the screen Chrome draws on.
const MAX_W = clamp(Number(process.env.DEVBROWSE_MAX_WIDTH) || 1280, 320, 1920);
const MAX_H = clamp(Number(process.env.DEVBROWSE_MAX_HEIGHT) || 1024, 240, 1200);
// The one UDP port the picture and sound arrive on (map it in Docker, forward it on the router), and the addresses the
// vehicle is told to send to (numbers or names, comma-separated); with none, the server asks a STUN server what its
// public address is.
export const UDP_PORT = clamp(Number(env('UDP_PORT')) || 8771, 1024, 65534);
const ADVERTISE = String(env('PUBLIC_IP') || '').split(',').map(s => s.trim()).filter(Boolean);
export const GOOGLE = 'https://www.google.com/';
const START = webUrl(env('START')) || GOOGLE; // (a person's own start page, where they set one, comes first: startOf)
const WS_KBPS = clamp(Number(process.env.DEVBROWSE_WS_KBPS) || 4000, 300, 20000);
const LET_GO = 60e3, AWAY = 10 * 60e3;
const STATS = () => path.join(settings.configDir, 'stats', 'devbrowse.jsonl');
const HELPER = fileURLToPath(new URL('./devbrowse-media.mjs', import.meta.url));

// ---- Addresses: 404 where Browser isn't offered ----------------------------------------------------------------------------
const MINE = /^\/(browse|api\/browse|v\/[^/]+\/browse)(-worker)?([./]|$)/i;
/** Before everything else: any address of Browser's answers 404 where it isn't offered. */
export function gate(req, res, next) {
  if (!MINE.test(req.path)) return next();
  if (!on()) return res.status(404).type('text/plain').send('Not found');
  next();
}
/** The person signed in on this request, if they may use Browser: {role, uid}, else null. (A friend: only while let in.) */
async function personOf(req) {
  const s = auth.sessionOf(req);
  if (!s) return null;
  if (s.role !== 'friend') return { role: 'owner', uid: 'owner' };
  return (await friends.state(String(s.uid)).catch(() => '')) === 'on' ? { role: 'friend', uid: String(s.uid) } : null;
}
// What the page may report, and how (anything else it sends is left out of the log).
const NUM = ['fps', 'kbps', 'rttMs', 'lost', 'lostPct', 'dropped', 'tapMed', 'tapP95', 'taps', 'missed', 'backlogKB', 'backlogMs', 'w', 'h', 'est', 'rung', 'rungFps', 'restarts', 'nacks', 'srvDrops', 'switches', 'audioPkts', 'jitterMs', 'inflightMs'];
const WORDS = { kind: ['webrtc', 'ws'], path: ['track', 'frames', 'socket', ''], sound: ['frames', 'video', 'socket', 'none', ''], ice: ['new', 'checking', 'connecting', 'connected', 'disconnected', 'failed', 'closed', ''] };
export function statsLine(body, role, at = new Date()) {
  const b = body && typeof body === 'object' ? body : {};
  const out = { at: at.toISOString(), who: role };
  for (const [k, list] of Object.entries(WORDS)) out[k] = list.includes(b[k]) ? b[k] : '';
  out.drive = b.drive === true ? true : b.drive === false ? false : null; // (the page's guess)
  for (const k of NUM) { const v = Number(b[k]); if (b[k] !== null && b[k] !== undefined && b[k] !== '' && Number.isFinite(v)) out[k] = Math.round(v * 10) / 10; }
  return JSON.stringify(out);
}
// Their own requests: the person signed in, and (but for adding it) only once they added Browser.
const theirs = (fn, any = false) => async (req, res) => {
  const p = await personOf(req);
  if (!p) return res.status(401).json({ error: 'Sign in to TesFlix first.' });
  if (!any && !chosen(p.uid).on) return res.status(403).json({ error: 'Add Browser under Settings → Sources first.' });
  req.who = req.who || who.make(p.role, p.uid, null); // (whose screens a change reaches: server.js settingsScope)
  return fn(req, res, p);
};
/** Its page, its settings and its figures. Mounted after gate(), before the app's own static files. */
export function router() {
  const r = express.Router();
  r.get('/browse', async (req, res) => {
    const p = await personOf(req);
    if (!p) return res.status(401).type('text/plain').send('Sign in to TesFlix first.');
    if (!chosen(p.uid).on) return res.redirect('/#/settings/sources');
    res.set('Cache-Control', 'no-store').type('html').sendFile(path.join(here, '..', 'public', 'browse.html'));
  });
  // Added (Settings → Sources → Add), and removed: with {clear}, everything it kept for them goes too.
  r.post('/api/browse/enable', theirs((req, res, p) => { choose(p.uid, { on: true }); res.json({ ok: true }); }, true));
  r.post('/api/browse/remove', theirs(async (req, res, p) => {
    choose(p.uid, { on: false, share: false });
    await shut(p.uid);
    if ((req.body || {}).clear === true) await wipe(p.uid);
    res.json({ ok: true });
  }, true));
  // Signed in here to their TesFlix services too, or not ({on}). Turned off, those sites' cookies are taken out of Browser again.
  r.post('/api/browse/share', theirs(async (req, res, p) => {
    const want = (req.body || {}).on === true, had = chosen(p.uid).share;
    choose(p.uid, { share: want });
    const s = sessions.get(p.uid);
    if (want && !had) { if (s && s.cdp) await share(s); }
    else if (!want && had) await unshare(p.uid, s);
    res.json({ share: want });
  }));
  // The person's start page (Settings → Browser): {start, set, google}; set with {start} (an address or a name with a dot), or '' for Google.
  r.get('/api/browse/start', theirs((req, res, p) => {
    const k = keptOf(p.uid);
    res.json({ start: k.start || START, set: !!k.start, google: START, favs: k.favs.map(({ url, name }) => ({ url, name })), sites: k.sites.length, share: chosen(p.uid).share });
  }));
  // The sites Browser fills in from, forgotten (Settings → Browser): how many there were.
  r.post('/api/browse/sites/forget', theirs((req, res, p) => {
    const n = keptOf(p.uid).sites.length;
    keep(p.uid, { sites: [] });
    res.json({ forgot: n });
  }));
  // A favorite renamed from Settings → Browser ({url, name}): 20 characters at most, as in Browser.
  r.post('/api/browse/favs/rename', theirs((req, res, p) => {
    const url = String((req.body || {}).url || ''), name = nameOf((req.body || {}).name);
    if (!name) return res.status(400).json({ error: 'Give it a name.' });
    const favs = keptOf(p.uid).favs.map(f => (f.url === url ? { ...f, name } : f));
    keep(p.uid, { favs });
    const s = sessions.get(p.uid); if (s) tell(s, { t: 'favs', favs }); // (a Browser open meanwhile shows the new name)
    res.json({ favs: favs.map(({ url: u, name: n }) => ({ url: u, name: n })) });
  }));
  // A favorite removed from Settings → Browser ({url}): the rest as they are.
  r.post('/api/browse/favs/remove', theirs((req, res, p) => {
    const url = String((req.body || {}).url || '');
    const favs = keptOf(p.uid).favs.filter(f => f.url !== url);
    keep(p.uid, { favs });
    const s = sessions.get(p.uid); if (s) tell(s, { t: 'favs', favs }); // (a Browser open meanwhile shows it gone)
    res.json({ favs: favs.map(({ url: u, name }) => ({ url: u, name })) });
  }));
  r.post('/api/browse/start', theirs((req, res, p) => {
    const raw = String((req.body || {}).start || '').trim().slice(0, 2000);
    const url = raw ? toUrl(raw) : '';
    if (raw && (!url || url.startsWith('https://www.google.com/search?') || !webUrl(url))) return res.status(400).json({ error: 'That isn’t an address of a page on the internet.' });
    keep(p.uid, { start: url || '' });
    res.json({ start: url || START, set: !!url, google: START });
  }));
  r.post('/api/browse/stats', theirs((req, res, p) => {
    try {
      fs.mkdirSync(path.dirname(STATS()), { recursive: true });
      const size = (() => { try { return fs.statSync(STATS()).size; } catch { return 0; } })();
      if (size < 64 * 1024 * 1024) fs.appendFileSync(STATS(), statsLine(req.body, p.role) + '\n');
    } catch {}
    res.json({ ok: true });
  }));
  return r;
}

// ---- The socket: signalling, input, and the picture when it goes this way -------------------------------------------------
const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024, perMessageDeflate: false });
export const isSocket = (p) => p === '/api/browse/ws';
/** server.js hands over the upgrade for isSocket() addresses. */
export async function upgrade(req, socket, head) {
  const no = (line) => { try { socket.write(`HTTP/1.1 ${line}\r\n\r\n`); socket.destroy(); } catch {} };
  if (!on()) return no('404 Not Found');
  req.get = (h) => req.headers[String(h).toLowerCase()];
  let from = ''; try { from = new URL(req.headers.origin).host; } catch {}
  if (!from || (from !== req.headers.host && from !== req.headers['x-forwarded-host'])) return no('403 Forbidden'); // (only from our own page)
  const p = await personOf(req);
  if (!p) return no('401 Unauthorized');
  if (!chosen(p.uid).on) return no('403 Forbidden');
  wss.handleUpgrade(req, socket, head, (ws) => attach(ws, p));
}

// ---- Each person's Browser ---------------------------------------------------------------------------------------------------
const sessions = new Map(); // uid -> {person, ws, b, cdp, proxy, media, size, ...}
let rtcHolder = ''; // (whose Browser has the UDP port: one at a time)
browser.onUsing(NAME, (uid) => { const s = sessions.get(uid); return !!(s && s.ws); });
browser.onGone(NAME, (uid) => { const s = sessions.get(uid); if (s) { s.b = null; s.cdp = null; s.up = null; s.video = null; s.started = false; stopMedia(s); tell(s, { t: 'gone', reason: 'The browser on the server was closed.' }); } });
const tell = (s, m) => { try { if (s.ws && s.ws.readyState === 1) s.ws.send(JSON.stringify(m)); } catch {} };

function sessionOf(person) {
  let s = sessions.get(person.uid);
  if (!s) { s = { person, ws: null, b: null, cdp: null, proxy: null, media: null, size: null, started: false, up: null, letGo: null, mode: 'webrtc', focus: null }; sessions.set(person.uid, s); }
  return s;
}
function attach(ws, person) {
  const s = sessionOf(person);
  clearTimeout(s.letGo);
  if (s.ws && s.ws !== ws) { tell(s, { t: 'gone', reason: 'Browser was opened on another screen.' }); try { s.ws.close(4001); } catch {} }
  s.ws = ws;
  ws.on('message', (d, bin) => {
    if (bin) return;
    let m; try { m = JSON.parse(String(d)); } catch { return; }
    handle(s, ws, m).catch((err) => tell(s, { t: 'error', reason: err.message }));
  });
  ws.on('close', () => {
    if (s.ws !== ws) return;
    s.ws = null;
    stopMedia(s);
    later(s);
  });
}
// Let go once no Browser is open and the person's screens haven't been seen for 10 minutes: looked at every minute.
function later(s) {
  clearTimeout(s.letGo);
  s.letGo = setTimeout(() => { if (s.ws) return; if (Date.now() - (seenAt.get(s.person.uid) || 0) < AWAY) return later(s); letGo(s); }, LET_GO);
  s.letGo.unref();
}

// ---- Kept ready --------------------------------------------------------------------------------------------------------
// A person's page asked who they are (server.js, about once a minute while it is open): seen now. With Browser added and no
// Chrome of theirs for this yet, one is started behind, as a warm-up (the first let go when room is needed, browser.room()),
// and never by letting another Chrome go (browser.roomFor), on the page they were last on, else their start page.
const seenAt = new Map(); // person -> when one of their screens was last seen
export function present(w) {
  if (!w) return;
  const uid = w.role === 'friend' ? String(w.uid) : 'owner';
  if (!has(uid)) return;
  seenAt.set(uid, Date.now());
  const had = sessions.get(uid);
  if (had && (had.b || had.up)) return;
  if (!browser.available()) return;
  const r = browser.roomFor(uid, NAME);
  if (!r.ok || r.evict) return;
  setImmediate(async () => {
    try {
      if (w.role === 'friend' && (await friends.state(uid).catch(() => '')) !== 'on') return;
      const s = sessionOf(w.role === 'friend' ? { role: 'friend', uid } : { role: 'owner', uid: 'owner' });
      if (s.b || s.up || !has(uid)) return;
      await who.run(who.make(w.role, uid, null), () => who.withValues({ warming: true }, () => up(s)));
      if (!s.started && s.cdp) { s.started = true; await s.cdp.send('Page.navigate', { url: firstPage(s) }).catch(() => {}); }
      if (!s.ws) later(s);
    } catch (err) { console.warn(`Browser: couldn’t be kept ready (${String(err && err.message || err).slice(0, 120)})`); }
  });
}
// ---- The person's own sign-ins, given to it -----------------------------------------------------------------------------
// Only for a person who turned it on (Settings → Browser), and off again takes them out. As it starts, the sign-ins of the person's services (each one's Chrome on the server: lib/browser.js cookiesOf) are
// given to it, so their sites here are signed in as they are in TesFlix. Only the person's own, never anyone else's. Two copies of a sign-in: one
// signed out on its site stays signed in in the other; signing out of the service in TesFlix takes it out of here too
// (lib/browser.js forget, from every profile of the person's). A service stays on this list once a copy has been seen to
// keep working in both; the log says which were given, and how many cookies, never what they hold.
export const SHARE = () => [
  ['netflix', 'Netflix', ['netflix.com', 'netflix.net']], ['prime', 'Prime Video', ['amazon.com', 'primevideo.com']], ['appletv', 'Apple TV', ['apple.com']],
  ['ytv', 'YouTube TV', ['google.com', 'youtube.com']], ['spotify', 'Spotify', ['spotify.com']],
  ...[...WEB.values()].map(w => [w.id, w.name, (w.spec && w.spec.sites) || []]),
];
async function share(s) {
  if (!chosen(s.person.uid).share) return;
  const got = [];
  for (const [name, label, sites] of SHARE()) {
    if (!sites.length) continue;
    let list = []; try { list = await browser.cookiesOf(s.person.uid, name, sites); } catch (err) { console.warn(`Browser: ${label}’s sign-in couldn’t be read (${String(err && err.message || err).slice(0, 100)})`); }
    if (!list.length) continue;
    let n = list.length;
    try { await s.cdp.send('Network.setCookies', { cookies: list }); }
    catch { n = 0; for (const c of list) { try { await s.cdp.send('Network.setCookie', c); n++; } catch {} } } // (one Chrome won't take: the rest one by one)
    if (n) got.push(`${label} ${n}`);
  }
  if (got.length) console.log(`Browser: ${s.person.role === 'friend' ? `friend:${s.person.uid}` : 'the owner'} is signed in here as in TesFlix (cookies: ${got.join(', ')})`);
}
// Those sites' cookies taken out of Browser again: from its Chrome if it runs, and if it doesn't as it next starts (browser.forgetIn).
async function unshare(uid, s) {
  const sites = [...new Set(SHARE().flatMap(x => x[2]))];
  await browser.forgetIn(uid, NAME, sites);
  if (s && s.cdp) await s.cdp.send('Page.reload', {}).catch(() => {});
}
/** Where a Chrome of the person's opens first: the page they were last on, else their start page. */
function firstPage(s, asked = '') {
  const k = keptOf(s.person.uid), want = asked || k.last || k.start || START;
  return allowedFor(s, want) ? want : START;
}
function letGo(s) {
  if (s.ws) return;
  stopMedia(s);
  if (s.b) { const b = s.b; s.b = null; browser.release(b, NAME); }
  if (s.proxy) { s.proxy.close(); s.proxy = null; }
  sessions.delete(s.person.uid);
}

/** Person `uid`'s Browser stopped now, whether or not it is open on a screen. */
async function shut(uid) {
  const s = sessions.get(uid);
  if (!s) return;
  if (s.up) await s.up.catch(() => {});
  if (s.ws) { tell(s, { t: 'gone', reason: 'Browser was removed.' }); const ws = s.ws; s.ws = null; try { ws.close(4001); } catch {} }
  clearTimeout(s.letGo);
  letGo(s);
}
/** What it kept for person `uid` deleted: cookies, history, favorites, start page. Tried again once its Chrome has closed. */
async function wipe(uid) {
  const dir = browser.profileOf(uid, NAME);
  for (let i = 0; i < 12; i++) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    await new Promise(r => setTimeout(r, 400));
    if (i > 3 && !fs.existsSync(dir)) return;
  }
}

/** The page's size, as Chrome is to lay it out: whole pixels, no larger than the screen it draws on, its shape kept. */
export function fit(w, h) {
  w = Math.round(Number(w) || 1280); h = Math.round(Number(h) || 720);
  w = clamp(w, 320, 4096); h = clamp(h, 240, 4096);
  const k = Math.min(1, MAX_W / w, MAX_H / h);
  return { w: Math.max(2, Math.floor(w * k / 2) * 2), h: Math.max(2, Math.floor(h * k / 2) * 2) };
}
/** What was typed in the address box, as an address: one as written, a name with a dot, or words to search for. */
export function toUrl(q) {
  q = String(q || '').trim().slice(0, 2000);
  if (!q) return null;
  if (/^https?:\/\//i.test(q)) { try { return new URL(q).href; } catch { return null; } }
  if (/^[^\s/?#]+\.[^\s/?#]{2,}(:\d+)?([/?#]\S*)?$/.test(q) && !/^\d+(\.\d+)?$/.test(q)) { try { return new URL(`https://${q}`).href; } catch {} }
  return `https://www.google.com/search?q=${encodeURIComponent(q)}`;
}

// ---- Each person's start page and last page, in their own Chrome profile ---------------------------------------------
const keptFile = (uid) => path.join(browser.profileOf(String(uid), NAME), 'tesflix-browser.json');
/** Person `uid`'s {start, last, favs} ('' or [] for none): only addresses on the internet. */
export function keptOf(uid) {
  let k = {}; try { k = JSON.parse(fs.readFileSync(keptFile(uid), 'utf8')) || {}; } catch {}
  return { start: webUrl(k.start) || '', last: webUrl(k.last) || '', favs: favsOf(k.favs), sites: sitesOf(k.sites) };
}
// ---- Filling in the address box ------------------------------------------------------------------------------------------
// The sites a person goes to here (each one's address, its page title, how often, when last), for filling in what they
// type: up to 200, the most visited kept. Kept beside the rest, and gone with Clear cookies, as the last page is.
const MAX_SITES = 200;
const HOST = /^[a-z0-9.-]{1,253}(:\d{1,5})?$/i;
function sitesOf(list) {
  return (Array.isArray(list) ? list : []).filter(x => x && HOST.test(String(x.host || '')) && /^https?:$/.test(String(x.scheme || 'https:')))
    .slice(0, MAX_SITES).map(x => ({ host: String(x.host).toLowerCase(), scheme: x.scheme === 'http:' ? 'http:' : 'https:', title: String(x.title || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80), n: Math.max(1, Math.min(1e6, Number(x.n) | 0)), at: Number(x.at) || 0 }));
}
/** A visit to `url` (its page `title`) added to the person's sites. */
export function visited(uid, url, title = '') {
  let u; try { u = new URL(url); } catch { return; }
  const host = u.host.toLowerCase().replace(/^www\./, '');
  const sites = keptOf(uid).sites, had = sites.find(x => x.host === host);
  if (had) { had.n++; had.at = Date.now(); if (u.pathname === '/' && title) had.title = String(title).slice(0, 80); }
  else sites.push({ host, scheme: u.protocol, title: u.pathname === '/' ? String(title).slice(0, 80) : '', n: 1, at: Date.now() });
  sites.sort((a, b) => b.n - a.n || b.at - a.at);
  keep(uid, { sites: sites.slice(0, MAX_SITES) });
}
/** What to fill in and offer for `q` typed in the address box: {inline (an address the words begin, '' for none), items:
 *  [{kind: 'fav'|'site', url, text, sub}]}, the person's favorites first, then the sites they go to most. Pure, for the tests. */
export function suggest(q, { favs = [], sites = [] } = {}) {
  q = String(q || '').trim().toLowerCase();
  if (!q || /\s/.test(q)) return { inline: '', items: [] };
  const bare = q.replace(/^https?:\/\//, '').replace(/^www\./, '');
  const begins = (host) => host.startsWith(bare) || host.startsWith(`www.${bare}`);
  const items = [], seen = new Set();
  for (const f of favs) {
    const host = hostOf(f.url);
    if (!begins(host) && !String(f.name || '').toLowerCase().startsWith(q)) continue;
    seen.add(host); items.push({ kind: 'fav', url: f.url, text: f.name, sub: host });
  }
  for (const s of sites) {
    if (!begins(s.host) || seen.has(s.host)) continue;
    seen.add(s.host); items.push({ kind: 'site', url: `${s.scheme}//${s.host}/`, text: s.title || s.host, sub: s.host });
  }
  const first = items.map(x => x.sub).find(begins) || '';
  return { inline: first && first.startsWith(bare) ? first : '', items: items.slice(0, 3) };
}
// Google's own suggestions for the words (as Chrome asks for them while a person types): five at most, '' answered with none.
async function googleSays(q) {
  try {
    const r = await fetch(`https://suggestqueries.google.com/complete/search?client=firefox&hl=en&q=${encodeURIComponent(q)}`, { signal: AbortSignal.timeout(1500) });
    if (!r.ok) return [];
    const buf = Buffer.from(await r.arrayBuffer()), cs = /charset=([\w-]+)/i.exec(r.headers.get('content-type') || '');
    const j = JSON.parse(buf.toString(cs && /^(iso-8859-1|latin1|windows-1252)$/i.test(cs[1]) ? 'latin1' : 'utf8')); // (UTF-8, as it says: café, not cafÃ©)
    return (Array.isArray(j) && Array.isArray(j[1]) ? j[1] : []).filter(x => typeof x === 'string' && x.length <= 120).slice(0, 5);
  } catch { return []; }
}
// ---- Favorites: the sites a person pins (the address box's star), each with a short name of their own and its icon ----
// Up to 30, as a person's favorite teams are (lib/scores.js): about what the panel shows without scrolling far.
export const MAX_FAVS = 30;
const ICON = /^data:image\/(png|jpeg|gif|webp|x-icon|vnd\.microsoft\.icon|svg\+xml);base64,[A-Za-z0-9+/=]+$/;
const nameOf = (v) => String(v || '').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 20);
function favsOf(list) {
  const seen = new Set(), out = [];
  for (const f of Array.isArray(list) ? list : []) {
    const url = f && webUrl(f.url);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push({ url, name: nameOf(f.name) || hostOf(url), icon: typeof f.icon === 'string' && f.icon.length <= 48000 && ICON.test(f.icon) ? f.icon : '' });
    if (out.length >= MAX_FAVS) break;
  }
  return out;
}
const hostOf = (url) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } };
/** A favorite's first name: the site's own (og:site_name), else the page's title up to its first " - " or " | ", else the
 *  site's address; 20 characters at most, so it fits under its tile ("Tesla Motors Club", not a page's whole title). */
export function favName(siteName, title, url) {
  siteName = String(siteName || '').replace(/\s*\([^)]*\)\s*$/, ''); // (a bracketed aside left out: "X (formerly Twitter)" is X)
  const site = nameOf(siteName), first = nameOf(String(title || '').split(/\s+[-|–—·:]\s+/)[0]);
  if (site && String(siteName).trim().length <= 20) return site;
  if (first && String(title).split(/\s+[-|–—·:]\s+/)[0].trim().length <= 20) return first;
  const h = hostOf(url), word = h.split('.').slice(-2, -1)[0] || h;
  return nameOf(word ? word[0].toUpperCase() + word.slice(1) : h);
}
// Run in the page being pinned: its site's name, its title and its icon (the largest it names, drawn 96 px square, or as
// it comes when small enough), fetched from the page itself; '' where its site won't give it (another site's, refused).
const PIN_JS = String.raw`(async () => {
  const meta = (p) => { const m = document.querySelector('meta[property="' + p + '"]'); return m ? m.content : ''; };
  const links = [...document.querySelectorAll('link[rel~="icon"], link[rel="apple-touch-icon"], link[rel="apple-touch-icon-precomposed"]')];
  const size = (l) => Math.max(0, ...String(l.sizes && l.sizes.value || '').split(/\s+/).map(s => parseInt(s, 10) || 0)) + (/apple/.test(l.rel) ? 180 : 0);
  links.sort((a, b) => size(b) - size(a));
  let icon = '';
  for (const href of [...links.map(l => l.href), location.origin + '/favicon.ico']) {
    try {
      const r = await fetch(href, { credentials: 'omit' });
      if (!r.ok) continue;
      const b = await r.blob();
      if (!/^image\//.test(b.type) || b.size > 400000) continue;
      try { const bm = await createImageBitmap(b); const c = document.createElement('canvas'); c.width = c.height = 96; c.getContext('2d').drawImage(bm, 0, 0, 96, 96); icon = c.toDataURL('image/png'); }
      catch { if (b.size < 30000) icon = await new Promise(res => { const fr = new FileReader(); fr.onload = () => res(String(fr.result)); fr.onerror = () => res(''); fr.readAsDataURL(b); }); }
      if (icon) break;
    } catch {}
  }
  return JSON.stringify({ site: meta('og:site_name'), title: document.title, icon });
})()`;
export function keep(uid, patch) {
  const k = { ...keptOf(uid), ...patch };
  try { fs.mkdirSync(path.dirname(keptFile(uid)), { recursive: true }); const t = `${keptFile(uid)}.${process.pid}.tmp`; fs.writeFileSync(t, JSON.stringify(k)); fs.renameSync(t, keptFile(uid)); } catch {}
}
/** Where Home goes for person `uid`: their own start page, else the server's (Google). */
export const startOf = (uid) => keptOf(uid).start || START;
const allowedFor = (s, url) => !!webUrl(url);

// What runs in a world of its own inside each page (never the page's): says when an editable field gains or loses
// focus, so the vehicle's keyboard can be raised for it; and keeps a link that would open a new window (which this
// Chrome never opens) in the same tab.
const PAGE_JS = `(() => {
  const edit = (e) => !!e && (e.isContentEditable || e.tagName === 'TEXTAREA' || (e.tagName === 'INPUT' && !/^(button|checkbox|color|file|hidden|image|radio|range|reset|submit)$/i.test(e.type || '')));
  let was = '';
  const say = () => { const a = document.activeElement, on = edit(a) && !a.disabled && !a.readOnly;
    const r = on ? a.getBoundingClientRect() : null, f = (n, of) => Math.round(Math.max(0, Math.min(1, n / of)) * 1000) / 1000; // (where it is, as parts of the page's width and height)
    const v = JSON.stringify(on ? { on: 1, type: a.type || 'text', mode: a.inputMode || '', hint: a.enterKeyHint || '', at: [f(r.left, innerWidth), f(r.top, innerHeight), f(r.width, innerWidth), f(r.height, innerHeight)] } : { on: 0 });
    if (v !== was) { was = v; try { tfFocus(v); } catch {} } };
  document.addEventListener('focusin', say, true);
  document.addEventListener('focusout', () => setTimeout(say, 0), true);
  document.addEventListener('click', (e) => { const a = e.target && e.target.closest && e.target.closest('a[target]'); if (a && a.target !== '_self' && a.target !== '_top' && a.target !== '_parent') a.target = '_self'; }, true);
})();`;

/**
 * How Browser's Chrome is started, with its proxy on `port`: {args, prefs}. Everything goes through the proxy, this
 * machine's own addresses too; QUIC is off, so neither a page's HTTP/3 nor its WebTransport goes round the proxy as UDP;
 * and WebRTC may use no UDP at all (its preference: Chrome's --force-webrtc-ip-handling-policy flag was tried and changed
 * nothing, 2026-12-12), since it would go to any address, and say which address this home has.
 */
export function chromeFor(port) {
  return {
    args: [`--proxy-server=http://127.0.0.1:${port}`, '--proxy-bypass-list=<-loopback>', '--disable-quic', '--enable-pinch'],
    prefs: { 'webrtc.ip_handling_policy': 'disable_non_proxied_udp', 'webrtc.multiple_routes_enabled': false, 'webrtc.nonproxied_udp_enabled': false },
  };
}
async function up(s) {
  if (s.up) return s.up;
  s.up = (async () => {
    if (!s.proxy) s.proxy = await devproxy.start();
    const { args, prefs } = chromeFor(s.proxy.port);
    s.b = await browser.start(s.person.uid, NAME, { screen: { w: MAX_W, h: MAX_H }, scale: 1, own: true, args, prefs, sandbox: true }); // (its cookies kept for this person, as any browser keeps them, until they clear them)
    const c = await browser.tab(s.b, NAME, 'about:blank');
    s.cdp = c;
    await browser.use(s.b, NAME);
    await c.send('Page.enable');
    await c.send('Runtime.enable');
    await c.send('DOM.enable').catch(() => {});
    await c.send('Overlay.enable').catch(() => {});
    await c.send('Page.setDownloadBehavior', { behavior: 'deny' }).catch(() => {});
    try { // (and for the whole browser: a download started any other way is refused too)
      const v = await (await fetch(`http://127.0.0.1:${s.b.cdpPort}/json/version`, { signal: AbortSignal.timeout(3000) })).json();
      const bc = await browser.Cdp.to(v.webSocketDebuggerUrl);
      await bc.send('Browser.setDownloadBehavior', { behavior: 'deny' }).catch(() => {});
      bc.close();
    } catch {}
    await share(s);
    await c.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await c.send('Runtime.addBinding', { name: 'tfFocus', executionContextName: 'tfdev' });
    await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_JS, worldName: 'tfdev', runImmediately: true });
    let main = '';
    try { main = ((await c.send('Page.getFrameTree')).frameTree.frame || {}).id || ''; } catch {}
    let keepAt = null;
    // (Asked just as a page moves to another process Chrome may answer "Not attached to an active page", seen 2026-12-23: the
    // bar kept the last page's address. Asked again for two seconds, then the address the event itself gave (`at`) is taken.)
    let asked = 0;
    const sayUrl = async (at = '') => {
      const mine = ++asked;
      let h = null;
      for (let i = 0; i < 9 && !h; i++) {
        try { h = await c.send('Page.getNavigationHistory'); } catch { await new Promise(r => setTimeout(r, 250)); }
        if (mine !== asked || s.cdp !== c) return;
      }
      const e = h ? h.entries[h.currentIndex] || {} : { url: at }, url = /^https?:/i.test(e.url || '') ? e.url : '';
      tell(s, { t: 'url', url, back: h ? h.currentIndex > 0 : true, fwd: h ? h.currentIndex < h.entries.length - 1 : false });
      s.url = url;
      if (url && allowedFor(s, url)) { // (the page they were last on, for next time; and the site, for filling in the address box)
        clearTimeout(keepAt);
        keepAt = setTimeout(async () => { let title = ''; try { title = (await c.send('Runtime.evaluate', { expression: 'document.title', returnByValue: true })).result.value || ''; } catch {} keep(s.person.uid, { last: url }); visited(s.person.uid, url, title); }, 1500);
        keepAt.unref();
      }
    };
    c.on['Runtime.bindingCalled'] = (p) => { if (p.name !== 'tfFocus') return; let f = null; try { f = JSON.parse(p.payload); } catch { return; } s.focus = f; tell(s, { t: 'focus', ...f }); };
    c.on['Page.frameNavigated'] = (p) => {
      const f = p.frame || {};
      if (f.parentId) return;
      if (!main) main = f.id;
      // Only web pages (and Chrome's own page saying one couldn't be opened): never a file, or Chrome's own pages.
      if (!/^(https?:|about:blank|chrome-error:|data:)/i.test(f.url || '')) { c.send('Page.navigate', { url: 'about:blank' }).catch(() => {}); return; }
      s.focus = null; tell(s, { t: 'focus', on: 0 });
      sayUrl(f.url);
    };
    c.on['Page.navigatedWithinDocument'] = (p) => { if (!main || p.frameId === main) sayUrl(p.url); };
    watchVideo(s).catch((err) => console.warn(`Browser: its videos aren’t watched for (${String(err && err.message || err).slice(0, 100)})`));
  })();
  s.up.catch(() => { s.up = null; });
  return s.up;
}
// A video playing on the page that TesFlix's own player can play (lib/pagevideo.js): the bar's button, as there is one. Over
// a connection of its own to the tab, so nothing here is mixed with the page's drawing and touch.
const asPerson = (s, fn) => who.run(who.make(s.person.role === 'friend' ? 'friend' : 'owner', s.person.uid, null), fn);
async function watchVideo(s) {
  const c = await browser.Cdp.to(s.cdp.ws.url);
  s.cdp.ws.once('close', () => c.close());
  s.video = await pagevideo.watch(c, { uid: s.person.uid, say: (on) => tell(s, { t: 'video', on }), yt: () => asPerson(s, () => youtube.enabled()) });
}
async function size(s, sz) {
  s.size = sz;
  await s.cdp.send('Emulation.setDeviceMetricsOverride', { width: sz.w, height: sz.h, deviceScaleFactor: 1, mobile: !!s.mobile, screenWidth: sz.w, screenHeight: sz.h, positionX: 0, positionY: 0 });
}

function stopMedia(s) {
  const m = s.media;
  if (!m) return Promise.resolve();
  s.media = null;
  return new Promise((ok) => {
    const done = () => { if (rtcHolder === s.person.uid && !s.media) rtcHolder = ''; ok(); };
    if (m.exitCode !== null) return done();
    m.once('exit', done);
    try { m.send({ t: 'stop' }); } catch {}
    setTimeout(() => { try { m.kill('SIGKILL'); } catch {} }, 1500).unref();
  });
}
async function startMedia(s) {
  await stopMedia(s);
  if (s.mode === 'webrtc' && rtcHolder && rtcHolder !== s.person.uid) {
    tell(s, { t: 'busy', reason: 'Someone else’s Browser is using the UDP port. Use the socket for now.' });
    s.mode = 'ws';
  }
  if (s.mode === 'webrtc') rtcHolder = s.person.uid;
  const m = fork(HELPER, [], { serialization: 'advanced', stdio: ['ignore', 'ignore', 'pipe', 'ipc'], env: { ...browser.soundEnv() } });
  s.media = m;
  m.stderr.on('data', () => {});
  let backlogMax = 0, held = 0, waitKey = false, asked = false;
  m.on('message', (x) => {
    if (s.media !== m || !x) return;
    if (x.t === 'w') {
      const ws = s.ws;
      if (!ws || ws.readyState !== 1) return;
      // As the spike sent it: everything, so a backlog grows when the link can't keep up. Past 16 MB the picture is held
      // (the server's memory is not for that), and a fresh one asked for once the backlog is down to a megabyte.
      if (x.b[0] === 1) {
        if (ws.bufferedAmount > 16 * 1024 * 1024) { held++; waitKey = true; return; }
        if (waitKey) {
          if (x.b[1] !== 1) { held++; if (!asked && ws.bufferedAmount < 1024 * 1024) { asked = true; m.send({ t: 'key' }); } return; }
          waitKey = false; asked = false;
        }
      }
      ws.send(x.b);
      if (ws.bufferedAmount > backlogMax) backlogMax = ws.bufferedAmount;
    } else if (x.t === 'srv') { tell(s, { ...x, backlog: s.ws ? s.ws.bufferedAmount : 0, backlogMax, held }); backlogMax = 0; }
    else if (x.t === 'input') { let i; try { i = JSON.parse(x.m); } catch { return; } input(s, i); }
    else if (x.t === 'offer' || x.t === 'ice' || x.t === 'rtc-failed') tell(s, x);
    else if (x.t === 'log') console.warn(`devbrowse: ${x.s}`);
  });
  m.on('exit', () => { if (s.media === m) { s.media = null; if (rtcHolder === s.person.uid) rtcHolder = ''; tell(s, { t: 'error', reason: 'The picture stopped on the server.' }); } });
  m.send({ t: 'start', mode: s.mode, display: s.b.display, sink: s.b.sink, w: s.size.w, h: s.size.h, ffmpeg: settings.ffmpeg, udpPort: UDP_PORT, advertise: ADVERTISE, stun: true, wsKbps: WS_KBPS, playout: s.playout, frames: s.frames });
}

const KEYS = { Backspace: 8, Tab: 9, Enter: 13, Escape: 27, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Delete: 46 };
const TOUCH = { start: 'touchStart', move: 'touchMove', end: 'touchEnd', cancel: 'touchCancel' };
/** When a touch happened, in this server's time (ms), from the time the person's screen gave it: a flick's speed is worked out from
 *  these times, and messages arrive unevenly (by their arrival, three flicks in five didn't glide). The two clocks differ by a
 *  steady amount plus the way here, so the smallest difference seen is kept: a time is never ahead of now, nor before the last. */
export function touchTimes() {
  let off = null, seen = 0, last = 0;
  return (at, now = Date.now()) => {
    if (Number.isFinite(at)) {
      const d = now - at;
      if (off === null || Math.abs(d - off) > 1000) off = d; // (another screen, its clock set, or a long stall)
      else off = Math.min(d, off + (now - seen) * 0.0005); // (two clocks drift apart a little)
      seen = now;
      now = at + off;
    }
    return (last = Math.max(last, now));
  };
}
/** Touch, typing and the marker: from the page's socket or, with WebRTC, its data channel. */
function input(s, m) {
  const c = s.cdp;
  if (!c || !s.size) return;
  if (m.t === 'touch' && TOUCH[m.type] && Array.isArray(m.pts)) {
    const pts = m.pts.slice(0, 5).map(p => ({ x: clamp(Number(p[1]) || 0, 0, s.size.w), y: clamp(Number(p[2]) || 0, 0, s.size.h), id: Number(p[0]) | 0, radiusX: 6, radiusY: 6, force: 1 }));
    // (The page sends every finger still down: for an end, those left, so Chrome works out which one lifted.)
    s.touchAt ||= touchTimes();
    c.send('Input.dispatchTouchEvent', { type: TOUCH[m.type], touchPoints: pts, timestamp: s.touchAt(m.at) / 1000 }).catch(() => {});
    if (m.mark) mark(s);
  } else if (m.t === 'wheel') { // (a mouse's wheel or a trackpad's two fingers, where the page has them: scrolled where the pointer is)
    const d = (v) => clamp(Number(v) || 0, -4000, 4000);
    c.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: clamp(Number(m.x) || 0, 0, s.size.w), y: clamp(Number(m.y) || 0, 0, s.size.h), deltaX: d(m.dx), deltaY: d(m.dy), pointerType: 'mouse' }).catch(() => {});
  } else if (m.t === 'text' && typeof m.s === 'string') c.send('Input.insertText', { text: m.s.slice(0, 500) }).catch(() => {});
  else if (m.t === 'key' && KEYS[m.key]) {
    const vk = KEYS[m.key], text = m.key === 'Enter' ? '\r' : undefined;
    c.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key: m.key, code: m.key, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, ...(text ? { text, unmodifiedText: text } : {}) })
      .then(() => c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: m.key, code: m.key, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk })).catch(() => {});
  }
}
// The tap-to-picture marker: a 16 px square of magenta drawn by Chrome's own overlay over the page's top left corner, for
// a third of a second from the moment a touch that asks for it arrives. The page times its touch to the first frame it
// draws with the square in it, all on its own clock. The page itself is never changed.
function mark(s) {
  s.cdp.send('Overlay.highlightRect', { x: 0, y: 0, width: 16, height: 16, color: { r: 255, g: 0, b: 255, a: 1 } }).catch(() => {});
  clearTimeout(s.markOff);
  s.markOff = setTimeout(() => { if (s.cdp) s.cdp.send('Overlay.hideHighlight').catch(() => {}); }, 330);
}

async function handle(s, ws, m) {
  if (ws !== s.ws) return;
  if (m.t === 'hello') {
    s.mode = m.mode === 'ws' ? 'ws' : 'webrtc';
    s.mobile = !!m.mobile;
    s.playout = m.playout === 'normal' ? 'normal' : 'none';
    s.frames = !!m.frames;
    const sz = fit(m.w, m.h);
    // Just after an update or a restart Chrome may still be on its way (lib/browser.js settling, chromeComing): said once
    // and looked for again every 3 s for five minutes at most, the page carrying on by itself when it is
    // there, as the services' pages do (it used to say at once that Chrome wasn't there, 2026-12-21).
    for (let i = 0; i < 100 && !s.b && !browser.available() && (browser.settling() || browser.chromeComing()); i++) {
      if (!i) tell(s, { t: 'soon' });
      await new Promise(r => setTimeout(r, 3000));
      if (ws !== s.ws) return;
    }
    if (!s.b) tell(s, { t: 'starting' }); // (kept ready: nothing to wait for)
    await up(s);
    if (ws !== s.ws) return;
    browser.opened(s.person.uid, NAME); // (a Chrome kept ready was wanted: no longer the first let go)
    if (!s.size || s.size.w !== sz.w || s.size.h !== sz.h || s.mobileSet !== s.mobile) { await size(s, sz); s.mobileSet = s.mobile; }
    if (!s.started) {
      s.started = true;
      await s.cdp.send('Page.navigate', { url: firstPage(s, m.start ? toUrl(m.start) || '' : '') }).catch(() => {});
    } else if (m.start) { const want = toUrl(m.start); if (want && allowedFor(s, want)) await s.cdp.send('Page.navigate', { url: want }).catch(() => {}); }
    tell(s, { t: 'ready', w: sz.w, h: sz.h, mode: s.mode, udpPort: UDP_PORT, start: startOf(s.person.uid) });
    tell(s, { t: 'favs', favs: keptOf(s.person.uid).favs });
    if (s.focus) tell(s, { t: 'focus', ...s.focus });
    if (s.video && s.video.showing()) tell(s, { t: 'video', on: true });
    await startMedia(s);
    return;
  }
  if (!s.cdp) return;
  if (m.t === 'answer' || m.t === 'cand') { if (s.media) s.media.send(m); return; }
  if (m.t === 'key-frame') { if (s.media) s.media.send({ t: 'key' }); return; }
  if (m.t === 'ping') return tell(s, { t: 'pong', c: m.c });
  if (m.t === 'go') {
    const url = toUrl(m.q);
    if (!url || !allowedFor(s, url)) return tell(s, { t: 'refused', reason: 'Browser opens websites on the internet, not addresses on a home network.' });
    return s.cdp.send('Page.navigate', { url }).catch(() => {});
  }
  if (m.t === 'back' || m.t === 'forward') {
    const h = await s.cdp.send('Page.getNavigationHistory');
    const e = h.entries[h.currentIndex + (m.t === 'back' ? -1 : 1)];
    if (e) await s.cdp.send('Page.navigateToHistoryEntry', { entryId: e.id }).catch(() => {});
    return;
  }
  // Play in TesFlix: the page's video paused there, and where the player finds it said back.
  if (m.t === 'play-in') {
    const v = s.video && await s.video.take();
    return tell(s, v ? { t: 'play-in', ...v } : { t: 'refused', reason: 'That video can’t be played in TesFlix.' });
  }
  if (m.t === 'reload') return s.cdp.send('Page.reload', {}).catch(() => {});
  if (m.t === 'home') return s.cdp.send('Page.navigate', { url: firstPage(s, startOf(s.person.uid)) }).catch(() => {});
  // The page showing as the person's start page (the bar's More): said back, with its address.
  if (m.t === 'make-start') {
    if (!s.url || !allowedFor(s, s.url)) return tell(s, { t: 'refused', reason: 'This page can’t be a start page.' });
    keep(s.person.uid, { start: s.url });
    return tell(s, { t: 'start-set', url: s.url });
  }
  // Favorites (the address box's star and its panel): said back as they are after each change.
  if (m.t === 'fav-add') {
    if (!s.url || !allowedFor(s, s.url)) return tell(s, { t: 'refused', reason: 'This page can’t be a favorite.' });
    const k = keptOf(s.person.uid);
    if (k.favs.some(f => f.url === s.url)) return tell(s, { t: 'favs', favs: k.favs });
    if (k.favs.length >= MAX_FAVS) return tell(s, { t: 'refused', reason: `${MAX_FAVS} favorites at most. Remove one first.` });
    let got = {}; try { got = JSON.parse((await s.cdp.send('Runtime.evaluate', { expression: PIN_JS, awaitPromise: true, returnByValue: true, timeout: 5000 })).result.value) || {}; } catch {}
    const favs = favsOf([...k.favs, { url: s.url, name: favName(got.site, got.title, s.url), icon: got.icon }]);
    keep(s.person.uid, { favs });
    return tell(s, { t: 'favs', favs, added: s.url });
  }
  if (m.t === 'fav-remove' || m.t === 'fav-rename' || m.t === 'fav-order') {
    const k = keptOf(s.person.uid);
    let favs = k.favs;
    if (m.t === 'fav-remove') favs = favs.filter(f => f.url !== m.url);
    if (m.t === 'fav-rename') favs = favs.map(f => (f.url === m.url ? { ...f, name: nameOf(m.name) || f.name } : f));
    if (m.t === 'fav-order' && Array.isArray(m.urls)) { const at = (u) => { const i = m.urls.indexOf(u); return i < 0 ? 1e9 : i; }; favs = [...favs].sort((a, b) => at(a.url) - at(b.url)); }
    keep(s.person.uid, { favs });
    return tell(s, { t: 'favs', favs });
  }
  // Filling in what is typed in the address box: what the person's own favorites and sites give at once, then Google's
  // suggestions for the words, each answer naming what it was asked for (`id`), so a late one for old words is dropped.
  if (m.t === 'suggest') {
    const q = String(m.q || '').slice(0, 200), id = Number(m.id) | 0, k = keptOf(s.person.uid);
    const mine = suggest(q, k);
    tell(s, { t: 'suggest', id, q, ...mine, words: [] });
    if (q.trim().length >= 2) { const words = await googleSays(q.trim()); if (words.length) tell(s, { t: 'suggest', id, q, ...mine, words }); }
    return;
  }
  // A site taken out of the suggestions (its ✕ there): not offered again until it is gone to again.
  if (m.t === 'site-forget') { keep(s.person.uid, { sites: keptOf(s.person.uid).sites.filter(x => x.host !== String(m.host || '').toLowerCase()) }); return tell(s, { t: 'site-forgot', host: String(m.host || '') }); }
  if (m.t === 'fav-go') {
    const f = keptOf(s.person.uid).favs.find(x => x.url === m.url);
    if (f && allowedFor(s, f.url)) await s.cdp.send('Page.navigate', { url: f.url }).catch(() => {});
    return;
  }
  // Clear cookies (the bar's, asked first): every site's sign-in and what it keeps, the cache and the way back go; on at the start.
  if (m.t === 'clear') {
    const { cookies = [] } = await s.cdp.send('Network.getAllCookies').catch(() => ({})); // (whose sites keep something: their own storage goes too)
    const origins = [...new Set(cookies.map(c => `https://${String(c.domain || '').replace(/^\./, '')}`))].slice(0, 500);
    for (const origin of origins) await s.cdp.send('Storage.clearDataForOrigin', { origin, storageTypes: 'all' }).catch(() => {});
    for (const c of ['Network.clearBrowserCookies', 'Network.clearBrowserCache', 'Page.resetNavigationHistory']) await s.cdp.send(c).catch(() => {});
    keep(s.person.uid, { last: '', sites: [] }); // (the page they were last on and the sites they went to go too; their start page and favorites stay)
    await s.cdp.send('Page.navigate', { url: firstPage(s, startOf(s.person.uid)) }).catch(() => {});
    return tell(s, { t: 'cleared' });
  }
  input(s, m);
}

/** Stop everything (the server is closing). */
export function shutdown() { for (const s of sessions.values()) { stopMedia(s); if (s.proxy) s.proxy.close(); } }
