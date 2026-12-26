// Apple TV (listed by default, off with APPLETV=0; Linux servers only).
//
// Each person signs in to their own Apple Account on Apple's own sign-in dialog, shown live from a tab of
// their hidden Chrome on the server (lib/browser.js), as Netflix's "Sign in on this screen" is
// (lib/netflix.js view()): taps and typing go straight to that tab and are kept nowhere here. What Apple TV
// offers them is read from the page's own service (lib/appletv-home.js) for TesFlix's own pages; a title is
// played in tv.apple.com's own web player and what that tab shows is recorded to the vehicle's player (the
// same recording as Netflix's, lib/netflix.js filmArgs).
//
// TesFlix never stores what plays and never touches Apple's copy protection: the video is decoded by
// Chrome's own protected player, as in any browser, and the picture is taken off the pretend screen
// after Chrome has drawn it, like any screen recording.
//
// Where it reads tv.apple.com's page (signed in or not, the play control, the first title) some
// selectors are best guesses from the site's public markup, marked "(best guess)" below.
import { kbpsFor } from './ffmpeg-args.js';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import * as config from './config.js';
import * as who from './who.js';
import { stage } from './stage.js';
import * as browser from './browser.js';
import * as log from './log.js';
import * as notices from './notices.js';
import * as signins from './signins.js';
import { tap } from './mirror.js';
import { soundEnv } from './browser.js';
import { SCRIPTS as NF, NOTE_JS, filmArgs, inputOf, boxesOf, fitOf, formOf, labelOf } from './netflix.js';
import { endWatch, NO_TIPS, seeker } from './seek.js';
import { subtitler } from './subtitles.js';
import { CANVAS_JS, ROOM_JS, SEARCH_JS, SHELF_JS, UPNEXT_JS, canvasJs, homeOf, joinHome, roomIdOf, roomOf, shelfIdOf, shelfOf, tokenOf, upNextOf, whyOf, ASKED_JS, paramsOf, withAsk } from './appletv-home.js';
import * as pace from './pace.js';

const { settings } = config;
const { SCREEN, PIXELS } = browser;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const fail = (message, status = 502, code) => Object.assign(new Error(message), { status, code });
const TV = 'https://tv.apple.com';
const START = `${TV}/`;
const PARKED = `${TV}/robots.txt`; // where the tab waits: a page of Apple's own that plays nothing
// (best guess) Apple TV+'s own channel page, where every title is one the subscription includes. first() falls back to the front page.
const PLUS = `${TV}/channel/tvs.sbd.4000`;
const IDLE = browser.IDLE; // the tab is let go this long after anyone last used it (an hour: lib/browser.js)
const HEIGHTS = [1080, 720, 480, 360];

/** Is Apple TV on on this server? (Linux only; not APPLETV=0.) */
export const on = () => process.platform === 'linux' && stage('APPLETV', 'listed') !== 'off'; // (listed unless switched off: lib/stage.js. Each person's own, friends too)
/** Offered to everyone here? Listed by default (lib/stage.js); APPLETV=0 is the one way to take it away. */
export const listed = () => on() && stage('APPLETV', 'listed') === 'listed';
/** What Apple TV plays at here: Apple's web player gives this browser about 864×432, standard definition (seen
 *  2026-12-07). A short word the pages and the item's details show. */
export const quality = () => 'SD';
/** The tallest picture recorded from it (that SD picture is never made bigger than this): the player offers nothing above it. */
export const TOP = 480;
/** Can it run just now? (Chrome arrives a little after the container's first start.) */
export const available = () => on() && browser.available();
/** Why it isn't available, in words for the person. */
export function whyNot() {
  if (!on()) return 'Apple TV isn’t turned on on this server.';
  if (browser.chromeComing() || browser.settling()) return 'TesFlix was just updated or restarted, and Apple TV is still getting ready. It takes a minute or two.';
  return 'Apple TV can’t play in this build of TesFlix.';
}

// ---- Keeping the tab to Apple's own pages ---------------------------------------------------------
// A person steers this tab themselves (taps and typing on the live picture), so, as Netflix's is, the
// page itself may only ever be one of Apple's own over https, and nothing inside it may be a page from
// the server's own network. A link that leads elsewhere simply does nothing.
const APPLE = /(^|\.)apple\.com$/i;
/** May the Apple TV tab load this page? `top`: as the page itself (not a frame inside it). */
export function mayOpen(url, top) {
  let u; try { u = new URL(String(url)); } catch { return false; }
  if (u.protocol === 'about:') return true;
  const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (top) return u.protocol === 'https:' && APPLE.test(h);
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return u.protocol === 'data:' || u.protocol === 'blob:';
  const local = h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.lan') || h.endsWith('.internal') || !h.includes('.') || h.includes(':')
    || /^(127|10|0)\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h);
  return !local;
}

// ---- Titles -------------------------------------------------------------------------------------
// A title's page on tv.apple.com: /us/show/<name>/umc.cmc.…, /us/movie/<name>/umc.cmc.…, /us/episode/… (the
// country and the name are optional). Its umc.… id is Apple's own for the title.
const TITLE_PATH = /^\/?((?:[a-z]{2}\/)?(?:show|movie|episode)\/(?:[A-Za-z0-9%._~-]{1,160}\/)?(umc\.[A-Za-z0-9.]{4,80}))\/?$/;
/** The full tv.apple.com address of a title, from its address or its path; '' for anything else. */
export function titleUrl(id) {
  const s = String(id || '').trim();
  if (!s || s.length > 400) return '';
  let p = s;
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) {
    let u; try { u = new URL(s); } catch { return ''; }
    if (!mayOpen(u.href, true) || u.hostname.toLowerCase() !== 'tv.apple.com') return '';
    p = u.pathname;
  }
  const m = TITLE_PATH.exec(p);
  return m ? `${TV}/${m[1]}` : '';
}
/** Apple's own id for the title at this address (umc.cmc.…); '' when there is none. */
export const umcOf = (url) => { const m = TITLE_PATH.exec((() => { try { return new URL(String(url)).pathname; } catch { return String(url || ''); } })()); return m ? m[2] : ''; };

// ---- Run inside tv.apple.com's page ---------------------------------------------------------------
// Parts of tv.apple.com are drawn inside custom elements with a shadow root of their own, where a plain
// querySelectorAll doesn't reach: `deep` looks through those as well.
const DEEP = String.raw`const deep = (sel, max = 400) => { const out = []; const walk = (root, d) => { if (d > 8 || out.length >= max) return; for (const e of root.querySelectorAll('*')) { if (out.length >= max) return; if (e.matches(sel)) out.push(e); if (e.shadowRoot) walk(e.shadowRoot, d + 1); } }; walk(document, 0); return out; };
  const vis = (e) => { const r = e.getBoundingClientRect(); if (!(r.width > 2 && r.height > 2)) return false; const s = getComputedStyle(e); return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05; };
  const behind = (e) => { for (let p = e, i = 0; p && i < 12; p = p.parentElement || (p.getRootNode && p.getRootNode().host), i++) if (/background-video/i.test((p.tagName || '') + ' ' + (typeof p.className === 'string' ? p.className : ''))) return true; return false; }; // (the moving picture behind a title's page, which sits in a shadow root of its own: not the player)
  const txt = (e) => String(e.getAttribute('aria-label') || e.innerText || e.textContent || '').replace(/\s+/g, ' ').trim();`;

// Signed in or not, read off the page. Only fixed words are said back (HINTS), never anything the page
// shows: the account menu can carry the person's name.
// (best guess) Signed out, tv.apple.com's header has a "Sign In" button; signed in, that place holds an
// account menu (a button labelled "Account", or one marked account/profile/avatar). Apple's sign-in
// itself opens over the page as a frame from idmsa.apple.com. Apple's web apps also carry MusicKit,
// whose isAuthorized says it outright where it is there.
const SIGNED = String.raw`(() => { ${DEEP}
  const h = location.hostname, p = location.pathname.slice(0, 200);
  const say = (s, hint) => JSON.stringify({ h, p, s, hint });
  if (!/(^|\.)apple\.com$/i.test(h)) return say(null, 'not on an Apple page');
  if (h !== 'tv.apple.com') return say(null, 'on Apple’s sign-in pages');
  const hostOf = (u) => { try { return new URL(u, location.href).hostname; } catch { return ''; } };
  // (Asked first: once signed in, Apple leaves its sign-in frame in the page, and while only the dialog is shown that
  // frame counts as showing. The card stayed up after a sign-in for that, 2026-12-07.)
  try { const k = window.MusicKit && window.MusicKit.getInstance && window.MusicKit.getInstance(); if (k && k.isAuthorized === true) return say(true, 'player says signed in'); } catch {}
  if (deep('iframe').some(f => /(^|\.)(idmsa|appleid|account)\.apple\.com$/i.test(hostOf(f.src)) && vis(f))) return say(null, 'Apple sign-in form open');
  const ctl = deep('button, a, [role="button"]').filter(vis);
  if (ctl.some(e => /^sign in$/i.test(txt(e)))) return say(false, 'sign-in button shown');
  if (ctl.some(e => /^(account|sign out|account settings|manage account)$/i.test(txt(e)) || /^account/i.test(e.getAttribute('aria-label') || '') || /account|profile|avatar|user-menu/i.test(e.getAttribute('data-testid') || ''))) return say(true, 'account menu shown');
  return say(null, 'no sign-in button or account menu seen');
})()`;
// Whose Apple TV it is, for Settings ("Signed in as …"): the name of the profile in use, as the account menu in tv.apple.com's
// header lists it with a tick (it is in the page whether the menu is open or not, seen 2026-12-08). Apple's page carries no
// email. Read only this, into the person's note (account()), never into a log.
const ACCOUNT = String.raw`(() => { ${DEEP}
  const items = deep('[data-testid^="popover-menu-item-menu-item-"]');
  const on = items.find(e => { const a = e.querySelector('[class*="menu-item__active"]'); return a && a.children.length; }) || (items.length === 1 ? items[0] : null);
  const l = on && on.querySelector('[class*="menu-item__label--primary"]');
  return l ? txt(l) : '';
})()`;
/** The words status() may say of what it saw: fixed, so nothing of the page (a name) ever reaches the app. */
export const HINTS = ['not running', 'tab put away', 'not on an Apple page', 'on Apple’s sign-in pages', 'Apple sign-in form open', 'player says signed in', 'sign-in button shown', 'account menu shown', 'no sign-in button or account menu seen', 'page didn’t answer'];
/** What SIGNED said, checked: {page, signedIn, hint}. */
export function signedOf(raw) {
  let v = {}; try { v = JSON.parse(raw) || {}; } catch {}
  const h = typeof v.h === 'string' ? v.h.toLowerCase() : '';
  return { page: APPLE.test(h) && typeof v.p === 'string' ? v.p.slice(0, 200) : '', signedIn: v.s === true ? true : v.s === false ? false : null, hint: HINTS.includes(v.hint) ? v.hint : 'page didn’t answer' };
}

// Is a player showing a picture, and at what size? `out`: Apple is asking to sign in instead.
const WATCH = String.raw`(() => { ${DEEP}
  // (Not the page's own moving picture behind a title, a muted trailer in .background-video: that was taken for the
  // player, and a title that hadn't started was said to be playing at 1920×1080, 2026-12-07.)
  const v = deep('video').filter(x => !behind(x)).sort((a, b) => b.videoWidth - a.videoWidth)[0] || null;
  const out = location.hostname !== 'tv.apple.com' || deep('iframe').some(f => /idmsa\.apple\.com/i.test(f.src || '') && vis(f)); // (only a sign-in that shows: one kept hidden in the page says nothing)
  return JSON.stringify({ out, has: !!v && v.videoWidth > 0, playing: !!v && !v.paused && v.readyState >= 2, t: v ? v.currentTime : 0, w: v ? v.videoWidth : 0, h: v ? v.videoHeight : 0 });
})()`;
/** What WATCH said, checked. */
export function watchOf(raw) {
  let j = {}; try { j = JSON.parse(raw) || {}; } catch {}
  const n = (x) => (Number.isFinite(Number(x)) && Number(x) >= 0 ? Number(x) : 0);
  return { out: !!j.out, has: !!j.has, playing: !!j.playing, t: n(j.t), w: Math.round(n(j.w)), h: Math.round(n(j.h)) };
}

