// Pure pieces of the game streams: the helpers' framing, keyframe detection,
// and the PlayStation → Moonlight controller translation.
import { frameParser, isKeyframe } from '../lib/games/relay.js';
import { adaptWatch, rungsUnder, ratesUnder } from '../lib/games/adapt.js';
import { flvReader, transcodeArgs } from '../lib/games/transcode.js';
import { psPadToMoonlight, psButtonsToMoonlight, ML } from '../lib/games/pcpad.js';

let failed = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${msg}`); if (!cond) failed++; };

// ---- framing ----
const frame = (type, payload) => { const h = Buffer.alloc(5); h[0] = type; h.writeUInt32BE(payload.length, 1); return Buffer.concat([h, payload]); };
const stream = Buffer.concat([frame(3, Buffer.from('{"t":"connected"}')), frame(1, Buffer.from([0, 0, 0, 0, 1, 0x65, 9])), frame(2, Buffer.alloc(0)), frame(2, Buffer.from('opus'))]);
for (const step of [1, 3, 7, stream.length]) {
  const got = [];
  const feed = frameParser((t, p) => got.push([t, Buffer.from(p).toString('hex')]));
  for (let i = 0; i < stream.length; i += step) feed(stream.subarray(i, i + step));
  ok(got.length === 4 && got[0][0] === 3 && got[1][0] === 1 && got[2][1] === '' && got[3][1] === Buffer.from('opus').toString('hex'), `framing survives ${step}-byte reads`);
}

// ---- keyframes ----
ok(isKeyframe(Buffer.from([0, 0, 0, 1, 0x67, 1, 0, 0, 0, 1, 0x68, 2, 0, 0, 1, 0x65, 3]), false), 'H.264 SPS+PPS+IDR is a keyframe');
ok(!isKeyframe(Buffer.from([0, 0, 0, 1, 0x41, 1, 2, 3, 4]), false), 'H.264 P slice is not');
ok(isKeyframe(Buffer.from([0, 0, 0, 1, 0x40, 1, 0, 0, 0, 1, 0x42, 1, 0, 0, 0, 1, 0x44, 1, 0, 0, 0, 1, 0x26, 1, 9]), true), 'HEVC VPS+SPS+PPS+IDR is a keyframe');
ok(!isKeyframe(Buffer.from([0, 0, 0, 1, 0x02, 1, 9, 9, 9]), true), 'HEVC trailing picture is not');

// ---- PlayStation pad -> Moonlight pad ----
// The car's bits, as public/game.js MAP sets them.
const B = (i) => 1 << i;
ok(psButtonsToMoonlight(B(0)) === ML.a && psButtonsToMoonlight(B(1)) === ML.b && psButtonsToMoonlight(B(2)) === ML.x && psButtonsToMoonlight(B(3)) === ML.y, 'Cross/Circle/Square/Triangle are A/B/X/Y');
ok(psButtonsToMoonlight(B(6) | B(7) | B(4) | B(5)) === (ML.up | ML.down | ML.left | ML.right), 'd-pad');
ok(psButtonsToMoonlight(B(8) | B(9) | B(10) | B(11)) === (ML.lb | ML.rb | ML.ls | ML.rs), 'L1 R1 L3 R3');
ok(psButtonsToMoonlight(B(12)) === ML.play && psButtonsToMoonlight(B(13)) === ML.back && psButtonsToMoonlight(B(14)) === ML.back && psButtonsToMoonlight(B(15)) === ML.special, 'Options, Create, touchpad, PS');
ok(psButtonsToMoonlight(B(16) | B(17)) === 0, 'L2/R2 travel as triggers, not buttons');
const pad = Buffer.alloc(16);
pad.writeUInt32LE(B(0) | B(16), 0); pad[4] = 200; pad[5] = 7;
pad.writeInt16LE(1000, 6); pad.writeInt16LE(-32768, 8); pad.writeInt16LE(-5, 10); pad.writeInt16LE(32767, 12);
const m = psPadToMoonlight(pad);
ok(m.length === 16 && m.readUInt32LE(0) === ML.a && m[4] === 200 && m[5] === 7, 'pad: buttons and triggers');
ok(m.readInt16LE(6) === 1000 && m.readInt16LE(8) === 32767 && m.readInt16LE(10) === -5 && m.readInt16LE(12) === -32767, 'pad: sticks, Y flipped to up-is-positive without overflow');

// ---- the picture follows the connection (lib/games/adapt.js) ----
{
  const src = { height: 1080, fps: 60, kbps: 15000 };
  const rungs = rungsUnder(src);
  ok(rungs.length === 5 && rungs.every(r => r.kbps <= 11250) && rungs[4].height === 720, 'five smaller pictures under 1080p60 at 15 Mb/s');
  ok(rungsUnder({ height: 720, fps: 30, kbps: 4000 }).every(r => r.height <= 720 && r.fps <= 30 && r.kbps <= 3000), 'none larger, faster or heavier than its source');
  for (const q of [[1080, 60, 15000], [1080, 30, 9000], [720, 60, 8000], [720, 30, 4000]]) {
    const r = rungsUnder({ height: q[0], fps: q[1], kbps: q[2] });
    ok(r.every(x => x.height >= 720 && x.fps >= 30) && r.at(-1).kbps === 1200 && r.every((x, i) => !i || x.kbps < r[i - 1].kbps), `${q[0]}p${q[1]}: steps down, never below 720p30: ${r.map(x => `${x.height}p${x.fps} ${x.kbps}`).join(', ')}`);
  }
  ok(ratesUnder(12000)[0].kbps === 8400 && ratesUnder(2000).every(r => r.kbps >= 1200), 'the lower rates asked of Xbox');
  // A made-up connection: `link` kb/s; the picture arrives at its level's rate; checked every 100 ms.
  const levels = [src, ...rungs];
  const run = (links) => {
    let now = 0, buffered = 0;
    const w = adaptWatch(levels, now), changes = [];
    for (const [secs, link] of links) {
      for (let i = 0; i < secs * 10; i++) {
        now += 100;
        const sent = levels[w.level()].kbps * 12.5; // bytes in 100 ms
        buffered = Math.max(0, buffered + sent - link * 12.5);
        const to = w(buffered, sent, now);
        if (to != null) { changes.push([now / 1000, to]); w.changed(to, now); }
      }
    }
    return { changes, level: w.level() };
  };
  ok(run([[60, 40000]]).changes.length === 0, 'a good connection: nothing changes');
  const drop = run([[5, 40000], [10, 3000]]);
  ok(drop.changes.length === 1 && drop.changes[0][0] < 6 && drop.changes[0][1] === 4 && rungs[3].kbps === 2000, `15 Mb/s onto 3 Mb/s: within a second, straight to the picture that fits (720p30 at 2), and no further: ${JSON.stringify(drop.changes)}`);
  const back = run([[5, 40000], [10, 3000], [40, 40000]]);
  ok(back.level === 0 && back.changes.slice(1).every(([, to], i, a) => to === (i ? a[i - 1][1] : 4) - 1), `the connection back: one level at a time to the source's own: ${JSON.stringify(back.changes)}`);
  const stuck = run([[5, 40000], [120, 2500]]);
  const ups = stuck.changes.filter(([, to], i, a) => i && to < a[i - 1][1]);
  ok(stuck.level === 4 && ups.length <= 5, `a connection that stays poor: tried upward less and less often (${ups.length} times in two minutes): ${JSON.stringify(stuck.changes)}`);
}

