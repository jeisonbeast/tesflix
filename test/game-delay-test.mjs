// The delay figures every game's session log carries (2026-12-12): the page's meter
// (public/game-delay.js), the route delay and the log's summary (lib/games/telemetry.js), the server's own leg and backlog
// (lib/games/relay.js), GeForce NOW's connection figures (public/gfn-stream.js netFigures) and Xbox's (lib/games/tc-xcloud.mjs
// svcFromStats, read from a real werift connection on this machine). Nothing here signs in anywhere.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';

process.env.CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tesflix-delay-'));
const { pct, delayMeter } = await import('../public/game-delay.js');
const telemetry = await import('../lib/games/telemetry.js');
const { relayToCar, backlogMs, svcFigures } = await import('../lib/games/relay.js');
const { netFigures, rumbleMeter } = await import('../public/gfn-stream.js');
const { svcFromStats, depacketizer } = await import('../lib/games/tc-xcloud.mjs');

let failed = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${msg}`); if (!cond) failed++; };
const wait = (ms) => new Promise(r => setTimeout(r, ms));
const lines = (name) => fs.readFileSync(path.join(process.env.CONFIG_DIR, 'telemetry', name), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));

// ---- the page's meter ----
ok(pct([], 0.5) === null && pct([3, 1, 2], 0.5) === 2 && pct([1, 2, 3, 4], 0.5) === 2 && pct(Array.from({ length: 100 }, (_, i) => i + 1), 0.95) === 95, 'median and 95th by nearest rank');
{
  const m = delayMeter();
  // Sixty pictures 16 ms apart, each drawn 4 ms after it came but every tenth 20 ms; one not decoded (its place taken by the next).
  for (let i = 0; i < 60; i++) { m.arrived(i, i * 16); if (i !== 30) m.drawn(i, i * 16 + (i % 10 === 9 ? 20 : 4), 1280, 720); }
  m.arrived(60, 60 * 16 + 300); m.drawn(60, 60 * 16 + 304, 1280, 720); // (a gap: 300 ms with no picture)
  const n1 = m.ping(0), n2 = m.ping(500), n3 = m.ping(1000);
  m.pong(n1, 40); m.pong(n2, 560); m.pong(999, 600); // (an answer to nothing is ignored)
  const d = m.take(2600);
  ok(d.drawMedMs === 4 && d.drawP95Ms === 20 && d.drawN === 60, `arrival to drawn: median 4, 95th 20 ms, 60 timed: ${JSON.stringify(d)}`);
  ok(d.pageRttMs === 40 && d.pageRttN === 2 && d.pageRttMaxMs === 1600, 'round trips: the median answered, and the one still unanswered after 1.6 s counts in the worst');
  ok(d.arriveGapMaxMs === 316 && d.w === 1280 && d.h === 720, 'the longest wait between two pictures, and the size drawn');
  const e = m.take(2700);
  ok(e.drawMedMs === null && e.drawN === 0 && e.pageRttMs === null && e.pageRttMaxMs === 1700, 'the next period starts empty (the unanswered one still waiting)');
  m.pong(n3, 3000);
  ok(m.take(3100).pageRttMs === 2000, 'an answer that comes in a later period counts there');
}

// ---- the route delay, the same way for every service ----
{
  const via = telemetry.routeDelay({ drawMedMs: 6, pageRttMs: 30, svcRttMs: 20, directRttMs: null });
  const psLike = telemetry.routeDelay({ drawMedMs: 6, pageRttMs: 30, svcRttMs: null, directRttMs: null });
  const direct = telemetry.routeDelay({ drawMedMs: 6, pageRttMs: null, svcRttMs: null, directRttMs: 40 });
  ok(via.routeMs === 31 && via.routeOf === 'via server', 'through the server: (20 + 30) / 2 + 6');
  ok(psLike.routeMs === 21 && psLike.routeOf === 'via server, no service leg', 'through the server with no figure for the service’s leg: said so');
  ok(direct.routeMs === 26 && direct.routeOf === 'direct', 'straight from the service: 40 / 2 + 6');
  ok(telemetry.routeDelay({ drawMedMs: null, directRttMs: 40 }).routeMs === null && telemetry.routeDelay({ drawMedMs: 5 }).routeMs === null, 'nothing drawn, or no round trip: no estimate');
  const c = telemetry.carDelay({ drawMedMs: '5', pageRttMs: 10, routeMs: 1, routeOf: 'made up', svcRttMs: 1, extra: 'x', w: -1 }, { rttMs: 4 });
  ok(c.drawMedMs === null && c.routeMs === null && c.svcRttMs === 4 && !('extra' in c) && c.w === null && Object.keys(c).length === 15, `what the page says is kept as numbers only, and its own route or service figures are not believed: ${JSON.stringify(c)}`);
}

// ---- the session's log ----
{
  const tel = telemetry.startSession({ kind: 'gfn', route: 'rig to vehicle (not through this server)' });
  tel.car({ video: { decoded: 120 }, delay: { drawMedMs: 3, drawP95Ms: 8, drawN: 120, directRttMs: 30, fps: 60, kbps: 20000, w: 1920, h: 1080 }, direct: { rttMs: 30, jitterBufferMs: null } });
  await wait(950);
  tel.car({ delay: { drawMedMs: 5, directRttMs: 50, fps: 58 } });
  tel.end({ reason: 'ended' });
  await wait(100);
  const ls = lines(tel.name).filter(l => l.t === 'car');
  ok(ls.length === 2 && ls[0].delay.routeMs === 18 && ls[0].delay.routeOf === 'direct' && ls[0].direct.rttMs === 30 && ls[1].delay.routeMs === 30, 'GeForce NOW: the route delay from the page’s round trip to the rig');
  const x = telemetry.startSession({ kind: 'xbox' });
  x.service({ rttMs: 12 });
  x.car({ delay: { drawMedMs: 4, pageRttMs: 20, fps: 60 } });
  x.end({});
  await wait(100);
  const xl = lines(x.name).find(l => l.t === 'car');
  ok(xl.delay.svcRttMs === 12 && xl.delay.routeMs === 20 && xl.delay.routeOf === 'via server', 'Xbox: the server’s leg as the helper last said, in the page’s report');
  const sum = telemetry.list().find(s => s.file === tel.name);
  ok(sum && sum.routeMedMs === 18 && sum.routeP95Ms === 30 && sum.routeOf === 'direct' && sum.directRttMedMs === 30 && sum.drawMedMs === 3 && sum.fpsMed === 58, `the session list sums the delay up: ${JSON.stringify(sum && { routeMedMs: sum.routeMedMs, routeP95Ms: sum.routeP95Ms, routeOf: sum.routeOf, fpsMed: sum.fpsMed })}`);
  const xs = telemetry.list().find(s => s.file === x.name);
  ok(xs && xs.svcRttMedMs === 12 && xs.pageRttMedMs === 20 && xs.directRttMedMs === null, 'and keeps each leg apart');
}

// ---- how it went along the way, for its bar ----
{
  const car = (s, o = {}, d = {}) => ({ t: 'car', ms: s * 1000, video: { decoded: 120, dropped: 0, ...o }, delay: { routeMs: 30, ...d } });
  const run = (from, to, ...x) => { const a = []; for (let s = from + 2; s <= to; s += 2) a.push(car(s, ...x)); return a; };
  const start = { t: 'start', ms: 0, height: 1080, fps: 60 };
  const lines = [start, car(4, { decoded: 0 }), ...run(8, 40), ...run(40, 60, {}, { routeMs: 130 }), car(62, {}, { routeMs: 130 }), ...run(62, 80), car(82, {}, { routeMs: 300 }), ...run(82, 100), car(103, {}, { arriveGapMaxMs: 3000 }), ...run(103, 121, { decoded: 80, dropped: 40 }), ...run(121, 131, { decoded: 60 })];
  ok(JSON.stringify(telemetry.phases(lines)) === JSON.stringify([['wait', 8], ['ok', 32], ['lag', 22], ['ok', 38], ['stall', 3], ['slow', 18], ['ok', 10]]), `a game’s bar: ${JSON.stringify(telemetry.phases(lines))}`);
  const auto = [start, ...run(0, 20), { t: 'event', ev: 'quality', level: 1, height: 720, fps: 60, ms: 20000 }, ...run(20, 40), { t: 'event', ev: 'quality', level: 0, height: 1080, fps: 60, ms: 40000 }, ...run(40, 50), ...run(80, 90)];
  ok(JSON.stringify(telemetry.phases(auto)) === JSON.stringify([['ok', 18], ['low', 20], ['ok', 12], ['gap', 30], ['ok', 10]]), `Auto’s lower picture, and a stretch with no report: ${JSON.stringify(telemetry.phases(auto))}`);
  ok(telemetry.phases([start, car(4, { decoded: 0 })]).length === 0, 'no picture ever came: no bar');
  const tel = telemetry.startSession({ kind: 'gfn', car: 'abcdefabcdef-the-rest' });
  tel.log({ t: 'event', ev: 'game', name: 'A Game' }); tel.end({ reason: 'ended' });
  await wait(100);
  const sum = telemetry.list().find(s => s.file === tel.name);
  ok(sum.game === 'A Game' && sum.car === 'abcdefabcdef' && sum.codec === 'H.264', 'the game’s name and the screen it was played on, twelve letters of it');
}

// ---- GeForce NOW's vibration, measured for the session's log (gfn-stream.js rumbleMeter) ----
{
  const m = rumbleMeter();
  m.add({ l: 255, r: 0 }, 0); m.add({ l: 255, r: 0 }, 900); m.add({ l: 0, r: 0 }, 950); m.add({ l: 10, r: 0 }, 5000);
  const a = m.take();
  ok(a.n === 4 && a.gapMaxMs === 900, `rumble: messages counted; the longest wait is from one vibrating to the next (not from a stop): ${JSON.stringify(a)}`);
  const b = m.take();
  ok(b.n === 0 && b.gapMaxMs === 0, 'rumble: the next period starts empty');
  m.add({ l: 0, r: 7 }, 6000);
  m.take();
  m.add({ l: 0, r: 0 }, 6400.4);
  ok(m.take().gapMaxMs === 400, 'rumble: a wait across two periods counts in the second, in whole ms');
  const c = telemetry.carRumble({ n: '3', gapMaxMs: 1200, extra: 1 });
  ok(c.n === null && c.gapMaxMs === 1200 && Object.keys(c).length === 2, `rumble: what the page says is kept as numbers only, these names only: ${JSON.stringify(c)}`);
  const tel = telemetry.startSession({ kind: 'gfn' });
  tel.car({ rumble: { n: 12, gapMaxMs: 980, note: 'x' } });
  await wait(950);
  tel.car({ rumble: { n: 3, gapMaxMs: 1500 } });
  await wait(950);
  tel.car({ rumble: 'many' });
  tel.end({});
  await wait(100);
  const ls = lines(tel.name).filter(l => l.t === 'car');
  ok(ls.length === 3 && ls[0].rumble.n === 12 && !('note' in ls[0].rumble) && ls[1].rumble.gapMaxMs === 1500 && !('rumble' in ls[2]), 'rumble: in the session’s log, rebuilt by the server');
  const sum = telemetry.list().find(s => s.file === tel.name);
  ok(sum && sum.rumbleN === 15 && sum.rumbleGapMaxMs === 1500, `rumble: the session list adds them up: ${JSON.stringify(sum && { n: sum.rumbleN, gap: sum.rumbleGapMaxMs })}`);
}

// ---- the server's leg and backlog (relay.js) ----
ok(backlogMs(0, 0, 2000) === 0 && backlogMs(1000, 0, 2000) === null && backlogMs(500000, 2000000, 2000) === 500, 'backlog in ms: half a second of what the window sent');
ok(JSON.stringify(svcFigures({ t: 'svc', rttMs: 3.14159, lostPct: 0.5, host: '192.168.1.2', kbps: '9', jitterMs: -1, plis: Infinity })) === '{"rttMs":3.1,"lostPct":0.5}', 'a helper’s figures: known names, numbers only');
{
  const proc = { stdout: new EventEmitter(), stdin: { writable: true, write() {} } };
  const ws = { readyState: 1, bufferedAmount: 0, texts: [], send(d) { if (typeof d === 'string') this.texts.push(JSON.parse(d)); } };
  const logged = [], heard = [];
  const tel = { log: (o) => logged.push(o), service: (o) => heard.push(o) };
  const relay = relayToCar(proc, ws, { tel, hevc: () => false });
  const frame = (type, payload) => { const h = Buffer.alloc(5); h[0] = type; h.writeUInt32BE(payload.length, 1); return Buffer.concat([h, payload]); };
  proc.stdout.emit('data', frame(3, Buffer.from(JSON.stringify({ t: 'svc', rttMs: 9, lostPct: 1.5, nacks: 2 }))));
  proc.stdout.emit('data', frame(3, Buffer.from('{"t":"connected"}')));
  ws.bufferedAmount = 300000;
  proc.stdout.emit('data', frame(1, Buffer.concat([Buffer.from([0]), Buffer.alloc(100000, 1)])));
  relay.pong(5); relay.pong(-1); relay.pong('5'); relay.pong(1.5);
  await wait(50);
  relay.done();
  const srv = logged.find(l => l.t === 'server');
  ok(!ws.texts.some(t => t.t === 'svc') && ws.texts.some(t => t.t === 'connected'), 'the helper’s figures stay on the server; its other events reach the page');
  ok(heard.length === 1 && heard[0].rttMs === 9 && !logged.some(l => l.t === 'event' && 'rttMs' in l), 'they go to the session (for the route delay), not as an event line');
  ok(srv && srv.svc && srv.svc.rttMs === 9 && srv.svc.nacks === 2 && srv.backlogMax === 300000 && srv.backlogMs > 0, `the server line: the way to the service and the backlog in ms: ${JSON.stringify(srv)}`);
  ok(ws.texts.filter(t => t.t === 'pong').map(t => t.n).join() === '5', 'a round trip is answered only for a whole number');
}

// ---- GeForce NOW: the page's own connection figures (Chrome's getStats) ----
{
  const report = (rtt, delay, emitted) => new Map(Object.entries({
    a: { type: 'candidate-pair', nominated: false, state: 'succeeded', currentRoundTripTime: 0.2 },
    b: { type: 'candidate-pair', nominated: true, state: 'succeeded', currentRoundTripTime: rtt },
    c: { type: 'inbound-rtp', kind: 'video', packetsLost: 5, packetsReceived: 995, jitter: 0.004, nackCount: 3, pliCount: 1, framesDropped: 0, jitterBufferDelay: delay, jitterBufferEmittedCount: emitted },
    d: { type: 'local-candidate', address: '192.168.1.2' },
  }));
  const f1 = netFigures(report(0.031, 1.2, 100));
  const f2 = netFigures(report(0.035, 1.2 + 0.6, 160), f1.jb);
  ok(f1.rttMs === 31 && f1.lostPct === 0.5 && f1.jitterMs === 4 && f1.nacks === 3 && f1.plis === 1 && f1.jitterBufferMs === 12, 'the chosen pair’s round trip, loss, jitter and the jitter buffer’s average wait');
  ok(f2.rttMs === 35 && f2.jitterBufferMs === 10 && !JSON.stringify(f2).includes('192.168'), 'the jitter buffer over the period since the last report; no address read');
  ok(netFigures(new Map([['x', { type: 'candidate-pair', nominated: false, state: 'succeeded', currentRoundTripTime: 0.05 }]])).rttMs === 50 && netFigures(new Map()).jitterBufferMs === null, 'a pair not marked chosen still gives the round trip; nothing known, nothing made up');
}

// ---- Xbox: the way to the service from werift ----
{
  const got = [];
  const d = depacketizer((au, lost, stamp, firstAt) => got.push(firstAt));
  d(1, 900, false, Buffer.from([0x7c, 0x85, 1]), 10); d(2, 900, true, Buffer.from([0x7c, 0x45, 2]), 14); // (one picture in two packets)
  d(3, 1800, true, Buffer.from([0x41, 3]), 40);
  d(4, 2700, false, Buffer.from([0x41, 4]), 70); d(5, 2700, true, Buffer.from([0x41, 5]), 75);
  ok(got.join() === '10,40,70', `a whole picture says when its first packet came: ${got.join()}`);
  const fake = new Map(Object.entries({
    p: { type: 'candidate-pair', nominated: true, currentRoundTripTime: 0.0123 },
    v: { type: 'inbound-rtp', kind: 'video', packetsReceived: 1990, packetsLost: 10, bytesReceived: 3e6, jitter: 0.002, nackCount: 4, pliCount: 1 },
    l: { type: 'remote-candidate', address: '203.0.113.9' },
  }));
  const s = svcFromStats(fake, { got: 990, lost: 0, bytes: 5e5, nacks: 1, plis: 1 }, 2000);
  ok(s.out.t === 'svc' && s.out.rttMs === 12.3 && s.out.lostPct === 1 && s.out.kbps === 10000 && s.out.nacks === 3 && s.out.plis === 0 && s.out.jitterMs === 2 && !JSON.stringify(s.out).includes('203.0'), `the period's loss, rate and asks from werift's totals: ${JSON.stringify(s.out)}`);
  // A real werift connection on this machine: one side sends 60 pictures (every tenth missing), the other reads its own figures.
  const W = await import('werift');
  const codecs = { video: [new W.RTCRtpCodecParameters({ mimeType: 'video/H264', clockRate: 90000, rtcpFeedback: [W.useNACK(), W.usePLI()], parameters: 'packetization-mode=1;profile-level-id=42e01f' })], audio: [] };
  const a = new W.RTCPeerConnection({ codecs }), b = new W.RTCPeerConnection({ codecs });
  a.onIceCandidate.subscribe((c) => c && b.addIceCandidate(c).catch(() => {}));
  b.onIceCandidate.subscribe((c) => c && a.addIceCandidate(c).catch(() => {}));
  const track = new W.MediaStreamTrack({ kind: 'video' });
  a.addTransceiver(track, { direction: 'sendonly' });
  await a.setLocalDescription(await a.createOffer()); await b.setRemoteDescription(a.localDescription);
  await b.setLocalDescription(await b.createAnswer()); await a.setRemoteDescription(b.localDescription);
  for (let i = 0; i < 100 && b.connectionState !== 'connected'; i++) await wait(50);
  const first = svcFromStats(await b.getStats(), null, 1);
  for (let i = 0; i < 60; i++) {
    if (i % 10 !== 5) track.writeRtp(new W.RtpPacket(new W.RtpHeader({ payloadType: 96, sequenceNumber: i, timestamp: i * 1500, marker: true, ssrc: 1234 }), Buffer.from([0x65, ...Array(500).fill(7)])));
    await wait(16);
  }
  await wait(300);
  const real = svcFromStats(await b.getStats(), first.totals, 1000).out;
  ok(b.connectionState === 'connected' && real.rttMs > 0 && real.rttMs < 1000, `werift's own round trip on the chosen pair: ${real.rttMs} ms`);
  ok(real.lostPct >= 9 && real.lostPct <= 11 && real.kbps > 0 && real.nacks > 0 && typeof real.jitterMs === 'number', `werift's loss (6 of 60 never sent), rate and resends asked: ${JSON.stringify(real)}`);
  await a.close(); await b.close();
}

