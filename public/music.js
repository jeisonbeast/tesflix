// Music from Plex or Jellyfin: the library pages, the queue, and the Now Playing screen.
import { $, esc, enc, queueRows, queueTo, CHOOSE } from './util.js';
import { guestMusic } from './guest.js';
import { askWhere, serverNow } from './follow.js';
import { cardMeta, keepMedia, keepPlaying, keepPosition, mediaButtons, skipTally } from './util.js';
import { goTo, routeNow } from './util.js';
import { Player, unlockAudio, audioContext, pageSpeed, soundHeard } from './player.js';
import { HELD, backdrop, chrome, route } from './app.js';
import { PLAY_DARK, allSections, api, myBuild, sectionCache, sized, sources, toast, view } from './core.js';
import { itemHref, pageArt, skeletonRows, skeletonShow } from './cards.js';
import { watchEnd } from './library.js';
import { QUEUE_AT, carId, publishState } from './phones.js';
import { isOne, mayPlay } from './takeover.js';

// ---- Music (Plex, Jellyfin) --------------------------------------------------------
// A Music tab per music library: For you (its rows, artists, playlists), Albums,
// Artists, Playlists. Album and artist pages sit on the artist's hero art when the server
// has it. Songs play as sound only through the same player engine as video (Web Audio), so
// they keep playing while you drive; a mini player rides above the dock and opens Now Playing.
export const MUSIC_ICON = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18V5l12-2v13"></path><circle cx="6" cy="18" r="3"></circle><circle cx="18" cy="16" r="3"></circle></svg>';
const M_PREV = '<svg width="30" height="30" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6 5h2v14H6zM20 5v14L9.5 12z"></path></svg>';
const M_NEXT = '<svg width="30" height="30" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M16 5h2v14h-2zM4 5v14l10.5-7z"></path></svg>';
const M_STOP = '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"></path></svg>';
// YouTube Music's thumbs: up puts the song in Liked music, down tells YouTube Music not to play it for you. Filled when set.
const M_THUMB = (down, on) => `<svg width="28" height="28" viewBox="0 0 24 24" fill="${on ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${down ? 'M10 15v4a3 3 0 0 0 3 3l4-9V2H5.72a2 2 0 0 0-2 1.7l-1.38 9a2 2 0 0 0 2 2.3zm7-13h2.67A2.31 2.31 0 0 1 22 4v7a2.31 2.31 0 0 1-2.33 2H17' : 'M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3zM7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3'}"></path></svg>`;
const rateBtn = (t, down) => { const on = t.rating === (down ? 'dislike' : 'like'); return `<button type="button" data-m="${down ? 'dislike' : 'thumb'}" class="mz-rate${on ? ' on' : ''}" aria-label="${down ? 'Dislike' : 'Like'}" aria-pressed="${on}">${M_THUMB(down, on)}</button>`; };
// Spotify's own mark: a plus in a ring, and a tick in a green disc once the song is liked.
const M_HEART = (on) => on ? '<svg width="30" height="30" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="currentColor"></circle><path d="M7.5 12.3l3 3 6-6.4" fill="none" stroke="#000" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"></path></svg>'
  : '<svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><path d="M12 7.5v9M7.5 12h9"></path></svg>';
const M_PLAY = '<svg width="34" height="34" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4.5v15l12.5-7.5z"></path></svg>';
const M_PAUSE = '<svg width="34" height="34" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6 4.5h4.2v15H6zM13.8 4.5H18v15h-4.2z"></path></svg>';
const M_SHUF = '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5"></path></svg>';
const M_REPEAT = '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 1l4 4-4 4"></path><path d="M3 11V9a4 4 0 0 1 4-4h14M7 23l-4-4 4-4"></path><path d="M21 13v2a4 4 0 0 1-4 4H3"></path></svg>';
const M_DOWN = '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"></path></svg>';
const tlen = (s) => s >= 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}` : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const mzSub = (it) => it.type === 'podcast' ? (it.artist || 'Podcast') : it.type === 'album' ? [it.artist, it.year].filter(Boolean).join(' · ') : it.type === 'artist' ? 'Artist'
  : it.type === 'mplaylist' ? (it.count == null ? it.by || '' : `${it.count} songs`) : it.type === 'track' ? [it.artist, it.album].filter(Boolean).join(' · ') : '';
function mzCard(it, at) {
  const art = it.cover || it.thumb;
  // (a song in a row plays when tapped: `at` says which row and where in it)
  return `<a class="mz-card${it.type === 'artist' ? ' round' : ''}" href="${itemHref(it)}"${it.type === 'track' && at ? ` data-rt="${at}"` : ''}><div class="mz-art">${art ? `<img loading="lazy" src="${sized(art, 360, 360)}" alt="${esc(it.title)}" data-onerr="noart">` : `<span class="noart">${esc(it.title)}</span>`}</div>
    <span class="t">${esc(it.title)}</span><span class="s">${esc(mzSub(it))}</span></a>`;
}
const mzRow = (title, items, r) => items.length ? `<h2>${esc(title)}</h2><div class="row mz-row">${items.map((it, i) => mzCard(it, r === undefined ? '' : `${r}:${i}`)).join('')}</div>` : '';

export async function showMusic(sk, key, tab = 'foryou') {
  chrome(true, `${sk}/${key}`);
  const sec = (sectionCache || []).find(x => x.sk === sk && String(x.key) === String(key)) || { title: 'Music' };
  const base = `#/lib/${sk}/${enc(key)}`;
  const tabs = [['foryou', 'For you'], ['albums', 'Albums'], ['artists', 'Artists'], ['playlists', 'Playlists']];
  const kind = (sources().find(x => x.id === sk) || {}).kind;
  if (kind === 'spotify') tabs.push(['podcasts', 'Podcasts']);
  if (kind === 'ytmusic') tabs.splice(2, 1); // (YouTube Music keeps no list of artists: they're found by searching)
  if (!tabs.some(([k]) => k === tab)) tab = 'foryou';
  const head = `<div class="lib-head"><h1>${esc(sec.title)}</h1><nav class="chips lib-tabs" aria-label="${esc(sec.title)}">${tabs.map(([k, l]) => `<a class="chip${k === tab ? ' on' : ''}" href="${base}/${k}">${l}</a>`).join('')}</nav></div>`;
  view.innerHTML = head + skeletonRows(2);
  if (tab === 'foryou' || tab === 'playlists') {
    const h = await api(`/api/src/${sk}/music/${enc(key)}`);
    const first = [...h.rows.flatMap(r => r.items), ...h.artists].find(x => x.cover || x.thumb);
    backdrop(first ? first.cover || first.thumb : HELD);
    if (tab === 'playlists') {
      view.innerHTML = head + (h.playlists.length ? `<div class="mz-grid fade-in">${h.playlists.map(mzCard).join('')}</div>` : `<p class="muted">${h.signedOut ? 'Sign in to YouTube in Settings to see your playlists.' : h.refused ? 'YouTube Music isn’t showing your library to TesFlix yet. Search, albums and artists work.' : `No playlists yet. Make them in ${{ jellyfin: 'Jellyfin', ytmusic: 'YouTube Music', spotify: 'Spotify' }[(sources().find(x => x.id === sk) || {}).kind] || 'Plex'}.`}</p>`);
      return;
    }
    view.innerHTML = head + (h.rows.map((r, n) => mzRow(r.title, r.items, n)).join('') + mzRow('Artists', h.artists) + mzRow('Playlists', h.playlists) || '<p class="muted">Nothing here yet.</p>');
    // A row of songs: a tap plays that song and carries on through the row.
    view.querySelectorAll('[data-rt]').forEach(a => { a.onclick = (e) => { e.preventDefault(); const [r, i] = a.dataset.rt.split(':').map(Number); playMusic(h.rows[r].items.filter(x => x.type === 'track'), h.rows[r].items.slice(0, i).filter(x => x.type === 'track').length); }; });
    return;
  }
  // Albums or Artists: the whole library, more as you scroll.
  view.innerHTML = `${head}<div class="mz-grid fade-in" id="mz-grid"></div><div id="mz-end" class="grid-end"></div>`;
  let start = 0, total = Infinity, loading = false;
  const more = async () => {
    if (loading || start >= total || !$('mz-grid')) return;
    loading = true;
    try {
      const r = await api(`/api/src/${sk}/music/${enc(key)}/${tab}?start=${start}`);
      if (!$('mz-grid')) return;
      if (!start && r.items[0]) backdrop(r.items[0].cover || r.items[0].thumb);
      $('mz-grid').insertAdjacentHTML('beforeend', r.items.map(mzCard).join(''));
      start = r.start + r.items.length;
      total = r.items.length ? r.total : start;
    } catch (err) { toast(err.message); } finally { loading = false; }
  };
  await more();
  watchEnd($('mz-end'), (es) => { if (es[0].isIntersecting) more(); }, '1500px 0px');
}

