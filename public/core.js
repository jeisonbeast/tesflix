// What every part of the car's app shares: the page, formatting, this car's preferences,
// the session, calls to the server, messages (with Undo), and the Home that's kept.
import { copyOldKeys } from './rename.js'; // (first: it runs before anything reads this vehicle's storage)
import { $ } from './util.js';
import { CHOOSE, chooseUrl, routeNow } from './util.js';
import './pics.js'; // (pictures that fail, and Live TV logos' tiles, everywhere)

// This file loads before every other part of the app, so it imports none of them. What it
// needs from them is filled in by app.js as it starts.
export const hooks = {
  carId: () => null,      // this car's id (phones.js)
  signedOut() {},         // show the sign-in screen (setup.js)
  friendWaiting() {},     // show a friend's waiting screen (profiles.js)
  homeChanged() {},       // redraw Home (home.js)
  chooseEnded() {},       // a guest may no longer choose (guest.js)
};

export const view = $('view');
// (A picture that fails to load: public/pics.js.) "Try again" reloads.
document.addEventListener('click', (e) => { if (e.target.closest && e.target.closest('[data-reload]')) location.reload(); });
export const fmt = (s) => {
  s = Math.max(0, Math.floor(s || 0));
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`;
};
export const left = (s) => { s = Math.max(0, Math.round(s / 60)); return s >= 60 ? `${Math.floor(s / 60)}h ${s % 60}m left` : `${s}m left`; };
export const clock = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
/** From one time to another, "7:15 – 10:30 PM" (the first's AM or PM said only when they differ; 24-hour clocks as they are). */
export const clockSpan = (b, e) => { const x = clock(b), y = clock(e), m = /\s*\D+$/.exec(x); return `${m && y.endsWith(m[0].trim()) ? x.slice(0, m.index) : x} – ${y}`; };
const QUOTES = { '"': '%22', "'": '%27', '<': '%3C', '>': '%3E', '`': '%60' };
// (Whatever the address holds, it goes into a page as an address and nothing more: a quote or a bracket in it is written as its code.)
export const sized = (url, w, h) => url ? `${String(url).replace(/["'<>`]/g, c => QUOTES[c])}${String(url).includes('?') ? '&' : '?'}w=${w}&h=${h}` : ''; // (a picture's address with no query of its own gets one: Netflix's sometimes have none)
export const PLAY_SVG = '<svg width="56" height="56" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.2c0-.8.9-1.3 1.6-.9l10 6.4c.6.4.6 1.3 0 1.7l-10 6.4c-.7.4-1.6-.1-1.6-.9z" fill="#F5F5F7"></path></svg>';
export const PAUSE_SVG = '<svg width="56" height="56" viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="4.5" width="4" height="15" rx="1.3" fill="#F5F5F7"></rect><rect x="14" y="4.5" width="4" height="15" rx="1.3" fill="#F5F5F7"></rect></svg>';
export const PLAY_DARK = '<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5c0-.8.9-1.3 1.6-.9l11 6.9c.6.4.6 1.3 0 1.7l-11 6.9c-.7.4-1.6-.1-1.6-.9z" fill="#050506"></path></svg>';

// Keys saved before the rename to TesFlix are copied to their new names, once (rename.js).
for (const box of ['localStorage', 'sessionStorage']) { try { copyOldKeys(window[box]); } catch {} }

// Per-car preferences. Storage can be unavailable (private mode); then they
// fall back to defaults each visit.
export const pref = {
  get(k, d) { try { const v = localStorage.getItem('tesflix.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { if (CHOOSE) return; try { localStorage.setItem('tesflix.' + k, JSON.stringify(v)); } catch {} }, // (a guest's pages leave nothing: this browser may be signed in to TesFlix itself)
};
// A title's version chosen on this screen (Plex and Jellyfin titles with more than one file), kept for the next time it
// plays: its index, or null for the one the server picks (lib/ffmpeg-args.js pickVersion). The newest 300 are kept.
export const versionChoice = {
  get(sk, id) { const v = (pref.get('versions', {}) || {})[`${sk}/${id}`]; return Number.isInteger(v) ? v : null; },
  set(sk, id, v) {
    const all = pref.get('versions', {}) || {}, k = `${sk}/${id}`;
    delete all[k];
    if (Number.isInteger(v)) all[k] = v;
    const keys = Object.keys(all);
    for (const old of keys.slice(0, Math.max(0, keys.length - 300))) delete all[old];
    pref.set('versions', all);
  },
};
// The languages Settings → Playback → Subtitles offers (each named in English and in itself there).
export const SUB_LANGS = ['en', 'es', 'fr', 'de', 'it', 'pt', 'nl', 'sv', 'no', 'da', 'fi', 'pl', 'cs', 'hu', 'ro', 'el', 'tr', 'ru', 'uk', 'ar', 'he', 'hi', 'th', 'vi', 'id', 'ja', 'ko', 'zh'];
export const prefs = () => ({
  quality: pref.get('quality', 'auto'), capSize: pref.get('capSize', 'm'),
  // Subtitles (playback.js autoSub): off, other languages, or always; and in which language. (Before them, one switch:
  // on is Always.)
  pad: pref.get('pad', 'pages'), // (the controller: app.js initNav)
  subMode: pref.get('subMode', pref.get('captions', false) ? 'always' : 'other'), subLang: pref.get('subLang', ((navigator.language || 'en').split('-')[0] || 'en').toLowerCase()),
  resume: pref.get('resume', true), autoNext: pref.get('autoNext', true), skipIntro: pref.get('skipIntro', false), skipCredits: pref.get('skipCredits', false), details: pref.get('details', false), gameQuality: pref.get('gameQuality', 'auto'), flat: pref.get('flat', matchMedia('(prefers-reduced-transparency: reduce)').matches),
});

export let session = {};

// A page left open while the server was updated is still the old app. Each answer says which
// build the server is; when that isn't this page's, the page loads itself again at the next
// change of page with nothing playing (never in the middle of something).
const MY_BUILD = (new RegExp('/v/([^/]+)/').exec(import.meta.url) || [])[1] || '';
let stale = false, staleTold = false;
/** The build this screen is running (the server's may be newer: About shows both). */
export const myBuild = () => MY_BUILD;
export const isStale = () => stale;
addEventListener('hashchange', () => {
  const quiet = (id) => { const e = document.getElementById(id); return !e || e.hidden; };
  if (stale && quiet('player') && quiet('mini')) location.reload();
});
// A page pulled down to refresh (public/pullrefresh.js): what it asks for while it draws again carries X-TC-Fresh, so
// the server passes over what it keeps of each service's pages (lib/who.js fresh). `fetching` counts those still out.
let freshOn = false, fetching = 0;
const freshWaits = new Set();
/** Is a page being refreshed just now? (A page's own copy of what it showed is passed over too.) */
export const refreshing = () => freshOn;
export function setRefreshing(on) { freshOn = on; }
/** Resolves once the requests a refresh started have all come back. */
export const freshSettled = () => (fetching ? new Promise(r => freshWaits.add(r)) : Promise.resolve());
export async function api(path, opts = {}) {
  const init = { credentials: 'same-origin', headers: {} };
  const fresh = freshOn && !opts.body;
  if (fresh) { init.headers['X-TC-Fresh'] = '1'; fetching++; }
  try { return await ask(path, opts, init); }
  finally { if (fresh && --fetching === 0) { for (const r of freshWaits) r(); freshWaits.clear(); } }
}
async function ask(path, opts, init) {
  if (opts.body) { init.method = 'POST'; init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(opts.body); init.headers['X-TC-Car'] = hooks.carId(); } // a change this screen makes doesn't refresh this screen
  // Nothing waits forever: a minute covers the slow answers (a cold Plex, a YouTube lookup).
  if (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) init.signal = AbortSignal.timeout(opts.timeout || 60000);
  let r;
  try { r = await fetch(chooseUrl(path), init); }
  catch (err) { throw err && err.name === 'TimeoutError' ? new Error('TesFlix took too long to answer. Try again.') : err; }
  { const b = r.headers.get('X-Build'); if (b && MY_BUILD && b !== 'dev' && b !== MY_BUILD) stale = true; }
  // Said once, with a way to do it now: a screen that goes on playing goes on running the old copy, and a change being tried in the vehicle isn't there (2026-12-05).
  if (stale && !staleTold) { staleTold = true; try { toast('TesFlix was updated. This screen reloads when nothing is playing.', { label: 'Reload now', run: () => location.reload() }); } catch {} }
  if (r.status === 204) return null;
  const j = await r.json().catch(() => ({}));
  if (CHOOSE && (r.status === 401 || j.code === 'REAR_LOCKED' || j.code === 'NO_FRONT')) { hooks.chooseEnded(); throw new Error('signed out'); }
  if (r.status === 401 && j.code === 'AUTH') { hooks.signedOut(); throw new Error('signed out'); }
  if (r.status === 403 && /^FRIEND_(WAITING|ENDED|DECLINED|EXPIRED)$/.test(j.code || '')) { reloadSession().then(() => session.authed ? hooks.friendWaiting() : hooks.signedOut()).catch(() => {}); throw new Error('signed out'); }
  // A failure of the server's or a service's comes with a reference: it is said with the message wherever that is shown,
  // so a person can pass it on and it can be looked up (lib/log.js on the server).
  if (!r.ok) { const said = j.error || `Request failed (${r.status})`; throw Object.assign(new Error(j.ref ? `${said} (ref ${j.ref})` : said), { code: j.code, status: r.status, ref: j.ref, until: j.until, inUse: j.inUse }); } // (inUse: one player a person, public/takeover.js)
  return j;
}

// A script error on this page is told to the server (a few a page at most), which keeps a record: nobody would hear of it otherwise.
let toldErrors = 0;
function tellError(msg, at) {
  if (++toldErrors > 5 || !msg) return;
  try { fetch('/api/client-error', { method: 'POST', credentials: 'same-origin', keepalive: true, headers: { 'Content-Type': 'application/json', 'X-TC-Car': hooks.carId() || '' }, body: JSON.stringify({ msg: String(msg).slice(0, 300), at: String(at || '').replace(/^https?:\/\/[^/]+/, '').slice(0, 120), page: (location.hash || '#/').split('/').slice(0, 3).join('/').slice(0, 60), build: MY_BUILD || '' }) }).catch(() => {}); } catch {}
}
addEventListener('error', (e) => tellError(e.message, e.filename ? `${e.filename}:${e.lineno}` : ''));
addEventListener('unhandledrejection', (e) => { const r = e.reason; if (r && /signed out|not paired/.test(String(r.message || ''))) return; tellError(r && (r.message || String(r)), r && r.stack ? String(r.stack).split('\n')[1] : ''); });
let toastTimer = null;
// A short message at the bottom; with `action` ({label, run}) it carries a button (e.g. Undo).
export function toast(text, action) {
  const t = $('toast');
  t.textContent = text;
  t.classList.toggle('has-act', !!action);
  for (const a of [action].flat().filter(Boolean)) { // (one, or two: the second is the main one)
    const b = document.createElement('button');
    b.type = 'button';
    b.className = a.quiet ? 'toast-act quiet' : 'toast-act';
    b.textContent = a.label;
    b.onclick = () => { t.hidden = true; a.run(); };
    t.append(b);
  }
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, action ? 8000 : 4000); // longer when there's something to press
}

// Something hard to take back, done by one tap on a small button: it happens after 8 s
// unless Undo is pressed (and at once if the page is left, so it's never silently dropped).
const pendingUndo = new Set();
export function undoable(text, commit, after) {
  let done = false;
  const go = async () => {
    if (done) return; done = true; pendingUndo.delete(go); clearTimeout(timer);
    try { await commit(); } catch (err) { toast(err.message); }
    if (after) after();
  };
  const timer = setTimeout(go, 8000);
  pendingUndo.add(go);
  toast(text, { label: 'Undo', run: () => { done = true; pendingUndo.delete(go); clearTimeout(timer); if (after) after(); } });
}
addEventListener('pagehide', () => { for (const go of [...pendingUndo]) go(); });
addEventListener('hashchange', () => { for (const go of [...pendingUndo]) go(); });

// Game streams: picture size, frames a second and data rate (Settings → Playback → Game quality).
// (Auto picks between these: autoGameLevel in util.js.)
export const GAME_QUALITY = { high: { height: 1080, fps: 60, kbps: 15000 }, balanced: { height: 720, fps: 60, kbps: 8000 }, data: { height: 720, fps: 30, kbps: 4000 } };
// Custom (its Advanced options): a size, frames a second (Xbox always sends 60), and whether it follows the connection (`fit`;
// GeForce NOW always does, by itself). Its data rate comes from the other two.
const GAME_SAY = { auto: 'Follows your connection speed, down to 720p at 30.', high: '1080p at 60, about 15 Mb/s.', balanced: '720p at 60, about 8 Mb/s.', data: '720p at 30, about 4 Mb/s.' };
const customKbps = (c) => (c.height === 1080 ? (c.fps === 60 ? 15000 : 9000) : c.fps === 60 ? 8000 : 4000);
const customOf = (c) => ({ height: c && c.height === 720 ? 720 : 1080, fps: c && c.fps === 30 ? 30 : 60, fit: !c || c.fit !== false });
export const isXbox = (kind) => kind === 'xbox' || kind === 'xhome';
/** The choice in force: 'auto', 'high', 'balanced', 'data' or 'custom'. */
export const gameLevel = () => { const l = pref.get('gameQuality', 'auto'); return l === 'custom' || GAME_QUALITY[l] ? l : 'auto'; };
/** What Advanced options show: Custom's own, or the same as the choice in force. */
export const gameOptions = () => {
  const l = gameLevel(), q = GAME_QUALITY[l] || GAME_QUALITY.high;
  return l === 'custom' ? customOf(pref.get('gameCustom', null)) : { height: q.height, fps: q.fps, fit: l === 'auto' };
};
/** Custom as it was last left (never chosen yet: as the choice in force). */
export const lastCustom = () => { const c = pref.get('gameCustom', null); return c ? customOf(c) : gameOptions(); };
export const setCustom = (c) => { pref.set('gameCustom', customOf(c)); pref.set('gameQuality', 'custom'); };
/** The picture to ask for: {height, fps, kbps, auto}. (auto: it follows the connection) */
export const gameAsk = () => {
  const l = gameLevel(), c = gameOptions();
  if (l === 'custom') return { height: c.height, fps: c.fps, kbps: customKbps(c), auto: c.fit };
  return { ...(GAME_QUALITY[l] || GAME_QUALITY.high), auto: l === 'auto' };
};
export const gameSay = () => {
  const l = gameLevel(), c = gameOptions();
  if (l !== 'custom') return GAME_SAY[l];
  return `${c.height}p at ${c.fps}, ${c.fit ? 'up to' : 'about'} ${customKbps(c) / 1000} Mb/s.`;
};
export const FIT_SAY = (c, kind = 'pc') => (isXbox(kind) || (c.height === 720 && c.fps === 30) ? 'Lowers the bitrate on a weak connection.' : 'Lowers the bitrate on a weak connection, then the picture, down to 720p at 30.');
export const ADVANCED_SAY = 'Changes the picture sent to TesFlix, not the game’s own settings.';

// Scripted scrolling glides unless the browser asks for less motion.
export const smooth = () => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');

export const sources = () => session.sources || [];
export const liveSources = () => sources().filter(s => s.live);
export const sourceName = (sk) => (sources().find(s => s.id === sk) || {}).name || '';

// Every source's home (continue watching + library sections), cached per visit.
export let sectionCache = null; // [{sk, key, title, type, source}]
export let homeCache = null;    // [{s, h}]
// Shown straight away from the last copy kept on this car, then refreshed in
// the background; each source fills in as soon as it answers, so one slow
// server (Plex busy after a restart) can't hold up the rest.
// Kept per person and Plex profile, so switching profiles never shows someone else's Home.
export const homeKeepKey = () => `tesflix.home.${(session && session.role) || 'owner'}:${(session && session.profile && session.profile.id) || ''}`;
export const keptHome = () => { if (CHOOSE) return null; try { // (a guest's pages neither keep the vehicle's Home on their device nor show the device's own)
  const k = JSON.parse(localStorage.getItem(homeKeepKey()) || 'null'); return k && Date.now() - k.at < 7 * 864e5 ? k.list : null; } catch { return null; } };
function keepHome() {
  if (CHOOSE) return;
  try { localStorage.setItem(homeKeepKey(), JSON.stringify({ at: Date.now(), list: (homeCache || []).filter(x => x.h).map(x => ({ sid: x.s.id, h: x.h })) })); } catch {}
}
export function buildSections() {
  sectionCache = [];
  for (const { s, h } of homeCache) if (h) for (const sec of h.sections || []) sectionCache.push({ sk: s.id, key: sec.key, title: sec.title, type: sec.type, source: s.name });
}
export let homeLoading = null;
export function loadHomes(onEach) {
  if (homeLoading) return homeLoading;
  homeLoading = Promise.all(sources().map(src => api(`/api/src/${src.id}/home`).then(h => ({ s: src, h }), () => ({ s: src, h: null, failed: true })).then(r => {
    const i = (homeCache || []).findIndex(x => x.s.id === src.id);
    // Keep the last good rows if this answer failed.
    if (r.h || i < 0 || !homeCache[i].h) { if (i >= 0) homeCache[i] = r; else (homeCache || (homeCache = [])).push(r); }
    else homeCache[i] = { ...homeCache[i], failed: true };
    buildSections();
    if (onEach) onEach();
    return r;
  }))).then(list => { keepHome(); return list; }).finally(() => { homeLoading = null; });
  return homeLoading;
}
export async function allSections() {
  if (sectionCache) return sectionCache;
  const kept = keptHome();
  const ids = sources().map(x => x.id);
  if (kept && !homeCache) {
    homeCache = ids.map(id => { const k = kept.find(x => x.sid === id); return { s: sources().find(x => x.id === id), h: k ? k.h : null, kept: !!k }; });
    buildSections();
    loadHomes(() => { if (routeNow() === '#/' || routeNow() === '' ) homeRefreshed(); });
    return sectionCache;
  }
  if (!homeCache) homeCache = sources().map(src => ({ s: src, h: null, waiting: true }));
  await loadHomes();
  return sectionCache;
}
// Background refresh landed: redraw Home in place (only if it changed).
let homeSig = '';
const homeSigNow = () => JSON.stringify((homeCache || []).map(x => [x.failed ? 'x' : '', x.h && [x.h.continue, x.h.rows, x.h.sections]]));
export function homeRefreshed() {
  if (homeSigNow() === homeSig) return;
  if (routeNow() === '#/' || routeNow() === '') hooks.homeChanged();
}
// Home is on screen as it now stands: a later change redraws it.
export const homeShown = () => { homeSig = homeSigNow(); };
// First visit: a placeholder per source, filled in as each answers.
export function startHome() { homeCache = sources().map(src => ({ s: src, h: null })); buildSections(); }
// Someone else's Home from here on (a profile switch): nothing kept in memory carries over.
export function dropHome() { homeCache = null; sectionCache = null; homeSig = ''; homeLoading = null; }

/** Did this service end the person's sign-in (lib/notices.js on the server)? Its sign-in page says so. */
export const signedOutBy = (id) => !!session && (session.notices || []).some(n => n.id === id);
export async function reloadSession() {
  session = await (await fetch(chooseUrl('/api/session'), { credentials: 'same-origin' })).json();
  sectionCache = null;
}
// Libraries or sources changed: drop the kept Home so nothing hidden can flash back.
export function forgetHome() {
  homeCache = null; sectionCache = null; homeSig = '';
  if (CHOOSE) return;
  try { for (const k of Object.keys(localStorage)) if (k.startsWith('tesflix.home')) localStorage.removeItem(k); } catch {}
}
