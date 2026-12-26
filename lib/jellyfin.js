// Jellyfin: sign-in (Quick Connect or password), library browsing, playback
// and progress. This server talks to Jellyfin directly, so a LAN address
// like http://192.168.1.20:8096 works. Only the access token is stored.
import * as config from './config.js';
import { trackLabel, TEXT_SUBS } from './probe.js';
import { pickVersion, versionOf } from './ffmpeg-args.js';

const VERSION = '1.5.2';
const TICKS = 1e7;

function authHeader(token) {
  const id = config.get().clientId;
  let h = `MediaBrowser Client="TesFlix", Device="TesFlix server", DeviceId="${id}", Version="${VERSION}"`;
  if (token) h += `, Token="${token}"`;
  return h;
}

export function normalizeBase(url) {
  let u = String(url || '').trim();
  if (!u) throw Object.assign(new Error('Enter the server address'), { status: 400 });
  if (!/^https?:\/\//i.test(u)) u = 'http://' + u;
  const parsed = new URL(u);
  return (parsed.origin + parsed.pathname).replace(/\/+$/, '');
}

// No answer at all: said by side and by what was asked (its path, never its query), a 504 when the wait ran out.
function lost(err, path, ms) {
  const late = !!err && (err.name === 'TimeoutError' || (!!err.cause && err.cause.name === 'TimeoutError'));
  return Object.assign(new Error(late ? 'Jellyfin didn’t answer in time. Try again.' : 'Jellyfin couldn’t be reached. Try again.'), { status: late ? 504 : 502,
    raw: `Jellyfin ${late ? `didn’t answer in ${ms / 1000} s` : `couldn’t be reached: ${(err && err.cause && err.cause.code) || (err && err.name) || 'failed'}`} (${String(path).split('?')[0]})` });
}

async function call(base, path, { method = 'GET', token, body, timeout = 15000 } = {}) {
  const r = await fetch(base + path, {
    method,
    headers: { Accept: 'application/json', Authorization: authHeader(token), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeout),
  }).catch((err) => { throw lost(err, path, timeout); });
  if (r.status === 401) throw Object.assign(new Error('Jellyfin rejected the sign-in. Connect it again.'), { status: 401, code: 'SOURCE_AUTH' });
  if (!r.ok) { console.warn(`Jellyfin answered ${r.status}`); throw Object.assign(new Error('Jellyfin didn’t answer. Try again.'), { status: r.status === 404 ? 404 : 502, upstream: r.status }); }
  if (r.status === 204) return null;
  const text = await r.text();
  return text ? JSON.parse(text) : null;
}

const api = (src, path, opts = {}) => call(src.base, path, { token: src.token, ...opts });

// ---- Sign-in -------------------------------------------------------------

export async function serverInfo(base) {
  try {
    return await call(base, '/System/Info/Public', { timeout: 8000 });
  } catch (e) {
    if (e.code) throw e;
    throw Object.assign(new Error(`Couldn’t reach Jellyfin at ${base}. Check the address and that this server can reach it.`), { status: 502 });
  }
}

export async function quickConnectStart(base) {
  const enabled = await call(base, '/QuickConnect/Enabled').catch(() => false);
  if (enabled !== true) return { quickConnect: false };
  // 10.9+ uses POST; older servers use GET.
  const r = await call(base, '/QuickConnect/Initiate', { method: 'POST' })
    .catch(() => call(base, '/QuickConnect/Initiate'));
  return { quickConnect: true, code: r.Code, secret: r.Secret };
}

export async function quickConnectCheck(base, secret) {
  const s = await call(base, '/QuickConnect/Connect?secret=' + encodeURIComponent(secret));
  if (!s || !s.Authenticated) return null;
  const a = await call(base, '/Users/AuthenticateWithQuickConnect', { method: 'POST', body: { Secret: secret } });
  return { token: a.AccessToken, userId: a.User.Id, user: a.User.Name };
}

export async function passwordSignIn(base, username, password) {
  try {
    const a = await call(base, '/Users/AuthenticateByName', { method: 'POST', body: { Username: username, Pw: password } });
    return { token: a.AccessToken, userId: a.User.Id, user: a.User.Name };
  } catch (e) {
    if (e.upstream === 401 || e.code === 'SOURCE_AUTH') throw Object.assign(new Error('Jellyfin didn’t accept that username and password.'), { status: 400 });
    throw e;
  }
}

// ---- Shaping Jellyfin items for the car ------------------------------------

const TYPES = { Movie: 'movie', Series: 'show', Season: 'season', Episode: 'episode', Video: 'movie', BoxSet: 'collection',
  MusicArtist: 'artist', MusicAlbum: 'album', Audio: 'track', Playlist: 'mplaylist' };

export function item(sk, m) {
  const ud = m.UserData || {};
  const type = TYPES[m.Type] || 'movie';
  const img = (id, kind) => `/api/src/${sk}/img?id=${encodeURIComponent(id)}&t=${kind}`;
  const primary = m.ImageTags && m.ImageTags.Primary ? img(m.Id, 'Primary')
    : m.SeriesPrimaryImageTag ? img(m.SeriesId, 'Primary') : null;
  // A song wears its album's cover; one with no album keeps its own picture.
  const cover = type === 'track' && m.AlbumId && m.AlbumPrimaryImageTag ? img(m.AlbumId, 'Primary') : primary;
  // The album artist comes first: that is whose page lists the album.
  const by = (m.AlbumArtists || [])[0] || (m.ArtistItems || [])[0] || {};
  const backdrop = m.BackdropImageTags && m.BackdropImageTags.length ? img(m.Id, 'Backdrop')
    : m.ParentBackdropItemId ? img(m.ParentBackdropItemId, 'Backdrop') : null;
  return {
    sk, id: m.Id, type,
    title: m.Name,
    parent: m.SeasonName || '',
    showId: m.SeriesId || undefined,
    grandparent: m.SeriesName || '',
    index: m.IndexNumber, parentIndex: m.ParentIndexNumber,
    year: m.ProductionYear,
    summary: m.Overview || '',
    contentRating: m.OfficialRating || '',
    resolution: m.Height ? String(m.Height >= 2000 ? '4k' : m.Height) : null, // (when Jellyfin says; the billboard's quality tag)
    duration: (m.RunTimeTicks || 0) / TICKS,
    viewOffset: (ud.PlaybackPositionTicks || 0) / TICKS,
    watched: !!ud.Played,
    at: ud.LastPlayedDate ? Date.parse(ud.LastPlayedDate) || undefined : undefined, // when it was last watched (Home's Continue Watching goes by it)
    unwatched: type === 'show' || type === 'season' ? ud.UnplayedItemCount || 0 : 0,
    leafCount: m.ChildCount || m.RecursiveItemCount,
    thumb: type === 'episode' ? (primary || backdrop) : type === 'track' ? cover : primary,
    poster: type === 'episode' && m.SeriesPrimaryImageTag ? img(m.SeriesId, 'Primary') : (primary || backdrop),
    art: type === 'episode' ? primary : (backdrop || primary),
    // Home's billboard: the series' backdrop for an episode, and the title logo if there is one.
    bg: backdrop || primary,
    logo: m.ImageTags && m.ImageTags.Logo ? img(m.Id, 'Logo') : m.ParentLogoItemId ? img(m.ParentLogoItemId, 'Logo') : null,
    // Music, in the shape the Plex side sends: artist and album names and ids, the square
    // cover, and the wide background ("hero"), which Jellyfin keeps on the artist.
    ...(type === 'track' || type === 'album' || type === 'artist' ? {
      artist: type === 'track' ? ((m.Artists || []).join(', ') || m.AlbumArtist || '') : type === 'album' ? (m.AlbumArtist || by.Name || '') : m.Name,
      album: type === 'track' ? (m.Album || '') : undefined,
      artistId: type === 'artist' ? m.Id : by.Id,
      albumId: type === 'track' ? m.AlbumId : undefined,
      hero: backdrop,
      cover,
    } : {}),
    ...(type === 'mplaylist' ? { count: m.ChildCount || 0, cover: primary } : {}),
  };
}

const FIELDS = 'Overview,ChildCount,RecursiveItemCount,ParentId';

// The libraries TesFlix can show (movies, shows, home videos, music).
export async function libraries(src) {
  const views = await api(src, `/Users/${encodeURIComponent(src.userId)}/Views`);
  return (views.Items || []).filter(v => ['movies', 'tvshows', 'homevideos', 'music'].includes(v.CollectionType))
    .map(v => ({ key: v.Id, title: v.Name, type: v.CollectionType === 'tvshows' ? 'show' : v.CollectionType === 'music' ? 'music' : 'movie' }));
}

// Continue watching and next up come per visible library, so nothing from a
// hidden library can surface on Home.
export async function home(src, hidden = new Set()) {
  const u = encodeURIComponent(src.userId);
  const sections = (await libraries(src)).filter(l => !hidden.has(String(l.key)));
  // Music has its own page; Home's rows are films and shows.
  const video = sections.filter(l => l.type !== 'music');
  const lists = await Promise.all(video.flatMap(l => [
    api(src, `/Users/${u}/Items/Resume?ParentId=${encodeURIComponent(l.key)}&Limit=12&MediaTypes=Video&Fields=${FIELDS}&EnableImageTypes=Primary,Backdrop`).catch(() => ({ Items: [] })),
    l.type === 'show' ? api(src, `/Shows/NextUp?UserId=${u}&ParentId=${encodeURIComponent(l.key)}&Limit=12&Fields=${FIELDS}`).catch(() => ({ Items: [] })) : { Items: [] },
  ]));
  const seen = new Set();
  const cont = lists.flatMap(r => r.Items || []).filter(m => !seen.has(m.Id) && seen.add(m.Id))
    .sort((x, y) => String((y.UserData || {}).LastPlayedDate || '').localeCompare(String((x.UserData || {}).LastPlayedDate || '')));
  // "Recently Added" per library, like Jellyfin's own home screen.
  const latest = await Promise.all(video.map(l => api(src, `/Users/${u}/Items/Latest?ParentId=${encodeURIComponent(l.key)}&Limit=24&Fields=${FIELDS}&GroupItems=true`)
    .then(list => ({ title: `Recently Added ${l.title}`, section: l.key, library: l.title, items: (Array.isArray(list) ? list : (list.Items || [])).map(m => item(src.id, m)) }))
    .catch(() => null)));
  return { continue: cont.slice(0, 20).map(m => item(src.id, m)), sections, rows: latest.filter(r => r && r.items.length) };
}

// Library pages. opts: sort (title|added|year|rating), unwatched, genre (id).
const SORTS = { title: ['SortName', 'Ascending'], added: ['DateCreated', 'Descending'], year: ['ProductionYear,SortName', 'Descending'], rating: ['CommunityRating,SortName', 'Descending'] };
function listQuery(key, opts = {}) {
  const [by, order] = SORTS[opts.sort] || SORTS.title;
  const q = new URLSearchParams({ ParentId: key, Recursive: 'true', IncludeItemTypes: 'Movie,Series', SortBy: by, SortOrder: order });
  if (opts.unwatched) q.set('IsPlayed', 'false');
  if (opts.genre && /^[\w-]{1,64}$/.test(String(opts.genre))) q.set('GenreIds', String(opts.genre));
  return q;
}

export async function section(src, key, start = 0, size = 60, opts = {}) {
  const u = encodeURIComponent(src.userId);
  const q = listQuery(key, opts);
  for (const [k, v] of Object.entries({ StartIndex: String(start), Limit: String(size), Fields: FIELDS, EnableUserData: 'true' })) q.set(k, v);
  const [list, view] = await Promise.all([
    api(src, `/Users/${u}/Items?${q}`),
    api(src, `/Users/${u}/Items/${encodeURIComponent(key)}`).catch(() => ({})),
  ]);
  return { title: view.Name || 'Library', total: list.TotalRecordCount, start, items: (list.Items || []).map(m => item(src.id, m)) };
}

// Where each first letter starts in the title-sorted list (one light request: names only).
export async function letters(src, key, opts = {}) {
  const q = listQuery(key, { ...opts, sort: 'title' });
  q.set('EnableImages', 'false'); q.set('EnableUserData', 'false'); q.set('Fields', 'SortName');
  const r = await api(src, `/Users/${encodeURIComponent(src.userId)}/Items?${q}`);
  const out = [];
  (r.Items || []).forEach((m, i) => {
    const c = String(m.SortName || m.Name || '').trim().charAt(0).toUpperCase();
    const letter = /[A-Z]/.test(c) ? c : '#';
    if (!out.length || out[out.length - 1].letter !== letter) out.push({ letter, offset: i });
  });
  return out;
}

// Rows for a library page: what's in progress, new, recently released and well rated.
export async function sectionRows(src, key) {
  const u = encodeURIComponent(src.userId);
  const p = encodeURIComponent(key);
  const list = (path) => api(src, path).then(r => (Array.isArray(r) ? r : r.Items || []).map(m => item(src.id, m))).catch(() => []);
  const base = `/Users/${u}/Items?ParentId=${p}&Recursive=true&IncludeItemTypes=Movie,Series&Limit=24&Fields=${FIELDS}&EnableUserData=true`;
  const [cont, latest, released, rated] = await Promise.all([
    list(`/Users/${u}/Items/Resume?ParentId=${p}&Limit=24&MediaTypes=Video&Fields=${FIELDS}`),
    list(`/Users/${u}/Items/Latest?ParentId=${p}&Limit=24&Fields=${FIELDS}`),
    list(`${base}&SortBy=PremiereDate&SortOrder=Descending`),
    list(`${base}&SortBy=CommunityRating&SortOrder=Descending`),
  ]);
  return [['Continue Watching', cont], ['Recently Added', latest], ['Recently Released', released], ['Top Rated', rated]]
    .filter(([, items]) => items.length).map(([title, items]) => ({ title, items }));
}

export async function genres(src, key) {
  const r = await api(src, `/Genres?ParentId=${encodeURIComponent(key)}&UserId=${encodeURIComponent(src.userId)}&SortBy=SortName`);
  return (r.Items || []).map(g => ({ id: g.Id, title: g.Name }));
}

export async function search(src, q, hidden = new Set()) {
  const all = (await libraries(src)).filter(l => !hidden.has(String(l.key)));
  const u = encodeURIComponent(src.userId), none = () => ({ Items: [] });
  const lists = await Promise.all(all.filter(l => l.type !== 'music').map(l => {
    const p = new URLSearchParams({ searchTerm: q, ParentId: l.key, IncludeItemTypes: 'Movie,Series,Episode', Recursive: 'true', Limit: '25', Fields: FIELDS, EnableUserData: 'true' });
    return api(src, `/Users/${u}/Items?${p}`).catch(none);
  }));
  // Music: artists have a list of their own in Jellyfin; albums and songs are ordinary items.
  const music = await Promise.all(all.filter(l => l.type === 'music').flatMap(l => [
    api(src, `/Artists?${new URLSearchParams({ searchTerm: q, ParentId: l.key, UserId: src.userId, Limit: '6', Fields: MUSIC_FIELDS })}`).catch(none),
    api(src, `/Users/${u}/Items?${new URLSearchParams({ searchTerm: q, ParentId: l.key, IncludeItemTypes: 'MusicAlbum,Audio', Recursive: 'true', Limit: '14', Fields: MUSIC_FIELDS })}`).catch(none),
  ]));
  return [...lists.flatMap(r => r.Items || []).slice(0, 40), ...music.flatMap(r => r.Items || []).slice(0, 20)].map(m => item(src.id, m));
}

export async function children(src, id) {
  const u = encodeURIComponent(src.userId);
  const parent = await api(src, `/Users/${u}/Items/${encodeURIComponent(id)}`);
  if (parent.Type === 'Series') {
    const r = await api(src, `/Shows/${encodeURIComponent(id)}/Seasons?UserId=${u}&Fields=${FIELDS}`);
    return { title: parent.Name, items: (r.Items || []).map(m => item(src.id, m)) };
  }
  if (parent.Type === 'Season') {
    const r = await api(src, `/Shows/${encodeURIComponent(parent.SeriesId)}/Episodes?SeasonId=${encodeURIComponent(id)}&UserId=${u}&Fields=${FIELDS}`);
    return { title: `${parent.SeriesName} · ${parent.Name}`, items: (r.Items || []).map(m => item(src.id, m)) };
  }
  // An album's songs in disc and track order; an artist's albums, newest first.
  if (parent.Type === 'MusicAlbum') {
    const r = await api(src, `/Users/${u}/Items?ParentId=${encodeURIComponent(id)}&IncludeItemTypes=Audio&SortBy=ParentIndexNumber,IndexNumber,SortName&Fields=${MUSIC_FIELDS}`);
    return { title: parent.Name, items: (r.Items || []).map(m => item(src.id, m)) };
  }
  if (parent.Type === 'MusicArtist') return { title: parent.Name, items: await byArtist(src, id, 'MusicAlbum', 'SortBy=ProductionYear,SortName&SortOrder=Descending') };
  const r = await api(src, `/Users/${u}/Items?ParentId=${encodeURIComponent(id)}&Fields=${FIELDS}&SortBy=SortName`);
  return { title: parent.Name, items: (r.Items || []).map(m => item(src.id, m)) };
}

// ---- Music ---------------------------------------------------------------------------------
// The same pages the Plex side has, from a library whose CollectionType is "music".
const MUSIC_FIELDS = 'ChildCount,ParentId';
const MUSIC_KINDS = { albums: 'MusicAlbum', artists: 'MusicArtist', tracks: 'Audio' };
const MUSIC_SORTS = { title: ['SortName', 'Ascending'], added: ['DateCreated,SortName', 'Descending'], year: ['ProductionYear,SortName', 'Descending'], played: ['DatePlayed,SortName', 'Descending'] };
const PLAYLIST_MAX = 500; // songs sent to the car for one playlist
const listOf = (r) => Array.isArray(r) ? r : (r && r.Items) || [];
// An artist's albums or songs. Someone who only guests on other people's albums has
// none as the album artist, so ask again for anything they appear on.
async function byArtist(src, id, type, sort) {
  const ask = (who) => api(src, `/Users/${encodeURIComponent(src.userId)}/Items?${who}=${encodeURIComponent(id)}&Recursive=true&IncludeItemTypes=${type}&${sort}&Fields=${MUSIC_FIELDS}`).then(listOf);
  let list = await ask('AlbumArtistIds');
  if (!list.length) list = await ask('ArtistIds').catch(() => []);
  return list.map(m => item(src.id, m));
}
// Jellyfin keeps playlists outside the libraries; films' playlists are left out.
export async function playlists(src) {
  const r = await api(src, `/Users/${encodeURIComponent(src.userId)}/Items?IncludeItemTypes=Playlist&Recursive=true&SortBy=SortName&Fields=${MUSIC_FIELDS}`).catch(() => null);
  return listOf(r).filter(m => m.MediaType !== 'Video').map(m => item(src.id, m));
}
// A music library's front page: recently played and added, most played, artists, playlists.
export async function musicHome(src, key) {
  const u = encodeURIComponent(src.userId), p = encodeURIComponent(key);
  const list = (path) => api(src, path).then(r => listOf(r).map(m => item(src.id, m))).catch(() => []);
  // One card per album, so an album played right through isn't a row of the same cover.
  const perAlbum = (items) => { const seen = new Set(); return items.filter(i => !i.albumId || (!seen.has(i.albumId) && seen.add(i.albumId))); };
  const songs = `/Users/${u}/Items?ParentId=${p}&Recursive=true&IncludeItemTypes=Audio&Filters=IsPlayed&Limit=40&Fields=${MUSIC_FIELDS}&EnableUserData=true`;
  const [played, added, most, artists, pls] = await Promise.all([
    list(`${songs}&SortBy=DatePlayed&SortOrder=Descending`),
    list(`/Users/${u}/Items/Latest?ParentId=${p}&IncludeItemTypes=Audio&Limit=20&Fields=${MUSIC_FIELDS}`),
    list(`${songs}&SortBy=PlayCount&SortOrder=Descending`),
    list(`/Artists/AlbumArtists?ParentId=${p}&UserId=${u}&SortBy=SortName&Limit=30&Fields=${MUSIC_FIELDS}`),
    playlists(src),
  ]);
  const rows = [['Recently Played', perAlbum(played)], ['Recently Added', added], ['Most Played', perAlbum(most)]]
    .filter(([, items]) => items.length).map(([title, items]) => ({ title, items: items.slice(0, 20) }));
  return { rows, artists, playlists: pls };
}
export async function musicList(src, key, what, start = 0, size = 60, sort = 'title') {
  const [by, order] = MUSIC_SORTS[sort] || MUSIC_SORTS.title;
  const kind = MUSIC_KINDS[what] || MUSIC_KINDS.albums;
  const u = encodeURIComponent(src.userId);
  const q = new URLSearchParams({ ParentId: key, SortBy: by, SortOrder: order, StartIndex: String(start), Limit: String(size), Fields: MUSIC_FIELDS });
  // Artists have their own list (the people albums are filed under, not every guest).
  if (kind === 'MusicArtist') q.set('UserId', src.userId); else { q.set('Recursive', 'true'); q.set('IncludeItemTypes', kind); }
  const r = await api(src, kind === 'MusicArtist' ? `/Artists/AlbumArtists?${q}` : `/Users/${u}/Items?${q}`);
  const items = listOf(r).map(m => item(src.id, m));
  return { total: (r && r.TotalRecordCount) ?? items.length, start, items };
}
export async function playlistItems(src, id) {
  const u = encodeURIComponent(src.userId), i = encodeURIComponent(id);
  const [pl, r] = await Promise.all([
    api(src, `/Users/${u}/Items/${i}`).catch(() => ({})),
    api(src, `/Playlists/${i}/Items?UserId=${u}&StartIndex=0&Limit=${PLAYLIST_MAX}&Fields=${MUSIC_FIELDS}`),
  ]);
  const items = listOf(r).map(m => item(src.id, m));
  return { title: pl.Name, total: (r && r.TotalRecordCount) ?? items.length, items };
}
// Every track of an artist (for Play / Shuffle on the artist's page), album by album.
export async function allTracks(src, id) {
  return { items: await byArtist(src, id, 'Audio', 'SortBy=Album,ParentIndexNumber,IndexNumber,SortName') };
}

async function full(src, id) {
  return api(src, `/Users/${encodeURIComponent(src.userId)}/Items/${encodeURIComponent(id)}?Fields=MediaSources,MediaStreams,${FIELDS}`);
}

// (A subtitle of a version after the first is named with it, `2.5`: Jellyfin numbers a version's streams on their own. subtitle() reads it.)
function tracksOf(ms, at = 0) {
  const streams = (ms && ms.MediaStreams) || [];
  return {
    audio: streams.filter(s => s.Type === 'Audio').map(s => ({ id: s.Index, label: trackLabel(s.Language, s.DisplayTitle || s.Title, s.Codec), default: !!s.IsDefault, lang: s.Language || '' })),
    subs: streams.filter(s => s.Type === 'Subtitle' && (s.IsTextSubtitleStream || TEXT_SUBS.has(String(s.Codec).toLowerCase())))
      .map(s => ({ id: at ? `${at}.${s.Index}` : s.Index, label: trackLabel(s.Language, s.DisplayTitle || s.Title, s.Codec), lang: s.Language || '', forced: !!s.IsForced })),
  };
}

// A version (one of an item's MediaSources) as the copy decision reads it (lib/ffmpeg-args.js canCopyVideo), and its name.
const factsOf = (ms) => {
  const v = (ms.MediaStreams || []).find(s => s.Type === 'Video');
  return { videoCodec: v && v.Codec, height: v && v.Height, interlaced: !!(v && v.IsInterlaced), bitrateKbps: ms.Bitrate ? Math.round(ms.Bitrate / 1000) : undefined,
    profile: v && v.Profile, bitDepth: v && v.BitDepth, hdr: !!(v && (v.VideoRange === 'HDR' || /DOVI|HDR|HLG/i.test(v.VideoRangeType || ''))) }; // (HEVC sent as it is)
};
function labelOf(ms) {
  const f = factsOf(ms), h = Number(f.height) || 0, res = h >= 2000 ? '4K' : h ? `${h}p` : '';
  const codec = { h264: 'H.264', hevc: 'HEVC', av1: 'AV1', vp9: 'VP9', mpeg2video: 'MPEG-2' }[String(f.videoCodec || '').toLowerCase()] || String(f.videoCodec || '').toUpperCase();
  const name = ms.Name && !/^[\w.-]+\.\w{2,4}$/.test(ms.Name) ? ms.Name : ''; // (Jellyfin's own name for it, not a bare file name)
  return [name, name.toLowerCase().includes(res.toLowerCase()) ? '' : res, codec, f.hdr ? 'HDR' : '', f.bitrateKbps ? `${Math.round(f.bitrateKbps / 100) / 10} Mb/s` : ''].filter(Boolean).join(' · ') || 'Version';
}
// The version to play (`pick`: {v, maxHeight, maxKbps, hevc}): the one asked for, else the best for this car (pickVersion).
function versionAt(m, pick = {}) {
  const list = m.MediaSources || [], asked = versionOf(pick.v, list.length);
  return asked !== null ? asked : pickVersion(list.map(factsOf), pick);
}

export async function itemInfo(src, id, pick = {}) {
  const m = await full(src, id);
  // Intro and outro segments (Jellyfin 10.10+); older servers have none, and music never does.
  let markers = [];
  if (!/^(Audio|MusicAlbum|MusicArtist)$/.test(m.Type)) try {
    const r = await api(src, `/MediaSegments/${encodeURIComponent(id)}`);
    markers = (r.Items || []).filter(x => x.Type === 'Intro' || x.Type === 'Outro')
      .map(x => ({ type: x.Type === 'Intro' ? 'intro' : 'credits', start: x.StartTicks / TICKS, end: x.EndTicks / TICKS }))
      .filter(k => k.end > k.start);
  } catch {}
  const list = m.MediaSources || [], at = versionAt(m, pick);
  const versions = list.length > 1 ? { versions: list.map((ms, i) => ({ id: i, label: labelOf(ms) })), version: at, autoVersion: versionAt(m, { ...pick, v: null }) } : {};
  const srcHeight = Math.max(0, ...list.map(ms => Number(factsOf(ms).height) || 0)); // (its tallest version's picture: lib/plex.js itemInfo)
  return { ...item(src.id, m), tracks: tracksOf(list[at], at), markers, ...versions, ...(srcHeight ? { srcHeight } : {}) };
}

// The episode after this one in its series (null for the last one or a movie).
export async function nextEpisode(src, id) {
  const m = await full(src, id);
  if (m.Type !== 'Episode' || !m.SeriesId) return null;
  const r = await api(src, `/Shows/${encodeURIComponent(m.SeriesId)}/Episodes?UserId=${encodeURIComponent(src.userId)}&StartItemId=${encodeURIComponent(id)}&Limit=2&Fields=${FIELDS}`);
  const next = (r.Items || [])[1];
  return next ? item(src.id, next) : null;
}

export async function playable(src, id, { audio, ...pick } = {}) {
  const m = await full(src, id);
  const ms = (m.MediaSources || [])[versionAt(m, pick)];
  if (!ms) throw Object.assign(new Error('This item has no playable file'), { status: 404 });
  const streams = ms.MediaStreams || [];
  const v = streams.find(s => s.Type === 'Video');
  const audios = streams.filter(s => s.Type === 'Audio');
  const chosen = audios.find(s => s.Index === audio) || audios.find(s => s.Index === ms.DefaultAudioStreamIndex) || audios[0];
  const q = new URLSearchParams({ static: 'true', MediaSourceId: ms.Id });
  const song = m.Type === 'Audio'; // the stream endpoint sends a song as sound only
  return {
    title: m.Name,
    duration: (m.RunTimeTicks || ms.RunTimeTicks || 0) / TICKS,
    url: `${src.base}/${song ? 'Audio' : 'Videos'}/${encodeURIComponent(id)}/stream?${q}`,
    headers: `X-Emby-Token: ${src.token}\r\nAuthorization: ${authHeader(src.token)}\r\n`,
    videoCodec: v && v.Codec,
    height: v && v.Height,
    interlaced: !!(v && v.IsInterlaced),
    profile: v && v.Profile, bitDepth: v && v.BitDepth, hdr: !!(v && (v.VideoRange === 'HDR' || /DOVI|HDR|HLG/i.test(v.VideoRangeType || ''))), // (HEVC sent as it is: lib/ffmpeg-args.js canCopyVideo)
    bitrateKbps: ms.Bitrate ? Math.round(ms.Bitrate / 1000) : undefined,
    audioStream: chosen ? chosen.Index : undefined,
    audioOnly: song,
  };
}

export async function subtitle(src, id, index) {
  const m = await full(src, id);
  const [at, n] = /^\d+\.\d+$/.test(String(index)) ? String(index).split('.').map(Number) : [0, Number(index)]; // (`2.5`: version 2's track 5, tracksOf)
  index = n;
  const ms = (m.MediaSources || [])[at];
  if (!ms) throw Object.assign(new Error('That isn’t here any more.'), { status: 404 });
  const r = await fetch(`${src.base}/Videos/${encodeURIComponent(id)}/${encodeURIComponent(ms.Id)}/Subtitles/${Number(index)}/0/Stream.vtt`, {
    headers: { Authorization: authHeader(src.token) }, signal: AbortSignal.timeout(60000),
  });
  if (!r.ok) { console.warn(`Jellyfin answered ${r.status} for subtitles`); throw Object.assign(new Error('Jellyfin didn’t send the subtitles.'), { status: 502 }); }
  return r.text();
}

// Watched / unwatched and "off Continue Watching". Jellyfin 10.9 moved these
// under /UserPlayedItems and /UserItems; older servers only have /Users/{id}/….
const okId = (id) => { if (!/^[A-Za-z0-9-]{1,64}$/.test(id)) throw Object.assign(new Error('Bad item'), { status: 400 }); return encodeURIComponent(id); };
async function eitherRoute(src, now, before, opts) {
  try { return await api(src, now, opts); } catch (err) { if (err.status !== 404) throw err; return api(src, before, opts); }
}
export async function setWatched(src, id, watched) {
  const i = okId(id), u = encodeURIComponent(src.userId);
  await eitherRoute(src, `/UserPlayedItems/${i}?userId=${u}`, `/Users/${u}/PlayedItems/${i}`, { method: watched ? 'POST' : 'DELETE' });
}

const started = new Set();
export async function progress(src, id, state, timeSec) {
  const body = {
    ItemId: id, PositionTicks: Math.round(timeSec * TICKS), IsPaused: state === 'paused',
    PlayMethod: 'Transcode', PlaySessionId: `tesflix-${id}`, CanSeek: true,
  };
  if (state === 'stopped') {
    started.delete(id);
    await api(src, '/Sessions/Playing/Stopped', { method: 'POST', body }).catch(() => {});
    return;
  }
  if (!started.has(id)) {
    started.add(id);
    await api(src, '/Sessions/Playing', { method: 'POST', body }).catch(() => {});
  }
  await api(src, '/Sessions/Playing/Progress', { method: 'POST', body }).catch(() => {});
}

export async function image(src, q, w, h) {
  const id = String(q.id || ''), kind = q.t === 'Backdrop' ? 'Backdrop' : q.t === 'Logo' ? 'Logo' : 'Primary';
  if (!/^[A-Za-z0-9-]{1,64}$/.test(id)) throw Object.assign(new Error('Bad image id'), { status: 400 });
  // Logos keep their shape (fit inside); pictures fill the box.
  const p = new URLSearchParams(kind === 'Logo' ? { maxWidth: String(w), maxHeight: String(h), quality: '90' } : { fillWidth: String(w), fillHeight: String(h), quality: '85' });
  return fetch(`${src.base}/Items/${encodeURIComponent(id)}/Images/${kind}?${p}`, {
    headers: { Authorization: authHeader(src.token) }, signal: AbortSignal.timeout(15000),
  });
}

export async function signOut(src) {
  await api(src, '/Sessions/Logout', { method: 'POST' }).catch(() => {});
}
