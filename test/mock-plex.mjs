// A tiny stand-in for a Plex Media Server, for testing the Plex path without
// a real library. Serves two generated files (H.264 1080p and HEVC + AC3)
// with Range support, plus the handful of API endpoints TesFlix calls.
//
// Usage:
//   node test/mock-plex.mjs [port]        (default 32499, token "mock-token")
// Then run the server with PLEX_URL=http://127.0.0.1:32499 and a config file
// containing {"plex":{"token":"mock-token","user":"mock"}}.
import express from 'express';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const port = Number(process.argv[2] || 32499);
const TOKEN = 'mock-token';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-plex-'));
const ff = (args) => { const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args]); if (r.status) throw new Error(r.stderr.toString()); };

const files = {
  101: { file: path.join(dir, 'movie.mp4'), title: 'Mock Movie (H.264)', codec: 'h264', height: 1080, bitrate: 4000, dur: 120 },
  102: { file: path.join(dir, 'episode.mkv'), title: 'Mock Episode (HEVC)', codec: 'hevc', height: 720, bitrate: 2000, dur: 60 },
  // Music: three short tracks on one album.
  302: { file: path.join(dir, 't1.m4a'), title: 'First Song', audio: true, index: 1, dur: 20, hz: 440 },
  303: { file: path.join(dir, 't2.m4a'), title: 'Second Song', audio: true, index: 2, dur: 20, hz: 550 },
  304: { file: path.join(dir, 't3.flac'), title: 'Third Song', audio: true, index: 3, dur: 20, hz: 660 },
};
console.log('generating test media…');
ff(['-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=24', '-f', 'lavfi', '-i', 'sine=frequency=500:sample_rate=48000',
  '-t', '120', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '96', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ac', '2', files[101].file]);
ff(['-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=24', '-f', 'lavfi', '-i', 'sine=frequency=700:sample_rate=48000',
  '-t', '60', '-c:v', 'libx265', '-preset', 'ultrafast', '-x265-params', 'log-level=error', '-c:a', 'ac3', '-ac', '6', files[102].file]);

for (const id of [302, 303, 304]) ff(['-f', 'lavfi', '-i', `sine=frequency=${files[id].hz}:sample_rate=44100`, '-t', String(files[id].dur), ...(files[id].file.endsWith('.flac') ? [] : ['-c:a', 'aac']), files[id].file]);
// A live channel's pieces, for the stand-in of Plex's free channels below (2 s each).
ff(['-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=400:sample_rate=48000', '-t', '20', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '50', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ac', '2',
  '-f', 'hls', '-hls_time', '2', '-hls_list_size', '0', '-hls_playlist_type', 'vod', '-hls_segment_filename', path.join(dir, 'live%d.ts'), path.join(dir, 'live.m3u8')]);

const app = express();
const seen = { tokenless: 0, ranges: 0, timeline: [] };

// A stand-in for plex.tv sign-in too (run the server with PLEX_TV_URL=http://127.0.0.1:32499/tv).
// PINs approve themselves after 3 s as user "mockowner"; ?user=stranger on the pin POST signs in someone else.
// POST /_nextUser?u=friend1 makes the next PIN sign in as someone else (friend1 has
// the owner's server shared; stranger doesn't).
const pins = new Map();
let nextUser = null;
// A playlist of channels, for the friends test's Live TV checks (it has no other provider to hand), and an
// address that sends whoever asks on to this machine's port 9, which stands for the owner's home network there.
app.get('/iptv/list.m3u', (req, res) => res.type('audio/x-mpegurl').send('#EXTM3U\n#EXTINF:-1 tvg-id="one.mock" group-title="News",Friend News\nhttp://tv.invalid/live/1.ts\n#EXTINF:-1 group-title="Sports",Friend Sports\nhttp://tv.invalid/live/2.ts\n'));
// A Stremio add-on, with one that sends the server on to the home network.
app.get('/addon/s3cret/manifest.json', (req, res) => res.json({ id: 'mock.addon', name: 'Mock add-on', version: '1.0.0', description: '', resources: ['stream', 'catalog', 'meta'], types: ['movie'], catalogs: [{ type: 'movie', id: 'all', name: 'All' }] }));
app.get('/addon/s3cret/catalog/movie/all.json', (req, res) => res.json({ metas: [{ id: 'mk1', type: 'movie', name: 'Mock film', poster: `http://${req.get('host')}/addon/s3cret/p.png` }] }));
app.get('/addon/s3cret/stream/movie/:id', (req, res) => res.json({ streams: [{ name: 'Mock 1080p', url: 'http://10.0.0.5/film.mkv' }] }));
app.get('/addon/away/manifest.json', (req, res) => res.redirect(302, 'http://127.0.0.1:9/manifest.json'));
app.get('/iptv/away', (req, res) => res.redirect(302, 'http://127.0.0.1:9/router'));
app.post('/_nextUser',(req, res) => { nextUser = String(req.query.u || '') || null; res.json({ ok: true }); });
app.post('/tv/api/v2/pins', (req, res) => {
  const id = pins.size + 1000;
  pins.set(id, { at: Date.now(), user: nextUser || (req.query.user === 'stranger' ? 'stranger' : 'mockowner') });
  nextUser = null;
  res.json({ id, code: `MOCK${id}`, expiresIn: 900 });
});
app.get('/tv/api/v2/pins/:id', (req, res) => {
  const p = pins.get(Number(req.params.id));
  if (!p) return res.status(404).end();
  res.json({ id: Number(req.params.id), authToken: Date.now() - p.at > 3000 ? `tok-${p.user}` : null });
});
// Friends, servers and Plex Home, as plex.tv answers them.
const tv = (req) => String(req.get('X-Plex-Token') || '');
const homeServer = (accessToken) => ({ name: 'Mock Home Server', clientIdentifier: 'mock', provides: 'server', owned: false, accessToken, connections: [{ uri: `http://127.0.0.1:${port}`, local: true }] });
// MOCK_SHARED=1: a Plex friend (Sam) shares their server with the owner, as plex.tv lists it (its address on the internet).
const samServer = { name: 'Sam’s Plex', clientIdentifier: 'sharedsam01xyz', provides: 'server', owned: false, sourceTitle: 'Sam', accessToken: 'sam-share', connections: [{ uri: `http://127.0.0.1:${port}`, local: false }] };
// …and Kim's, which plex.tv lists without an access token: the owner's own token must never be sent to it instead.
const kimServer = { name: 'Kim’s Plex', clientIdentifier: 'sharedkim02xyz', provides: 'server', owned: false, sourceTitle: 'Kim', connections: [{ uri: `http://127.0.0.1:${port}`, local: false }] };
// POST /_expire?t=tok-…&on=1: plex.tv refuses that sign-in from then on (401), as it does one the person ended; on=0 takes it back.
const expired = new Set();
app.post('/_expire', (req, res) => { const t = String(req.query.t || ''); if (req.query.on === '0') expired.delete(t); else expired.add(t); res.json({ ok: true }); });
app.get('/tv/api/v2/resources', (req, res) => {
  const t = tv(req);
  if (expired.has(t)) return res.status(401).end();
  if (t === 'tok-friend5') return res.json([homeServer('friend-access')]);
  if (t === 'mock-token') return res.json([{ ...homeServer('mock-token'), owned: true }, ...(process.env.MOCK_SHARED ? [samServer, kimServer] : [])]);
  if (t === 'tok-friend1') return res.json([homeServer('friend-access'), { name: 'Jamie’s Server', clientIdentifier: 'friendown01xyz', provides: 'server', owned: true, accessToken: 'friend-own', connections: [{ uri: `http://127.0.0.1:${port}`, local: false }] }]);
  if (t === 'tok-friend1-kid') return res.json([homeServer('friend-kid-access')]);
  if (t === 'tok-kid1') return res.json([{ ...homeServer('kid-access'), owned: true }]);
  if (t === 'tok-unshared') return res.json([]);
  res.json([]);
});
app.get('/tv/api/v2/friends', (req, res) => {
  if (tv(req) !== 'mock-token') return res.status(401).end();
  res.json([
    { id: 2, uuid: 'uuid-friend1', username: 'friend1', title: 'Jamie', thumb: 'https://plex.tv/users/friend1/avatar', home: false },
    { id: 5, uuid: 'uuid-friend2', username: 'friend2', title: 'Dana', thumb: '', home: false },
  ]);
});
// plex.tv's older XML users list: friends with their servers, and Plex Home.
app.get('/tv/api/users/', (req, res) => {
  if (tv(req) !== 'mock-token') return res.status(401).end();
  res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?>
<MediaContainer friendlyName="myPlex" identifier="com.plexapp.plugins.myplex" size="4">
<User id="2" title="Jamie" username="friend1" email="j@example.com" thumb="https://plex.tv/users/friend1/avatar" home="0" restricted="0">
  <Server id="1" serverId="1" machineIdentifier="mock" name="Mock" numLibraries="4" allLibraries="0" owned="1" pending="0"/>
</User>
<User id="5" title="Dana" username="friend2" email="" thumb="" home="0" restricted="0">
  <Server id="1" serverId="1" machineIdentifier="mock" name="Mock" numLibraries="6" allLibraries="1" owned="1" pending="0"/>
</User>
<User id="7" title="Someone &amp; Co" username="elsewhere" thumb="" home="0"><Server machineIdentifier="other" numLibraries="1"/></User>
<User id="9" title="Kids" username="" thumb="" home="1" restricted="1"/>
<User id="11" title="Robin" username="robin1" thumb="https://plex.tv/users/0123abcd4567ef89/avatar?c=1" home="1" restricted="0"/>
</MediaContainer>`);
});
const homes = {
  'mock-token': [{ uuid: 'uuid-mockowner', title: 'Owner', admin: true, protected: true, thumb: '' }, { uuid: 'kid1', title: 'Kids', admin: false, protected: false, hasPassword: true, thumb: '' }],
  'tok-friend1': [{ uuid: 'uuid-friend1', title: 'Jamie', admin: true, protected: false, thumb: '' }, { uuid: 'friend1-kid', title: 'Jamie’s kid', admin: false, protected: true, thumb: '' }],
};
app.get('/tv/api/v2/home/users', (req, res) => {
  const list = homes[tv(req)];
  if (!list) return res.status(401).end();
  res.json({ id: 1, name: 'Home', users: list });
});
app.post('/tv/api/v2/home/users/:uuid/switch', (req, res) => {
  const list = homes[tv(req)] || [];
  const u = list.find(x => x.uuid === req.params.uuid);
  if (!u) return res.status(404).end();
  if (u.protected && req.query.pin !== '1234') return res.status(403).json({ errors: [{ message: 'Invalid PIN' }] });
  seen.switches = (seen.switches || 0) + 1;
  res.json({ uuid: u.uuid, title: u.title, authToken: u.uuid === 'kid1' ? 'tok-kid1' : u.uuid === 'friend1-kid' ? 'tok-friend1-kid' : tv(req) });
});
// Plex Discover: one public hub and one personal one (the sign-in wall must skip it).
app.get('/discover/hubs/sections/home', (req, res) => {
  if (tv(req) !== 'mock-token') return res.status(401).end();
  const items = (tag, n) => Array.from({ length: n }, (_, i) => ({ type: i % 2 ? 'show' : 'movie', title: `${tag} ${i}`, thumb: `/img/${tag}-${i}` }));
  res.json({ MediaContainer: { Hub: [
    { hubIdentifier: 'home.trending.movies', title: 'Trending Movies', key: '/hubs/sections/home/trending', Metadata: items('trend', 12) },
    { hubIdentifier: 'home.watchlist', title: 'Your Watchlist', Metadata: items('watchlist', 6) },
  ] } });
});
// Plex's free channels (lib/plexlive.js; the server runs with PLEX_EPG_URL=<this>/epg), roughly as its channel service
// answers: the categories (no token needed), a lineup of five for the owner's token or Jamie's (one with DRM and one hidden,
// both left out by TesFlix; one in no category), the Featured lineup, a guide around now (one channel and one day an ask),
// and each channel's list: two picture sizes on this host carrying the token as Plex's do, whose pieces are served from
// another path with no file ending, as Plex's advertisement pieces are. Every ask is kept (`/_seen` → epg) with its token
// and who made it (ffmpeg's own name, or TesFlix's relay).
seen.epg = [];
const EPG_TOKENS = ['mock-token', 'tok-friend1'];
const epgToken = (req) => String(req.get('X-Plex-Token') || req.query['X-Plex-Token'] || '');
const epgCh = (n, title, genres, extra = {}) => ({ id: `mock${n}-66635fc0ca7b22f4c3a2d7${n}`, gridKey: `66635fc0ca7b22f4c3a2d7${n}`, slug: title.toLowerCase().replace(/\W+/g, '-'), title, vcn: '000', hidden: false, isHd: false, language: 'en',
  thumb: `http://127.0.0.1:${port}/epg-pic/${n}.svg`, genreRatingKeys: genres, Media: [{ drm: false, container: 'mpegts', protocol: 'hls', videoCodec: 'h264', Part: [{ id: `p${n}`, key: `/library/parts/p${n}.m3u8` }] }], ...extra });
const EPG_CHANNELS = [
  epgCh('01', 'Mock News', ['genre_news']),
  epgCh('02', 'Mock Movies', ['genre_movies', 'genre_classics']),
  epgCh('03', 'Locked Channel', ['genre_news'], { Media: [{ drm: true, protocol: 'hls', Part: [{ key: '/library/parts/p03.m3u8' }] }] }),
  epgCh('04', 'Hidden Channel', ['genre_news'], { hidden: true }),
  epgCh('05', 'Odd Channel', []),
];
// MOCK_EPG_MANY=1 (for looking at the Live TV page, not for the tests, whose counts are of the five above): 64 more channels
// across five categories, half with white logos made for a dark page and half with dark or coloured ones, and a guide for any
// day, the same schedule however it is asked (episodes with their season and number, films with their year, some first airings;
// the NFL channels' seasons are years, as Plex's are). MOCK_EPG_MANY=<a number over 1>: that many more (700, as Plex's lineup).
const MANY = !!process.env.MOCK_EPG_MANY, MANY_N = Number(process.env.MOCK_EPG_MANY) > 1 ? Number(process.env.MOCK_EPG_MANY) : 64;
const SHOWS = ['Murder, She Wrote', 'The Price Is Right', 'Forensic Files', 'Baywatch', 'Hell’s Kitchen', 'Unsolved Mysteries', 'Top Gear', 'Antiques Roadshow', 'MythBusters', 'Bob Ross: The Joy of Painting'];
const FILMS = [['The Great Escape', 1963], ['Rocky', 1976], ['Heat', 1995], ['Galaxy Quest', 1999], ['Arrival', 2016], ['Jaws', 1975]];
const NAMES = ['NFL Channel', 'At the Movies', 'News Now', 'Crime 360', 'Kitchen TV', 'Retro Rerun', 'Game Show Central', 'Westerns', 'Kids Club', 'Nature Hour', 'Laugh Track', 'Sci-Fi Vault', 'Classic TV', 'Travel Plus', 'Weather Live', 'Docs Daily'];
const CATS = ['genre_news', 'genre_movies', 'genre_classics', 'genre_comedy', 'genre_kids'];
if (MANY) for (let k = 0; k < MANY_N; k++) {
  const n = String(10 + k), look = k % 2 || k % NAMES.length === 0 ? 'w' : k % 4 ? 'd' : 'c'; // (the NFL channels' white, as Plex's)
  EPG_CHANNELS.push(epgCh(n, `${NAMES[k % NAMES.length]}${k >= NAMES.length ? ` ${Math.floor(k / NAMES.length) + 1}` : ''}`, [CATS[k % 5], ...(k % 7 ? [] : [CATS[(k + 2) % 5]])], { vcn: String(1000 + k), gridKey: `many-${n}`, thumb: `http://127.0.0.1:${port}/epg-pic/${look}-${n}.svg` }));
}
// A channel's schedule from a month before the stand-in started: programmes of set lengths, one after the other, the same on every ask.
const LENS = [30, 60, 30, 90, 60, 120, 30, 45, 15, 60], SINCE = (Math.floor(Date.now() / 864e5) - 30) * 86400;
function schedule(n, from, to) {
  const out = [];
  let t = SINCE - (n % 4) * 900, k = n;
  const nfl = (n - 10) % NAMES.length === 0;
  while (t < to) {
    const len = LENS[k % LENS.length] * 60, kind = k % 5;
    if (t + len > from) {
      const p = nfl && kind !== 4 ? { type: 'episode', title: `Week ${k % 18 + 1}`, grandparentTitle: 'NFL Game Replay', parentIndex: 2025, index: 100 + k % 60 }
        : kind === 3 ? { type: 'movie', title: FILMS[k % FILMS.length][0], year: FILMS[k % FILMS.length][1] }
        : kind === 4 ? { type: 'show', title: `${NAMES[n % NAMES.length]} Live` }
        : { type: 'episode', title: `Episode ${k % 22 + 1}`, grandparentTitle: SHOWS[(k + n) % SHOWS.length], parentIndex: k % 9 + 1, index: k % 22 + 1 };
      out.push({ ...p, Media: [{ beginsAt: t, endsAt: t + len, ...(kind !== 3 && k % 7 === 0 ? { premiere: true } : {}) }] });
    }
    t += len; k++;
  }
  return out;
}
app.use(['/epg', '/epg-ads', '/epg-pic'], (req, res, next) => {
  seen.epg.push({ path: req.baseUrl + req.path, token: epgToken(req), ua: String(req.get('user-agent') || '') });
  if (req.baseUrl === '/epg' && req.path !== '/' && !EPG_TOKENS.includes(epgToken(req))) return res.status(401).json({ Error: { code: 1001, message: 'You must provide a token!' } });
  next();
});
app.get('/epg', (req, res) => res.json({ MediaProvider: { Feature: [{ type: 'search' }, { type: 'grid', key: '/grid',
  PromotedGridChannelFilter: [{ identifier: 'featured', key: '/lineups/plex/channels/featured', title: 'Featured' }],
  GridChannelFilter: [{ genreRatingKey: 'genre_movies', identifier: 'movies', key: '/lineups/plex/channels?genre=movies', title: 'Movies' }, { genreRatingKey: 'genre_news', identifier: 'news', key: '/lineups/plex/channels?genre=news', title: 'News' }, { genreRatingKey: 'genre_classics', identifier: 'classics', key: '/lineups/plex/channels?genre=classics', title: 'Classics' },
    ...(MANY ? [{ genreRatingKey: 'genre_comedy', title: 'Comedy' }, { genreRatingKey: 'genre_kids', title: 'Kids' }] : [])] }] } }));
app.get('/epg/lineups/plex/channels', (req, res) => res.json({ MediaContainer: { size: EPG_CHANNELS.length, Channel: EPG_CHANNELS } }));
app.get('/epg/lineups/plex/channels/featured', (req, res) => res.json({ MediaContainer: { Channel: MANY ? EPG_CHANNELS.slice(5, 13) : [EPG_CHANNELS[1]] } }));
app.get('/epg/grid', (req, res) => {
  if (String(req.query.channelGridKey || '').includes(',')) return res.status(400).end(); // (one channel an ask, as Plex's)
  const many = MANY && /^many-(\d+)$/.exec(String(req.query.channelGridKey || ''));
  if (many) { // (one UTC day of the channel's schedule, a moment later, as Plex's take some tens of ms)
    const from = Date.parse(String(req.query.date)) / 1000;
    return setTimeout(() => res.json({ MediaContainer: { Metadata: Number.isNaN(from) ? [] : schedule(Number(many[1]), from, from + 86400).filter(p => p.Media[0].beginsAt >= from) } }), 30 + Math.random() * 120);
  }
  const now = Math.floor(Date.now() / 1000), today = new Date().toISOString().slice(0, 10);
  if (req.query.date !== today) return res.json({ MediaContainer: { Metadata: [] } });
  res.json({ MediaContainer: { Metadata: [
    { type: 'episode', title: 'Episode 4', grandparentTitle: 'Mock Morning', parentIndex: 1, index: 4, Media: [{ beginsAt: now - 1800, endsAt: now + 1800 }] },
    { type: 'movie', title: 'Mock Film', year: 1999, Media: [{ beginsAt: now + 1800, endsAt: now + 7200 }] },
  ] } });
});
app.get('/epg/library/parts/:file', (req, res) => {
  const t = encodeURIComponent(epgToken(req)), p = req.params.file.replace(/\.m3u8$/, '');
  res.type('application/vnd.apple.mpegurl').send(`#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=640x360,CODECS="avc1.64001e,mp4a.40.2"\n${p}/360.m3u8?X-Plex-Token=${t}\n#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2"\n${p}/1080.m3u8?X-Plex-Token=${t}\n`);
});
app.get('/epg/library/parts/:part/:size.m3u8', (req, res) => {
  const list = fs.readFileSync(path.join(dir, 'live.m3u8'), 'utf8').replace(/^live(\d+)\.ts$/gm, `http://127.0.0.1:${port}/epg-ads/seg/$1`);
  res.type('application/vnd.apple.mpegurl').send(list);
});
app.get('/epg-ads/seg/:n', (req, res) => res.type('video/mp2t').sendFile(path.join(dir, `live${Number(req.params.n)}.ts`)));
// Logos: an orange square; with MOCK_EPG_MANY, w-… white lettering on nothing (made for a dark page), d-… dark, c-… coloured.
const logoSvg = (look, label, fill) => `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="120" viewBox="0 0 240 120">${look === 'c' ? '<rect x="20" y="20" width="200" height="80" rx="16" fill="#0a84ff"/>' : ''}<text x="120" y="74" font-family="Arial, sans-serif" font-size="40" font-weight="700" text-anchor="middle" fill="${fill}">${label}</text></svg>`;
app.get('/epg-pic/:name', (req, res) => {
  const m = /^([wdc])-(\d+)\.svg$/.exec(req.params.name);
  if (!m) return res.type('svg').send(`<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><rect width="120" height="120" fill="#e5a00d"/></svg>`);
  const label = NAMES[(Number(m[2]) - 10) % NAMES.length].split(/\s+/).map(w => w[0]).join('').slice(0, 4).toUpperCase();
  res.type('svg').send(logoSvg(m[1], label, m[1] === 'w' ? '#fff' : m[1] === 'd' ? '#1c1c3a' : '#fff'));
});
// A provider's list for looking at the Live TV page: Local, with a guide (/iptv/guide.xml) and dark logos on nothing as
// providers' often are; News, a channel beside Plex's; and Streams, links with no guide and no logo.
app.get('/iptv/many.m3u', (req, res) => {
  const local = Array.from({ length: 10 }, (_, k) => `#EXTINF:-1 tvg-id="loc${k}.mock" tvg-chno="${k + 2}" tvg-logo="http://127.0.0.1:${port}/iptv-pic/${k}.svg" group-title="Local",Local ${k + 2}\nhttp://tv.invalid/live/l${k}.ts`);
  const streams = Array.from({ length: 6 }, (_, k) => `#EXTINF:-1 group-title="Streams",Camera ${k + 1}\nhttp://tv.invalid/live/s${k}.ts`);
  res.type('audio/x-mpegurl').send(`#EXTM3U\n${local.join('\n')}\n#EXTINF:-1 tvg-id="loc0.mock" group-title="News",Provider News\nhttp://tv.invalid/live/n.ts\n${streams.join('\n')}\n`);
});
app.get('/iptv-pic/:n', (req, res) => res.type('svg').send(logoSvg('d', `L${Number.parseInt(req.params.n, 10) + 2}`, '#1c1c3a')));
app.get('/iptv/guide.xml', (req, res) => {
  const t = (ms) => new Date(ms).toISOString().replace(/[-:T]/g, '').slice(0, 14) + ' +0000';
  let x = '<?xml version="1.0"?><tv>';
  const now = Date.now();
  for (let k = 0; k < 10; k++) {
    for (let s = Math.floor(now / 1800e3) * 1800e3 - 3600e3 - k * 600e3, j = 0; s < now + 13 * 3600e3; j++) {
      const len = [30, 60, 60, 30, 90][(j + k) % 5] * 60e3;
      const ep = (j + k) % 3 !== 2;
      x += `<programme start="${t(s)}" stop="${t(s + len)}" channel="loc${k}.mock"><title>${ep ? SHOWS[(j + k) % SHOWS.length].replace(/&/g, '&amp;') : `Local News at ${new Date(s).getUTCHours()}`}</title>${ep ? `<episode-num system="xmltv_ns">${(j % 6)}.${(j * 3) % 20}.0/1</episode-num>` : ''}${ep && j % 4 === 0 ? '<new />' : ''}</programme>`;
      s += len;
    }
  }
  res.type('application/xml').send(`${x}</tv>`);
});
app.get('/discover/img/:name', (req, res) => {
  if (tv(req) !== 'mock-token') return res.status(401).end();
  res.type('svg').send(`<svg xmlns="http://www.w3.org/2000/svg" width="200" height="300"><rect width="200" height="300" fill="#345"/><text x="10" y="150" fill="#fff">${req.params.name.replace(/[<&]/g, '')}</text></svg>`);
});
app.get('/tv/api/v2/user', (req, res) => {
  const u = String(req.get('X-Plex-Token') || '').replace(/^tok-/, '');
  if (!u) return res.status(401).end();
  res.json({ id: u === 'mockowner' ? 1 : 2, uuid: `uuid-${u}`, username: u, email: `${u}@example.test`, title: u });
});
app.use((req, res, next) => {
  const t = req.get('X-Plex-Token') || req.query['X-Plex-Token'];
  // The owner's token, and the access tokens plex.tv hands friends and profiles for this server.
  if (![TOKEN, 'friend-access', 'friend-own', 'kid-access', 'friend-kid-access', 'sam-share'].includes(t)) { seen.tokenless++; return res.status(401).end(); }
  (seen.tokens = seen.tokens || {})[t] = (seen.tokens[t] || 0) + 1;
  next();
});
const ARTIST = { ratingKey: '300', type: 'artist', title: 'Mock Artist', thumb: '/library/metadata/300/thumb/1', art: '/library/metadata/300/art/1' };
const ALBUM = { ratingKey: '301', type: 'album', title: 'Mock Album', year: 2026, parentTitle: 'Mock Artist', parentRatingKey: '300', thumb: '/library/metadata/301/thumb/1', parentArt: '/library/metadata/300/art/1', leafCount: 3 };
const musicMeta = { 300: ARTIST, 301: ALBUM };
const meta = (id) => {
  const f = files[id];
  if (f.audio) return {
    ratingKey: String(id), type: 'track', title: f.title, index: f.index, parentIndex: 1, duration: f.dur * 1000,
    parentTitle: 'Mock Album', parentRatingKey: '301', parentThumb: '/library/metadata/301/thumb/1', thumb: '/library/metadata/301/thumb/1',
    grandparentTitle: 'Mock Artist', grandparentRatingKey: '300', grandparentArt: '/library/metadata/300/art/1',
    Media: [{ audioCodec: f.file.endsWith('.flac') ? 'flac' : 'aac', duration: f.dur * 1000, Part: [{ key: `/library/parts/${id}/1/file`, duration: f.dur * 1000, Stream: [{ streamType: 2, index: 0, selected: true }] }] }],
  };
  return {
    ratingKey: String(id), type: id === 101 ? 'movie' : 'episode', title: f.title, year: 2026,
    grandparentTitle: id === 102 ? 'Mock Show' : undefined, grandparentRatingKey: id === 102 ? '200' : undefined, parentIndex: 1, index: 2,
    duration: f.dur * 1000, thumb: `/library/metadata/${id}/thumb/1`,
    art: id === 101 ? '/library/metadata/101/art/1' : undefined, grandparentArt: id === 102 ? '/library/metadata/200/art/1' : undefined,
    viewOffset: id === 101 ? 45000 : undefined,
    Media: [{ videoCodec: f.codec, height: f.height, bitrate: f.bitrate, duration: f.dur * 1000,
      Part: [{ key: `/library/parts/${id}/1/file`, duration: f.dur * 1000,
        // (The film: a text subtitle, the same as pictures (left out: it has a text twin), and a forced one only as pictures.)
        Stream: [{ streamType: 1, index: 0 }, { streamType: 2, index: 1, selected: true }, ...(id === 101 ? [{ streamType: 3, id: 701, index: 2, codec: 'srt', key: '/library/streams/701', languageCode: 'eng', title: 'English' },
          { streamType: 3, id: 702, index: 3, codec: 'pgs', languageCode: 'eng', title: 'English' }, { streamType: 3, id: 703, index: 4, codec: 'pgs', languageCode: 'eng', forced: true, title: 'Forced' }] : [])] }] }],
  };
};
app.get('/identity', (req, res) => res.json({ MediaContainer: { machineIdentifier: 'mock' } }));
app.get('/library/sections', (req, res) => res.json({ MediaContainer: { Directory: [{ key: '1', title: 'Movies', type: 'movie' }, { key: '7', title: 'Movies 4K', type: 'movie' }, { key: '8', title: 'Audiobooks', type: 'artist' }, { key: '3', title: 'Music', type: 'artist' }] } }));
// Music: library 3 (an artist, an album, three tracks, one playlist).
const tracks = () => [302, 303, 304].map(meta);
app.get(['/hubs/sections/3', '/hubs/sections/8'], (req, res) => res.json({ MediaContainer: { Hub: [{ hubIdentifier: 'music.recent.added', title: 'Recently Added', type: 'album', Metadata: [ALBUM] }] } }));
app.get(['/library/sections/3/all', '/library/sections/8/all'], (req, res) => {
  const list = req.query.type === '8' ? [ARTIST] : req.query.type === '10' ? tracks() : [ALBUM];
  res.json({ MediaContainer: { totalSize: list.length, Metadata: list } });
});
app.get('/library/metadata/300/children', (req, res) => res.json({ MediaContainer: { title2: 'Mock Artist', Metadata: [ALBUM] } }));
app.get('/library/metadata/301/children', (req, res) => res.json({ MediaContainer: { title2: 'Mock Album', Metadata: tracks() } }));
app.get('/library/metadata/300/allLeaves', (req, res) => res.json({ MediaContainer: { Metadata: tracks() } }));
app.get('/playlists', (req, res) => res.json({ MediaContainer: { Metadata: [{ ratingKey: '350', type: 'playlist', title: 'Mock Mix', leafCount: 3, composite: '/playlists/350/composite/1' }] } }));
// A smart playlist whose songs this server refuses to list; its own library query answers.
app.get('/playlists/351/items', (req, res) => res.status(500).type('html').send('<h1>500 Internal Server Error</h1>'));
app.get('/playlists/351', (req, res) => res.json({ MediaContainer: { Metadata: [{ ratingKey: '351', type: 'playlist', smart: true, title: 'Smart Mix', content: 'server://mock/com.plexapp.plugins.library/library/sections/3/all?type=10&smartMix=1' }] } }));
app.get('/playlists/350/items', (req, res) => res.json({ MediaContainer: { title: 'Mock Mix', Metadata: tracks() } }));
const offDeck = new Set(); // marked watched: off On Deck, as on a real server
app.get('/library/onDeck', (req, res) => res.json({ MediaContainer: { Metadata: [meta(102), meta(101)].filter(m => !offDeck.has(String(m.ratingKey))) } }));
app.get(['/hubs/sections/1', '/hubs/sections/7'], (req, res) => res.json({ MediaContainer: { Hub: [
  { hubIdentifier: 'movie.recentlyadded.1', title: 'Recently Added Movies', Metadata: [meta(101)] },
  { hubIdentifier: 'movie.inprogress.1', title: 'Continue Watching', Metadata: [meta(101)] }] } }));
// A bigger library for the library page: 150 titles A–Z (only 101 actually plays).
const many = Array.from({ length: 150 }, (_, i) => ({ ...meta(101), ratingKey: String(i === 0 ? 101 : 1000 + i), title: `${'ABCDEFGHIJKLMNOPQRSTUVWXYZ'[Math.floor(i / 6) % 26]} Movie ${i}`, viewOffset: undefined }));
app.get(['/library/sections/1/all', '/library/sections/7/all'], (req, res) => {
  const start = Number(req.get('X-Plex-Container-Start')) || 0, size = Number(req.get('X-Plex-Container-Size')) || 60;
  const list = req.query.genre ? many.slice(0, 12) : many;
  res.json({ MediaContainer: { title1: 'Movies', totalSize: list.length, Metadata: list.slice(start, start + size) } });
});
app.get('/search', (req, res) => {
  const q = String(req.query.query || '').toLowerCase();
  // (“nfl” also finds a title whose picture isn't there: its picture answers 404, as some of Stremio's do.)
  const gone = q.includes('nfl') ? [{ ...meta(101), ratingKey: '1404', title: 'NFL Films Presents', thumb: '/library/metadata/1404/thumb/missing' }] : [];
  res.json({ MediaContainer: { Metadata: [...gone, ...many.filter(m => m.title.toLowerCase().includes(q)).slice(0, 20)] } });
});
app.get(['/library/sections/1/firstCharacter', '/library/sections/7/firstCharacter'], (req, res) => {
  const counts = {};
  for (const m of many) counts[m.title[0]] = (counts[m.title[0]] || 0) + 1;
  res.json({ MediaContainer: { Directory: Object.entries(counts).map(([k, size]) => ({ key: k, title: k, size })) } });
});
app.get('/library/sections/1/genre', (req, res) => res.json({ MediaContainer: { Directory: [{ key: '/library/sections/1/all?genre=11', title: 'Action' }, { key: '12', title: 'Comedy' }] } }));
app.get('/library/sections/1/collections', (req, res) => res.json({ MediaContainer: { Metadata: [{ ratingKey: '900', type: 'collection', title: 'Mock Collection', thumb: '/library/metadata/900/thumb/1' }] } }));
app.get('/library/collections/900/children', (req, res) => res.json({ MediaContainer: { title1: 'Mock Collection', Metadata: [meta(101)] } }));
// A film with two versions (lib/plex.js chosenVersion): first a "4K HDR" HEVC one (the episode's file, said to be 4K HDR),
// then a 1080p H.264 one (the movie's file) whose sound track isn't the one marked chosen, so a pick of it is kept (a PUT).
const TWO = { ratingKey: '105', type: 'movie', title: 'Mock Film (two versions)', year: 2026, duration: 60000, thumb: '/library/metadata/105/thumb/1',
  Media: [
    { videoCodec: 'hevc', height: 2160, videoResolution: '4k', bitrate: 40000, duration: 60000, Part: [{ id: 1051, key: '/library/parts/102/1/file', duration: 60000,
      Stream: [{ streamType: 1, index: 0, bitDepth: 10, colorTrc: 'smpte2084' }, { streamType: 2, index: 1, id: 501, selected: true, languageCode: 'eng' }] }] },
    { videoCodec: 'h264', height: 1080, videoResolution: '1080', bitrate: 4000, duration: 60000, Part: [{ id: 1052, key: '/library/parts/101/1/file', duration: 60000,
      Stream: [{ streamType: 1, index: 0, bitDepth: 8 }, { streamType: 2, index: 1, id: 511, languageCode: 'fra' }, { streamType: 3, id: 601, codec: 'srt', key: '/library/streams/601', languageCode: 'eng' }] }] },
  ] };
app.get('/library/metadata/:id', (req, res) => {
  // Several ids at once, as Plex takes them ("101,102"): each that is here, in the order asked.
  if (req.params.id.includes(',')) return res.json({ MediaContainer: { Metadata: req.params.id.split(',').filter(id => files[id]).map(id => meta(Number(id))) } });
  if (req.params.id === '105') return res.json({ MediaContainer: { Metadata: [TWO] } });
  if (musicMeta[req.params.id]) return res.json({ MediaContainer: { Metadata: [musicMeta[req.params.id]] } });
  if (!files[req.params.id]) return res.status(404).end();
  const m = meta(Number(req.params.id));
  // The episode has Plex's intro and credits markers (asked for with includeMarkers=1).
  if (m.type === 'episode' && req.query.includeMarkers === '1') m.Marker = [
    { type: 'intro', startTimeOffset: 5000, endTimeOffset: 15000 }, { type: 'credits', startTimeOffset: 50000, endTimeOffset: 60000, final: true }];
  res.json({ MediaContainer: { Metadata: [m] } });
});
// The show's episodes in order: 102 (S1E2), then S1E3.
app.get('/library/metadata/200/allLeaves', (req, res) => res.json({ MediaContainer: { Metadata: [
  meta(102), { ratingKey: '103', type: 'episode', title: 'The Next One', grandparentTitle: 'Mock Show', grandparentRatingKey: '200', parentIndex: 1, index: 3, duration: 60000, thumb: '/library/metadata/103/thumb/1' }] } }));
app.get('/library/parts/:id/1/file', (req, res) => { if (req.headers.range) seen.ranges++; res.sendFile(files[req.params.id].file); });
// Images: a labelled picture at the asked size, colored by its path, so you can see which one
// the car asked for. Only the show (200) has a clear logo; the movie's is missing (404).
app.get(/^\/photo\/:\/transcode$/, (req, res) => {
  const url = String(req.query.url || ''), w = Number(req.query.width) || 300, h = Number(req.query.height) || 450;
  if (/\/missing$/.test(url)) return res.status(404).end(); // (a picture that isn't there)
  if (/clearLogo/.test(url)) {
    if (!/\/200\//.test(url)) return res.status(404).end();
    return res.type('svg').send(`<svg xmlns="http://www.w3.org/2000/svg" width="1300" height="240"><text x="0" y="190" font-family="Impact, sans-serif" font-size="200" fill="#FFD60A" stroke="#000" stroke-width="6">MOCK SHOW</text></svg>`);
  }
  let hue = 0; for (const c of url) hue = (hue * 31 + c.charCodeAt(0)) % 360;
  res.type('svg').send(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><defs><linearGradient id="g" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue},60%,30%)"/><stop offset="1" stop-color="hsl(${(hue + 60) % 360},70%,55%)"/></linearGradient></defs><rect width="${w}" height="${h}" fill="url(#g)"/><text x="${w - 40}" y="${h / 2}" text-anchor="end" font-family="sans-serif" font-size="${Math.round(h / 12)}" fill="rgba(255,255,255,.6)">${url.replace(/[<&]/g, '')} @ ${w}x${h}</text></svg>`);
});
app.get(/^\/:\/timeline$/, (req, res) => { seen.timeline.push(`${req.query.state}@${req.query.time}`); res.status(200).end(); });
// Watched status (TesFlix's long-press menu): Plex answers these with an empty 200.
seen.watched = [];
app.get(/^\/:\/scrobble$/, (req, res) => { seen.watched.push(`watched ${req.query.key} ${req.query.identifier}`); offDeck.add(String(req.query.key)); res.status(200).end(); });
app.get(/^\/:\/unscrobble$/, (req, res) => { seen.watched.push(`unwatched ${req.query.key} ${req.query.identifier}`); offDeck.delete(String(req.query.key)); res.status(200).end(); });
// Plex's universal transcoder, roughly: start.m3u8 starts converting the file
// from ?offset into H.264/AAC HLS and answers with a master playlist that
// points at the session's own playlist; stop ends it.
const sessions = new Map(); // session -> {proc, dir}
seen.transcodes = []; seen.audioPicks = []; seen.stops = []; seen.decisions = [];
app.put('/library/parts/:id', (req, res) => { seen.audioPicks.push({ part: req.params.id, audioStreamID: req.query.audioStreamID, subtitleStreamID: req.query.subtitleStreamID }); res.status(200).end(); });
// What Plex's apps ask before they play: direct play when they allow it and their bitrate takes the file (4 Mb/s here).
app.get(/^\/video\/:\/transcode\/universal\/decision$/, (req, res) => {
  const direct = req.query.directPlay === '1' && Number(req.query.maxVideoBitrate) >= 4000;
  seen.decisions.push({ session: String(req.query.session || ''), directPlay: req.query.directPlay, direct });
  res.json({ MediaContainer: { generalDecisionCode: 1000, directPlayDecisionCode: direct ? 1000 : 3000, transcodeDecisionCode: 1001 } });
});
app.get(/^\/video\/:\/transcode\/universal\/start\.m3u8$/, async (req, res) => {
  let id = String(req.query.path || '').split('/').pop();
  if (id === '105') id = ['102', '101'][Number(req.query.mediaIndex)] || id; // (the two-version film: the file of the version asked for)
  const f = files[id];
  if (!f) return res.status(404).end();
  const session = String(req.query.session || 'x');
  const offset = Number(req.query.offset) || 0;
  const height = Number(String(req.query.videoResolution || '').split('x')[1]) || 1080;
  seen.transcodes.push({ id, session, offset, height, maxVideoBitrate: req.query.maxVideoBitrate, platform: req.get('X-Plex-Platform'), profile: req.query['X-Plex-Client-Profile-Extra'], subtitles: req.query.subtitles, subtitleStreamID: req.query.subtitleStreamID, location: req.query.location, decidedFirst: seen.decisions.some(d => d.session === session) });
  if (req.query.subtitleStreamID === '999') return res.status(400).end(); // (a server that won't convert with that subtitle)
  const out = fs.mkdtempSync(path.join(dir, 'tc-'));
  const proc = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-ss', String(offset), '-i', f.file,
    '-vf', `scale=-2:'min(ih,${height})'`, '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '48', '-c:a', 'aac', '-ac', '2',
    '-f', 'hls', '-hls_time', '2', '-hls_list_size', '0', '-hls_playlist_type', 'event', path.join(out, 'index.m3u8')]);
  sessions.set(session, { proc, dir: out });
  for (let i = 0; i < 100 && !(fs.existsSync(path.join(out, 'index.m3u8')) && /\.ts/.test(fs.readFileSync(path.join(out, 'index.m3u8'), 'utf8'))); i++) await new Promise(r => setTimeout(r, 100));
  res.type('application/vnd.apple.mpegurl').send(`#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2000000\nsession/${session}/base/index.m3u8\n`);
});
app.get(/^\/video\/:\/transcode\/universal\/session\/([\w-]+)\/base\/([\w.]+)$/, (req, res) => {
  const s = sessions.get(req.params[0]);
  if (!s) return res.status(404).end();
  res.sendFile(path.join(s.dir, req.params[1]));
});
app.get(/^\/video\/:\/transcode\/universal\/stop$/, (req, res) => {
  const s = sessions.get(String(req.query.session));
  seen.stops.push(String(req.query.session));
  if (s) { s.proc.kill(); sessions.delete(String(req.query.session)); }
  res.status(200).end();
});
app.get('/_seen', (req, res) => res.json(seen));
app.listen(port, '127.0.0.1', () => console.log(`mock Plex on http://127.0.0.1:${port}`));
