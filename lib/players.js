// One player a service, for the services played in a hidden Chrome (lib/browser.js), and which of a person's screens has each.
//
// Each person has a Chrome on the server for each of Netflix, Prime Video, Apple TV, YouTube TV, Disney+, HBO Max,
// Paramount+, Hulu and Spotify (since 2026-12-10; one for all of them before), each with its own pretend screen and sound
// card. So two different ones play at once on two of the person's screens (Spotify on one, Netflix on another), and only
// the same service twice conflicts: one tab, one player, and Spotify, Netflix and the rest one player an account besides.
// Nothing else does: a following screen or a watch-along device shows the main screen's own stream (lib/mirror.js), every
// other source plays on its own, and each person (a friend too) has their own Chromes.
// One more limit: how many of a person's run at once (browser.PER_PERSON, 3), and how many the server has room for
// (browser.MAX). A start that needs one more lets an idle one go (browser.start); with all of the person's playing or
// signing in, it is asked about the one of theirs claimed first, as for the same service ("Netflix is playing on iPad",
// with `full` saying why), and the screen that loses it hears "Netflix stopped · Tesla is playing Hulu". When other people
// hold all the server has, it is a plain refusal (503).
//
// The owner's decision (2026-12-10): a screen starting one of these while another of the person's screens is playing it
// is asked first ("Netflix is playing on iPad": Play here, or Not now) and nothing is taken until it confirms. Here the
// check and the take are one step (claim: nothing in it waits), so two screens confirming at once can't both win: a
// confirm names the holder it was asked about (`over`, its turn number), and is asked again if that has changed. A
// following screen may take one from a main screen only at Choose (at Watch and Control it is told, with no way on); a
// main screen may always, after the question. Something starting by itself (Up Next) never takes: it is refused, quietly.
// The screen that loses it hears why ('moved', "Netflix moved to Tesla") before its title is stopped.
//
// Starting a sign-in that shows the service's own page (Apple TV's dialog, Netflix's or Disney+'s page signed in on the
// screen or from a phone by the screen's code) brings that tab to the front too: a claim like playing (`signin`), asked
// the same way ("Sign in now"), and the screen that loses it hears "Netflix stopped · Tesla is signing in to Apple TV".
// It holds while its live page is open or its phone keeps asking (SIGNIN_MS), and Up Next never takes it. Sign-ins with
// no page of the service's (Prime Video's and YouTube TV's codes, Spotify's pairing) bring nothing up and ask nothing.
// "Play for everyone" from a following screen at Choose is claimed for its main screen and asked on the following screen
// (`by`): what that screen itself plays is its own to give, so it is not asked about that.
//
// "Playing" is what the holding screen itself reports (lib/remote.js setState): a title of that service open in its
// player (or its music), paused too until the services' own idle time has passed (browser.IDLE, an hour: then the tab is let go).
// Between a claim and the player's first report it counts for up to 90 s. A screen that went off, or shows something
// else, holds nothing, so a stale holder clears by itself. Kept in memory: after a restart the screens' reports say.
import * as remote from './remote.js';
import * as browser from './browser.js';

export const NAMES = { netflix: 'Netflix', prime: 'Prime Video', appletv: 'Apple TV', ytv: 'YouTube TV', disney: 'Disney+', hbomax: 'HBO Max', paramount: 'Paramount+', hulu: 'Hulu', crunchyroll: 'Crunchyroll', xcom: 'X', spotify: 'Spotify' };
// A stand-in for the tests and the test container only: the built-in test stream ('test', which exists only with
// TEST_SOURCE) counted as one more of these. Set by server.js from settings.testSource and by test/takeover-test.mjs.
let standIn = false;
export const setStandIn = (on) => { standIn = !!on; };
/** Is this source one of the person's one-player services? */
export const isOne = (sk) => Object.prototype.hasOwnProperty.call(NAMES, String(sk)) || (standIn && sk === 'test');
export const nameOf = (sk) => NAMES[sk] || (sk === 'test' ? 'Test stream' : String(sk));
/** Does playing `a` on one screen stop `b` on another of the person's? Only the same service twice (see above). */
export const conflicts = (a, b) => isOne(a) && isOne(b) && String(a) === String(b);
// Does starting it need a Chrome of its own? (The test stream, standing in, doesn't.)
const needsChrome = (sk) => Object.prototype.hasOwnProperty.call(NAMES, String(sk));

const PENDING_MS = 90e3, IDLE_MS = browser.IDLE, LOST_MS = 60e3, SIGNIN_MS = 3 * 60e3, SIGNIN_LEFT_MS = 10e3;
const held = new Map(); // uid -> Map(sk -> {car, sk, title, n, at, seen, pausedAt, signin, live, multi})
const lost = new Map(); // car -> when one was taken from it (its own report of the title is not believed for a minute)
const idled = new Map(); // car -> the service it sat paused on past the idle time (not counted again until it plays)
let turn = 0;
const mapOf = (uid) => { let m = held.get(uid); if (!m) held.set(uid, m = new Map()); return m; };

