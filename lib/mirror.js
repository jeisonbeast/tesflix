// The splitter: one video stream from the server, shown on two screens in the vehicle.
//
// Every video the server sends a vehicle (fragmented MP4 from ffmpeg: Plex, Jellyfin,
// YouTube, Twitch, Live TV, Netflix, a Spotify episode's picture) is also kept here for a
// while, in its own pieces, as it goes out. A screen that follows another (the rear
// following the front, lib/remote.js) reads that same stream from here: nothing is asked
// of the source or converted a second time.
//
// The server's copy runs well ahead of what the front shows: the front reads up to three minutes
// ahead (public/player.js ROOM_AHEAD), and the network between them holds more (measured on the
// live server while it read one minute: the newest piece 140 s past the front). So everything from 110 s behind where the front reports it is
// (lib/remote.js, `sync`) up to the newest piece is kept, at most 256 MB a stream; the last
// 300 s when the front's place isn't known. A follower joins at the piece with a keyframe
// at or before the moment the front is showing. A stream that ended stays a few minutes
// (the front still has its last minutes to play).
//
// Music too (2026-12-08): a song's stream is sound only, kept the same way, so a following screen that turns its sound
// on hears it in step (`find(…, {audio: true, item})`: only a song's stream, and only the song the main screen reports,
// as the next one may already be arriving for a gapless start). A video's follower never gets one of these.
// A Spotify song is one of these too (2026-12-09): recorded live, its times count the sound recorded, and the main screen
// reports its place in them (`soon` waits for a song's stream, which comes only with its first sound).
import { spawn } from 'node:child_process';
import { Fmp4Demuxer } from '../public/fmp4.js';
import { settings } from './config.js';
import { isKeyframe } from './games/relay.js';
import * as remote from './remote.js';
import * as who from './who.js';
import { Meter, copied } from './live.js';

const KEEP_BEHIND = 110;           // kept behind where the front is (s): it steps back 90 in what it holds itself, and its followers with it
const KEEP_S = 300;                // kept behind the newest piece, when the front's place isn't known (s)
const KEEP_BYTES = 256 * 2 ** 20;  // …and never more than this a stream
const AFTER_END_MS = 5 * 60e3;   // an ended stream stays this long
const PER_CAR = 2;               // streams kept for one vehicle (the newest, and the one before it while it plays out)

const pipes = new Map(); // carId -> [pipe], oldest first
let nextId = 1;

/** Keep this stream for the vehicle `req.query.car` as it goes out. `first`: what was already
 * written to `res`; `out`: the stream it is piped from. Only for the vehicle's own person. */
export function tap(req, res, first, out) {
  const car = String((req.query && req.query.car) || '');
  if (!car) return;
  const cw = remote.carWhoOf(car), w = who.ctx();
  if (!cw || !w || cw.uid !== w.uid) return;
  const headers = {};
  for (const [k, v] of Object.entries(res.getHeaders())) if (/^x-(duration|start|video|live|dvr|behind|height|speed|realtime)$/.test(k) || k === 'content-type') headers[k] = v;
  const item = req.params && req.params.sk ? `${req.params.sk}/${req.params.id}` : ''; // (what it is: a follower asks for the song the main screen is on)
  const p = open(car, headers, item);
  feed(p, first);
  out.on('data', (c) => feed(p, c));
  out.once('close', () => end(p));
  res.once('close', () => end(p));
}

/** A stream kept for vehicle `car` that no one response carries: a multi-view's sheet (lib/multiview.js), made once and
 * read by every request for it (a reconnect, and later other screens). `headers`: what each reader is answered with
 * (lower case, as tap keeps them); `item`: what it is, for find(). The caller has checked the vehicle is the person's.
 * Fed with feed(), ended with close(). */
