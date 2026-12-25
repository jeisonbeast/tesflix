// The info (i) button: notices that only inform (the owner's choice from the info-button mockups, 2026-12-10). In place of
// the NEW pill.
//
// It is in the top bar only while it has something to say: it comes in by scale and fade in the free space left of the
// phone button (below about 1080 px wide that space is gone, and it sits on the end of the search field), so nothing else
// in the bar moves, and it leaves when there is nothing left. Its notices, newest first:
//   a screen following this one   "Kids’ tablet is following" (or "2 screens are following"), shown while it is so, and
//                                 opening Settings → Devices
//   what is new                   "New: Apple TV" (or "3 new things", "2 improvements"), opening the release's slides
//                                 (public/news.js newsNow)
// A notice not yet seen makes the (i) white with its cue (a ring leaving it now and then), and on a visit to Home its tip
// comes out (public/tip.js), as the gear's and the phone button's do: "New: Apple TV", or "3 new things" for several, which
// opens a short list. Opened or dismissed, they are seen: what is new by the person's newsSeen (as before), a screen
// following by the `following` tip's names (POST /api/tips/seen, lib/notices.js). The (i) then turns back to glass while a
// screen still follows (tapping it opens what it says again), and leaves once nothing does. The same for the owner and
// friends, each for their own; at phone widths it turns white only, with no words.
//
// Order (one tip per visit, app.js route()): the settings button's tip first (a sign-in, someone asking to join); while it
// speaks the (i) only turns white and its cue waits. Then the (i)'s tip, then the phone button's.
import { $, esc, goTo, routeNow } from './util.js';
import { api, session } from './core.js';
import { buttonTip, comeGo, comeGoing } from './tip.js';
import { markNewsSeen, newsNow, openNewsItems } from './news.js';
import { closeSheet, tipGivesWay, tipVisitAt } from './phones.js';
import { followersNow } from './playback.js';

const X_SVG = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"></path></svg>';
const CHEV = '<svg class="ii-chev" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"></path></svg>';
const SCREEN = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="12" rx="2.5"></rect><path d="M9 20h6"></path></svg>';
const MARK = '<svg width="26" height="26" viewBox="0 0 32 32" aria-hidden="true"><path d="M12.5 9.5l10 6.5-10 6.5z" fill="currentColor"></path></svg>';
const narrow = () => matchMedia('(max-width: 640px)').matches; // (no room in the bar for words: the white (i) only)
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const onHome = () => /^#?\/?$/.test(routeNow()) && !$('bar').hidden;

// ---- What it has to say ------------------------------------------------------------------------------------------------
// A screen following is named `<id>:0` for each one (the names the server keeps are `<id>:<when>`): a screen that stops
// and later follows again is new once all have stopped (the names are cleared then).
const nameOf = (r) => `${String(r.id).replace(/[^\w.-]/g, '_').slice(0, 80)}:0`;
function notices() {
  const out = [], rows = session.authed ? followersNow() : [];
  if (rows.length) {
    const title = rows.length === 1 ? `${rows[0].name || 'A screen'} joined` : `${rows.length} screens joined`;
    const names = rows.map(nameOf), seen = new Set((session.tipsSeen || {}).following || []);
    out.push({ id: 'follow', names, fresh: names.some(n => !seen.has(n)), n: 1, title, text: title, when: 'Now', tile: SCREEN, opens: true, open: () => goTo('#/settings/devices') });
  }
  const news = newsNow();
  if (news) out.push({ id: 'news', fresh: true, n: news.n, title: news.title, text: news.text, when: news.when, tile: MARK, opens: true, open: () => openNewsItems(news.items) });
  return out;
}
const unread = () => notices().filter(x => x.fresh);
const tipText = () => { const u = unread(), n = u.reduce((a, x) => a + x.n, 0); return u.length === 1 ? u[0].text : `${n} new things`; };