// What is playing, for the player's own title line. Apple's player writes it over the picture, "S1, E1 · The
// episode's name" above the show's name (seen 2026-12-07); the page may also hand it to the system (Media Session).
// Read once the picture has come, before the player's controls are hidden for the recording.
const INFO = String.raw`(() => { ${DEEP}
  const m = navigator.mediaSession && navigator.mediaSession.metadata;
  const isEp = (e) => /^S\d+,\s*E\d+\s*[·•-]/.test(txt(e));
  const line = deep('div, span, p, h1, h2, h3, h4, h5', 4000).find(e => isEp(e) && ![...e.children].some(isEp)); // (the innermost that reads so)
  let show = '';
  if (line) for (let p = line, i = 0; p && i < 4 && !show; p = p.parentElement, i++) { const n = p.nextElementSibling; if (n && txt(n) && !/^S\d+,\s*E\d+/.test(txt(n))) show = txt(n); }
  const art = m && Array.isArray(m.artwork) ? (m.artwork.slice().sort((a, b) => (parseInt(b.sizes) || 0) - (parseInt(a.sizes) || 0))[0] || {}).src || '' : '';
  return JSON.stringify({ ep: line ? txt(line) : '', show, mt: (m && m.title) || '', ma: (m && m.artist) || '', art });
})()`;
const clean = (x) => String(x == null ? '' : x).replace(/\s+/g, ' ').trim().slice(0, 200);
/** What INFO said, checked, as the player's item details: an episode with its show, season and number where Apple's
 *  player says so; otherwise the title, from the page or as the card that was tapped named it (`named`). */
export function infoOf(raw, named = '') {
  let j = {}; try { j = JSON.parse(raw) || {}; } catch {}
  const ep = /^S(\d+),\s*E(\d+)\s*[·•-]\s*(.+)$/.exec(clean(j.ep));
  const show = clean(j.show) || clean(j.ma) || clean(named);
  let art = clean(j.art); try { const u = new URL(art); if (u.protocol !== 'https:' || !/(^|\.)(mzstatic|apple)\.com$/i.test(u.hostname)) art = ''; } catch { art = ''; }
  const pic = art ? { thumb: art, art } : {};
  if (ep) return { type: 'episode', title: ep[3], grandparent: show, parentIndex: Number(ep[1]), index: Number(ep[2]), ...pic };
  const title = clean(j.mt) || clean(named);
  return title ? { title, ...pic } : pic;
}

// Where the title page's play control is, so it can be pressed as a tap would (a real press, not a
// script's click, which a player may ignore). Never a trailer, and never anything that buys, rents or
// starts a subscription.
// (best guess) tv.apple.com's title page has a main button reading "Play", "Play S1, E1", "Resume",
// "Continue" or "Watch Now"; failing that, one whose data-testid mentions play.
const PLAY = String.raw`(() => { ${DEEP}
  const want = /^(play|resume|continue|watch now)\b/i, never = /trailer|preview|teaser|clip|trial|subscribe|buy|rent|get apple tv|channel/i;
  const ctl = deep('button, a, [role="button"]').filter(e => vis(e) && !e.disabled && e.getAttribute('aria-disabled') !== 'true');
  // (Seen signed in, 2026-12-07: a title's Play is the first of its main buttons, [data-testid="capsule-button"], and
  // says only how long is left ("59m"); the next is "Add". Signed out, or with no subscription, that first button is
  // an offer instead, which is never pressed.)
  const cap = ctl.filter(e => e.getAttribute('data-testid') === 'capsule-button' && !/^(add|added|remove|share|more)$/i.test(txt(e)))[0];
  const pick = (cap && !never.test(txt(cap)) && !/accept|start watching|try /i.test(txt(cap)) ? cap : null)
    || ctl.find(e => { const t = txt(e); return t.length <= 40 && want.test(t) && !never.test(t); })
    || ctl.find(e => /play/i.test(e.getAttribute('data-testid') || '') && !never.test(txt(e)));
  // (No Play: what the title's main buttons say is handed back, Apple's own labels and nothing else, so it can be told
  // when Apple is offering a trial or a subscription in its place. Those are never pressed.)
  if (!pick) { const caps = deep('[data-testid="capsule-button"]').filter(vis).map(e => txt(e).slice(0, 40)).slice(0, 4); return JSON.stringify({ none: true, caps, offer: caps.some(t => /trial|subscribe|try .*free|start watching/i.test(t)) }); }
  pick.scrollIntoView({ block: 'center' });
  const r = pick.getBoundingClientRect();
  return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
})()`;
// The page the tab is on as a title is asked for is marked (LEFT); HERE says where the tab is and whether that is still the
// marked page. A new page of Apple's has no mark.
const LEFT = '(window.__tcLeft = true)';
const HERE = 'JSON.stringify({ href: location.href, left: window.__tcLeft === true })';
/** Is the tab on a page loaded since the title was asked for (what HERE said)? */
export const newPage = (raw) => { try { return (JSON.parse(raw) || {}).left === false; } catch { return false; } };
/** Is the tab on the title asked for (`url`), so its Play may be looked for and pressed? What HERE said, and how long since
 *  the title was asked for (ms). Its own address on a new page; or, after 4 s, any title's page that is new, for a title
 *  Apple shows at another address of its own (an episode on its show's page: a guess, not seen). */
export function onTitle(raw, url, ms) {
  let j = {}; try { j = JSON.parse(raw) || {}; } catch {}
  if (!newPage(raw) || typeof j.href !== 'string') return false; // (the page before, or no answer)
  let u; try { u = new URL(j.href); } catch { return false; }
  if (u.protocol !== 'https:' || u.hostname !== 'tv.apple.com') return false;
  const want = umcOf(url);
  return !!want && (umcOf(u.href) === want || (ms >= 4000 && TITLE_PATH.test(u.pathname)));
}
/** Has something been seen on every look for `ms`? `since`: when it was first seen without a break (0: not seen just now). */
export const heldFor = (since, now, ms) => since > 0 && now - since >= ms;
// How long an offer must be seen in Play's place before it is taken for "this account has no subscription".
const OFFER_FOR = 3000;
/** Has the picture's height stopped growing? The heights read half a second apart: the same on the last three looks. */
export const settled = (hs) => Array.isArray(hs) && hs.length >= 3 && hs[hs.length - 1] > 0 && hs.slice(-3).every(h => h === hs[hs.length - 1]);

// The first link on the page to a show or a film. (best guess) tv.apple.com's shelves link each title as
// /<country>/show/<name>/umc.cmc.… or /<country>/movie/<name>/umc.cmc.…; shows first (Apple TV+'s own are mostly shows).
const FIRST = String.raw`(() => { ${DEEP}
  const re = /^\/(?:[a-z]{2}\/)?(show|movie)\/(?:[^/]+\/)?umc\.[A-Za-z0-9.]+\/?$/;
  const found = { show: '', movie: '' };
  for (const a of deep('a[href]', 2000)) { let u; try { u = new URL(a.href, location.href); } catch { continue; } const m = u.hostname === 'tv.apple.com' && re.exec(u.pathname); if (m && !found[m[1]]) found[m[1]] = u.origin + u.pathname; if (found.show) break; }
  return found.show || found.movie || '';
})()`;

// Show nothing but the picture, edge to edge, as Netflix's STAGE_ON does. tv.apple.com's player can sit
// inside a shadow root, where a stylesheet of the page's doesn't reach, so the video and everything
// around it are set by their own style (each one's own is kept, and put back by STAGE_OFF).
const STAGE_ON = String.raw`(async () => { ${DEEP}
  let v = null;
  for (let i = 0; i < 40 && !v; i++) { v = deep('video').filter(x => x.videoWidth && !behind(x)).sort((a, b) => b.videoWidth - a.videoWidth)[0] || null; if (!v) await new Promise(r => setTimeout(r, 250)); }
  if (!v) return false;
  const kept = window.__tcStaged || (window.__tcStaged = []);
  const set = (e, props) => { if (!kept.some(k => k[0] === e)) kept.push([e, e.style.cssText]); for (const [k, val] of Object.entries(props)) e.style.setProperty(k, val, 'important'); };
  let st = document.getElementById('tc-stage');
  if (!st) { st = document.createElement('style'); st.id = 'tc-stage'; (document.head || document.documentElement).appendChild(st); }
  st.textContent = 'html.tc-on, html.tc-on body { background: #000 !important; overflow: hidden !important; cursor: none !important; } html.tc-on, html.tc-on * { scrollbar-width: none !important; } html.tc-on ::-webkit-scrollbar { display: none !important; } html.tc-on body *:not(.tc-cc):not(.tc-cc *) { visibility: hidden !important; transition: none !important; } video::-webkit-media-controls { display: none !important; }';
  set(v, { visibility: 'visible', position: 'fixed', left: '0', top: '0', width: '100vw', height: '100vh', 'max-width': 'none', 'max-height': 'none', margin: '0', 'object-fit': 'contain', background: '#000', 'z-index': '2147483647', transform: 'none', 'border-radius': '0' });
  // (Its subtitles, as its player draws them, stay over the picture: best guess at what Apple's player names them.)
  for (const c of deep('[class*="caption" i], [class*="subtitle" i], [class*="timed-text" i], [class*="texttrack" i]', 40).filter(e => e !== v && !e.contains(v))) {
    c.classList.add('tc-cc');
    set(c, { visibility: 'visible', 'z-index': '2147483647', ...(getComputedStyle(c).position === 'static' ? { position: 'relative' } : {}) });
  }
  const up = { transform: 'none', translate: 'none', rotate: 'none', scale: 'none', filter: 'none', 'backdrop-filter': 'none', perspective: 'none', contain: 'none', 'clip-path': 'none', 'container-type': 'normal', 'will-change': 'auto', overflow: 'visible', opacity: '1', mask: 'none', 'z-index': 'auto', animation: 'none', transition: 'none' };
  for (let e = v.parentNode; e && e !== document.documentElement;) { if (e instanceof ShadowRoot) { e = e.host; continue; } if (e.nodeType === 1 && e !== document.body) set(e, up); e = e.parentNode; }
  document.documentElement.classList.add('tc-on');
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  const b = v.getBoundingClientRect();
  return b.width >= innerWidth - 2 && b.height >= innerHeight - 2 && b.left <= 1 && b.top <= 1;
})()`;
const STAGE_OFF = String.raw`(() => { document.documentElement.classList.remove('tc-on'); for (const [e, css] of (window.__tcStaged || [])) { try { e.style.cssText = css || ''; } catch {} } window.__tcStaged = []; const s = document.getElementById('tc-stage'); if (s) s.remove(); return true; })()`;
// Moving the title about: its player's video (never the page's moving picture behind it), with its controls put back over the staged picture while used.
const moves = seeker({ name: 'Apple TV', prelude: DEEP, video: "deep('video').filter(x => x.videoWidth && !behind(x)).sort((a, b) => b.videoWidth - a.videoWidth)[0]", stageOn: STAGE_ON, stageOff: STAGE_OFF, size: () => SCREEN });
const cc = subtitler({ name: 'Apple TV', prelude: DEEP, video: "deep('video').filter(x => x.videoWidth && !behind(x)).sort((a, b) => b.videoWidth - a.videoWidth)[0]", stageOn: STAGE_ON, stageOff: STAGE_OFF, size: () => SCREEN });

// ---- The person's tab ---------------------------------------------------------------------------
const inst = new Map(); // person (who.ctx().uid) -> their Apple TV tab
const uidNow = () => who.ctx().uid;