export function open(car, headers, item = '') {
  const p = { id: nextId++, car, item, headers, init: [], frags: [], seq0: 0, nextSeq: 0, bytes: 0, video: null, audio: false, ended: false, timer: null, readers: new Set(), pend: Buffer.alloc(0), moof: null, demux: new Fmp4Demuxer(),
    at: Date.now(), endedAt: 0, meter: new Meter() }; // (when it began, and how much of it goes out each second: the admin's Live view)
  const list = pipes.get(car) || [];
  list.push(p);
  while (list.length > PER_CAR) drop(list.shift());
  pipes.set(car, list);
  return p;
}
export function feed(p, chunk) { if (chunk && chunk.length) p.meter.add(chunk.length); take(p, chunk); }
export const close = (p) => end(p);
/** The newest second of stream `p` kept (where it ends), or null while it has none. */
export const edge = (p) => (p.frags.length ? p.frags[p.frags.length - 1].t1 : null);

function end(p) {
  if (p.ended) return;
  p.ended = true; p.endedAt = Date.now();
  for (const r of p.readers) r();
  p.timer = setTimeout(() => {
    const list = pipes.get(p.car) || [];
    const i = list.indexOf(p);
    if (i >= 0) list.splice(i, 1);
    if (!list.length) pipes.delete(p.car);
    drop(p);
  }, AFTER_END_MS);
  p.timer.unref?.();
}
function drop(p) { clearTimeout(p.timer); p.frags = []; p.init = []; p.bytes = 0; p.ended = true; for (const r of p.readers) r(); p.readers.clear(); }

// Split what arrives into whole top-level boxes: the init segment (ftyp, moov), then
// moof + mdat pairs, each kept as one piece with its times and whether it holds a keyframe.
function take(p, chunk) {
  if (p.dead || !chunk || !chunk.length) return;
  p.pend = p.pend.length ? Buffer.concat([p.pend, chunk]) : Buffer.from(chunk);
  while (p.pend.length >= 8) {
    let size = p.pend.readUInt32BE(0);
    if (size === 1) { if (p.pend.length < 16) return; size = Number(p.pend.readBigUInt64BE(8)); }
    if (size < 8) { p.dead = true; p.video = false; p.pend = Buffer.alloc(0); return; } // (not something we can follow)
    if (p.pend.length < size) return;
    const box = p.pend.subarray(0, size), type = box.toString('latin1', 4, 8);
    p.pend = p.pend.subarray(size);
    const out = p.demux.push(new Uint8Array(box.buffer, box.byteOffset, box.byteLength));
    if (out.tracks) { const ts = [...out.tracks.values()]; p.video = ts.some(t => t.kind === 'video' && t.supported); p.audio = ts.some(t => t.kind === 'audio' && t.supported); }
    if (p.video === false && !p.audio) { p.dead = true; p.init = []; p.pend = Buffer.alloc(0); return; } // (nothing in it a screen could show or play)
    if (type === 'ftyp' || type === 'moov') { p.init.push(Buffer.from(box)); continue; }
    if (type === 'moof') { p.moof = Buffer.from(box); continue; }
    if (type !== 'mdat' || !p.moof) continue;
    let t0 = Infinity, t1 = -Infinity, keyAt = null;
    const kind = p.video ? 'video' : 'audio'; // (a song: its sound's times; every piece of sound can be started on)
    for (const s of out.samples) {
      if (s.kind !== kind) continue;
      t0 = Math.min(t0, s.time); t1 = Math.max(t1, s.time + s.duration);
      if ((s.key || kind === 'audio') && keyAt === null) keyAt = s.time;
    }
    const buf = Buffer.concat([p.moof, box]);
    p.moof = null;
    if (t0 === Infinity) continue; // (a piece with no picture: nothing to start on, and the front shows nothing from it)
    p.frags.push({ seq: p.nextSeq++, t0, t1, keyAt, buf });
    p.bytes += buf.length;
    const head = t1;
    const st = remote.stateOf(p.car), front = st && st.sync && Number.isFinite(st.sync.t) ? st.sync.t : null;
    const old = (f) => front !== null && front <= head + 5 ? f.t1 < front - KEEP_BEHIND : head - f.t1 > KEEP_S; // (a place from another stream of the front's, far past this one: not this one's)
    while (p.frags.length > 1 && (p.bytes > KEEP_BYTES || old(p.frags[0]))) { p.bytes -= p.frags[0].buf.length; p.frags.shift(); p.seq0++; }
    for (const r of p.readers) r();
  }
}