const trackList = (tracks, covers) => `<ol class="mz-tracks">${tracks.map((t, i) => `<li><button class="mz-track${isNowTrack(t) ? ' on' : ''}" type="button" data-ti="${i}" data-tid="${esc(`${t.sk}/${t.id}`)}">
  ${covers && (t.cover || t.thumb) ? `<img src="${sized(t.cover || t.thumb, 96, 96)}" alt="">` : `<span class="n">${t.index || i + 1}</span>`}
  <span class="tt"><b>${esc(t.title)}</b>${covers ? `<span>${esc([t.artist, t.album].filter(Boolean).join(' · '))}</span>` : ''}</span>
  <span class="d">${t.duration ? tlen(t.duration) : ''}</span></button></li>`).join('')}</ol>`;
function wireTracks(tracks) {
  view.querySelectorAll('[data-ti]').forEach(b => { b.onclick = () => playMusic(tracks, Number(b.dataset.ti)); });
  if ($('mz-play')) $('mz-play').onclick = () => playMusic(tracks, 0);
  if ($('mz-shuf')) $('mz-shuf').onclick = () => playMusic(tracks, 0, true);
}
// Search results from a music service: songs first (a tap plays one), then albums, artists and playlists.
export function musicResults(items) {
  const songs = items.filter(i => i.type === 'track'), rest = items.filter(i => i.type !== 'track');
  return `${songs.length ? trackList(songs, true) : ''}${rest.length ? `<div class="row mz-row">${rest.map(mzCard).join('')}</div>` : ''}`;
}
export function wireMusicResults(root, items) {
  const songs = items.filter(i => i.type === 'track');
  root.querySelectorAll('[data-ti]').forEach(b => { b.onclick = () => playMusic([songs[Number(b.dataset.ti)]], 0); });
}
const SHUF_SVG = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 3h5v5M4 20L21 3M21 16v5h-5M15 15l6 6M4 4l5 5"></path></svg>';
/** Play and Shuffle for a whole list (a YouTube playlist's page has them too: public/youtube.js). `more`: what stands after them. */
export const mzPlayButtons = (play, shuf, more = '') => `<div class="row-btns"><button class="btn" type="button" id="${play}">${PLAY_DARK}${CHOOSE ? 'Play for everyone' : 'Play'}</button><button class="btn ghost" type="button" id="${shuf}">${SHUF_SVG}Shuffle</button>${more}</div>`;
const mzButtons = () => mzPlayButtons('mz-play', 'mz-shuf', `<button class="btn ghost" type="button" id="mz-next">${PLUS_SVG}Up Next</button>`);
const PLUS_SVG = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"></path></svg>';
// An album, artist or playlist into Up Next, to play through when its turn comes.
function wireUpNext(it) {
  const b = $('mz-next'); if (!b) return;
  b.onclick = async () => {
    try {
      await api(QUEUE_AT, { body: { car: carId, op: 'add', music: it.from, sk: it.sk, id: String(it.id), title: String(it.title || '').slice(0, 200), sub: String(it.sub || '').slice(0, 200), thumb: it.thumb && String(it.thumb).startsWith('/api/src/') ? it.thumb : '' } });
      toast('Added to Up Next');
    } catch (err) { toast(err.code === 'QUEUED' ? 'Already in Up Next' : err.message); }
  };
}

export async function showAlbum(sk, id) {
  await allSections();
  chrome(true, '');
  view.innerHTML = skeletonShow();
  const [m, r] = await Promise.all([api(`/api/src/${sk}/item/${enc(id)}`), api(`/api/src/${sk}/children/${enc(id)}`)]);
  const tracks = r.items.filter(t => t.type === 'track');
  backdrop(m.cover || m.thumb);
  const total = tracks.reduce((s, t) => s + (t.duration || 0), 0);
  const artist = m.artistId ? `<a href="#/artist/${sk}/${enc(m.artistId)}">${esc(m.artist || '')}</a>` : esc(m.artist || '');
  view.innerHTML = `${pageArt(m.hero)}
    <div class="mz-head">
      <div class="mz-head-art">${m.cover || m.thumb ? `<img src="${sized(m.cover || m.thumb, 600, 600)}" alt="">` : ''}</div>
      <div class="txt"><h1>${esc(m.title)}</h1>
        <div class="meta">${artist}${[m.year, `${tracks.length} song${tracks.length === 1 ? '' : 's'}`, total ? `${Math.round(total / 60)} min` : ''].filter(Boolean).map(x => ` · ${esc(String(x))}`).join('')}</div>
        ${mzButtons()}</div></div>
    ${trackList(tracks, false)}`;
  wireTracks(tracks);
  wireUpNext({ from: 'album', sk, id, title: m.title, sub: m.artist || '', thumb: m.cover || m.thumb });
}

