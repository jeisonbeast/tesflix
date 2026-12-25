// Multi-view: one to four tiles on one screen at once, from any of the person's sources, the sound of one of them heard
// (public/multiview.js).
//
// The vehicle gets one stream however many tiles there are and however they are laid out: a sheet, one 1920×1080 H.264
// picture holding every tile's picture in its own cell (public/mvlayout.js), and four AAC tracks, one a tile, always four
// (silent where no tile is), so the stream's header never changes as tiles come and go. The player cuts each tile out of
// the sheet and draws it where it belongs, decodes all four sounds and lets one be heard: switching which is instant,
// nothing is asked of the server.
//
// Each tile is read by its own ffmpeg (lib/multiview/feed.js), the sheet packed here and encoded by one more
// (lib/multiview/compose.js). The encoder's stream is kept by the splitter (lib/mirror.js) as any stream to a vehicle is,
// so a reconnect reads the same bytes from where it was rather than starting the view again.
//
// Tiles change while it plays: added, taken away, paused, moved in a film, made large, the shape changed. The screen is
// told by the view's state (stateOf), sent again on every change (watch: the events route): which tile is in which slot
// and how it is doing, where each tile is in its own time (`anchor`), and the last few layouts with the sheet second each
// began at (`epochs`), so a picture is always cut the way it was packed, whatever reached the screen first. And which tile
// is heard (`heard`): the screen chooses (setHeard), and the screens following it and its watch-along devices hear the same.
//
// A view is its person's and its screen's: nobody else changes it (server.js). Its following screens and watch-along devices
// read its stream and its state as followers (server.js /api/car/mirror, /api/watch/view: a guest's cut down, guestStateOf),
// never keeping it alive: only its own screen's reading does (reading). It counts as one video playing.
// It ends when it is closed, when its last tile is taken away, when its screen has stopped reading it for a while
// (IDLE_MS: the page went, the vehicle slept), or when the server stops; every ffmpeg of it goes with it. Anything it does
// later for its person (a film's place kept, a Plex conversion asked for again) is done as them (lib/who.js).
import crypto from 'node:crypto';
import { pack, SLOTS, SHAPES, SHEET } from '../public/mvlayout.js';
import { FfmpegFeed, FPS } from './multiview/feed.js';
import { ScreenFeed, settled } from './multiview/screen.js';
import { serviceOf } from './multiview/services.js';
import { Sheet } from './multiview/compose.js';
import { feedArgs, kbpsFor, sheetArgs, upstreamOf, QUALITIES } from './ffmpeg-args.js';
import { isFinished } from '../public/finished.js';
import * as sources from './sources.js';
import * as plex from './plex.js';
import * as players from './players.js';
import * as who from './who.js';
import * as mirror from './mirror.js';
import { settings } from './config.js';

const TILE_HEIGHT = 720;  // the picture size a source is looked up at (a channel's list's nearest at or under): no cell is taller than 810
let FIRST_MS = 30e3;      // a view nobody has started to read yet ends after this
let IDLE_MS = 20e3;       // …and one whose screen stopped reading it (time for a reconnect: public/player.js)
const PLACE_MS = 15e3;    // how long a reader waits for the sheet's first keyframe
const SWITCH_MS = 4000;   // a new layout waits this long at most for the tiles whose cells changed size
let BEAT_MS = 10e3;       // the state is sent at least this often; a film's place is kept this often (as public/playback.js report)
let STUCK_MS = 10e3;      // a view being read whose encoder, running, has given nothing new for this long is ended (watchdog)
const DOG_MS = 2000;      // …looked at this often
const EPOCHS = 4;         // layouts the state carries

const views = new Map(); // id -> view
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const r3 = (x) => Math.round(x * 1000) / 1000;
// A tick's sheet second, to the millisecond below: never past the tick's own time (a picture at that tick is in what it begins),
// and still past the tick before it.
const sOf = (tick) => Math.floor(tick / FPS * 1000) / 1000;
const refusal = (message, code, status = 400) => Object.assign(new Error(message), { status, code });

