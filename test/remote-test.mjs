// Paired phones are for the trip: two hours after the car's screen goes off they are
// signed out, and Up Next is kept. The clock is moved forward; nothing waits.
//   node test/remote-test.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';

process.env.CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tesflix-remote-'));
const config = await import('../lib/config.js');
config.load();
const remote = await import('../lib/remote.js');

let failed = 0;
const ok = (cond, what) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}`); if (!cond) failed++; };

// A request and an answer, enough for the functions under test.
const req = (cookie = '') => Object.assign(new EventEmitter(), { headers: { cookie }, ip: '192.168.1.50', socket: { remoteAddress: '192.168.1.50' }, secure: false, get: () => '' });
function res() {
  const r = { code: 200, body: null, cookieSet: '', events: [] };
  r.status = (c) => { r.code = c; return r; };
  r.set = () => r; r.flushHeaders = () => {}; r.write = (t) => { r.events.push(t); return true; };
  r.json = (b) => { r.body = b; return r; };
  r.cookie = (name, value) => { r.cookieSet = `${name}=${encodeURIComponent(value)}`; return r; };
  return r;
}

const realNow = Date.now;
let now = realNow();
Date.now = () => now;
const hours = (h) => { now += h * 3600e3; };

const CAR = 'car-test-0001';
const screen = req();
remote.screenStream(screen, res(), CAR);
ok(remote.screenOnline(CAR), 'the car’s screen is on');

const joined = res();
remote.join(req(), joined, remote.createCode(CAR).code);
const phone = () => req(joined.cookieSet);
ok(joined.body && joined.body.ok && remote.remoteCar(phone()) === CAR, 'a phone pairs with the car’s code');

remote.queueOp(CAR, null, { op: 'add', sk: 'plex', id: '101', title: 'A film' });
ok(remote.queueOf(CAR).length === 1, 'something is in Up Next');

screen.emit('close');
ok(!remote.screenOnline(CAR), 'the car’s screen goes off');
hours(1.9);
ok(remote.remoteCar(phone()) === CAR, 'after 1 h 54 min the phone is still paired');
hours(0.2);
ok(remote.remoteCar(phone()) === null, 'after 2 h 6 min the phone is signed out');
ok(remote.queueOf(CAR).length === 1, '…and Up Next is still there');

const back = req();
remote.screenStream(back, res(), CAR);
ok(remote.remoteCar(phone()) === null, 'the screen coming back doesn’t let the old phone in again');
ok(remote.queueOf(CAR).length === 1, '…and Up Next is still there');

const again = res();
remote.join(req(), again, remote.createCode(CAR).code);
ok(remote.remoteCar(req(again.cookieSet)) === CAR, 'scanning again pairs the phone');

back.emit('close');

// ---- Up Next is one queue for everything ----------------------------------------------------
remote.queueOp(CAR, null, { op: 'clear' });
remote.queueOp(CAR, null, { op: 'add', sk: 'spotify', id: 'alb1', title: 'An album', sub: 'Someone', thumb: '/api/src/spotify/img?u=x', music: 'album' });
remote.queueOp(CAR, null, { op: 'add', sk: 'plex', id: '201', title: 'A film', thumb: '/api/src/plex/img?p=%2F201' });
const uq = remote.queueOf(CAR);
ok(uq.length === 2 && uq[0].music === 'album' && uq[1].music === null, 'Up Next holds music and videos together');
let badMusic = null;
try { remote.queueOp(CAR, null, { op: 'add', sk: 'plex', id: '202', title: 'x', music: 'podcast' }); } catch (e) { badMusic = e; }
ok(badMusic && badMusic.status === 400, 'only songs, albums, artists and playlists count as music');
ok(remote.queueNext(CAR).music === 'album' && remote.queueOf(CAR).length === 1, 'the next item comes off the top, music too');
remote.queueOp(CAR, null, { op: 'clear' });

// ---- A video of a YouTube playlist, from a phone: played through from it ----
{
  const s = req(); remote.screenStream(s, res(), CAR);
  const tries = (b) => { try { remote.command(CAR, { type: 'play', sk: 'youtube', id: 'aaaaaaaaaaa', ...b }); return true; } catch { return false; } };
  ok(tries({}) && tries({ list: 'pl.PLabc_1-2' }) && tries({ list: 'pl.WL', shuffle: true }), 'a video can name the playlist it is played from, shuffled or not');
  ok(!tries({ list: '../x' }) && !tries({ list: ['pl.WL'] }) && !tries({ list: 'pl.WL', shuffle: 'yes' }), 'and nothing that isn’t a playlist’s id');
  s.emit('close');
}

// ---- The rear screen following the front ----------------------------------------------------
const OWNER = { role: 'owner', uid: 'owner' };
const FRONT = 'car-front-0001', REAR = 'car-rear-00001', OTHER = 'car-other-0001';
for (const id of [FRONT, REAR, OTHER]) remote.claimCar(id, OWNER);
const open = (id, info) => { const q = req(), r = res(); remote.screenStream(q, r, id, info); return { q, r, saw: (ev) => r.events.filter(e => e.startsWith(`event: ${ev}\n`)).map(e => JSON.parse(e.split('\ndata: ')[1])) }; };
const front = open(FRONT, { ip: '10.0.0.1', screen: 'f' });
ok(!front.saw('mains').pop().list.length, 'a screen on its own has no other to join');
{
  const ASK1 = 'car-ask-00001', ASK2 = 'car-ask-00002', ASK3 = 'car-ask-00003';
  for (const id of [ASK1, ASK2, ASK2 + 'x']) remote.claimCar(id, OWNER);
  remote.claimCar(ASK3, { role: 'friend', uid: 'jamie' });
  const near = open(ASK1, { ip: '10.0.0.1', screen: 'a1' });
  ok(near.saw('mains').pop().list.length === 1, 'a second screen of the same account, on the same network, hears of the first');
  const told = open(ASK2, { ip: '10.0.0.1', screen: 'a2' });
  const away = open(ASK2 + 'x', { ip: '192.168.9.9', screen: 'a3' });
  ok(away.saw('mains').pop().list.length === 3, '…and one on another network too (it may follow from there, once allowed)');
  const friend = open(ASK3, { ip: '10.0.0.1', screen: 'a4' });
  ok(!friend.saw('mains').pop().list.length, '…but not someone else’s screen in the same vehicle');
  for (const s of [near, told, away, friend]) s.q.emit('close');
}
const rear = open(REAR, { ip: '10.0.0.1', screen: 'r', rear: true });
remote.setState(REAR, { view: 'browse' });
remote.askToFollow(REAR, FRONT, '10.0.0.1'); remote.answerAsk(FRONT, REAR, true); // (allowed once: on its own network as on any, 2026-12-10)
ok(!remote.leadOf(REAR), 'the rear is on its own while the front plays nothing');
remote.setState(FRONT, { view: 'player', sk: 'plex', id: '1', sync: { t: 5, playing: true, rate: 1, at: 1 } });
ok(remote.leadOf(REAR) === FRONT, 'the front plays a video: the rear follows it');
ok(front.saw('followers').pop().count === 1, '…and the front is told');
ok(rear.saw('follow').pop().state.sync.t === 5, '…and the rear gets where the front is');
remote.setState(FRONT, { view: 'player', sk: 'plex', id: '1', sync: { t: 6, playing: true, rate: 1, at: 2 } });
ok(rear.saw('lead').pop().sync.t === 6, '…as the front reports it');
remote.setState(FRONT, { view: 'player', sk: 'plex', id: '1', live: true, relay: true, onAir: true, levels: [540, 360], junk: 1 });
{ const s = rear.saw('lead').pop(); ok(s.relay === true && s.onAir === true && s.levels.length === 2 && !('junk' in s), 'what the phones need of a relayed title is passed on (relayed, on the air, its qualities); nothing else is'); }
ok(!remote.leadOf(FRONT), 'the front never follows the rear');
remote.setState(FRONT, { view: 'browse' });
ok(remote.leadOf(REAR) === FRONT, 'a moment between two titles isn’t a stop');
now += 2000; remote._relink('owner');
ok(!remote.leadOf(REAR), 'the front stops: the rear is on its own again');
ok(rear.saw('follow').pop().why === 'stopped', '…and is told it stopped');
remote.setState(REAR, { view: 'player', sk: 'plex', id: '2' });
remote.setState(FRONT, { view: 'player', sk: 'plex', id: '1' });
ok(!remote.leadOf(REAR), 'a rear playing its own isn’t taken over');
remote.setState(REAR, { view: 'browse' });
remote.setState(FRONT, { view: 'browse' }); remote.setState(FRONT, { view: 'player', sk: 'plex', id: '1' });
ok(remote.leadOf(REAR) === FRONT, 'the rear stops its own: it follows the front’s next video');
remote.stopFollowers(FRONT);
ok(!remote.leadOf(REAR) && front.saw('followers').pop().count === 0, 'Stop on the front puts the rear on its own');
remote.setState(FRONT, { view: 'player', sk: 'plex', id: '3' });
ok(!remote.leadOf(REAR), '…for as long as that video plays');
remote.setState(FRONT, { view: 'browse' }); remote.setState(FRONT, { view: 'player', sk: 'plex', id: '4' });
ok(remote.leadOf(REAR) === FRONT, '…and follows again on the next one');
remote.setOnItsOwn(REAR, true);
ok(!remote.leadOf(REAR), '“On its own” on the rear');
ok(rear.saw('front').pop().title !== '', '…which is then offered “Watch front”');
remote.setOnItsOwn(REAR, false);
ok(remote.leadOf(REAR) === FRONT, '…and following again');
const other = open(OTHER, { ip: '10.9.9.9', screen: 'o' });
remote.setState(OTHER, { view: 'player', sk: 'plex', id: '5' });
remote.setState(FRONT, { view: 'browse' });
now += 2000; remote._relink('owner');
ok(!remote.leadOf(REAR), 'the only video playing is on a main screen it isn’t allowed to follow: not followed');
remote.setState(FRONT, { view: 'player', sk: 'plex', id: '6' });
ok(remote.leadOf(REAR) === FRONT, 'two playing: the one it is allowed to follow is followed');
const V6F = 'car-v6-front01', V6R = 'car-v6-rear001';
remote.claimCar(V6F, OWNER); remote.claimCar(V6R, OWNER);
const v6f = open(V6F, { ip: '2600:1700:aa:bb::10', screen: 'v6f' }), v6r = open(V6R, { ip: '2600:1700:aa:bc::20', screen: 'v6r', rear: true });
remote.setState(V6R, { view: 'browse' }); remote.setState(V6F, { view: 'player', sk: 'plex', id: '7' });
const v6near = () => remote.mainsFor(V6R).find(m => m.id === V6F).near;
ok(!remote.leadOf(V6R) && v6near() === false, 'IPv6: another /64 is another network');
v6r.q.emit('close');
const v6r2 = open(V6R, { ip: '2600:1700:00aa:bb:0:0:0:20', screen: 'v6r', rear: true });
remote.setState(V6R, { view: 'browse' });
ok(v6near() === true && !remote.leadOf(V6R), 'IPv6: two addresses in one /64 are one network (which grants nothing: it asks first)');
v6f.q.emit('close'); v6r2.q.emit('close');
front.q.emit('close');
ok(!remote.leadOf(REAR), 'the front’s screen goes off: the rear is on its own');
const f2 = open(FRONT, { ip: '10.0.0.1', screen: 'f' });
remote.setState(REAR, { view: 'browse' });
remote.setState(FRONT, { view: 'game', kind: 'ps', title: 'A game' });
ok(remote.leadOf(REAR) === FRONT, 'a game on the front is followed too');
remote.setState(FRONT, { view: 'browse' }); remote.setState(FRONT, { view: 'game', kind: 'gfn', title: 'Cloud' });
now += 2000; remote._relink('owner');
ok(!remote.leadOf(REAR), '…except GeForce NOW’s, which never passes through the server');
remote.setState(REAR, { view: 'player', sk: 'plex', id: '9' });
remote.setState(FRONT, { view: 'player', sk: 'plex', id: '10', title: 'Front film' });
ok(!remote.leadOf(REAR) && rear.saw('front').pop().title === 'Front film', 'the rear playing its own is offered “Watch front”');
remote.setOnItsOwn(REAR, false);
ok(remote.leadOf(REAR) === FRONT && rear.saw('front').pop().title === '', '…which follows even over its own');
const typing = () => { try { remote.command(FRONT, { type: 'kbtext', text: 'hi' }); return true; } catch { return false; } };
remote.setState(FRONT, { view: 'game', kind: 'ps', title: 'A game' });
ok(!typing(), 'a phone’s typing doesn’t go to a PlayStation game');
remote.setState(FRONT, { view: 'game', kind: 'pc', title: 'A PC game' });
ok(typing(), '…it does to a PC’s');
// What the rear may do at the front: the front's person's level, checked on every command.
const tryRear = (body) => { try { remote.fromRear(REAR, body); return true; } catch (e) { return e.code; } };
remote.setState(FRONT, { view: 'player', sk: 'plex', id: '11', title: 'F' });
ok(remote.rearLevel(OWNER) === 'watch', 'the rear may only watch, to begin with');
ok(tryRear({ type: 'toggle' }) === 'REAR_LOCKED', '…so it can’t pause the front');
remote.setFollowerLevel(FRONT, REAR, 'control');
ok(rear.saw('level').pop().level === 'control', 'the front unlocks it: the rear hears at once');
ok(tryRear({ type: 'toggle' }) === true && tryRear({ type: 'stop' }) === true, '…and may pause and stop the front');
ok(tryRear({ type: 'play', sk: 'plex', id: '12' }) === 'REAR_LOCKED', '…but not pick what plays');
ok(tryRear({ type: 'nav', hash: '#/' }) === 'REAR_LOCKED' && tryRear({ type: 'kbtext', text: 'x' }) === 'REAR_LOCKED', '…and nothing outside its list');
remote.setFollowerLevel(FRONT, REAR, 'choose');
remote.setOnItsOwn(REAR, true);
ok(!remote.leadOf(REAR), '(on its own, from the front’s film)');
ok(tryRear({ type: 'play', sk: 'plex', id: '12' }) === true, 'at “choose” it picks what plays');
remote.setState(FRONT, { view: 'player', sk: 'plex', id: '12', title: 'Picked' });
ok(remote.leadOf(REAR) === FRONT, '…and follows it as the front starts it');
ok(tryRear({ type: 'game', kind: 'ps', id: 'ps5', name: 'A game' }) === true, '…a game too');
ok(tryRear({ type: 'mlist', list: [{ sk: 'plex', id: '1', title: 'Song' }], i: 0 }) === true, '…and songs');
ok(tryRear({ type: 'queue', sk: 'plex', id: '13', title: 'Next one' }) === true && remote.queueOf(FRONT).some(x => x.id === '13'), '…and adds to the front’s Up Next');
ok(tryRear({ type: 'mlist', list: [], i: 0 }) !== true && tryRear({ type: 'game', kind: 'nintendo', id: 'x' }) !== true, 'what it sends is still checked');
ok(f2.saw('cmd').some(c => c.type === 'game' && c.id === 'ps5'), 'the front gets what the rear picked');
remote.setFollowerLevel(FRONT, REAR, 'watch');
remote.setState(REAR, { view: 'browse' });
f2.q.emit('close');
const twin = open(REAR, { ip: '10.0.0.1', screen: 'r2', rear: true });
ok(twin.saw('busy').length === 1, 'a second screen of the same browser is told to take an id of its own');
rear.q.emit('close'); other.q.emit('close');

// Keep phones 'until idle': a phone that does nothing for half an hour is let go and stays gone; one that does something isn't.
const CAB = 'car-test-0003', cabScreen = req();
remote.screenStream(cabScreen, res(), CAB);
const pair = () => { const r = res(); remote.join(req(), r, remote.createCode(CAB).code); return () => req(r.cookieSet); };
const rider = pair(); now += 1000; const kid = pair(); // (a moment apart: a phone is told from another by when it paired)
remote.phoneOf(rider()); remote.phoneOf(kid());
now += 31 * 60e3;
ok(remote.remoteCar(rider()) === CAB, 'kept for the day, a phone idle half an hour is still paired');
const ME = { role: 'owner', uid: 'owner', profile: null }; remote.claimCar(CAB, ME);
remote.touchPhone(rider()); remote.touchPhone(kid());
remote.setPhoneKeep(ME, 'idle');
ok(remote.phoneKeep(ME) === 'idle' && remote.remoteCar(rider()) === CAB, 'the choice is kept, and a phone that just did something is still paired');
now += 20 * 60e3; remote.touchPhone(kid());
now += 11 * 60e3;
ok(remote.remoteCar(rider()) !== CAB && remote.remoteCar(kid()) === CAB, 'until idle: the phone that did nothing for 30 minutes is let go, the one that did something stays');
remote.setPhoneKeep(ME, 'day');
ok(remote.remoteCar(rider()) !== CAB, '…and a phone let go stays gone');
let bad = false; try { remote.setPhoneKeep(ME, 'forever'); } catch { bad = true; }
ok(bad, 'an unknown choice is refused');
cabScreen.emit('close');

// ---- A phone's level (2026-12-10): kept across a restart; an entry from before levels is at Control ---------------------------
{
  const LV = 'car-test-lvl001', s = req();
  remote.claimCar(LV, OWNER);
  remote.screenStream(s, res(), LV);
  const pairAt = (level) => { const r = res(); remote.join(req(), r, remote.createCode(LV, level).code); return () => req(r.cookieSet); };
  const q1 = pairAt(), up = pairAt(), old = pairAt('control');
  const pidOf = (p) => remote.phoneOf(p()).pid;
  ok(remote.phoneOf(q1()).level === 'queue' && remote.phoneOf(old()).level === 'control', 'a phone joins at its code’s level: Queue unless Control');
  remote.setPhoneLevel(LV, 'owner', pidOf(up), 'control');
  let threw = null; try { remote.phoneMay(q1(), 'cmd', { type: 'toggle' }); } catch (e) { threw = e; }
  ok(threw && threw.status === 403 && threw.code === 'PHONE_LOCKED', 'a command from a phone at Queue is refused (403)');
  // (An entry from before levels: the one paired at Control, its level taken off as it would be in an older config.)
  const oldPid = pidOf(old);
  remote.flush();
  const cars = JSON.parse(JSON.stringify(config.get().remoteCars));
  for (const [pid, p] of cars[LV].phones) if (pid === oldPid) delete p.level;
  config.update({ remoteCars: cars });
  config.load(); // (read again from the file, as at a start)
  const again = await import('../lib/remote.js?restart'); // (a second copy of the module, with nothing in memory: a restart)
  ok(again.phoneOf(q1()).level === 'queue' && again.phoneOf(up()).level === 'control', 'after a restart each phone is at the level it had (Queue; Control, as set)');
  let oldThrew = null; try { again.phoneMay(old(), 'cmd', { type: 'toggle' }); again.phoneMay(old(), 'queue', { op: 'clear' }); } catch (e) { oldThrew = e; }
  ok(again.phoneOf(old()).level === 'control' && !oldThrew && again.remoteAllowed('POST', '/api/remote/cmd', again.phoneLevel(old())), '…and one whose entry has no level (paired before levels) acts at Control');
  s.emit('close');
}

// ---- A phone at Queue adding with nothing playing starts Up Next, once (2026-12-10): remote.startIfIdle ---------------------
{
  const UP = 'car-test-upnx001', s = req(), r0 = res();
  remote.claimCar(UP, OWNER);
  remote.screenStream(s, r0, UP);
  const ups = () => r0.events.filter(e => e.startsWith('event: upnext\n')).length;
  remote.queueOp(UP, null, { op: 'add', sk: 'plex', id: '1', title: 'One' });
  const on = ['playing', 'paused', 'loading', 'error'].map(state => { remote.setState(UP, { view: 'player', sk: 'plex', id: '9', title: 'Film', state }); return remote.startIfIdle(UP); });
  remote.setState(UP, { view: 'music', sk: 'plex', id: 't', title: 'Song', state: 'paused' }); on.push(remote.startIfIdle(UP));
  remote.setState(UP, { view: 'game', kind: 'pc', title: 'Desk' }); on.push(remote.startIfIdle(UP));
  ok(!on.some(Boolean) && ups() === 0, 'a title playing, paused, loading or failed, music paused, a game: nothing starts');
  remote.setState(UP, { view: 'browse' });
  ok(remote.startIfIdle(UP) && !remote.startIfIdle(UP) && !remote.startIfIdle(UP) && ups() === 1, 'at Home: started once; the adds straight after only queue');
  now += 11e3;
  ok(remote.startIfIdle(UP) && ups() === 2, '…ten seconds with nothing started (the screen checked and didn’t): the next add may start it');
  remote.setState(UP, { view: 'player', sk: 'plex', id: '1', title: 'One', state: 'playing' });
  remote.setState(UP, { view: 'player', sk: 'plex', id: '1', title: 'One', state: 'ended' });
  ok(remote.startIfIdle(UP) && ups() === 3, 'a title that ended (its end card), after something played: starts at once');
  remote.queueOp(UP, null, { op: 'clear' });
  remote.setState(UP, { view: 'browse' });
  ok(!remote.startIfIdle(UP), 'an empty Up Next: nothing to start');
  // A following screen following its main screen shows that one's picture: nothing starts on it.
  const LD = 'car-test-upld001', FL = 'car-test-upfl001', ls = req(), fs2 = req();
  remote.claimCar(LD, OWNER); remote.claimCar(FL, OWNER);
  remote.screenStream(ls, res(), LD, { ip: '10.0.0.9' });
  remote.screenStream(fs2, res(), FL, { ip: '10.0.0.9', rear: true });
  remote.setState(FL, { view: 'browse' });
  remote.setState(LD, { view: 'player', sk: 'plex', id: '5', title: 'Lead', state: 'playing' });
  remote.askToFollow(FL, LD, '10.0.0.9'); remote.answerAsk(LD, FL, true);
  remote.queueOp(FL, null, { op: 'add', sk: 'plex', id: '2', title: 'Two' });
  ok(remote.leadOf(FL) === LD && !remote.startIfIdle(FL), 'a following screen following its main screen: nothing starts on it');
  ls.emit('close'); fs2.emit('close');
  remote.queueOp(UP, null, { op: 'add', sk: 'plex', id: '3', title: 'Three' });
  s.emit('close');
  now += 11e3;
  ok(!remote.startIfIdle(UP), 'the screen off: nothing starts');
}

Date.now = realNow;
fs.rmSync(process.env.CONFIG_DIR, { recursive: true, force: true });
console.log(failed ? `remote: ${failed} failed` : 'remote: all good');
process.exit(failed ? 1 : 0);
