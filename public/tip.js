// A tip that comes out of a button in the top bar, says one thing, and goes back into it by itself after a few seconds,
// leaving the button white with a quiet cue on its icon until the tip is ended (its button used, or the tip dismissed).
// One module for any top-bar button; the look is in style.css under "A tip out of a top-bar button".
//
//   const tip = buttonTip(button, { text, action, cue, stayMs, once, onOpen, onEnd, mark });
//     text     what it says: a string, or a function asked each time it comes out
//     action   optional: a dark chip at the end of the words naming what a tap does ('Sign in'); the whole tip is one tap
//     cue      optional: the button's own icon cue, {run, rest, end} (below); the phone's morph by default
//     once     said once: going back in, it is ended ('seen'), and the button is plain again
//     mark     'info' for the (i): its ring and marks become the ✕ stroke for stroke (another icon turns into it)
//   tip.show(out)   out of the button (a visit); while something else is up, or with out === false, only the white button
//   tip.retract()   back into the button at once; the button stays white and its cue runs on
//   tip.open()      the tip's own words were pressed: ended, then onOpen()
//   tip.end(why)    ended for good ('open', 'dismiss' or 'used'): button back to normal, the cue eased to rest, onEnd(why)
//   tip.stop()      back to how it was before it was ever shown, and may be shown again (not ended)
//   tip.again()     an ended tip may be shown again (what it told of has changed: a new set of things to say)
//   tip.state       'idle' | 'out' | 'in' | 'ended'
//   buttonTip.hush(on)  something else asks for attention (a toast, a prompt, a sheet): a tip that is out goes back in,
//                       and every cue is held until it is gone
//
// The motion (the owner's choice from the info-button mockups, 2026-12-10): the button itself becomes the message, one
// white shape the whole time, never a pill beside a button.
//   bloom    white fades in at the icon's centre as it grows to fill the button (200 ms); the icon turns dark as the white
//            passes it (a dark copy rides in the white, held still against it)
//   grow     without a pause, at the speed the bloom reached, the circle grows leftward into the pill (380 ms), its right
//            end on the button's right edge. From 10 % to 130 % of the grow the icon becomes the ✕ in its place: the (i)'s
//            ring grows into the ✕'s disc while its stem and dot open into the cross, the whole mark turning a quarter;
//            another button's icon turns a quarter as it gives way to the ✕ inside the same turning mark. The words come
//            in from 60 % (never before the pill's edge has passed their first letter) and finish 120 ms after the shape stops
//   back     the words go first, the pill draws back into the circle, the ✕ closes back into the icon; the button stays
//            white while unread
//   gone     once read, the white contracts to the icon's centre, fading as it goes
// Transform and opacity only, but for the (i)'s mark: a 56 px SVG whose line ends and radius are set each frame from a clock
// animation on the same timeline (WebKit does not animate the CSS `d` and `r` properties). Turning is done on HTML wrappers
// about the slot's centre. A tip sent back while still coming out turns round in place, every part on one timeline.
// Reduced motion: a plain cross-fade between the button and the pill.
//
// A tip never moves or resizes anything in the bar: it lies over what is to its button's left, which dims and takes no taps
// while it is covered (the search field dims less and stays usable outside the tip).
//
// The cue belongs to the button: each brings its own, as {run(), rest(), end()}: run starts it (or carries it on), rest holds
// it still (something else is up, or another tip's cue runs), end eases it back to rest as the tip ends. Two here:
//   morphCue(button)  the phone button's phone/tablet morph (style.css, "bt- morph cue"): the button carries .bt-paused
//                     while the tip is not alive, and .bt-ending eases the icon back to rest when the tip ends.
//   turnCue(button)   a glyph that turns (the settings gear): one eased full turn, a rest, again (style.css, "bt- turn
//                     cue"). It is never stopped mid-turn: held or ended, the turn under way finishes and it rests there.
// Both are transform-only or contained, paused on a hidden page and off with reduced motion (their CSS). The (i)'s own cue,
// a ring leaving the button, is in public/info.js.

const root = document.documentElement, tips = [];
let hushed = false;
const H = 56; // (the tip's height: the bar's round buttons where they are 56 px)
const BLOOM = 200, GROW = 380, DRAIN = 300, FADE = 200; // (ms: the bloom, the grow, the white contracting, reduced motion's fade)
const ICON_FROM = .1, ICON_TO = 1.3, WORDS_FROM = .6, WORDS_AFTER = 120; // (icon -> ✕, and the words: shares of the grow; ms)
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const X_SVG = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"></path></svg>';