export { SHAPES };
export const count = () => views.size;
export const get = (id) => views.get(String(id)) || null;
export const forCar = (car) => [...views.values()].find(v => v.car === car) || null;
/** Every view on screen `car` (one, but for the moment two asked for at once are both made: server.js ends the other). */
export const onScreen = (car) => [...views.values()].filter(v => v.car === car);

// ---- What a tile plays -------------------------------------------------------------------------------------------------
// tileFeed(tile, ctx): {feed (not started yet), title, art, live, duration, start}, or a refusal whose message the tile shows.

// The services played in a hidden Chrome (lib/players.js isOne: Netflix, Prime Video, Apple TV, YouTube TV, Disney+, HBO
// Max, Paramount+, Hulu, Crunchyroll): a feed that records the person's Chrome for that service, its screen and its sound,
// its pause and seek asking the service's own player (lib/multiview/screen.js). One that is switched on and signed in for
// the person; else the tile says why, in the words a film of it would hear ("Sign in to Netflix first."). One tile a
// service: its Chrome has one tab and one player (`others`: the view's tiles already there). Spotify is music.
export async function feedFor(tile, ctx, { car = '', others = [] } = {}) {
  if (tile.sk === 'spotify') throw refusal('Music can’t be in a multi-view.', 'MULTI_NO_MUSIC');
  const svc = serviceOf(tile.sk);
  if (!svc) throw refusal('That can’t be in a multi-view.', 'MULTI_NO_SOURCE');
  if (others.some(o => o && o.sk === tile.sk)) throw refusal(`${svc.name} can be in one tile at a time.`, 'MULTI_ONE_TILE', 409);
  svc.check();
  const feed = new ScreenFeed({ ffmpeg: settings.ffmpeg, svc, id: tile.id, want: tile.t, ctx, car });
  return { feed, title: '', art: '', live: false, duration: 0, start: tile.t };
}
const inChrome = (sk) => players.isOne(sk) && sk !== 'test'; // (the test stream stands in for one of them elsewhere, never here)

const tileFeed = (tile, ctx, where = {}) => who.run(ctx, () => (inChrome(tile.sk) ? feedFor(tile, ctx, where) : ffmpegFeedFor(tile, ctx)));
// The tiles of a view that keep a hidden Chrome's service for themselves (one a service).
const holdsOf = (v, but = null) => v.tiles.filter(o => o && o !== but && !o.removed && o.feed && typeof o.feed.holds === 'function' && (o.feed.holds() || o.status === 'starting'));

// lib/players.js asks which services the view on a screen has in its tiles (they count as held by that screen, so its
// other screens are asked before they take one, and their Chromes are never let go for another), and tells a tile when
// another screen has taken its service (that tile alone ends, saying where it went).
players.setTiles({
  has: (car, sk) => { const v = forCar(car); return !!v && !v.ended && holdsOf(v).some(t => t.sk === sk); },
  lost: (uid, sk, car, say) => { const v = forCar(car); const t = v && v.uid === String(uid) && holdsOf(v).find(x => x.sk === sk); if (t) t.feed.lostTo(say); },
});
/** A tile of the person's `sk` still leaving it (lib/multiview/screen.js settled): a film of it waits for that. */
export const leavingOf = (uid, sk) => settled(String(uid), String(sk));

// Where a film starts: at `t` when the screen gave one; else where the person left it, when the source keeps that and it
// is worth going back to (the same rule as a film played alone: public/playback.js).
function startOf(t, live, duration, kept) {
  if (live) return 0;
  const end = duration ? Math.max(0, duration - 1) : Infinity;
  if (t !== undefined && t !== null && Number.isFinite(Number(t))) return Math.max(0, Math.min(Number(t), end));
  const off = Number(kept) || 0;
  return off > 30 && !isFinished(off, duration) ? off : 0;
}

// A source that is hard work to read here (4K, HEVC and the like): Plex converts it at the cell's size, where it can.
const heavy = (p) => (Number(p.height) || 0) > 1080 || /^(hevc|h265|av1|vp9)$/i.test(String(p.videoCodec || ''));
// The quality step a cell `h` high is asked at (its own, or the next above).
const levelFor = (h) => Object.keys(QUALITIES).map(Number).sort((a, b) => a - b).find(l => l >= h) || 1080;

