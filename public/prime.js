// Amazon Prime Video (see lib/prime.js). The page where you browse what is included with the membership and start
// watching. Signed out: a code approved at amazon.com/code, as YouTube TV's sign-in is. Signed in: Prime Video's own page
// drawn with the app's styles: its name and its three pages (Home, Movies, TV shows) over a billboard of its featured
// titles (full width under the header, a new one every 8 s: billboard.js, as Apple TV's), Continue watching under it, then
// its rows in Prime Video's shapes (wide pictures with its badge, Top 10 with the places, upright posters). More rows come
// as the page is scrolled, as on Prime Video's own; a row's name opens its own page of titles. The search box at the top
// searches Prime Video while this page is up (app.js). A title opens on the server and the vehicle's player takes the
// picture and sound, as it does for Netflix and YouTube TV. Prime Video plays live and in standard definition here, so
// there is no scrubber; its sign-in says so once (the browse pages no longer carry an SD marker, 2026-12-12). Its live pages (Sports, News, Live TV with its guide) are drawn by prime-live.js: free channels and
// included events, played the same way. Signing out is in Settings → Sources.
import { $, esc, enc, goTo, routeNow } from './util.js';
import { HELD, backdrop, chrome, codeTiles } from './app.js';
import { PLAY_DARK, api, reloadSession, session, signedOutBy, toast, view } from './core.js';
import { BRAND } from './icons.js';
import { askUntilRead, askWhenReady, readyLine, setupPage, waitLine } from './setup.js';
import { queueAttr, skeletonGrid, skeletonRows } from './cards.js';
import { handChannels, openPlayer } from './playback.js';
import { stopMusic } from './music.js';
import { mayPlay } from './takeover.js';
import { askWhere } from './follow.js';
import { SD_LINE } from './signin-form.js';
import { fitBillboard as fit, slideSrc, startBillboard, stopBillboard, ticksHtml } from './billboard.js';
import { eventCard, eventText, guideHtml, guideRing, liveTap, setNow, startGuide, stationCard, stationText, stopGuide, tickGuide } from './prime-live.js';
import { takeTile } from './mvadd.js';

const here = () => /^#\/prime(\/|$)/.test(routeNow());
const TABS = [['home', 'Home'], ['movie', 'Movies'], ['tv', 'TV shows'], ['sports', 'Sports'], ['news', 'News'], ['live', 'Live TV']];
let timer = null, tab = 'home', seq = 0, opening = false, data = null, showing = '', searchSeq = 0, restore = null;
let moreBusy = false, moreWait = 0, grid = null, liveTick = null;
// What was read of each page, kept only for the person it was read for (each person's Prime Video is their own).
const kept = new Map();
let keptFor = '';
const whoNow = () => JSON.stringify([session.role, session.friend && session.friend.name, session.friend && session.friend.thumb, session.profile && session.profile.id]);
const rowNames = new Map(); // a row's id -> its name (its own page shows the name while it loads)

/** Leave the page: its billboard and anything waiting stop. */
export function closePrime() { clearTimeout(timer); timer = null; stopBillboard(); clearInterval(liveTick); liveTick = null; stopGuide(); }
const opts = { close: '#/settings/sources' };
const BACK = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"></path></svg>';

// ---- The page's top: Prime Video's name and its pages ----------------------
const tabsHtml = () => `<nav class="pv-tabs" aria-label="Prime Video">${TABS.map(([k, l]) => `<a class="chip${k === tab ? ' on' : ''}" href="#/prime/${k}"${k === tab ? ' aria-current="page"' : ''}>${l}</a>`).join('')}</nav>`;
// (On a narrow screen the line of pages moves sideways, the page shown brought into it: app.js rowNav, as every line of chips.)
const topHtml = () => `<div class="pv-top"><h1 class="atv-brand pv-brand">Prime Video</h1>${tabsHtml()}</div>`;