document.addEventListener('visibilitychange', () => { root.classList.toggle('bt-hidden', document.hidden); tips.forEach(t => t.pause('hidden', document.hidden)); });

// Only the newest live tip runs its cue; every cue is held while something else is up.
function arbitrate() {
  const live = tips.filter(t => t.state === 'out' || t.state === 'in').sort((x, y) => x.shownAt - y.shownAt);
  tips.forEach(t => { if (live.includes(t)) t.quiet(hushed || t !== live[live.length - 1]); });
}

// Waits for one event of the element itself (not one bubbling from inside it), or `ms` at most.
function once(el, type, fn, ms) {
  let t = 0;
  const h = (e) => { if (e.target !== el) return; el.removeEventListener(type, h); clearTimeout(t); fn(); };
  el.addEventListener(type, h);
  t = setTimeout(() => { el.removeEventListener(type, h); fn(); }, ms);
  return () => { el.removeEventListener(type, h); clearTimeout(t); };
}
const secs = (v) => { const n = parseFloat(v); return /ms\s*$/.test(v) ? n / 1000 : n || 0; };

// ---- Paths in time ----------------------------------------------------------------------------------------------------
const bez = (x1, y1, x2, y2) => (x) => {
  if (x <= 0) return 0; if (x >= 1) return 1;
  let lo = 0, hi = 1, t = x;
  for (let i = 0; i < 28; i++) { t = (lo + hi) / 2; const cx = 3 * x1 * t * (1 - t) ** 2 + 3 * x2 * t * t * (1 - t) + t ** 3; if (cx < x) lo = t; else hi = t; }
  return 3 * y1 * t * (1 - t) ** 2 + 3 * y2 * t * t * (1 - t) + t ** 3;
};
// The bloom gathers speed to the button's edge, where it moves at V1 px/ms; the grow starts at that speed and eases out.
const SEG1 = bez(.5, 0, .9, .6), RB = 8, V1 = ((28 - RB) / BLOOM) * ((1 - .6) / (1 - .9));
const carry = (dist) => { const s = Math.min(3, Math.max(.2, (V1 * GROW) / dist)), y1 = .2 * s; return { css: `cubic-bezier(.2,${y1.toFixed(3)},.25,1)`, f: bez(.2, y1, .25, 1) }; };
const SEGD = bez(.45, 0, .8, .5); // (contracting: faster toward the centre)
const N1 = 14;
const sc = (s) => `scale(${s.toFixed(4)})`;
// The in-button disc (2 px beyond the button's radius R, so it covers its edge) and its icon copy, scaled by the inverse
// at the same moments so the copy stays still. Radii are for a 56 px button and scale with it (44 px at phone widths).
const discFrames = (r, R, n) => {
  const d = [], g = [];
  for (let i = 0; i <= n; i++) { const s = r(i / n, R) / (R + 2); d.push({ offset: i / n, transform: sc(s) }); g.push({ offset: i / n, transform: sc(1 / s) }); }
  return { d, g };
};
// The white starts as a disc of radius RB that fades in as it grows, so its first frames are a soft glow (a disc much
// smaller than the icon showed only the dark copy of the icon's middle: a black speck).
const FILL_R = (u, R) => { const r0 = RB * R / 28; return u >= 1 ? R + 2 : r0 + (R - r0) * SEG1(u); };
const DRAIN_R = (u, R) => { const r0 = RB * R / 28; return r0 + (R + 2 - r0) * (1 - SEGD(u)); };
const EVEN = bez(.37, 0, .63, 1), EVEN_CSS = 'cubic-bezier(.37,0,.63,1)';
const BACK = 'cubic-bezier(.45,0,.55,1)', BACK_E = bez(.45, 0, .55, 1);

// A running cue on a copy keeps time with the original's (the same CSS animation, at the same moment).
function syncCues(src, copy) {
  if (!src || !copy) return;
  const a = [src, ...src.querySelectorAll('*')], b = [copy, ...copy.querySelectorAll('*')];
  a.forEach((el, i) => {
    const c = b[i]; if (!c) return;
    const theirs = c.getAnimations();
    for (const x of el.getAnimations()) {
      const y = theirs.find(z => z.animationName && z.animationName === x.animationName);
      if (!y || x.currentTime == null) continue;
      y.playbackRate = x.playbackRate; y.currentTime = x.currentTime;
      if (x.playState === 'paused') y.pause();
    }
  });
}
const iconOf = (button) => button.querySelector('.bt-ico') || button.querySelector(':scope > svg');