// Does a screen's report show this service playing (or paused) in its player or its music?
const shows = (s, sk) => !!s && (s.view === 'player' || s.view === 'music') && s.sk === sk && !['ended', 'error', 'stopped'].includes(s.state);

remote.setPlayHooks({
  state(car, s) {
    if (idled.has(car) && !(shows(s, idled.get(car)) && s.state === 'paused')) idled.delete(car);
    for (const m of held.values()) for (const h of m.values()) {
      if (h.car !== car || !shows(s, h.sk)) continue;
      h.seen = true;
      if (s.title) h.title = String(s.title).slice(0, 200);
      h.pausedAt = s.state === 'paused' ? (h.pausedAt || Date.now()) : 0;
    }
  },
});

// ---- A multi-view's tiles ------------------------------------------------------------------------------------------------
// A multi-view (lib/multiview.js) plays several of these at once on one screen, each in a tile. Each is held by the view's
// screen as a tile's (`multi`), beside its others (a service a tile, so one screen may hold several that way), for as long
// as the view says a tile of its has it (setTiles: the view ends by itself when its screen stops reading it). Another
// screen asking for one is asked as for any ("Netflix is playing on Tesla"); on Play here that tile alone stops ("Netflix
// moved to iPad"), the rest of the view playing on. The view's own screen never acts on a tile's service as on a title of
// its own (its closing player's leave, a reconnect of the recording it had before): the tile does that itself, and gives the
// service back as it ends (release).
let tiles = { has: () => false, lost: () => {} };
/** lib/multiview.js says which services the view on a screen has in a tile (`has(car, sk)`), and hears when another
 *  screen takes one of them (`lost(uid, sk, car, say)`, `say` what the tile shows). */
export const setTiles = (t) => { tiles = { ...tiles, ...t }; };
const inTile = (car, sk) => { try { return !!tiles.has(car, sk); } catch { return false; } };
const lostSay = (t) => (t.signin ? `${t.svc} stopped · ${t.to} is signing in to ${t.signin}` : t.instead ? `${t.svc} stopped · ${t.to} is playing ${t.instead}` : `${t.svc} moved to ${t.to}`);

function valid(uid, h) {
  const w = remote.carWhoOf(h.car);
  if (!w || String(w.uid) !== String(uid)) return false;
  if (h.multi) return inTile(h.car, h.sk); // (a tile's: while the view has it in a tile)
  if (!remote.screenOnline(h.car)) return false; // (a screen that went away without stopping)
  // A sign-in: while its live page is open, else as long as its phone keeps asking (a few seconds once its page closed).
  if (h.signin) return h.live > 0 || Date.now() - h.at < (h.left ? SIGNIN_LEFT_MS : SIGNIN_MS);
  const s = remote.stateOf(h.car);
  if (shows(s, h.sk)) { h.seen = true; return s.state !== 'paused' || !h.pausedAt || Date.now() - h.pausedAt < IDLE_MS; }
  return !h.seen && Date.now() - h.at < PENDING_MS; // (claimed; its player hasn't said yet)
}

/** What of the person's is playing (or signing in) now, and where: [{car, sk, title, n}], the first claimed first. */
export function holdings(uid) {
  uid = String(uid);
  const m = mapOf(uid);
  for (const [sk, h] of [...m]) {
    if (valid(uid, h)) continue;
    if (shows(remote.stateOf(h.car), h.sk)) idled.set(h.car, h.sk); // (paused too long: its tab is let go)
    m.delete(sk);
  }
  // Not claimed: a screen reporting one anyway (after a restart) holds it.
  for (const o of remote.online()) {
    const s = o.state || {};
    if (!o.who || String(o.who.uid) !== uid || !isOne(s.sk) || m.has(s.sk) || [...m.values()].some(h => h.car === o.id) || !shows(s, s.sk) || idled.get(o.id) === s.sk || Date.now() - (lost.get(o.id) || 0) < LOST_MS) continue;
    m.set(s.sk, { car: o.id, sk: s.sk, title: String(s.title || '').slice(0, 200), n: ++turn, at: Date.now(), seen: true, pausedAt: s.state === 'paused' ? Date.now() : 0 });
  }
  if (!m.size) held.delete(uid);
  return [...m.values()].sort((a, b) => a.n - b.n);
}
/** Where the person's `sk` is playing (or signing in): {car, sk, title, n} or null. Without `sk`, the one claimed last. */
export function holding(uid, sk) {
  const hs = holdings(uid);
  return (sk ? hs.find(h => h.sk === sk) : hs[hs.length - 1]) || null;
}
// A Chrome of theirs that is playing or signing in is never let go for another (lib/browser.js).
browser.onHeld((uid, sk) => holdings(uid).some(h => h.sk === sk));

