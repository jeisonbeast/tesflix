// End-to-end check of the server's ffmpeg command plus the browser demuxer.
// Runs the real buildArgs() output, feeds the bytes to Fmp4Demuxer in random
// chunk sizes (like a network stream) and checks tracks, timing and keyframes.
// Usage: npm test   (needs ffmpeg on PATH; libx264 for the transcode cases)
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Fmp4Demuxer } from '../public/fmp4.js';
import { buildArgs, canCopyVideo, hevcOf, pickVersion, versionOf } from '../lib/ffmpeg-args.js';
import { Player } from '../public/player.js';
import { MultiPlayer } from '../public/multiplayer.js';

let failed = 0;
const check = (cond, msg) => { console.log((cond ? 'ok   ' : 'FAIL ') + msg); if (!cond) failed++; };

function run(args) {
  const r = spawnSync('ffmpeg', args, { maxBuffer: 512 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(r.stderr.toString());
  return new Uint8Array(r.stdout);
}

function demux(bytes) {
  const d = new Fmp4Demuxer();
  let tracks = null; const samples = [];
  for (let o = 0; o < bytes.length;) {
    const n = 1 + Math.floor(Math.random() * 70000);
    const r = d.push(bytes.subarray(o, o + n));
    if (r.tracks) tracks = r.tracks;
    samples.push(...r.samples);
    o += n;
  }
  const list = [...tracks.values()];
  return {
    v: list.find(t => t.kind === 'video'), a: list.find(t => t.kind === 'audio'),
    vs: samples.filter(s => s.kind === 'video'), as: samples.filter(s => s.kind === 'audio'),
    leftover: d.buf.length,
  };
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tesflix-test-'));
const h264 = path.join(tmp, 'h264.mp4');
const hevc = path.join(tmp, 'hevc.mkv');
run(['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=24', '-f', 'lavfi', '-i', 'sine=sample_rate=44100',
  '-t', '40', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '120', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ac', '2', h264]);

try {
  // 1. Test source from the start (what /api/stream/test serves).
  {
    const { v, a, vs, as, leftover } = demux(run(buildArgs({
      input: 'testsrc2=size=1280x720:rate=30', inputFormat: 'lavfi',
      extraInputs: [{ input: 'sine=frequency=440:sample_rate=48000', inputFormat: 'lavfi' }], duration: 10,
    })));
    check(v && v.codec.startsWith('avc1.64') && v.width === 1280 && v.height === 720, `test source: H.264 High ${v && v.codec} ${v && v.width}x${v && v.height}`);
    check(a && a.codec === 'mp4a.40.2' && a.sampleRate === 48000 && a.channels === 2, `test source: AAC ${a && a.sampleRate} Hz ${a && a.channels} ch`);
    // B-frame reordering puts the first presented frame a couple of frames in.
    check(vs.length === 300 && vs[0].key && vs[0].time >= 0 && vs[0].time < 0.1, `300 frames starting near 0 on a keyframe (${vs.length}, t0=${vs[0].time.toFixed(3)})`);
    const keys = vs.filter(s => s.key).map(s => s.time);
    check(keys.length === 5, `keyframe every 2 s (${keys.map(k => k.toFixed(1)).join(', ')})`);
    const aDur = as.reduce((s, x) => s + x.duration, 0);
    check(Math.abs(aDur - 10) < 0.1 && Math.abs(as[0].time) < 0.05, `audio covers 10 s from ${as[0].time.toFixed(3)} (${aDur.toFixed(2)} s)`);
    check(leftover === 0, 'stream parsed with no bytes left over');
  }

  // 2. H.264 file, copied, seek to 25 s: lands on the keyframe at or before 25 s with real timestamps.
  {
    const { vs, as } = demux(run(buildArgs({ input: h264, start: 25, copyVideo: true, localFiles: true })));
    check(vs[0].key && vs[0].time >= 20 - 0.01 && vs[0].time <= 25.01, `copy + seek 25 s: first frame is keyframe at ${vs[0].time.toFixed(2)} s`);
    check(as[0].time >= 24.5 && as[0].time <= 25.5, `copy + seek 25 s: audio starts at ${as[0].time.toFixed(2)} s`);
    const end = vs.at(-1).time + vs.at(-1).duration;
    check(Math.abs(end - 40) < 0.1, `copy + seek: runs to the end (${end.toFixed(2)} s)`);
  }

  // 3. Transcode with seek: 1080p in, keyframes every 2 s, real timestamps.
  {
    const { v, vs, as } = demux(run(buildArgs({ input: h264, start: 13, maxHeight: 720, duration: 6, localFiles: true })));
    check(v.height === 720 && v.width === 1280, `transcode scales 1080p down to ${v.width}x${v.height}`);
    check(vs[0].key && Math.abs(vs[0].time - 13) < 0.1, `transcode + seek 13 s: first keyframe at ${vs[0].time.toFixed(2)} s`);
    check(Math.abs(as[0].time - 13) < 0.1, `transcode + seek 13 s: audio at ${as[0].time.toFixed(2)} s`);
  }

  // 4. HEVC source is transcoded (if this ffmpeg has libx265).
  {
    const enc = spawnSync('ffmpeg', ['-hide_banner', '-encoders']).stdout.toString();
    if (enc.includes('libx265')) {
      run(['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=24', '-f', 'lavfi', '-i', 'sine',
        '-t', '6', '-c:v', 'libx265', '-preset', 'ultrafast', '-x265-params', 'log-level=error', '-c:a', 'ac3', hevc]);
      const { v, a, vs } = demux(run(buildArgs({ input: hevc, localFiles: true })));
      check(v.codec.startsWith('avc1.') && a.codec === 'mp4a.40.2' && vs.length === 144, `HEVC + AC3 source becomes ${v.codec} + ${a.codec} (${vs.length} frames)`);
      // 4b. …and sent as it is to a screen that decodes HEVC: hvc1 with its hvcC, the codec string WebCodecs is asked with,
      //     the sound still made AAC. From a seek too: the first picture a keyframe.
      {
        const { v, a, vs } = demux(run(buildArgs({ input: hevc, copyVideo: 'hevc', localFiles: true })));
        check(v.entry === 'hvc1' && /^hvc1\.1\.6\.L\d+\.[0-9A-F.]+$/.test(v.codec) && v.width === 640 && v.height === 360 && v.description.length > 23,
          `HEVC copied: ${v.codec} ${v.width}x${v.height}, hvcC ${v.description.length} bytes`);
        check(a.codec === 'mp4a.40.2' && vs.length === 144 && vs[0].key, `…AC3 made ${a.codec}, ${vs.length} frames, the first a keyframe`);
        const s = demux(run(buildArgs({ input: hevc, copyVideo: 'hevc', start: 3, localFiles: true })));
        check(s.vs[0].key && s.vs[0].time <= 3.01, `…seek 3 s: first frame a keyframe at ${s.vs[0].time.toFixed(2)} s`);
        const hevc10 = path.join(tmp, 'hevc10.mkv');
        run(['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=24', '-t', '2', '-c:v', 'libx265', '-preset', 'ultrafast',
          '-pix_fmt', 'yuv420p10le', '-x265-params', 'log-level=error', hevc10]);
        const t = demux(run(buildArgs({ input: hevc10, copyVideo: 'hevc', localFiles: true })));
        check(/^hvc1\.2\.4\.L\d+\./.test(t.v.codec), `HEVC Main 10 copied: ${t.v.codec}`);
      }
    } else console.log('skip HEVC case (no libx265 in this ffmpeg)');
  }

  // 5. A stream with four sounds (a multi-view's sheet, lib/multiview.js): the player reads it as it arrives, each sample
  //    going by its track. The ordinary player plays the picture and the sound it picked (the first), and nothing of the
  //    other three gets into its sound; a multi-view's player hands those three to lanes of their own (public/multiplayer.js).
  //    Run through the player's own _load and _configure, against stand-in decoders and Web Audio.
  {
    const four = run(['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30', ...[300, 400, 500, 600].flatMap(f => ['-f', 'lavfi', '-i', `sine=frequency=${f}:sample_rate=48000`]),
      '-t', '3', '-map', '0:v', '-map', '1:a', '-map', '2:a', '-map', '3:a', '-map', '4:a', '-c:v', 'libx264', '-preset', 'ultrafast', '-bf', '0', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ac', '2',
      '-f', 'mp4', '-movflags', '+frag_keyframe+empty_moov+default_base_moof+frag_discont', '-frag_duration', '250000', 'pipe:1']);
    const param = () => ({ value: 1, cancelScheduledValues() {}, setValueAtTime(v) { this.value = v; }, linearRampToValueAtTime(v) { this.value = v; } });
    class Ctx { constructor() { this.currentTime = 0; this.state = 'suspended'; this.destination = {}; } createGain() { return { gain: param(), connect() {}, disconnect() {} }; }
      createBuffer(ch, n, rate) { return { duration: n / rate, getChannelData: () => new Float32Array(n) }; } resume() { return Promise.resolve(); } suspend() { return Promise.resolve(); } }
    const decoders = [];
    class Dec { constructor(o) { this.o = o; this.state = 'unconfigured'; this.decodeQueueSize = 0; this.chunks = []; decoders.push(this); } static isConfigSupported() { return Promise.resolve({ supported: true }); }
      configure(c) { this.cfg = c; this.state = 'configured'; } decode(c) { this.chunks.push(c); } close() { this.state = 'closed'; } reset() {} flush() { return Promise.resolve(); } }
    Object.assign(globalThis, { window: globalThis, AudioContext: Ctx, VideoDecoder: Dec, AudioDecoder: Dec, EncodedAudioChunk: class { constructor(o) { Object.assign(this, o); } } });
    const play = async (P) => {
      const p = Object.create(P.prototype);
      Object.assign(p, { epoch: 1, volume: 1, rate: 1, target: 0, stats: { vBytes: 0, vSecs: 0 }, frames: [], vq: [], aq: [], aqi: 0, pendingAudio: [], vback: [], aback: [], lastV: -Infinity, lastA: -Infinity,
        heard: 0, muted: new Set(), lanes: new Map(), soundSlots: [], tiles: [], epochs: [], shown: [], frozen: new Map(), _emit() {}, urlFor: () => 'stream' });
      const others = [];
      if (P === Player) p._otherSample = (x) => { others.push(x.trackId); Player.prototype._otherSample.call(p, x); };
      const body = new ReadableStream({ start(c) { for (let o = 0; o < four.length; o += 50000) c.enqueue(four.subarray(o, o + 50000)); c.close(); } });
      const was = globalThis.fetch;
      globalThis.fetch = async () => new Response(body, { headers: { 'X-Live': '0', 'X-Duration': '0' } });
      try { await p._load(0, 1, null); } finally { globalThis.fetch = was; }
      return { p, others };
    };
    const { p, others } = await play(Player);
    const ids = (list) => [...new Set(list.map(x => x.trackId))].join();
    const count = (id) => others.filter(x => x === id).length;
    check(p.vTrack === 1 && p.aTrack === 2 && ids(p.vq) === '1' && ids(p.aq) === '2' && p.vq.length === 90, `the ordinary player: the picture (track ${ids(p.vq)}, ${p.vq.length} samples) and the sound it picked (track ${ids(p.aq)}) alone`);
    check([3, 4, 5].every(id => count(id) === p.aq.length) && others.length === 3 * p.aq.length, `…the other three sounds go by it, let go (${[3, 4, 5].map(count).join(', ')} samples each, as many as its own ${p.aq.length})`);
    decoders.length = 0;
    const m = (await play(MultiPlayer)).p;
    const lanes = [...m.lanes.values()];
    check(m.soundSlots.join() === '2,3,4,5' && m.aTrack === 2 && ids(m.aq) === '2' && lanes.map(l => l.id).join() === '3,4,5' && lanes.every(l => l.q.length === m.aq.length && ids(l.q) === String(l.id)),
      `a multi-view's player: its own sound track 2 (slot 0), and tracks ${lanes.map(l => `${l.id} (${l.q.length})`).join(', ')} each in a lane of its own`);
    check(lanes.every(l => l.gain.gain.value === 0) && m.clock.gain.gain.value === 1, '…the first tile heard, the others turned down');
    m.hear(2);
    check(m.clock.gain.gain.value === 0 && lanes.map(l => l.gain.gain.value).join() === '0,1,0', 'hear(2): the third tile’s lane up, the rest down');
    m.muteSlot(2, true);
    check(lanes.map(l => l.gain.gain.value).join() === '0,0,0' && m.clock.gain.gain.value === 0, 'a tile held still by a press of its own (multiview.js freeze): not heard, though chosen');
    m.muteSlot(2, false); m.hear(0);
    check(m.clock.gain.gain.value === 1 && lanes.map(l => l.gain.gain.value).join() === '0,0,0', '…let go, and the first tile chosen again: its own sound up, the lanes down');
  }

  // 6. Copy decision.
  check(canCopyVideo({ videoCodec: 'h264', height: 1080, bitrateKbps: 5000 }), 'copy: 1080p H.264 at 5 Mb/s');
  check(canCopyVideo({ videoCodec: 'h264', height: 1080, bitrateKbps: 5000 }, { hevc: 10 }) === 'h264', 'copy: H.264 says h264');
  check(!canCopyVideo({ videoCodec: 'hevc', height: 1080, bitrateKbps: 5000 }), 'transcode: HEVC to a screen that didn’t say it decodes it');
  check(canCopyVideo({ videoCodec: 'hevc', height: 1080, bitrateKbps: 5000, bitDepth: 8, profile: 'main' }, { hevc: 8 }) === 'hevc', 'copy: 8-bit HEVC to a screen that decodes Main');
  check(!canCopyVideo({ videoCodec: 'hevc', height: 1080, bitrateKbps: 5000, bitDepth: 10, profile: 'main 10' }, { hevc: 8 }), 'transcode: 10-bit HEVC to a screen that decodes Main only');
  check(canCopyVideo({ videoCodec: 'hevc', height: 1080, bitrateKbps: 5000, bitDepth: 10, profile: 'Main 10' }, { hevc: 10 }) === 'hevc', 'copy: 10-bit HEVC to a screen that decodes Main 10');
  check(!canCopyVideo({ videoCodec: 'hevc', height: 1080, bitrateKbps: 5000, bitDepth: 10, hdr: true }, { hevc: 10 }), 'transcode: HDR HEVC');
  check(!canCopyVideo({ videoCodec: 'hevc', height: 1080, bitrateKbps: 5000, bitDepth: 8, profile: 'Rext' }, { hevc: 10 }), 'transcode: HEVC range extension');
  check(!canCopyVideo({ videoCodec: 'hevc', height: 2160, bitrateKbps: 5000, bitDepth: 10 }, { hevc: 10 }), 'transcode: 4K HEVC');
  check(!canCopyVideo({ videoCodec: 'hevc', height: 1080, bitrateKbps: 20000, bitDepth: 10 }, { hevc: 10 }), 'transcode: HEVC above the bitrate cap');
  // 7. Which of a title's versions plays (pickVersion).
  const k4 = { videoCodec: 'hevc', height: 2160, bitrateKbps: 40000, bitDepth: 10, hdr: true }, hd = { videoCodec: 'h264', height: 1080, bitrateKbps: 8000 };
  const hd5 = { videoCodec: 'h264', height: 1080, bitrateKbps: 5000 }, x10 = { videoCodec: 'hevc', height: 1080, bitrateKbps: 4000, bitDepth: 10 }, sd = { videoCodec: 'h264', height: 480, bitrateKbps: 1500 };
  check(pickVersion([k4, hd5]) === 1, 'version: the 1080p H.264 one over 4K HDR HEVC');
  check(pickVersion([sd, hd5]) === 1, 'version: of two that play as they are, the taller');
  check(pickVersion([k4, x10]) === 1 && pickVersion([k4, x10], { hevc: 10 }) === 1, 'version: 1080p HEVC over 4K HDR, converted or sent as it is');
  check(pickVersion([x10, sd], { hevc: 10 }) === 0 && pickVersion([x10, sd]) === 1, 'version: 1080p HEVC to a screen that decodes it, else the SD H.264 that plays as it is');
  check(pickVersion([k4, hd]) === 1, 'version: none plays as it is (8 Mb/s over the cap): the SDR 1080p to convert, not 4K HDR');
  check(pickVersion([hd, { ...hd, bitrateKbps: 12000 }, k4], { maxHeight: 720 }) === 0, 'version: at 720p, the lighter 1080p to convert');
  check(pickVersion([hd5]) === 0 && pickVersion([]) === 0, 'version: one or none: the first');
  check(versionOf('1', 2) === 1 && versionOf('2', 2) === null && versionOf('x', 2) === null && versionOf(undefined, 2) === null, 'v= read as a version there is, else none');
  check(hevcOf('10') === 10 && hevcOf('8') === 8 && hevcOf('1') === 0 && hevcOf(undefined) === 0, 'hevc= read as 8, 10 or nothing');
  check(!canCopyVideo({ videoCodec: 'h264', height: 2160, bitrateKbps: 5000 }), 'transcode: 4K H.264');
  check(!canCopyVideo({ videoCodec: 'h264', height: 1080, bitrateKbps: 30000 }), 'transcode: 30 Mb/s remux');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
