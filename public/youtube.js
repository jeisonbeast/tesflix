// YouTube: Home, subscriptions, history, playlists and search, and signing in.
import { $, esc, enc, CHOOSE } from './util.js';
import { GUEST_YT } from './guest.js';
import { goTo, routeNow } from './util.js';
import { HELD, backdrop, chrome, codeTiles, forgetPage } from './app.js';
import { allSections, api, prefs, reloadSession, toast, view, sources } from './core.js';
import { BRAND, ICONS } from './icons.js';
import { card, liveCard, shortsGrid, shortsRow, skeletonVideos } from './cards.js';
import { setupPage, waitLine } from './setup.js';
import { stopWatchingEnd, watchEnd } from './library.js';
import { mzPlayButtons } from './music.js';
import { unlockAudio } from './player.js';
import { handPlaylist } from './playlist.js';
import { playShorts } from './shorts.js';

// ---- YouTube --------------------------------------------------------------------------
// Signed in like a TV: a code you approve at google.com/device on your phone.

export let ytTimer = null;
// YouTube videos take ~5 s to look up the first time: ask the server to look up the
// top of a feed, and a card as soon as a finger touches it (before the tap lands).
const ytWarmed = new Set();
export function ytWarm(items) {
  if (CHOOSE) return; // (nothing plays here)
  const ids = items.map(i => i && (i.sk === 'youtube' || !i.sk) ? i.id : null).filter(id => id && !i_live(items, id) && !ytWarmed.has(id));
  if (!ids.length) return;
  ids.forEach(id => ytWarmed.add(id));
  const q = prefs().quality === 'auto' ? 1080 : Number(prefs().quality);
  api('/api/yt/warm', { body: { ids, q } }).catch(() => {});
}
const i_live = (items, id) => items.some(i => i && i.id === id && i.live);
document.addEventListener('pointerdown', (e) => {
  const a = e.target.closest && e.target.closest('a[href^="#/play/youtube/"]');
  if (a) ytWarm([{ sk: 'youtube', id: decodeURIComponent(a.getAttribute('href').slice('#/play/youtube/'.length)) }]);
}, { passive: true, capture: true });