// ---- The billboard: Prime Video's featured titles that are included with the membership --------------
// Kind, year, a film's running time and up to two genres, then the rating; Prime Video's badge with its line under the
// title's name (its logo, or the name in our type where there is none), as Prime Video's own billboard has them.
function bbText(it) {
  if (it.kind === 'Station') return stationText(it);
  if (it.kind === 'Event') return eventText(it);
  const plain = [it.year || '', it.runtime || '', ...(it.genres || [])].filter(Boolean);
  // (On a phone: one line, the kind left out, the badge leading it, genres off its end to fit: billboard.js fitMeta.)
  return `${it.logo ? `<h1 class="atv-name"><img class="bb-logo" src="${esc(it.logo)}" alt="${esc(it.name)}" data-onerr="h1"></h1>` : `<h1>${esc(it.name)}</h1>`}
    <div class="bb-meta">${it.badge ? `<b class="atv-badge bb-badge-m">${esc(it.badge)}</b>` : ''}${it.kind ? `<span class="g bb-kind">${esc(it.kind)}</span>` : ''}${plain.map(x => `<span class="g">${esc(x)}</span>`).join('')}${it.rating ? `<span><b class="tag">${esc(it.rating)}</b></span>` : ''}</div>
    ${it.badge || it.line ? `<div class="line pv-line">${it.badge ? `<span class="atv-badge">${esc(it.badge)}</span>` : ''}${it.line ? `<span>${esc(it.line)}</span>` : ''}</div>` : ''}
    <div class="row-btns"><button class="btn" type="button" data-play="${esc(it.id)}" data-t="${esc(it.name)}">${PLAY_DARK}Play</button></div>`;
}
const billboard = (f) => `<section class="bb atv-bb pv-bb" id="pv-bb" aria-roledescription="carousel" aria-label="Featured on Prime Video">
    <div class="bb-art">${f.map((it, i) => `<div class="bb-slide${i ? '' : ' on'}"><img class="atv-bg" ${slideSrc(i < 2, it.hero)} alt="" decoding="async"></div>`).join('')}</div>
    ${topHtml()}
    <div class="bb-text">${bbText(f[0])}</div>
    ${ticksHtml(f, it => it.name)}
  </section>`;

// ---- The rows, each in the shape Prime Video draws it ------------------------------------------------
// (A long press offers Up Next, as on any title: watched.js. Live channels and events have cards of their own, without it.)
const play = (it) => `href="#/prime" data-play="${esc(it.id)}" data-t="${esc(it.name)}"${queueAttr({ sk: 'prime', id: it.id, title: it.name, sub: it.part || '', pic: it.pic })}`;
const pic = (it) => (it.pic ? `<img loading="lazy" src="${esc(it.pic)}" alt="" data-onerr="noart" data-name="${esc(it.name)}">` : `<span class="noart">${esc(it.name)}</span>`);
const badge = (it) => (it.badge ? `<span class="pv-chip">${esc(it.badge)}</span>` : '');
const label = (it, extra = '') => esc([it.name, it.part, extra].filter(Boolean).join(', '));
// Wide: Prime Video's 16:9 picture (its name is in it), the badge it gives the title in the corner, nothing under it.
const wideCard = (it) => `<a class="card wide pv-wide" ${play(it)} aria-label="${label(it)}"><div class="art">${pic(it)}${badge(it)}</div></a>`;
// Posters: Prime Video's 2:3 picture (the name in it, at its foot), its badge in the corner.
const posterCard = (it) => `<a class="card pv-poster" ${play(it)} aria-label="${label(it)}"><div class="art">${pic(it)}${badge(it)}</div></a>`;
// Top 10: the wide picture with its place in Prime Video's list in big outlined figures beside it.
const chartCard = (it) => `<a class="card pv-chart${it.rank >= 10 ? ' two' : ''}" ${play(it)} aria-label="${esc(`${it.rank}. `)}${label(it)}"><b class="pv-num" aria-hidden="true">${Number(it.rank) || ''}</b><div class="art">${pic(it)}${badge(it)}</div></a>`;
// Continue watching: the wide picture with the bar where Prime Video gives one; the name, and a film's time left or a show's season, under it.
const cwCard = (it) => {
  const sub = it.left ? `${it.left} min left` : it.part || it.kind;
  return `<a class="card wide pv-cw" ${play(it)} aria-label="${label(it, sub)}"><div class="art">${pic(it)}${it.pct ? `<div class="prog"><i data-w="${Math.max(3, Number(it.pct) || 0)}"></i></div>` : ''}</div>
    <div class="t">${esc(it.name)}</div><div class="s">${esc(sub)}</div></a>`;
};
const DRAW = { wide: wideCard, poster: posterCard, chart: chartCard, cw: cwCard, event: eventCard, station: stationCard };
// A row with its own page has its name as the way there (the app's heading link, with its chevron).
function rowHtml(r) {
  if (r.more) rowNames.set(r.more, r.title);
  const name = r.more ? `<a href="#/prime/row/${enc(r.more)}">${esc(r.title)}</a>` : esc(r.title);
  return `<h2>${name}</h2><div class="row pv-row-${esc(r.kind)}" data-rt="${esc(r.title)}">${r.items.map(DRAW[r.kind] || wideCard).join('')}</div>`;
}