export async function showArtist(sk, id) {
  await allSections();
  chrome(true, '');
  view.innerHTML = skeletonShow();
  const [m, r] = await Promise.all([api(`/api/src/${sk}/item/${enc(id)}`), api(`/api/src/${sk}/children/${enc(id)}`)]);
  backdrop(m.thumb);
  const albums = r.items.filter(x => x.type === 'album');
  view.innerHTML = `${pageArt(m.hero)}
    <div class="show-head mz-artist">
      <div class="txt"><h1>${esc(m.title)}</h1><div class="meta">${albums.length} album${albums.length === 1 ? '' : 's'}</div>${mzButtons()}</div></div>
    <h2>Albums</h2><div class="mz-grid">${albums.map(mzCard).join('')}</div>`;
  const all = async (shuffle) => {
    if (CHOOSE) return guestMusic({ list: [], i: 0, shuffle });
    unlockAudio();
    try { playMusic((await api(`/api/src/${sk}/tracks/${enc(id)}`)).items, 0, shuffle); } catch (err) { toast(err.message); }
  };
  $('mz-play').onclick = () => all(false);
  $('mz-shuf').onclick = () => all(true);
  wireUpNext({ from: 'artist', sk, id, title: m.title, sub: 'Artist', thumb: m.thumb });
}