// ---- The white in the button: pour(true) blooms it white, pour(false) contracts it away; one under way turns round ------
const pourers = new WeakMap();
function pourer(button) {
  if (pourers.has(button)) return pourers.get(button);
  let liq = null, waiters = [];
  const flush = () => { const w = waiters; waiters = []; w.forEach(f => f()); };
  // (while the white is poured the button has no colour transition of its own, so the white it is left with is there at
  // once, under the last frame of the bloom; given back a frame later, for its other changes, the settings page's white)
  const done = () => { if (!liq) return; const { L, on } = liq; liq = null; button.classList.toggle('bt-white', on); L.remove(); requestAnimationFrame(() => requestAnimationFrame(() => { if (!liq) button.classList.remove('bt-pouring'); })); flush(); };
  const build = () => {
    button.classList.add('bt-pouring');
    const L = document.createElement('span'); L.className = 'bt-liq'; L.setAttribute('aria-hidden', 'true');
    const g = document.createElement('span'); g.className = 'bt-g';
    const src = iconOf(button);
    if (src) g.appendChild(src.cloneNode(true));
    let disc = null;
    if (reduced()) { L.classList.add('bt-solid'); L.appendChild(g); }
    else { disc = document.createElement('span'); disc.className = 'bt-disc'; disc.appendChild(g); L.appendChild(disc); }
    button.appendChild(L);
    syncCues(src, g.firstElementChild);
    return { L, g, disc };
  };
  const animate = ({ L, g, disc }, fill) => {
    if (reduced()) return [L.animate(fill ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 1 }, { opacity: 0 }], { duration: FADE, fill: 'both' })];
    const o = { duration: fill ? BLOOM : DRAIN, fill: 'both' };
    const R = (button.offsetWidth || H) / 2, k = discFrames(fill ? FILL_R : DRAIN_R, R, N1);
    return [disc.animate(k.d, o), g.animate(k.g, o),
      // (the white fades in over the first half as it grows, and out over the last half as it contracts)
      disc.animate(fill ? [{ opacity: 0, easing: 'cubic-bezier(.3,0,.4,1)' }, { opacity: 1, offset: .5 }, { opacity: 1 }] : [{ opacity: 1 }, { opacity: 1, offset: .5, easing: 'cubic-bezier(.6,0,.7,1)' }, { opacity: 0 }], o)];
  };
  const api = {
    // How long until the button is white: 0 if it is.
    left: () => {
      if (!liq) return button.classList.contains('bt-white') ? 0 : BLOOM;
      if (!liq.on) return BLOOM;
      const a = liq.anims[0], end = a.effect.getComputedTiming().endTime, t = a.currentTime || 0;
      return Math.max(0, a.playbackRate < 0 ? t : end - t);
    },
    pour: (on) => new Promise((res) => {
      waiters.push(res);
      if (liq) { if (liq.on !== on) { liq.on = on; liq.anims.forEach(a => a.reverse()); } return; }
      if (button.classList.contains('bt-white') === on) return flush();
      const parts = build();
      const anims = animate(parts, on);
      liq = { L: parts.L, on, anims };
      if (!on) button.classList.remove('bt-white'); // (the full disc covers it from this frame; it contracts to glass)
      anims[0].onfinish = done;
    }),
  };
  pourers.set(button, api);
  return api;
}

// ---- A small mark that comes and goes in the bar (the (i), the phone button's count): scale and fade (the fade alone with
// reduced motion), one animation played forward to come and backward to go, so a change of mind half-way turns round
// where it is. Hidden at the end of going.
const comers = new WeakMap();
export function comeGo(el, on, ms = 420) {
  const m = comers.get(el);
  if (m) { if (m.on !== on) { m.on = on; m.a.reverse(); } return; }
  if (on === !el.hidden) return;
  el.hidden = false;
  const k = reduced() ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: 'scale(.4)' }, { opacity: 1, transform: 'none' }];
  const a = el.animate(k, { duration: reduced() ? FADE : ms, easing: reduced() ? 'ease' : 'cubic-bezier(.3,.7,.2,1)', fill: 'both', direction: on ? 'normal' : 'reverse' });
  const me = { a, on };
  comers.set(el, me);
  a.onfinish = () => { if (comers.get(el) !== me) return; comers.delete(el); if (!me.on) el.hidden = true; a.cancel(); };
}
/** true while coming, false while going, undefined at rest. */
export const comeGoing = (el) => comers.get(el)?.on;

