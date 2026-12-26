// The rear screen following with sound (public/player.js): the speed that closes a difference
// from the front, what is done at each size of difference, the volume slider's off and on (and the main screen's, with its
// boost: public/lift.js), and the audio clock's place staying whole through a new speed and a move.
// Usage: node test/follow-sound-test.mjs   (part of npm test)
import { followTrim, followHow, followVolume, followPlace, followSongKey, streamSecond, soundHeard, recordedFrom, startNeed, pictureDry, dryWhy, filmShift, Player, TRIM_MAX, FOLLOW_VOL_MIN, _FollowClock, soundCapable, aacPlayable, copySound, BOOST_MAX as PLAYER_BOOST_MAX } from '../public/player.js';
import { topStep } from '../public/util.js';
import { BOOST_MAX, LIFT_SNAP, LIFT_TOP, LIFTS_KEPT, boostIn, gainOf, keepLift, liftAt, liftFor, liftHeard, liftLevel, liftOf, liftSource } from '../public/lift.js';

let failed = 0;
const ok = (cond, what) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}`); if (!cond) failed++; };
const near = (a, b, e = 1e-9) => Math.abs(a - b) <= e;

// ---- Drift to speed ----
ok(followTrim(0) === 1 && followTrim(0.003) === 1 && followTrim(-0.0039) === 1, 'within 4 ms: its own speed');
ok(near(followTrim(0.01), 1.001) && near(followTrim(-0.01), 0.999), '10 ms: 0.1 % (closed in about 10 s)');
ok(followTrim(0.05) === 1 + TRIM_MAX && followTrim(-0.05) === 1 - TRIM_MAX, 'never past ±0.3 %');
ok(TRIM_MAX === 0.003, 'the limit is 0.3 %');
ok(followTrim(NaN) === 1 && followTrim(Infinity) === 1, 'no number: its own speed');
ok(followTrim(0.02) > 1, 'the front ahead: the sound runs faster');
let worst = 0;
for (let d = -0.06; d <= 0.06; d += 0.0005) worst = Math.max(worst, Math.abs(followTrim(d) - 1));
ok(worst <= TRIM_MAX + 1e-12, 'nothing in ±60 ms goes past the limit');

ok(followHow(0.059) === 'trim' && followHow(-0.059) === 'trim', 'under 60 ms: trimmed');
ok(followHow(0.061) === 'anchor' && followHow(-2.9) === 'anchor', '60 ms to 3 s: moved with a fade');
ok(followHow(3.01) === 'jump' && followHow(-4) === 'jump', 'past 3 s: jumps');

// ---- Where the main screen is (a film's or a song's: the same report) ----
ok(followPlace({ t: 100, playing: true, rate: 1, at: 5000 }, 7500).t === 102.5, 'playing: its place moves on by the time since it said (2.5 s)');
ok(followPlace({ t: 100, playing: false, rate: 1, at: 5000 }, 9000).t === 100, 'paused: it stays');
ok(followPlace({ t: 10, playing: true, rate: 1.5, at: 0 }, 2000).t === 13, 'at 1.5×: 2 s on is 3 s of the song');
ok(followPlace({ t: 10, playing: true, rate: 1, at: 5000 }, 4825).t === 9.825, 'a report from the future (clocks a little apart): counted back, not held (held, the picture stood still after every report)');
ok(followPlace(null, 1) === null && followPlace({ t: NaN, at: 1 }, 1) === null && followPlace({ t: 1 }, 1) === null, 'no report, or no time in it: nothing to follow');

// ---- The volume slider ----
ok(followVolume(70, false, true) === 70, 'off, touched at 70 %: on at 70 %');
ok(followVolume(3, false, true) === FOLLOW_VOL_MIN && followVolume(0, false, true) === 20, 'off, touched near the bottom: on at 20 %');
ok(followVolume(12, true, false) === 12, 'on, dragged to 12 %: 12 %');
ok(followVolume(5, true, false) === 0 && followVolume(0, true, false) === 0, 'on, dragged to the bottom: off');
ok(followVolume(2, true, true) === 0, 'on, touched at the bottom: off');
ok(followVolume(140, true, false) === 100 && followVolume(-5, true, false) === 0, 'kept to 0–100');
ok(followVolume(40, false, false) === 40, 'off at the bottom and dragged up again in the same touch: on');

// ---- The main screen's slider, with its boost (public/lift.js) ----
ok(BOOST_MAX === 4 && LIFT_TOP === 400 && PLAYER_BOOST_MAX === BOOST_MAX, 'the boost goes up to 400 % (+12 dB), the same number the player keeps to');
ok(liftAt(0) === 0 && liftAt(50) === 0.25 && liftAt(100) === 0.5 && liftAt(250) === 0.75 && liftAt(400) === 1, 'muted at the foot, 100 % at the middle mark, 400 % at the top, even steps each side');
ok(liftOf(0) === 0 && liftOf(0.25) === 50 && liftOf(1) === 400 && near(liftOf(0.75), 250), 'a place on the slider is the level there');
ok(liftOf(0.5) === 100 && liftOf(0.5 + LIFT_SNAP - 1e-6) === 100 && liftOf(0.5 - LIFT_SNAP + 1e-6) === 100, `within ${LIFT_SNAP * 100} % of the slider either side of the mark: 100 % (normal is easy to find again)`);
ok(liftOf(0.5 + LIFT_SNAP + 0.001) > 100 && liftOf(0.5 - LIFT_SNAP - 0.001) < 100, '…past it: above or below');
let round = true;
for (let p = 0; p <= LIFT_TOP; p++) if (liftLevel(liftOf(liftAt(p))) !== p && Math.abs(liftAt(p) - 0.5) >= LIFT_SNAP) round = false;
ok(round, 'every level outside the snap is found again at its own place');
ok(liftLevel(-20) === 0 && liftLevel(999) === 400 && liftLevel(150.6) === 151 && liftLevel('x') === 0 && liftLevel(undefined) === 0, 'levels kept to 0–400, whole, nonsense muted');
const h0 = liftHeard(0, false), h60 = liftHeard(60, false), h100 = liftHeard(100, false), h250 = liftHeard(250, false);
ok(h0.vol === 0 && h0.boost === 1 && h60.vol === 0.6 && h60.boost === 1 && h100.vol === 1 && h100.boost === 1 && h250.vol === 1 && h250.boost === 2.5, 'heard: up to 100 % the volume, above it the boost (the volume full)');
const video = { audioOnly: false }, song = { audioOnly: true };
ok(boostIn(2.5, video) && boostIn(2.5, null), 'the boost is in the path for a video, and for a service’s own page or a multi-view (no player of its own, or one with a picture)');
ok(!boostIn(2.5, song) && !boostIn(BOOST_MAX, song), 'never for music: a song is heard as sent, whatever the boost');
ok(!boostIn(1, video) && !boostIn(1, null), 'at 100 % and under: no boost in the path (the sound goes straight out, as always)');
ok([0, 60, 100, 250, 400].every(p => { const h = liftHeard(p, true); return h.vol === 1 && h.boost === 1 && !boostIn(h.boost, video); }), 'a phone: no boost and no slider level, whatever level was kept (the sound as sent; the phone’s own keys set how loud)');
// The slider under 100 % is for what is watched only, in both directions (2026-12-15 review: muted, music was silent too).
ok(gainOf(1, h0.vol, video) === 0 && gainOf(1, h60.vol, video) === 0.6 && gainOf(1, h0.vol, song) === 1 && gainOf(1, h60.vol, song) === 1 && gainOf(1, h60.vol, null) === 0.6,
  'the main screen’s slider: a video (or a service’s own page, a multi-view) muted or at 60 %; music heard as sent at full, and the video’s level again once a video is heard');
ok(gainOf(0.3, 1, song) === 0.3 && gainOf(0.3, 1, video) === 0.3 && gainOf(0.5, 0.5, video) === 0.25 && gainOf(2, -1, video) === 0 && gainOf(0.4, 0, song) === 0.4,
  'a following screen’s own volume is for everything it plays, music too; out-of-range levels are kept to 0–1');

// ---- A level for each source (public/lift.js; public/playback.js liftFollow) ----
{
  let l = [];
  ok(liftFor(l, 'plex-1') === 100 && liftFor(null, 'youtube') === 100 && liftFor('junk', 'x') === 100 && liftFor([['x', 250]], '') === 100, 'each source starts at 100 %, a list never kept (or spoilt) too');
  l = keepLift(l, 'plex-1', 250); l = keepLift(l, 'youtube', 60);
  ok(liftFor(l, 'plex-1') === 250 && liftFor(l, 'youtube') === 60 && liftFor(l, 'netflix') === 100 && l[0][0] === 'youtube', 'a level set is kept for its source alone, the latest first; another source is still at 100 %');
  l = keepLift(l, 'plex-1', 180);
  ok(l.length === 2 && l[0][0] === 'plex-1' && liftFor(l, 'plex-1') === 180, 'set again: one entry for the source, moved first, with the new level');
  ok(keepLift(l, 'plex-1', 0) === l || JSON.stringify(keepLift(l, 'plex-1', 0)) === JSON.stringify(l), 'muted is never kept: the source keeps the level it had');
  ok(keepLift(l, 'netflix', 999)[0][1] === 400 && keepLift(l, 'netflix', 33.4)[0][1] === 33 && JSON.stringify(keepLift(l, '', 150)) === JSON.stringify(l) && JSON.stringify(keepLift(l, null, 150)) === JSON.stringify(l), 'a level kept to 0–400 and whole; no source, nothing kept');
  let many = [];
  for (let i = 0; i < LIFTS_KEPT + 15; i++) many = keepLift(many, `src-${i}`, 110 + i);
  ok(LIFTS_KEPT === 40 && many.length === LIFTS_KEPT && many[0][0] === `src-${LIFTS_KEPT + 14}` && liftFor(many, 'src-14') === 100 && liftFor(many, 'src-15') === 125, `at most ${LIFTS_KEPT} kept: the ones longest unheard go first (and are back at 100 %)`);
  many = keepLift(many, 'src-15', 300);
  const after = keepLift(many, 'new-one', 120);
  ok(many.length === LIFTS_KEPT && many[0][0] === 'src-15' && liftFor(after, 'src-15') === 300 && liftFor(after, 'src-16') === 100 && liftFor(after, 'new-one') === 120, '…one heard again moves first, so it is not the next to go (the next oldest is)');
  ok(liftSource('plex-1', 'youtube') === 'plex-1' && liftSource('multi', 'youtube') === 'youtube' && liftSource('multi', null) === null && liftSource(null, 'x') === null && liftSource('', '') === null,
    'the source whose level is heard: what plays; in a multi-view the heard tile’s source (none yet: none, the slider stays as it is)');
  ok(JSON.parse(JSON.stringify(keepLift([], '12345', 150)))[0][0] === '12345' && liftFor(JSON.parse(JSON.stringify([['9', 70], ['10', 80]])), '10') === 80, 'kept as a list, so a source named by a number keeps its place in it (an object’s number keys would be moved first)');
}

// ---- The audio clock ----
// A stand-in AudioContext: a clock that is moved by hand, gains and sources that record what they are told.
const param = () => ({ value: 1, cancelScheduledValues() {}, setValueAtTime(v) { this.value = v; }, linearRampToValueAtTime(v) { this.to = v; } });
const ctx = { currentTime: 10, state: 'running', baseLatency: 0, outputLatency: 0.02, destination: {}, started: [],
  createGain() { return { gain: param(), connect() {}, disconnect() {} }; },
  createBufferSource() { const s = { playbackRate: param(), connect() {}, stop() { s.stopped = true; }, start: (when, off) => { s.when = when; s.off = off; ctx.started.push(s); } }; return s; },
  resume() { return Promise.resolve(); }, suspend() { return Promise.resolve(); } };
const buf = (d = 0.02) => ({ duration: d });
const c = new _FollowClock(ctx);
ok(c.trim === 1 && c.latency === 0.02, 'starts at its own speed; the output latency is counted');
c.anchorCtx = 10; c.anchorMedia = 100; c.started = true;
for (let i = 0; i < 50; i++) c.schedule(buf(), 100 + i * 0.02); // a second lined up
ctx.currentTime = 10.5;
ok(near(c.now(), 100.5), 'at its own speed: half a second on');
ok(c.setTrim(1.003), 'a new speed is taken');
ok(near(c.now(), 100.5), '…and the place is unchanged by it');
ok(!c.setTrim(0.999), 'another is refused until the sound already lined up has played');
ctx.currentTime = 11; // the end of what was lined up at the old speed
ok(near(c.now(), 101, 1e-6), 'what was lined up plays at the speed it was lined up at');
c.schedule(buf(), 101);
const s = ctx.started[ctx.started.length - 1];
ok(near(s.playbackRate.value, 1.003) && near(s.when, 11, 1e-9), 'sound after it plays faster, from where the last ended');
ctx.currentTime = 12;
ok(near(c.now(), 102.003, 1e-6), 'a second later, 1.003 s of the film has played');
ok(c.setTrim(1), 'back to its own speed once the faster sound has played');
ok(c.trimLo === 1 && c.trimHi === 1.003, 'the speeds used are kept (shown in the readout)');
const before = ctx.started.length;
c.reanchor(105);
ok(near(c.now(), 105) && c.trim === 1 && c.before === null, 'moved: the place is the new one, at its own speed');
ok(ctx.started.slice(0, before).filter(x => !x.stopped).length === 0, 'what was lined up stops (after its fade)');
c.schedule(buf(), 104.99);
const t = ctx.started[ctx.started.length - 1];
ok(near(t.when, 12) && near(t.off, 0.01, 1e-9), 'the sound for the new place starts at once, the right way into its piece');
c.setVolume(0);
ok(c.vol === 0 && c.gain.gain.value === 0, 'off: its volume is 0');

// ---- A live recording (a Spotify song): followed on its stream's own clock --------------------------------------------
// The main screen's report is the stream's own second being heard (streamTime), which a move doesn't re-time; each skip,
// reconnect or song played again is a new stream, which the follower joins afresh (followSongKey).
ok(streamSecond(null, 12.5) === 12.5 && streamSecond(undefined, 3) === 3, 'never moved: the player’s clock is the stream’s');
ok(near(streamSecond({ m: 40.2, r: 10.9, k: 1 }, 41.0), 11.7), 'moved from 10.9 s of recording to 40.2 s of the song: 41.0 s of the song is 11.7 s of the stream');
ok(near(streamSecond({ m: 30, r: 20, k: 1.5 }, 33), 22), 'an episode at 1.5×: 3 s of it is 2 s of the recording (Spotify stretched it before it was recorded)');
ok(followSongKey({ sk: 'plex', id: '123', sync: { t: 1 } }) === 'plex/123', 'a song from Plex: the song');
const k1 = followSongKey({ sk: 'spotify', id: 'tr.abc', sync: { t: 1, n: 7 } }), k2 = followSongKey({ sk: 'spotify', id: 'tr.abc', sync: { t: 0, n: 9 } });
ok(k1 === 'spotify/tr.abc#7' && k2 !== k1, 'a Spotify song: the song and its stream, so a new stream of the same song is joined afresh');
ok(followSongKey({ sk: 'spotify', id: 'tr.def', sync: { t: 0, n: 7 } }) !== k1, 'a skip: another song, another key');
ok(followSongKey(null) === '' && followSongKey({ view: 'browse' }) === '', 'nothing playing: no key');
{
  const hc = { currentTime: 5, state: 'running' }, pl = { state: 'playing', clock: { running: true, ctx: hc, anchorCtx: 5.06, latency: 0.04 } };
  ok(!soundHeard(pl), '“playing”, but its clock starts 60 ms on: not heard yet (its place would read as where it starts, ahead of what is heard)');
  hc.currentTime = 5.08; ok(!soundHeard(pl), '…nor until the output’s delay has gone by');
  hc.currentTime = 5.1; ok(soundHeard(pl), '…then heard: its place is told');
  pl.clock.resumedCtx = 5.1; ok(!soundHeard(pl), 'played again after a pause: not heard until the output’s delay has gone by again');
  hc.currentTime = 5.15; ok(soundHeard(pl), '…then heard');
  ok(!soundHeard({ ...pl, state: 'buffering' }) && !soundHeard({ ...pl, clock: { ...pl.clock, running: false } }) && !soundHeard(null), 'waiting for sound, paused, or none: not heard');
}
// The player itself (public/player.js): its stream's second through a move, held while it moves, and at a speed. Its
// sound is fed as the decoder gives it back, against a stand-in Web Audio.
{
  globalThis.window = { AudioContext: class { constructor() { this.currentTime = 0; this.destination = {}; } createGain() { return { gain: { value: 1 }, connect() {} }; } createBuffer(ch, n, sr) { return { duration: n / sr, copyToChannel() {}, getChannelData: () => new Float32Array(n) }; } } };
  const p = Object.create(Player.prototype);
  let T = 0;
  Object.assign(p, { rate: 1, aNext: null, target: 0, pendingAudio: [], aback: [], frames: [], vq: [], vback: [], join: null, rebasing: false, lastA: -Infinity, rawV: -Infinity, epoch: 1, destroyed: false, hasVideo: false,
    clock: { started: true, now: () => T, latency: 0, rate: 1, reset() {}, pause() {} }, _set() {}, _emit() {} });
  const D = 1024 / 48000;
  const feed = (raw0, secs) => { for (let x = raw0; x < raw0 + secs; x += D) p._takeAudio({ timestamp: Math.round(x * 1e6), numberOfFrames: 1024, sampleRate: 48000, numberOfChannels: 2, copyTo() {}, close() {} }); };
  feed(0, 10);
  T = 5;
  ok(near(p.streamTime, 5), 'playing from the start: its stream’s second is its own (5 s)');
  let moved = null;
  p.liveSeek = (t) => new Promise(r => { moved = r; });
  const going = p._rebase(40);
  T = 40;
  ok(p.rebasing && near(p.streamTime, 5), 'while Spotify’s player is being moved: held where it was (5 s), not the song’s 40 s');
  moved(40); await going;
  ok(!p.rebasing && near(p.streamTime, 5), '…and until the first sound from the new place');
  feed(10.25, 2); // (the recording goes on from 10.25 s: what came while it moved was let go)
  T = p.target + 0.5;
  ok(near(p.streamTime, 10.75, 1e-3), `moved: half a second into the new place is 10.75 s of the stream (${p.streamTime.toFixed(3)}), while the player says ${T.toFixed(2)} s of the song`);
  p.rate = 1.5; feed(12.25, 1);
  const pair = p.rawPair;
  T = pair.m + 0.3;
  ok(near(p.streamTime, pair.r + 0.2, 1e-6), 'at 1.5×, 0.3 s of the episode is 0.2 s of the stream');
  delete globalThis.window;
}

// ---- A film recorded on the server, asked for again after its service went on by itself (2026-12-14) ----
{
  const rec = { realtime: true, liveSeek: () => 0, live: false };
  const film = { realtime: true, hasVideo: true };
  ok(startNeed(film) === 0.8 && startNeed({ ...film, rt: 1.2 }) === 1.2 && startNeed({ ...film, quick: true }) === 0.3, 'a video recorded as it plays starts on 0.8 s, less after a move');
  ok(startNeed({ ...film, dryAgo: 0 }) === 4 && startNeed({ ...film, quick: true, dryAgo: 60e3 }) === 4 && startNeed({ ...film, dryAgo: 6 * 60e3 }) === 0.8, '…on 4 s once it has run dry, for five minutes');
  { const why = (o) => dryWhy({ held: 16, quiet: 100, videoDry: true, audioDry: true, ...o }).join();
    ok(why({ held: 2000 }) === 'page,2' && why({ quiet: 3000 }) === 'quiet,3' && why({ audioDry: false }) === 'picture,0' && why({ videoDry: false }) === 'sound,0' && why({}) === 'slow,0', 'why it ran dry is told apart'); }
  ok(!pictureDry({ realtime: true, behind: 0.5 }) && pictureDry({ realtime: true, behind: 1.2 }) && pictureDry({ realtime: false, behind: 0 }), 'a still scene of a recording (two pictures a second) is not a picture run dry');
  ok(startNeed({ realtime: true, dryAgo: 0, rt: 0.8 }) === 0.8 && startNeed({ afterStall: true }) === 4 && startNeed({}) === 1.2, 'a song and a file are as they were');
  ok(topStep(960, 540) === 540 && topStep(1280, 534) === 720 && topStep(1920, 804) === 1080 && topStep(416, 224) === 480 && topStep(0, 0) === 0, 'a service’s picture as a quality step, a wide film by its width');
  ok(recordedFrom(1428, '0.27', rec) === 0.27, 'a recording of a service’s player asked for at 1428 s that starts at 0.27 s (its next episode): its place is the stream’s');
  ok(recordedFrom(100, '101.5', rec) === 100 && recordedFrom(100, null, rec) === 100 && recordedFrom(100, '', rec) === 100 && recordedFrom(100, 'x', rec) === 100, '…within 2 s, or with no start said: where it was asked');
  ok(recordedFrom(1428, '0', { ...rec, live: true }) === 0 && recordedFrom(160, '0', { realtime: true, live: true }) === 0 && recordedFrom(160, null, { realtime: true, live: true }) === 160 && recordedFrom(1428, '0', { live: true }) === 1428 && recordedFrom(160, '0', { realtime: true, live: true, followFn: () => null }) === 160 && recordedFrom(1428, '0', { ...rec, realtime: false }) === 1428 && recordedFrom(1428, '0', { realtime: true, live: false }) === 1428,
    '…a live recording connected again counts from its own beginning; never a live channel, a stream that isn’t a recording, or a follower (no liveSeek: it keeps the stream’s own clock)');
  ok(filmShift({ sync: { t: 120, shift: 1247.08 } }) === 1247.08 && filmShift({ sync: { t: 1 } }) === 0 && filmShift(null) === 0 && filmShift({ sync: { shift: 'x' } }) === 0,
    'watch along: the film’s time is the stream’s plus the main screen’s shift once its film was moved on the server (none: as it is)');
  // A follower whose stream ended (the main screen opened a new stream of the film) asks again where the main screen is, not at its own place.
  const p = Object.create(Player.prototype), asked = [];
  Object.assign(p, { retries: 0, destroyed: false, stats: { reconnects: 0 }, clock: { started: true, now: () => 156.8, latency: 0, rate: 1 }, followFn: () => ({ t: 1406.1, playing: true }),
    _resume: () => false, _open: (t) => asked.push(t), _teardown() {}, _set() {} });
  const warn = console.warn; console.warn = () => {};
  p._fail(Object.assign(new Error('The video stopped. Try again.'), { fatal: false }));
  await new Promise(r => setTimeout(r, 900));
  console.warn = warn;
  ok(asked.length === 1 && asked[0] === 1406.1, `a follower’s stream cut short: asked again where the main screen is (${asked[0]} s), not at its own 156.8 s, which only the ended stream held`);
}

// ---- A better quality, changed to with no stop: the stream asked for again from the end of what is held ----
{
  const at = (o) => { const p = Object.create(Player.prototype), did = [];
    Object.assign(p, { state: 'playing', eof: false, join: null, epoch: 1, live: false, realtime: false, aNext: null, rate: 1, clock: {}, hasVideo: true, hasAudio: false, vdec: { state: 'configured' }, vq: [{ key: true, time: 40 }, { time: 40.1 }],
      dryTries: 0, resumeTries: 0, stats: { reconnects: 0 }, abort: { abort: () => did.push('left') }, _ahead: () => 30, _rejoin: () => did.push(`from ${p.join.at}`), ...o });
    return { p, did, took: p.carryOn() }; };
  const warn = console.warn; console.warn = () => {};
  const a = at({}), no = [{ eof: true }, { live: true }, { realtime: true }, { _ahead: () => 5 }, { state: 'paused' }, { join: { got: false } }].map(at);
  await new Promise(r => setTimeout(r, 900));
  console.warn = warn;
  ok(a.took && a.did.join() === 'left,from 40' && a.p.stats.reconnects === 0 && a.p.epoch === 1, 'a better quality: what is held is kept and plays on, the rest asked for from its end, and it is no reconnect');
  ok(no.every(x => !x.took && !x.did.length), '…not with little held, nor live, recorded as it plays, or all here already: started over there, as before');
}

// ---- A video that is a file: minutes held, within a size, and a better quality put in place of what is held ----
{
  const D = 1024 / 48000;
  const at = (o = {}, secs = 180, kbps = 4000) => {
    const p = Object.create(Player.prototype), vq = [], aq = [];
    for (let t = 0; t < secs; t += 0.5) vq.push({ key: t % 5 === 0, time: t, duration: 0.5, data: { byteLength: kbps * 1000 / 8 / 2 } });
    for (let t = 0; t < secs; t += D) aq.push({ time: t, duration: D, data: { byteLength: 400 } });
    return Object.assign(p, { state: 'playing', roomy: true, hasVideo: true, hasAudio: true, rate: 1, c0: 0, target: 0, weighedAt: -Infinity, vq, aq, aqi: 0, vback: [], pendingAudio: [], aback: [], lastV: secs, lastA: secs, aSkip: -Infinity, aCut: null, aWait: null,
      eof: false, join: null, epoch: 1, stats: {}, abort: { abort() { p.left = true; } }, vdec: { state: 'configured' }, adec: { state: 'configured' }, clock: { started: true, now: () => 40, scheduledUntil: 41 }, asked: [], _load(t) { p.asked.push(t); } }, o); };
  ok(at()._room() === 180 && at({ c0: 40 })._room() === 60 && at({ c0: 30 })._room() === 100, 'a file holds three minutes ahead, grown to from one as it is watched');
  ok(at({ roomy: false })._room() === 60 && at({ standby: true })._room() === 15 && at({}, 180, 20000)._room() === 60, '…one for anything else, and for one so big that three would be past 100 MB');
  const back = (kbps, roomy) => { const p = at({ roomy }, 0); for (let t = 0; t < 240; t += 0.5) p._keepBack({ key: t % 5 === 0, time: t, data: { byteLength: kbps * 1000 / 8 / 2 } }); return 239.5 - p.vback[0].time; };
  ok(back(4000, true) >= 90 && back(4000, true) < 120 && back(4000, false) < 55 && back(20000, true) >= 25 && back(20000, true) < 55, `90 s of what has played is kept, less of a big one (${[back(4000, true), back(4000, false), back(20000, true)].join(', ')} s)`);
  const p = at(), took = p.carryOn(), all = p.vq.length;
  ok(took && p.left && p.asked.join() === '55' && p.vq.length === all, 'a better quality is asked for from 15 s ahead, and all that is held stays until it is here');
  const j = p.join; p._swapIn(j);
  const last = p.aq[p.aq.length - 1];
  ok(p.lastV === 55 && p.vq[p.vq.length - 1].time === 54.5 && last.mark && Math.abs(last.end - 55) <= D && p.lastA === last.end && !j.swap, '…then takes the place of what is held from there, picture and sound');
  const late = at(); late.carryOn(); late.clock.now = () => 56; late._swapIn(late.join);
  ok(late.lastV === 60, '…from further on when it was slow to come');
  const on = at(); on.carryOn(); on.clock.now = () => 100; const went = on._swapIn(on.join);
  ok(went === false && on.asked.join() === '55,115' && on.vq.length === all && on.join.swap, '…and asked for again from there when the person has skipped well past it, with nothing held let go');
  const heard = at({}, 180); heard.carryOn(); heard.aqi = Math.round(62 / D); heard.pendingAudio = heard.aq.slice(Math.round(42 / D), heard.aqi).map(s => ({ ts: s.time, buf: { duration: D } })); heard._swapIn(heard.join);
  ok(heard.aq.every(s => s.mark || s.time < 55) && heard.aqi === heard.aq.length - 1, '…its sound taken back even where it was decoded already: a step back over it plays none of it twice');
  const whole = at({ eof: true }); whole.carryOn(); whole._fail(Object.assign(new Error('no'), { fatal: true, why: 'answer' }));
  ok(whole.eof && !whole.join && whole.vq.length === all, '…and when it doesn’t come at all, a video held to its end plays on as it was');
}

// ---- Can this browser play it at all (a watch-along device: an older iPad has the picture's decoder, not the sound's) ----
{
  const AC = class {}, Dec = class { static async isConfigSupported(c) { return { supported: c.codec === 'mp4a.40.2' && c.sampleRate === 48000 } } }, Chunk = class {};
  ok(soundCapable({ AudioDecoder: Dec, EncodedAudioChunk: Chunk, AudioContext: AC }) && soundCapable({ AudioDecoder: Dec, EncodedAudioChunk: Chunk, webkitAudioContext: AC }), 'sound decoder, chunks and Web Audio (or Safari’s older name for it): sound can be offered');
  ok(!soundCapable({ EncodedAudioChunk: Chunk, AudioContext: AC }) && !soundCapable({ AudioDecoder: Dec, AudioContext: AC }) && !soundCapable({ AudioDecoder: Dec, EncodedAudioChunk: Chunk }) && !soundCapable({}), '…any of them missing: none (the slider stays hidden)');
  ok(await aacPlayable({ AudioDecoder: Dec, EncodedAudioChunk: Chunk, AudioContext: AC }), 'AAC at one of the two rates the server sends: playable');
  ok(!(await aacPlayable({ AudioDecoder: class { static async isConfigSupported() { return { supported: false }; } }, EncodedAudioChunk: Chunk, AudioContext: AC })), '…at neither: not');
  ok(!(await aacPlayable({ AudioDecoder: class { static isConfigSupported() { throw new TypeError('no'); } }, EncodedAudioChunk: Chunk, AudioContext: AC })) && !(await aacPlayable({})), '…a check that throws, or no decoder at all: not, without an error');
  // Decoded sound into Web Audio's planes: converted as it is copied where the browser does that; else copied as decoded and split.
  const bufOf = (n, frames) => { const ch = Array.from({ length: n }, () => new Float32Array(frames)); return { getChannelData: (i) => ch[i], ch }; };
  const inter = { format: 'f32', numberOfChannels: 2, numberOfFrames: 3, copyTo(dst, o) { if (o.format) throw new Error('no conversion'); dst.set([1, -1, 2, -2, 3, -3]); } };
  const b1 = bufOf(2, 3); copySound(inter, b1);
  ok(b1.ch[0].join() === '1,2,3' && b1.ch[1].join() === '-1,-2,-3', 'interleaved sound from a browser that won’t convert: split into its two channels');
  const planar = { format: 'f32-planar', numberOfChannels: 2, numberOfFrames: 2, copyTo(dst, o) { if (o.format) throw new Error('no conversion'); dst.set(o.planeIndex ? [5, 6] : [7, 8]); } };
  const b2 = bufOf(2, 2); copySound(planar, b2);
  ok(b2.ch[0].join() === '7,8' && b2.ch[1].join() === '5,6', '…planar already: a plane a channel');
  let threw = false; try { copySound({ format: 's16', numberOfChannels: 1, numberOfFrames: 1, copyTo() { throw new Error('no'); } }, bufOf(1, 1)); } catch { threw = true; }
  ok(threw, '…another format it won’t convert: an error, as before (that piece is lost, not garbled)');
}

if (failed) { console.log(`${failed} failed`); process.exit(1); }
console.log('follow-sound: all ok');