// A podcast: its newest episodes. An episode carries on from where it was left, on any device.
const hm = (s) => { const m = Math.round(s / 60); return m >= 60 ? `${Math.floor(m / 60)} hr ${m % 60} min` : `${Math.max(1, m)} min`; };
const epDate = (d) => { const t = d ? new Date(`${d}T12:00:00`) : null; return t && !isNaN(t) ? t.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: t.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' }) : ''; };
const epSub = (e) => [epDate(e.date), e.played ? 'Played' : e.resume ? `${hm(e.duration - e.resume)} left` : e.duration ? hm(e.duration) : '', e.video ? 'Video' : ''].filter(Boolean).join(' · ');
export async function showPod(sk, id) {
  await allSections();
  chrome(true, '');
  view.innerHTML = skeletonShow();
  const r = await api(`/api/src/${sk}/children/${enc(id)}`);
  const m = r.show || { title: r.title }, eps = r.items.filter(t => t.type === 'track');
  backdrop(m.cover || m.thumb || HELD);
  view.innerHTML = `<div class="mz-head">
      <div class="mz-head-art">${m.cover || m.thumb ? `<img src="${sized(m.cover || m.thumb, 600, 600)}" alt="">` : ''}</div>
      <div class="txt"><h1>${esc(m.title || 'Podcast')}</h1>
        <div class="meta">${esc([m.artist, m.total ? `${Number(m.total).toLocaleString()} episodes` : ''].filter(Boolean).join(' · '))}</div>
        ${m.about ? `<p class="pod-about">${esc(m.about)}</p>` : ''}</div></div>
    ${eps.length ? `<ol class="mz-tracks pod-eps">${eps.map((e, i) => `<li><button class="mz-track${isNowTrack(e) ? ' on' : ''}${e.played ? ' played' : ''}" type="button" data-ti="${i}" data-tid="${esc(`${e.sk}/${e.id}`)}">
      ${e.cover ? `<img src="${sized(e.cover, 96, 96)}" alt="">` : '<span class="n"></span>'}
      <span class="tt"><b>${esc(e.title)}</b><span>${esc(epSub(e))}</span></span></button><button class="pod-btn pod-play" type="button" data-pi="${i}" aria-label="${e.video ? 'Watch' : 'Play'}">${M_PLAY}</button></li>`).join('')}</ol>` : '<p class="muted">No episodes to show.</p>'}`;
  // An episode with video opens in the video player (which can play it as sound alone); one without is sound in the music player.
  view.querySelectorAll('[data-ti], [data-pi]').forEach(b => { b.onclick = () => { const e = eps[Number(b.dataset.ti ?? b.dataset.pi)]; if (e.video) goTo(`#/play/${e.sk}/${enc(e.id)}`); else playMusic([e], 0); }; });

}

export async function showMpl(sk, id) {
  await allSections();
  chrome(true, '');
  view.innerHTML = skeletonShow();
  const r = await api(`/api/src/${sk}/mpl/${enc(id)}`);
  const tracks = r.items.filter(t => t.type === 'track');
  const hero = (tracks.find(t => t.hero) || {}).hero;
  backdrop((tracks.find(t => t.cover) || {}).cover || HELD);
  view.innerHTML = `${pageArt(hero)}
    <div class="show-head"><div class="txt"><h1>${esc(r.title || 'Playlist')}</h1><div class="meta">${r.total > tracks.length ? `First ${tracks.length} of ${Number(r.total).toLocaleString()} songs` : `${tracks.length} songs`}</div>${mzButtons()}</div></div>
    ${trackList(tracks, true)}`;
  wireTracks(tracks);
  wireUpNext({ from: 'mpl', sk, id, title: r.title || 'Playlist', sub: `${r.total || tracks.length} songs`, thumb: (tracks.find(t => t.cover) || {}).cover });
}

// The music player: one queue, sound only, through the video player's engine.
export const music = { queue: [], orig: [], i: -1, player: null, repeat: false, shuffled: false, lastReport: 0, seeking: false, speed: 1 };
// The speeds Spotify offers for an episode that we pass on (songs have none). Kept until TesFlix is closed.
export const EP_SPEEDS = [0.8, 1, 1.2, 1.5, 1.8, 2];
export const curTrack = () => music.queue[music.i] || null;
const isNowTrack = (t) => { const c = curTrack(); return !!c && c.sk === t.sk && String(c.id) === String(t.id); };
export const musicPlaying = () => !!music.player && music.player.wantPlay && music.player.state !== 'error' && music.player.state !== 'ended';
function shuffleList(list) { const q = [...list]; for (let k = q.length - 1; k > 0; k--) { const j = Math.floor(Math.random() * (k + 1)); [q[k], q[j]] = [q[j], q[k]]; } return q; }
export function playMusic(list, i = 0, shuffle = false, here = false) {
  // The rear screen, allowed to choose: for everyone, or just here (public/follow.js).
  if (!here && askWhere('music', { list, i, shuffle }, () => playMusic(list, i, shuffle, true))) return;
  unlockAudio();
  // Spotify plays in the person's one hidden Chrome: asked first if another of their screens plays one (public/takeover.js).
  const one = list.find(t => t && t.type === 'track' && isOne(t.sk));
  if (one) { mayPlay(one.sk).then(ok => { if (ok) startList(list, i, shuffle); }, (err) => toast(err.message)); return; }
  startList(list, i, shuffle);
}
function startList(list, i, shuffle) {
  if (music.beforePlay) music.beforePlay(); // (an episode's video in the mini bar gives way)
  const q = list.filter(t => t.type === 'track');
  if (!q.length) return toast('No songs here');
  music.orig = q;
  music.shuffled = shuffle;
  music.queue = shuffle ? shuffleList(q) : q;
  music.i = shuffle ? 0 : Math.max(0, Math.min(i, q.length - 1));
  startTrack();
}
// Spotify's player on the server is moved, and says where it went (a skip without a restart).
export const spotifySeek = (t) => api('/api/spotify/seek', { body: { t } }).then(r => r.t);
// A song's player, with what the app does as it plays. `standby`: made ready, silent, for later.
// `after` (Spotify): the song it follows, which is playing: see the stream in lib/spotify.js.
function playerFor(t, standby, after) {
  // A song from Spotify is played as part of its album, so Spotify can go on to the next by itself.
  const album = t.sk === 'spotify' && !t.episode && t.albumId ? `&ctx=${enc(t.albumId)}` : '';
  // (`car`: the server keeps the song's pieces as they go out, for a following screen that turns its sound on: lib/mirror.js.
  // A Spotify song too: it is followed on its stream's own clock, which a skip doesn't re-time (phones.js `sync`).)
  const me = new Player(null, (s) => `/api/stream/${t.sk}/${enc(t.id)}?t=${s.toFixed(2)}${t.episode && music.speed !== 1 ? `&speed=${music.speed}` : ''}${album}${after && me.standby ? `&after=${enc(after.id)}` : ''}&car=${enc(carId)}`, { audioOnly: true, standby, liveSeek: t.sk === 'spotify' ? spotifySeek : null });
  me.addEventListener('state', (e) => {
    if (music.player !== me) return;
    sitting(me, t, e.detail.state);
    keepPlaying(e.detail.state === 'playing' || e.detail.state === 'buffering'); // (util.js)
    if (e.detail.state === 'error') { if (t.sk === 'spotify') spotifyWait(me, t, e.detail.error); else toast(e.detail.error || 'This song didn’t play'); }
    if (e.detail.state === 'paused') reportMusic('paused');
    // Playing again after a pause: said at once (Spotify's player on the server waits for it).
    if ((e.detail.state === 'playing' || e.detail.state === 'buffering') && me.wantPlay && music.reported === 'paused') reportMusic('playing');
    renderMusic();
  });
  me.addEventListener('time', () => { if (music.player === me) { renderMusicTime(); readyNext(); heardTold(me); } });
  me.addEventListener('alllined', () => { if (music.player === me) readyNext(); });
  me.addEventListener('stall', () => { if (music.player === me && sit) sit.stalls++; });
  me.addEventListener('gap', (e) => { if (music.player === me && sit) { sit.gaps += e.detail.n; sit.gapMax = Math.max(sit.gapMax, me.stats.gapMax); } }); // (a gap in the sound: player.js)
  me.addEventListener('ended', () => { if (music.player === me) { reportMusic('stopped'); nextTrack(true); } });
  me.open(t.episode && t.resume ? t.resume : 0); // (an episode: from where it was left)
  return me;
}
// A Spotify song's place is told again the moment its sound is really heard, and as it stops being (phones.js `sync`): a following
// screen with its sound on joins it there, not a moment ahead (the audio clock starts after 'playing'), and not 5 s later.
function heardTold(p) {
  const now = !!p.liveSeek && soundHeard(p);
  if (now !== !!p.heardTold) { p.heardTold = now; publishState(true); }
}
// A Spotify song that didn't start just after an update or restart: Spotify is still being put in on the server. Said,
// waited for, and the song starts by itself.
let spWaiting = false;
async function spotifyWait(me, t, said) {
  if (spWaiting) return;
  const ready = () => api('/api/spotify/ready').catch(() => null);
  const st = await ready();
  if (!st || !st.soon) return toast(said || 'This song didn’t play');
  spWaiting = true;
  toast('Recently updated. Please wait while Spotify loads.');
  let ok = false;
  for (let i = 0; i < 100 && music.player === me && !ok; i++) { await new Promise(r => setTimeout(r, 3000)); ok = !!((await ready()) || {}).available; }
  spWaiting = false;
  if (ok && music.player === me && curTrack() === t) startTrack();
}
// YouTube Music takes a few seconds to find a song's sound: the next one is found while this one plays.
function warmAfter() {
  const after = music.queue[music.i + 1];
  if (after && after.sk === 'ytmusic') api('/api/yt/music-warm', { body: { ids: [after.id] } }).catch(() => {});
}
export function startTrack() {
  if (music.player) { reportMusic('stopped'); music.player.destroy(); music.cutAt = serverNow(); } // (cutAt: when the song before stopped being heard, phones.js `sync`)
  const t = curTrack();
  if (!t) { dropDeck(); return stopMusic(); }
  warmAfter();
  // Already made ready (it was up next): it plays at once.
  const d = music.deck;
  if (d && d.track === t && d.player.state !== 'error') { music.deck = null; music.player = d.player; d.player.wake(); d.player.play(); }
  else { dropDeck(); music.player = playerFor(t, false); }
  mediaSession(t);
  renderMusic();
  publishState(true); // (at once: a following screen's sound of the song before stops with this one's)
}

// ---- One song into the next without a gap ---------------------------------------------------
// In a song's last 20 seconds the one after it is made ready on a second, silent player
// (music.deck). When all of this song's sound is lined up, the next is started on the very
// sample this one ends on (both play on the one audio clock), and the app moves on to it.
// If the next isn't ready in time, it starts the usual way, a moment late. Not for episodes.
// Spotify: only one song to the album's next (Spotify's own player makes that join, and its
// sound is passed from the one stream to the other as it happens: lib/spotify.js). The
// second player then has nothing until that moment, and starts with the first sound.
const DECK_FROM = 20, DECK_ARM = 0.6;
const gapless = (t) => !!t && t.type === 'track' && t.sk !== 'spotify' && !t.episode;
const albumNext = (a, b) => !!a && !!b && a.sk === 'spotify' && b.sk === 'spotify' && !a.episode && !b.episode && !!a.albumId && a.albumId === b.albumId && !!a.index && b.index === a.index + 1;
const upNext = () => music.i < music.queue.length - 1 ? music.i + 1 : music.repeat && music.queue.length ? 0 : -1;
function dropDeck() { const d = music.deck; music.deck = null; if (d) d.player.destroy(); }
function readyNext() {
  const p = music.player, k = upNext(), nt = music.queue[k], cur = curTrack();
  const sp = albumNext(cur, nt);
  if (!p || !(sp || (gapless(cur) && gapless(nt))) || !p.duration) return dropDeck();
  if (music.deck && music.deck.track !== nt) dropDeck(); // (the queue changed)
  const left = p.duration - p.currentTime;
  if (music.deck && left > DECK_FROM + 10) dropDeck(); // (gone back in the song)
  if (!music.deck) {
    if (left > (sp ? 12 : DECK_FROM) || left < (sp ? 2 : 1) || !p.wantPlay || p.state === 'error') return;
    music.deck = { track: nt, player: playerFor(nt, true, sp ? cur : null) };
    return;
  }
  const at = p.endsAt, d = music.deck;
  if (at == null || at - audioContext().currentTime > DECK_ARM || !d.player.follow(at)) return;
  // From here the next song is the one playing; this one's last half second plays out by itself.
  reportMusic('stopped');
  music.cutAt = serverNow() + Math.max(0, at - audioContext().currentTime) * 1000; // (this song is heard to its end: a following screen's too)
  p.handOff();
  setTimeout(() => p.destroy(), Math.max(0, at - audioContext().currentTime) * 1000 + 500);
  music.deck = null; music.player = d.player; music.i = k;
  warmAfter();
  mediaSession(nt);
  renderMusic();
}
export function nextTrack(auto) {
  if (music.i < music.queue.length - 1) { music.i++; startTrack(); }
  else if (music.repeat) { music.i = 0; startTrack(); }
  else {
    // The last song: Up Next carries on (public/phones.js), from Next as much as at the song's end.
    if (auto) renderMusic();
    if (!(music.afterLast && music.afterLast()) && !auto) toast('That was the last song');
  }
}
export function prevTrack() {
  const p = music.player;
  if (p && p.currentTime > 3) return p.seek(0);
  if (music.i > 0) { music.i--; startTrack(); } else if (p) p.seek(0);
}
export function toggleMusic() {
  const p = music.player;
  if (!p) return;
  unlockAudio();
  if (p.state === 'ended') { if (music.i >= music.queue.length - 1 && !music.repeat) { music.i = 0; } startTrack(); return; }
  if (musicPlaying()) p.pause(); else p.play();
}
export function setShuffle(on) {
  const t = curTrack();
  music.shuffled = on;
  if (on) { const rest = music.queue.filter((x, k) => k !== music.i); music.queue = [t, ...shuffleList(rest)]; music.i = 0; }
  else { music.queue = music.orig; music.i = Math.max(0, music.orig.findIndex(x => x === t)); }
}
// From a phone: the songs of an album, artist, playlist, or one song.
// An episode has no song before or after it: where Previous and Next would be, back 10 seconds
// and on 30 (the pictures the video viewer uses), the way past an advert.
const skipBtn = (way) => `<button type="button" class="skip" data-m="${way}" aria-label="${way === 'rew' ? 'Back 10 seconds' : 'Forward 30 seconds'}">${$(way === 'rew' ? 'p-rew' : 'p-fwd').innerHTML}</button>`;
export async function musicFrom(c) {
  const id = enc(c.id);
  if (c.from === 'album') return (await api(`/api/src/${c.sk}/children/${id}`)).items;
  if (c.from === 'artist') return (await api(`/api/src/${c.sk}/tracks/${id}`)).items;
  if (c.from === 'mpl') return (await api(`/api/src/${c.sk}/mpl/${id}`)).items;
  return [await api(`/api/src/${c.sk}/item/${id}`)];
}
// "Play next" puts a song after the current one; "Add to queue" at the end.
export function queueTrack(t, at) {
  if (!t || t.type !== 'track') return;
  if (!curTrack()) return playMusic([t], 0);
  const k = at === 'next' ? music.i + 1 : music.queue.length;
  music.queue.splice(k, 0, t);
  if (music.orig !== music.queue) music.orig.push(t);
  toast(at === 'next' ? `Plays next: ${t.title}` : `Added to the queue: ${t.title}`);
  renderMusic();
}
export function stopMusic() {
  const spotify = music.queue.some(t => t.sk === 'spotify');
  tellSitting(true);
  dropDeck();
  if (music.player) { reportMusic('stopped'); music.player.destroy(); }
  // Spotify's player on the server lets go of the account at once, so their own Spotify is theirs again.
  if (spotify) api('/api/spotify/release', { body: {} }).catch(() => {});
  music.player = null; music.queue = []; music.i = -1;
  keepMedia('music', false);
  $('mini').hidden = true;
  if (!$('np').hidden) $('np').hidden = true;
  publishState(true);
}
// One sitting of music, told to the server for the owner's admin page (Sessions: lib/sessions.js): how many songs
// played, how many didn't, and for how long. Counts only: which songs isn't part of it. Sent each minute while music
// plays and once more as it stops; music again after half an hour of none is a new sitting.
let sit = null;
function sitting(p, t, state) {
  const now = Date.now();
  if (state !== 'playing' && state !== 'error') return;
  {
    if (sit && now - sit.last > 30 * 60e3) tellSitting(true);
    if (!sit) sit = { sid: Array.from(crypto.getRandomValues(new Uint8Array(9)), x => x.toString(36)).join('').slice(0, 16), sk: t.sk, since: now, last: now, songs: 0, errors: 0, stalls: 0, gaps: 0, gapMax: 0 };
    sit.last = now;
  }
  if (state === 'playing') { if (!p.counted) { p.counted = true; sit.songs++; } }
  else if (!p.failed) { p.failed = true; sit.errors++; } // (a song that didn't play)
}
function tellSitting(done) {
  if (!sit) return;
  if (musicPlaying() && music.player.state === 'playing') sit.last = Date.now();
  const s = sit;
  if (done) sit = null;
  if (!s.songs && !s.errors) return;
  api('/api/health', { body: { music: true, kind: s.sk, sid: s.sid, done, songs: s.songs, errors: s.errors, stalls: s.stalls, gaps: s.gaps, gapMax: s.gapMax, speed: pageSpeed().ms, cores: pageSpeed().cores, secs: Math.round((s.last - s.since) / 1000), build: myBuild() } }).catch(() => {});
}
setInterval(() => { if (sit && music.player) tellSitting(false); }, 60000);
function reportMusic(state) {
  const t = curTrack(), p = music.player;
  if (!t || !p || !p.duration) return;
  music.lastReport = Date.now();
  music.reported = state;
  api(`/api/src/${t.sk}/progress`, { body: { id: t.id, state, time: p.currentTime, duration: p.duration } }).catch(() => {});
}
/** The vehicle's card and the wheel, the song's again after a game had them (gamesound.js). */
export function musicCard() { const t = curTrack(); if (music.player && t) mediaSession(t); }
function mediaSession(t) {
  if (!('mediaSession' in navigator)) return;
  try {
    cardMeta({ title: t.title, artist: t.artist || '', album: t.album || '' }, t.cover);
    mediaButtons({ isPaused: () => !music.player || music.player.paused, play: () => music.player && music.player.play(), pause: () => music.player && music.player.pause(), next: () => nextTrack(false), prev: prevTrack,
      now: () => (music.player ? music.player.currentTime : 0), seekTo: (t) => { if (music.player) music.player.seek(t); } });
  } catch {}
  keepMedia('music', true); // (util.js: so the steering wheel's buttons reach the page)
}
export function renderMusic() {
  const t = curTrack();
  const mini = $('mini');
  if (!t) { mini.hidden = true; return; }
  const playing = musicPlaying();
  mini.hidden = !$('player').hidden || !$('np').hidden;
  mini.innerHTML = `<button class="mini-open" type="button" data-m="open" aria-label="Now playing: ${esc(t.title)}">${t.cover ? `<img src="${sized(t.cover, 112, 112)}" alt="">` : '<span class="mini-noart"></span>'}
      <span class="mini-txt"><b>${esc(t.title)}</b><span>${esc([t.artist, t.album].filter(Boolean).join(' · '))}</span></span></button>
    <div class="mini-ctl">${t.sk === 'ytmusic' ? rateBtn(t, false) : ''}${t.sk === 'spotify' && !t.episode ? `<button type="button" data-m="like" class="mz-like${t.liked ? ' on' : ''}" aria-label="${t.liked ? 'In Liked Songs' : 'Add to Liked Songs'}" aria-pressed="${!!t.liked}">${M_HEART(!!t.liked)}</button>` : ''}${t.episode ? skipBtn('rew') : `<button type="button" data-m="prev" aria-label="Previous">${M_PREV}</button>`}<button type="button" data-m="toggle" aria-label="${playing ? 'Pause' : 'Play'}">${playing ? M_PAUSE : M_PLAY}</button>${t.episode ? skipBtn('fwd') : `<button type="button" data-m="next" aria-label="Next">${M_NEXT}</button>`}<button type="button" data-m="stop" aria-label="Stop">${M_STOP}</button></div>
    <div class="mini-seek" role="slider" tabindex="0" aria-label="Song position" aria-valuemin="0"><div class="mini-bar"><i id="mini-prog"><b class="mini-knob"></b></i></div></div>`;
  wireMiniSeek(mini);
  view.querySelectorAll('.mz-track').forEach(b => b.classList.toggle('on', b.dataset.tid === `${t.sk}/${t.id}`));
  if (!$('np').hidden) renderNowPlaying();
  askLiked(t);
  renderMusicTime();
  publishState();
}
function renderMusicTime() {
  const p = music.player;
  if (!p) return;
  const d = p.duration || (curTrack() || {}).duration || 0, t = p.currentTime;
  keepPosition(d, t);
  const pct = d ? Math.min(100, t / d * 100) : 0;
  if ($('mini-prog') && !music.seeking) $('mini-prog').style.width = `${pct}%`;
  const ms = document.querySelector('#mini .mini-seek');
  if (ms && !music.seeking && d) { ms.setAttribute('aria-valuemax', String(Math.round(d))); ms.setAttribute('aria-valuenow', String(Math.round(t))); ms.setAttribute('aria-valuetext', `${tlen(t)} of ${tlen(d)}`); }
  if (!$('np').hidden && !music.seeking && $('np-seek')) {
    $('np-seek').value = String(Math.round(pct * 10)); $('np-seek').style.setProperty('--pct', `${pct}%`);
    $('np-t').textContent = tlen(t); $('np-d').textContent = d ? `−${tlen(Math.max(0, d - t))}` : '';
  }
  if (p.state === 'playing' && Date.now() - music.lastReport > 10000) reportMusic('playing');
}
function openNowPlaying() { $('np').hidden = false; $('mini').hidden = true; renderNowPlaying(); }
export function closeNowPlaying() { if ($('np').hidden) return; $('np').hidden = true; renderMusic(); }
function renderNowPlaying() {
  const t = curTrack();
  if (!t) { $('np').hidden = true; return; }
  const playing = musicPlaying();
  const art = t.cover || t.thumb;
  const bg = t.hero ? `<div class="np-bg np-hero"><img src="${sized(t.hero, 1920, 1080)}" alt=""></div>` : art ? `<div class="np-bg"><img src="${sized(art, 300, 300)}" alt=""></div>` : '';
  const link = (href, text) => href ? `<a href="${href}" data-m="close">${esc(text)}</a>` : esc(text);
  $('np').innerHTML = `${bg}<button class="glass-btn round-60 np-close" type="button" data-m="close" aria-label="Close">${M_DOWN}</button>
    <div class="np-cover">${art ? `<img src="${sized(art, 720, 720)}" alt="">` : ''}</div>
    <div class="np-main">
      <div class="np-t"><h1>${esc(t.title)}</h1><p>${link(t.artistId ? `#/artist/${t.sk}/${enc(t.artistId)}` : t.episode && t.albumId ? `#/pod/${t.sk}/${enc(t.albumId)}` : '', t.artist || '')}${t.album && t.album !== t.artist ? ` · ${link(t.albumId ? `#/album/${t.sk}/${enc(t.albumId)}` : '', t.album)}` : ''}</p></div>
      <div class="np-seek"><input id="np-seek" class="seek" type="range" min="0" max="1000" value="0" aria-label="Position"><div class="np-times"><span id="np-t">0:00</span><span id="np-d"></span></div></div>
      <div class="np-ctl">${t.sk === 'ytmusic' ? rateBtn(t, true) + rateBtn(t, false) : t.sk === 'spotify' && !t.episode ? `<button type="button" data-m="like" class="mz-like${t.liked ? ' on' : ''}" aria-label="${t.liked ? 'In Liked Songs' : 'Add to Liked Songs'}" aria-pressed="${!!t.liked}">${M_HEART(!!t.liked)}</button>` : t.episode ? `<button type="button" data-m="speed" class="np-speed${music.speed !== 1 ? ' on' : ''}" aria-label="Speed: ${music.speed}×">${music.speed}×</button>` : '<span class="np-gap"></span>'}<button type="button" data-m="shuffle" class="${music.shuffled ? 'on' : ''}" aria-label="Shuffle" aria-pressed="${music.shuffled}">${M_SHUF}</button>
        ${t.episode ? skipBtn('rew') : `<button type="button" data-m="prev" aria-label="Previous">${M_PREV}</button>`}
        <button type="button" class="np-play" data-m="toggle" aria-label="${playing ? 'Pause' : 'Play'}">${playing ? M_PAUSE : M_PLAY}</button>
        ${t.episode ? skipBtn('fwd') : `<button type="button" data-m="next" aria-label="Next">${M_NEXT}</button>`}
        <button type="button" data-m="repeat" class="${music.repeat ? 'on' : ''}" aria-label="Repeat" aria-pressed="${music.repeat}">${M_REPEAT}</button><button type="button" data-m="stop" aria-label="Stop">${M_STOP}</button>${t.sk === 'ytmusic' ? '<span class="np-gap wide"></span>' : ''}</div>
      <div class="np-queue glass"><div class="np-qh">Up next</div><div class="np-ql">${queueRows(music.queue, music.i, 'button')}</div></div>
    </div>`;
  const seek = $('np-seek');
  seek.oninput = () => { music.seeking = true; const d = music.player && music.player.duration; const pct = Number(seek.value) / 10; seek.style.setProperty('--pct', `${pct}%`); if (d) $('np-t').textContent = tlen(d * pct / 100); };
  seek.onchange = () => { music.seeking = false; const p = music.player; if (p && p.duration) p.seek(p.duration * Number(seek.value) / 1000); };
  queueTo($('np').querySelector('.np-ql'), music.i); // (the song playing on the list's top row: util.js)
  renderMusicTime();
  askLiked(t);
}
// Liked or not: asked of Spotify once per song, then remembered on the song.
function askLiked(t) {
  if (t.sk === 'ytmusic' && t.rating === undefined) {
    t.rating = null;
    api(`/api/yt/music-rate/${enc(t.id)}`).then(r => { t.rating = r.rating; if (curTrack() === t) paintRating(t); }).catch(() => { t.rating = undefined; });
  }
  if (t.sk !== 'spotify' || t.episode || t.liked !== undefined) return;
  t.liked = null;
  api(`/api/spotify/liked/${enc(t.id)}`).then(r => { t.liked = !!r.liked; if (curTrack() === t) paintLike(t); }).catch(() => { t.liked = undefined; });
}
function paintLike(t) {
  for (const b of document.querySelectorAll('#np .mz-like, #mini .mz-like')) {
    b.classList.toggle('on', !!t.liked); b.setAttribute('aria-pressed', String(!!t.liked)); b.setAttribute('aria-label', t.liked ? 'In Liked Songs' : 'Add to Liked Songs'); b.innerHTML = M_HEART(!!t.liked);
  }
}
function paintRating(t) {
  for (const b of document.querySelectorAll('#np .mz-rate, #mini .mz-rate')) {
    const down = b.dataset.m === 'dislike', on = t.rating === (down ? 'dislike' : 'like');
    b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); b.innerHTML = M_THUMB(down, on);
  }
}
// A thumb pressed again takes it back.
async function setRating(which) {
  const t = curTrack();
  if (!t || t.sk !== 'ytmusic' || t.rating == null || t.rating === 'busy') return;
  const was = t.rating, want = was === which ? 'none' : which;
  t.rating = want; paintRating(t);
  try { await api('/api/yt/music-rate', { body: { id: t.id, rating: want } }); toast(want === 'like' ? 'Added to Liked music' : want === 'dislike' ? 'Disliked' : was === 'like' ? 'Removed from Liked music' : 'Dislike removed'); }
  catch (err) { t.rating = was; if (curTrack() === t) paintRating(t); toast(/sign in/i.test(err.message) ? 'Sign in to YouTube in Settings to like songs' : err.message); }
}
async function toggleLike() {
  const t = curTrack();
  if (!t || t.sk !== 'spotify' || t.episode || t.liking) return;
  const want = !t.liked;
  t.liking = true; t.liked = want; paintLike(t);
  try { await api('/api/spotify/liked', { body: { id: t.id, on: want } }); toast(want ? 'Added to Liked Songs' : 'Removed from Liked Songs');
    // The Liked Songs page, or Spotify's front page with its count, behind the player: drawn again.
    if (/^#\/(mpl\/spotify\/liked|lib\/spotify)/.test(routeNow())) route().catch(() => {}); }
  catch (err) { t.liked = !want; if (curTrack() === t) paintLike(t); toast(err.message); }
  t.liking = false;
}
// A song swiped sideways leaves the queue (only the queue: nothing is unliked or taken out of
// a playlist). The one playing stays; Next moves past it.
let swipe = null, swiped = 0;
$('np').addEventListener('pointerdown', (e) => {
  const row = e.target.closest('.np-q');
  swipe = row && !row.classList.contains('on') ? { row, x: e.clientX, y: e.clientY, dx: 0, on: false } : null;
});
$('np').addEventListener('pointermove', (e) => {
  if (!swipe) return;
  const dx = e.clientX - swipe.x, dy = e.clientY - swipe.y;
  if (!swipe.on) { if (Math.abs(dx) < 14 || Math.abs(dx) < Math.abs(dy) * 1.5) return; swipe.on = true; swipe.row.classList.add('swiping'); try { swipe.row.setPointerCapture(e.pointerId); } catch {} }
  swipe.dx = dx;
  swipe.row.style.transform = `translateX(${dx}px)`;
  swipe.row.style.opacity = String(Math.max(0.25, 1 - Math.abs(dx) / 260));
});
function endSwipe(cancelled) {
  const s = swipe; swipe = null;
  if (!s || !s.on) return;
  swiped = Date.now(); // (the tap that ends a swipe isn't a tap on the song)
  const k = Number(s.row.dataset.qi);
  if (cancelled || Math.abs(s.dx) < 110 || k === music.i || !music.queue[k]) { s.row.classList.remove('swiping'); s.row.style.transform = ''; s.row.style.opacity = ''; return; }
  const [gone] = music.queue.splice(k, 1);
  if (music.orig !== music.queue) { const j = music.orig.indexOf(gone); if (j >= 0) music.orig.splice(j, 1); }
  if (k < music.i) music.i--;
  const box = $('np').querySelector('.np-ql'), top = box ? box.scrollTop : 0;
  renderNowPlaying();
  const now = $('np').querySelector('.np-ql'); if (now) now.scrollTop = top;
}
$('np').addEventListener('pointerup', () => endSwipe(false));
$('np').addEventListener('pointercancel', () => endSwipe(true));
// Pulled down, the full-screen player goes back to the bar above the dock (as its ⌄ button does).
// It follows the finger; let go short of 120 px and it springs back. Not from the queue (that
// scrolls) or the timeline.
let pull = null;
$('np').addEventListener('pointerdown', (e) => { pull = e.target.closest('.np-queue, .np-seek') || !e.isPrimary ? null : { x: e.clientX, y: e.clientY, dy: 0, on: false }; });
$('np').addEventListener('pointermove', (e) => {
  if (!pull) return;
  const dx = e.clientX - pull.x, dy = e.clientY - pull.y;
  if (!pull.on) { if (dy < 14 || dy < Math.abs(dx) * 1.5) return; pull.on = true; $('np').classList.add('pulling'); try { $('np').setPointerCapture(e.pointerId); } catch {} }
  pull.dy = Math.max(0, dy);
  $('np').style.transform = `translateY(${pull.dy}px)`;
  $('np').style.opacity = String(Math.max(0.3, 1 - pull.dy / 500));
});
function endPull(cancelled) {
  const s = pull; pull = null;
  if (!s || !s.on) return;
  swiped = Date.now(); // (letting go isn't a tap on whatever was under the finger)
  $('np').classList.remove('pulling'); $('np').style.transform = ''; $('np').style.opacity = '';
  if (!cancelled && s.dy >= 120) closeNowPlaying();
}
$('np').addEventListener('pointerup', () => endPull(false));
$('np').addEventListener('pointercancel', () => endPull(true));
function onMusicTap(e) {
  if (Date.now() - swiped < 400) return;
  const q = e.target.closest('[data-qi]');
  if (q) { music.i = Number(q.dataset.qi); startTrack(); return; }
  const b = e.target.closest('[data-m]');
  if (!b) return;
  const m = b.dataset.m;
  if (m === 'open') openNowPlaying();
  else if (m === 'close') closeNowPlaying(); // links also navigate
  else if (m === 'toggle') toggleMusic();
  else if (m === 'next') nextTrack(false);
  else if (m === 'stop') stopMusic();
  else if ((m === 'rew' || m === 'fwd') && music.player) epSkip(b, m === 'rew' ? -10 : 30); // (an episode: skips add up, util.js)
  else if (m === 'like') toggleLike();
  else if (m === 'thumb') setRating('like');
  else if (m === 'dislike') setRating('dislike');
  else if (m === 'speed') { // the next speed; the episode carries on from the same second at it
    const v = music.speed = EP_SPEEDS[(EP_SPEEDS.indexOf(music.speed) + 1) % EP_SPEEDS.length];
    renderNowPlaying();
    // Spotify's player on the server is told in the background and the sound never stops;
    // only if that fails is the episode asked for again at the new speed.
    const p = music.player;
    if (p && (curTrack() || {}).episode) api('/api/spotify/speed', { body: { speed: v } }).then(() => { if (music.player === p && music.speed === v) p.setRate(v); }).catch(() => { if (music.player === p) p.reload(); });
  }
  else if (m === 'prev') prevTrack();
  else if (m === 'shuffle') { setShuffle(!music.shuffled); renderNowPlaying(); }
  else if (m === 'repeat') { music.repeat = !music.repeat; renderNowPlaying(); }
}
$('mini').addEventListener('click', onMusicTap);
$('np').addEventListener('click', onMusicTap);

// The mini player's line along its bottom edge: press anywhere along it and drag (or tap) to move
// through the song. While held it lifts into a track with a knob, and the artist line gives the
// time; the song moves there on letting go. Arrow keys move 5 s.
function wireMiniSeek(mini) {
  const s = mini.querySelector('.mini-seek'), sub = mini.querySelector('.mini-txt span');
  if (!s) return;
  let held = null; // { id, pct }
  const dur = () => { const p = music.player; return p && p.duration ? p.duration : 0; };
  const at = (x) => { const r = s.getBoundingClientRect(), pad = 18; return Math.max(0, Math.min(1, (x - r.left - pad) / Math.max(1, r.width - pad * 2))); };
  const show = (f) => {
    const d = dur();
    $('mini-prog').style.width = `${f * 100}%`;
    if (sub && d) sub.textContent = `${tlen(d * f)} of ${tlen(d)}`;
  };
  const end = (go) => {
    if (!held) return;
    const f = held.pct; held = null;
    mini.classList.remove('seeking'); music.seeking = false;
    const p = music.player;
    if (go && p && p.duration) p.seek(p.duration * f);
    renderMusic();
  };
  s.addEventListener('pointerdown', (e) => {
    if (!dur() || e.button > 0) return;
    e.preventDefault(); e.stopPropagation();
    try { s.setPointerCapture(e.pointerId); } catch {}
    held = { id: e.pointerId, pct: at(e.clientX) };
    music.seeking = true; mini.classList.add('seeking');
    show(held.pct);
  });
  s.addEventListener('pointermove', (e) => { if (held && e.pointerId === held.id) { held.pct = at(e.clientX); show(held.pct); } });
  s.addEventListener('pointerup', (e) => { if (held && e.pointerId === held.id) end(true); });
  s.addEventListener('pointercancel', () => end(false));
  s.addEventListener('click', (e) => e.stopPropagation()); // (not "open Now Playing")
  s.addEventListener('keydown', (e) => {
    const p = music.player, k = e.key === 'ArrowRight' ? 5 : e.key === 'ArrowLeft' ? -5 : 0;
    if (!k || !p || !p.duration) return;
    e.preventDefault();
    p.seek(Math.max(0, Math.min(p.duration - 1, p.currentTime + k)));
  });
}

const epSkip = skipTally((d) => { if (music.player) music.player.seek(Math.max(0, music.player.currentTime + d)); });