/** Where a follower of `car` starts to show second `t`: the newest stream holding a keyframe
 * at or before it (and reaching past it, or still arriving). Null if none does. A video's stream, or with `audio`, a
 * song's (sound only), and with `item`, only that song's. */
export function find(car, t, { audio = false, item = '' } = {}) {
  const list = pipes.get(car) || [];
  for (let i = list.length - 1; i >= 0; i--) {
    const p = list[i];
    if ((audio ? p.video !== false || !p.audio : !p.video) || !p.init.length || !p.frags.length) continue;
    if (item && p.item !== item) continue;
    const last = p.frags[p.frags.length - 1];
    if (t > last.t1 + (p.ended ? 0.5 : 8)) continue; // (well past what it has: another stream)
    let k = -1;
    for (let j = 0; j < p.frags.length && p.frags[j].t0 <= t + 0.05; j++) if (p.frags[j].keyAt !== null && p.frags[j].keyAt <= t + 0.05) k = j;
    // (Just before the first keyframe kept, the start of a stream say, whose first picture is timed a little after 0: from that keyframe.)
    if (k < 0) { const j = p.frags.findIndex(x => x.keyAt !== null); if (j >= 0 && p.frags[j].keyAt - t < 1) k = j; }
    if (k >= 0) return { p, seq: p.frags[k].seq };
  }
  return null;
}

/** find(), waiting up to `ms` for the stream to come: a song from Spotify is a new stream at every skip, and arrives only
 * with its first sound, a second or more after the main screen asked for it (and said so). Null if it doesn't come, or
 * `gone()` says the follower no longer wants it. */
export async function soon(car, t, opts, ms, gone = () => false) {
  for (const end = Date.now() + ms; ; await new Promise(r => setTimeout(r, 100))) {
    const at = find(car, t, opts);
    if (at || Date.now() >= end || gone()) return at;
  }
}

