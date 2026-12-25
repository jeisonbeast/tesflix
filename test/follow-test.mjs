// Main and following screens (lib/remote.js "Following"): following asks first on every network (2026-12-10) and is
// remembered once allowed; a screen that followed on the same network before that asks once by itself; a refusal makes
// the asking screen (and its network) wait; each following screen has its own level, checked on every command; removing
// one cuts its stream at once; a still is for screens of the same account only; a moment between two titles is not a
// stop. The clock is moved forward; nothing waits.
//   node test/follow-test.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';

process.env.CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tesflix-follow-'));
const config = await import('../lib/config.js');
config.load();
const remote = await import('../lib/remote.js');

let failed = 0;
const ok = (cond, what) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}`); if (!cond) failed++; };
const realNow = Date.now;
let now = realNow();
Date.now = () => now;

const req = () => Object.assign(new EventEmitter(), { headers: {}, socket: {} });
function res() {
  const r = { events: [] };
  r.status = () => r; r.set = () => r; r.flushHeaders = () => {}; r.write = (t) => { r.events.push(t); return true; }; r.json = () => r; r.end = () => {};
  return r;
}
const open = (rm, id, info) => { const q = req(), r = res(); rm.screenStream(q, r, id, info); return { q, r, saw: (ev) => r.events.filter(e => e.startsWith(`event: ${ev}\n`)).map(e => JSON.parse(e.split('\ndata: ')[1])) }; };
const err = (fn) => { try { fn(); return null; } catch (e) { return e.code || e.message; } };

const OWNER = { role: 'owner', uid: 'owner' }, FRIEND = { role: 'friend', uid: 'jamie' };
const TESLA = 'scr-tesla-0001', REAR = 'scr-rear-00001', IPAD = 'scr-ipad-00001', IPAD2 = 'scr-ipad-00002', THEIRS = 'scr-friend-001', OLD = 'scr-old-000001', OLD2 = 'scr-old-000002';
for (const id of [TESLA, REAR, IPAD, IPAD2, OLD, OLD2]) remote.claimCar(id, OWNER);
remote.claimCar(THEIRS, FRIEND);
const TESLA_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0 Safari/537.36 Tesla/2025.20';
const tesla = open(remote, TESLA, { ip: '10.1.1.1', screen: 't', ua: TESLA_UA });
let rear = open(remote, REAR, { ip: '10.1.1.1', screen: 'r', rear: true, ua: TESLA_UA });
const ipad = open(remote, IPAD, { ip: '203.0.113.7', screen: 'i', rear: true, ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15', touch: true });
for (const id of [REAR, IPAD]) remote.setState(id, { view: 'browse' });

ok(remote.nameOf(TESLA) === 'Tesla' && remote.nameOf(REAR) === 'Tesla rear' && remote.nameOf(IPAD) === 'iPad', 'names from the browser: “Tesla”, “Tesla rear”, “iPad”');
ok(rear.saw('follow').length === 1 && rear.saw('follow')[0].lead === null, 'a following screen with nothing it may follow is told, as it connects, that it isn’t following (a page left following before an update drops it)');
remote.setState(TESLA, { view: 'player', sk: 'plex', id: '1', title: 'Tears of Steel', thumb: '/api/src/plex/img?p=1', time: 100, state: 'playing', sync: { t: 100, playing: true, rate: 1, at: now } });

// The same network grants nothing (2026-12-10): it asks, as from any other.
ok(!remote.leadOf(REAR) && !remote.mayFollow(TESLA, REAR), 'the same network: not followed until allowed');
ok(remote.frontOf(REAR) === null && err(() => remote.fromRear(REAR, { type: 'toggle' })) === 'NO_FRONT', '…no stream (leadOf), no state, no commands (frontOf)');
{ const f = rear.saw('front').pop(), m = remote.mainsFor(REAR); ok(f.asks && !f.present && f.id === TESLA && f.title === 'Tears of Steel' && !f.known && m[0].asks && m[0].near, '…it is offered “Follow Tesla”, which asks first; its picker says the same, and that it is on this network'); }
ok(err(() => remote.setOnItsOwn(REAR, false, TESLA)) === 'ASK_FIRST', '…picking it: ask first');
remote.askToFollow(REAR, TESLA, '10.1.1.1');
ok(tesla.saw('followask').pop().id === REAR && tesla.saw('followask').pop().near === true, 'it asks: the main screen hears, and that it is on its network');
remote.answerAsk(TESLA, REAR, true);
ok(remote.leadOf(REAR) === TESLA && config.get().screens[TESLA].followers[REAR].allowed === true, 'held to allow: it follows, and is kept as allowed');
ok(!remote.leadOf(IPAD), 'another network: not followed');
ok(!remote.mayFollow(TESLA, IPAD) && remote.frontOf(IPAD) === null, '…it gets nothing of the main screen: no stream (leadOf), no commands (frontOf)');
{ const m = remote.mainsFor(IPAD); ok(m.length === 1 && m[0].asks && m[0].title === 'Tears of Steel' && m[0].thumb && m[0].pct === null, '…its picker shows the title and poster, saying it asks first (and no place, with no length known)'); }
remote.setState(TESLA, { view: 'player', sk: 'plex', id: '1', title: 'Tears of Steel', thumb: '/api/src/plex/img?p=1', time: 100, duration: 400, state: 'playing', sync: { t: 100, playing: true, rate: 1, at: now } });
ok(remote.mainsFor(IPAD)[0].pct === 25, '…and how far in it is, for the bar on its picture');
{ const mt = tesla.saw('mains').pop(), mr = rear.saw('mains').pop(), mi = ipad.saw('mains').pop();
  ok(mt && !mt.list.length && !mt.joined, 'a main screen with only joined screens beside it has nothing to join');
  ok(mr.list.length === 1 && mr.list[0].name === 'Tesla' && mr.list[0].title === 'Tears of Steel' && mr.joined === TESLA && mi.list.length === 1 && mi.joined === null, 'the others hear which main screens are on and what each plays, and which one they have joined (one not allowed yet: none)');
  const CASEY = { role: 'friend', uid: 'casey' }, A = 'scr-casey-0001', B = 'scr-casey-0002', ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/136.0 Safari/537.36';
  for (const id of [A, B]) remote.claimCar(id, CASEY);
  { const q = req(), r = res(); q.socket = { destroyed: true }; remote.screenStream(q, r, B, { ip: '10.2.2.2', screen: 'b', ua }); await new Promise(z => setImmediate(z)); }
  const a = open(remote, A, { ip: '10.2.2.2', screen: 'a', ua }), last = () => a.saw('mains').pop(), b = open(remote, B, { ip: '10.2.2.2', screen: 'b', ua });
  const idle = last(); ok(!a.saw('mains')[0].list.length, 'a page that left as it connected is not a screen that is on'); remote.setState(B, { view: 'player', sk: 'plex', id: '9', title: 'Sintel', time: 0, state: 'playing' });
  const C = 'scr-casey-0003', third = (remote.claimCar(C, CASEY), open(remote, C, { ip: '10.9.9.9', screen: 'c', ua })); await new Promise(z => setTimeout(z, 5)); remote.setState(C, { view: 'player', sk: 'plex', id: '10', title: 'Later', time: 0, state: 'playing' });
  ok(remote.mainsFor(A).map(m => m.title).join() === 'Later,Sintel', 'the picker: the last to start playing comes first'); third.q.emit('close');
  const plays = last(), n = a.saw('mains').length; remote.setState(B, { view: 'player', sk: 'plex', id: '9', title: 'Sintel', time: 5, state: 'playing' }); const same = a.saw('mains').length === n; b.q.emit('close');
  ok(idle.list.length === 1 && idle.list[0].title === '' && plays.list[0].title === 'Sintel' && plays.joined === null && same && !last().list.length, 'two main screens: each hears the other is on, what it starts playing (not its every report), and that it went off'); a.q.emit('close'); }
{ const m = () => remote.mainsFor(IPAD)[0], base = { view: 'player', sk: 'plex', id: '1', title: 'Tears of Steel', time: 100, duration: 400, state: 'playing', sync: { t: 100, playing: true, rate: 1, at: now } };
  remote.setState(TESLA, { ...base, art: '/api/src/plex/img?p=2' }); const a = m();
  remote.setState(TESLA, { ...base, art: 'https://elsewhere.test/x.jpg', state: 'paused' }); const b = m();
  remote.setState(TESLA, { ...base, live: true }); const c = m();
  ok(a.art === '/api/src/plex/img?p=2' && a.left === 300 && !a.paused && !a.live && b.art === '' && b.paused && c.live && c.left === null, '…its wide picture (only one of this server’s), the time left, and paused or live');
  remote.setState(TESLA, base); }
ok(remote.mayPeek(TESLA, IPAD) && !remote.mayPeek(TESLA, THEIRS), 'a still is for screens of the same account: never another account’s');
const theirs = open(remote, THEIRS, { ip: '10.1.1.1', screen: 'x', rear: true });
remote.setState(THEIRS, { view: 'browse' });
ok(!remote.leadOf(THEIRS) && !remote.mayFollow(TESLA, THEIRS) && remote.mainsFor(THEIRS).length === 0, 'someone else’s screen in the same vehicle never follows, nor sees the owner’s screens');
ok(err(() => remote.askToFollow(THEIRS, TESLA, '10.1.1.1')) === 'NO_MAIN', '…nor can it ask');
ok(err(() => remote.setOnItsOwn(IPAD, false, TESLA)) === 'ASK_FIRST', 'picking it from another network: ask first');

// Asking, refused: a wait, then a longer one; for the screen and for its network.
const a1 = remote.askToFollow(IPAD, TESLA, '203.0.113.7');
ok(a1.asked && tesla.saw('followask').pop().id === IPAD, 'it asks: the main screen hears, with its name');
remote.answerAsk(TESLA, IPAD, false);
ok(ipad.saw('askanswer').pop().result === 'refused' && !remote.leadOf(IPAD), 'refused: it is told, and doesn’t follow');
ok(err(() => remote.askToFollow(IPAD, TESLA, '203.0.113.7')) === 'ASK_WAIT', '…and may not ask again yet');
const ipad2 = open(remote, IPAD2, { ip: '203.0.113.7', screen: 'i2', rear: true }); // (an address is its own network: the same one)
ok(err(() => remote.askToFollow(IPAD2, TESLA, '203.0.113.7')) === 'ASK_WAIT', '…nor may another screen on its network');
now += 61e3;
ok(!err(() => remote.askToFollow(IPAD, TESLA, '203.0.113.7')), 'a minute later it may');
remote.answerAsk(TESLA, IPAD, false);
now += 61e3;
ok(err(() => remote.askToFollow(IPAD, TESLA, '203.0.113.7')) === 'ASK_WAIT', 'refused twice: the wait is longer (two minutes)');
now += 60e3;
remote.askToFollow(IPAD, TESLA, '203.0.113.7');
now += 121e3;
// (the answer's two minutes run on a real timer; the main screen's answer after them finds no ask)
remote.cancelAsk(IPAD, TESLA);
ok(err(() => remote.answerAsk(TESLA, IPAD, true)) === 'NO_ASK', 'an ask that was given up can’t be allowed');
ipad2.q.emit('close');

// Allowed: it follows, and is remembered across a restart.
now += 3600e3;
remote.askToFollow(IPAD, TESLA, '203.0.113.7');
remote.answerAsk(TESLA, IPAD, true);
ok(remote.leadOf(IPAD) === TESLA && ipad.saw('askanswer').pop().result === 'allowed', 'allowed: it follows at once');
ok(config.get().screens[TESLA].followers[IPAD].allowed === true, '…and is kept on the main screen’s list');
{
  const again = await import('../lib/remote.js?restart'); // (the module's memory starts empty, as after a restart; config is what was saved)
  again.claimCar(TESLA, OWNER); again.claimCar(IPAD, OWNER); again.claimCar(REAR, OWNER);
  const t2 = open(again, TESLA, { ip: '10.1.1.1', screen: 't' }), i2 = open(again, IPAD, { ip: '198.51.100.4', screen: 'i', rear: true }), r2 = open(again, REAR, { ip: '10.1.1.1', screen: 'r', rear: true });
  again.setState(IPAD, { view: 'browse' }); again.setState(REAR, { view: 'browse' });
  again.setState(TESLA, { view: 'player', sk: 'plex', id: '1', title: 'Tears of Steel' });
  ok(again.mayFollow(TESLA, IPAD) && again.leadOf(IPAD) === TESLA, 'after a restart, from yet another network: it follows without asking again');
  ok(again.leadOf(REAR) === TESLA && !t2.saw('followask').length, '…and the one allowed on the same network too: nobody is asked again');
  t2.q.emit('close'); i2.q.emit('close'); r2.q.emit('close');
}

// Levels: each following screen its own, checked on every command.
const tryFrom = (id, body) => err(() => remote.fromRear(id, body)) || true;
ok(remote.levelOf(TESLA, REAR) === 'watch' && remote.levelOf(TESLA, IPAD) === 'watch', 'each starts at Watch (its person’s level from before)');
remote.setFollowerLevel(TESLA, IPAD, 'control');
ok(ipad.saw('level').pop().level === 'control' && tryFrom(IPAD, { type: 'toggle' }) === true, 'the iPad at Control may pause');
ok(tryFrom(REAR, { type: 'toggle' }) === 'REAR_LOCKED', '…the rear screen, still at Watch, may not');
ok(tryFrom(IPAD, { type: 'play', sk: 'plex', id: '2' }) === 'REAR_LOCKED', '…nor may the iPad pick what plays');
remote.setFollowerLevel(TESLA, REAR, 'choose');
ok(tryFrom(REAR, { type: 'play', sk: 'plex', id: '2' }) === true && tesla.saw('chosen').pop().by === 'Tesla rear', 'the rear at Choose picks what plays, and the main screen is told who chose');
// The services played in the person's hidden Chrome too (2026-12-10): the main screen is sent the title by its own id, as
// for any source, and opens it itself (public/playback.js openPlayer: each service's own play; lib/players.js the claim).
{
  const IDS = { netflix: '80117401', prime: 'amzn1.dv.gti.5ea9f7c8-0b7b-4b0a-9b0e-1c2d3e4f5a6b', appletv: 'https://tv.apple.com/us/movie/greyhound/umc.cmc.4a2b3c4d5e6f7g8h9i0j1k2l3', ytv: 'eRkqTxB3jwQ', disney: '/browse/entity-7d0b5ec6-1f04-4f3c-9f5f-2c3b9a4d5e6f', hbomax: '/video/watch/2b4a6c8e-1d3f-5a7b-9c0e-2f4a6c8e1d3f/0a1b2c3d-4e5f-6a7b-8c9d-0e1f2a3b4c5d', paramount: '/shows/video/abcDEF123_xyz/', hulu: '/watch/3c5e7a9b-2d4f-6a8c-0e2a-4c6e8a0b2d4f', crunchyroll: '/series/GRE50KV36/black-clover', spotify: 'ep.4rOoJ6Egrf8K2IrywzwOMk' };
  const sent = Object.entries(IDS).filter(([sk, id]) => { const r = tryFrom(REAR, { type: 'play', sk, id }), c = tesla.saw('cmd').pop(); return r === true && c && c.type === 'play' && c.sk === sk && c.id === id; });
  ok(sent.length === 10, `…Play for everyone: Netflix, Prime Video, Apple TV, YouTube TV, Disney+, HBO Max, Paramount+, Hulu, Crunchyroll and a Spotify episode each reach the main screen with their own id (${sent.map(([sk]) => sk).join(', ')})`);
  const queued = Object.entries(IDS).filter(([sk, id]) => tryFrom(REAR, { type: 'queue', sk, id, title: `A ${sk} title` }) === true && remote.queueOf(TESLA).some(q => q.sk === sk && q.id === id && q.title === `A ${sk} title`));
  ok(queued.length === 10, '…Add to Up Next: each goes in its Up Next by its id, with the title the following screen’s page named');
  remote.queueOp(TESLA, null, { op: 'clear' });
}
// A command's type is one of its own names, as text (a security review, 2026-12-10): ["play"] was taken as "play" (made a
// string), and "constructor" passed the list of commands through the object's prototype, for a phone.
{
  const st = (fn) => { try { fn(); return 'sent'; } catch (e) { return e.status; } }, n = tesla.saw('cmd').length;
  ok(st(() => remote.command(TESLA, { type: ['play'], sk: 'plex', id: '1' })) === 400 && st(() => remote.command(TESLA, { type: 'constructor' })) === 400 && st(() => remote.command(TESLA, { type: 'toString' })) === 400 && st(() => remote.command(TESLA, { type: '__proto__' })) === 400,
    'a command typed ["play"], or named off the prototype (constructor, toString, __proto__): refused (400)');
  ok(st(() => remote.fromRear(REAR, { type: ['play'], sk: 'plex', id: '2' })) === 400 && st(() => remote.fromWatcher(TESLA, 'control', { type: ['toggle'] })) === 400 && tesla.saw('cmd').length === n, '…from a following screen and a watch-along device too, and nothing reaches the main screen');
  ok(st(() => remote.command(TESLA, { type: 'toggle' })) === 'sent', '…a command by its own name still goes');
}
ok(err(() => remote.setFollowerLevel(TESLA, THEIRS, 'choose')) !== null, 'a screen that isn’t following can’t be given a level');

// Removing: its stream is cut at once, and it asks again.
let cut = 0;
remote.holdStream(IPAD, () => { cut++; });
remote.removeFollower(TESLA, IPAD);
ok(cut === 1 && !remote.leadOf(IPAD) && ipad.saw('follow').pop().why === 'removed', 'removed: its stream is cut at once, and it is told');
ok(!remote.mayFollow(TESLA, IPAD) && remote.mainsFor(IPAD)[0].asks, '…and it would have to ask again');
cut = 0;
remote.holdStream(REAR, () => { cut++; });
remote.removeFollower(TESLA, REAR);
ok(cut === 1 && !remote.leadOf(REAR) && rear.saw('follow').pop().why === 'removed' && remote.mainsFor(REAR)[0].asks, 'on the same network too: removed, its stream is cut at once, and it must ask again');
remote.askToFollow(REAR, TESLA, '10.1.1.1'); remote.answerAsk(TESLA, REAR, true);
ok(remote.leadOf(REAR) === TESLA, '…asked and allowed again, it follows');

// After the update: a screen that followed on the same network before following needed allowing is kept on the list
// (its level too) but not let through; it asks once by itself. Allowed, it keeps its level; refused, it leaves the list.
{ const all = { ...config.get().screens }; all[TESLA] = { ...all[TESLA], followers: { ...all[TESLA].followers, [OLD]: { level: 'control', allowed: false, at: now }, [OLD2]: { level: 'watch', allowed: false, at: now } } }; config.update({ screens: all }); }
const old = open(remote, OLD, { ip: '10.1.1.1', screen: 'o', rear: true }), old2 = open(remote, OLD2, { ip: '10.1.1.1', screen: 'o2', rear: true });
for (const id of [OLD, OLD2]) remote.setState(id, { view: 'browse' });
ok(!remote.leadOf(OLD) && !remote.mayFollow(TESLA, OLD) && old.saw('follow')[0].lead === null, 'a screen that followed on the same network before the update isn’t let through, and is told at once it isn’t following');
{ const f = old.saw('front').pop(); ok(f.asks && f.known && f.id === TESLA && f.title, '…it is offered the ask, marked to ask by itself (once: public/follow.js)'); }
{ const s = remote.followersList(TESLA).find(x => x.id === OLD); ok(s && s.allowed === false && s.level === 'control', '…Settings → Devices lists it as not allowed, with its level'); }
remote.askToFollow(OLD, TESLA, '10.1.1.1'); remote.answerAsk(TESLA, OLD, true);
ok(remote.leadOf(OLD) === TESLA && remote.levelOf(TESLA, OLD) === 'control' && config.get().screens[TESLA].followers[OLD].allowed === true, 'allowed: it follows, with the level it had');
remote.askToFollow(OLD2, TESLA, '10.1.1.1'); remote.answerAsk(TESLA, OLD2, false);
remote._relink('owner');
ok(!remote.leadOf(OLD2) && !config.get().screens[TESLA].followers[OLD2] && old2.saw('front').pop().known === false, 'refused: it leaves the list, and isn’t asked for by itself again');
ok(err(() => remote.askToFollow(OLD2, TESLA, '10.1.1.1')) === 'ASK_WAIT', '…and waits before it may ask, as any refused screen');
old.q.emit('close'); old2.q.emit('close');

// A change of title is not a stop; a stop is, and it is told what played and where.
remote.setState(TESLA, { view: 'browse' });
remote.setState(TESLA, { view: 'player', sk: 'plex', id: '3', title: 'Sintel', time: 5, state: 'playing' });
ok(remote.leadOf(REAR) === TESLA && !rear.saw('follow').some(f => f.why === 'stopped'), 'a moment between two titles: the rear stays with it');
remote.setState(TESLA, { view: 'player', sk: 'plex', id: '3', title: 'Sintel', time: 30, state: 'playing' });
now += 10e3;
remote.setState(TESLA, { view: 'browse' });
now += 2000; remote._relink('owner');
{ const f = rear.saw('follow').pop(); ok(f.lead === null && f.why === 'stopped' && f.item.id === '3' && Math.round(f.item.t) === 42, 'Stop on the main screen: the rear stops too, told what played and where (to keep watching there)'); }
remote.setState(TESLA, { view: 'player', sk: 'plex', id: '4', title: 'Next' });
ok(remote.leadOf(REAR) === TESLA, '…and follows what it plays next');

// A multi-view on the main screen is followed as any video (2026-12-15): its following screens and watch-along devices are
// told it (they show its tiles: public/mvmirror.js) and the picker sees it playing; its report is the tile heard's, as its
// phones are told. Stopped, nothing of it is offered to keep watching on another screen (a view is its own screen's).
{
  remote.setState(TESLA, { view: 'player', sk: 'multi', id: '0a1b2c3d4e5f', title: 'Test 1', time: 3, state: 'playing', live: false, duration: 120, hash: '#/multi/0a1b2c3d4e5f' });
  now += 2000; remote._relink('owner');
  const l = rear.saw('lead').pop(), w = remote.watchTarget(TESLA, 'owner'), m = remote.mainsFor(REAR).find(x => x.id === TESLA);
  ok(remote.leadOf(REAR) === TESLA && l.sk === 'multi' && l.id === '0a1b2c3d4e5f' && l.title === 'Test 1' && w.state.sk === 'multi' && m && m.playing && m.title === 'Test 1',
    'a multi-view on the main screen: its following screen follows it, told the view and the tile heard; its watch-along devices and the picker see it playing');
  now += 10e3;
  remote.setState(TESLA, { view: 'browse' });
  now += 2000; remote._relink('owner');
  const f = rear.saw('follow').pop();
  ok(f.lead === null && f.why === 'stopped' && !f.item, '…its stop stops the following screen, with nothing offered to keep watching there');
  remote.setState(TESLA, { view: 'player', sk: 'plex', id: '4', title: 'Next' });
  ok(remote.leadOf(REAR) === TESLA, '…and it follows what plays after the view');
}

// "Stop for everyone" names what the following screen shows, and only that is stopped (stopsWhatItShows, 2026-12-09).
{
  remote.setFollowerLevel(TESLA, REAR, 'control');
  const stops = () => tesla.saw('cmd').filter(c => c.type === 'stop').length, n = stops();
  ok(tryFrom(REAR, { type: 'stop', view: 'player', sk: 'plex', id: '4' }) === true && stops() === n + 1, 'Stop for everyone naming what plays: it reaches the main screen');
  ok(tryFrom(REAR, { type: 'stop', view: 'player', sk: 'plex', id: '3' }) === 'OTHER_TITLE' && stops() === n + 1 && rear.saw('lead').pop().id === '4', '…naming an earlier title (a missed word): nothing is stopped, and the screen is shown what plays now');
  ok(tryFrom(REAR, { type: 'stop' }) === true && stops() === n + 2, '…naming nothing (a page from before): passed on as before');
  // Music with its whole queue (250 songs of the longest names a report carries): passed on to the following screen whole,
  // which draws Up next from it (public/follow.js). A report that long was dropped before (2026-12-09).
  const queue = Array.from({ length: 250 }, (_, k) => ({ title: `${k} ${'T'.repeat(116)}`.slice(0, 120), artist: 'A "quoted" name '.repeat(5).slice(0, 80), duration: 215 }));
  remote.setState(TESLA, { view: 'music', sk: 'plex', id: 's1', title: 'A song', state: 'playing', i: 7, queue });
  { const l = rear.saw('lead').pop(); ok(remote.leadOf(REAR) === TESLA && l.view === 'music' && l.queue.length === 250 && l.i === 7 && JSON.stringify(l).length > 60000, `music with a 250-song queue (${JSON.stringify(l).length} characters): the following screen follows it and is told the whole queue`); }
  ok(tryFrom(REAR, { type: 'stop', view: 'music' }) === true && stops() === n + 3, '…music: the stop reaches the main screen (public/phones.js stops its music)');
  remote.setState(TESLA, { view: 'browse' });
  ok(tryFrom(REAR, { type: 'stop', view: 'music' }) === 'NOT_PLAYING' && stops() === n + 3, 'the main screen already stopped: nothing is sent to it…');
  { const f = rear.saw('follow').pop(); ok(f.lead === null && f.why === 'own' && !f.item && !remote.leadOf(REAR), '…and the following screen closes (no offer to keep watching)'); }
  remote.setState(TESLA, { view: 'player', sk: 'plex', id: '5', title: 'Later' });
  ok(remote.leadOf(REAR) === TESLA, '…and follows what plays next');
}
// A following screen's page drops: the main screen keeps it in its list a while, `off` (its initial greys), with its level;
// back, it follows again and is on. (2026-12-09, the storyboard's "The connection drops".)
{
  remote.setFollowerLevel(TESLA, REAR, 'control');
  rear.q.emit('close');
  const l = tesla.saw('followers').pop(), e = l.list.find(x => x.id === REAR);
  ok(!remote.leadOf(REAR) && l.count === 0 && e && e.off === true && e.level === 'control', 'its page drops: the main screen hears it as off, its level kept (not gone)');
  rear = open(remote, REAR, { ip: '10.1.1.1', screen: 'r', rear: true, ua: TESLA_UA });
  remote.setState(REAR, { view: 'browse' });
  const l2 = tesla.saw('followers').pop(), e2 = l2.list.find(x => x.id === REAR);
  ok(remote.leadOf(REAR) === TESLA && e2 && !e2.off && l2.list.filter(x => x.id === REAR).length === 1 && rear.saw('follow').pop().level === 'control', '…back: it follows again, on, at the level it had');
  rear.q.emit('close');
  ok(remote._followersNow(TESLA).list.some(x => x.id === REAR && x.off), '…dropped again: off');
  now += 31e3;
  ok(!remote._followersNow(TESLA).list.some(x => x.id === REAR), '…gone for longer than 30 s: it leaves the list');
  rear = open(remote, REAR, { ip: '10.1.1.1', screen: 'r', rear: true, ua: TESLA_UA });
  remote.setState(REAR, { view: 'browse' });
  remote.setFollowerLevel(TESLA, REAR, 'watch');
}
// A watch-along device's command (lib/watch.js command, at its level): Control's commands at Control, for a film or music.
{
  remote.setState(TESLA, { view: 'player', sk: 'plex', id: '6', title: 'Film' });
  const n = tesla.saw('cmd').length, fw = (l, b) => err(() => remote.fromWatcher(TESLA, l, b)) || true;
  ok(fw('watch', { type: 'toggle' }) === 'REAR_LOCKED' && tesla.saw('cmd').length === n, 'a device at Watch: refused, nothing sent');
  ok(fw('control', { type: 'toggle' }) === true && fw('control', { type: 'skip', d: 30 }) === true && tesla.saw('cmd').length === n + 2, '…at Control: play or pause and skip reach the main screen');
  ok(['play', 'queue', 'mlist', 'music', 'game', 'nav', 'kbtext', 'quality'].every(t => fw('control', { type: t }) === 'REAR_LOCKED') && fw('watch', { type: 'skip', d: 10 }) === 'REAR_LOCKED', '…nothing past Control, and Watch opens none of it');
  ok(fw('choose', { type: 'toggle' }) === true && ['play', 'music', 'queue', 'game'].every(t => fw('choose', { type: t }) === 'REAR_LOCKED'), '…at Choose: Control’s commands here too; its picks come by the phone remote’s routes, not this one');
  remote.setState(TESLA, { view: 'game', kind: 'pc', title: 'A game' });
  ok(fw('control', { type: 'toggle' }) === 'REAR_LOCKED', '…a game on the main screen stays its own');
}
// Choosing from a follower (storyboard stage 7, 2026-12-09): a following screen at Choose browses and picks as a phone does,
// for the main screen it follows (lib/remote.js CHOOSER); refused below Choose, on every request; its picks are said.
{
  remote.setState(TESLA, { view: 'player', sk: 'plex', id: '6', title: 'Film' });
  remote.setFollowerLevel(TESLA, REAR, 'watch');
  ok(err(() => remote.chooserScreen(REAR)) === 'REAR_LOCKED', 'a following screen at Watch, browsing to choose: refused');
  remote.setFollowerLevel(TESLA, REAR, 'control');
  ok(err(() => remote.chooserScreen(REAR)) === 'REAR_LOCKED', '…at Control: refused');
  remote.setFollowerLevel(TESLA, REAR, 'choose');
  const ch = remote.chooserScreen(REAR);
  ok(ch.lead === TESLA && ch.name === remote.nameOf(REAR) && ch.key === `s:${REAR}` && ch.kind === 'screen', `…at Choose: it picks for the main screen it follows, named as it is there (“${ch.name}”)`);
  ok(err(() => remote.chooserScreen(THEIRS)) === 'NO_FRONT', '…another person’s screen has no main screen of this one’s to pick for');
  const yes = ['toggle', 'pause', 'resume', 'seek', 'skip', 'stop', 'hear', 'mtoggle', 'mnext', 'mprev', 'mseek', 'mstop', 'play', 'music', 'next', 'game', 'chan', 'mjump', 'mshuffle', 'mrepeat'];
  const no = ['sub', 'audio', 'quality', 'fav', 'kbtext', 'kbkey', 'nav', 'mlist', 'mqueue', 'queue', 'nonsense'];
  const named = (t) => (t === 'stop' ? { type: t, view: 'player', sk: 'plex', id: '6' } : { type: t }); // (Stop names what it stops: below)
  ok(yes.filter(t => t !== 'mstop').every(t => !err(() => remote.chooserMay(ch, named(t)))) && no.every(t => err(() => remote.chooserMay(ch, { type: t })) === 'REAR_LOCKED') && remote.CHOOSER_CMDS.slice().sort().join() === yes.slice().sort().join(),
    `its commands: Control’s and picking what plays (${yes.length}); not the main screen’s subtitles, quality or stars, the PC’s keyboard or a page (${no.length} refused)`);
  // A security review (2026-12-10): Stop names what it stops, as a following screen's and a device's do; a command's type is
  // text. A game on the main screen: Stop alone, whoever started it (the owner's decision).
  ok(err(() => remote.chooserMay(ch, { type: 'stop', view: 'player', sk: 'plex', id: '5' })) === 'OTHER_TITLE' && err(() => remote.chooserMay(ch, { type: 'stop' })) === 'OTHER_TITLE' && err(() => remote.chooserMay(ch, { type: 'mstop', view: 'music' })) === 'OTHER_TITLE',
    'its Stop naming another title, or nothing, stops nothing (music’s Stop while a film plays too)');
  remote.setState(TESLA, { view: 'game', kind: 'pc', title: 'A game' });
  ok(!err(() => remote.chooserMay(ch, { type: 'stop', view: 'game', kind: 'pc', title: 'A game' })) && ['mstop', 'toggle', 'pause', 'resume', 'skip', 'seek'].every(t => err(() => remote.chooserMay(ch, { type: t, view: 'game', kind: 'pc', d: 10, t: 5 })) === 'REAR_LOCKED') && !err(() => remote.chooserMay(ch, { type: 'play', sk: 'plex', id: '9' })),
    'a game on the main screen: stopped by its kind and title; its pause, skip and seek are the main screen’s (refused); picking something else still may');
  remote.setState(TESLA, { view: 'music', sk: 'plex', id: 's1', title: 'A song', state: 'playing' });
  ok(!err(() => remote.chooserMay(ch, { type: 'mstop', view: 'music' })), 'music on the main screen: its Stop, naming music, may');
  remote.setState(TESLA, { view: 'player', sk: 'plex', id: '6', title: 'Film' });
  ok(err(() => remote.chooserMay(ch, { type: ['play'], sk: 'plex', id: '9' })) === 'Unknown command' && err(() => remote.chooserMay(ch, { type: ['toggle'] })) === 'Unknown command', 'a command typed ["play"] or ["toggle"]: refused (400), not taken as “play”');
  const n0 = tesla.saw('chosen').length, r0 = rear.saw('chosenby').length;
  remote.command(TESLA, { type: 'play', sk: 'plex', id: '7' });
  remote.chooserDid(ch, { type: 'play', sk: 'plex', id: '7' });
  ok(tesla.saw('chosen').length === n0 + 1 && tesla.saw('chosen').pop().by === ch.name && rear.saw('chosenby').length === r0 + 1, 'a pick played now: the main screen says who chose it (its Undo), and its followers hear who');
  remote.chooserDid(ch, { type: 'toggle' });
  ok(tesla.saw('chosen').length === n0 + 1, '…a pause isn’t a pick');
  const q = remote.queueOp(TESLA, null, { op: 'add', sk: 'plex', id: '8', title: 'Next film' }, ch.name);
  ok(q.find(x => x.id === '8').byName === ch.name, 'Add to Up Next from it: Up Next says who added it');
  remote.queueOp(TESLA, null, { op: 'clear' });
  const sr = res();
  remote.remoteStream(Object.assign(req(), { chooser: ch }), sr, TESLA);
  ok(sr.events.some(e => e.startsWith('event: state\n')), 'its browsing hears what the main screen plays, as a phone does');
  remote.setFollowerLevel(TESLA, REAR, 'control');
  ok(sr.events.some(e => e.startsWith('event: kicked\n') && e.includes('"why":"level"')), 'set to Control while browsing: its browsing ends at once, saying why');
  ok(err(() => remote.chooserScreen(REAR)) === 'REAR_LOCKED', '…and its next request is refused');
  remote.setFollowerLevel(TESLA, REAR, 'watch');
}
// "Which one is that?" and renaming, from the main screen's list (2026-12-09): its own followers only, and only that one hears.
{
  const pts = (x) => x.saw('point').length, before = pts(ipad);
  remote.pointAt(TESLA, REAR);
  ok(rear.saw('point').pop().name === 'Tesla rear' && pts(ipad) === before && pts(tesla) === 0, 'pointing at the rear screen: it alone is told, with its name');
  ok(err(() => remote.pointAt(TESLA, IPAD)) !== null && pts(ipad) === before, '…a screen removed from the list: refused, nothing sent');
  ok(err(() => remote.pointAt(TESLA, THEIRS)) !== null && !theirs.saw('point').length, '…another person’s screen: refused');
  ok(err(() => remote.pointAt(TESLA, TESLA)) !== null, '…the main screen itself: refused');
  ok(remote.renameFollower(TESLA, REAR, ' Back <seat> ') === 'Back seat' && remote.nameOf(REAR) === 'Back seat' && rear.saw('me').pop().name === 'Back seat', 'renamed from the main screen: kept, cleaned, and the screen hears it');
  ok(err(() => remote.renameFollower(TESLA, THEIRS, 'Mine')) !== null && remote.nameOf(THEIRS) !== 'Mine', '…another person’s screen can’t be renamed that way');
  remote.setScreenName(REAR, 'Tesla rear');
  // A new screen is numbered past the person's screens and their watch-along devices (lib/watch.js names), not only screens.
  remote.setWatchHooks({ names: () => ['iPad 2'] });
  const IPAD3 = 'scr-ipad-00003'; remote.claimCar(IPAD3, OWNER);
  const i3 = open(remote, IPAD3, { ip: '203.0.113.7', screen: 'i3', rear: true, ua: 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) Safari', touch: true });
  ok(remote.nameOf(IPAD3) === 'iPad 3', `a third iPad signing in, with “iPad” a screen and “iPad 2” a device: “${remote.nameOf(IPAD3)}”`);
  const { badgeOf } = await import('../public/util.js');
  ok(badgeOf('iPad') === 'I' && badgeOf('iPad 2') === 'I2' && badgeOf('iPad 3') === 'I3' && badgeOf('Back seat') === 'B' && badgeOf('') === '?', 'badges: “I”, “I2”, “I3”; a name with no number, its initial');
  remote.setWatchHooks({ names: () => [] });
  i3.q.emit('close');
}
// Browsing to choose ends however Choose is lost, not only when its level drops (a security review, 2026-12-10).
const kicked = (r) => r.events.some(e => e.startsWith('event: kicked\n'));
const browse = (id) => { const r = res(); remote.remoteStream(Object.assign(req(), { chooser: remote.chooserScreen(id) }), r, TESLA); return r; };
let mainOff = null;
{
  remote.setState(TESLA, { view: 'player', sk: 'plex', id: '6', title: 'Film' });
  remote.setFollowerLevel(TESLA, REAR, 'choose');
  // It picks another main screen to act on: its browsing for the first ends.
  const TESLA2 = 'scr-tesla-0002'; remote.claimCar(TESLA2, OWNER);
  const t2 = open(remote, TESLA2, { ip: '10.1.1.1', screen: 't2', ua: TESLA_UA });
  remote.askToFollow(REAR, TESLA2, '10.1.1.1'); remote.answerAsk(TESLA2, REAR, true);
  const b1 = browse(REAR);
  ok(!kicked(b1), 'a following screen at Choose browses for the main screen it follows');
  remote.setOnItsOwn(REAR, false, TESLA2);
  ok(remote.frontOf(REAR) === TESLA2 && kicked(b1), '…it picks another main screen (where it is at Watch): its browsing for the first ends at once');
  remote.setOnItsOwn(REAR, false, TESLA);
  remote.removeFollower(TESLA2, REAR); t2.q.emit('close');
  // A device whose Choose went some other way (lib/watch.js chooser now refuses: its screen follows another, its rights
  // lapsed…): cut the next time its main screen's phones are told anything.
  let still = true;
  const dv = res();
  remote.remoteStream(Object.assign(req(), { chooser: { kind: 'watch', key: 'w:a-device', name: 'iPad', lead: TESLA, check: () => { if (!still) throw new Error('no'); return TESLA; } } }), dv, TESLA);
  remote.setState(TESLA, { view: 'player', sk: 'plex', id: '6', title: 'Film', time: 1 });
  ok(!kicked(dv), 'a device at Choose browses while its check holds');
  still = false;
  remote.setState(TESLA, { view: 'player', sk: 'plex', id: '6', title: 'Film', time: 2 });
  ok(kicked(dv), '…once it doesn’t, its browsing is cut with the main screen’s next word to its phones');
  // A following screen signed out (forgetCar): its browsing ends.
  const R3 = 'scr-rear-00003'; remote.claimCar(R3, OWNER);
  open(remote, R3, { ip: '198.51.100.9', screen: 'r3', rear: true, ua: TESLA_UA }); remote.setState(R3, { view: 'browse' }); // (its own network: 10.1.1.1 still waits after a refusal above)
  remote.askToFollow(R3, TESLA, '198.51.100.9'); remote.answerAsk(TESLA, R3, true); remote.setFollowerLevel(TESLA, R3, 'choose');
  const b3 = browse(R3);
  remote.forgetCar(R3);
  ok(kicked(b3), 'a following screen at Choose signed out: its browsing ends');
  remote.setFollowerLevel(TESLA, REAR, 'choose');
  mainOff = browse(REAR);
  // Rights above Watch on a watch-along device end as a phone remote's do (lib/watch.js lapse): rightsLapsed says when.
  ok(remote.rightsLapsed(TESLA, now - 25 * 3600e3, now) === 'day' && remote.rightsLapsed(TESLA, now - 3600e3, now - 3600e3) === '', 'rights given more than a day ago end (“day”); an hour ago, they hold (the person keeps phones the day)');
  remote.setPhoneKeep(OWNER, 'idle');
  ok(remote.rightsLapsed(TESLA, now - 40 * 60e3, now - 31 * 60e3) === 'idle' && remote.rightsLapsed(TESLA, now - 40 * 60e3, now - 60e3) === '', '…kept only while used: idle half an hour, they end (“idle”); used a minute ago, they hold');
  remote.setPhoneKeep(OWNER, 'day');
}
// A game on one screen of the vehicle: a controller paired to it reaches the other's page too, which is told to leave it alone.
{
  const has = (s) => (s.saw('gaming').pop() || {}).on;
  const was = remote.stateOf(TESLA);
  remote.setState(TESLA, { view: 'browse' }); remote.setState(REAR, { view: 'game', kind: 'xbox', title: 'A game' });
  ok(has(tesla) === true && has(rear) === false && !has(ipad), 'a game on the rear screen: the main screen of the same vehicle leaves the controller to it; the screen that plays it, and one that is no vehicle, are told nothing');
  remote.setState(REAR, { view: 'browse' });
  ok(has(tesla) === false, '…and has it back as the game ends');
  remote.setState(TESLA, was);
}
const before = now;
tesla.q.emit('close');
{ const f = rear.saw('follow').pop(); ok(f.lead === null && f.why === 'off', 'the main screen goes off: the rear is told'); }
ok(kicked(mainOff), '…and a following screen browsing to choose for it: its browsing ends');
{
  now += 2 * 3600e3 + 60e3;
  ok(remote.rightsLapsed(TESLA, before, now) === 'off' && remote.rightsLapsed(TESLA, now - 1000, now) === '', 'its screen off two hours: rights given before then end (“off”); given since, they hold');
  const lapsed = [];
  remote.setWatchHooks({ lapse: (id) => lapsed.push(id) });
  const back = open(remote, TESLA, { ip: '10.1.1.1', screen: 't', ua: TESLA_UA });
  ok(lapsed.includes(TESLA), '…and as it comes back, its devices are told to look (lib/watch.js: theirs end, as its phones are signed out)');
  remote.setWatchHooks({ lapse() {} });
  back.q.emit('close');
}

// Its name, renamed.
remote.setScreenName(REAR, '  Kids’ screen ');
ok(remote.nameOf(REAR) === 'Kids’ screen' && rear.saw('me').pop().name === 'Kids’ screen', 'a screen is renamed, and hears its new name');
ok(err(() => remote.setScreenName(REAR, '   ')) !== null, '…not to nothing');

ipad.q.emit('close'); theirs.q.emit('close');
Date.now = realNow;
fs.rmSync(process.env.CONFIG_DIR, { recursive: true, force: true });
console.log(failed ? `follow: ${failed} failed` : 'follow: all good');
process.exit(failed ? 1 : 0);