function pageHtml(d) {
  const top = d.featured.length ? billboard(d.featured) : `<div class="lib-head pv-head"><h1>Prime Video</h1>${tabsHtml()}</div>`;
  if (!d.featured.length && !d.rows.length && !d.guide) return `${top}<p class="muted">Nothing to show here right now.</p>`;
  return `${top}${d.rows.map(rowHtml).join('')}${d.guide ? guideHtml() : ''}<div class="pv-tail" id="pv-tail"></div>`;
}
function draw() {
  const d = data, page = $('pv');
  if (!d || !page) return;
  page.classList.remove('pv-searching', 'pv-grid-page');
  page.innerHTML = pageHtml(d);
  fit();
  startBillboard('pv-bb', d.featured, bbText, (it) => backdrop(it.small || HELD));
  if (!d.featured.length) backdrop(HELD);
  clearInterval(liveTick); liveTick = null;
  if (d.guide) startGuide(d.guide);
  if (LIVE_TABS.includes(d.tab)) {
    d.askedAt = Date.now();
    liveTick = setInterval(() => { if (!here() || data !== d || (d.guide && !tickGuide())) { clearInterval(liveTick); liveTick = null; return; } liveAgain(d); }, 30000);
  }
  setTimeout(moreCheck, 300);
}

// ---- A live page kept up to date while it is open -------------------------------------------------
// The server reads a live page again each minute (lib/primeplay.js LIVE_FOR). The page open asks again as often, while it
// is in view and nothing is playing, and changes its live rows (events, channels) and the billboard's titles in place: the
// guide, the other rows and where each is scrolled to stay as they are. A row whose titles have all gone goes.
const LIVE_TABS = ['sports', 'news', 'live'], LIVE_AGAIN = 60e3;
async function liveAgain(d) {
  if (d.asking || Date.now() - (d.askedAt || 0) < LIVE_AGAIN || document.hidden || !$('player').hidden || opening || showing) return;
  d.askedAt = Date.now(); d.asking = true;
  let r;
  try { r = await api(`/api/prime/home?tab=${d.tab}`, { timeout: 60000 }); } catch { return; } finally { d.asking = false; }
  if (data !== d || !here() || showing || !r || r.wait || r.signedIn === false || !$('pv')) return;
  setNow(r.now);
  freshen(d, r);
}
const LIVE_KINDS = ['event', 'station'];
function freshen(d, r) {
  for (const f of d.featured) { const n = (r.featured || []).find(x => x.id === f.id); if (n) Object.assign(f, n); } // (the billboard shows it from its next turn)
  const rowEl = (title) => [...$('pv').querySelectorAll('.row[data-rt]')].find(e => e.dataset.rt === title);
  for (const old of d.rows.filter(x => LIVE_KINDS.includes(x.kind))) {
    const now = (r.rows || []).find(x => x.title === old.title && x.kind === old.kind), el = rowEl(old.title);
    if (!el) continue;
    if (!now || !now.items.length) { // (all of it over: the row and its name go)
      if (el.previousElementSibling && el.previousElementSibling.tagName === 'H2') el.previousElementSibling.remove();
      el.remove(); d.rows.splice(d.rows.indexOf(old), 1);
      continue;
    }
    if (JSON.stringify(now.items) === JSON.stringify(old.items)) continue;
    const x = el.scrollLeft;
    el.innerHTML = now.items.map(DRAW[now.kind] || wideCard).join('');
    el.scrollLeft = x;
    old.items = now.items;
  }
}