// Any source the stream route plays from an address (lib/sources.js playable), read by ffmpeg as a stream of it would be:
// a live channel at live, a film from its second, YouTube with its separate sound, a Twitch broadcast partway in by its
// own list, a Plex file that is hard work (or any of a shared server's, which is played only as its Plex converts it)
// converted by Plex at the cell's size, its conversion asked for again at each new start (a seek, a new size).
async function ffmpegFeedFor({ sk, id, t }, ctx) {
  if (sk === 'test' && ctx && ctx.role === 'friend') throw refusal('That can’t be in a multi-view.', 'MULTI_NO_SOURCE'); // (the test stream is the owner's, as on the stream route: lib/friends.js)
  if (sk === 'test' && settings.testSource) return testFeed(id, t);
  const [first, meta] = await Promise.all([sources.playable(sk, id, { maxHeight: TILE_HEIGHT }), sources.item(sk, id, { maxHeight: TILE_HEIGHT }).catch(() => null)]);
  let p = first;
  if (p.spotify || p.audioOnly) throw refusal('Music can’t be in a multi-view.', 'MULTI_NO_MUSIC');
  const kind = sources.get(sk).kind;
  const live = !!p.live, duration = live ? 0 : Number(p.duration) || Number(meta && meta.duration) || 0;
  // (Whether it has sound: a channel's probe says; a Plex or Jellyfin file has a sound track chosen when it has one; the rest have.)
  const sound = p.sound !== undefined ? p.sound !== false : ['plex', 'jellyfin'].includes(kind) ? Number.isInteger(p.audioStream) : true;
  const byPlex = !!p.transcode && (p.plexOnly || (plex.transcodeEnabled() && heavy(p)));
  if (p.plexOnly && p.subtitleOff) await p.subtitleOff().catch(() => {}); // (one picked there before is put back to none: nothing is drawn in)
  const open = ({ w, h, at, was }) => who.run(ctx, async () => {
    // (A link the source no longer takes, a kept YouTube lookup that has expired: looked up again, as the stream route does.)
    if (was && upstreamOf(was).refused && p.stale) { p.stale(); p = await sources.playable(sk, id, { maxHeight: TILE_HEIGHT }); }
    const base = { input: p.url, inputFormat: p.inputFormat, inputHls: !!p.inputHls, headers: p.headers, extraInputs: p.extraInputs || [], audioStream: p.audioStream, live, deinterlace: !!p.interlaced, sound, w, h };
    if (byPlex) {
      const level = levelFor(h), from = Math.floor(at); // (Plex starts on a whole second)
      const tr = await p.transcode({ start: from, maxHeight: level, maxKbps: QUALITIES[level] });
      return { args: feedArgs({ input: tr.url, inputHls: true, headers: tr.headers, live: false, restamp: true, deinterlace: false, sound, w, h }), at: from, close: tr.stop };
    }
    if (p.fromTime && !live && at > 0) { const r = await p.fromTime(at); return { args: feedArgs({ ...base, input: r.url, restamp: true }), at: r.start }; }
    return { args: feedArgs({ ...base, start: at }), at };
  });
  const feed = new FfmpegFeed({ ffmpeg: settings.ffmpeg, sound, live, duration, argsFor: open });
  return { feed, title: (meta && meta.title) || p.title || '', art: (meta && (meta.art || meta.thumb || meta.logo)) || '', live, duration, start: startOf(t, live, duration, meta && meta.viewOffset) };
}

