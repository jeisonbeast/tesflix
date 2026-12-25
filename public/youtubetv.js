// YouTube TV (lib/youtubetv.js): signing in with a code, then its three pages: Home (what it picks), Live (the guide,
// a week ahead) and Library. Each person signs in to their own account; one with no plan is told so.
import { $, esc } from './util.js';
import { goTo, routeNow } from './util.js';
import { HELD, backdrop, chrome, codeTiles } from './app.js';
import { api, clock, pref, reloadSession, signedOutBy, toast, view } from './core.js';
import { BRAND } from './icons.js';
import { setupPage, waitLine } from './setup.js';
import { EPG_HALF as HALF, EPG_PPM as PPM, epgDay, epgDragged, epgHead, epgHours, epgNow, epgPin, epgPlace, epgStep, epgWatch, fitGuide, skeletonChannels, skeletonWideCards } from './cards.js';
import { handChannels, openPlayer } from './playback.js';
import { stopMusic } from './music.js';
import { mayPlay } from './takeover.js';
import { askWhere } from './follow.js';
import { takeTile } from './mvadd.js';

const here = () => routeNow().startsWith('#/ytv');
let timer = null, tick = null;
export function closeYtv() { clearTimeout(timer); clearInterval(tick); timer = tick = null; }
const opts = { close: '#/settings/sources' };
const TABS = [['home', 'Home'], ['live', 'Live'], ['library', 'Library']];
const head = (tab, right = '') => `<div class="lib-head"><h1>YouTube TV</h1><nav class="chips lib-tabs" aria-label="YouTube TV">${TABS.map(([k, l]) => `<a class="chip${k === tab ? ' on' : ''}" href="#/ytv/${k}"${k === tab ? ' aria-current="page"' : ''}>${l}</a>`).join('')}</nav><span class="grow"></span>${right}</div>`;

export async function showYtv(tab, arg) {
  closeYtv();
  let st;
  try { st = await api('/api/ytv/status'); } catch (err) { chrome(true, 'ytv'); view.innerHTML = `<p class="err">${esc(err.message)}</p>`; return; }
  if (!here()) return;
  if (!st.signedIn) return signIn();
  if (!st.on) return noPlan(st.account);
  chrome(true, 'ytv');
  backdrop(HELD);
  tab = TABS.some(t => t[0] === tab) ? tab : 'home'; // (opened from the dock it starts on Home, as the other services do: it used to open on the tab last used, Live at first)
  if (tab === 'home') return homePage(arg);
  if (tab === 'library') return libraryPage();
  return livePage();
}