// ---- the game page's rumble (public/game.js rumbler) ----
{
  const { rumbler, pickPad } = await import('../public/game.js');
  const fakePad = (index, { mapping = 'standard', can = true, effects } = {}) => {
    const calls = [];
    const act = can ? { playEffect: (type, o) => { calls.push({ type, ...o }); return Promise.resolve('complete'); }, reset: () => { calls.push({ type: 'reset' }); return Promise.resolve('complete'); } } : null;
    if (act && effects) act.effects = effects;
    return { index, connected: true, mapping, calls, vibrationActuator: act };
  };
  let pads = [fakePad(0)];
  const r = rumbler(() => pads);
  const p0 = pads[0];
  ok(r.set(200, 100, undefined, undefined, 0) && p0.calls.length === 1 && p0.calls[0].type === 'dual-rumble' && Math.abs(p0.calls[0].strongMagnitude - 200 / 255) < 1e-9 && Math.abs(p0.calls[0].weakMagnitude - 100 / 255) < 1e-9 && p0.calls[0].duration === 150,
    'rumble: played at once, the left as the strong motor');
  for (let t = 1; t <= 60; t++) r.set(200, 100, undefined, undefined, t); // (a game sending the same, over and over)
  ok(p0.calls.length === 1, 'rumble: the same again is not played again');
  r.tick(90);
  ok(p0.calls.length === 1, 'rumble: not renewed before 100 ms');
  r.tick(101);
  r.tick(150);
  r.tick(202);
  ok(p0.calls.length === 3 && p0.calls[2].strongMagnitude === p0.calls[0].strongMagnitude, 'rumble: a held one is renewed until it is turned off');
  r.set(0, 0, undefined, undefined, 210);
  r.tick(400);
  ok(p0.calls.length === 4 && p0.calls[3].type === 'reset', 'rumble: zeros stop it, and nothing more is played');
  r.set(0, 0, undefined, undefined, 410);
  ok(p0.calls.length === 4, 'rumble: zeros again: nothing');

  // A controller that can't vibrate plays the game: one that can takes the rumble. None can: nothing, and nothing breaks.
  pads = [fakePad(0, { can: false }), fakePad(1, { mapping: '' })];
  const r2 = rumbler(() => pads);
  r2.set(50, 60, undefined, undefined, 0);
  ok(pickPad(pads) === pads[0] && pads[1].calls.length === 1 && pads[1].calls[0].type === 'dual-rumble', 'rumble: the controller that plays can’t vibrate: the first that can does');
  pads = [fakePad(0, { can: false })];
  const r3 = rumbler(() => pads);
  let threw = false;
  try { r3.set(255, 255, 0, 0, 0); r3.tick(500); r3.stop(); } catch { threw = true; }
  ok(!threw, 'rumble: no controller that can vibrate: nothing happens');

  // The triggers' motors, where the controller has them and the game sends them.
  pads = [fakePad(0, { effects: ['dual-rumble', 'trigger-rumble'] })];
  const r4 = rumbler(() => pads);
  r4.set(10, 20, 51, 255, 0);
  const c = pads[0].calls[0];
  ok(c.type === 'trigger-rumble' && Math.abs(c.leftTrigger - 0.2) < 1e-9 && c.rightTrigger === 1 && Math.abs(c.strongMagnitude - 10 / 255) < 1e-9, 'rumble: the triggers’ motors where the controller has them');
  r4.set(10, 20, undefined, undefined, 5);
  ok(pads[0].calls[1].type === 'dual-rumble' && !('leftTrigger' in pads[0].calls[1]), '…and the two main motors when the game sends no triggers');
  pads = [fakePad(0, { effects: ['dual-rumble'] })];
  const r5 = rumbler(() => pads);
  r5.set(10, 20, 51, 255, 0);
  ok(pads[0].calls[0].type === 'dual-rumble' && !('leftTrigger' in pads[0].calls[0]), 'rumble: a controller without trigger motors gets the main ones');

  // The stream ends: it stops; nothing is played after.
  pads = [fakePad(0)];
  const r6 = rumbler(() => pads);
  r6.set(100, 100, undefined, undefined, 0);
  r6.stop();
  r6.tick(1000);
  ok(pads[0].calls.length === 2 && pads[0].calls[1].type === 'reset', 'rumble: stopped when the stream ends');
  const r7 = rumbler(() => pads);
  r7.stop();
  ok(pads[0].calls.length === 2, 'rumble: nothing held at the end: nothing played');

  // Another controller takes over while it rumbles: the first is stopped, the new one carries on.
  const a = fakePad(0), b = fakePad(1);
  pads = [a, b];
  const r8 = rumbler(() => pads);
  r8.set(90, 90, undefined, undefined, 0);
  pads = [b, a]; a.mapping = ''; // (the first now plays second)
  r8.tick(120);
  ok(a.calls.length === 2 && a.calls[1].type === 'reset' && b.calls.length === 1 && b.calls[0].type === 'dual-rumble', 'rumble: moves with the controller that plays');
}

