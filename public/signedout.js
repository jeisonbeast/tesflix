// What waits to be done in Settings, named by the settings button itself.
// In place of the red dot that said only "something".
//
// A service that ended the person's sign-in (lib/notices.js): "Netflix is signed out" comes out of the gear with Sign in,
// which opens its page in Settings (signing in again, or removing it: the same page as its row under Sources); with
// several, "3 services are signed out", whose Sign in opens a short list, each with its own Sign in. For the owner, someone
// asking to join: "Jamie wants to join" with Review, which opens Settings → People.
//
// Each is a tip (public/tip.js), as the phone button's is: on a visit to Home it comes out of the gear over the bar, stays
// 10 s and folds back in, leaving the gear white and turning now and then (turnCue) until it is used (the tip, or the white
// gear) or dismissed. Then it stays away for what it named, kept per person on the server (POST /api/tips/seen, the
// session's `tipsSeen`), until there is something new to name: a service that signs out later, another request. Signed in
// again, or the request answered, it ends by itself and the gear eases back to glass. The same for the owner and friends,
// each for their own services, parked or driving.
//
// One thing at a time: a sign-in before a request (both on the gear, one alive at a time); both before the New button
// (news.js placeNews waits while one wants the gear) and the phone button's tip (app.js route() offers a visit to the gear
// first). Anything else up (a toast, a sheet, a menu, the player, the search field in use, a scroll by hand) goes before
// them all, as for the phone's (phones.js tipGivesWay).
import { $, esc, goTo, routeNow } from './util.js';
import { api, session, sources } from './core.js';
import { buttonTip, turnCue } from './tip.js';
import { serviceOf, signInAt } from './services.js';
import { kindTile, svcTile } from './settings.js'; // (each imports the other: neither uses the other's until a page is drawn)
import { closeSheet, tipGivesWay, tipVisitAt } from './phones.js';

const X_SVG = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"></path></svg>';
const SAID = { prime: 'Prime Video' }; // (as the app says it in a sentence: the dock, its own page)
const friend = () => session.role === 'friend';

/** The person's services (and media sources) that ended their sign-in: [{id, name, tile, href, key}], newest first. */
function signedOut() {
  const out = [];
  for (const n of session.notices || []) {
    const v = serviceOf(n.id), src = v ? null : sources().find(s => s.id === n.id);
    if (!v && !src) continue;
    out.push({ id: n.id, name: v ? SAID[v.id] || v.name : src.name, tile: v ? svcTile(v) : kindTile(src), href: hrefOf(v, n.id), key: `${n.id}:${n.at}` });
  }
  return out;
}
/** Where its Sign in goes: a service's page in Settings (its source's, while it has one: YouTube's, Twitch's), else the
 *  source's own page there (services.js signInAt). */
function hrefOf(v, id) {
  if (!v) return signInAt(id);
  const src = !v.flag && sources().find(s => (v.kinds || []).includes(s.kind));
  return src ? `#/settings/source/${encodeURIComponent(src.id)}` : `#/settings/service/${encodeURIComponent(v.id)}`;
}
/** Who asks to join (the owner's only): [{id, name, at, key}], oldest first. */
const asking = () => (friend() ? [] : (session.friendAsking || []).map(f => ({ ...f, key: `${f.id}:${f.at}` })));
/** Is there something the tip hasn't named when it was last put away? */
const fresh = (tip, list) => { const seen = new Set((session.tipsSeen || {})[tip] || []); return list.some(x => !seen.has(x.key)); };
/** Does a tip want the gear (on the next visit to Home)? The New button waits while one does (news.js). */
export const gearWants = () => fresh('signedout', signedOut()) || fresh('requests', asking());

