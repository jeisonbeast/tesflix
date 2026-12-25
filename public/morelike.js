// More like this (YouTube): the videos YouTube suggests beside the one playing (/api/yt/related, lib/youtube.js related).
// Over the picture, a row rises from the foot (the "More videos" button, or a swipe up on the picture) and becomes a grid
// as it is scrolled; on an upright phone the list is under the picture, where a show's episodes would be. More come as
// the list nears its end, for as long as YouTube has more. A tap on the picture above the row, a swipe down from its top,
// or Back puts it away; a video chosen from it plays in this one's place.
import { $, enc, onPhone, onPhoneChange } from './util.js';
import { api } from './core.js';
import { card } from './cards.js';

const MOST = 400; // (videos in one list: past this, it ends)
let list = null; // the playing video's list: {id, items: Map, more, busy, done, failed, y}
let hooks = { play: () => {}, opened: () => {}, closed: () => {} };
let sheet = null, sheetFor = null, watch = null, phoneWatch = null;

export function initMore(h) { hooks = { ...hooks, ...h }; }
export const moreOpen = () => !!(sheet && !sheet.hidden);
export const moreReady = () => !!list && !onPhone();

// The video playing now ({sk, id, live, short}), or null when none is: the list is for an ordinary YouTube video.
export function moreFor(v) {
  const ok = !!v && v.sk === 'youtube' && !v.live && !v.short && /^[\w-]{11}$/.test(String(v.id));
  if (!ok) {
    list = null; closeMore(true); renderButton();
    const box = $('p-eps'); if (box && box.dataset.more) { delete box.dataset.more; box.innerHTML = ''; box.hidden = true; }
    return;
  }
  if (!list || list.id !== String(v.id)) {
    list = { id: String(v.id), items: new Map(), more: '', busy: false, done: false, failed: false, y: 0 };
    closeMore(true);
  }
  renderButton();
  renderPhone();
}
function renderButton() { const b = $('p-more'); if (b) b.hidden = !list; }

// ---- The list over the picture ----------------------------------------------------------------
function makeSheet() {
  sheet = document.createElement('div');
  sheet.id = 'p-moresheet'; sheet.className = 'ms'; sheet.hidden = true;
  sheet.setAttribute('role', 'dialog'); sheet.setAttribute('aria-label', 'More like this');
  sheet.innerHTML = '<div class="ms-gap" aria-hidden="true"></div><div class="ms-body"><div class="ms-grab" aria-hidden="true"></div><h2>More like this</h2><div class="ms-grid"></div><p class="ms-foot"></p></div>';
  $('player').appendChild(sheet);
  // The picture above the row: a tap there goes back to it.
  sheet.querySelector('.ms-gap').addEventListener('click', (e) => { e.stopPropagation(); closeMore(); });
  sheet.querySelector('.ms-grid').addEventListener('click', choose, true);
  sheet.querySelector('.ms-foot').addEventListener('click', retry);
  sheet.addEventListener('scroll', () => { if (list && sheetFor === list.id) list.y = sheet.scrollTop; }, { passive: true });
  // A swipe down from the top of the list puts it away (the list follows the finger; far enough, it goes).
  let pull = null;
  const start = (y) => { pull = sheet.scrollTop <= 0 ? { y, dy: 0 } : null; };
  const move = (y, e) => {
    if (!pull) return;
    pull.dy = y - pull.y;
    if (pull.dy <= 0) { sheet.style.transform = ''; if (pull.dy < -8) pull = null; return; }
    if (e && e.cancelable) e.preventDefault();
    sheet.style.transition = 'none'; sheet.style.transform = `translateY(${pull.dy}px)`;
  };
  const end = () => { const p = pull; pull = null; sheet.style.transition = ''; sheet.style.transform = ''; if (p && p.dy > 90) closeMore(); };
  sheet.addEventListener('touchstart', (e) => start(e.touches[0].clientY), { passive: true });
  sheet.addEventListener('touchmove', (e) => move(e.touches[0].clientY, e), { passive: false });
  sheet.addEventListener('touchend', end); sheet.addEventListener('touchcancel', end);
  sheet.addEventListener('pointerdown', (e) => { if (e.pointerType === 'mouse' && !e.target.closest('a')) start(e.clientY); });
  window.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse' && pull) move(e.clientY, null); });
  window.addEventListener('pointerup', (e) => { if (e.pointerType === 'mouse' && pull) end(); });
  watch = new IntersectionObserver((es) => { if (es.some(x => x.isIntersecting)) loadMore(); }, { root: sheet, rootMargin: '0px 0px 900px 0px' });
  watch.observe(sheet.querySelector('.ms-foot'));
}

export function openMore() {
  if (!list || onPhone()) return;
  if (!sheet) makeSheet();
  const grid = sheet.querySelector('.ms-grid');
  if (sheetFor !== list.id) { sheetFor = list.id; list.y = 0; grid.innerHTML = list.items.size ? cards([...list.items.values()]) : SKELETON; }
  renderFoot();
  sheet.hidden = false;
  fitGap();
  sheet.scrollTop = list.y;
  $('player').classList.add('more-open');
  hooks.opened();
  requestAnimationFrame(() => requestAnimationFrame(() => sheet && sheet.classList.add('in')));
  if (!list.items.size) loadMore();
  else setTimeout(nearEnd, 0);
}
export function closeMore(now = false) {
  if (!sheet || sheet.hidden) return;
  if (list && sheetFor === list.id) list.y = sheet.scrollTop;
  sheet.classList.remove('in');
  $('player').classList.remove('more-open');
  const s = sheet;
  if (now) s.hidden = true; else setTimeout(() => { if (!s.classList.contains('in')) s.hidden = true; }, 330);
  hooks.closed();
}
// The space above the list is the picture's: only the first row shows until the list is scrolled.
function fitGap() {
  const body = sheet.querySelector('.ms-body'), first = sheet.querySelector('.ms-grid > *');
  const need = first ? first.getBoundingClientRect().bottom - body.getBoundingClientRect().top + 30 : 260;
  sheet.style.setProperty('--gap', `${Math.max(80, sheet.clientHeight - need)}px`);
}

