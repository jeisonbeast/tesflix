// Home: the billboard and its rows.
import { $, continueOrder, esc, enc, isTesla, routeNow, CHOOSE } from './util.js';
import { nextBtn } from './guest.js';
import { serviceOfKind } from './services.js';
import { HELD, backdrop, chrome, rememberArt } from './app.js';
let missTimer = null; // asks a source that didn't answer again (below)
import { PLAY_DARK, allSections, api, buildSections, homeCache, homeKeepKey, homeRefreshed, homeShown, keptHome, left, liveSources, loadHomes, pref, sectionCache, sized, smooth, sourceName, sources, startHome, view } from './core.js';
import { card, channelTile, epCode, liveCard, playHref, skeletonHome, skeletonRows, skeletonWideCards } from './cards.js';
import { showLibraries, showWelcome, ytSignedIn } from './setup.js';
import { ytWarm } from './youtube.js';
import { fitMeta, swipeable, tickAt, turns } from './billboard.js';
import { renderNext } from './phones.js';

// ---- Home's billboard ----
// The top of Home: what you're watching, full width under the header, on the
// show's own fanart and title logo. With several items it moves to the next
// every 5 s; a touch ON IT (or on the Continue Watching row it moves) holds it for
// 8 s, its timer stopped where it was and carrying on from there; a touch anywhere
// else on the page doesn't. A swipe across it (or a tap on a tick) picks the next or the one
// before, its 5 s starting afresh. It never moves by itself for people who reduce motion, or while a
// player or game is open over it.
const BB_SECS = 5, BB_MAX = 8;
let bbIdx = 0, bbItems = [], bbTurn = null;
// The Continue Watching row is the person's while they are in it: a touch or a scroll there holds the billboard for
// fifteen seconds (it used to move on and pull the row back to its own card under their finger, 2026-12-06), and once
// they have moved the row the billboard no longer scrolls it, only marks its card.
let cwAt = -1e9, cwMoved = false;
const inRow = () => performance.now() - cwAt < 15000;
let bbCards = []; // where each of the billboard's items is in the Continue Watching row
const bbBg = (it) => it.bg || it.art || it.thumb;
function billboard(items) {
  bbItems = items.slice(0, BB_MAX);
  if (bbIdx >= bbItems.length) bbIdx = 0;
  return `<section class="bb" id="bb" aria-roledescription="carousel" aria-label="Continue watching">
    <div class="bb-art">${bbItems.map((it, i) => `<div class="bb-slide${i === bbIdx ? ' on' : ''}"><img ${i === bbIdx ? '' : 'loading="lazy" '}src="${sized(bbBg(it), 1920, 1080)}" alt=""></div>`).join('')}</div>
    <div class="bb-text" id="bb-text">${bbText(bbItems[bbIdx])}</div>
    ${bbItems.length > 1 ? `<div class="bb-ticks" role="group" aria-label="Choose what's shown">${bbItems.map((it, i) => `<button class="bb-tick${i < bbIdx ? ' done' : ''}" type="button" data-bb="${i}" aria-label="Show ${esc(it.type === 'episode' && it.grandparent ? it.grandparent : it.title)}"><span><i></i></span></button>`).join('')}<span class="bb-count" id="bb-count">${bbIdx + 1} of ${bbItems.length}</span></div>` : ''}
  </section>`;
}
// Year, length, rating and quality under the billboard's title: 2026 · 21m · TV-14 · HD.
const runtime = (s) => { const m = Math.round(s / 60); return m >= 60 ? `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}` : `${Math.max(1, m)}m`; };
const quality = (r) => { const v = String(r || '').toLowerCase(), n = parseInt(v, 10); return v === '4k' || n >= 2000 ? '4K' : n >= 720 ? 'HD' : n > 0 || v === 'sd' ? 'SD' : ''; };
function bbMeta(it) {
  const plain = [it.year, it.duration ? runtime(it.duration) : ''].filter(Boolean), tags = [it.contentRating, quality(it.resolution)].filter(Boolean);
  return plain.length || tags.length ? `<div class="bb-meta">${plain.map(x => `<span class="g">${esc(String(x))}</span>`).join('')}${tags.map(x => `<span><b class="tag">${esc(String(x))}</b></span>`).join('')}</div>` : '';
}
function bbText(it) {
  const isEp = it.type === 'episode';
  const name = isEp && it.grandparent ? it.grandparent : it.title;
  const pct = it.viewOffset && it.duration ? Math.min(100, it.viewOffset / it.duration * 100) : 0;
  return `<div class="eyebrow">${pct ? 'Continue watching' : 'Up next'} · ${esc(sourceName(it.sk))}</div>
    ${it.logo ? `<img class="bb-logo" src="${sized(it.logo, 900, 300)}" alt="${esc(name)}" data-onerr="h1">` : `<h1>${esc(name)}</h1>`}
    ${isEp ? `<div class="line">${esc([epCode(it), it.title].filter(Boolean).join(': '))}</div>` : ''}
    ${bbMeta(it)}
    <div class="row-btns">
      <a class="btn" href="${playHref(it)}">${PLAY_DARK}${CHOOSE ? 'Play for everyone' : pct ? 'Resume' : 'Play'}${pct ? `<span class="resume-left"><span class="resume-bar"><i data-w="${pct}"></i></span>${left(it.duration - it.viewOffset)}</span>` : ''}</a>
      ${it.showId ? `<a class="btn ghost" href="#/show/${it.sk}/${enc(it.showId)}">Episodes</a>` : ''}
      ${CHOOSE ? nextBtn(it) : ''}
    </div>`;
}
// The glow behind the page is the title showing, kept as the one a page with no picture of its own opens on.
function bbGlow() { const it = bbItems[bbIdx]; if (!it) return; rememberArt(bbBg(it)); backdrop(bbBg(it)); }
function bbShow(i, byHand) {
  const bb = $('bb');
  if (!bb || !bbItems.length) return;
  bbIdx = (i + bbItems.length) % bbItems.length;
  bbGlow();
  if (bbTurn) bbTurn.restart();
  bb.querySelectorAll('.bb-slide').forEach((s, j) => {
    s.classList.toggle('on', j === bbIdx);
    if (j === bbIdx) { const im = s.querySelector('img'); im.removeAttribute('loading'); im.style.animation = 'none'; void im.offsetWidth; im.style.animation = ''; }
  });
  bb.querySelectorAll('.bb-tick').forEach((t, j) => { t.classList.toggle('done', j < bbIdx); t.querySelector('i').style.width = ''; });
  const text = $('bb-text');
  text.classList.add('swap');
  setTimeout(() => { if ($('bb-text') === text) { text.innerHTML = bbText(bbItems[bbIdx]); fitMeta(text); text.classList.remove('swap'); } }, 220);
  if ($('bb-count')) $('bb-count').textContent = `${bbIdx + 1} of ${bbItems.length}`;
  bbFrame(!cwMoved);
}
// Frame the billboard's card in Continue Watching and keep it in view.
function bbFrame(scroll) {
  const row = view.querySelector('[data-cw]');
  if (!row) return;
  const cards = [...row.children];
  const at = bbCards[bbIdx] ?? bbIdx;
  cards.forEach((c, j) => c.classList.toggle('bb-cur', j === at));
  const card = cards[at];
  if (!scroll || !card) return;
  const left = card.offsetLeft - row.offsetLeft, right = left + card.offsetWidth;
  if (left < row.scrollLeft || right > row.scrollLeft + row.clientWidth) row.scrollTo({ left: Math.max(0, left - 24), behavior: smooth() });
}
let bbOver = false; // a mouse is resting on the billboard (as on the Games shelf: games.js)
function bbStart() {
  if (bbTurn) bbTurn.stop();
  if (!inRow()) cwMoved = false; // (Home drawn afresh: the row is back at its start)
  // Held as every billboard is (lib: billboard.js turns), and while a mouse is over it, its Continue Watching row is in use or a game is over Home. (A tap holds nothing.)
  bbTurn = turns({ secs: BB_SECS, alive: () => !!$('bb'), hold: () => bbItems.length < 2 || bbOver || inRow() || !!$('game'),
    bar: () => { const bb = $('bb'); return bb && bb.querySelector(`.bb-tick[data-bb="${bbIdx}"] i`); }, next: () => bbShow(bbIdx + 1, false) });
}
const rowTouched = (e) => { const box = $('bb') && e.target.closest && e.target.closest('[data-cw], .rw'); if (box && (box.matches('[data-cw]') || box.querySelector('[data-cw]'))) { cwAt = performance.now(); cwMoved = true; } }; // (the row, or the arrows beside it)
for (const ev of ['pointerdown', 'touchmove', 'wheel']) view.addEventListener(ev, rowTouched, { passive: true });
view.addEventListener('click', (e) => { // (a tap on a tick picks its title; a swipe across the billboard goes to the next or the one before: swipeable)
  if (!$('bb') || !e.target.closest('#bb, [data-cw]')) return;
  const t = e.target.closest('[data-bb]');
  if (t) { bbShow(Number(t.dataset.bb), true); return; }
  const box = e.target.closest('#bb .bb-ticks'); // (a phone's pager: a tap anywhere along it, billboard.js tickAt)
  if (box) { const i = tickAt(box, e); if (i >= 0) bbShow(i, true); }
});