const soText = () => { const l = signedOut(); return l.length === 1 ? `${l[0].name} is signed out` : `${l.length} services are signed out`; };
const frText = () => { const l = asking(); return l.length === 1 ? `${l[0].name || 'Someone'} wants to join` : `${l.length} people want to join`; };
let so = null, fr = null; // the two tips on the gear: signed out, and asking to join
const alive = (t) => !!t && (t.state === 'out' || t.state === 'in');
const narrow = () => matchMedia('(max-width: 640px)').matches; // (no room in the bar for words: the white gear only)
function make() {
  if (so) return;
  const gear = $('settings-btn'), cue = turnCue(gear);
  gear.classList.add('bt-turn');
  so = buttonTip(gear, { text: soText, action: 'Sign in', cue, onOpen: signIn, onEnd: (why) => putAway('signedout', why, signedOut()) });
  fr = buttonTip(gear, { text: frText, action: 'Review', cue, onOpen: () => goTo('#/settings/people'), onEnd: (why) => putAway('requests', why, asking()) });
  tipGivesWay(so); tipGivesWay(fr);
  // While a tip is alive the white gear is its action, not the way to Settings.
  gear.addEventListener('click', (e) => { const t = [so, fr].find(alive); if (!t) return; e.preventDefault(); t.open(); });
}
// Dismissed or used: kept on the server for what it named (an ending of its own, 'used', or one put away on another screen,
// 'seen', keeps nothing).
function putAway(tip, why, list) {
  label();
  if (why !== 'open' && why !== 'dismiss') return;
  const names = list.map(x => x.key);
  session.tipsSeen = { ...(session.tipsSeen || {}), [tip]: names };
  api('/api/tips/seen', { body: { tip, names } }).then(r => { if (r && r.tipsSeen) session.tipsSeen = r.tipsSeen; }).catch(() => {});
}
// What the gear does, for a screen reader: the tip's own words while one is alive.
function label() {
  const t = [so, fr].find(alive), gear = $('settings-btn');
  gear.setAttribute('aria-label', !t ? 'Settings' : t === so ? `${soText()}. Sign in` : `${frText()}. Review`);
}

// Sign in: straight to the one service's sign-in, or the list of them.
function signIn() {
  const l = signedOut();
  if (l.length === 1) { goTo(l[0].href); return; }
  if (!l.length) return;
  const card = $('sheet-card');
  card.classList.add('compact');
  card.innerHTML = `<div class="so-head"><h2>Sign in again</h2><button class="glass-btn" type="button" data-so="x" aria-label="Close">${X_SVG}</button></div>
    ${l.map(x => `<div class="so-row">${x.tile}<b>${esc(x.name)}</b><button class="btn-s primary" type="button" data-so="${esc(x.href)}" aria-label="Sign in to ${esc(x.name)}">Sign in</button></div>`).join('')}`;
  card.onclick = (e) => {
    const b = e.target.closest('[data-so]');
    if (!b) return;
    card.onclick = null;
    closeSheet();
    if (b.dataset.so !== 'x') goTo(b.dataset.so);
  };
  $('sheet').hidden = false;
}

const onHome = () => /^#?\/?$/.test(routeNow()) && !$('bar').hidden;
let said = null, known = new Set(); // what the tips last knew (to act only on a change), and every thing named so far
/** The session changed (drawn again, another screen, a poll): each tip follows what there is to say. */
export function gearSync() {
  const l1 = signedOut(), l2 = asking();
  const now = JSON.stringify([l1.map(x => x.key), l2.map(x => x.key), session.tipsSeen || {}]);
  if (now === said) return;
  const first = said === null, added = [...l1, ...l2].some(x => !known.has(x.key));
  said = now;
  for (const x of [...l1, ...l2]) known.add(x.key);
  if (!so && !l1.length && !l2.length) return; // (nothing to say, ever yet: no tips made)
  make();
  const follow = (t, tip, list) => {
    if (!list.length) { if (alive(t)) t.end('used'); t.again(); return; } // (signed in again, or answered: the gear eases back)
    if (!fresh(tip, list)) { if (alive(t)) t.end('seen'); return; }       // (put away on another screen)
    t.again();                                                             // (something new to name: it may come out again)
  };
  follow(so, 'signedout', l1);
  follow(fr, 'requests', l2);
  if (fresh('signedout', l1) && alive(fr)) fr.stop(); // (a sign-in goes first: the request waits for a later visit)
  label();
  // Something new to name while Home is up (a service signed out just now): it comes out now, as on a visit.
  if (!first && added && onHome() && gearWants()) gearTipVisit();
}
/** A visit to Home (app.js route()): the gear's tip comes out if it has something to say. True if it did (the phone
 *  button's tip then waits for a later visit). */
export function gearTipVisit() {
  gearSync();
  const t = fresh('signedout', signedOut()) ? so : fresh('requests', asking()) ? fr : null;
  if (!t) return false;
  const other = t === so ? fr : so;
  if (alive(other)) other.stop();
  tipVisitAt();
  t.show(!narrow());
  label();
  return true;
}
/** Home left for another page: the tip goes back into the gear (which stays white). */
export function gearTipAway() { for (const t of [so, fr]) if (t && t.state === 'out') t.retract(); }
/** Settings → People drawn with its requests (settings.js): they are seen; the request tip has done its work. */
export function requestsSeen(list) {
  session.friendAsking = list;
  if (!fresh('requests', asking())) return gearSync();
  make();
  if (alive(fr)) fr.end('open'); else putAway('requests', 'open', asking());
  gearSync();
}