// ---- Signing in: a code approved at google.com/device ---------------------------------------
async function signIn() {
  chrome(false);
  setupPage(`<div class="sc-body sc-center">${waitLine('Getting a code from Google…')}</div>`, { ...opts, narrow: true });
  let r;
  try { r = await api('/api/ytv/signin', { body: {} }); }
  catch (err) { setupPage(`<div class="sc-body sc-center"><h1>Couldn’t start the sign-in</h1><p class="err">${esc(err.message)}</p><button class="btn-s" id="ytv-again">Try again</button></div>`, { ...opts, narrow: true }); if ($('ytv-again')) $('ytv-again').onclick = signIn; return; }
  if (!here()) return;
  setupPage(`<div class="sc-qr"><div class="qr">${r.qr}</div></div>
    <div class="sc-body">
      <div class="sc-title"><span class="ob-ico yt">${BRAND.youtube}</span><h1>${signedOutBy('ytv') ? 'YouTube TV signed you out' : 'Add YouTube TV'}</h1></div>
      <ol class="sc-steps">
        <li><span>1</span>Open <b>google.com/device</b></li>
        <li><span>2</span>${codeTiles(r.code)}</li>
        <li><span>3</span>Tap <b>Allow</b></li>
      </ol>
      ${waitLine('Waiting for Google…', 'ytv-state')}
    </div>`, opts);
  const poll = async () => {
    if (!here() || !$('ytv-state')) return;
    try {
      const s = await api('/api/ytv/signin');
      if (s.state === 'done') { await reloadSession().catch(() => {}); if (s.plan) toast('YouTube TV added. It’s in Watch now.'); return showYtv(); }
      if (s.state === 'error') { $('ytv-state').className = 'err'; $('ytv-state').textContent = s.message || 'Google didn’t accept the sign-in.'; return; }
      if (s.state === 'none') return signIn(); // (the code ran out: a new one)
    } catch {}
    timer = setTimeout(poll, 3000);
  };
  timer = setTimeout(poll, 3000);
}
// Signed in, and the account has no plan: said, with a way to try another account. Nothing is added.
function noPlan(account) {
  chrome(false);
  setupPage(`<div class="sc-body sc-center"><span class="ob-ico yt big">${BRAND.youtube}</span><h1>No YouTube TV plan</h1>
    <p class="sc-lede">${account ? `The Google account <b>${esc(account)}</b> has no YouTube TV plan.` : 'This Google account has no YouTube TV plan.'}</p>
    <div class="row-btns"><button class="btn ghost" id="ytv-other" type="button">Use another account</button><a class="btn" href="#/settings/sources">Close</a></div></div>`, { ...opts, narrow: true });
  $('ytv-other').onclick = async () => { await api('/api/ytv/signout', { body: {} }).catch(() => {}); await reloadSession().catch(() => {}); signIn(); };
}

// ---- Live: the guide -------------------------------------------------------------------------
// A row a channel: its mark, what is on as a picture, then time running left to right. The channel's part stays put
// while the times move; a line marks now. A day is asked for at a time, and the next one as the end of this one nears,
// a week in all (as far as YouTube TV's own guide goes).
const BATCH = 30;
const GROUPS = [['Sports', /football|soccer|basketball|hockey|baseball|sports|golf|tennis|racing|wrestling|boxing/i], ['News', /news/i], ['Comedy', /comedy|sitcom/i], ['Drama', /drama/i], ['Kids', /children|animat|kids|family/i], ['Documentary', /documentary|history|nature|science/i], ['Reality', /reality|game show|talk/i]];
const kind1 = (k) => String(k || '').split(' • ')[0]; // (YouTube TV gives a programme several kinds: the first is shown, all are matched)
const LOCK = '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M17 9V7a5 5 0 0 0-10 0v2H6a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-9a2 2 0 0 0-2-2zm-8-2a3 3 0 0 1 6 0v2H9zm3 10.2a1.7 1.7 0 1 1 0-3.4 1.7 1.7 0 0 1 0 3.4z"/></svg>';
const favs = () => new Set(pref.get('ytvFavs', []));
let G = null; // what is drawn: {rows, t0, end, days, loading, shown, group, now}
let kept = null; // where the channels were scrolled to, {group, top}: the guide opens there again

async function livePage() {
  const group = pref.get('ytvGroup', 'all');
  view.innerHTML = `<div class="ytv fade-in">${head('live')}<div class="tv"><nav class="rail glass" aria-label="Channels" id="ytv-rail"></nav><div class="chan-list" id="ytv-guide">${skeletonChannels()}</div></div></div>`;
  let d;
  try { d = await api('/api/ytv/guide?day=0', { timeout: 60000 }); }
  catch (err) { if (here() && $('ytv-guide')) { $('ytv-guide').innerHTML = `<p class="err">${esc(err.message)}</p><button class="btn-s" id="ytv-again">Try again</button>`; $('ytv-again').onclick = livePage; } return; }
  if (!here() || !$('ytv-guide')) return;
  // (The guide starts at the half hour now is in, as YouTube TV's does: what is on has its whole slot.)
  G = { rows: d.rows, now: d.now, off: d.now - Date.now(), t0: Math.floor(d.now / HALF) * HALF, end: d.end, days: d.days, day: 0, more: d.more, loading: false, shown: 0, group };
  drawGuide();
  clearInterval(tick);
  tick = setInterval(() => { if (!here() || !$('ytv-now')) return closeYtv(); placeNow(); }, 30000);
}
const now = () => Date.now() + (G ? G.off : 0); // (the server's clock: the vehicle's may be off)
const x = (ms) => Math.round((ms - G.t0) / 60e3 * PPM);
const onNow = (a) => a.b <= now() && a.e > now();
const inGroup = (r) => { if (G.group === 'all') return true; if (G.group === 'fav') return favs().has(r.id); const g = GROUPS.find(q => q[0] === G.group), a = r.airs.find(onNow); return !!g && !!a && g[1].test(a.kind || ''); };
const dayName = (ms) => epgDay(ms, now());