/** What another screen is doing with it, as a line: "Netflix is playing on iPad", or "iPad is signing in to Netflix". */
export const said = (u) => (u.signin ? `${u.screen} is signing in to ${u.svc}` : `${u.svc} is playing on ${u.screen}`);
const busy = (info, extra) => Object.assign(new Error(said(info)), { status: 409, code: 'IN_USE', inUse: { ...info, ...extra } });
// A following screen may take one from a main screen only where it may choose what plays (its level there); a screen it
// may not follow at all may not either.
function locked(car, from) {
  if (remote.roleOf(car) !== 'following' || remote.roleOf(from) !== 'main') return false;
  return !(remote.mayFollow(from, car) && remote.levelOf(from, car) === 'choose');
}

/**
 * Screen `car` of person `w` is about to play `sk`. Free, or its own already: it is now this screen's ({ok}). Playing on
 * another of the person's screens: a 409 IN_USE with `inUse` {sk, svc, screen, title, n, here} unless `over` is that
 * holder's turn number (the question was answered "Play here"), when it is taken: the screen that had it hears 'moved'.
 * The same when it needs a Chrome and the person's are all playing or signing in (browser.PER_PERSON): asked about the
 * one of theirs claimed first, with `full` (that number); taken, its screen hears it stopped for this one (`instead`).
 * Other people holding all the server has: a plain 503. `auto`: something starting by itself, never takes (inUse.auto).
 * A following screen below Choose: never (inUse.locked). `signin`: a sign-in showing the service's own page (inUse.signin
 * when the holder is one). `by`: the following screen at Choose asking for its main screen `car` ("Play for everyone"),
 * whose own title is taken without asking. `multi`: a tile of the multi-view on `car` (never asks, never takes: refused, it
 * says why; what the screen itself had becomes the tile's).
 */
export function claim(w, car, sk, { over, auto = false, title = '', signin = false, by = '', multi = false } = {}) {
  if (!isOne(sk) || !w) return { ok: true };
  const uid = String(w.uid), hs = holdings(uid), now = Date.now();
  car = String(car || ''); by = String(by || '');
  const mine = () => ({ car, sk, title: signin ? '' : String(title || '').slice(0, 200), n: ++turn, at: now, seen: false, pausedAt: 0, signin: !!signin, live: 0, ...(multi ? { multi: true } : {}) });
  // This screen's own others end as it plays this (a screen plays one thing at a time). A tile's are left be: its view plays
  // several, and its tiles' end with it.
  const set = () => { const m = mapOf(uid); if (!multi) for (const [k, x] of [...m]) if (x.car === car && k !== sk && !x.multi) m.delete(k); m.set(sk, mine()); return turn; };
  // Asked about `h`, which this would stop; taken on "Play here" (`over`). `instead`: stopped for another service.
  const take = (h, instead) => {
    const info = { sk: h.sk, svc: nameOf(h.sk), screen: remote.nameOf(h.car), title: h.title || '', n: h.n, here: car ? remote.nameOf(car) : '', ...(h.signin ? { signin: true } : {}), ...(instead ? { full: browser.PER_PERSON } : {}) };
    if (!car) throw busy(info);
    if (locked(car, h.car)) throw busy(info, { locked: true });
    if (auto) throw busy(info, { auto: true });
    if (Number(over) !== h.n && !(by && h.car === by)) throw busy(info);
    lost.set(h.car, now);
    // What the screen losing it is told: "Netflix moved to Tesla"; "Netflix stopped · Tesla is signing in to Apple TV" (`signin`);
    // "Netflix stopped · Tesla is playing Hulu" (`instead`); its own sign-in stopped, and why (`wasSignin`, `now`: the service the other screen plays).
    const told = { sk: h.sk, svc: info.svc, to: remote.nameOf(car), title: h.title || '', ...(signin ? { signin: nameOf(sk) } : instead ? { instead: nameOf(sk) } : {}), ...(h.signin ? { wasSignin: true, now: nameOf(sk) } : {}) };
    remote.markMoved(h.car, told);
    remote.toScreens(h.car, 'moved', told); // (before anything of its is stopped: its player closes quietly, public/takeover.js)
    mapOf(uid).delete(h.sk);
    const n = set();
    if (h.multi) { try { tiles.lost(uid, h.sk, h.car, lostSay(told)); } catch {} } // (a multi-view's: that tile alone stops, before this screen opens anything)
    return { ok: true, took: true, n };
  };
  const h = hs.find(x => x.sk === sk);
  if (h && h.car !== car && conflicts(sk, h.sk)) return take(h, false);
  // This screen's own multi-view has it in a tile: only the tile acts on it, until it gives it back.
  if (h && h.car === car && h.multi && !multi) throw Object.assign(new Error(`${nameOf(sk)} is playing in the multi-view.`), { status: 409, code: 'IN_TILE' });
  // A tile taking what its screen itself had (the title it played going into the view): the tile's now, nothing asked.
  if (h && h.car === car && multi) { h.multi = true; h.signin = false; if (title) h.title = String(title).slice(0, 200); return { ok: true, n: h.n }; }
  // Its own already (a sign-in that goes on, a title it plays): kept, and a sign-in's phone asking again keeps it longer.
  if (h && h.car === car && !!h.signin === !!signin) { if (h.signin) h.at = now; else if (title) h.title = String(title).slice(0, 200); return { ok: true, n: h.n }; }
  // A Chrome of its own: room for it, else one of the person's others (on another screen) is asked about. A tile counts its
  // view's other tiles as playing too.
  if (needsChrome(sk)) {
    const others = hs.filter(x => x.car !== car && x.sk !== sk), tilesToo = multi ? hs.filter(x => x.car === car && x.multi && x.sk !== sk) : [];
    const r = browser.roomFor(uid, sk, (u, n) => (String(u) === uid ? [...others, ...tilesToo].some(x => x.sk === n) : holdings(u).some(x => x.sk === n)));
    if (!r.ok && r.full === 'server') throw Object.assign(new Error('The server is playing as much as it can for other people right now. Try again in a while.'), { status: 503, code: 'BROWSERS_FULL' });
    if (!r.ok) {
      if (!others.length) throw Object.assign(new Error(tilesToo.length ? `${browser.PER_PERSON} services play at once at most, and yours all are.` : 'Your services are still starting. Try again in a moment.'), { status: 409, code: 'BROWSERS_FULL' });
      return take(others[0], true);
    }
  }
  const n = set();
  lost.delete(car);
  return { ok: true, n };
}