// Signed in to Twitch: their follows can be asked for.
const twitchMine = () => !CHOOSE && sources().some(x => x.kind === 'twitch' && x.signedIn);
export async function showHome(quiet) {
  // YouTube is on from the start, so "no media yet" means no library besides it.
  const media = sources().filter(x => x.kind !== 'youtube');
  if (!CHOOSE && !media.length && !(sources().length && pref.get('skipWelcome', false))) return showWelcome();
  const pending = sources().find(x => !x.librariesChosen);
  if (pending && !CHOOSE) return showLibraries(pending.id, true);
  if (!quiet) {
    if (homeCache) { buildSections(); loadHomes(() => homeRefreshed()); }        // been here: show it, refresh behind
    else if (keptHome()) await allSections();                                    // reload: the copy kept on this car
    else {                                                                       // first time: placeholders, fill in as each answers
      startHome();
      chrome(true, 'home');
      view.innerHTML = skeletonHome();
      loadHomes(() => homeRefreshed());
      return;
    }
  }
  if (!sectionCache) buildSections();
  chrome(true, 'home');
  // One row, most recent first across the sources. The billboard takes the first of it whose service says
  // its pictures suit it (services.js: `billboard`); if none does, it takes what there is.
  const order = continueOrder(homeCache), cont = order.map(x => x.it);
  const fit = order.map((x, i) => ((serviceOfKind(x.kind) || {}).billboard ? i : -1)).filter(i => i >= 0);
  bbCards = (fit.length ? fit : cont.map((x, i) => i)).slice(0, BB_MAX);
  const shown = bbCards.map(i => cont[i]);
  const live = liveSources();
  const many = sources().filter(x => x.kind !== 'youtube').length > 1; // YouTube has its own tab
  const top = shown[0], bbHtml = top ? billboard(shown) : ''; // (billboard() sets bbItems, and bbIdx to one of them)
  if (top) bbGlow(); else backdrop(HELD);
  view.innerHTML = `
    ${bbHtml}
    <div data-upnext hidden><h2>Up Next <button class="btn-s un-clear" type="button" data-un-clear>Clear</button></h2><div class="row"></div></div>
    ${cont.length > 1 ? `<h2>Continue Watching</h2><div class="row" data-cw>${cont.map(i => card(i, true, true)).join('')}</div>` : ''}
    ${ytSignedIn() ? `<h2><a href="#/yt">Recommended on YouTube</a></h2><div class="row" data-yt-home>${skeletonWideCards()}</div>` : ''}
    ${twitchMine() ? '<div data-live-now hidden><h2><a href="#/twitch">Live now</a></h2><div class="row"></div></div>' : ''}
    ${live.length ? `<h2><a href="#/tv">Your Channels</a></h2><div class="row" data-fav="${live[0].id}"><p class="muted">${CHOOSE ? 'The vehicle’s favorite channels show here.' : 'Tap ☆ on a channel to keep it here.'}</p></div>` : ''}
    ${homeRows(many)}
    ${homeCache.some(x => x.failed && !x.h) ? `<p class="home-miss">${homeCache.filter(x => x.failed && !x.h).map(x => esc(x.s.name)).join(', ')} didn’t answer. <button class="btn-s" id="home-retry">Retry</button></p>` : ''}
    ${homeCache.some(x => !x.h && !x.failed) ? skeletonRows(1) : ''}`;
  homeShown();
  renderNext(); // (Up Next, when anything is in it)
  if (top) {
    // The billboard runs under the header and across the full width (less a desktop scrollbar).
    document.documentElement.style.setProperty('--bar-h', `${$('bar').offsetHeight}px`);
    document.documentElement.style.setProperty('--sbw', `${innerWidth - document.documentElement.clientWidth}px`);
    bbFrame(false);
    bbStart();
    fitMeta($('bb'));
    swipeable($('bb'), { next: () => bbShow(bbIdx + 1, true), prev: () => bbShow(bbIdx - 1, true), many: () => bbItems.length > 1 });
    bbOver = false;
    if ($('bb')) {
      $('bb').onpointermove = (e) => { bbOver = e.pointerType === 'mouse' && !isTesla; };
      $('bb').onpointerleave = () => { bbOver = false; };
    }
  }
  // Live now: the Twitch channels this person follows that are live (the row shows only when there are some).
  const ln = view.querySelector('[data-live-now]');
  if (ln) api('/api/twitch/following').then(({ channels }) => {
    const on = (channels || []).filter(c => c.live).map(c => c.live).slice(0, 20);
    if (!on.length || !document.contains(ln)) return;
    ln.querySelector('.row').innerHTML = on.map(liveCard).join('');
    ln.hidden = false;
  }).catch(() => {});
  if ($('home-retry')) $('home-retry').onclick = () => { $('home-retry').disabled = true; loadHomes(() => homeRefreshed()); };
  // A source that didn't answer is asked again by itself, every 20 seconds while Home is on screen: a media server
  // that starts after TesFlix (or wakes, or comes back from an update) shows up without anyone pressing Retry.
  clearTimeout(missTimer);
  const askAgain = () => {
    if (!homeCache || !homeCache.some(x => x.failed) || !['#/', ''].includes(routeNow())) return;
    loadHomes(() => homeRefreshed()).catch(() => {}).then(() => { clearTimeout(missTimer); missTimer = setTimeout(askAgain, 20000); });
  };
  if (homeCache.some(x => x.failed)) missTimer = setTimeout(askAgain, 20000);
  // Libraries without their own rows (IPTV films) show their first page instead.
  for (const s of sectionCache.filter(x => x.type !== 'music' && !rowSections().has(`${x.sk}/${x.key}`))) {
    api(`/api/src/${s.sk}/section/${enc(s.key)}?start=0`).then(r => {
      const el = view.querySelector(`[data-sec="${CSS.escape(s.sk + '/' + s.key)}"]`);
      if (el) el.innerHTML = r.items.slice(0, 24).map(i => card(i)).join('') || '<p class="muted">Nothing here yet.</p>';
    }).catch(() => {});
  }
  if (ytSignedIn()) {
    // Drawn at once from the copy kept on the car (like Plex's rows), then refreshed.
    const ytKey = `${homeKeepKey()}.yt`;
    let shown = '';
    const draw = (items) => {
      const el = view.querySelector('[data-yt-home]');
      const sig = JSON.stringify(items.map(i => i.id));
      if (!el || sig === shown) return;
      shown = sig;
      el.innerHTML = items.map(i => card(i, true)).join('');
    };
    const drop = () => { const el = view.querySelector('[data-yt-home]'); if (el) { const box = el.closest('.rw') || el; box.previousElementSibling.remove(); box.remove(); } };
    if (!CHOOSE) try { const k = JSON.parse(localStorage.getItem(ytKey) || 'null'); if (k && Date.now() - k.at < 864e5 && k.items.length) draw(k.items); } catch {}
    api('/api/yt/feed/home').then(r => {
      if (!r.items.length) { if (!shown) drop(); return; }
      const items = r.items.slice(0, 20);
      draw(items);
      ytWarm(items.slice(0, 3));
      if (!CHOOSE) try { localStorage.setItem(ytKey, JSON.stringify({ at: Date.now(), items })); } catch {}
    }).catch(() => { if (!shown) drop(); });
  }
  if (live.length) {
    api(`/api/src/tv/live/channels?group=${enc(':fav')}`).then(r => { // (favorites from every provider)
      const el = view.querySelector('[data-fav]');
      if (el && r.channels.length) el.innerHTML = r.channels.slice(0, 24).map(channelTile).join('');
    }).catch(() => {});
  }
}

