// Netflix (see lib/netflix.js). The page where you browse Netflix and start watching.
// Signed out: a QR code; the phone that scans it signs in on a form of ours (netflix-phone.js). A screen
// with a keyboard of its own (a phone, a tablet, a computer) gets the same form in the card instead.
// Signed in: a live picture of this person's Netflix, running in a Chrome on the server, to
// look around and pick something. When a film is playing, "Watch here" hands it to the
// vehicle's own player (a clean recording of Netflix's player, which plays in Drive too).
import { $, esc, goTo, isTesla, leaveOnClose, routeNow } from './util.js';
import { HELD, backdrop, chrome } from './app.js';
import { api, hooks, refreshing, reloadSession, signedOutBy, toast, view as page } from './core.js';
import { closePlayer, current, netflixSync, openPlayer } from './playback.js';
import { readyLine, setupPage, waitLine } from './setup.js';
import { attach, viewUrl } from './netflix-view.js';
import { addRows, asking, homeWaiting, profilesNow, renderHome, renderSearch, renderTitle, stopHome } from './netflix-home.js';
import { whoSheet } from './svcwho.js';
import { skeletonWideCards } from './cards.js';
import { stopMusic } from './music.js';
import { mayPlay, maySignIn } from './takeover.js';
import { askWhere } from './follow.js';
import { formHtml, formParts, newDevice, ownForm, renewQr, signinUrl } from './signin-form.js';
import { takeTile } from './mvadd.js';

let view = null, timer = null, watching = false, armed = true, asked = 0;
export function closeNetflix() { clearTimeout(timer); stopHome(); if (view) { view.close(); view = null; } }
const here = () => routeNow() === '#/netflix';
// Signed in just now: said so, and back to Sources, where Netflix now is (and in the dock's Watch).
async function signedInNow() {
  closeNetflix();
  await reloadSession().catch(() => {});
  toast('Signed in to Netflix. It’s in Watch now.');
  goTo('#/settings/sources');
}
const opts = { close: '#/settings/sources' };

export async function showNetflix(onScreen) {
  chrome(false);
  backdrop(HELD);
  closeNetflix();
  setupPage(`<div class="sc-body sc-center">${waitLine('Getting Netflix ready…')}</div>`, { ...opts, narrow: true });
  let st;
  try { st = await api('/api/netflix/status'); } catch (err) { st = { available: false, error: err.message }; }
  if (!here()) return;
  if (!st.available && st.soon) { // (The server was just updated or restarted and Chrome is being put in: said, and waited for here; the page carries on by itself.)
    setupPage(`<div class="sc-body sc-center"><h1>Netflix</h1>${readyLine()}</div>`, { ...opts, narrow: true });
    for (let i = 0; i < 100 && here() && !st.available && st.soon; i++) { await new Promise(r => setTimeout(r, 3000)); try { st = await api('/api/netflix/status'); } catch {} }
    if (!here()) return;
  }
  if (!st.available) {
    setupPage(`<div class="sc-body sc-center"><h1>Netflix</h1><p class="muted">${esc(st.soon ? 'Netflix still isn’t ready. The server’s log says why.' : st.error || 'Netflix isn’t in this build of TesFlix.')}</p><button class="btn-s" id="nf-again">Try again</button></div>`, { ...opts, narrow: true });
    if ($('nf-again')) $('nf-again').onclick = () => showNetflix(onScreen);
    return;
  }
  if (onScreen) return live(!st.kept && !st.signedIn);
  if (st.kept || st.signedIn) return ours();
  let r;
  try { r = await api('/api/netflix/pair', { body: {} }); }
  catch (err) { setupPage(`<div class="sc-body sc-center"><h1>Couldn’t start the sign-in</h1><p class="err">${esc(err.message)}</p></div>`, { ...opts, narrow: true }); return; }
  if (!here()) return;
  if (!isTesla) return formHere(r);
  setupPage(`<div class="sc-qr"><div class="qr">${r.qr}</div></div>
    <div class="sc-body">
      <h1>${signedOutBy('netflix') ? 'Netflix signed you out' : 'Sign in to Netflix'}</h1>
      <ol class="sc-steps">
        <li><span>1</span>Scan the code with your phone</li>
        <li><span>2</span>Sign in on the form there</li>
      </ol>
      ${waitLine('Waiting for your phone…', 'nf-wait-phone')}
      <p class="muted nf-note">Netflix plays from this TesFlix server, so it sees a new device at the server’s home, not yours. It may ask you to confirm it’s you.</p>
      <button class="btn ghost" id="nf-here" type="button">Sign in on this screen</button>
    </div>`, opts);
  $('nf-here').onclick = () => showNetflix(true);
  renewQr(page.querySelector('.sc-qr .qr'), r.expiresIn, () => api('/api/netflix/pair', { body: {} }), () => here() && !view);
  const poll = async () => {
    if (!here() || view) return;
    try { const s = await api('/api/netflix/status'); if (s.signedIn) return signedInNow(); } catch {}
    timer = setTimeout(poll, 3000);
  };
  timer = setTimeout(poll, 3000);
}