/** Prime Video's page for one of its tabs (home, movie, tv), or (`sub` 'row') one row's own page. Reached by #/prime,
 *  #/prime/<tab> and #/prime/row/<id>. */
export async function showPrime(sub, arg) {
  closePrime();
  showing = ''; grid = null; const mine = ++seq;
  if (keptFor !== whoNow()) { kept.clear(); keptFor = whoNow(); } // (another person on this screen now: their own Prime Video, never the last one's)
  if (sub === 'row' && arg) return showRow(arg, mine);
  tab = TABS.some(x => x[0] === sub) ? sub : 'home';
  restore = draw;
  // Believed signed in: what was read before at once (fresher rows replace it), or the page's top with its rows to come.
  if (session.prime) {
    chrome(true, 'prime');
    data = kept.get(tab) || null;
    if (data) { view.innerHTML = '<div class="pv pv-page" id="pv"></div>'; draw(); }
    else { backdrop(HELD); view.innerHTML = `<div class="pv pv-page fade-in" id="pv"><section class="bb atv-bb pv-bb atv-bb-wait">${topHtml()}</section>${skeletonRows(3)}</div>`; fit(); }
  } else { chrome(false); setupPage(`<div class="sc-body sc-center">${waitLine('Getting Prime Video ready…')}</div>`, { ...opts, narrow: true }); }
  let d;
  // (The server just updated or restarted: said, and waited for here; the page opens by itself when Prime Video is ready.)
  try { d = await askWhenReady(() => askUntilRead(() => api(`/api/prime/home?tab=${tab}`, { timeout: 60000 }), () => here() && mine === seq && !data), () => here() && mine === seq && !data, () => { chrome(false); setupPage(`<div class="sc-body sc-center"><h1>Prime Video</h1>${readyLine()}</div>`, { ...opts, narrow: true }); }); }
  catch (err) { if (here() && mine === seq && !data) fail(err && err.message); return; }
  if (!here() || mine !== seq) return;
  if (d.signedIn === false) { kept.clear(); data = null; if (session.prime) await reloadSession().catch(() => {}); return signIn(); }
  if (d.wait) { if (!data) fail('Prime Video didn’t load.'); return; } // (the server couldn't read it, asked for a minute: said, with Try again; what was shown before stays)
  if (!session.prime) await reloadSession().catch(() => {}); // (signed in on another screen, or just now: Prime Video shows in the dock)
  setNow(d.now);
  const fresh = { tab, featured: d.featured || [], rows: d.rows || [], more: !!d.more, page: 1, guide: d.guide || null };
  // (The same as is up: left as it is, with the rows it has grown since.)
  const same = data && JSON.stringify(data.featured.map(f => f.id)) === JSON.stringify(fresh.featured.map(f => f.id)) && JSON.stringify(data.rows.slice(0, fresh.rows.length).map(r => r.title)) === JSON.stringify(fresh.rows.map(r => r.title));
  if (same && !fresh.guide) { fresh.featured.forEach((f, i) => { if ((f.genres || []).length && !(data.featured[i].genres || []).length) data.featured[i].genres = f.genres; }); return; } // (genres found since: put on the titles the billboard is showing, from their next turn)
  data = fresh; kept.set(tab, data);
  chrome(true, 'prime');
  if (!$('pv')) view.innerHTML = '<div class="pv pv-page fade-in" id="pv"></div>';
  if (!showing) draw();
}

