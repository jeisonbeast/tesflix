// Pull to refresh: at the top of a page, a finger drawn down brings the page down after it and a refresh button out from
// under the top bar, turning as it comes (a turn and a half by the point that refreshes). There it fills white with a small
// bloom; let go and the page goes back up while the button settles under the bar and spins until the page has been drawn
// again, then shrinks away as it came. Let go before that point and it all goes back the way it came.
// A billboard's picture at the very top of the page (Home's, a service's: billboard.js) grows from its bottom edge as the
// page comes down, so it fills what the pull opens above it: no band of the backdrop, no hard edge. Nothing is selected
// while a mouse pulls.
// The page is drawn again by the router (app.js route) with core.js's refreshing() on: what it asks for passes over what the
// server and the page keep of each service's pages, so the service itself is asked again. A controller's Up at the very top
// of a page does the same (nav.js), without the pull.
// Motion: the approved curve and lengths of the header buttons' tips (style.css "bt-"), nothing appearing out of nowhere.
import { $, routeNow } from './util.js';
import { freshSettled, setRefreshing } from './core.js';

const AT = 110;          // pulled this far (px), it refreshes
const MOST = 170;        // the page comes no further down than this
const GIVE = 0.55;       // the page moves this much of the finger's way
const DISC = 52, TURNS = 1.5, SPIN = 900, BACK = 380, AWAY = 300, LEAST = 700, LONGEST = 12000;
// Pages with nothing of a service's to read again: Settings and its sheets, the player's own pages, sign-ins and adding.
const NOT = /^(settings|play|multi|add|who|yt-signin|twitch-signin|stremio-signin)$/;
const OVER = '.pin-sheet, #sheet:not([hidden]), #p-menu:not([hidden]), #np:not([hidden]), #player:not([hidden]), #tapgate:not([hidden])';

let run = null, el = null, turn = null, busy = false, drag = null, pulled = 0, angle = 0, spinning = 0, swallow = false;
let stretch = null, grows = false; // {art, h}: the billboard's picture at the top of the page, while pulled (grows: there was one)
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const view = () => $('view');
const barEnd = () => { const b = $('bar'); return b && !b.hidden ? Math.max(0, b.getBoundingClientRect().bottom) : 0; };
// The button's top while pulled: out from under the bar at first, then in the middle of the gap the page leaves.
const topAt = (p) => Math.min(barEnd() - DISC + p * 0.75, barEnd() + p / 2 - DISC / 2);
const restTop = () => barEnd() + 12;

// cubic-bezier(.3, 0, .2, 1), the tips' grow
function ease(t) {
  if (t <= 0) return 0; if (t >= 1) return 1;
  const X1 = 0.3, Y1 = 0, X2 = 0.2, Y2 = 1, f = (a, b, s) => 3 * a * s * (1 - s) ** 2 + 3 * b * s * s * (1 - s) + s ** 3;
  let lo = 0, hi = 1, s = t;
  for (let i = 0; i < 20; i++) { s = (lo + hi) / 2; if (f(X1, X2, s) < t) lo = s; else hi = s; }
  return f(Y1, Y2, s);
}
const tween = (ms, step) => new Promise((done) => {
  if (calm() || ms <= 0) { step(1); return done(); }
  const t0 = performance.now();
  const tick = (now) => { const k = Math.min(1, (now - t0) / ms); step(ease(k)); if (k < 1) requestAnimationFrame(tick); else done(); };
  requestAnimationFrame(tick);
});
const wait = (ms) => new Promise(r => setTimeout(r, ms));

