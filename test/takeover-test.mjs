// One player a service (lib/players.js): a screen starting one of the person's one-player services while another of
// their screens plays that service is asked first, in every direction (two different ones play at once: a Chrome a
// service, lib/browser.js), and so is one that needs a Chrome when all the person's are playing; a following screen below Choose can't take from a main screen;
// two confirms at once can't both win; something starting by itself never takes; the screen that loses it hears why;
// stale holders clear; friends never conflict with the owner; and the services' own players (lib/browser.js) are what
// says which pairs conflict. Starting a sign-in on a service's own page is asked the same way and holds while it lasts; a
// following screen's "Play for everyone" is claimed for its main screen; background reads never ask or take. The clock
// is moved forward; nothing waits.
//   node test/takeover-test.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';

process.env.CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tesflix-takeover-'));
const config = await import('../lib/config.js');
config.load();
const remote = await import('../lib/remote.js');
const players = await import('../lib/players.js');

let failed = 0;
const ok = (cond, what) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}`); if (!cond) failed++; };
let now = Date.now();
Date.now = () => now;

const req = () => Object.assign(new EventEmitter(), { headers: {}, socket: {} });
function res() {
  const r = { events: [] };
  r.status = () => r; r.set = () => r; r.flushHeaders = () => {}; r.write = (t) => { r.events.push(t); return true; }; r.json = () => r; r.end = () => {};
  return r;
}
const open = (id, info) => { const q = req(), r = res(); remote.screenStream(q, r, id, info); return { q, r, off: () => q.emit('close'), saw: (ev) => r.events.filter(e => e.startsWith(`event: ${ev}\n`)).map(e => JSON.parse(e.split('\ndata: ')[1])) }; };
const err = (fn) => { try { fn(); return null; } catch (e) { return e; } };
const play = (id, sk, title, state = 'playing', view = 'player') => remote.setState(id, { view, sk, id: 'x1', title, state });
const browse = (id) => remote.setState(id, { view: 'browse' });

const OWNER = { role: 'owner', uid: 'owner' }, FRIEND = { role: 'friend', uid: 'jamie' };
const TESLA = 'take-tesla-0001', LAPTOP = 'take-laptop-001', IPAD = 'take-ipad-00001', REAR = 'take-rear-00001', DESK = 'take-desk-00001', THEIRS = 'take-friend-001';
for (const id of [TESLA, LAPTOP, IPAD, REAR, DESK]) remote.claimCar(id, OWNER);
remote.claimCar(THEIRS, FRIEND);
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0 Safari/537.36 Tesla/2025.20';
const tesla = open(TESLA, { ip: '10.1.1.1', screen: 't', ua: UA });
const laptop = open(LAPTOP, { ip: '198.51.100.4', screen: 'l', ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140' });
const ipad = open(IPAD, { ip: '10.1.1.1', screen: 'i', rear: true, ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15', touch: true });
const rear = open(REAR, { ip: '10.1.1.1', screen: 'r', rear: true, ua: UA });
const theirs = open(THEIRS, { ip: '10.1.1.1', screen: 'x', ua: UA });
open(DESK, { ip: '198.51.100.4', screen: 'd', ua: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/140' }); // (a fifth screen of the owner's: for their ceiling of four, below)
for (const id of [TESLA, LAPTOP, IPAD, REAR, DESK, THEIRS]) browse(id);
const reset = () => { players._reset(); for (const id of [TESLA, LAPTOP, IPAD, REAR, DESK, THEIRS]) browse(id); now += 61e3; };
// The iPad and the rear screen are allowed to follow the Tesla; their levels are set as each case needs.
remote.askToFollow(IPAD, TESLA, '10.1.1.1'); remote.answerAsk(TESLA, IPAD, true);
remote.askToFollow(REAR, TESLA, '10.1.1.1'); remote.answerAsk(TESLA, REAR, true);
browse(IPAD); browse(REAR); remote.setOnItsOwn(IPAD, true); remote.setOnItsOwn(REAR, true);

// ---- Which pairs conflict ----------------------------------------------------------------------------------------------
const ONE = ['netflix', 'prime', 'appletv', 'ytv', 'disney', 'hbomax', 'paramount', 'hulu', 'crunchyroll', 'xcom', 'spotify'];
ok(ONE.every(a => ONE.every(b => players.conflicts(a, b) === (a === b))), 'only the same service twice conflicts (a Chrome, a screen and a sound card for each person and service)');
ok(!['plex', 'jellyfin', 'youtube', 'twitch', 'ytmusic', 'stremio', 'test'].some(a => players.conflicts(a, 'netflix') || players.isOne(a)), 'no other source does (each plays on its own), and the test stream isn’t one unless it stands in');

// ---- Main screen to following screen, and back ---------------------------------------------------------------------------
ok(players.claim(OWNER, IPAD, 'netflix', { title: 'Sintel' }).ok, 'free: the iPad starts Netflix');
play(IPAD, 'netflix', 'Sintel');
let e = err(() => players.claim(OWNER, TESLA, 'netflix'));
ok(e && e.status === 409 && e.code === 'IN_USE' && e.inUse.svc === 'Netflix' && e.inUse.screen === 'iPad' && e.inUse.title === 'Sintel' && e.inUse.here === 'Tesla', `main from following: the Tesla is asked (“${e && e.message}”, ${e && e.inUse.title})`);
ok(!tesla.saw('moved').length && !ipad.saw('moved').length, '…nothing is taken, nobody is told yet');
ok(players.claim(OWNER, TESLA, 'netflix', { over: e.inUse.n }).took, '…“Play here”: the Tesla takes it');
ok(ipad.saw('moved').pop().to === 'Tesla' && ipad.saw('moved').pop().svc === 'Netflix', '…the iPad hears “Netflix moved to Tesla”');
ok(!players.mayAct(OWNER, IPAD, 'netflix') && players.mayAct(OWNER, TESLA, 'netflix'), '…its closing player’s leave/pause is let go unanswered; the Tesla’s is not');
ok(players.mayAct(OWNER, IPAD, 'prime'), '…another service’s (not playing) it may still act on');
play(TESLA, 'netflix', 'Tears of Steel');
remote.setFollowerLevel(TESLA, IPAD, 'choose');
browse(IPAD);
e = err(() => players.claim(OWNER, IPAD, 'netflix'));
ok(e && e.code === 'IN_USE' && !e.inUse.locked && e.inUse.screen === 'Tesla', 'following at Choose from main: asked');
ok(players.claim(OWNER, IPAD, 'netflix', { over: e.inUse.n }).took && tesla.saw('moved').pop().to === 'iPad', '…and may take it; the Tesla hears “Netflix moved to iPad”');

// ---- Levels -----------------------------------------------------------------------------------------------------------------
reset();
play(TESLA, 'netflix', 'Tears of Steel');
for (const lv of ['watch', 'control']) {
  remote.setFollowerLevel(TESLA, IPAD, lv); browse(IPAD); remote.setOnItsOwn(IPAD, true);
  const x = err(() => players.claim(OWNER, IPAD, 'netflix'));
  const y = x && err(() => players.claim(OWNER, IPAD, 'netflix', { over: x.inUse.n }));
  ok(x && x.inUse.locked && y && y.inUse.locked && players.holding('owner').car === TESLA, `following at ${lv}: told it can’t (locked), and its confirm is refused too`);
}
remote.setFollowerLevel(TESLA, IPAD, 'watch');
ok(players.claim(OWNER, IPAD, 'prime').ok && players.holding('owner', 'netflix').car === TESLA, '…another service plays beside it (Prime Video on the iPad while the Tesla plays Netflix)');
ok(players.claim(OWNER, IPAD, 'plex').ok, '…and plays anything else on its own');
remote.removeFollower(TESLA, IPAD);
ok(err(() => players.claim(OWNER, IPAD, 'netflix')).inUse.locked, 'a following screen not allowed on that main screen at all: the same');
remote.askToFollow(IPAD, TESLA, '10.1.1.1'); remote.answerAsk(TESLA, IPAD, true); browse(IPAD); remote.setOnItsOwn(IPAD, true);

// ---- Two main screens; two following screens --------------------------------------------------------------------------------
reset();
play(LAPTOP, 'disney', 'Moana');
ok(players.claim(OWNER, TESLA, 'spotify').ok, 'two main screens (the vehicle, a laptop at home): Spotify on one while Disney+ plays on the other, nobody asked');
play(TESLA, 'spotify', 'A song', 'playing', 'music');
e = err(() => players.claim(OWNER, TESLA, 'disney'));
ok(e && e.inUse.svc === 'Disney+' && e.inUse.screen === 'Windows' && !e.inUse.locked, '…Disney+ on the vehicle too: asked about the laptop’s');
ok(players.claim(OWNER, TESLA, 'disney', { over: e.inUse.n }).took && laptop.saw('moved').pop().svc === 'Disney+', '…either may take it, after the question');
play(TESLA, 'disney', 'Moana');
e = err(() => players.claim(OWNER, LAPTOP, 'disney'));
ok(e && e.inUse.svc === 'Disney+' && e.inUse.screen === 'Tesla', '…and back');
reset();
play(IPAD, 'prime', 'The Boys');
e = err(() => players.claim(OWNER, REAR, 'prime'));
ok(e && !e.inUse.locked && e.inUse.screen === 'iPad', 'between two following screens: asked, never locked');

// ---- Two confirms at once ------------------------------------------------------------------------------------------------
reset();
play(TESLA, 'netflix', 'Tears of Steel');
remote.setFollowerLevel(TESLA, IPAD, 'choose'); browse(IPAD);
const lostBefore = tesla.saw('moved').length, laptopBefore = laptop.saw('moved').length;
const a1 = err(() => players.claim(OWNER, LAPTOP, 'netflix')), a2 = err(() => players.claim(OWNER, IPAD, 'netflix'));
ok(a1.inUse.n === a2.inUse.n, 'the laptop and the iPad are both asked about the Tesla’s Netflix');
const first = players.claim(OWNER, LAPTOP, 'netflix', { over: a1.inUse.n });
const second = err(() => players.claim(OWNER, IPAD, 'netflix', { over: a2.inUse.n }));
ok(first.took && second && second.code === 'IN_USE' && second.inUse.screen === 'Windows', 'both confirm: the first takes it; the second is asked again, now about the laptop');
ok(tesla.saw('moved').length === lostBefore + 1 && laptop.saw('moved').length === laptopBefore, '…the Tesla lost it once; nothing was taken from the laptop');

// ---- Something starting by itself ------------------------------------------------------------------------------------------
reset();
play(TESLA, 'netflix', 'Tears of Steel');
e = err(() => players.claim(OWNER, LAPTOP, 'netflix', { auto: true }));
const e2 = err(() => players.claim(OWNER, LAPTOP, 'netflix', { auto: true, over: e.inUse.n }));
ok(e.inUse.auto && e2 && e2.inUse.auto && players.holding('owner').car === TESLA, 'Up Next going on by itself never takes, even naming the holder');
ok(players.claim(OWNER, LAPTOP, 'youtube', { auto: true }).ok, '…and plays anything else');

// ---- A phone acting for a screen -----------------------------------------------------------------------------------------
reset();
play(IPAD, 'netflix', 'Sintel');
e = err(() => players.claim(remote.carWhoOf(TESLA), TESLA, 'netflix'));
ok(e && e.inUse.screen === 'iPad' && e.inUse.here === 'Tesla', 'a phone of the Tesla’s playing Netflix: asked about the iPad’s Netflix, for the Tesla');
players.claim(remote.carWhoOf(TESLA), TESLA, 'netflix', { over: e.inUse.n });
ok(players.claim(OWNER, TESLA, 'netflix').ok && players.holding('owner').car === TESLA, '…confirmed on the phone: the Tesla’s own start then just goes ahead');

// ---- Same screen, and what isn't "playing" -----------------------------------------------------------------------------------
reset();
play(TESLA, 'netflix', 'Tears of Steel');
ok(players.claim(OWNER, TESLA, 'prime').ok, 'the same screen changing service: never asked');
play(TESLA, 'prime', 'The Boys');
ok(players.claim(OWNER, LAPTOP, 'plex').ok, 'Plex elsewhere: no conflict');
play(TESLA, 'prime', 'The Boys', 'paused');
ok(err(() => players.claim(OWNER, LAPTOP, 'prime')), 'paused (held): still the Tesla’s');
now += 30 * 60e3;
ok(err(() => players.claim(OWNER, LAPTOP, 'prime')), '…half an hour paused: still the Tesla’s (its Chrome is kept an hour, lib/browser.js IDLE)');
now += 31 * 60e3;
ok(players.claim(OWNER, LAPTOP, 'prime').ok, '…paused past the service’s own idle time (an hour): free');
reset();
play(TESLA, 'netflix', 'Tears of Steel', 'ended');
ok(players.claim(OWNER, LAPTOP, 'netflix').ok, 'a title that ended: free');
reset();
players.claim(OWNER, TESLA, 'netflix');
ok(err(() => players.claim(OWNER, LAPTOP, 'netflix')), 'claimed, its player not reporting yet: held');
now += 91e3;
ok(players.claim(OWNER, LAPTOP, 'netflix').ok, '…for 90 s at most');
reset();
players.claim(OWNER, TESLA, 'netflix'); players.failed(OWNER, TESLA, 'netflix');
ok(players.claim(OWNER, LAPTOP, 'netflix').ok, 'a start that failed lets go at once');

// ---- Signing in on a service's own page (its tab to the front of that service's Chrome) -------------------------------------
reset();
play(IPAD, 'netflix', 'Sintel');
ok(players.claim(OWNER, TESLA, 'appletv', { signin: true }).ok, 'Apple TV’s sign-in on the Tesla while the iPad plays Netflix: nobody asked (each its own Chrome)');
reset();
play(IPAD, 'appletv', 'Severance');
e = err(() => players.claim(OWNER, TESLA, 'appletv', { signin: true }));
const nb = ipad.saw('moved').length;
ok(e && e.code === 'IN_USE' && e.inUse.svc === 'Apple TV' && e.inUse.screen === 'iPad' && e.inUse.title === 'Severance' && !e.inUse.signin && e.message === 'Apple TV is playing on iPad', `Apple TV’s sign-in on the Tesla while the iPad plays Apple TV: asked first (“${e && e.message}”, ${e && e.inUse.title})`);
ok(players.holding('owner').car === IPAD && ipad.saw('moved').length === nb, '…Not now: nothing taken, nobody told');
ok(players.claim(OWNER, TESLA, 'appletv', { signin: true, over: e.inUse.n }).took, '…Sign in now: taken');
let mv = ipad.saw('moved').pop();
ok(mv && mv.svc === 'Apple TV' && mv.to === 'Tesla' && mv.signin === 'Apple TV' && mv.title === 'Severance' && !mv.wasSignin, '…the iPad hears it: “Apple TV stopped · Tesla is signing in to Apple TV”, with its title');
browse(IPAD); // (its player closes on hearing it)
const bye = players.viewing(OWNER, TESLA, 'appletv');
now += 10 * 60e3;
e = err(() => players.claim(OWNER, LAPTOP, 'appletv', { auto: true }));
ok(e && e.inUse.auto && e.inUse.signin && e.inUse.screen === 'Tesla' && e.inUse.svc === 'Apple TV' && e.message === 'Tesla is signing in to Apple TV', `while its live page is open (ten minutes on), Up Next elsewhere never takes it (“${e && e.message}”)`);
ok(players.claim(OWNER, LAPTOP, 'netflix', { auto: true }).ok, '…another service’s Up Next goes on');
e = err(() => players.claim(OWNER, LAPTOP, 'appletv'));
ok(e && e.inUse.signin && !e.inUse.auto, '…a screen starting one is asked about the sign-in');
ok(!players.elsewhere(OWNER, TESLA, 'appletv') && players.elsewhere(OWNER, IPAD, 'appletv').signin && !players.elsewhere(OWNER, IPAD, 'disney'), '…its own live page is let in; another screen’s Apple TV page is not, its Disney+ page is');
bye();
now += 5e3;
ok(err(() => players.claim(OWNER, IPAD, 'appletv')), '…its page closed: held a few seconds (a page drawn again gets back in)');
now += 6e3;
ok(players.claim(OWNER, IPAD, 'appletv').ok, '…then free');
reset();
play(IPAD, 'hbomax', 'Dune');
e = err(() => players.claim(OWNER, TESLA, 'hbomax', { signin: true }));
players.claim(OWNER, TESLA, 'hbomax', { signin: true, over: e.inUse.n });
for (let i = 0; i < 5; i++) { now += 60e3; players.claim(OWNER, TESLA, 'hbomax', { signin: true }); }
ok(err(() => players.claim(OWNER, IPAD, 'hbomax')).inUse.signin, 'a phone signing in by the Tesla’s code: held as long as it keeps asking (five minutes here)');
now += 3 * 60e3 + 1000;
ok(players.claim(OWNER, IPAD, 'hbomax').ok, '…three minutes without a word from it: free');
reset();
players.claim(OWNER, TESLA, 'netflix', { signin: true }); players.done(OWNER, TESLA, 'netflix');
ok(players.claim(OWNER, IPAD, 'netflix').ok, 'signed in (done): it holds nothing more');
reset();
players.claim(OWNER, TESLA, 'netflix', { signin: true });
ok(players.claim(OWNER, TESLA, 'netflix', { title: 'Sintel' }).ok && !players.holding('owner').signin, 'signed in, the same screen plays it: never asked, and it holds as playing from then');
reset();
players.claim(OWNER, TESLA, 'appletv', { signin: true });
const bye2 = players.viewing(OWNER, TESLA, 'appletv');
e = err(() => players.claim(OWNER, LAPTOP, 'appletv'));
players.claim(OWNER, LAPTOP, 'appletv', { over: e.inUse.n });
mv = tesla.saw('moved').pop();
ok(mv && mv.wasSignin && mv.svc === 'Apple TV' && mv.now === 'Apple TV' && mv.to === 'Windows' && !mv.signin, 'a screen taking it from a sign-in, after its question: the Tesla hears “Apple TV sign-in stopped”, Apple TV playing on Windows');
bye2();
reset();
play(TESLA, 'netflix', 'Tears of Steel');
for (const lv of ['watch', 'control']) {
  remote.setFollowerLevel(TESLA, IPAD, lv); browse(IPAD); remote.setOnItsOwn(IPAD, true);
  const x = err(() => players.claim(OWNER, IPAD, 'netflix', { signin: true }));
  const y = x && err(() => players.claim(OWNER, IPAD, 'netflix', { signin: true, over: x.inUse.n }));
  ok(x && x.inUse.locked && y && y.inUse.locked && players.holding('owner').car === TESLA, `a sign-in on a following screen at ${lv}: told it can’t, as for playing, and its confirm is refused too`);
}
remote.setFollowerLevel(TESLA, IPAD, 'choose'); browse(IPAD); remote.setOnItsOwn(IPAD, true);
e = err(() => players.claim(OWNER, IPAD, 'netflix', { signin: true }));
ok(e && !e.inUse.locked && players.claim(OWNER, IPAD, 'netflix', { signin: true, over: e.inUse.n }).took, '…at Choose: asked, and may');

// ---- "Play for everyone" from a following screen at Choose ---------------------------------------------------------------------
// The main screen plays it, so it is claimed for the main screen; the following screen that chose it is the one asked.
reset();
remote.setFollowerLevel(TESLA, IPAD, 'choose'); browse(IPAD); remote.setOnItsOwn(IPAD, true);
play(LAPTOP, 'netflix', 'Moana');
e = err(() => players.claim(OWNER, TESLA, 'netflix', { by: IPAD, title: 'Sintel' }));
ok(e && e.inUse.screen === 'Windows' && e.inUse.here === 'Tesla' && !e.inUse.locked, 'the iPad playing Netflix for everyone while the laptop plays Netflix: asked (on the iPad), for the Tesla');
ok(players.claim(OWNER, TESLA, 'netflix', { by: IPAD, over: e.inUse.n }).took && players.holding('owner').car === TESLA && laptop.saw('moved').pop().to === 'Tesla', '…Play for everyone: the Tesla’s now, and the laptop hears “Netflix moved to Tesla”');
ok(players.claim(OWNER, TESLA, 'netflix', { title: 'Sintel' }).ok && players.holding('owner').car === TESLA, '…the Tesla, sent the title, opens it with no question: the claim is its own');
reset();
remote.setFollowerLevel(TESLA, IPAD, 'choose'); browse(IPAD); remote.setOnItsOwn(IPAD, true);
play(IPAD, 'netflix', 'The Boys');
const ib = ipad.saw('moved').length;
ok(players.claim(OWNER, TESLA, 'netflix', { by: IPAD }).took && ipad.saw('moved').length === ib + 1 && ipad.saw('moved').pop().to === 'Tesla', 'what the iPad plays itself is its own to give: taken for the Tesla with no question (its player closes, “Netflix moved to Tesla”)');
reset();
play(TESLA, 'prime', 'The Boys');
const tb = tesla.saw('moved').length;
ok(players.claim(OWNER, TESLA, 'netflix', { by: IPAD }).ok && tesla.saw('moved').length === tb, 'the Tesla playing another of them itself: nobody is asked (a title played for everyone replaces the main screen’s, as for any source)');

// ---- What never asks or takes: background reads (lib/browser.js mayTake) -------------------------------------------------------
const browser = await import('../lib/browser.js');
browser.onUsing('tc-test-svc', (uid) => uid === 'busy');
const fb = (front, uid) => ({ front, uid });
ok(browser.mayTake(fb('', 'x'), 'netflix') && browser.mayTake(fb('netflix', 'x'), 'netflix') && !browser.mayTake(fb('tc-test-svc', 'busy'), 'netflix') && browser.mayTake(fb('tc-test-svc', 'idle'), 'netflix') && !browser.mayTake(fb('tc-unsaid', 'x'), 'netflix'),
  'a read brings its tab up only over nothing, itself, or a service that says it is idle (never one being seen or heard, never one that hasn’t said: Spotify)');
const src = (f) => fs.readFileSync(new URL(`../lib/${f}`, import.meta.url), 'utf8');
const startOf = (s) => { const i = s.indexOf('function start(it) {'); return i < 0 ? '' : s.slice(i, s.indexOf('it.up.catch(', i)); };
ok(['netflix.js', 'appletv.js', 'webvideo.js'].every(f => { const b = startOf(src(f)); return b.length > 200 && /browser\.use\(b, /.test(b) && (b.match(/browser\.use\(b, /g) || []).length === (b.match(/if \(browser\.mayTake\(b, [^)]*\)\) await browser\.use\(b, /g) || []).length; }),
  'a service’s tab started for a catalogue read (Netflix, Apple TV, Disney+ and the rest) comes to the front only by mayTake: it took the screen from a film before (2026-12-10)');
const libs = fs.readdirSync(new URL('../lib/', import.meta.url)).filter(f => f.endsWith('.js') && f !== 'players.js');
ok(!/browser\.use\(|browser\.start\(|players\./.test(src('signins.js')) && libs.every(f => !/\bplayers\.(claim|viewing)\(/.test(src(f))), 'the daily sign-in checks and cookie looks start no Chrome and bring nothing up; no read of a service’s claims or holds anything (only server.js does, for what a screen starts)');

// ---- How many Chromes: the person's ceiling (browser.PER_PERSON) and the server's (browser.MAX) ---------------------------
// The Chromes running are stood in for (browser._list): the owner's for what their screens hold.
const running = [];
browser._list(() => running);
const runs = (uid, name, usedAt = now) => running.push({ uid, name, usedAt, starting: false });
reset(); running.length = 0;
ok(browser.PER_PERSON === 4, 'four of a person’s services play at once (BROWSERS_PER_PERSON)');
players.claim(OWNER, TESLA, 'netflix'); play(TESLA, 'netflix', 'Tears of Steel'); runs('owner', 'netflix', now - 4000);
players.claim(OWNER, IPAD, 'prime'); play(IPAD, 'prime', 'The Boys'); runs('owner', 'prime', now - 3000);
players.claim(OWNER, REAR, 'disney'); play(REAR, 'disney', 'Moana'); runs('owner', 'disney', now - 2000);
players.claim(OWNER, DESK, 'paramount'); play(DESK, 'paramount', 'Yellowstone'); runs('owner', 'paramount', now - 1000);
ok(players.holdings('owner').length === 4, 'Netflix on the Tesla, Prime Video on the iPad, Disney+ on the rear screen and Paramount+ on a fifth, all at once');
e = err(() => players.claim(OWNER, LAPTOP, 'hulu'));
ok(e && e.code === 'IN_USE' && e.inUse.svc === 'Netflix' && e.inUse.screen === 'Tesla' && e.inUse.full === 4, `a fifth, Hulu on the laptop: asked about the one claimed first (“${e && e.message}”, four at once)`);
const tl = tesla.saw('moved').length;
ok(players.claim(OWNER, LAPTOP, 'hulu', { over: e.inUse.n }).took && tesla.saw('moved').length === tl + 1, '…Play here: taken');
mv = tesla.saw('moved').pop();
ok(mv && mv.svc === 'Netflix' && mv.instead === 'Hulu' && !mv.signin && !mv.wasSignin, '…the Tesla hears “Netflix stopped · … is playing Hulu”');
ok(browser.roomFor('owner', 'hulu').ok && browser.roomFor('owner', 'hulu').evict.name === 'netflix', '…and Netflix’s Chrome, playing nowhere now, is the one let go for Hulu’s');
running.splice(0, 1); runs('owner', 'hulu'); // (Hulu's Chrome started in Netflix's place)
e = err(() => players.claim(OWNER, TESLA, 'appletv', { auto: true }));
ok(e && e.inUse.auto, 'Up Next never takes a place either');
reset(); running.length = 0;
players.claim(OWNER, TESLA, 'netflix'); play(TESLA, 'netflix', 'Tears of Steel'); runs('owner', 'netflix');
players.claim(OWNER, IPAD, 'prime'); play(IPAD, 'prime', 'The Boys'); runs('owner', 'prime');
players.claim(OWNER, LAPTOP, 'disney'); play(LAPTOP, 'disney', 'Moana'); runs('owner', 'disney');
players.claim(OWNER, DESK, 'paramount'); play(DESK, 'paramount', 'Yellowstone'); runs('owner', 'paramount');
ok(players.claim(OWNER, TESLA, 'hulu').ok, 'the same screen changing to a fifth service: never asked (its own Netflix lets go)');
reset(); running.length = 0;
runs('owner', 'netflix', now - 9000); runs('owner', 'prime', now - 5000); runs('owner', 'disney', now - 3000); runs('owner', 'paramount', now - 1000);
ok(players.claim(OWNER, TESLA, 'hulu').ok && browser.roomFor('owner', 'hulu').evict.name === 'netflix', 'four running, none playing: no question, the least recently used is let go');
running.length = 0;
for (let i = 0; i < browser.MAX; i++) runs(`p${i}`, 'netflix');
ok(players.claim(OWNER, TESLA, 'hulu').ok, 'the server full of other people’s idle ones: one is let go');
browser._list(null);
const R = (uid, name, usedAt, starting = false) => ({ uid, name, usedAt, starting });
const heldSet = new Set(['a|netflix', 'a|prime', 'b|spotify']);
const held = (u, n) => heldSet.has(`${u}|${n}`);
const seen = (u, n) => u === 'c' && n === 'hulu';
let r = browser.room([R('a', 'netflix', 1), R('a', 'prime', 2), R('a', 'disney', 3)], 'a', { max: 10, each: 3, held, seen });
ok(r.ok && r.evict.name === 'disney', 'room(): the person at their ceiling, the one not playing is let go');
r = browser.room([R('a', 'netflix', 1), R('a', 'prime', 2), R('a', 'disney', 3, true)], 'a', { max: 10, each: 3, held, seen });
ok(!r.ok && r.full === 'person', '…never one still starting, never one playing: then the person is asked');
r = browser.room([R('b', 'spotify', 1), R('c', 'hulu', 2), R('c', 'disney', 3)], 'a', { max: 3, each: 3, held, seen });
ok(r.ok && r.evict.uid === 'c' && r.evict.name === 'disney', '…the server full: the least recently used idle one anywhere, one being seen or heard last');
r = browser.room([R('b', 'spotify', 1), R('a', 'netflix', 2)], 'x', { max: 2, each: 3, held, seen });
ok(!r.ok && r.full === 'server', '…all held by other people: a plain refusal');
r = browser.room([R('b', 'spotify', 1), R('a', 'netflix', 2)], 'a', { max: 2, each: 3, held, seen });
ok(!r.ok && r.full === 'person', '…some of them the person’s own: they are asked about theirs');
ok(browser.room([R('a', 'netflix', 1)], 'a', { max: 10, each: 3, held, seen }).ok && !browser.room([R('a', 'netflix', 1)], 'a', { max: 10, each: 3, held, seen }).evict, '…room to spare: nothing let go');
// One a warm-up started that the person hasn't opened since (`warm`: when it was warmed) goes first, the earliest warmed first.
const W = (uid, name, usedAt, warm) => ({ uid, name, usedAt, starting: false, warm });
r = browser.room([R('a', 'netflix', 1), W('a', 'disney', 6, 5), W('a', 'hulu', 7, 4)], 'a', { max: 10, each: 3, held, seen });
ok(r.ok && r.evict.name === 'hulu', 'room(): a Chrome warmed and never opened is let go before one the person used, the earliest warmed first');
r = browser.room([R('a', 'disney', 1), W('a', 'prime', 9, 2), R('a', 'paramount', 3)], 'a', { max: 10, each: 3, held, seen });
ok(r.ok && r.evict.name === 'disney', '…never one playing or signing in, warmed or not: then the least recently used, as before');
r = browser.room([R('a', 'disney', 3), R('a', 'hulu', 1), R('a', 'paramount', 2)], 'a', { max: 10, each: 3, held, seen });
ok(r.ok && r.evict.name === 'hulu', '…none warmed: the least recently used, as before');
r = browser.room([R('b', 'spotify', 1), W('c', 'hulu', 9, 8), R('c', 'disney', 2)], 'x', { max: 3, each: 3, held, seen });
ok(r.ok && r.evict.name === 'disney', '…one warmed but being seen or heard still goes after one that isn’t');
r = browser.room([R('b', 'spotify', 1), R('c', 'disney', 2), W('d', 'paramount', 9, 8)], 'x', { max: 3, each: 3, held, seen });
ok(r.ok && r.evict.uid === 'd' && r.evict.name === 'paramount', '…the server full: someone else’s warmed and unopened one before anyone’s idle one');
r = browser.room([R('a', 'disney', 1), W('a', 'hulu', 9, 8), { ...W('a', 'paramount', 9, 2), starting: true }], 'a', { max: 10, each: 3, held, seen });
ok(r.ok && r.evict.name === 'hulu', '…never one still starting, warmed or not');

// ---- Stale: a screen gone without stopping; the main screen leaving one the following screen keeps ---------------------------
reset();
play(LAPTOP, 'netflix', 'Tears of Steel');
laptop.off();
ok(players.claim(OWNER, TESLA, 'netflix').ok, 'a screen that went off without stopping holds nothing');
reset();
play(TESLA, 'netflix', 'Tears of Steel');
remote.setFollowerLevel(TESLA, IPAD, 'watch'); browse(IPAD); remote.setOnItsOwn(IPAD, true);
browse(TESLA); // (its ✕: the iPad is offered “Keep watching here”)
ok(players.claim(OWNER, IPAD, 'netflix').ok, '“Keep watching here” after the main screen stopped: not a conflict, at any level');
play(IPAD, 'netflix', 'Tears of Steel');
e = err(() => players.claim(OWNER, TESLA, 'netflix'));
ok(e && e.inUse.screen === 'iPad', '…the main screen starting another Netflix title right after is asked: it would stop the iPad’s');
reset();
play(TESLA, 'netflix', 'Tears of Steel');
players._reset(); // (a restart: nothing claimed, the screens say)
ok(err(() => players.claim(OWNER, LAPTOP, 'netflix')).inUse.screen === 'Tesla', 'after a restart the screens’ own reports say who has it');

// ---- The screens following the one that lost it -----------------------------------------------------------------------------
reset();
remote.setFollowerLevel(TESLA, REAR, 'watch');
play(TESLA, 'netflix', 'Tears of Steel');
remote.setOnItsOwn(REAR, false, TESLA);
ok(remote.leadOf(REAR) === TESLA, 'the rear screen follows the Tesla’s Netflix');
const lap = open(LAPTOP, { ip: '198.51.100.4', screen: 'l2' }); browse(LAPTOP);
e = err(() => players.claim(OWNER, LAPTOP, 'netflix'));
players.claim(OWNER, LAPTOP, 'netflix', { over: e.inUse.n });
browse(TESLA); now += 2000; remote._relink('owner');
const f = rear.saw('follow').pop();
ok(f && f.lead === null && f.why === 'moved' && f.moved && f.moved.to === 'Windows' && !f.item, `…the Tesla loses it: the rear screen stops with “Netflix moved to Windows”, not “stopped” (no Keep watching here: ${f && f.why})`);
lap.off();
reset();
remote.setFollowerLevel(TESLA, REAR, 'watch');
play(TESLA, 'netflix', 'Tears of Steel');
remote.setOnItsOwn(REAR, false, TESLA);
const lap3 = open(LAPTOP, { ip: '198.51.100.4', screen: 'l3' }); browse(LAPTOP);
e = err(() => players.claim(OWNER, LAPTOP, 'netflix', { signin: true }));
players.claim(OWNER, LAPTOP, 'netflix', { signin: true, over: e.inUse.n });
browse(TESLA); now += 2000; remote._relink('owner');
const f3 = rear.saw('follow').pop();
ok(f3 && f3.why === 'moved' && f3.moved && f3.moved.signin === 'Netflix' && f3.moved.to === 'Windows', '…lost to a sign-in instead: the rear screen says that too (“Netflix stopped · Windows is signing in to Netflix”)');
lap3.off();

// ---- A web service's film left as its player closes (public/web.js leaveOnClose) ------------------------------------------------
// Each screen leaves the film when its own player closes, wherever it is; the screen that lost it to another is answered and
// nothing is left, so Play here elsewhere never ends the new screen's film. Not now leaves both as they were.
reset();
const lap4 = open(LAPTOP, { ip: '198.51.100.4', screen: 'l4' }); browse(LAPTOP);
ok(players.claim(OWNER, TESLA, 'crunchyroll', { title: 'Black Clover' }).ok, 'the Tesla plays a title of Crunchyroll’s');
play(TESLA, 'crunchyroll', 'Black Clover');
e = err(() => players.claim(OWNER, LAPTOP, 'crunchyroll', { title: 'Another' }));
ok(e && e.inUse.svc === 'Crunchyroll' && e.inUse.screen === 'Tesla' && players.mayAct(OWNER, TESLA, 'crunchyroll') && !players.mayAct(OWNER, LAPTOP, 'crunchyroll'),
  'a title picked on the laptop is asked about (“Crunchyroll is playing on Tesla”); Not now: the Tesla’s is still its own to leave, the laptop’s leave does nothing');
ok(players.claim(OWNER, LAPTOP, 'crunchyroll', { over: e.inUse.n }).took && tesla.saw('moved').pop().to === remote.nameOf(LAPTOP)
  && !players.mayAct(OWNER, TESLA, 'crunchyroll') && players.mayAct(OWNER, LAPTOP, 'crunchyroll'),
  '…Play here: the Tesla hears it moved; its closing player’s leave is let go unanswered, the laptop’s own close leaves it');
lap4.off();

// ---- Friends --------------------------------------------------------------------------------------------------------------------
reset();
play(TESLA, 'netflix', 'Tears of Steel');
ok(players.claim(FRIEND, THEIRS, 'netflix').ok && players.holding('owner').car === TESLA, 'a friend’s screen in the same vehicle: their own player, never asked about the owner’s');
play(THEIRS, 'netflix', 'Their film');
ok(players.claim(OWNER, LAPTOP, 'plex').ok && err(() => players.claim(OWNER, IPAD, 'netflix')).inUse.screen === 'Tesla', '…and the owner is never asked about the friend’s');

// ---- The stand-in ----------------------------------------------------------------------------------------------------------------
ok(!players.isOne('test'), 'the test stream is not one of them…');
players.setStandIn(true);
reset();
play(TESLA, 'test', 'Test stream');
ok(players.isOne('test') && err(() => players.claim(OWNER, LAPTOP, 'test')).inUse.svc === 'Test stream' && players.claim(OWNER, LAPTOP, 'netflix').ok, '…until it stands in (TEST_SOURCE): then it is treated exactly as one (asked about itself, never about another)');
players.setStandIn(false);

// ---- A multi-view's tiles (lib/multiview.js): each service a tile plays is held by the view's screen ---------------------
// The view is stood in for: which services the view on a screen has in a tile, as lib/multiview.js says them.
{
  reset();
  const inView = new Map(), lostSeen = [];
  players.setTiles({ has: (car, sk) => !!inView.get(car) && inView.get(car).has(sk), lost: (uid, sk, car, say) => { lostSeen.push({ uid, sk, car, say }); inView.get(car).delete(sk); } });
  ok(players.claim(OWNER, TESLA, 'netflix', { title: 'Sintel' }).ok, 'the Tesla plays Netflix on its own');
  play(TESLA, 'netflix', 'Sintel');
  const n0 = players.holding('owner', 'netflix').n;
  inView.set(TESLA, new Set(['netflix', 'disney']));
  const t1 = players.claim(OWNER, TESLA, 'netflix', { multi: true, title: 'Sintel' }), t2 = players.claim(OWNER, TESLA, 'disney', { multi: true });
  remote.setState(TESLA, { view: 'player', sk: 'multi', id: 'v1', title: 'Sintel', state: 'playing' });
  const hs = players.holdings('owner');
  ok(t1.ok && t1.n === n0 && t2.ok && !tesla.saw('moved').some(m => m.sk === 'netflix' && m.to === 'Tesla') && hs.length === 2 && hs.every(h => h.car === TESLA && h.multi),
    'Multi-view on the Tesla: its Netflix tile takes the film the Tesla played (no question, the same claim), a Disney+ tile beside it; both held by the Tesla while its screen says only “multi”');
  ok(!players.mayAct(OWNER, TESLA, 'netflix') && !players.mayAct(OWNER, DESK, 'netflix') && players.mayAct(OWNER, TESLA, 'plex'), '…nothing acts on a tile’s service from a screen, its own included (its closing player’s leave is answered as done); other sources it may');
  e = err(() => players.claim(OWNER, TESLA, 'netflix', { title: 'Sintel' }));
  players.failed(OWNER, TESLA, 'netflix');
  ok(e && e.status === 409 && e.code === 'IN_TILE' && e.message === 'Netflix is playing in the multi-view.' && players.holding('owner', 'netflix').multi, `…the Tesla starting Netflix itself while its tile has it is refused (“${e && e.message}”), and that refusal lets nothing go`);
  ok(players.elsewhere(OWNER, DESK, 'netflix').screen === 'Tesla' && !players.elsewhere(OWNER, TESLA, 'netflix'), '…another screen’s live page of Netflix is refused (“Netflix is playing on Tesla”)');
  e = err(() => players.claim(OWNER, DESK, 'netflix', { title: 'Another' }));
  ok(e && e.code === 'IN_USE' && e.inUse.screen === 'Tesla' && e.inUse.title === 'Sintel' && !lostSeen.length, `another screen asking is asked as ever (“${e && e.message}”: ${e && e.inUse.title}); nothing stops yet`);
  ok(players.claim(OWNER, DESK, 'netflix', { over: e.inUse.n }).took && lostSeen.length === 1 && lostSeen[0].sk === 'netflix' && lostSeen[0].car === TESLA && lostSeen[0].say === `Netflix moved to ${remote.nameOf(DESK)}`
    && players.holding('owner', 'netflix').car === DESK && players.holding('owner', 'disney').car === TESLA,
    `…Play here: that tile alone is told (“${lostSeen[0] && lostSeen[0].say}”), the Disney+ tile keeps its service`);
  e = err(() => players.claim(OWNER, TESLA, 'netflix', { multi: true }));
  ok(e && e.code === 'IN_USE' && players.holding('owner', 'netflix').car === DESK, 'a tile asking for a service another screen plays is refused, saying where it plays: a tile never takes');
  players.release(OWNER, DESK, 'netflix'); players.release(OWNER, TESLA, 'disney');
  ok(players.holding('owner', 'netflix').car === DESK && !players.holding('owner', 'disney'), 'a tile letting its service go ends its own hold only');
  players.claim(OWNER, TESLA, 'hulu', { multi: true }); inView.get(TESLA).add('hulu');
  const hadHulu = !!players.holding('owner', 'hulu');
  inView.delete(TESLA);
  ok(hadHulu && !players.holding('owner', 'hulu'), 'a Hulu tile held while its view has it; the view ended (the service in no tile of it): its screen holds it no more');
  // The person's ceiling: the view's own tiles count as playing.
  const running = [];
  browser._list(() => running);
  reset();
  inView.set(TESLA, new Set(['netflix', 'prime', 'disney', 'hulu']));
  for (const sk of ['netflix', 'prime', 'disney', 'hulu']) { players.claim(OWNER, TESLA, sk, { multi: true }); running.push({ uid: 'owner', name: sk, usedAt: now, starting: false }); }
  e = err(() => players.claim(OWNER, TESLA, 'paramount', { multi: true }));
  ok(e && e.code === 'BROWSERS_FULL' && e.status === 409 && players.holdings('owner').length === 4, `a fifth tile with four tiles’ Chromes running: refused (“${e && e.message}”), none of its own tiles let go for it`);
  ok(players.claim(OWNER, LAPTOP, 'plex').ok && players.holdings('owner').length === 4, '…and another screen playing something else takes nothing from the view');
  browser._list(null);
  players.setTiles({ has: () => false, lost: () => {} });
}

for (const s of [tesla, ipad, rear, theirs]) s.off();
fs.rmSync(process.env.CONFIG_DIR, { recursive: true, force: true });
console.log(failed ? `\n${failed} failed` : '\none player a service: all passed');
process.exit(failed ? 1 : 0);
