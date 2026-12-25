// YouTube Music, as a music library: the person's playlists, liked songs, albums and artists
// (with their YouTube sign-in), and search, albums and artists for anyone. Pages come from
// YouTube Music's own API (asked through lib/youtube.js); the sound of a song is the audio of
// its YouTube video, found by yt-dlp and played by the same player as all other music.
import * as youtube from './youtube.js';
import * as who from './who.js';

const SK = 'ytmusic';
const fail = (msg, status) => Object.assign(new Error(msg), { status });
const gone = () => fail('That isn’t on YouTube Music any more.', 404);

// ---- Reading YouTube Music's pages --------------------------------------------------------

/** Every object stored under `key`, in page order (not looking inside the ones found). */
export function collect(raw, key, out = []) {
  if (!raw || typeof raw !== 'object') return out;
  if (Array.isArray(raw)) { for (const x of raw) collect(x, key, out); return out; }
  for (const k in raw) {
    if (k === key && raw[k] && typeof raw[k] === 'object') out.push(raw[k]);
    else collect(raw[k], key, out);
  }
  return out;
}
const runsOf = (t) => (t && t.runs) || [];
const textOf = (t) => (t && t.simpleText) || runsOf(t).map(r => r.text).join('');
const browseOf = (x) => (x && x.navigationEndpoint && x.navigationEndpoint.browseEndpoint) || null;
const watchOf = (x) => (x && x.navigationEndpoint && x.navigationEndpoint.watchEndpoint) || null;
const pageType = (b) => (b && ((((b.browseEndpointContextSupportedConfigs || {}).browseEndpointContextMusicConfig || {}).pageType) || '').replace('MUSIC_PAGE_TYPE_', '')) || '';
const toSeconds = (s) => String(s || '').split(':').reduce((acc, n) => acc * 60 + (Number(n) || 0), 0);
const IS_TIME = /^\d{1,2}(:\d\d){1,2}$/;
const IS_KIND = /^(Song|Video|Album|Artist|Playlist|Auto playlist|Single|EP|Episode|Podcast|Profile|Station)$/;
const IS_COUNT = /\b(plays?|views?|watching|audience|subscribers?|songs?|tracks?|likes?)$/i;
const IS_AGO = /\bago$|^(Premiered|Streamed|Uploaded)\b/i; // ("3 years ago", "1mo ago": a video's age, never who it's by)

// The biggest of a cover's sizes, through our own picture route (Google's picture servers only).
const img = (u) => u ? `/api/src/${SK}/img?u=${encodeURIComponent(u)}` : null;
function thumbOf(x) {
  const list = (collect(x, 'thumbnails')[0] || []).filter(t => t && t.url);
  return list.length ? img(list.reduce((a, b) => ((b.width || 0) > (a.width || 0) ? b : a)).url) : null;
}

const known = new Map(); // id -> the item as last listed (for a page opened from a card)
function keep(it) {
  if (known.size > 6000) known.clear();
  known.set(it.id, it);
  return it;
}