// The built-in test pattern (TEST_SOURCE=1, for development and the tests). `id`:
//   n            a channel of colour bars and a tone n picks (each tile's own, so which one is heard can be told);
//   color-RRGGBB a channel of that one flat colour, with a tone;
//   film-N       a film N seconds long whose picture says which of its pictures it is (twelve stripes, one a bit, the lowest
//                at the left, white for 1), with a tone: it starts at any second by making its picture from there.
function testFeed(id, t) {
  const s = String(id);
  const tone = (hz, secs) => [{ input: `sine=frequency=${hz}:sample_rate=48000:beep_factor=4${secs ? `:duration=${secs.toFixed(3)}` : ''}`, inputFormat: 'lavfi' }];
  let m, src, live = true, duration = 0, title;
  if ((m = /^film-(\d{1,5})$/.exec(s))) {
    live = false; duration = Number(m[1]); title = `Test film ${duration} s`;
    src = ({ w, h, at }) => {
      const from = Math.min(Math.round(at * FPS) / FPS, duration), left = Math.max(0.1, duration - from);
      const lum = `if(bitand(floor((T+${from.toFixed(4)})*30+0.5),pow(2,floor(X*12/W))),235,16)`;
      return { args: feedArgs({ input: `color=c=black:s=192x108:r=30:d=${left.toFixed(3)},format=yuv420p,geq=lum='${lum}':cb=128:cr=128`, inputFormat: 'lavfi', extraInputs: tone(660, left), live: false, restamp: true, w, h }), at: from };
    };
  } else if ((m = /^color-([0-9a-f]{6})$/i.exec(s))) {
    title = `Test colour ${m[1]}`;
    src = ({ w, h }) => feedArgs({ input: `color=c=0x${m[1]}:s=640x360:r=30`, inputFormat: 'lavfi', extraInputs: tone(440), live: true, w, h });
  } else {
    const n = Math.max(0, Math.min(20, Number(s) || 0));
    title = `Test ${n}`;
    src = ({ w, h }) => feedArgs({ input: 'testsrc2=size=1280x720:rate=30', inputFormat: 'lavfi', extraInputs: tone(220 + 110 * n), live: true, w, h });
  }
  return { feed: new FfmpegFeed({ ffmpeg: settings.ffmpeg, sound: true, live, duration, argsFor: src }), title, art: '', live, duration, start: startOf(t, live, duration, 0) };
}

// ---- A view ------------------------------------------------------------------------------------------------------------

/** Start a view on screen `car` for person `uid` of `tiles` ([{sk, id, t?}], 1 to 4, in slot order), laid out as `shape`,
 * with the server's encoder. A tile whose source is refused is there in `error`, saying why; when every one is refused,
 * that is the answer. Runs as the person asking (who.ctx), and everything the view does for them later does too. */
export async function create({ car, uid, tiles, shape = 'grid', encoder = settings.encoder, maxKbps = kbpsFor(1080, settings) }) {
  if (!SHAPES.includes(shape)) throw refusal('There is no such layout.', 'MULTI_SHAPE');
  const ctx = who.ctx(), list = tiles.slice(0, SLOTS);
  const found = await Promise.allSettled(list.map((t, i) => tileFeed(t, ctx, { car, others: list.slice(0, i) })));
  if (!found.some(f => f.status === 'fulfilled')) throw found[0].reason;
  const id = crypto.randomBytes(6).toString('hex'), layout = pack(shape, null, list.map((_, slot) => slot));
  const v = { id, uid: String(uid), car, who: ctx, item: `multi/${id}`, at: Date.now(), shape, large: layout.large, target: layout, encoder,
    readers: 0, ended: false, onEnd: [], idle: null, tiles: new Array(SLOTS).fill(null), epochs: [{ s: 0, shape, large: layout.large, cells: layout.cells }], subs: new Set(), heard: 0 };
  v.sheet = new Sheet({ w: layout.w, h: layout.h, cells: layout.cells, ffmpeg: settings.ffmpeg, args: sheetArgs({ w: layout.w, h: layout.h, encoder, maxKbps }) });
  v.pipe = mirror.open(car, { 'content-type': 'video/mp4', 'x-live': '1', 'x-realtime': '1', 'x-duration': '0', 'x-video': `multi:${encoder}`, 'x-height': String(layout.h) }, v.item);
  v.sheet.on('data', (c) => { if (v.pipe.ended) return end(v); mirror.feed(v.pipe, c); }); // (the splitter let it go, for two newer streams of this screen's: nobody can read it)
  v.sheet.on('close', ({ why }) => { if (v.ended) return; console.error(`Multi-view: its encoder stopped${why ? ` (${why})` : ''}`); end(v); });
  list.forEach((t, slot) => { v.tiles[slot] = newTile(v, slot, t); });
  views.set(id, v);
  v.sheet.start();
  list.forEach((t, slot) => { const f = found[slot]; if (f.status === 'rejected') failed(v, v.tiles[slot], f.reason); else attach(v, v.tiles[slot], f.value); });
  v.beat = setInterval(() => beat(v), BEAT_MS);
  v.beat.unref?.();
  v.dog = setInterval(() => watchdog(v), DOG_MS);
  v.dog.unref?.();
  idle(v, FIRST_MS);
  return v;
}

