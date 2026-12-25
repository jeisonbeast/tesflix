// Disney+, HBO Max, Prime Video, Paramount+, Hulu, Crunchyroll and Apple TV (lib/webservices.js), each played as Netflix is
// (netflix.js). Signed out: a QR code, and the phone that scans it signs in on a form of ours (web-phone.js), or
// signing in on the live picture here; a screen with a keyboard of its own gets that form in the card instead. Signed in: the service's rows in TesFlix's own design, and the service's
// own page (a live picture of it, in a Chrome on the server) for anything they don't cover. A film that starts
// is handed to the vehicle's own player.
import { $, esc, goTo, isTesla, leaveOnClose as watchClose, routeNow } from './util.js';
import { HELD, backdrop, chrome } from './app.js';
import { api, dropHome, hooks, refreshing, reloadSession, signedOutBy, toast, view as page } from './core.js';
import { playShorts } from './shorts.js';
import { closePlayer, current, netflixSync, openPlayer, webNext } from './playback.js';
import { readyLine, setupPage, waitLine } from './setup.js';
import { attach } from './netflix-view.js';
import { heroTurns } from './netflix-home.js';
import { fitMeta } from './billboard.js';
import { skeletonWideCards } from './cards.js';
import { stopMusic } from './music.js';
import { mayPlay, maySignIn } from './takeover.js';
import { askWhere } from './follow.js';
import { serviceOf } from './services.js';
import { SD_LINE, formHtml, formParts, newDevice, ownForm, renewQr, signinUrl } from './signin-form.js';
import { takeTile } from './mvadd.js';
import { whoButton, whoSheet } from './svcwho.js';

let svc = '', view = null, timer = null, watching = false, armed = true, asked = 0, starting = false, tabNow = 'home', tabs = [], noPhone = false;
let me = null; // who is watching the service, as it last said ({name, pic}: its status, a pick in the sheet)
const keptPages = new Map(); // `${service}|${tab}` -> {at, data}
const base = (id) => `/api/web/${id}`;
const nameOf = (id) => (serviceOf(id) || {}).name || id;
const here = () => !!svc && routeNow() === `#/w/${svc}`;
const viewUrl = (id) => `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${base(id)}/view?car=${encodeURIComponent(hooks.carId() || '')}`; // (car: not while another screen plays one, lib/players.js)
const opts = { close: '#/settings/sources' };

export function closeWeb() { clearTimeout(timer); if (view) { view.close(); view = null; } }
async function signedInNow() {
  closeWeb();
  await reloadSession().catch(() => {});
  toast(`Signed in to ${nameOf(svc)}. It’s in Watch now.`);
  goTo('#/settings/sources');
}

