// Sessions as kept and judged (lib/sessions.js): what the vehicle's page reports about a video or a sitting of music.
// Usage: node test/sessions-test.mjs   (part of npm test)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tesflix-sessions-'));
process.env.CONFIG_DIR = dir;
const config = await import('../lib/config.js');
config.load();
const sessions = await import('../lib/sessions.js');
let failed = 0;
const ok = (cond, what) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}`); if (!cond) failed++; };
const now = Date.now();

// The same session reported twice is one session, brought up to date.
sessions.note({ sid: 'aaa', who: 'owner', car: 'car-1234-5678-more', kind: 'video', svc: 'plex', title: 'Harbor Lights', sub: 'S2 E4', secs: 60, drawn: 1800, dropped: 0, stalls: 0, done: false, tl: [[0, 'l', 1080], [1, 'p']] }, now - 60e3);
const s = sessions.note({ sid: 'aaa', who: 'owner', car: 'car-1234-5678-more', kind: 'video', svc: 'plex', title: 'Harbor Lights', sub: 'S2 E4', secs: 120, drawn: 3600, dropped: 4, stalls: 0, done: true, tl: [[0, 'l', 1080], [1, 'p']] }, now);
ok(sessions.list().length === 1 && s.secs === 120 && s.done && s.car === 'car-1234-567' && Math.abs(s.start - (now - 120e3)) < 1000, 'a session reported again is the same session, with when it began kept');
ok(sessions.verdict(s, now).v === 'good' && sessions.verdict(s, now).went === 'Smooth' && sessions.verdict({ ...s, done: false }, now).went === 'Smooth so far', 'nothing wrong is smooth, and one still going says so');
ok(JSON.stringify(sessions.segments(s)) === JSON.stringify([['wait', 1], ['ok', 119]]), 'its timeline is the wait and then playing');

// Stalls over two seconds, a reconnect and dropped pictures make it rough; a short stall doesn't.
const rough = { kind: 'video', secs: 600, drawn: 1000, dropped: 30, over: 0, stalls: 2, reconnects: 1, done: true, end: now, tl: [[0, 'l', 1080], [2, 'p'], [100, 's'], [106, 'p'], [200, 's'], [201, 'p'], [300, 'z'], [360, 'p']] };
const rv = sessions.verdict(rough, now), seg = sessions.segments(rough);
ok(rv.v === 'warn' && rv.rough && rv.went === 'Rough: 2.9% dropped; 1 stall, 6 s; 1 reconnect', `a long stall, a reconnect and dropped pictures are named (${rv.went})`);
ok(seg.filter(x => x[0] === 'stall').length === 2 && seg.some(x => x[0] === 'pause' && x[1] === 60) && seg.reduce((n, x) => n + x[1], 0) === 600, 'the stretches add up to the session, with the pause and both stalls in it');
ok(sessions.verdict({ ...rough, dropped: 0, reconnects: 0, tl: [[0, 'p'], [50, 's'], [51, 'p']] }, now).v === 'good', 'a stall of a second is not rough');
const down = sessions.verdict({ kind: 'video', secs: 500, drawn: 1000, dropped: 0, done: true, end: now, tl: [[0, 'l', 1080], [1, 'p'], [120, 'l', 720]] }, now);
ok(down.went === 'Smooth; stepped down to 720p' && sessions.segments({ secs: 500, tl: [[0, 'l', 1080], [1, 'p'], [120, 'l', 720]] }).some(x => x[0] === 'low' && x[1] === 380), 'a step down in picture is said and shown, and is not rough');
ok(sessions.verdict({ kind: 'video', secs: 90, drawn: 100, dropped: 0, done: true, end: now, tl: [[1, 'p'], [80, 'e']] }, now).v === 'bad', 'ended by an error is bad');
// Gaps in the sound (a page too slow to line it up in time) make it rough past two; the device's class is kept with it.
const slow = sessions.note({ sid: 'slow', who: 'owner', kind: 'video', svc: 'plex', secs: 300, drawn: 7000, dropped: 0, done: true, gaps: 5, gapMax: 240, leadMin: 0, long: 80, longMax: 900, hitch: 1100, speed: '14.27', cores: 4, tl: [[0, 'p']] }, now);
ok(slow.gaps === 5 && slow.gapMax === 240 && slow.leadMin === 0 && slow.speed === 14.3 && slow.cores === 4 && slow.hitch === 1100, 'the sound gaps and the page speed are kept');
ok(sessions.verdict(slow, now).went === 'Rough: 5 sound gaps' && sessions.verdict({ ...slow, gaps: 2 }, now).v === 'good', 'more than two sound gaps are rough; two are not');
ok(sessions.verdict({ kind: 'music', songs: 9, errors: 0, gaps: 4, done: true, end: now }, now).went === 'Rough: 4 sound gaps', 'music with gaps in its sound is rough too');
ok(sessions.note({ sid: 'old-page', who: 'owner', kind: 'video', secs: 60, done: true }, now).leadMin === null, 'a page that measured nothing has no least lead');
ok(sessions.segments({ secs: 90, tl: [] }).length === 0 && sessions.verdict({ kind: 'video', secs: 90, drawn: 100, dropped: 0, stalls: 5, done: true, end: now, tl: [] }, now).went === 'Rough: 5 stalls', 'with no timeline there is no strip, and only many stalls count');

// What is sent is not trusted: unknown events go, the list is capped, and text is cut.
const junk = sessions.cleanTimeline([[1, 'p'], [0, 's'], ['x', 'q'], 'no', [5, 'l', 99999], ...Array.from({ length: 400 }, (_, i) => [10 + i, 'p'])]);
ok(junk.length <= 200 && junk[0][1] === 'p' && junk[1][0] === 5 && junk[1][2] === 4320 && !junk.some(e => e[1] === 'q'), 'a timeline is cleaned: known events, in order, capped');
ok(sessions.note({ sid: '', who: 'owner' }) === null && sessions.note({ sid: 'b/../b', who: 'friend:42', kind: 'music', svc: 'spotify', songs: 2, errors: 1, secs: 400, done: true, title: 'x'.repeat(500) }, now).title.length === 120, 'a report without an id is not kept, and a title is cut');
const m = sessions.list().find(x => x.kind === 'music');
ok(m.who === 'friend:42' && sessions.verdict(m, now).v === 'warn' && sessions.verdict(m, now).went === '1 song didn’t play', 'a sitting of music with a song that didn’t play is rough');

// Dropped pictures, judged against what the screen could draw (public/player.js `over`: those the drawing loop had no turn
// for) are "more than the screen draws", not rough; the rest over 1% is. A page that didn't tell them apart isn't measured.
const pic = (x) => sessions.verdict({ kind: 'video', secs: 600, done: true, end: now, tl: [[0, 'p']], ...x }, now);
ok(pic({ drawn: 1880, dropped: 520, over: 520 }).v === 'good' && sessions.pictures({ drawn: 1880, dropped: 520, over: 520 }).over > 21, 'a 30-a-second video on a loop of 23.5 a second: 21.7% more than the screen draws, and smooth');
ok(pic({ drawn: 1880, dropped: 520, over: 0 }).went === 'Rough: 21.7% dropped', 'the same drops with a turn for every picture are rough');
ok(pic({ drawn: 2340, dropped: 160, over: 100 }).went === 'Rough: 2.4% dropped' && sessions.pictures({ drawn: 2340, dropped: 160, over: 100 }).over === 4, 'only the drops the loop had a turn for count (100 of 160 had none)');
const old = pic({ drawn: 1880, dropped: 520 });
ok(old.v === 'unk' && !old.rough && old.went === 'Not measured: 21.7% dropped', `an older page's drops alone are not measured, not rough (${old.went})`);
ok(pic({ drawn: 1880, dropped: 520, reconnects: 1 }).went === 'Rough: 1 reconnect', 'an older page is still rough for what it did measure');
const meas = sessions.note({ sid: 'meas', who: 'owner', kind: 'video', svc: 'youtube', secs: 60, drawn: 1400, dropped: 100, over: 90, turns: 3500, playMs: 58400, fps: '25.04', step: 42.67, unseen: 7, done: true, tl: [[0, 'p']] }, now);
ok(meas.over === 90 && meas.turns === 3500 && meas.playMs === 58400 && meas.fps === 25 && meas.step === 42.7 && meas.unseen === 7, 'the loop, the stream and the clock are kept with the session');
ok(sessions.note({ sid: 'meas-old', who: 'owner', kind: 'video', svc: 'youtube', secs: 60, drawn: 10, done: true }, now).over === undefined, 'an older page has no count of them, so it can be told apart');