function make() {
  if (el) return;
  el = document.createElement('div');
  el.className = 'ptr'; el.setAttribute('aria-hidden', 'true'); el.hidden = true;
  el.innerHTML = '<div class="ptr-g"><div class="ptr-d"><span class="ptr-i"><svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 4v6h-6"></path><path d="M20.5 15a8.5 8.5 0 1 1-2-8.8L21 10"></path></svg></span></div></div>';
  document.body.appendChild(el);
  turn = el.querySelector('.ptr-i');
}
// One frame of the button: where it is, how grown and seen, how far turned, white or not.
function place(top, grow, seen, ready) {
  el.hidden = false;
  el.style.transform = `translateY(${top.toFixed(1)}px)`;
  el.style.opacity = seen.toFixed(3);
  el.firstElementChild.style.transform = `scale(${grow.toFixed(3)})`;
  turn.style.transform = `rotate(${calm() ? 0 : angle.toFixed(1)}deg)`;
  if (ready !== el.classList.contains('ready')) {
    el.classList.toggle('ready', ready);
    if (ready && !calm()) el.querySelector('.ptr-d').animate([{ transform: 'scale(1)' }, { transform: 'scale(1.08)' }, { transform: 'scale(1)' }], { duration: 200, easing: 'ease-out' });
  }
}
// The billboard's picture at the very top of the page, if there is one (its box from the top of the screen down, with the
// page `down` pulled).
function stretchOf(down = 0) {
  const art = view() && view().querySelector('.bb > .bb-art');
  if (!art) return null;
  const r = art.getBoundingClientRect();
  if (r.top - down > 1 || r.height <= 0) return null;
  art.parentElement.classList.add('ptr-grow');
  return { art, h: r.height };
}
// The page `p` down, and the billboard's picture grown from its bottom edge by as much, its top staying at the screen's.
// (The page drawn again while it goes back up: its new picture grows the same way, from where it is.)
function lower(p) {
  const v = view(); if (v) v.style.transform = p > 0 ? `translateY(${p.toFixed(1)}px)` : '';
  if (grows && !(stretch && stretch.art.isConnected)) stretch = stretchOf(p);
  if (stretch) stretch.art.style.transform = p > 0 ? `scale(${((stretch.h + p) / stretch.h).toFixed(4)})` : '';
}
// The page and the button at `p` pulled.
function pull(p) {
  pulled = p;
  lower(p);
  const k = Math.min(1, p / AT), soft = Math.min(1, k / 0.35);
  angle = (p / AT) * TURNS * 360;
  place(topAt(p), 0.5 + 0.5 * soft, soft, p >= AT);
}

