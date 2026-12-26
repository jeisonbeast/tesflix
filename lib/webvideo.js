// Streaming services played the way Netflix is (lib/netflix.js): each person's own account in a tab of
// their one Chrome on the server (lib/browser.js), seen and steered through a live picture, signed in to
// from a phone, and the film recorded off the pretend screen for the vehicle's player. Nothing is
// decrypted or kept: Chrome's own protected player plays the film, as in any browser.
//
// One spec per service (lib/webservices.js) says where its pages are; nothing here knows a service by
// name. Its rows are read off its pages as drawn (links to its titles, grouped under the heading
// before them), so a service whose site changes falls back to its own page in the live picture.
import { kbpsFor } from './ffmpeg-args.js';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import * as config from './config.js';
import * as who from './who.js';
import * as browser from './browser.js';
import * as notices from './notices.js';
import * as log from './log.js';
import { tap } from './mirror.js';
import { soundEnv } from './browser.js';
import { DEEP, deep, endingOf, endWatch, grown, LENGTH, NO_TIPS, PLAYER_PROBE, seeker, unsure } from './seek.js';
import { subtitler } from './subtitles.js';
import { inputOf as baseInput, boxesOf, fitOf, formOf, filmArgs, labelOf, pinTries, SCRIPTS } from './netflix.js';
import * as pace from './pace.js';

const { settings } = config;
const { SCREEN, PIXELS } = browser;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const fail = (message, status = 502, code) => Object.assign(new Error(message), { status, code });
const IDLE = browser.IDLE; // (a service's Chrome is let go this long after it was last used: an hour, lib/browser.js)
const HOME_FOR = 5 * 60e3, HOME_OLD = 60 * 60e3;
const OPEN_MS = 25e3; // (opening a title, at most: the page asking waits 30 s, public/web.js begin)
const HEIGHTS = [1080, 720, 540, 480, 360]; // (540: what Paramount+ sends here, offered as its top; without it a 540p ask was recorded at 1080p)
const VIDEO = PIXELS;
let first = '', firstAt = 0; // (the way of recording that worked, once one has had to be given up, and when)

const isLocal = (h) => h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.lan') || h.endsWith('.internal') || !h.includes('.') || h.includes(':')
  || /^(127|10|0)\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h);
