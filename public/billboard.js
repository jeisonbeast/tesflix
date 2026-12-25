// The billboard at the top of a service's page of ours (Apple TV's, Prime Video's): its featured titles, full width under
// the header. A new title every 8 s, crossfaded over a slow drift; its turns are turns() below, which every billboard
// shares; a tap on a tick or a sideways swipe picks one. Only the title showing
// and the next one have their big picture asked for (the others carry it as data-src until their turn).
//
// Each page draws its own billboard as a section with an id, in the shape both share: .bb-slide for each title (its big
// picture an img.atv-bg, which is what drifts), a button.bb-tick[data-bbi] with an <i> for each, a .bb-text for the words
// and a .bb-count. startBillboard() then runs it; there is one billboard on the screen at a time.
import { $, esc, onPhone, onPhoneChange, pressing } from './util.js';

const SECS = 8;
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const bb = { id: '', items: [], text: null, glow: null, idx: 0, turn: null };

/** A billboard's turns, as every billboard has them (Home's, the Games shelf's, a service's): every `secs` the next title,
 *  the bar under the one showing filling meanwhile. Held while a finger is down, with the player up or the page hidden, or
 *  while `hold()`: the bar stands where it was and goes on from there. Never moving by itself for people who reduce motion.
 *  `bar()`: the showing title's filling bar; `next()`: on to the next; `alive()`: still on the screen. {restart, stop}.
 *  The bar fills by one animation of its scale (style.css .bb-tick i), which the compositor runs: the page does nothing each
 *  frame for it. (Its width set ten times a second, each eased over 0.1 s, laid the page out again every frame, 2026-12-10.)
 *  Here, four times a second, only whether it is held and whether its turn is up. */
