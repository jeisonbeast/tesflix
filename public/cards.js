// Cards, tiles and the grey placeholders shown while a page loads.
import { $, esc, enc, CHOOSE } from './util.js';
import { clock, fmt, left, sized, smooth, sources } from './core.js';
import { autoSpeed, boost, flingVelocity, glideDone, glideStep, topShown } from './glide.js';
import { ICONS } from './icons.js';
import { logoAttrs, tileClass } from './pics.js';

// ---- Library ---------------------------------------------------------------

export const playHref = (it) => { const h = `#/play/${it.sk}/${enc(it.id)}`; if (CHOOSE) offered.set(h, it); return h; };
/** On a guest's pages: what each address that plays was drawn for, so a tap on it can say its name (public/guest.js). */
export const offered = new Map();
const hasPages = (sk) => { const s = sources().find(x => x.id === sk); return !!s && (s.kind === 'plex' || s.kind === 'jellyfin' || s.kind === 'stremio'); };
export const itemHref = (it) => it.type === 'playlist' ? `#/yt/pl/${enc(it.id)}` : it.type === 'collection' ? `#/coll/${it.sk}/${enc(it.id)}` : it.type === 'show' || it.type === 'season' ? `#/show/${it.sk}/${enc(it.id)}`
  : it.type === 'movie' && hasPages(it.sk) ? `#/movie/${it.sk}/${enc(it.id)}`
  : it.type === 'album' ? `#/album/${it.sk}/${enc(it.id)}` : it.type === 'artist' ? `#/artist/${it.sk}/${enc(it.id)}` : it.type === 'mplaylist' ? `#/mpl/${it.sk}/${enc(it.id)}`
  : it.type === 'podcast' ? `#/pod/${it.sk}/${enc(it.id)}` : it.type === 'track' && it.albumId ? `#/${/^sh\./.test(it.albumId) ? 'pod' : 'album'}/${it.sk}/${enc(it.albumId)}` : playHref(it);
// The title's own art fills the screen behind a show or movie page (dark toward the text). `cls`: a class of the page's
// own beside it (a film's or a show's page is laid out differently from a music page on a phone: style.css .tp-art).
export const pageArt = (url, cls = '') => url ? `<div class="page-art${cls ? ` ${cls}` : ''}" aria-hidden="true"><img src="${sized(url, 1920, 1080)}" alt="" decoding="async"></div>` : '';
export const epCode = (it) => it.parentIndex != null && it.index != null ? `S${it.parentIndex}, E${it.index}` : '';
export const progBar = (it) => it.viewOffset && it.duration ? `<div class="prog"><i data-w="${Math.min(100, it.viewOffset / it.duration * 100)}"></i></div>` : '';
/** Time left as a phone's title page and player say it: "23 min left", "1 h 17 min left" (the facts line's own words). */
export const leftLong = (s) => { s = Math.max(0, Math.round(s / 60)); return s >= 60 ? `${Math.floor(s / 60)} h ${s % 60} min left` : `${s} min left`; };
/** One episode, as a show's page lists them and an upright phone's player under its controls (`cur`: the one lit). The
 *  line under its name is its length and story on wider screens; a phone shows the length alone, or the time left of the
 *  one under way (.ep-left), and its list runs down the page (style.css .tp-eps). `attrs`: more attributes for the link. */
export const epCard = (ep, cur, attrs = '') => {
  const len = ep.duration ? `${Math.round(ep.duration / 60)} min` : '';
  const going = ep.viewOffset > 0 && !ep.watched && ep.duration > 0;
  return `<a class="ep${cur ? ' current' : ''}" href="${playHref(ep)}"${attrs}>
      <div class="art">${ep.thumb ? `<img loading="lazy" src="${sized(ep.thumb, 680, 383)}" alt="">` : `<span class="noart">${esc(ep.title)}</span>`}${progBar(ep)}${ep.watched ? '<span class="done">✓</span>' : ''}</div>
      <div class="t">${ep.index ? `${ep.index}. ` : ''}${esc(ep.title)}</div>
      <div class="d"><span class="ep-len">${len}</span>${ep.summary ? `<span class="ep-sum">${len ? ' · ' : ''}${esc(ep.summary)}</span>` : ''}${going ? `<span class="ep-left">${leftLong(ep.duration - ep.viewOffset)}</span>` : ''}</div></a>`;
};