/** May this page be pulled just now? */
function mayPull(target) {
  if (busy || !run || document.body.classList.contains('rm') || scrollY > 0) return false;
  if (NOT.test(routeNow().replace(/^#\/?/, '').split('/')[0]) || /^#\/games\/(gfn\/play|pc|ps)\b/.test(routeNow())) return false;
  if (document.querySelector(OVER) || $('bar').hidden) return false;
  if (target && target.closest && target.closest('#bar, #dock, #shelf, #mini, input, textarea, select, [contenteditable], .no-pull')) return false;
  // (A box of its own scrolled down, a guide's grid: its own scrolling comes first.)
  for (let e = target; e && e !== document.body && e.nodeType === 1; e = e.parentElement) if (e.scrollTop > 0 && /(auto|scroll)/.test(getComputedStyle(e).overflowY)) return false;
  return true;
}

function begin(x, y, target) { drag = mayPull(target) ? { x, y, on: false } : null; }
function moved(x, y) {
  if (!drag) return false;
  const dx = x - drag.x, dy = y - drag.y;
  if (!drag.on) {
    if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return false;
    if (dy <= 0 || dy < Math.abs(dx) * 1.2 || scrollY > 0) { drag = null; return false; } // (sideways along a row, or up: not a pull)
    drag.on = true; drag.y = y; make();
    const v = view(); if (v) v.style.transition = 'none';
    stretch = stretchOf(); grows = !!stretch;
    document.documentElement.classList.add('ptr-pull'); const sel = getSelection(); if (sel) sel.removeAllRanges(); // (a mouse's drag selects nothing)
  }
  pull(Math.min(MOST, Math.max(0, y - drag.y) * GIVE));
  return true;
}
function ended() {
  const d = drag; drag = null;
  if (!d || !d.on) return;
  swallow = true; setTimeout(() => { swallow = false; }, 0); // (the click a mouse would end with is not a tap on what's under it)
  if (pulled >= AT) refresh(pulled); else back();
}
async function back() {
  const from = pulled;
  busy = true;
  await tween(BACK, (e) => pull(from * (1 - e)));
  end();
}
function end() {
  const v = view(); if (v) { v.style.transform = ''; v.style.transition = ''; }
  if (stretch) { stretch.art.style.transform = ''; stretch.art.parentElement.classList.remove('ptr-grow'); }
  stretch = null; grows = false;
  document.documentElement.classList.remove('ptr-pull');
  if (el) { el.hidden = true; el.classList.remove('ready'); }
  pulled = 0; busy = false; cancelAnimationFrame(spinning); spinning = 0;
}
function spin() {
  let last = performance.now();
  const tick = (now) => { angle += ((now - last) / SPIN) * 360; last = now; if (!calm()) turn.style.transform = `rotate(${angle.toFixed(1)}deg)`; spinning = requestAnimationFrame(tick); };
  spinning = requestAnimationFrame(tick);
}
// Let go past the point, or a controller's Up at the top: the page goes back up, the button spins under the bar until the
// page has been drawn again (its requests all back, at most LONGEST), then shrinks away.
async function refresh(from) {
  busy = true; make();
  const t0 = performance.now(), top0 = from > 0 ? topAt(from) : restTop() - 20;
  spin();
  const up = tween(BACK, (e) => {
    pulled = from * (1 - e);
    lower(pulled);
    el.hidden = false; el.style.transform = `translateY(${(top0 + (restTop() - top0) * e).toFixed(1)}px)`;
    if (from <= 0) { el.style.opacity = e.toFixed(3); el.firstElementChild.style.transform = `scale(${(0.5 + 0.5 * e).toFixed(3)})`; }
  });
  if (from <= 0) el.classList.add('ready');
  setRefreshing(true);
  try { await run(); } catch {} finally { setRefreshing(false); }
  await Promise.race([freshSettled(), wait(LONGEST)]);
  await up;
  const left = LEAST - (performance.now() - t0); if (left > 0) await wait(left);
  await tween(AWAY, (e) => { el.style.opacity = (1 - e).toFixed(3); el.firstElementChild.style.transform = `scale(${(1 - 0.6 * e).toFixed(3)})`; });
  end();
}

/** A refresh without the pull (a controller's Up at the very top of a page). */
export function pullRefresh() { if (mayPull(null)) refresh(0); }

/** `redraw`: draws the page again (app.js route). */
export function initPull(redraw) {
  run = redraw;
  // (The finger's moves are listened to, not passively, only while it may be pulling: every other touch scrolls without
  // waiting on the page. A second finger ends a pull as letting go does.)
  const onMove = (e) => { if (drag && e.touches.length === 1 && moved(e.touches[0].clientX, e.touches[0].clientY)) e.preventDefault(); else if (!drag) stopMoves(); };
  const stopMoves = () => removeEventListener('touchmove', onMove, { passive: false });
  addEventListener('touchstart', (e) => {
    if (e.touches.length === 1) { begin(e.touches[0].clientX, e.touches[0].clientY, e.target); if (drag) addEventListener('touchmove', onMove, { passive: false }); return; }
    if (drag && drag.on) ended(); else drag = null;
    stopMoves();
  }, { passive: true });
  const touchEnd = () => { stopMoves(); ended(); };
  addEventListener('touchend', touchEnd); addEventListener('touchcancel', touchEnd);
  // A mouse (a desktop browser, testing): the same with the button held.
  addEventListener('pointerdown', (e) => { if (e.pointerType === 'mouse' && e.button === 0) begin(e.clientX, e.clientY, e.target); });
  addEventListener('pointermove', (e) => { if (e.pointerType !== 'mouse' || !drag) return; if (!e.buttons) { ended(); return; } if (moved(e.clientX, e.clientY)) e.preventDefault(); }); // (the button let go outside the window: ended as letting go)
  addEventListener('pointerup', (e) => { if (e.pointerType === 'mouse') ended(); });
  addEventListener('pointercancel', (e) => { if (e.pointerType === 'mouse') ended(); });
  addEventListener('click', (e) => { if (swallow) { e.preventDefault(); e.stopPropagation(); } }, true);
}