// How long a playlist runs: "43 min", "2 h 51 min".
const span = (s) => { const m = Math.round(s / 60), h = Math.floor(m / 60); return [h ? `${h.toLocaleString()} h` : '', m % 60 || !h ? `${m % 60} min` : ''].filter(Boolean).join(' '); };
export async function showYouTube(tab = 'home', arg) {
  await allSections();
  chrome(true, 'yt');
  backdrop(HELD);
  const st = CHOOSE ? { signedIn: sources().some(x => x.kind === 'youtube' && x.signedIn) } : await api('/api/yt/status'); // (a guest is never offered the vehicle's sign-in)
  const chips = [['home', 'Home'], ['shorts', `<span class="shorts-ico" aria-hidden="true">${ICONS.shorts}</span>Shorts`], ['live', '<i class="yl-dot"></i>Live'], ['subs', 'Subscriptions'], ['library', 'Library'], ['history', 'History']].filter(([k]) => !CHOOSE || GUEST_YT.includes(k))
    .map(([k, l]) => `<a class="chip${k === tab ? ' on' : ''}" href="#/yt/${k}">${l}</a>`).join('');
  const signinCard = st.signedIn ? '' : `<div class="yt-signin glass"><div><b>Sign in to YouTube</b><span>See your Home, subscriptions, history and playlists. Search works without signing in.</span></div><a class="btn" href="#/yt-signin">Sign in</a></div>`;
  // (No search box of its own: the one at the top searches YouTube while a YouTube page is open.)
  view.innerHTML = `<div class="lib-head"><h1>YouTube</h1><nav class="chips lib-tabs" aria-label="YouTube">${chips}</nav></div>
    ${CHOOSE ? '' : signinCard}<div id="yt-body">${skeletonVideos()}</div>`;
  const body = $('yt-body');
  const grid = (items) => items.length ? `<div class="vgrid">${items.map(i => card(i, true)).join('')}</div>` : '<p class="muted">Nothing here.</p>';
  try {
    if (tab === 'search' && arg) {
      const r = await api(`/api/src/youtube/search?q=${enc(arg)}`);
      body.innerHTML = `<h2>Results for “${esc(arg)}”</h2>${grid(r.items)}`;
      ytGlow(r.items);
    } else if (tab === 'pl' && arg) {
      const r = await api(`/api/src/youtube/children/${enc(arg)}`);
      // A playlist plays through from the video tapped (public/playlist.js), or all of it: Play, Shuffle.
      const secs = r.items.reduce((s, i) => s + (i.duration || 0), 0), n = r.items.length;
      body.innerHTML = `<div class="yt-pl"><h2>${esc(r.title)}</h2><div class="meta">${[`${n.toLocaleString()} video${n === 1 ? '' : 's'}`, secs >= 60 ? span(secs) : ''].filter(Boolean).join(' · ')}</div>
        ${n ? mzPlayButtons('yt-play', 'yt-shuf') : ''}</div>${grid(r.items)}`;
      const open = (i, shuffle) => { const v = handPlaylist({ id: arg, title: r.title, items: r.items, i, shuffle, all: true }); if (v) { if (!CHOOSE) unlockAudio(); goTo(`#/play/youtube/${enc(v.id)}`); } };
      if (n) { $('yt-play').onclick = () => open(0); $('yt-shuf').onclick = () => open(0, true); }
      const cards = [...body.querySelectorAll('.vgrid > .card')];
      body.querySelector('.vgrid')?.addEventListener('click', (e) => { const i = cards.indexOf(e.target.closest('.card')); if (i >= 0) handPlaylist({ id: arg, title: r.title, items: r.items, i }); });
      ytGlow(r.items);
      ytWarm(r.items.slice(0, 1));
    } else if (tab === 'live') {
      // Official 24/7 live streams, picked by hand (lib/youtube.js LIVE_CATS), by category.
      const { categories } = await api('/api/yt/live');
      const cat = categories.some(c => c.key === arg) ? arg : categories[0].key;
      const cats = `<div class="chips yl-cats">${categories.map(c => `<a class="chip${c.key === cat ? ' on' : ''}" href="#/yt/live/${c.key}">${esc(c.name)}</a>`).join('')}</div>`;
      body.innerHTML = cats + skeletonVideos();
      const r = await api(`/api/yt/live/${enc(cat)}`);
      if (!$('yt-body') || !routeNow().startsWith('#/yt/live')) return;
      body.innerHTML = cats + (r.items.length ? `<div class="vgrid">${r.items.map(liveCard).join('')}</div>` : '<p class="muted">Nothing is live here right now.</p>');
      ytGlow(r.items);
      ytWarm(r.items.slice(0, 2));
    } else if (tab === 'library') {
      if (!st.signedIn) { body.innerHTML = '<p class="muted">Sign in to see your playlists.</p>'; return; }
      const r = await api('/api/yt/feed/library');
      body.innerHTML = `<div class="pl-grid">${r.playlists.map(pl => `<a class="pl-tile glass" href="#/yt/pl/${enc(pl.id)}">${ICONS.yt}<b>${esc(pl.title)}</b></a>`).join('')}</div>`;
    } else if (tab === 'shorts') {
      // Shorts: as YouTube's app has them, no list first: the first of the person's own plays at once, in this page's place
      // (Back leaves the player for the page before), and a swipe moves through the rest (public/shorts.js).
      const r = await api('/api/yt/feed/shorts');
      if (!$('yt-body') || !routeNow().startsWith('#/yt/shorts')) return;
      if ((r.shorts || []).length) { forgetPage(routeNow()); if (playShorts(r.shorts, 0, r.next || null, true)) return; }
      body.innerHTML = '<p class="muted">YouTube has no Shorts for you right now.</p>';
    } else if ((tab === 'subs' || tab === 'history') && !st.signedIn) {
      body.innerHTML = '<p class="muted">Sign in to see this.</p>';
    } else {
      const cont = tab === 'home' ? (await api('/api/src/youtube/home').catch(() => ({ continue: [] }))).continue : [];
      const kind = tab === 'subs' ? 'subs' : tab === 'history' ? 'history' : 'home';
      const r = await api(`/api/yt/feed/${kind}`);
      const items = r.items || [];
      const empty = r.signedOut ? `<p class="muted">${CHOOSE ? 'Search above to find a video.' : 'Search above, or sign in to see your recommendations.'}</p>`
        : (r.shorts || []).length ? `${grid(items.slice(0, 8))}${shortsRow(r.shorts)}${items.length > 8 ? grid(items.slice(8)) : ''}` : grid(items);
      body.innerHTML = `${cont.length ? `<h2>Continue watching</h2><div class="row">${cont.map(i => card(i, true)).join('')}</div>${r.signedOut ? '' : '<h2>Recommended</h2>'}` : ''}${empty}<div id="yt-end" class="grid-end"></div>`;
      ytGlow([...cont, ...items]);
      ytWarm([...cont.slice(0, 1), ...items.slice(0, 3)]);
      endless(r, kind);
    }
  } catch (err) {
    body.innerHTML = `<p class="err">${esc(err.message)}</p>`;
  }
}