// How a recording got out of the server (lib/pace.js): a recording that stops and a connection that doesn't take it are told apart.
{
  const pace = await import('../lib/pace.js'), { EventEmitter } = await import('node:events');
  let t = 1e6, full = false;
  const stream = (realtime) => Object.assign(new EventEmitter(), { getHeader: (h) => (h === 'X-Realtime' && realtime ? '1' : undefined), write: () => !full });
  const a = stream(true); pace.watch(a, 'owner|car', () => t);
  for (let i = 0; i < 5; i++) { a.write('x'); t += 200; }
  ok(pace.since('owner|car', 0, t).gaps === 0 && pace.since('owner|car', 0, t).waited === 0, 'a recording that keeps coming has no gap and no wait');
  full = true; a.write('x'); t += 3000; full = false;
  ok(pace.since('owner|car', 0, t).waited === 3000, 'a wait still going on is counted');
  a.emit('drain'); t += 200; a.write('x');
  const w = pace.since('owner|car', 0, t);
  ok(w.waited === 3000 && w.waitMax === 3000 && w.gaps === 0, 'the connection holding it up is a wait, not a gap');
  t += 2500; a.write('x');
  ok(pace.since('owner|car', 0, t).gaps === 1 && pace.since('owner|car', 0, t).gapMax === 2500, 'nothing recorded with the connection free is a gap');
  const b = stream(true); pace.watch(b, 'owner|car', () => t); t += 10; b.write('x');
  ok(pace.since('owner|car', 0, t).gaps === 1 && pace.since('owner|car', t, t).gaps === 0 && pace.since('42|car', 0, t) === null, 'streams of one session add up; another time or person is apart');
  const c = stream(false); pace.watch(c, 'file|car', () => t); c.write('x');
  ok(pace.since('file|car', 0, t) === null, 'a video that isn’t recorded as it plays is not counted');
  // Why it stopped, in words; anything else a page sends is left out.
  { const s = { start: 0, troubles: sessions.cleanTroubles([[30, 's', 'quiet', 3], [163, 'r', 'silent', 15], [164, 'r', 'constructor', 1], [165, 'r', 'answer', 502], [278, 'b', 'x', 112.4], ['<b>', 'q', 'net'], 7]), pace: { runs: [{ at: 0, ms: 172e3, by: 'vehicle', took: 14e3 }, { at: 172e3, ms: 95e3, by: 'vehicle', took: 0 }] } };
    ok(JSON.stringify(sessions.troubleFacts(s)) === JSON.stringify([['Why it stopped', '0:30 ran dry, nothing arrived for 3 s; 2:43 connected again, nothing arrived for 15 s; 2:45 connected again, the server answered 502; 4:38 arriving again after 112.4 s'],
      ['Sent by the server', '0:00 for 2:52, ended by the vehicle, nothing taken for the last 14 s; 2:52 for 1:35, ended by the vehicle']]) && !sessions.troubleFacts({}).length, 'why a playback stopped is told, beside what the server sent'); }
  const kept = sessions.note({ sid: 'paced', who: 'owner', kind: 'video', svc: 'netflix', secs: 60, done: true, pace: w }, now);
  ok(JSON.stringify(sessions.paceFacts(kept.pace)) === JSON.stringify([['Recording', 'kept up'], ['Waited for the connection', '3.0 s, 3.0 s at most']]) && sessions.paceFacts(undefined).length === 0, 'the admin page says which it was');
  // The pictures: how many the service's player showed beside how many were recorded.
  const page = { n: 0, d: 0, w: 1280, h: 720, paused: false }, cdp = { send: async () => ({ result: { value: { ...page } } }) };
  const r = stream(true); pace.watch(r, 'pics|car', () => t); r.write('x');
  let rec = 0;
  const go = async (secs, src, got) => { for (let i = 0; i < secs; i += 2) { t += 2000; page.n += src * 2; rec += got * 2; await pace.frames(r, rec, cdp, () => t); } };
  await pace.frames(r, 0, cdp, () => t);
  await go(60, 30, 30); await go(30, 30, 24);
  const pics = () => pace.since('pics|car', 0, t).pics;
  ok(JSON.stringify(pics()) === JSON.stringify({ size: '1280×720', src: 30, rec: 28, lost: 0, low: 24, lowSrc: 30 }), 'a recording that loses pictures is told from the service, with its worst half minute');
  ok(JSON.stringify(sessions.paceFacts(pace.since('pics|car', 0, t)).slice(0, 2)) === JSON.stringify([['Sent by the service', '1280×720, 30.0 pictures a second'], ['Recording', 'kept up; 28.0 pictures a second; 24.0 in its lowest half minute, when the service sent 30.0']]), 'the admin page says both');
  page.paused = true; await go(60, 0, 2); page.paused = false; await go(2, 0, 2);
  ok(pics().rec === 28 && pics().src === 30, 'a pause is not counted');
  page.n = 0; await pace.frames(r, rec += 240, cdp, () => (t += 2000));
  ok(pics().src === 30 && pics().rec > 28, 'another video on the page: its count begins again');
  rec = 0; await pace.frames(r, 0, cdp, () => (t += 2000));
  ok(pics().rec > 0 && pics().rec <= 30, 'another recorder: its count begins again');
  await pace.frames(r, 60, { send: async () => { throw new Error('gone'); } }, () => (t += 2000));
  ok(pics().src === 30, 'a page that doesn’t answer still leaves what was recorded');
  await pace.frames({}, 60, cdp, () => t); // (an answer that was never watched: nothing to add to)
  new Function(`return ${pace.SHOWN_JS}`); // (sound JavaScript)
}