// ---- More rows as the page is scrolled, as Prime Video's own page has them ----------------------------
// One ask at a time, a quiet row of placeholders while it is out; Prime Video's next part, until it has no more. (Nothing
// new just now, as while a title is open: asked again on a later scroll, not before 15 s.)
const nearFoot = (px = 1600) => document.documentElement.scrollHeight - (scrollY + innerHeight) < px;
function moreCheck() {
  if (!here() || showing || moreBusy || Date.now() < moreWait || !$('pv-tail')) return;
  if (grid) { if (grid.more && nearFoot()) moreGrid(); return; }
  if (data && data.more && nearFoot()) moreRows();
}
addEventListener('scroll', moreCheck, { passive: true });
async function moreRows() {
  const d = data, mine = seq;
  moreBusy = true;
  $('pv-tail').innerHTML = skeletonRows(1);
  try {
    const r = await api(`/api/prime/more?tab=${d.tab}&page=${d.page + 1}`, { timeout: 60000 });
    if (mine !== seq || data !== d || !$('pv-tail')) return;
    if (r.signedIn === false) return signIn();
    for (const f of d.featured) if (f.genres && !f.genres.length && r.genres && Array.isArray(r.genres[f.id])) f.genres = r.genres[f.id].map(String).slice(0, 2); // (shown from its next turn on the billboard)
    if (r.wait) { moreWait = Date.now() + 15000; return; }
    const have = new Set(d.rows.map(x => x.title.toLowerCase()));
    const rows = (r.rows || []).filter(x => x.kind !== 'cw' && !have.has(x.title.toLowerCase()));
    d.rows.push(...rows); d.page = Math.max(d.page + 1, Number(r.page) || 0); d.more = !!r.more;
    $('pv-tail').insertAdjacentHTML('beforebegin', rows.map(rowHtml).join(''));
  } catch { moreWait = Date.now() + 15000; }
  finally {
    moreBusy = false;
    if ($('pv-tail')) $('pv-tail').innerHTML = '';
    setTimeout(moreCheck, 300); // (still near the foot: the next part)
  }
}

// ---- A row's own page: its name, and its titles as a grid, more of them as it is scrolled ----------------
async function showRow(id, mine) {
  chrome(true, 'prime');
  backdrop(HELD);
  grid = null;
  const head = (t) => `<div class="lib-head atv-room-head pv-row-head"><a class="glass-btn" href="#/prime${tab === 'home' ? '' : `/${tab}`}" aria-label="Back to Prime Video">${BACK}</a><h1>${esc(t)}</h1></div>`;
  view.innerHTML = `<div class="pv pv-page pv-grid-page fade-in" id="pv">${head(rowNames.get(id) || '')}${skeletonGrid()}</div>`;
  let r;
  try { r = await api(`/api/prime/row?id=${enc(id)}`, { timeout: 60000 }); }
  catch (err) { if (here() && mine === seq && $('pv')) $('pv').innerHTML = `${head(rowNames.get(id) || 'Prime Video')}<p class="err">${esc((err && err.message) || 'Prime Video didn’t answer.')}</p>`; return; }
  if (!here() || mine !== seq) return;
  if (r.signedIn === false) return signIn();
  const g = grid = { id, title: r.title, kind: r.kind === 'poster' ? 'poster' : 'wide', items: r.items || [], page: 1, more: !!r.more };
  const drawGrid = () => {
    if (!$('pv')) return;
    grid = g;
    $('pv').classList.remove('pv-searching');
    $('pv').innerHTML = `${head(g.title)}${g.items.length ? `<div class="grid pv-grid ${g.kind}" id="pv-grid">${g.items.map(g.kind === 'poster' ? posterCard : wideCard).join('')}</div><div class="pv-tail" id="pv-tail"></div>` : '<p class="muted">Nothing to show here right now.</p>'}`;
    setTimeout(moreCheck, 300);
  };
  restore = drawGrid;
  if (!showing) drawGrid();
}
async function moreGrid() {
  const g = grid, mine = seq;
  moreBusy = true;
  $('pv-tail').innerHTML = `<div class="grid pv-grid ${g.kind}">${`<div class="card${g.kind === 'poster' ? '' : ' wide'}"><div class="art sk"></div></div>`.repeat(g.kind === 'poster' ? 6 : 4)}</div>`;
  try {
    const r = await api(`/api/prime/row?id=${enc(g.id)}&page=${g.page + 1}`, { timeout: 60000 });
    if (mine !== seq || grid !== g || !$('pv-grid')) return;
    if (r.signedIn === false) return signIn();
    if (r.wait) { moreWait = Date.now() + 15000; return; }
    const have = new Set(g.items.map(x => x.id));
    const items = (r.items || []).filter(x => !have.has(x.id));
    g.items.push(...items); g.page = Math.max(g.page + 1, Number(r.page) || 0); g.more = !!r.more && items.length > 0;
    $('pv-grid').insertAdjacentHTML('beforeend', items.map(g.kind === 'poster' ? posterCard : wideCard).join(''));
  } catch { moreWait = Date.now() + 15000; }
  finally {
    moreBusy = false;
    if ($('pv-tail')) $('pv-tail').innerHTML = '';
    setTimeout(moreCheck, 300);
  }
}