// ---- a smaller picture's output (lib/games/transcode.js) ----
{
  const u24 = (n) => [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  const tag = (body) => Buffer.from([9, ...u24(body.length), 0, 0, 0, 0, 0, 0, 0, ...body, 0, 0, 0, 0]);
  const sps = [0x67, 0x64, 0, 0x1f], pps = [0x68, 0xee];
  const flv = Buffer.concat([Buffer.from([0x46, 0x4c, 0x56, 1, 1, 0, 0, 0, 9, 0, 0, 0, 0]),
    Buffer.from([18, 0, 0, 3, 0, 0, 0, 0, 0, 0, 0, 1, 2, 3, 0, 0, 0, 0]), // (a script tag: passed over)
    tag([0x17, 0, 0, 0, 0, 1, 0x64, 0, 0x1f, 0xff, 0xe1, 0, sps.length, ...sps, 1, 0, pps.length, ...pps]),
    tag([0x17, 1, 0, 0, 0, 0, 0, 0, 3, 0x65, 1, 2]),
    tag([0x27, 1, 0, 0, 0, 0, 0, 0, 2, 0x41, 9, 0, 0, 0, 1, 0x06])]);
  for (const step of [1, 5, flv.length]) {
    const got = [];
    const feed = flvReader((au, key) => got.push([au.toString('hex'), key]));
    for (let i = 0; i < flv.length; i += step) feed(flv.subarray(i, i + step));
    ok(got.length === 2 && got[0][1] && got[0][0] === '0000000167640' + '01f' + '0000000168ee' + '00000001650102' && !got[1][1] && got[1][0] === '000000014109' + '0000000106', `FLV in ${step}-byte reads: a keyframe with its parameter sets, then a picture of two units`);
  }
  const a = transcodeArgs('libx264', { codec: 'h265', height: 1080, fps: 60 }, { height: 540, fps: 30, kbps: 1800 });
  ok(a.includes('hevc') && a.join(' ').includes('scale=-2:540') && a.join(' ').includes('3600k') && a.includes('source'), 'ffmpeg is asked for 540p at half the pictures, a keyframe for a keyframe');
  ok(!transcodeArgs('libx264', { codec: 'h264', height: 720, fps: 60 }, { height: 720, fps: 60, kbps: 5500 }).join(' ').includes('scale='), 'no resize when only the rate changes');
}

// ---- Xbox's picture size, and the data limit changed during a game ----
{
  const { deviceInfo, osOf } = await import('../lib/games/xbox.js'), { relayToCar } = await import('../lib/games/relay.js'), { coverAt, cover } = await import('../lib/cardart.js');
  const big = JSON.parse(deviceInfo(false)).dev, small = JSON.parse(deviceInfo(true)).dev;
  ok(big.os.name === 'windows' && big.displayInfo.dimensions.heightInPixels === 1080 && small.os.name === 'android' && small.displayInfo.dimensions.heightInPixels === 720 && osOf(true) === 'android', 'Xbox is told of a 1080p desktop, or of a 720p phone for Balanced and Data saver');
  const { PassThrough } = await import('node:stream'), sent = [], asked = [];
  let on = true;
  const ws = { readyState: 1, bufferedAmount: 9e6, send: (x) => { if (typeof x === 'string') sent.push(JSON.parse(x)); } }, tel = { log() {} };
  const r = relayToCar({ stdout: new PassThrough(), stdin: new PassThrough() }, ws, { tel, hevc: () => false, adapt: { kbps: 15000, height: 1080, fps: 60, on: () => on, setKbps: (k) => asked.push(k) } });
  await new Promise(x => setTimeout(x, 4200));
  const fell = asked.length; on = false; r.best(); const back = asked[asked.length - 1]; const n = asked.length;
  await new Promise(x => setTimeout(x, 2500)); r.done();
  ok(fell > 0 && asked[0] < 15000 && back === 15000 && asked.length === n, `Auto asks Xbox for less when the connection falls behind (${asked.slice(0, fell).join(', ')} kb/s); a fixed quality stops that, and asks for all of it again`);
  ok(coverAt('https://store-images.s-microsoft.com/image/a?w=600') && coverAt('https://img.nvidiagrid.net/apps/1/a.jpg') && coverAt('https://shared.akamai.steamstatic.com/a/library_600x900.jpg')
    && ['http://img.nvidiagrid.net/a', 'https://evil.example/https://img.nvidiagrid.net/a', 'https://img.nvidiagrid.net.evil.example/a', 'https://steamstatic.com.evil.example/a', 'https://img.nvidiagrid.net@evil.example/a', 'http://192.168.1.1/', '', null].every(u => !coverAt(u) && cover(u) === null),
    'a game’s cover is fetched from its service’s picture servers alone');
}

if (failed) { console.log(`${failed} failed`); process.exit(1); }
console.log('games: all good');