/** A sign-in's live page is open on screen `car` (lib/browser.js: its tab in front): the sign-in holds while it is. The
 *  function returned is called when it closes: a few seconds on, the sign-in holds nothing (a page drawn again gets back in). */
export function viewing(w, car, sk) {
  const h = w && (held.get(String(w.uid)) || new Map()).get(sk);
  if (!h || !h.signin || h.car !== String(car || '')) return () => {};
  h.live++; h.left = false;
  let closed = false;
  return () => { if (closed) return; closed = true; if (--h.live <= 0) { h.live = 0; h.left = true; h.at = Date.now(); } };
}
/** A sign-in finished (or its phone's code is done): it holds nothing more. */
export function done(w, car, sk) {
  const m = w && held.get(String(w.uid)), h = m && m.get(sk);
  if (h && h.signin && h.car === String(car || '')) m.delete(sk);
}

/** May screen `car` act on the person's `sk` now (pause, seek, leave, close, release)? Not while another screen has that
 *  service: it would act on that screen's title (a screen that lost it, closing its player, says leave). Nor while a tile
 *  of a multi-view has it, from its own screen either: the tile acts on it itself (that screen's player of the title it
 *  played before, closing as the view takes its place, says leave). */
export function mayAct(w, car, sk) {
  if (!isOne(sk) || !w) return true;
  const h = holding(w.uid, sk);
  return !h || (h.car === String(car || '') && !h.multi);
}
/** Another of the person's screens is playing `sk` now (its live page, which brings its tab up, may not open meanwhile).
 *  Without `sk`, any of them. */
export function elsewhere(w, car, sk) {
  if (!w) return null;
  const h = holdings(w.uid).filter(x => x.car !== String(car || '') && (!sk || x.sk === sk)).pop();
  return h ? { sk: h.sk, svc: nameOf(h.sk), screen: remote.nameOf(h.car), title: h.title || '', ...(h.signin ? { signin: true } : {}) } : null;
}
/** Its start failed (the service's own open): a claim nothing played on is let go at once. */
export function failed(w, car, sk) {
  if (!w) return;
  const m = held.get(String(w.uid)), h = m && m.get(sk);
  if (h && h.car === String(car || '') && !h.seen && !h.multi) m.delete(sk);
}
/** A tile of the multi-view on `car` let its service go (lib/multiview/screen.js): the screen holds it no more. */
export function release(w, car, sk) {
  const m = w && held.get(String(w.uid)), h = m && m.get(sk);
  if (h && h.multi && h.car === String(car || '')) m.delete(sk);
}
/** For the tests. */
export const _reset = () => { held.clear(); lost.clear(); idled.clear(); };