export async function showWeb(id, onScreen) {
  const s = serviceOf(id);
  if (!s || !s.web) return goTo('#/settings/sources');
  if (svc !== id) { watching = false; armed = true; tabNow = 'home'; tabs = []; me = null; }
  svc = id;
  const name = s.name, sd = s.sd ? ` <span class="nf-sd">${SD_LINE}</span>` : ''; // (one line under the form with the new-device one)
  chrome(false);
  backdrop(HELD);
  closeWeb();
  setupPage(`<div class="sc-body sc-center">${waitLine(`Getting ${esc(name)} ready…`)}</div>`, { ...opts, narrow: true });
  let st;
  try { st = await api(`${base(id)}/status`); } catch (err) { st = { available: false, error: err.message }; }
  if (!here()) return;
  if (!st.available && st.soon) { // (the server was just updated or restarted: said, and waited for here; the page carries on by itself, as Netflix's does)
    setupPage(`<div class="sc-body sc-center"><h1>${esc(name)}</h1>${readyLine()}</div>`, { ...opts, narrow: true });
    for (let i = 0; i < 100 && here() && !st.available && st.soon; i++) { await new Promise(r => setTimeout(r, 3000)); try { st = await api(`${base(id)}/status`); } catch {} }
    if (!here()) return;
  }
  if (!st.available) {
    setupPage(`<div class="sc-body sc-center"><h1>${esc(name)}</h1><p class="muted">${esc(st.soon ? `${name} still isn’t ready. The server’s log says why.` : st.error || `${name} isn’t in this build of TesFlix.`)}</p><button class="btn-s" id="w-again">Try again</button></div>`, { ...opts, narrow: true });
    $('w-again').onclick = () => showWeb(id, onScreen);
    return;
  }
  if (Array.isArray(st.tabs)) tabs = st.tabs;
  if (st.me) me = (me && me.name === st.me.name && !st.me.pic) ? me : st.me; // (a picture known here is kept for the same profile)
  noPhone = st.phone === false;
  if (onScreen) return live(!st.kept && !st.signedIn);
  if (st.kept || st.signedIn) return ours();
  if (st.phone === false) return live(true); // (its sign-in can't be typed from a phone: on the live picture it is)
  let r;
  try { r = await api(`${base(id)}/pair`, { body: {} }); }
  catch (err) { setupPage(`<div class="sc-body sc-center"><h1>Couldn’t start the sign-in</h1><p class="err">${esc(err.message)}</p></div>`, { ...opts, narrow: true }); return; }
  if (!here()) return;
  // A screen with a keyboard of its own (anything but the vehicle: util.js isTesla): the form a phone gets from the QR
  // code, here in the card (signin-form.js). The service's own page stays a tap away, for a step the form can't show.
  if (!isTesla) {
    setupPage(`<div class="sc-body">
        <h1 id="w-title">${signedOutBy(id) ? `${esc(name)} signed you out` : `Sign in to ${esc(name)}`}</h1>
        ${formHtml('w')}
        <p class="muted nf-note">${esc(newDevice(name))}${sd}</p>
        <button class="btn ghost nfp-alt" id="w-here" type="button">Use ${esc(name)}’s page</button>
      </div>`, { ...opts, narrow: true });
    $('w-here').onclick = () => showWeb(id, true);
    ownForm({ el: formParts('w'), url: signinUrl(id, r.code), name, title: $('w-title').textContent, done: () => { if (here()) signedInNow(); },
      stuck: `${name} didn’t move on. Check what you typed, or use ${name}’s page.`, again: () => { if (here()) showWeb(id); } });
    return;
  }
  setupPage(`<div class="sc-qr"><div class="qr">${r.qr}</div></div>
    <div class="sc-body">
      <h1>${signedOutBy(id) ? `${esc(name)} signed you out` : `Sign in to ${esc(name)}`}</h1>
      <ol class="sc-steps">
        <li><span>1</span>Scan the code with your phone</li>
        <li><span>2</span>Sign in on the form there</li>
      </ol>
      ${waitLine('Waiting for your phone…')}
      <p class="muted nf-note">${esc(newDevice(name))}${sd}</p>
      <button class="btn ghost" id="w-here" type="button">Sign in on this screen</button>
    </div>`, opts);
  $('w-here').onclick = () => showWeb(id, true);
  renewQr(page.querySelector('.sc-qr .qr'), r.expiresIn, () => api(`${base(id)}/pair`, { body: {} }), () => here() && svc === id && !view);
  const poll = async () => {
    if (!here() || view) return;
    try { const s2 = await api(`${base(id)}/status`); if (s2.signedIn) return signedInNow(); } catch {}
    timer = setTimeout(poll, 3000);
  };
  timer = setTimeout(poll, 3000);
}

// ---- The service's rows in TesFlix's own design ----
function head(tab) {
  const name = nameOf(svc);
  return `<div class="lib-head nfh-head"><h1>${esc(name)}</h1>
  ${tabs.length > 1 ? `<nav class="chips lib-tabs" aria-label="${esc(name)}">${tabs.map(t => `<button class="chip${t.k === tab ? ' on' : ''}" type="button" data-w-tab="${esc(t.k)}"${t.k === tab ? ' aria-current="page"' : ''}>${esc(t.l)}</button>`).join('')}</nav>` : ''}
  <span class="grow"></span>
  <button class="chip" type="button" data-w-own>${esc(name)}’s page</button>${whoButton(me, 'data-w-who')}</div>`;
}
const tile = (t) => `<a class="card${t.tall ? '' : ' wide'} nfh-card${svc === 'xcom' ? ' wv-post' : ''}" href="#/w/${esc(svc)}" data-w-play="${esc(t.id)}"${t.file ? ' data-w-file="1"' : ''} aria-label="${esc(t.title)}">
  <div class="art">${t.art ? `<img loading="lazy" src="${esc(t.art)}" alt="">` : `<span class="noart">${esc(t.title)}</span>`}${t.live ? '<span class="live-tag">LIVE</span>' : ''}${t.at > 0 && t.len > 0 ? `<div class="prog"><i data-w="${Math.min(100, t.at / t.len * 100)}"></i></div>` : ''}</div>
  ${t.sub ? `<div class="t">${esc(t.title)}</div><div class="s">${esc(t.sub)}</div>` : t.title ? `<div class="s">${esc(t.title)}</div>` : ''}</a>`;