// Items whose watched status the car can change (Plex and Jellyfin keep it; a YouTube video's place is TesFlix's own): a long
// press, or ⋯ on a show page, opens their actions. Remembered by "sk/id" for that sheet.
export const itemsByKey = new Map();
const kindOf = (sk) => (sources().find(x => x.id === sk) || {}).kind;
const keepsWatched = (it) => { const k = kindOf(it.sk); return k === 'plex' || k === 'jellyfin' ? ['movie', 'episode', 'season', 'show'].includes(it.type) : k === 'youtube' ? it.type === 'video' && !it.live : k === 'stremio' ? it.type === 'movie' || it.type === 'episode' : false; };
export function itemKey(it) {
  if (!it || !it.sk || it.id == null || !keepsWatched(it)) return '';
  const k = `${it.sk}/${it.id}`;
  // (The same video can be on a page twice, partway in Continue Watching and fresh in a row of suggestions: its place is kept.)
  const was = itemsByKey.get(k);
  itemsByKey.set(k, was && was.viewOffset && !it.viewOffset ? { ...it, viewOffset: was.viewOffset, duration: it.duration || was.duration } : it);
  return k;
}
export const itemAttr = (it) => { const k = itemKey(it); return k ? ` data-item="${esc(k)}"` : ''; };
/** A title on a service's own page (Prime Video's, Apple TV's) that keeps no watched status here: its long press offers Up
 *  Next alone. `it`: {sk, id, title, sub, pic} (pic the service's own picture, drawn in Up Next through our address). */
export function queueAttr(it) {
  if (!it || !it.sk || !it.id) return '';
  const k = `${it.sk}/${it.id}`;
  itemsByKey.set(k, { sk: it.sk, id: String(it.id), type: 'movie', title: it.title || '', sub: it.sub || '', thumb: it.pic ? `/api/src/${it.sk}/img?u=${encodeURIComponent(it.pic).replace(/'/g, '%27')}` : '', queueOnly: true });
  return ` data-item="${esc(k)}"`;
}

// showArt: an episode's card carries its show's own artwork, not a still from the episode
// (Continue Watching: the show is what is being picked).
export function card(it, wide = false, showArt = false) {
  if (it.short) return shortCard(it);
  let sub;
  if (it.type === 'video') sub = [it.live ? 'LIVE' : '', it.channel, it.viewOffset && it.duration ? left(it.duration - it.viewOffset) : it.duration ? fmt(it.duration) : ''].filter(Boolean).join(' · ');
  else if (wide) sub = it.type === 'episode' ? [epCode(it), it.title].filter(Boolean).join(' · ') : [it.year || '', it.viewOffset && it.duration ? left(it.duration - it.viewOffset) : ''].filter(Boolean).join(' · ');
  else if (it.type !== 'video') sub = it.type === 'episode' ? [epCode(it), it.title].filter(Boolean).join(' · ') : it.type === 'season' ? it.title : (it.year || '');
  const [w, h] = wide ? [600, 338] : [300, 450];
  const art = wide ? ((showArt && it.type === 'episode' && it.bg) || it.art || it.thumb) : (it.poster || it.thumb);
  // Posters are named after the show; the line under says which season or episode.
  const title = it.type === 'episode' && it.grandparent ? it.grandparent : it.type === 'season' && (it.parent || it.grandparent) ? (it.parent || it.grandparent) : it.title;
  // Continue Watching: the title's own logo artwork sits on the picture, and then the name
  // isn't written again underneath. (A logo that fails to load becomes the name, on the picture.)
  const logo = showArt && wide && art && it.logo ? `<span class="cw-shade" aria-hidden="true"></span><img class="cw-logo" loading="lazy" src="${sized(it.logo, 480, 200)}" alt="${esc(title)}" data-onerr="cwname">` : '';
  // (A YouTube video's channel name opens the channel's page: public/youtube.js; a guest has none.)
  const by = it.channelId && it.channel && !CHOOSE ? esc(sub).replace(esc(it.channel), `<span class="yc-by" data-yc="${esc(it.channelId)}">$&</span>`) : esc(sub);
  return `<a class="card${wide ? ' wide' : ''}${logo ? ' has-logo' : ''}" href="${itemHref(it)}"${itemAttr(it)}${logo ? ` aria-label="${esc([title, sub].filter(Boolean).join(', '))}"` : ''}>
    <div class="art">${art ? `<img loading="lazy" src="${sized(art, w, h)}" alt="" data-onerr="noart" data-name="${esc(it.title)}">` : `<span class="noart">${esc(it.title)}</span>`}
      ${logo}${progBar(it)}${it.unwatched ? `<span class="badge">${it.unwatched}</span>` : ''}</div>
    ${logo ? '' : `<div class="t">${esc(title)}</div>`}<div class="s">${by}</div></a>`;
}