// The wait to start, from the server's own timing, kept with the session.
const rec = (o) => ({ at: now - 30e3, kind: 'time', who: 'owner', svc: 'youtube', op: 'video start', ms: 2300, steps: ['found and checked 900'], ...o });
ok(sessions.waitFor({ who: 'owner', svc: 'youtube', car: 'c1', start: now - 31e3 }, [rec({ car: 'c1' }), rec({ who: 'friend:1', ms: 9 }), rec({ op: 'catalogue', ms: 8 })]).wait === 2300, 'the start timed for that person and service is the wait');
ok(sessions.waitFor({ who: 'owner', svc: 'plex', start: now - 31e3 }, [rec({ svc: 'plex-abc123', ms: 1500 })]).wait === 1500, 'a second Plex is still Plex');
ok(sessions.waitFor({ who: 'owner', svc: 'spotify', start: now - 31e3 }, [rec({ svc: 'spotify', op: 'episode first picture', ms: 4100 })]).wait === 4100, 'a Spotify episode’s first picture is its wait');
ok(sessions.waitFor({ who: 'owner', svc: 'youtube', start: now - 10 * 60e3 }, [rec({})]) === null && sessions.waitFor({ who: 'owner', svc: 'youtube', car: 'c2', start: now - 31e3 }, [rec({ car: 'c1' })]) === null, 'one from another time or another screen is not');