// Signed in or not is noted beside the person's Chrome profiles, as Netflix's is (each began as a copy of one shared
// by all their services, so a profile's being there says nothing about Apple TV), so the dock and Settings know after a restart,
// before any tab has looked. The note keeps only the name of the profile in use (ACCOUNT), once it has been read.
const noteOf = (uid) => path.join(browser.dirOf(uid), 'appletv');
/** Is this person known to be signed in to Apple TV here? (Starts nothing.) */
export const kept = () => { try { return fs.existsSync(noteOf(uidNow())); } catch { return false; } };
/** The same for any person, by their uid (lib/signins.js looks at their Chrome's cookies with it). */
export const keptBy = (uid) => { try { return fs.existsSync(noteOf(String(uid))); } catch { return false; } };
/** Apple ended this person's sign-in, as their Chrome's own cookies say (lib/signins.js): the note goes and they are told. */
export function endedBy(uid) {
  uid = String(uid);
  const it = inst.get(uid);
  if (it) { seen(it, false); return; }
  try { if (fs.existsSync(noteOf(uid))) { fs.rmSync(noteOf(uid), { force: true }); notices.ended(uid, 'appletv'); } } catch {}
}
/** Whose Apple TV it is, as its page names the profile in use; '' until it has been read. */
export const account = (uid = uidNow()) => { try { return labelOf(JSON.parse(fs.readFileSync(noteOf(uid), 'utf8') || '{}').as); } catch { return ''; } };
// Read off the page it is on (tv.apple.com, signed in) and kept in the note. `sure`: at the sign-in, or asked for by Settings:
// tried for up to 4 s whenever asked. Otherwise (a look in passing, whenever the tab is up for real use) a short look, made
// again only after ten minutes, so someone signed in before names were read gets theirs the next time they use Apple TV.
async function learnWho(it, sure) {
  if (!it.cdp || account(it.uid) || (!sure && Date.now() - (it.whoAt || 0) < 10 * 60e3)) return;
  it.whoAt = Date.now();
  let as = '';
  for (let i = 0; i < (sure ? 8 : 2) && !as; i++) { if (i) await sleep(500); as = labelOf(await evalIn(it, ACCOUNT).catch(() => '')); } // (the header's menu is drawn a moment after the page says it is signed in)
  if (as && fs.existsSync(noteOf(it.uid))) { try { fs.writeFileSync(noteOf(it.uid), JSON.stringify({ as })); } catch {} }
}
/** Could whoIs() read the name now? Only when the person's tab is already up and free: nothing is started for a name. */
export const nameNow = () => { const it = inst.get(uidNow()); return !!(it && it.cdp && !busy(it)) && kept() && !account(); };
// The name, read now for Settings when it wasn't at the sign-in. Never starts Chrome or a tab (a person's Chrome is about
// 1 GB): only a tab already up, and never while a title is opening, open or recording, the sign-in is up or someone is on
// the live picture. Read on Apple TV's search page, which plays nothing. Asked by several at once: one read. '' at once
// when there is no tab to ask; a read that found nothing isn't tried again for a minute.
const naming = new Map(); // person -> {p: the read under way, at: when one last found nothing}
export function whoIs() {
  const uid = uidNow(), n = naming.get(uid) || {};
  if (!kept() || account(uid)) return Promise.resolve(account(uid));
  if (n.p) return n.p;
  const it = inst.get(uid);
  if (!it || !it.cdp || busy(it) || Date.now() - (n.at || 0) < 60e3) return Promise.resolve('');
  const p = oneRead(it, async () => {
    if (busy(it) || !it.cdp) return '';
    it.usedAt = Date.now();
    let at = ''; try { at = String(await evalIn(it, 'location.hostname + location.pathname')).toLowerCase(); } catch {}
    if (it.parked || !at.startsWith('tv.apple.com')) { it.parked = false; await go(it, READ_AT, 1500); }
    if (busy(it)) return '';
    await learnWho(it, true);
    if (account(uid)) seen(it, true); // (the account menu is there, so signed in: the tab may be put away after half a minute)
    return account(uid);
  }).catch(() => '').then((as) => { naming.set(uid, { at: as ? 0 : Date.now() }); return as; });
  naming.set(uid, { ...n, p });
  return p;
}
// What the page said of the sign-in, kept. A sign-in that was noted and is now gone was ended by Apple (the
// password changed, signed out everywhere): the person is told once (lib/notices.js).
function seen(it, signedIn) {
  if (signedIn !== true && signedIn !== false) return;
  it.signedIn = signedIn;
  try {
    const at = noteOf(it.uid), had = fs.existsSync(at);
    if (signedIn && !had) { fs.mkdirSync(browser.dirOf(it.uid), { recursive: true }); fs.writeFileSync(at, ''); signins.forgetSeen(it.uid, 'appletv'); } // (a new sign-in: its cookie is looked for afresh)
    if (!signedIn && had) { fs.rmSync(at, { force: true }); notices.ended(it.uid, 'appletv'); }
  } catch {}
}

function instance(uid) {
  let it = inst.get(uid);
  if (it) return it;
  if (!available()) throw fail(whyNot(), 404, 'NOT_READY');
  it = { uid, b: null, display: '', sink: '', up: null, cdp: null, viewers: new Set(), usedAt: Date.now(), timer: null, parked: false, filming: false, now: '', signedIn: null, fit: null };
  inst.set(uid, it);
  return it;
}
function stop(it) {
  clearInterval(it.timer); clearTimeout(it.parking);
  if (it.endFilm) it.endFilm();
  for (const ws of it.viewers) { try { ws.close(); } catch {} }
  const b = it.b;
  it.b = null; it.cdp = null; it.up = null;
  if (inst.get(it.uid) === it) inst.delete(it.uid);
  if (b) browser.release(b, 'appletv'); // (its tab closed, and its Chrome with it)
}
/** Stop every Apple TV tab (the server is closing). */
export function shutdown() { for (const it of [...inst.values()]) stop(it); }
browser.onGone('appletv', (uid) => { const it = inst.get(uid); if (it && it.b) { it.b = null; stop(it); } });
browser.onParked('appletv', (uid) => { const it = inst.get(uid); return !!it && it.parked; }); // (for the memory kept of its Chrome, lib/browsermem.js)
// Another of the person's services has taken the screen and the sound: what was playing here stops.
browser.onLose('appletv', (uid) => { const it = inst.get(uid); if (it) { it.now = ''; park(it, true); } });

// The page is put away (a blank one of Apple's in its place) when nobody is looking and nothing is being
// recorded. `now`: at once, whatever is going on. (Not while someone is still signing in: a phone gone
// to its messages for Apple's code stops asking for a while, and Apple's step must still be there.)
function park(it, now) {
  if (!it.cdp || it.parked) return;
  if (now) { if (it.endFilm) it.endFilm(); for (const ws of [...it.viewers]) { try { ws.close(); } catch {} } }
  else if (it.viewers.size || it.filming || it.signedIn !== true) return;
  it.parked = true;
  it.cdp.send('Page.navigate', { url: PARKED }).catch(() => {});
}
async function unpark(it) {
  it.usedAt = Date.now();
  if (it.b) await browser.use(it.b, 'appletv'); // (its tab in front of its own Chrome)
  if (!it.parked || !it.cdp) return;
  it.parked = false;
  await it.cdp.send('Page.navigate', { url: START }).catch(() => {});
  await sleep(1200);
}

function start(it) {
  if (it.up) return it.up;
  it.up = (async () => {
    const b = await browser.start(it.uid, 'appletv');
    it.b = b; it.display = b.display; it.sink = b.sink;
    it.cdp = await browser.tab(b, 'appletv', 'about:blank');
    const cdp = it.cdp;
    await cdp.send('Page.enable');
    // Kept to Apple's pages, the same way Netflix's tab is kept to Netflix's (lib/netflix.js keepToNetflix).
    let main = '';
    try { main = ((await cdp.send('Page.getFrameTree')).frameTree.frame || {}).id || ''; } catch {}
    cdp.on['Fetch.requestPaused'] = (p) => {
      const ok = mayOpen((p.request || {}).url, !main || p.frameId === main);
      // (Refused: answered with "nothing here", which leaves the page that was showing where it is.)
      (ok ? cdp.send('Fetch.continueRequest', { requestId: p.requestId }) : cdp.send('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: 204 })).catch(() => {});
    };
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*', resourceType: 'Document' }] }).catch(() => {});
    await cdp.send('Page.setDownloadBehavior', { behavior: 'deny' }).catch(() => {});
    cdp.on['Page.frameNavigated'] = (p) => {
      const f = p.frame || {};
      if (f.parentId) return;
      main = f.id || main;
      if (!mayOpen(f.url, true)) { cdp.send('Page.navigate', { url: START }).catch(() => {}); return; } // (somewhere that isn't Apple's: back to Apple TV)
      if (it.viewers.size) setTimeout(() => recast(it).catch(() => {}), 400); // (a new page can leave Chrome sending no more pictures: asked for again)
    };
    if (browser.mayTake(b, 'appletv')) await browser.use(b, 'appletv'); // (not over another service being seen or heard: a catalogue read starts this tab too; what plays or signs in brings it up itself)
    await cdp.send('Page.navigate', { url: START }).catch(() => {});
    // Put away after half a minute with nobody looking; let go of (Chrome can then stop) after an hour (browser.IDLE).
    it.timer = setInterval(() => {
      // (A title being started counts as in use: its page was put away half a minute into a slow start, which then could only fail. Seen 2026-12-12.)
      if (it.viewers.size || it.filming || it.opening) { it.usedAt = Date.now(); return; }
      // (The dialog held up for a form that stopped asking, ten minutes on, as its code ends: the page is Apple TV's again.)
      if (it.dialog && Date.now() - (it.formAt || 0) > 10 * 60e3) { it.dialog = false; if (it.cdp) evalIn(it, AUTH_OFF).catch(() => {}); }
      if (Date.now() - it.usedAt > IDLE) stop(it); else if (Date.now() - it.usedAt > 30000) park(it);
    }, 10000);
    it.timer.unref();
    return it;
  })();
  it.up.catch(() => stop(it));
  return it.up;
}
const evalIn = async (it, expression) => { const r = await it.cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); return (r.result || {}).value; };
const go = async (it, url, ms = 1200) => { await it.cdp.send('Page.navigate', { url }).catch(() => {}); await sleep(ms); };
// A press as a tap would make it, at a place on the page as open() lays it out (the pretend screen's own shape).
const press = async (it, x, y) => { for (const [method, params] of [...inputOf({ t: 'down', x, y }, SCREEN), ...inputOf({ t: 'up', x, y }, SCREEN)]) await it.cdp.send(method, params).catch(() => {}); };

/** Where this person's Apple TV has got to: {on, running, signedIn, page, playing, w, h, hint}. Starts nothing. */
/** Find out whether this person is signed in: their tab is started and Apple TV's page looked at (status() alone starts
 *  nothing, and after the server has been restarted there is no tab to ask). The sign-in itself is kept in the person's
 *  browser profile, which outlives updates. */
export async function check() {
  const it = await start(instance(uidNow()));
  if (it.filming || it.dialog || !browser.mayTake(it.b, 'appletv')) return status(); // (a look, never over another service being seen or heard)
  await unpark(it);
  if (String(await evalIn(it, 'location.hostname').catch(() => '')).toLowerCase() !== 'tv.apple.com') await go(it, START, 1500);
  if (await lookSigned(it) === true) await learnWho(it, true);
  return status();
}
// What tv.apple.com's page says of the sign-in, up to about 12 s: true, false (what was noted goes and the person is told),
// or null when it doesn't say. Signed out is believed only when the page keeps saying so for two seconds: while it is
// still loading, its header can show Sign In before it knows who is there.
async function lookSigned(it) {
  let out = 0;
  for (let i = 0; i < 24; i++) {
    const s = signedOf(await evalIn(it, SIGNED).catch(() => ''));
    if (s.signedIn === true) { seen(it, true); return true; }
    if (s.signedIn === false && ++out >= 4) { seen(it, false); return false; }
    if (s.signedIn !== false) out = 0;
    await sleep(500);
  }
  return null;
}
export async function status() {
  const it = inst.get(uidNow());
  const out = { on: on(), available: available(), error: available() ? undefined : whyNot(), running: !!(it && it.cdp), signedIn: null, page: '', playing: false, w: 0, h: 0, hint: 'not running' };
  if (!out.running) return out;
  if (it.parked) return { ...out, signedIn: it.signedIn, hint: 'tab put away' };
  try {
    const s = signedOf(await evalIn(it, SIGNED));
    out.signedIn = s.signedIn; out.page = s.page; out.hint = s.hint;
    if (s.signedIn === true) seen(it, true); else if (s.signedIn === false) it.signedIn = false; // (a sign-in is ended only by check(), which makes sure)
    const w = watchOf(await evalIn(it, WATCH));
    out.playing = w.playing; out.w = w.w; out.h = w.h;
  } catch { out.hint = 'page didn’t answer'; }
  return out;
}

/** Bring the person's tab up on tv.apple.com, so they can press Sign In on the live picture. Answers as status(). */
export async function signin() {
  const it = await start(instance(uidNow()));
  if (it.filming) throw fail('Close what is playing to sign in.', 409, 'APPLETV_BUSY');
  await unpark(it);
  if (await openDialog(it)) return status();
  return { ...(await status()), dialog: DIALOG };
}
// Only Apple's sign-in dialog is shown to the person, not Apple TV's whole site: the page is its plain 1280×720
// (the dialog sits in the middle of that, where the viewer looks: DIALOG), everything but the dialog is hidden,
// and its Sign In button is pressed for them. True when the person turned out to be signed in already.
async function openDialog(it) {
  it.dialog = true; it.formAt = Date.now(); it.worlds = new Map();
  await fit(it, null);
  await it.cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] }).catch(() => {}); // (Apple's dialog in its dark colors, as the app around it is)
  await go(it, START, 2500);
  // (Signed in already, as after an update when the page didn't yet know: said at once, with no dialog to wait for.)
  for (let i = 0; i < 8; i++) {
    const s = signedOf(await evalIn(it, SIGNED).catch(() => ''));
    if (s.signedIn === true) { it.dialog = false; seen(it, true); await learnWho(it, true); return true; }
    if (s.signedIn === false) break;
    await sleep(500);
  }
  for (let i = 0; i < 12; i++) {
    if (await formOpen(it)) break;
    await evalIn(it, AUTH_ON).catch(() => {});
    await sleep(700);
  }
  return false;
}
// Signed in, seen while the dialog was up (on the live picture or through the form): noted, the account's name read
// first (up to 4 s, behind the dialog) so Settings has it from the start, and the whole page Apple TV's again.
async function signedNow(it) {
  it.dialog = false;
  seen(it, true);
  await learnWho(it, true);
  await evalIn(it, AUTH_OFF).catch(() => {});
}
/** Where Apple's sign-in dialog sits in the 1280×720 page: what a viewer shows of the live picture while signing in. */
export const DIALOG = { x: 240, y: 76, w: 800, h: 564 };
// Run in tv.apple.com's page: hide all of it but the frame Apple's sign-in opens in, and press Sign In if that
// isn't open. (The frame's own page is another document: it stays as Apple drew it.)
const AUTH_ON = String.raw`(() => { ${DEEP}
  const d = document;
  if (!d.getElementById('tc-auth-css')) { const s = d.createElement('style'); s.id = 'tc-auth-css'; s.textContent = 'html.tc-auth, html.tc-auth body { background: #1c1c1e !important; overflow: hidden !important; } html.tc-auth body * { visibility: hidden !important; } html.tc-auth body iframe { visibility: visible !important; }'; (d.head || d.documentElement).appendChild(s); }
  d.documentElement.classList.add('tc-auth');
  const b = deep('button, a, [role="button"]').find(e => /^sign in$/i.test(txt(e)) && e.getBoundingClientRect().width > 2);
  if (b) { b.click(); return 'pressed'; }
  return 'none';
})()`;
const AUTH_OFF = `(() => { document.documentElement.classList.remove('tc-auth'); return true; })()`;
/** Is Apple's sign-in dialog showing? (Its frame, …/commerce/authenticate or one of idmsa's, with a size.) */
async function formOpen(it) {
  let tree; try { tree = (await it.cdp.send('Page.getFrameTree')).frameTree; } catch { return false; }
  const kids = (n) => (n.childFrames || []).flatMap(c => [c, ...kids(c)]);
  for (const c of kids(tree).slice(0, 12)) {
    const f = c.frame || {};
    if (!/\/commerce\/authenticate/.test(String(f.url)) && !/^(idmsa|appleid|account)\.apple\.com$/i.test(hostOf(f.url))) continue;
    try {
      const owner = await it.cdp.send('DOM.getFrameOwner', { frameId: f.id });
      const q = ((await it.cdp.send('DOM.getBoxModel', { backendNodeId: owner.backendNodeId })).model || {}).content || [];
      if (q[2] - q[0] > 200 && q[5] - q[1] > 200) return true;
    } catch {}
  }
  return false;
}

