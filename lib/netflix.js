// Netflix. Each person's own account, played from a tab of their own Chrome on the server.
//
// Netflix has no way in for another program, so, as with Spotify, the only thing that can
// play it is Netflix's own page in a Chrome nobody sees (lib/browser.js: a Chrome for each
// person and service, with its own pretend screen and sound card). The person is shown a
// live picture of Netflix's page that they tap and type into (view()): that is how they sign
// in, choose a profile and pick something, all on Netflix's own pages. What is typed goes
// straight to that Chrome and is kept nowhere here. A film that starts is recorded off the
// pretend screen and sent to the vehicle's own player (streamFilm()).
// The tab is kept to Netflix's own pages (mayOpen()).
// TesFlix never stores what plays and never touches Netflix's copy protection: the film is
// decoded by Chrome's own protected player, as in any browser.
import { kbpsFor } from './ffmpeg-args.js';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import * as config from './config.js';
import * as who from './who.js';
import * as browser from './browser.js';
import * as notices from './notices.js';
import * as log from './log.js';
import { tap } from './mirror.js';
import { soundEnv } from './browser.js';
import { DOM_JS, HOME_JS, LEARN_JS, MAX_PARTS, MAX_ROWS, MORE_JS, TITLE_JS, askOf, further, homeOf, newRows, titlePageOf } from './netflix-home.js';
import { subtitler } from './subtitles.js';
import * as pace from './pace.js';
import { endWatch, endingOf } from './seek.js';

const { settings } = config;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const fail = (message, status = 502, code) => Object.assign(new Error(message), { status, code });
const PARKED = 'https://www.netflix.com/robots.txt'; // where its tab waits: a page of Netflix's own that does nothing (so Netflix can still be asked things from it), silent
const START = 'https://www.netflix.com/browse'; // (signed out, Netflix sends this to its sign-in page)
const { SCREEN, PIXELS } = browser;
const IDLE = browser.IDLE;     // Chrome stops this long after anyone last looked at it (an hour: lib/browser.js)
const HOSTS = /(^|\.)netflix\.com$/i;

/** Is everything it needs in this build? (Chrome arrives a little after the container's first start.) */
/** Is Netflix part of this server at all? (True while Chrome is still being put in after an update: a sign-in that is kept stays in Sources and the dock through that.) */
export const enabled = () => process.platform === 'linux' && process.env.NETFLIX !== '0';
export const available = () => process.env.NETFLIX !== '0' && browser.available();
/** Why it isn't available, in words for the person. */
export function whyNot() {
  if (process.env.NETFLIX === '0') return 'Netflix is switched off on this server (NETFLIX=0).';
  if (browser.chromeComing() || browser.settling()) return 'TesFlix was just updated or restarted, and Netflix is still getting ready. It takes a minute or two.';
  return 'Netflix isn’t in this build of TesFlix.';
}

const inst = new Map(); // person (who.ctx().uid) -> their Netflix: the tab of their Chrome for it (lib/browser.js)
const uidNow = () => who.ctx().uid;
// Signed in or not is noted beside the person's Chrome profiles (each began as a copy of one
// profile shared by all their services, so a profile's being there says nothing about Netflix).
const noteOf = (uid) => path.join(browser.dirOf(uid), 'netflix');
// Whose Netflix it is, for Settings ("Signed in as …"): read off Netflix's own page once signed
// in (the account's email where the page carries it, else the profile's name) and kept in the note.
const WHO_JS = String.raw`(async () => {
  const mail = (t) => { const m = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/.exec(String(t).replace(/\\x40|\\u0040|&#64;|%40/gi, '@')); return m && !/@(netflix|nflx)/i.test(m[0]) ? m[0] : ''; };
  let email = '', name = '';
  try { const m = netflix.reactContext.models; name = String(((m.userInfo || {}).data || {}).name || ''); email = mail(JSON.stringify([m.userInfo, m.memberContext, m.signupContext].filter(Boolean))); } catch {}
  // (Not on the page being shown: Netflix's own account page says it.)
  for (const p of ['/account/security', '/account', '/YourAccount']) { if (email) break; try { const r = await fetch(p, { credentials: 'include' }); if (r.ok) email = mail(await r.text()); } catch {} }
  return JSON.stringify({ email, name });
})()`;
/** A name to show for an account, or '' if what the page gave isn't one. */
export const labelOf = (v) => { const s = typeof v === 'string' ? v.replace(/[\u0000-\u001f<>]/g, '').trim() : ''; return s.length >= 2 && s.length <= 80 ? s : ''; };
export const account = (uid = uidNow()) => { try { return labelOf(JSON.parse(fs.readFileSync(noteOf(uid), 'utf8') || '{}').as); } catch { return ''; } };
// (One read at a time: a second ask while one is under way waits for that one, rather than coming back with nothing.)
// Three looks, the last taking the profile's name when no email is found, each given at most 5 s. `sure`: at the sign-in,
// or asked for by Settings: made whenever asked. Otherwise (a look in passing, whenever the tab is up for real use) made
// again only after ten minutes, so someone signed in before names were read gets theirs the next time they use Netflix.
function learnWho(it, sure) {
  if (account(it.uid) || !it.cdp) return it.asking || Promise.resolve();
  if (it.asking) return it.asking;
  if (!sure && Date.now() - (it.whoAt || 0) < 10 * 60e3) return Promise.resolve();
  it.whoAt = Date.now();
  return it.asking = (async () => {
    for (let i = 0; i < 3 && it.cdp && !account(it.uid); i++) {
      if (i) await sleep(700);
      const r = await Promise.race([it.cdp.send('Runtime.evaluate', { expression: WHO_JS, awaitPromise: true, returnByValue: true }).catch(() => null), sleep(5000)]);
      let v = {}; try { v = JSON.parse(((r || {}).result || {}).value) || {}; } catch {}
      const as = labelOf(v.email) || (i === 2 ? labelOf(v.name) : '');
      if (as && fs.existsSync(noteOf(it.uid))) { try { fs.writeFileSync(noteOf(it.uid), JSON.stringify({ as })); } catch {} } // (only into a note that is there: a sign-in forgotten meanwhile stays forgotten)
    }
  })().finally(() => { it.asking = null; });
}
/** Could whoIs() read the name now? Only when the person's tab is already up and nothing is being recorded from it: nothing is started for a name. */
export const nameNow = () => { const it = inst.get(uidNow()); return !!(it && it.cdp && !it.filming) && kept() && !account(); };
// The name, read now for Settings when it wasn't at the sign-in. Never starts Chrome or a tab (a person's Chrome is about
// 1 GB): only a tab already up. Asked of Netflix from one of its own pages, which only fetches Netflix's account page: a
// film that is up stays as it is; a tab elsewhere is put away (Netflix's quiet page) for the read. Asked by several at
// once: one read. '' at once when there is no tab to ask; a read that found nothing isn't tried again for a minute.
const naming = new Map(); // person -> {p: the read under way, at: when one last found nothing}
export function whoIs() {
  const uid = uidNow(), n = naming.get(uid) || {};
  if (!available() || !kept() || account(uid)) return Promise.resolve(account(uid));
  if (n.p) return n.p;
  const it = inst.get(uid);
  if (!it || !it.cdp || it.filming || Date.now() - (n.at || 0) < 60e3) return Promise.resolve('');
  const p = alone(it, async () => {
    if (!it.cdp) return '';
    if (!(await pathNow(it)).includes('netflix.com')) {
      if (it.viewers.size || it.filming || justOpened(it)) return '';
      it.parked = true; await it.cdp.send('Page.navigate', { url: PARKED }).catch(() => {}); await sleep(800);
    }
    await learnWho(it, true);
    return account(uid);
  }).catch(() => '').then((as) => { naming.set(uid, { at: as ? 0 : Date.now() }); return as; });
  naming.set(uid, { ...n, p });
  return p;
}
const note = (uid, on) => { try { if (on) { fs.mkdirSync(browser.dirOf(uid), { recursive: true }); if (!fs.existsSync(noteOf(uid))) fs.writeFileSync(noteOf(uid), ''); } else fs.rmSync(noteOf(uid), { force: true }); } catch {} };
// Netflix's page went to its sign-in: a sign-in that was kept has been ended by Netflix, and the person is told (lib/notices.js).
const endedNow = (uid) => { const was = fs.existsSync(noteOf(uid)); note(uid, false); if (was) notices.ended(uid, 'netflix'); };
// (Before the one Chrome a person, Netflix kept a profile of its own: lib/browser.js takes it over the first time, sign-in and all.)
const oldProfile = (uid) => { try { const d = path.join(settings.configDir, 'netflix'), s = String(uid).replace(/[^\w-]/g, '_'); return fs.readdirSync(d).some(n => (n === s || n.startsWith(`${s}_`)) && fs.existsSync(path.join(d, n, 'chrome'))); } catch { return false; } };

function instance(uid) {
  let it = inst.get(uid);
  if (it) return it;
  if (!available()) throw fail(whyNot(), 404, 'NOT_READY');
  it = { uid, b: null, display: '', sink: '', up: null, cdp: null, viewers: new Set(), usedAt: Date.now(), timer: null, parked: false };
  inst.set(uid, it);
  return it;
}

function stop(it) {
  clearInterval(it.timer);
  if (it.endFilm) it.endFilm();
  for (const ws of it.viewers) { try { ws.close(); } catch {} }
  const b = it.b;
  it.b = null; it.cdp = null; it.up = null;
  if (inst.get(it.uid) === it) inst.delete(it.uid);
  if (b) browser.release(b, 'netflix'); // (its tab closed, and its Chrome with it)
}
export function shutdown() { for (const it of [...inst.values()]) stop(it); }
// Chrome stopped by itself, or the person's Spotify has taken the screen and the sound.
browser.onGone('netflix', (uid) => { const it = inst.get(uid); if (it && it.b) { it.b = null; stop(it); } });
browser.onParked('netflix', (uid) => { const it = inst.get(uid); return !!it && it.parked; }); // (for the memory kept of its Chrome, lib/browsermem.js)
browser.onLose('netflix', (uid) => { const it = inst.get(uid); if (it) park(it, true); });
browser.onUsing('netflix', (uid) => { const it = inst.get(uid); return !!it && !!it.cdp && !it.parked; }); // (its page out at all, read, watched or signed in on: another service's read doesn't take the screen from it)

// Netflix's page is put away (a blank one in its place) when nobody is looking and nothing is
// being recorded: its front page plays previews with sound, which would be heard in whatever
// else of the person's is playing, and keeps the processor busy for nobody.
function park(it, now) {
  if (!it.cdp || it.parked) return;
  if (now) { if (it.endFilm) it.endFilm(); for (const ws of [...it.viewers]) { try { ws.close(); } catch {} } }
  else if (it.viewers.size || it.filming) return;
  // (Not while someone is signing in: a phone gone to its mail for the code stops asking for a while, and Netflix's step must still be there when it comes back.)
  else if (!fs.existsSync(noteOf(it.uid))) return;
  it.parked = true;
  it.cdp.send('Page.navigate', { url: PARKED }).catch(() => {});
}
async function unpark(it) {
  it.usedAt = Date.now();
  if (it.b) await browser.use(it.b, 'netflix'); // (its tab in front of its own Chrome: the person's other services play on in theirs)
  if (!it.parked || !it.cdp) return;
  it.parked = false;
  await it.cdp.send('Page.navigate', { url: START }).catch(() => {});
  await sleep(1200);
}