// A line of text under a title, cut at its " • " dots: who it's by, the album, how long, the year. A dot inside a piece of
// text ("Artist • 1.2M views • 3 years ago" as one run) cuts it too; view counts and ages are never who it's by.
function parts(runs) {
  const segs = [[]];
  for (const r of runs) {
    const text = String((r && r.text) || '');
    if (/^\s*•\s*$/.test(text)) { segs.push([]); continue; }
    text.split(/\s*•\s*/).forEach((piece, i) => { if (i) segs.push([]); if (piece) segs[segs.length - 1].push(i || piece !== text ? { ...r, text: piece } : r); });
  }
  const out = { artist: '', artistId: undefined, album: '', albumId: undefined, duration: 0, year: undefined, kind: '', count: 0 };
  for (const seg of segs) {
    const t = seg.map(r => r.text).join('').trim();
    if (!t) continue;
    const al = seg.find(r => pageType(browseOf(r)) === 'ALBUM');
    const ar = seg.find(r => /^(ARTIST|USER_CHANNEL)$/.test(pageType(browseOf(r))));
    if (IS_TIME.test(t)) out.duration = toSeconds(t);
    else if (/^(19|20)\d\d$/.test(t)) out.year = Number(t);
    else if (IS_KIND.test(t)) out.kind = t;
    else if (al) { out.album = t; out.albumId = `al.${browseOf(al).browseId}`; }
    else if (IS_COUNT.test(t)) { const n = /^([\d,]+) (songs?|tracks?)$/i.exec(t); if (n) out.count = Number(n[1].replace(/,/g, '')); }
    else if (IS_AGO.test(t)) continue;
    else if (!out.artist) { out.artist = t.replace(/ - Topic$/, ''); if (ar && pageType(browseOf(ar)) === 'ARTIST') out.artistId = `ar.${browseOf(ar).browseId}`; }
  }
  return out;
}
const idOf = (b) => {
  const type = pageType(b), id = String(b.browseId || '');
  if (type === 'ALBUM' && /^MPREb_[\w-]+$/.test(id)) return ['album', `al.${id}`];
  if (type === 'ARTIST' && /^UC[\w-]+$/.test(id)) return ['artist', `ar.${id}`];
  if (/^MPLAUC[\w-]+$/.test(id)) return ['artist', `ar.${id.slice(4)}`]; // (an artist as listed in the person's library)
  if (type === 'PLAYLIST' && /^VL[\w-]+$/.test(id)) return ['mplaylist', `pl.${id.slice(2)}`];
  return [null, ''];
};
const card = (type, id, title, p, cover) => keep(type === 'album' ? { sk: SK, id, type, title, artist: p.artist, artistId: p.artistId, year: p.year, cover, thumb: cover }
  : type === 'artist' ? { sk: SK, id, type, title, cover, thumb: cover }
  : { sk: SK, id, type, title, count: p.count || undefined, by: p.artist || undefined, cover, thumb: cover }); // (no count: the card says nothing rather than "0 songs")

/** One line of a list: a song, or an album, artist or playlist in search results. */
export function fromListItem(li, of = {}) {
  const cols = (li.flexColumns || []).map(c => runsOf((c.musicResponsiveListItemFlexColumnRenderer || {}).text));
  const first = (cols[0] || [])[0];
  if (!first) return null;
  const title = cols[0].map(r => r.text).join('');
  const p = parts(cols.slice(1).flatMap((c, i) => (i ? [{ text: ' • ' }, ...c] : c)));
  const cover = thumbOf(li.thumbnail) || of.cover || null;
  const nav = browseOf(li);
  if (nav) { const [type, id] = idOf(nav); return type ? card(type, id, title, p, cover) : null; }
  if (browseOf(first)) return null; // (a podcast episode)
  const videoId = (li.playlistItemData || {}).videoId || (watchOf(first) || {}).videoId;
  if (!videoId || !/^[\w-]{11}$/.test(videoId)) return null; // (greyed out: not available)
  const fixed = textOf((((li.fixedColumns || [])[0] || {}).musicResponsiveListItemFixedColumnRenderer || {}).text);
  return keep({ sk: SK, id: `tr.${videoId}`, type: 'track', title, artist: p.artist || of.artist || '', album: p.album || of.album || '',
    albumId: p.albumId || of.albumId, artistId: p.artistId || of.artistId, cover, thumb: cover,
    duration: p.duration || (IS_TIME.test(fixed) ? toSeconds(fixed) : 0), index: Number(textOf(li.index)) || undefined, year: of.year });
}
/** A cover with two lines under it: an album, artist or playlist. */
export function fromTwoRow(x) {
  const b = browseOf(x) || browseOf(runsOf(x.title)[0]);
  if (!b) return null; // (a video, or the "New playlist" button)
  const [type, id] = idOf(b);
  return type ? card(type, id, textOf(x.title), parts(runsOf(x.subtitle)), thumbOf(x.thumbnailRenderer)) : null;
}
/** A tile of the TV app's pages (the person's library comes that way): a playlist, an album or a song. */
export function fromTile(t) {
  const m = (t.metadata || {}).tileMetadataRenderer || {};
  const title = textOf(m.title);
  if (!title) return null;
  const lines = (m.lines || []).map(l => (((l.lineRenderer || {}).items) || []).map(i => textOf((i.lineItemRenderer || {}).text)).join(' ').trim()).filter(Boolean);
  const cover = thumbOf(t.header);
  const b = browseOf(runsOf(m.title)[0]) || (t.onSelectCommand || {}).browseEndpoint;
  if (b) {
    const [type, id] = idOf(b);
    if (!type) return null;
    // ("NF" then "Album • 2016"; "Playlist • 92 tracks": the same pieces as a line of YouTube Music's own)
    const p = parts(lines.flatMap(l => l.split(/\s*•\s*/)).flatMap((x, i) => (i ? [{ text: ' • ' }, { text: x }] : [{ text: x }])));
    return card(type, id, title, p, cover);
  }
  const videoId = ((t.onSelectCommand || {}).watchEndpoint || watchOf(runsOf(m.title)[0]) || {}).videoId;
  if (!videoId || !/^[\w-]{11}$/.test(videoId)) return null;
  const time = (/"(\d{1,2}(?::\d\d){1,2})"/.exec(JSON.stringify(t.header || {})) || [])[1];
  // (Who it's by: its lines' pieces, as an album's. A line such as "Skrillex • 179K views • 1mo ago" is the artist alone.)
  const p = parts(lines.map(text => ({ text })).flatMap((x, i) => (i ? [{ text: ' • ' }, x] : [x])));
  return keep({ sk: SK, id: `tr.${videoId}`, type: 'track', title, artist: p.artist, album: '', cover, thumb: cover, duration: time ? toSeconds(time) : 0 });
}
const tiles = (raw) => collect(raw, 'tileRenderer').map(fromTile).filter(Boolean);
const listItems = (raw, of) => collect(raw, 'musicResponsiveListItemRenderer').map(li => fromListItem(li, of)).filter(Boolean);
const twoRows = (raw) => collect(raw, 'musicTwoRowItemRenderer').map(fromTwoRow).filter(Boolean);
const unique = (items) => { const seen = new Set(); return items.filter(i => !seen.has(i.id) && seen.add(i.id)); };