// ---- The live picture ---------------------------------------------------------------------------
// As Netflix's (lib/netflix.js view()): JPEG pictures of the tab, one at a time, and the viewer's taps,
// wheel and typing passed to it (inputOf). Typing goes to Chrome and is kept, logged and said back nowhere.
const sizeOf = (it) => it.fit || SCREEN;
async function fit(it, f) {
  it.fit = f;
  if (!it.cdp || it.filming) return;
  if (f) await it.cdp.send('Emulation.setDeviceMetricsOverride', { width: f.w, height: f.h, deviceScaleFactor: f.scale, mobile: false }).catch(() => {});
  else await it.cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
}
const cast = (it) => { const s = sizeOf(it), k = s.scale || 1; return it.cdp.send('Page.startScreencast', { format: 'jpeg', quality: 70, maxWidth: Math.round(s.w * k), maxHeight: Math.round(s.h * k), everyNthFrame: 1 }).catch(() => {}); };
const recast = async (it) => { if (!it.cdp || !it.viewers.size) return; await it.cdp.send('Page.stopScreencast').catch(() => {}); await cast(it); };

// Apple's sign-in opens as a frame from idmsa.apple.com over tv.apple.com, so its text boxes aren't in
// the page itself. They are looked for inside that frame too (in a world of the frame's own, which sees
// its page but runs nothing of it), and placed where the frame is on the screen.
// (Found on the first real try, 2026-12-07: the email box is in a frame of tv.apple.com's own, …/commerce/authenticate,
// and idmsa's frame for the password and the code sits inside that. Only idmsa's was looked in, so the email box got no
// keyboard. Every Apple frame on the page is looked in now; a frame with no size is one that isn't shown.)
const SIGNIN_FRAME = /(^|\.)apple\.com$/i;
const hostOf = (u) => { try { return new URL(String(u)).hostname.toLowerCase(); } catch { return ''; } };
async function frameBoxes(it, worlds) {
  let tree; try { tree = (await it.cdp.send('Page.getFrameTree')).frameTree; } catch { return []; }
  const kids = (n) => (n.childFrames || []).flatMap(c => [c, ...kids(c)]);
  const out = [];
  for (const c of kids(tree).slice(0, 8)) {
    const f = c.frame || {};
    if (!SIGNIN_FRAME.test(hostOf(f.url))) continue;
    try {
      let ctx = worlds.get(f.id);
      if (!ctx) { ctx = (await it.cdp.send('Page.createIsolatedWorld', { frameId: f.id, worldName: 'tesflix-boxes' })).executionContextId; worlds.set(f.id, ctx); }
      const r = await it.cdp.send('Runtime.evaluate', { expression: NF.BOXES, contextId: ctx, returnByValue: true });
      const owner = await it.cdp.send('DOM.getFrameOwner', { frameId: f.id });
      const q = ((await it.cdp.send('DOM.getBoxModel', { backendNodeId: owner.backendNodeId })).model || {}).content || [], fw = q[2] - q[0], fh = q[5] - q[1];
      if (!(fw > 4 && fh > 4)) continue;
      for (const b of (r.result || {}).value || []) { const cx = b.x + b.w / 2, cy = b.y + b.h / 2; if (cx >= 0 && cx <= fw && cy >= 0 && cy <= fh) out.push({ ...b, x: b.x + q[0], y: b.y + q[1] }); }
    } catch { worlds.delete(f.id); } // (the frame moved on: its world is made again next time)
  }
  return out;
}

/** A live picture of this person's Apple TV tab on `ws`, and their taps and typing passed to it. */
export async function view(ws) {
  // What the viewer says while Chrome is still starting (what shape to be) is kept until this is ready for it.
  const early = [];
  let handle = null;
  ws.on('message', (d, binary) => { if (handle) handle(d, binary); else if (early.length < 50) early.push([d, binary]); });
  const it = await start(instance(uidNow()));
  if (it.tile) throw inTile(); // (its page is a tile's picture: nothing on it is pressed or brought up)
  it.viewers.add(ws);
  await unpark(it);
  const say = (o) => { try { ws.send(JSON.stringify(o)); } catch {} };
  if (it.fit && !it.filming) await fit(it, it.fit);
  say({ t: 'size', w: sizeOf(it).w, h: sizeOf(it).h });
  it.cdp.on['Page.screencastFrame'] = (p) => {
    it.usedAt = it.shownAt = Date.now();
    const jpeg = Buffer.from(p.data, 'base64');
    for (const v of it.viewers) { try { if (v.readyState === 1 && v.bufferedAmount < 2e6) v.send(jpeg); } catch {} }
    it.cdp.send('Page.screencastFrameAck', { sessionId: p.sessionId }).catch(() => {});
  };
  const asked = Date.now();
  await cast(it);
  // (Asked for while the page is still arriving, Chrome can send no picture at all: asked again until the first one comes.)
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
    if (!m || typeof m !== 'object') return;
    if (m.t === 'fit' && it.dialog) return; // (the sign-in dialog is shown at the page's plain size)
    if (m.t === 'fit') { const f = fitOf(m); if (f && !it.filming) fit(it, f).then(() => { for (const v of it.viewers) { try { v.send(JSON.stringify({ t: 'size', w: f.w, h: f.h })); } catch {} } return recast(it); }).catch(() => {}); return; }
    if (m.t === 'home') { it.cdp.send('Page.navigate', { url: START }).catch(() => {}); return; } // (Apple TV's front page, not Netflix's)
    for (const [method, params] of inputOf(m, sizeOf(it))) it.cdp.send(method, params).catch(() => {});
  };
  // Where the text boxes are (the page's own, and those in Apple's sign-in frame), told to the viewer whenever that changes.
  let told = '';
  const worlds = new Map();
  const boxes = setInterval(async () => {
    if (!it.cdp || ws.readyState !== 1) return;
    try {
      const r = await it.cdp.send('Runtime.evaluate', { expression: NF.BOXES, returnByValue: true });
      const list = boxesOf([...((r && r.result && r.result.value) || []), ...(await frameBoxes(it, worlds))], sizeOf(it)), s = JSON.stringify(list);
      if (s !== told) { told = s; say({ t: 'boxes', list }); }
      // While only the sign-in dialog is shown: said when the person is signed in (the viewer closes it), and the
      // dialog is opened again if it was closed without that. The account's name is read first (up to 4 s, behind the
      // dialog), so Settings has it from the start.
      if (it.dialog && ++ticks % 2 === 0) {
        if (signedOf(await evalIn(it, SIGNED)).signedIn === true) { await signedNow(it); say({ t: 'signed' }); }
        else if (await formOpen(it)) shut = 0;
        else if (++shut >= 3) { shut = 0; await evalIn(it, AUTH_ON).catch(() => {}); }
      }
    } catch {}
  }, 500);
  let ticks = 0, shut = 0;
  const gone = () => {
    clearInterval(boxes); it.viewers.delete(ws);
    if (it.viewers.size) return;
    if (it.cdp) it.cdp.send('Page.stopScreencast').catch(() => {});
    if (it.dialog) { it.dialog = false; if (it.cdp) evalIn(it, AUTH_OFF).catch(() => {}); } // (the whole page is Apple TV's again)
  };
  ws.on('close', gone);
  ws.on('error', gone);
  handle = take;
  for (const [d, binary] of early.splice(0)) take(d, binary);
}