// A screen with a keyboard of its own (anything but the vehicle: util.js isTesla): the form a phone gets from the QR
// code, here in the card (signin-form.js). Netflix's own page stays a tap away, for a step the form can't show.
function formHere(r) {
  setupPage(`<div class="sc-body">
      <h1 id="nf-title">${signedOutBy('netflix') ? 'Netflix signed you out' : 'Sign in to Netflix'}</h1>
      ${formHtml('nf')}
      <p class="muted nf-note">${newDevice('Netflix')}</p>
      <button class="btn ghost nfp-alt" id="nf-here" type="button">Use Netflix’s page</button>
    </div>`, { ...opts, narrow: true });
  $('nf-here').onclick = () => showNetflix(true);
  ownForm({ el: formParts('nf'), url: signinUrl('netflix', r.code), name: 'Netflix', title: $('nf-title').textContent, done: () => { if (here()) signedInNow(); },
    stuck: 'Netflix didn’t move on. Check what you typed, or use Netflix’s page.', again: () => { if (here()) showNetflix(); } });
}

// Netflix's front page in the app's own design (netflix-home.js), from the rows the server read
// off Netflix's page. Netflix's own page (live(), below) is the way in for anything this doesn't
// cover, and what is shown when Netflix is asking something first (who is watching, a check).
let starting = false, tabNow = 'home';
// Pages already fetched are shown again at once (and fetched again behind when they are getting on); what was just watched makes them stale.
const keptPages = new Map(); // tab -> {at, data}
let prefetched = false;
/** Fetch Netflix's front page ahead of its being opened (called once the app knows the person is signed in to Netflix). */
export function prefetchNetflix() {
  if (prefetched) return;
  prefetched = true;
  setTimeout(() => { if (!keptPages.has('home')) api('/api/netflix/home?tab=home', { timeout: 45000 }).then((d) => { if (d && Array.isArray(d.rows) && d.rows.length) keptPages.set('home', { at: Date.now(), data: d }); }).catch(() => {}); }, 2500);
}
async function ours(tab = tabNow, fresh = false) {
  fresh = fresh || refreshing(); // (pulled down to refresh: public/pullrefresh.js)
  tabNow = tab; searchShown = ''; searchSeq++;
  chrome(true, 'netflix');
  backdrop(HELD);
  if (fresh) keptPages.clear();
  const had = keptPages.get(tab);
  if (had && Date.now() - had.at < 20 * 60e3) {
    renderHome(had.data, tab, handlers());
    grow(tab, had.data);
    watchLoop(() => ours(tab, true));
    if (Date.now() - had.at > 3 * 60e3) api(`/api/netflix/home?tab=${encodeURIComponent(tab)}`, { timeout: 45000 }).then((d) => { if (d && Array.isArray(d.rows) && d.rows.length) keptPages.set(tab, { at: Date.now(), data: d }); }).catch(() => {});
    return;
  }
  homeWaiting(tab, skeletonWideCards());
  let data = null;
  try { data = await api(`/api/netflix/home?tab=${encodeURIComponent(tab)}${fresh ? '&fresh=1' : ''}`, { timeout: 45000 }); }
  catch (err) {
    if (!here()) return;
    if (err && err.code === 'NF_SIGNED_OUT') { await reloadSession().catch(() => {}); return showNetflix(); }
    toast((err && err.message) || 'Netflix didn’t answer.');
  }
  if (!here() || tabNow !== tab) return;
  if (!data || data.own || !Array.isArray(data.rows) || !data.rows.length) {
    if (tab !== 'home') { toast('That page couldn’t be read. Netflix.com has it.'); return ours('home'); }
    return live(false);
  }
  keptPages.set(tab, { at: Date.now(), data });
  renderHome(data, tab, handlers());
  grow(tab, data);
  watchLoop(() => ours(tab, true));
}