// Seen: what is new by newsSeen; a screen following by the `following` tip's names (kept per person on the server).
function markSeen(list) {
  for (const x of list) {
    if (x.id === 'news') markNewsSeen();
    if (x.id === 'follow') putFollowing(x.names);
  }
}
function putFollowing(names) {
  session.tipsSeen = { ...(session.tipsSeen || {}), following: names };
  api('/api/tips/seen', { body: { tip: 'following', names } }).then(r => { if (r && r.tipsSeen) session.tipsSeen = r.tipsSeen; }).catch(() => {});
}

// ---- Opening it ----------------------------------------------------------------------------------------------------------
// One notice opens its own thing; several open a short list, one row each (tile, title, when).
function openAll(list) {
  if (!list.length) return;
  if (list.length === 1) { list[0].open(); return; }
  const card = $('sheet-card');
  card.classList.add('compact', 'ii-list');
  const row = (x, i) => `<button class="ii-row${x.fresh ? '' : ' read'}" type="button" data-i="${i}"${x.opens ? '' : ' disabled'}><span class="kind kind-plain">${x.tile}</span><span class="grow"><b>${esc(x.title)}</b><small>${esc(x.when)}</small></span>${x.opens ? CHEV : ''}</button>`;
  card.innerHTML = `<div class="so-head"><h2>What’s new</h2><button class="glass-btn" type="button" data-i="x" aria-label="Close">${X_SVG}</button></div>${list.map(row).join('')}`;
  card.onclick = (e) => {
    const b = e.target.closest('[data-i]');
    if (!b) return;
    card.onclick = null;
    closeSheet();
    card.classList.remove('ii-list');
    if (b.dataset.i !== 'x') list[+b.dataset.i].open();
  };
  $('sheet').hidden = false;
}

// ---- The button --------------------------------------------------------------------------------------------------------
let tip = null;
const alive = () => !!tip && (tip.state === 'out' || tip.state === 'in');
// Its cue: a ring leaves it now and then (style.css .ii-on). To rest, the ring under way finishes first.
function rippleCue(button) {
  let t = 0;
  const off = () => { clearTimeout(t); t = 0; button.classList.remove('ii-on'); };
  const run = () => { clearTimeout(t); t = 0; button.classList.add('ii-on'); };
  const rest = () => {
    clearTimeout(t); t = 0;
    const a = button.getAnimations({ subtree: true }).find(x => x.animationName === 'ii-ripple');
    if (!a || reduced() || document.hidden || a.playState !== 'running') return off();
    const { delay, duration } = a.effect.getTiming(), lt = a.effect.getComputedTiming().localTime || 0, share = .26;
    if (lt < delay) return off();
    const into = (lt - delay) % duration;
    if (into >= share * duration) return off();
    t = setTimeout(off, share * duration - into + 20);
  };
  return { run, rest, end: rest };
}
function make() {
  if (tip) return;
  const btn = $('info-btn');
  tip = buttonTip(btn, { text: tipText, mark: 'info', cue: rippleCue(btn), onOpen: () => { const l = notices(); markSeen(l); openAll(l); }, onEnd: ended });
  tipGivesWay(tip);
  // While a notice is unread the (i)'s tap is its tip's; after, it opens what it says again.
  btn.addEventListener('click', () => { if (alive()) { tip.open(); return; } openAll(notices()); });
}
function ended(why) {
  if (why === 'dismiss') markSeen(unread());
  setTimeout(infoSync, 0); // (after onOpen)
}