// ---- Signing in through TesFlix's own form ------------------------------------------------------
// As Netflix's and the web services' (lib/netflix.js, lib/webvideo.js): the person sees a form of ours asking for
// whatever Apple's dialog asks for just now, with Apple's own buttons; what they type is entered into Apple's boxes
// here, as real keys, and Apple's button is pressed as a tap would. Nothing typed is kept or logged.
// Apple's dialog is frames inside frames (seen 2026-12-12 in a headless Chrome, signed out): the email box is in a
// frame of tv.apple.com's own (…/commerce/authenticate: "Continue with Email", a box labelled Email, Continue, Close),
// and Apple's sign-in frame (idmsa.apple.com) sits inside that, with no size until Apple shows it. It already holds
// the email and password boxes then, the password's hidden (aria-hidden), each named by a label it points to
// (aria-labelledby). The password and code steps come after a real address and were not seen: they are read the same
// way, by the kinds Apple's boxes say they are (current-password, one box a digit for its code).
// Run in each of Apple's frames (in a world of the frame's own, as frameBoxes): what it asks, each box and button
// marked (data-tc-i) from `base` on, so the marks of one frame are never another's.
const FORM_IN = (base) => String.raw`(() => {${NOTE_JS}
  const vis = (e) => { const r = e.getBoundingClientRect(), s = getComputedStyle(e);
    if (!(r.width > 4 && r.height > 4 && s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05) || e.closest('[aria-hidden="true"], [hidden]')) return false;
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return false;
    const top = document.elementFromPoint(x, y);
    for (let p = top, k = 0; p && k < 4; p = p.parentElement, k++) if (p === e || p.contains(e)) return true; // (a box's own label drawn over it counts as the box)
    return !!top && e.contains(top); };
  const txt = (e) => String((e && (e.innerText || e.textContent || e.value || (e.getAttribute && e.getAttribute('aria-label')))) || '').replace(/\s+/g, ' ').trim();
  const named = (e) => (e.getAttribute('aria-labelledby') || '').split(/\s+/).map(id => id && document.getElementById(id)).filter(Boolean).map(txt).join(' ');
  const labelOf = (e) => { const l = e.id && document.querySelector('label[for="' + CSS.escape(e.id) + '"]'); return (txt(l) || txt(e.closest('label')) || named(e) || e.getAttribute('aria-label') || e.placeholder || '').slice(0, 60); };
  document.querySelectorAll('[data-tc-i]').forEach(e => e.removeAttribute('data-tc-i'));
  document.querySelectorAll('[data-tc-d]').forEach(e => e.removeAttribute('data-tc-d'));
  let n = ${Number(base) | 0};
  const tag = (e) => { e.setAttribute('data-tc-i', String(++n)); return n; };
  const boxes = [...document.querySelectorAll('input')].filter(e => !['hidden', 'submit', 'button', 'checkbox', 'radio', 'file'].includes(e.type) && !e.disabled && vis(e)).slice(0, 12);
  // A code's row of boxes, a digit each, is one box of ours. Apple's don't all say so by their length (seen 2026-12-12:
  // six boxes named "Verification Code Digit 1" to 6 were asked for one by one), so their names count too, and so does
  // a step that is nothing but four or more number boxes.
  const digit = (e) => e.maxLength === 1 || /\bdigit\s*\d+\s*$/i.test(labelOf(e));
  const numeric = (e) => e.type !== 'password' && (e.autocomplete === 'one-time-code' || e.inputMode === 'numeric' || e.type === 'tel' || e.type === 'number');
  let ones = boxes.filter(digit);
  if (ones.length < 4 && boxes.length >= 4 && boxes.every(numeric)) ones = boxes;
  if (ones.length < 4) ones = [];
  ones.forEach((e, k) => e.setAttribute('data-tc-d', String(k)));
  let fields = [];
  if (ones.length) fields = [{ i: tag(ones[0]), label: '', kind: 'code', max: ones.length, num: numOf(ones[0]) }];
  fields = fields.concat(boxes.filter(e => !ones.includes(e)).slice(0, 6).map(e => ({ i: tag(e), label: labelOf(e),
    kind: e.type === 'password' ? 'password' : (e.type === 'email' || /email|username/.test(e.autocomplete) || /e-?mail/i.test(labelOf(e))) ? 'email' : (e.autocomplete === 'one-time-code' || e.inputMode === 'numeric' || e.type === 'tel' || e.type === 'number') ? 'code' : 'text',
    max: e.maxLength > 0 ? e.maxLength : 0, filled: !!e.value, num: numOf(e) })));
  const seen = new Set();
  const buttons = [...document.querySelectorAll('button, [role=button], input[type=submit], a')].filter(vis).map(e => ({ e, t: txt(e) }))
    .filter(({ t }) => t && t.length <= 48 && !seen.has(t) && seen.add(t)).slice(0, 8).map(({ e, t }) => ({ i: tag(e), text: t }));
  const h = [...document.querySelectorAll('h1, h2, [role=heading]')].find(vis), head = txt(h).slice(0, 100);
  const said = (e) => e.matches('[role=alert], [role=status], [aria-live]') && txt(e); // (a line said to a screen reader, Apple's errors among them, counts though it is drawn tiny)
  const once = new Set();
  const notes = [...document.querySelectorAll('[role=alert], [role=status], [aria-live], p, [class*="error"], [class*="message"]')].filter(e => vis(e) || said(e)).map(e => noteOf(e, txt(e)))
    .filter(x => x.t.length > 3 && x.t.length < 220 && x.t !== head && !/^(loading|please wait)\b/i.test(x.t) && !once.has(x.t) && once.add(x.t)).slice(0, 3);
  return JSON.stringify({ h: location.hostname, head, notes, fields, buttons, n });
})()`;
// Apple's buttons that aren't steps of the sign-in: closing the dialog, its links about data and privacy, making an
// account, a passkey (which can't be used from the server's browser), a forgotten password (Apple's own pages).
const NOT_A_STEP = /^(close|cancel)$|see how your data|privacy|terms|learn more|help|create (your|an|a new)|passkey|security key|forgot|with iphone|with ipad|with mac/i;
// Apple's choice after the address (seen 2026-12-12 with a real one): "Continue with Password" or "Sign in with iPhone",
// the address shown filled above them and no password box until the first is pressed. It is pressed for the person.
const BY_PASSWORD = /^continue with password$/i;
const MAIN = /^(continue|next|sign in|verify|submit|trust)\b/i;
const EMPTY_FORM = { head: '', notes: [], fields: [], buttons: [] };
/** One form from what FORM_IN read in each of Apple's frames, the outer frame first: its boxes in order, the deepest
 *  frame's heading and buttons first (a button the same in two frames is the deeper one's), Apple's lines once each.
 *  An email box already filled, beside a password or code, isn't asked again. Two Email boxes with nothing after them
 *  (Apple's own page and its sign-in frame each have one) are one: the one not filled yet, the outer frame's when
 *  neither is (or the one Apple's error is by), and none when both are, where Apple's Continue is all that is left.
 *  The buttons of the frame whose box is asked for come first. */
export function appleFormOf(parts) {
  const all = (Array.isArray(parts) ? parts : []).filter(v => v && typeof v === 'object');
  const raw = all.flatMap(v => (Array.isArray(v.fields) ? v.fields : [])).filter(Boolean);
  const later = raw.some(f => f.kind === 'password' || f.kind === 'code');
  const mails = raw.filter(f => f.kind === 'email');
  let ask = raw.filter(f => !(later && f.kind === 'email' && f.filled));
  const choice = !later && all.some(v => (Array.isArray(v.buttons) ? v.buttons : []).some(b => b && BY_PASSWORD.test(String(b.text || '').trim())));
  if (choice) ask = raw.filter(f => !(f.kind === 'email' && f.filled)); // (the address Apple shows above its choice was typed already)
  else if (!later && mails.length > 1) {
    const open = mails.filter(f => !f.filled);
    const wrong = all.flatMap(v => (Array.isArray(v.notes) ? v.notes : [])).filter(n => n && typeof n === 'object' && n.e && n.f).map(n => Number(n.f));
    const one = open.length === mails.length ? (open.find(f => wrong.includes(f.i)) || open[0]) : open[0];
    ask = raw.filter(f => f.kind !== 'email' || f === one);
  }
  const holds = (v, list) => (Array.isArray(v.fields) ? v.fields : []).some(f => list.includes(f));
  const deepest = [...all].reverse();
  const lead = deepest.find(v => holds(v, ask)) || deepest.find(v => holds(v, raw));
  const deep = lead ? [lead, ...deepest.filter(v => v !== lead)] : deepest;
  const seen = new Set();
  const buttons = deep.flatMap(v => (Array.isArray(v.buttons) ? v.buttons : [])).filter(b => b && typeof b.text === 'string' && !NOT_A_STEP.test(b.text.trim()) && !seen.has(b.text.trim().toLowerCase()) && seen.add(b.text.trim().toLowerCase()));
  const head = (deep.find(v => v.head && Array.isArray(v.fields) && v.fields.length) || deep.find(v => v.head) || {}).head || '';
  // (Apple's lines once each, an error if any frame said so: as READ_FORM's, {t, e, f}, or plain words.)
  const lines = new Map();
  // (The lines of the frame whose step this is; another frame's only when it is an error: the outer frame goes on
  // saying "Enter your email…" under Apple's code step.)
  for (const [v, n] of all.flatMap(v => (Array.isArray(v.notes) ? v.notes : []).map(n => [v, n]))) {
    const x = typeof n === 'string' ? { t: n } : n && typeof n === 'object' && typeof n.t === 'string' ? n : null;
    if (!x || x.t === head || (lead && v !== lead && !x.e) || /^(loading|please wait)\b/i.test(x.t)) continue;
    const had = lines.get(x.t);
    if (!had || (x.e && !had.e)) lines.set(x.t, { t: x.t, e: !!x.e, f: Number(x.f) || 0 });
  }
  const notes = [...lines.values()];
  const form = formOf({ head, notes, fields: ask, buttons: buttons.map(b => ({ ...b, main: false })) });
  form.fields = form.fields.map(f => ({ ...f, label: f.label || (f.kind === 'email' ? 'Email' : f.kind === 'password' ? 'Password' : f.kind === 'code' ? 'Code' : '') }));
  let main = false;
  form.buttons = form.buttons.map(b => { const m = !main && MAIN.test(b.text); if (m) main = true; return { ...b, main: m }; });
  return form;
}
// Run on a frame's own element, in the page that holds it: false when the page hides it (itself or what it is in).
const SHOWN = String.raw`function () {
  if (getComputedStyle(this).visibility !== 'visible') return false;
  for (let p = this, k = 0; p && p.nodeType === 1 && k < 40; p = p.parentElement || (p.getRootNode && p.getRootNode().host), k++) {
    const s = getComputedStyle(p);
    if (s.display === 'none' || Number(s.opacity) < 0.05) return false;
  }
  return true;
}`;
// Apple's frames that are shown just now ({id, x, y, w, h}, where each is on the page), the outer first.
async function signinFrames(it) {
  let tree; try { tree = (await it.cdp.send('Page.getFrameTree')).frameTree; } catch { return []; }
  const kids = (n) => (n.childFrames || []).flatMap(c => [c, ...kids(c)]);
  const out = [];
  for (const c of kids(tree).slice(0, 8)) {
    const f = c.frame || {};
    if (!SIGNIN_FRAME.test(hostOf(f.url))) continue;
    try {
      const owner = await it.cdp.send('DOM.getFrameOwner', { frameId: f.id });
      const q = ((await it.cdp.send('DOM.getBoxModel', { backendNodeId: owner.backendNodeId })).model || {}).content || [];
      if (!(q[2] - q[0] > 4 && q[5] - q[1] > 4)) continue;
      // (A frame with a size can still be one Apple hides: its sign-in frame is, until the address has been taken, and
      // nothing inside a frame can tell. Its boxes would be asked for beside the ones that are shown: two Emails, 2026-12-12.)
      let shown = true;
      try {
        const o = (await it.cdp.send('DOM.resolveNode', { backendNodeId: owner.backendNodeId })).object;
        const r = await it.cdp.send('Runtime.callFunctionOn', { objectId: o.objectId, functionDeclaration: SHOWN, returnByValue: true });
        if (r && !r.exceptionDetails && r.result && r.result.value === false) shown = false;
      } catch {}
      if (shown) out.push({ id: f.id, x: q[0], y: q[1], w: q[2] - q[0], h: q[5] - q[1] });
    } catch {}
  }
  return out.slice(0, 4);
}
// Run in one frame's world of our own (made again when the frame has moved on).
async function inFrame(it, frameId, expression) {
  if (!it.worlds) it.worlds = new Map();
  for (let k = 0; k < 2; k++) {
    try {
      let ctx = it.worlds.get(frameId);
      if (!ctx) { ctx = (await it.cdp.send('Page.createIsolatedWorld', { frameId, worldName: 'tesflix-form' })).executionContextId; it.worlds.set(frameId, ctx); }
      const r = await it.cdp.send('Runtime.evaluate', { expression, contextId: ctx, returnByValue: true });
      if (!r.exceptionDetails) return (r.result || {}).value;
    } catch {}
    it.worlds.delete(frameId);
  }
  return null;
}
const formSig = (f) => JSON.stringify([f.head, f.fields.map(x => [x.label, x.kind]), f.buttons.map(b => b.text), f.notes]);
async function readForm(it, again = false) {
  it.usedAt = it.formAt = Date.now();
  if (signedOf(await evalIn(it, SIGNED).catch(() => '')).signedIn === true) { await signedNow(it); return { signedIn: true, form: EMPTY_FORM }; }
  const frames = await signinFrames(it);
  // (The dialog closed without a sign-in: opened again, as the live picture's look does.)
  if (!frames.length) { it.shut = (it.shut || 0) + 1; if (it.shut >= 2) { it.shut = 0; await evalIn(it, AUTH_ON).catch(() => {}); } return { signedIn: null, form: EMPTY_FORM }; }
  it.shut = 0;
  const parts = [];
  it.tags = [];
  for (const [k, f] of frames.entries()) {
    let v = null; try { v = JSON.parse(await inFrame(it, f.id, FORM_IN(k * 20))); } catch {}
    if (!v || !SIGNIN_FRAME.test(String(v.h || ''))) continue;
    parts.push(v);
    it.tags.push({ from: k * 20, to: Number(v.n) || k * 20, frame: f.id });
  }
  const form = appleFormOf(parts);
  // (Apple's choice of how to sign in: by password, pressed here, so the next thing asked for is the password.)
  const by = !again && !form.fields.length && form.buttons.find(b => BY_PASSWORD.test(b.text.trim()));
  if (by) {
    const b = await taggedAt(it, by.i);
    if (b) { await press(it, b.x, b.y); for (let k = 0; k < 8; k++) { await sleep(500); const r = await readForm(it, true); if (r.signedIn || r.form.fields.length) return r; } }
  }
  it.lastSig = formSig(form);
  return { signedIn: null, form };
}
// A box or button FORM_IN marked: where it is on the page (its frame's place added), brought into view first.
async function taggedAt(it, i) {
  i = Number(i) | 0;
  const t = (it.tags || []).find(x => i > x.from && i <= x.to);
  const f = t && (await signinFrames(it)).find(x => x.id === t.frame);
  if (!f) return null;
  let v = null; try { v = JSON.parse(await inFrame(it, f.id, `(() => { const e = document.querySelector('[data-tc-i="${i}"]'); if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2, one: e.hasAttribute('data-tc-d') }); })()`)); } catch {}
  return v ? { x: f.x + v.x, y: f.y + v.y, one: !!v.one, frame: f.id } : null;
}
/** Where this person's sign-in has got to: {signedIn, form}. Starts their tab, and Apple's dialog in it, if they aren't up.
 *  (Not the live picture's signin(): that one answers as status().) */