// A channel's page (lib/ytchannel.js): its banner, picture and name, then its videos, Shorts and live streams. Opened from the
// channel's name under a video, in the player, or beside a Short.
const YC_TABS = { videos: 'Videos', shorts: 'Shorts', live: 'Live' };
export async function showYtChannel(id, tab = 'videos') {
  await allSections();
  chrome(true, 'yt');
  const here = () => routeNow().startsWith(`#/yt/ch/${id}`) && !!$('yt-body');
  // (From one tab to another the head stays as it is: only the list under it is read again.)
  if (!($('yc-head') && $('yc-head').dataset.id === id)) { backdrop(HELD); view.innerHTML = `<div class="yc-head" id="yc-head"><div class="yc-pic sk"></div></div><div id="yt-body">${skeletonVideos()}</div>`; }
  else { $('yt-body').innerHTML = skeletonVideos(); view.querySelectorAll('.yc-tabs .chip').forEach(a => a.classList.toggle('on', a.dataset.tab === tab)); }
  let r;
  try { r = await api(`/api/yt/channel/${enc(id)}?tab=${enc(tab)}`); }
  catch (err) { if (here()) $('yt-body').innerHTML = `<p class="err">${esc(err.message)}</p>`; return; }
  if (!here() || (routeNow().split('/')[4] || 'videos') !== tab) return;
  if ($('yc-head').dataset.id !== id) {
    $('yc-head').dataset.id = id;
    $('yc-head').innerHTML = `${r.banner ? `<img class="yc-banner" src="${esc(r.banner)}" alt="" data-onerr="remove">` : ''}
      <div class="yc-who">${r.avatar ? `<img class="yc-pic" src="${esc(r.avatar)}" alt="" data-onerr="remove">` : ''}<div><h1>${esc(r.title)}</h1><p>${esc([r.handle, r.subs ? `${r.subs} subscribers` : ''].filter(Boolean).join(' · '))}</p></div>
      <nav class="chips yc-tabs" aria-label="${esc(r.title)}">${r.tabs.map(k => `<a class="chip${k === tab ? ' on' : ''}" data-tab="${k}" href="#/yt/ch/${enc(id)}/${k}">${YC_TABS[k]}</a>`).join('')}</nav></div>`;
    if (r.banner || r.avatar) backdrop(r.banner || r.avatar);
  }
  const list = [...r.items, ...r.shorts];
  $('yt-body').innerHTML = `${list.length ? (tab === 'shorts' ? shortsGrid(r.shorts) : `<div class="vgrid">${r.items.map(i => (i.live ? liveCard({ ...i, channel: '', watching: (/^([\d.,]+[KMB]?) watching/.exec(i.channel) || [])[1] }) : card(i, true))).join('')}</div>`) : '<p class="muted">Nothing here.</p>'}<div id="yt-end" class="grid-end"></div>`;
  ytWarm(r.items.slice(0, 2));
  endless(r, tab === 'shorts' ? 'shorts' : 'channel', (next) => `/api/yt/channel/${enc(id)}?tab=${enc(tab)}&next=${enc(next)}`);
}
// A channel's name under a video: its page, the video not opened.
document.addEventListener('click', (e) => {
  const by = e.target.closest && e.target.closest('[data-yc]');
  if (!by) return;
  e.preventDefault(); e.stopPropagation();
  goTo(`#/yt/ch/${enc(by.dataset.yc)}`);
}, true);