// A live stream on YouTube's Live tab: the picture with a Live tag, two lines of title,
// and the channel's picture, name and how many are watching.
export function liveCard(it) {
  const by = [it.channel, it.watching ? `${it.watching} watching` : ''].filter(Boolean).join(' · ');
  return `<a class="card wide yl-card" href="${itemHref(it)}"${itemAttr(it)}>
    <div class="art"><img loading="lazy" src="${sized(it.art || it.thumb, 600, 338)}" alt=""><span class="yl-tag"><i></i>Live</span></div>
    <div class="t yl-t">${esc(it.title)}</div>
    <div class="s yl-by">${it.avatar ? `<img src="${esc(it.avatar)}" alt="" loading="lazy">` : ''}<span${it.channelId && !CHOOSE ? ` class="yc-by" data-yc="${esc(it.channelId)}"` : ''}>${esc(by)}</span></div></a>`;
}

// Shorts: tall cards, like YouTube's Shorts shelf.
function shortCard(it) {
  return `<a class="card short" href="${playHref(it)}"><div class="art"><img loading="lazy" src="${sized(it.thumb, 300, 534)}" alt=""></div>
    <div class="t">${esc(it.title)}</div><div class="s">${esc(it.channel || '')}</div></a>`;
}
/** The Shorts tab's page: upright tiles, more added as it scrolls (public/youtube.js). */
export const shortsGrid = (list) => (list.length ? `<div class="vgrid shorts-grid">${list.map(shortCard).join('')}</div>` : '');
export const shortsRow = (list) => list.length ? `<h2><span class="shorts-ico" aria-hidden="true">${ICONS.shorts}</span>Shorts</h2><div class="row">${list.map(shortCard).join('')}</div>` : '';

export function channelTile(c) {
  return `<a class="card chan" href="${playHref(c)}"><div class="art${tileClass(c)}" data-tile>${c.logo ? `<img loading="lazy" src="${sized(c.logo, 240, 240)}" alt=""${logoAttrs(c)}>` : `<span class="noart">${esc(c.name)}</span>`}</div>
    <div class="t">${esc(c.name)}</div><div class="s">${esc(c.now ? c.now.title : '')}</div></a>`;
}

// Grey placeholders in the shape of what's coming (hero, rows of posters).
export const skeletonRows = (n) => Array.from({ length: n }, () => `<div class="sk sk-h2"></div><div class="row sk-row">${'<div class="card"><div class="art sk"></div><div class="sk sk-line"></div></div>'.repeat(10)}</div>`).join('');
export const skeletonHome = () => `<section class="hero sk" aria-label="Loading"></section>${skeletonRows(3)}`;
export const skeletonGrid = () => `<div class="grid">${'<div class="card"><div class="art sk"></div><div class="sk sk-line"></div></div>'.repeat(18)}</div>`;
const skWide = '<div class="card wide"><div class="art sk"></div><div class="sk sk-line"></div><div class="sk sk-line short"></div></div>';
export const skeletonVideos = (n = 12) => `<div class="vgrid sk-row" aria-label="Loading">${skWide.repeat(n)}</div>`;
export const skeletonWideCards = (n = 6) => skWide.repeat(n);
export const skeletonShow = () => `<div class="show-head" aria-label="Loading"><div class="txt sk-row"><div class="sk sk-title"></div><div class="sk sk-line sk-meta"></div><div class="sk sk-line"></div><div class="sk sk-line short"></div><div class="sk sk-btn"></div></div></div>
  <div class="chips sk-row">${'<span class="sk sk-chip"></span>'.repeat(4)}</div>
  <div class="eps sk-row">${'<div class="ep"><div class="art sk"></div><div class="sk sk-line"></div><div class="sk sk-line short"></div></div>'.repeat(6)}</div>`;
export const skeletonChannels = (n = 8) => '<div class="sk sk-chan"></div>'.repeat(n);