// ---- The phone button's morph (its CSS: .bt-paused holds it at rest; .bt-ending eases it back to rest)
export function morphCue(button) {
  let cueStop = null;
  const cueClear = () => { if (cueStop) cueStop(); cueStop = null; };
  const run = () => { cueClear(); button.classList.remove('bt-paused', 'bt-ending'); };
  const rest = () => { cueClear(); button.classList.remove('bt-ending'); button.classList.add('bt-paused'); };
  // Ended: eased back to rest while the phone is showing (now, if it is; else when the loop next comes round to it).
  const end = () => {
    cueClear();
    const el = button.querySelector('.bt-ico > *');
    if (!el || button.classList.contains('bt-paused') || reduced() || document.hidden) return rest();
    const anims = el.getAnimations().filter(a => a.effect && a.effect.target === el);
    const loop = anims.find(a => a.effect.getTiming().iterations === Infinity), grow = anims.find(a => a !== loop);
    if (!loop) return rest();
    const ease = () => { cueClear(); button.classList.add('bt-ending'); cueStop = once(el, 'animationend', rest, 1500); };
    const lt = loop.effect.getComputedTiming();
    if (lt.localTime < loop.effect.getTiming().delay) {   // (not looping yet: still at rest, or growing to its size)
      const gt = grow && grow.effect.getComputedTiming();
      if (!gt || gt.localTime < grow.effect.getTiming().delay) return rest();
      cueStop = once(el, 'animationend', ease, 1500);
      return;
    }
    // The phone shows from the end of the morph back (2 × morph + time on the tablet) to the end of the loop.
    const cs = getComputedStyle(el), m = secs(cs.getPropertyValue('--bt-morph')), ht = secs(cs.getPropertyValue('--bt-hold-tablet')), hp = secs(cs.getPropertyValue('--bt-hold-phone'));
    const phoneFrom = m + ht + hp > 0 ? (2 * m + ht) / (2 * m + ht + hp) : 1;
    if (lt.progress >= phoneFrom - .001) return ease();
    cueStop = once(el, 'animationiteration', ease, 10000);
  };
  return { run, rest, end };
}

// ---- A glyph that turns (the gear). .bt-turning on the button runs it (style.css, "bt- turn cue"): a wait, then one eased
// full turn and a rest, again and again. To stop, the turn under way (if any) finishes first: a full turn ends where it
// began, so taking the class off between turns shows nothing. One per button, whichever of its tips is alive.
const turns = new WeakMap();
export function turnCue(button) {
  if (turns.has(button)) return turns.get(button);
  let t = 0;
  const off = () => { clearTimeout(t); t = 0; button.classList.remove('bt-turning'); };
  const run = () => { clearTimeout(t); t = 0; button.classList.add('bt-turning'); };
  const rest = () => {
    clearTimeout(t); t = 0;
    const el = button.querySelector('svg');
    const a = el && el.getAnimations().find(x => x.animationName === 'bt-turn');
    if (!a || reduced() || document.hidden || a.playState !== 'running') return off();
    const { delay } = a.effect.getTiming(), lt = a.effect.getComputedTiming().localTime || 0, dur = a.effect.getTiming().duration;
    const turn = parseFloat(getComputedStyle(button).getPropertyValue('--bt-turn-share')) || .26; // (the turn's share of a loop)
    if (lt < delay) return off();
    const into = (lt - delay) % dur;
    if (into >= turn * dur) return off();       // (resting between turns)
    t = setTimeout(off, turn * dur - into + 20); // (mid-turn: it finishes, then rests)
  };
  const c = { run, rest, end: rest };
  turns.set(button, c);
  return c;
}