// More videos as you scroll, like youtube.com. Shorts on later pages become another Shorts row.
function endless(first, kind, more = (next) => `/api/yt/feed/${kind}?next=${enc(next)}`) {
  let next = first.next || '';
  const seen = new Set([...(first.items || []), ...(first.shorts || [])].map(v => v.id));
  let loading = false;
  stopWatchingEnd();
  if (!next || !$('yt-end')) return;
  watchEnd($('yt-end'), async (es) => {
    if (!es[0].isIntersecting || loading || !next || !$('yt-end')) return;
    loading = true;
    try {
      const end = $('yt-end'), r = await api(more(next));
      if ($('yt-end') !== end) return; // (another page or tab since)
      next = r.next || '';
      const fresh = (r.items || []).filter(v => !seen.has(v.id));
      const shorts = (r.shorts || []).filter(v => !seen.has(v.id));
      [...fresh, ...shorts].forEach(v => seen.add(v.id));
      const html = (fresh.length ? `<div class="vgrid">${fresh.map(i => card(i, true)).join('')}</div>` : '') + (kind === 'shorts' ? shortsGrid(shorts) : shortsRow(shorts)); // (the Shorts tab: more tiles in its grid)
      $('yt-end').insertAdjacentHTML('beforebegin', html);
      if (!fresh.length && !shorts.length && next) next = ''; // nothing new: stop asking
    } catch { next = ''; }
    loading = false;
  }, '1200px 0px');
}

// The color behind YouTube comes from the first video on the page, like Home's.
const ytGlow = (list) => { const it = (list || []).find(i => i.art || i.thumb); if (it) backdrop(it.art || it.thumb); };


export async function showYtSignin() {
  await allSections();
  chrome(false);
  clearTimeout(ytTimer);
  const opts = { close: '#/yt' };
  setupPage(`<div class="sc-body sc-center">${waitLine('Getting a code from Google…')}</div>`, { ...opts, narrow: true });
  let r;
  try { r = await api('/api/yt/signin', { body: {} }); }
  catch (err) { setupPage(`<div class="sc-body sc-center"><h1>Couldn’t start the sign-in</h1><p class="err">${esc(err.message)}</p><a class="btn" href="#/yt">Back</a></div>`, { ...opts, narrow: true }); return; }
  setupPage(`<div class="sc-qr"><div class="qr">${r.qr}</div></div>
    <div class="sc-body">
      <div class="sc-title"><span class="ob-ico yt">${BRAND.youtube}</span><h1>Sign in to YouTube</h1></div>
      <ol class="sc-steps">
        <li><span>1</span>Open <b>google.com/device</b></li>
        <li><span>2</span>${codeTiles(r.code)}</li>
        <li><span>3</span>Tap <b>Allow</b></li>
      </ol>
      ${waitLine('Waiting for Google…', 'yt-state')}
    </div>`, opts);
  const poll = async () => {
    if (routeNow() !== '#/yt-signin') return;
    try {
      const s = await api('/api/yt/signin');
      if (s.state === 'done') { toast('Signed in to YouTube'); await reloadSession(); goTo('#/yt'); return; }
      if (s.state === 'error') { $('yt-state').className = 'err'; $('yt-state').textContent = s.message || 'Google didn’t accept the sign-in.'; return; }
      if (s.state === 'none') return showYtSignin();
    } catch {}
    ytTimer = setTimeout(poll, 3000);
  };
  ytTimer = setTimeout(poll, 3000);
}