export async function signIn() {
  const it = await start(instance(uidNow()));
  if (it.filming) throw fail('Close what is playing to sign in.', 409, 'APPLETV_BUSY');
  await unpark(it);
  if (!it.dialog && await openDialog(it)) return { signedIn: true, form: EMPTY_FORM };
  return readForm(it);
}
/** Enter what the person typed into Apple's boxes (`fields`: {box number: text}) and press a button (`press`: its number).
 *  Answers as signIn(), once Apple has answered (8 s at most). */
export async function signInDo({ fields = {}, press: which = 0 } = {}) {
  const it = await start(instance(uidNow()));
  if (it.filming) throw fail('Close what is playing to sign in.', 409, 'APPLETV_BUSY');
  await unpark(it);
  // (The dialog went meanwhile: its first step is shown again, and nothing typed goes into a step it wasn't meant for.)
  if (!it.dialog) return (await openDialog(it)) ? { signedIn: true, form: EMPTY_FORM } : readForm(it);
  it.usedAt = it.formAt = Date.now();
  const before = it.lastSig;
  let went = false, typed = false;
  for (const [i, text] of Object.entries(fields || {}).slice(0, 7)) {
    if (typeof text !== 'string' || !text || text.length > 200) continue;
    const box = await taggedAt(it, i);
    if (!box) continue;
    // A tap on the box, as a finger would (it takes the focus in its own frame), what it held selected, then the
    // text a key at a time: a whole word put in at once is taken for a robot's by some sign-ins. A code's one-digit
    // boxes move on by themselves as each digit goes in.
    await press(it, box.x, box.y);
    await inFrame(it, box.frame, `(() => { const e = document.querySelector('[data-tc-i="${Number(i) | 0}"]'); if (e) { e.focus(); try { e.select(); } catch {} } return true; })()`);
    let at = 0;
    for (const ch of box.one ? text.replace(/[\s-]/g, '') : text) { // (a whole code into its row of boxes, a digit each)
      // (Each digit into its own box: Apple's row moves on by itself, and where it doesn't, the next box is given the keys.)
      if (box.one) await inFrame(it, box.frame, `(() => { const e = document.querySelector('[data-tc-d="${at++}"]'); if (e && document.activeElement !== e) e.focus(); return true; })()`);
      await it.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', text: ch, unmodifiedText: ch, key: ch }).catch(() => {});
      await it.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch }).catch(() => {});
      await sleep(35 + Math.round(Math.random() * 45));
    }
    if (box.one) went = true;
    typed = true;
    await sleep(150);
  }
  if (which) { const b = await taggedAt(it, which); if (b) await press(it, b.x, b.y); }
  else if (typed && !went) for (const [method, params] of inputOf({ t: 'key', k: 'Enter' })) await it.cdp.send(method, params).catch(() => {}); // (nothing of Apple's to press: Enter, as on a keyboard)
  // Apple's answer: its next step, a line saying what was wrong, or the sign-in done.
  let r = null;
  for (let k = 0; k < 16; k++) {
    await sleep(500);
    if (k < 2) continue;
    r = await readForm(it);
    if (r.signedIn || (it.lastSig !== before && (r.form.fields.length || r.form.buttons.length || r.form.notes.length))) break;
  }
  return r || readForm(it);
}

// ---- Playing one title --------------------------------------------------------------------------
/** The address of a title to try: the first show or film on Apple TV+'s own page, else on tv.apple.com's front page. */
export async function first() {
  const it = await start(instance(uidNow()));
  if (it.filming || !browser.mayTake(it.b, 'appletv')) throw fail('Close what is playing first.', 409, 'APPLETV_BUSY'); // (a test of the owner's: never over another service being seen or heard)
  await unpark(it);
  for (const page of [PLUS, START]) {
    await go(it, page, 1500);
    for (let i = 0; i < 20; i++) { // (up to about 10 s for the page to draw its shelves)
      const url = titleUrl(await evalIn(it, FIRST).catch(() => ''));
      if (url) return { id: url };
      await sleep(500);
    }
  }
  // (Signed in, Apple TV's pages are laid out differently and no title was found on them, on the first real try
  // 2026-12-07. What links the page did have is noted for the logs, in counts only, and a title of Apple's own that is
  // known to be there is tried, so the test still says what size Apple plays at.)
  const seen = await evalIn(it, LINKS).catch(() => '');
  log.fail({ svc: 'appletv', op: 'find a title', error: 'no show or movie link on Apple TV’s pages; a known title is tried', detail: String(seen || '').slice(0, 300) });
  return { id: KNOWN, guess: true };
}
const KNOWN = `${TV}/us/show/bad-monkey/umc.cmc.2qoep59s6qukjonprttysfs8x`;
// Run in tv.apple.com's page: how many links it has of each kind (the first part of each address), and no more than that.
const LINKS = String.raw`(() => { ${DEEP}
  const n = {}; let all = 0;
  for (const a of deep('a[href]', 2000)) { let u; try { u = new URL(a.href, location.href); } catch { continue; } all++; const p = u.pathname.split('/').filter(Boolean), k = u.hostname === 'tv.apple.com' ? (/^[a-z]{2}$/.test(p[0] || '') ? 'cc/' + (p[1] || '') : (p[0] || '')) : 'other'; n[k] = (n[k] || 0) + 1; }
  return location.pathname.slice(0, 60) + ' links ' + all + ': ' + Object.entries(n).sort((x, y) => y[1] - x[1]).slice(0, 8).map(([k, v]) => k.slice(0, 16) + '=' + v).join(', ');
})()`;

/** Open one title in this person's tab, press its play control and wait for its picture. Returns {ok, w, h, id} (the playing resolution, and Apple's id for the title). */
export async function open(id, named = '') {
  const url = titleUrl(id);
  if (!url) throw fail('That isn’t an Apple TV title.', 400, 'APPLETV_TITLE');
  const timed = log.timer('appletv', 'title first picture');
  let it = null;
  try {
    it = await start(instance(uidNow()));
    it.opening = true; // (a read of the catalogue going on behind stops at once: the tab is the title's now)
    it.held = 0;
    clearTimeout(it.parking);
    if (it.endFilm) it.endFilm();
    it.parked = false;
    await browser.use(it.b, 'appletv');
    it.usedAt = Date.now();
    await it.cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => {}); // (the picture fills the pretend screen itself, whatever shape the page was browsed at)
    timed.step('browser ready');
    // (The page before is marked, so the title's own page is known from it by more than its address: the same title opened
    //  again has the same one, and the page before can still be showing for a moment after the new one is asked for.)
    await evalIn(it, LEFT).catch(() => {});
    const t0 = Date.now(), since = () => Date.now() - t0;
    await go(it, url, 500);
    let w = watchOf(''), last = {}, there = false, pressedAt = 0, offerAt = 0;
    while (since() < 47000) { // (up to about 45 s: the page, then the player, load)
      // (Nothing on the page before is believed: a title played there before may still be playing.)
      const at = await evalIn(it, HERE).catch(() => '');
      if (!newPage(at)) { await sleep(250); continue; }
      w = watchOf(await evalIn(it, WATCH).catch(() => ''));
      if (w.has && w.playing) break;
      if (since() > 7000 && w.out) { // (Apple's sign-in where the title should be: its front page is asked whether the sign-in is over)
        await go(it, START, 1500);
        if (await lookSigned(it) === false) throw fail('Apple signed you out of Apple TV.', 401, 'APPLETV_SIGNED_OUT');
        throw fail('Apple TV didn’t start this title. Try again.', 502, 'APPLETV_NO_PICTURE');
      }
      // (Play is looked for every half second on the title's own page and pressed as soon as it is there; pressed again only
      //  after about 3 s with no picture, since a second press too soon can pause what the first started.)
      if (!w.has && Date.now() - pressedAt >= 3000) {
        const on = onTitle(at, url, since());
        if (on && !there) { there = true; timed.step('title page'); }
        let p = {};
        if (on) { try { p = JSON.parse(await evalIn(it, PLAY)) || {}; } catch {} last = p; }
        // (Apple's page can show an offer for a moment before it knows who is signed in: only one seen on every look for
        //  about 3 s, on the title's own page, is taken for the answer.)
        offerAt = on && p.offer ? offerAt || Date.now() : 0;
        if (heldFor(offerAt, Date.now(), OFFER_FOR)) throw fail('Apple is offering this Apple Account a trial or a subscription where Play would be. Apple TV needs its own subscription to play this.', 402, 'APPLETV_NO_PLAN');
        if (Number.isFinite(p.x) && Number.isFinite(p.y)) { await sleep(300); await press(it, p.x, p.y); if (!pressedAt) timed.step('Play pressed'); pressedAt = Date.now(); }
      }
      await sleep(500);
    }
    if (!(w.has && w.playing)) { log.fail({ svc: 'appletv', op: 'play a title', error: 'no picture came', detail: `${there ? '' : 'title page not seen; '}play control ${last.none ? 'not found' : pressedAt ? 'pressed' : 'not looked for'}; main buttons: ${(Array.isArray(last.caps) ? last.caps : []).map(t => String(t).slice(0, 40)).join(' | ') || 'none seen'}` }); throw fail('Apple TV didn’t start this title. Try again.', 502, 'APPLETV_NO_PICTURE'); }
    timed.step('picture');
    // (It begins small and sharpens within a few seconds: waited for until its height stops growing, at most 8 s, so what is
    //  reported is what it settles at. Not for 1080 lines: Chrome on Linux is given about 864×432 and never gets them.)
    const hs = [w.h];
    for (let i = 0; i < 16 && !settled(hs); i++) { await sleep(500); const n = watchOf(await evalIn(it, WATCH).catch(() => '')); if (n.has) w = n; hs.push(n.has ? n.h : 0); }
    timed.step('size settled');
    it.info = infoOf(await evalIn(it, INFO).catch(() => ''), named);
    it.now = umcOf(url); it.grows = null; it.lateFor = ''; it.ending = null; it.usedAt = Date.now(); seen(it, true);
    timed.end();
    return { ok: true, w: w.w, h: w.h, id: it.now };
  } catch (err) { timed.fail(err); throw err; }
  finally { if (it) it.opening = false; }
}
/** The title being played (by Apple's id for it), as the player's item details show it: {} when none is known. */
export function info(id) { const it = inst.get(uidNow()); return it && it.now && it.now === String(id) && it.info ? it.info : {}; }
// A paused title is kept (not let go after the recording ends) until the tab itself is let go.
const held = (it) => !!it.held && Date.now() - it.held < IDLE;
const playingNow = (id) => { const it = inst.get(uidNow()); if (!it || !it.cdp || !it.now || it.now !== String(id)) throw fail('Open the title first.', 409, 'APPLETV_IDLE'); it.usedAt = Date.now(); return it; };
/** How the player should treat the title: with its length and the place it is at, once its player says them; else live. */
export async function timing(id) {
  const it = inst.get(uidNow());
  if (!it || !it.cdp || it.now !== String(id)) return { live: true, duration: 0, viewOffset: 0 };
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
/** The player was closed: the title stops and the tab is put away. */
export function leave() { const it = inst.get(uidNow()); if (!it) return; it.now = ''; it.held = 0; park(it, true); }

let fallback = '', fallbackAt = 0; // (the way of recording that worked, once one has had to be given up, and when)
// What a recording does first, for the vehicle's player (stream) or a multi-view's tile (hold), in one place: any recording
// before it ended, the title moved to `want` once its player says where it is, the page given over to the picture, and
// played. `rec` is the recording's: {tile (a multi-view's), cut() (the title taken from it: another recording, the tab put
// away or let go), bind(end) (what else ends it), ended() (what goes with it), gone() (its asker went meanwhile)}. Answers
// {at, end, over()} (end: the page put back, nothing recorded, the title let go a little later unless asked for again), or
// null when it was ended meanwhile. While a tile has the tab (`it.tile`, said at once) a recording for a screen is refused.
const QUIET_TIMER = { step() {}, end() {}, fail() {} };
const inTile = () => fail('Apple TV is playing in the multi-view.', 409, 'IN_TILE');
async function prepare(it, rec, want, timer = QUIET_TIMER) {
  if (!rec.tile && it.tile) throw inTile();
  if (rec.tile) it.tile = true;
  try {
    clearTimeout(it.parking);
    await browser.use(it.b, 'appletv');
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
      it.usedAt = Date.now();
      it.filming = false;
      // (Nothing asked for again within a little while, a change of quality or a reconnection: the title is let go.)
      clearTimeout(it.parking); it.parking = setTimeout(() => { if (!it.filming && !held(it)) { it.now = ''; park(it, true); } }, 25000); it.parking.unref();
    };
    const cut = (why) => { end(); rec.cut(why); };
    // (Recorded from the place asked for, with its length, once its player says them; else live.)
    let at = await moves.whereSoon(it);
    if (at.dur > 0 && want >= 0 && Math.abs(want - at.t) > 4 && want < at.dur - 1) at = { ...at, ...(await moves.seek(it, want).catch(() => ({}))) };
    await moves.backToLive(it, it.now, at);
    if (rec.gone()) { end(); return null; } // (the vehicle went while the place was found)
    it.held = 0;
    rec.bind(end);
    it.filming = true;
    const full = await it.cdp.send('Runtime.evaluate', { awaitPromise: true, returnByValue: true, expression: STAGE_ON }).then(r => !!(r.result || {}).value, () => false);
    if (over) return null;
    if (!full) { end(); throw fail('Apple TV’s picture couldn’t be shown. Try again.', 502, 'APPLETV_STAGE'); }
    it.endFilm = cut;
    if (!rec.tile) unwatch = endWatch(it, () => moves.where(it), cut);
    await evalIn(it, NO_TIPS).catch(() => {});
    await moves.play(it, true); // (it was paused, and is asked for again from there)
    timer.step('picture framed');
    return { at, end, over: () => over };
  } catch (err) {
    // (A tile that didn't take it: and a recording that ended as it began, which left the page to the tile, put back too.)
    if (rec.tile) { it.tile = false; if (!it.endFilm) { if (it.cdp) it.cdp.send('Runtime.evaluate', { expression: STAGE_OFF }).catch(() => {}); it.filming = false; } }
    throw err;
  }
}