// `until`: when the next one starts. A programme that runs over (a game) is listed past it, and is cut there.
function cell(a, i, all) {
  const on = onNow(a), until = all && all[i + 1] ? Math.min(a.e, all[i + 1].b) : a.e, l = on ? 0 : Math.max(0, x(a.b)), r = Math.min(x(G.end), x(until)); // (and never past what is held: a channel's filler can be listed for days) // (what is on now starts at the left edge: no empty slot before a programme that has just begun)
  if (r - l < 30) return '';
  return `<a class="epg-cell${on ? ' on' : ''}${a.locked ? ' locked' : ''}" href="#/ytv/live" ${a.locked ? 'data-locked="1"' : on && a.play ? `data-play="${esc(a.play)}"` : `data-later="${a.b}"`} data-cl="${l}" data-cw="${r - l - 6}" data-t="${esc(a.t)}" title="${esc(a.t)}"><span class="epg-txt"><span class="epg-when">${a.b < G.t0 ? '‹ ' : ''}${esc(clock(a.b))}${a.kind ? ` · ${esc(kind1(a.kind))}` : ''}</span><span class="epg-title">${esc(a.t)}</span></span></a>`;
}
function rowHtml(r) {
  const a = r.airs.find(onNow) || r.airs[0], fav = favs().has(r.id), pct = a && onNow(a) ? Math.max(2, Math.min(100, Math.round((now() - a.b) / (a.e - a.b) * 100))) : 0;
  const lock = a && a.locked, tap = lock ? 'data-locked="1"' : `data-play="${esc(r.play)}"`;
  return `<div class="epg-row" data-row="${esc(r.id)}"><div class="epg-chan"><a class="chan-logo" href="#/ytv/live" ${tap} data-t="${esc(r.name)}" aria-label="${esc(r.name)}">${r.logo ? `<img loading="lazy" src="${esc(r.logo)}" alt="">` : `<span>${esc(r.name.slice(0, 4))}</span>`}</a><a class="chan-thumb" href="#/ytv/live" ${tap} data-t="${esc(r.name)}" tabindex="-1" aria-hidden="true">${a && a.pic ? `<img loading="lazy" src="${esc(a.pic)}" alt="">` : ''}${lock ? `<span class="epg-lock" title="Not in your membership">${LOCK}</span>` : ''}<i class="epg-prog" data-w="${pct}"></i></a><button class="star${fav ? ' on' : ''}" type="button" data-fav="${esc(r.id)}" aria-label="${fav ? 'Remove from favorites' : 'Add to favorites'}" aria-pressed="${fav}">${fav ? '★' : '☆'}</button></div><div class="epg-line" data-wide="1">${r.airs.map(cell).join('')}</div></div>`;
}
// (The guide's parts are the app's own: public/cards.js.)
const IDS = { in: 'ytv-in', now: 'ytv-now', tag: 'ytv-now-tag', hours: 'ytv-hours', live: 'ytv-live', day: 'ytv-day' };
function place(root) {
  epgPlace(root, x(G.end));
  root.querySelectorAll('.epg-prog[data-w]').forEach(e => { e.style.width = `${e.dataset.w}%`; });
}
const pin = epgPin;
const placeNow = () => epgNow(IDS, x(now()));
const hoursHtml = () => epgHours(G.t0, G.end, x);
function drawGuide() {
  const el = $('ytv-guide'), rows = G.rows.filter(inGroup), count = (g) => G.rows.filter(r => { const a = r.airs.find(onNow); return a && g[1].test(a.kind || ''); }).length;
  const item = (k, label, n) => `<button class="rail-item${G.group === k ? ' on' : ''}" type="button" data-group="${k}">${label} <span>${n}</span></button>`;
  $('ytv-rail').innerHTML = item('all', 'All channels', G.rows.length) + item('fav', '★ Favorites', G.rows.filter(r => favs().has(r.id)).length) + '<p class="rail-h">On now</p>' + GROUPS.map(g => item(g[0], g[0], count(g))).join('');
  if (!rows.length) { el.innerHTML = `<p class="muted">${G.group === 'fav' ? 'Tap ☆ on a channel to keep it here.' : 'Nothing of that kind is on now.'}</p>`; return; }
  const back = kept && kept.group === G.group ? kept.top : 0;
  G.shown = Math.min(rows.length, Math.max(BATCH, Math.ceil((back + innerHeight) / 100)));
  el.innerHTML = `<div class="epg glass">${epgHead(IDS, hoursHtml())}<div class="epg-in" id="ytv-in"><div class="epg-rows">${rows.slice(0, G.shown).map(rowHtml).join('')}<i class="epg-now" id="ytv-now"></i></div><div class="grid-end" id="ytv-end"></div></div></div>`;
  place(el); placeNow();
  fitGuide();
  const sc = $('ytv-in');
  sc.scrollTop = back;
  epgWatch(el, IDS, {
    t0: () => G.t0, now, placeNow, more: () => G.more,
    any: () => { kept = { group: G.group, top: sc.scrollTop }; },
    side: () => { if (G.more && !G.loading && sc.scrollLeft > sc.scrollWidth - sc.clientWidth * 2.5) moreDays(); },
  });
  // More channels as the end of the list comes into view.
  if (typeof IntersectionObserver !== 'undefined') new IntersectionObserver((es, io) => {
    if (!es.some(e => e.isIntersecting) || !$('ytv-now')) return;
    const list = G.rows.filter(inGroup); if (G.shown >= list.length) return io.disconnect();
    const tmp = document.createElement('div'); tmp.innerHTML = list.slice(G.shown, G.shown + BATCH).map(rowHtml).join(''); G.shown += BATCH;
    place(tmp); while (tmp.firstChild) $('ytv-now').before(tmp.firstChild);
  }, { root: sc, rootMargin: '900px' }).observe($('ytv-end'));
}
// The day after the last one held, joined on to each channel's row.
async function moreDays() {
  G.loading = true;
  try {
    const d = await api(`/api/ytv/guide?day=${G.day + 1}`, { timeout: 60000 });
    if (!here() || !$('ytv-in')) return;
    const by = new Map(d.rows.map(r => [r.id, r]));
    for (const r of G.rows) { const add = by.get(r.id); if (add) { const last = r.airs.length ? r.airs[r.airs.length - 1].e : 0; r.airs.push(...add.airs.filter(a => a.b >= last)); } }
    G.day = d.day; G.more = d.more; G.end = Math.max(G.end, d.end);
    const sc = $('ytv-in'), at = sc.scrollLeft;
    sc.querySelectorAll('.epg-row').forEach(el => { const r = G.rows.find(q => q.id === el.dataset.row); if (r) el.querySelector('.epg-line').innerHTML = r.airs.map(cell).join(''); });
    $('ytv-hours').innerHTML = `${hoursHtml()}<b class="epg-now-tag" id="ytv-now-tag" aria-label="Now"></b>`;
    place($('ytv-guide')); placeNow(); sc.scrollLeft = at; pin(sc);
  } catch (err) { toast(err.message); G.more = false; }
  G.loading = false;
}