// ---- The live guide (.epg: YouTube TV's, Prime Video's and Live TV's) -------------------------------------------
// A row a channel: its part at the left stays put while time runs left to right, eight points a minute, a mark each half
// hour, a line at now. The parts below are the three pages' own; each page draws its rows and says what a tap does.
export const EPG_PPM = 8, EPG_HALF = 30 * 60e3;
const EPG_ARROW = (d) => `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
/** The day a moment is on, as the top line says it: Today, Tomorrow, "Thu, Dec 10". `now`: the clock the guide goes by. */
export const epgDay = (ms, now) => { const d = Math.round((new Date(ms).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 864e5); return d <= 0 ? 'Today' : d === 1 ? 'Tomorrow' : new Date(ms).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }); };
/** A mark each half hour from `t0` to `end` (`x` places a moment). */
export const epgHours = (t0, end, x) => { let h = ''; for (let t = Math.ceil(t0 / EPG_HALF) * EPG_HALF; t < end; t += EPG_HALF) h += `<span data-cl="${x(t)}">${esc(clock(t))}</span>`; return h; };
/** The top line: the day, back to now (there once the guide has moved on), back to the top (there once it is three
 *  screens down), earlier, later, and the times.
 *  `ids`: the page's own {day, live, hours, tag}. */
export const epgHead = (ids, hours) => `<div class="epg-head"><div class="epg-ctl"><span class="epg-day" id="${ids.day}">Today</span><button class="epg-live" id="${ids.live}" type="button" data-epg-live="1" hidden>LIVE</button><button class="epg-arrow epg-top" type="button" data-epg-top="1" aria-label="Back to the top" hidden>${EPG_ARROW('M6 15l6-6 6 6')}</button><button class="epg-arrow" type="button" data-epg="-1" aria-label="Earlier" disabled>${EPG_ARROW('M15 6l-6 6 6 6')}</button><button class="epg-arrow" type="button" data-epg="1" aria-label="Later">${EPG_ARROW('M9 6l6 6-6 6')}</button></div><div class="epg-hours"><div class="epg-line" id="${ids.hours}" data-wide="1">${hours}<b class="epg-now-tag" id="${ids.tag}" aria-label="Now"></b></div></div></div>`;
/** Sizes and places, set from here (the page's rules allow no styles written into the markup). `W`: the line's width. */
export function epgPlace(root, W) {
  root.querySelectorAll('[data-wide]').forEach(e => { e.style.width = `${W}px`; });
  root.querySelectorAll('.epg-line [data-cw]').forEach(e => { e.style.left = `${e.dataset.cl}px`; e.style.width = `${e.dataset.cw}px`; });
  root.querySelectorAll('.epg-hours span[data-cl]').forEach(e => { e.style.left = `${e.dataset.cl}px`; });
}
/** A programme partly off the left keeps its words in view: they are moved to the box's visible end. `root`: only the
 *  programmes in it (a row), where the guide is long. */
export function epgPin(sc, root = sc) {
  const s = sc.scrollLeft;
  root.querySelectorAll('.epg-cell').forEach((c) => {
    const d = s - Number(c.dataset.cl), w = Number(c.dataset.cw), v = d > 0 && d < w - 70 ? Math.round(d) : 0;
    if ((c.pinned || 0) === v) return;
    c.pinned = v;
    const t = c.firstElementChild; t.style.transform = v ? `translateX(${v}px)` : ''; t.style.maxWidth = v ? `${w - v}px` : '';
  });
}
/** The line at now and its mark on the top line, `px` along; not shown once the guide has moved on past it (it would
 *  show beside the channels' part). `ids`: {in, now, tag}. */
export function epgNow(ids, px) {
  const n = $(ids.now), t = $(ids.tag), sc = $(ids.in), gone = !!sc && px < sc.scrollLeft;
  if (n) { n.style.left = `calc(var(--epg-left) + ${px}px)`; n.hidden = gone; }
  if (t) { t.style.left = `${px}px`; t.hidden = gone; }
}
/** Moving sideways: the times follow, the words keep in view, the line at now, the arrows, back to now and the day.
 *  `ids`: {in, hours, live, day}; `o`: {t0(), now() (the clocks), placeNow(), more() (more can come past the end),
 *  any() (after any move), side(sc) (after one sideways), pin() (the words kept in view its own way: a long guide's)}. */
export function epgWatch(el, ids, o) {
  const sc = $(ids.in), top = el.querySelector('[data-epg-top]');
  let pinning = false, x0 = 0, up = false;
  sc.addEventListener('scroll', () => {
    if (!sc.isConnected) return; // (a move that lands after the page has been drawn again)
    if (o.any) o.any();
    const show = topShown(sc.scrollTop, sc.clientHeight);
    if (show !== up && top) { up = show; top.hidden = !show; }
    if (sc.scrollLeft === x0) return; // (up and down: nothing here moves)
    x0 = sc.scrollLeft;
    if (!pinning) { pinning = true; requestAnimationFrame(() => { pinning = false; if (o.pin) o.pin(); else epgPin(sc); }); }
    $(ids.hours).style.transform = `translateX(${-sc.scrollLeft}px)`;
    o.placeNow();
    el.querySelector('[data-epg="-1"]').disabled = sc.scrollLeft < 4;
    $(ids.live).hidden = sc.scrollLeft < 4; // (moved on from now: one press comes back to what is on)
    el.querySelector('[data-epg="1"]').disabled = !(o.more && o.more()) && sc.scrollLeft > sc.scrollWidth - sc.clientWidth - 4;
    $(ids.day).textContent = epgDay(o.t0() + sc.scrollLeft / EPG_PPM * 60e3, o.now());
    if (o.side) o.side(sc);
  }, { passive: true });
}
/** Back to now, back to the top, earlier and later (an hour a press), when `e` is a tap on one of them: true when it was.
 *  (Back to the top is quick from however far down: a jump to two screens from the top, then smooth the rest of the
 *  way; at once where the person wants less motion.) */
export function epgStep(e, sc, behavior = 'smooth') {
  if (e.target.closest('[data-epg-live]')) { if (sc) sc.scrollTo({ left: 0, behavior }); return true; }
  if (e.target.closest('[data-epg-top]')) {
    if (sc) { stopGlide(); const calm = smooth() !== 'smooth'; sc.scrollTop = calm ? 0 : Math.min(sc.scrollTop, 2 * sc.clientHeight); if (!calm) sc.scrollTo({ top: 0, behavior: 'smooth' }); }
    return true;
  }
  const n = e.target.closest('[data-epg]');
  if (n) { if (sc) sc.scrollBy({ left: Number(n.dataset.epg) * 60 * EPG_PPM, behavior }); return true; }
  return false;
}
// Dragging a guide with the mouse's main button, any way, as a finger does (a finger scrolls it by itself, the browser's
// own glide and all): let go while moving, it glides on and slows (public/glide.js), and flicks while it glides add up,
// so a long list is crossed in a few. A new press, the wheel or a key stops it; none where the person wants less motion.
// A drag is not taken for a tap (epgDragged).
let epgDrag = null, epgMoved = false, epgGlide = null;
function stopGlide() { if (epgGlide) { cancelAnimationFrame(epgGlide.raf); epgGlide = null; } }
function startGlide(sc, v) {
  stopGlide();
  if (glideDone(v) || smooth() !== 'smooth') return;
  const g = { sc, v, at: performance.now() };
  const step = (t) => {
    if (epgGlide !== g || !sc.isConnected) return;
    const s = glideStep(g.v, Math.min(50, t - g.at)); // (a frame the page was busy for doesn't throw it a long way)
    g.at = t; g.v = s.v;
    sc.scrollLeft += s.dx; sc.scrollTop += s.dy;
    if (glideDone(g.v)) { epgGlide = null; return; }
    g.raf = requestAnimationFrame(step);
  };
  epgGlide = g;
  g.raf = requestAnimationFrame(step);
}
document.addEventListener('pointerdown', (e) => {
  const sc = e.target.closest && e.target.closest('.epg-in');
  epgMoved = false;
  const left = epgGlide && epgGlide.sc === sc ? epgGlide.v : null; // (still gliding: the next flick adds to it)
  stopGlide();
  if (sc && e.pointerType === 'mouse' && e.button === 0) epgDrag = { sc, x: e.clientX, y: e.clientY, left: sc.scrollLeft, top: sc.scrollTop, carry: left, seen: [{ t: e.timeStamp, x: e.clientX, y: e.clientY }] };
});
document.addEventListener('pointermove', (e) => {
  if (!epgDrag) return;
  const d = epgDrag, dx = e.clientX - d.x, dy = e.clientY - d.y;
  if (!epgMoved && Math.hypot(dx, dy) > 6) epgMoved = true;
  d.seen.push({ t: e.timeStamp, x: e.clientX, y: e.clientY });
  if (d.seen.length > 30) d.seen.shift();
  if (epgMoved) { d.sc.scrollLeft = d.left - dx; d.sc.scrollTop = d.top - dy; }
});
document.addEventListener('pointerup', (e) => {
  const d = epgDrag;
  epgDrag = null;
  if (!d || !epgMoved) return;
  const v = flingVelocity(d.seen, e.timeStamp);
  startGlide(d.sc, boost({ x: -v.x, y: -v.y }, d.carry)); // (the list goes the other way from the pointer's travel)
});
document.addEventListener('pointercancel', () => { epgDrag = null; });
document.addEventListener('wheel', stopGlide, { passive: true });
document.addEventListener('keydown', stopGlide);
// (A press that drags a link would start the browser's own drag of it, which ends ours: in a guide the guide is dragged.)
document.addEventListener('dragstart', (e) => { if (epgDrag) e.preventDefault(); });
/** Is the tap being handled the end of a drag? True once: the next tap is a tap again. */
export const epgDragged = () => { const d = epgMoved; epgMoved = false; return d; };

// The middle button. The browser's own scrolling with it (press the wheel, move the mouse) doesn't start on a link, and a
// guide is links nearly all over (its programmes, logos and names), so a guide does it itself, both ways: held and moved,
// it scrolls toward the pointer, faster the further it is (glide.js autoSpeed); pressed and let go without moving, it
// keeps doing so until the next press or Escape, as the browser's does. The press opens nothing.
let epgAuto = null;
function stopAuto() { if (!epgAuto) return; cancelAnimationFrame(epgAuto.raf); epgAuto.sc.classList.remove('epg-auto'); epgAuto = null; }
document.addEventListener('mousedown', (e) => {
  if (epgAuto) { stopAuto(); e.preventDefault(); return; } // (any press ends it, and does nothing else)
  const sc = e.button === 1 && e.target.closest && e.target.closest('.epg-in');
  if (!sc) return;
  e.preventDefault();
  stopGlide();
  const a = { sc, x: e.clientX, y: e.clientY, mx: e.clientX, my: e.clientY, held: true, moved: false, at: performance.now() };
  const step = (t) => {
    if (epgAuto !== a || !sc.isConnected) return stopAuto();
    const dt = Math.min(50, t - a.at);
    a.at = t;
    sc.scrollLeft += autoSpeed(a.mx - a.x) * dt; sc.scrollTop += autoSpeed(a.my - a.y) * dt;
    a.raf = requestAnimationFrame(step);
  };
  epgAuto = a;
  sc.classList.add('epg-auto');
  a.raf = requestAnimationFrame(step);
}, true);
document.addEventListener('mousemove', (e) => { if (!epgAuto) return; epgAuto.mx = e.clientX; epgAuto.my = e.clientY; if (Math.hypot(e.clientX - epgAuto.x, e.clientY - epgAuto.y) > 12) epgAuto.moved = true; });
document.addEventListener('mouseup', (e) => { if (epgAuto && e.button === 1 && epgAuto.held) { if (epgAuto.moved) stopAuto(); else epgAuto.held = false; } });
document.addEventListener('auxclick', (e) => { if (e.button === 1 && e.target.closest && e.target.closest('.epg-in')) e.preventDefault(); }); // (not a new tab)
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') stopAuto(); });
addEventListener('blur', stopAuto);

// Its channels scroll in their own box, which takes the height the page has left: the page itself doesn't move, so its
// heading stays clear of the bar, and the box ends above the tab bar. With room for fewer than three rows the box is a
// screen high and the page scrolls to it. Measured as the guide is drawn and when the window changes size.
export function fitGuide() {
  const sc = document.querySelector('.epg-in'), view = document.querySelector('.view');
  if (!sc || !view) return;
  const rail = document.querySelector('.tv .rail'), beside = !!rail && getComputedStyle(rail).position === 'sticky';
  sc.style.height = '0px'; if (beside) rail.style.maxHeight = '0px';
  const rest = view.getBoundingClientRect().bottom + scrollY, fit = Math.floor(innerHeight - rest);
  sc.style.height = `${fit >= 3 * 113 ? fit : Math.max(240, innerHeight - 276)}px`;
  if (beside) rail.style.maxHeight = fit >= 3 * 113 ? `${sc.closest('.epg').offsetHeight}px` : '';
}
addEventListener('resize', () => fitGuide());