function wire(root) {
  root.addEventListener('click', (e) => {
    const p = e.target.closest('[data-w-play]'), t = e.target.closest('[data-w-tab]'), o = e.target.closest('[data-w-own]'), c = e.target.closest('[data-w-cat]'), g = e.target.closest('[data-w-pg]');
    const hp = e.target.closest('[data-w-hplay]');
    if (hp) { e.preventDefault(); playHero(heroNow[Number(hp.dataset.wHplay)]); return; }
    if (e.target.closest('[data-w-who]')) { e.preventDefault(); openWho(); return; }
    if (g) { e.preventDefault(); turn(g.closest('.wv-paged'), Number(g.dataset.wPg)); return; }
    if (!p && !t && !o && !c) return;
    e.preventDefault();
    if (p) { goOnFrom(p); if (p.dataset.wFile) playFile(p.dataset.wPlay, p); else begin(p.dataset.wPlay, p.getAttribute('aria-label') || ''); }
    else if (c) ours(tabNow, false, c.dataset.wCat);
    else if (t) ours(t.dataset.wTab);
    else live(false);
  });
}
function waiting(tab, q) {
  page.innerHTML = `<div class="nfh wv">${head(q ? '' : tab)}<h2>&nbsp;</h2><div class="row">${skeletonWideCards()}</div></div>`;
}
function render(data, tab, cat = '') {
  // The page's own categories (Featured, Action/Adventure, Comedy…), and a page that is one long list of titles as a grid, as the service shows them.
  const chips = Array.isArray(data.chips) && data.chips.length > 1 ? `<nav class="chips wv-cats" aria-label="Categories">${data.chips.map(c => `<button class="chip${(cat ? c.label === cat : c.on) ? ' on' : ''}" type="button" data-w-cat="${esc(c.label)}">${esc(c.label)}</button>`).join('')}</nav>` : '';
  const rows = data.grid ? `<div class="nfh-grid">${data.rows[0].items.map(tile).join('')}</div>`
    : data.rows.map(r => r.items.length > LONG_ROW ? paged(r)
      : `${r.title ? `<h2>${esc(r.title)}</h2>` : ''}<div class="row">${r.items.map(tile).join('')}</div>`).join('');
  page.innerHTML = `<div class="nfh wv fade-in">${head(tab)}${heroHtml(data.heroes)}${chips}${rows}</div>`;
  wire(page.querySelector('.wv'));
  page.querySelectorAll('.wv-paged').forEach(p => turn(p, 0));
  if (spinner) spinner.stop();
  spinner = heroNow.length > 1 ? heroTurns(page.querySelector('.wv .nfh-hero'), heroNow.length) : null;
  fitMeta(page);
}
// The page's big title carousel (its hero), turning by itself as Netflix's does; Play starts the title showing.
const PLAY_ICON = '<svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.2c0-.8.9-1.3 1.6-.9l10 6.4c.6.4.6 1.3 0 1.7l-10 6.4c-.7.4-1.6-.1-1.6-.9z" fill="currentColor"></path></svg>';
let heroNow = [], spinner = null;
function heroHtml(list) {
  heroNow = Array.isArray(list) ? list.slice(0, 8) : [];
  if (!heroNow.length) return '';
  return `<section class="nfh-hero">${heroNow.map((h, i) => `<div class="nfh-slide${i ? '' : ' on'}${h.tall ? ' tall' : ''}">
    <img class="nfh-bg" src="${esc(h.art)}" alt="" decoding="async"${i ? ' loading="lazy"' : ''}>${h.tall ? `<img class="nfh-fig" src="${esc(h.art)}" alt="" decoding="async"${i ? ' loading="lazy"' : ''}>` : ''}
    <div class="nfh-shade" aria-hidden="true"></div>
    <div class="nfh-in">
      ${h.logo ? `<img class="nfh-logo" src="${esc(h.logo)}" alt="${esc(h.title)}">` : `<h2 class="nfh-name">${esc(h.title)}</h2>`}
      ${h.live ? '<span class="nfh-live">LIVE</span>' : ''}
      ${h.text ? `<p class="nfh-text">${esc(h.text)}</p>` : ''}
      <div class="nfh-btns"><button class="btn" type="button" data-w-hplay="${i}">${PLAY_ICON}Play</button></div>
    </div></div>`).join('')}
    ${heroNow.length > 1 ? `<div class="nfh-ticks">${heroNow.map((h, i) => `<button class="nfh-tick${i ? '' : ' on'}" type="button" aria-label="${esc(h.title)}"><i><b></b></i></button>`).join('')}<span class="nfh-count">1 of ${heroNow.length}</span></div>` : ''}
  </section>`;
}
// A slide whose title has no link of its own on the service's page (HBO Max's): found by its name, in any page of
// the service's already read, else by searching the service (shown, and dropped if the page is left meanwhile).
async function playHero(h) {
  if (!h) return;
  goOn = null;
  if (h.id) return h.file ? playFile(h.id) : begin(h.id, h.title);
  const want = h.title.toLowerCase(), same = (t) => String(t.title).toLowerCase() === want;
  for (const [k, { data }] of keptPages) {
    if (!k.startsWith(`${svc}|`)) continue;
    const t = [...(data.rows || []).flatMap(r => r.items), ...(data.heroes || [])].find(x => x.id && same(x));
    if (t) return begin(t.id, h.title);
  }
  const mine = ++heroSeq, from = page.querySelector('.wv');
  toast(`Finding ${h.title} on ${nameOf(svc)}\u2026`);
  let r = null;
  try { r = await api(`${base(svc)}/search?q=${encodeURIComponent(h.title)}`, { timeout: 45000 }); } catch {}
  if (mine !== heroSeq || !here() || !from || !from.isConnected) return; // (another page or title chosen meanwhile)
  const items = (r && r.items) || [], hit = items.find(same) || items[0];
  if (hit) begin(hit.id, hit.title || h.title); else toast(`${h.title} couldn\u2019t be found on ${nameOf(svc)}.`);
}
let heroSeq = 0;
// A row too long to scroll across (an A-Z list): a grid two lines high, a page at a time.
const LONG_ROW = 30;
const paged = (r) => `<div class="wv-paged"><div class="wv-pg-head"><h2>${esc(r.title || '')}</h2><span class="grow"></span>
  <button class="chip" type="button" data-w-pg="-1" aria-label="Previous page">‹</button><span class="wv-pg-at"></span><button class="chip" type="button" data-w-pg="1" aria-label="Next page">›</button></div>
  <div class="nfh-grid">${r.items.map(tile).join('')}</div></div>`;