// The top of an album, playlist or artist page.
function header(raw) {
  const h = collect(raw, 'musicResponsiveHeaderRenderer')[0] || collect(raw, 'musicDetailHeaderRenderer')[0] || collect(raw, 'musicImmersiveHeaderRenderer')[0] || collect(raw, 'musicVisualHeaderRenderer')[0] || {};
  const by = runsOf(h.straplineTextOne);
  const ar = by.find(r => pageType(browseOf(r)) === 'ARTIST');
  const p = parts(runsOf(h.subtitle));
  return { title: textOf(h.title), artist: by.map(r => r.text).join('') || p.artist, artistId: ar ? `ar.${browseOf(ar).browseId}` : p.artistId, year: p.year, cover: thumbOf(h.thumbnail || h.foregroundThumbnail) };
}
// The token for the rest of a long list.
function nextOf(raw) {
  const a = collect(raw, 'nextContinuationData')[0], b = collect(raw, 'continuationCommand')[0];
  return (a && a.continuation) || (b && b.token) || '';
}

// Pages are kept ten minutes: an album's page asks for its details and its songs at once.
const pages = new Map(); // `${who}:${browseId}` -> {at, job}
function browse(browseId, { mine = false, params } = {}) {
  const k = `${mine ? youtube.musicKey() : ''}:${browseId}:${params || ''}`;
  const hit = pages.get(k);
  if (hit && !who.fresh() && Date.now() - hit.at < 10 * 60e3) return hit.job;
  const job = youtube.music('/browse', { browseId, ...(params ? { params } : {}) });
  pages.set(k, { at: Date.now(), job });
  job.catch(() => pages.delete(k));
  if (pages.size > 300) pages.delete(pages.keys().next().value);
  return job;
}

// ---- Albums, artists, playlists -----------------------------------------------------------

