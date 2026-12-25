// The vehicle's own pages, for a guest: a follower at Choose (a device joined by code, or a signed-in following screen)
// browsing over its picture (public/choose.js opens `/?choose=…`). They are the same pages, drawn from the main screen's
// person; what differs is here. Nothing plays on this device: whatever would play is played on the main screen, for
// everyone, or added to its Up Next. No Settings, profiles, sign-ins or Browser; of games, those it may start (showGuestGames). This page isn't a screen of its own
// (it never connects as one), and leaves nothing in this browser's storage. What a guest may ask is the server's to say
// (lib/remote.js CHOOSER); a page or button is left out here because it would be refused, not to refuse it.
import { $, CHOOSE, chooseUrl, enc, esc, goTo, nav, routeNow } from './util.js';
import { api, session, sized, sources, toast, view } from './core.js';
import { card, epCode, offered, playHref, skeletonRows } from './cards.js';
import { HELD, backdrop, chrome } from './app.js';
import { QUEUE_AT, closeSheet, guestQueue } from './phones.js';
import { handedFrom, handedShuffled } from './playlist.js';
import { serviceOf } from './services.js';

const PLUS = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"></path></svg>';
const mainName = () => (session.chooser && session.chooser.main) || 'the vehicle';

// ---- Back to the picture ------------------------------------------------------------------------
let events = null, over = false;
/** `why`: 'picture', 'picked' (played for everyone) or 'level' (may no longer choose: the page underneath says so). */
function toPicture(why) {
  if (!$('sheet').hidden) closeSheet();
  if (window.parent !== window) window.parent.postMessage({ tc: 'picture', why }, location.origin);
  else location.href = CHOOSE === 'watch' ? '/watch' : '/';
}
export function chooseEnded() {
  if (over) return;
  over = true;
  if (events) { events.close(); events = null; }
  toPicture('level');
}

// ---- Starting -----------------------------------------------------------------------------------
let state = {}, chosen = null;
export async function startGuest(route, changed) {
  if (!session.authed) return chooseEnded();
  document.body.classList.add('guest');
  $('guest-name').textContent = `Choosing for ${mainName()}`;
  $('guest-pill').hidden = $('guest-back').hidden = false;
  $('guest-back').onclick = () => toPicture('picture');
  nav.take = take;
  listen(changed);
  api('/api/remote/session').then(s => { state = s.state || {}; guestQueue(s.queue || []); drawGameNow(); }).catch(() => {});
  route();
}
function listen(changed) {
  events = new EventSource(chooseUrl('/api/remote/events'));
  const on = (type, fn) => events.addEventListener(type, (e) => { let d = null; try { d = JSON.parse(e.data); } catch {} fn(d || {}); });
  on('state', (s) => {
    const was = state; state = s;
    drawGameNow();
    // (Another guest's pick, said as it starts. This one's own takes it back to the picture.)
    const c = chosen && Date.now() - chosen.at < 20e3 ? chosen : null;
    if (c && s.title && `${s.sk}/${s.id}/${s.title}` !== `${was.sk}/${was.id}/${was.title}`) { chosen = null; if (c.by !== (session.chooser || {}).name) toast(`${c.by} chose ${s.title}`); }
  });
  on('chosen', (d) => { chosen = { by: String(d.by || ''), at: Date.now() }; });
  on('queue', (q) => guestQueue(Array.isArray(q) ? q : []));
  on('settings', () => changed()); // (a source or library added or removed there)
  on('kicked', chooseEnded);
  events.onerror = () => {
    if (!events || events.readyState !== EventSource.CLOSED) return;
    events = null;
    setTimeout(() => { if (!over) api('/api/remote/session').then(() => listen(changed), () => { if (!over) setTimeout(() => { if (!over && !events) listen(changed); }, 5000); }); }, 3000); // (refused: still at Choose? If not, back to the picture)
  };
}