export function buttonTip(button, o) {
  const opt = { text: '', action: '', stayMs: 10000, mark: '', onOpen() {}, onEnd() {}, ...o };
  const cue = opt.cue || morphCue(button);
  const bar = button.parentElement;
  const liquid = pourer(button);
  const pill = document.createElement('div');
  pill.className = 'bt-pill';
  pill.hidden = true;
  pill.innerHTML = `<span class="bt-shade" aria-hidden="true"></span><i class="bt-b" aria-hidden="true"></i><i class="bt-r" aria-hidden="true"></i><i class="bt-l" aria-hidden="true"></i>`
    + `<span class="bt-mw" aria-hidden="true"><svg class="bt-mx" width="56" height="56" viewBox="0 0 56 56"><circle cx="28" cy="28" r="9"></circle><line class="bt-xa" x1="28" y1="27" x2="28" y2="33"></line><line class="bt-xb" x1="28" y1="23.5" x2="28" y2="24"></line></svg></span><i class="bt-clock" aria-hidden="true"></i>`
    + `<span class="bt-sw" aria-hidden="true"><i class="bt-td"></i><span class="bt-pg"></span><span class="bt-tx">${X_SVG}</span></span>`
    + `<span class="bt-win"><span class="bt-row"><button type="button" class="bt-open"><b class="bt-t"></b><span class="bt-act" hidden></span></button><button type="button" class="bt-x" aria-label="Dismiss">${X_SVG}</button></span></span>`;
  button.before(pill);
  const q = (s) => pill.querySelector(s), shade = q('.bt-shade'), tEl = q('.bt-t'), aEl = q('.bt-act'), lcap = q('.bt-l'), body = q('.bt-b'), rcap = q('.bt-r'), win = q('.bt-win'), row = q('.bt-row');
  const mw = q('.bt-mw'), mxC = q('.bt-mx circle'), mxA = q('.bt-xa'), mxB = q('.bt-xb'), clock = q('.bt-clock');
  const sw = q('.bt-sw'), pg = q('.bt-pg'), td = q('.bt-td'), tx = q('.bt-tx'), openEl = q('.bt-open');
  const glyph = iconOf(button), isInfo = opt.mark === 'info';
  // The pill lies over the button, whole: its right end is a circle on the button's, carrying a copy of the button's icon
  // that keeps time with it (the button's cue classes mirrored, its running cue copied). Where the pill appears or goes,
  // the button beneath looks the same, so nothing changes in that frame.
  const CUE_CLASSES = /^(bt-turn|bt-turning|bt-paused|bt-ending)$/;
  const mirror = () => { pg.className = 'bt-pg ' + [...button.classList].filter(c => CUE_CLASSES.test(c)).join(' '); };
  new MutationObserver(() => { if (!pill.hidden) mirror(); }).observe(button, { attributes: true, attributeFilter: ['class'] });
  const copyGlyph = () => { mirror(); pg.innerHTML = ''; if (glyph) { const c = glyph.cloneNode(true); pg.appendChild(c); syncCues(glyph, c); } };
  const api = { state: 'idle', shownAt: 0 };

  // ---- Where it lies: the pill's right end is the button's slot; the words and the ✕ are laid out so the ✕ sits exactly
  // where the icon was. What it covers dims as it is covered: buttons to 30 % and taking no taps, the search field to 45 %
  // and usable where the tip doesn't lie over it.
  let under = [], wp = 0;
  const place = () => {
    pill.style.width = '';
    wp = pill.offsetWidth;                                     // (the words and the ✕)
    const left = button.offsetLeft + H - wp;                   // (layout places, so the button's swell doesn't count)
    pill.style.width = `${wp}px`;
    pill.style.left = `${left}px`;
    pill.style.top = `${button.offsetTop + (button.offsetHeight - H) / 2}px`;
    copyGlyph();
    const br = bar.getBoundingClientRect(), l = br.left + left;
    under = [...bar.children].filter(el => el !== button && el !== pill && !el.classList.contains('bt-pill') && !el.hidden && getComputedStyle(el).display !== 'none').filter(el => {
      const r = (el.matches('form') ? (el.querySelector('input') || el).parentElement : el).getBoundingClientRect(); // (a form: the visible field round its input)
      return r.width > 0 && r.right > l - 6 && r.left < l + wp - H + 6;
    });
    under.forEach(el => el.classList.add(el.matches('form') ? 'bt-under-field' : 'bt-under'));
    button.classList.add('bt-lift');
  };
  const uncover = () => { under.forEach(el => el.classList.remove('bt-under', 'bt-under-field')); under = []; button.classList.remove('bt-lift'); };
  // While it is shown it keeps to its button when the bar changes under it (the page's scroll bar coming or going, a resize,
  // a button coming or going): only its place is written, and only when it changed. Its parts move inside it, so a grow or
  // a way back under way carries on where the pill now is. Watched only while shown (stayBy).
  const keep = () => {
    if (pill.hidden || !wp || button.offsetParent === null) return;
    const l = `${button.offsetLeft + H - wp}px`, t = `${button.offsetTop + (button.offsetHeight - H) / 2}px`;
    if (pill.style.left !== l) pill.style.left = l;
    if (pill.style.top !== t) pill.style.top = t;
  };
  let keepers = null;
  const stayBy = (on) => {
    if (!on) { if (keepers) keepers.forEach(k => k.disconnect()); keepers = null; return; }
    if (keepers) return;
    keepers = [new MutationObserver(keep)];
    keepers[0].observe(bar, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'class'] });
    keepers[0].observe(button, { attributes: true, attributeFilter: ['style'] }); // (a button placed by hand, as the (i), moves by its style)
    if (window.ResizeObserver) { keepers.push(new ResizeObserver(keep)); keepers[1].observe(bar); }
  };

  // ---- Icon -> ✕ at the slot, from t0 to t1; back: the same played in reverse. Outside reduced motion this drawing IS the
  // close button's look, during the motion and at rest ([data-xs]); the real ✕ keeps only its tap (.bt-ownx).
  //   (i):    one drawing: its ring grows into the ✕'s disc (radius 9 -> 22, its stroke fading as the fill rises to the
  //           ✕'s 10 % black); its stem and dot move to the centre, the dot stretching to the stem's length by the time
  //           they cross, then open together into the ✕'s diagonals (centre, angles, length and width exactly the ✕'s),
  //           while the whole mark turns a quarter (the ✕ looks the same turned a quarter).
  //   others: one turning mark: the icon copy and the ✕ in one wrapper that turns a quarter about the slot's centre; the
  //           icon gives way to the ✕ inside it, and the disc grows from the icon's size.
  const XL = Math.hypot(9, 9); // (the ✕'s strokes: 23.5 to 32.5 each way, as its 18 px svg draws them)
  const setLine = (el, cx, cy, len, deg, w) => { const a = deg * Math.PI / 180, dx = Math.cos(a) * len / 2, dy = Math.sin(a) * len / 2; el.setAttribute('x1', (cx - dx).toFixed(2)); el.setAttribute('y1', (cy - dy).toFixed(2)); el.setAttribute('x2', (cx + dx).toFixed(2)); el.setAttribute('y2', (cy + dy).toFixed(2)); el.setAttribute('stroke-width', w.toFixed(3)); };
  const drawMark = (p) => {
    const k = EVEN(Math.min(1, Math.max(0, p))), w = 2 - .05 * k;
    const kc = Math.min(1, k / .45), c = 1 - (1 - kc) * (1 - kc);
    const la = 6 + (XL - 6) * k, lb = .5 + (la - .5) * c;
    setLine(mxA, 28, 30 - 2 * c, la, 90 - 45 * k, w);            // (the i's stem)
    setLine(mxB, 28, 23.75 + 4.25 * c, lb, 90 + 45 * k, w);      // (the i's dot)
    mxC.setAttribute('r', (9 + 13 * k).toFixed(2));
    mxC.setAttribute('stroke-opacity', Math.max(0, 1 - k / .65).toFixed(3));
    mxC.setAttribute('fill-opacity', (.1 * k).toFixed(4));
  };
  let clockA = null, clockRaf = 0;
  const follow = () => {
    clockRaf = 0;
    if (!clockA) return;
    const t = clockA.effect && clockA.effect.getComputedTiming();
    if (clockA.playState === 'idle' || !t || t.progress == null) { clockA = null; return; }
    drawMark(t.progress);
    clockRaf = requestAnimationFrame(follow); // (while it runs or is held; a finished one stays drawn)
  };
  const stage = () => (isInfo ? mw : sw);
  let running = [], foldDone = null;
  const iconToX = (run, t0, t1, back) => {
    const o = { duration: t1 - t0, delay: t0, direction: back ? 'reverse' : 'normal' };
    if (isInfo) {
      run(mw, [{ transform: 'none' }, { transform: 'rotate(90deg)' }], { ...o, easing: EVEN_CSS });
      run(clock, [{ opacity: 0 }, { opacity: 0 }], { ...o, easing: 'linear' });
      clockA = running[running.length - 1];
      drawMark(back ? 1 : 0);
      if (!clockRaf) clockRaf = requestAnimationFrame(follow);
    } else {
      run(sw, [{ transform: 'none' }, { transform: 'rotate(90deg)' }], { ...o, easing: EVEN_CSS });
      run(pg, [{ opacity: 1, transform: 'none' }, { opacity: 1, transform: 'scale(.92)', offset: .3 }, { opacity: 0, transform: 'scale(.8)', offset: .62 }, { opacity: 0, transform: 'scale(.8)' }], { ...o, easing: EVEN_CSS });
      run(tx, [{ opacity: 0, transform: 'scale(.8)' }, { opacity: 0, transform: 'scale(.8)', offset: .3 }, { opacity: 1, transform: 'scale(.92)', offset: .62 }, { opacity: 1, transform: 'none' }], { ...o, easing: EVEN_CSS });
      run(td, [{ opacity: 0, transform: `scale(${(24 / 44).toFixed(3)})` }, { opacity: 1, transform: 'scale(.85)', offset: .6 }, { opacity: 1, transform: 'none' }], { ...o, easing: EVEN_CSS });
    }
  };

  // ---- Out and back. Out: the circle grows into the pill, the icon becomes the ✕, the words come in. Back: the words go,
  // the pill draws into the circle, the ✕ closes into the icon. Every part on one timeline from the moment it starts.
  // When (share of the grow) the pill's left edge has passed the words' first letter (18 px in), for an easing f over d.
  const clearAt = (f, d) => { const need = 1 - 18 / d; let t = 0; while (t < 1 && f(t) < need) t += .005; return Math.min(1, t); };
  const settle = () => { running.forEach(x => x.cancel()); running = []; };
  const whenDone = () => { const mine = running.slice(); Promise.all(mine.map(a => a.finished)).then(() => { if (mine.every(a => running.includes(a))) { const f = foldDone; settle(); f(); } }, () => {}); };
  const fold = (dir, done, wait = 0) => {
    foldDone = done;
    const out = dir === 'out';
    const run = (el, frames, o2) => { if (el) running.push(el.animate(frames, { fill: 'both', ...o2 })); };
    if (!out) syncCues(glyph, pg.firstElementChild); // (in step with the button's icon again, before it shows)
    const d = wp - H;
    if (reduced()) {
      run(pill, out ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 1 }, { opacity: 0 }], { duration: FADE });
    } else if (out) {
      const c = carry(d), o2 = { duration: GROW, delay: wait };
      const kf = (fn) => [{ offset: 0, transform: fn(0), easing: c.css }, { offset: 1, transform: fn(1) }];
      run(lcap, kf(p => `translateX(${(d * (1 - p)).toFixed(2)}px)`), o2);
      run(body, kf(p => `scaleX(${p})`), o2);
      run(win, kf(p => `translateX(${(d * (1 - p)).toFixed(2)}px)`), o2);
      run(row, kf(p => `translateX(${(-d * (1 - p)).toFixed(2)}px)`), o2);
      // (unseen until the button is full: they lie over the glass button, whose blur would spread any white beneath it)
      [lcap, body, rcap, stage()].forEach(el => run(el, [{ opacity: 0 }, { opacity: 1 }], { duration: 1, delay: wait }));
      iconToX(run, wait + ICON_FROM * GROW, wait + ICON_TO * GROW, false);
      const ws = Math.max(WORDS_FROM, clearAt(c.f, d));
      run(openEl, [{ opacity: 0 }, { opacity: 1 }], { duration: Math.max(1, (1 - ws) * GROW + WORDS_AFTER), delay: wait + ws * GROW, easing: 'cubic-bezier(.3,0,.2,1)' });
      run(shade, [{ opacity: 0 }, { opacity: 1 }], { duration: GROW * .15 + 160, delay: wait + GROW * Math.max(.85, ws), easing: 'ease-out' });
      under.forEach(el => { const dim = el.matches('form') ? .45 : .3; run(el, [{ opacity: 1 }, { opacity: dim }], { ...o2, easing: 'cubic-bezier(.4,0,.2,1)' }); });
    } else {
      const o3 = { duration: GROW };
      const kf = (fn) => [{ offset: 0, transform: fn(1) }, { offset: .1, transform: fn(1), easing: BACK }, { offset: 1, transform: fn(0) }];
      run(lcap, kf(p => `translateX(${(d * (1 - p)).toFixed(2)}px)`), o3);
      run(body, kf(p => `scaleX(${p})`), o3);
      run(win, kf(p => `translateX(${(d * (1 - p)).toFixed(2)}px)`), o3);
      run(row, kf(p => `translateX(${(-d * (1 - p)).toFixed(2)}px)`), o3);
      let u = 0; while (u < 1 && BACK_E(u) < 18 / d) u += .005;   // (when the edge would reach the first letter)
      const wordsGone = Math.max(40, Math.min(WORDS_AFTER, (.1 + .9 * u) * GROW));
      run(openEl, [{ opacity: 1 }, { opacity: 0 }], { duration: wordsGone, easing: 'cubic-bezier(.4,0,1,1)' });
      run(shade, [{ opacity: 1 }, { opacity: 0 }], { duration: Math.min(90, wordsGone) });
      delete pill.dataset.xs;
      run(stage(), [{ opacity: 1 }, { opacity: 1 }], o3);
      iconToX(run, Math.max(0, (1 - ICON_TO) * GROW), (1 - ICON_FROM) * GROW, true);
      under.forEach(el => { const dim = el.matches('form') ? .45 : .3; run(el, [{ opacity: dim }, { opacity: 1 }], { ...o3, easing: BACK }); });
    }
    whenDone();
  };
  // Sent back in while still coming out: every part turns round at the same moment of the one timeline (the parts already
  // done are set to that moment too, beyond their end, so they hold until the reverse reaches them).
  const goIn = (done) => {
    if (running.length && pill.classList.contains('bt-moving')) {
      foldDone = done;
      const now = Math.max(0, ...running.filter(a => a.playState !== 'finished').map(a => a.currentTime || 0));
      running.forEach(a => { a.playbackRate = -Math.abs(a.playbackRate || 1); a.currentTime = now; });
      whenDone();
    } else { settle(); fold('in', done); }
    pill.classList.remove('bt-moving'); pill.classList.add('bt-back');
  };
  const hidePill = () => { pill.hidden = true; stayBy(false); pill.classList.remove('bt-back', 'bt-moving', 'bt-ownx'); delete pill.dataset.xs; uncover(); };

  // ---- The cue on the button's icon: running while this tip is alive and nothing else is up
  let cueOn = false;
  const cueRun = () => { cueOn = true; cue.run(); };
  const cueRest = () => { cueOn = false; cue.rest(); };
  const cueEnd = () => { const was = cueOn; cueOn = false; if (was) cue.end(); else cue.rest(); };

  // ---- The time out: held while the tip is touched, hovered or focused, and while the page is hidden
  let stayT = 0, left = 0, at = 0;
  const holds = new Set();
  const runStay = () => { clearTimeout(stayT); if (api.state !== 'out' || holds.size) return; at = performance.now(); stayT = setTimeout(() => api.retract(), left); };
  api.pause = (why, on) => {
    const was = holds.size > 0;
    if (on) holds.add(why); else holds.delete(why);
    if (api.state !== 'out' || was === holds.size > 0) return;
    if (holds.size) { clearTimeout(stayT); left = Math.max(1200, left - (performance.now() - at)); } else runStay();
  };
  pill.addEventListener('pointerenter', () => api.pause('hover', true)); pill.addEventListener('pointerleave', () => api.pause('hover', false));
  pill.addEventListener('focusin', () => api.pause('focus', true)); pill.addEventListener('focusout', () => api.pause('focus', false));
  q('.bt-open').onclick = () => api.open();
  q('.bt-x').onclick = () => api.end('dismiss');

  const setState = (s) => { api.state = s; arbitrate(); };
  api.quiet = (on) => { if (on && cueOn) cueRest(); else if (!on && !cueOn) cueRun(); };

  api.show = (out = true) => {
    if (api.state === 'ended' || api.state === 'out') return;
    api.shownAt = performance.now();
    if (hushed || !out) { if (api.state !== 'in') { liquid.pour(true); setState('in'); } return; } // (something else is up: only the white button)
    tips.forEach(x => { if (x !== api && x.state === 'out') x.retract(); }); // (one tip out at a time)
    settle(); clearTimeout(stayT); uncover();
    tEl.textContent = typeof opt.text === 'function' ? opt.text() : opt.text;
    aEl.textContent = opt.action || ''; aEl.hidden = !opt.action;
    pill.hidden = false; stayBy(true); pill.classList.remove('bt-back'); pill.classList.add('bt-moving');
    left = opt.stayMs; holds.delete('hover'); holds.delete('focus');
    place();
    const wait = reduced() ? 0 : liquid.left();               // (the grow starts the moment the button is full)
    liquid.pour(true);
    setState('out');
    pill.classList.toggle('bt-ownx', !reduced());
    fold('out', () => { pill.classList.remove('bt-moving'); if (api.state === 'out' && !reduced()) pill.dataset.xs = isInfo ? 'm' : 'f'; }, wait);
    runStay();
  };
  api.retract = () => {
    if (api.state === 'in' || api.state === 'ended') return;
    if (opt.once && api.state === 'out') return api.end('seen');
    clearTimeout(stayT);
    if (api.state !== 'out') { settle(); hidePill(); liquid.pour(true); setState('in'); return; }
    setState('in');
    goIn(hidePill);
  };
  const finish = (to) => {
    const was = api.state;
    clearTimeout(stayT);
    setState(to);
    const after = () => { hidePill(); liquid.pour(false); };
    if (was === 'out') goIn(after);
    else if (running.length && pill.classList.contains('bt-back')) foldDone = after; // (already going in: it finishes, then the white contracts)
    else { settle(); after(); }
    if (was === 'out' || was === 'in') cueEnd(); else cueRest();
  };
  api.end = (why) => { if (api.state === 'ended') return; finish('ended'); opt.onEnd(why || 'used'); };
  api.open = () => { if (api.state === 'ended') return; api.end('open'); opt.onOpen(); };
  api.stop = () => { if (api.state === 'idle' || api.state === 'ended') return; finish('idle'); };
  api.again = () => { if (api.state === 'ended') { api.state = 'idle'; arbitrate(); } };
  tips.push(api);
  return api;
}
buttonTip.hush = (on) => {
  if (hushed === on) return;
  hushed = on;
  if (on) tips.forEach(t => { if (t.state === 'out') t.retract(); });
  arbitrate();
};