const bare = (id, re) => { const m = re.exec(String(id)); if (!m) throw gone(); return m[1]; };
async function album(id) {
  const raw = await browse(bare(id, /^al\.(MPREb_[\w-]{4,40})$/));
  const h = header(raw);
  if (!h.title) throw gone();
  const info = keep({ sk: SK, id, type: 'album', title: h.title, artist: h.artist, artistId: h.artistId, year: h.year, cover: h.cover, thumb: h.cover });
  const shelf = collect(raw, 'musicShelfRenderer')[0] || raw;
  return { info, items: listItems(shelf, { artist: h.artist, artistId: h.artistId, album: h.title, albumId: id, cover: h.cover, year: h.year }) };
}
async function artist(id) {
  const raw = await browse(bare(id, /^ar\.(UC[\w-]{10,40})$/));
  const h = header(raw);
  if (!h.title) throw gone();
  const big = h.cover ? h.cover.replace(/(%3D)w\d+-h\d+[^&]*$/, '$1w1920-h1080-p-l90-rj') : null;
  const info = keep({ sk: SK, id, type: 'artist', title: h.title, cover: h.cover, thumb: h.cover, hero: big });
  const shelves = collect(raw, 'musicCarouselShelfRenderer').map(s => {
    const head = runsOf(((s.header || {}).musicCarouselShelfBasicHeaderRenderer || {}).title)[0] || {};
    return { title: head.text || '', more: browseOf(head), items: twoRows(s).filter(x => x.type === 'album').map(a => ({ ...a, artist: a.artist || h.title })) };
  });
  const top = collect(raw, 'musicShelfRenderer')[0];
  const topMore = top && browseOf(runsOf(top.title)[0]);
  return { info, shelves, top: top ? listItems(top) : [], topList: topMore && /^VL/.test(topMore.browseId) ? `pl.${topMore.browseId.slice(2)}` : '' };
}
/** An album's songs; an artist's albums (then their singles). */
export async function children(id) {
  if (/^al\./.test(id)) { const a = await album(id); return { title: a.info.title, items: a.items }; }
  if (/^ar\./.test(id)) {
    const a = await artist(id);
    const albums = a.shelves.find(s => /^Albums$/i.test(s.title)), singles = a.shelves.find(s => /^Singles/i.test(s.title));
    // The page shows ten of each; "more" has them all.
    const all = async (s) => !s ? [] : s.more && s.items.length >= 10
      ? browse(s.more.browseId, { params: s.more.params }).then(r => twoRows(r).filter(x => x.type === 'album').map(x => ({ ...x, artist: x.artist || a.info.title }))).catch(() => s.items) : s.items;
    const [al, si] = await Promise.all([all(albums), all(singles)]);
    return { title: a.info.title, items: unique([...al, ...si]) };
  }
  throw gone();
}
/** An artist's top songs (Play and Shuffle on their page). */
export async function allTracks(id) {
  const a = await artist(id);
  if (a.topList) { const full = await playlistItems(a.topList).catch(() => null); if (full && full.items.length) return { items: full.items.slice(0, 200) }; }
  return { items: a.top };
}
const LIKED = { sk: SK, id: 'pl.LM', type: 'mplaylist', title: 'Liked music', cover: null, thumb: null };
// One of the person's own lists, read the way the TV app reads it: fifteen songs a page, so a
// long one takes a while (about a second per hundred songs) and is kept ten minutes.
const tvLists = new Map(); // `${who}:${playlist}` -> {at, job}
function tvList(pid) {
  const k = `${youtube.musicKey()}:${pid}`, hit = tvLists.get(k);
  if (hit && !who.fresh() && Date.now() - hit.at < 10 * 60e3) return hit.job;
  const job = (async () => {
    let page = await youtube.musicTv({ browseId: `VL${pid}` }).catch(() => null), items = [];
    const title = page ? textOf((collect(page, 'entityMetadataRenderer')[0] || {}).title) : '';
    for (let n = 0; page && n < 140 && items.length < 2000; n++) {
      const before = items.length;
      items = unique([...items, ...tiles(page).filter(x => x.type === 'track')]);
      const next = nextOf(page);
      if (!next || items.length === before) break;
      page = await youtube.musicTv({ continuation: next }).catch(() => null);
    }
    return { items, title };
  })();
  tvLists.set(k, { at: Date.now(), job });
  job.then(r => { if (!r.items.length) tvLists.delete(k); }, () => tvLists.delete(k));
  if (tvLists.size > 200) tvLists.delete(tvLists.keys().next().value);
  return job;
}
/** A playlist's songs (the person's own, Liked music, or anyone's public one). */
export async function playlistItems(id) {
  const pid = bare(id, /^pl\.([\w-]{2,80})$/);
  const mine = pid === 'LM' || youtube.signedIn();
  let raw = pid === 'LM' ? {} : await browse(`VL${pid}`, { mine }).catch(() => ({}));
  const h = header(raw);
  const shelf = () => collect(raw, 'musicPlaylistShelfRenderer')[0] || collect(raw, 'musicShelfRenderer')[0] || {};
  let items = listItems(shelf());
  for (let n = 0, next = nextOf(shelf()); next && n < 9 && items.length < 1000; n++) { // (a hundred songs a page)
    raw = await youtube.music('/browse', { continuation: next }).catch(() => null);
    if (!raw) break;
    const more = listItems(raw);
    if (!more.length) break;
    items.push(...more);
    next = nextOf(raw);
  }
  items = unique(items);
  // The person's own playlists and Liked music aren't shown to YouTube Music's own client with
  // our sign-in: they are read the way the TV app reads them.
  let mineTitle = '';
  if (!items.length && youtube.signedIn()) ({ items, title: mineTitle } = await tvList(pid));
  const title = pid === 'LM' ? LIKED.title : h.title || mineTitle || (known.get(id) || {}).title || 'Playlist';
  if (h.title || mineTitle || pid === 'LM') keep({ sk: SK, id, type: 'mplaylist', title, count: items.length, cover: h.cover || (items[0] || {}).cover || null, thumb: h.cover || (items[0] || {}).cover || null });
  return { title, total: items.length, items };
}
export async function item(id) {
  const hit = known.get(id);
  if (/^al\./.test(id)) return (await album(id)).info;
  if (/^ar\./.test(id)) return (await artist(id)).info;
  if (hit) return hit;
  if (/^pl\./.test(id)) { await playlistItems(id); return known.get(id) || { ...LIKED, id, title: 'Playlist' }; }
  // A song opened without being listed first (a restart, a link): what YouTube says about its video.
  const vid = videoOf(id);
  const v = await youtube.resolve(vid, AUDIO_H);
  return keep({ sk: SK, id, type: 'track', title: v.title, artist: String(v.channel || '').replace(/ - Topic$/, ''), album: '', cover: `/api/src/${SK}/img?v=${vid}`, thumb: `/api/src/${SK}/img?v=${vid}`, duration: v.duration });
}