// Restarts of one title on one screen within five minutes are one sitting.
const at = Date.parse('2026-12-07T13:08:00Z');
const part = (sid, start, secs, o = {}) => ({ sid, kind: 'video', who: 'friend:9', car: 'car-1', svc: 'youtube', title: 'Honesty Box', sub: 'LADbible Stories', start, end: start + secs * 1000, secs, done: true, v: 'good', went: 'Smooth', rough: false, ...o });
const sit = sessions.sittings([
  part('a', at, 21, { v: 'warn', went: 'Rough: 1 stall, 10 s', rough: true }), part('b', at + 60e3, 49), part('c', at + 120e3, 120, { v: 'unk', went: 'Not measured: 6.8% dropped' }),
  part('d', at - 7 * 3600e3, 24660), part('e', at + 120e3 + 125e3 + 6 * 60e3, 30), part('f', at + 30e3, 40, { car: 'car-2' }), part('g', at + 90e3, 10, { title: 'Another' }),
]);
const j = sit.find(x => x.parts);
ok(sit.length === 5 && j.starts === 3 && j.start === at && j.secs === 190 && j.parts.map(p => p.sid).join('') === 'abc', `three starts within minutes are one sitting from its first start, their lengths together (${sit.length} rows, ${j && j.starts} starts)`);
ok(j.v === 'warn' && j.rough && j.went === 'Rough: 1 stall, 10 s', 'a sitting is as rough as its worst start');
ok(sit[0].sid === 'e' && sit.some(x => x.sid === 'd') && sit.some(x => x.sid === 'f') && sit.some(x => x.sid === 'g'), 'a start over five minutes on, another screen or another title is its own row, the latest first');