function fail(msg) {
  chrome(false);
  setupPage(`<div class="sc-body sc-center"><h1>Prime Video</h1><p class="err">${esc(msg || 'Prime Video didn’t answer.')}</p><button class="btn-s" id="pv-again" type="button">Try again</button></div>`, { ...opts, narrow: true });
  if ($('pv-again')) $('pv-again').onclick = () => showPrime(tab);
}

// ---- Search: the one box at the top searches Prime Video while its page is up (app.js) ---------------
/** Prime Video's own search, drawn on its page of ours. `typing`: searched as it is typed (the newest wins; an emptied box
 *  brings the page back). */
export function searchPrime(q, typing) {
  if (!here() || !$('pv')) { if (!typing) toast('Sign in to Prime Video to search it.'); return; }
  if (!q) { searchSeq++; if (showing) clearSearch(); return; }
  if (q !== showing || !typing) search(q);
}
async function search(v) {
  const mine = ++searchSeq;
  stopBillboard();
  const page = $('pv');
  if (!showing) { page.classList.add('pv-searching'); page.innerHTML = skeletonRows(2); } // (while typing on, the results that are up stay until the new ones come)
  showing = v;
  let r;
  try { r = await api(`/api/prime/search?q=${encodeURIComponent(v)}`, { timeout: 45000 }); }
  catch (err) { if (here() && mine === searchSeq && $('pv')) $('pv').innerHTML = `<p class="err">${esc((err && err.message) || 'Prime Video didn’t answer.')}</p>`; return; }
  if (!here() || mine !== searchSeq || r.old || !$('pv')) return; // (a newer search won: this one is stale)
  if (r.signedIn === false) return signIn();
  const rows = (r.rows || []).map(x => `<h2>${esc(x.title)}</h2><div class="row pv-row-${esc(x.kind)}">${x.items.map(DRAW[x.kind] || wideCard).join('')}</div>`).join('');
  $('pv').classList.add('pv-searching');
  $('pv').innerHTML = rows || `<p class="muted">${r.busy ? 'Close what is playing to search Prime Video.' : `Nothing on Prime Video for “${esc(v)}”.`}</p>`;
}
function clearSearch() {
  showing = ''; ++searchSeq;
  if (restore && $('pv')) restore(); else showPrime(tab);
}