function turn(p, by) {
  const grid = p.querySelector('.nfh-grid'), cards = [...grid.children];
  const per = Math.max(1, getComputedStyle(grid).gridTemplateColumns.split(' ').length * 2), pages = Math.ceil(cards.length / per);
  const at = Math.max(0, Math.min(pages - 1, (Number(p.dataset.at) || 0) + by));
  p.dataset.at = String(at);
  cards.forEach((c, i) => { c.hidden = i < at * per || i >= (at + 1) * per; });
  p.querySelector('.wv-pg-at').textContent = `${at + 1} / ${pages}`;
  p.querySelector('[data-w-pg="-1"]').disabled = at === 0;
  p.querySelector('[data-w-pg="1"]').disabled = at >= pages - 1;
}
async function ours(tab = tabNow, fresh = false, cat = '') {
  fresh = fresh || refreshing(); // (pulled down to refresh: public/pullrefresh.js)
  tabNow = tab; searchShown = ''; searchSeq++;
  chrome(true, svc);
  backdrop(HELD);
  const k = `${svc}|${tab}|${cat}`, had = !fresh && keptPages.get(k);
  if (had && Date.now() - had.at < 20 * 60e3) { render(had.data, tab, cat); watchLoop(() => back(() => ours(tab, false, cat))); return; }
  waiting(tab);
  let data = null;
  try { data = await api(`${base(svc)}/home?tab=${encodeURIComponent(tab)}${cat ? `&cat=${encodeURIComponent(cat)}` : ''}${fresh ? '&fresh=1' : ''}`, { timeout: 60000 }); }
  catch (err) {
    if (!here()) return;
    if (err && err.code === 'WEB_SIGNED_OUT') { await reloadSession().catch(() => {}); return showWeb(svc); }
    toast((err && err.message) || `${nameOf(svc)} didn’t answer.`);
  }
  if (!here() || tabNow !== tab) return;
  if (data && data.gate) return openWho(true); // (asking who is watching: picked in our sheet, else on its own page, then back here)
  // A list of the person's own with nothing saved in it yet (Disney+'s Watchlist): its page of ours, saying so.
  if (data && data.empty && Array.isArray(data.rows)) {
    if (Array.isArray(data.tabs)) tabs = data.tabs;
    if (spinner) { spinner.stop(); spinner = null; }
    page.innerHTML = `<div class="nfh wv fade-in">${head(tab)}<h2>Nothing in your ${esc((tabs.find(t => t.k === tab) || {}).l || 'list')} yet</h2></div>`;
    wire(page.querySelector('.wv'));
    return;
  }
  if (!data || data.own || !Array.isArray(data.rows) || !data.rows.length) {
    if (tab !== 'home') { toast(`That page of ${nameOf(svc)}’s couldn’t be read.`); return ours('home'); }
    return live(false); // (its own page, which has everything)
  }
  if (Array.isArray(data.tabs)) tabs = data.tabs;
  keptPages.set(k, { at: Date.now(), data });
  render(data, tab, cat);
  watchLoop(() => back(() => ours(tab, false, cat)));
}
// Where the page was when a title was picked: put back when the player closes.
let saved = null;
const keep = () => { saved = { y: window.scrollY, top: page.scrollTop, pages: [...page.querySelectorAll('.wv-paged')].map(p => p.dataset.at || '0') }; };
async function back(show) {
  const s = saved; saved = null;
  await show();
  if (!s || !here()) return;
  page.querySelectorAll('.wv-paged').forEach((p, i) => { p.dataset.at = s.pages[i] || '0'; turn(p, 0); });
  requestAnimationFrame(() => { window.scrollTo(0, s.y); page.scrollTop = s.top; });
}
// The one search box searches the service while its page of ours is up (app.js).
let searchSeq = 0, searchShown = '';
export function searchWeb(q, typing) {
  if (!here() || !page.querySelector('.wv')) { if (!typing) toast(`Sign in to ${nameOf(svc)} to search it.`); return; }
  if (!q) { searchSeq++; if (searchShown) ours(tabNow); return; }
  if (q !== searchShown || !typing) searchPage(q);
}
async function searchPage(q) {
  const mine = ++searchSeq;
  if (!searchShown) waiting('', q);
  searchShown = q;
  let r = null;
  try { r = await api(`${base(svc)}/search?q=${encodeURIComponent(q)}`, { timeout: 45000 }); } catch (err) { toast((err && err.message) || `${nameOf(svc)} didn’t answer.`); }
  if (!here() || mine !== searchSeq) return;
  const items = (r && r.items) || [];
  page.innerHTML = `<div class="nfh wv fade-in">${head('')}
    <h2>${items.length ? `Results for “${esc(q)}”` : `Nothing on ${esc(nameOf(svc))} for “${esc(q)}”`}</h2>
    <div class="nfh-grid">${items.map(tile).join('')}</div></div>`;
  wire(page.querySelector('.wv'));
  watchLoop(() => back(() => searchPage(q)));
}
// While one of our pages is up: the player's clock is kept to the service's, and when the player is closed the film is stopped.
function watchLoop(again) {
  clearTimeout(timer);
  const poll = async () => {
    if (!here()) return;
    const closed = !$('player') || $('player').hidden;
    if (watching && closed && !starting) {
      watching = false;
      await api(`${base(svc)}/leave`, { body: {} }).catch(() => {});
      if (here()) again();
      return;
    }
    if (watching && !closed && Date.now() - asked > 2400) { asked = Date.now(); try { const s = await api(`${base(svc)}/playing`); netflixSync(s); goOnNow(s); } catch {} }
    timer = setTimeout(poll, 300);
  };
  timer = setTimeout(poll, 300);
}
// ---- On to the next video (X's): the list one was picked from, after it ----
// Picked from a row of ours, the videos after it in that row are its Up Next, one by one as each ends (public/playback.js
// webNext: the Autoplay switch, the card in the last ten seconds). As fewer than four are left, what X's viewer has lined
// up after the one playing is added (GET .../more), so it goes on as X's own app does. Not for a title opened any other way.
const GOES_ON = new Set(['xcom']);
let goOn = null; // {svc, list: [{id, title, art, sub}], seen: Set of ids, asked}
function goOnFrom(el) {
  goOn = null;
  if (!GOES_ON.has(svc)) return;
  const row = el.closest('.row, .nfh-grid, .wv-paged') || el.parentElement;
  const tiles = [...row.querySelectorAll('[data-w-play]')], at = tiles.indexOf(el);
  const item = (t) => ({ id: t.dataset.wPlay, title: t.getAttribute('aria-label') || '', art: (t.querySelector('img') || {}).src || '', sub: ((t.querySelector('.s') || {}).textContent || '').trim(), file: !!t.dataset.wFile });
  goOn = { svc, list: tiles.slice(at + 1).map(item), seen: new Set([el.dataset.wPlay]), asked: false };
}
function goOnNow(s) {
  if (!goOn || goOn.svc !== svc || !current || current.sk !== svc) return;
  const next = goOn.list.find(x => !goOn.seen.has(x.id)) || null;
  if (goOn.list.filter(x => !goOn.seen.has(x.id)).length < 4 && !goOn.asked) {
    goOn.asked = true;
    const was = goOn;
    api(`${base(svc)}/more`).then(r => { if (goOn !== was) return; const have = new Set(was.list.map(x => x.id)); was.list.push(...((r && r.items) || []).filter(x => x && x.id && !have.has(x.id) && !was.seen.has(x.id))); }).catch(() => {});
  }
  webNext(next ? { id: next.id, title: next.title, art: next.art, name: next.sub ? (next.sub.split(' · ').find(p => !/^\d+:\d{2}|^\d+[mhd]$/.test(p)) || '') : '', go: () => goOnTo(next) } : null, s);
}
function goOnTo(next) {
  if (!goOn) return;
  goOn.seen.add(next.id); goOn.asked = false;
  begin(next.id, next.title, true, true);
}
// An X video whose own file X listed (lib/xfiles.js): played straight from that file by the vehicle's player, as X's app
// plays them (public/shorts.js, public/playback.js renderX): the row's videos with a file from the one tapped, a swipe or
// the end moving on. Without a file (read off the page) it is recorded off X's page as before.
const postOf = (id) => (/\/status\/(\d{5,25})\/video\/1$/.exec(String(id)) || [])[1] || '';
function playFile(id, el = null) {
  const post = postOf(id);
  if (!post) return begin(id, '', true, true);
  const row = el && (el.closest('.row, .nfh-grid, .wv-paged') || el.parentElement);
  const tiles = row ? [...row.querySelectorAll('[data-w-play][data-w-file]')] : [];
  const one = (t) => { const sub = ((t.querySelector('.s') || {}).textContent || '').trim(); return { id: postOf(t.dataset.wPlay), title: t.getAttribute('aria-label') || '', thumb: (t.querySelector('img') || {}).src || '', channel: sub.split(' · ').find(p => !/^\d+:\d{2}|^\d+[mhd]$/.test(p)) || '' }; };
  const list = tiles.length ? tiles.map(one) : [{ id: post, title: '' }];
  playShorts(list, Math.max(0, list.findIndex(x => x.id === post)), null, false, 'xfile');
}
/** A title picked elsewhere (a phone, Up Next, a following screen's "Play for everyone"): the service opens it, then the
 *  vehicle's player takes it (replacing a film playing here, as for any other source). */
