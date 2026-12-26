// Moving around without touching the screen: arrow keys and a game controller's
// D-pad or left stick move a focus ring between cards and buttons, Enter or A opens,
// Escape or B goes back. The controller's other buttons: LB and RB the tab at the foot of the page before and after, LT
// and RT the page's own tabs, the right stick scrolls (and slides a row) and leaves the ring where it is, X a card's menu
// and Y the search. Over a video: the right stick is the volume and moves through it, LB and RB the one before and after.
// Usage: initNav({ mode, back, player, page, pad }).
//   mode()    'page' (move between things), 'player' (keys drive the video) or 'off'
//             (a game is on screen: the controller and keys belong to it); 'menu': its menu is up, and has them
//   back()    go back a page
//   menuBack() the game menu's B
//   player    { toggle(), skip(seconds), close(), step(d), volume(points), scrub(part), scrubbed() }
//   page      { tab(d), sub(d), menu(card), search(), step(d), gaming() } (step: the song before or after, over the full
//             music player; gaming: a game is going on in the small window: it has the controller, and the page none of it)
//   pad       { may(mode), pressed(mode) } (whether the controller may move this now; pressed: it was used where it may not)
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), [tabindex]:not([tabindex="-1"])';

const visible = (el) => {
  if (el.closest('[hidden]')) return false;
  const r = el.getBoundingClientRect();
  if (r.width < 4 || r.height < 4) return false;
  const s = getComputedStyle(el);
  return s.visibility !== 'hidden' && s.display !== 'none' && s.pointerEvents !== 'none';
};

// What can take the focus right now: only the top layer (a sheet, a menu, the player's
// controls), otherwise the page with its top bar and dock.
function layer() {
  for (const sel of ['.pin-sheet', '#game.menu-open #game-menu', '.f-sheet', '#sheet:not([hidden])', '#p-menu:not([hidden])', '#np:not([hidden])', '#p-moresheet:not([hidden])', '#player:not([hidden])']) {
    const el = document.querySelector(sel);
    if (el) return el;
  }
  return document.body;
}
// A dock tab's raised shelf: while it is up, moving stays on it and the dock under it (the
// tiles of the page behind showed through and the ring jumped between them and the shelf).
const shelfUp = () => { const el = document.querySelector('#shelf.open:not([hidden])'); return el && layer() === document.body ? el : null; };
// (A line of chips' arrows are left out: moving along the chips brings each into view, so the ring never stops on an arrow between two of them.)
const candidates = () => (shelfUp() ? [...document.querySelectorAll('#shelf, #dock')].flatMap(el => [...el.querySelectorAll(FOCUSABLE)]) : [...layer().querySelectorAll(FOCUSABLE)]).filter(el => visible(el) && !el.matches('.rw-chips > .rw-btn'));

// The nearest thing in a direction: mostly how far along that direction, with a
// penalty for being off to the side, so a row moves along itself and a column down itself.
function next(from, dir, list) {
  const a = from.getBoundingClientRect();
  const ax = a.left + a.width / 2, ay = a.top + a.height / 2;
  let best = null, bestScore = Infinity;
  for (const el of list) {
    if (el === from) continue;
    const b = el.getBoundingClientRect();
    const bx = b.left + b.width / 2, by = b.top + b.height / 2;
    const dx = bx - ax, dy = by - ay;
    const along = dir === 'left' ? -dx : dir === 'right' ? dx : dir === 'up' ? -dy : dy;
    if (along < 8) continue;
    // Overlapping on the other axis counts as in line.
    const overlap = dir === 'left' || dir === 'right' ? Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) : Math.min(a.right, b.right) - Math.max(a.left, b.left);
    const side = overlap > 0 ? 0 : Math.abs(dir === 'left' || dir === 'right' ? dy : dx);
    const score = along + side * 3;
    if (score < bestScore) { bestScore = score; best = el; }
  }
  return best;
}

const PS = /054c|dualshock|dualsense|playstation/i; // (its buttons are called L1, R1, L2 and R2)
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
// The ring shows while keys or a controller are in use, and goes when a finger takes over.
const ringOn = () => document.body.classList.add('nav-on');
addEventListener('pointerdown', () => document.body.classList.remove('nav-on', 'pad-on'), true);
function focus(el) {
  if (!el) return false;
  ringOn();
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: 'center', inline: 'center', behavior: calm() ? 'auto' : 'smooth' });
  return true;
}