// ---- Signing in: a code approved at amazon.com/code -----------------------------------------
const prettyUrl = (u) => String(u || 'amazon.com/code').replace(/^https?:\/\//, '').replace(/\/$/, '') || 'amazon.com/code';

async function signIn() {
  closePrime();
  chrome(false);
  setupPage(`<div class="sc-body sc-center">${waitLine('Getting a code from Amazon…')}</div>`, { ...opts, narrow: true });
  let r;
  try { r = await api('/api/prime/signin', { body: {} }); }
  catch (err) { return signInError(err && err.message); }
  if (!here()) return;
  setupPage(`${r.qr ? `<div class="sc-qr"><div class="qr">${r.qr}</div></div>` : ''}
    <div class="sc-body">
      <div class="sc-title"><span class="ob-ico prime">${BRAND.prime}</span><h1>${signedOutBy('prime') ? 'Prime Video signed you out' : 'Add Prime Video'}</h1></div>
      <ol class="sc-steps">
        <li><span>1</span>Scan the code, or open <b>${esc(prettyUrl(r.url))}</b></li>
        <li><span>2</span>${codeTiles(r.code)}</li>
        <li><span>3</span>Sign in and approve</li>
      </ol>
      ${waitLine('Waiting for Amazon…', 'pv-state')}
      <p class="muted nf-sd">${SD_LINE}</p>
    </div>`, opts);
  const poll = async () => {
    if (!here() || !$('pv-state')) return;
    try {
      const s = await api('/api/prime/signin');
      if (s && s.done) { await reloadSession().catch(() => {}); toast('Prime Video added. It’s in Watch now.'); return showPrime(tab); }
    } catch (err) { return signInError(err && err.message); } // (the code ran out, or Amazon refused: said, with a way to start again)
    timer = setTimeout(poll, 3000);
  };
  timer = setTimeout(poll, 3000);
}

function signInError(msg) {
  if (!here()) return;
  chrome(false);
  setupPage(`<div class="sc-body sc-center"><h1>Couldn’t finish the sign-in</h1><p class="err">${esc(msg || 'Amazon didn’t accept the sign-in.')}</p><button class="btn-s" id="pv-again" type="button">Try again</button></div>`, { ...opts, narrow: true });
  if ($('pv-again')) $('pv-again').onclick = signIn;
}

// ---- What a tap does ------------------------------------------------------------------------
document.addEventListener('click', (e) => {
  if (!e.target.closest || !e.target.closest('.pv')) return;
  if (liveTap(e)) return; // (the guide's own: a chip, its arrows, a later programme; an event not yet begun)
  const p = e.target.closest('[data-play]');
  if (!p) return;
  e.preventDefault();
  if (!p.dataset.play) return;
  // A channel tapped in the guide: the guide's channels go to the player for the steering wheel's next and previous (an event, or a card, has none).
  const g = !p.dataset.onair && guideRing(p);
  handChannels(g && g.list, g ? g.i : -1, (c) => playPrime(c.id, c.t, c.name, false, true)); // (a channel step plays where the channel before it played)
  playPrime(p.dataset.play, p.dataset.t || '', p.dataset.st || '', !!p.dataset.onair);
});
/** Start a title (from Continue watching, where the person left it: Prime Video keeps the place): Prime Video opens it in
 *  the person's hidden browser on the server, and the vehicle's player takes the picture and sound from there (as YouTube
 *  TV's playYtv does). A following screen at Choose is asked "Play where?" first (public/follow.js); `justHere`: answered. */
export async function playPrime(id, title = '', station = '', onAir = false, justHere = false) {
  if (takeTile('prime', id, { title })) return; // (adding tiles to a multi-view: added, not opened here. public/mvadd.js)
  if (opening) return;
  if (!justHere && askWhere('video', { sk: 'prime', id: String(id), title }, () => playPrime(id, title, station, onAir, true))) return;
  opening = true;
  try {
    if (!(await mayPlay('prime', title))) return; // (playing on another of the person's screens: asked first, public/takeover.js)
    toast(`Starting ${title || 'Prime Video'}…`);
    await api('/api/prime/open', { body: { id, title, station, onAir }, timeout: 75000 });
    stopMusic(); // (the person's one sound card on the server is Prime Video's from here)
    openPlayer('prime', id, false, true);
  } catch (err) {
    toast((err && err.message) || 'Prime Video didn’t start that.');
    if (err && err.code === 'PRIME_SIGNED_OUT') { kept.clear(); data = null; await reloadSession().catch(() => {}); if (here()) showPrime(); else goTo('#/prime'); } // (Amazon ended the sign-in: its sign-in page)
  } finally { opening = false; }
}