// ---- The person's library -----------------------------------------------------------------

const mine = (browseId) => browse(browseId, { mine: true }).catch(() => ({}));
// (the TV app's way in; kept ten minutes per person like the other pages)
function mineTv(browseId) {
  const k = `${youtube.musicKey()}:tv:${browseId}`, hit = pages.get(k);
  if (hit && !who.fresh() && Date.now() - hit.at < 10 * 60e3) return hit.job;
  const job = youtube.musicTv({ browseId }).catch(() => ({}));
  pages.set(k, { at: Date.now(), job });
  return job;
}
// The person's own playlists, and whether YouTube Music let us see their library at all. A
// library it shows always has Liked Music in it; none at all means it didn't take the sign-in.
// Nothing is filled in from YouTube itself: a page named YouTube Music shows only what YouTube Music gave.
async function myPlaylists() {
  if (!youtube.signedIn()) return { items: [], refused: false };
  const all = tiles(await mineTv('FEmusic_liked_playlists')).filter(x => x.type === 'mplaylist');
  const liked = all.find(x => x.id === 'pl.LM');
  return { items: all.filter(x => !/^pl\.(LM|SE)$/.test(x.id)), liked: liked ? { ...liked, title: LIKED.title } : null, refused: !all.length };
}
const myAlbums = async () => youtube.signedIn() ? tiles(await mineTv('FEmusic_liked_albums')).filter(x => x.type === 'album') : [];
const myArtists = async () => youtube.signedIn() ? unique([...listItems(await mine('FEmusic_library_corpus_track_artists')), ...listItems(await mine('FEmusic_library_corpus_artists'))].filter(x => x.type === 'artist')) : [];

// The rows of one of YouTube Music's pages: covers (albums, playlists, artists) or songs.
const shelfTitle = (s) => textOf(((s.header || {}).musicCarouselShelfBasicHeaderRenderer || {}).title);
const shelves = (raw) => collect(raw, 'musicCarouselShelfRenderer').map(s => ({ title: shelfTitle(s), items: unique([...twoRows(s), ...listItems(s)]).slice(0, 24) }))
  .filter(r => r.title && r.items.length >= 3 && !/podcast|episode|video/i.test(r.title));