function newTile(v, slot, { sk, id }) {
  const now = v.sheet ? r3(v.sheet.now) : 0;
  return { slot, sk, id, title: '', art: '', live: false, duration: 0, status: 'starting', message: '', anchor: { s: now, t: 0, playing: false }, feed: null, removed: false };
}
function failed(v, tile, err) {
  tile.status = 'error';
  tile.message = err && err.status < 500 ? err.message : 'This didn’t start.';
  changed(v);
}

// A tile's feed, found: started at its cell's size, from its second, and told to the sheet. What it says of itself is the
// tile's: how it is doing, and where it is (its anchor, on the sheet's clock).
function attach(v, tile, got) {
  const feed = got.feed;
  Object.assign(tile, { feed, title: got.title || '', art: got.art || '', live: !!got.live, duration: got.live ? 0 : r3(Number(got.duration) || 0) });
  const now = r3(v.sheet.now);
  tile.anchor = { s: now, t: tile.live ? now : r3(got.start || 0), playing: false };
  feed.on('status', ({ status, why, say }) => {
    tile.status = status;
    // (What the source answered, by its host and status only: ffmpeg's own words can carry the source's address and its token.
    // A feed's own words when it has them: a service's "Netflix moved to iPad".)
    if (status === 'error') { const up = upstreamOf(why), what = tile.live ? 'The channel' : 'The video'; tile.message = say || (up.said ? `${what} stopped (the source answered ${up.said}).` : `${what} stopped.`); } else tile.message = '';
    if (status === 'paused') report(v, tile, 'paused');
    if (status === 'ended') report(v, tile, 'stopped');
    changed(v);
  });
  feed.on('anchor', (a) => { tile.anchor = { s: sOf(a.tick == null ? v.sheet.tick : a.tick), t: r3(a.t), playing: !!a.playing }; changed(v); });
  // (A hidden Chrome's service learns its title, length and whether it is live once it is held, and a series its next episode.)
  feed.on('info', (i) => { Object.assign(tile, { title: i.title || tile.title, art: i.art || tile.art, live: !!i.live, duration: i.live ? 0 : r3(Number(i.duration) || 0) }); changed(v); });
  if ('rival' in feed) feed.rival = () => holdsOf(v, tile).some(o => o.sk === tile.sk); // (one tile a service: played again, it asks first)
  const c = v.target.cells.find(x => x.slot === tile.slot);
  feed.start({ w: c.w, h: c.h, at: got.start || 0 });
  v.sheet.setFeed(tile.slot, feed);
  changed(v);
}

// The layout for the tiles there are now, the shape and the large tile chosen. Each feed whose cell changes size is
// started again at its new size; the sheet keeps to the old layout until each of them has a picture of that size
// (SWITCH_MS at most), then changes at once, and the tick it changed at is a new epoch for the screen.
function relayout(v) {
  const L = pack(v.shape, v.large, v.tiles.filter(Boolean).map(t => t.slot));
  v.large = L.large;
  const key = JSON.stringify([L.shape, L.large, L.cells]);
  if (key === JSON.stringify([v.target.shape, v.target.large, v.target.cells])) return;
  v.target = L;
  const now = new Map(v.sheet.layout.map(c => [c.slot, c])), wait = [];
  for (const c of L.cells) {
    const f = v.tiles[c.slot] && v.tiles[c.slot].feed;
    if (!f) continue;
    if (f.info.w !== c.w || f.info.h !== c.h) f.resize(c.w, c.h);
    const was = now.get(c.slot);
    if (was && (was.w !== c.w || was.h !== c.h)) wait.push(f); // (a tile just added has nothing shown to keep: not waited for)
  }
  v.sheet.setCells(L.cells, {
    ready: () => wait.every(f => f.ready()), limitMs: SWITCH_MS,
    onApplied: (tick) => {
      v.epochs.push({ s: sOf(tick), shape: L.shape, large: L.large, cells: L.cells });
      while (v.epochs.length > EPOCHS) v.epochs.shift();
      changed(v);
    },
  });
}