// Rows the sources provide ("Recently Added Movies" and so on), then a plain
// row for any library that has none.
const rowSections = () => new Set((homeCache || []).flatMap(({ s, h }) => h && h.rows ? h.rows.map(r => `${s.id}/${r.section}`) : []));
function homeRows(many) {
  const out = [];
  for (const { s, h } of homeCache || []) {
    if (!h) continue;
    for (const r of h.rows || []) {
      // Name the library only when it tells two rows apart: the title doesn't say it
      // and there's another library of the same kind ("Movies" and "Movies 4K").
      const sec = (sectionCache || []).find(x => x.sk === s.id && String(x.key) === String(r.section));
      const twins = sec && (sectionCache || []).filter(x => x.type === sec.type).length > 1;
      const tag = [twins && r.library && !r.title.toLowerCase().includes(r.library.toLowerCase()) ? r.library : '', many ? s.name : ''].filter(Boolean).join(' · ');
      out.push(`<h2><a href="#/lib/${s.id}/${enc(r.section)}">${esc(r.title)}</a>${tag ? ` <span class="src-tag">${esc(tag)}</span>` : ''}</h2>
        <div class="row">${r.items.map(i => card(i)).join('')}</div>`);
    }
  }
  const seen = rowSections();
  for (const sec of sectionCache || []) {
    if (seen.has(`${sec.sk}/${sec.key}`) || sec.type === 'music') continue; // music has its own tab
    out.push(`<h2><a href="#/lib/${sec.sk}/${enc(sec.key)}">${esc(sec.title)}</a>${many ? ` <span class="src-tag">${esc(sec.source)}</span>` : ''}</h2>
      <div class="row" data-sec="${esc(sec.sk + '/' + sec.key)}"></div>`);
  }
  return out.join('');
}