// ---- Home and the library --------------------------------------------------------------------
const cardHtml = (c) => { const pct = c.live && c.e > c.b ? Math.max(2, Math.min(100, Math.round((Date.now() - c.b) / (c.e - c.b) * 100))) : 0;
  return `<a class="card wide" href="#/ytv/home" ${c.play ? `data-play="${esc(c.play)}"` : ''} data-t="${esc(c.t)}"><div class="art">${c.pic ? `<img loading="lazy" src="${esc(c.pic)}" alt="">` : `<span class="noart">${esc(c.t)}</span>`}${c.live ? '<span class="live-tag">LIVE</span>' : c.b > Date.now() ? `<span class="live-tag plain">${esc(clock(c.b))}</span>` : ''}${pct ? `<div class="prog"><i data-w="${pct}"></i></div>` : ''}</div><div class="t">${esc(c.t)}</div><div class="s">${esc(c.sub)}</div></a>`; };
// Home, or one of YouTube TV's own categories (`cat`: Shows, Movies, Sports… as it offers them to this person). The
// categories are a line of chips under the tabs; a category's page offers narrower ones the same way.
let homeChips = [];
async function homePage(cat) {
  cat = cat || ''; // (the address is decoded once already: a second time turned YouTube TV's own "%3D" into "=", so its chip was never shown on)
  const chipRow = (list, on) => list.length ? `<nav class="chips ytv-cats" aria-label="Categories">${on ? '<a class="chip" href="#/ytv/home">All</a>' : ''}${list.map(c => `<a class="chip${c.p === on ? ' on' : ''}" href="#/ytv/home/${encodeURIComponent(c.p)}"${c.p === on ? ' aria-current="page"' : ''}>${esc(c.title)}</a>`).join('')}</nav>` : '';
  view.innerHTML = `<div class="ytv fade-in">${head('home')}<div id="ytv-cats">${chipRow(homeChips, cat)}</div><div id="ytv-rows"><div class="row">${skeletonWideCards()}</div></div></div>`;
  let d;
  try { d = await api(cat ? `/api/ytv/category?p=${encodeURIComponent(cat)}` : '/api/ytv/home', { timeout: 45000 }); if (!cat) homeChips = d.chips || []; else if (!homeChips.length) homeChips = (await api('/api/ytv/home', { timeout: 45000 }).catch(() => ({}))).chips || []; } catch (err) { if (here() && $('ytv-rows')) $('ytv-rows').innerHTML = `<p class="err">${esc(err.message)}</p>`; return; }
  if (!here() || !$('ytv-rows')) return;
  // (A category shows its place in the line of chips, and under it the narrower ones YouTube TV offers there.)
  const mine = homeChips.some(c => c.p === cat) ? homeChips : cat ? [...homeChips, ...(d.chips || []).filter(c => c.p === cat)] : homeChips;
  $('ytv-cats').innerHTML = chipRow(mine, cat) + (cat ? chipRow((d.chips || []).filter(c => !mine.some(q => q.p === c.p)), '') : '');
  $('ytv-rows').innerHTML = d.rows.map(r => `<h2>${esc(r.title)}</h2><div class="row">${r.items.map(cardHtml).join('')}</div>`).join('') || '<p class="muted">YouTube TV has nothing here right now.</p>';
  $('ytv-rows').querySelectorAll('.prog i[data-w]').forEach(e => { e.style.width = `${e.dataset.w}%`; });
}
async function libraryPage() {
  view.innerHTML = `<div class="ytv fade-in">${head('library')}<div id="ytv-rows"><div class="row">${skeletonWideCards()}</div></div></div>`;
  let d;
  try { d = await api('/api/ytv/library', { timeout: 45000 }); } catch (err) { if (here() && $('ytv-rows')) $('ytv-rows').innerHTML = `<p class="err">${esc(err.message)}</p>`; return; }
  if (!here() || !$('ytv-rows')) return;
  $('ytv-rows').innerHTML = d.items.length ? `<div class="row ytv-wrap">${d.items.map(c => cardHtml({ ...c, live: false, b: 0, e: 0, play: '' })).join('')}</div>` : '<p class="muted">Nothing recorded yet. Add shows, teams and films to your library in YouTube TV.</p>';
}