/** What a screen is told of view `v` (the contract with public/multiview.js): its clock now (s), its shape and large tile,
 * the sheet's size, the last layouts and the sheet second each began at, the tile heard, and each tile. */
export function stateOf(v) {
  return {
    id: v.id, s: v.sheet ? r3(v.sheet.now) : 0, shape: v.shape, large: v.large, sheet: { w: SHEET.w, h: SHEET.h },
    epochs: v.epochs.map(e => ({ s: e.s, shape: e.shape, large: e.large, cells: e.cells.map(c => ({ ...c })) })), heard: v.heard,
    tiles: v.tiles.filter(Boolean).map(t => ({ slot: t.slot, sk: t.sk, id: t.id, title: t.title, art: t.art, live: t.live, duration: t.duration, status: t.status, message: t.message, anchor: { ...t.anchor } })),
    ended: v.ended,
  };
}
/** What a watch-along device is told of `v`: the same, less what says whose library or which service a tile is (no id,
 * source or picture of one, nor the view's own id), and a tile that failed says one fixed line, not the source's words
 * (which can name a service or a server). Its tiles' titles and times only. */
export const GUEST_FAIL = 'Couldn’t play this';
export function guestStateOf(v) {
  const st = stateOf(v);
  return { s: st.s, shape: st.shape, large: st.large, sheet: st.sheet, epochs: st.epochs, heard: st.heard, ended: st.ended,
    tiles: st.tiles.map(t => ({ slot: t.slot, title: t.title, live: t.live, duration: t.duration, status: t.status, message: t.status === 'error' ? GUEST_FAIL : '', anchor: t.anchor })) };
}

// ---- Changes while it plays (server.js routes) -------------------------------------------------------------------------
const tileAt = (v, slot) => {
  const n = Number(slot), t = Number.isInteger(n) && n >= 0 && n < SLOTS ? v.tiles[n] : null;
  if (!t) throw refusal('There is no tile there.', 'MULTI_NO_TILE', 404);
  return t;
};

/** Add tile {sk, id, t?} in the lowest free slot: there at once (starting), its source found meanwhile (refused: in error,
 * saying why). Resolves when it is found. Four already: 409. */
export async function addTile(v, spec) {
  const slot = v.tiles.findIndex(t => !t);
  if (slot < 0) throw refusal('A multi-view has four tiles at most.', 'MULTI_FULL', 409);
  const tile = v.tiles[slot] = newTile(v, slot, spec);
  relayout(v);
  changed(v);
  let got;
  try { got = await tileFeed(spec, v.who, { car: v.car, others: holdsOf(v, tile) }); } catch (err) { if (!tile.removed && !v.ended) failed(v, tile, err); return tile; }
  if (tile.removed || v.ended) return tile; // (taken away, or the view ended, while it was being found: its feed never started)
  attach(v, tile, got);
  return tile;
}

/** Take tile `slot` away (its film's place kept). The large one gone: the lowest left is large; the one heard gone, the
 * lowest left is heard (as its screen does: public/multiview.js). The last one gone: the view ends. */
export function removeTile(v, slot) {
  const t = tileAt(v, slot);
  report(v, t, 'stopped');
  t.removed = true;
  v.tiles[t.slot] = null;
  let done = null;
  if (t.feed) { done = t.feed.stop(); v.sheet.setFeed(t.slot, null); }
  if (!v.tiles.some(Boolean)) return end(v);
  if (v.heard === t.slot) v.heard = v.tiles.findIndex(Boolean);
  relayout(v);
  changed(v);
  return done;
}