// ---- More rows as the page is scrolled, as Netflix's own page has them --------------------------------------------
// One ask at a time, a quiet row of placeholders while it is out; Netflix's next part, until it has no more. (Nothing new
// just now, as while a film is open, or no answer: asked again on a later scroll, not before 15 s.) The rows added are
// kept with the page (`data.rows`, `data.page`), so coming back to it shows them and asks on from there.
let growing = null, growBusy = false, growWait = 0;
function grow(tab, data) {
  growing = { tab, data };
  if (!data.page) data.page = 1;
  growWait = 0;
  setTimeout(growCheck, 300);
}
const nearFoot = (px = 1600) => document.documentElement.scrollHeight - (scrollY + innerHeight) < px;
function growCheck() {
  const g = growing;
  if (!g || !here() || growBusy || searchShown || Date.now() < growWait || !$('nfh-tail') || !g.data.more || tabNow !== g.tab) return;
  if (nearFoot()) growRows(g);
}
addEventListener('scroll', growCheck, { passive: true });
async function growRows(g) {
  const d = g.data;
  growBusy = true;
  asking(true);
  try {
    const r = await api(`/api/netflix/more?tab=${encodeURIComponent(g.tab)}&page=${d.page + 1}`, { timeout: 45000 });
    if (growing !== g || !here() || !$('nfh-tail')) return;
    if (r.wait) { growWait = Date.now() + 15000; return; }
    const have = new Set(d.rows.map(x => x.title));
    const rows = (Array.isArray(r.rows) ? r.rows : []).filter(x => x && Array.isArray(x.items) && !have.has(x.title)); // (Netflix repeats some rows: each is drawn once)
    d.rows.push(...rows); d.page = Math.max(d.page + 1, Number(r.page) || 0); d.more = !!r.more;
    addRows(rows);
  } catch { growWait = Date.now() + 15000; }
  finally {
    growBusy = false;
    if (growing === g) asking(false);
    setTimeout(growCheck, 300); // (still near the foot: the next part)
  }
}
// What the buttons on our pages do.
const handlers = () => ({ play: (id, title) => begin(id, title), title: titlePage, tab: (k) => ours(k), own: () => { stopHome(); live(false); }, back: () => ours(tabNow), search: searchPage, who: openWho });
// Netflix's own search, its titles drawn as ours. The one search box at the top searches Netflix while Netflix's page is up (app.js).
let searchSeq = 0, searchShown = ''; // (the newest search wins; what is showing isn't searched for again)
export function searchNetflix(q, typing) {
  if (!here() || !page.querySelector('.nfh, .nft')) { if (!typing) toast('Sign in to Netflix to search it.'); return; }
  if (!q) { searchSeq++; if (searchShown) ours(tabNow); return; }
  if (q !== searchShown || !typing) searchPage(q);
}
async function searchPage(q) {
  const mine = ++searchSeq;
  if (!searchShown) homeWaiting('', skeletonWideCards(), q); // (while typing on, the results that are up stay until the new ones come)
  searchShown = q;
  let r = null;
  try { r = await api(`/api/netflix/search?q=${encodeURIComponent(q)}`, { timeout: 30000 }); } catch (err) { toast((err && err.message) || 'Netflix didn’t answer.'); }
  if (!here() || mine !== searchSeq) return;
  renderSearch(q, (r && r.items) || [], handlers());
  watchLoop(() => searchPage(q));
}
// Who is watching: the account's profiles (as read with its front page) in TesFlix's sheet (svcwho.js). One with a lock
// on it gets our keypad: its PIN is passed to Netflix's page, which says whether it is right, and kept nowhere. Netflix's
// own page whenever a change doesn't take; refused in one line while a film is open (its one tab).
function openWho() {
  const told = (err) => { if (err && err.status === 409) err.refused = true; if (err && err.code === 'NF_PIN') { err.wrong = true; err.message = 'That PIN isn’t right.'; } return err; };
  const change = async (p, pin) => {
    try { await api('/api/netflix/profile', { body: pin ? { id: p.id, pin } : { id: p.id }, timeout: 45000 }); return 'ok'; }
    catch (err) { if (err && err.code === 'NF_PIN_ASKED') return { pin: 4 }; if (err && err.code === 'NF_PROFILE') return null; throw told(err); }
  };
  whoSheet({ name: 'Netflix',
    list: async () => profilesNow(),
    pick: async (p) => (p.on ? 'same' : p.locked ? { pin: 4 } : change(p, '')),
    pin: (p, digits) => change(p, digits),
    own: () => { stopHome(); live(false); },
    done: (p) => { toast(`Watching as ${p.name}`); if (here()) ours('home', true); }, // (another person's rows: nothing kept from the last one)
  });
}
// A title's own page: what it is, and for a show its seasons and episodes.
async function titlePage(id) {
  let t = null;
  try { t = await api(`/api/netflix/title/${encodeURIComponent(id)}`, { timeout: 30000 }); } catch (err) { toast((err && err.message) || 'Netflix didn’t say what that is.'); return; }
  if (!here() || !t) return;
  renderTitle(t, { play: (id) => begin(id, t.title) }); // (a sheet over the page it was chosen from, which is still there when it is closed)
}
// While one of our pages is up: the player's clock is kept to Netflix's, and when the player
// is closed the film is stopped and the page drawn again (what was watched has changed it).
function watchLoop(again) {
  clearTimeout(timer);
  const poll = async () => {
    if (!here()) return;
    const closed = !$('player') || $('player').hidden;
    if (watching && closed && !starting) {
      watching = false;
      await api('/api/netflix/leave', { body: {} }).catch(() => {});
      if (here()) again();
      return;
    }
    if (watching && !closed && Date.now() - asked > 2400) { asked = Date.now(); try { netflixSync(await api('/api/netflix/playing')); } catch {} }
    timer = setTimeout(poll, 300);
  };
  timer = setTimeout(poll, 300);
}
// A title is started: Netflix opens it on the server, and the vehicle's player takes it from there.
// (Also for a title picked elsewhere, by its id: a phone, Up Next, a following screen's "Play for everyone": see
// openPlayer. That one replaces a film playing here, as it does for any other source.) A following screen at Choose is
// asked "Play where?" first (public/follow.js); `justHere`: answered already.
export const playNetflix = (id, justHere = false) => begin(id, '', justHere, true);
async function begin(id, title = '', justHere = false, byId = false) {
  if (takeTile('netflix', id, { title })) return; // (adding tiles to a multi-view: added, not opened here. public/mvadd.js)
  if (starting || (watching && !byId)) return;
  if (!justHere && askWhere('video', { sk: 'netflix', id: String(id), title }, () => begin(id, title, true, byId))) return;
  starting = true; watching = true; armed = false;
  try {
    if (!(await mayPlay('netflix', title))) { watching = false; return; } // (playing on another of the person's screens: asked first, public/takeover.js)
    stopMusic(); // (the person's one sound card on the server is Netflix's from here)
    stopHome(); // (the page under the player stops turning its hero over while a film plays)
    await api('/api/netflix/open', { body: { id: String(id) } }); openPlayer('netflix', 'film');
    // (Left when its player closes or goes on to another source, wherever the screen is: a title started by id from a phone,
    // Up Next or Play here was left only from Netflix's page of ours, and played on in its tab until it was put away. That page's loops do it while it is up.)
    leaveOnClose('netflix', { watching: () => watching, starting: () => starting, pageOwns: () => here() && !!page.querySelector('.nfh, .nf'), showing: () => (current ? current.sk : ''),
      leave: async () => { watching = false; await api('/api/netflix/leave', { body: {} }).catch(() => {}); } });
  }
  catch (err) { watching = false; toast((err && err.message) || 'Netflix didn’t open that.'); }
  finally { starting = false; }
}

