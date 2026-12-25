// The splitter (lib/mirror.js): a stream the server sends a vehicle is kept in pieces as it
// goes out, and a follower joins it at a keyframe at or before the moment asked for.
//   node test/mirror-test.mjs   (needs ffmpeg on PATH, with libx264)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';

process.env.CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tesflix-mirror-'));
const config = await import('../lib/config.js');
config.load();
const remote = await import('../lib/remote.js');
const who = await import('../lib/who.js');
const mirror = await import('../lib/mirror.js');
const { buildArgs } = await import('../lib/ffmpeg-args.js');
const { Fmp4Demuxer } = await import('../public/fmp4.js');

let failed = 0;
const ok = (cond, what) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}`); if (!cond) failed++; };

const CAR = 'car-mirror-001';
remote.claimCar(CAR, who.OWNER);

// The vehicle's stream: 20 s of test picture and sound, as the server makes it.
function stream(car, audioOnly = false, params = undefined) {
  const args = audioOnly // (a song: sound only, as the server sends one)
    ? buildArgs({ input: 'sine=frequency=330:sample_rate=48000', inputFormat: 'lavfi', start: 0, duration: 20, audioOnly: true })
    : buildArgs({ input: 'testsrc2=size=640x360:rate=30', inputFormat: 'lavfi', extraInputs: [{ input: 'sine=frequency=330:sample_rate=48000', inputFormat: 'lavfi' }], start: 0, duration: 20, audioOnly, maxHeight: 360, maxKbps: 1500, encoder: 'libx264' });
  const ff = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'ignore'] });
  const res = Object.assign(new EventEmitter(), { getHeaders: () => ({ 'content-type': 'video/mp4', 'x-duration': '20', 'x-live': '0', 'cache-control': 'no-store' }) });
  return new Promise((resolve) => {
    ff.stdout.once('data', (chunk) => { mirror.tap({ query: { car }, params }, res, chunk, ff.stdout); });
    ff.on('close', () => setTimeout(resolve, 50));
  });
}

// A follower's answer, read back with the car's own demuxer.
function follow(at) {
  const out = { headers: null, chunks: [], ended: false };
  const res = Object.assign(new EventEmitter(), {
    destroyed: false, writableEnded: false,
    status() { return res; }, set(h) { out.headers = h; return res; },
    write(b) { out.chunks.push(b); return true; }, end() { res.writableEnded = true; out.ended = true; },
  });
  mirror.serve(at, new EventEmitter(), res);
  const d = new Fmp4Demuxer(), samples = [];
  let tracks = null;
  for (const c of out.chunks) { const r = d.push(new Uint8Array(c)); if (r.tracks) tracks = r.tracks; samples.push(...r.samples); }
  return { ...out, tracks, video: samples.filter(s => s.kind === 'video') };
}

await who.run(who.OWNER, () => stream(CAR));
const at = mirror.find(CAR, 10);
ok(!!at, 'a moment in the stream is found');
const f = follow(at);
ok(f.tracks && [...f.tracks.values()].some(t => t.kind === 'video'), 'the follower gets the init segment first');
ok(f.video.length && f.video[0].key, 'its first picture is a keyframe');
ok(f.video[0].time <= 10.05 && f.video[0].time > 7, `…at or just before the moment asked for (${f.video[0].time.toFixed(2)} s)`);
ok(f.video[f.video.length - 1].time > 19.5, 'it goes on to the end of what was sent');
ok(f.ended, 'the stream had ended, so the answer ends too');
ok(f.headers && f.headers['x-duration'] === '20' && f.headers['content-type'] === 'video/mp4', 'the stream’s own headers are passed on');
ok(mirror.find(CAR, 0.0) && mirror.find(CAR, 0.0).seq === 0, 'the very start can be joined');
ok(!mirror.find(CAR, 60), 'a moment well past the stream isn’t found');
ok(!mirror.find('car-nobody-001', 5), 'another vehicle has nothing');
// A still for the picker (GET /api/car/still): one JPEG from the newest keyframe kept, made once in 3 s.
{
  const t0 = Date.now(), jpg = await mirror.still(CAR), ms = Date.now() - t0;
  const w = jpg && jpg.length > 4 ? (() => { for (let i = 2; i + 9 < jpg.length;) { if (jpg[i] !== 0xFF) { i++; continue; } const m = jpg[i + 1]; if (m >= 0xC0 && m <= 0xC3) return jpg.readUInt16BE(i + 7); i += 2 + jpg.readUInt16BE(i + 2); } return 0; })() : 0;
  ok(jpg && jpg[0] === 0xFF && jpg[1] === 0xD8 && w === 640, `a still of what the screen plays: a JPEG as wide as it plays, ${w} px (${jpg ? jpg.length : 0} bytes, ${ms} ms)`);
  const t1 = Date.now(), again = await mirror.still(CAR);
  ok(again === jpg && Date.now() - t1 < 20 && mirror.stillStats.made === 1, '…asked again within 3 s: the same one, nothing made');
  ok(await mirror.still('car-nobody-001') === null, '…a screen with nothing kept has none');
}

// Someone else's vehicle id: their stream isn't kept under it.
const OTHER = 'car-mirror-002';
remote.claimCar(OTHER, { role: 'friend', uid: 'jamie' });
await who.run(who.OWNER, () => stream(OTHER));
ok(!mirror.find(OTHER, 5), 'a stream isn’t kept for a vehicle that belongs to someone else');

// Sound only (music): kept too, for a following screen that turns its sound on; never given to a film's follower.
const SONG = 'car-mirror-003';
remote.claimCar(SONG, who.OWNER);
await who.run(who.OWNER, () => stream(SONG, true, { sk: 'ytmusic', id: 'tr.song1' }));
ok(!mirror.find(SONG, 5), 'a song isn’t given to a film’s follower');
{
  const at = mirror.find(SONG, 10, { audio: true, item: 'ytmusic/tr.song1' });
  ok(!!at && at.p.audio && at.p.video === false, 'a song is kept, as sound');
  const f = at && at.p.frags.find(x => x.seq === at.seq);
  ok(f && f.t0 <= 10 + 0.05 && f.t1 > 10 - 0.05 && f.keyAt === f.t0, `a follower joins at the piece of sound holding the moment asked for (${f && f.t0.toFixed(2)}–${f && f.t1.toFixed(2)} s for 10 s)`);
  const got = at && follow(at);
  const snd = got ? [] : null;
  if (got) { const d = new Fmp4Demuxer(); for (const c of got.chunks) snd.push(...d.push(new Uint8Array(c)).samples.filter(s => s.kind === 'audio')); }
  ok(snd && snd.length && snd[0].time <= 10.05 && snd[0].time > 9 && snd[snd.length - 1].time > 19.5, `…and is sent the song from there to its end (${snd && snd.length ? `${snd[0].time.toFixed(2)} to ${snd[snd.length - 1].time.toFixed(2)} s` : 'nothing'})`);
  ok(!mirror.find(SONG, 10, { audio: true, item: 'ytmusic/tr.other' }), 'another song (the next, arriving early for a gapless start) isn’t taken for it');
  ok(!mirror.find(CAR, 10, { audio: true }), 'a film’s stream isn’t given as a song');
  ok(await mirror.still(SONG) === null, 'a song has no still');
}

// A Spotify song (lib/spotify.js stream): the recording's sound made as the server makes it, its own headers (real time,
// an episode's speed), kept by song; a follower waiting for it gets it as it comes; it is followed at its own seconds.
// (Made in real time (-re), as a recording is, and read from its first byte, as lib/spotify.js reads it. Read late, a
// stream that had already ended was lost: Node throws away what an exited child wrote if nobody was reading it yet, which
// the image's quicker ffmpeg hit, 2026-12-09. Each check below goes on if the one before failed.)
const SPOT = 'car-mirror-004';
remote.claimCar(SPOT, who.OWNER);
{
  const waiting = mirror.soon(SPOT, 0, { audio: true, item: 'spotify/tr.song2' }, 8000);
  const t0 = Date.now();
  const ff = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-re', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100', '-t', '1.5',
    '-c:a', 'aac', '-b:a', '320k', '-ar', '48000', '-output_ts_offset', '0.000', '-avoid_negative_ts', 'disabled', '-f', 'mp4', '-movflags', '+empty_moov+default_base_moof+frag_discont', '-frag_duration', '100000', 'pipe:1'], { stdio: ['ignore', 'pipe', 'ignore'] });
  const closed = new Promise(r => { ff.on('close', () => setTimeout(r, 50)); ff.on('error', r); });
  const res = Object.assign(new EventEmitter(), { getHeaders: () => ({ 'content-type': 'video/mp4', 'x-duration': '200', 'x-video': 'audio', 'x-live': '0', 'x-realtime': '1', 'x-speed': '1.5' }) });
  ff.stdout.once('data', (chunk) => who.run(who.OWNER, () => mirror.tap({ query: { car: SPOT }, params: { sk: 'spotify', id: 'tr.song2' } }, res, chunk, ff.stdout)));
  const at = await waiting;
  ok(!!at && at.p.item === 'spotify/tr.song2', `a follower asking before the song’s stream has come waits for it, and gets it as it comes (${Date.now() - t0} ms)`);
  await closed;
  const from = mirror.find(SPOT, 1, { audio: true, item: 'spotify/tr.song2' }), got = from ? follow(from) : null;
  ok(!!got && !!got.headers && got.headers['x-realtime'] === '1' && got.headers['x-speed'] === '1', 'a live recording is served at its own seconds (x-speed 1: an episode’s speed was Spotify’s, before it was recorded)');
  const tq = Date.now(), none = await mirror.soon(SPOT, 0, { audio: true, item: 'spotify/tr.never' }, 400);
  ok(none === null && Date.now() - tq >= 350, '…a song whose stream never comes: nothing, after the wait');
  const tg = Date.now(), gone = await mirror.soon(SPOT, 0, { audio: true, item: 'spotify/tr.never' }, 5000, () => Date.now() - tg > 150);
  ok(gone === null && Date.now() - tg < 1000, '…nor once the follower has gone, or may no longer follow');
}

// ---- Games: the front's game socket, copied to a watcher --------------------------------
const fakeWs = () => { const w = Object.assign(new EventEmitter(), { readyState: 1, bufferedAmount: 0, got: [], closed: null }); w.send = (d) => { w.got.push(d); }; w.close = (c) => { w.closed = c; w.emit('close'); }; return w; };
const nal = (type) => Buffer.from([0, 0, 0, 1, type, 0xAA, 0xBB]);
const vid = (...nals) => Buffer.concat([Buffer.from([1, 0]), ...nals]);
const GCAR = 'car-game-0001', REAR = 'car-game-rear1';
remote.claimCar(GCAR, who.OWNER);
const carWs = fakeWs();
const asked = [];
carWs.on('message', (d, bin) => { if (!bin) asked.push(String(d)); });
who.run(who.OWNER, () => mirror.tapGame(GCAR, carWs));
carWs.send(JSON.stringify({ t: 'starting', codec: 'h264', height: 1080, fps: 60 }));
carWs.send(vid(nal(7), nal(8)));           // the console's parameter sets, on their own
carWs.send(vid(nal(5)));                   // a keyframe
carWs.send(vid(nal(1)));                   // a picture built on it
ok(carWs.got.length === 4, 'the front still gets everything');
const watcher = fakeWs();
ok(mirror.watchGame(GCAR, watcher), 'a screen can watch the front’s game');
ok(watcher.got.length === 1 && JSON.parse(watcher.got[0]).t === 'starting', '…it is told how the game is made');
ok(asked.some(a => a.includes('idr')), '…and a keyframe is asked for on its behalf');
ok(mirror._games.get(GCAR).lastKey && mirror._games.get(GCAR).lastKey.equals(vid(nal(5))), 'the newest keyframe is kept for a still (by reference: nothing copied)');
carWs.send(vid(nal(1)));
ok(watcher.got.length === 1, 'nothing before a keyframe');
carWs.send(Buffer.concat([Buffer.from([2]), Buffer.from([1, 2, 3])]));
ok(watcher.got.length === 1, 'no sound (the front has it)');
carWs.send(vid(nal(5)));
ok(watcher.got.length === 3 && watcher.got[1].equals(vid(nal(7), nal(8))) && watcher.got[2].equals(vid(nal(5))), 'from a keyframe: the parameter sets first, then the picture');
carWs.send(vid(nal(1)));
ok(watcher.got.length === 4, '…and what follows it');
const before = asked.length;
watcher.emit('message', Buffer.from(new Uint8Array(17)), true);
watcher.emit('message', Buffer.from('{"cmd":"stop"}'), false);
ok(asked.length === before, 'the watcher’s controller and commands never reach the game');
// The rear's controller, allowed: into the game, the last moved controller in charge.
const pad = (buttons) => { const b = Buffer.alloc(17); b[0] = 1; b.writeUInt32LE(buttons, 1); return b; };
const toGame = [];
carWs.on('message', (d, bin) => { if (bin) toGame.push(Buffer.from(d)); });
let allowed = false;
const player2 = fakeWs();
mirror.watchGame(GCAR, player2, () => allowed);
player2.emit('message', pad(1), true);
ok(toGame.length === 0, 'at “watch”, the rear’s controller doesn’t reach the game');
allowed = true;
player2.emit('message', pad(1), true);
ok(toGame.length === 1 && toGame[0].readUInt32LE(1) === 1, 'allowed, it does');
carWs.emit('message', pad(0), true);
ok(toGame.length === 1, 'the front’s idle controller doesn’t undo the rear’s button');
player2.emit('message', pad(0), true);
ok(toGame.length === 2, 'the rear letting go gets through');
carWs.emit('message', pad(4), true);
player2.emit('message', pad(0), true);
ok(toGame.length === 3 && toGame[2].readUInt32LE(1) === 4, 'the front moving takes the game over, and the rear’s idle state is let go');
player2.emit('message', Buffer.from([5, 1, 0, 2, 0, 0, 0, 0, 0]), true);
ok(toGame.length === 4 && toGame[3][0] === 5, 'a PC’s mouse from the rear gets through');
player2.emit('message', Buffer.from('{"cmd":"quit"}'), false);
ok(!asked.some(a => a.includes('quit')), '…but never a command to quit');
// Rumble goes to the screen whose controller has the game.
const rumbles = (w) => w.got.filter(x => typeof x === 'string' && x.startsWith('{"t":"rumble"')).map(x => JSON.parse(x));
const R1 = '{"t":"rumble","l":100,"r":50}', R2 = '{"t":"rumble","l":200,"r":0,"lt":10,"rt":0}';
carWs.send(R1);
ok(rumbles(carWs).length === 1 && rumbles(carWs)[0].l === 100 && !rumbles(player2).length && !rumbles(watcher).length, 'rumble: the front has the game: the front’s controller vibrates');
player2.emit('message', pad(1), true);
ok(rumbles(carWs).length === 2 && rumbles(carWs)[1].l === 0 && rumbles(carWs)[1].r === 0 && rumbles(player2).length === 1 && rumbles(player2)[0].l === 100, 'rumble: the rear takes the game: it stops in front and goes on in the rear');
carWs.send(R2);
ok(rumbles(carWs).length === 2 && rumbles(player2).length === 2 && rumbles(player2)[1].l === 200 && rumbles(player2)[1].lt === 10 && !rumbles(watcher).length, 'rumble: the rear has the game: only its screen gets it (not the front, not a screen only watching)');
player2.emit('message', pad(0), true); // (the rear letting go: it still has the game)
carWs.send('{"t":"rumble","l":0,"r":0}');
ok(rumbles(player2).length === 3 && rumbles(player2)[2].l === 0 && rumbles(carWs).length === 2, 'rumble: …and its stop');
carWs.emit('message', pad(4), true);
ok(rumbles(carWs).length === 2, 'rumble: the front taking the game back with nothing held: nothing sent');
carWs.send(R1);
player2.emit('message', pad(1), true);
ok(rumbles(player2).length === 4 && rumbles(player2)[3].l === 100 && rumbles(carWs).length === 4 && rumbles(carWs)[3].l === 0, 'rumble: taken again while it rumbles: handed over');
player2.close(1000);
ok(rumbles(carWs).length === 5 && rumbles(carWs)[4].l === 100, 'rumble: the rear screen leaving while it has the game: the front carries the rumble on');
const gone = rumbles(player2).length;
carWs.send(R2);
ok(rumbles(carWs).length === 6 && rumbles(carWs)[5].l === 200 && rumbles(player2).length === gone, 'rumble: …and gets what follows');
const G = mirror._games.get(GCAR);
ok(G.padFrom === 'front' && G.padBy === null, 'the rear screen that had the game gone: the game is the front’s again');
const sentBefore = toGame.length;
carWs.emit('message', pad(0), true);
ok(toGame.length === sentBefore + 1 && toGame.at(-1).readUInt32LE(1) === 0, '…so its idle state gets through (nothing the rear held stays held)');

// The rear screen's level dropping below Control while it has the game: the game and its rumble go back to the front at once.
{
  const req = () => Object.assign(new EventEmitter(), { headers: {}, socket: {} });
  const res = () => { const r = {}; r.status = () => r; r.set = () => r; r.flushHeaders = () => {}; r.write = () => true; r.json = () => r; r.end = () => {}; return r; };
  const open = (id, info) => { const q = req(); remote.screenStream(q, res(), id, info); return q; };
  remote.claimCar(REAR, who.OWNER);
  const fq = open(GCAR, { ip: '10.9.9.1', screen: 'f' }), rq = open(REAR, { ip: '10.9.9.1', screen: 'r', rear: true });
  remote.setState(REAR, { view: 'browse' });
  remote.setState(GCAR, { view: 'game', kind: 'ps', title: 'A game' });
  remote.askToFollow(REAR, GCAR, '10.9.9.1');
  remote.answerAsk(GCAR, REAR, true);
  remote.setFollowerLevel(GCAR, REAR, 'control');
  const p3 = fakeWs();
  mirror.watchGame(GCAR, p3, () => remote.leadOf(REAR) === GCAR && remote.levelOf(GCAR, REAR) !== 'watch'); // (as server.js asks)
  ok(remote.leadOf(REAR) === GCAR && remote.levelOf(GCAR, REAR) === 'control', '(a rear screen following the game, at Control)');
  carWs.send(R1);
  p3.emit('message', pad(2), true);
  ok(G.padFrom === 'rear' && G.padBy === p3 && rumbles(p3).length === 1 && rumbles(p3)[0].l === 100, 'level: at Control it takes the game, and its rumble');
  const front0 = rumbles(carWs).length, sent0 = toGame.length;
  remote.setFollowerLevel(GCAR, REAR, 'control');
  ok(G.padBy === p3 && rumbles(p3).length === 1, 'level: set again to Control: it keeps the game');
  remote.setFollowerLevel(GCAR, REAR, 'watch');
  ok(G.padFrom === 'front' && G.padBy === null, 'level: dropped to Watch: the game is the front’s at once (before the rear sends anything)');
  ok(rumbles(p3).length === 2 && rumbles(p3)[1].l === 0 && rumbles(p3)[1].r === 0, 'level: …the rear’s controller stops');
  ok(rumbles(carWs).length === front0 + 1 && rumbles(carWs).at(-1).l === 100, 'level: …and the front’s carries the rumble on');
  carWs.send(R2);
  ok(rumbles(carWs).at(-1).l === 200 && rumbles(p3).length === 2, 'level: what follows goes to the front only');
  p3.emit('message', pad(2), true);
  ok(toGame.length === sent0 && G.padFrom === 'front', 'level: the rear’s controller no longer reaches the game');
  carWs.emit('message', pad(0), true);
  ok(toGame.length === sent0 + 1, 'level: the front’s idle state gets through');
  // However it comes to lose it (here, without a level change heard): seen at its next message.
  let may = true;
  const p4 = fakeWs();
  mirror.watchGame(GCAR, p4, () => may);
  carWs.send(R1);
  p4.emit('message', pad(1), true);
  ok(G.padBy === p4 && rumbles(p4).at(-1).l === 100, 'a watcher that may play takes the game');
  may = false;
  const front1 = rumbles(carWs).length;
  p4.emit('message', pad(1), true);
  ok(G.padFrom === 'front' && G.padBy === null && rumbles(p4).at(-1).l === 0 && rumbles(carWs).length === front1 + 1 && rumbles(carWs).at(-1).l === 100, '…and gives it back, with its rumble, the moment it may not');
  carWs.send('{"t":"rumble","l":0,"r":0}');
  p3.close(1000); p4.close(1000);
  fq.emit('close'); rq.emit('close');
}

carWs.send(JSON.stringify({ t: 'quit', error: false }));
ok(JSON.parse(watcher.got[watcher.got.length - 1]).t === 'quit', 'the game ending is passed on');
carWs.emit('close');
ok(watcher.closed === 1000 && !mirror.watchGame(GCAR, fakeWs()), 'the front’s socket closing ends the watching');
const strangerWs = fakeWs();
who.run(who.make('friend', 'jamie', null), () => mirror.tapGame(GCAR, strangerWs));
ok(!mirror._games.has(GCAR), 'another person’s game isn’t kept under this vehicle');

fs.rmSync(process.env.CONFIG_DIR, { recursive: true, force: true });
console.log(failed ? `mirror: ${failed} failed` : 'mirror: all good');
process.exit(failed ? 1 : 0);