// The filters and their counts: every chip's number is what the list would hold with it chosen.
const rows = [
  { who: 'owner', kind: 'video', rough: true, v: 'warn', secs: 100 }, { who: 'owner', kind: 'music', rough: false, v: 'good', secs: 50 },
  { who: 'friend:9', kind: 'video', rough: true, v: 'warn', secs: 30 }, { who: 'friend:9', kind: 'video', rough: false, v: 'unk', secs: 20 }, { who: 'friend:9', kind: 'game', rough: false, v: 'good', secs: 10 },
];
const all = sessions.view(rows), f9 = sessions.view(rows, { who: 'friend:9' }), f9r = sessions.view(rows, { who: 'friend:9', rough: true }), f9v = sessions.view(rows, { who: 'friend:9', kind: 'video' });
ok(all.counts.all === 5 && all.counts.video === 3 && all.counts.rough === 2 && all.secs === 210, 'with nothing chosen the counts are everyone’s');
ok(f9.list.length === 3 && f9.counts.all === 3 && f9.counts.video === 2 && f9.counts.music === 0 && f9.counts.game === 1 && f9.secs === 60 && f9.smooth === 1 && f9.roughN === 1 && f9.unknown === 1, 'with a person chosen the chips and the line are theirs');
ok(f9r.list.length === 1 && f9r.counts.all === 1 && f9r.counts.video === 1 && f9r.counts.game === 0 && f9r.counts.rough === 1 && f9r.secs === 30, 'Rough only narrows the kind counts too');
ok(f9v.list.length === 2 && f9v.counts.rough === 1 && f9v.counts.all === 3, 'Rough only’s count is within the kind chosen; the kinds’ counts are not narrowed by the kind');