/** Tile `slot`: {play: false} pauses it (its picture held, its sound silent), {play: true} plays it on; {seek: s} or {skip: ±s}
 * moves a film; {live: true} brings a live channel held behind back to live. A play on a tile that failed tries it again. */
export function control(v, slot, { play, seek, skip, live } = {}) {
  const t = tileAt(v, slot), f = t.feed;
  if (!f) throw refusal(t.message || 'This tile isn’t playing.', 'MULTI_NOT_PLAYING', 409);
  if (seek !== undefined || skip !== undefined) {
    if (t.live) throw refusal('A live channel plays at live.', 'MULTI_LIVE');
    const to = seek !== undefined ? Number(seek) : f.position + Number(skip);
    if (!Number.isFinite(to)) throw refusal('Where to?', 'MULTI_SEEK');
    f.seek(to);
  }
  if (live === true && t.live) f.toLive();
  if (play === false) f.pause(); else if (play === true) f.resume();
  changed(v);
}

/** The view's shape and its large tile (a slot holding one). */
export function setShape(v, { shape, large } = {}) {
  if (shape !== undefined && !SHAPES.includes(shape)) throw refusal('There is no such layout.', 'MULTI_SHAPE');
  if (large !== undefined && large !== null && !(Number.isInteger(Number(large)) && v.tiles[Number(large)])) throw refusal('There is no tile there.', 'MULTI_NO_TILE');
  if (shape !== undefined) v.shape = shape;
  if (large !== undefined && large !== null) v.large = Number(large);
  relayout(v);
  changed(v);
}

/** The tile heard (a slot holding one), as its screen chose it: its followers hear the same. */
export function setHeard(v, slot) {
  const n = Number(slot);
  if (!Number.isInteger(n) || !v.tiles[n]) throw refusal('There is no tile there.', 'MULTI_NO_TILE');
  if (v.heard === n) return;
  v.heard = n;
  changed(v);
}

// ---- Telling the screen ------------------------------------------------------------------------------------------------
/** `send(state)` now, on every change of `v` and at least every BEAT_MS, until the returned function is called; `onEnd()`
 * once it has ended (after its last state, `ended` true). `view`: what is sent (stateOf; a watch-along device's, guestStateOf). */
export function watch(v, send, onEnd = () => {}, view = stateOf) {
  const sub = { send, onEnd, view };
  v.subs.add(sub);
  try { send(view(v)); } catch {}
  return () => v.subs.delete(sub);
}
// Each kind of state made once for all who are sent it.
function sendAll(v, last = false) {
  const made = new Map();
  for (const s of [...v.subs]) {
    if (!made.has(s.view)) made.set(s.view, s.view(v));
    try { s.send(made.get(s.view)); } catch {}
    if (last) { try { s.onEnd(); } catch {} } // (a send that failed still closes its connection)
  }
}
// (Changes made together, a tile's status and its anchor, are sent as one.)
function changed(v) {
  if (v.pushing || v.ended) return;
  v.pushing = true;
  setImmediate(() => { v.pushing = false; if (!v.ended) push(v); });
}
function push(v) {
  if (v.subs.size) sendAll(v);
}
function beat(v) {
  if (v.ended) return;
  push(v);
  for (const t of v.tiles) if (t && t.status === 'playing') report(v, t, 'playing');
}

// A view whose sheet has stopped while its encoder runs and its screen reads it (seen once in a test run on Windows: the
// sheet's second stood still two minutes, its ffmpeg running; the composing loop stops so only when its encoder no longer
// takes its pictures, lib/multiview/compose.js). Its screen would hold the last picture for ever: it is ended, as when it
// is closed, with one line saying what the loop and each tile last did. (Not started again: a new encoder's stream begins anew, its
// header and its clock, where the screen and the splitter read one stream from the view's start.) Counted in looks as well
// as in time, so a jump of the clock (Docker Desktop's) isn't taken for a stall.
function watchdog(v) {
  const sh = v.sheet, out = sh.stats.bytes, now = performance.now();
  if (v.ended || !sh.enc || v.readers <= 0 || out !== v.dogOut) { v.dogOut = out; v.dogAt = now; v.dogLooks = 0; return; }
  if (++v.dogLooks * DOG_MS < STUCK_MS || now - v.dogAt < STUCK_MS) return;
  console.error(`Multi-view ${v.id}: nothing new from its encoder for ${Math.round((now - v.dogAt) / 1000)} s while it runs; the view is ended. The sheet: ${sh.say(now)}. `
    + v.tiles.filter(Boolean).map(t => `Tile ${t.slot} (${t.sk}${t.live ? ', live' : ''}): ${t.feed ? t.feed.say() : t.status}`).join('. '));
  end(v);
}

