// TesFlix player engine.
//
// Plays the server's fragmented-MP4 stream without any <video> or <audio>
// element, which is what lets it keep running while the car is in Drive:
//   fetch() stream -> Fmp4Demuxer -> VideoDecoder -> canvas drawImage
//                                 -> AudioDecoder -> Web Audio buffers
// The Web Audio clock is the master clock; video frames are drawn when the
// clock reaches their timestamp, and late ones are dropped.
// Seeking reopens the stream at the new time (the server seeks with ffmpeg).
// A dropped connection doesn't: what is held goes on playing, and the stream is asked for
// again from where the held part ends (see _resume()).

import { Fmp4Demuxer } from './fmp4.js';
import { keepAwake } from './awake.js';
import { BOOST_MAX, boostIn, gainOf } from './lift.js';

const AHEAD_MAX = 60;      // stop reading the network this far ahead (s): a skip of 30 s lands inside what is held
const BACK_KEEP = 25;      // …and this much of what has just played is kept, so a step back needs no reload (s)
// A video that is a file (`wide`: public/playback.js; never live, recorded as it plays, at a speed or following) holds more, so
// that several skips in a row, and a longer stretch without a connection, need nothing from the server.
const ROOM_AHEAD = 180;    // read this far ahead (s), growing to it from AHEAD_MAX by ROOM_GROW s a second watched: a video left at once costs little data
const ROOM_GROW = 4;
const ROOM_BACK = 90;      // …and this much kept of what has played (s)
const ROOM_BYTES = 100 * 2 ** 20, ROOM_BACK_BYTES = 50 * 2 ** 20; // …within these: past them AHEAD_MAX and BACK_KEEP, as any other
const SOUND_HELD = 12;     // its sound is decoded only this far ahead (s): decoded it is about 16 times the size
const SWAP_IN = 15;        // a better quality takes over from what is held this far ahead (s): time to find it, and soon seen
const START_BUFFER = 1.2;  // seconds buffered before starting or resuming
const STALL_BUFFER = 4;    // …after running dry mid-play: enough that it doesn't stop again at once
const DRY_RECENT = 5 * 60e3; // …and a video recorded as it plays starts on as much for this long after running dry (ms)
/** Seconds to hold before playing. Of a stream that arrives only as fast as it plays, what is held at the start is all there
 *  ever is: `rt` for sound, 0.8 at least with a picture, and STALL_BUFFER for a picture that ran dry `dryAgo` ms ago. */
export const startNeed = ({ realtime, hasVideo, quick, afterStall, rt = 0.4, dryAgo = Infinity }) => {
  if (!realtime) return afterStall ? STALL_BUFFER : START_BUFFER;
  if (hasVideo && dryAgo < DRY_RECENT) return STALL_BUFFER;
  return quick ? 0.3 : hasVideo ? Math.max(rt, 0.8) : rt;
};
/** Has the picture run dry, with none left to show? A service's recording leaves out pictures that repeat (lib/netflix.js
 *  filmArgs), so a still scene has two a second: with less than that in hand it looked dry, and paused for STALL_BUFFER with
 *  nothing wrong (2026-12-25). The last picture stays up meanwhile. `behind`: seconds since the last one that came ended. */
const STILL_FOR = 1;
export const pictureDry = ({ realtime, behind }) => !realtime || behind > STILL_FOR;
/** Why it ran dry, and seconds: the page itself was held up, nothing arrived, only the picture or only the sound was missing,
 *  or what arrived was too little (`held`, `quiet`: ms). */
export const dryWhy = ({ held, quiet, videoDry, audioDry }) => (held > 700 ? ['page', held / 1000] : quiet > 700 ? ['quiet', quiet / 1000] : videoDry && !audioDry ? ['picture', 0] : audioDry && !videoDry ? ['sound', 0] : ['slow', 0]);
let rtNeed = 0.4;         // …for sound that arrives only as fast as it plays; grows after a gap, for the rest of the drive
// Sound is lined up this far ahead of the clock (s), from this page's thread: a hold-up of the page longer than that is a
// gap in the sound. 1 s on a quick page; from the start on one that measures slow (pageSpeed); and, for the rest of the
// drive, grown to twice the longest hold-up seen while playing, and by a second after any gap. Lining up more costs
// nothing heard: pause stops the audio clock itself, a seek or a new stream stops what is lined up, volume is a gain after
// it. Only a speed set by the source itself (a Spotify episode) and a following screen's trim start after what is lined up.
const LEAD_MIN = 1.0, LEAD_SLOW = 2.5, LEAD_MAX = 4;
const SLOW_MS = 5;         // pageSpeed() slower than this: a slow processor (the quick PC this was built on takes 1.5 ms)
let audioLead = null;      // (set by the first player, see above)
const SOUND_TURN = 32;     // pieces of sound (about 21 ms each) handed to the decoder each turn, see _feedSound
const STANDBY_AHEAD = 15;  // a song made ready before its turn reads only this far (s)
const MAX_FRAMES = 6;      // decoded frames held at once (they hold GPU memory)
const MAX_RETRIES = 4;
const START_TIMEOUT_MS = 45000; // the server answers once ffmpeg has something: a cold Plex conversion can take a while
const STALL_TIMEOUT_MS = 15000; // no bytes for this long while we're asking for more: reconnect
const CARRY_MIN = 12;      // a better quality is changed to without a stop with this much held (s): finding it can take 5
const DRY_TRIES = 12;      // reconnects tried with nothing left to play, before starting over (and then giving up)

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

let sharedCtx = null, master = null, masterVol = 1, cut = 1, boost = 1, lift = null, routed = null;
// This screen's own volume, under the vehicle's (the rear screen's volume buttons also change the front's): for everything it plays.
export function setMasterVolume(v) { masterVol = Math.max(0, Math.min(1, v)); level(); }
// The main screen's slider under 100 % (0 to 1): for what is watched only, as the boost is (lift.js gainOf).
export function setCut(v) { cut = Math.max(0, Math.min(1, Number(v))); if (!Number.isFinite(cut)) cut = 1; level(); }
const level = () => { if (master) master.gain.value = gainOf(masterVol, cut, activePlayer); };
// Films are mixed far quieter than music: the boost lifts them (up to +12 dB), a limiter keeping loud moments clean.
export { BOOST_MAX };
export function setBoost(v) { boost = Math.max(1, Math.min(BOOST_MAX, Number(v) || 1)); if (master) route(); }
const GLIDE = 0.01; // (the boost's time constant, s: a new level is all but reached in 30 ms, with no step to click)
// At 1 the sound goes straight out, as it always has; music too, whatever the boost (lift.js boostIn). The path is plugged
// again only when it changes (crossing 100 %, music starting, a video again), never on each step of a drag above 100 %.
function route() {
  const on = boostIn(boost, activePlayer) && typeof sharedCtx.createDynamicsCompressor === 'function';
  if (on && !lift) {
    lift = sharedCtx.createGain();
    const limit = sharedCtx.createDynamicsCompressor();
    // (Close under full scale: the compressor's own make-up gain stays about 1 dB.)
    limit.threshold.value = -2; limit.knee.value = 0; limit.ratio.value = 20; limit.attack.value = 0.003; limit.release.value = 0.3;
    lift.connect(limit); limit.connect(sharedCtx.destination);
  }
  const t = sharedCtx.currentTime;
  if (on && !routed) { lift.gain.cancelScheduledValues(t); lift.gain.setValueAtTime(1, t); } // (plugged in at 1, as loud as straight out, then up)
  if (on) lift.gain.setTargetAtTime(boost, t, GLIDE);
  if (on === routed) return;
  if (routed != null) master.disconnect();
  master.connect(on ? lift : sharedCtx.destination);
  routed = on;
}
let activePlayer = null;
// The player being heard changes: music in place of a video takes the boost out of the path, and a video puts it back.
function activate(p) { activePlayer = p; level(); if (master) route(); }
const playing = () => !!activePlayer && activePlayer.state === 'playing';
export function audioContext() {
  if (!sharedCtx) {
    const C = window.AudioContext || window.webkitAudioContext;
    try { sharedCtx = new C({ latencyHint: 'playback', sampleRate: 48000 }); }
    catch { sharedCtx = new C({ latencyHint: 'playback' }); }
    master = sharedCtx.createGain();
    master.gain.value = gainOf(masterVol, cut, activePlayer);
    route();
  }
  return sharedCtx;
}

// Call from a tap handler: browsers only start audio after a user gesture.
// Only the first call does anything. Later taps must not resume the context,
// because pausing works by suspending it.
let unlocked = false;
export const audioUnlocked = () => unlocked;
/** The page's sound output (after this screen's own volume), and how far ahead of the clock sound is lined up (s): for a
 * player that lines up sounds of its own on the clock (public/multiplayer.js). */
export function audioOut() { audioContext(); return master; }
export const soundLead = () => audioLead || LEAD_MIN;
export function unlockAudio() {
  if (unlocked) return;
  unlocked = true;
  // iPhone and iPad play a page's Web Audio silent while the silent switch is on. Said to be playback, it sounds as a video
  // app's does. Safari alone has this; elsewhere nothing happens.
  try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}
  const ctx = audioContext();
  if (ctx.state !== 'running') ctx.resume().then(() => { if (!playing()) ctx.suspend().catch(() => {}); }).catch(() => {});
  try {
    const s = ctx.createBufferSource();
    s.buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
    s.connect(ctx.destination);
    s.start();
  } catch {}
}

export function supported() {
  return typeof VideoDecoder !== 'undefined' && typeof AudioDecoder !== 'undefined' && window.isSecureContext;
}

export function engineName() { return 'WebCodecs → canvas'; }

// Whether this browser can play a followed screen's sound at all (a watch-along device: an older iPad has the picture's
// decoder and not the sound's). Where it can't, its slider is hidden and it stays a picture.
export function soundCapable(g = globalThis) {
  return typeof g.AudioDecoder === 'function' && typeof g.EncodedAudioChunk === 'function' && typeof (g.AudioContext || g.webkitAudioContext) === 'function';
}
/** Whether it decodes AAC (the sound of every stream the server sends: films and songs), at either rate the server sends. */
export async function aacPlayable(g = globalThis) {
  if (!soundCapable(g)) return false;
  const one = (sampleRate) => Promise.resolve().then(() => g.AudioDecoder.isConfigSupported({ codec: 'mp4a.40.2', sampleRate, numberOfChannels: 2 })).then(r => !!(r && r.supported), () => false);
  return (await Promise.all([44100, 48000].map(one))).some(Boolean);
}
/** The HEVC this screen's decoder takes at 1080p: 10 (Main 10 and Main), 8 (Main only) or 0. Asked once, as the page loads;
 * every film's stream request says it (`hevc=`), and the server then sends an HEVC file as it is instead of converting it
 * (lib/ffmpeg-args.js canCopyVideo). 0 until the answer is in. */
let hevcBits = 0;
export const hevcDepth = () => hevcBits;
export async function hevcAsk(g = globalThis) {
  if (typeof g.VideoDecoder !== 'function') return 0;
  const one = (codec) => Promise.resolve().then(() => g.VideoDecoder.isConfigSupported({ codec, codedWidth: 1920, codedHeight: 1080 })).then(r => !!(r && r.supported), () => false);
  const [main, main10] = await Promise.all([one('hvc1.1.6.L123.B0'), one('hvc1.2.4.L123.B0')]);
  return main && main10 ? 10 : main ? 8 : 0;
}
if (typeof window !== 'undefined') hevcAsk().then(n => { hevcBits = n; }, () => {});
/** Decoded sound `d` (an AudioData) into Web Audio buffer `buf`, a plane a channel. A browser that won't convert while it
 * copies (the spec asks every one to; not all may) is copied as it was decoded, planar or interleaved, and split here. */
export function copySound(d, buf) {
  const n = d.numberOfChannels;
  try { for (let ch = 0; ch < n; ch++) d.copyTo(buf.getChannelData(ch), { planeIndex: ch, format: 'f32-planar' }); return; } catch (err) { if (d.format !== 'f32' && d.format !== 'f32-planar') throw err; }
  if (d.format === 'f32-planar') { for (let ch = 0; ch < n; ch++) d.copyTo(buf.getChannelData(ch), { planeIndex: ch }); return; }
  const all = new Float32Array(d.numberOfFrames * n);
  d.copyTo(all, { planeIndex: 0 });
  for (let ch = 0; ch < n; ch++) { const out = buf.getChannelData(ch); for (let i = 0, j = ch; i < out.length; i++, j += n) out[i] = all[j]; }
}