// The person's own rows, read the way the TV app reads them: what they played lately, and the
// shelves of music YouTube picks for them. Each shelf is a title over a line of tiles.
export function tvShelfTitle(s) {
  const h = collect(s, 'shelfHeaderRenderer')[0] || collect(s, 'headerRenderer')[0] || {};
  return textOf(h.title) || textOf(((h.avatarLockup || {}).avatarLockupRenderer || {}).title) || (/"(?:simpleText|text)":"([^"]{2,60})"/.exec(JSON.stringify(h)) || [])[1] || '';
}
export const tvShelves = (raw) => collect(raw, 'shelfRenderer').map(s => ({ title: tvShelfTitle(s), items: unique(tiles(s)).slice(0, 24) })).filter(r => r.title && r.items.length >= 3);
async function myRows() {
  if (!youtube.signedIn()) return [];
  const [played, picks] = await Promise.all([mineTv('FEmusic_last_played'), mineTv('FEtopics_music')]);
  const again = unique(tiles(played)).filter(x => x.type !== 'track' && x.id !== 'pl.SE').slice(0, 24);
  return [...(again.length >= 3 ? [{ title: 'Listen again', items: again }] : []), ...tvShelves(picks).slice(0, 4)];
}
const RENAMED = { 'New albums & singles': 'New releases', Trending: 'Trending songs' };

/** The front page: YouTube Music's own rows (its picks for this person when it knows them), what's new and what's popular, then their artists and playlists. */
export async function musicHome() {
  const page = (id, own) => browse(id, { mine: own }).then(shelves).catch(() => []);
  const [home, explore, charts, albums, artists, playlists, own] = await Promise.all([
    page('FEmusic_home', true), page('FEmusic_explore'), page('FEmusic_charts'), myAlbums().catch(() => []), myArtists().catch(() => []), myPlaylists().catch(() => ({ items: [], refused: false })), myRows().catch(() => []),
  ]);
  const seen = new Set();
  const rows = [...own, ...(albums.length ? [{ title: 'Your albums', items: albums.slice(0, 24) }] : []), ...home, ...explore, ...charts.filter(r => /^Top (albums|artists)$/.test(r.title))]
    .map(r => ({ ...r, title: RENAMED[r.title] || r.title })).filter(r => !seen.has(r.title) && seen.add(r.title)).slice(0, 12);
  return { rows, artists: artists.slice(0, 30), playlists: youtube.signedIn() && !playlists.refused ? [playlists.liked || LIKED, ...playlists.items] : [], signedOut: !youtube.signedIn(), refused: playlists.refused };
}
export async function musicList(what, start = 0) {
  const all = start ? [] : what === 'artists' ? await myArtists() : await myAlbums(); // (one page: a library isn't long)
  return { total: all.length, start, items: all };
}

// ---- Thumbs up and down --------------------------------------------------------------------

// What a person set here is remembered (YouTube takes a while to show it in Liked music);
// for the rest, a song is liked when it's in their Liked music.
const rated = new Map(); // `${who}:${video}` -> 'like' | 'dislike' | 'none'
const likedSets = new Map(); // who -> {at, ids}
async function likedIds() {
  const k = youtube.musicKey(), hit = likedSets.get(k);
  if (hit && !who.fresh() && Date.now() - hit.at < 10 * 60e3) return hit.ids;
  const ids = new Set((await playlistItems('pl.LM')).items.map(t => t.id));
  likedSets.set(k, { at: Date.now(), ids });
  return ids;
}
export async function rating(id) {
  videoOf(id);
  if (!youtube.signedIn()) return { rating: 'none', signedOut: true };
  const mine = rated.get(`${youtube.musicKey()}:${id}`);
  return { rating: mine || ((await likedIds().catch(() => new Set())).has(id) ? 'like' : 'none') };
}
export async function rate(id, value) {
  await youtube.rate(videoOf(id), value);
  if (rated.size > 5000) rated.clear();
  rated.set(`${youtube.musicKey()}:${id}`, value);
  tvLists.delete(`${youtube.musicKey()}:LM`); // (Liked music is read again next time)
  return { rating: value };
}

// ---- Search -------------------------------------------------------------------------------