// What the right stick left behind: the ring is taken up again from what is on the screen, if its own place has gone off it.
let scrolled = false;
const onScreen = (el) => { const r = el.getBoundingClientRect(); return r.bottom > 80 && r.top < innerHeight - 80 && r.right > 0 && r.left < innerWidth; };
function move(dir) {
  const list = candidates();
  if (!list.length) return false;
  const at = document.activeElement, left = scrolled && at && !onScreen(at);
  scrolled = false;
  if (!at || at === document.body || !list.includes(at) || left) {
    // Nothing chosen yet: start with the first thing on the page itself, not the top bar.
    const inView = list.filter(left ? onScreen : (el) => { const r = el.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; });
    const main = inView.find(el => el.closest('#view, .sheet-card, #p-menu, .controls, .np-main')) || inView[0] || list[0];
    return focus(main);
  }
  // (Along a raised shelf, left and right stay on it: its end isn't a way down to the dock.)
  const up = shelfUp();
  if (up && up.contains(at) && (dir === 'left' || dir === 'right')) return focus(next(at, dir, list.filter(el => up.contains(el)))) || true;
  // (The Games page's shelf is walked the same way: left and right go from case to case.)
  const cases = at.closest('.g-devs');
  if (cases && (dir === 'left' || dir === 'right')) return focus(next(at, dir, list.filter(el => cases.contains(el)))) || true;
  return focus(next(at, dir, list));
}

// The right stick: the page (or the sheet or menu over it) up and down, and the row the ring is in, else the one nearest the
// middle of the screen, sideways. The further it is held, the faster. Not under a raised shelf, which scrolling puts away.
const scrolls = (el, way) => { for (let e = el; e && e !== document.body && e !== document.documentElement; e = e.parentElement) { const s = getComputedStyle(e); if (/(auto|scroll)/.test(way === 'x' ? s.overflowX : s.overflowY) && (way === 'x' ? e.scrollWidth > e.clientWidth + 4 : e.scrollHeight > e.clientHeight + 4)) return e; } return null; };
function glideBy(x, y, dt) {
  if (shelfUp()) return;
  const top = layer(), at = document.activeElement, fast = (v) => v * Math.abs(v) * dt;
  if (Math.abs(y) >= Math.abs(x)) {
    const box = top === document.body ? null : scrolls(top.contains(at) ? at : top.firstElementChild, 'y') || [top, ...top.querySelectorAll('*')].find(e => scrolls(e, 'y') === e);
    if (top === document.body) window.scrollBy({ top: fast(y) * 1.7, behavior: 'instant' }); else if (box) box.scrollBy({ top: fast(y) * 1.4, behavior: 'instant' });
  } else {
    const mid = innerHeight / 2, off = (e) => { const r = e.getBoundingClientRect(); return Math.abs(r.top + r.height / 2 - mid); };
    const row = (at && at !== document.body && onScreen(at) && scrolls(at, 'x')) || [...top.querySelectorAll('.row, .mz-row, .eps, .chips')].filter(e => visible(e) && scrolls(e, 'x') === e).sort((a, b) => off(a) - off(b))[0];
    if (row) row.scrollBy({ left: fast(x) * 1.9, behavior: 'instant' });
  }
  scrolled = true;
}

const typing = (el) => el && (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !['range', 'checkbox', 'radio', 'button'].includes(el.type)));