// ---- Which pages --------------------------------------------------------------------------------
/** YouTube's tabs a guest has (not the person's history, nor Shorts, which play in a player here). */
export const GUEST_YT = ['home', 'subs', 'library'];
const PAGES = new Set(['', 'search', 'tv', 'lib', 'coll', 'show', 'movie', 'album', 'artist', 'mpl', 'pod', 'stremio', 'twitch', 'yt', 'netflix', 'prime', 'appletv', 'w', 'games']);
export function guestMay(hash) {
  const p = String(hash || '').replace(/^#\/?/, '').split('/');
  if (p[0] === 'yt') return !p[1] || p[1] === 'pl' || p[1] === 'search' || GUEST_YT.includes(p[1]);
  if (p[0] === 'games') return !!session.games && !p[1];
  return PAGES.has(p[0]) && !(p[0] === 'search' && p[1] === '@twitch');
}
/** The service a page belongs to, when a guest has its rows (showGuestService) in place of the service's own page. */
export const guestService = (parts) => (['netflix', 'prime', 'appletv', 'twitch'].includes(parts[0]) ? parts[0] : parts[0] === 'w' && parts[1] ? parts[1] : '');
/** The services searched beside the person's sources (their search is their own page's, which a guest hasn't). */
export const guestSearched = () => ['prime', 'appletv'].filter(id => session[id]).map(id => ({ id, kind: id }));

let waitTimer = null;
/** A service's Home as rows, as its phone pages have them (/api/src/<service>/home). `tab`: Prime Video's (Movies, TV …). */
export async function showGuestService(id, tab = '', tries = 0) {
  clearTimeout(waitTimer);
  const here = routeNow(), name = (serviceOf(id) || {}).name || (sources().find(s => s.id === id) || {}).name || 'This';
  if (id !== 'prime') tab = '';
  if (!tries) { chrome(true, id); backdrop(HELD); view.innerHTML = `<div class="lib-head"><h1>${esc(name)}</h1></div>${skeletonRows(3)}`; }
  const h = await api(`/api/src/${enc(id)}/home${tab ? `?tab=${enc(tab)}` : ''}`);
  if (routeNow() !== here) return;
  const rows = [...((h.continue || []).length ? [{ title: 'Continue watching', items: h.continue }] : []), ...(h.browse || [])].filter(r => r.items && r.items.length);
  // (Its page on the server isn't ready, or a title is opening there: asked again for a while.)
  if (!rows.length && h.wait && tries < 12) { waitTimer = setTimeout(() => { if (routeNow() === here && !over) showGuestService(id, tab, tries + 1).catch(() => {}); }, 3000); return; }
  const on = h.tab || tab, tabs = Array.isArray(h.tabs) && h.tabs.length > 1 ? `<nav class="chips lib-tabs" aria-label="${esc(name)}">${h.tabs.map(([k, l]) => `<a class="chip${k === on ? ' on' : ''}" href="#/prime/${enc(k)}">${esc(l)}</a>`).join('')}</nav>` : '';
  view.innerHTML = `<div class="lib-head"><h1>${esc(name)}</h1>${tabs}</div>${rows.map(r => `<h2>${esc(r.title)}</h2><div class="row">${r.items.map(i => card(i, true)).join('')}</div>`).join('')
    || `<p class="muted">${esc(name)} ${h.wait ? 'isn’t ready yet. Try again in a moment.' : 'has nothing to show right now.'}</p>`}`;
}

// ---- Games --------------------------------------------------------------------------------------
// The games the vehicle's person can play on their consoles and cloud services (lib/guestgames.js: no PC), started on the
// vehicle, whose controller plays them; and the one running there, whoever started it, with Stop.
const GAME_ON = { pc: 'Gaming PC', ps: 'PlayStation', xhome: 'Xbox', xbox: 'Xbox Cloud', gfn: 'GeForce NOW' };
export async function showGuestGames() {
  chrome(true, 'games'); backdrop(HELD);
  view.innerHTML = `<div class="lib-head"><h1>Games</h1></div>${skeletonRows(1)}`;
  const { consoles, rows } = await api('/api/remote/games');
  if (routeNow() !== '#/games') return;
  const one = (kind, g, art, sub) => `<button class="card g-card" type="button" data-gg="${esc(kind)}" data-id="${esc(g.id)}" data-name="${esc(g.name)}"${g.art ? ` data-art="${esc(g.art)}"` : ''}>
    <div class="art g-art${art}">${g.art ? `<img src="${esc(g.art)}" alt="" loading="lazy" data-onerr="remove">` : ''}<span class="g-name" aria-hidden="true">${esc(g.name)}</span></div><span class="t">${esc(g.name)}</span>${sub ? `<span class="s">${esc(sub)}</span>` : ''}</button>`;
  const grid = (title, cards) => (cards.length ? `<h2>${esc(title)}</h2><div class="gg-grid">${cards.join('')}</div>` : '');
  view.innerHTML = `<div class="lib-head"><h1>Games</h1></div><div class="gg-now" id="gg-now" hidden></div>${
    grid('Consoles', consoles.map(c => one(c.kind, c, c.kind === 'ps' ? ' g-ps' : ' g-xb', c.sub)))}${rows.map(r => grid(r.name, r.games.map(g => one(r.kind, g, '', '')))).join('')
    || (consoles.length ? '' : '<p class="muted">No games to start right now. Try again in a moment.</p>')}`;
  view.querySelectorAll('[data-gg]').forEach(b => { b.onclick = () => askGame(b.dataset); });
  drawGameNow();
}
let gameNow = '';
function drawGameNow() {
  const el = $('gg-now');
  if (!el) return;
  const on = state.view === 'game', key = on ? `${state.kind}/${state.title || ''}` : '';
  if (!on) { el.hidden = true; gameNow = ''; return; }
  if (!el.hidden && key === gameNow) return;
  gameNow = key;
  el.innerHTML = `<div><b>${esc(`${mainName()} is playing ${state.title || 'a game'}`)}</b><span>${esc(GAME_ON[state.kind] || 'Game')}</span></div><button class="btn ghost" type="button">Stop</button>`;
  el.hidden = false;
  el.querySelector('button').onclick = askStop;
}
function askGame({ gg, id, name, art }) {
  const now = state.title && ['player', 'music', 'game'].includes(state.view) ? `${state.title} is playing now.` : '';
  sheet(`<div class="item-sheet"><div class="is-head">${art ? `<img src="${esc(art)}" alt="" class="wide">` : ''}<div><b>${esc(name)}</b><span>${esc(GAME_ON[gg] || '')}</span></div></div>
    <button class="btn block" type="button" data-g="play">Play on ${esc(mainName())}</button>
    <button class="btn ghost block is-cancel" type="button" data-g="cancel">Cancel</button>
    <p class="muted guest-where">${esc([now, `Played with ${mainName()}’s controller.`].filter(Boolean).join(' '))}</p></div>`,
  (g) => { if (g === 'play') send('game', { kind: gg, id }); });
}
// (Asked first: whoever plays may not have saved. It names the game: another started meanwhile isn't stopped.)
function askStop() {
  const { kind, title } = state;
  sheet(`<div class="item-sheet"><div class="is-head"><div><b>${esc(`Stop ${title || 'the game'}?`)}</b><span>Anything not saved may be lost</span></div></div>
    <button class="btn block" type="button" data-g="stop">Stop</button><button class="btn ghost block is-cancel" type="button" data-g="cancel">Cancel</button></div>`,
  async (g) => {
    if (g !== 'stop') return;
    try { await api('/api/remote/cmd', { body: { type: 'stop', view: 'game', kind, title } }); } catch (err) { if (err.message !== 'signed out') toast(err.message); }
  });
}

// ---- Picking ------------------------------------------------------------------------------------
// The last thing pressed: a button that says it plays does so at once; a card is asked about first (Play for everyone, or
// Up Next), since a tap on one in passing would change what everyone is watching.
let pressed = null;
if (CHOOSE) document.addEventListener('click', (e) => {
  pressed = e.target.closest ? e.target.closest('a, button') : null;
  const n = pressed && pressed.dataset.guestNext;
  if (n !== undefined && n !== null && offered.has(n)) { e.preventDefault(); addNext(offered.get(n)); }
}, true);
const saidSo = () => !!pressed && pressed.matches('.btn, .sd-play');

const dec = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
/** Every move asks here first (util.js nav.take): one to a player is a pick, and one to a page a guest hasn't goes nowhere. */
function take(to) {
  const m = /^#\/play\/([^/]+)\/(.+)$/.exec(to);
  if (!m) return !guestMay(to);
  const sk = dec(m[1]), id = dec(m[2]), it = offered.get(to) || { sk, id, title: '' };
  const list = sk === 'youtube' ? handedFrom(id) : '';
  const p = { type: 'play', body: { sk, id, ...(list ? { list, ...(handedShuffled(id) ? { shuffle: true } : {}) } : {}) } };
  if (saidSo()) send(p.type, p.body); else ask(it, p);
  return true;
}
/** Music (public/follow.js askWhere): an album, artist or playlist is played through from the song picked; a song elsewhere, alone. */
export function guestMusic({ list, i = 0, shuffle = false }) {
  const m = /^#\/(album|artist|mpl)\/([^/]+)\/(.+)$/.exec(routeNow()), t = list[i];
  const p = { type: 'music', body: m ? { from: m[1], sk: dec(m[2]), id: dec(m[3]), i: shuffle ? 0 : i, ...(shuffle ? { shuffle: true } : {}) } : t ? { from: 'track', sk: t.sk, id: String(t.id) } : null };
  if (!p.body) return;
  if (saidSo() || !t) send(p.type, p.body); else ask(t, p);
}
/** Up Next's "Play now". True once it went. */
export const pickNow = (q) => send(q.music ? 'music' : 'play', q.music ? { from: q.music, sk: q.sk, id: q.id } : { sk: q.sk, id: q.id });

let sending = false;
async function send(type, body) {
  if (sending) return false; // (pressed twice: once)
  sending = true;
  try { await api('/api/remote/cmd', { body: { type, ...body } }); toPicture('picked'); return true; }
  catch (err) { if (err.code === 'IN_USE' && err.inUse) inUse(type, body, err.inUse); else if (err.message !== 'signed out') toast(err.message); return false; }
  finally { sending = false; }
}
// One player a person (lib/players.js): another of their screens has the service. Asked here, as a phone asks it.
function inUse(type, body, u) {
  const said = u.signin ? `${u.screen} is signing in to ${u.svc}` : `${u.svc} is playing on ${u.screen}`; // (as public/takeover.js says it)
  if (u.locked) return toast(`${said}. ${u.screen} has the controls.`);
  sheet(`<h2 class="where-h">${esc(said)}</h2>${u.title ? `<p class="take-t">${esc(u.title)}</p>` : ''}
    <div class="where-list"><button class="btn block" type="button" data-g="take">${esc(`Play on ${u.here || mainName()}`)}</button><button class="btn ghost block" type="button" data-g="cancel">Cancel</button></div>`,
  (g) => { if (g === 'take') send(type, { ...body, over: u.n }); });
}

const nameOf = (it) => it.name || (it.type === 'episode' && it.grandparent) || it.title || 'Play this?';
const lineOf = (it) => (it.type === 'episode' ? [epCode(it), it.title].filter(Boolean).join(': ') : it.type === 'track' ? it.artist || '' : it.name ? (it.now && it.now.title) || 'Live channel' : it.channel || it.sub || (it.year ? String(it.year) : ''));
const picOf = (it) => it.logo && it.name ? it.logo : it.type === 'track' ? it.cover || it.thumb : it.type === 'episode' || it.type === 'video' ? it.thumb || it.art : it.poster || it.thumb || it.art;
function ask(it, p) {
  const pic = picOf(it), wide = it.type === 'episode' || it.type === 'video', square = !!it.name || it.type === 'track';
  const now = state.title && ['player', 'music', 'game'].includes(state.view) && !(state.sk === it.sk && String(state.id) === String(it.id)) ? `${state.title} is playing now.` : '';
  sheet(`<div class="item-sheet"><div class="is-head">${pic ? `<img src="${sized(pic, wide ? 320 : 200, wide ? 180 : square ? 200 : 300)}" alt="" class="${wide ? 'wide' : square ? 'square' : ''}">` : ''}<div><b>${esc(nameOf(it))}</b><span>${esc(lineOf(it))}</span></div></div>
    <button class="btn block" type="button" data-g="play">Play for everyone</button>
    <button class="btn ghost block" type="button" data-g="next">${PLUS}Add to Up Next</button>
    <button class="btn ghost block is-cancel" type="button" data-g="cancel">Cancel</button>
    <p class="muted guest-where">${esc([now, `Plays on ${mainName()}.`].filter(Boolean).join(' '))}</p></div>`,
  (g) => { if (g === 'play') send(p.type, p.body); else if (g === 'next') addNext(it); });
}
function sheet(html, done) {
  const c = $('sheet-card');
  c.classList.add('compact');
  c.innerHTML = html;
  c.onclick = (e) => { const b = e.target.closest('[data-g]'); if (!b) return; closeSheet(); done(b.dataset.g); };
  $('sheet').hidden = false;
  c.querySelector('[data-g]').focus({ focusVisible: false });
}
async function addNext(it) {
  const pic = it.type === 'track' ? it.cover || it.thumb : it.name ? it.logo : it.type === 'episode' ? it.thumb || it.art : it.art || it.thumb || it.poster;
  try {
    await api(QUEUE_AT, { body: { op: 'add', sk: it.sk, id: String(it.id), title: String(it.name || nameOf(it)).slice(0, 200), sub: String(lineOf(it)).slice(0, 200), thumb: pic && pic.startsWith('/api/src/') ? pic : '', ...(it.name || it.live ? { live: true } : {}), ...(it.type === 'track' ? { music: 'track' } : {}) } });
    toast('Added to Up Next');
  } catch (err) { if (err.message !== 'signed out') toast(err.code === 'QUEUED' ? 'Already in Up Next' : err.message); }
}

// ---- On the pages -------------------------------------------------------------------------------
/** Beside a Play button (Home's billboard, a title's page). */
export const nextBtn = (it) => `<button class="btn ghost" type="button" data-guest-next="${esc(playHref(it))}">${PLUS}Add to Up Next</button>`;
export const whereLine = () => `<p class="muted guest-where">${esc(`Plays on ${mainName()}. Whoever is at its screen can stop it.`)}</p>`;