export function playWeb(id, item, justHere = false) { svc = id; goOn = null; return begin(item, '', justHere, true); }
// A following screen at Choose is asked "Play where?" first (public/follow.js); `justHere`: answered already.
async function begin(item, title = '', justHere = false, byId = false) {
  if (takeTile(svc, item, { title })) return; // (adding tiles to a multi-view: added, not opened here. public/mvadd.js)
  if (starting || (watching && !byId)) return;
  const id = svc;
  if (!justHere && askWhere('video', { sk: id, id: String(item), title }, () => { svc = id; return begin(item, title, true, byId); })) return;
  starting = true; watching = true; armed = false;
  try {
    if (!(await mayPlay(svc, title))) { watching = false; return; } // (playing on another of the person's screens: asked first, public/takeover.js)
    if (page.querySelector('.wv')) keep();
    stopMusic();
    const r = await api(`${base(svc)}/open`, { body: { id: String(item) }, timeout: 30000 });
    if (r && r.own) { watching = false; toast('Press Play on the page to start.'); live(false); return; }
    openPlayer(svc, 'film');
    leaveOnClose(id);
  } catch (err) {
    watching = false;
    toast((err && err.message) || `${nameOf(svc)} didn’t open that.`);
    if (err && err.code === 'WEB_GATE') openWho(true); // (it asks who is watching: picked in our sheet, else on its own page, then back here)
    if (err && err.code === 'WEB_SIGNED_OUT') { await reloadSession().catch(() => {}); showWeb(svc); }
  } finally { starting = false; }
}

