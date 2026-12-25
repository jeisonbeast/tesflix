// One player a service (lib/players.js on the server). Netflix, Prime Video, Apple TV, YouTube TV, Disney+, HBO Max,
// Paramount+, Hulu and Spotify each play in a hidden Chrome of the person's own, so each plays on one of their screens at a
// time (two different ones play at once, up to the server's number a person, `full`). Before this screen plays one, the
// server is asked (POST /api/car/take): free, it is this screen's; playing on another of the person's screens (or all of
// theirs playing, the one claimed first), this screen asks first ("Netflix is playing on iPad": Play here, or Not now) and the
// server takes it only on "Play here". A following screen below Choose is told it can't, with no way on; Up Next going on
// by itself never takes (a quiet line instead, and the title stays first in Up Next). The screen that loses it hears why
// (movedNotice: "Netflix moved to Tesla") and its player closes quietly (public/phones.js). Signing in on a service's own
// page is asked the same way (maySignIn: "Sign in now"), and so is a following screen's "Play for everyone", for its main
// screen (public/follow.js askWhere).
import { $, esc } from './util.js';
import { api, hooks, session, toast } from './core.js'; // (hooks.carId: this screen's id, without importing phones.js, which imports this)

const ONE = ['netflix', 'prime', 'appletv', 'ytv', 'disney', 'hbomax', 'paramount', 'hulu', 'crunchyroll', 'xcom', 'spotify'];
/** Is this source one of the person's one-player services? (The test stream stands in for one where the server has it.) */
export const isOne = (sk) => ONE.includes(sk) || (sk === 'test' && !!session.testSource);

/** Before this screen plays `sk`: true when it may (free, its own, or taken after "Play here"); false when not now.
 *  `auto`: Up Next going on by itself (public/phones.js playNext), which never takes and never asks. `how.signin`: about to
 *  sign in on the service's own page (maySignIn). `how.everyone`: a following screen at Choose playing it for everyone:
 *  taken for its main screen, and asked here (public/follow.js askWhere). */
export async function mayPlay(sk, title = '', auto = false, how = {}) {
  if (!isOne(sk)) return true;
  const take = (over) => api('/api/car/take', { body: { car: hooks.carId(), sk, title: String(title || '').slice(0, 200), auto: !!auto, signin: !!how.signin, everyone: !!how.everyone, ...(over ? { over } : {}) } });
  let u;
  try { await take(); return true; }
  catch (err) { if (err.code !== 'IN_USE' || !err.inUse) throw err; u = err.inUse; }
  for (let tries = 0; tries < 3; tries++) {
    if (u.auto) { toast(`Up Next waits · ${said(u)}`); return false; }
    if (u.locked) { await told(u); return false; }
    if (!(await asked(u, how.signin ? 'Sign in now' : how.everyone ? 'Play for everyone' : 'Play here'))) return false;
    try { await take(u.n); return true; }
    catch (err) { if (err.code !== 'IN_USE' || !err.inUse) throw err; u = err.inUse; } // (another screen answered first: asked again, about it)
  }
  return false;
}
/** Before this screen signs in to `sk` on the service's own page (its tab comes to the front on the server): asked as
 *  playing is, "Sign in now" or Not now. (Sign-ins with no page of the service's, Prime Video's, YouTube TV's and
 *  Spotify's codes, ask nothing.) */
export const maySignIn = (sk) => mayPlay(sk, '', false, { signin: true });
/** What another screen is doing with it: "Netflix is playing on iPad", or "iPad is signing in to Netflix". */
export const said = (u) => (u.signin ? `${u.screen} is signing in to ${u.svc}` : `${u.svc} is playing on ${u.screen}`);

// The question, in the app's glass sheet (as "Play where?"): what plays where, its title, and two answers.
function sheet(html) {
  const card = $('sheet-card');
  card.classList.add('compact');
  card.innerHTML = html;
  $('sheet').hidden = false;
  return new Promise((done) => {
    const close = (v) => { $('sheet').hidden = true; card.innerHTML = ''; card.classList.remove('compact'); card.onclick = null; $('sheet').onclick = null; done(v); };
    card.onclick = (e) => { const b = e.target.closest('[data-t]'); if (b) close(b.dataset.t === 'take'); };
    $('sheet').onclick = (e) => { if (e.target === $('sheet')) close(false); };
  });
}
const head = (u) => `<h2 class="where-h">${esc(said(u))}</h2>${u.title ? `<p class="take-t">${esc(u.title)}</p>` : ''}`;
const asked = (u, yes) => sheet(`${head(u)}${u.full ? `<p class="take-why">${u.full === 1 ? 'One plays' : `${u.full} play`} at once</p>` : ''}<div class="where-list"><button class="btn block" type="button" data-t="take">${esc(yes)}</button><button class="btn ghost block" type="button" data-t="no">Not now</button></div>`);
// A following screen at Watch or Control: the same place, no way on.
const told = (u) => sheet(`${head(u)}<p class="take-why">${esc(u.screen)} has the controls</p><div class="where-list"><button class="btn ghost block" type="button" data-t="no">Close</button></div>`);

// ---- This screen lost it ---------------------------------------------------------------------------------------------------
// The compact notice at the top centre (the "Keep watching here" notice's twin), for a few seconds: what moved, and where.
// "Netflix moved to Tesla"; for a sign-in, "Netflix stopped · Tesla is signing in to Apple TV"; for another service with
// no room left for both, "Netflix stopped · Tesla is playing Hulu"; a sign-in of this screen's
// taken, "Apple TV sign-in stopped", and what the other screen does instead under it.
const SCREEN_SVG = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="12" rx="2.5"></rect><path d="M9 20h6"></path></svg>';
let noteEl = null, noteTimer = null;
export function movedNotice(d) {
  if (!d || !d.svc) return;
  clearTimeout(noteTimer);
  if (noteEl) noteEl.remove();
  noteEl = document.createElement('div');
  noteEl.className = 'f-ask on-page glass';
  noteEl.setAttribute('role', 'status');
  const to = `<em>${esc(d.to || 'another screen')}</em>`;
  const what = d.wasSignin ? `${esc(d.svc)} sign-in stopped` : d.signin ? `${esc(d.svc)} stopped · ${to} is signing in to ${esc(d.signin)}` : d.instead ? `${esc(d.svc)} stopped · ${to} is playing ${esc(d.instead)}` : `${esc(d.svc)} moved to ${to}`;
  const under = d.wasSignin ? (d.signin ? `${d.to} is signing in to ${d.signin}` : `${d.now || 'Something'} is playing on ${d.to}`) : d.title;
  noteEl.innerHTML = `<span class="fa-i" aria-hidden="true">${SCREEN_SVG}</span><span class="fa-t"><b>${what}</b>${under ? `<span>${esc(under)}</span>` : ''}</span><button class="news-x" type="button" aria-label="Close">✕</button>`;
  const me = noteEl;
  const gone = () => { clearTimeout(noteTimer); me.remove(); if (noteEl === me) noteEl = null; };
  me.querySelector('.news-x').onclick = (e) => { e.stopPropagation(); gone(); };
  me.addEventListener('click', (e) => e.stopPropagation());
  document.body.appendChild(me);
  noteTimer = setTimeout(gone, 10000);
}