export function turns({ secs, bar, next, alive, hold = () => false }) {
  const ms = secs * 1000;
  let at = performance.now(), frozen = null, el = null, anim = null;
  const drop = () => { if (anim) anim.cancel(); anim = null; el = null; };
  const look = () => {
    if (!alive()) { drop(); clearInterval(timer); return; }
    const now = performance.now(), p = $('player');
    const held = reduced() || pressing() || (p && !p.hidden) || document.hidden || hold();
    if (held) { if (frozen === null) frozen = Math.min(now - at, ms - 1); at = now - frozen; } else frozen = null;
    const b = bar();
    if (b !== el) {
      drop();
      el = b;
      if (b && b.animate) anim = b.animate([{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], { duration: ms, fill: 'forwards' });
    }
    if (anim) {
      if (Math.abs((anim.currentTime || 0) - (now - at)) > 300) anim.currentTime = Math.min(ms, now - at); // (started afresh, or picked up where it was held)
      if (held && anim.playState !== 'paused') anim.pause(); else if (!held && anim.playState === 'paused') anim.play();
    }
    if (!held && now - at >= ms) next();
  };
  const timer = setInterval(look, 250);
  look();
  return { restart: () => { at = performance.now(); frozen = null; look(); }, stop: () => { drop(); clearInterval(timer); } };
}

/** The billboard runs under the header and across the full width (as Home's does): it is told the header's height and the scrollbar's width. */
export function fitBillboard() {
  document.documentElement.style.setProperty('--bar-h', `${$('bar').offsetHeight}px`);
  document.documentElement.style.setProperty('--sbw', `${innerWidth - document.documentElement.clientWidth}px`);
}
/** A slide picture's address: asked for now (`now`), or held as data-src until its slide is next. */
export const slideSrc = (now, url) => (now ? `src="${esc(url)}"` : `data-src="${esc(url)}"`);
/** The tick buttons and the count under the words, for `items` (each named by `name(it)`). */
export const ticksHtml = (items, name) => (items.length > 1 ? `<div class="bb-ticks" role="group" aria-label="Choose what's shown">${items.map((it, i) => `<button class="bb-tick${i ? '' : ' cur'}" type="button" data-bbi="${i}" aria-label="Show ${esc(name(it))}"><span><i></i></span></button>`).join('')}<span class="bb-count">1 of ${items.length}</span></div>` : '');

/** A phone's billboard line (the owner's "one line" of 2026-12-12): never wrapped, so a separator can't start a line; what
 *  doesn't fit comes off its end, genres first (the items marked .g, the last of them first; one always stays). Wider
 *  screens wrap it as before, nothing taken off. For every such line under `root` (Home's, the services', Netflix's, a
 *  title page's). A part marked .g-drop comes off before the rest (a title page's source name). */
export function fitMeta(root = document) {
  for (const m of root.querySelectorAll('.bb-meta, .nfh-meta, .tp-meta')) {
    const gs = [...m.querySelectorAll(':scope > .g:not(.bb-kind):not(.g-drop)'), ...m.querySelectorAll(':scope > .g.g-drop')];
    for (const g of gs) g.hidden = false;
    if (!onPhone() || !m.offsetWidth) continue;
    for (let k = gs.length - 1; k > 0 && m.scrollWidth > m.clientWidth + 1; k--) gs[k].hidden = true;
  }
}
let fitting = 0;
const fitSoon = () => { if (!fitting) fitting = requestAnimationFrame(() => { fitting = 0; fitMeta(); }); };
addEventListener('resize', fitSoon);
onPhoneChange(fitSoon);
if (document.fonts) document.fonts.ready.then(fitSoon);
/** On a phone the pager is one control as wide as it has room for: a tap picks the title whose segment is nearest. The
 *  index of the tick nearest a tap on the group `box` (its ticks `.bb-tick` or `.nfh-tick`), or -1. */
export function tickAt(box, e) {
  const ticks = [...box.querySelectorAll('.bb-tick, .nfh-tick')];
  let best = -1, d = Infinity;
  ticks.forEach((t, i) => { const r = t.getBoundingClientRect(), c = Math.abs(e.clientX - (r.left + r.width / 2)); if (r.width && c < d) { d = c; best = i; } });
  return best;
}

const root = () => (bb.id ? $(bb.id) : null);
const load = (slide) => { if (slide) for (const im of slide.querySelectorAll('img[data-src]')) { im.src = im.dataset.src; im.removeAttribute('data-src'); } };

/** Run the billboard drawn as #id: `items` its titles, `text(it)` the words drawn for one, `glow(it)` the page's glow
 *  set for the one showing (app.js backdrop). */
export function startBillboard(id, items, text, glow = null) {
  stopBillboard();
  Object.assign(bb, { id, items: items || [], text, glow, idx: 0 });
  if (glow && bb.items.length) glow(bb.items[0]);
  swipeable(root(), { next: () => showSlide(bb.idx + 1), prev: () => showSlide(bb.idx - 1), many: () => bb.items.length > 1 });
  if (root()) fitMeta(root());
  if (bb.items.length < 2) return;
  bb.turn = turns({ secs: SECS, alive: () => !!root(), bar: () => { const el = root(); return el && el.querySelector(`.bb-tick[data-bbi="${bb.idx}"] i`); }, next: () => showSlide(bb.idx + 1) });
}
/** Stop it (the page is being left, or a search is drawn in its place). */
export function stopBillboard() { if (bb.turn) bb.turn.stop(); bb.turn = null; }

/** Show title `i` (wrapping round): its slide fades in and starts its drift, its words change, its tick is the current one. */
export function showSlide(i) {
  const el = root();
  if (!el || !bb.items.length) return;
  bb.idx = (i + bb.items.length) % bb.items.length;
  if (bb.turn) bb.turn.restart();
  if (bb.glow) bb.glow(bb.items[bb.idx]);
  const slides = el.querySelectorAll('.bb-slide');
  slides.forEach((s, j) => {
    s.classList.toggle('on', j === bb.idx);
    if (j === bb.idx) { load(s); const im = s.querySelector('.atv-bg'); if (im) { im.style.animation = 'none'; void im.offsetWidth; im.style.animation = ''; } }
  });
  load(slides[(bb.idx + 1) % slides.length]); // (the next one's picture starts now, so its crossfade isn't to an empty slide)
  el.querySelectorAll('.bb-tick').forEach((t, j) => { t.classList.toggle('done', j < bb.idx); t.classList.toggle('cur', j === bb.idx); t.querySelector('i').style.width = ''; });
  const text = el.querySelector('.bb-text');
  if (text) {
    text.classList.add('swap');
    const it = bb.items[bb.idx];
    setTimeout(() => { if (text.isConnected && bb.items[bb.idx] === it) { text.innerHTML = bb.text(it); fitMeta(text); text.classList.remove('swap'); } }, 220);
  }
  const count = el.querySelector('.bb-count');
  if (count) count.textContent = `${bb.idx + 1} of ${bb.items.length}`;
}

// A tap on a tick picks its title (its turn starting afresh), as does a sideways swipe across the billboard (swipeable, below).
document.addEventListener('click', (e) => {
  const el = root(), t = el && el.contains(e.target) && e.target.closest('[data-bbi]');
  if (t) { showSlide(Number(t.dataset.bbi)); return; }
  const box = el && el.contains(e.target) && e.target.closest('.bb-ticks'); // (a phone's pager: a tap anywhere along it)
  if (box) { const i = tickAt(box, e); if (i >= 0) showSlide(i); }
});

// ---- A swipe across a billboard: every billboard's (Home's, Netflix's, the Games shelf's and the one above) -------------
// Swipe left for the next title, right for the one before, round at the ends; the billboard's own `next()` / `prev()` show
// it and start its turn afresh. Only where the touch began and ended is looked at (nothing runs while it moves). Up and
// down is still the page's scroll (touch-action pan-y), and a swipe that ends on Play, a link or a tick doesn't press it.
const SWIPE = 45; // px across at least, and clearly more across than up or down
let swipe = null, swipedAt = -1e9;
/** Let `el` be swiped through: `on.next()`, `on.prev()`, and `on.many()` (optional) saying there is more than one title. */
export function swipeable(el, on) {
  if (!el) return;
  const had = el.tcSwipe;
  el.tcSwipe = on;
  if (had) return;
  el.style.touchAction = 'pan-y pinch-zoom';
  el.addEventListener('dragstart', (e) => e.preventDefault()); // (a mouse dragging a picture or a link would start the browser's own drag instead)
  // (Not from a line that scrolls sideways itself, such as Prime Video's pages in its billboard: dragging that moves the line.)
  el.addEventListener('pointerdown', (e) => { swipe = e.isPrimary && e.button <= 0 && !e.target.closest('.rw') ? { el, id: e.pointerId, x: e.clientX, y: e.clientY } : null; }, { passive: true });
}
addEventListener('pointerup', (e) => {
  const s = swipe;
  swipe = null;
  if (!s || s.id !== e.pointerId || !s.el.isConnected) return;
  const dx = e.clientX - s.x, dy = e.clientY - s.y, on = s.el.tcSwipe;
  if (Math.abs(dx) < SWIPE || Math.abs(dx) < Math.abs(dy) * 1.5 || (on.many && !on.many())) return;
  swipedAt = performance.now();
  if (dx < 0) on.next(); else on.prev();
}, { capture: true, passive: true });
addEventListener('pointercancel', () => { swipe = null; }, { capture: true, passive: true }); // (the page took it as a scroll)
// The click a swiping mouse ends with is not a press of what it ended on.
addEventListener('click', (e) => { if (performance.now() - swipedAt < 400) { swipedAt = -1e9; e.preventDefault(); e.stopPropagation(); } }, true);