export function initNav({ mode, back, menuBack, player, page, pad }) {
  let from = null; // (the card whose menu X opened: the ring goes back to it)
  const act = (what) => {
    const m = mode();
    if (m === 'off') return false;
    if (m === 'menu' && what === 'back') return menuBack(), true;
    const at = document.activeElement;
    const onControl = at && at !== document.body && layer().contains(at);
    // More like this open over the video (its button still chosen): B puts it away first, as the keyboard's Escape does
    // (morelike.js), and the keys move about it rather than skipping the video under it.
    if (m === 'player' && !onControl && document.querySelector('#p-moresheet:not([hidden])')) {
      if (what === 'back') { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); return true; }
      return move(what);
    }
    if (m === 'player' && !onControl) {
      // Nothing chosen: the keys drive the video. Up or down brings the controls into reach.
      if (what === 'ok') return player.toggle(), true;
      if (what === 'left') return player.skip(-10), true;
      if (what === 'right') return player.skip(30), true;
      if (what === 'back') return player.close(), true;
      return move(what);
    }
    if (what === 'ok') {
      if (!onControl) return move('down');
      at.click();
      // A tab that raised its shelf: the ring goes up onto it.
      setTimeout(() => { const up = shelfUp(); if (up && !up.contains(document.activeElement)) focus(up.querySelector(FOCUSABLE)); }, 60);
      return true;
    }
    if (what === 'back') {
      // (A raised shelf is put down first, and the ring goes back to its tab.)
      const tab = shelfUp() && document.querySelector('#dock .shelf-open');
      if (tab) { tab.click(); focus(tab); return true; }
      if (at && at !== document.body) at.blur();
      const sheet = document.querySelector('.pin-sheet, .f-sheet, #sheet:not([hidden]), #p-menu:not([hidden]), #p-moresheet:not([hidden])');
      if (sheet) { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); if (from) setTimeout(() => { if (from && from.isConnected && layer() === document.body) focus(from); from = null; }, 80); return true; }
      if (m === 'player') return player.close(), true;
      back();
      return true;
    }
    const moved = move(what);
    // Up with nothing above, at the top of a page: the page is pulled to refresh (public/pullrefresh.js).
    if (!moved && what === 'up' && layer() === document.body && scrollY <= 0 && page.refresh) page.refresh();
    return moved;
  };

  // Keyboard
  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
    const at = document.activeElement;
    const dir = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' }[e.key];
    if (e.key === 'Tab') ringOn();
    if (document.querySelector('.pin-sheet')) return; // the PIN pad reads the keyboard itself
    if (at && at.getAttribute && at.getAttribute('role') === 'slider') return; // so does the brightness slider
    if (dir) {
      if (typing(at) && (dir === 'left' || dir === 'right')) return; // moving the caret
      if (at && at.type === 'range' && (dir === 'left' || dir === 'right')) return; // moving the slider
      if (act(dir)) e.preventDefault();
      return;
    }
    if (typing(at)) return;
    if (e.key === ' ' && mode() === 'player' && (!at || at === document.body)) { if (act('ok')) e.preventDefault(); return; }
    if (e.key === 'Escape' && mode() === 'menu') { act('back'); e.preventDefault(); return; }
    if (e.key === 'Backspace') { if (act('back')) e.preventDefault(); return; }
    if (e.key === 'Escape' && mode() === 'player' && !document.querySelector('.pin-sheet, #sheet:not([hidden]), #p-menu:not([hidden]), #p-moresheet:not([hidden])')) { if (act('back')) e.preventDefault(); }
  });

  // Controller: D-pad or left stick moves (repeating while held), A opens, B goes back.
  let held = '', heldAt = 0, repeatAt = 0, wasA = false, wasB = false, polling = false;
  let was = [], lastAt = 0, scrubbing = false, anyWas = true; // (anyWas: something on it was held a moment ago)
  // (A stick at rest isn't quite at nothing: up to STILL is nothing, and it starts from nothing there.)
  const STILL = 0.2, past = (v) => (Math.abs(v) < STILL ? 0 : Math.sign(v) * (Math.abs(v) - STILL) / (1 - STILL));
  // (The buttons and stick below go by the standard layout. A pad laid out some other way can have a trigger where the stick
  // is, at -1 when let go, and went through a film untouched: it has them only if it is as large and both were at rest first.)
  const laid = new Map();
  const isLaid = (p) => { const k = `${p.index} ${p.id}`, ax = p.axes || []; if (!laid.has(k)) laid.set(k, p.mapping === 'standard' || (p.buttons.length >= 16 && ax.length >= 4 && Math.abs(ax[2]) < 0.3 && Math.abs(ax[3]) < 0.3)); return laid.get(k); };
  // LB, RB, LT, RT, X and Y, each once a press.
  const extra = (i) => {
    const m = mode(), sheet = layer() !== document.body, np = !!document.querySelector('#np:not([hidden])');
    document.body.classList.add('pad-on'); // (their letters show by what they turn: style.css)
    if (m === 'menu') return;
    if (m === 'player') { if ((i === 4 || i === 5) && layer().id === 'player') player.step(i === 4 ? -1 : 1); return; }
    if ((i === 4 || i === 5) && np) return page.step(i === 4 ? -1 : 1);
    if (sheet) return; // (a sheet, a menu or the PIN pad is up: what is under it stays)
    ringOn();
    if (i === 4 || i === 5) return page.tab(i === 4 ? -1 : 1);
    if (shelfUp()) return;
    if (i === 6 || i === 7) return page.sub(i === 6 ? -1 : 1);
    if (i === 2) { const at = document.activeElement; if (at && at !== document.body) { page.menu(at); from = at; setTimeout(() => { const b = document.querySelector('#sheet:not([hidden]) .sheet-card button'); if (b) focus(b); }, 80); } return; }
    if (i === 3) page.search();
  };
  const rightStick = (x, y, dt) => {
    x = past(x); y = past(y);
    if (mode() !== 'player' || layer().id !== 'player') { if (scrubbing) { scrubbing = false; player.scrubbed(); } if (x || y) glideBy(x, y, dt); return; }
    if (scrubbing || Math.abs(x) > Math.abs(y)) { // (once moving through it, until let go)
      if (x) { scrubbing = true; player.scrub(x * Math.abs(x) * dt * 0.00012); } else { scrubbing = false; player.scrubbed(); }
    } else if (y) player.volume(-y * dt * 0.06);
  };
  const poll = () => {
    const pads = (navigator.getGamepads ? [...navigator.getGamepads()] : []).filter(Boolean);
    if (!pads.length) { polling = false; return; }
    requestAnimationFrame(poll);
    const at = performance.now(), dt = Math.min(50, at - lastAt); lastAt = at;
    if (mode() === 'off' || document.hidden) { held = ''; wasA = wasB = true; was = Array(8).fill(true); if (scrubbing) { scrubbing = false; player.scrubbed(); } return; } // (true: a button held as a game ends doesn't fire here)
    const p = pads[0], b = (i) => !!(p.buttons[i] && p.buttons[i].pressed), ax = p.axes || [];
    const dir = b(14) || ax[0] < -0.6 ? 'left' : b(15) || ax[0] > 0.6 ? 'right' : b(12) || ax[1] < -0.6 ? 'up' : b(13) || ax[1] > 0.6 ? 'down' : '';
    const now = performance.now(), any = !!dir || p.buttons.some(x => x && x.pressed), pressed = any && !anyWas;
    anyWas = any;
    // It isn't this page's: a game in the small window has it, or it isn't to be used here (a passenger's, playing another
    // game on the rear screen: a paired controller reaches every page that is open). What is held as that ends doesn't fire.
    if (page.gaming() || !pad.may(mode())) {
      held = dir; repeatAt = now + 380; wasA = wasB = true; was = Array(8).fill(true);
      if (scrubbing) { scrubbing = false; player.scrubbed(); }
      if (pressed && !page.gaming()) pad.pressed(mode());
      return;
    }
    if (dir) document.body.classList.add('pad-on');
    if (dir !== held) { held = dir; heldAt = now; repeatAt = now + 380; if (dir) act(dir); }
    else if (dir && now >= repeatAt) { repeatAt = now + 140; act(dir); }
    const a = b(0), bb = b(1);
    if (a && !wasA) act('ok');
    if (bb && !wasB) act('back');
    wasA = a; wasB = bb;
    document.body.classList.toggle('pad-ps', PS.test(p.id));
    if (!isLaid(p)) { was = Array(8).fill(true); return; }
    for (const i of [2, 3, 4, 5, 6, 7]) { const on = b(i) || ((p.buttons[i] || {}).value || 0) > 0.5; if (on && !was[i]) extra(i); was[i] = on; }
    rightStick(ax[2] || 0, ax[3] || 0, dt);
  };
  const startPolling = () => { if (!polling) { polling = true; requestAnimationFrame(poll); } };
  addEventListener('gamepadconnected', startPolling);
  if (navigator.getGamepads && [...navigator.getGamepads()].some(Boolean)) startPolling();
}