/** May this service's tab load this page? `top`: as the page itself (only the service's own hosts), else as a frame or a request inside it (anything but the server's own network). */
export function mayOpen(spec, url, top) {
  let u; try { u = new URL(String(url)); } catch { return false; }
  if (u.protocol === 'about:') return true;
  const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (top) return u.protocol === 'https:' && spec.hosts.test(h);
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return u.protocol === 'data:' || u.protocol === 'blob:';
  return !isLocal(h);
}
/** Signed in? From where the page is ({h: host, p: path, s: a "Sign in" button showing, c: the service's sign-in cookie is there}): true, false, or null when it can't be told. */
export function signedInAt(spec, v) {
  if (!v || !spec.hosts.test(String(v.h || ''))) return null;
  const at = `${v.h}${v.p || ''}`;
  if (spec.signedOut.test(at) || (spec.signButton && v.s) || (spec.authCookie && v.c === false)) return false;
  if (spec.signButton && (v.r !== 'complete' || (!(v.n > 3) && /^\/?$/.test(String(v.p || ''))))) return null; // (a front page with no "Sign in" button yet may only not have drawn)
  return spec.signedIn.test(at) ? true : null;
}
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A page's title as a film's name: the service's own name and "Watch …" taken off; '' when only the service's name is left. */
export function titleOf(spec, t) {
  const names = [spec.name, ...(spec.aka || [])];
  let s = String(t || '').replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (spec.titleCut) s = s.replace(spec.titleCut, '').trim(); // (a name as short as X's is in too many words to be looked for)
  else for (const n of names) s = s.replace(new RegExp(`\\s*[|\\-–—:]\\s*${reEsc(n)}.*$`, 'i'), '').replace(new RegExp(`^${reEsc(n)}\\s*[|\\-–—:]\\s*`, 'i'), '');
  s = s.replace(/^(watch|stream)\s+/i, '').replace(/\s+(online|full movie|full episodes?)$/i, '').trim();
  return names.some(n => n.toLowerCase() === s.toLowerCase()) ? '' : s.slice(0, 120);
}
/** Is this one of the service's titles, by its path on the service's own site? */
export const idOk = (spec, id) => typeof id === 'string' && id.length <= 400 && id.startsWith('/') && !id.startsWith('//') && !/[\s\\]/.test(id) && new RegExp(spec.link, 'i').test(id.split('?')[0]);
// Where the service's tab is, for a title being opened. `at` is host + path, `want` the title's path.
// ownAt: the title's own address, as asked or with what the service adds to it (a language before it, a name after it).
// catalogueAt: one of the service's own pages of many titles (its front page, spec.pages, its search). A Play there is
// another title's, so none is pressed there: a tab sent there while a title opened once started what its front page featured.
const pathOf = (at) => String(at || '').replace(/^[^/]*/, '').replace(/[?#].*$/, '').replace(/\/+$/, '') || '/'; // (a page's own address, without what it was asked: X's search for videos)
export const ownAt = (at, want) => { const p = pathOf(at), w = pathOf(want); return w !== '/' && (p === w || p.endsWith(w) || p.includes(w + '/')); };
export function catalogueAt(spec, at) {
  const p = pathOf(at), bare = p.replace(/^\/[a-z]{2}(-[a-z0-9]{2,3})?(?=\/|$)/i, '') || '/';
  const of = (u) => { try { return pathOf(new URL(u, spec.origin).pathname); } catch { return '/'; } };
  const pages = new Set(['/', of(spec.start), ...(spec.pages || []).map(x => of(x[2])), ...(spec.search ? [of(spec.search('x'))] : [])]);
  return pages.has(p) || pages.has(bare);
}
const clip = (s, n) => String(s || '').replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
// A title as a tile's screen-reader label says it ("Watch Superman. 1 of 7. 2 hours remaining…", "Cardinal Rated TV-MA Released 2017… Select for details"): just the name, without the hidden direction marks.
export const nameOf = (s) => clip(String(s || '').replace(/[\u200b-\u200f\u2066-\u2069]/g, '').split(/\.\s+\d+\s+of\s+\d+|\.\s+Row\s+\d+\s+of\s+\d+|,\s*Item\s+\d+\s+of\s+(?:\d+|many)/i)[0].replace(/(^|\s)new\s+(?:\w+\s+)?badge\s+/i, '$1')
  .split(/(?:^|\s+)(?:Rated\s|Released\s\d|Season\s\d+\s+Episode|Select for details|\d+\s+(?:hours?|minutes?)\b[^.]*remaining)/i)[0].replace(/^watch\s+/i, '').replace(/^number\s+\d+:\s*/i, ''), 120);
// A sign-in page's footer and side links (feedback, terms, sign-up) aren't steps of the sign-in. With no button of the step's own left,
// the phone's own Continue presses Enter in the box, as a keyboard would (Amazon's Continue is an unlabelled, see-through button).
// A password box's own Show or Hide (Crunchyroll's says only "SHOW", shown while the box has focus) isn't one either: pressed
// from the phone it made the page's box plain text and the phone's box, emptied, plain text too. Nor is its word in the box's label.
const NOT_A_STEP = /feedback|conditions|privacy|terms|cookie|help|learn more|sign[ -]?up|create (your|an)|new to|free trial|start your|passkey|security key|(show|hide)( the)? password|^(show|hide)$|^\(?edit\)?$|having trouble/i; // (a passkey can't be used from the server's browser)
// A step offering to send a link or code instead of a password (MyDisney's "confirm you're you"): its password way is taken, as a person would.
const PASSWORD_WAY = /^(enter|use|sign in with|log in with) (your |a |the )?password( instead)?$/i;
// A privacy/cookie prompt before the sign-in (HBO Max's "Legal Terms and Privacy"): agreed to, as in any browser.
const CONSENT_BTN = /^(i )?(agree|accept)( all| and continue| & continue| cookies| all cookies)?$/i, CONSENT_ABOUT = /terms|privacy|cookie|consent/i;
/** The phone's form from the page's (lib/netflix.js formOf): only the step's own buttons, and its main one by what it says. */
export const stepsOf = (form) => ({ ...form, fields: form.fields.map(f => ({ ...f, label: f.label.replace(/\s+(show|hide)$/i, '') })), buttons: form.buttons.filter(b => !NOT_A_STEP.test(b.text)).map(b => ({ ...b, main: /^(continue|next|sign[ -]?in|log[ -]?in|verify|submit)\b/i.test(b.text) })) });
/** What ROWS read, checked: [{title, cw, items: [{id, title, art}]}]. */
export function rowsOf(spec, raw) {
  let v; try { v = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { return []; }
  if (!Array.isArray(v)) return [];
  return v.slice(0, 30).map(r => {
    const title = clip(r && r.title, 80);
    const items = (Array.isArray(r && r.items) ? r.items : []).filter(t => t && idOk(spec, t.id)).slice(0, 300)
      .map(t => ({ id: t.id, title: nameOf(t.title), art: /^https:\/\/[^\s"'<>]+$/.test(String(t.art || '')) ? String(t.art).slice(0, 1000) : '', tall: !!t.tall })).filter(t => t.title || t.art);
    // A tile's name link beside its picture link, each to its own address (Hulu's): one card, with the picture.
    const named = new Map(), one = [];
    for (const t of items) {
      const k = t.title.toLowerCase(), had = k && named.get(k);
      if (!had) { if (k) named.set(k, t); one.push(t); continue; }
      if (!had.art && t.art) Object.assign(had, t);
    }
    return { title, cw: /continue|keep watching|resume|pick up/i.test(title), items: one };
  }).filter(r => r.items.length);
}
/** A reader's rows (its homeOf()) as the page's: each says whether it is Continue Watching, and an episode which it is and how far (sub, at, len: lib/crunchyroll-home.js). */
export const rowsRead = (read) => read.rows.map(r => ({ title: r.title, cw: /continue|keep watching|resume|pick up/i.test(r.title),
  items: r.items.map(t => ({ id: t.id, title: t.title, art: t.art, tall: r.shape === 'poster', ...(t.sub ? { sub: t.sub } : {}), ...(t.at > 0 && t.len > 0 ? { at: t.at, len: t.len } : {}), ...(t.file ? { file: true } : {}), ...(t.live ? { live: true, by: t.by || '' } : {}) })) })); // (file: an X video with its own file, played from it: lib/xfiles.js)
export const heroesRead = (read) => read.hero.map(h => ({ id: h.id, title: h.title, art: h.art, logo: h.logo, text: h.about, ...(h.tall ? { tall: true } : {}), ...(h.live ? { live: true } : {}), ...(h.file ? { file: true } : {}) })); // (tall: a picture taller than wide, drawn whole)

// ---- Run in the service's page --------------------------------------------------------------
const SIGN_BTN = String.raw`[...document.querySelectorAll('button, a, [role=button]')].some(e => /^\s*(sign|log)\s*in\s*$/i.test(String(e.innerText || e.getAttribute('aria-label') || '')) && e.getBoundingClientRect().width > 0)`;
const WHERE = String.raw`JSON.stringify({ p: location.pathname, h: location.hostname, t: document.title, s: ${SIGN_BTN}, r: document.readyState, n: document.querySelectorAll('a[href]').length })`;
// The page's own "Sign in" (or "Log in") link or button: where it goes, or where to press it. One kept in a closed menu is found by where it leads.
const SIGN_LINK = String.raw`(() => {
  const e = [...document.querySelectorAll('a, button, [role=button]')].find(e => /^\s*(sign|log)\s*in\s*$/i.test(String(e.innerText || e.getAttribute('aria-label') || '')) && e.getBoundingClientRect().width > 0);
  if (e && e.tagName === 'A' && e.href) return JSON.stringify({ href: e.href });
  if (e) { const r = e.getBoundingClientRect(); return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2 }); }
  const a = [...document.querySelectorAll('a[href]')].find(a => /(sign-?in|log-?in|auth-redirect|\/ap\/signin)/i.test(a.getAttribute('href')) && !/sign-?up|register|join|trial/i.test(a.getAttribute('href')));
  return a ? JSON.stringify({ href: a.href }) : null;
})()`;
// (A muted one isn't the film while an unmuted one has something loaded: Hulu's watch page keeps a muted preview of another title nearly as big, which took over while its film buffered, 2026-12-07.)
// `player`: the service's player in the page (spec.player), when the page keeps more under it: only its videos count.
const biggest = (player = '') => String.raw`(() => { const all = [...document.querySelectorAll(${JSON.stringify(player ? `${player} video` : 'video')})], live = all.some(y => !y.muted && (y.videoWidth || y.currentSrc)); return all.filter(x => x.videoWidth && !(live && x.muted)).sort((a, b) => { const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect(); return rb.width * rb.height - ra.width * ra.height; })[0]; })()`;
const BIGGEST = biggest();
// Text of the page's own shown over the recorded picture that isn't captions: its words, where it is in the page, and whether it is inside the caption layer kept showing.
export const STRAY_JS = String.raw`(() => {
  const cls = (e) => String(e.className && e.className.baseVal !== undefined ? e.className.baseVal : e.className || '');
  const shown = (e) => { const s = getComputedStyle(e), r = e.getBoundingClientRect(); return s.visibility === 'visible' && s.display !== 'none' && Number(s.opacity) > 0.05 && r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight; };
  const out = [];
  for (const e of document.querySelectorAll('body *')) {
    if (e.children.length || !/\S{3}/.test(e.textContent || '') || !shown(e)) continue;
    const path = []; for (let p = e; p && path.length < 6; p = p.parentElement) path.push(p.tagName.toLowerCase() + '.' + cls(p).trim().split(/\s+/)[0]);
    const inCaption = !!e.closest('.tc-sub, .tc-subf');
    if (inCaption && /cue|captionbox|caption-?(text|line|window)|subtitle-?(text|line)|^span\.$/i.test(path.slice(0, 4).join(' '))) continue; // (the caption text itself: its own element or one of the few around it, Hulu's in <i> in <p> in its CaptionBox)
    out.push({ text: e.textContent.trim().slice(0, 40), inCaption, path: path.join(' < ') });
    if (out.length >= 6) break;
  }
  if (out.length) out.push({ staged: document.documentElement.classList.contains('tc-on'), style: !!document.getElementById('tc-stage'), root: String(document.documentElement.className).slice(0, 60) });
  return JSON.stringify(out);
})()`;
// A film is up: its page is the service's player page, or a video with sound fills most of the screen (a player opened over a title's page).
const LOOK = String.raw`(() => { const v = ${BIGGEST} || null, r = v ? v.getBoundingClientRect() : null; return JSON.stringify({ hp: location.hostname + location.pathname, has: !!v, big: !!r && r.width * r.height >= innerWidth * innerHeight * 0.5 && !v.paused && !v.muted }); })()`;
// The service's own notice that its player won't play (spec.refused: Crunchyroll's "Stream Limit Reached"): its heading and words, as it shows them.
export const refusalJs = (sel) => String.raw`(() => {
  let e = null; try { e = [...document.querySelectorAll(${JSON.stringify(String(sel))})].find(x => x.getBoundingClientRect().width > 0); } catch {}
  if (!e) return null;
  const say = (x) => String((x && x.textContent) || '').replace(/\s+/g, ' ').trim();
  const by = (a) => String(e.getAttribute(a) || '').split(/\s+/).filter(Boolean).map(id => document.getElementById(id)).filter(Boolean).map(say).join(' ');
  const head = by('aria-labelledby') || say(e.querySelector('h1, h2, h3, h4, [role=heading]'));
  const text = by('aria-describedby') || [...e.querySelectorAll('p')].map(say).filter(Boolean).join(' ');
  return JSON.stringify({ head, text: text || (head ? '' : say(e)) });
})()`;
/** What refusalJs read, as one line for the vehicle: the page's own heading and words ('' when it shows none). */
export function refusalOf(raw) {
  let v; try { v = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { return ''; }
  if (!v || typeof v !== 'object') return '';
  const head = clip(v.head, 120), text = clip(v.text, 300);
  return head && text ? `${head}${/[.!?:]$/.test(head) ? '' : '.'} ${text}` : head || text;
}
const watchJs = (spec) => String.raw`(() => {
  const v = ${biggest(spec.player)} || null, r = v ? v.getBoundingClientRect() : null;
  const pick = (q) => { try { const e = q && document.querySelector(q); return e ? String(e.innerText || e.textContent || '').replace(/\s+/g, ' ').trim() : ''; } catch { return ''; } };
  let shown = null; try { const q = v.getVideoPlaybackQuality(); shown = { n: q.totalVideoFrames, d: q.droppedVideoFrames }; } catch {}
  // An advert is showing: the service's own badge says so, with the time left (spec.ad: Disney+'s "Ad 1:28").
  const __ad = (() => { const b = ${spec.ad ? `document.querySelectorAll(${JSON.stringify(spec.ad)})[0]` : 'null'}; const m = b && /^ad\b\s*(\d+(?::\d+)?)?/i.exec(String((b.shadowRoot || b).textContent || '').replace(/\s+/g, ' ').trim()); return m ? { left: m[1] || '' } : null; })();
  ${LENGTH}
  // On a page that can be live (spec.live: X's broadcasts), whether it is: its player says LIVE, or its length, a whole
  // number of seconds to a replay, grows as it is watched. {to: its live end, from: how far back it goes}
  const __air = ${spec.live ? `${spec.live}.test(location.hostname + location.pathname)` : 'false'} && v && v.readyState >= 2 ? (() => {
    const sk = v.seekable, n = sk ? sk.length : 0, to = isFinite(v.duration) ? v.duration : n ? sk.end(n - 1) : 0;
    const k = v.__tfAir || (v.__tfAir = { to });
    if (to > k.to + 1 || v.duration === Infinity) k.on = true;
    if (!k.on) { let p = v; for (let i = 0; i < 12 && p.parentElement; i++) p = p.parentElement; k.on = [...p.querySelectorAll('span')].some(e => !e.children.length && /^live$/i.test((e.textContent || '').trim()) && (e.closest('[data-testid="videoPlayer"], [data-testid="videoComponent"]'))); }
    return k.on ? { to, from: n ? sk.start(0) : 0 } : null;
  })() : null;
  return JSON.stringify({ hp: location.hostname + location.pathname, air: __air, big: !!r && r.width * r.height >= innerWidth * innerHeight * 0.5 && !v.muted,
    pv: !!v && v.muted && isFinite(v.duration) && v.duration > 0 && v.duration < 300, // (a title page's own muted preview, not its film: Paramount+'s plays on its film's own address)
    has: !!v, playing: !!v && !v.paused && v.readyState >= 2, t, dur, from, end, vt: v ? v.currentTime : 0, ad: __ad, ended: !!v && (v.ended || !!v.__tfOver), // (__tfOver: a player that starts its video again by itself, held at its end: lib/x-home.js TAP_JS)
    shown, w: v ? v.videoWidth : 0, h: v ? v.videoHeight : 0, title: (pick(${JSON.stringify(spec.titleSel || '')}) || document.title).slice(0, 160),
    no: ${spec.refused ? `!v || v.paused ? ${refusalJs(spec.refused)} : null` : 'null'} });
})()`;
// The service's rows as drawn: every link to one of its titles, grouped under the heading before it. The page is scrolled first, so rows that load as they come into view are there.
const rowsJs = (spec, scrolls) => String.raw`(async () => {
  const re = new RegExp(${JSON.stringify(spec.link)}, 'i');
  for (let i = 0; i < ${scrolls}; i++) { scrollBy(0, Math.round(innerHeight * 0.9)); await new Promise(r => setTimeout(r, 350)); }
  // A grid that loads more as it's scrolled (HBO Max's A-Z, its titles labelled "Row 4 of 39"): scrolled to its end.
  const gridLeft = () => { let most = 0, of = 0, n = 0; for (const a of document.querySelectorAll('a[href]')) { const m = /Row (\d+) of (\d+)/.exec(a.getAttribute('aria-label') || ''); if (m) { n++; most = Math.max(most, +m[1]); of = Math.max(of, +m[2]); } } return { n, left: of > most }; };
  for (let i = 0, stale = 0, n = gridLeft().n; ${scrolls} > 0 && i < 80 && stale < 4 && gridLeft().left; i++) {
    scrollTo(0, document.documentElement.scrollHeight); await new Promise(r => setTimeout(r, 400));
    const g = gridLeft(); stale = g.n > n ? 0 : stale + 1; n = g.n;
  }
  scrollTo(0, 0);
  await new Promise(r => setTimeout(r, 150));
  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const badge = (i) => { const w = i.getBoundingClientRect().width; return w > 0 && w < 60; }; // (a rating badge: PG-13, TV-MA)
  const pictured = (e) => [...e.querySelectorAll('img')].some(i => i.getBoundingClientRect().width >= 60);
  // (the largest picture: a Top 10 tile has its rank's digits as pictures beside its poster, HBO Max)
  const mainImg = (e) => { const l = [...e.querySelectorAll('img')].filter(i => !badge(i)); let best = l[0], most = 0; for (const i of l) { const b = i.getBoundingClientRect(), s = b.width * b.height; if (s > most) { most = s; best = i; } } return best; };
  const artOf = (a) => {
    const img = mainImg(a) || (a.parentElement && mainImg(a.parentElement));
    let u = img ? (img.currentSrc || img.src || '') : '';
    if ((!u || u.startsWith('data:')) && img && img.srcset) u = img.srcset.split(',').pop().trim().split(' ')[0];
    if (!u || u.startsWith('data:')) { for (const e of [a, ...a.querySelectorAll('*')].slice(0, 25)) { const m = /url\(["']?(https:[^"')]+)/.exec(getComputedStyle(e).backgroundImage || ''); if (m) { u = m[1]; break; } } }
    const b = img ? img.getBoundingClientRect() : null, w = (b && b.width) || (img && img.naturalWidth) || 0, h = (b && b.height) || (img && img.naturalHeight) || 0;
    return { u: /^https:/.test(u) ? u : '', alt: img ? clean(img.alt) : '', tall: w > 0 && h > w * 1.2 };
  };
  const HEAD = 'h1, h2, h3, h4, [role=heading]';
  const headOf = (a) => {
    for (let e = a.parentElement, i = 0; e && e !== document.body && i < 12; e = e.parentElement, i++) {
      const hs = [...e.querySelectorAll(HEAD)].filter(h => !h.contains(a) && !a.contains(h) && (h.compareDocumentPosition(a) & 4) && clean(h.innerText));
      if (hs.length) return hs[hs.length - 1];
      if (e.getAttribute('aria-label') && /^(region|group|list|listbox)$/.test(e.getAttribute('role') || '') && !/^\d+\s*(\/|of)\s*\d+/i.test(e.getAttribute('aria-label').trim())) return e; // (not a carousel's "1 / 8" slide, Paramount+'s)
    }
    return null;
  };
  const rows = new Map();
  // (the page's big carousel at its top is its hero, read on its own: its links aren't a row, Prime Video's)
  const heroImg = [...document.images].find(i => { const r = i.getBoundingClientRect(); return r.width > innerWidth * 0.5 && r.top + scrollY < innerHeight * 0.3 && r.bottom > innerHeight * 0.3 && !i.closest('nav, header') && !/\.svg/i.test(i.currentSrc || i.src); });
  const hb = heroImg ? heroImg.getBoundingClientRect() : null, inHeroBox = (r) => hb && r.top >= hb.top - 2 && r.bottom <= hb.bottom + hb.height * 0.15;
  for (const a of document.querySelectorAll('a[href]')) {
    let u; try { u = new URL(a.getAttribute('href'), location.href); } catch { continue; }
    if (u.origin !== location.origin || !re.test(u.pathname)) continue;
    const r = a.getBoundingClientRect();
    if (r.width < 20 || r.height < 20 || inHeroBox(r)) continue;
    // A tile's details link beside its picture link (Disney+'s Continue Watching): the same item again.
    if (!pictured(a) && a.parentElement && [...a.parentElement.querySelectorAll('a[href]')].some(b => b !== a && pictured(b))) continue;
    const art = artOf(a), title = clean(a.getAttribute('aria-label') || a.title || art.alt || a.innerText).slice(0, 160);
    if (!title && !art.u) continue;
    const h = headOf(a);
    let row = rows.get(h);
    if (!row) { row = { title: h ? clean(h.matches(HEAD) ? h.innerText : h.getAttribute('aria-label')) : '', items: [], ids: new Set() }; rows.set(h, row); }
    const id = u.pathname + u.search;
    if (row.ids.has(id) || row.items.length >= 300) continue;
    row.ids.add(id);
    row.items.push({ id, title, art: art.u, tall: art.tall });
  }
  return JSON.stringify([...rows.values()].filter(x => x.items.length).slice(0, 30).map(x => ({ title: x.title.slice(0, 80), items: x.items })));
})()`;
// A page's own categories (Disney+'s Home: For You, Disney+, Hulu, ESPN; its Movies: Featured, Action/Adventure…): its topmost row of named tabs.
const CHIPS_JS = String.raw`(() => {
  const seen = (e) => e.getBoundingClientRect().width > 0;
  const named = (t) => String(t.innerText || t.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
  const best = [...document.querySelectorAll('[role=tablist]')].filter(seen).map(l => ({ top: l.getBoundingClientRect().top + scrollY, tabs: [...l.querySelectorAll('[role=tab]')].filter(named) }))
    .filter(x => x.tabs.length >= 2).sort((a, b) => a.top - b.top)[0]; // (a carousel's dots are tabs too, with no names; rows lower down are a page's sections)
  if (!best) return '[]';
  return JSON.stringify(best.tabs.slice(0, 40).map(t => ({ label: named(t).slice(0, 40), on: t.getAttribute('aria-selected') === 'true' })));
})()`;
// Where that category's tab is, brought into view, for a real press.
const CHIP_AT = (label) => String.raw`(() => {
  const want = ${JSON.stringify(String(label).toLowerCase())};
  const t = [...document.querySelectorAll('[role=tablist] [role=tab]')].filter(t => t.getBoundingClientRect().width > 0).find(t => String(t.innerText || t.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().toLowerCase() === want);
  if (!t) return null;
  if (t.tagName === 'A' && t.href) return JSON.stringify({ href: t.href });
  t.scrollIntoView({ block: 'nearest', inline: 'center' });
  const r = t.getBoundingClientRect();
  return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
})()`;
/** A page's categories as CHIPS_JS read them: [{label, on}]. */
export function chipsOf(raw) {
  let v; try { v = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { return []; }
  return (Array.isArray(v) ? v : []).filter(c => c && typeof c.label === 'string' && c.label.trim()).slice(0, 40).map(c => ({ label: clip(c.label, 40), on: !!c.on }));
}
// The page's big title carousel at its top (Netflix's hero): each slide's title, picture, title logo, words and link.
// Its slides are all in the page (Disney+), or one at a time, turned with its own Next button (HBO Max).
const heroJs = (spec) => String.raw`(async () => {
  const re = new RegExp(${JSON.stringify(spec.link)}, 'i');
  const clean = (s) => String(s || '').replace(/[\u200b-\u200f\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim();
  const wide = (i) => i.getBoundingClientRect().width > innerWidth * 0.5 || i.naturalWidth >= 1200;
  const srcOf = (i) => { let u = i.currentSrc || i.src || ''; if ((!u || u.startsWith('data:')) && i.srcset) u = i.srcset.split(',').pop().trim().split(' ')[0]; if (!u || u.startsWith('data:')) { const s = i.closest('picture') && i.closest('picture').querySelector('source[srcset]'); if (s) u = s.srcset.split(',').pop().trim().split(' ')[0]; } if (!u || u.startsWith('data:')) u = i.getAttribute('data-src') || ''; return /^https:/.test(u) && !/\.svg/i.test(u) ? u : ''; };
  // (a page that scrolls smoothly takes a moment to get back to its top; only a picture across the page's very top is its hero)
  for (let i = 0; i < 20 && (i === 0 || scrollY > 0); i++) { scrollTo({ top: 0, behavior: 'instant' }); await new Promise(r => setTimeout(r, 150)); }
  await new Promise(r => setTimeout(r, 300));
  const bg = [...document.images].find(i => { const r = i.getBoundingClientRect(); return r.width > innerWidth * 0.5 && r.top + scrollY < innerHeight * 0.3 && r.bottom > innerHeight * 0.3 && !i.closest('nav, header') && srcOf(i); });
  if (!bg) return '[]';
  // (its slide: the picture's surroundings with a button or link, no taller than the hero, as its words may not have drawn yet)
  const inHero = (e) => e.parentElement && e.parentElement !== document.body && e.parentElement.getBoundingClientRect().height <= Math.max(innerHeight, bg.getBoundingClientRect().height) * 2.5;
  let slide = bg;
  while (inHero(slide) && !slide.querySelector('button, a[href]')) slide = slide.parentElement;
  const read = (el, at) => {
    const imgs = [...el.querySelectorAll('img')], back = at != null ? imgs[at] : imgs.filter(i => wide(i) && srcOf(i)).sort((a, b) => b.naturalWidth - a.naturalWidth)[0];
    const logo = imgs.filter(i => i !== back && !wide(i) && clean(i.alt) && srcOf(i) && !/^(tv-|pg|nc-|g$|r$|nr$|\d+\+?$)/i.test(clean(i.alt)))[0];
    const head = el.querySelector('[role=heading], h1, h2');
    // (Paramount+'s slides are pictures only: each says its title in its tracking data, "Home|Hero|…|<title>|…".)
    const track = String(el.getAttribute('data-tracking') || '').split('|');
    const title = clean((logo && logo.alt) || (head && (head.getAttribute('aria-label') || head.textContent)) || (back && back.alt) || (track[1] === 'Hero' ? track[7] : ''));
    const a = [...el.querySelectorAll('a[href]')].find(a => { try { return re.test(new URL(a.getAttribute('href'), location.href).pathname); } catch { return false; } });
    const text = [...el.querySelectorAll('p, div, span')].filter(p => !p.childElementCount).map(p => clean(p.textContent)).filter(t => t.length > 40 && t.length < 400 && !/^rated /i.test(t)).sort((x, y) => y.length - x.length)[0] || '';
    return { title, art: back ? srcOf(back) : '', logo: logo ? srcOf(logo) : '', text, id: a ? new URL(a.getAttribute('href'), location.href).pathname : '', backEl: back };
  };
  const out = [], seen = new Set();
  const add = (h) => { delete h.backEl; if (!h.title || !h.art || seen.has(h.title)) return false; seen.add(h.title); out.push(h); return true; };
  // HBO Max's slides have no links in the page: its own data for them (every slide, with each title's id) is read instead.
  {
    const fk = Object.keys(bg).find(k => k.startsWith('__reactFiber'));
    let f = fk ? bg[fk] : null;
    for (let d = 0; f && d < 40; d++, f = f.return) {
      const list = f.memoizedProps && f.memoizedProps.heroProps;
      if (!Array.isArray(list) || !list.length || !list[0].contentId) continue;
      const kinds = { movie: 'movie', series: 'show', show: 'show', 'mini-series': 'mini-series', miniseries: 'mini-series', special: 'feature', feature: 'feature' };
      for (const h of list.slice(0, 8)) {
        const ib = h.infoBlockProps || {}, kind = (/go to ([\w-]+)/i.exec(String(h.clickableSurfaceA11yLabel || '')) || [])[1] || 'movie';
        const art = String(h.backgroundImageWideUrl || ''), logo = String(ib.logoLeft || ib.logoCentered || '');
        add({ title: clean(ib.title || h.backgroundImageAltTag), art: art ? art + (art.includes('?') ? '&' : '?') + 'w=1920' : '', logo: logo || '', text: clean(ib.description).slice(0, 400), id: /^[\w-]+$/.test(String(h.contentId)) ? '/' + (kinds[kind.toLowerCase()] || 'show') + '/' + h.contentId : '' });
      }
      if (out.length) return JSON.stringify(out);
    }
  }
  // (from the picture up: a slide with neither button nor link, Paramount+'s, left the slide found above the slides themselves)
  for (let e = bg, k = 0; k < 8 && inHero(e); k++, e = e.parentElement) {
    const sibs = [...e.parentElement.children].filter(x => x.tagName === e.tagName && x.querySelector('img') && x.getBoundingClientRect().width > innerWidth * 0.5);
    if (sibs.length >= 3) {
      // (a slide not yet shown hasn't loaded its picture: the one in the same place as the showing slide's is taken)
      const on = sibs.find(s => s.contains(bg)), at = on ? [...on.querySelectorAll('img')].indexOf(read(on).backEl) : -1;
      for (const s of sibs.slice(0, 8)) add(read(s, at >= 0 ? at : null));
      return JSON.stringify(out);
    }
  }
  add(read(slide));
  let box = slide;
  for (let k = 0; k < 4 && box.parentElement; k++) box = box.parentElement;
  const next = [...box.querySelectorAll('button')].find(b => /^(next|right arrow)\b/i.test(clean(b.getAttribute('aria-label') || b.innerText)));
  for (let i = 0; next && i < 7; i++) {
    next.click();
    await new Promise(r => setTimeout(r, 1200));
    const b2 = [...document.images].find(x => { const r = x.getBoundingClientRect(); return r.width > innerWidth * 0.5 && r.top + scrollY < innerHeight * 0.3 && r.bottom > innerHeight * 0.3 && !x.closest('nav, header') && srcOf(x); });
    if (!b2) break;
    let s2 = b2; while (s2.parentElement && s2.parentElement !== document.body && !s2.querySelector('button, a[href]')) s2 = s2.parentElement;
    if (!add(read(s2))) break;
  }
  return JSON.stringify(out);
})()`;
/** The carousel's slides as heroJs read them, each with the title's link (else the same title's in the page's rows). */
export function heroesOf(spec, raw, rows = []) {
  let v; try { v = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { return []; }
  const byName = new Map(rows.flatMap(r => r.items).map(t => [String(t.title).toLowerCase(), t.id]));
  const pic = (u) => (/^https:\/\/[^\s"'<>]+$/.test(String(u || '')) ? String(u).slice(0, 1000) : '');
  return (Array.isArray(v) ? v : []).slice(0, 8).map(h => {
    const title = nameOf(h && h.title);
    const id = h && idOk(spec, h.id) ? h.id : (byName.get(title.toLowerCase()) || '');
    return { title, id, art: pic(h && h.art), logo: pic(h && h.logo), text: clip(h && h.text, 400) };
  }).filter(h => h.title && h.art);
}
// A pop-up over the page that only advertises something (Hulu's "Parental Controls"): closed with its own close button. One with boxes to fill isn't touched.
const DISMISS_JS = String.raw`(() => {
  const say = (e) => String(e.getAttribute('aria-label') || e.innerText || '').replace(/\s+/g, ' ').trim();
  let n = 0;
  for (const d of document.querySelectorAll('[role=dialog], [role=alertdialog], [aria-modal=true], dialog[open]')) {
    if (!(d.getBoundingClientRect().width > 0) || d.querySelector('input:not([type=hidden]):not([type=checkbox])')) continue;
    const b = [...d.querySelectorAll('button, [role=button], a')].find(x => /^(close( dialog)?|dismiss|not now|maybe later|no,? thanks|skip|x|×)$/i.test(say(x)));
    if (b) { b.click(); n++; }
  }
  return n;
})()`;
// What the service's pages keep hidden (spec.hide: a notice that would sit over its page and its film, left unanswered),
// put in each page before its own scripts, and again once the page has drawn, should its scripts have dropped it.
export const hideJs = (sel) => String.raw`(() => {
  const add = () => { if (document.getElementById('tc-hide')) return; const s = document.createElement('style'); s.id = 'tc-hide'; s.textContent = ${JSON.stringify(String(sel))} + ' { display: none !important; }'; (document.head || document.documentElement).appendChild(s); };
  if (document.documentElement) add();
  document.addEventListener('DOMContentLoaded', add);
  addEventListener('load', add);
})()`;
// A one-time code's box (or a row of one-digit boxes) that READ_FORM passes over for being see-through or drawn over: marked like the rest, for the phone.
const otpJs = () => String.raw`(() => { ${DEEP}
  const say = (e) => [e.name, e.id, e.getAttribute('aria-label'), e.placeholder, e.getAttribute('data-testid'), e.autocomplete].join(' ');
  const ins = __all('input').filter(e => !e.disabled && !['hidden', 'submit', 'button', 'checkbox', 'radio', 'file', 'email', 'password'].includes(e.type)
    && (e.autocomplete === 'one-time-code' || e.maxLength === 1 || e.inputMode === 'numeric' || /otp|one.?time|passcode|verif|\bcode\b|\bpin\b/i.test(say(e))));
  const shown = ins.filter(e => { for (let p = e, k = 0; p && k < 4; k++, p = p.parentElement) { const r = p.getBoundingClientRect(); if (r.width > 4 && r.height > 4) return true; } return false; });
  if (!shown.length) return null;
  const n = Math.max(0, ...__all('[data-tc-i]').map(e => Number(e.getAttribute('data-tc-i')) || 0)) + 1;
  shown[0].setAttribute('data-tc-i', String(n));
  const ones = shown.filter(e => e.maxLength === 1).length;
  return JSON.stringify({ i: n, max: ones >= 4 ? ones : shown[0].maxLength > 0 ? shown[0].maxLength : 0 });
})()`;
// A title's page: where its Play (or Resume) button is, for a real press. Trailers and "start over" are left alone.
// On a film's own page (`here`) a link to another address is left alone too: that is its next episode, not this one's Play.
const playJs = (here) => String.raw`(() => {
  const here = ${here ? 'true' : 'false'}, away = (e) => { const a = e.closest('a[href]'); try { return !!a && new URL(a.href, location.href).pathname !== location.pathname; } catch { return false; } };
  const want = /^(play|resume|watch|continue|start watching|watch now)\b/i;
  const all = [...document.querySelectorAll('button, a, [role=button]')].filter(e => !here || !away(e)).map(e => ({ t: String(e.getAttribute('aria-label') || e.innerText || '').replace(/[\u200b-\u200f\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim(), r: e.getBoundingClientRect() }))
    .filter(x => x.t && x.t.length < 120 && want.test(x.t) && !/trailer|preview|beginning|start over|restart/i.test(x.t) && x.r.width > 20 && x.r.height > 14 && x.r.bottom > 0 && x.r.top < innerHeight);
  all.sort((a, b) => b.r.width * b.r.height - a.r.width * a.r.height);
  if (!all.length) return null;
  const r = all[0].r;
  return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
})()`;
const PLAY_JS = playJs(false), PLAY_HERE = playJs(true);
// The service's own menu: where the link or button with this name is (its name, or its label when the menu shows only icons).
const NAV_JS = (label) => String.raw`(() => {
  const want = ${JSON.stringify(String(label).toLowerCase())}, say = (x) => String(x || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const near = [...document.querySelectorAll('header a, nav a, [role=navigation] a, header button, nav button, [role=navigation] button, [role=tab], [role=menuitem]')];
  const e = [near, [...document.querySelectorAll('a, button')]].map(l => l.find(x => say(x.innerText) === want || say(x.getAttribute('aria-label')) === want || say(x.title) === want)).find(Boolean);
  if (!e) return null;
  if (e.tagName === 'A' && e.href) return JSON.stringify({ href: e.href });
  const r = e.getBoundingClientRect();
  return r.width > 0 ? JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2 }) : null;
})()`;
const NF_SUBS = '.player-timedtext, [data-uia="player-timedtext"], .watch-video--player-view .player-timedtext-text-container';
const NF_VIDEO = "[...document.querySelectorAll('video')].find(x => x.videoWidth)";
export const stageOn = (spec) => {
  const base = SCRIPTS.STAGE_ON.split(NF_SUBS).join(spec.subs || '.tc-no-subtitles').split(NF_VIDEO).join(`(${biggest(spec.player)})`);
  if (!spec.subsFill && !spec.subsKeep) return base;
  const fill = spec.subsFill ? `
    // (A caption layer the service places its lines in by itself, kept over the whole picture as its player has it: spec.subsFill.)
    document.querySelectorAll('.tc-subf').forEach(e => e.classList.remove('tc-subf'));
    // (Looked for inside its components too; one there is out of reach of the page's stylesheet, so it is given the same by its own style.)
    const found = [], walk = (r) => { found.push(...r.querySelectorAll(${JSON.stringify(spec.subsFill)})); for (const e of r.querySelectorAll('*')) if (e.shadowRoot) walk(e.shadowRoot); };
    walk(document);
    for (const e of found) {
      e.classList.add('tc-subf');
      if (e.getRootNode() !== document) for (const [k, v] of Object.entries({ visibility: 'visible', position: 'fixed', inset: '0', width: '100vw', height: '100vh', 'z-index': '2147483647', 'pointer-events': 'none', transform: 'none' })) e.style.setProperty(k, v, 'important');
    }
    if (st && !st.textContent.includes('.tc-subf,')) st.textContent += ' html.tc-on .tc-subf, html.tc-on .tc-subf * { visibility: visible !important; } html.tc-on .tc-subf { position: fixed !important; inset: 0 !important; width: 100vw !important; height: 100vh !important; z-index: 2147483647 !important; pointer-events: none !important; transform: none !important; }';` : '';
  // (A caption box the service places over the picture itself, kept showing where it is, above the picture: spec.subsKeep. What holds it
  //  is kept unshown, but not able to hold it under the picture.)
  const keep = spec.subsKeep ? `
    document.querySelectorAll('.tc-subk, .tc-subk-up').forEach(e => e.classList.remove('tc-subk', 'tc-subk-up'));
    for (const e of document.querySelectorAll(${JSON.stringify(spec.subsKeep)})) { e.classList.add('tc-subk'); if (getComputedStyle(e).position === 'static') e.style.setProperty('position', 'relative'); for (let p = e.parentElement; p && p !== document.documentElement; p = p.parentElement) p.classList.add('tc-subk-up'); }
    if (st && !st.textContent.includes('.tc-subk,')) st.textContent += ' html.tc-on .tc-subk, html.tc-on .tc-subk * { visibility: visible !important; } html.tc-on .tc-subk { z-index: 2147483647 !important; pointer-events: none !important; } html.tc-on .tc-subk-up { transform: none !important; translate: none !important; scale: none !important; filter: none !important; backdrop-filter: none !important; perspective: none !important; contain: none !important; clip-path: none !important; mask: none !important; opacity: 1 !important; isolation: auto !important; will-change: auto !important; z-index: auto !important; overflow: visible !important; }';` : '';
  return `(async () => { const ok = await (${base});
    const st = document.getElementById('tc-stage');
    ${fill}
    ${keep}
    return ok; })()`;
};
const STAGE_OFF = SCRIPTS.STAGE_OFF;
// The page's own search box, focused with its words selected (so typing replaces them): what it holds, or null when it has none.
const SEARCH_BOX = String.raw`(() => {
  const all = []; const walk = (r) => { all.push(...r.querySelectorAll('input[type=search], input#searchInput, input[name*=search i], input[placeholder*=search i], input[aria-label*=search i]')); for (const e of r.querySelectorAll('*')) if (e.shadowRoot) walk(e.shadowRoot); }; walk(document);
  const i = all.find(e => e.getBoundingClientRect().width > 0);
  if (!i) return null;
  i.focus(); if (i.select) i.select();
  return i.value;
})()`;
const READ_FORM = deep(SCRIPTS.READ_FORM), BOXES = deep(SCRIPTS.BOXES), OTP_JS = otpJs();

// ---- Who is watching, read off the service's own page for TesFlix's sheet (public/svcwho.js) ----------------------------
// Nothing here knows a service's markup: its tiles are what can be pressed on its "who is watching" page (spec.profileSel,
// else any link, button or list item), the innermost where one holds another, each with its box (it and what is around it,
// up to a box holding another tile) for its picture and the marks beside it. Its name is the first line of its words that
// isn't a mark ("Locked"). What isn't a profile ("Add Profile", "Edit Profiles", "Link Profile", a switch) is left out.
// The PINs a person gets wrong are counted (pinTries, lib/netflix.js); only the page's own words of refusal count as wrong.
/** A service's "who is watching" page, and its PIN step, by their paths (a spec's `profiles` stands in for the first). */
export const PROFILE_PAGES = /(select-profile|who-?s-watching|profile-?gate|profile-?picker|choose-profile|\/profiles(\/select(\/.*)?)?\/?$)/i, PIN_PAGES = /enter-pin|profile-?pin|\/pin(\/|$)/i;
// (Whole entries only: a profile may be called "New York" or "Link".)
const NOT_PROFILE = /^add new$|^((add|edit|manage|create|switch)|(add|edit|manage|link|create|new|switch)( an?)?( new)? profiles?)$|^kids? mode\b|^(done|cancel|back|close|help|more|settings|account|sign ?out|log ?out|skip|next|continue|learn more|forgot\b.*|privacy\b.*|terms\b.*|cookies?\b.*)$/i;
// Locked: a lock mark's name or class, or "Locked", "PIN", "Passcode" beside it (camelCase and dashes taken apart: "isLocked", "lock-icon").
const LOCKED = /(^|[^a-z])(lock|locked|padlock|pin|passcode|pin ?protected)([^a-z]|$)/i;
/** Does what is drawn on and beside a tile (its marks' names and classes, its other words) say it needs a PIN? */
export const lockedBy = (hints) => LOCKED.test(String(hints || '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' '));
const TILES = (sel) => String.raw`
  const __say = (s) => String(s || '').replace(/[​-‏⁦-⁩]/g, '').replace(/\s+/g, ' ').trim();
  const __mark = (s) => /^(locked|pin|pin protected|profile locked)$/i.test(s);
  const __tiles = () => {
    let all = []; try { all = [...document.querySelectorAll(${JSON.stringify(sel || 'a, button, [role=button], [role=link], [role=option], [role=menuitem], li, [tabindex="0"]')})]; } catch {}
    // (not its header, menus or footer: a logo link there has a picture and a name too)
    all = all.filter(e => { const r = e.getBoundingClientRect(); return r.width >= 24 && r.height >= 24 && getComputedStyle(e).visibility !== 'hidden' && !e.closest(${JSON.stringify(sel ? 'footer, [aria-hidden=true]' : 'header, nav, footer, [role=banner], [role=navigation], [role=contentinfo], [aria-hidden=true]')})
      && !e.matches('[role=switch], [role=checkbox], [aria-checked]') && !e.querySelector('input, [role=switch], [role=checkbox]'); });
    const tiles = all.filter(e => !all.some(o => o !== e && e.contains(o)));
    return tiles.map(e => {
      let box = e;
      for (let p = e.parentElement, k = 0; p && p !== document.body && k < 3 && !tiles.some(o => o !== e && p.contains(o)); p = p.parentElement, k++) box = p;
      const own = String(e.innerText || '').split('\n').map(__say).filter(Boolean), round = String(box.innerText || '').split('\n').map(__say).filter(Boolean);
      const img = box.querySelector('img[alt]');
      const name = own.find(s => !__mark(s)) || round.find(s => !__mark(s)) || __say(e.getAttribute('aria-label') || e.title) || __say(img && img.alt);
      return { e, box, name, whole: __say(e.innerText), label: __say(e.getAttribute('aria-label')), other: round.filter(s => s !== name).join(' ') };
    });
  };`;
/** Run in its "who is watching" page: each tile as drawn, [{n: name, h: what is on and beside it, p: its picture's address, i: 1 when it has a picture, x, y}]. */
export const profilesJs = (sel = '') => String.raw`(() => { ${TILES(sel)}
  const hints = (t) => { const out = [t.other]; for (const x of [t.box, ...t.box.querySelectorAll('*')].slice(0, 60)) { for (const a of ['aria-label', 'title', 'alt', 'data-testid', 'data-test-id']) { const v = x.getAttribute(a); if (v) out.push(v); } const c = x.className && x.className.baseVal !== undefined ? x.className.baseVal : x.className; if (c) out.push(String(c)); if (x.tagName.toLowerCase() === 'title') out.push(x.textContent); } return __say(out.join(' ')).slice(0, 600); };
  const pic = (t) => {
    let best = null, most = 0;
    for (const i of t.box.querySelectorAll('img')) { const r = i.getBoundingClientRect(), s = r.width * r.height; if (s > most) { most = s; best = i; } }
    let u = best ? best.currentSrc || best.src || '' : '', has = !!best;
    if ((!u || u.startsWith('data:')) && best && best.srcset) u = best.srcset.split(',').pop().trim().split(' ')[0];
    if (!u || u.startsWith('data:')) for (const x of [t.box, ...t.box.querySelectorAll('*')].slice(0, 25)) { const m = /url\(["']?(https?:[^"')]+)/.exec(getComputedStyle(x).backgroundImage || ''); if (m) { u = m[1]; has = true; break; } }
    try { u = u ? new URL(u, location.href).href : ''; } catch { u = ''; }
    return { u: /^https?:/.test(u) ? u : '', has };
  };
  return JSON.stringify(__tiles().slice(0, 40).map(t => { const p = pic(t), r = t.e.getBoundingClientRect(); return { n: t.name, h: hints(t), p: p.u, i: p.has ? 1 : 0, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; }));
})()`;
/** The tile with this name (or, as a pick noted before these were read so, these words or this label), brought into view: where it is now. */
export const profileAtJs = (sel, want) => String.raw`(() => { ${TILES(sel)}
  const want = ${JSON.stringify(String(want || '').toLowerCase())};
  const t = __tiles().find(t => [t.name, t.whole, t.label].some(s => s && s.toLowerCase() === want));
  if (!t) return null;
  t.e.scrollIntoView({ block: 'center', inline: 'center' });
  const r = t.e.getBoundingClientRect();
  return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
})()`;
/** Run in a service's page whose "who is watching" has no address (spec.chooser): is it showing? */
export const chooserUpJs = (c) => `[...document.querySelectorAll(${JSON.stringify(c.up)})].some(e => e.getBoundingClientRect().width > 0)`;
/** The same, brought up: its button pressed by the page's own script (it can lie far down the page). True when there is one. */
export const chooserOpenJs = (c) => `(() => { const b = document.querySelector(${JSON.stringify(c.open)}); if (b) b.click(); return !!b; })()`;
/** Where its tab is for the steps below: host + path, and while such a chooser shows, the address it would have. */
export const chooserAt = async (c, run, at) => { const p = await at(); return c && p && await run(chooserUpJs(c)) ? `${p.replace(/\/.*/, '')}/profiles/select` : p; };
/** What profilesJs read, checked: [{name, pic, locked, x, y}], profiles alone, each name once, twelve at most; names of 40
 *  characters at most, pictures by http(s) only. Where some tiles have pictures, one without isn't a profile (a "Help" link). */
export function profilesOf(raw) {
  let v; try { v = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { return []; }
  if (!Array.isArray(v)) return [];
  const seen = new Set(), out = [];
  for (const t of v.slice(0, 40)) {
    if (!t || typeof t !== 'object') continue;
    const name = clip(String(t.n || '').replace(/[​-‏⁦-⁩]/g, ''), 80), k = name.toLowerCase();
    if (!name || name.length > 40 || NOT_PROFILE.test(name) || seen.has(k)) continue;
    seen.add(k);
    const pic = typeof t.p === 'string' && t.p.length <= 1000 && /^https?:\/\/[^\s"'<>\\]+$/.test(t.p) ? t.p : '';
    const hints = clip(t.h, 600).split(name).join(' '); // (its own name isn't a mark: a profile called "Pin")
    out.push({ name, pic, locked: lockedBy(hints), x: Number.isFinite(Number(t.x)) ? Number(t.x) : 0, y: Number.isFinite(Number(t.y)) ? Number(t.y) : 0, has: !!(t.i || pic) });
  }
  const drawn = out.filter(p => p.has).length >= 2 ? out.filter(p => p.has) : out;
  return drawn.slice(0, 12).map(({ has, ...p }) => p);
}
// Its PIN step: the boxes the digits go in (spec.pinSel, else one-digit, number or "PIN" boxes), how many digits, where the
// first is and the last one filled, and how many are filled. null when none is there.
const pinBoxesJs = (sel) => String.raw`(() => { ${DEEP}
  const say = (e) => [e.name, e.id, e.getAttribute('aria-label'), e.placeholder, e.getAttribute('data-testid'), e.autocomplete].join(' ');
  let all = []; try { all = __all(${JSON.stringify(sel || 'input')}); } catch {}
  const boxes = all.filter(e => !e.disabled && !['hidden', 'submit', 'button', 'checkbox', 'radio', 'file', 'email', 'search', 'range'].includes(e.type)
    && (${sel ? 'true' : 'false'} || e.maxLength === 1 || e.inputMode === 'numeric' || ['password', 'tel', 'number'].includes(e.type) || /\bpin\b|passcode|one.?time|\bcode\b/i.test(say(e))))
    .filter(e => { for (let p = e, k = 0; p && k < 4; k++, p = p.parentElement) { const r = p.getBoundingClientRect(); if (r.width > 4 && r.height > 4) return true; } return false; });
  if (!boxes.length) return null;
  const ones = boxes.filter(e => e.maxLength === 1), use = ones.length >= 2 ? ones : boxes.slice(0, 1), filled = use.filter(e => e.value).length;
  const at = (e) => { let r = e.getBoundingClientRect(); if (!(r.width > 4 && r.height > 4) && e.parentElement) r = e.parentElement.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
  return JSON.stringify({ n: ones.length >= 2 ? ones.length : use[0].maxLength >= 4 && use[0].maxLength <= 8 ? use[0].maxLength : 4, first: at(use[0]), last: at(use[Math.max(0, filled - 1)]), filled });
})()`;
// What its PIN step says after the digits (an alert, a line saying it was wrong): read only for its own words of a refusal.
const PIN_SAY_JS = String.raw`(() => { ${DEEP}
  const say = (e) => String((e && (e.innerText || e.textContent)) || '').replace(/\s+/g, ' ').trim(), shown = (e) => e.getBoundingClientRect().width > 0;
  const named = __all('[role=alert], [aria-live], [class*=error i], [data-testid*=error i]').filter(shown).map(say);
  const leaves = __all('p, span, div, label').filter(e => !e.children.length && shown(e)).map(say);
  return JSON.stringify([...named, ...leaves].filter(s => s && s.length < 200).slice(0, 80));
})()`;
/** What PIN_SAY_JS read: the page's own line saying the PIN was wrong, clipped; '' when it says none. */
export function pinSayOf(raw) {
  let v; try { v = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { return ''; }
  const line = (Array.isArray(v) ? v : []).map(s => clip(s, 200)).find(s => /incorrect|wrong|invalid|try again|doesn.?t match|not match|not correct|not right/i.test(s));
  return line ? clip(line, 80) : '';
}
const notPath = (at) => !/\//.test(String(at || '')); // (no page to speak of: mid-way to the next, or blank)
async function pinUp(tab, gate, sel, p) {
  let b = null; try { b = JSON.parse(await tab.run(pinBoxesJs(sel.pinSel))); } catch {}
  return gate.pin.test(p) ? (b || { n: 4 }) : gate.profiles.test(p) && b ? b : null;
}
/** A profile pressed on its "who is watching" page, as a person would, and where that led: {ok} (it went on, to the
 *  profile's Home), {pin: digits} (its PIN step is up), {gone} (no such tile), {stuck} (still asking `ms` on). `tab`: the
 *  service's page ({run(js, wait), tap(x, y), key(k), at()}, at being host + path); `gate`: {profiles, pin} (its pages'
 *  patterns); `sel`: {profileSel, pinSel} of its spec. */
export async function pickOn(tab, gate, sel, name, ms = 8000) {
  let to = null; try { to = JSON.parse(await tab.run(profileAtJs(sel.profileSel, name))); } catch {}
  if (!to) return { gone: true };
  await tab.tap(to.x, to.y);
  for (const t0 = Date.now(); Date.now() - t0 < ms;) {
    await sleep(300);
    const at = await tab.at();
    if (notPath(at)) continue;
    const p = pathOf(at), b = await pinUp(tab, gate, sel, p);
    if (b) return { pin: b.n };
    if (!gate.profiles.test(p)) return { ok: true };
  }
  return { stuck: true };
}
/** A PIN typed into the PIN step that is up, a key at a time into its first box (what a wrong one left there taken out
 *  first, from the last), and where that led: {ok} (it went on), {wrong: its own words} (it said so), {stuck} (still
 *  asking `ms` on, saying nothing), {gone} (no PIN step, or back at the profiles). Only the page's own words of refusal
 *  are taken for wrong: a page slow to go on is waited for. (Words of refusal still showing from a try before count once
 *  they have gone and come back, or still show 4 s on.) The digits are passed to the page alone: kept, logged and said nowhere. */
export async function pinOn(tab, gate, sel, pin, ms = 12000) {
  const p0 = pathOf(await tab.at());
  let b = null; try { b = JSON.parse(await tab.run(pinBoxesJs(sel.pinSel))); } catch {}
  if (!gate.pin.test(p0) && !b) return { gone: true };
  const before = pinSayOf(await tab.run(PIN_SAY_JS));
  if (b && b.filled) {
    await tab.tap(b.last.x, b.last.y);
    for (let i = 0; i <= b.n; i++) await tab.key('Backspace');
    try { b = JSON.parse(await tab.run(pinBoxesJs(sel.pinSel))) || b; } catch {}
  }
  if (b) await tab.tap(b.first.x, b.first.y);
  for (const d of String(pin)) await tab.key(d);
  let cleared = !before;
  for (const t0 = Date.now(); Date.now() - t0 < ms;) {
    await sleep(250);
    const at = await tab.at();
    if (notPath(at)) continue;
    const p = pathOf(at);
    if (!gate.pin.test(p) && !gate.profiles.test(p)) return { ok: true };
    if (!gate.pin.test(p) && !(await pinUp(tab, gate, sel, p))) return { gone: true }; // (back at the profiles)
    const say = pinSayOf(await tab.run(PIN_SAY_JS));
    if (!say) cleared = true;
    else if (cleared || say !== before || Date.now() - t0 > 4000) return { wrong: say };
  }
  const p = pathOf(await tab.at());
  if (!(await pinUp(tab, gate, sel, p))) return { gone: true };
  return { stuck: true };
}
/** A PIN that found no PIN step up, or none left after it: the tab at `at` (host + path) on a page of the service's own
 *  (`hosts`) that is neither "who is watching", its PIN step nor its sign-in (`out`) went on, the PIN taken (a try before
 *  it, slow to go on, had taken). */
export function pinTook(at, gate, hosts, out) {
  const s = String(at || ''), p = pathOf(s);
  return !notPath(s) && hosts.test(s.split('/')[0]) && !gate.profiles.test(p) && !gate.pin.test(p) && !out.test(s);
}
/** The server is stopping: every service's open films left at once (each one's leaveAll), waited for `ms` at most, never
 *  throwing. True when all were left in time. */
export function leaveFilms(services, ms = 2000) {
  const all = Promise.all([...services].map(s => Promise.resolve().then(() => s.leaveAll()).catch(() => {}))).then(() => true);
  let timer = null;
  const late = new Promise(r => { timer = setTimeout(() => r(false), ms); });
  return Promise.race([all, late]).finally(() => clearTimeout(timer));
}
/** A recording asked for at `want` seconds while the service's player is at `now` ({t, dur, ad}): is the film moved there
 *  first? Not through an advert (the film is where the service left it), nor when its page has gone on to another film by
 *  itself since the last recording of the tab `it` (its next episode: the place asked for is the one before's; moved there,
 *  Crunchyroll's next episode jumped to its end and the one after it began, 2026-12-14). Notes the film it records. */
export function goesTo(it, want, now) {
  const movedOn = !!it.recFor && it.lenFor !== it.recFor;
  it.recFor = it.lenFor;
  return now.dur > 0 && want >= 0 && Math.abs(want - now.t) > 4 && want < now.dur - 1 && !now.ad && !movedOn;
}
const LIVE_BACK = 6 * 3600; // (how far back a live broadcast is offered, seconds)
/** One service, from its spec (lib/webservices.js). */
export function makeService(spec) {
  const id = spec.id, name = spec.name;
  const START = spec.start, PARKED = 'about:blank';
  const WATCH_JS = deep(watchJs(spec)), STAGE_ON = stageOn(spec), HERO_JS = heroJs(spec); // (deep: a player's controls can be inside its own web components, Disney+'s are)
  const FILM = biggest(spec.player), ROOT = spec.player ? `document.querySelector(${JSON.stringify(spec.player)})` : '';
  const enabled = () => process.platform === 'linux' && process.env[spec.env] !== '0';
  const available = () => process.env[spec.env] !== '0' && browser.available();
  const whyNot = () => process.env[spec.env] === '0' ? `${name} is switched off on this server (${spec.env}=0).`
    : browser.chromeComing() || browser.settling() ? `TesFlix was just updated or restarted, and ${name} is still getting ready. It takes a minute or two.`
      : `${name} isn’t in this build of TesFlix.`;

  const inst = new Map(); // person -> their tab of this service
  const uidNow = () => who.ctx().uid;
  // Signed in or not is noted beside the person's Chrome profiles (a note an older TesFlix reads too).
  const noteOf = (uid) => path.join(browser.dirOf(uid), id);
  const note = (uid, on) => { try { if (on) { fs.mkdirSync(browser.dirOf(uid), { recursive: true }); if (!fs.existsSync(noteOf(uid))) fs.writeFileSync(noteOf(uid), ''); } else fs.rmSync(noteOf(uid), { force: true }); } catch {} };
  const endedNow = (uid) => { const was = fs.existsSync(noteOf(uid)); note(uid, false); if (was) notices.ended(uid, id); };
  const kept = () => { try { return fs.existsSync(noteOf(uidNow())); } catch { return false; } };
  const account = () => { try { return labelOf(JSON.parse(fs.readFileSync(noteOf(uidNow()), 'utf8') || '{}').as); } catch { return ''; } };
  // Whose account it is, read off the service's own page (spec.whoJs: X's @name) while the tab is on one: nothing is opened
  // for it. It takes the place of what was typed at the sign-in, which may be a phone number.
  const noteWho = (uid, as) => { try { fs.mkdirSync(browser.dirOf(uid), { recursive: true }); fs.writeFileSync(noteOf(uid), JSON.stringify({ as })); } catch {} };
  async function learnWho(it, tries = 1) {
    let as = '';
    for (let i = 0; spec.whoJs && it.cdp && !as && i < tries; i++) { if (i) await sleep(250); as = labelOf(await evalIn(it, spec.whoJs)); }
    if (as && fs.existsSync(noteOf(it.uid))) noteWho(it.uid, as);
    return as;
  }
  const nameNow = () => { const it = spec.whoJs && inst.get(uidNow()); return !!(it && it.cdp && !it.parked) && kept() && !account(); };
  const whoIs = async () => (account() || !nameNow() ? account() : learnWho(inst.get(uidNow()), 4));
  // Seen or heard just now (lib/browser.js onUsing), as Netflix's: its page out at all, read, watched, playing or signed in on. Another
  // service's read then doesn't take the screen from it; its own reads bring its tab up only by browser.mayTake (readRows).
  browser.onUsing(id, (uid) => { const it = inst.get(uid); return !!it && !!it.cdp && !it.parked; });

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
    if (b) browser.release(b, id);
  }
  browser.onGone(id, (uid) => { const it = inst.get(uid); if (it && it.b) { it.b = null; stop(it); } });
  browser.onParked(id, (uid) => { const it = inst.get(uid); return !!it && it.parked; }); // (for the memory kept of its Chrome, lib/browsermem.js)
  browser.onLose(id, (uid) => { const it = inst.get(uid); if (it) park(it, true); });

  // Put away (a blank page) when nobody is looking and nothing is recorded: front pages play previews with sound.
  function park(it, now) {
    if (!it.cdp || it.parked) return;
    if (now) { if (it.endFilm) it.endFilm(); for (const ws of [...it.viewers]) { try { ws.close(); } catch {} } }
    else if (it.viewers.size || it.filming) return;
    else if (!fs.existsSync(noteOf(it.uid))) return; // (not while someone is signing in)
    it.parked = true;
    const blank = () => { if (it.cdp && it.parked) it.cdp.send('Page.navigate', { url: PARKED }).catch(() => {}); };
    if (spec.letGo) letGo(it).catch(() => {}).then(blank); else blank();
  }
  // A player that counts its stream as playing until its own site has left it (spec.letGo: Crunchyroll's holds one of the
  // person's streams for minutes after its page is put away or another is opened over it): its page is left the way a
  // person leaves it first, by its own link to its front page, and given a moment (3 s at most) to end its stream.
  const LET_GO_JS = String.raw`(() => {
    const want = ${JSON.stringify(new URL(START).pathname)};
    const a = [...document.querySelectorAll('a[href]')].find(a => { try { const u = new URL(a.getAttribute('href'), location.href); return u.origin === location.origin && u.pathname === want; } catch { return false; } });
    if (!a) return false;
    a.click();
    return true;
  })()`;
  async function letGo(it) {
    if (!spec.letGo || !it.cdp || !spec.watch.test(await hpNow(it)) || !(await evalIn(it, LET_GO_JS))) return;
    for (let i = 0; i < 12 && it.cdp && (spec.watch.test(await hpNow(it)) || await evalIn(it, `!!(${FILM})`)); i++) await sleep(200);
    await sleep(600);
  }
  // A service whose catalogue is asked for directly (spec.reader.quiet: Disney+): after a read its tab rests on a page of
  // its own that plays nothing, where the next read can ask at once. Put away all the same: not seen, not heard.
  const QUIET = spec.reader && spec.reader.quiet ? new URL(spec.reader.quiet, spec.origin).href : '';
  function rest(it) {
    if (!QUIET) return park(it, true);
    if (!it.cdp) return;
    if (it.endFilm) it.endFilm();
    for (const ws of [...it.viewers]) { try { ws.close(); } catch {} }
    it.parked = true;
    hpNow(it).then(at => { if (it.parked && it.cdp && !at.endsWith(spec.reader.quiet)) it.cdp.send('Page.navigate', { url: QUIET }).catch(() => {}); }).catch(() => {});
  }
  async function unpark(it) {
    it.usedAt = Date.now();
    if (it.b) await browser.use(it.b, id);
    if (!it.parked || !it.cdp) return;
    it.parked = false;
    await it.cdp.send('Page.navigate', { url: START }).catch(() => {});
    await sleep(1200);
  }
  async function keepToService(it) {
    const cdp = it.cdp;
    let main = '';
    try { main = ((await cdp.send('Page.getFrameTree')).frameTree.frame || {}).id || ''; } catch {}
    it.mainIs = (fid) => { if (fid) main = fid; };
    cdp.on['Fetch.requestPaused'] = (p) => {
      const ok = mayOpen(spec, (p.request || {}).url, !main || p.frameId === main);
      (ok ? cdp.send('Fetch.continueRequest', { requestId: p.requestId }) : cdp.send('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: 204 })).catch(() => {});
    };
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*', resourceType: 'Document' }] }).catch(() => {});
    await cdp.send('Page.setDownloadBehavior', { behavior: 'deny' }).catch(() => {});
  }
  function start(it) {
    if (it.up) return it.up;
    it.up = (async () => {
      const b = await browser.start(it.uid, id);
      it.b = b; it.display = b.display; it.sink = b.sink;
      it.cdp = await browser.tab(b, id, 'about:blank');
      await it.cdp.send('Page.enable');
      if (spec.reader && spec.reader.TAP_JS) await it.cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: spec.reader.TAP_JS }).catch(() => {});
      if (spec.hide) await it.cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: hideJs(spec.hide) }).catch(() => {});
      await keepToService(it);
      it.cdp.on['Page.frameNavigated'] = (p) => {
        const f = p.frame || {};
        if (f.parentId) return;
        if (it.mainIs) it.mainIs(f.id);
        if (!mayOpen(spec, f.url, true)) { it.cdp.send('Page.navigate', { url: START }).catch(() => {}); return; }
        if (it.viewers.size) setTimeout(() => recast(it).catch(() => {}), 400);
      };
      if (browser.mayTake(b, id)) await browser.use(b, id); // (not over another service being seen or heard: a catalogue read starts this tab too; what plays or signs in brings it up itself)
      await it.cdp.send('Page.navigate', { url: START }).catch(() => {});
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
  const evalIn = async (it, expression, wait) => { try { return (await it.cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: !!wait })).result.value; } catch { return null; } };
  // Some sites show their pages to anyone (Prime Video): signed in is then told by the sign-in cookie the site sets.
  const hasCookie = async (it) => { const r = await it.cdp.send('Network.getCookies', { urls: spec.authCookie.urls }).catch(() => null); return r ? (r.cookies || []).some(c => spec.authCookie.name.test(c.name)) : undefined; };
  const where = async (it) => { let v = null; try { v = JSON.parse(await evalIn(it, WHERE)); } catch { return null; } if (v && spec.authCookie) v.c = await hasCookie(it); return v; };
  const hpNow = async (it) => String((await evalIn(it, 'location.hostname + location.pathname')) || '');
  // A page can look signed in for a moment before the site sends someone signed out on to its sign-in: believed once it has for a few seconds.
  const settled = (it, v) => { if (v !== true) { it.inSince = 0; return v; } if (!it.inSince) it.inSince = Date.now(); return Date.now() - it.inSince >= 4000 ? true : null; };
  // (Also what follows a pick there: Disney+'s page for a profile's PIN is /profiles/select/enter-pin/…, seen 2026-12-15. Left out, the person was
  // taken back to TesFlix's view before the PIN could be typed, then to "who is watching" again, for ever.)
  const PROFILES = spec.profiles || PROFILE_PAGES;
  const PIN_PAGE = PIN_PAGES; // (the picked profile asks for its PIN: typed on the live page or from TesFlix's sheet, never left by us)

  async function status() {
    const uid = uidNow(), it = inst.get(uid);
    const out = { name, available: available(), error: available() ? undefined : whyNot(), soon: !available() && /getting ready/.test(whyNot()), running: !!(it && it.cdp), page: '', title: '', signedIn: null, kept: kept(), as: account(),
      phone: spec.phone !== false, tabs: spec.pages.map(([k, l]) => ({ k, l })), gate: false, me: (it && it.me) || (picksNow()[uid] ? { name: String(picksNow()[uid]), pic: '' } : null) }; // (me: who is watching, as last picked)
    if (!out.running || it.parked) return out;
    const v = await where(it);
    if (v) {
      out.page = spec.hosts.test(String(v.h || '')) ? String(v.p || '').slice(0, 200) : '';
      out.title = clip(v.t, 120);
      out.signedIn = settled(it, signedInAt(spec, v));
      out.gate = PROFILES.test(out.page) || (!!spec.chooser && !!(await evalIn(it, chooserUpJs(spec.chooser))));
      if (out.signedIn === true && !out.kept) { note(uid, true); out.kept = true; }
      if (out.signedIn === false && out.kept) { note(uid, false); out.kept = false; }
    }
    return out;
  }
  async function signOut() {
    const uid = uidNow(), it = inst.get(uid);
    if (it) stop(it);
    note(uid, false);
    await browser.forget(uid, spec.sites);
  }
  // (A title opened while the one before it was being let go of keeps its tab: the close was for the one before.)
  const close = () => { const it = inst.get(uidNow()); if (!it) return; const opens = it.opens || 0; if (spec.letGo) letGo(it).catch(() => {}).then(() => { if ((it.opens || 0) === opens) stop(it); }); else stop(it); };
  const inputOf = (m, size) => (m && m.t === 'home' ? [['Page.navigate', { url: START }]] : baseInput(m, size));

  // ---- The live picture (as lib/netflix.js view()) ----
  const sizeOf = (it) => it.fit || SCREEN;
  async function fit(it, f) {
    it.fit = f;
    if (!it.cdp || it.filming) return;
    if (f) await it.cdp.send('Emulation.setDeviceMetricsOverride', { width: f.w, height: f.h, deviceScaleFactor: f.scale, mobile: false }).catch(() => {});
    else await it.cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
  }
  const cast = (it) => { const s = sizeOf(it), k = s.scale || 1; return it.cdp.send('Page.startScreencast', { format: 'jpeg', quality: 70, maxWidth: Math.round(s.w * k), maxHeight: Math.round(s.h * k), everyNthFrame: 1 }).catch(() => {}); };
  const recast = async (it) => { if (!it.cdp || !it.viewers.size) return; await it.cdp.send('Page.stopScreencast').catch(() => {}); await cast(it); };
  async function view(ws) {
    const early = [];
    let handle = null;
    ws.on('message', (d, binary) => { if (handle) handle(d, binary); else if (early.length < 50) early.push([d, binary]); });
    const it = await start(instance(uidNow()));
    if (it.tile) throw fail(`${name} is playing in the multi-view.`, 409, 'IN_TILE'); // (its page is a tile's picture: nothing on it is pressed or brought up)
    it.viewers.add(ws);
    await unpark(it);
    it.usedAt = Date.now();
    const say = (o) => { try { ws.send(JSON.stringify(o)); } catch {} };
    if (it.fit && !it.filming) await fit(it, it.fit);
    say({ t: 'size', w: sizeOf(it).w, h: sizeOf(it).h });
    it.cdp.on['Page.screencastFrame'] = (p) => {
      it.usedAt = Date.now();
      const jpeg = Buffer.from(p.data, 'base64');
      it.shownAt = Date.now();
      for (const v of it.viewers) { try { if (v.readyState === 1 && v.bufferedAmount < 2e6) v.send(jpeg); } catch {} }
      it.cdp.send('Page.screencastFrameAck', { sessionId: p.sessionId }).catch(() => {});
    };
    const asked = Date.now();
    await cast(it);
    (async () => {
      for (let i = 0; i < 8; i++) {
        await sleep(1500);
        if (!it.cdp || ws.readyState !== 1 || (it.shownAt || 0) >= asked) return;
        await recast(it);
      }
    })();
    let snd = null;
    const soundTo = () => {
      snd = spawn(settings.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-fflags', 'nobuffer', '-f', 'pulse', '-fragment_size', '1920', '-i', `${it.sink}.monitor`,
        '-c:a', 'aac', '-b:a', '128k', '-ac', '2', '-ar', '48000', '-flush_packets', '1', '-f', 'adts', 'pipe:1'], { stdio: ['ignore', 'pipe', 'ignore'], env: soundEnv() });
      snd.on('error', () => {});
      snd.stdout.on('data', (chunk) => { try { if (ws.readyState === 1 && ws.bufferedAmount < 2e6) ws.send(chunk); } catch {} });
    };
    const take = (d, binary) => {
      if (binary || !it.cdp) return;
      let m; try { m = JSON.parse(d.toString()); } catch { return; }
      it.usedAt = Date.now();
      if (m && m.t === 'sound') { if (!snd) soundTo(); return; }
      if (m && m.t === 'home' && spec.letGo) { navigate(it, START)(); return; } // (its player let go of first)
      if (m && m.t === 'down') notePick(it, m);
      if (m && m.t === 'fit') { const f = fitOf(m); if (f && !it.filming) fit(it, f).then(() => { for (const v of it.viewers) { try { v.send(JSON.stringify({ t: 'size', w: f.w, h: f.h })); } catch {} } return recast(it); }).catch(() => {}); return; }
      for (const [method, params] of inputOf(m, sizeOf(it))) it.cdp.send(method, params).catch(() => {});
    };
    let told = '';
    const boxes = setInterval(async () => {
      if (!it.cdp || ws.readyState !== 1) return;
      const list = boxesOf(await evalIn(it, BOXES), sizeOf(it)), s = JSON.stringify(list);
      if (s !== told) { told = s; say({ t: 'boxes', list }); }
    }, 500);
    let onFilm = null;
    const pageLook = setInterval(async () => {
      if (!it.cdp || ws.readyState !== 1) return;
      let v = null; try { v = JSON.parse(await evalIn(it, LOOK)); } catch {}
      if (!v) return;
      const w = (spec.watch.test(v.hp) && v.has) || v.big;
      if (w !== onFilm) { onFilm = w; say({ t: 'page', watch: w }); }
    }, 600);
    const gone = () => { if (snd) { try { snd.kill('SIGKILL'); } catch {} snd = null; } clearInterval(boxes); clearInterval(pageLook); it.viewers.delete(ws); if (!it.viewers.size && it.cdp) it.cdp.send('Page.stopScreencast').catch(() => {}); };
    ws.on('close', gone);
    ws.on('error', gone);
    handle = take;
    for (const [d, binary] of early.splice(0)) take(d, binary);
  }

  // ---- Signing in from a phone (as lib/netflix.js: the service's own steps, typed in for the person) ----
  const EMPTY = { head: '', notes: [], fields: [], buttons: [] };
  async function readForm(it) {
    let v = null; try { v = JSON.parse(await evalIn(it, READ_FORM)); } catch {}
    if (!v || !spec.hosts.test(String(v.h || ''))) return { signedIn: null, form: EMPTY };
    const way = !v.fields.length && (v.buttons || []).find(b => PASSWORD_WAY.test(String(b.text || '').trim()));
    const agree = !v.fields.length && CONSENT_ABOUT.test([v.head, ...(v.notes || []).map(n => (n && typeof n === 'object' ? n.t : n)), v.t].join(' ')) && (v.buttons || []).find(b => CONSENT_BTN.test(String(b.text || '').trim()));
    if (agree && it.agreed !== `${v.h}${v.p}`) {
      it.agreed = `${v.h}${v.p}`;
      await pressTagged(it, agree.i);
      await sleep(2500);
      return readForm(it);
    }
    if (way && it.wayPressed !== `${v.p}|${way.text}`) {
      it.wayPressed = `${v.p}|${way.text}`;
      await pressTagged(it, way.i);
      await sleep(2500);
      return readForm(it);
    }
    const signedIn = settled(it, signedInAt(spec, (await where(it)) || v)), form = stepsOf(formOf(v));
    if (!form.fields.length && !signedIn) { // (a code's boxes drawn over by their own styled squares, MyDisney's: read on their own)
      let c = null; try { c = JSON.parse(await evalIn(it, OTP_JS)); } catch {}
      if (c && c.i) form.fields = [{ i: c.i, label: 'Code from your email or texts', kind: 'code', max: Number(c.max) || 0, num: true }];
    }
    // Whose account it is, for Settings: the email typed on the phone, or the one a sign-in page shows when it remembers it (MyDisney's).
    if (!signedIn && !it.typedEmail) { const m = await evalIn(it, String.raw`(String((document.body && document.body.innerText) || '').match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/) || [''])[0]`); if (m) it.seenEmail = m; }
    if (signedIn) {
      const as = labelOf(it.typedEmail || it.seenEmail || '');
      if (as) noteWho(it.uid, as);
      it.typedEmail = ''; it.seenEmail = '';
    }
    // A later step asking for the email again beside the password (HBO Max): filled in from the earlier step, not asked again.
    it.kinds = new Map(form.fields.map(f => [String(f.i), f.kind]));
    const raw = new Map((v.fields || []).map(f => [f.i, f]));
    if (form.fields.some(f => f.kind === 'password') && form.fields.length > 1) {
      for (const f of form.fields.filter(f => f.kind === 'email')) {
        if (!(raw.get(f.i) || {}).filled) { if (!it.typedEmail || !(await tagged(it, f.i, true))) continue; await it.cdp.send('Input.insertText', { text: it.typedEmail }).catch(() => {}); }
        form.fields = form.fields.filter(x => x !== f);
      }
    }
    // A page with nothing to type that isn't a sign-in step (its storefront, before its sign-in has opened) shows the phone nothing yet.
    return { signedIn, form: form.fields.length || spec.signedOut.test(`${v.h}${v.p || ''}`) ? form : EMPTY };
  }
  async function signIn() {
    const it = await start(instance(uidNow()));
    it.usedAt = Date.now();
    await unpark(it); // (its tab to the front: the server has made it this sign-in's first, lib/players.js)
    await toSignInPage(it);
    const r = await readForm(it);
    if (r.signedIn) note(it.uid, true);
    return r;
  }
  // Signed out, a service's front page is often its sign-up: its sign-in page is opened instead (its own address, else its own "Sign in" link), once for each sign-in.
  async function toSignInPage(it) {
    if (Date.now() - (it.toSigninAt || 0) < 10 * 60e3) return;
    if (signedInAt(spec, await where(it)) === true) return;
    if (spec.signin) { it.toSigninAt = Date.now(); await it.cdp.send('Page.navigate', { url: spec.signin }).catch(() => {}); await sleep(2500); return; }
    let to = null; try { to = JSON.parse(await evalIn(it, SIGN_LINK)); } catch {}
    if (!to && spec.signinLast && (it.signinLooks = (it.signinLooks || 0) + 1) >= 3) to = { href: spec.signinLast }; // (no link found in three looks: its sign-in's known address)
    if (!to) return; // (its page may not have drawn yet: looked for again on the phone's next ask)
    it.toSigninAt = Date.now(); it.signinLooks = 0;
    if (to.href && mayOpen(spec, to.href, true)) await it.cdp.send('Page.navigate', { url: to.href }).catch(() => {});
    else if (to.x != null) for (const [method, params] of [...inputOf({ t: 'down', x: to.x, y: to.y }, sizeOf(it)), ...inputOf({ t: 'up', x: to.x, y: to.y }, sizeOf(it))]) await it.cdp.send(method, params).catch(() => {});
    await sleep(2500);
  }
  /** On-screen sign-in: the service's sign-in page, in the person's tab. */
  async function toSignIn() {
    const it = await start(instance(uidNow()));
    it.usedAt = Date.now();
    await unpark(it); // (its tab to the front: the server has made it this sign-in's first, lib/players.js)
    it.toSigninAt = 0;
    await toSignInPage(it);
  }
  // A box or button READ_FORM marked (data-tc-i): brought into view, and where it is; pressed as a person would.
  const tagged = async (it, i, focus) => {
    const v = await evalIn(it, `(() => { ${DEEP} const e = __all('[data-tc-i="${Number(i) | 0}"]')[0]; if (!e) return null; e.scrollIntoView({ block: 'center' }); ${focus ? 'e.focus(); if (e.select) e.select();' : ''} const r = e.getBoundingClientRect(); return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2, one: e.maxLength === 1 }); })()`);
    return v ? JSON.parse(v) : null;
  };
  const pressTagged = async (it, i) => {
    const b = await tagged(it, i, false);
    if (b) for (const [method, params] of [...inputOf({ t: 'down', x: b.x, y: b.y }, sizeOf(it)), ...inputOf({ t: 'up', x: b.x, y: b.y }, sizeOf(it))]) await it.cdp.send(method, params).catch(() => {});
  };
  async function signInDo({ fields = {}, press = 0 } = {}) {
    const it = await start(instance(uidNow()));
    it.usedAt = Date.now();
    await unpark(it); // (its tab to the front: the server has made it this sign-in's first, lib/players.js)
    const at = (i, focus) => tagged(it, i, focus);
    // (typed a key at a time, as a person types: a whole word put in at once is taken for a robot's by some, Hulu's MyDisney sign-in)
    const typeIn = async (text) => {
      for (const ch of text) {
        await it.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', text: ch, unmodifiedText: ch, key: ch }).catch(() => {});
        await it.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch }).catch(() => {});
        await sleep(35 + Math.round(Math.random() * 45));
      }
    };
    let went = false;
    for (const [i, text] of Object.entries(fields || {}).slice(0, 7)) {
      if (typeof text !== 'string' || !text || text.length > 200) continue;
      if (it.kinds && it.kinds.get(String(i)) === 'email') it.typedEmail = text;
      const box = await at(i, true);
      if (!box) continue;
      if (box.one) went = true;
      await typeIn(box.one ? text.replace(/[\s-]/g, '') : text); // (a whole code into its row of boxes, a digit each)
      await sleep(120);
    }
    // After a press the service may take a while to answer (Amazon checks the password, then may ask for a code): waited for, up to 8 s.
    const look = () => evalIn(it, 'location.href + "|" + document.title + "|" + (document.body ? document.body.innerText.length : 0)');
    const before = await look();
    const answered = async () => { for (let i = 0; i < 16; i++) { await sleep(500); if (i >= 2 && (await look()) !== before) { await sleep(800); return; } } };
    if (press) {
      await pressTagged(it, press);
      await answered();
    } else if (Object.keys(fields || {}).length) {
      if (!went) for (const [method, params] of inputOf({ t: 'key', k: 'Enter' })) await it.cdp.send(method, params).catch(() => {});
      await answered();
    }
    const r = await readForm(it);
    if (r.signedIn) note(it.uid, true);
    return r;
  }

  // ---- The film ----
  const NONE = { watch: false, playing: false, has: false, t: 0, dur: 0, title: '' };
  async function playing() {
    const it = inst.get(uidNow());
    if (!it || !it.cdp || it.parked) return NONE;
    it.usedAt = Date.now();
    let s; try { s = JSON.parse(await evalIn(it, WATCH_JS)); } catch { return NONE; }
    if (!s) return NONE;
    if (it.lenFor !== s.hp) { it.lenFor = s.hp; it.len = 0; it.lead = null; it.lastT = 0; it.wakes = 0; it.wasAd = false; }
    // The film's length and place are on the player's own seek bar alone (a video with no length of its own, or an advert
    // showing), and the bar is there only while its controls show: the mouse is moved over the player and it is looked at
    // again. While no length is known, and as an advert ends (the bar says where the film is from there). A few times, seconds apart.
    if (it.wasAd && !s.ad) { it.lead = null; it.wakes = Math.min(it.wakes || 0, 3); it.relook = true; }
    it.wasAd = !!s.ad;
    if (s.has && s.from !== 'bar' && s.from !== 'video' && (!it.len || it.relook) && (it.wakes || 0) < 6 && Date.now() - (it.wokeAt || 0) > 3000 && !it.seeking) {
      it.wokeAt = Date.now(); it.wakes = (it.wakes || 0) + 1;
      await it.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(sizeOf(it).w / 2) + (it.wakes % 2 ? 12 : -12), y: Math.round(sizeOf(it).h / 2) }).catch(() => {});
      await sleep(350);
      try { const again = JSON.parse(await evalIn(it, WATCH_JS)); if (again && again.from === 'bar') s = again; } catch {}
    }
    // Where the film is, off its bar, against the video's own clock: kept, and added to that clock while the bar is away.
    if (s.from === 'bar' && !s.ad) { it.lead = s.t - s.vt; it.relook = false; }
    else if (!s.ad && s.from !== 'video' && it.lead != null) s.t = Math.max(0, s.vt + it.lead);
    if (s.ad) s.t = it.lastT || s.t; else it.lastT = s.t; // (an advert: the film waits where it was)
    const out = { watch: ((spec.watch.test(s.hp) && s.has) || (s.big && s.has)) && !s.pv, playing: s.playing, has: s.has, t: s.t, dur: s.dur, end: s.end, vt: s.vt, shown: s.shown, w: s.w, h: s.h, own: false,
      title: titleOf(spec, s.title) || (it.opened && it.opened.title) || '', ...(s.ad ? { ad: { left: String(s.ad.left || '').slice(0, 8) } } : {}), ...(s.ended ? { ended: true } : {}) };
    if (it.opened && it.opened.by) out.station = it.opened.by; // (who posted it, X's)
    // Live: no length and no place, as any live channel; how far behind its live end it is, and how far back it goes.
    if (s.air) { it.len = 0; const to = Number(s.air.to) || 0; Object.assign(out, { live: true, dur: 0, behind: Math.max(0, to - s.vt), back: Math.max(0, to - (Number(s.air.from) || 0)) }); }
    // Live by a length that grows (lib/seek.js grown): paused and played as Netflix's is, with nothing to go back in.
    const late = s.air || s.pv || s.ad ? null : grown(it, s.hp, s), grew = !s.air && !!it.grows && it.grows.live && it.grows.id === s.hp;
    if (grew) { it.len = 0; Object.assign(out, { live: true, dur: 0, behind: late || 0, back: 0, grew: true }); }
    // (X goes on, or plays the same again, by its own switch: public/playback.js webNext.)
    if (id !== 'xcom' && !it.seeking) {
      it.ending = endingOf(it.ending, { id: s.hp, t: s.t, dur: s.dur || it.len, up: out.watch && (spec.watch.test(s.hp) || !it.ending || it.ending.id === s.hp), ended: s.ended, live: !!out.live, ad: !!s.ad, ads: !!spec.ad, at: Date.now() });
      if (it.ending && it.ending.over) out.over = true;
    }
    const no = refusalOf(s.no);
    if (no) out.refused = no; // (its player's own notice that it won't play, spec.refused)
    // A length read off the player's controls comes and goes with them: the first one found for this film is kept, so it never seems to change.
    // (Never a preview's, which can share the film's address.)
    if (out.dur > 0 && !it.len && !s.pv) it.len = out.dur;
    if (it.len) out.dur = it.len;
    it.air = !!s.air;
    if (it.filming && it.rec) out.rec = it.rec;
    return out;
  }
  async function playingSoon() {
    let s = await playing();
    for (let i = 0; i < 45 && !s.has && !s.refused; i++) { await sleep(400); s = await playing(); }
    // A player says how long the film is a moment after its picture starts: waited for (a live channel never says, so not for long), or the vehicle's player would treat it as live, with no time bar.
    // (On a page that can be live, a length may be a live broadcast's so far: looked at for up to 4 s, its controls showing, before it is taken for a film's.)
    const could = () => { const it = inst.get(uidNow()); return !!(spec.live && it && spec.live.test(it.lenFor || '')); };
    for (let i = 0; i < 15 && s.has && !s.live && (!(s.dur > 0) || (could() && i < 10)); i++) {
      await sleep(400);
      // A player shows its controls (its time labels among them) while the mouse moves over it: moved a little each look.
      const it = inst.get(uidNow());
      if (it && it.cdp && (i >= 3 || could())) await it.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(sizeOf(it).w / 2) + (i % 2 ? 12 : -12), y: Math.round(sizeOf(it).h / 2) }).catch(() => {});
      s = await playing();
    }
    for (let i = 0; i < 3 && s.has && unsure(inst.get(uidNow()) || {}, s); i++) { await sleep(600); s = await playing(); }
    if (s.has && !(s.dur > 0) && !s.live) { // (no length found: what the player page offers, for the log, to learn where this service keeps it)
      const it = inst.get(uidNow());
      if (it && it.cdp) console.warn(`${name} player: no film length found; the page offers ${String(await evalIn(it, PLAYER_PROBE)).slice(0, 1500)}`);
    }
    return s;
  }
  const moves = seeker({ name, video: FILM, root: ROOT, byPlayer: !!spec.seekByPlayer, stageOn: STAGE_ON, stageOff: STAGE_OFF, size: (it) => sizeOf(it), where: () => playing() });
  async function playPause(on) {
    const it = inst.get(uidNow());
    if (!it || !it.cdp) return;
    it.usedAt = Date.now();
    if (!on && it.air) return; // (live: paused in the vehicle's player alone, which asks for it again from as far back: public/player.js pause)
    await moves.play(it, on);
  }
  /** A live broadcast at `behind` seconds behind its live end (0: live, as close as its player keeps it). */
  async function placeLive(it, behind) {
    const now = await playing();
    if (!now.live) return now;
    const want = Math.max(6, Math.min(Number(behind) || 0, now.back - 5));
    if (Math.abs(now.behind - want) > 6) {
      await evalIn(it, `(() => { const v = ${FILM}; if (!v) return false; const n = v.seekable.length; v.currentTime = Math.max(0, (isFinite(v.duration) ? v.duration : n ? v.seekable.end(n - 1) : 0) - ${want.toFixed(1)}); return true; })()`);
      for (let i = 0; i < 20; i++) { await sleep(300); const s = await playing(); if (s.live && s.playing && Math.abs(s.behind - want) < 12) return s; }
    }
    return playing();
  }
  async function seek(t) {
    const it = inst.get(uidNow());
    if (!it || !it.cdp) throw fail(`Open ${name} and start something first.`, 409, 'WEB_IDLE');
    it.usedAt = Date.now();
    return moves.seek(it, t);
  }
  // Its own subtitles and audio languages, chosen in its own player (lib/subtitles.js).
  const cc = subtitler({ name, video: FILM, root: ROOT, stageOn: STAGE_ON, stageOff: STAGE_OFF, size: (it) => sizeOf(it), escape: !spec.noEscape });
  const filmTab = () => { const it = inst.get(uidNow()); if (!it || !it.cdp) throw fail(`Open ${name} and start something first.`, 409, 'WEB_IDLE'); it.usedAt = Date.now(); return it; };
  async function subs(fresh = false) { const it = filmTab(); return cc.list(it, await hpNow(it), fresh); }
  async function setSubs(kind, choice) { const it = filmTab(); return cc.choose(it, await hpNow(it), kind, choice); }
  const openedArt = () => { const it = inst.get(uidNow()); return (it && it.opened && it.opened.art) || ''; };
  /** Start a title (its path on the service's site): its page opened, and its Play pressed. {own: true} when it didn't start by itself (the person presses Play on the live picture). */
  async function open(item) {
    if (!idOk(spec, item)) throw fail(`That isn’t a ${name} title.`, 400);
    const url = new URL(item, spec.origin);
    if (url.origin !== spec.origin) throw fail(`That isn’t a ${name} title.`, 400);
    const it = await start(instance(uidNow()));
    it.usedAt = Date.now();
    // Held as a read of its pages is (alone): one beginning while the title opened took the tab to the front page, whose
    // featured title's Play was then pressed (2026-12-14). A read asked for meanwhile waits, and finds the film.
    return alone(it, () => opening(it, item, url));
  }
  async function opening(it, item, url) {
    const until = Date.now() + OPEN_MS; // (all of it, a profile picked and the title asked for again included: the page waits 30 s)
    if (it.b) await browser.use(it.b, id);
    let art = '', title = '', by = '';
    for (const { data } of (it.homes ? it.homes.values() : [])) for (const r of (data && data.rows) || []) for (const t of r.items || []) if (!art && t.id === item) { art = t.art; title = t.title; by = t.by || ''; }
    it.opened = { id: item, art, title, by };
    it.opens = (it.opens || 0) + 1;
    it.recFor = ''; it.grows = null; it.lateFor = ''; it.ending = null; // (a title of ours: its first recording goes where it is asked, streamFilm)
    it.parked = false; it.native = true;
    // What was read is kept, but for the pages that say what is being watched (the front page; any with a "continue watching" row): those are read again.
    if (it.homes) for (const [k, h] of [...it.homes]) if (k === spec.pages[0][0] || (((h.data || {}).rows) || []).some(r => r.cw)) it.homes.delete(k);
    await letGo(it).catch(() => {}); // (another film over one playing: the first let go of, spec.letGo)
    await it.cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
    await it.cdp.send('Page.navigate', { url: url.href }).catch(() => {});
    for (let i = 0, pressed = -6, again = false, gatePicked = false; i < 40 && Date.now() < until; i++) {
      await sleep(400);
      const s = await playing(), at = await hpNow(it);
      // (the title's own address, or a catalogue page the service sent the tab to instead: ownAt, catalogueAt)
      const own = ownAt(at, url.pathname), stray = !own && catalogueAt(spec, at);
      if (s.watch && s.has && !stray) { it.openedAt = Date.now(); return { ok: true }; }
      // (its player's own refusal, a stream limit: said in its words, and nothing more pressed, spec.refused. Pressed on, its
      //  next episode's link was taken for Play, each refused in turn.)
      if (s.refused) throw fail(s.refused, 409, 'WEB_REFUSED');
      // "Who is watching" came up where the title was asked for (a sign-in with no profile chosen yet): the profile the person
      // picked before is picked once; else, or where it asks for its PIN, the person does it on the live picture. Nothing is pressed there.
      if (PROFILES.test(at.replace(/^[^/]*/, ''))) {
        if (i < 3) continue;
        if (!gatePicked && (gatePicked = await pickProfile(it))) {
          await sleep(2500);
          if (!PIN_PAGE.test(await hpNow(it))) { i = 0; pressed = -6; await it.cdp.send('Page.navigate', { url: url.href }).catch(() => {}); continue; }
        }
        throw fail('Choose who’s watching first.', 409, 'WEB_GATE');
      }
      // A title's page, not its player: its Play is pressed, as a person would. As soon as it is there (looked for from
      // 0.8 s; it was first pressed at 2.4 s), then again every 2.4 s while nothing plays. Before 2.4 s only on the title's
      // own address: the page before it may still be showing, with a Play of its own. Never on a catalogue page.
      if (i >= 1 && i - pressed >= 6 && (own || (i >= 5 && !stray))) {
        if (i >= 5) await evalIn(it, DISMISS_JS);
        // (on its player's page, its film not yet drawn, a link to another address is the next episode's: only a Play of the page's own, spec.watch)
        let b = null; try { b = JSON.parse(await evalIn(it, s.watch || spec.watch.test(at) ? PLAY_HERE : PLAY_JS)); } catch {}
        if (b) pressed = i;
        if (b) for (const [method, params] of [...inputOf({ t: 'down', x: b.x, y: b.y }, sizeOf(it)), ...inputOf({ t: 'up', x: b.x, y: b.y }, sizeOf(it))]) await it.cdp.send(method, params).catch(() => {});
      }
      // On a catalogue page 2 s on: the title is asked for once more; still there 4 s after that, it is left for the
      // person on the live picture, and nothing is started for them.
      if (stray && i >= 5 && !again) {
        console.warn(`${name}: opening ${url.pathname} came to ${at}; asked for once more`);
        again = true; i = 0; pressed = -6;
        await it.cdp.send('Page.navigate', { url: url.href }).catch(() => {});
      } else if (stray && again && i >= 10) {
        console.warn(`${name}: opening ${url.pathname} came to ${at} again; its own page is shown, nothing pressed`);
        return { ok: true, own: true };
      }
      if (spec.signedOut.test(at)) { endedNow(it.uid); throw fail(`Sign in to ${name} first.`, 401, 'WEB_SIGNED_OUT'); }
    }
    // Given up: its own page is shown, where the person presses Play. A film a late press started there is paused, so
    // nothing plays with nobody watching (the page may have gone meanwhile).
    const s = await playing().catch(() => NONE);
    if (s.has && s.playing) await moves.play(it, false).catch(() => {});
    return { ok: true, own: true };
  }
  async function leave() {
    const it = inst.get(uidNow());
    if (!it || !it.cdp) return;
    await playPause(false);
    if (it.native) { it.native = false; park(it, true); return; }
    await evalIn(it, 'history.length > 1 && history.back()');
  }

  // ---- Who is watching: the profile the person picked on the live page, picked by itself from then on ----
  const pickFile = path.join(settings.configDir, `web-${id}-profiles.json`);
  let picks = null;
  const picksNow = () => { if (!picks) { try { picks = JSON.parse(fs.readFileSync(pickFile, 'utf8')) || {}; } catch { picks = {}; } } return picks; };
  // (Its tiles read as TesFlix's sheet reads them, profilesJs: the name noted here is the one the sheet shows.)
  const nameAt = (x, y) => String.raw`(() => {
    if (!(${spec.chooser ? chooserUpJs(spec.chooser) : 'false'}) && (!${PROFILES}.test(location.pathname) || ${PIN_PAGE}.test(location.pathname))) return null;
    ${TILES(spec.profileSel)}
    const e = document.elementFromPoint(${x}, ${y}), t = e && __tiles().find(t => t.box.contains(e));
    return t ? t.name : null;
  })()`;
  const keepPick = (it, who) => {
    if (picksNow()[it.uid] === who) return;
    picksNow()[it.uid] = who;
    it.homes = null; // (what was read of its pages was another profile's)
    try { fs.writeFileSync(pickFile, JSON.stringify(picks)); } catch {}
  };
  function notePick(it, m) {
    const x = Math.round(Number(m.x)) || 0, y = Math.round(Number(m.y)) || 0;
    it.cdp.send('Runtime.evaluate', { expression: nameAt(x, y), returnByValue: true }).then(r => {
      const p = profilesOf([{ n: r && r.result && r.result.value }])[0];
      if (!p) return;
      keepPick(it, p.name);
      it.me = { name: p.name, pic: ((it.faces || []).find(f => f.name === p.name) || {}).pic || '' };
    }).catch(() => {});
  }
  const pressAt = async (it, x, y) => { for (const [method, params] of [...inputOf({ t: 'down', x, y }, sizeOf(it)), ...inputOf({ t: 'up', x, y }, sizeOf(it))]) await it.cdp.send(method, params).catch(() => {}); };
  async function pickProfile(it) {
    const want = picksNow()[it.uid];
    if (!want) return false;
    let b = null; try { b = JSON.parse(await evalIn(it, profileAtJs(spec.profileSel, want))); } catch {}
    if (!b) return false;
    await pressAt(it, b.x, b.y);
    return true;
  }

  // ---- Who is watching, from TesFlix's own sheet (public/svcwho.js): its profiles read off its own page, one pressed there, its PIN typed into its boxes ----
  // A film open in its tab (recorded for one of the person's screens, a multi-view tile's, just opened, or paused on its
  // player's page) has the one tab: who is watching isn't changed under it.
  const GATE = { profiles: PROFILES, pin: PIN_PAGE }, SEL = { profileSel: spec.profileSel || '', pinSel: spec.pinSel || '' };
  const filmOpen = async (it) => !!it.tile || !!it.filming || justOpened(it) || await onFilm(it);
  const playingNow = () => fail(`Close what’s playing on ${name} first. It switches profiles on the page it plays on.`, 409, 'WEB_PLAYING');
  const keyIn = async (it, k) => {
    const d = /^[0-9]$/.test(k), key = d ? { key: k, code: `Digit${k}`, windowsVirtualKeyCode: 48 + Number(k), text: k, unmodifiedText: k } : { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 };
    await it.cdp.send('Input.dispatchKeyEvent', { type: d ? 'keyDown' : 'rawKeyDown', ...key }).catch(() => {});
    await it.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key, text: undefined, unmodifiedText: undefined }).catch(() => {});
    await sleep(60 + Math.round(Math.random() * 40));
  };
  const tabOf = (it) => ({ run: (js, wait) => evalIn(it, js, wait), tap: (x, y) => pressAt(it, x, y), key: (k) => keyIn(it, k), at: () => gateAt(it) });
  const gateAt = (it) => chooserAt(spec.chooser, (js) => evalIn(it, js), () => hpNow(it));
  const onGate = async (it) => { const p = pathOf(await gateAt(it)); return PROFILES.test(p) && !PIN_PAGE.test(p); };
  // (A live picture of its page just closed, the sheet opened over it: its socket may not have closed yet. Waited for, then let go.)
  async function letLiveGo(it) {
    for (let i = 0; i < 10 && it.viewers.size && !it.filming; i++) await sleep(200);
    for (const ws of [...it.viewers]) { try { ws.close(); } catch {} }
  }
  // Its "who is watching" page: showing already, or its own address (spec.profilePage), or else where its own pages link to one.
  async function toProfiles(it) {
    it.parked = false;
    if (browser.mayTake(it.b, id)) await browser.use(it.b, id); // (pressed as drawn: in front when it can be)
    if (await onGate(it)) return true;
    let to = spec.profilePage ? new URL(spec.profilePage, spec.origin).href : '';
    const bring = async () => !!spec.chooser && !!(await evalIn(it, chooserOpenJs(spec.chooser)));
    if (!(await bring())) await navigate(it, to || START)();
    for (let i = 0; i < 16; i++) {
      await sleep(500);
      const p = await hpNow(it);
      if (spec.signedOut.test(p)) { endedNow(it.uid); throw fail(`Sign in to ${name} first.`, 401, 'WEB_SIGNED_OUT'); }
      if (await onGate(it)) return true;
      if (spec.chooser) { if (i % 3 === 2) await bring(); continue; } // (pressed again every second and a half: its button is drawn before its app listens)
      if (to || i < 4) continue;
      const href = await evalIn(it, String.raw`(() => { const a = [...document.querySelectorAll('a[href]')].find(a => { try { const u = new URL(a.getAttribute('href'), location.href); return u.origin === location.origin && ${PROFILES}.test(u.pathname) && !${PIN_PAGE}.test(u.pathname) && !/edit|add|manage/i.test(u.pathname); } catch { return false; } }); return a ? a.href : null; })()`);
      if (typeof href === 'string' && mayOpen(spec, href, true)) { to = href; await navigate(it, to)(); }
    }
    return false;
  }
  const picOf = (i, u) => `/api/web/${id}/profiles/pic/${i}?v=${[...u].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7).toString(36)}`;
  // A pick that took: kept for the next time its page asks (pickProfile), what was read of its pages dropped, its tab put away.
  function took(it, who) {
    keepPick(it, who);
    it.homes = null; it.pinFor = '';
    it.me = { name: who, pic: ((it.faces || []).find(f => f.name === who) || {}).pic || '' };
    if (!it.viewers.size && !it.filming) rest(it);
  }
  const own = async (it) => ({ own: true, gate: await onGate(it) }); // (the person picks on its own page; `gate`: it is showing "who is watching")
  // Wrong PINs, counted for each person and profile of this service (pinTries): past PIN_TRIES, its own page for a while.
  const pinCount = pinTries(), pinKey = (it, who) => `${it.uid}|${String(who).toLowerCase()}`;
  const pinWait = () => fail(`Too many wrong PINs. Choose on ${name}’s own page.`, 429, 'WEB_PIN_WAIT');
  /** Its profiles as its "who is watching" page draws them: {list: [{name, pic, locked, on}]}, or {own: true} when they
   *  couldn't be read (its own page is shown instead). Refused while a film is open in its tab. */
  async function profiles() {
    if (!available()) throw fail(whyNot(), 404, 'NOT_READY');
    const it = await start(instance(uidNow()));
    it.usedAt = Date.now();
    return alone(it, async () => {
      if (await filmOpen(it)) throw playingNow();
      await letLiveGo(it);
      it.pinFor = '';
      if (!(await toProfiles(it))) { console.warn(`${name} profiles: no “who is watching” page found (at ${(await hpNow(it)) || 'nowhere'}); its own page is offered`); return own(it); }
      let list = [];
      for (let i = 0; i < 12 && !list.length; i++) { await sleep(i ? 500 : 400); list = profilesOf(await evalIn(it, profilesJs(SEL.profileSel))); }
      if (!list.length) { console.warn(`${name} profiles: none read on its “who is watching” page; its own page is offered`); return own(it); }
      const was = picksNow()[it.uid];
      it.faces = list.map((p, i) => ({ name: p.name, url: p.pic, pic: p.pic ? picOf(i, p.pic) : '' }));
      return { list: list.map((p, i) => ({ name: p.name, pic: it.faces[i].pic, locked: p.locked, on: !!was && p.name.toLowerCase() === String(was).toLowerCase() })) };
    });
  }
  /** Watch as one of its profiles (a name profiles() gave): pressed on its own page. {ok}; {pin: digits} when its PIN step
   *  came up (pin() types it); {own: true} when it couldn't be pressed or didn't take. */
  async function chooseProfile(who) {
    who = clip(who, 40);
    if (!who) throw fail('Choose a profile.', 400);
    const it = await start(instance(uidNow()));
    it.usedAt = Date.now();
    return alone(it, async () => {
      if (await filmOpen(it)) throw playingNow();
      await letLiveGo(it);
      it.pinFor = '';
      if (!(await toProfiles(it))) return own(it);
      const r = await pickOn(tabOf(it), GATE, SEL, who);
      if (r.ok) { if (spec.chooser) await sleep(1500); took(it, who); return { ok: true }; } // (gone in place, with no page to wait for: its app is given a moment before its tab is put away)
      if (r.pin && pinCount.shut(pinKey(it, who))) throw pinWait(); // (too many wrong just now: its own page, where its own limits hold)
      if (r.pin) { it.pinFor = who; it.pinLen = Math.max(4, Math.min(8, Number(r.pin) || 4)); return { pin: it.pinLen }; }
      console.warn(`${name} profiles: a profile ${r.gone ? 'wasn’t found to press' : 'was pressed and its page didn’t move on'}; its own page is offered`);
      return own(it);
    });
  }
  /** The PIN of the profile chooseProfile() pressed, typed into its PIN step. {ok}; 403 WEB_PIN when its page says it is
   *  wrong (its own words); 429 WEB_PIN_WAIT after PIN_TRIES wrong (its own page then, for five minutes); {own: true} when
   *  its PIN step went or said nothing. The digits go to the page alone: never kept or logged. */
  async function profilePin(pin) {
    const it = inst.get(uidNow());
    if (!it || !it.cdp || !it.pinFor) throw fail('Choose the profile again.', 409, 'WEB_PIN_GONE');
    if (typeof pin !== 'string' || !/^[0-9]+$/.test(pin) || pin.length !== (it.pinLen || 4)) throw fail(`A PIN is ${it.pinLen || 4} digits.`, 400, 'WEB_PIN_BAD');
    if (pinCount.shut(pinKey(it, it.pinFor))) { it.pinFor = ''; throw pinWait(); }
    it.usedAt = Date.now();
    return alone(it, async () => {
      if (await filmOpen(it)) throw playingNow();
      const who = it.pinFor, key = pinKey(it, who);
      if (!who) throw fail('Choose the profile again.', 409, 'WEB_PIN_GONE'); // (the sheet was put away meanwhile: profilesCancel)
      const r = await pinOn(tabOf(it), GATE, SEL, pin);
      if (r.ok || (r.gone && pinTook(await gateAt(it), GATE, spec.hosts, spec.signedOut))) { pinCount.right(key); took(it, who); return { ok: true }; }
      if (r.wrong) { if (pinCount.wrong(key)) { it.pinFor = ''; throw pinWait(); } throw fail(r.wrong, 403, 'WEB_PIN'); }
      it.pinFor = '';
      return own(it);
    });
  }
  /** The sheet put away with no pick (public/web.js): a PIN asked for is forgotten, and its tab put to rest as after a pick
   *  (not while a film or a live picture of its page has it). */
  async function profilesCancel() {
    const it = inst.get(uidNow());
    if (!it || !it.cdp) return;
    return alone(it, async () => {
      it.pinFor = '';
      if (!it.viewers.size && !it.filming && !it.tile && !justOpened(it)) rest(it);
    });
  }
  /** One of the pictures the last read of its profiles named (`n`, its place there; `v`, as profiles() gave it): its address, or '' for any other. */
  const profilePic = (n, v) => {
    const it = inst.get(uidNow()), f = it && Array.isArray(it.faces) ? it.faces[Number(n)] : null;
    return f && f.url && f.pic.endsWith(`?v=${v}`) && /^https?:/.test(f.url) && mayOpen(spec, f.url, false) ? f.url : '';
  };

  // ---- Its pages as rows, for TesFlix's own page of it ----
  // A title opened moments ago, its recording not yet asked for: its tab is its film's, as while it is recorded.
  const justOpened = (it) => !!it.native && Date.now() - (it.openedAt || 0) < 15000;
  async function alone(it, fn) {
    while (it.reading) await it.reading.catch(() => {});
    it.reading = fn();
    try { return await it.reading; } finally { it.reading = null; }
  }
  // Read a page of the service's as rows: {rows} or {gate: true} while it is asking who is watching. `go` takes the tab there.
  async function readRows(it, go, scrolls) {
    it.parked = false;
    if (browser.mayTake(it.b, id)) await browser.use(it.b, id); // (a page read as drawn is drawn only in front: brought there unless another service is seen or heard, its film, a live picture, music)
    await go();
    let rows = [], picked = false;
    // A reader that keeps the service's own answers (reader.ARRIVED_JS: lib/x-home.js) says when the page's are in: read
    // then, five looks a second for up to 8 s, rather than waited for in links drawn (X's timeline draws none to wait for).
    if (spec.reader && spec.reader.ARRIVED_JS) {
      for (let i = 0; i < 40; i++) {
        await sleep(200);
        if (await evalIn(it, spec.reader.ARRIVED_JS)) return { rows };
        if (i % 5 === 4 && spec.signedOut.test(await hpNow(it))) break; // (signed out: said below)
      }
    }
    for (let i = 0; i < 4 && !rows.length; i++) {
      await sleep(i ? 1500 : 2500);
      const at = await hpNow(it);
      if (spec.signedOut.test(at) || ((spec.signButton || spec.authCookie) && signedInAt(spec, await where(it)) === false)) { endedNow(it.uid); throw fail(`Sign in to ${name} first.`, 401, 'WEB_SIGNED_OUT'); }
      if (PROFILES.test(at.replace(/^[^/]*/, ''))) {
        if (!picked && (picked = await pickProfile(it))) { await sleep(2500); if (PIN_PAGE.test(await hpNow(it))) return { rows: [], gate: true }; await go(); continue; }
        return { rows: [], gate: true };
      }
      if (await evalIn(it, DISMISS_JS)) await sleep(600);
      rows = rowsOf(spec, await evalIn(it, rowsJs(spec, i ? 2 : scrolls), true));
    }
    return { rows };
  }
  const navigate = (it, url) => async () => { await letGo(it).catch(() => {}); return it.cdp && it.cdp.send('Page.navigate', { url }).catch(() => {}); }; // (a film open there let go of first, spec.letGo)
  // ---- A catalogue asked for directly (spec.reader.refs, searchJs: lib/disney-home.js) ----
  // The service answers for any page from any page of its own once its app there has asked it anything, so nothing is
  // opened and nothing drawn is waited for. Where the tab is on no such page (put away blank, just started, its sign-in
  // grown old) `to` is opened and asked as soon as its app has asked: checked five times a second for up to 20 s, where a flat 2.5 s was waited.
  // From 2.5 s on, signed out and "who is watching" are looked for as readRows does. null: not answered (read the old way).
  async function ready(it, to, ask, gates) {
    const gated = async () => PROFILES.test((await hpNow(it)).replace(/^[^/]*/, '')); // ("who is watching" is showing: the person picks there, though the service may answer behind it)
    const got = gates && await gated() ? null : await ask();
    if (got) return got;
    it.parked = false;
    if (browser.mayTake(it.b, id)) await browser.use(it.b, id);
    await navigate(it, to)();
    for (let i = 0, picked = false; i < 100; i++) { // (20 s: a browser just started after an update is slow to its first page, and giving up sooner only began the page again, 2026-12-12)
      await sleep(200);
      const asked = await evalIn(it, spec.reader.READY_JS);
      if (!gates) { if (asked) return ask(); continue; }
      if (!asked && (i < 12 || i % 5 !== 2)) continue;
      const at = await hpNow(it);
      if (PROFILES.test(at.replace(/^[^/]*/, ''))) {
        if (!picked && (picked = await pickProfile(it))) { await sleep(2500); if (PIN_PAGE.test(await hpNow(it))) return { gate: true }; await navigate(it, to)(); i = -1; continue; }
        return { gate: true };
      }
      if (asked) return ask();
      if (spec.signedOut.test(at) || ((spec.signButton || spec.authCookie) && signedInAt(spec, await where(it)) === false)) { endedNow(it.uid); throw fail(`Sign in to ${name} first.`, 401, 'WEB_SIGNED_OUT'); }
    }
    return null;
  }
  // A tab other than Home: its front page, then the link or button in its own menu with the tab's name (its addresses change; its menu says where they are now).
  const toTab = (it, [, label, pathname]) => async () => {
    if (spec.pagesDirect) return navigate(it, new URL(pathname, spec.origin).href)(); // (pages of our own making, at their own address: X's searches)
    await navigate(it, START)();
    await sleep(2500);
    let to = null; try { to = JSON.parse(await evalIn(it, NAV_JS(label))); } catch {}
    if (to && to.href && mayOpen(spec, to.href, true)) return navigate(it, to.href)();
    if (to && to.x != null) { for (const [method, params] of [...inputOf({ t: 'down', x: to.x, y: to.y }, sizeOf(it)), ...inputOf({ t: 'up', x: to.x, y: to.y }, sizeOf(it))]) await it.cdp.send(method, params).catch(() => {}); return; }
    return navigate(it, new URL(pathname, spec.origin).href)();
  };
  // A film open in its tab: its player's page, with its film there (recorded for a screen, or paused between recordings).
  const onFilm = async (it) => !!it.cdp && !it.parked && spec.watch.test(await hpNow(it)) && !!(await evalIn(it, `!!(${FILM})`));
  // A page of the service's read beside a film open in its tab (reader.readAt): in the film's own page, on the service's
  // own site, by its app's own sign-in there. Nothing in the page is drawn, moved, scrolled, pressed or navigated, and the
  // tab isn't brought up. {name, tabs, rows, …} as home() gives, or null when it couldn't be read there.
  async function readBeside(it, page) {
    const t0 = Date.now();
    let host = ''; try { host = new URL(`https://${await hpNow(it)}`).hostname; } catch {}
    if (!spec.hosts.test(host)) return null;
    let read = null; try { read = spec.reader.homeOf(await evalIn(it, spec.reader.readAt(page[2]), true)); } catch {}
    if (!read || !read.rows.length) return null;
    console.log(`${name} ${page[0]}: read beside the film (${read.rows.length} rows, ${Date.now() - t0} ms)`);
    const rows = rowsRead(read), grid = rows.length === 1 && rows[0].items.length > 10;
    return { name, tabs: spec.pages.map(([k, l]) => ({ k, l })), rows, chips: [], grid, cat: '', heroes: heroesRead(read) };
  }
  /** One of the service's pages as rows: {name, tabs, rows, chips, grid}; {own: true} when the page couldn't be read (its own page is shown instead), with `gate` while it is asking who is watching. `cat`: one of the page's own categories. */
  async function home(tab = 'home', fresh = false, cat = '') {
    fresh = fresh || who.fresh(); // (pulled down to refresh)
    const page = spec.pages.find(([k]) => k === tab) || spec.pages[0];
    tab = page[0]; cat = clip(cat, 40);
    const key = cat ? `${tab}|${cat}` : tab;
    if (!available()) throw fail(whyNot(), 404, 'NOT_READY');
    const timed = log.timer(id, 'open', { tab });
    let it;
    try { it = await start(instance(uidNow())); } catch (err) { timed.fail(err); throw err; }
    timed.end();
    it.usedAt = Date.now();
    it.homes = it.homes || new Map();
    const had = it.homes.get(key), age = had ? Date.now() - had.at : Infinity;
    if (had && !fresh && age < HOME_OLD) {
      if (age > HOME_FOR && !it.reading && !it.viewers.size && !it.filming) home(tab, true, cat).catch(() => {});
      return had.data;
    }
    return alone(it, async () => {
      // The live picture just left (a profile picked, "TesFlix view" pressed): its socket may not have closed yet. Waited for, then let go.
      for (let i = 0; i < 10 && it.viewers.size && !it.filming; i++) await sleep(200);
      // A film open in the tab (recorded, or paused on its player) with a reader that reads any page from any of its pages
      // (reader.readAt: lib/crunchyroll-home.js): read beside the film, in its own page, which is never moved.
      if (spec.reader && spec.reader.readAt && (it.filming || await onFilm(it))) {
        const data = await readBeside(it, page);
        if (data) { note(it.uid, true); if (it.homes) it.homes.set(key, { at: Date.now(), data }); return data; }
        console.warn(`${name} ${key}: a film is open and its catalogue couldn’t be read beside it; its own page is shown`);
        return { own: true };
      }
      if (it.filming || justOpened(it)) { console.warn(`${name} ${key}: a film is ${it.filming ? 'being recorded' : 'opening'}; its own page is shown`); return { own: true }; }
      for (const ws of [...it.viewers]) { try { ws.close(); } catch {} }
      const ref = spec.reader && spec.reader.refs && spec.reader.refs[tab];
      if (ref) {
        const got = await ready(it, START, async () => { const r = spec.reader.homeOf(await evalIn(it, spec.reader.readJs(cat, ref), true)); return r && (r.rows.length || (r.empty && !cat)) ? r : null; }, true);
        if (got && got.gate) return { own: true, gate: true };
        if (got) {
          const rows = got.rows.map(r => ({ title: r.title, cw: /continue|keep watching|resume|pick up/i.test(r.title), items: r.items.map(t => ({ id: t.id, title: t.title, art: t.art, tall: r.shape === 'poster', ...(t.file ? { file: true } : {}), ...(t.live ? { live: true, by: t.by || '' } : {}) })) }));
          const chips = chipsOf(got.tabs.map((label, i) => ({ label, on: cat ? label.toLowerCase() === cat.toLowerCase() : i === 0 })));
          const heroes = got.hero.map(h => ({ id: h.id, title: h.title, art: h.art, logo: h.logo, text: h.about, ...(h.file ? { file: true } : {}) }));
          if (!it.viewers.size && !it.filming) rest(it);
          note(it.uid, true);
          const data = { name, tabs: spec.pages.map(([k, l]) => ({ k, l })), rows, chips, grid: rows.length === 1 && rows[0].items.length > 10, cat, heroes };
          if (!rows.length) return { ...data, empty: true }; // (a list with nothing saved yet: said, and asked again each time, as it is quick and may have changed)
          if (it.homes) it.homes.set(key, { at: Date.now(), data });
          return data;
        }
        console.warn(`${name} ${key}: its catalogue didn\u2019t answer when asked directly; its page is opened and read instead`);
      }
      const toPage = page === spec.pages[0] ? navigate(it, new URL(page[2], spec.origin).href) : toTab(it, page);
      const go = !cat ? toPage : async () => {
        await toPage();
        await sleep(2500);
        let to = null; try { to = JSON.parse(await evalIn(it, CHIP_AT(cat))); } catch {}
        if (to && to.href) { if (mayOpen(spec, to.href, true)) await navigate(it, to.href)(); return; }
        if (to) for (const [method, params] of [...inputOf({ t: 'down', x: to.x, y: to.y }, sizeOf(it)), ...inputOf({ t: 'up', x: to.x, y: to.y }, sizeOf(it))]) await it.cdp.send(method, params).catch(() => {});
      };
      // A service with a reader of its own data (spec.reader: lib/hbomax-home.js) is read from that: all its rows at once
      // (reader.READ_JS, lib/paramount-home.js), or the app's own answers with the rows and pages not yet loaded asked for
      // at once (reader.FILL_JS) rather than scrolled to. What the page draws, scrolled through, is the fallback.
      const fills = !!(spec.reader && (spec.reader.FILL_JS || spec.reader.READ_JS));
      let { rows: drawn, gate } = await readRows(it, go, fills ? 0 : 6);
      if (gate) return { own: true, gate: true }; // (left showing: the person picks who is watching on the live picture)
      let read = null, filled = null, known = true;
      if (spec.reader) {
        try {
          if (spec.reader.READ_JS) {
            const got = await evalIn(it, spec.reader.readJs ? spec.reader.readJs(cat) : spec.reader.READ_JS, true);
            known = got != null; // (null: a page it has no data for, My Stuff's)
            read = spec.reader.homeOf(got);
          } else {
            for (let i = 0; i < 10 && !(await evalIn(it, spec.reader.HOME_JS)); i++) await sleep(500); // (its answer for the page)
            if (fills) { try { filled = JSON.parse(await evalIn(it, spec.reader.FILL_JS, true)); } catch { filled = { why: 'no answer' }; } }
            read = spec.reader.homeOf(await evalIn(it, spec.reader.HOME_JS));
          }
        } catch (err) { console.warn(`${name} ${key}: its catalogue couldn\u2019t be read (${err.message}); the page is read instead`); }
      }
      if (fills && !(read && read.rows.length)) drawn = rowsOf(spec, await evalIn(it, rowsJs(spec, 6), true));
      const rows = read && read.rows.length ? rowsRead(read) : drawn;
      if (spec.reader && known && !(read && read.rows.length)) console.warn(`${name} ${key}: its catalogue gave nothing (${read ? 'no rows' : 'no answer'}), ${drawn.length} rows read off the page instead`);
      if (filled && (filled.why || filled.got < filled.asked)) console.warn(`${name} ${key}: rows not yet loaded couldn\u2019t all be asked for (${filled.why || `${filled.asked - filled.got} of ${filled.asked} asks failed`})${read && read.rows.length ? '; some rows may be short' : ''}`);
      const chips = rows.length ? chipsOf(await evalIn(it, CHIPS_JS)) : [];
      const heroes = read && read.hero.length ? heroesRead(read)
        : rows.length ? heroesOf(spec, await evalIn(it, HERO_JS, true), rows) : [];
      if (rows.length && spec.whoJs) { note(it.uid, true); await learnWho(it, account() ? 1 : 12); } // (its side bar can be drawn a moment after its posts)
      if (!it.viewers.size && !it.filming) park(it, true);
      if (!rows.length) { console.warn(`${name} ${key}: no rows read (at ${(await hpNow(it)) || 'nowhere'}); its own page is shown`); return { own: true }; }
      note(it.uid, true);
      // One long list of titles (a page of a category, not of rows): shown as a grid, as the service does.
      const grid = rows.length === 1 && rows[0].items.length > 10;
      const data = { name, tabs: spec.pages.map(([k, l]) => ({ k, l })), rows, chips, grid, cat, heroes };
      if (it.homes) it.homes.set(key, { at: Date.now(), data });
      return data;
    });
  }
  /** What the film's own page has next, while it plays (reader.MORE_JS: X's viewer lines up more videos under the one
   *  playing): {items}, read where it is, the page never moved. Nothing for a service without one. */
  async function more() {
    const it = inst.get(uidNow());
    if (!it || !it.cdp || it.parked || !spec.reader || !spec.reader.MORE_JS) return { items: [] };
    let read = null; try { read = spec.reader.homeOf(await evalIn(it, spec.reader.MORE_JS, true)); } catch {}
    return { items: read ? read.rows.flatMap(r => r.items).slice(0, 40).map(t => ({ id: t.id, title: t.title, art: t.art, ...(t.sub ? { sub: t.sub } : {}) })) : [] };
  }
  /** Like, repost, bookmark or follow as the person (X, reader.actJs): post `post` by `sn`, `what` one of reader.ACTS, done
   *  on the post's own page in their tab by pressing the service's own buttons. Answers {liked, reposted, saved, following}.
   *  Not while a film is recorded from the tab (moving it would end the film). */
  async function act(post, sn, what) {
    if (!spec.reader || !spec.reader.actJs) throw fail(`${name} can't do that here.`, 404);
    if (!/^\d{5,25}$/.test(String(post)) || !/^[A-Za-z0-9_]{1,15}$/.test(String(sn)) || !spec.reader.ACTS.includes(what)) throw fail('That isn’t something to do.', 400);
    const it = await start(instance(uidNow()));
    it.usedAt = Date.now();
    if (it.filming) throw fail(`${name} is playing a video in its tab; try again once it ends.`, 409, 'WEB_BUSY');
    return alone(it, async () => {
      if (!(await hpNow(it)).includes(`/status/${post}`)) { await it.cdp.send('Page.navigate', { url: `https://x.com/${sn}/status/${post}` }).catch(() => {}); await sleep(800); }
      let r = null; try { r = JSON.parse(await evalIn(it, spec.reader.actJs(what), true)); } catch {}
      if (!r || r.error) throw fail((r && r.error) || `${name} didn’t take that. Try again.`, 502);
      return r;
    });
  }
  /** Titles the service finds for these words: {items}. */
  async function search(q) {
    q = String(q || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    if (!q || !spec.search) return { items: [] };
    const it = await start(instance(uidNow()));
    it.usedAt = Date.now();
    const seq = it.searching = (it.searching || 0) + 1;
    return alone(it, async () => {
      if (seq !== it.searching) return { items: [], old: true };
      // A film open in its tab, with a search of the reader's own (reader.searchJs): asked beside the film, in its own page, as
      // home() reads its pages then (readBeside). Nothing found there is said as nothing found; no answer, as before.
      if (spec.reader && spec.reader.readAt && spec.reader.searchJs && (it.filming || await onFilm(it))) { // (a reader proven beside a film: one with readAt)
        let host = ''; try { host = new URL(`https://${await hpNow(it)}`).hostname; } catch {}
        const raw = spec.hosts.test(host) ? await evalIn(it, spec.reader.searchJs(q), true) : null;
        if (raw != null) return { items: spec.reader.foundOf(raw) };
        console.warn(`${name} search: a film is open and its search couldn’t be asked beside it`);
        throw fail(`Close what is playing to search ${name}.`, 409);
      }
      if (it.viewers.size || it.filming || justOpened(it)) throw fail(`Close what is playing to search ${name}.`, 409);
      if (spec.reader && spec.reader.searchJs && spec.reader.READY_JS) { // (a catalogue asked for directly, with its own sign that it can be asked: lib/disney-home.js)
        const found = await ready(it, QUIET || START, async () => spec.reader.foundOf(await evalIn(it, spec.reader.searchJs(q), true)), false);
        if (found) { if (!it.viewers.size && !it.filming) rest(it); return { items: found }; }
      }
      // Its search page; then the words typed into its own box, for a site that doesn't take them from the address (Disney+).
      const go = async () => {
        await navigate(it, spec.search(encodeURIComponent(q)))();
        await sleep(2500);
        const has = await evalIn(it, SEARCH_BOX);
        if (typeof has === 'string' && has.trim().toLowerCase() !== q.toLowerCase()) await it.cdp.send('Input.insertText', { text: q }).catch(() => {});
      };
      const { rows } = await readRows(it, go, 1);
      // A reader with a search of its own (reader.searchJs: lib/crunchyroll-home.js) is read from that; what the page draws is the fallback.
      let found = [];
      if (spec.reader && spec.reader.searchJs) { try { found = spec.reader.foundOf(await evalIn(it, spec.reader.searchJs(q), true)) || []; } catch {} } // (a reader that couldn't be asked answers null: the page's own results are read)
      if (!it.viewers.size && !it.filming) park(it, true);
      if (found.length) return { items: found };
      const seen = new Set();
      return { items: rows.flatMap(r => r.items).filter(t => !seen.has(t.id) && seen.add(t.id)).slice(0, 60) };
    });
  }

  // ---- Recording the film: for the vehicle's player (as lib/netflix.js streamFilm), or as a multi-view's tile (hold) ----
  // What both do before they record, in one place: the film found playing (or refused in its player's own words), moved to
  // `want`, the recording before it ended, the page given over to the picture edge to edge and kept so (staged again as its
  // player swaps its video), and played. `rec` is the recording's: {tile (a multi-view's), cut(why) (the film taken from it:
  // another recording, the tab put away or let go; why 'closed': its player closed by itself), bind(end) (what else ends it),
  // ended() (what goes with it)}. Answers {now, at, end, over()} (end: the page put back, nothing recorded), or null when it
  // was ended meanwhile. While a tile has the tab (`it.tile`, said at once) a recording for a screen is refused: it would
  // take the tab from the tile.
  const QUIET_TIMER = { step() {}, end() {}, fail() {} };
  const inTile = () => fail(`${name} is playing in the multi-view.`, 409, 'IN_TILE');
  async function prepare(it, rec, want, timer = QUIET_TIMER) {
    if (!rec.tile && it.tile) throw inTile();
    if (rec.tile) it.tile = true;
    try {
      if (it.b) await browser.use(it.b, id);
      const now = await playingSoon();
      timer.step('film playing in the page');
      if (!now.has) throw now.refused ? fail(now.refused, 409, 'WEB_REFUSED') : rec.tile ? fail(`${name} didn’t start this. Try again.`, 502, 'WEB_IDLE') : fail(`Nothing is playing on ${name}. Start something, then watch it here.`, 409, 'WEB_IDLE');
      if (now.grew) await moves.backToLive(it, it.lenFor, now);
      else if (now.live) await placeLive(it, rec.behind).catch(() => {});
      else if (goesTo(it, want, now)) await seek(want).catch(() => {});
      timer.step(`moved from ${Math.round(now.t)} s to ${Math.round(want)} s`);
      if (!rec.tile && it.tile) throw inTile();
      if (it.endFilm) it.endFilm();
      let over = false, restage = null, unwatch = () => {};
      const end = () => {
        if (over) return;
        over = true; unwatch();
        clearInterval(restage);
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
      await evalIn(it, NO_TIPS);
      await it.cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
      const full = await it.cdp.send('Runtime.evaluate', { awaitPromise: true, returnByValue: true, expression: STAGE_ON }).then(r => !!(r.result || {}).value, () => false);
      if (over) return null;
      if (!full) { end(); throw fail(`${name}’s picture couldn’t be shown. Try again.`, 502, 'WEB_STAGE'); }
      timer.step('laid out');
      it.endFilm = cut;
      // A player that swaps its video element (Prime Video's, after a seek or an ad) left the old one staged and the screen black: the new one is staged.
      let strayTold = false, goneFor = 0;
      restage = setInterval(async () => {
        if (over || !it.cdp) { clearInterval(restage); return; }
        if (it.seeking) return;
        // (Its player closed, the page back on the site with no film: the recording ends rather than show the site.)
        goneFor = (await evalIn(it, `!(${FILM}) && !${spec.watch}.test(location.hostname + location.pathname)`)) ? goneFor + 1 : 0;
        if (goneFor >= 3) { console.warn(`${name} picture: its player closed; the recording ends`); if (it.ending && it.ending.since) it.ending.over = true; cut('closed'); return; }
        if (await evalIn(it, `(() => { const v = ${FILM}; if (!v) return false; if (!v.classList.contains('tc-v') || !document.documentElement.classList.contains('tc-on') || !document.getElementById('tc-stage')) return true; ${spec.subsFill ? `if ([...document.querySelectorAll(${JSON.stringify(spec.subsFill)})].some(e => !e.classList.contains('tc-subf'))) return true;` : ''} ${spec.subsKeep ? `if ([...document.querySelectorAll(${JSON.stringify(spec.subsKeep)})].some(e => !e.classList.contains('tc-subk'))) return true;` : ''} return false; })()`)) await it.cdp.send('Runtime.evaluate', { awaitPromise: true, returnByValue: true, expression: STAGE_ON }).catch(() => {});
        // (Once a recording: text of the page's own that shows over the picture and isn't its captions, for the log. Hulu's description was seen so.)
        if (!strayTold) {
          let stray = []; try { stray = JSON.parse(await evalIn(it, STRAY_JS)) || []; } catch {}
          if (stray.length) { strayTold = true; console.warn(`${name} picture: text not its captions shows over it: ${JSON.stringify(stray).slice(0, 1500)}`); }
        }
      }, 2000);
      if (!rec.tile) unwatch = endWatch(it, playing, cut);
      await playPause(true);
      await sleep(150);
      if (over) return null;
      let at = await playing();
      // (Its video still loading (X's often is for a moment): the recording begins once it plays, at most 3 s on, so the
      // picture starts moving and our clock starts with theirs, not ahead of it. public/playback.js webShift follows the rest.)
      for (let i = 0; i < 20 && at.has && !at.playing && !over; i++) { await sleep(150); at = await playing(); }
      if (over) return null;
      if (!at.live && !(at.dur > 0) && now.dur > 0) at = { ...at, dur: now.dur }; // (its length, as learnt before the page was given over to the picture)
      return { now, at, end, over: () => over };
    } catch (err) {
    // (A tile that didn't take it: and a recording that ended as it began, which left the page to the tile, put back too.)
    if (rec.tile) { it.tile = false; if (!it.endFilm) { if (it.cdp) it.cdp.send('Runtime.evaluate', { expression: STAGE_OFF }).catch(() => {}); it.filming = false; } }
    throw err;
  }
  }

  /** A multi-view's tile takes the film open in the tab (lib/multiview/services.js): readied as a recording is (prepare),
   *  from second `at` when it is a number, and kept so, paused or playing, until release(). `lost(why)`: the film was taken
   *  from it (why 'closed': its player closed by itself). Answers what the tile records and steers it by. */
  async function hold({ at: want, lost = () => {} } = {}) {
    const it = inst.get(uidNow());
    if (!it || !it.cdp) throw fail(`Open ${name} and start something first.`, 409, 'WEB_IDLE');
    const film = await prepare(it, { tile: true, cut: (why) => lost(why), bind: () => {} }, Number(want));
    if (!film) throw fail(`${name} stopped.`, 409, 'WEB_IDLE');
    return { display: it.display, sink: it.sink, size: { ...VIDEO }, at: { t: film.at.live ? 0 : Number(film.at.t) || 0, dur: Number(film.at.dur) || 0 }, live: !(film.at.dur > 0), title: film.at.title || '',
      where: async () => { const s = await playing(); return s.live ? { ...s, t: 0 } : s; }, play: (on) => playPause(on), seek: (t) => (film.at.live ? null : seek(t)),
      ...(film.at.live && !film.at.grew ? { toLive: () => placeLive(it, 0) } : {}),
      // (let go as a person leaves it, where its player holds the stream on: spec.letGo. Not when it was taken: `quiet`.)
      release: async ({ quiet = false } = {}) => { const had = !film.over(); film.end(); if (had && !quiet && spec.letGo) await letGo(it).catch(() => {}); } };
  }

  async function streamFilm(req, res) {
    const key = uidNow(), it = inst.get(key);
    if (!it || !it.cdp) throw fail(`Open ${name} and start something first.`, 409, 'WEB_IDLE');
    const firstPicture = log.timer(id, 'film first picture');
    const want = Number(req.query.t), q = Number(req.query.q), h = Math.min(spec.top || VIDEO.h, HEIGHTS.includes(q) ? q : VIDEO.h);
    let enc = null;
    const film = await prepare(it, {
      behind: Math.max(0, Math.min(Number(req.query.behind) || 0, LIVE_BACK)),
      cut: () => { if (!res.headersSent && !res.destroyed) res.status(409).json({ error: 'Paused' }); else if (!res.destroyed) res.end(); },
      bind: (end) => res.on('close', end),
      ended: () => { if (enc) { const e = enc; try { e.kill('SIGTERM'); } catch {} setTimeout(() => { try { e.kill('SIGKILL'); } catch {} }, 3000).unref(); } },
    }, want, firstPicture);
    if (!film) return;
    const { at, end } = film, over = film.over;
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
        sent = true; firstPicture.step(`recording by ${encoder}`);
        const took = firstPicture.end();
        if (took && took.ms > 4000) console.warn(`${name} picture: slow to start (${took.ms} ms): ${(took.steps || []).join(', ')}`);
        res.status(200).set({ 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no',
          'X-Video': `${id}:${encoder}`, 'X-Live': at.dur > 0 ? '0' : '1', 'X-Duration': String(at.dur || 0), 'X-Start': String(at.live ? 0 : at.t || 0), 'X-Height': String(h), 'X-Realtime': '1',
          ...(at.live && at.back >= 90 ? { 'X-Dvr': String(Math.round(Math.min(at.back, LIVE_BACK))), 'X-Behind': String(Math.round(at.behind)) } : {}) });
        res.write(chunk);
        tap(req, res, chunk, me.stdout);
        me.stdout.pipe(res);
      });
      me.on('close', (code) => {
        if (over()) return;
        const next = encoder === 'h264_vaapi' ? 'h264_vaapi:qp' : 'libx264';
        if (!sent && encoder !== 'libx264') {
          console.warn(`${name} film: ${encoder} didn’t start (${said.trim().split('\n').pop().slice(0, 160)}); trying ${next}.`);
          first = next; firstAt = Date.now();
          return record(next);
        }
        if (code && said) console.warn(`${name} film: ${said.trim().split('\n').pop().slice(0, 200)}`);
        end();
        if (!res.headersSent && !res.destroyed) res.status(502).json({ error: `${name}’s picture didn’t come. Try again.`, ref: log.fail({ svc: id, op: 'film', error: `the recording ended with no picture sent (${encoder})`, detail: said.trim().split('\n').pop() }) }); else if (!res.destroyed) res.end();
      });
    };
    if (first && Date.now() - firstAt > 30 * 60e3) first = '';
    record(first || (['h264_vaapi', 'h264_nvenc'].includes(settings.encoder) ? settings.encoder : 'libx264'));
  }

  // The server is stopping: a film open in a person's tab is left as a person leaving it leaves it (its own link first, spec.letGo;
  // then its page put away, so its site hears it go), before its Chrome is stopped. A page with no film is left as it is.
  async function leaveAll() {
    await Promise.all([...inst.values()].filter(it => it.cdp && !it.parked).map(async (it) => {
      if (!(await evalIn(it, `!!(${FILM}) || ${spec.watch}.test(location.hostname + location.pathname)`))) return;
      if (it.endFilm) it.endFilm();
      await letGo(it).catch(() => {});
      it.parked = true;
      if (it.cdp) await it.cdp.send('Page.navigate', { url: PARKED }).catch(() => {});
    }));
  }
  const shutdown = () => { for (const it of [...inst.values()]) stop(it); };
  const forget = (uid) => { const it = inst.get(String(uid)); if (it) stop(it); };
  return { id, name, spec, enabled, available, whyNot, status, kept, account, nameNow, whoIs, signOut, close, view, signIn, signInDo, toSignIn,
    playing, playingSoon, playPause, seek, subs, setSubs, open, openedArt, leave, home, search, more, act, streamFilm, hold, leaveAll, shutdown, forget, running: () => ({ people: inst.size }),
    profiles, chooseProfile, profilePin, profilesCancel, profilePic,
    SCRIPTS: { WHERE, LOOK, WATCH: WATCH_JS, ROWS: rowsJs(spec, 6), PLAY_JS, PLAY_HERE, STAGE_ON, SIGN_LINK, READ_FORM, BOXES, CHIPS: CHIPS_JS, CHIP_AT: CHIP_AT('Comedy'), SEARCH_BOX, HERO: HERO_JS, LET_GO: LET_GO_JS } };
}