// A game's own record, in the same shape.
const g = sessions.fromGame({ file: '2026-12-06T16-02-00-000Z-xbox.jsonl', at: '2026-12-06T16:02:00.000Z', kind: 'xbox', who: 'owner', seconds: 300, height: 720, fps: 60, ended: '', audioGapsOver40ms: 14, videoDroppedCar: 40, videoSkippedServer: 212, worstStallMs: 410 });
ok(g.kind === 'game' && g.svc === 'Xbox Cloud' && g.v === 'warn' && g.went === 'Rough: 14 sound gaps' && g.dropped === 252 && g.end - g.start === 300e3, 'a game record becomes a session, rough for its breaks in the sound');
ok(sessions.fromGame({ file: 'a.jsonl', at: '2026-12-06T16:10:00.000Z', kind: 'gfn', seconds: 240, ended: '' }).v === 'good', 'a game with nothing wrong is smooth');
{ // Its delay: what each leg is, one sum everywhere, and rough past 100 ms; a low frame rate is rough only when the pictures were lost on the way.
  const base = { file: 'b.jsonl', at: '2026-12-22T10:00:00.000Z', kind: 'pc', car: 'abcdefabcdef', game: 'A', seconds: 600, ended: 'ended', fps: 60, fpsMed: 30, shown: 18000, svcRttMedMs: 4, pageRttMedMs: 40, directRttMedMs: null, drawMedMs: 9, routeMaxMs: 64 };
  const s = sessions.fromGame(base), slow = sessions.fromGame({ ...base, pageRttMedMs: 194, drawMedMs: 19 }), lost = sessions.fromGame({ ...base, videoSkippedServer: 6000 }), froze = sessions.fromGame({ ...base, worstWaitMs: 2600 });
  ok(JSON.stringify(s.delay) === JSON.stringify({ usual: 31, worst: 64, parts: [['PC to server', 2], ['Server to vehicle', 20], ['Drawing in the vehicle', 9]], unmeasured: '' }) && s.car === 'abcdefabcdef', 'a game’s delay by its legs, and the screen it was played on');
  ok(s.v === 'good' && s.went === 'Smooth, 31 ms', 'a game that runs at 30 with nothing lost is smooth');
  ok(slow.rough && slow.went === 'Rough: slow to respond, 118 ms usually' && lost.rough && lost.went === 'Rough: 25% of pictures lost' && froze.went === 'Rough: a freeze of 2.6 s', 'rough: a delay over 100 ms, a quarter of the pictures lost, no new picture for 2.6 s');
  const never = sessions.fromGame({ ...base, shown: 0, drawMedMs: null, ended: 'Gaming PC isn’t answering.' }), left = sessions.fromGame({ ...base, shown: 0, drawMedMs: null, ended: 'closed on the vehicle while starting' });
  ok(never.v === 'bad' && never.rough && never.went === 'Didn’t start: Gaming PC isn’t answering.' && left.v === 'unk' && !left.rough, 'a game no picture came of didn’t go smoothly');
  const ps = sessions.gameDelay({ ...base, kind: 'ps', svcRttMedMs: null }), gfn = sessions.gameDelay({ ...base, kind: 'gfn', directRttMedMs: 30, pageRttMedMs: null, svcRttMedMs: null });
  ok(ps.unmeasured === 'PlayStation to server' && ps.parts.length === 2 && gfn.parts[0].join() === 'NVIDIA to vehicle,15' && !gfn.unmeasured && sessions.gameDelay({ kind: 'pc' }) === null, 'a leg that isn’t measured is said so; straight from NVIDIA has no server leg; none measured, no delay');
}

// The bar's phases (2026-12-10): an error is its own stretch from that moment, not a pause; the time after a title played to
// its end is not playing; a full list says so, and what came after it is not recorded. Older records draw the same way.
const segs = (tl, secs) => JSON.stringify(sessions.segments({ secs, tl }));
ok(segs([[0, 'l', 1080], [2, 'p'], [80, 'e']], 90) === JSON.stringify([['wait', 2], ['ok', 78], ['error', 10]]), 'an error ends the playing with a stretch of its own, from that moment');
ok(segs([[0, 'p'], [50, 'e'], [60, 'p']], 100) === JSON.stringify([['ok', 50], ['error', 10], ['ok', 40]]) && sessions.verdict({ kind: 'video', secs: 100, drawn: 100, dropped: 0, done: true, end: now, tl: [[0, 'p'], [50, 'e'], [60, 'p']] }, now).v === 'good', 'an error it played on from is drawn where it was, and is not how it ended');
ok(segs([[0, 'p'], [100, 'x']], 130) === JSON.stringify([['ok', 100], ['end', 30]]), 'played to its end: the time after is drawn as after its end, not playing');
ok(segs([[0, 'p'], [100, 'x'], [110, 'p']], 130) === JSON.stringify([['ok', 100], ['end', 10], ['ok', 20]]), 'played again after its end: playing again');
ok(segs([[0, 'p'], [50, 'z'], [60, 'p'], [70, 'c']], 300) === JSON.stringify([['ok', 50], ['pause', 10], ['ok', 10], ['gap', 230]]), 'a full list: from its mark on, not recorded');
const old200 = [[0, 'l', 1080], [1, 'p'], ...Array.from({ length: 198 }, (_, i) => [2 + i, i % 2 ? 'p' : 'z'])];
const o200 = sessions.segments({ secs: 1000, tl: old200 });
ok(old200.length === 200 && o200[o200.length - 1][0] === 'gap' && o200[o200.length - 1][1] === 1000 - 199 && o200.reduce((n, x) => n + x[1], 0) === 1000, 'a full list from before the mark: what came after its last event is not recorded');
ok(sessions.verdict({ kind: 'video', secs: 90, drawn: 100, dropped: 0, done: true, end: now, tl: [[0, 'p'], [80, 'e'], [85, 'c']] }, now).v === 'bad' && sessions.verdict({ kind: 'video', secs: 130, drawn: 100, dropped: 0, done: true, end: now, tl: [[0, 'p'], [100, 'x']] }, now).went === 'Smooth', 'an error is still how it ended past a full list’s mark; played to its end is smooth');
ok(JSON.stringify(sessions.cleanTimeline([[0, 'p'], [5, 'x'], [6, 'c'], [7, 'q']])) === JSON.stringify([[0, 'p'], [5, 'x'], [6, 'c']]), 'the end and the full list’s marks are kept; unknown ones still go');
ok(sessions.full([[0, 'p'], [1, 'c']]) && !sessions.full([[0, 'p']]) && sessions.full(old200), 'a full list is known by its mark, or by its length');
ok(sessions.recent(now - 60e3).some(x => x.sid === 'aaa') && !sessions.recent(now + 60e3).length, 'the sessions reported lately are found without sorting them all');