/** Send a follower the stream from `at` (from find()), then each piece as it arrives. */
export function serve(at, req, res) {
  const { p } = at;
  let seq = at.seq, waiting = false;
  // (A live recording's sound (Spotify) is followed on its own seconds, which are the listener's: an episode's speed was
  // Spotify's, before it was recorded. The main screen's report is in the same seconds: public/phones.js `sync`.)
  const own = p.video === false && p.headers['x-realtime'] === '1' ? { 'x-speed': '1' } : {};
  res.status(200).set({ ...p.headers, ...own, 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' });
  const reader = req.watcher ? `w:${req.watcher.id}` : `c:${String((req.query && req.query.car) || '').slice(0, 64)}`; // (whose copy it is: the admin's Live view)
  for (const b of p.init) { res.write(b); copied(reader, b.length); }
  const pump = () => {
    if (res.destroyed || res.writableEnded) return done();
    if (seq < p.seq0) return finish(); // fell behind what is kept: it asks again where the front is
    while (seq < p.nextSeq) {
      const f = p.frags[seq - p.seq0];
      seq++;
      copied(reader, f.buf.length);
      if (!res.write(f.buf)) { if (!waiting) { waiting = true; res.once('drain', () => { waiting = false; pump(); }); } return; }
    }
    if (p.ended) finish();
  };
  const wake = () => { if (!waiting) pump(); };
  const done = () => p.readers.delete(wake);
  const finish = () => { done(); if (!res.writableEnded) res.end(); };
  p.readers.add(wake);
  req.on('close', done);
  pump();
}

// ---- Games ------------------------------------------------------------------------------
// A game (PC, PlayStation, Xbox Cloud) reaches the vehicle over its own WebSocket, as
// [1][flags][access unit] video, [2][Opus] sound and text events (lib/games/relay.js). What
// the server sends the front is copied to each screen watching it: the picture only (the
// front has the sound), from a keyframe on, with the parameter sets the console sent at the
// start. A watcher's controller is never passed on: it can only ask for a keyframe. (Unless it may play: then
// the controller last moved has the game, and the game's rumble goes to that screen; the moment it may no longer
// play, or goes, the game and its rumble go back to the front.)
// (GeForce NOW can't be watched: its picture goes from NVIDIA straight to the vehicle.)
const games = new Map(); // carId -> {ws, info: Map(t -> text), params, hevc, watchers: Set}

const nalTypes = (au, hevc) => {
  const out = [];
  for (let i = 0; i + 3 < au.length && out.length < 64; i++) if (au[i] === 0 && au[i + 1] === 0 && au[i + 2] === 1) { out.push(hevc ? (au[i + 3] >> 1) & 0x3f : au[i + 3] & 0x1f); i += 2; }
  return out;
};
const askKey = (g) => { const now = Date.now(); if (now - (g.keyAt || 0) < 1000) return; g.keyAt = now; try { g.ws.emit('message', Buffer.from('{"cmd":"idr"}'), false); } catch {} };

/** The front's game socket (`car` from its address): what it is sent is copied to watchers. */
export function tapGame(car, ws) {
  const cw = remote.carWhoOf(car), w = who.ctx();
  if (!car || !cw || !w || cw.uid !== w.uid) return;
  const g = { ws, info: new Map(), params: null, hevc: false, watchers: new Set(), padFrom: 'front', padAt: 0, padBy: null, rumble: null };
  games.set(car, g);
  // Two controllers on one game (one in front, one in the back): each sends its whole state
  // all the time, idle or not. The one last moved has the game; the other's idle states are
  // let go, so they don't undo what the first is doing. Moving the other one takes it over.
  const emit = ws.emit.bind(ws);
  ws.emit = (ev, data, isBinary, ...rest) => {
    if (ev === 'message' && isBinary && isPad(data) && !padTurn(g, 'front', data)) return false;
    return emit(ev, data, isBinary, ...rest);
  };
  g.toGame = (data) => emit('message', data, true);
  const send = ws.send.bind(ws);
  g.toFront = (text) => { try { send(text); } catch {} };
  ws.send = (data, ...rest) => {
    try {
      if (typeof data === 'string') {
        if (/^\{"t":"rumble"/.test(data)) { g.rumble = data; const to = rumbleTo(g); if (to) { try { to.send(data); } catch {} return; } return send(data, ...rest); } // (the controller in the game vibrates: see rumbleTo)
        const m = JSON.parse(data);
        if (m.t === 'starting' || m.t === 'video') g.hevc = m.codec === 'h265';
        if (['starting', 'video', 'audio', 'connected'].includes(m.t)) g.info.set(m.t, data);
        // (the codec can change as the game goes: a smaller picture made by the server is H.264, lib/games/relay.js)
        if (m.t === 'video') g.params = null;
        if (m.t === 'quit' || m.t === 'video') for (const x of g.watchers) { try { x.send(data); } catch {} }
      } else if (Buffer.isBuffer(data) && data[0] === 1) {
        const au = data.subarray(2), types = nalTypes(au, g.hevc);
        const param = (t) => g.hevc ? t >= 32 && t <= 34 : t === 7 || t === 8, pic = (t) => g.hevc ? t < 32 : t >= 1 && t <= 5;
        if (types.some(param) && !types.some(pic)) g.params = Buffer.from(data);
        const key = isKeyframe(au, g.hevc);
        if (key) g.lastKey = data; // (the newest keyframe, kept by reference: a still of the game for the picker, still())
        for (const x of g.watchers) {
          if (x.readyState !== 1) continue;
          if (x.bufferedAmount > 1.5e6) { x.needKey = true; askKey(g); continue; } // (falling behind: drop to the next keyframe)
          if (x.needKey) { if (!key) continue; x.needKey = false; if (g.params) x.send(g.params, { binary: true }); }
          x.send(data, { binary: true });
        }
      }
    } catch {}
    return send(data, ...rest);
  };
  ws.on('close', () => { if (games.get(car) === g) games.delete(car); for (const x of g.watchers) { try { x.close(1000); } catch {} } });
}

// A controller's state: [1][buttons u32][l2][r2][lx ly rx ry i16], little-endian.
const isPad = (d) => d && d.length === 17 && d[0] === 1;
const idle = (d) => d.readUInt32LE(1) === 0 && d[5] < 8 && d[6] < 8 && [7, 9, 11, 13].every(o => Math.abs(d.readInt16LE(o)) < 6000);
function padTurn(g, from, d, by = null) {
  if (!idle(d)) {
    const was = rumbleTo(g);
    g.padFrom = from; g.padBy = by; g.padAt = Date.now();
    if (rumbleTo(g) !== was) rumbleHandOver(g, was);
    return true;
  }
  return g.padFrom === from; // (idle: only from the one that has the game, so its letting go gets through)
}

// Rumble goes to the screen whose controller has the game: the watcher that last moved its controller, while it is
// there; otherwise the front. rumbleTo: that watcher's socket, or null for the front.
function rumbleTo(g) {
  return g.padFrom === 'rear' && g.padBy && g.padBy.readyState === 1 && g.watchers.has(g.padBy) ? g.padBy : null;
}
const STILL = '{"t":"rumble","l":0,"r":0,"lt":0,"rt":0}';
const rumbling = (g) => { try { const m = JSON.parse(g.rumble || '{}'); return [m.l, m.r, m.lt, m.rt].some(v => Number(v) > 0); } catch { return false; } };
// The game changing hands while a rumble is held: it stops on the one that had it, and goes on in the one that has it now.
function rumbleHandOver(g, was) {
  if (!rumbling(g)) return;
  const to = (x, text) => { if (!x) g.toFront(text); else if (x.readyState === 1) { try { x.send(text); } catch {} } };
  to(was, STILL);
  to(rumbleTo(g), g.rumble);
}
// A watcher that has the game and may no longer play (its level dropped below Control), or has gone: the game goes back to
// the front at once. Its rumble stops there and goes on in front; the front's controller is in charge again, idle or not.
function giveBack(g, ws) {
  if (g.padFrom !== 'rear' || g.padBy !== ws) return;
  g.padFrom = 'front'; g.padBy = null; g.padAt = Date.now();
  if (ws.readyState === 1) { try { ws.send(STILL); } catch {} }
  if (rumbling(g)) g.toFront(g.rumble);
}
// A following screen's level changed: the watcher holding this main screen's game, if it may no longer play, gives it back.
remote.onLevel((lead) => {
  const g = games.get(lead);
  if (g && g.padFrom === 'rear' && g.padBy && g.padBy.mayPlay && !g.padBy.mayPlay()) giveBack(g, g.padBy);
});

/** A screen watching the front's game (`lead`). False when no game is being played there.
 * `canPlay()`: whether its controller (and, for a PC, its keyboard and mouse) reaches the game now. */
export function watchGame(lead, ws, canPlay = () => false) {
  const g = games.get(lead);
  if (!g) return false;
  for (const text of g.info.values()) ws.send(text);
  ws.needKey = true;
  ws.mayPlay = canPlay; // (asked again when a following screen's level changes: remote.onLevel above)
  g.watchers.add(ws);
  askKey(g);
  ws.on('message', (data, isBinary) => {
    if (!isBinary) { if (/"cmd":"idr"/.test(String(data))) { ws.needKey = true; askKey(g); } return; } // (nothing else it says reaches the game: not stop, not quit)
    if (!canPlay()) { giveBack(g, ws); return; } // (however it came to lose it)
    if (!g.toGame) return;
    const d = Buffer.from(data);
    if (isPad(d)) { if (padTurn(g, 'rear', d, ws)) g.toGame(d); }
    else if (d[0] >= 3 && d[0] <= 8) g.toGame(d); // (a PC's keyboard, mouse and typed text)
  });
  ws.on('close', () => { g.watchers.delete(ws); giveBack(g, ws); });
  return true;
}

// ---- A still of what a screen plays (the picker: public/follow.js) ------------------------------------------------
// One frame, as wide as it plays up to 1280 px (the picker can fill the screen with it), as a JPEG: from the newest piece of the screen's stream that holds a keyframe (a game's:
// its newest keyframe, after the parameter sets). Made only when a picker asks (GET /api/car/still), from what is kept here
// already: nothing is asked of the source and nothing is added to the main screen's own stream. Kept 3 s, so pickers open
// on several screens make one a main screen every 3 s at most. Null when there is nothing to take it from yet.
const STILL_MS = 3000, STILL_W = 1280, STILL_WAIT_MS = 5000;
const stills = new Map(); // carId -> {at, jpg, p}
export const stillStats = { made: 0, failed: 0, ms: 0, bytes: 0 }; // (what the stills cost, for the tests and measuring)
export function still(car) {
  const now = Date.now();
  for (const [k, v] of stills) if (!v.p && now - v.at > 60e3) stills.delete(k);
  const s = stills.get(car);
  if (s && (s.p || now - s.at < STILL_MS)) return s.p || Promise.resolve(s.jpg);
  const src = stillSource(car);
  if (!src) return Promise.resolve(null);
  const e = { at: now, jpg: null, p: null };
  e.p = grab(src).then((jpg) => { e.jpg = jpg; e.p = null; e.at = Date.now(); return jpg; });
  stills.set(car, e);
  return e.p;
}
function stillSource(car) {
  const list = pipes.get(car) || [];
  for (let i = list.length - 1; i >= 0; i--) {
    const p = list[i];
    if (!p.video || !p.init.length) continue;
    for (let j = p.frags.length - 1; j >= 0; j--) if (p.frags[j].keyAt !== null) return { args: ['-f', 'mp4'], body: Buffer.concat([...p.init, p.frags[j].buf]) };
  }
  const g = games.get(car);
  if (g && g.lastKey) return { args: ['-f', g.hevc ? 'hevc' : 'h264'], body: Buffer.concat([g.params ? g.params.subarray(2) : Buffer.alloc(0), g.lastKey.subarray(2)]) };
  return null;
}
function grab(src) {
  const t0 = Date.now();
  return new Promise((resolve) => {
    const out = [];
    let done = false, t = null;
    const end = (v) => { if (done) return; done = true; clearTimeout(t); stillStats[v ? 'made' : 'failed']++; stillStats.ms += Date.now() - t0; if (v) stillStats.bytes += v.length; resolve(v); };
    let ff;
    try { ff = spawn(settings.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-threads', '1', ...src.args, '-i', 'pipe:0', '-frames:v', '1', '-vf', `scale='min(${STILL_W},iw)':-2:flags=bilinear,format=yuvj420p`, '-q:v', '5', '-f', 'image2', '-c:v', 'mjpeg', 'pipe:1'], { stdio: ['pipe', 'pipe', 'ignore'] }); }
    catch { end(null); return; }
    t = setTimeout(() => { try { ff.kill('SIGKILL'); } catch {} end(null); }, STILL_WAIT_MS);
    ff.stdout.on('data', (c) => out.push(c));
    ff.on('error', () => end(null));
    ff.on('close', (code) => { const b = Buffer.concat(out); end(code === 0 && b.length > 100 && b[0] === 0xFF && b[1] === 0xD8 ? b : null); });
    ff.stdin.on('error', () => {});
    ff.stdin.end(src.body);
  });
}

/** The streams going out to vehicle screens now and those that ended in the last few minutes (the admin's Live view): for
 *  each, the screen it goes to, what it is, how it is sent (its X-Video: 'copy', 'transcode:<encoder>', 'transcode:plex',
 *  'audio', '<service>:<encoder>' from a hidden browser), its picture's height, when it began and its meter. */
export function streams() {
  const out = [];
  for (const [car, list] of pipes) for (const p of list) if (p.meter) out.push({ id: p.id, car, item: p.item, mode: String(p.headers['x-video'] || ''), height: Number(p.headers['x-height']) || 0,
    live: p.headers['x-live'] === '1', at: p.at, ended: p.ended, endedAt: p.endedAt, followers: p.readers.size, meter: p.meter });
  return out;
}

// For the tests.
export const _pipes = pipes, _games = games;