// ---- An upright phone: the list under the picture ----------------------------------------------
function renderPhone() {
  const box = $('p-eps');
  if (!box || !list || !onPhone()) return;
  if (box.dataset.more === list.id) return;
  box.dataset.more = list.id;
  box.innerHTML = `<h2>More like this</h2><div class="vgrid ms-list">${list.items.size ? cards([...list.items.values()]) : SKELETON}</div><p class="ms-foot"></p>`;
  box.hidden = false;
  box.querySelector('.ms-list').addEventListener('click', choose, true);
  box.querySelector('.ms-foot').addEventListener('click', retry);
  if (phoneWatch) phoneWatch.disconnect();
  phoneWatch = new IntersectionObserver((es) => { if (es.some(x => x.isIntersecting)) loadMore(); }, { rootMargin: '0px 0px 900px 0px' });
  phoneWatch.observe(box.querySelector('.ms-foot'));
  renderFoot();
  if (!list.items.size) loadMore();
}
onPhoneChange(() => { if (onPhone()) { closeMore(true); renderPhone(); } });

// ---- Pages --------------------------------------------------------------------------------------
const SKELETON = '<div class="card wide ms-sk" aria-hidden="true"><div class="art"></div><div class="t">&nbsp;</div><div class="s">&nbsp;</div></div>'.repeat(4);
const cards = (items) => items.map(v => card(v, true)).join('');
const grids = () => [sheet && sheetFor && list && sheetFor === list.id ? sheet.querySelector('.ms-grid') : null,
  list && $('p-eps') && $('p-eps').dataset.more === list.id ? $('p-eps').querySelector('.ms-list') : null].filter(Boolean);
const foots = () => [sheet && sheetFor && list && sheetFor === list.id ? sheet.querySelector('.ms-foot') : null,
  list && $('p-eps') && $('p-eps').dataset.more === list.id ? $('p-eps').querySelector('.ms-foot') : null].filter(Boolean);
function renderFoot() {
  if (!list) return;
  const say = list.failed ? '<button type="button" class="btn ghost ms-again">Try again</button>'
    : list.busy && list.items.size ? 'Loading…' : list.done && !list.items.size ? 'YouTube suggests nothing more for this video.' : '';
  for (const f of foots()) f.innerHTML = say;
}
async function loadMore() {
  const l = list;
  if (!l || l.busy || l.done || l.failed) return;
  l.busy = true; renderFoot();
  try {
    const r = await api(`/api/yt/related/${enc(l.id)}${l.more ? `?page=${enc(l.more)}` : ''}`);
    if (list !== l) return;
    const fresh = (r.items || []).filter(v => v && v.id && v.id !== l.id && !l.items.has(v.id));
    const first = !l.items.size;
    for (const v of fresh) l.items.set(v.id, v);
    l.more = r.more || '';
    l.done = !l.more || !fresh.length || l.items.size >= MOST; // (a page with nothing new ends it: no asking round in circles)
    for (const g of grids()) { if (first) g.innerHTML = ''; g.insertAdjacentHTML('beforeend', cards(fresh)); }
    if (first && sheet && !sheet.hidden) fitGap();
  } catch (e) { if (list === l) { if (e.status === 410) l.done = true; else l.failed = true; } } // (410: the server no longer has where the list was up to: it ends there)
  finally { l.busy = false; if (list === l) { renderFoot(); setTimeout(nearEnd, 0); } }
}
// A page that didn't fill the screen: the end of the list is still in sight, and the next page is asked for now.
function nearEnd() {
  if (!list || list.busy || list.done || list.failed) return;
  for (const f of foots()) {
    const box = sheet && sheet.contains(f) ? sheet.getBoundingClientRect() : { bottom: innerHeight };
    if (f.getBoundingClientRect().top < box.bottom + 900 && f.offsetParent) return loadMore();
  }
}
function retry(e) {
  if (!e.target.closest('.ms-again') || !list) return;
  list.failed = false; loadMore();
}
function choose(e) {
  const a = e.target.closest('a.card');
  if (!a || !list) return;
  const id = (/\/play\/youtube\/([\w-]{11})/.exec(a.getAttribute('href') || '') || [])[1], v = id && list.items.get(id);
  if (!v) return;
  e.preventDefault(); e.stopPropagation();
  closeMore(true);
  hooks.play(v);
}

// Back (Escape, Backspace, a controller's B) puts the list away before it would leave the player.
document.addEventListener('keydown', (e) => {
  if (!moreOpen() || !['Escape', 'Backspace'].includes(e.key)) return;
  if (e.target && e.target.closest && e.target.closest('input, textarea')) return;
  e.preventDefault(); e.stopImmediatePropagation();
  closeMore();
}, true);