/** A multi-view's tile takes the title open in the tab (`id`, as open() answered it; lib/multiview/services.js): readied as
 *  a recording is (prepare), from second `at` when it is a number, and kept so, paused or playing, until release(). `lost()`:
 *  the title was taken from it. Answers what the tile records and steers it by. */
export async function hold({ id, at: want, lost = () => {} } = {}) {
  const it = inst.get(uidNow());
  if (!it || !it.cdp || !it.now || it.now !== String(id)) throw fail('Open the title first.', 409, 'APPLETV_IDLE');
  const film = await prepare(it, { tile: true, cut: (why) => lost(why), bind: () => {}, gone: () => false }, Number(want));
  if (!film) throw fail('Apple TV stopped.', 409, 'APPLETV_IDLE');
  const i = info(id);
  return { display: it.display, sink: it.sink, size: { ...PIXELS }, at: { t: Number(film.at.t) || 0, dur: Number(film.at.dur) || 0 }, live: !(film.at.dur > 0), title: i.title || '', art: i.art || '',
    where: async () => ({ ...(await moves.where(it)), title: info(id).title || '' }),
    play: async (on) => { it.held = on ? 0 : Date.now(); await moves.play(it, on); }, seek: (t) => moves.seek(it, t),
    release: async () => film.end() };
}

/** Has the title that was recorded finished (lib/seek.js endingOf)? {over}: asked by the player as its recording ends. */
export function finished() { const it = inst.get(uidNow()); return { over: !!(it && it.ending && it.ending.over) }; }
/** Record what the tab is playing to the vehicle's player (fragmented MP4, picture and sound). Always live. */
export async function stream(req, res, id) {
  const it = inst.get(uidNow());
  if (!it || !it.cdp || !it.now || it.now !== String(id)) throw fail('Open the title first.', 409, 'APPLETV_IDLE');
  const firstPicture = log.timer('appletv', 'recording first picture');
  // Apple's web player gives this browser about 864×432 (standard definition, seen 2026-12-07), so the recording is
  // never taller than 480: anything more would only make an SD picture bigger, and cost the vehicle's data for it.
  const q = Number(req.query.q), h = Math.min(TOP, PIXELS.h, HEIGHTS.includes(q) ? q : PIXELS.h);
  let enc = null;
  const film = await prepare(it, {
    cut: () => { if (!res.headersSent && !res.destroyed) res.status(409).json({ error: 'Stopped' }); else if (!res.destroyed) res.end(); },
    bind: (end) => res.on('close', end), gone: () => res.destroyed,
    ended: () => { if (enc) { const e = enc; try { e.kill('SIGTERM'); } catch {} setTimeout(() => { try { e.kill('SIGKILL'); } catch {} }, 3000).unref(); } },
  }, Number(req.query.t), firstPicture);
  if (!film) return;
  const { at, end } = film, over = film.over;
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
      res.status(200).set({ 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no', 'X-Video': `appletv:${encoder}`, 'X-Live': at.dur > 0 ? '0' : '1', 'X-Dvr': '0', 'X-Behind': '0', 'X-Duration': String(at.dur || 0), 'X-Start': String(at.dur > 0 ? at.t : 0), 'X-Height': String(h), 'X-Realtime': '1' });
      res.write(chunk);
      tap(req, res, chunk, me.stdout); // (a rear screen following this vehicle's front: lib/mirror.js)
      me.stdout.pipe(res);
    });
    me.on('close', (code) => {
      if (over()) return;
      const next = encoder === 'h264_vaapi' ? 'h264_vaapi:qp' : 'libx264';
      if (!sent && encoder !== 'libx264') { console.warn(`Apple TV: ${encoder} didn’t start (${said.trim().split('\n').pop().slice(0, 160)}); trying ${next}.`); fallback = next; fallbackAt = Date.now(); return record(next); }
      if (code && said) console.warn(`Apple TV: ${said.trim().split('\n').pop().slice(0, 200)}`);
      end();
      if (!res.headersSent && !res.destroyed) res.status(502).json({ error: 'Apple TV’s picture didn’t come. Try again.', ref: log.fail({ svc: 'appletv', op: 'title', error: `the recording ended with no picture sent (${encoder})`, detail: said.trim().split('\n').pop() }) }); else if (!res.destroyed) res.end();
    });
  };
  if (fallback && Date.now() - fallbackAt > 30 * 60e3) fallback = '';
  record(fallback || (['h264_vaapi', 'h264_nvenc'].includes(settings.encoder) ? settings.encoder : 'libx264'));
}

// ---- The catalogue as data, for TesFlix's own pages of it (lib/appletv-home.js) ------------------
// Apple TV's page asks its own service for what to show; the same is asked from inside the page, with its own
// sign-in, while the tab is on tv.apple.com. Nothing is played and the person's screen and sound aren't taken for
// it (once only, to see how the page asks, and never from another service in use: readCanvas). What is read is kept a short while per person, and read again behind when it gets on, so the page opens at
// once and still freshens. The tab is put away again after half a minute, as after anything else.
const BROWSE_FOR = 5 * 60e3;   // what was read is fresh for this long
const BROWSE_OLD = 90 * 60e3;  // …and still shown, while it is read again behind, for this long

// Busy with something a read must not disturb: a title opening, open or recording, the sign-in dialog, someone on the live picture.
const busy = (it) => !!(it.opening || it.filming || it.now || it.dialog || it.viewers.size);
// Where a read is made when the page showing hasn't asked Apple's service anything: Apple TV's own search page, which asks
// for its shelves from inside the page as it is scrolled (lib/appletv-home.js FIND; tv.apple.com's front page comes drawn by
// Apple's server and asks nothing, seen 2026-12-07).
const READ_AT = `${TV}/search`;
// Apple's page asks its service only while it is drawn, and Chrome draws only the tab in front: behind another of the
// person's services it asks nothing, however long it is left (lib/appletv-home.js). The parameters it asked with are kept
// beside the person's note whenever it is seen asking, and every read is made with them when the page itself has asked
// nothing, so a read needs neither the screen nor a particular page of Apple's. Learnt again when Apple refuses them.
const askFile = (uid) => path.join(browser.dirOf(uid), 'appletv-ask');
const askKept = (it) => { if (it.ask === undefined) { try { it.ask = paramsOf(fs.readFileSync(askFile(it.uid), 'utf8')); } catch { it.ask = ''; } } return it.ask; };
function askKeep(it, q) {
  q = paramsOf(q);
  if (q === askKept(it)) return;
  it.ask = q;
  try { if (q) { fs.mkdirSync(browser.dirOf(it.uid), { recursive: true }); fs.writeFileSync(askFile(it.uid), q); } else fs.rmSync(askFile(it.uid), { force: true }); } catch {}
}
browser.onUsing('appletv', (uid) => { const it = inst.get(uid); return !!it && busy(it); }); // (another service's read may take the screen from Apple TV only when it is idle)
// `parse`: the reader of what the script hands back (homeOf, shelfOf, roomOf).
async function readCanvas(it, js, parse = homeOf) {
  if (busy(it)) return null;
  it.usedAt = Date.now();
  const t0 = Date.now();
  let at = ''; try { at = String(await evalIn(it, 'location.hostname + location.pathname')).toLowerCase(); } catch {}
  // (Put away on PARKED, a page of tv.apple.com's own, with the parameters kept: asked from there, with no page load, and
  //  the tab stays put away. Anything but Apple's answer there and the search page is opened, as before, and nothing kept
  //  is thrown away for it: Apple's service answering from that page is a guess, not yet seen on the server.)
  let stay = it.parked && `https://${at}` === PARKED && !!askKept(it);
  if (!stay && (it.parked || at.split('/')[0] !== 'tv.apple.com')) { it.parked = false; await go(it, READ_AT, 1500); }
  let up = false;
  for (let i = 0; i < 30; i++) { // (up to about 12 s for the page to have asked its service once)
    if (busy(it)) return null;
    const raw = await evalIn(it, withAsk(js, askKept(it))).catch(() => null), d = parse(raw), why = d ? null : whyOf(raw);
    // (What the last try found is kept for the Admin page, should the read come to nothing: factsOf.)
    it.lastRead = { ...(d ? { why: 'read' } : why || { why: raw == null ? 'page didn’t answer' : 'not Apple’s answer' }), kept: !!askKept(it), ms: Date.now() - t0 };
    if (d) { askKeep(it, await evalIn(it, ASKED_JS).catch(() => '') || askKept(it)); return d; } // (the page's own, when it asked: kept for the next read)
    if (stay) { stay = false; it.parked = false; await go(it, READ_AT, 1500); continue; }
    if (why && why.why === 'answered' && (why.s === 401 || why.s === 403) && !why.own && askKept(it)) { askKeep(it, ''); continue; } // (Apple refuses what was kept: learnt again from the page. A 404 is only a row or room that is gone. Seen 2026-12-08: a made-up key was taken, so this is for a change of Apple's)
    if (i === 3 && !/\/search$/.test(String(await evalIn(it, 'location.pathname').catch(() => '')))) await go(it, READ_AT, 1500); // (this page asks nothing: the search page does)
    // (Nothing kept yet and the page behind another service's: brought up to be drawn, once, if that service is idle.)
    if (i >= 4 && !up && why && why.why === 'asked nothing' && why.hid && browser.mayTake(it.b, 'appletv')) { up = true; await browser.use(it.b, 'appletv'); }
    await sleep(400);
  }
  return null;
}
// Continue Watching, as Apple's signed-in front page draws it (lib/appletv-home.js UPNEXT_JS): a page load of Apple's,
// made only after a fresh read of the catalogue (upNextBehind). null when it couldn't be read (what was read before is kept then).
async function readUpNext(it) {
  if (busy(it)) return null;
  it.parked = false; it.usedAt = Date.now();
  await go(it, START, 1000);
  let drawn = 0, out = 0;
  for (let i = 0; i < 16; i++) { // (up to about 8 s: the page comes drawn by Apple's server, its rows in a second or three)
    if (busy(it)) return null;
    // (Signed out, the front page still has rows, a visitor's, and its header a Sign In: said for two seconds, the sign-in
    //  Apple ended is let go and the person told, as lookSigned() does.)
    const s = signedOf(await evalIn(it, SIGNED).catch(() => ''));
    if (s.signedIn === false) { if (++out >= 4) { seen(it, false); return null; } await sleep(500); continue; }
    out = 0;
    const r = upNextOf(await evalIn(it, UPNEXT_JS).catch(() => null));
    if (r && r.items.length) { await learnWho(it); return r.items; } // (Apple's signed-in front page: its account menu names the profile, for Settings)
    if (r && r.drawn && ++drawn >= 4) { await learnWho(it); return []; } // (its rows drawn for a while, and none of episodes: there is no such row. The name is read here too: it was only where there was one, and stayed unread for an account with nothing to continue)
    await sleep(500);
  }
  return drawn ? [] : null;
}
// Signed in as far as is known; looked at in the person's tab when nothing is noted (the first time after this
// version, or after a sign-in elsewhere).
async function signedInNow() {
  if (kept()) return true;
  const s = await check().catch(() => null);
  return !!s && s.signedIn === true;
}
// One read of the tab at a time (there is the one tab): `fn` is run once the one before it is done.
async function oneRead(it, fn) {
  while (it.reading) await it.reading.catch(() => {});
  it.reading = (async () => fn())();
  try { return await it.reading; } finally { it.reading = null; }
}
const EMPTY = { featured: [], rows: [], upNext: [] };
const has = (d) => !!d && (d.featured.length > 0 || d.rows.length > 0);
// Nothing could be read and nothing is kept: said as `wait` (the page asks again by itself, and never shows it as an empty
// Apple TV), and noted for the Admin page when no title is the reason, at most once in five minutes for a person.
async function unread(it) {
  if (!busy(it) && Date.now() - (it.unreadAt || 0) > 5 * 60e3) {
    it.unreadAt = Date.now();
    const s = signedOf(await evalIn(it, SIGNED).catch(() => ''));
    log.fail({ svc: 'appletv', op: 'catalogue', error: 'Apple TV: catalogue empty', detail: factsOf(it, s) }); // (the same title every time: lib/tickets.js keeps one ticket for it, the facts go with each time)
  }
  return { ...EMPTY, wait: true };
}
// What the Admin page is told of a read that came to nothing, on one line: how long the browser had been up, the page the
// tab was on (its path: tv.apple.com's carry no tokens), whether Apple's page had asked its own service and how that went,
// and what the page said of the sign-in. Fixed words and numbers only, never anything the page shows.
export function factsOf(it, s) {
  const r = it.lastRead || {}, sec = (ms) => `${Math.round(ms / 1000)} s`;
  const up = it.b && it.b.at ? sec(Date.now() - it.b.at) : 'not known';
  const where = it.parked ? 'tab put away' : `tab on ${String(s.page || '').slice(0, 60) || 'a page not Apple TV’s'}${r.hid ? ', behind another service’s' : ''}`;
  const asked = r.own ? `yes (${r.os || 'no status'})${r.why === 'answered' ? `, asked again from it: ${r.s}` : r.why === 'no key' ? ', with no key in it' : ''}`
    : r.why === 'asked nothing' ? `no (${r.n} requests in all)` : r.why === 'answered' ? `no; asked with the kept parameters: ${r.s}` : `not known (${r.why || 'no read made'})`;
  return `browser up ${up}; ${where}; Apple’s page asked its service: ${asked}; parameters kept: ${r.kept ? 'yes' : 'no'}; tried for ${sec(r.ms || 0)}; sign-in: ${s.hint}`;
}

