// A double tap on the picture's left or right third skips back or forward 10 s, and each further quick tap there adds
// 10 more, as a tablet's video app does. The first tap does what it always did, at once (the view's own click: its
// controls shown or hidden). The second, quick and on the same side, puts that back and starts the count; the seek is
// made once, a moment after the last tap (each seek reloads the stream). The middle third is the view's own.
//
// Shared by the player (playback.js), a following screen (follow.js) and the watch-along page (watch.js). What may skip,
// and how, is each one's own (`h`):
//   pic()      the picture (a tap outside it is not counted)
//   can()      skipping may be done now (the skip buttons are there, nothing is open over the picture)
//   shown()    the controls are shown;  show(on) shows or hides them
//   go(d)      skip d seconds
//   at()       {t, d}: where it is and how long it is, for the time a count lands on (none: not said)
//   refuse(s)  the second tap, where this screen may not skip (s: -1 or 1): the view says why
export const DT_STEP = 10;  // seconds a tap
export const DT_WIN = 350;  // ms the second tap is looked for after the first
export const DT_SETTLE = 650; // ms after the last tap before the seek
const TAP_PX = 10, TAP_MS = 500; // a tap moves less and is let go sooner: more is a drag or a hold, the view's own
// Taps on these are theirs, never the picture's.
const OWN = 'button, input, a, select, textarea, [role="slider"], [role="dialog"], [data-f], .vbright, .menu, .p-menu, .f-menu, .sheet-card, .mv-pill, .mv-layer, .sc-strip';
const CHEV = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"></path></svg>`;
const side = (s) => `<div class="dt-side ${s}"><div class="dt-in"><div class="dt-chev">${CHEV(s === 'l' ? 'M15 6l-6 6 6 6' : 'M9 6l6 6-6 6').repeat(3)}</div><span class="dt-count"></span><small class="dt-to"></small></div></div>`;
const fmt = (s) => {
  s = Math.max(0, Math.floor(s || 0));
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`;
};
/** Is this element on screen (not hidden, nor inside something hidden, nor not drawn)? Its controls being faded out still counts. */
export const there = (el) => { if (!el || el.closest('[hidden]')) return false; const cs = getComputedStyle(el); return cs.display !== 'none' && cs.visibility !== 'hidden'; }; // (hidden by visibility too: a service's advertisement)
const say = (d) => `${d > 0 ? '+' : '−'}${Math.abs(d)} s`;
const replay = (el, cls) => { el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls); };

export function wireDoubleTap(root, h) {
  const layer = document.createElement('div');
  layer.className = 'dt-layer'; layer.setAttribute('aria-hidden', 'true');
  layer.innerHTML = side('l') + side('r');
  root.appendChild(layer);
  const sideEl = (s) => layer.querySelector(s < 0 ? '.dt-side.l' : '.dt-side.r');
  let down = null, last = null, run = null, eat = 0, offTimer = 0;
  // Which third of the picture: -1, 0 or 1; null outside it.
  const thirdAt = (x, y) => {
    const p = h.pic(), r = p && p.getBoundingClientRect();
    if (!r || !r.width || x < r.left || x > r.right || y < r.top || y > r.bottom) return null;
    const f = (x - r.left) / r.width;
    return f < 1 / 3 ? -1 : f > 2 / 3 ? 1 : 0;
  };
  // The layer over the picture, wherever the picture is drawn (on a phone held upright it is the top of the screen).
  const place = () => {
    const r = h.pic().getBoundingClientRect(), o = root.getBoundingClientRect();
    Object.assign(layer.style, { left: `${r.left - o.left}px`, top: `${r.top - o.top}px`, width: `${r.width}px`, height: `${r.height}px` });
  };
  root.addEventListener('pointerdown', (e) => {
    down = null;
    if (!e.isPrimary || e.button > 0 || e.target.closest(OWN)) return;
    down = { x: e.clientX, y: e.clientY, at: performance.now(), before: h.shown(), ok: h.can() }; // (as the first tap found it: a tap that closes a menu doesn't begin a skip)
  }, true);
  root.addEventListener('pointerup', (e) => {
    const d = down; down = null;
    if (!d || e.pointerId == null || Math.hypot(e.clientX - d.x, e.clientY - d.y) > TAP_PX || performance.now() - d.at > TAP_MS) { if (d) last = null; return; }
    const s = thirdAt(e.clientX, e.clientY), now = performance.now();
    if (s == null) { last = null; return; }
    if (run) {
      if (s === run.side) { eat = now; return add(e); }
      const before = run.before;
      finish();
      if (s && h.can()) { eat = now; return start(s, e, before); } // (the other side: a count of its own, at once)
      last = { at: now, side: s, before: h.shown(), ok: h.can() }; // (the middle: the count ends, and the tap is the view's)
      return;
    }
    if (last && s && s === last.side && now - last.at <= DT_WIN) {
      const before = last.before, lastOk = last.ok; last = null; eat = now;
      if (!lastOk || !h.can()) { h.show(before); if (h.refuse) h.refuse(s); return; }
      return start(s, e, before);
    }
    last = { at: now, side: s, before: d.before, ok: d.ok };
  }, true);
  // The click a counted tap makes is the count's: the view doesn't also show or hide its controls.
  root.addEventListener('click', (e) => { if (eat && performance.now() - eat < 400) { eat = 0; e.stopPropagation(); e.preventDefault(); } }, true);

  function start(s, e, before) {
    clearTimeout(offTimer);
    for (const x of [-1, 1]) if (x !== s) sideEl(x).classList.remove('on');
    h.show(false); // (the picture clear while counting)
    place();
    run = { side: s, total: 0, before, timer: 0 };
    add(e);
  }
  function add(e) {
    run.total += DT_STEP * run.side;
    const el = sideEl(run.side), count = el.querySelector('.dt-count'), to = el.querySelector('.dt-to'), at = h.at && h.at();
    count.textContent = say(run.total); replay(count, 'pop');
    replay(el.querySelector('.dt-chev'), 'go');
    to.textContent = at && at.d ? fmt(Math.max(0, Math.min(at.d, at.t + run.total))) : '';
    el.classList.add('on');
    ring(e);
    clearTimeout(run.timer); run.timer = setTimeout(finish, DT_SETTLE);
  }
  function finish() {
    const r = run; if (!r) return;
    run = null; clearTimeout(r.timer);
    if (r.total) h.go(r.total);
    const el = sideEl(r.side);
    offTimer = setTimeout(() => el.classList.remove('on'), 250);
    h.show(r.before);
  }
  // The tap itself: a ring that grows from the finger and fades.
  function ring(e) {
    const r = layer.getBoundingClientRect(), i = document.createElement('i');
    i.className = 'dt-ring'; i.style.left = `${e.clientX - r.left}px`; i.style.top = `${e.clientY - r.top}px`;
    layer.appendChild(i); setTimeout(() => i.remove(), 650);
  }
  // Something else took the picture over (a new title, the player closed): a count under way is dropped, not made.
  return { reset() { if (run) { clearTimeout(run.timer); sideEl(run.side).classList.remove('on'); run = null; } last = null; down = null; } };
}
