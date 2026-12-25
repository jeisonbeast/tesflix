// The top bar's Join button: another main screen of this person's is on, and this one can join it (public/follow.js).
//
// It is in the bar only while such a screen is on, beside the phone button (info.js placeMarks), and comes and goes as the
// (i) does. When something starts playing there it opens out to say "Join Windows 4" (public/tip.js), once, and closes to
// the plain button again; at phone widths there is no room for words, so it turns white until it is tapped. Tapped, it opens
// the sheet with what plays there.
//
// A screen nobody has asked yet (no Join, Not now or Settings choice kept) is asked by itself, once a page load and only
// while something plays on the other one: before Select User (askFirst: joining needs no user), else on Home. On any other
// page the button says it; Select User has a Join button of its own (whoJoin). White with its screen filled: this screen has joined one, and the sheet has Leave.
//
// What is on comes from the server (lib/remote.js tellMains): {list: [{id, name, title}], joined}, title '' for a screen that
// plays nothing. A gap of less than a minute (the next episode) is not a new start; nor is this page loaded again.
import { $ } from './util.js';
import { session } from './core.js';
import { buttonTip, comeGo, comeGoing } from './tip.js';
import { screenRole, tipGivesWay, tipVisitAt } from './phones.js';
import { askScreenRole, frontAgain, joinScreen } from './follow.js';
import { placeMarks } from './info.js';
import { joinAfterPick } from './profiles.js';

const GAP = 60e3, KEPT = 'tesflix.joinOn', STAY = 6000;
const narrow = () => matchMedia('(max-width: 640px)').matches;
const none = { run() {}, rest() {}, end() {} }; // (no cue of its own)
let mains = [], joined = null, tip = null, starter = '', home = false, arrivedAt = -1e9, timer = 0;
let on = {}; // main screen -> true while it plays, else when it stopped
try { on = JSON.parse(sessionStorage.getItem(KEPT) || '{}') || {}; } catch {}

const alive = () => !!tip && (tip.state === 'out' || tip.state === 'in');
const open = () => askScreenRole(true, joined);
function make() {
  if (tip) return;
  const btn = $('join-btn');
  tip = buttonTip(btn, { text: () => (mains.length === 1 ? `Join ${mains[0].name}` : 'Join another screen'), cue: none, stayMs: STAY, once: true, onOpen: open });
  tipGivesWay(tip);
  btn.addEventListener('click', () => { if (alive()) tip.open(); else open(); });
}

let told = null;
const toldOnce = new Promise(r => { told = r; });
/** What is on now, from the server (phones.js 'mains'). */
export function joinMains(d) {
  mains = Array.isArray(d.list) ? d.list : [];
  joined = d.joined || null;
  const now = Date.now(), was = on;
  on = {};
  for (const m of mains) {
    if (m.title) { if (was[m.id] !== true && !(now - was[m.id] < GAP)) starter = m.id; on[m.id] = true; }
    else if (was[m.id]) on[m.id] = was[m.id] === true ? now : was[m.id];
  }
  for (const [id, at] of Object.entries(was)) if (!on[id] && (at === true || now - at < GAP)) on[id] = at === true ? now : at; // (gone off: perhaps only for a moment)
  try { sessionStorage.setItem(KEPT, JSON.stringify(on)); } catch {}
  joinSync();
  told();
}

/** The session, what is on, or the page changed (`isHome`: it is Home now). */
export function joinSync(isHome = home) {
  home = isHome;
  whoJoin();
  const btn = $('join-btn');
  if (!btn) return;
  const show = !!session.authed && mains.length > 0;
  if (joined || !mains.some(m => m.id === starter && m.title)) starter = '';
  btn.classList.toggle('on', !!joined);
  btn.setAttribute('aria-label', joined ? `Joined to ${(mains.find(m => m.id === joined) || {}).name || 'another screen'}` : 'Join another screen');
  if ((!show || joined || !mains.some(m => m.title)) && alive()) tip.end('used');
  if (!show) { comeGo(btn, false); return; }
  make();
  if (btn.hidden || comeGoing(btn) === false) { arrivedAt = performance.now(); comeGo(btn, true); }
  placeMarks();
  if (home) { frontAgain(); if (!screenRole && !asked && !joined && mains.some(m => m.title)) { starter = ''; setTimeout(ask, 700); return; } }
  if (starter) say();
}
// The sheet by itself: still on Home, with nothing else up.
let asked = false;
async function ask() {
  if (asked || !home || $('bar').hidden || !$('sheet').hidden || document.activeElement === $('search') || !mains.some(m => m.title)) return;
  asked = true;
  await askScreenRole();
  if (!document.querySelector('.f-sheet')) asked = false; // (it stopped meanwhile)
}
/** Before Select User, as the page opens. `pin`: a user here has a PIN, so what plays isn't named and the user is picked before joining. */
export async function askFirst(pin) {
  await Promise.race([toldOnce, new Promise(r => setTimeout(r, 900))]);
  if (screenRole || joined || !mains.some(m => m.title)) return;
  asked = true;
  await askScreenRole(false, null, { first: true, pick: pin ? joinAfterPick : null });
  if (!document.querySelector('.f-sheet')) asked = false;
}
/** Select User's own Join button (profiles.js: none with a PIN): shown while another screen plays; its place is kept while one is on. */
export function whoJoin() {
  const b = $('who-join');
  if (!b) return;
  const plays = mains.filter(m => m.title);
  b.hidden = !mains.length;
  b.classList.toggle('off', !plays.length || !!joined);
  if (plays.length) b.textContent = plays.length > 1 ? 'Join a screen' : `Join ${plays[0].name}`;
  b.onclick = () => { if (plays.length > 1) open(); else if (plays.length) joinScreen(plays[0].id); };
}
// Its words, once it is there; not over a video or a sheet (said when the page is back).
function say() {
  clearTimeout(timer);
  timer = setTimeout(() => {
    if (!starter || $('bar').hidden || $('join-btn').hidden || document.querySelector('.f-sheet')) return;
    if (tip.state === 'ended') tip.again();
    tipVisitAt();
    tip.show(!narrow());
    starter = ''; // (said)
  }, Math.max(60, 430 - (performance.now() - arrivedAt)));
}