// A film tile's place, kept by its source as a film played alone keeps it (public/playback.js report): every BEAT_MS while
// it plays, and when it is paused, comes to its end or is taken away. Not a live channel's, nor the test pattern's.
function report(v, t, state) {
  if (!t.feed || t.live || t.sk === 'test' || inChrome(t.sk) || !t.duration || t.stopped) return; // (a hidden Chrome's service keeps its own place)
  if (state === 'stopped') t.stopped = true;
  const time = t.status === 'ended' ? t.duration : t.feed.position;
  who.run(v.who, () => sources.progress(t.sk, t.id, state, time, t.duration).then(() => { if (state === 'stopped') sources.homeChanged(t.sk); })).catch(() => {});
}

// ---- Reading it ----------------------------------------------------------------------------------------------------------

/** Where a reader of `v` starts when it asks for second `t`: {at (lib/mirror.js find), start}. Inside what is kept, from the
 * keyframe at or before t, its start t (what comes before is decoded, not shown). Otherwise (a page opened again long
 * after, a place long gone) from the newest keyframe, its start that keyframe. Waits for the sheet's first; null if
 * none comes, or `gone()`. */
export async function place(v, t, gone = () => false) {
  for (const until = Date.now() + PLACE_MS; !v.ended && !gone() && Date.now() < until; await sleep(100)) {
    const edge = mirror.edge(v.pipe);
    if (edge == null) continue;
    const at = Number.isFinite(t) ? mirror.find(v.car, t, { item: v.item }) : null;
    if (at) return { at, start: t };
    const last = mirror.find(v.car, Math.max(0, edge - 1), { item: v.item });
    if (last) return { at: last, start: last.p.frags[last.seq - last.p.seq0].keyAt };
  }
  return null;
}

/** A screen reads `v` now: until the returned function is called. With no reader for IDLE_MS, the view ends. */
export function reading(v) {
  v.readers++; clearTimeout(v.idle);
  let done = false;
  return () => { if (done) return; done = true; if (--v.readers <= 0 && !v.ended) idle(v, IDLE_MS); };
}
function idle(v, ms) { clearTimeout(v.idle); v.idle = setTimeout(() => end(v), ms); v.idle.unref?.(); }

/** End view `v`: every ffmpeg of it, its kept stream, and its place among the videos playing (`onEnd`). Its films' places
 * are kept; whoever watches it hears it has ended. Answers when its tiles have let their services go (a hidden Chrome's:
 * its page put back and left, lib/multiview/screen.js), so a film of one can be played straight after. */
export function end(v) {
  if (!v || v.ended) return Promise.resolve();
  for (const t of v.tiles) if (t) report(v, t, 'stopped');
  v.ended = true;
  views.delete(v.id);
  clearTimeout(v.idle); clearInterval(v.beat); clearInterval(v.dog);
  const done = [];
  for (const t of v.tiles) if (t && t.feed) done.push(t.feed.stop());
  if (v.sheet) v.sheet.stop();
  if (v.pipe) mirror.close(v.pipe);
  sendAll(v, true);
  v.subs.clear();
  for (const f of v.onEnd.splice(0)) { try { f(); } catch {} }
  return Promise.all(done).then(() => {}, () => {});
}
export function endAll() { for (const v of [...views.values()]) end(v); }

// For the tests.
export const _views = views;
export function _times({ first, idle, beat, stuck }) { if (first) FIRST_MS = first; if (idle) IDLE_MS = idle; if (beat) BEAT_MS = beat; if (stuck) STUCK_MS = stuck; }