// Wherever the screen is when its player closes (a title started by id: a phone, Up Next, a takeover's Play here; or the
// page left with the player up), the film is left on the server, as Apple TV's is (public/appletv.js); while the service's
// page of ours is up, its own loops do it and draw the page again. Its player going on to another source leaves it too.
// A screen that lost it to another (a takeover) is answered "moved" and nothing is left (lib/players.js mayAct).
const leaveOnClose = (id) => watchClose(id, {
  watching: () => watching && svc === id, // (left already, or another service's page opened)
  starting: () => starting, pageOwns: () => here() && !!page.querySelector('.wv, .nf'), showing: () => (current ? current.sk : ''),
  leave: async () => { watching = false; await api(`${base(id)}/leave`, { body: {} }).catch(() => {}); } });

// ---- Who is watching: its own profiles in TesFlix's sheet (svcwho.js) ----
// Read off its "who is watching" page and pressed there by the server; a locked one's PIN on our keypad, typed into its
// page's boxes. A pick that took drops what was kept of its pages here and reads its Home again, as the new profile's.
// Whenever they can't be read or a pick doesn't take, its own page is shown instead. `gate`: it asked who is watching by
// itself (its Home, a title opening): put away with no pick, its own page is shown, as before the sheet.
const dropKept = (id) => { for (const k of [...keptPages.keys()]) if (k.startsWith(`${id}|`)) keptPages.delete(k); };
function openWho(gate = false) {
  const id = svc, name = nameOf(id), mine = () => here() && svc === id;
  // (Asked by itself while another sheet is up: that sheet is left as it is, and its own page shown, as before the sheet.)
  if (gate && !$('sheet').hidden) { if (mine()) live(false, true); return; }
  let onGate = gate; // (its page shows "who is watching": its own page then says to choose there, and comes back by itself)
  const told = (err) => { if (err && err.code === 'WEB_PLAYING') err.refused = true; if (err && err.code === 'WEB_PIN') err.wrong = true; return err; };
  const own = (r) => { onGate = !!r.gate; return null; };
  const ask = async (path, body) => { try { return await api(`${base(id)}/${path}`, { ...(body ? { body } : {}), timeout: 60000 }); } catch (err) { throw told(err); } };
  whoSheet({ name,
    list: async () => { const r = await ask('profiles', {}); return r.own ? own(r) : r.list; }, // (a POST: its tab goes to that page)
    pick: async (p) => { const r = await ask('profiles/pick', { name: p.name }); return r.own ? own(r) : r.pin ? { pin: r.pin } : r.ok === true ? 'ok' : null; },
    pin: async (p, digits) => { const r = await ask('profiles/pin', { pin: digits }); return r.own ? own(r) : r.ok === true ? 'ok' : null; }, // (the digits in the body alone)
    own: () => { dropKept(id); if (mine()) live(false, onGate); },
    done: (p) => { me = { name: p.name, pic: p.pic }; dropKept(id); dropHome(); toast(`Watching as ${p.name}`); if (mine()) ours('home', true); },
    // (Put away with none: its own page when it asked by itself; else its tab is put to rest and a PIN asked for forgotten.)
    dismissed: gate ? () => { if (mine()) live(false, true); } : () => { api(`${base(id)}/profiles/cancel`, { body: {} }).catch(() => {}); },
  });
}