// Continue Watching is read after the catalogue, behind (readUpNext: a load of Apple's front page, about 2 s, where the
// channel takes about 0.6), so the page opens on the catalogue at once; it is kept with it. It is also where a sign-in Apple
// has ended is noticed, so it is read after every fresh read of the catalogue, one read at a time as any other. While it is
// under way the page is told `upNextComing`, and asks once more (`browse(false, {upNext: true})`), answered when it is read.
const cwBy = (it) => (it.browsed && it.browsed.data.upNext) || [];
function upNextBehind(it) {
  if (it.upNexting || busy(it)) return it.upNexting;
  const timed = log.timer('appletv', 'Continue Watching', { start: it.b && it.b.at && Date.now() - it.b.at < 120e3 ? 'cold' : 'warm' });
  const p = oneRead(it, () => { timed.step('its turn'); return readUpNext(it); }).catch(() => null).then((items) => {
    timed.step('front page'); timed.end();
    if (!keptBy(it.uid)) { it.browsed = null; return; } // (Apple ended the sign-in: the person is told, lib/notices.js, and the page's next ask says so)
    if (items && it.browsed) it.browsed = { ...it.browsed, data: { ...it.browsed.data, upNext: items } }; // (null: not read, as while a title is opening; what was read before stays)
  }).finally(() => { if (it.upNexting === p) it.upNexting = null; });
  it.upNexting = p;
  return p;
}
const UPNEXT_WAIT = 12e3; // (the page's second ask is answered by then, read or not)

/** Apple TV's own page for this person: {signedIn: false} when they aren't signed in, else {signedIn: true, featured, rows,
 *  upNext, upNextComing?} (lib/appletv-home.js homeOf, the channel's parts joined; upNext: Continue Watching, upNextOf, as
 *  last read; upNextComing: it is being read just now). Never while a title is open or being recorded (what was read last is
 *  given then). `upNext`: the page asking again for Continue Watching only: {signedIn, upNext, upNextComing?}, once it is read. */
export async function browse(fresh = false, { upNext = false } = {}) {
  fresh = fresh || who.fresh(); // (pulled down to refresh)
  if (!(await signedInNow())) return { signedIn: false };
  const it = await start(instance(uidNow()));
  it.usedAt = Date.now();
  const coming = () => (it.upNexting ? { upNextComing: true } : {});
  if (upNext) {
    if (it.upNexting) await Promise.race([it.upNexting, sleep(UPNEXT_WAIT)]);
    if (!keptBy(it.uid)) return { signedIn: false };
    return { signedIn: true, upNext: cwBy(it), ...coming() };
  }
  const had = it.browsed, age = had ? Date.now() - had.at : Infinity;
  if (had && !fresh && age < BROWSE_OLD) {
    if (age > BROWSE_FOR && !it.reading && !busy(it)) browse(true).catch(() => {}); // (getting on: read again behind for next time)
    return { signedIn: true, ...had.data, ...coming() };
  }
  while (it.reading) await it.reading.catch(() => {});
  if (!kept()) { it.browsed = null; return { signedIn: false }; } // (Apple ended the sign-in, seen by the read waited for)
  const again = it.browsed;
  if (again && Date.now() - again.at < (fresh ? 20e3 : BROWSE_FOR)) return { signedIn: true, ...again.data, ...coming() };
  const data = await oneRead(it, async () => {
    // (Timed, step by step, for the Admin page's timings: `cold` is a read in a browser started in the last two minutes.
    //  Continue Watching is timed on its own, upNextBehind.)
    const timed = log.timer('appletv', 'catalogue', { start: it.b && it.b.at && Date.now() - it.b.at < 120e3 ? 'cold' : 'warm' });
    it.lastRead = null;
    let d = await readCanvas(it, CANVAS_JS);
    timed.step('channel');
    // (Apple's page loads the rest of its rows as it is scrolled: the channel's next part, asked with its token. Twice at most.)
    for (let i = 0; d && d.next && i < 2; i++) {
      const more = await readCanvas(it, canvasJs(d.next));
      if (!more) break;
      d = joinHome(d, more);
    }
    if (!has(d)) return (it.browsed || {}).data || await unread(it);
    timed.step('more rows'); timed.end();
    const out = { featured: d.featured, rows: d.rows, upNext: cwBy(it) };
    it.browsed = { at: Date.now(), data: out };
    return out;
  });
  upNextBehind(it);
  return { signedIn: true, ...data, ...coming() };
}

// More of one row, and the titles of a room, kept a while per person as the page is.
const kept1 = (map, key) => { const k = map && map.get(key); return k && !who.fresh() && Date.now() - k.at < BROWSE_FOR ? k.data : null; };
const keep1 = (map, key, data) => { map.set(key, { at: Date.now(), data }); if (map.size > 40) map.delete(map.keys().next().value); };

/** The next titles of one of Apple's rows (its id, and the token Apple gave for the rest of it): {signedIn, kind, items, next}.
 *  `items` is empty, and `next` the same token, when it can't be read just now (a title is open or recording). */
export async function row(shelf, next) {
  shelf = shelfIdOf(shelf); next = tokenOf(next);
  if (!shelf || !next) throw fail('That isn’t a row of Apple TV’s.', 400, 'APPLETV_ROW');
  if (!(await signedInNow())) return { signedIn: false };
  const it = await start(instance(uidNow()));
  it.usedAt = Date.now();
  const key = `${shelf} ${next}`, map = it.more || (it.more = new Map());
  const had = kept1(map, key);
  if (had) return { signedIn: true, ...had };
  const d = await oneRead(it, () => readCanvas(it, SHELF_JS(shelf, next), shelfOf));
  if (!d) return { signedIn: true, kind: '', items: [], next };
  keep1(map, key, d);
  return { signedIn: true, ...d };
}

/** One of Apple TV's rooms (its id) as one grid of titles: {signedIn, title, items}. */
export async function room(id) {
  id = roomIdOf(id);
  if (!id) throw fail('That isn’t one of Apple TV’s collections.', 400, 'APPLETV_ROOM');
  if (!(await signedInNow())) return { signedIn: false };
  const it = await start(instance(uidNow()));
  it.usedAt = Date.now();
  const map = it.rooms || (it.rooms = new Map());
  const had = kept1(map, id);
  if (had) return { signedIn: true, ...had };
  const d = await oneRead(it, () => readCanvas(it, ROOM_JS(id), roomOf));
  if (!d) throw fail('Apple TV didn’t answer. Try again.', 502, 'APPLETV_ROOM_READ');
  keep1(map, id, d);
  return { signedIn: true, ...d };
}

/** Titles Apple TV finds for these words: {signedIn, rows}. (Only the newest search is answered.) */
export async function search(q) {
  q = String(q || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!(await signedInNow())) return { signedIn: false };
  if (!q) return { signedIn: true, rows: [] };
  const it = await start(instance(uidNow()));
  it.usedAt = Date.now();
  const seq = it.searching = (it.searching || 0) + 1;
  while (it.reading) await it.reading.catch(() => {});
  if (seq !== it.searching) return { signedIn: true, rows: [], old: true }; // (typed on since)
  const data = await oneRead(it, async () => (await readCanvas(it, SEARCH_JS(q))) || { rows: [], busy: busy(it) });
  return { signedIn: true, rows: data.rows.filter(r => r.kind !== 'upnext' && r.kind !== 'rooms'), ...(data.busy ? { busy: true } : {}) }; // (busy: a title is open, and nothing was read: asked again later)
}

// ---- Signing out --------------------------------------------------------------------------------
// The sign-in lives in the person's Chrome profile for Apple TV (and in the copies the others began as), under apple.com
// and the Apple sites it uses: those cookies and that storage are taken out of each (lib/browser.js forget()), and the
// person's other sign-ins stay.
const SITES = ['apple.com', 'tv.apple.com', 'idmsa.apple.com', 'appleid.apple.com', 'account.apple.com'];
/** Apple TV is signed out for this person: their tab stops and Apple's cookies and storage leave their Chrome profile. */
export async function signOut() {
  const uid = uidNow(), it = inst.get(uid);
  if (it) stop(it);
  try { fs.rmSync(noteOf(uid), { force: true }); fs.rmSync(askFile(uid), { force: true }); } catch {}
  signins.forgetSeen(uid, 'appletv');
  await browser.forget(uid, SITES);
}
/** A friend who is switched off or declined: their Apple TV tab stops (lib/browser.js then removes their profile). */
export function forget(uid) { const it = inst.get(String(uid)); if (it) stop(it); }

/** What is run inside tv.apple.com's page, for the tests to check each is sound JavaScript. */
export const SCRIPTS = { SIGNED, WATCH, INFO, PLAY, FIRST, STAGE_ON, STAGE_OFF, AUTH_ON, AUTH_OFF, LINKS, ACCOUNT, WHERE: moves.WHERE, LEFT, HERE, FORM: FORM_IN(20) };