// ---- How the sound kept up (the playback details, and each session's report: Admin → Sessions) ----------------------
// Sound is lined up ahead of the audio clock by this page's own thread, so a hold-up of the page longer than what is lined
// up is a gap in the sound. Each playback counts, in its `stats`: `gaps`, the times the audio clock reached a moment with
// nothing lined up, and the longest (`gapMax`, ms); `leadMin`, the least that was lined up while more was ready (ms);
// `long`, the browser's long tasks while it played, and the longest (`longMax`, ms); `hitch`, the longest wait between
// two of the player's turns (ms). A few sums, nothing kept per moment.
if (typeof window !== 'undefined') try {
  new PerformanceObserver((l) => {
    const p = activePlayer;
    if (!p || p.state !== 'playing') return;
    for (const e of l.getEntries()) { p.stats.long++; if (e.duration > p.stats.longMax) p.stats.longMax = Math.round(e.duration); }
  }).observe({ type: 'longtask' });
} catch {}
// How quick this screen's page is: a fixed piece of work like the player's own (copying sound), timed once, the best of
// three (ms: a slower processor takes longer). With the number of cores it tells a slow vehicle from a quick one, without
// going by its name.
let speedMs = null;
export function pageSpeed() {
  if (speedMs == null) {
    const a = new Float32Array(4096), b = new Float32Array(4096);
    let best = Infinity, x = 0;
    for (let r = 0; r < 3; r++) {
      const t0 = performance.now();
      for (let k = 0; k < 1500; k++) { b.set(a); for (let i = 0; i < 4096; i += 8) x += b[i]; a[k & 4095] = x * 1e-9; }
      best = Math.min(best, performance.now() - t0);
    }
    speedMs = Math.round(best * 10) / 10;
  }
  return { ms: speedMs, cores: (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 0 };
}
/** The playback details' lines about player `p`'s sound (when it has sound) and its page. */
export function soundLines(p) {
  const s = p.stats, sp = pageSpeed();
  return `${p.hasAudio ? `sound    ${s.gaps ? `${s.gaps} gap${s.gaps === 1 ? '' : 's'}, longest ${s.gapMax} ms` : 'no gaps'} · lined up ${(audioLead || LEAD_MIN).toFixed(1)} s ahead${s.leadMin != null ? `, ${(s.leadMin / 1000).toFixed(2)} s at least` : ''}\n` : ''}page     ${s.long} long task${s.long === 1 ? '' : 's'}${s.long ? `, longest ${s.longMax} ms` : ''} · held up ${s.hitch} ms at most · speed ${sp.ms} ms, ${sp.cores} cores`;
}

// Clock driven by the AudioContext. Pausing suspends the context, which
// freezes currentTime and keeps already-scheduled audio in place.
class AudioClock {
  constructor(ctx, st = null) {
    this.ctx = ctx;
    this.st = st; // (the player's stats: its sound gaps are counted there)
    this.gain = ctx.createGain();
    this.gain.connect(ctx === sharedCtx && master ? master : ctx.destination);
    this.sources = new Set();
    this.rate = 1; // seconds of the video per second of the listener's time (the speed)
    // Two songs share the one audio clock for a moment (one ending, the next made ready): the
    // one that isn't the listener's (`held`) never stops or starts that clock.
    this.held = false;
    this.reset();
  }
  reset() {
    for (const s of this.sources) { try { s.stop(); } catch {} }
    this.sources.clear();
    this.started = false; this.before = null;
    this.anchorCtx = 0; this.anchorMedia = 0;
    this.scheduledUntil = -Infinity;
    this.lastEnd = null;
    this.endCtx = null; // where, on the audio clock, what is lined up ends
    this.gapFrom = null; // (a gap going on: where it began)
  }
  start(media) {
    this.anchorCtx = this.ctx.currentTime + 0.06;
    this.anchorMedia = media;
    this.started = true;
    if (!this.held && this.ctx.state !== 'running') this.ctx.resume().catch(() => {});
  }
  // Starts at a moment of the audio clock still to come (where the song before ends).
  startAt(media, at) { this.anchorCtx = Math.max(at, this.ctx.currentTime + 0.02); this.anchorMedia = media; this.started = true; }
  pause() { if (!this.held && this.ctx.state === 'running') this.ctx.suspend().catch(() => {}); }
  resume() { if (!this.held && this.ctx.state !== 'running') { this.resumedCtx = this.ctx.currentTime; this.ctx.resume().catch(() => {}); } } // (resumedCtx: soundHeard)
  get running() { return this.started && this.ctx.state === 'running'; }
  now(ct = this.ctx.currentTime) {
    if (!this.started) return this.anchorMedia;
    const was = this.before;
    if (was && ct < this.anchorCtx) return was.media + Math.max(0, ct - was.ctx) * was.rate; // (still playing what was lined up at the speed before)
    return this.anchorMedia + Math.max(0, ct - this.anchorCtx) * this.rate;
  }
  // The place for the picture. The audio clock moves in steps, one a sound-device buffer (21.3 ms on the test PC, 42.7 on
  // a vehicle whose 30-a-second video lost 21.5% of its pictures), and a picture waited for
  // the next step: no more pictures a second than steps. Here the clock is carried on by the page's own clock between
  // steps, kept within half a step either side of it: on average where the stepped clock was, never going back.
  seen() { return this.now(this.smooth()); }
  smooth() {
    const c = this.ctx.currentTime, p = performance.now(), s = this.sm;
    if (this.ctx.state !== 'running' || !s) { this.sm = { c, p, t: c, step: s ? s.step : 0, h: s ? s.h : new Uint32Array(101), n: s ? s.n : 0 }; return c; }
    if (c !== s.c) {
      // The step: the middle one of those seen, by the ms (steps come unevenly: 18.7 and 21.3 ms on the test PC).
      const d = Math.round((c - s.c) * 1000); s.c = c;
      if (d > 0 && d <= 100) { s.h[d]++; if (!s.step || ++s.n % 16 === 0) { let k = 0, m = 0; const half = s.h.reduce((a, b) => a + b, 0) / 2; while (m < 100 && (k += s.h[m]) < half) m++; s.step = m / 1000; } }
    }
    s.t = Math.max(c - s.step / 2, Math.min(c + s.step / 2, s.t + (p - s.p) / 1000)); s.p = p;
    return s.t;
  }
  get stepMs() { return this.sm ? Math.round(this.sm.step * 10000) / 10 : 0; }
  // A new speed while playing: it counts from the end of the sound already lined up, which
  // plays out as it was, so there is no gap and no overlap.
  setRate(r) {
    if (r === this.rate) return;
    if (this.started && this.lastEnd !== null) {
      const at = this.anchorCtx + (this.lastEnd - this.anchorMedia) / this.rate;
      this.before = { ctx: this.anchorCtx, media: this.anchorMedia, rate: this.rate };
      this.anchorCtx = at; this.anchorMedia = this.lastEnd;
    }
    this.rate = r;
  }
  // How far behind the clock the listener hears it.
  get latency() { return this.ctx.outputLatency || this.ctx.baseLatency || 0; }
  /** Where on the audio context's clock second `ts` of the stream plays (other sounds kept in step with this one). */
  when(ts) { return this.anchorCtx + (ts - this.anchorMedia) / this.rate; }
  setVolume(v) { this.gain.gain.value = v; }
  schedule(buf, ts) {
    // Snap to the previous buffer's end when contiguous so rounding never
    // leaves gaps or overlaps between consecutive AAC frames.
    // (At a speed, the sound was stretched on the server: a buffer covers `rate` times its length.)
    const span = buf.duration * this.rate;
    if (this.lastEnd !== null && Math.abs(ts - this.lastEnd) < 0.012 * this.rate) ts = this.lastEnd;
    this.lastEnd = ts + span;
    const when = this.anchorCtx + (ts - this.anchorMedia) / this.rate;
    const now = this.ctx.currentTime;
    if (when + buf.duration <= now) return;
    const s = this.ctx.createBufferSource();
    s.buffer = buf;
    s.connect(this.gain);
    s.onended = () => this.sources.delete(s);
    if (when >= now) s.start(when); else s.start(now, now - when);
    this._heard(Math.max(when, now), when + buf.duration);
    this.sources.add(s);
    this.scheduledUntil = Math.max(this.scheduledUntil, ts + span);
  }
  // The audio clock is at `now`: past the end of what is lined up, that is a gap, counted once (even if nothing comes after it).
  dry(now) {
    if (this.gapFrom != null || this.endCtx == null || now - this.endCtx <= 0.003) return;
    this.gapFrom = this.endCtx;
    if (this.st) this.st.gaps++;
  }
  // A piece starts at `at` and ends at `end` on the audio clock: if what was lined up before ended earlier, that was a gap.
  // (A piece already wholly past is never started: the gap goes on until one is.)
  _heard(at, end) {
    this.dry(at);
    if (this.gapFrom != null && this.st) this.st.gapMax = Math.max(this.st.gapMax, Math.round((at - this.gapFrom) * 1000));
    this.gapFrom = null;
    this.endCtx = end;
  }
  destroy() { this.reset(); this.gain.disconnect(); }
}

// ---- Following another screen with sound ---------------------------------------------------
// The rear screen hears the front's film on its own headphones: what it hears is kept on the
// front's place. A small difference is closed by running the sound a little fast or slow
// (`trim`: at most ±0.3 %, about 5 cents of pitch, not heard); past 60 ms the sound is moved
// there with a short fade; past 3 s the picture jumps too, as without sound.
export const TRIM_MAX = 0.003;
/** How to close `d` (s the front is ahead of what is heard): 'trim', 'anchor' or 'jump'. */
export const followHow = (d) => Math.abs(d) > 3 ? 'jump' : Math.abs(d) > 0.06 ? 'anchor' : 'trim';
/** The speed that closes `d` in about 10 s (within 4 ms: its own speed). */
export function followTrim(d) {
  if (!Number.isFinite(d) || Math.abs(d) < 0.004) return 1;
  return 1 + Math.max(-TRIM_MAX, Math.min(TRIM_MAX, d * 0.1));
}
// Its volume slider (public/follow.js): 0 is off. From off, a touch turns the sound on at the
// level touched, at least 20 %; near the bottom (under 6 %) is off.
export const FOLLOW_VOL_MIN = 20, FOLLOW_VOL_OFF = 6;
/** A follower's Player's `movedOn` (see the constructor): the stream it copies ended short; true once `keyNow()` (what the
 * main screen reports it shows) is no longer `key`, within `ms` (the report of the next title comes a moment after its
 * stream began: the one before ended then). Still the same after `ms`: a real drop, reconnected as before. */
export const movedOnFrom = (key, keyNow, ms = 2500) => () => new Promise((done) => {
  const until = performance.now() + ms;
  const look = () => { if (keyNow() !== key) done(true); else if (performance.now() >= until) done(false); else setTimeout(look, 100); };
  look();
});
/** Where the main screen is now, from its last report (`sync`: its place on its stream's clock, playing or not, its speed,
 * and the server's time of the report) and the server's time now: {t, playing}, or null. A film's and a song's alike.
 * A report that seems to come from a moment still ahead (the two screens' measures of the server's clock differ by a few
 * ms) is counted back from, not held: held, the place stood still that long after every report and the picture with it. */
export function followPlace(y, now) {
  if (!y || !Number.isFinite(y.t) || !Number.isFinite(y.at)) return null;
  return { t: y.playing ? y.t + (now - y.at) / 1000 * (y.rate || 1) : y.t, playing: !!y.playing };
}
/** Where a stream asked for at `asked` begins (`from`: its X-Start). A recording of a service's own player on the server (a
 * film of Netflix's or Crunchyroll's: `realtime` with `liveSeek`, not live) starts where that player is, which need not be
 * where it was asked for: the service may have gone on to its next episode by itself. Waited for at the place asked, its
 * sound was let go as too early and the player stayed "buffering" for good (2026-12-14). A live one counts from its own
 * beginning each time: connected again at 160 s, it stood still for 160 s (2026-12-25). (Not to a
 * follower, which joins the main screen's stream partway.) Anything else: where it was asked. */
export const recordedFrom = (asked, from, { realtime, liveSeek, live, followFn } = {}) => {
  const s = from === null || from === undefined || from === '' ? NaN : Number(from);
  if (!realtime || !Number.isFinite(s)) return asked;
  return (live && !followFn) || (!live && liveSeek && Math.abs(s - asked) > 2) ? s : asked;
};
/** How far the film's time is from its stream's on the main screen (its report's `sync.shift`): a film recorded on the server
 * and moved there keeps its stream (_rebase), so a follower, which plays that stream on its own clock, adds this to show the
 * film's time and its subtitles. 0 for anything else. */
export const filmShift = (st) => { const s = st && st.sync ? Number(st.sync.shift) : 0; return Number.isFinite(s) ? s : 0; };
// A source recorded live on the server (Spotify's one player: lib/spotify.js) is followed on its stream's own clock, which
// counts only the sound recorded (a pause or a move adds none), not on the song's: a move re-times the main screen's
// clock (_rebase) and not the stream.
/** The stream's own second at second `t` of the player's clock, from the newest pair of the two seen (`p`: {m: the
 * player's, r: the stream's, k: the speed between them}; none: the two are one). */
export const streamSecond = (p, t) => p ? p.r + (t - p.m) / (p.k || 1) : t;
/** Which stream a following screen plays for its main screen's song: the song, and for a live recording which stream of
 * it (`sync.n`: a reconnect, or the song again, is a new stream with its own clock). */
export const followSongKey = (st) => st && st.sk ? `${st.sk}/${st.id}${st.sync && st.sync.n ? `#${st.sync.n}` : ''}` : '';
/** Whether player `p`'s sound is heard now: playing, and its audio clock running and past the output's delay (it starts a
 * moment after 'playing', or after a pause: the browser starting the sound, the clock's own 60 ms; before that its place reads as where it
 * starts, which a follower took for "playing from here now": 33 ms early as a song started, 50–70 after a pause, measured). Only then is its place worth telling. */
export const soundHeard = (p) => !!p && p.state === 'playing' && !!p.clock && !!p.clock.running && (!p.clock.ctx || p.clock.ctx.currentTime >= Math.max(p.clock.anchorCtx, p.clock.resumedCtx || 0) + p.clock.latency);
let opened = 0; // streams opened on this page, for `streamNo`
export function followVolume(pct, on, press) {
  pct = Math.round(Math.max(0, Math.min(100, Number(pct) || 0)));
  if (!on && press) return Math.max(FOLLOW_VOL_MIN, pct);
  return pct < FOLLOW_VOL_OFF ? 0 : pct;
}

// The audio clock of a screen following with sound: it can also run `trim` fast or slow and
// be moved to another place with a short fade. (Only the following screen has one.)
class FollowClock extends AudioClock {
  constructor(ctx, st) { super(ctx, st); this.vol = 1; this.lined = 0; this.trimLo = 1; this.trimHi = 1; }
  reset() { super.reset(); this.trim = 1; }
  get speed() { return this.rate * this.trim; }
  now(ct = this.ctx.currentTime) {
    if (!this.started) return this.anchorMedia;
    const was = this.before;
    if (was && ct < this.anchorCtx) return was.media + Math.max(0, ct - was.ctx) * was.rate;
    return this.anchorMedia + Math.max(0, ct - this.anchorCtx) * this.speed;
  }
  setRate(r) { this._speed(r, this.trim); }
  // A new trim counts from the end of the sound already lined up (as a new speed does). Not
  // while the last one is still waiting for that: false then.
  setTrim(k) {
    if (this.before && this.ctx.currentTime < this.anchorCtx) return false;
    this._speed(this.rate, k);
    this.trimLo = Math.min(this.trimLo, k); this.trimHi = Math.max(this.trimHi, k);
    return true;
  }
  _speed(r, k) {
    if (r === this.rate && k === this.trim) return;
    if (this.started && this.lastEnd !== null) {
      const at = this.anchorCtx + (this.lastEnd - this.anchorMedia) / this.speed;
      this.before = { ctx: this.anchorCtx, media: this.anchorMedia, rate: this.speed };
      this.anchorCtx = at; this.anchorMedia = this.lastEnd;
    }
    this.rate = r; this.trim = k;
  }
  setVolume(v) {
    this.vol = v;
    const g = this.gain.gain, t = this.ctx.currentTime;
    g.cancelScheduledValues(t); g.setValueAtTime(v, t);
  }
  schedule(buf, ts) {
    const span = buf.duration * this.rate, len = buf.duration / this.trim;
    if (this.lastEnd !== null && Math.abs(ts - this.lastEnd) < 0.012 * this.rate) ts = this.lastEnd;
    this.lastEnd = ts + span;
    const when = this.anchorCtx + (ts - this.anchorMedia) / this.speed;
    const now = this.ctx.currentTime;
    if (when + len <= now) return;
    const s = this.ctx.createBufferSource();
    s.buffer = buf;
    s.playbackRate.value = this.trim;
    s.connect(this.gain);
    s.onended = () => this.sources.delete(s);
    if (when >= now) s.start(when); else s.start(now, (now - when) * this.trim);
    this._heard(Math.max(when, now), when + len);
    this.sources.add(s);
    this.lined++;
    this.scheduledUntil = Math.max(this.scheduledUntil, ts + span);
  }
  // `media` is now: what is lined up fades out over 15 ms and the sound from there fades in.
  reanchor(media) {
    const ctx = this.ctx, t = ctx.currentTime, F = 0.015;
    const old = this.gain, g = old.gain;
    g.cancelScheduledValues(t); g.setValueAtTime(g.value, t); g.linearRampToValueAtTime(0, t + F);
    for (const s of this.sources) { try { s.stop(t + F); } catch {} }
    this.sources.clear();
    setTimeout(() => { try { old.disconnect(); } catch {} }, 500);
    this.gain = ctx.createGain();
    this.gain.connect(ctx === sharedCtx && master ? master : ctx.destination);
    this.gain.gain.setValueAtTime(0, t); this.gain.gain.setValueAtTime(0, t + F); this.gain.gain.linearRampToValueAtTime(this.vol, t + 2 * F);
    this.before = null; this.lastEnd = null; this.endCtx = null; this.gapFrom = null; this.scheduledUntil = -Infinity; this.trim = 1;
    this.anchorCtx = t; this.anchorMedia = media; this.started = true;
  }
}
export const _FollowClock = FollowClock; // (for the tests)

// ---- A following screen's playback details (public/follow.js, public/watch.js) -------------------------------------
// How evenly its pictures come: each frame, while the details are shown, whether the player drew a new picture since the
// last. Nothing of it runs otherwise, and never on a main screen. Over the last minute: pictures a second, the gaps between
// them (middle, 95th, longest, and how many in each band), stalls (a gap over 2.5 pictures' time: a picture held), and the
// times the follower's clock was moved to the main screen's place (`stats.moves`, `stats.jumps`).
const BANDS = [25, 38, 46, 60, 100, 150];
export class FrameMeter {
  constructor() { this.p = null; this.raf = 0; }
  /** Measure player `p` from now (null: stop). */
  watch(p) {
    if (p === this.p) return;
    cancelAnimationFrame(this.raf);
    this.p = p; this.gaps = []; this.n = -1; this.at = 0; this.moves = [];
    if (!p) return;
    const loop = () => {
      if (this.p !== p) return;
      const now = performance.now(), n = p.stats.drawn, m = (p.stats.moves || 0) + (p.stats.jumps || 0);
      if (n !== this.n) { if (this.n >= 0 && p.state === 'playing') this.gaps.push([now, now - this.at]); this.n = n; this.at = now; }
      if (m !== this.m) { if (this.m != null) this.moves.push(now); this.m = m; }
      while (this.gaps.length && now - this.gaps[0][0] > 60e3) this.gaps.shift();
      while (this.moves.length && now - this.moves[0] > 60e3) this.moves.shift();
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }
  /** The details, two lines: `ms` from the main screen, the server's distance. */
  text(ms, rtt) {
    const p = this.p, g = this.gaps.map(x => x[1]).sort((a, b) => a - b);
    if (!p || g.length < 10) return `${ms > 0 ? '+' : ''}${ms} ms from the main screen · server ${Math.round(rtt)} ms away · measuring…`;
    const span = (performance.now() - this.gaps[0][0] + g[0]) / 1000, at = (q) => Math.round(g[Math.min(g.length - 1, Math.floor(q * g.length))]);
    const mid = g[g.length >> 1], stalls = g.filter(x => x > mid * 2.5).length, perMin = (k) => Math.round(k / span * 60);
    const band = BANDS.map((b, i) => { const lo = i ? BANDS[i - 1] : 0; return `${i ? lo : '<'}${i ? '–' : ''}${b} ${g.filter(x => x >= lo && x < b).length}`; }).join(' · ') + ` · >${BANDS[BANDS.length - 1]} ${g.filter(x => x >= BANDS[BANDS.length - 1]).length}`;
    const ready = p.frames ? p.frames.length : 0, dq = p.vdec ? p.vdec.decodeQueueSize : 0;
    return `${ms > 0 ? '+' : ''}${ms} ms from the main screen · ${(g.length / span).toFixed(1)} fps · ${perMin(stalls)} stalls a minute · clock moved ${perMin(this.moves.length)} a minute · ${ready} ready, ${dq} decoding · ${p.stats.dropped} dropped · server ${Math.round(rtt)} ms away\ngaps ms: middle ${at(0.5)}, 95% ${at(0.95)}, longest ${Math.round(g[g.length - 1])} · ${band}`;
  }
}

// Used when the stream has no audio track.
class WallClock {
  constructor() { this.rate = 1; this.reset(); }
  reset() { this.started = false; this.media = 0; this.at = 0; this.paused = true; this.scheduledUntil = Infinity; }
  start(media) { this.media = media; this.at = performance.now(); this.started = true; this.paused = false; }
  now() { return this.paused ? this.media : this.media + (performance.now() - this.at) / 1000 * this.rate; }
  seen() { return this.now(); } // (no steps: see AudioClock)
  get stepMs() { return 0; }
  set(media) { this.media = media; this.at = performance.now(); } // (following another screen: see _follow)
  pause() { if (!this.paused) { this.media = this.now(); this.paused = true; } }
  resume() { if (this.paused) { this.at = performance.now(); this.paused = false; } }
  get running() { return this.started && !this.paused; }
  get latency() { return 0; }
  setVolume() {}
  schedule() {}
  destroy() {}
}

export class Player extends EventTarget {
  // urlFor(t) returns the stream URL starting at t seconds.
  // Reopen with the same position (quality or audio change): reload().
  // opts.audioOnly: music, no picture (canvas may be null).
  // opts.silent: the picture only (the sound isn't even decoded).
  // opts.follow(): another screen's place, {t, playing}: this one keeps in step with it (the
  // rear screen following the front, public/follow.js). Null while it isn't known. Following
  // silent, the sound is kept undecoded, so sound(true) can turn it on with no break.
  // opts.standby: the song after the one playing, made ready without a sound: it reads its
  // first seconds and waits. follow() starts it where the other ends; wake() makes it the
  // listener's own, to be played like any other.
  constructor(canvas, urlFor, opts = {}) {
    super();
    this.audioOnly = !!opts.audioOnly;
    this.standby = !!opts.standby;
    this.wide = !!opts.wide; // (may hold minutes: ROOM_AHEAD)
    this.silent = !!opts.silent;
    this.followFn = opts.follow || null;
    // opts.movedOn(): a follower's stream ending short is asked about first: a Promise, true when the screen it follows went
    // on to another title (the server ends the stream it copied as that one starts). Expected then: no warning, no reconnect.
    // Of a title recorded from a service's own player: true when it has finished there.
    this.movedOn = opts.movedOn || null;
    // liveSeek(t) -> the second it really went to. For a source that plays in real time on the
    // server (Spotify): it is moved there and this stream carries on, see _rebase().
    this.liveSeek = opts.liveSeek || null;
    this.canvas = canvas;
    this.ctx2d = canvas ? canvas.getContext('2d', { alpha: false, desynchronized: true }) : null;
    // (Black until this video's own first picture: never the last frame of whatever played before. Done here, on the context as it is asked for above:
    // asking for the canvas's context anywhere else first, without those two settings, fixes it without them for good, and the picture then draws far slower.)
    if (this.ctx2d) { try { this.ctx2d.fillStyle = '#000'; this.ctx2d.fillRect(0, 0, canvas.width, canvas.height); } catch {} }
    this.urlFor = urlFor;
    this.state = 'idle';
    this.wantPlay = false;
    this.duration = 0;
    this.live = false;
    this.height = 0;
    this.volume = 1;
    this.epoch = 0;
    this.lostAt = 0; this.cameAt = 0; // (_arrived)
    this.stats = { troubles: [], drawn: 0, dropped: 0, stalls: 0, reconnects: 0, mode: '', codec: '', size: '', since: Date.now(), // (what Diagnostics shows of this playback)
      gaps: 0, gapMax: 0, leadMin: null, long: 0, longMax: 0, hitch: 0, // (how the sound kept up: see pageSpeed above)
      // What the screen could draw, while playing in view: of the pictures dropped, those the drawing loop had no turn for
      // (`over`: a 60-a-second video on a screen drawing 50) as against those lost; the loop's `turns` and the time they
      // took (`playMs`); the stream's own pictures a second (`fps`, by its pictures over the seconds of it played); the audio
      // clock's step (`step`, ms). Pictures that passed out of view are `unseen`, not dropped. Admin → Sessions judges by these.
      over: 0, turns: 0, playMs: 0, fps: 0, step: 0, unseen: 0,
      vBytes: 0, vSecs: 0 }; // (the picture as it came: its bytes over its seconds is the bitrate the playback details show)
    this.fpsN = 0; this.fpsS = 0; this.lastT = null;
    this.destroyed = false;
    if (audioLead == null) audioLead = pageSpeed().ms > SLOW_MS ? LEAD_SLOW : LEAD_MIN;
    if (!this.standby) activate(this);
    this._tick = this._tick.bind(this);
    this._lastTick = 0;
    requestAnimationFrame(this._rafLoop = () => { if (!this.destroyed) { this._tick(); requestAnimationFrame(this._rafLoop); } });
    // Backup loop for when rAF is throttled; ticks only if rAF has gone quiet.
    // (At > 18 ms it runs every 20 ms when rAF is throttled, enough for 30 and 50 fps. It was > 15 ms, under rAF's own
    // 16.7 at 60 a second: a frame a little late got an extra turn just before it, for nothing.)
    this._timer = setInterval(() => { if (performance.now() - this._lastTick > 18) this._tick(); }, 20);
  }

  _emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }
  _set(state, error) {
    if (this.state === state && !error) return;
    this.state = state;
    if (!this.audioOnly) keepAwake(this, state === 'playing' || state === 'buffering'); // (the screen stays on while a picture plays: awake.js)
    this._emit('state', { state, error });
  }

  get currentTime() {
    if (!this.clock || !this.clock.started) return this.target || 0;
    return Math.max(0, this.clock.now() - this.clock.latency * (this.clock.rate || 1));
  }
  // Seconds held and not played yet.
  get held() { const n = this._ahead(); return Number.isFinite(n) ? Math.max(0, n) : 0; }
  // The second of this stream's own clock being heard (what a screen following a live recording keeps in step on:
  // phones.js `sync`). Held where it was while a move is under way (_rebase), until the first sound from the new place.
  get streamTime() {
    if (this.rebasing || (this.aNext != null && !this.rawPair)) return this.rawHeld ?? this.currentTime;
    return streamSecond(this.rawPair, this.currentTime);
  }

  // ---- One song into the next without a gap ------------------------------------------------
  // When, on the audio clock, the last of this song's sound will have played. Null until the
  // whole song has arrived (and for anything that isn't plain sound at its own speed).
  get endsAt() {
    const c = this.clock;
    if (!this.eof || !this.hasAudio || this.hasVideo || !c || !c.started || c.rate !== 1 || c.before || this.state !== 'playing') return null;
    return c.anchorCtx + (this.lastA - c.anchorMedia);
  }
  wake() { this.standby = false; if (this.clock) this.clock.held = false; if (!this.destroyed) activate(this); }
  // Standing by and ready: start at `at` on the audio clock. False when it isn't ready.
  // A song from Spotify has nothing yet (its sound comes only as it plays, from the moment the
  // song before ends): it starts at `at` with the first sound to arrive (see _tick).
  follow(at) {
    if (this.standby && !this.destroyed && this.liveSeek && this.state === 'buffering' && !this.pendingAudio.length) {
      this.wake();
      this.wantPlay = true;
      this.followAt = at;
      return true;
    }
    if (!this.standby || this.destroyed || this.state !== 'paused' || !this.hasAudio || !this.clock || !this.clock.startAt || !this.pendingAudio.length) return false;
    this.wake();
    this.wantPlay = true;
    this.clock.startAt(this.target, at);
    this._set('playing');
    return true;
  }
  // This song's sound is all lined up and another follows it: it plays out, and no longer stops or starts the clock.
  handOff() { if (this.clock) this.clock.held = true; this.wantPlay = false; }

  get paused() { return !this.wantPlay; } // (as a <video> has it: what the steering-wheel buttons ask)

  async open(start = 0) {
    this.wantPlay = !this.standby;
    this.retries = 0;
    await this._open(start);
  }

  /** A screen that follows this one ran dry. It can hold no more than this one is behind what has arrived, so of a video
   *  that arrives only as it plays, this one waits once until it holds STALL_BUFFER, and they all have that much in hand. */
  holdBack() {
    if (this.followFn || !this.realtime || !this.hasVideo || this.state !== 'playing' || this.eof || this.held > STALL_BUFFER - 1) return false;
    this.dryAt = Date.now(); this.afterStall = true;
    this.clock.pause();
    this._set('buffering');
    return true;
  }
  play() {
    this.wantPlay = true;
    clearTimeout(this.liveTimer);
    // A live stream paused for a while was let go (see pause()): it carries on from where it was paused, that much behind live.
    if (this.liveHeld) { this.liveHeld = false; this.liveBehind = Math.min(this.behind, this.dvr - 30); this._open(this.currentTime); return; }
    // A recording of a screen (a Spotify episode's video) ended when it was paused: asked for again from the same second.
    if (this.heldAt != null) { const t = this.heldAt; this.heldAt = null; this._open(t); return; }
    if (this.state === 'paused') {
      if (this.clock.started) this.clock.resume(); else this.clock.start(this.target);
      this._set('playing');
    } else if (this.state === 'ended') this._open(0);
    else if (this.state === 'error') { this.retries = 0; this._open(this.target || 0); }
  }

  pause() {
    this.wantPlay = false;
    if (this.state === 'playing') { this.clock.pause(); this._set('paused'); }
    // A live stream that can be gone back in: after 20 s of pause its stream is let go (it
    // would only be held up on the server), and Play asks for it again from the same place.
    clearTimeout(this.liveTimer);
    if (this.live && this.dvr) this.liveTimer = setTimeout(() => {
      if (this.wantPlay || this.destroyed || this.state !== 'paused') return;
      this.liveHeld = true;
      if (this.abort) this.abort.abort();
    }, 20000);
  }

  // ---- A live stream that keeps its last while (YouTube keeps up to an hour) --------------
  // `dvr` is how far back it goes (s; 0 when it can't be gone back in). How far behind live
  // the picture is: where this stream started, plus the time gone by since, less what has
  // played. So a pause falls behind, a skip forward catches up, and playing holds the distance.
  get behind() {
    if (!this.live || !this.dvr) return 0;
    return Math.max(0, Math.min(this.dvr, this.b0 + (performance.now() - this.w0) / 1000 - (this.currentTime - this.c0)));
  }
  // To `b` seconds behind live (0 is live). Inside what is held it is immediate; otherwise
  // the stream is opened again from that far back.
  seekBehind(b) {
    if (!this.live || !this.dvr) return;
    b = Math.max(0, Math.min(Number(b) || 0, this.dvr - 30));
    const delta = this.behind - b; // seconds forward in what is being watched
    if (Math.abs(delta) < 4) return; // (already there, or as live as it gets)
    clearTimeout(this.liveTimer); 
    if (!this.liveHeld && this._jump(this.currentTime + delta)) return;
    this.liveHeld = false;
    this.liveBehind = b;
    this._open(this.currentTime);
  }

  seek(t) {
    if (this.live) { if (this.dvr) this.seekBehind(this.behind - (t - this.currentTime)); return; }
    const max = this.duration ? Math.max(0, this.duration - 0.5) : Infinity;
    t = Math.max(0, Math.min(t, max));
    if (this.realtime && this.liveSeek && this.clock && (this.vdec || this.adec) && !this.rebasing) return this._rebase(t);
    if (!this._jump(t)) this._open(t);
  }

  // A seek in a stream that arrives only as it plays: the source is asked to move, the stream
  // stays open, and what arrives from then on is counted from the new place. Whatever comes in
  // while the source is moving (and for a moment after: it was already on its way) is from
  // the old place and is let go. If the source can't, the stream is opened again there.
  async _rebase(t) {
    const epoch = this.epoch;
    this.rawHeld = this.streamTime; this.rawPair = null; // (streamTime)
    this.rebasing = true;
    this.target = t;
    this.clock.reset(); this.clock.pause(); this.clock.anchorMedia = t;
    for (const f of this.frames) f.close();
    this.frames = []; this.vq = []; this.pendingAudio = []; this.aq = []; this.aqi = 0; this.vback = []; this.aback = [];
    if (this.vdec && this.vcfg) { try { this.vdec.reset(); this.vdec.configure(this.vcfg); } catch {} }
    // (The sound's decoder too: Chrome's times what it gives back by counting on from the first piece it was given, so
    // after the pieces let go below its times would no longer be the stream's: streamTime, measured 90–200 ms off.)
    if (this.adec && this.acfg) { try { this.adec.reset(); this.adec.configure(this.acfg); } catch {} }
    this.needKey = true; this.previewed = false;
    this._set('buffering');
    this._emit('time');
    let at = null;
    try { at = Number(await this.liveSeek(t)); } catch {}
    if (epoch !== this.epoch || this.destroyed) return;
    if (!(at >= 0)) { this.rebasing = false; this._open(t); return; }
    await sleep(200);
    if (epoch !== this.epoch || this.destroyed) return;
    at += 0.2 * (this.rate || 1); // (it played on while we waited)
    this.tShift = at - (this.rawV > -Infinity ? this.rawV : at); // the picture's times, from here on
    this.aNext = at; this.lastA = at; this.lastV = at;
    this.target = at; this.clock.anchorMedia = at;
    this.rebasing = false;
    this.quick = true; // (start again on the least that plays: the wait has already been had)
    this._emit('time');
  }

  // A seek to somewhere already held (up to a minute ahead and 25 s back, or minutes: ROOM_AHEAD) is done here and
  // now: nothing is asked of the server and the stream being read carries on. The picture
  // starts again from the keyframe before the place, the sound from the buffer that covers
  // it. False when the place isn't held (then the stream is opened again there).
  _jump(t) {
    if (this.realtime || this.destroyed || !this.clock || (!this.vdec && !this.adec)) return false; // (sound from Spotify arrives only as it plays: nothing is held ahead)
    if (this.state !== 'playing' && this.state !== 'paused' && this.state !== 'buffering') return false;
    const end = Math.min(this.hasVideo ? this.lastV : Infinity, this.hasAudio ? this.lastA : Infinity);
    if (!(t < end - (this.eof ? 0.2 : START_BUFFER + 0.3))) return false;
    const rate = this.rate || 1;
    let vAll = null, k = -1, aAll = null, j = 0;
    if (this.hasVideo) {
      if (!this.vdec || this.vdec.state !== 'configured' || !this.vcfg) return false;
      vAll = this.vback.concat(this.vq);
      for (let i = 0; i < vAll.length && vAll[i].time <= t; i++) if (vAll[i].key) k = i;
      if (k < 0) return false;
    }
    let ai = -1;
    if (this.hasAudio && this.roomy) {
      if (!this.adec || this.adec.state !== 'configured' || !this.acfg) return false;
      for (let i = 0; i < this.aq.length; i++) if (!this.aq[i].mark && this.aq[i].time <= t + 0.05) ai = i;
      if (ai < 0) return false;
    } else if (this.hasAudio) {
      aAll = this.aback.concat(this.pendingAudio);
      if (!aAll.length || aAll[0].ts > t + 0.05) return false;
      while (j < aAll.length && aAll[j].ts + aAll[j].buf.duration * rate <= t) j++;
      if (j >= aAll.length) return false;
    }
    if (vAll) {
      const cfg = vAll[k].cfg || this.vcfg; // (the stream may have come back made another way: see _resume)
      try { this.vdec.reset(); this.vdec.configure(cfg); } catch { return false; }
      this.vcfg = cfg; this.switching = null;
      for (const f of this.frames) f.close();
      this.frames = [];
      this.vback = vAll.slice(0, k); this.vq = vAll.slice(k);
      this.needKey = true; this.flushed = false;
    }
    if (aAll) { this.aback = aAll.slice(0, j); this.pendingAudio = aAll.slice(j); }
    if (ai >= 0) { // (decoded again from there, two pieces early: the first a decoder gives is not whole)
      try { this.adec.reset(); this.adec.configure(this.acfg); } catch { return false; }
      this.aqi = Math.max(0, ai - 2); this.pendingAudio = []; this.aWait = null; this.aCut = null; this.aSkip = -Infinity;
    }
    this.target = t;
    this.afterStall = false;
    this.clock.reset(); this.clock.pause();
    this.clock.anchorMedia = t;
    this.previewed = false;
    this._set('buffering'); // (for a moment: _tick starts it again as soon as the first picture is decoded)
    this._emit('time');
    return true;
  }
  // What has just been shown is kept for a while, from a keyframe on, for a step back.
  _keepBack(s) {
    const b = this.vback;
    b.push(s);
    if (b.length % 48) return;
    const from = s.time - BACK_KEEP, most = this.roomy ? s.time - ROOM_BACK : from;
    let cut = 0, left = 0;
    for (const x of b) left += x.data.byteLength;
    let kept = left; // (bytes from the last cut on)
    for (let i = 1; i < b.length && b[i].time <= from; i++) {
      left -= b[i - 1].data.byteLength;
      if (b[i].key && (b[i].time <= most || kept > ROOM_BACK_BYTES)) { cut = i; kept = left; }
    }
    if (cut) b.splice(0, cut);
  }

  setVolume(v) { this.volume = v; if (this.clock) this.clock.setVolume(v); }

  // The source changed speed by itself (a Spotify episode, told to): the clock follows, the stream carries on.
  setRate(r) { this.rate = r; if (this.clock && this.clock.setRate) this.clock.setRate(r); else if (this.clock) this.clock.rate = r; }

  // Reopen at the current position, e.g. after urlFor changed (quality, audio track).
  reload() { this.retries = 0; this._open(this.currentTime); }
  /** The stream asked for again as it is wanted now (a better quality), from the end of what is held, which plays on
   *  meanwhile: nothing stops. False when it can't be done so (little held, live, recorded as it plays): see reload(). */
  carryOn() {
    if (this.state !== 'playing' || (this.join && !this.join.got) || this._ahead() < CARRY_MIN) return false;
    if (this.roomy && this._swap()) return true;
    if (this.eof) return false;
    const reading = this.abort;
    if (!this._resume()) return false;
    this.stats.reconnects--; // (asked for, not a drop)
    reading.abort(); // (its reader leaves quietly: _load)
    return true;
  }
  // With minutes held, what is held past SWAP_IN is replaced, once the better one is here (_swapIn): until then all of it
  // stays, so one that is slow to come, or never does, costs nothing.
  _swap() {
    if (!this.clock || this.vdec?.state !== 'configured' || (this.hasAudio && this.adec?.state !== 'configured')) return false;
    const k = this._keyFrom(this._place() + SWAP_IN);
    if (k < 0) return false;
    const reading = this.abort, at = this.vq[k].time;
    this.join = { at, end: null, wait: true, swap: true, was: this.eof };
    this.eof = false;
    reading.abort();
    this._load(at, this.epoch, this.join);
    return true;
  }
  _swapIn(j) {
    const soonest = this._place() + audioLead + 1; // (sound lined up already can't be taken back)
    let k = this._keyFrom(Math.max(j.at, soonest));
    if (k < 0) { k = this.vq.length - 1; while (k >= 0 && !(this.vq[k].key && !this.vq[k].hide)) k--; } // (skipped to near the end of what is held: from its last group)
    // (Skipped on meanwhile, well past where it was asked for: all of that would have to come, unseen, first. Asked for again from there.)
    if (k >= 0 && this.vq[k].time > j.at + 15) {
      this.join = null; this.eof = j.was;
      if (this._swap()) return false;
      this.join = j; this.eof = false;
      throw Object.assign(new Error('Skipped past it'), { fatal: false, why: 'changed' });
    }
    if (k < 0 || this.vq[k].time < soonest) throw Object.assign(new Error('The stream changed'), { restart: true, why: 'changed' });
    j.at = this.lastV = this.vq[k].time;
    this.vq.length = k;
    j.end = this.hasAudio ? this._cutSound(j.at) : j.at;
    j.swap = false;
    return true;
  }
  _place() { return this.clock && this.clock.started ? this.clock.now() : this.target; }
  _keyFrom(t) { return this.vq.findIndex(s => s.key && !s.hide && s.time >= t); }
  // Sound held packed (roomy) ends at `at`, or where the decoder already has it; answers where. The mark left there has the
  // decoder start afresh for what is added after it (_feedSound).
  _cutSound(at) {
    const q = this.aq, p = this.pendingAudio;
    let n = q.length, end;
    while (n > this.aqi && !q[n - 1].mark && q[n - 1].time + q[n - 1].duration / 2 > at) n--;
    q.length = n;
    if (n > this.aqi) end = q[n - 1].mark ? q[n - 1].end : q[n - 1].time + q[n - 1].duration;
    else {
      let m = p.length;
      while (m && p[m - 1].ts + p[m - 1].buf.duration / 2 > at) m--;
      p.length = m;
      end = m ? p[m - 1].ts + p[m - 1].buf.duration : Math.max(this.clock.scheduledUntil, this._place());
      this.aCut = end; // (what the decoder still has past it comes again)
      while (n && !q[n - 1].mark && q[n - 1].time + q[n - 1].duration / 2 > end) n--; // (nor twice after a step back)
      q.length = this.aqi = n;
    }
    q.push({ mark: true, time: end, duration: 0, end });
    this.lastA = end;
    return end;
  }
  // How far ahead to read now (s).
  _room() {
    if (this.standby) return STANDBY_AHEAD;
    if (!this.roomy) return AHEAD_MAX;
    const now = performance.now();
    if (!(now - this.weighedAt < 500)) { this.weighedAt = now; this.weight = 0; for (const s of this.vq) this.weight += s.data.byteLength; }
    if (this.weight > ROOM_BYTES) return AHEAD_MAX;
    return Math.min(ROOM_AHEAD, AHEAD_MAX + ROOM_GROW * Math.max(0, this._place() - this.c0));
  }

  destroy() {
    this.destroyed = true;
    keepAwake(this, false);
    clearTimeout(this.liveTimer);
    if (activePlayer === this) activate(null);
    clearInterval(this._timer);
    this._teardown();
    if (this.clock) this.clock.destroy();
  }

  // ---- internals ------------------------------------------------------------

  _teardown() {
    this.epoch++;
    if (this.abort) this.abort.abort();
    for (const d of [this.vdec, this.adec]) { if (d && d.state !== 'closed') try { d.close(); } catch {} }
    this.vdec = this.adec = null;
    for (const f of this.frames || []) f.close();
    this.frames = []; this.vq = []; this.pendingAudio = []; this.aq = []; this.aqi = 0;
    this.vback = []; this.aback = []; // what has just played (see _jump)
    this.roomy = false; this.aWait = null; this.aCut = null; this.aSkip = -Infinity; this.weighedAt = -Infinity; // (roomy: see ROOM_AHEAD)
    this.akq = null; this.soundIn = false; // (following silent: the sound kept, see sound())
    if (this.clock) { this.clock.reset(); this.clock.pause(); }
  }

  async _open(start) {
    this.heldAt = null; this.liveHeld = false; clearTimeout(this.liveTimer);
    this._teardown();
    const epoch = this.epoch;
    this.target = start;
    this.afterStall = false;
    this.followAt = null;
    this.eof = false; this.eofTold = false;
    this.lastV = this.lastA = -Infinity;
    this.rawV = -Infinity; this.tShift = 0; this.rebasing = false;
    this.rawPair = null; this.rawHeld = null; this.streamNo = ++opened; // (streamTime, followSongKey)
    this.hasVideo = this.hasAudio = false;
    this.needKey = true;
    this.flushed = false;
    this.previewed = false;
    this._set('buffering');
    this._emit('time');
    this.join = null; this.resumeTries = 0; this.dryTries = 0;
    await this._load(start, epoch, null);
  }

  // Reads the stream from `start`. `join`: this stream carries on from what is already held
  // (see _resume()), so nothing is set up again and only what comes after it is taken.
  async _load(start, epoch, join) {
    this.abort = new AbortController();
    try {
      // A stream that never answers, or goes silent, is reconnected rather than waited on for ever.
      const abort = this.abort;
      // (waitWhile: while it's true at the deadline, the wait starts over. A paused song from
      // Spotify sends nothing until it plays again, and that isn't a stall.)
      const within = (promise, ms, what, why, waitWhile) => {
        let timer;
        const late = new Promise((_, no) => {
          const due = () => { if (waitWhile && waitWhile()) { timer = setTimeout(due, ms); return; } no(Object.assign(new Error(what), { fatal: false, why, n: ms / 1000 })); abort.abort(); };
          timer = setTimeout(due, ms);
        });
        promise.catch(() => {});
        return Promise.race([promise, late]).finally(() => clearTimeout(timer));
      };
      const res = await within(fetch(this.urlFor(start, this.liveBehind || 0), { signal: abort.signal, cache: 'no-store', credentials: 'same-origin' }), START_TIMEOUT_MS, 'TesFlix took too long to start this. Try again.', 'start');
      if (!res.ok) {
        let msg = 'TesFlix didn’t answer. Try again.';
        console.warn('Stream answered', res.status);
        try { const j = await res.json(); msg = j.error || msg; if (j.ref) msg += ` (ref ${j.ref})`; } catch {} // (the reference of the server's record of it)
        throw Object.assign(new Error(msg), { fatal: res.status !== 503 && res.status < 500, why: 'answer', n: res.status });
      }
      if (epoch !== this.epoch) return;
      if (!join) {
      this.live = res.headers.get('X-Live') === '1';
      this.dvr = this.live ? Number(res.headers.get('X-Dvr')) || 0 : 0;
      this.b0 = Number(res.headers.get('X-Behind')) || 0; this.w0 = performance.now(); this.c0 = start;
      this.rate = Number(res.headers.get('X-Speed')) || 1; // what the server did, which the clock must match
      if (this.clock) this.clock.rate = this.rate;
      this.aNext = null;
      // Sound that arrives only as fast as it plays (a song from Spotify): waiting for 1.2 s of it
      // is 1.2 s of silence, so it starts on less, and waits for more only after a gap.
      this.realtime = res.headers.get('X-Realtime') === '1';
      this.duration = this.live ? 0 : (Number(res.headers.get('X-Duration')) || this.duration);
      this.target = this._startOf(start, res.headers); // (a recording of a service's own player: from where it really is)
      this.height = Number(res.headers.get('X-Height')) || 0;
      this.stats.mode = res.headers.get('X-Video') || '';
      this.c0 = this.target; // (how far behind live is counted from where this stream begins)
      this._emit('info');
      } else { this.height = Number(res.headers.get('X-Height')) || this.height; this.stats.mode = res.headers.get('X-Video') || this.stats.mode; } // (another quality: carryOn)
      let vcfg = this.vcfg; // how this stream's picture is to be decoded (on each of its keyframes)
      const demux = new Fmp4Demuxer();
      const reader = res.body.getReader();
      for (;;) {
        while (epoch === this.epoch && this._ahead() > this._room()) await sleep(250);
        if (epoch !== this.epoch) { reader.cancel().catch(() => {}); return; }
        const { value, done } = await within(reader.read(), STALL_TIMEOUT_MS, 'The connection stalled. Try again.', 'silent', () => this.audioOnly && !this.wantPlay);
        if (epoch !== this.epoch) return;
        if (done) break;
        this._arrived();
        const out = demux.push(value);
        if (out.tracks) {
          if (!join) await this._configure(out.tracks, epoch);
          else if (!await this._joinTracks(out.tracks)) throw Object.assign(new Error('The stream changed'), { restart: true, why: 'changed' }); // (made a way that can't be joined on: start over from here)
          vcfg = this.vlast;
        }
        if (epoch !== this.epoch) return;
        if (join && join.swap && out.samples.length && !this._swapIn(join)) return;
        if (out.samples.length) { this.retries = 0; this.resumeTries = 0; this.dryTries = 0; if (join) join.got = true; }
        for (const s of out.samples) {
          if (s.trackId !== (s.kind === 'video' ? this.vTrack : this.aTrack)) { this._otherSample(s); continue; } // (a track this player doesn't play)
          if (s.kind === 'video') { this.rawV = s.time + s.duration; this.stats.vBytes += s.data.byteLength; this.stats.vSecs += s.duration; } // (rawV: as the stream numbers it, before any move of the source)
          if (this.rebasing) continue; // from the place being left
          if (s.kind === 'video') {
            if (join) {
              if (join.wait) { if (!s.key) continue; join.wait = false; }
              if (s.time < join.at - 0.004) s.hide = true; // already held: decoded (what follows is built on it), never shown
            }
            if (s.key) s.cfg = vcfg;
            s.time += this.tShift; this.vq.push(s); this.lastV = Math.max(this.lastV, s.time + s.duration);
          }
          else if (this.akq) this._keepSound(s); // (following: see sound())
          else if (this.adec) {
            if (join && this.roomy && s.time < join.end - 3 * s.duration) continue; // (held already; the last few start the decoder: _cutSound)
            if (this.aNext == null) this.lastA = Math.max(this.lastA, s.time + s.duration); // (once the sound's time is counted here, _takeAudio keeps this)
            this.aq.push(s); // (decoded a little each turn: _feedSound)
          }
        }
      }
      // Nothing arrived at all: usually a hiccup at the source, so retry a couple of times first.
      if (!this.hasVideo && !(this.audioOnly && this.hasAudio)) throw Object.assign(new Error(this.audioOnly ? 'This song didn’t play' : 'There’s no picture in this video'), { fatal: this.retries >= 2, why: 'empty' });
      // (Paused: the recording of a live title ended with it, and Play asks for it again. Reconnected instead, it was recorded, and played on in its page, all through the pause.)
      if (this.live && this.realtime && this.hasVideo && !this.wantPlay) { if (this.dvr) this.liveHeld = true; else this.heldAt = this.currentTime; return; }
      // A live channel never really ends: the provider dropped us, so reconnect.
      if (this.live) throw Object.assign(new Error('The channel stopped. Try again.'), { fatal: false, why: 'ended' });
      // A stream that stops well short of the known duration was cut off
      // (server restart, tunnel hiccup): reconnect instead of ending.
      const lastAt = this.hasVideo ? this.lastV : this.lastA;
      if (this.realtime && this.hasVideo && !this.wantPlay && this.duration && lastAt < this.duration - 3) { this.heldAt = this.currentTime; return; } // (see play())
      if (this.duration && lastAt < this.duration - 3) {
        if (this.movedOn && await this.movedOn().catch(() => false)) { if (epoch === this.epoch) this.eof = true; return; } // (what it held plays out; its screen opens the next title)
        if (epoch !== this.epoch) return;
        console.warn(`Stream ended early at ${lastAt.toFixed(1)} s`);
        throw Object.assign(new Error(this.audioOnly ? 'The song stopped. Try again.' : 'The video stopped. Try again.'), { fatal: false, why: 'ended' });
      }
      this.eof = true;
    } catch (err) {
      if (epoch !== this.epoch || err.name === 'AbortError') return;
      if (!err.why) err.why = err instanceof TypeError ? 'net' : 'other'; // (a fetch or a read that failed: the connection was lost)
      this._fail(err);
    }
  }
  // What went wrong along the way and why, for the owner's Sessions (lib/sessions.js troubles): [seconds from the start, what,
  // why, a number]. 's' ran dry, 'r' the connection was given up and made again, 'b' something arrived again, 'e' stopped.
  _trouble(what, why, n = 0) {
    const s = this.stats;
    if (s.troubles && s.troubles.length < 40) s.troubles.push([Math.round((Date.now() - s.since) / 1000), what, why, Math.round(n * 10) / 10]);
  }
  _arrived() {
    const now = performance.now();
    if (this.lostAt) { this._trouble('b', '', (now - this.lostAt) / 1000); this.lostAt = 0; }
    this.cameAt = now;
  }

  _fail(err) {
    if (this.join && this.join.swap && err.why) err.fatal = false; // (what is held plays on, and its rest is asked for from its end)
    const again = !err.fatal && !this.destroyed && this.retries < MAX_RETRIES;
    const why = err.why || 'decode', j = this.join;
    if (j && j.swap && j.was && err.why && !this.destroyed) { this.join = null; this.eof = true; return; } // (all of it is held, and the better one didn't come)
    if (!this.destroyed && !(again && this.lostAt && this.lostWhy === why)) this._trouble(again ? 'r' : 'e', why, err.n); // (tried over and over for one reason: said once, and when it is back)
    if (again) { this.lostWhy = why; this.lostAt = this.lostAt || performance.now(); }
    if (!err.fatal && !this.destroyed && !err.restart && this._resume()) return;
    if (!err.fatal && this.retries < MAX_RETRIES && !this.destroyed) {
      this.retries++;
      // (A following player asks again where the screen it follows is now: its own place may be in a stream of that screen's
      // that has ended, which the server still holds for a while. Asked there, it played the same second over and over, 2026-12-14.)
      const f = this.followFn ? this.followFn() : null;
      const at = f && Number.isFinite(f.t) ? f.t : this.currentTime;
      this.stats.reconnects++;
      console.warn(`stream interrupted (${err.message}); reconnecting at ${at.toFixed(1)} s`);
      setTimeout(() => { if (!this.destroyed) this._open(at); }, 800 * this.retries);
      return;
    }
    this._teardown();
    this._set('error', err.message || String(err));
  }

  // The connection dropped (or went quiet) partway. What is held (_room) goes
  // on playing, and the stream is asked for again from where the held part ends: the picture
  // from its last whole group (a keyframe on), the sound from its last piece. If the
  // connection is back before the held part runs out, nothing is seen or heard of it.
  // False when it can't be done this way (nothing whole is held, a live or real-time stream,
  // a speed): then the stream is opened again at the place being watched, as before.
  _resume() {
    if (this.live || this.realtime || this.rebasing || this.aNext != null || (this.rate || 1) !== 1 || !this.clock) return false;
    if (this.state !== 'playing' && this.state !== 'paused' && this.state !== 'buffering') return false;
    if (!this.hasVideo && !this.hasAudio) return false;
    if (this.hasVideo && (!this.vdec || this.vdec.state !== 'configured')) return false;
    if (this.hasAudio && (!this.adec || this.adec.state !== 'configured')) return false;
    if (this.join && (this.join.got || this.join.swap)) this.join = null; // (it had carried on, and dropped again: from where that ends)
    if (!this.join) {
      let at = null;
      if (this.hasVideo) {
        let k = this.vq.length - 1;
        while (k >= 0 && !(this.vq[k].key && !this.vq[k].hide)) k--;
        if (k < 0) return false;
        at = this.vq[k].time;
        this.vq.length = k; // (the last group may be cut short: it comes again)
        this.lastV = at;
      }
      this.join = { at, end: null, wait: false };
    }
    const dry = this.state === 'buffering' && this._ahead() < 0.3; // nothing left to play
    this.dryTries = dry ? this.dryTries + 1 : 0;
    if (this.dryTries > DRY_TRIES) return false;
    this.join.wait = this.hasVideo;
    if (!this.resumeTries) this.stats.reconnects++; // (counted once, however many tries it takes)
    this.resumeTries++;
    const epoch = this.epoch;
    const wait = Math.min(this.wantPlay ? 5000 : 15000, 700 * this.resumeTries);
    console.warn(`stream interrupted; ${this._ahead().toFixed(0)} s held, asking again from ${(this.join.at ?? this.lastA).toFixed(1)} s`);
    setTimeout(() => { if (epoch === this.epoch && !this.destroyed) this._rejoin(epoch); }, wait);
    return true;
  }
  async _rejoin(epoch) {
    const j = this.join;
    if (j.end == null) {
      let end = j.at;
      if (this.hasAudio && this.roomy) end = this._cutSound(j.at);
      else if (this.hasAudio) {
        this._feedSound(Infinity);
        try { await this.adec.flush(); } catch {} // (what the sound decoder still had comes out first)
        if (epoch !== this.epoch || this.destroyed || this.join !== j) return;
        const p = this.pendingAudio;
        if (j.at != null) { let n = p.length; while (n && p[n - 1].ts + p[n - 1].buf.duration / 2 > j.at) n--; p.length = n; }
        const last = p[p.length - 1] || this.aback[this.aback.length - 1];
        end = last ? last.ts + last.buf.duration : (j.at ?? this.lastA);
        this.lastA = end;
      }
      j.end = end;
      if (j.at == null) j.at = end;
    }
    await this._load(Math.max(0, Math.min(j.at, j.end)), epoch, j);
  }
  // The stream asked for again: can it carry on from what is held? The sound must be the same
  // kind. The picture may be made differently (Plex converts to another size from one time
  // to the next): then the decoder is set up anew at the join (see _feedVideo).
  async _joinTracks(tracks) {
    const list = [...tracks.values()];
    const v = list.find(t => t.kind === 'video' && t.supported);
    const a = list.find(t => t.kind === 'audio' && t.supported);
    if (this.hasAudio && (!a || !this.acfg || a.codec !== this.acfg.codec || a.sampleRate !== this.acfg.sampleRate || a.channels !== this.acfg.numberOfChannels)) return false;
    if (!this.hasVideo) return true;
    if (!v) return false;
    const bytes = (x) => !x ? new Uint8Array(0) : x instanceof Uint8Array ? x : ArrayBuffer.isView(x) ? new Uint8Array(x.buffer, x.byteOffset, x.byteLength) : new Uint8Array(x);
    const same = (x, y) => { x = bytes(x); y = bytes(y); return x.length === y.length && x.every((b, i) => b === y[i]); };
    const was = this.vlast;
    if (v.codec === was.codec && v.width === was.codedWidth && v.height === was.codedHeight && same(v.description, was.description)) return true;
    const cfg = { codec: v.codec, codedWidth: v.width, codedHeight: v.height, description: v.description };
    if (!(await VideoDecoder.isConfigSupported(cfg).catch(() => ({ supported: false }))).supported) return false;
    this.vlast = cfg;
    return true;
  }

  // The sound this player plays, of the stream's tracks: the first it can. (A multi-view's player picks its first tile's, and
  // plays the others itself: public/multiplayer.js.)
  // Where the stream answered from begins, for asked second `start`.
  _startOf(start, headers) { return recordedFrom(start, headers.get('X-Start'), this); }
  _pickAudio(list) { return list.find(t => t.kind === 'audio' && t.supported); }
  // A sample of a track this player doesn't play: let go.
  _otherSample() {}

  async _configure(tracks, epoch) {
    const list = [...tracks.values()];
    const v = list.find(t => t.kind === 'video' && t.supported);
    const at = this._pickAudio(list);
    const a = this.silent ? null : at;
    // The tracks this player plays: the stream's samples of any other go to _otherSample (a multi-view's other sounds).
    this.vTrack = v ? v.id : null; this.aTrack = at ? at.id : null;
    if (!v && !this.audioOnly) throw Object.assign(new Error('This video can’t play in the vehicle.'), { fatal: true });
    if (!v && !a) throw Object.assign(new Error('This song can’t play in the vehicle.'), { fatal: true });

    if (v) {
    const vconfig = { codec: v.codec, codedWidth: v.width, codedHeight: v.height, description: v.description };
    const vs = await VideoDecoder.isConfigSupported(vconfig).catch(() => ({ supported: false }));
    if (!vs.supported) { console.warn(`Can’t decode ${v.codec}`); throw Object.assign(new Error('This video can’t play in the vehicle.'), { fatal: true }); }
    if (epoch !== this.epoch) return;
    this.vdec = new VideoDecoder({
      output: (f) => {
        if (epoch !== this.epoch || f.timestamp < 0) return f.close(); // (below zero: see `hide` in _feedVideo)
        // Pre-roll after a seek: frames before the target are decoded but not shown.
        if (f.timestamp / 1e6 < this.target - 0.05) { f.close(); return; }
        this.frames.push(f);
      },
      error: (e) => { if (epoch === this.epoch) { console.warn('Video decode error:', e.message); this._fail(Object.assign(new Error('The video stopped. Try again.'), { fatal: false })); } },
    });
    this.vdec.configure(vconfig);
    this.vcfg = this.vlast = vconfig; // (vcfg: what the decoder is set to now; vlast: the newest stream's)
    this.switching = null;
    this.hasVideo = true;
    this.stats.codec = v.codec + (a ? ` + ${a.codec}` : '');
    this.stats.size = `${v.width}×${v.height}`;
    } else this.stats.codec = a.codec;

    let aok = false;
    if (a) {
      const aconfig = { codec: a.codec, sampleRate: a.sampleRate, numberOfChannels: a.channels, description: a.description };
      aok = typeof AudioDecoder !== 'undefined' && (await AudioDecoder.isConfigSupported(aconfig).catch(() => ({ supported: false }))).supported; // (none: picture only)
      if (epoch !== this.epoch) return;
      if (aok) {
        this.adec = new AudioDecoder({
          output: (d) => { if (epoch === this.epoch) this._takeAudio(d); else d.close(); },
          error: (e) => { if (epoch === this.epoch) { console.warn('Audio decode error:', e.message); this._fail(Object.assign(new Error(this.audioOnly ? 'The song stopped. Try again.' : 'The video stopped. Try again.'), { fatal: false })); } },
        });
        this.adec.configure(aconfig);
        this.acfg = aconfig;
      } else console.warn('audio codec not supported, playing without sound:', a.codec);
    }
    // Following silent: the sound is kept as it arrives, undecoded, if this browser could play it.
    this.aKeep = null;
    if (!a && at && this.followFn) {
      const cfg = { codec: at.codec, sampleRate: at.sampleRate, numberOfChannels: at.channels, description: at.description };
      const ok = typeof AudioDecoder !== 'undefined' && (await AudioDecoder.isConfigSupported(cfg).catch(() => ({ supported: false }))).supported;
      if (epoch !== this.epoch) return;
      this.aKeep = { cfg, ok: !!ok };
      if (ok) { this.akq = []; this.akqEnd = -Infinity; }
    }
    this.hasAudio = aok;
    this.roomy = this.wide && this.hasVideo && !this.live && !this.realtime && (this.rate || 1) === 1 && !this.followFn;
    if (this.clock) this.clock.destroy();
    this.clock = aok ? new (this.followFn ? FollowClock : AudioClock)(audioContext(), this.stats) : new WallClock();
    this.clock.held = this.standby;
    this.clock.rate = this.rate || 1;
    this.clock.setVolume(this.volume);
    this.clock.anchorMedia = this.target;
    // (Not a song told to start where the one before ends, follow(): that one is still playing on the shared clock. Found
    // 2026-12-09 with a stand-in Spotify: its first sound came after follow(), this suspended the clock, and the song played silent to its end.)
    if (this.followAt == null) this.clock.pause();
    this._emit('info');
    if (!this.silent && this.aKeep) this._soundStart(); // (turned on while this was being set up)
  }

  // ---- Following: the sound on or off ------------------------------------------------------
  /** Whether this stream's sound can be heard here (null until known). Following only. */
  get soundable() { return !this.clock ? null : this.hasAudio || !!(this.aKeep && this.aKeep.ok); }
  /** On (call it from a tap: browsers start sound only then) or off. Off only mutes it, so on again is at once. */
  sound(on) {
    if (!this.followFn) return false;
    this.setVolume(on ? 1 : 0);
    if (!on) return true;
    const ctx = audioContext();
    if (ctx.state !== 'running' && this.state !== 'paused') ctx.resume().catch(() => {});
    if (this.hasAudio || this.adec) return true;
    this.silent = false; // (not set up yet: it is, with sound)
    return this._soundStart() || !this.clock;
  }
  // The sound kept so far is decoded from the place being shown; _soundSwap then moves the
  // player from the wall clock to the sound's, where the picture is, so it never stops.
  _soundStart() {
    const k = this.aKeep, epoch = this.epoch;
    if (!k || !k.ok || this.adec || !this.akq || !this.clock) return false;
    this.silent = false;
    try {
      this.adec = new AudioDecoder({
        output: (d) => { if (epoch === this.epoch) this._takeAudio(d); else d.close(); },
        error: (e) => { if (epoch === this.epoch) { console.warn('Audio decode error:', e.message); this._fail(Object.assign(new Error('The video stopped. Try again.'), { fatal: false })); } },
      });
      this.adec.configure(k.cfg);
    } catch { this.adec = null; return false; }
    this.acfg = k.cfg;
    const from = (this.clock.started ? this.clock.now() : this.target) - 0.2;
    const q = this.akq;
    this.akqi = 0;
    while (this.akqi < q.length && q[this.akqi].time + q[this.akqi].duration < from) this.akqi++;
    if (q.length) this.lastA = Math.max(this.lastA, q[q.length - 1].time + q[q.length - 1].duration);
    this._feedKept();
    this.soundIn = true;
    return true;
  }
  // The sound kept while silent is decoded half a second a tick (all of a minute at once would
  // hold up the picture), then, caught up, as it arrives.
  _feedKept() {
    const q = this.akq, d = this.adec;
    if (!q || !d || d.state !== 'configured') return;
    for (let n = 0; n < 24 && this.akqi < q.length; n++) {
      const s = q[this.akqi++];
      d.decode(new EncodedAudioChunk({ type: 'key', timestamp: Math.round(s.time * 1e6), duration: Math.round(s.duration * 1e6), data: s.data }));
    }
    if (this.akqi >= q.length) { this.akq = null; this.akqi = 0; }
    else if (this.akqi > 512) { q.splice(0, this.akqi); this.akqi = 0; }
  }
  // The stream's sound is handed to the decoder a few pieces a turn (`max`), not as it arrives: the stream comes up to a
  // minute ahead in a rush, and each piece the decoder hands back is copied out on this page's thread, so a minute at once
  // held up the picture, the controls and the lining up of the sound for seconds on a slow processor.
  _feedSound(max = SOUND_TURN) {
    const q = this.aq, d = this.adec;
    if (!d || d.state !== 'configured' || this.aqi >= q.length || this.aWait) return;
    if (this.roomy && this._soundAhead() > SOUND_HELD) return;
    for (let n = 0; n < max && this.aqi < q.length && (max === Infinity || d.decodeQueueSize < 2 * Math.max(max, SOUND_TURN)); n++) {
      const s = q[this.aqi++];
      if (s.mark) { // (another stream's sound from here on: what the decoder still has comes out first)
        const tok = this.aWait = {};
        d.flush().catch(() => {}).then(() => { if (this.aWait === tok) { this.aWait = null; this.aCut = null; this.aSkip = s.end; } });
        break;
      }
      d.decode(new EncodedAudioChunk({ type: 'key', timestamp: Math.round(s.time * 1e6), duration: Math.round(s.duration * 1e6), data: s.data }));
    }
    if (this.roomy) { // (kept, packed, for a step back)
      const from = this._place() - ROOM_BACK - 5;
      if (this.aqi > 512 && q[512].time < from) { q.splice(0, 512); this.aqi -= 512; }
    } else if (this.aqi >= q.length) { q.length = 0; this.aqi = 0; }
    else if (this.aqi > 512) { q.splice(0, this.aqi); this.aqi = 0; }
  }
  // Seconds of sound decoded ahead of the clock (lined up or not): what can be heard without the decoder.
  _soundAhead() {
    const c = this.clock, p = this.pendingAudio, last = p[p.length - 1];
    const end = Math.max(c ? c.scheduledUntil : -Infinity, last ? last.ts + last.buf.duration * (this.rate || 1) : -Infinity);
    return end - (c && c.started ? c.now() : this.target);
  }
  _soundSwap() {
    const c = this.clock, p = this.pendingAudio, ctx = audioContext();
    if (!(c instanceof WallClock)) { this.soundIn = false; return; }
    if ((this.state !== 'playing' && this.state !== 'paused') || !c.started) return; // (starting: once it plays)
    if (this.state === 'playing' && ctx.state !== 'running') return; // (the browser hasn't started the sound yet)
    const m = c.now();
    if (!p.length || p[p.length - 1].ts < m + 0.3) return; // (decoded far enough)
    const a = new FollowClock(ctx, this.stats);
    a.rate = this.rate || 1;
    a.setVolume(this.volume);
    a.anchorCtx = ctx.currentTime; a.anchorMedia = m + a.latency * a.rate; a.started = true; // (heard where the picture is: currentTime goes on as it was)
    if (this.state === 'paused') a.pause();
    this.clock = a;
    c.destroy();
    this.hasAudio = true;
    this.soundIn = false;
    this.stats.codec += ` + ${this.acfg.codec}`;
  }
  // Following silent: the sound as it arrives, from 2 s behind the place shown.
  _keepSound(s) {
    if (!(s.time > this.akqEnd)) return; // (a stream asked for again sends some twice)
    this.akqEnd = s.time;
    this.lastA = Math.max(this.lastA, s.time + s.duration);
    const k = this.akq;
    k.push(s);
    if (this.adec || k.length % 64) return; // (once on, _feedKept takes them from the front)
    const from = (this.clock && this.clock.started ? this.clock.now() : this.target) - 2;
    let n = 0;
    while (n < k.length && k[n].time + k[n].duration < from) n++;
    if (n) k.splice(0, n);
  }

  _takeAudio(d) {
    try {
      let ts = d.timestamp / 1e6;
      const dur = d.numberOfFrames / d.sampleRate;
      // At a speed each piece of sound covers `rate` times its own length of the video, but the
      // browser's decoder times what it gives back as if it covered just its length: so from
      // the first piece of a stream on, the time is counted here.
      if (this.rebasing) return;
      if (this.rate !== 1 || this.aNext != null) { const raw = ts; if (this.aNext == null) this.aNext = ts; ts = this.aNext; this.aNext += dur * this.rate; this.lastA = this.aNext; this.rawPair = { m: ts, r: raw, k: this.rate || 1 }; } // (once counting, always: a speed may be changed back to 1 mid-stream. rawPair: streamTime)
      if (ts + dur * (this.rate || 1) < this.target + 0.001) return; // (also the encoder's lead-in piece, which ends where the sound starts)
      if (this.roomy) { if (ts < this.aSkip - dur / 2 || (this.aCut != null && ts > this.aCut - dur / 2)) return; } // (_cutSound)
      else if (this.join && this.join.end != null && ts < this.join.end - dur / 2) return; // (already held, from before the connection dropped)
      const ctx = audioContext();
      const buf = ctx.createBuffer(d.numberOfChannels, d.numberOfFrames, d.sampleRate);
      copySound(d, buf); // (straight in: no copy in between, where the browser converts as it copies)
      this.pendingAudio.push({ ts, buf });
    } finally { d.close(); }
  }

  // Seconds of media demuxed ahead of the clock (the smaller of the tracks).
  _ahead() {
    if (!this.hasVideo && !this.hasAudio) return 0; // nothing configured yet: keep reading
    const now = this.clock && this.clock.started ? this.clock.now() : this.target;
    const v = this.hasVideo ? this.lastV : Infinity;
    const a = this.hasAudio ? this.lastA : Infinity;
    return Math.min(v, a) - now;
  }

  _feedVideo() {
    const d = this.vdec;
    if (!d || d.state !== 'configured') return;
    while (this.vq.length && d.decodeQueueSize < 4 && this.frames.length + d.decodeQueueSize < MAX_FRAMES) {
      const s = this.vq[0];
      // A keyframe from a stream made differently: what the decoder still has comes out, then it is set up for this one.
      if (s.key && s.cfg && s.cfg !== this.vcfg) {
        if (!this.switching) {
          const tok = this.switching = {};
          d.flush().catch(() => {}).then(() => {
            if (this.switching !== tok || this.vdec !== d || d.state === 'closed') return;
            this.switching = null;
            try { d.configure(s.cfg); this.vcfg = s.cfg; this.stats.size = `${s.cfg.codedWidth}×${s.cfg.codedHeight}`; } catch { this._fail(Object.assign(new Error('The video stopped. Try again.'), { fatal: false, restart: true })); }
          });
        }
        return;
      }
      this.vq.shift();
      this._keepBack(s);
      if (this.needKey) { if (!s.key) continue; this.needKey = false; }
      d.decode(new EncodedVideoChunk({
        type: s.key ? 'key' : 'delta', timestamp: s.hide ? -1 - Math.round(s.time * 1e6) : Math.round(s.time * 1e6), duration: Math.round(s.duration * 1e6), data: s.data,
      }));
    }
    // At end of stream, flush so the last frames come out of the decoder.
    if (this.eof && !this.vq.length && !this.flushed && d.decodeQueueSize === 0) {
      this.flushed = true;
      d.flush().catch(() => {});
    }
  }

  _feedAudio() {
    if (!this.hasAudio || !this.clock.started) return;
    const c = this.clock;
    // What was still lined up, when more was ready last time (else it is the network that kept it low, not this page).
    if (this.fedFull && this.state === 'playing' && c.endCtx != null) { const ms = Math.round((c.endCtx - c.ctx.currentTime) * 1000); if (this.stats.leadMin == null || ms < this.stats.leadMin) this.stats.leadMin = ms; }
    if (this.state === 'playing' && c.ctx.state === 'running' && !(this.eof && !this.pendingAudio.length)) c.dry(c.ctx.currentTime); // (the clock past all that was lined up: a gap)
    const horizon = c.now() + audioLead;
    while (this.pendingAudio.length && this.pendingAudio[0].ts < horizon) {
      const { ts, buf } = this.pendingAudio.shift();
      c.schedule(buf, ts);
      if (this.roomy) continue; // (a step back decodes it again: aq)
      this.aback.push({ ts, buf });
      while (this.aback.length && this.aback[0].ts < ts - BACK_KEEP - 2) this.aback.shift();
    }
    this.fedFull = this.pendingAudio.length > 0;
    if (this.stats.gaps > (this.gapsTold || 0)) {
      const n = this.stats.gaps - (this.gapsTold || 0);
      this.gapsTold = this.stats.gaps;
      audioLead = Math.min(LEAD_MAX, audioLead + 1); // (a gap: more lined up from now on)
      this._emit('gap', { n }); // (music counts them over a sitting)
    }
  }

  _draw(frame) {
    // H.264 stores the picture in blocks of 16, so a frame can hold hidden rows and columns past
    // its right and bottom edges (1918×802 is stored as 1920×816). What they hold is the encoder's
    // business, and some leave them empty, which is green. The decoder's color is half the
    // picture's size and smoothed, so the last row and column take some of that green. Where a
    // frame has such padding, the last two pixels of that edge are left out.
    const v = frame.visibleRect;
    const w = frame.displayWidth - (v && frame.codedWidth > v.x + v.width ? 2 : 0);
    const h = frame.displayHeight - (v && frame.codedHeight > v.y + v.height ? 2 : 0);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.ctx2d.drawImage(frame, 0, 0, w, h, 0, 0, w, h);
    // A small copy for whoever asked (the mini bar, while the viewer itself is put away).
    const m = this.mirror;
    if (m && m.isConnected) { try { (m._ctx || (m._ctx = m.getContext('2d'))).drawImage(frame, 0, 0, w, h, 0, 0, m.width, m.height); } catch {} }
  }

  _readyToStart() {
    if (this.hasVideo && !this.frames.length) return false;
    if (!this.hasVideo && !this.pendingAudio.length && !this.eof) return false;
    const need = startNeed({ realtime: this.realtime, hasVideo: this.hasVideo, quick: this.quick, afterStall: this.afterStall, rt: rtNeed, dryAgo: this.followFn ? Infinity : Date.now() - (this.dryAt || 0) }); // (a screen that follows keeps to its main screen's place: more in hand comes from that one, holdBack)
    // The sound counts as far as it is decoded, not as far as it has arrived: on a slow processor the decoded sound trailed
    // what had arrived by seconds, and starting on what had only arrived ran dry at once, again and again.
    const allIn = this.eof && this.aqi >= this.aq.length && (!this.adec || this.adec.decodeQueueSize === 0);
    const audioReady = !this.hasAudio || allIn || this._soundAhead() >= need;
    return audioReady && (this._ahead() >= need || this.eof);
  }

  // Following another screen: its play and pause, and its place. A small difference moves this
  // clock (a frame held or skipped); a big one jumps there (in what is held, else from the server).
  _follow() {
    const f = this.followFn();
    if (!f || !Number.isFinite(f.t)) return;
    if (this.state === 'buffering') this.wantPlay = !!f.playing; // (it starts, or not, once ready)
    else if (f.playing !== this.wantPlay && (this.state === 'playing' || this.state === 'paused')) { if (f.playing) this.play(); else this.pause(); }
    if (this.state !== 'playing' && this.state !== 'paused') return; // (starting, or waiting for more: it starts at the right place)
    const heard = !!this.clock.reanchor; // (with sound: what is heard is kept on the front's place)
    const d = f.t - (heard ? this.currentTime : this.clock.now());
    if (Math.abs(d) > 3 || (heard && followHow(d) === 'anchor' && performance.now() - (this.fAnchor || 0) > 1000 && !this._anchorSound(f.t))) {
      if (performance.now() - (this.fJump || 0) < 2000) return;
      this.fJump = performance.now();
      this.stats.jumps = (this.stats.jumps || 0) + 1;
      if (this.live || !this._jump(f.t)) this._open(f.t);
      return;
    }
    if (heard) {
      if (this.state !== 'playing' || followHow(d) !== 'trim') return;
      this.fd = this.fd == null ? d : this.fd + (d - this.fd) * 0.1; // (smoothed: the clocks tick in steps of a few ms)
      this.clock.setTrim(followTrim(this.fd));
      return;
    }
    if (Math.abs(d) > 0.03 && this.clock.set) { this.clock.set(f.t); this.stats.moves = (this.stats.moves || 0) + 1; }
  }
  // More than 60 ms off with sound: what is heard moves to the front's place `t`, with a short
  // fade, from the sound held. False when that isn't held (then it jumps, as without sound).
  _anchorSound(t) {
    const c = this.clock, rate = this.rate || 1, media = t + c.latency * rate;
    const all = this.aback.concat(this.pendingAudio);
    let j = 0;
    while (j < all.length && all[j].ts + all[j].buf.duration * rate <= media) j++;
    if (!all.length || all[0].ts > media + 0.05 || j >= all.length) return false;
    this.aback = all.slice(0, j); this.pendingAudio = all.slice(j);
    c.reanchor(media);
    this.fAnchor = performance.now(); this.fd = null;
    this.stats.anchors = (this.stats.anchors || 0) + 1;
    return true;
  }

  _tick() {
    const was = this._lastTick;
    this._lastTick = performance.now();
    // How long the page held this turn up: past a quarter of a second, the sound is lined up at least twice that far ahead.
    const held = this._lastTick - was;
    if (this.state === 'playing' && was && document.visibilityState === 'visible') {
      if (held > this.stats.hitch) this.stats.hitch = Math.round(held);
      if (held > 250 && 2 * held / 1000 + 0.25 > audioLead) audioLead = Math.min(LEAD_MAX, 2 * held / 1000 + 0.25);
    }
    if (this.destroyed || !this.clock || (!this.vdec && !(this.audioOnly && this.adec))) return;
    if (this.akq && this.adec) this._feedKept();
    this._feedSound(held > 250 ? 4 * SOUND_TURN : SOUND_TURN); // (out of view a turn comes about once a second)
    if (this.soundIn) this._soundSwap();
    if (this.followFn) this._follow();
    this._feedVideo();

    // Following the song before (Spotify): on its clock from the first sound, if that is in time.
    if (this.state === 'buffering' && this.followAt != null && this.pendingAudio.length && this.clock.startAt) {
      const at = this.followAt;
      this.followAt = null;
      if (at > this.clock.ctx.currentTime - 0.5) { this.clock.startAt(Math.min(this.pendingAudio[0].ts, this.target + 0.05), at); this._set('playing'); } // (its first sound exactly there, not the few ms into it that its times begin at)
    }
    if (this.state === 'buffering' && this._readyToStart()) {
      if (!this.previewed && this.frames.length) { this._draw(this.frames[0]); this.previewed = true; }
      if (this.wantPlay) {
        if (this.clock.started) this.clock.resume(); else this.clock.start(this.target);
        this.quick = false; this.afterStall = false;
        this._set('playing');
      } else this._set('paused');
    }

    this._feedAudio();

    if (this.state === 'playing') {
      // All of it has arrived: said once, before it can end (the song after it is lined up on this).
      if (this.eof && !this.eofTold) { this.eofTold = true; this._emit('alllined'); }
      const t = this.currentTime, c = this.clock, st = this.stats;
      // Out of view the page has a turn about once a second and the picture falls behind; back in view it catches up through
      // what came due meanwhile (measured: 10 s hidden, then 230 pictures let go). Neither is the screen's: counted
      // `unseen`, until a picture is drawn within 0.1 s of its time again.
      const shown = document.visibilityState === 'visible', counted = shown && !this.away;
      const pt = Math.max(0, c.seen() - c.latency * (c.rate || 1)); // (the picture's place: AudioClock.seen)
      // A picture let go that came due after the last turn had no turn of its own: more than the screen draws (`over`,
      // counted in `dropped` too). One that was due at the last turn wasn't ready then: lost. After a move of the place
      // (a seek), what is let go on the way to it was never to be shown.
      const prev = this.lastT, moved = prev == null || pt < prev || pt - prev > 1;
      let due = null, n = 0;
      while (this.frames.length && this.frames[0].timestamp / 1e6 <= pt + 0.008) {
        if (due) { const ts = due.timestamp / 1e6; due.close(); if (!counted || moved) st.unseen++; else { st.dropped++; if (ts > prev + 0.008) st.over++; } }
        due = this.frames.shift(); n++;
      }
      if (due) { const late = pt - due.timestamp / 1e6; this._draw(due); due.close(); if (counted) st.drawn++; else st.unseen++; if (this.away && shown && late < 0.1) this.away = false; }
      if (!shown) this.away = true;
      if (counted && was && held < 250) { st.turns++; st.playMs += held; }
      if (counted && !moved && pt > prev) { this.fpsN += n; this.fpsS += pt - this.lastT; if (this.fpsS > 2) { const raw = this.fpsN / this.fpsS; if (!st.fps || Math.abs(raw - st.fps) > 0.08) st.fps = Math.round(raw * 10) / 10; } } // (the figure shown moves only once the measure is clearly past the next tenth: at 24.05 it flickered between 24 and 24.1)
      this.lastT = pt; st.step = c.stepMs;

      const videoDry = this.hasVideo && !this.frames.length && !this.vq.length && !this.eof && (!this.vdec || this.vdec.decodeQueueSize === 0) && pictureDry({ realtime: this.realtime, behind: this.clock.now() - this.lastV });
      const begun = !this.clock.ctx || this.clock.ctx.currentTime >= this.clock.anchorCtx; // (not while it waits for the song before to end)
      const audioDry = begun && this.hasAudio && !this.eof && !this.pendingAudio.length && this.clock.scheduledUntil < this.clock.now() + 0.15;
      if (videoDry || audioDry) {
        this.clock.pause();
        this._set('buffering');
        if (this.realtime) rtNeed = Math.min(START_BUFFER, rtNeed + 0.4);
        this.stats.stalls++;
        const [why, n] = dryWhy({ held, quiet: performance.now() - (this.cameAt || 0), videoDry, audioDry });
        this._trouble('s', why, n);
        this.afterStall = true; this.dryAt = Date.now();
        this._emit('stall'); // ran dry mid-play: the network can't keep up
      } else if (this.eof && !this.frames.length && !this.vq.length && t >= (this.realtime && !this.hasVideo ? this.lastA : Math.min(this.hasVideo ? this.lastV : this.lastA, this.duration || Infinity)) - 0.15) { // (a song from Spotify ends where its sound does: after a skip its clock can be a second ahead of the sound)
        this.wantPlay = false;
        this.clock.pause();
        this._set('ended');
        this._emit('ended');
      }
    }
    if (this.state === 'playing' || this.state === 'buffering') this._emit('time');
  }
}