// ---- GeForce NOW's vibration on the page's own connection (public/gfn-stream.js), with a stand-in for the browser ----
{
  const saved = { WebSocket: globalThis.WebSocket, location: globalThis.location, RTCPeerConnection: globalThis.RTCPeerConnection, RTCRtpReceiver: globalThis.RTCRtpReceiver, addEventListener: globalThis.addEventListener, removeEventListener: globalThis.removeEventListener };
  const toServer = [], listeners = {};
  class FakeSocket { constructor() { this.readyState = 0; FakeSocket.last = this; setTimeout(() => { this.readyState = 1; this.onopen && this.onopen(); }, 0); } send(d) { toServer.push(JSON.parse(d)); } close() {} }
  class FakeChannel { constructor(label) { this.label = label; this.readyState = 'open'; this.sent = []; } send(d) { this.sent.push(Buffer.from(d)); } }
  class FakePeer { constructor() { this.channels = []; FakePeer.last = this; } createDataChannel(l) { const c = new FakeChannel(l); this.channels.push(c); return c; } async setRemoteDescription() {} getTransceivers() { return []; } async createAnswer() { return { type: 'answer', sdp: 'v=0' }; } async setLocalDescription(d) { this.localDescription = d; } close() {} }
  function FakeReceiver() {}
  FakeReceiver.prototype.createEncodedStreams = () => ({});
  Object.assign(globalThis, { WebSocket: FakeSocket, location: { protocol: 'http:', host: 'x' }, RTCPeerConnection: FakePeer, RTCRtpReceiver: FakeReceiver,
    addEventListener: (t, f) => { (listeners[t] ||= []).push(f); }, removeEventListener: (t, f) => { listeners[t] = (listeners[t] || []).filter(x => x !== f); } });
  try {
    const { gfnSocket } = await import('../public/gfn-stream.js');
    const s = gfnSocket(), events = [];
    s.onmessage = (e) => { if (typeof e.data === 'string') events.push(JSON.parse(e.data)); };
    await wait(5);
    FakeSocket.last.onmessage({ data: JSON.stringify({ t: 'offer', sdp: 'v=0' }) });
    await wait(5);
    const input = FakePeer.last.channels.find(c => c.label === 'input_channel_v1');
    input.onmessage({ data: new Uint8Array([0x0e, 0x02, 3, 0]).buffer }); // (the rig's version: 3)
    ok(input.sent.length === 1 && input.sent[0][0] === 0x23 && input.sent[0].subarray(9).toString('hex') === '220d0000000100', `gfn: vibration is asked for once the rig has said its version (${input.sent.map(b => b.toString('hex'))})`);
    const u16 = (...v) => Buffer.concat(v.map(n => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; }));
    const msg = (b) => input.onmessage({ data: new Uint8Array(b).buffer });
    msg(Buffer.concat([u16(267), u16(2, 8), u16(0, 65535, 0, 40)]));
    ok(events.some(e => e.t === 'rumble' && e.l === 255 && e.r === 0), 'gfn: the rig’s vibration reaches the game page as a rumble event');
    await wait(80);
    const last = events.filter(e => e.t === 'rumble').pop();
    ok(last && last.l === 0 && last.r === 0, 'gfn: …and stops when its time is up');
    for (let i = 0; i < 25; i++) msg(Buffer.concat([Buffer.from([0x99, i]), Buffer.alloc(100, 0xab)]));
    const logged = toServer.filter(m => m.t === 'input');
    ok(logged.length === 20 && logged[0].n === 102 && logged[0].hex.length === 128 && logged[0].hex.startsWith('9900ab') && logged[19].hex.startsWith('9913'), `gfn: the first 20 messages not understood go to the session’s log, 64 bytes each (${logged.length})`);
    // The period's vibration goes in the page's two-second report: three read (one waited on while vibrating), none of the rest.
    msg(Buffer.concat([u16(267), u16(1, 6), u16(0, 65535, 0)]));
    msg(Buffer.concat([u16(267), u16(1, 6), u16(0, 0, 0)]));
    s.send(JSON.stringify({ cmd: 'stats', s: { delay: { drawMedMs: 2 } } }));
    await wait(10);
    const st = toServer.filter(m => m.t === 'stats').pop();
    ok(st && st.s.rumble.n === 3 && st.s.rumble.gapMaxMs >= 70 && st.s.delay.drawMedMs === 2, `gfn: the period’s vibration figures go with the report (${JSON.stringify(st && st.s.rumble)})`);
    s.send(JSON.stringify({ cmd: 'stats', s: {} }));
    await wait(10);
    ok(toServer.filter(m => m.t === 'stats').pop().s.rumble.n === 0, 'gfn: …counted afresh each period');
    (listeners.gamepadconnected || []).forEach(f => f({ gamepad: { vibrationActuator: {} } }));
    (listeners.gamepadconnected || []).forEach(f => f({ gamepad: { vibrationActuator: null } }));
    ok(input.sent.length === 2, 'gfn: asked again when a controller that can vibrate connects (not for one that can’t)');
    s.close();
    ok(!(listeners.gamepadconnected || []).length, 'gfn: closed, it no longer listens for controllers');
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete globalThis[k]; else globalThis[k] = v; }
  }
}

fs.rmSync(process.env.CONFIG_DIR, { recursive: true, force: true });
if (failed) { console.log(`${failed} failed`); process.exit(1); }
console.log('game delay: all good');
process.exit(0);