const SONGS_ONLY = 'EgWKAQIIAWoKEAkQBRAKEAMQBA%3D%3D';
export async function search(q) {
  const query = String(q).slice(0, 200);
  const [songs, mixed] = await Promise.all([
    youtube.music('/search', { query, params: SONGS_ONLY }).then(r => listItems(r).filter(x => x.type === 'track')).catch(() => []),
    // (the top result is drawn as a card of its own: an artist or album goes first of its kind)
    youtube.music('/search', { query }).then(r => [...collect(r, 'musicCardShelfRenderer').map(c => fromTwoRow({ title: c.title, subtitle: c.subtitle, thumbnailRenderer: c.thumbnail })).filter(Boolean), ...listItems(r)].filter(x => x.type !== 'track')).catch(() => []),
  ]);
  const of = (type, n) => mixed.filter(x => x.type === type).slice(0, n);
  return { items: unique([...songs.slice(0, 10), ...of('artist', 6), ...of('album', 8), ...of('mplaylist', 6)]) };
}

// ---- Covers and sound ---------------------------------------------------------------------

/** Covers come from Google's picture servers only, at the size the page asks for. YouTube Music's
 *  own pictures (Liked Music's cover) are on www.gstatic.com, under /youtube/media/ytm/ only. */
const ytmStatic = (u) => u.hostname === 'www.gstatic.com' && u.pathname.startsWith('/youtube/media/ytm/');
export function image(q, w) {
  const px = Math.max(96, Math.min(1920, Number(w) || 544));
  if (q.v !== undefined) {
    if (!/^[\w-]{11}$/.test(String(q.v))) throw fail('Bad image', 400);
    return videoFrame(String(q.v), px);
  }
  let u; try { u = new URL(String(q.u || '')); } catch { throw fail('Bad image', 400); }
  if (u.protocol !== 'https:' || !(/(^|\.)(googleusercontent\.com|ggpht\.com|ytimg\.com)$/.test(u.hostname) || ytmStatic(u))) throw fail('Bad image', 400);
  // A video's frame is listed small (a song that is a video, not a record): the sharp one is asked for by the video's id.
  const frame = /(^|\.)ytimg\.com$/.test(u.hostname) && /^\/vi(?:_webp)?\/([\w-]{11})\//.exec(u.pathname);
  if (frame && px > 200) return videoFrame(frame[1], px, u.href);
  const sizedUrl = /=w\d+-h\d+/.test(u.href) && px <= 1200 ? u.href.replace(/=w\d+-h\d+.*$/, `=w${px}-h${px}-l90-rj`) : u.href;
  return fetch(sizedUrl, { signal: AbortSignal.timeout(10000) });
}
// The sharpest frame YouTube has for a video that is big enough (not every video has the larger ones).
async function videoFrame(id, px, last) {
  const names = px > 400 ? ['hq720', 'sddefault', 'hqdefault', 'mqdefault'] : px > 200 ? ['hqdefault', 'mqdefault'] : ['mqdefault'];
  for (const n of names) {
    const r = await fetch(`https://i.ytimg.com/vi/${id}/${n}.jpg`, { signal: AbortSignal.timeout(10000) }).catch(() => null);
    if (r && r.ok) return r;
  }
  return fetch(last || `https://i.ytimg.com/vi/${id}/mqdefault.jpg`, { signal: AbortSignal.timeout(10000) });
}

const AUDIO_H = 144; // (the smallest picture: only the sound is used)
const videoOf = (id) => bare(id, /^tr\.([\w-]{11})$/);
/** What the stream route needs to play a song: its sound, straight from YouTube. */
export async function playable(id) {
  const v = await youtube.resolve(videoOf(id), AUDIO_H);
  const a = v.audio || v.video;
  return { title: v.title, audioOnly: true, duration: v.duration, url: a.url, headers: a.headers, hls: !!a.hls };
}
/** A song's links were refused (the stream route): its kept lookup goes, so it is looked up again. */
export const stale = (id) => youtube.drop(videoOf(id));
/** Look up the songs about to play, so the next one starts at once. */
export const warm = (ids) => youtube.warm(ids.filter(id => /^tr\.[\w-]{11}$/.test(id)).map(id => id.slice(3)), AUDIO_H);