// ---- The service's own page: a live picture of it ----
async function live(signingIn, gate) {
  const name = nameOf(svc), id = svc;
  clearTimeout(timer);
  // Signing in on this screen brings the service's page to the front of the person's hidden Chrome: asked first if another
  // of their screens plays one (public/takeover.js). Not now: back to the code for a phone, or to Sources with none.
  if (signingIn && !(await maySignIn(id).catch((err) => { toast(err.message); return false; }))) { if (here()) { if (noPhone) goTo(opts.close); else showWeb(id); } return; }
  if (!here() || svc !== id) return;
  stopMusic();
  if (current && current.sk !== id) closePlayer(true);
  chrome(true, id);
  page.innerHTML = `<div class="nf fade-in">
      <div class="nf-screen"><canvas id="nf-pic" width="1280" height="720" tabindex="0" aria-label="${esc(name)}"></canvas><input class="nf-type" id="nf-type" type="text" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" aria-label="Type into ${esc(name)}" hidden><div class="nf-wait" id="nf-wait">${waitLine(`Starting ${esc(name)}…`)}</div></div>
      <div class="nf-bar">
        <button class="btn" id="nf-watch" type="button" hidden>Watch here</button>
        <button class="btn ghost" type="button" data-w="back">Back</button>
        <button class="btn ghost" type="button" data-w="home">${esc(name)} home</button>
        <button class="btn ghost" type="button" id="w-ours">TesFlix view</button>
        <span class="grow">${gate ? '<span class="muted">Choose who’s watching. TesFlix’s view comes back by itself.</span>' : ''}</span>
        <button class="btn ghost" type="button" id="w-out">Forget sign-in</button>
      </div>
    </div>`;
  armed = true;
  if (signingIn) api(`${base(id)}/to-signin`, { body: {} }).catch(() => {}); // (straight to its sign-in, not its sign-up)
  connect();
  const watch = $('nf-watch');
  watch.onclick = () => startWatching();
  for (const b of document.querySelectorAll('[data-w]')) b.onclick = () => view && view.send({ t: b.dataset.w });
  $('w-ours').hidden = !!signingIn;
  $('w-ours').onclick = () => { closeWeb(); tabNow = 'home'; showWeb(id); };
  $('w-out').onclick = async () => { closeWeb(); await api(`${base(id)}/signout`, { body: {} }).catch(err => toast(err.message)); await reloadSession().catch(() => {}); toast(`${name} sign-in forgotten`); goTo('#/settings/sources'); };
  const poll = async () => {
    if (!here()) return;
    if (!$('player') || $('player').hidden) {
      if (watching) { watching = false; connect(); await api(`${base(id)}/leave`, { body: {} }).catch(() => {}); if (!here()) return; }
      if (signingIn) { try { const s = await api(`${base(id)}/status`); if (s.signedIn) return signedInNow(); } catch {} }
      if (gate) { try { const s = await api(`${base(id)}/status`); if (s.signedIn && !s.gate) { closeWeb(); return ours('home', true); } } catch {} }
      try {
        const s = await api(`${base(id)}/playing`);
        watch.hidden = !(s.watch && s.has);
        if (!s.watch) armed = true;
        else if (armed && s.has && !watching) { armed = false; startWatching(); }
      } catch {}
    } else if (watching && Date.now() - asked > 2400) { asked = Date.now(); try { netflixSync(await api(`${base(id)}/playing`)); } catch {} }
    timer = setTimeout(poll, watching ? 300 : 2500);
  };
  timer = setTimeout(poll, 2000);
}
function connect() {
  if (view) view.close();
  const pic = $('nf-pic');
  if (!pic) return;
  view = attach({ pic, type: $('nf-type'), url: viewUrl(svc), sound: true, fill: true,
    onFirst: () => { if ($('nf-wait')) $('nf-wait').remove(); },
    onPage: (w) => { if (!w) armed = true; else if (armed && !watching && here()) { armed = false; startWatching(); } },
    onClose: () => { if (!watching) view = null; } });
}
function startWatching() {
  watching = true; armed = false;
  if (view) { view.close(); view = null; }
  openPlayer(svc, 'film');
}