// Where they float, the Join button (public/join.js) and then the (i): a gap's width left of the first button shown after
// them, level with it.
export function placeMarks() {
  const bar = $('bar'), gap = parseFloat(getComputedStyle(bar).columnGap) || 14;
  const next = ['search-open', 'remote-btn', 'fs-btn', 'settings-btn'].map(id => $(id)).find(el => el && el.offsetParent !== null && getComputedStyle(el).display !== 'none');
  if (!next) return;
  let x = next.offsetLeft;
  for (const btn of [$('join-btn'), $('info-btn')]) {
    if (btn.hidden) continue;
    x -= gap + btn.offsetWidth;
    const left = `${x}px`, top = `${next.offsetTop + (next.offsetHeight - btn.offsetHeight) / 2}px`;
    if (btn.style.left !== left) btn.style.left = left;
    if (btn.style.top !== top) btn.style.top = top;
  }
}
// The bar's other buttons move when one of them comes or goes (the profile button is away in Settings, the full-screen
// button after the hop): the (i) keeps its place beside them, whichever of them changed and whenever.
let placing = 0;
const placeSoon = () => { if (!placing) placing = requestAnimationFrame(() => { placing = 0; placeMarks(); }); };
if ($('bar')) new MutationObserver(placeSoon).observe($('bar'), { attributes: true, childList: true, subtree: true, attributeFilter: ['hidden', 'class', 'style'] });
// (and when the bar itself changes width with nothing in it changed: the page's scroll bar coming or going)
if ($('bar') && window.ResizeObserver) new ResizeObserver(placeSoon).observe($('bar'));
// The (i) comes and goes by scale and fade, and turns round where it is on a change of mind (tip.js comeGo).
let arrivedAt = -1e9;
const going = () => comeGoing($('info-btn')) === false;
function arrive() {
  const btn = $('info-btn');
  if (!btn.hidden && !going()) return;
  arrivedAt = performance.now();
  comeGo(btn, true);
  placeMarks();
}
const leave = () => comeGo($('info-btn'), false);

let said = null;
/** The session, the screens following, or the page changed: the (i) follows what there is to say. */
export function infoSync() {
  const btn = $('info-btn');
  if (!btn) return;
  const list = session.authed ? notices() : [], fresh = list.filter(x => x.fresh);
  // (all screens have stopped following: their names are cleared, so the next one to follow is news again)
  if (session.authed && !list.some(x => x.id === 'follow') && ((session.tipsSeen || {}).following || []).length) putFollowing([]);
  const now = JSON.stringify(list.map(x => [x.id, x.fresh, x.text]));
  const changed = now !== said, first = said === null, added = !first && fresh.some(x => !JSON.parse(said || '[]').some(y => y[0] === x.id && y[1]));
  said = now;
  btn.setAttribute('aria-label', fresh.length ? tipText() : list.length ? list[0].title : 'What’s new');
  if (!list.length) { if (alive()) tip.end('used'); leave(); return; }
  make();
  if (btn.hidden || going()) arrive(); else placeMarks();
  placeSoon(); // (the page's own changes to the bar come after this call)
  if (!fresh.length) { if (alive()) tip.end('seen'); return; }
  if (changed) { if (tip.state === 'ended') tip.again(); }
  // Something new while Home is up (a screen began following just now): its tip comes out now, as on a visit.
  if (added && onHome() && !document.querySelector('.bt-pill:not([hidden])')) { infoTipVisit(true); return; }
  if (tip.state === 'idle' && !onHome()) tip.show(false); // (the white (i), with its cue; on Home a visit brings its tip, from the bloom)
}
/** A visit to Home (app.js route()): its tip comes out if a notice is unread, with `out` (else only the white (i): the
 *  settings button is speaking). True if it came out (the phone button's tip then waits for a later visit). */
export function infoTipVisit(out) {
  infoSync();
  if (!tip || !unread().length) return false;
  if (tip.state === 'ended') tip.again();
  // (just come in: its white blooms once it is there, so its arrival and its bloom don't run together)
  const wait = Math.max(0, 430 - (performance.now() - arrivedAt));
  if (!out || narrow()) {
    const white = () => { if (tip && tip.state !== 'out' && unread().length) tip.show(false); };
    if (wait > 20) setTimeout(white, wait); else white();
    return false;
  }
  const go = () => { if (!onHome() || !tip || tip.state === 'out' || !unread().length) return; tipVisitAt(); tip.show(true); };
  if (wait > 20) { setTimeout(go, wait); return true; }
  go();
  return tip.state === 'out';
}
/** Home left for another page: the tip goes back into the (i) (which stays white). */
export function infoTipAway() { if (tip && tip.state === 'out') tip.retract(); }

addEventListener('resize', () => placeMarks());
document.addEventListener('tf-followers', () => infoSync());