// Kept on disk, and old ones go.
sessions.note({ sid: 'old', who: 'owner', kind: 'video', svc: 'plex', secs: 60, done: true }, now - 31 * 864e5);
sessions.note({ sid: 'new', who: 'owner', kind: 'video', svc: 'plex', secs: 60, done: true }, now);
sessions.flush();
const kept = JSON.parse(fs.readFileSync(path.join(dir, 'sessions.json'), 'utf8')).list;
ok(kept.some(x => x.sid === 'new') && !kept.some(x => x.sid === 'old'), 'sessions are written to the config folder, and one over 30 days old is dropped');

// What was watched is the time playing, not how long the player was open: a pause, the time after the end and a screen
// held still (no report for minutes) are left out.
const W = (o) => sessions.watched({ kind: 'video', ...o });
ok(W({ secs: 12960, tl: [[0, 'l', 1080], [1, 'p'], [1321, 'x']] }) === 1320, 'an episode left on its end for hours is as long as it played');
ok(W({ secs: 4000, tl: [[1, 'p'], [601, 'z'], [3601, 'p']] }) === 999 && W({ secs: 90, tl: [] }) === 90 && sessions.watched({ kind: 'music', secs: 300 }) === 300, 'a pause is not watched; with no timeline, and for music, it is the time open');
sessions.note({ sid: 'slept', who: 'owner', kind: 'video', svc: 'plex', title: 'Asleep', secs: 600, drawn: 100, tl: [[0, 'p']] }, now - 7200e3);
const slept = sessions.note({ sid: 'slept', who: 'owner', kind: 'video', svc: 'plex', title: 'Asleep', secs: 7800, drawn: 100, done: true, tl: [[0, 'p']] }, now);
ok(slept.holes.length === 1 && sessions.watched(slept) === 600, `a page not heard from for two hours was held still: that is not watched (${sessions.watched(slept)} s)`);
const two = sessions.sittings([{ sid: 'a', kind: 'video', who: 'o', svc: 'plex', title: 'T', start: now - 9000e3, end: now - 8000e3, secs: 1000, tl: [[0, 'p'], [100, 'z']] }, { sid: 'b', kind: 'video', who: 'o', svc: 'plex', title: 'T', start: now - 7900e3, end: now - 7800e3, secs: 100, tl: [[0, 'p']] }])[0];
ok(two.starts === 2 && two.secs === 1100 && sessions.watched(two) === 200, 'a sitting of two starts is watched for its parts together');

fs.rmSync(dir, { recursive: true, force: true });
if (failed) { console.error(`sessions: ${failed} failed`); process.exit(1); }
console.log('sessions: all good');