// A person steers this tab themselves (taps and typing on the live picture), so it is kept to
// Netflix: the page itself may only ever be one of Netflix's own, and nothing inside it may
// be a page from the server's own network. Everything else Netflix's pages load (pictures,
// the film, its sign-in checks, from wherever Netflix keeps them) is left alone. A link that
// leads elsewhere simply does nothing.
const NETFLIX = /(^|\.)netflix\.(com|net)$/i;
/** May Netflix's tab load this page? `top`: as the page itself (not a frame inside it). */
export function mayOpen(url, top) {
  let u; try { u = new URL(String(url)); } catch { return false; }
  if (u.protocol === 'about:') return true;
  const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (top) return u.protocol === 'https:' && NETFLIX.test(h);
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return u.protocol === 'data:' || u.protocol === 'blob:';
  const local = h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.lan') || h.endsWith('.internal') || !h.includes('.') || h.includes(':')
    || /^(127|10|0)\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h);
  return !local;
}
async function keepToNetflix(it) {
  const cdp = it.cdp;
  let main = '';
  try { main = ((await cdp.send('Page.getFrameTree')).frameTree.frame || {}).id || ''; } catch {}
  it.mainIs = (id) => { if (id) main = id; }; // (Chrome can give the page itself a new id: told here, so a page is never judged as a frame)
  cdp.on['Fetch.requestPaused'] = (p) => {
    const ok = mayOpen((p.request || {}).url, !main || p.frameId === main);
    // (Refused: answered with "nothing here", which leaves the page that was showing where it is.)
    (ok ? cdp.send('Fetch.continueRequest', { requestId: p.requestId }) : cdp.send('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: 204 })).catch(() => {});
  };
  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*', resourceType: 'Document' }] }).catch(() => {});
  await cdp.send('Page.setDownloadBehavior', { behavior: 'deny' }).catch(() => {});
}

function start(it) {
  if (it.up) return it.up;
  it.up = (async () => {
    const b = await browser.start(it.uid, 'netflix');
    it.b = b; it.display = b.display; it.sink = b.sink;
    it.cdp = await browser.tab(b, 'netflix', 'about:blank');
    await it.cdp.send('Page.enable');
    await keepToNetflix(it);
    // Going from one site's page to another's (the blank page to Netflix, when the tab is
    // started or brought back) can leave Chrome sending no more pictures, the last one being
    // the page that was left: the pictures are asked for again each time the page itself changes.
    it.cdp.on['Page.frameNavigated'] = (p) => {
      const f = p.frame || {};
      if (f.parentId) return;
      if (it.mainIs) it.mainIs(f.id);
      if (!mayOpen(f.url, true)) { it.cdp.send('Page.navigate', { url: START }).catch(() => {}); return; } // (somewhere that isn't Netflix: back to Netflix)
      if (it.viewers.size) setTimeout(() => recast(it).catch(() => {}), 400);
    };
    // (In front only when that takes nothing from another of the person's services being seen or heard: a catalogue read
    // starts this tab too. What plays or signs in brings it up itself: open, unpark, streamFilm.)
    if (browser.mayTake(b, 'netflix')) await browser.use(b, 'netflix');
    await it.cdp.send('Page.navigate', { url: START }).catch(() => {});
    // Put away after half a minute with nobody looking; let go of (Chrome can then stop) after an hour (browser.IDLE).
    it.timer = setInterval(() => {
      if (it.viewers.size || it.filming) { it.usedAt = Date.now(); return; }
      if (Date.now() - it.usedAt > IDLE) stop(it); else if (Date.now() - it.usedAt > 30000) park(it);
    }, 10000);
    it.timer.unref();
    return it;
  })();
  it.up.catch(() => stop(it));
  return it.up;
}

/** Where this person's Netflix has got to: {available, running, page, title, signedIn, kept}. Starts nothing. */
export async function status() {
  const uid = uidNow(), it = inst.get(uid);
  const out = { available: available(), error: available() ? undefined : whyNot(), soon: !available() && /getting ready/.test(whyNot()), running: !!(it && it.cdp), page: '', title: '', signedIn: null, kept: kept(), as: account(), gate: (it && it.gateSeen) || undefined };
  if (!out.running || it.parked) return out;
  try {
    const r = await it.cdp.send('Runtime.evaluate', { expression: PAGE_JS, returnByValue: true });
    const v = JSON.parse(r.result.value);
    out.page = pageOf(v); out.title = String(v.t || '').slice(0, 120); out.signedIn = signedInAt(v);
    // (Signed in just now: the account's name is read before that is said, so Settings has it from the start. Waited for
    // 6 s at most, then said all the same, the read carrying on behind; otherwise a look in passing.)
    if (out.signedIn === true && !out.kept) { note(uid, true); out.kept = true; await Promise.race([learnWho(it, true), sleep(6000)]).catch(() => {}); out.as = account(); }
    else if (out.signedIn === true) learnWho(it).catch(() => {});
    if (out.signedIn === false && out.kept) { endedNow(uid); out.kept = false; } // (Netflix has ended the sign-in: its sign-in page is showing. The person is told, as from home())
  } catch {}
  return out;
}

// Where the tab is, and what Netflix's own page data says of the visitor: its front page (/) is shown to a member only
// on the way to /browse, so only its own "ANONYMOUS" says it is the signed-out front page (seen 2026-12-08).
const PAGE_JS = `JSON.stringify({ p: location.pathname, t: document.title, h: location.hostname, m: (() => { try { return String(netflix.reactContext.models.userInfo.data.membershipStatus || ''); } catch { return ''; } })() })`;
/** A page's path, only when it is one of Netflix's own (the picture may be anywhere a link led). */
export const pageOf = (v) => (v && HOSTS.test(v.h || '') ? String(v.p || '').slice(0, 200) : '');
/** Signed in? Netflix shows /browse, /watch, /title and the like only to someone signed in; its sign-in and sign-up pages
 *  say no, and its front page says no when its own data says the visitor is anonymous. Elsewhere: not known. */
export function signedInAt(v) {
  const p = pageOf(v);
  if (!p) return null;
  if (/^\/([a-z]{2}(-[a-z]{2})?\/)?(login|signup|logout|clearcookies)/i.test(p)) return false;
  if (p === '/' || /^\/[a-z]{2}(-[a-z]{2})?\/?$/i.test(p)) return v.m === 'ANONYMOUS' ? false : null;
  if (/^\/(browse|watch|title|latest|search|profiles|my-list|YourAccount|account)/i.test(p)) return true;
  return null;
}

/** Has this person a Netflix sign-in kept here? (Their Chrome's profile folder exists.) */
export const kept = () => keptBy(uidNow());
/** The same for any person, by their uid (lib/signins.js asks with it). */
export const keptBy = (uid) => { try { return fs.existsSync(noteOf(uid)) || oldProfile(uid); } catch { return false; } };

// ---- Asked ahead of time, while the person's Chrome is up anyway (lib/signins.js pageRule) ------------
// Netflix keeps its sign-in cookie for a visitor too, so only Netflix's own answer says it. From its quiet page, /browse is
// fetched (only where it ends: the 700 KB page is let go unread). Seen 2026-12-08: a member's comes back from /browse
// itself, 200 (the owner's signed-in desktop Chrome); a visitor's is sent on to /login (an empty profile on the server).
// Asked only from the person's own tab when it is already up, parked and nothing else is under way in it: never a tab
// started or opened for this, nothing brought to the front, nothing played.
const ASK_JS = `(async () => { try { const r = await fetch('/browse', { credentials: 'include', cache: 'no-store' }); const v = { s: r.status, u: r.url, r: r.redirected }; try { await r.body.cancel(); } catch {} return JSON.stringify(v); } catch { return ''; } })()`;
/** What Netflix's answer to /browse says ({s: status, u: where it ended, r: sent on}): 'out' only when it was sent on to
 *  Netflix's own sign-in page; 'in' when /browse itself answered 200; anything else (an error, a 5xx, a check or sign-up
 *  page, an address not Netflix's) 'unknown'. */
export function browseVerdict(v) {
  let u; try { u = new URL(String((v && v.u) || '')); } catch { return 'unknown'; }
  if (u.protocol !== 'https:' || !HOSTS.test(u.hostname)) return 'unknown';
  const p = u.pathname.replace(/^\/[a-z]{2}(-[a-z]{2})?(?=\/)/i, ''); // (a country's own address: /gb/login)
  if (v.s === 200 && v.r === true && /^\/login\/?$/i.test(p)) return 'out';
  if (v.s === 200 && /^\/browse\/?$/i.test(p)) return 'in';
  return 'unknown';
}
/** For lib/signins.js: Netflix asked whether this person is still signed in, from their tab only if it is up and quiet.
 *  'in', 'out' or 'unknown'; null when there was no such tab (nothing asked). An 'out' is acted on by lib/signins.js. */
export async function proveSignin(uid) {
  uid = String(uid);
  const it = inst.get(uid), quiet = () => !!(it && it.cdp && it.parked && !it.filming && !it.viewers.size);
  if (!available() || !keptBy(uid) || !quiet() || it.reading || it.asking) return null;
  return alone(it, async () => {
    if (!quiet() || (await pathNow(it)) !== 'www.netflix.com/robots.txt') return null; // (its quiet page, and only that)
    const r = await Promise.race([it.cdp.send('Runtime.evaluate', { expression: ASK_JS, awaitPromise: true, returnByValue: true }).catch(() => null), sleep(15000)]);
    let v = null; try { v = JSON.parse(((r || {}).result || {}).value); } catch {}
    const said = browseVerdict(v);
    return said === 'out' && !quiet() ? 'unknown' : said; // (the person came back to it meanwhile: their own use will see)
  }).catch(() => 'unknown');
}
/** Netflix ended this person's sign-in, as its own answer says (lib/signins.js): the note goes and they are told. */
export const endedBy = (uid) => endedNow(String(uid));
/** Forget this person's Netflix: its page closed and its sign-in taken out of their Chrome profile (their other sign-ins stay). */
export async function signOut() {
  const uid = uidNow(), it = inst.get(uid);
  if (it) stop(it);
  note(uid, false);
  try { fs.rmSync(path.join(settings.configDir, 'netflix', String(uid).replace(/[^A-Za-z0-9_-]/g, '_')), { recursive: true, force: true }); } catch {}
  await browser.forget(uid, ['netflix.com', 'netflix.net']);
}
/** Close this person's Netflix page; the sign-in stays kept. */
export function close() { const it = inst.get(uidNow()); if (it) stop(it); }

const KEYS = { Enter: 13, Backspace: 8, Tab: 9, Escape: 27, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, ' ': 32 };
const num = (v, max) => Math.max(0, Math.min(max, Math.round(Number(v) || 0)));
/** What a viewer's message asks of Chrome: [[method, params], …]; nothing for a message that isn't understood. */
export function inputOf(m, size = SCREEN) {
  if (!m || typeof m !== 'object') return [];
  const x = num(m.x, size.w - 1), y = num(m.y, size.h - 1);
  const mouse = (type, extra = {}) => ['Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...extra }];
  if (m.t === 'down') return [mouse('mousePressed')];
  if (m.t === 'move') return [['Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: m.held ? 'left' : 'none', buttons: m.held ? 1 : 0 }]];
  if (m.t === 'up') return [mouse('mouseReleased')];
  if (m.t === 'wheel') return [['Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: Math.max(-2000, Math.min(2000, Number(m.dy) || 0)) }]];
  if (m.t === 'text' && typeof m.s === 'string' && m.s.length && m.s.length <= 200) return [['Input.insertText', { text: m.s }]];
  if (m.t === 'key' && KEYS[m.k]) {
    const k = { key: m.k, code: m.k === ' ' ? 'Space' : m.k, windowsVirtualKeyCode: KEYS[m.k], nativeVirtualKeyCode: KEYS[m.k] };
    return [['Input.dispatchKeyEvent', { type: 'rawKeyDown', ...k }], ...(m.k === 'Enter' ? [['Input.dispatchKeyEvent', { type: 'char', text: '\r', ...k }]] : []), ['Input.dispatchKeyEvent', { type: 'keyUp', ...k }]];
  }
  if (m.t === 'back') return [['Runtime.evaluate', { expression: 'history.back()' }]];
  if (m.t === 'home') return [['Page.navigate', { url: START }]];
  return [];
}

// Run in Netflix's page: where its text boxes are on the screen just now, so the viewer can put
// a box of its own exactly over each one and what is typed lands in Netflix's own box.
const BOXES = `(() => [...document.querySelectorAll('input, textarea')].filter(e => !['hidden', 'submit', 'button', 'checkbox', 'radio', 'file', 'range'].includes(e.type) && !e.disabled && !e.readOnly).map(e => {
  const r = e.getBoundingClientRect(), s = getComputedStyle(e);
  if (!(r.width > 4 && r.height > 4) || s.visibility === 'hidden' || s.display === 'none' || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) return null;
  const t = document.elementFromPoint(Math.max(0, Math.min(innerWidth - 1, r.left + r.width / 2)), Math.max(0, Math.min(innerHeight - 1, r.top + r.height / 2))), lab = e.closest('label');
  if (!t || !(t === e || e.contains(t) || t.contains(e) || (lab && lab.contains(t)))) return null;
  const m = e.inputMode || '', k = e.type === 'password' ? 'password' : (e.type === 'email' || m === 'email') ? 'email' : (e.type === 'tel' || e.type === 'number' || m === 'numeric' || m === 'tel') ? 'number' : e.type === 'search' ? 'search' : 'text';
  return { x: r.left, y: r.top, w: r.width, h: r.height, k };
}).filter(Boolean).slice(0, 12))()`;
/** Netflix's text boxes as a viewer is told them: whole numbers inside the screen, a known kind. */
export function boxesOf(v, size = SCREEN) {
  return (Array.isArray(v) ? v : []).slice(0, 12).map(b => b && typeof b === 'object' ? { x: num(b.x, size.w), y: num(b.y, size.h), w: num(b.w, size.w), h: num(b.h, size.h), k: ['password', 'email', 'number', 'search'].includes(b.k) ? b.k : 'text' } : null).filter(b => b && b.w > 4 && b.h > 4);
}

// The page's shape while it is browsed: the viewer's own (Netflix lays itself out to fill their
// screen, as it would in a window that size), or the pretend screen's 1280×720 when none was asked.
const sizeOf = (it) => it.fit || SCREEN;
/** What a viewer asks the page to be: a sensible width, and a height within reach of it; null for anything else. */
export function fitOf(m) {
  const w = Math.round(Number(m && m.w)), h = Math.round(Number(m && m.h)), px = Math.round(Number(m && m.px)) || w;
  if (!(w >= 800 && w <= 1920 && h >= 400 && h <= 1600 && w / h >= 0.9 && w / h <= 3.2)) return null;
  return { w, h, scale: Math.max(1, Math.min(1.5, Math.round(px / w * 100) / 100)) };
}
async function fit(it, f) {
  it.fit = f;
  if (!it.cdp || it.filming) return;
  if (f) await it.cdp.send('Emulation.setDeviceMetricsOverride', { width: f.w, height: f.h, deviceScaleFactor: f.scale, mobile: false }).catch(() => {});
  else await it.cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
}
const cast = (it) => { const s = sizeOf(it), k = s.scale || 1; return it.cdp.send('Page.startScreencast', { format: 'jpeg', quality: 70, maxWidth: Math.round(s.w * k), maxHeight: Math.round(s.h * k), everyNthFrame: 1 }).catch(() => {}); };
const recast = async (it) => { if (!it.cdp || !it.viewers.size) return; await it.cdp.send('Page.stopScreencast').catch(() => {}); await cast(it); };
/** A live picture of this person's Netflix on `ws`, and their taps and typing passed to it. */
export async function view(ws) {
  // What the viewer says while Chrome is still starting (what shape to be, that it wants sound) is kept until this is ready for it.
  const early = [];
  let handle = null;
  ws.on('message', (d, binary) => { if (handle) handle(d, binary); else if (early.length < 50) early.push([d, binary]); });
  const it = await start(instance(uidNow()));
  if (it.tile) throw inTile(); // (its page is a tile's picture: nothing on it is pressed or brought up)
  it.viewers.add(ws);
  await unpark(it);
  it.usedAt = Date.now();
  const say = (o) => { try { ws.send(JSON.stringify(o)); } catch {} };
  if (it.fit && !it.filming) await fit(it, it.fit); // (back from a film, which is recorded at the pretend screen's own shape)
  say({ t: 'size', w: sizeOf(it).w, h: sizeOf(it).h });
  // One picture at a time is asked of Chrome: the next only once this one has gone out.
  it.cdp.on['Page.screencastFrame'] = (p) => {
    it.usedAt = Date.now();
    const jpeg = Buffer.from(p.data, 'base64');
    it.shownAt = Date.now();
    for (const v of it.viewers) { try { if (v.readyState === 1 && v.bufferedAmount < 2e6) v.send(jpeg); } catch {} }
    it.cdp.send('Page.screencastFrameAck', { sessionId: p.sessionId }).catch(() => {});
  };
  const asked = Date.now();
  await cast(it);
  // Asked for while the page is still arriving (a Chrome just started), Chrome can send no
  // picture at all until something on the page changes: asked again until the first one comes.
  (async () => {
    for (let i = 0; i < 8; i++) {
      await sleep(1500);
      if (!it.cdp || ws.readyState !== 1 || (it.shownAt || 0) >= asked) return;
      await recast(it);
    }
  })();
  const take = (d, binary) => {
    if (binary || !it.cdp) return;
    let m; try { m = JSON.parse(d.toString()); } catch { return; }
    it.usedAt = Date.now();
    if (m && m.t === 'sound') { if (!snd) soundTo(); return; }
    if (m && m.t === 'fit') { const f = fitOf(m); if (f && !it.filming) fit(it, f).then(() => { for (const v of it.viewers) { try { v.send(JSON.stringify({ t: 'size', w: f.w, h: f.h })); } catch {} } return recast(it); }).catch(() => {}); return; }
    for (const [method, params] of inputOf(m, sizeOf(it))) it.cdp.send(method, params).catch(() => {});
  };
  // The sound that goes with the picture, on the same socket and as near to "now" as it can
  // be had (small pieces of AAC, each sent the moment it is made), so the two stay together:
  // a recording played by the player runs most of a second behind the picture.
  let snd = null;
  const soundTo = () => {
    snd = spawn(settings.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-fflags', 'nobuffer', '-f', 'pulse', '-fragment_size', '1920', '-i', `${it.sink}.monitor`,
      '-c:a', 'aac', '-b:a', '128k', '-ac', '2', '-ar', '48000', '-flush_packets', '1', '-f', 'adts', 'pipe:1'], { stdio: ['ignore', 'pipe', 'ignore'], env: soundEnv() });
    snd.on('error', () => {});
    snd.stdout.on('data', (chunk) => { try { if (ws.readyState === 1 && ws.bufferedAmount < 2e6) ws.send(chunk); } catch {} });
  };
  // Where Netflix's text boxes are, told to the viewer whenever that changes.
  let told = '';
  const boxes = setInterval(async () => {
    if (!it.cdp || ws.readyState !== 1) return;
    try { const r = await it.cdp.send('Runtime.evaluate', { expression: BOXES, returnByValue: true }); const list = boxesOf(r && r.result && r.result.value, sizeOf(it)), s = JSON.stringify(list); if (s !== told) { told = s; say({ t: 'boxes', list }); } } catch {}
  }, 500);
  // …and when a film's page comes up or is left, so the vehicle's player can take over at once.
  let onFilm = null;
  const pageLook = setInterval(async () => {
    if (!it.cdp || ws.readyState !== 1) return;
    try { const r = await it.cdp.send('Runtime.evaluate', { expression: 'location.pathname', returnByValue: true }); const w = /^\/watch\//.test(String((r.result || {}).value || '')); if (w !== onFilm) { onFilm = w; say({ t: 'page', watch: w }); } } catch {}
  }, 400);
  const gone = () => { if (snd) { try { snd.kill('SIGKILL'); } catch {} snd = null; } clearInterval(boxes); clearInterval(pageLook); it.viewers.delete(ws); if (!it.viewers.size && it.cdp) it.cdp.send('Page.stopScreencast').catch(() => {}); };
  ws.on('close', gone);
  ws.on('error', gone);
  handle = take;
  for (const [d, binary] of early.splice(0)) take(d, binary);
}

// ---- Signing in through TesFlix's own form ---------------------------------------------------
// The phone doesn't see Netflix's page: it sees a form of ours that asks for whatever
// Netflix's page is asking for just now (an email, then a code or a password), with Netflix's
// own buttons. What the person types is entered into Netflix's page here and its button is
// pressed for them. So the steps are Netflix's, whatever they are for that account, and
// nothing typed is kept or logged.

// Run in a sign-in page, after its boxes are marked (READ_FORM here, lib/appletv.js FORM_IN): is a line one of the
// page's errors (said as an alert, or marked as an error), and which marked box it is about: the one that names it
// (aria-describedby, aria-errormessage), else the one box beside it. 0 when that can't be told; not an error by default.
// A box asks for digits unless it says otherwise (a text keyboard, a pattern with letters).
export const NOTE_JS = `
  const ERRS = '[role=alert], [aria-live=assertive], [aria-invalid=true], [data-uia*="error"], [class*="error"], [class*="Error"], [class*="invalid"], [id*="error"], [id*="err_"], [id*="-err"]';
  const isErr = (e) => [e, e.parentElement].some(x => !!x && !!x.matches && x.matches(ERRS));
  const nearOf = (e) => {
    const id = e.id || (e.parentElement && e.parentElement.id) || '';
    if (id) { const by = [...document.querySelectorAll('input[data-tc-i]')].find(i => (' ' + (i.getAttribute('aria-describedby') || '') + ' ' + (i.getAttribute('aria-errormessage') || '') + ' ').indexOf(' ' + id + ' ') >= 0); if (by) return Number(by.getAttribute('data-tc-i')); }
    for (let p = e.parentElement, k = 0; p && k < 2; p = p.parentElement, k++) { const ins = p.querySelectorAll('input[data-tc-i]'); if (ins.length === 1) return Number(ins[0].getAttribute('data-tc-i')); }
    return 0; };
  const noteOf = (e, t) => { const er = isErr(e); return { t, e: er, f: er ? nearOf(e) : 0 }; };
  const numOf = (e) => !(e.inputMode === 'text' || /a-z/i.test(e.pattern || ''));`;
// Run in Netflix's page: what it is asking for. Each box and button it reports is marked
// (data-tc-i) so it can be found again. A row of one-character boxes (a code) is one box.
const READ_FORM = `(() => {${NOTE_JS}
  const vis = (e) => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); if (!(r.width > 4 && r.height > 4 && s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05) || e.closest('footer, [aria-hidden="true"]')) return false;
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return true;
    const top = document.elementFromPoint(x, y), lab = e.closest('label') || (e.id && document.querySelector('label[for="' + CSS.escape(e.id) + '"]'));
    return !!top && (top === e || e.contains(top) || top.contains(e) || (!!lab && (lab.contains(top) || top.contains(lab)))); };
  const txt = (e) => String((e && (e.innerText || e.value || (e.getAttribute && e.getAttribute('aria-label')))) || '').replace(/\\s+/g, ' ').trim();
  document.querySelectorAll('[data-tc-i]').forEach(e => e.removeAttribute('data-tc-i'));
  let n = 0;
  const tag = (e) => { e.setAttribute('data-tc-i', String(++n)); return n; };
  const labelOf = (e) => { const l = e.id && document.querySelector('label[for="' + CSS.escape(e.id) + '"]'); return (txt(l) || txt(e.closest('label')) || e.getAttribute('aria-label') || e.placeholder || '').slice(0, 60); };
  const boxes = [...document.querySelectorAll('input')].filter(e => vis(e) && !['hidden', 'submit', 'button', 'checkbox', 'radio', 'file'].includes(e.type)).slice(0, 12);
  const ones = boxes.filter(e => e.maxLength === 1);
  let fields = [];
  if (ones.length >= 4) fields = [{ i: tag(ones[0]), label: labelOf(ones[0]) || 'Code', kind: 'code', max: ones.length, num: numOf(ones[0]) }];
  fields = fields.concat(boxes.filter(e => !(ones.length >= 4 && e.maxLength === 1)).slice(0, 6).map(e => ({ i: tag(e), label: labelOf(e),
    kind: e.type === 'password' ? 'password' : (e.type === 'email' || /e-?mail/i.test(labelOf(e))) ? 'email' : (e.autocomplete === 'one-time-code' || e.inputMode === 'numeric' || e.type === 'tel' || e.type === 'number') ? 'code' : 'text',
    max: e.maxLength > 0 ? e.maxLength : 0, filled: !!e.value, num: numOf(e) })));
  const want = /code|password|sign|send|continue|next|use |try|email|text me|link|restart/i, seen = new Set();
  const buttons = [...document.querySelectorAll('button, [role=button], input[type=submit], a')].filter(vis).map(e => ({ e, t: txt(e) }))
    .filter(({ e, t }) => t && t.length <= 48 && (e.tagName !== 'A' || want.test(t)) && !/^get help|^help|learn more/i.test(t) && !seen.has(t) && seen.add(t)).slice(0, 6)
    .map(({ e, t }) => ({ i: tag(e), text: t, main: e.type === 'submit' || /^(continue|sign in|next|send)/i.test(t) }));
  const head = txt(document.querySelector('h1, h2')).slice(0, 100);
  const said = new Set();
  const notes = [...document.querySelectorAll('[role=alert], [data-uia*="error"], [class*="error"], form p, main p')].filter(vis).map(e => noteOf(e, txt(e)))
    .filter(x => x.t.length > 3 && x.t.length < 220 && x.t !== head && !/recaptcha|^get help|^help/i.test(x.t) && !said.has(x.t) && said.add(x.t)).slice(0, 3);
  return JSON.stringify({ p: location.pathname, h: location.hostname, t: document.title, head, notes, fields, buttons });
})()`;
const clip = (s, n) => String(s || '').replace(/[\u0000-\u001f]/g, ' ').slice(0, n);
/** What READ_FORM said, checked and cut to size: {head, notes:[{text,error,near}], fields:[{i,label,kind,max,num?}],
 *  buttons:[{i,text,main}]}. A line is an error only when the page said so, and `near` is a box of this form or 0. A code
 *  box says whether it takes digits alone (`num`, unless the page said otherwise). */
export function formOf(v) {
  const int = (x) => (Number.isInteger(x) && x > 0 && x < 100 ? x : 0);
  const fields = (Array.isArray(v.fields) ? v.fields : []).filter(f => f && int(f.i)).slice(0, 7).map(f => {
    const kind = ['password', 'email', 'code', 'text'].includes(f.kind) ? f.kind : 'text';
    return { i: f.i, label: clip(f.label, 60), kind, max: int(f.max), ...(kind === 'code' ? { num: f.num !== false } : {}) };
  });
  const note = (x) => (typeof x === 'string' ? { text: clip(x, 220), error: false, near: 0 }
    : x && typeof x === 'object' ? { text: clip(x.t != null ? x.t : x.text, 220), error: !!(x.e || x.error), near: int(x.f || x.near) } : null);
  return {
    head: clip(v.head, 100),
    notes: (Array.isArray(v.notes) ? v.notes : []).map(note).filter(n => n && n.text).slice(0, 3).map(n => ({ ...n, near: n.error && fields.some(f => f.i === n.near) ? n.near : 0 })),
    fields,
    buttons: (Array.isArray(v.buttons) ? v.buttons : []).filter(b => b && int(b.i) && b.text).slice(0, 6).map(b => ({ i: b.i, text: clip(b.text, 48), main: !!b.main })),
  };
}
async function readForm(it) {
  const r = await it.cdp.send('Runtime.evaluate', { expression: READ_FORM, returnByValue: true });
  const v = JSON.parse(r.result.value);
  // Only Netflix's own pages are read out to the phone (a link may have led elsewhere).
  if (!pageOf(v) && v.h) return { signedIn: null, form: { head: '', notes: [], fields: [], buttons: [] } };
  return { signedIn: signedInAt(v), form: formOf(v) };
}
/** Where this person's sign-in has got to: {signedIn, form}. Starts their Chrome if it isn't running. (Its tab comes to
 *  the front: the server has made it this sign-in's first, lib/players.js.) */
export async function signIn() {
  const it = await start(instance(uidNow()));
  it.usedAt = Date.now();
  await unpark(it);
  return readForm(it);
}
/** Enter what the person typed into Netflix's page (`fields`: {box number: text}) and press a button (`press`: its number). Answers as signIn(). */
export async function signInDo({ fields = {}, press = 0 } = {}) {
  const it = await start(instance(uidNow()));
  it.usedAt = Date.now();
  await unpark(it);
  const at = async (i, focus) => {
    const r = await it.cdp.send('Runtime.evaluate', { returnByValue: true, expression: `(() => { const e = document.querySelector('[data-tc-i="${Number(i) | 0}"]'); if (!e) return null; e.scrollIntoView({ block: 'center' }); ${focus ? 'e.focus(); if (e.select) e.select();' : ''} const r = e.getBoundingClientRect(); return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2, one: e.maxLength === 1 }); })()` });
    return r.result.value ? JSON.parse(r.result.value) : null;
  };
  let went = false; // (a code typed into one-character boxes sends itself)
  for (const [i, text] of Object.entries(fields || {}).slice(0, 7)) {
    if (typeof text !== 'string' || !text || text.length > 200) continue;
    const box = await at(i, true);
    if (!box) continue;
    // (A code in one-character boxes is typed a character at a time: each moves on to the next box.)
    if (box.one) { went = true; for (const ch of text.replace(/[\s-]/g, '')) { await it.cdp.send('Input.insertText', { text: ch }); await sleep(60); } } // (a whole code into its row of boxes, a digit each)
    else await it.cdp.send('Input.insertText', { text });
    await sleep(120);
  }
  if (press) {
    const b = await at(press, false);
    if (b) { for (const [method, params] of [...inputOf({ t: 'down', x: b.x, y: b.y }, sizeOf(it)), ...inputOf({ t: 'up', x: b.x, y: b.y }, sizeOf(it))]) await it.cdp.send(method, params); }
    await sleep(1800); // (Netflix's page moves on)
  } else if (Object.keys(fields || {}).length) { // (nothing of Netflix's to press: Enter, as on a keyboard)
    if (!went) for (const [method, params] of inputOf({ t: 'key', k: 'Enter' })) await it.cdp.send(method, params).catch(() => {});
    await sleep(1800);
  }
  return readForm(it);
}

// ---- Playing a film on the vehicle's player -------------------------------------------------
// The film plays in this Chrome, in Netflix's own protected player; what reaches the vehicle is
// a recording of that player's picture and sound, as Spotify's video episodes are recorded
// (lib/spotify.js streamVideo). Nothing is decrypted or kept here: the picture is taken off the
// pretend screen after Chrome has drawn it, like any screen recording.
// The pretend screen is 1920×1080 and Chrome draws Netflix's page on it 1.5 times as sharp
// (SCALE), so the page is laid out as on a 1280×720 one (SCREEN: what taps and boxes are
// counted in) while the film is shown, and recorded, at Netflix's full 1080p.
const VIDEO = PIXELS;
const HEIGHTS = [1080, 720, 540, 480, 360];
/** How the recording is encoded: with the server's graphics card when it has one (60 a second), else on the processor (30). */
export function filmArgs(encoder, h, wall0, maxKbps) {
  const plain = encoder === 'h264_vaapi:qp'; // (the card asked the way the rest of TesFlix asks it, lib/ffmpeg-args.js: a fixed quality, no ceiling on the bit rate)
  if (plain) encoder = 'h264_vaapi';
  // The screen is looked at 60 times a second and a look that shows nothing new is left out
  // (mpdecimate: the pretend screen repeats a picture bit for bit), so each of the film's own
  // pictures goes out once, at the moment it came up: a 24-a-second film is sent as 24, evenly,
  // not padded to 60 for the vehicle to thin out again. At least two a second on a still picture.
  const fps = 60;
  // (As much as the player's Auto counts on for each size, public/playback.js LEVEL_KBPS: allowed more, a connection Auto
  // judged enough for 720p was sent up to 5,000 and stalled, 2026-12-07.)
  const kbps = Math.min(maxKbps || 6000, h >= 1080 ? 6000 : h >= 720 ? 3500 : h >= 540 ? 2400 : h >= 480 ? 1800 : 1000);
  const vf = R_SETPTS(wall0) + ',mpdecimate=hi=8:lo=4:frac=0.0001:max=30' + (h < VIDEO.h ? `,scale=-2:${h}` : '');
  const rate = ['-maxrate', `${kbps}k`, '-bufsize', `${kbps * 2}k`, '-g', '12', '-fps_mode', 'vfr'];
  const enc = encoder === 'h264_vaapi' ? ['-vf', vf + ',format=nv12,hwupload', '-c:v', 'h264_vaapi', ...(plain ? ['-qp', '23'] : ['-rc_mode', 'VBR', '-b:v', `${kbps}k`]), '-profile:v', 'high', '-bf', '0', ...(plain ? rate.slice(4) : rate)]
    : encoder === 'h264_nvenc' ? ['-vf', vf + ',format=yuv420p', '-c:v', 'h264_nvenc', '-preset', 'p4', '-tune', 'll', '-rc', 'vbr', '-cq', '23', '-b:v', '0', '-profile:v', 'high', '-bf', '0', ...rate]
    : ['-vf', vf + ',format=yuv420p', '-c:v', 'libx264', '-preset', h >= 1080 ? 'superfast' : 'veryfast', '-tune', 'zerolatency', '-crf', '22', '-profile:v', 'high', ...rate];
  return { fps, pre: encoder === 'h264_vaapi' ? ['-vaapi_device', process.env.VAAPI_DEVICE || '/dev/dri/renderD128'] : [], enc };
}
const R_SETPTS = (wall0) => `setpts=(T-${wall0})/TB`;

// Run in Netflix's page: is a film playing, how far in, and what is it called?
// Netflix's own player object, as its page holds it (the newest playing session).
const NF_PLAYER = `(() => { const vp = netflix.appContext.state.playerApp.getAPI().videoPlayer; const ids = vp.getAllPlayerSessionIds(); return vp.getVideoPlayerBySessionId(ids.find(i => String(i).startsWith('watch')) || ids[ids.length - 1]); })()`;
const WATCH = String.raw`(() => {
  const v = [...document.querySelectorAll('video')].find(x => x.videoWidth) || null;
  const title = (document.querySelector('[data-uia="video-title"]') || {}).innerText || document.title.replace(/\s*[-|].*$/, '');
  let t = v ? v.currentTime : 0, dur = v && isFinite(v.duration) ? v.duration : 0, own = false;
  const el = { t, dur };
  let shown = null; try { const q = v.getVideoPlaybackQuality(); shown = { n: q.totalVideoFrames, d: q.droppedVideoFrames }; } catch {}
  try { const p = __TC_PLAYER__; const d = p.getDuration(), c = p.getCurrentTime(); if (d > 0 && c >= 0) { t = c / 1000; dur = d / 1000; own = true; } } catch {}
  // An advert: Netflix's own advert counter is on the page ("Ad 1 of 2", and the seconds left), shown or not.
  let ad = null;
  try {
    const box = document.querySelector('[data-uia="ads-info-container"], [data-uia^="ads-info"]');
    if (box) { const tx = (q) => { const e = document.querySelector(q); return e ? String(e.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 40) : ''; };
      ad = { count: tx('[data-uia="ads-info-count"]'), left: tx('[data-uia="ads-info-time"]'), text: String(box.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60) }; }
  } catch {}
  return JSON.stringify({ ad, watch: /^\/watch\//.test(location.pathname), playing: !!v && !v.paused && v.readyState >= 2,
    path: location.pathname.slice(0, 40), has: !!v, t, dur, own, el, shown, w: v ? v.videoWidth : 0, h: v ? v.videoHeight : 0, title: String(title || '').slice(0, 120) });
})()`;
// Run in Netflix's page: what the film on now is. Netflix's own description of it is asked for
// (the one its page uses: the show, and for an episode its season, number and name); failing
// that, the title its player shows when its controls are up ("Tires E1 It Often Rhymes").
const INFO = String.raw`(async () => {
  const id = (location.pathname.match(/^\/watch\/(\d+)/) || [])[1];
  if (!id) return null;
  const out = { id };
  try {
    const v = (await (await fetch('/nq/website/memberapi/release/metadata?movieid=' + id, { credentials: 'include' })).json()).video;
    out.show = v.title; out.kind = v.type;
    let hit = null;
    for (const s of v.seasons || []) for (const e of s.episodes || []) if (String(e.id) === id || String(e.episodeId) === id || (!hit && e.id === v.currentEpisode)) hit = { s, e };
    if (hit) { out.season = hit.s.seq; out.episode = hit.e.seq; out.name = hit.e.title; }
  } catch {}
  if (!out.show) {
    const t = document.querySelector('[data-uia="video-title"]');
    if (t) {
      const h = t.querySelector('h4'), sp = [...t.querySelectorAll('span')].map(x => x.innerText.trim()).filter(Boolean);
      out.show = (h ? h.innerText : t.innerText).trim();
      const m = /^(?:S(\d+)\s*:?\s*)?E(\d+)$/.exec(sp[0] || '');
      if (h && m) { if (m[1]) out.season = Number(m[1]); out.episode = Number(m[2]); out.name = sp[1] || ''; }
    }
  }
  return JSON.stringify(out);
})()`;
/** What the page said of the film, checked: {id, show, season, episode, name}; null when it said nothing usable. */
export function infoOf(v) {
  if (!v || typeof v !== 'object' || !/^\d{1,12}$/.test(String(v.id || ''))) return null;
  const str = (x) => (typeof x === 'string' ? x.replace(/\s+/g, ' ').trim().slice(0, 120) : ''), n = (x) => (Number.isInteger(x) && x > 0 && x < 10000 ? x : 0);
  return { id: String(v.id), show: str(v.show), season: n(v.season), episode: n(v.episode), name: str(v.name) };
}
async function filmInfo(it) {
  const r = await it.cdp.send('Runtime.evaluate', { expression: INFO, awaitPromise: true, returnByValue: true }).catch(() => null);
  let v = null; try { v = infoOf(JSON.parse(r.result.value)); } catch {}
  return v;
}
/** Is a film up, and where is it? {watch, playing, has, t, dur, title, show, season, episode}. Starts nothing. */
/** Is it a live broadcast (a game)? Its length grows as the clock does; a film's stands still. `was` is what this answered
 *  last, `now` a look at it: {id, dur, at (ms), edge (it plays at its very end)}. Two looks running that grew say so, or one
 *  at its end, and it stays so for as long as that title is on. */
export function airOf(was, now) {
  const kept = { id: now.id, dur: now.dur, at: now.at };
  if (!was || was.id !== now.id) return { ...kept, grew: 0, looks: 1, live: false };
  if (!(was.dur > 0) || !(now.dur > 0)) return { ...was, ...kept, grew: 0 };
  const secs = (now.at - was.at) / 1000;
  if (secs < 0.5) return was; // (too soon after the last look to tell)
  const by = (now.dur - was.dur) / secs, grew = by > 0.4 && by < 2.5 ? was.grew + 1 : 0;
  return { ...kept, grew, looks: was.looks + 1, live: was.live || grew >= 2 || (grew === 1 && !!now.edge) };
}
const WATCH_JS = WATCH.replace('__TC_PLAYER__', NF_PLAYER);
export async function playing() {
  const it = inst.get(uidNow());
  if (!it || !it.cdp || it.parked) return { watch: false, playing: false, has: false, t: 0, dur: 0, title: '' };
  it.usedAt = Date.now();
  try { const s = JSON.parse((await it.cdp.send('Runtime.evaluate', { expression: WATCH_JS, returnByValue: true })).result.value); if (it.filming && it.rec) s.rec = it.rec;
    if (!s.watch && String(s.path || '').startsWith('/browse')) learnWho(it).catch(() => {}); // (on Netflix's front page, so signed in: whose account it is, for Settings)
    // What the film is, asked once for each film (a few tries, should Netflix not say at first).
    const id = (/^\/watch\/(\d+)/.exec(s.path || '') || [])[1] || '';
    if (id && (!it.info || it.info.id !== id || (!it.info.show && it.info.tries < 5))) {
      const tries = it.info && it.info.id === id ? it.info.tries + 1 : 1;
      it.info = { id, show: '', tries };
      const got = await filmInfo(it);
      if (got && got.id === id && got.show && it.info && it.info.id === id) it.info = { ...got, tries };
    }
    if (id && it.info && it.info.id === id && it.info.show) { s.show = it.info.show; s.season = it.info.season; s.episode = it.info.episode; s.title = it.info.name || it.info.show; }
    // A live broadcast has no length here, as the other services' (lib/webvideo.js). Taken for a film, each correction of
    // the vehicle's clock to its growing length began the recording again, every few seconds (2026-12-25).
    if (id && s.own) {
      it.air = airOf(it.air, { id, dur: s.dur, at: Date.now(), edge: s.dur - s.t < 2 });
      if (it.air.live) { s.live = true; s.behind = Math.max(0, s.dur - s.t); s.dur = 0; }
    }
    it.ending = endingOf(it.ending, { id, t: s.t, dur: s.dur, up: s.watch && s.has, live: !!s.live, ad: !!s.ad, ads: true, film: !!(it.info && it.info.id === id && it.info.show && !it.info.episode), at: Date.now() });
    if (it.ending && it.ending.over) s.over = true;
    return s; } // (rec: how the recording is going, see streamFilm; over: the film has finished)
  catch { return { watch: false, playing: false, has: false, t: 0, dur: 0, title: '' }; }
}
/** The same, waiting up to 12 s for a film just chosen to have its picture. */
export async function playingSoon() {
  let s = await playing();
  for (let i = 0; i < 45 && !s.has && s.watch; i++) { await sleep(400); s = await playing(); }
  // (Live or a film: told by a second look, and a third should its length have grown. Known from then on.)
  const air = () => (inst.get(uidNow()) || {}).air;
  for (let i = 0; i < 3 && s.has && s.dur > 0 && air() && (air().looks < 2 || air().grew); i++) { await sleep(600); s = await playing(); }
  return s;
}
/** Play or pause the film (Netflix's own player, by the space bar). */
export async function playPause(on) {
  const it = inst.get(uidNow());
  if (!it || !it.cdp) return;
  it.usedAt = Date.now();
  if (!on && it.endFilm && !it.tile) it.endFilm(); // (paused: the recording stops with it, and starts again from there on Play. A multi-view's tile records on: lib/multiview/screen.js)
  const now = await playing();
  if (now.playing === on) return;
  // Netflix's own player is asked first; the space bar is for when that isn't there.
  const did = await it.cdp.send('Runtime.evaluate', { returnByValue: true, expression: `(() => { try { const p = ${NF_PLAYER}; ${on ? 'p.play()' : 'p.pause()'}; return true; } catch { const v = [...document.querySelectorAll('video')].find(x => x.videoWidth); if (v && !/netflix\\.com$/.test(location.hostname)) { ${on ? 'v.play()' : 'v.pause()'}; return true; } return false; } })()` }).then(r => !!(r.result || {}).value, () => false);
  if (!did) for (const [method, params] of inputOf({ t: 'key', k: ' ' })) await it.cdp.send(method, params).catch(() => {});
}
/** Move the film to second `t`; says where it is afterwards ({t}). */
export async function seek(t) {
  const it = inst.get(uidNow());
  if (!it || !it.cdp) throw fail('Open Netflix and start something first.', 409, 'NF_IDLE');
  it.usedAt = Date.now();
  t = Math.max(0, Number(t) || 0);
  const did = await it.cdp.send('Runtime.evaluate', { returnByValue: true, expression: `(() => { try { const p = ${NF_PLAYER}; p.seek(${Math.round(t * 1000)}); return true; } catch { const v = [...document.querySelectorAll('video')].find(x => x.videoWidth); if (v && !/netflix\\.com$/.test(location.hostname)) { v.currentTime = ${t}; return true; } return false; } })()` }).then(r => !!(r.result || {}).value, () => false);
  if (!did) { // (Netflix's player wasn't to be had: its arrow keys move ten seconds each)
    const now = await playing(), n = Math.max(-30, Math.min(30, Math.round((t - now.t) / 10)));
    for (let i = 0; i < Math.abs(n); i++) { for (const [method, params] of inputOf({ t: 'key', k: n > 0 ? 'ArrowRight' : 'ArrowLeft' })) await it.cdp.send(method, params).catch(() => {}); await sleep(120); }
  }
  await sleep(400);
  return { t: (await playing()).t };
}
// Netflix's own subtitles and audio languages, by its player's own commands (lib/subtitles.js).
const CC_READ = `(() => { const p = ${NF_PLAYER}; const t = p.getTimedTextTrack(), a = p.getAudioTrack();
  return JSON.stringify({ subs: p.getTimedTextTrackList().filter(x => !x.isForcedNarrative).map(x => ({ id: String(x.trackId), label: String(x.displayName || ''), off: !!x.isNoneTrack, on: !!t && t.trackId === x.trackId })),
    audio: p.getAudioTrackList().map(x => ({ id: String(x.trackId), label: String(x.displayName || ''), on: !!a && a.trackId === x.trackId })) }); })()`;
const CC_SET = (kind, id) => `(() => { const p = ${NF_PLAYER}; const x = ${kind === 'audio' ? 'p.getAudioTrackList()' : 'p.getTimedTextTrackList()'}.find(t => String(t.trackId) === ${JSON.stringify(String(id))}); if (!x) return false; ${kind === 'audio' ? 'p.setAudioTrack(x)' : 'p.setTimedTextTrack(x)'}; return true; })()`;
const cc = subtitler({ name: 'Netflix', api: { read: CC_READ, set: CC_SET } });
const filmTab = () => { const it = inst.get(uidNow()); if (!it || !it.cdp) throw fail('Open Netflix and start something first.', 409, 'NF_IDLE'); it.usedAt = Date.now(); return it; };
/** The subtitles and audio languages Netflix offers for the film on now: {subs, audio, off, how} (lib/subtitles.js). */
export async function subs(fresh = false) { const it = filmTab(); return cc.list(it, await pathNow(it), fresh); }
/** Choose one of them (`kind` 'subs' or 'audio'; `id` from subs(), or 'off'). */
export async function setSubs(kind, id) { const it = filmTab(); return cc.choose(it, await pathNow(it), kind, id); }
// ---- Netflix's front page as data, for TesFlix's own page of it (lib/netflix-home.js) -------
const HOME_FOR = 5 * 60e3; // what was read is fresh for this long (Netflix's rows don't change by the minute)
const HOME_OLD = 90 * 60e3; // …and is still shown, while it is read again behind, for this long: the page opens at once
const pathNow = async (it) => { try { return String((await it.cdp.send('Runtime.evaluate', { expression: 'location.hostname + location.pathname', returnByValue: true })).result.value || ''); } catch { return ''; } };
// (A Kids profile's home is /Kids, not /browse: seen 2026-12-20, a switch to one that had worked was taken for failing.)
const ON_BROWSE = /netflix[.]com[/]browse/i, ON_KIDS = /netflix[.]com[/]kids/i, ON_WATCH = /netflix[.]com[/]watch[/]/i, SIGNED_OUT = /netflix[.]com[/]([a-z]{2}(-[a-z]{2})?[/])?(login|logout|signup)/i;
// What Netflix's page asks for more rows (learnt from the page itself, see lib/netflix-home.js),
// kept in /config so it is learnt once for the server, and learnt again when Netflix stops knowing it.
const ASK_FILE = () => path.join(settings.configDir, 'netflix-ask.json');
let askNow;
const askKept = () => { if (askNow === undefined) { try { askNow = askOf(fs.readFileSync(ASK_FILE(), 'utf8')); } catch { askNow = null; } } return askNow; };
const askKeep = (a) => { askNow = a; try { if (a) fs.writeFileSync(ASK_FILE(), JSON.stringify(a)); else fs.rmSync(ASK_FILE(), { force: true }); } catch {} };
// One thing at a time is asked of the person's one tab.
// A title opened moments ago, its recording not yet asked for: its tab is its film's, as while it is recorded. (A read of
// Netflix's pages beginning then took the tab from the film: lib/webvideo.js, 2026-12-14.)
const justOpened = (it) => !!it.native && Date.now() - (it.openedAt || 0) < 15000;
async function alone(it, fn) {
  while (it.reading) await it.reading.catch(() => {});
  it.reading = fn();
  try { return await it.reading; } finally { it.reading = null; }
}
// Netflix's own pages that ours has a tab for.
const PAGES = { home: '/browse', shows: '/browse/genre/83', movies: '/browse/genre/34399', new: '/latest', mine: '/browse/my-list' };
// What Netflix calls each page in the rows it sends with it ('' is Home). Rows that are another page's are not this page.
const CATS = { home: '', shows: 'genre-83', movies: 'genre-34399' };
/** Are these rows (HOME_JS) the rows of this tab's page? */
export const rowsFit = (tab, raw) => !!raw && (tab in CATS ? raw.cat === CATS[tab] : !!raw.cat);
const evalIn = async (it, expression, wait) => { try { return (await it.cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: !!wait })).result.value; } catch { return null; } };
/** One of this person's Netflix pages as rows: {profile, hero, heroes, rows, more}; {own: true} when Netflix's own page must be used (it is asking who is watching, or showing something else). */
export async function home(tab = 'home', fresh = false) {
  fresh = fresh || who.fresh(); // (pulled down to refresh)
  if (!PAGES[tab]) tab = 'home';
  if (!available()) throw fail(whyNot(), 404, 'NOT_READY'); // (said before it is timed: a server still starting is not a failed opening, and was recorded as one, 2026-12-06)
  const was = inst.get(uidNow());
  const opened = log.timer('netflix', 'open', { tab, start: !was || !was.up ? 'cold' : was.parked ? 'parked' : 'warm' }); // (cold: this person's browser has to start)
  let it;
  try { it = await start(instance(uidNow())); } catch (err) { opened.fail(err); throw err; }
  opened.step('browser and Netflix’s page'); opened.end();
  it.usedAt = Date.now();
  it.homes = it.homes || new Map();
  const kept = it.homes.get(tab), age = kept ? Date.now() - kept.at : Infinity;
  if (kept && !fresh && age < HOME_OLD) {
    if (age > HOME_FOR && !it.reading && !it.viewers.size && !it.filming) home(tab, true).catch(() => {}); // (getting on: read again behind, for next time)
    return answerOf(kept);
  }
  while (it.reading) await it.reading.catch(() => {}); // (one page at a time: there is the one tab)
  const again = it.homes.get(tab);
  if (again && Date.now() - again.at < (fresh ? 20e3 : HOME_FOR)) return answerOf(again);
  it.reading = (async () => {
    // Read without taking the screen or the sound from the person's Spotify: the page is only
    // loaded (not brought to the front) and put away again as soon as it has been read.
    if (it.viewers.size || it.filming || justOpened(it)) return { own: true };
    it.parked = false;
    // (A page that has to be read as drawn is drawn properly only in front: brought there unless another of the person's services is being seen or heard: lib/browser.js mayTake.)
    if ((tab === 'new' || tab === 'mine') && browser.mayTake(it.b, 'netflix')) await browser.use(it.b, 'netflix');
    await it.cdp.send('Page.navigate', { url: 'https://www.netflix.com' + PAGES[tab] }).catch(() => {});
    let data = null, raw = null, gated = false;
    for (let i = 0; i < 40 && !data; i++) {
      await sleep(i ? 400 : 100);
      const where = await pathNow(it);
      if (SIGNED_OUT.test(where)) { endedNow(it.uid); throw fail('Sign in to Netflix first.', 401, 'NF_SIGNED_OUT'); }
      if (!where.includes('netflix.com' + PAGES[tab])) continue;
      raw = await evalIn(it, HOME_JS);
      // Netflix asking "Who's watching?" (it does after its browser has been started again) sends Home's rows with every
      // page: Shows, Movies and the rest all read the same (2026-12-07). The profile it was last on is pressed, once, and
      // the page asked for again. A profile with a PIN is the person's to open, on Netflix's own page.
      if (raw && raw.gate) {
        if (gated || !/^[A-Z0-9]{10,40}$/.test(String(raw.me))) { raw = null; break; }
        gated = true;
        if (browser.mayTake(it.b, 'netflix')) await browser.use(it.b, 'netflix');
        await evalIn(it, `(() => { const b = document.querySelector('[data-uia="profile-selector+tile-${raw.me}"]'); if (b) b.click(); })()`);
        await sleep(3000);
        raw = null;
        if (await evalIn(it, `!!document.querySelector('[data-uia="profile-gate-pin+input"], #profile-gate-pin-input')`)) break;
        await it.cdp.send('Page.navigate', { url: 'https://www.netflix.com' + PAGES[tab] }).catch(() => {});
        continue;
      }
      if (!rowsFit(tab, raw)) raw = null; // (another page's rows: this one is read as drawn, below)
      data = homeOf(raw);
      if ((!data || !data.rows.length) && i >= 6) data = homeOf(await evalIn(it, DOM_JS)) || data; // (a page that doesn't carry its rows as data: read as drawn, once it has had 3 s to draw)
      if (data && !data.rows.length) data = null;
    }
    if (data) {
      note(it.uid, true); learnWho(it).catch(() => {});
      // The hero takes turns with a few more titles (the first of the first row that isn't Continue Watching), each with Netflix's own big picture and words for it.
      const first = (data.rows.find(r => !r.cw) || { items: [] }).items.filter(t => !data.hero || t.id !== data.hero.id).slice(0, 4);
      const more = (await Promise.all(first.map(t => evalIn(it, TITLE_JS(t.id), true).then(titlePageOf)))).map((p, i) => p && p.art ? { ...first[i], art: p.art, logo: '', text: p.text, rating: p.rating || first[i].rating, notes: [] } : null).filter(Boolean);
data.heroes = [...(data.hero ? [data.hero] : []), ...more];
      // More rows than the eight the page came with are asked for as our page is scrolled (more()). The question is learnt
      // from the page the first time (it has to be in front and scrolled for that, so not while another of the person's
      // services is being seen or heard); Netflix's place in the page (`page`, `cursor`) is kept here, never given to our page.
      let ask = null;
      if (raw && raw.page && raw.cursor && raw.more) {
        ask = askKept();
        if (!ask && browser.mayTake(it.b, 'netflix')) { await browser.use(it.b, 'netflix'); ask = askOf(await evalIn(it, LEARN_JS, true)); if (ask) askKeep(ask); }
      }
      data.rows = data.rows.slice(0, MAX_ROWS);
      it.homes.set(tab, { at: Date.now(), data, page: ask ? raw.page : '', cursor: ask ? raw.cursor : '', next: !!ask, parts: [], seen: new Set(data.rows.map(x => x.title)), count: data.rows.length, missed: 0 });
    }
    if (!it.viewers.size && !it.filming) park(it, true);
    return data || { own: true };
  })();
  let data;
  try { data = await it.reading; } finally { it.reading = null; }
  const p = it.homes && it.homes.get(tab);
  if (!p || p.data !== data) return data;
  if (p.next && !fresh) setTimeout(() => more(tab, 2).catch(() => {}), 50); // (Netflix's next part read ahead, behind: it is there when the page is scrolled to it)
  return answerOf(p);
}
// A kept page as our page is given it: its first rows, and whether there is more to ask for (more()).
const answerOf = (p) => ({ ...p.data, more: further(p, 1) });

/** The next part of one of this person's Netflix pages, as it is scrolled: {page, rows, more}, `page` the part given (2 for
 *  the first after the page's own rows), `rows` the new ones (none repeated). Parts read are kept with the page, so one
 *  asked again is answered from there. With a film opening, open or being recorded, or Netflix's own page being looked
 *  at, nothing is read: {rows: [], more: true, wait: true}, to be asked again later. */
export async function more(tab = 'home', n = 2) {
  if (!PAGES[tab]) tab = 'home';
  n = Math.max(2, Math.min(MAX_PARTS, Math.floor(Number(n)) || 2));
  const it = inst.get(uidNow());
  const out = (p, i) => ({ page: i, rows: p.parts[i - 2] || [], more: further(p, i) });
  const page = it && it.homes && it.homes.get(tab);
  if (!page) return { page: n, rows: [], more: false }; // (nothing kept: the page is read afresh when it is next opened)
  it.usedAt = Date.now();
  if (n - 2 < page.parts.length) { ahead(it, tab, page, n); return out(page, n); } // (read already)
  const r = await alone(it, async () => {
    const p = it.homes && it.homes.get(tab);
    if (!p) return { page: n, rows: [], more: false };
    const i = p.parts.length + 2; // (the next part to read, whichever was asked: parts come in order)
    if (n < i) return out(p, n);
    if (!further(p, i - 1)) return { ...out(p, i), more: false };
    if (!(await readPart(it, p))) return { page: i, rows: [], more: true, wait: true };
    return out(p, i);
  });
  if (!r.wait) ahead(it, tab, page, r.page);
  return r;
}
// The part after the one just given is read ahead, behind, when Netflix has one and it isn't read yet.
function ahead(it, tab, p, i) {
  if (p.parts.length + 1 === i && further(p, i) && it.homes && it.homes.get(tab) === p) setTimeout(() => more(tab, i + 1).catch(() => {}), 50);
}
// Read the next part of a kept page (inside alone()): true once it is kept with the page (or the page is found to end
// here), false when it couldn't be asked just now.
async function readPart(it, p) {
  if (!it.cdp || it.viewers.size || it.filming || it.native) return false;
  const where = await pathNow(it);
  if (ON_WATCH.test(where)) return false;
  if (!where.includes('netflix.com')) { it.parked = true; await it.cdp.send('Page.navigate', { url: PARKED }).catch(() => {}); await sleep(800); } // (asked of Netflix from one of its own pages)
  const ask = askKept();
  if (!ask) { p.next = false; return true; } // (the question was dropped since: learnt again with the page's next read)
  const r = await evalIn(it, MORE_JS(ask, p.page, p.cursor), true);
  if (r && r.stale) { askKeep(null); p.next = false; return true; } // (Netflix has changed its site: learnt again next time)
  if (!r || !Array.isArray(r.rows)) { if (++p.missed >= 3) p.next = false; return false; } // (three failures and the page ends where it is)
  const rows = newRows(r.rows, p.seen, MAX_ROWS - p.count);
  p.parts.push(rows); p.count += rows.length; p.missed = 0;
  p.next = !!(r.more && r.cursor); p.cursor = String(r.cursor || '');
  return true;
}
/** Titles Netflix finds for these words: {items}. */
export async function search(q) {
  q = String(q || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  if (!q) return { items: [] };
  const it = await start(instance(uidNow()));
  it.usedAt = Date.now();
  const seq = it.searching = (it.searching || 0) + 1;
  return alone(it, async () => {
    if (seq !== it.searching) return { items: [], old: true }; // (typed on since: only the newest is looked for)
    if (it.viewers.size || it.filming || justOpened(it)) throw fail('Close what is playing to search Netflix.', 409);
    it.parked = false;
    if (browser.mayTake(it.b, 'netflix')) await browser.use(it.b, 'netflix'); // (read as drawn, so in front when it can be)
    await it.cdp.send('Page.navigate', { url: 'https://www.netflix.com/search?q=' + encodeURIComponent(q) }).catch(() => {});
    let data = null;
    for (let i = 0; i < 30 && !data; i++) {
      await sleep(400);
      const where = await pathNow(it);
      if (SIGNED_OUT.test(where)) { endedNow(it.uid); throw fail('Sign in to Netflix first.', 401, 'NF_SIGNED_OUT'); }
      if (i >= 2 && where.includes('netflix.com/search')) data = homeOf(await evalIn(it, DOM_JS)); // (read as drawn: Netflix's search doesn't carry its titles as data)
    }
    if (!it.viewers.size && !it.filming) park(it, true);
    return { items: data ? data.rows.flatMap(r => r.items).slice(0, 60) : [] };
  });
}
// Where Netflix's page is while a profile is being changed: who is current (as the page was
// loaded), whether it is asking for a profile's PIN (one box, #profile-gate-pin-input), and
// whether it is showing its "Who's watching?" tiles (a button for each profile, named by it).
const GATE_JS = (id) => `(() => { const g = (((window.netflix || {}).reactContext || {}).models || {}).graphql, d = g && g.data, me = d && d.ROOT_QUERY && d.ROOT_QUERY.currentProfile, p = me && me.__ref ? d[me.__ref] : me;
  return { cur: String((p && p.guid) || ''), pin: !!document.querySelector('[data-uia="profile-gate-pin+input"], #profile-gate-pin-input'), len: ((document.querySelector('[data-uia="profile-gate-pin+input"], #profile-gate-pin-input') || {}).value || '').length, bad: !!document.querySelector('[data-uia*="profile-gate-pin"][data-uia*="error"], [data-uia="profile-gate-pin"] [aria-invalid="true"], [data-uia="profile-gate-pin"] [role="alert"]'), tile: !!document.querySelector('[data-uia="profile-selector+tile-${id}"]'), gate: !!document.querySelector('[data-uia="profile-gate-screen"], [data-uia="profile-selector"]') }; })()`;
// Wrong PINs, counted for each person, service and profile (`key`): after PIN_TRIES no more are taken for PIN_WAIT, and the
// service's own page is offered instead (its own limits are its own). A right one, or the wait, starts the count again.
// (lib/webvideo.js counts its services' the same way.) Never the digits: only how many were wrong.
export const PIN_TRIES = 5, PIN_WAIT = 5 * 60e3;
/** {shut(key): none taken now; wrong(key): one more wrong, true when it was the last taken; right(key)}. */
export function pinTries(now = () => Date.now()) {
  const seen = new Map(); // key -> {n, until}
  const of = (k) => { const e = seen.get(k); if (e && e.until && now() >= e.until) { seen.delete(k); return null; } return e || null; };
  return {
    shut: (k) => !!(of(k) || {}).until,
    wrong: (k) => {
      const e = of(k) || { n: 0, until: 0 };
      if (++e.n >= PIN_TRIES) e.until = now() + PIN_WAIT;
      seen.delete(k); seen.set(k, e);
      if (seen.size > 1000) seen.delete(seen.keys().next().value);
      return !!e.until;
    },
    right: (k) => { seen.delete(k); },
  };
}
const pinCount = pinTries();
const tooManyPins = () => fail('Too many wrong PINs. Choose on Netflix’s own page.', 429, 'NF_PIN_WAIT');
/** Watch as another of the account's profiles (Netflix's own name for it, from home()'s `profiles`). `pin`: the four digits of a profile that has a lock on it (passed to Netflix's page, kept nowhere). */
export async function profile(id, pin) {
  if (!/^[A-Z0-9]{10,40}$/.test(String(id))) throw fail('That isn’t one of the profiles.', 400);
  if (pin != null && pin !== '' && !/^[0-9]{4}$/.test(String(pin))) throw fail('A PIN is four digits.', 400, 'NF_PIN');
  const it = await start(instance(uidNow()));
  it.usedAt = Date.now();
  const key = `${it.uid}|${id}`;
  if (pin && pinCount.shut(key)) throw tooManyPins();
  return alone(it, async () => {
    if (it.viewers.size || it.filming || justOpened(it)) throw fail('Close what is playing to change profile.', 409);
    it.parked = false; it.homes = null; it.titles = null;
    if (browser.mayTake(it.b, 'netflix')) await browser.use(it.b, 'netflix'); // (its "Who's watching?" page is drawn and pressed: in front when it can be)
    await it.cdp.send('Page.navigate', { url: 'https://www.netflix.com/SwitchProfile?tkn=' + id }).catch(() => {});
    let pressed = false, typedAt = 0, clear = 0, done = false, needsPin = false;
    let wrong = false, away = false; // (away: the page has left the one it was on, as the switch began)
    for (let i = 0; i < 72 && !done && !wrong; i++) {
      await sleep(250);
      const at = await pathNow(it), kids = ON_KIDS.test(at);
      if (!ON_BROWSE.test(at) && !kids) { away = true; continue; }
      const g = (await evalIn(it, GATE_JS(id))) || {};
      if (g.pin) {
        if (!pin) { needsPin = true; break; }
        if (!typedAt) { // (typed into Netflix's own box, as a keyboard would: it goes on by itself at the fourth digit)
          await evalIn(it, "(() => { const e = document.querySelector('[data-uia=\"profile-gate-pin+input\"], #profile-gate-pin-input'); if (e) e.focus(); })()");
          for (const ch of String(pin)) { await it.cdp.send('Input.insertText', { text: ch }).catch(() => {}); await sleep(80); }
          typedAt = Date.now();
        } else {
          // Not the PIN: Netflix says so on its page, or empties its box to be tried again; failing either, it is still asking 3 s on.
          const since = Date.now() - typedAt;
          if (g.bad || since > 3000) wrong = true; // (an emptied box alone isn't taken for "wrong": it isn't known that Netflix leaves a right PIN showing)
          // What Netflix's PIN step looks like once it has had the digits (never the digits): kept for status(), to learn its way of saying "wrong".
          it.gateSeen = { ms: since, len: g.len, bad: !!g.bad, marks: await evalIn(it, "[...new Set([...document.querySelectorAll('[data-uia*=\"profile-gate-pin\"], [data-uia=\"profile-gate-pin\"] [role], [data-uia=\"profile-gate-pin\"] [aria-invalid]')].map(e => (e.getAttribute('data-uia') || e.tagName) + (e.getAttribute('aria-invalid') ? '!invalid=' + e.getAttribute('aria-invalid') : '') + (e.getAttribute('role') ? '!role=' + e.getAttribute('role') : '')))].slice(0, 20)") };
        }
        continue;
      }
      if (g.tile && !pressed && g.cur !== String(id)) { pressed = true; await evalIn(it, `(() => { const b = document.querySelector('[data-uia="profile-selector+tile-${id}"]'); if (b) b.click(); })()`); continue; }
      if (!g.gate && (g.cur === String(id) || (kids && away && !g.cur))) done = true; // (a Kids home may not say which profile it is: landed there from the switch, it is the one asked for)
      else if (!g.gate && (typedAt || pressed) && ++clear >= 3) { // (its page has moved on without loading afresh: looked at again from a fresh load)
        await it.cdp.send('Page.navigate', { url: START }).catch(() => {});
        clear = 0; pressed = true; typedAt = typedAt || 1;
      }
    }
    if (!it.viewers.size && !it.filming) park(it, true);
    if (needsPin) throw fail('That profile has a PIN.', 403, 'NF_PIN_ASKED');
    if (!done && (wrong || typedAt > 1)) { if (pinCount.wrong(key)) throw tooManyPins(); throw fail('That PIN isn’t right.', 403, 'NF_PIN'); }
    if (!done) throw fail('Netflix didn’t change the profile. Netflix.com can.', 502, 'NF_PROFILE');
    if (pin) pinCount.right(key);
    return { ok: true };
  });
}
/** At start: the front page of each person signed in to Netflix (the first few) is read, so their Netflix opens at once. Waits for Chrome, which is put in a little after the container starts. */
export function warm(pick = (uids) => uids.slice(0, 3)) {
  if (!enabled()) return;
  let tries = 0;
  const go = async () => {
    if (!browser.available()) { if (++tries < 30) setTimeout(go, 10000).unref(); return; }
    let uids = [];
    try { uids = fs.readdirSync(path.join(settings.configDir, 'browser')).filter(u => fs.existsSync(path.join(settings.configDir, 'browser', u, 'netflix'))); } catch {}
    uids = pick(uids);
    for (const uid of uids) { try { await who.run({ role: uid === 'owner' ? 'owner' : 'friend', uid, profile: null, key: uid }, () => home('home')); } catch {} }
  };
  setTimeout(go, 4000).unref();
}
/** One title, for its own page: {id, title, kind, text, rating, art, current, at, len, seasons}. */
export async function title(id) {
  if (!/^[0-9]{1,12}$/.test(String(id))) throw fail('That isn’t a Netflix title.', 400);
  const it = await start(instance(uidNow()));
  it.usedAt = Date.now();
  const titles = it.titles = it.titles || new Map();
  const kept = titles.get(String(id));
  if (kept && !who.fresh() && Date.now() - kept.at < HOME_FOR) return kept.data;
  while (it.reading) await it.reading.catch(() => {});
  if (!(await pathNow(it)).includes('netflix.com')) { it.parked = true; await it.cdp.send('Page.navigate', { url: PARKED }).catch(() => {}); await sleep(800); } // (asked of Netflix from one of its own pages)
  const data = titlePageOf(await evalIn(it, TITLE_JS(id), true));
  if (!data) throw fail('Netflix didn’t say what that is. Try again.', 502);
  // (Kept only if nothing emptied the list meanwhile: a profile changed, or a title opened, while Netflix was asked.)
  if (it.titles === titles) { if (titles.size > 60) titles.clear(); titles.set(String(id), { at: Date.now(), data }); }
  return data;
}
/** Start a title (Netflix's own number for it): its page is opened, ready to be recorded for the vehicle's player. */
/** The picture of the title last opened, if its row had one. */
export const openedArt = () => { const it = inst.get(uidNow()); return (it && it.opened && it.opened.art) || ''; };
export async function open(id) {
  if (!/^[0-9]{1,12}$/.test(String(id))) throw fail('That isn’t a Netflix title.', 400);
  const it = await start(instance(uidNow()));
  it.usedAt = Date.now();
  if (it.reading) await it.reading.catch(() => {});
  if (it.b) await browser.use(it.b, 'netflix'); // (its tab in front of its own Chrome: the person's other services play on in theirs)
  // The title's picture, from the rows it was picked from (Netflix's player page has none): for the phones' now playing.
  let art = '';
  for (const { data, parts } of (it.homes ? it.homes.values() : [])) for (const r of [...((data && data.rows) || []), ...(parts || []).flat()]) for (const t of r.items || []) if (!art && t && String(t.id) === String(id) && t.art) art = t.art;
  it.opened = { id: String(id), art };
  it.recFor = ''; it.air = null; it.ending = null; // (a title of ours: its first recording goes where it is asked, streamFilm)
  it.parked = false; it.native = true; it.openedAt = Date.now(); it.homes = null; it.titles = null; // (what is being watched changes Continue Watching: the rows are read afresh next time)
  await it.cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
  await it.cdp.send('Page.navigate', { url: 'https://www.netflix.com/watch/' + id }).catch(() => {});
  for (let i = 0; i < 30; i++) { if (ON_WATCH.test(await pathNow(it))) { it.openedAt = Date.now(); return { ok: true }; } await sleep(300); }
  it.native = false; it.openedAt = 0; // (it never opened: its tab isn't a film's, and reads of it aren't held off for one, justOpened)
  throw fail('Netflix didn’t open that. Try again.', 502);
}

/** Stop watching: the film is paused and its page left for where it was opened from. */
export async function leave() {
  const it = inst.get(uidNow());
  if (!it || !it.cdp) return;
  await playPause(false);
  if (it.native) { it.native = false; park(it, true); return; } // (started from TesFlix's own page: nothing of Netflix's to go back to)
  await it.cdp.send('Runtime.evaluate', { expression: "if (/^\\/watch\\//.test(location.pathname)) { if (history.length > 1) history.back(); else location.href = '/browse'; }" }).catch(() => {});
  await sleep(1500); // (still on the film's page: Netflix's own way back didn't take, so its front page it is)
  await it.cdp.send('Runtime.evaluate', { expression: "if (/^\\/watch\\//.test(location.pathname)) location.href = '/browse';" }).catch(() => {});
}

// Show nothing but the film and its subtitles, edge to edge; everything else is hidden and
// whatever would hold the picture in a box is switched off. Like Spotify's STAGE_ON, with
// Netflix's subtitle overlay (.player-timedtext) kept over the picture. OFF puts the page back.
// (Nothing hidden is let fade out: a transition on visibility outlasts !important, and Hulu's site under its player stayed in view, 2026-12-07.)
const STAGE_ON = `(async () => {
  let v = null;
  for (let i = 0; i < 40 && !v; i++) { v = [...document.querySelectorAll('video')].find(x => x.videoWidth); if (!v) await new Promise(r => setTimeout(r, 250)); }
  if (!v) return false;
  document.querySelectorAll('.tc-v, .tc-up, .tc-sub').forEach(e => e.classList.remove('tc-v', 'tc-up', 'tc-sub'));
  const old = document.getElementById('tc-stage'); if (old) old.remove();
  const s = document.createElement('style'); s.id = 'tc-stage';
  s.textContent = 'html.tc-on, html.tc-on body { background: #000 !important; overflow: hidden !important; cursor: none !important; }'
    + ' html.tc-on, html.tc-on * { scrollbar-width: none !important; } html.tc-on ::-webkit-scrollbar { display: none !important; }'
    + ' html.tc-on body * { visibility: hidden !important; transition: none !important; }'
    + ' html.tc-on .tc-up { visibility: visible !important; transform: none !important; translate: none !important; rotate: none !important; scale: none !important; animation: none !important; transition: none !important; container-type: normal !important; filter: none !important; backdrop-filter: none !important; perspective: none !important; contain: none !important; clip-path: none !important; overflow: visible !important; opacity: 1 !important; will-change: auto !important; z-index: auto !important; background: #000 !important; mask: none !important; }'
    + ' html.tc-on video.tc-v { visibility: visible !important; position: fixed !important; left: 0 !important; top: 0 !important; width: 100vw !important; height: 100vh !important; max-width: none !important; max-height: none !important; margin: 0 !important; object-fit: contain !important; background: #000 !important; z-index: 2147483646 !important; transform: none !important; border-radius: 0 !important; }'
    + ' html.tc-on .tc-sub, html.tc-on .tc-sub * { visibility: visible !important; }'
    + ' html.tc-on .tc-sub { position: fixed !important; left: 0 !important; right: 0 !important; bottom: 0 !important; top: auto !important; z-index: 2147483647 !important; transform: none !important; pointer-events: none !important; }'
    + ' video::-webkit-media-controls { display: none !important; }';
  document.head.appendChild(s);
  v.classList.add('tc-v');
  for (let e = v.parentElement; e && e !== document.documentElement; e = e.parentElement) e.classList.add('tc-up');
  const sub = document.querySelector('.player-timedtext, [data-uia="player-timedtext"], .watch-video--player-view .player-timedtext-text-container');
  if (sub) sub.classList.add('tc-sub');
  document.documentElement.classList.add('tc-on');
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  const b = v.getBoundingClientRect();
  return b.width >= innerWidth - 2 && b.height >= innerHeight - 2 && b.left <= 1 && b.top <= 1;
})()`;
const STAGE_OFF = `document.documentElement.classList.remove('tc-on'); document.querySelectorAll('.tc-v, .tc-up, .tc-sub').forEach(e => e.classList.remove('tc-v', 'tc-up', 'tc-sub')); { const s = document.getElementById('tc-stage'); if (s) s.remove(); }`;

// What a recording does first, for the vehicle's player (streamFilm) or a multi-view's tile (hold), in one place: the film
// found playing, moved to `want`, the recording before it ended, the page given over to the picture edge to edge, and
// played. `rec` is the recording's: {tile (a multi-view's), cut() (the film taken from it: another recording, the tab put
// away or let go), bind(end) (what else ends it), ended() (what goes with it)}. Answers {at, end, over()} (end: the page put
// back, nothing recorded), or null when it was ended meanwhile. While a tile has the tab (`it.tile`, said at once) a
// recording for a screen is refused: it would take the tab from the tile.
const QUIET_TIMER = { step() {}, end() {}, fail() {} };
const inTile = () => fail('Netflix is playing in the multi-view.', 409, 'IN_TILE');
async function prepare(it, rec, want, timer = QUIET_TIMER) {
  if (!rec.tile && it.tile) throw inTile();
  if (rec.tile) it.tile = true;
  try {
    if (it.b) await browser.use(it.b, 'netflix'); // (the screen that is recorded shows Netflix's tab)
    const now = await playingSoon();
    timer.step('film playing in the page');
    if (!now.has) throw rec.tile ? fail('Netflix didn’t start this. Try again.', 502, 'NF_IDLE') : fail('Nothing is playing on Netflix. Start a film, then watch it here.', 409, 'NF_IDLE');
    // (Netflix gone on to another film by itself since the last recording, its next episode: the place asked for is the one
    // before's, and is not gone to. As lib/webvideo.js streamFilm, where Crunchyroll's next episode jumped to its end so.)
    const film = (it.info && it.info.id) || '', movedOn = !!it.recFor && !!film && film !== it.recFor;
    // (Live, and paused since: on from where it is now, as any live channel here. Not for one begun well behind, from its start.)
    if (now.live) { if (!it.recFor || movedOn) it.late = now.behind > 30; else if (!it.late && now.behind > 15) await seek(now.t + now.behind - 1).catch(() => {}); }
    if (film) it.recFor = film;
    if (now.dur > 0 && want >= 0 && Math.abs(want - now.t) > 4 && want < now.dur - 1 && !movedOn) await seek(want).catch(() => {});
    if (!rec.tile && it.tile) throw inTile();
    if (it.endFilm) it.endFilm(); // (one recording at a time)
    let over = false, unwatch = () => {};
    const end = () => {
      if (over) return;
      over = true; unwatch();
      if (it.endFilm === cut) it.endFilm = null;
      if (rec.tile) it.tile = false;
      if (rec.ended) rec.ended();
      if (it.tile) return; // (a tile has the page now: its staging is the tile's)
      if (it.cdp) it.cdp.send('Runtime.evaluate', { expression: STAGE_OFF }).catch(() => {});
      it.playedAt = it.usedAt = Date.now();
      it.filming = false;
    };
    const cut = (why) => { end(); rec.cut(why); };
    rec.bind(end);
    it.filming = true;
    await it.cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => {}); // (the film fills the pretend screen itself, whatever shape the page was browsed at)
    const full = await it.cdp.send('Runtime.evaluate', { awaitPromise: true, returnByValue: true, expression: STAGE_ON }).then(r => !!(r.result || {}).value, () => false);
    if (over) return null;
    if (!full) { end(); throw fail('Netflix’s picture couldn’t be shown. Try again.', 502, 'NF_STAGE'); }
    it.filming = true;
    it.endFilm = cut;
    if (!rec.tile) unwatch = endWatch(it, playing, cut);
    await playPause(true);
    await sleep(150);
    if (over) return null;
    return { at: await playing(), end, over: () => over };
  } catch (err) {
    // (A tile that didn't take it: and a recording that ended as it began, which left the page to the tile, put back too.)
    if (rec.tile) { it.tile = false; if (!it.endFilm) { if (it.cdp) it.cdp.send('Runtime.evaluate', { expression: STAGE_OFF }).catch(() => {}); it.filming = false; } }
    throw err;
  }
}

/** A multi-view's tile takes the film open in the tab (lib/multiview/services.js): readied as a recording is (prepare), from
 *  second `at` when it is a number, and kept so, paused or playing, until release(). `lost()`: the film was taken from it.
 *  Answers what the tile records and steers it by. */
export async function hold({ at: want, lost = () => {} } = {}) {
  const it = inst.get(uidNow());
  if (!it || !it.cdp) throw fail('Open Netflix and start something first.', 409, 'NF_IDLE');
  const film = await prepare(it, { tile: true, cut: (why) => lost(why), bind: () => {} }, Number(want));
  if (!film) throw fail('Netflix stopped.', 409, 'NF_IDLE');
  const a = film.at;
  return { display: it.display, sink: it.sink, size: { ...VIDEO }, at: { t: a.live ? 0 : Number(a.t) || 0, dur: Number(a.dur) || 0 }, live: !(a.dur > 0), title: a.title && a.title !== 'Netflix' ? a.title : '',
    where: async () => { const w = await playing(); return w.live ? { ...w, t: 0 } : w; }, play: (on) => playPause(on), seek: (t) => seek(t),
    release: async () => film.end() };
}

/** Record the film to the vehicle's player (fragmented MP4, picture and sound). Live: Netflix keeps the clock. */
export async function streamFilm(req, res) {
  const key = uidNow(), it = inst.get(key);
  if (!it || !it.cdp) throw fail('Open Netflix and start something first.', 409, 'NF_IDLE');
  const firstPicture = log.timer('netflix', 'film first picture');
  const want = Number(req.query.t), q = Number(req.query.q), h = Math.min(VIDEO.h, HEIGHTS.includes(q) ? q : VIDEO.h);
  let enc = null;
  const film = await prepare(it, {
    cut: () => { if (!res.headersSent && !res.destroyed) res.status(409).json({ error: 'Paused' }); else if (!res.destroyed) res.end(); },
    bind: (end) => res.on('close', end),
    ended: () => { if (enc) { const e = enc; try { e.kill('SIGTERM'); } catch {} setTimeout(() => { try { e.kill('SIGKILL'); } catch {} }, 3000).unref(); } },
  }, want, firstPicture);
  if (!film) return;
  const { at, end } = film, over = film.over;
  // As Spotify's video is recorded (lib/spotify.js): picture and sound counted from one shared
  // moment, so they stay together, and numbered from the film's own second, so the player's
  // clock is the film's. The server's graphics card encodes it when there is one; if that
  // doesn't start, the processor does (and is used from then on).
  const record = (encoder) => {
    const wall0 = (Date.now() / 1000).toFixed(3), v = filmArgs(encoder, h, wall0, kbpsFor(h, settings));
    let said = '', sent = false;
    it.rec = null;
    enc = spawn(settings.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-copyts', '-progress', 'pipe:2', '-stats_period', '2', ...v.pre,
      '-thread_queue_size', '512', '-f', 'x11grab', '-framerate', String(v.fps), '-video_size', `${VIDEO.w}x${VIDEO.h}`, '-draw_mouse', '0', '-i', it.display,
      '-thread_queue_size', '512', '-f', 'pulse', '-i', `${it.sink}.monitor`,
      ...v.enc, '-af', `asetpts=(T-${wall0})/TB`,
      '-c:a', 'aac', '-b:a', '256k', '-ac', '2', '-ar', '48000',
      '-output_ts_offset', (at.dur > 0 ? at.t : 0).toFixed(3), '-avoid_negative_ts', 'disabled',
      '-f', 'mp4', '-movflags', '+empty_moov+default_base_moof+frag_discont', '-frag_duration', '200000', 'pipe:1'],
    { stdio: ['ignore', 'pipe', 'pipe'], env: { ...soundEnv(), DISPLAY: it.display } });
    const me = enc;
    // ffmpeg says every 2 s how the recording goes (pictures a second, how many it dropped or
    // had to repeat): kept for the playback details. Anything else it says is an error.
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
      res.status(200).set({ 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no',
        'X-Video': `netflix:${encoder}`, 'X-Live': at.dur > 0 ? '0' : '1', 'X-Duration': String(at.dur || 0), 'X-Start': String(at.live ? 0 : at.t || 0), 'X-Height': String(h), 'X-Realtime': '1' });
      res.write(chunk);
      tap(req, res, chunk, me.stdout); // (a rear screen following this vehicle's front: lib/mirror.js)
      me.stdout.pipe(res);
    });
    me.on('close', (code) => {
      if (over()) return;
      const next = encoder === 'h264_vaapi' ? 'h264_vaapi:qp' : 'libx264';
      if (!sent && encoder !== 'libx264') { // (the graphics card wouldn't, asked this way: the plainer way, then the processor, now and from here on)
        console.warn(`Netflix film: ${encoder} didn’t start (${said.trim().split('\n').pop().slice(0, 160)}); trying ${next}.`);
        first = next; firstAt = Date.now();
        return record(next);
      }
      if (code && said) console.warn(`Netflix film: ${said.trim().split('\n').pop().slice(0, 200)}`);
      end();
      if (!res.headersSent && !res.destroyed) res.status(502).json({ error: 'Netflix’s picture didn’t come. Try again.', ref: log.fail({ svc: 'netflix', op: 'film', error: `the recording ended with no picture sent (${encoder})`, detail: said.trim().split('\n').pop() }) }); else if (!res.destroyed) res.end();
    });
  };
  if (first && Date.now() - firstAt > 30 * 60e3) first = ''; // (given up for half an hour, not for good: it may have failed for a reason that has passed)
  record(first || (['h264_vaapi', 'h264_nvenc'].includes(settings.encoder) ? settings.encoder : 'libx264'));
}
let first = '', firstAt = 0; // (the way of recording that worked, once one has had to be given up, and when)

/** What is run inside Netflix's page, for the tests to check each is sound JavaScript. */
export const SCRIPTS = { INFO, WHO_JS, WATCH: WATCH_JS, NF_PLAYER, BOXES, READ_FORM, STAGE_ON, STAGE_OFF, CC_READ, CC_SET: CC_SET('subs', 'x'), CC_AUDIO: CC_SET('audio', 'x') };
export const running = () => ({ people: inst.size });

/** A friend who is switched off or declined: their Netflix stops (lib/browser.js then removes their profile). */
export function forget(uid) {
  const it = inst.get(String(uid));
  if (it) stop(it);
  // (profiles kept the old way, one folder a person)
  try { const d = path.join(settings.configDir, 'netflix'), s = String(uid).replace(/[^a-zA-Z0-9_-]/g, '_'); for (const n of fs.readdirSync(d)) if (n === s || n.startsWith(`${s}_`)) fs.rmSync(path.join(d, n), { recursive: true, force: true }); } catch {}
}