async function live(signingIn) {
  // Signing in on this screen brings Netflix's page to the front of the person's hidden Chrome: asked first if another of
  // their screens plays one (public/takeover.js). Not now: back to the code for a phone.
  if (signingIn && !(await maySignIn('netflix').catch((err) => { toast(err.message); return false; }))) { if (here()) showNetflix(); return; }
  if (!here()) return;
  // Netflix's own page makes sound (its previews): whatever else was playing stops (music, a video put away small).
  stopMusic();
  if (current && current.sk !== 'netflix') closePlayer(true);
  // A page of the app like any other: the top bar and the dock stay, Netflix's picture between them.
  chrome(true, 'netflix');
  page.innerHTML = `<div class="nf fade-in">
      <div class="nf-screen"><canvas id="nf-pic" width="1280" height="720" tabindex="0" aria-label="Netflix"></canvas><input class="nf-type" id="nf-type" type="text" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" aria-label="Type into Netflix" hidden><div class="nf-wait" id="nf-wait">${waitLine('Starting Netflix…')}</div></div>
      <div class="nf-bar">
        <button class="btn" id="nf-watch" type="button" hidden>Watch here</button>
        <button class="btn ghost" type="button" data-nf="back">Back</button>
        <button class="btn ghost" type="button" data-nf="home">Netflix home</button>
        <button class="btn ghost" type="button" id="nf-ours">TesFlix view</button>
        <span class="grow"></span>
        <button class="btn ghost" type="button" id="nf-out">Forget sign-in</button>
      </div>
    </div>`;
  armed = true;
  connect();
  const watch = $('nf-watch');
  watch.onclick = () => startWatching();
  for (const b of document.querySelectorAll('[data-nf]')) b.onclick = () => view && view.send({ t: b.dataset.nf });
  $('nf-ours').hidden = !!signingIn;
  $('nf-ours').onclick = () => { closeNetflix(); showNetflix(); };
  $('nf-out').onclick = async () => { closeNetflix(); await api('/api/netflix/signout', { body: {} }).catch(err => toast(err.message)); await reloadSession().catch(() => {}); toast('Netflix sign-in forgotten'); goTo('#/settings/sources'); };
  const poll = async () => {
    if (!here()) return;
    // While the player is up this page waits; it comes back when the player is closed.
    if (!$('player') || $('player').hidden) {
      if (watching) { watching = false; connect(); await api('/api/netflix/leave', { body: {} }).catch(() => {}); if (!here()) return; } // (the player was closed: the film is stopped and Netflix is back where it was opened from)
      if (signingIn) { try { const s = await api('/api/netflix/status'); if (s.signedIn) return signedInNow(); } catch {} } // (signing in on this screen: done the moment Netflix lets them in)
      try {
        const s = await api('/api/netflix/playing');
        watch.hidden = !(s.watch && s.has);
        // A film that starts playing goes straight to the player (picture and sound). Closed, it
        // waits paused with "Watch here"; pressing play on Netflix's own page opens the player again.
        if (!s.watch) armed = true; // (only leaving the film's page makes the next film open by itself: a film closed with ✕ stays closed)
        else if (armed && s.has && !watching) { armed = false; startWatching(); }
      } catch {}
    }
    else if (watching && Date.now() - asked > 2400) { asked = Date.now(); try { netflixSync(await api('/api/netflix/playing')); } catch {} } // (the player is up: its clock is kept to Netflix's)
    timer = setTimeout(poll, watching ? 300 : 2500); // (watching: looked at often, so closing the player is answered at once)
  };
  timer = setTimeout(poll, 2000);
}

function connect() {
  if (view) view.close();
  const nfpic = $('nf-pic');
  if (!nfpic) return;
  view = attach({ pic: nfpic, type: $('nf-type'), url: `${viewUrl()}?car=${encodeURIComponent(hooks.carId() || '')}`, sound: true, fill: true, // (car: not while another screen plays one, lib/players.js)
    onFirst: () => { if ($('nf-wait')) $('nf-wait').remove(); },
    // A film's page has come up: the player takes over at once, before Netflix's own controls are seen for long.
    onPage: (w) => { if (!w) armed = true; else if (armed && !watching && here()) { armed = false; startWatching(); } },
    onClose: () => { if (!watching) view = null; } });
}

// Hand the film to the vehicle's player: stop the live picture (the player's own stream keeps
// Netflix busy), then open the player on the Netflix film stream. Closing the player (its ✕)
// brings this page back, and Netflix is paused so it isn't left playing to nobody.
function startWatching() {
  watching = true; armed = false;
  if (view) { view.close(); view = null; } // (keep the poll running: it brings this page back when the player closes)
  openPlayer('netflix', 'film');
}