// ---- What a tap does ---------------------------------------------------------------------------
// (A mouse drags the guide sideways: public/cards.js. A drag is not taken for a tap.)
document.addEventListener('click', (e) => {
  if (!e.target.closest || !e.target.closest('.ytv')) return;
  if (epgDragged()) { e.preventDefault(); return; }
  const g = e.target.closest('[data-group]'); if (g && G) { G.group = g.dataset.group; pref.set('ytvGroup', G.group); return drawGuide(); }
  if (epgStep(e, $('ytv-in'))) return;
  const f = e.target.closest('[data-fav]');
  if (f) { const s = favs(); if (s.has(f.dataset.fav)) s.delete(f.dataset.fav); else s.add(f.dataset.fav); pref.set('ytvFavs', [...s]); const on = s.has(f.dataset.fav); f.classList.toggle('on', on); f.textContent = on ? '★' : '☆'; f.setAttribute('aria-pressed', on); return; }
  if (e.target.closest('[data-locked]')) { e.preventDefault(); return toast('This channel isn’t in your YouTube TV membership. Add it at tv.youtube.com.'); }
  const p = e.target.closest('[data-play]');
  if (p) { e.preventDefault(); if (p.dataset.play) { handRows(p); playYtv(p.dataset.play, p.dataset.t || ''); } return; }
  const l = e.target.closest('[data-later]');
  if (l) { e.preventDefault(); const b = Number(l.dataset.later); toast(`${l.dataset.t} · ${dayName(b)} ${clock(b)}`); }
});
// A channel tapped in the guide: the guide's channels as it shows them (its group, none it can't play) go to the player,
// for the steering wheel's next and previous. Anything tapped elsewhere (Home, the library) has no list.
function handRows(p) {
  const row = G && p.closest('.epg-row[data-row]');
  if (!row) return handChannels(null);
  const rows = G.rows.filter(inGroup).filter(r => r.play && !(r.airs.find(onNow) || {}).locked), i = rows.findIndex(r => r.id === row.dataset.row);
  const list = rows.map((r, k) => ({ sk: 'ytv', id: k === i ? p.dataset.play : r.play, name: r.name }));
  handChannels(list, i, (c) => playYtv(c.id, c.name, true)); // (a channel step plays where the channel before it played)
}
/** Play a channel or programme: YouTube TV's own app opens it in the person's hidden browser on the server, signed in
 *  with the code they added YouTube TV with, and its picture comes to the player. (By its id too: a phone, Up Next, a
 *  following screen's "Play for everyone", public/playback.js openPlayer.) A following screen at Choose is asked "Play
 *  where?" first (public/follow.js); `justHere`: answered already. */
let opening = false;
export async function playYtv(id, title = '', justHere = false) {
  if (takeTile('ytv', id, { title })) return; // (adding tiles to a multi-view: added, not opened here. public/mvadd.js)
  if (opening) return;
  if (!justHere && askWhere('video', { sk: 'ytv', id: String(id), title }, () => playYtv(id, title, true))) return;
  opening = true;
  try {
    if (!(await mayPlay('ytv', title))) return; // (playing on another of the person's screens: asked first, public/takeover.js)
    toast(`Starting ${title || 'YouTube TV'}…`);
    await api('/api/ytv/open', { body: { id }, timeout: 75000 });
    stopMusic(); // (the person's one sound card on the server is YouTube TV's from here)
    openPlayer('ytv', id, false, true);
  } catch (err) {
    toast((err && err.message) || 'YouTube TV didn’t start that.');
    if (err && err.code === 'YTV_SIGNED_OUT') { await reloadSession().catch(() => {}); showYtv(); } // (Google ended the sign-in: the code screen again)
  } finally { opening = false; }
}
