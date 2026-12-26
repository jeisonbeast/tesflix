// Watch along (lib/watch.js): joining by code, the device's cookie, what it may reach, removing it.
// Runs a server in this process (its own port and an empty config) and walks every route it has: with only a
// watch-along cookie, each one is on the device's allow-list, or refused, or a public one (answers the same with no
// cookie at all, and is on the list of public routes below: a new one shows up here).
// Usage: node test/watch-test.mjs   (part of npm test)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import WebSocket from 'ws';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tesflix-watch-'));
fs.writeFileSync(path.join(dir, 'tesflix.json'), '{}');
const PORT = 18098, BASE = `http://127.0.0.1:${PORT}`;
Object.assign(process.env, { CONFIG_DIR: dir, PORT: String(PORT), ACCESS_CODE: 'DEV', WATCHALONG: '1', UPDATE_CHECK: '0', YTDLP_AUTOUPDATE: '0', PUBLIC_URL: '', SPOTIFY: '0', NETFLIX: '0', PLEX_URL: 'http://127.0.0.1:9' });
const { app } = await import('../server.js');
const watch = await import('../lib/watch.js');
const pairing = await import('../lib/pairing.js');
const mirror = await import('../lib/mirror.js');
const config = await import('../lib/config.js');

let failed = 0;
const ok = (cond, what) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}`); if (!cond) failed++; };
const wait = (ms) => new Promise(r => setTimeout(r, ms));
// A response left open (an event stream) is kept: one nothing refers to is closed when memory is collected (Node 26), and the
// server then takes that screen for off.
const held = [];
function jar(ua = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile') {
  const c = new Map();
  const j = {
    c, set: [],
    cookie: () => [...c].map(([k, v]) => `${k}=${v}`).join('; '),
    async req(method, p, body, { raw = false, headers = {}, signal } = {}) {
      const r = await fetch(BASE + p, { method, signal, redirect: 'manual', headers: { 'Content-Type': 'application/json', 'User-Agent': ua, Cookie: j.cookie(), ...headers }, body: body && method !== 'GET' ? JSON.stringify(body) : undefined });
      for (const sc of r.headers.getSetCookie()) { j.set.push(sc); const [kv] = sc.split(';'); const i = kv.indexOf('='); c.set(kv.slice(0, i), kv.slice(i + 1)); }
      if (raw) { held.push(r); return r; }
      const text = await r.text();
      let b = null; try { b = JSON.parse(text); } catch {}
      return { status: r.status, body: b };
    },
  };
  return j;
}
for (let i = 0; i < 60; i++) { try { if ((await fetch(`${BASE}/healthz`)).status) break; } catch {} await wait(250); }

// ---- The vehicle: signed in, its screen on --------------------------------------------------------
const car = jar('Mozilla/5.0 (X11; Linux x86_64) Chrome/140 Tesla');
ok((await car.req('POST', '/api/login', { code: 'DEV' })).status === 200, 'the vehicle signs in');
const CAR = 'watch-test-car-0001';
const screen = new AbortController();
const ev = await car.req('GET', `/api/car/events?car=${CAR}&screen=s1`, null, { raw: true, signal: screen.signal });
ok(ev.status === 200, 'the vehicle’s screen is on');
const carHeard = [];
(async () => { try { const rd = ev.body.getReader(), dec = new TextDecoder(); for (;;) { const { value, done } = await rd.read(); if (done) break; carHeard.push(dec.decode(value)); } } catch {} })();

// ---- The code ----------------------------------------------------------------------------------------------
const mk = async () => (await car.req('POST', '/api/car/watch-code', { car: CAR })).body;
let k = await mk();
ok(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/.test(k.code) && k.expiresIn === 120, `a code is 8 of 32 letters (40 bits) and good for 2 minutes (${k.pretty})`);
ok(k.url.endsWith(`/watch#c=${k.code}`) && /^<svg/.test(k.qr), '…its QR opens the join page with the code filled in');
// The sheet shown again (closed and opened, or a device joining elsewhere): the code just shown, still good.
const again = await mk();
ok(again.code === k.code && again.expiresIn <= 120 && (await jar().req('GET', `/api/watch/join/${k.code}`)).status === 200, '…asked again for the same screen and level, the code just shown (still good)');
// Nearly run out, or another level: a new one, which ends the one before.
watch._codes.get(k.code).created -= 101e3;
const k2 = await mk();
ok(k2.code !== k.code && k2.expiresIn === 120 && (await jar().req('GET', `/api/watch/join/${k.code}`)).status === 404, '…one nearly run out: a new one, and the one before ends');
const kl = (await car.req('POST', '/api/car/watch-code', { car: CAR, level: 'control' })).body;
ok(kl.code !== k2.code && (await jar().req('GET', `/api/watch/join/${k2.code}`)).status === 404, '…another level: a new one, and the one before ends');
k = await mk();
ok(k.code !== kl.code && (await jar().req('GET', `/api/watch/join/${kl.code}`)).status === 404, '…back to Watch: a new one again');
ok((await jar().req('GET', `/api/watch/join/${k.code}`)).status === 200, '…looking at it doesn’t use it');

// ---- Joining -----------------------------------------------------------------------------------------------
const tab = jar('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15');
let r = await tab.req('POST', `/api/watch/join/${k.code}`, { touch: true });
ok(r.status === 200 && r.body.name === 'iPad', `a tablet joins, named from its browser (${r.body && r.body.name})`);
const sc = tab.set.find(x => x.startsWith('tc_watch=')) || '';
const token = tab.c.get('tc_watch');
ok(/HttpOnly/i.test(sc) && /SameSite=Strict/i.test(sc) && /Path=\//.test(sc) && /Max-Age=2592000/.test(sc), `its cookie is HttpOnly, SameSite=Strict, 30 days (${sc.split(';').slice(1).map(x => x.trim().split('=')[0]).join(', ')})`);
ok(Buffer.from(token, 'base64url').length === 32, '…a random 256-bit token');
ok((await jar().req('POST', `/api/watch/join/${k.code}`, {})).status === 404, 'a code works once');
await wait(1200);
const saved = JSON.parse(fs.readFileSync(path.join(dir, 'tesflix.json'), 'utf8')).watchAlong || [];
ok(saved.length === 1 && saved[0].hash === crypto.createHash('sha256').update(token).digest('base64url') && !JSON.stringify(saved).includes(token), 'it is kept on the server as its hash, never the token');
// Over https (behind the proxy): Secure.
k = await mk();
const tab2 = jar('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)');
r = await tab2.req('POST', `/api/watch/join/${k.code}`, {}, { headers: { 'X-Forwarded-Proto': 'https' } });
ok(r.status === 200 && r.body.name === 'iPhone' && /;\s*Secure/i.test(tab2.set.find(x => x.startsWith('tc_watch=')) || ''), 'over https its cookie is Secure');
// A code past its two minutes.
k = await mk();
watch._codes.get(k.code).created -= 121e3;
ok((await jar().req('POST', `/api/watch/join/${k.code}`, {})).status === 404, 'a code is refused after 2 minutes');
// Wrong codes: ten from one network, then none at all for a while (lib/pairing.js, as every code).
pairing.resetMisses();
const guesser = jar();
let statuses = [];
for (let i = 0; i < 11; i++) statuses.push((await guesser.req('POST', `/api/watch/join/ZZZZZZZ${'23456789A'[i % 9]}`, {})).status);
k = await mk();
const late = (await guesser.req('POST', `/api/watch/join/${k.code}`, {})).status;
ok(statuses.slice(0, 10).every(s => s === 404) && statuses[10] === 429 && late === 429, `wrong codes: 10 from a network, then refused, the right one too (${statuses.join(',')}, then ${late})`);
pairing.resetMisses();
// …and across everyone: the shared budget of 30.
for (let i = 0; i < 30; i++) pairing.miss(`10.9.${i}.1`);
ok((await jar().req('POST', `/api/watch/join/${k.code}`, {})).status === 429, 'many wrong codes from many networks: every code is refused for a moment');
pairing.resetMisses();

// At most four a person.
const tab3 = jar('Mozilla/5.0 (Linux; Android 14; SM-X710) Safari');
k = await mk(); ok((await tab3.req('POST', `/api/watch/join/${k.code}`, {})).status === 200, 'a third device joins (Android tablet)');
const tab4 = jar('Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) Safari');
k = await mk(); ok((await tab4.req('POST', `/api/watch/join/${k.code}`, {})).status === 200, 'a fourth device joins');
k = await mk(); r = await jar().req('POST', `/api/watch/join/${k.code}`, {});
ok(r.status === 409 && r.body.code === 'WATCH_FULL', `a fifth is refused: “${r.body && r.body.error}”`);
ok((await jar().req('GET', `/api/watch/join/${k.code}`)).status === 200, '…and the code isn’t used up by the refusal');
r = await tab.req('POST', `/api/watch/join/${k.code}`, { touch: true });
ok(r.status === 200 && (await car.req('GET', '/api/car/watchers')).body.devices.length === 4, 'one of the four joining again takes its own place');
const list = (await car.req('GET', '/api/car/watchers')).body.devices;
ok(list.map(d => d.name).sort().join() === 'Tablet,iPad,iPad 2,iPhone', `the vehicle lists them (${list.map(d => d.name).join(', ')})`);

// ---- What the device sees ---------------------------------------------------------------------------------------
ok((await tab.req('GET', '/api/watch/session')).status === 200, 'the device’s session answers');
const events = new AbortController();
const er = await tab.req('GET', '/api/watch/events', null, { raw: true, signal: events.signal });
let heard = '';
const reading = (async () => { try { const rd = er.body.getReader(), dec = new TextDecoder(); for (;;) { const { value, done } = await rd.read(); if (done) return 'ended'; heard += dec.decode(value); } } catch { return 'ended'; } })();
await wait(300);
ok(/event: state\ndata: \{"view":"idle"\}/.test(heard), 'nothing playing: it is told so');
ok(carHeard.join('').includes('event: watchers') && carHeard.join('').includes('"name":"iPad"'), 'the vehicle hears who is watching along');
// Nothing playing: the screen's Up Next on the idle card, each title and its line only.
{
  const lastView = () => JSON.parse(heard.split('event: state\ndata: ').pop().split('\n')[0]);
  const add = (id, title, sub) => car.req('POST', '/api/car/queue', { car: CAR, op: 'add', sk: 'plex', id, title, sub, thumb: `/api/src/plex/img?thumb=%2Flibrary%2Fmetadata%2F${id}%2Fthumb` });
  const a1 = await add('77', 'Next film', 'Plex'), a2 = await add('78', 'Pilot', 'Night Shift · S1 E1');
  await wait(300);
  const v = lastView();
  ok(a1.status === 200 && a2.status === 200 && v.view === 'idle' && Array.isArray(v.upNext) && v.upNext.map(x => x.title).join() === 'Next film,Pilot' && v.upNext[1].sub === 'Night Shift · S1 E1', `nothing playing: the device is told the screen’s Up Next as it changes (${JSON.stringify(v.upNext)})`);
  ok(v.upNext.every(x => Object.keys(x).sort().join() === 'sub,title') && !/"(sk|id|qid|thumb|by|byName|byColor)"|\/api\/|metadata/.test(JSON.stringify(v)), '…its titles and their lines only: no ids, pictures, addresses or who added them');
  await car.req('POST', '/api/car/queue', { car: CAR, op: 'clear' });
  await wait(300);
  ok(JSON.stringify(lastView()) === '{"view":"idle"}', '…emptied: nothing more said');
}
await car.req('POST', '/api/car/state', { car: CAR, state: { view: 'player', sk: 'plex', id: '42', title: 'A film', sub: 'Plex', thumb: '/api/src/plex/img?thumb=%2Flibrary%2Fmetadata%2F42%2Fthumb', state: 'playing', duration: 600, tracks: { subs: [{ id: 3, label: 'English' }], audio: [] }, sync: { t: 0.5, playing: true, rate: 1, at: Date.now() } } });
await wait(300);
const last = JSON.parse(heard.split('event: state\ndata: ').pop().split('\n')[0]);
ok(last.view === 'player' && last.title === 'A film' && last.art === true && last.subs[0].label === 'English' && !('sk' in last) && !('id' in last) && !('thumb' in last), 'playing: title, state and its place, without the library’s ids or addresses');
ok(last.sync && !('shift' in last.sync), '…a film never moved on the server: no shift');
// A film recorded on the server and moved there keeps its stream: the device is told how far the film's time is from it (2026-12-14).
await car.req('POST', '/api/car/state', { car: CAR, state: { view: 'player', sk: 'crunchyroll', id: 'film', title: 'Black Clover', state: 'playing', duration: 1430, sync: { t: 125.75, playing: true, rate: 1, at: Date.now(), shift: 1269.17 } } });
await wait(300);
const moved = JSON.parse(heard.split('event: state\ndata: ').pop().split('\n')[0]);
ok(moved.sync && moved.sync.t === 125.75 && moved.sync.shift === 1269.17, `…moved on the server: its stream’s place and the shift to the film’s (${moved.sync && moved.sync.shift})`);
await car.req('POST', '/api/car/state', { car: CAR, state: { view: 'player', sk: 'plex', id: '42', title: 'A film', sub: 'Plex', thumb: '/api/src/plex/img?thumb=%2Flibrary%2Fmetadata%2F42%2Fthumb', state: 'playing', duration: 600, tracks: { subs: [{ id: 3, label: 'English' }], audio: [] }, sync: { t: 0.5, playing: true, rate: 1, at: Date.now() } } });
await wait(300);
// Music: the vehicle's Now Playing (public/watch.js): the song, its place and Up next, each song's title, artist and length only.
{
  const at = Date.now(), queue = Array.from({ length: 200 }, (_, k) => ({ title: `Song ${k}`, artist: 'An artist', duration: 200, id: `secret-${k}` }));
  await car.req('POST', '/api/car/state', { car: CAR, state: { view: 'music', sk: 'plex', id: 's1', title: 'Song 3', artist: 'An artist', album: 'An album', cover: '/api/src/plex/img?thumb=%2Fa', hero: '/api/src/plex/img?thumb=%2Fh', state: 'playing', time: 12, duration: 200, i: 3, queue, sync: { t: 12, playing: true, rate: 1, at } } });
  await wait(300);
  const m = JSON.parse(heard.split('event: state\ndata: ').pop().split('\n')[0]);
  ok(m.view === 'music' && m.title === 'Song 3' && m.sub === 'An artist' && m.album === 'An album' && m.time === 12 && m.duration === 200 && m.at === at && m.i === 3 && m.queue.length === 200 && m.art === true,
    'music: the song, artist and album, its place, and Up next (200 songs)');
  ok(!('sk' in m) && !('id' in m) && !('cover' in m) && !('hero' in m) && Object.keys(m.queue[0]).sort().join() === 'artist,duration,title', '…without the library’s ids or addresses, its songs’ ids included');
  await car.req('POST', '/api/car/state', { car: CAR, state: { view: 'player', sk: 'plex', id: '42', title: 'A film', sub: 'Plex', thumb: '/api/src/plex/img?thumb=%2Flibrary%2Fmetadata%2F42%2Fthumb', state: 'playing', duration: 600, tracks: { subs: [{ id: 3, label: 'English' }], audio: [] }, sync: { t: 0.5, playing: true, rate: 1, at: Date.now() } } });
  await wait(300);
}
// Subtitles: one of the front's own tracks, a stretch at a time as the main screen asks (the same stretch: read once).
{
  const dv = watch.deviceOf({ headers: { cookie: `tc_watch=${tab.c.get('tc_watch')}` } });
  const a = watch.subsAsk(dv, '3', '1234.5', 900), whole = watch.subsAsk(dv, '3', undefined, 900), bad = watch.subsAsk(dv, '3', 'x', 900);
  ok(a && a.sk === 'plex' && a.id === '42' && a.sub === '3' && a.win.from === 900 && a.win.len === 905, `a device asks for the stretch holding its place, cut as the main screen's are (from ${a && a.win.from}, ${a && a.win.len} s)`);
  ok(whole && !('from' in whole.win) && bad && !('from' in bad.win), '…without a place (or a nonsense one), the whole track');
  ok(watch.subsAsk(dv, '9', '0', 900) === null, '…never a track the front’s title doesn’t have');
  const sr = await tab.req('GET', '/api/watch/subs/3?from=900');
  const other = await tab.req('GET', '/api/watch/subs/9?from=0');
  ok(![401, 403].includes(sr.status) && !(sr.body && sr.body.error === 'No such subtitles') && other.status === 404 && other.body.error === 'No such subtitles', `…the route takes it to the source (${sr.status} “${sr.body && sr.body.error}”: no Plex here), and refuses another track`);
  // A title from a server a Plex friend shares: its subtitles are the main screen's, drawn into the picture by that Plex.
  // The device is told so and asks for none of its own (a stand-in for lib/sources.js subsInPicture: no Plex here).
  const remote = await import('../lib/remote.js');
  const sources = await import('../lib/sources.js');
  const film = { view: 'player', sk: 'plex-friendsx', id: '7', title: 'Shared film', state: 'playing', duration: 600, subId: '3', tracks: { subs: [{ id: 3, label: 'English' }], audio: [] }, sync: { t: 0.5, playing: true, rate: 1, at: Date.now() } };
  ok(sources.subsInPicture('plex') === false && sources.subsInPicture('plex-friendsx') === false && sources.subsInPicture('m3u-1') === false, '…the server’s own check: no shared server here, nothing in the picture');
  remote.setSubsHooks({ inPicture: (sk) => sk === 'plex-friendsx' });
  await car.req('POST', '/api/car/state', { car: CAR, state: film });
  await wait(300);
  const v = JSON.parse(heard.split('event: state\ndata: ').pop().split('\n')[0]);
  const ip = await tab.req('GET', '/api/watch/subs/3?from=0');
  ok(v.inPicture === true && v.subId === '3' && watch.subsAsk(dv, '3', '0', 900) === null && ip.status === 404, `…a title whose subtitles come in the picture: the device is told (inPicture), and its ask is refused (${ip.status})`);
  await car.req('POST', '/api/car/state', { car: CAR, state: { ...film, sk: 'plex', inPicture: true } });
  await wait(300);
  const v2 = JSON.parse(heard.split('event: state\ndata: ').pop().split('\n')[0]);
  ok(!('inPicture' in v2) && watch.subsAsk(dv, '3', '0', 900) !== null, '…never because the screen says so: only the server marks it');
  remote.setSubsHooks({ inPicture: (sk) => sources.subsInPicture(sk) });
  await car.req('POST', '/api/car/state', { car: CAR, state: { view: 'player', sk: 'plex', id: '42', title: 'A film', sub: 'Plex', thumb: '/api/src/plex/img?thumb=%2Flibrary%2Fmetadata%2F42%2Fthumb', state: 'playing', duration: 600, tracks: { subs: [{ id: 3, label: 'English' }], audio: [] }, sync: { t: 0.5, playing: true, rate: 1, at: Date.now() } } });
  await wait(300);
}
// ---- Its level: Watch by default, Control set on the vehicle (or with the code); checked by the server on every command ----
{
  const id = (await car.req('GET', '/api/car/watchers')).body.devices.find(d => d.name === 'iPad').id;
  const lv = () => JSON.parse((heard.split('event: level\ndata: ').pop() || '').split('\n')[0] || '{}');
  const stored = () => (config.get().watchAlong.find(x => x.id === id) || {}).level;
  ok(lv().level === 'watch' && lv().name === 'Tesla' && stored() === 'watch', `a new code joins at Watch: stored, and the device is told its level and the main screen's own name (${JSON.stringify(lv())})`);
  const cmdsHeard = () => (carHeard.join('').match(/event: cmd\ndata: [^\n]*/g) || []).length;
  const before = cmdsHeard();
  let refused = [];
  for (const b of [{ type: 'toggle' }, { type: 'skip', d: 30 }, { type: 'seek', t: 100 }, { type: 'mtoggle' }, { type: 'stop', key: 'x' }, { type: 'play', sk: 'plex', id: '1' }]) refused.push((await tab.req('POST', '/api/watch/cmd', b)).status);
  await wait(200);
  ok(refused.every(x => x === 403) && cmdsHeard() === before, `at Watch every command is refused, and nothing reaches the vehicle (${refused.join(',')})`);
  const r403 = await tab.req('POST', '/api/watch/cmd', { type: 'toggle' });
  ok(r403.body && r403.body.code === 'REAR_LOCKED' && /has the controls/.test(r403.body.error), `…said as for a following screen: “${r403.body && r403.body.error}”`);
  ok((await car.req('POST', '/api/car/watchers/level', { car: CAR, id, level: 'owner' })).status === 400, 'a level that isn’t one is refused');
  ok((await car.req('POST', '/api/car/watchers/level', { car: CAR, id: 'nobody', level: 'control' })).status === 404, '…nor a device that isn’t this person’s');
  ok((await jar().req('POST', '/api/car/watchers/level', { car: CAR, id, level: 'control' })).status === 401, '…nor set by someone not signed in');
  ok((await tab.req('POST', '/api/car/watchers/level', { car: CAR, id, level: 'control' })).status === 401, '…nor by the device itself, with its own cookie');
  ok((await car.req('POST', '/api/car/watchers/level', { car: CAR, id, level: 'control' })).status === 200, 'the vehicle sets the iPad to Control');
  await wait(300);
  await wait(1100);
  const onDisk = (JSON.parse(fs.readFileSync(path.join(dir, 'tesflix.json'), 'utf8')).watchAlong || []).find(x => x.id === id) || {};
  ok(lv().level === 'control' && stored() === 'control' && onDisk.level === 'control', 'the device is told at once, and the level is kept on its entry (on disk too: it survives a restart)');
  ok((await car.req('GET', '/api/car/watchers')).body.devices.find(d => d.id === id).level === 'control' && carHeard.join('').includes('"level":"control"'), '…the vehicle’s lists say so too');
  const ok204 = [];
  for (const b of [{ type: 'toggle' }, { type: 'skip', d: -10 }, { type: 'seek', t: 100 }, { type: 'pause' }, { type: 'resume' }]) ok204.push((await tab.req('POST', '/api/watch/cmd', b)).status);
  await wait(200);
  const got = carHeard.join('').match(/event: cmd\ndata: [^\n]*/g) || [];
  ok(ok204.every(x => x === 204) && got.length - before === 5 && got.slice(-5)[0].includes('"type":"toggle"') && got.slice(-4)[0].includes('"d":-10'), `at Control: play or pause, skip and seek reach the vehicle (${ok204.join(',')})`);
  const choose = [];
  for (const b of [{ type: 'play', sk: 'plex', id: '1' }, { type: 'queue', sk: 'plex', id: '1' }, { type: 'mlist', list: [{ sk: 'plex', id: '1' }], i: 0 }, { type: 'game', kind: 'pc', id: '1' }, { type: 'nav', hash: '#/settings' }, { type: 'kbtext', text: 'x' }, { type: 'quality', q: '720' }]) choose.push((await tab.req('POST', '/api/watch/cmd', b)).status);
  ok(choose.every(x => x === 403), `…nothing more: picking what plays, Up Next, games, pages, typing, quality refused (${choose.join(',')})`);
  await tab.req('POST', '/api/watch/cmd', { type: 'toggle', sk: 'plex', id: 'evil', hash: '#/settings', list: [1] });
  await wait(150);
  ok(!/event: cmd\ndata: [^\n]*(evil|settings)/.test(carHeard.join('')), '…and only the command’s own fields are passed on');
  const key = JSON.parse(heard.split('event: state\ndata: ').pop().split('\n')[0]).key;
  const wrong = await tab.req('POST', '/api/watch/cmd', { type: 'stop', key: 'not-this' });
  ok(wrong.status === 409 && wrong.body.code === 'OTHER_TITLE', `Stop for everyone naming another title stops nothing (${wrong.status} “${wrong.body && wrong.body.error}”)`);
  const stop = await tab.req('POST', '/api/watch/cmd', { type: 'stop', key });
  await wait(150);
  ok(stop.status === 204 && /event: cmd\ndata: \{"type":"stop"\}/.test(carHeard.join('')), '…naming what it shows, it stops it');
  ok((await car.req('POST', '/api/car/watchers/level', { car: CAR, id, level: 'watch' })).status === 200, 'set back to Watch');
  await wait(200);
  const n0 = cmdsHeard(), forged = await tab.req('POST', '/api/watch/cmd', { type: 'toggle' });
  await wait(150);
  ok(lv().level === 'watch' && forged.status === 403 && cmdsHeard() === n0, `…a command sent anyway is refused (${forged.status}) and reaches nothing`);
  // A game on the vehicle: Control doesn't reach it (its controller isn't passed on for a device yet).
  await car.req('POST', '/api/car/watchers/level', { car: CAR, id, level: 'control' });
  await car.req('POST', '/api/car/state', { car: CAR, state: { view: 'game', kind: 'pc', title: 'A game' } });
  await wait(150);
  ok((await tab.req('POST', '/api/watch/cmd', { type: 'toggle' })).status === 403, 'a game on the vehicle: refused, even at Control');
  await car.req('POST', '/api/car/watchers/level', { car: CAR, id, level: 'watch' });
  await car.req('POST', '/api/car/state', { car: CAR, state: { view: 'player', sk: 'plex', id: '42', title: 'A film', sub: 'Plex', thumb: '/api/src/plex/img?thumb=%2Flibrary%2Fmetadata%2F42%2Fthumb', state: 'playing', duration: 600, tracks: { subs: [{ id: 3, label: 'English' }], audio: [] }, sync: { t: 0.5, playing: true, rate: 1, at: Date.now() } } });
  await wait(200);
  // "Allow: Control" on the code.
  const kc = (await car.req('POST', '/api/car/watch-code', { car: CAR, level: 'control' })).body;
  ok(kc.level === 'control' && (await jar().req('GET', `/api/watch/join/${kc.code}`)).body.level === 'control', 'a code made at Control says so, before joining too');
  const kch = (await car.req('POST', '/api/car/watch-code', { car: CAR, level: 'choose' })).body;
  ok(kch.level === 'choose' && (await jar().req('GET', `/api/watch/join/${kch.code}`)).body.level === 'choose', '…and one made at Choose (the third level for devices, 2026-12-09)');
  ok((await car.req('POST', '/api/car/watch-code', { car: CAR, level: 'owner' })).body.level === 'watch', '…one asked at anything else is Watch');
}
// ---- Choose: the device browses and picks as the phone remote does (lib/remote.js CHOOSER), as the main screen's person
// and profile, for the main screen; its level checked on every request. (No YouTube route is asked at Choose: Plex here is down.)
{
  const remoteMod = await import('../lib/remote.js'), { WEB } = await import('../lib/webservices.js'), whoMod = await import('../lib/who.js');
  const id = (await car.req('GET', '/api/car/watchers')).body.devices.find(d => d.name === 'iPad').id;
  const lv = () => JSON.parse((heard.split('event: level\ndata: ').pop() || '').split('\n')[0] || '{}');
  const EXPECT =['GET /api/remote/session', 'GET /api/remote/events', 'POST /api/remote/queue', 'POST /api/remote/cmd',
    'GET /api/yt/feed/home', 'GET /api/yt/feed/subs', 'GET /api/yt/feed/library',
    'GET /api/src/:sk/home', 'GET /api/src/:sk/search', 'GET /api/src/:sk/img',
    'GET /api/src/:sk/section/:key', 'GET /api/src/:sk/section/:key/:what', 'GET /api/src/:sk/children/:id',
    'GET /api/src/:sk/music/:key', 'GET /api/src/:sk/music/:key/:what', 'GET /api/src/:sk/mpl/:id',
    'GET /api/src/:sk/live/groups', 'GET /api/src/:sk/live/channels', 'POST /api/src/:sk/watched', 'GET /api/session', 'GET /api/src/:sk/item/:id', 'GET /api/src/:sk/live/guide', 'GET /api/remote/games'];
  ok(remoteMod.CHOOSER.join() === EXPECT.join() && remoteMod.CHOOSER.every(k => remoteMod.PHONE.includes(k) || EXPECT.indexOf(k) >= EXPECT.indexOf('GET /api/session')) && !remoteMod.CHOOSER.includes('POST /api/remote/name'),
    `a chooser’s routes, exactly these ${EXPECT.length}: the phone remote’s, less naming a phone, and what the vehicle’s own pages ask`);
  const smp = (p) => p.replace(/:(\w+)/g, (_, n) => (n === 'sk' ? 'plex' : '1'));
  const BODY = { 'POST /api/remote/queue': { op: 'remove', qid: 'none' }, 'POST /api/remote/cmd': { type: 'toggle' }, 'POST /api/src/:sk/watched': { id: '1', watched: true } };
  async function walk(q, { yt = true } = {}) {
    const out = {};
    for (const k of EXPECT) {
      const [m, p] = k.split(' ');
      if (!yt && p.startsWith('/api/yt/')) continue; // (no YouTube request at all: at Choose these would reach it)
      const ac = new AbortController(), r = await tab.req(m, smp(p) + q, BODY[k] || null, { raw: true, signal: ac.signal }).catch(() => ({ status: 0 }));
      out[k] = r.status; ac.abort();
    }
    return out;
  }
  const at = async (level) => { await car.req('POST', '/api/car/watchers/level', { car: CAR, id, level }); await wait(100); };
  const r403 = (o) => Object.values(o).every(s => s === 403);
  const wWatch = await walk('?choose=watch'), wBare = await walk('');
  // (With the cookie alone, only pictures are taken as the device's (they carry no `choose`): at Watch refused (403). Every other
  // route is a stranger's (401), at any level: a plain /remote.html in the device's browser never acts for its vehicle.)
  const PIC = 'GET /api/src/:sk/img'; const WHO = 'GET /api/session'; // (who a page is for: anyone is told, a stranger "not signed in")
  ok(r403(wWatch) && wBare[PIC] === 403 && Object.entries(wBare).every(([k, s]) => k === PIC || (k === WHO ? s === 200 : s === 401)), `at Watch: every one of them refused, sent as a chooser (${[...new Set(Object.values(wWatch))]}); with the cookie alone, its pictures refused (${wBare[PIC]}) and the rest a stranger’s (${[...new Set(Object.entries(wBare).filter(([k]) => k !== PIC && k !== WHO).map(([, s]) => s))]})`);
  await at('control');
  const wCtl = await walk('?choose=watch');
  ok(r403(wCtl), `at Control: refused too (${[...new Set(Object.values(wCtl))]})`);
  ok((await tab.req('GET', '/api/remote/session?choose=watch')).body.code === 'REAR_LOCKED', '…said as its commands are (REAR_LOCKED)');
  await at('choose');
  ok(lv().level === 'choose' && (await car.req('GET', '/api/car/watchers')).body.devices.find(d => d.id === id).level === 'choose', 'set to Choose on the vehicle: stored, and the device is told');
  const wCh = await walk('?choose=watch', { yt: false });
  const ITEM = 'GET /api/src/:sk/item/:id'; // (no library here: refused, as for any service that isn't one; with one, below)
  ok(Object.entries(wCh).every(([k, s]) => (k === ITEM ? s === 403 : s && s !== 401 && s !== 403)), `at Choose: each reaches its route (${Object.entries(wCh).map(([k, s]) => `${k.split(' ')[1].replace('/api/', '')} ${s}`).join(', ')})`);
  // Watch later and Liked videos are never a device's, even one whose browser is signed in to TesFlix as well: it acts as the vehicle's person.
  {
    const both = jar(); for (const [k, v] of tab.c) both.c.set(k, v);
    await both.req('POST', '/api/login', { code: 'DEV' });
    const got = []; for (const j of [tab, both]) for (const p of ['/api/src/youtube/children/pl.WL', '/api/src/youtube/children/pl.LL', '/api/src/ytmusic/mpl/pl.WL']) { const r = await j.req('GET', `${p}?choose=watch`); got.push(`${r.status} ${(r.body || {}).code || ''}`); }
    const c = await both.req('POST', '/api/remote/cmd?choose=watch', { type: 'play', sk: 'youtube', id: 'aaaaaaaaaaa', list: 'pl.WL' });
    ok([...both.c.keys()].length > [...tab.c.keys()].length && got.every(g => g === '403 REMOTE_DENIED') && c.status === 403, `Watch later and Liked videos: refused to a device, one signed in to TesFlix too (${got.join(', ')}; a command ${c.status})`);
  }
  const others = [['GET', '/api/sources?choose=watch'], ['POST', '/api/remote/name?choose=watch'], ...['netflix', 'prime', 'appletv', 'ytv', 'twitch', 'x'].map(s => ['GET', `/api/src/${s}/item/1?choose=watch`]), ['GET', '/api/src/youtube/item/aaaaaaaaaaa?choose=watch'], ['GET', '/api/src/plex/tracks/1?choose=watch'], ['POST', '/api/car/front?choose=watch'], ['GET', '/api/stream/plex/1?choose=watch'], ['POST', '/api/car/watchers/level?choose=watch']];
  const oth = []; for (const [m, p] of others) oth.push((await tab.req(m, p, m === 'POST' ? {} : null)).status);
  ok(oth.every(s => s === 403), `…and nothing else, even at Choose: naming itself, what a service plays now, a video looked up, a song list, a stream, a following screen’s command, a level (${oth.join(',')})`);
  ok((await tab.req('GET', '/api/sources')).status === 401, '…nor anything with the cookie alone off that list (a stranger’s 401)');
  // A title's page: only the fields it shows (server.js CHOOSER_ITEM), from a library's title with a file, two sound tracks and a marker.
  {
    const lib = (await import('node:http')).createServer((q, r) => { r.setHeader('content-type', 'application/json'); r.end(JSON.stringify(/MediaSegments/.test(q.url) ? { Items: [{ Type: 'Intro', StartTicks: 0, EndTicks: 6e8 }] }
      : { Id: 'f1', Type: 'Movie', Name: 'A Film', ProductionYear: 2020, Overview: 'About it.', RunTimeTicks: 6e10, Path: '/private/films/a.mkv', MediaSources: [{ Id: 'm1', Path: '/private/films/a.mkv', Container: 'mkv', MediaStreams: [
        { Type: 'Video', Index: 0, Codec: 'h264', Height: 1080, Width: 1920 }, { Type: 'Audio', Index: 1, Codec: 'aac', Language: 'eng' }, { Type: 'Audio', Index: 2, Codec: 'aac', Language: 'spa' }] }] })); }).listen(0, '127.0.0.1');
    await new Promise(r => lib.once('listening', r));
    const cfg = config.get().sources;
    config.update({ sources: [...(cfg || []), { id: 'jf123456', kind: 'jellyfin', name: 'Films', base: `http://127.0.0.1:${lib.address().port}`, user: 'someone', userId: 'u1', token: 'secret-token' }] });
    const g = await tab.req('GET', '/api/src/jf123456/item/f1?choose=watch'), full = (await car.req('GET', '/api/src/jf123456/item/f1')).body;
    config.update({ sources: cfg }); lib.close(); lib.closeAllConnections();
    ok(g.status === 200 && g.body.title === 'A Film' && g.body.summary === 'About it.' && !['tracks', 'markers', 'versions', 'srcHeight'].some(k => k in g.body) && !/private|secret|someone/.test(JSON.stringify(g.body)) && full.tracks && full.markers.length === 1,
      `a title’s page, for the device: what it shows (${Object.keys(g.body || {}).join(', ')}), none of its sound tracks, markers or files; the vehicle’s own answer is whole`);
  }
  // Who it acts as: the main screen's person and profile (as a phone does), not what the device joined with.
  const svc = [...WEB.values()][0], was = svc.enabled;
  let seen = null;
  svc.enabled = () => { seen = whoMod.ctx(); return false; };
  remoteMod.setCarWho(CAR, { role: 'owner', uid: 'owner', profile: 'kids' });
  const hr = await tab.req('GET', `/api/src/${svc.id}/home?choose=watch`);
  svc.enabled = was;
  ok(hr.status === 200 && seen && seen.uid === 'owner' && seen.profile === 'kids', `it browses as the main screen’s person and profile (${seen && `${seen.uid}/${seen.profile}`}), as a phone does`);
  const ses = (await tab.req('GET', '/api/remote/session?choose=watch')).body;
  ok(ses.chooser && ses.chooser.name === 'iPad' && ses.chooser.main === 'Tesla' && ses.me === null && ses.state.view === 'player', `its session: its own name there and the main screen’s (${JSON.stringify(ses.chooser)}), what plays, no phone of its own`);
  // Who the vehicle's own pages are for, asked by the device: only what is named in server.js chooserSession, whatever a source
  // holds; the vehicle's own answer is as it was, and with the cookie alone the device is nobody.
  {
    const src = await import('../lib/sources.js'), cfg = config.get().sources;
    config.update({ sources: [...(cfg || []), { id: 'abcd1234', kind: 'xtream', name: 'My TV', server: 'http://private.host.example:8080', username: 'someone', password: 'secret-pw' }] });
    const g = (await tab.req('GET', '/api/session?choose=watch')).body, full = (await car.req('GET', '/api/session')).body, bare = (await tab.req('GET', '/api/session')).body, text = JSON.stringify(g);
    config.update({ sources: cfg });
    const OK_KEYS = ['authed', 'role', 'version', 'chooser', 'sources', 'netflix', 'prime', 'appletv', ...[...WEB.keys()], 'games', 'pins', 'profile'], extra = Object.keys(g).filter(k => !OK_KEYS.includes(k));
    const mine = (g.sources || []).find(s => s.id === 'abcd1234'), theirs = (full.sources || []).find(s => s.id === 'abcd1234');
    ok(g.authed && g.chooser.name === 'iPad' && g.chooser.main === 'Tesla' && !extra.length && mine && mine.live && Object.keys(mine).every(k => ['id', 'kind', 'type', 'name', 'live'].includes(k)) && !/private\.host|someone|secret-pw|As"|friend|update"/.test(text),
      `the vehicle’s pages, for the device: what they need to be drawn (${Object.keys(g).join(', ')}), a source without its account or address${extra.length ? ` (EXTRA: ${extra.join(', ')})` : ''}`);
    ok(theirs && /someone on private\.host/.test(theirs.detail) && 'friendRequests' in full && !full.chooser && bare.authed === false && !bare.sources && src, '…the vehicle’s own answer is whole; the cookie alone gets a stranger’s');
  }
  // Picking: Play now reaches the vehicle, which says who chose (its Undo); the others watching hear it; Up Next says who.
  const evs = new AbortController(), er2 = await tab.req('GET', '/api/remote/events?choose=watch', null, { raw: true, signal: evs.signal });
  let rheard = '';
  const rreading = (async () => { try { const rd = er2.body.getReader(), dec = new TextDecoder(); for (;;) { const { value, done } = await rd.read(); if (done) return 'ended'; rheard += dec.decode(value); } } catch { return 'ended'; } })();
  const pl = await tab.req('POST', '/api/remote/cmd?choose=watch', { type: 'play', sk: 'plex', id: '77' });
  await wait(200);
  ok(pl.status === 204 && /event: cmd\ndata: \{"type":"play","sk":"plex","id":"77"\}/.test(carHeard.join('')) && /event: chosen\ndata: \{"by":"iPad"\}/.test(carHeard.join('')), 'Play now: the vehicle plays it and says “iPad chose …”');
  ok(/event: chosen\ndata: \{"by":"iPad"\}/.test(heard) && /event: chosen\ndata: \{"by":"iPad"\}/.test(rheard), '…the devices watching hear who chose, and so does a chooser browsing');
  const refusedCmds = []; for (const t of ['quality', 'sub', 'fav', 'kbtext', 'nav']) refusedCmds.push((await tab.req('POST', '/api/remote/cmd?choose=watch', { type: t, q: '720', subId: null, on: true, text: 'x', hash: '#/' })).status);
  ok(refusedCmds.every(s => s === 403), `…its commands are Choose’s: the main screen’s quality, subtitles, stars, the PC’s keyboard and pages refused (${refusedCmds.join(',')})`);
  // A security review (2026-12-10). `choose` comes off the query alone: a path holding “&choose=” is routed as it was checked
  // (here the watched route, which answers a body with no id “bad request”), not cut short to another; two of it are refused.
  const rw = await tab.req('POST', '/api/src/zz&choose=/watched?choose=watch', {});
  ok(rw.status === 400 && rw.body && rw.body.error === 'bad request', `a path with “&choose=” in it reaches the route it was checked as (${rw.status} “${rw.body && rw.body.error}”), not a shorter one`);
  const two = await tab.req('GET', '/api/remote/session?choose=watch&choose=watch'), twoPic = await tab.req('GET', '/api/src/plex/img?thumb=%2Fa&choose=watch&choose=x');
  ok(two.status === 400 && twoPic.status === 400, `…and \`choose\` given twice is refused (${two.status}, ${twoPic.status})`);
  // The device's cookie without `choose=watch`: its pictures only (as Browse loads them), never the remote itself.
  const bare = await tab.req('GET', '/api/remote/session'), bareCmd = await tab.req('POST', '/api/remote/cmd', { type: 'toggle' }), pic = await tab.req('GET', '/api/src/plex/img?thumb=%2Fa', null, { raw: true });
  ok(bare.status === 401 && bareCmd.status === 401 && ![401, 403].includes(pic.status), `at Choose, the cookie alone (a plain /remote.html in its browser): the remote refused (${bare.status}, ${bareCmd.status}); its pictures still load (${pic.status}: no Plex here)`);
  // A command's type is a string: ["play"] is refused (400), and nothing reaches the vehicle; the device's own route too.
  { const n = (carHeard.join('').match(/event: cmd\n/g) || []).length;
    const arr = await tab.req('POST', '/api/remote/cmd?choose=watch', { type: ['play'], sk: 'plex', id: '79' }), arrW = await tab.req('POST', '/api/watch/cmd', { type: ['toggle'] });
    await wait(150);
    ok(arr.status === 400 && arrW.status === 400 && (carHeard.join('').match(/event: cmd\n/g) || []).length === n, `a command typed ["play"] from a chooser, or ["toggle"] from the device’s own route: refused (${arr.status}, ${arrW.status}), nothing sent`); }
  // A game on the vehicle: a chooser may stop it, whoever started it (the owner's decision), naming it; not pause it. Stop names what it stops.
  { const stops = () => (carHeard.join('').match(/event: cmd\ndata: \{"type":"stop"/g) || []).length, n = stops();
    await car.req('POST', '/api/car/state', { car: CAR, state: { view: 'game', kind: 'pc', title: 'A game' } });
    await wait(100);
    const g = [await tab.req('POST', '/api/remote/cmd?choose=watch', { type: 'stop', view: 'game' }), await tab.req('POST', '/api/remote/cmd?choose=watch', { type: 'toggle' })];
    await car.req('POST', '/api/car/state', { car: CAR, state: { view: 'player', sk: 'plex', id: '42', title: 'A film', sub: 'Plex', thumb: '/api/src/plex/img?thumb=%2Flibrary%2Fmetadata%2F42%2Fthumb', state: 'playing', duration: 600, tracks: { subs: [{ id: 3, label: 'English' }], audio: [] }, sync: { t: 0.5, playing: true, rate: 1, at: Date.now() } } });
    await wait(100);
    const other = await tab.req('POST', '/api/remote/cmd?choose=watch', { type: 'stop', view: 'player', sk: 'plex', id: '41' }), none = await tab.req('POST', '/api/remote/cmd?choose=watch', { type: 'stop' });
    await wait(150);
    ok(g[0].status === 409 && g[1].status === 403 && other.status === 409 && none.status === 409 && stops() === n, `a game on the vehicle: a chooser’s Stop that doesn’t name it stops nothing, its pause refused (${g.map(x => x.status)}); a film: Stop naming another title, or nothing, stops nothing (${other.status}, ${none.status})`);
    const right = await tab.req('POST', '/api/remote/cmd?choose=watch', { type: 'stop', view: 'player', sk: 'plex', id: '42' });
    await wait(150);
    ok(right.status === 204 && stops() === n + 1, '…naming what plays, it stops it');
    await car.req('POST', '/api/car/state', { car: CAR, state: { view: 'game', kind: 'pc', title: 'A game' } }); await wait(100);
    const gs = []; for (const x of [{ kind: 'ps', title: 'A game' }, { kind: 'pc', title: 'Another' }, { kind: 'pc', title: 'A game' }]) gs.push((await tab.req('POST', '/api/remote/cmd?choose=watch', { type: 'stop', view: 'game', ...x })).status);
    await wait(150);
    ok(gs.join() === '409,409,204' && stops() === n + 2, `the game on the vehicle, named: stopped, one started there too; another kind or title stops nothing (${gs})`);
    await car.req('POST', '/api/car/state', { car: CAR, state: { view: 'player', sk: 'plex', id: '42', title: 'A film', sub: 'Plex', thumb: '/api/src/plex/img?thumb=%2Flibrary%2Fmetadata%2F42%2Fthumb', state: 'playing', duration: 600, tracks: { subs: [{ id: 3, label: 'English' }], audio: [] }, sync: { t: 0.5, playing: true, rate: 1, at: Date.now() } } }); await wait(100); }
  // Games: what a guest may start is listed (names and pictures, no PC), looked up again as it starts, and called what it is there.
  { const games = () => [...carHeard.join('').matchAll(/event: cmd\ndata: (\{"type":"game"[^\n]*)/g)].map(m => JSON.parse(m[1])), was = config.get().ps;
    config.update({ ps: { ...(was || {}), accountId: 'secret-account', consoles: [{ id: 'con1', name: 'PS5-123', ps5: true, ip: '192.168.1.77', regKey: 'secret-key', rpKey: 'secret-key' }] }, pcs: config.get().pcs });
    const l = await tab.req('GET', '/api/remote/games?choose=watch'), tabOn = (await tab.req('GET', '/api/session?choose=watch')).body.games, asCar = (await car.req('GET', '/api/remote/games')).status;
    const st = []; for (const x of [{ kind: 'pc', id: 'pc1:desktop' }, { kind: 'ps', id: 'nope' }, { kind: 'xbox', id: 'con1' }, { kind: 'constructor', id: 'con1' }, { kind: 'ps', id: 'con1', name: 'Words from the guest', where: 'x' }]) st.push((await tab.req('POST', '/api/remote/cmd?choose=watch', { type: 'game', ...x })).status);
    await wait(150);
    config.update({ ps: was });
    ok(l.status === 200 && JSON.stringify(l.body) === '{"consoles":[{"kind":"ps","id":"con1","name":"PS5","sub":"PlayStation"}],"rows":[]}' && tabOn === true && asCar === 403, `the games a guest may start: a console by its name, nothing of its address, keys or account (${JSON.stringify(l.body)})`);
    ok(st.join() === '403,403,403,403,204' && games().length === 1 && games()[0].id === 'con1' && games()[0].name === 'PS5' && !games()[0].where, `one on the list starts, by its name there; the PC’s desktop and anything unlisted refused (${st})`);
    const { shape } = await import('../lib/guestgames.js');
    const s = shape({ home: [{ id: 'a', name: 'Den', ps5: true }], psn: [{ id: 'b', name: 'PS5-9', remotePlay: true, home: false }, { id: 'c', name: 'x', remotePlay: false }, { id: 'd', name: 'Den', remotePlay: true, home: true }], xhome: [{ id: 'e', name: 'Series X', power: 'On' }],
      cloud: [{ id: 'G1', name: 'One', art: 'https://a.example/1', played: 5 }, { id: 'G2', name: 'Two', art: 'javascript:x' }], geforce: [{ id: 7, name: 'Seven', available: true, playable: 'PLAYABLE', art: 'https://a.example/7' }, { id: 8, name: 'Eight', available: false, playable: 'PLAYABLE' }] });
    ok(s.consoles.map(c => `${c.kind}:${c.id}:${c.name}`).join() === 'ps:a:Den,ps:psn:b:PS5,xhome:e:Series X' && s.rows.map(r => r.games.map(g => `${g.id} ${g.art}`)).flat().join() === 'G1 https://a.example/1?w=480,G2 ,7 https://a.example/7' && !/played|power/.test(JSON.stringify(s)),
      'the list, from each service: consoles that can be played, each once; cloud games that can be played now; names and pictures only'); }
  const qa = await tab.req('POST', '/api/remote/queue?choose=watch', { op: 'add', sk: 'plex', id: '78', title: 'Later' });
  ok(qa.status === 200 && qa.body.queue.find(x => x.id === '78').byName === 'iPad', 'Add to Up Next: on the vehicle’s Up Next, by “iPad”');
  await car.req('POST', '/api/car/queue', { car: CAR, op: 'clear' });
  // Choose taken back while browsing: its browsing ends at once, and the next request is refused.
  await at('watch');
  const ended = await Promise.race([rreading, wait(2000).then(() => 'open')]);
  ok(ended === 'ended' && /event: kicked\ndata: \{"why":"level"\}/.test(rheard), 'set back to Watch while browsing: its browsing ends at once, saying why');
  ok((await tab.req('GET', '/api/src/plex/home?choose=watch')).status === 403, '…and its next request is refused');
  evs.abort();
  // Rights above Watch end as a phone remote's do (a security review, 2026-12-10): a day after they were given, or (the person
  // keeps phones only while used) half an hour idle. Then it is at Watch: told, its browsing cut, the lists say so; still joined.
  {
    const entry = () => config.get().watchAlong.find(x => x.id === id);
    await at('choose');
    ok(entry().level === 'choose' && Date.now() - entry().raised < 5000, 'given Choose: its day starts now');
    const ev3 = new AbortController(), e3 = await tab.req('GET', '/api/remote/events?choose=watch', null, { raw: true, signal: ev3.signal });
    let h3 = '';
    const r3 = (async () => { try { const rd = e3.body.getReader(), dec = new TextDecoder(); for (;;) { const { value, done } = await rd.read(); if (done) return 'ended'; h3 += dec.decode(value); } } catch { return 'ended'; } })();
    await wait(150);
    entry().raised = Date.now() - 25 * 3600e3; // (a day and an hour ago)
    const late = await tab.req('GET', '/api/src/plex/home?choose=watch');
    const cut = await Promise.race([r3, wait(1500).then(() => 'open')]);
    await wait(150);
    const listed = (await car.req('GET', '/api/car/watchers')).body.devices.find(d => d.id === id).level;
    ok(late.status === 403 && cut === 'ended' && /event: kicked\ndata: \{"why":"level"\}/.test(h3) && lv().level === 'watch' && entry().level === 'watch' && listed === 'watch' && carHeard.join('').split('event: watchers').pop().includes(`"id":"${id}","name":"iPad","level":"watch"`),
      `a day after it was given Choose: refused (${late.status}), its browsing cut (${cut}), told it is at Watch (${lv().level}), and the vehicle’s lists say Watch (${listed})`);
    ok((await tab.req('GET', '/api/watch/session')).status === 200, '…it stays joined, watching');
    ev3.abort();
    remoteMod.setPhoneKeep(remoteMod.carWhoOf(CAR), 'idle');
    await at('control');
    entry().raised = Date.now() - 40 * 60e3; entry().acted = Date.now() - 31 * 60e3;
    const idle = await tab.req('POST', '/api/watch/cmd', { type: 'toggle' });
    await wait(100);
    ok(idle.status === 403 && lv().level === 'watch', `where its person keeps phones only while used: idle half an hour, its Control ends too (${idle.status}, ${lv().level})`);
    await at('control');
    const again = await tab.req('POST', '/api/watch/cmd', { type: 'toggle' });
    entry().raised = Date.now() - 40 * 60e3; // (given 40 minutes ago, but it acted just now: not idle)
    const busy = await tab.req('POST', '/api/watch/cmd', { type: 'toggle' });
    ok(again.status === 204 && busy.status === 204 && lv().level === 'control', `…raised again on the vehicle, it acts at once; one that keeps doing things keeps it (${again.status}, ${busy.status})`);
    remoteMod.setPhoneKeep(remoteMod.carWhoOf(CAR), 'day');
    await at('watch');
  }
  // A signed-in following screen at Choose: the same routes, as the main screen's person and profile.
  const fol = jar('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15');
  await fol.req('POST', '/api/login', { code: 'DEV' });
  const FOL = 'watch-test-fol-0001', fac = new AbortController();
  await fol.req('GET', `/api/car/events?car=${FOL}&screen=f1&rear=1&touch=1`, null, { raw: true, signal: fac.signal });
  await fol.req('POST', '/api/car/state', { car: FOL, state: { view: 'browse' } });
  await fol.req('POST', '/api/car/follow-ask', { car: FOL, lead: CAR });
  await car.req('POST', '/api/car/follow-answer', { car: CAR, id: FOL, allow: true });
  await wait(150);
  // A follower's picture that ran dry is told to its main screen, whatever its level, and to no other.
  { const dry = () => (carHeard.join('').match(/event: dry\n/g) || []).length, n0 = dry();
    const a = (await fol.req('POST', '/api/car/follow', { car: FOL, dry: true })).status; await wait(100); const n1 = dry();
    const b = (await tab.req('POST', '/api/watch/cmd', { type: 'dry' })).status; await wait(100); const n2 = dry();
    const c = (await car.req('POST', '/api/car/follow', { car: CAR, dry: true })).status; await wait(100);
    ok(a === 204 && b === 204 && c === 204 && n1 === n0 + 1 && n2 === n0 + 2 && dry() === n2 && remoteMod.leadOf(FOL) === CAR, `a following screen and a device that ran dry each tell the main screen; it still follows (${[a, b, c, n1 - n0, n2 - n1]})`); }
  // A device joined from a screen that itself follows: Choose stays capped (Watch there, as phase 1 had it); on a following
  // screen's own (not a main screen), at most Control.
  { const dv = { id: 'x', car: FOL, who: { uid: 'owner' }, level: 'choose' };
    ok(remoteMod.leadOf(FOL) === CAR && watch.levelNow(dv).level === 'watch' && (() => { try { watch.chooser(dv); return false; } catch (e) { return e.status === 403; } })(), 'a device joined at Choose from a screen that is only following: acts at Watch, and can’t browse to choose'); }
  const fs0 = (await fol.req('GET', `/api/remote/session?choose=${FOL}`)).status;
  await car.req('POST', '/api/car/followers/level', { car: CAR, id: FOL, level: 'control' });
  const fs1 = (await fol.req('GET', `/api/src/plex/home?choose=${FOL}`)).status;
  await car.req('POST', '/api/car/followers/level', { car: CAR, id: FOL, level: 'choose' });
  const fsess = await fol.req('GET', `/api/remote/session?choose=${FOL}`);
  ok(fs0 === 403 && fs1 === 403 && fsess.status === 200 && fsess.body.chooser.main === 'Tesla', `a signed-in following screen: refused at Watch and Control (${fs0}, ${fs1}), let through at Choose, for the screen it follows`);
  svc.enabled = () => { seen = whoMod.ctx(); return false; };
  seen = null; remoteMod.setCarWho(CAR, { role: 'owner', uid: 'owner', profile: 'kids' });
  await fol.req('GET', `/api/src/${svc.id}/home?choose=${FOL}`);
  svc.enabled = was;
  ok(seen && seen.profile === 'kids', `…acting as the main screen’s person and profile, not its own sign-in’s (${seen && seen.profile})`);
  ok((await jar().req('GET', `/api/remote/session?choose=${FOL}`)).status === 401 && (await tab.req('GET', `/api/remote/session?choose=${FOL}`)).status === 401, '…its screen’s id is nothing without its sign-in (a stranger, or the device’s cookie: 401)');
  ok((await fol.req('GET', `/api/remote/session?choose=${CAR}`)).status >= 400, '…nor names another screen it doesn’t follow from');
  // ---- What follows a main screen is that screen's alone (a security review, 2026-12-10) ----
  // A following screen is a sign-in of the same account: it can name the main screen's id (it is told it), but it never
  // manages it. Each of these was let through before, for any screen of the account.
  {
    await car.req('POST', '/api/car/followers/level', { car: CAR, id: FOL, level: 'watch' });
    const qn = remoteMod.queueOf(CAR).length;
    const tries = [
      ['raises itself', () => fol.req('POST', '/api/car/followers/level', { car: CAR, id: FOL, level: 'choose' })],
      ['makes a Choose code for the main screen', () => fol.req('POST', '/api/car/watch-code', { car: CAR, level: 'choose' })],
      ['raises the main screen’s device', () => fol.req('POST', '/api/car/watchers/level', { car: CAR, id, level: 'choose' })],
      ['…naming itself as the screen', () => fol.req('POST', '/api/car/watchers/level', { car: FOL, id, level: 'choose' })],
      ['renames itself there', () => fol.req('POST', '/api/car/followers/name', { car: CAR, id: FOL, name: 'Boss' })],
      ['points at itself there', () => fol.req('POST', '/api/car/followers/point', { car: CAR, id: FOL })],
      ['renames the device', () => fol.req('POST', '/api/car/watchers/name', { car: CAR, id, name: 'Mine' })],
      ['points at the device', () => fol.req('POST', '/api/car/watchers/point', { car: CAR, id })],
      ['allows itself', () => fol.req('POST', '/api/car/follow-answer', { car: CAR, id: FOL, allow: true })],
      ['makes a phone code for the main screen', () => fol.req('POST', '/api/car/remote-code', { car: CAR })],
      ['adds to its Up Next', () => fol.req('POST', '/api/car/queue', { car: CAR, op: 'add', sk: 'plex', id: '5', title: 'Mine' })],
      ['reads its list of followers', () => fol.req('GET', `/api/car/followers?car=${CAR}`)],
      ['stops a follower', () => fol.req('POST', '/api/car/followers/stop', { car: CAR, id: FOL })],
      ['removes the device', () => fol.req('POST', '/api/car/watchers/remove', { car: CAR, id })],
      ['removes a follower', () => fol.req('POST', '/api/car/followers/remove', { car: CAR, id: FOL })],
    ];
    const got = []; for (const [what, f] of tries) got.push([what, (await f()).status]);
    const dev = (await car.req('GET', '/api/car/watchers')).body.devices.find(d => d.id === id);
    ok(got.every(([, s]) => s === 403) && remoteMod.levelOf(CAR, FOL) === 'watch' && dev && dev.level === 'watch' && dev.name === 'iPad' && remoteMod.queueOf(CAR).length === qn && remoteMod.mayFollow(CAR, FOL),
      `a following screen at Watch, naming the main screen it follows: each refused, and nothing changed (${got.filter(([, s]) => s !== 403).map(([w, s]) => `${w}: ${s}`).join('; ') || got.map(([, s]) => s).join(',')})`);
    // Opening the main screen's own events under its id (to pass as it): told it is taken, as a second tab is; still nothing.
    const ac = new AbortController(), er = await fol.req('GET', `/api/car/events?car=${CAR}`, null, { raw: true, signal: ac.signal });
    let said = '';
    const t = setTimeout(() => ac.abort(), 600);
    try { const rd = er.body.getReader(), dec = new TextDecoder(); for (;;) { const { value, done } = await rd.read(); if (done) break; said += dec.decode(value); if (said.includes('event: busy')) break; } } catch {}
    clearTimeout(t); ac.abort();
    ok(/event: busy/.test(said) && (await fol.req('POST', '/api/car/followers/level', { car: CAR, id: FOL, level: 'choose' })).status === 403, 'opening the main screen’s events under its id: told it is taken (busy), and it still manages nothing there');
    // What stays: its own codes and phones, for itself; the main screen sets its level.
    const own = [(await fol.req('POST', '/api/car/watch-code', { car: FOL })).status, (await fol.req('POST', '/api/car/remote-code', { car: FOL })).status, (await fol.req('GET', `/api/car/followers?car=${FOL}`)).status];
    ok(own.every(s => s === 200), `…its own watch-along code, phone code and list, from itself: as before (${own.join(',')})`);
    ok((await car.req('POST', '/api/car/followers/level', { car: CAR, id: FOL, level: 'choose' })).status === 200 && remoteMod.levelOf(CAR, FOL) === 'choose', 'the main screen sets its level, as before');
    // `choose=<a screen>`: only a screen this sign-in has open. Another following screen of the account at Choose isn't one.
    const fol2 = jar('Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) Safari');
    await fol2.req('POST', '/api/login', { code: 'DEV' });
    const FOL2 = 'watch-test-fol-0002', f2 = new AbortController();
    await fol2.req('GET', `/api/car/events?car=${FOL2}&screen=f2&rear=1&touch=1`, null, { raw: true, signal: f2.signal });
    await fol2.req('POST', '/api/car/state', { car: FOL2, state: { view: 'browse' } });
    await fol2.req('POST', '/api/car/follow-ask', { car: FOL2, lead: CAR });
    await car.req('POST', '/api/car/follow-answer', { car: CAR, id: FOL2, allow: true });
    await car.req('POST', '/api/car/followers/level', { car: CAR, id: FOL2, level: 'choose' });
    await wait(150);
    const own2 = await fol2.req('GET', `/api/remote/session?choose=${FOL2}`), named = await fol.req('GET', `/api/remote/session?choose=${FOL2}`);
    const U = 'watch-test-nobody-0001', un = await fol.req('GET', `/api/remote/session?choose=${U}`);
    ok(own2.status === 200 && named.status === 403 && un.status === 403 && remoteMod.carWhoOf(U) === null, `naming another screen of the account at Choose: refused (${named.status}; that screen itself ${own2.status}); an id nobody opened: refused (${un.status}) and not claimed`);
    // …nor acts with that screen's level: Play for everyone, or taking a one-player service for everyone, as it.
    await car.req('POST', '/api/car/followers/level', { car: CAR, id: FOL, level: 'watch' });
    const cmds = () => (carHeard.join('').match(/event: cmd\n/g) || []).length, n0 = cmds();
    const asSib = [await fol.req('POST', '/api/car/front', { car: FOL2, type: 'play', sk: 'plex', id: '80' }), await fol.req('POST', '/api/car/take', { car: FOL2, sk: 'netflix', everyone: true, title: 'x' })];
    const ownW = await fol.req('POST', '/api/car/front', { car: FOL, type: 'play', sk: 'plex', id: '80' });
    await wait(150);
    ok(asSib.every(x => x.status === 403) && ownW.status === 403 && cmds() === n0, `a following screen at Watch naming another at Choose, to play for everyone as it: refused (${asSib.map(x => x.status)}), as its own is (${ownW.status}); nothing reaches the vehicle`);
    // The routes that review left account-wide, bound since (2026-12-10): each names the calling screen, this sign-in's own. `fol`
    // (another sign-in of the account) names FOL2 (allowed, following) or the main screen; FOL2's own sign-in, and the main
    // screen's, are let through. (Another person naming a screen: test/friends-test.mjs.)
    {
      const { EventEmitter } = await import('node:events');
      const stateWas = JSON.stringify(remoteMod.stateOf(CAR)), followed = remoteMod.leadOf(FOL2) === CAR;
      const ac = new AbortController(), raw = async (j, p) => (await j.req('GET', p, null, { raw: true, signal: ac.signal })).status;
      const other = [
        ['reports as the main screen', (await fol.req('POST', '/api/car/state', { car: CAR, state: { view: 'browse' } })).status],
        ['reports as the other follower', (await fol.req('POST', '/api/car/state', { car: FOL2, state: { view: 'browse' } })).status],
        ['reads its stream', await raw(fol, `/api/car/mirror?car=${FOL2}&t=0`)],
        ['unfollows it', (await fol.req('POST', '/api/car/follow', { car: FOL2, on: false })).status],
        ['reads its picker’s list', (await fol.req('GET', `/api/car/mains?car=${FOL2}`)).status],
        ['reads a still as it', await raw(fol, `/api/car/still?car=${FOL2}&lead=${CAR}`)],
        ['cancels its ask', (await fol.req('POST', '/api/car/follow-ask', { car: FOL2, lead: CAR, cancel: true })).status],
        ['claims as the main screen', (await fol.req('POST', '/api/car/take', { car: CAR, sk: 'plex' })).status],
      ];
      ok(followed && other.every(([, s]) => s === 403) && JSON.stringify(remoteMod.stateOf(CAR)) === stateWas && remoteMod.leadOf(FOL2) === CAR,
        `another sign-in of the account naming a screen it didn’t open: each refused, nothing changed (${other.map(([w, s]) => `${w} ${s}`).join('; ')})`);
      // The game's watch socket: a game on the main screen (a stand-in for its game socket); watched as FOL2, by FOL2 alone.
      const game = Object.assign(new EventEmitter(), { send() {} });
      whoMod.run(whoMod.make('owner', 'owner', null), () => mirror.tapGame(CAR, game));
      const sockAs = (j, id) => new Promise(res => {
        const ws = new WebSocket(`ws://127.0.0.1:${PORT}/api/games/watch?car=${id}`, { headers: { Cookie: j.cookie(), Origin: BASE } });
        ws.on('close', (code) => res(`closed ${code}`)); ws.on('unexpected-response', (q, s) => res(String(s.statusCode))); ws.on('error', () => {});
        setTimeout(() => { if (ws.readyState === 1) { res('watching'); ws.close(); } }, 400);
      });
      const gOther = await sockAs(fol, FOL2), gOwn = await sockAs(fol2, FOL2);
      game.emit('close');
      ok(gOther === 'closed 4004' && gOwn === 'watching', `the main screen’s game, watched naming FOL2: from another sign-in refused (${gOther}); from its own, watched (${gOwn})`);
      const own = [
        ['its report', (await fol.req('POST', '/api/car/state', { car: FOL, state: { view: 'browse' } })).status, (s) => s === 204],
        ['the picker’s list', (await fol2.req('GET', `/api/car/mains?car=${FOL2}`)).status, (s) => s === 200],
        ['a still', await raw(fol2, `/api/car/still?car=${FOL2}&lead=${CAR}`), (s) => s !== 403],
        ['its stream', await raw(fol2, `/api/car/mirror?car=${FOL2}&t=0`), (s) => s !== 403],
        ['asking', (await fol2.req('POST', '/api/car/follow-ask', { car: FOL2, lead: CAR })).status, (s) => s === 200],
        ['a one-player claim', (await car.req('POST', '/api/car/take', { car: CAR, sk: 'plex' })).status, (s) => s === 200],
        ['on its own', (await fol2.req('POST', '/api/car/follow', { car: FOL2, on: false })).status, (s) => s === 204],
      ];
      ac.abort();
      ok(own.every(([, s, good]) => good(s)) && remoteMod.leadOf(FOL2) === null, `…each screen’s own: let through (${own.map(([w, s]) => `${w} ${s}`).join('; ')})`);
    }
    await car.req('POST', '/api/car/followers/remove', { car: CAR, id: FOL2 });
    f2.abort();
    await fol2.req('POST', '/api/logout', {});
  }
  await car.req('POST', '/api/car/followers/remove', { car: CAR, id: FOL });
  fac.abort();
  await fol.req('GET', `/api/car/mains?car=${CAR}`); // (its sign-in names the main screen's id: refused since 2026-12-10, and before that kept on its list of ids it named)
  await fol.req('POST', '/api/logout', {});
  ok(remoteMod.roleOf(CAR) === 'main' && remoteMod.boundSid(CAR), 'the following screen signs out: the main screen, whose id it had named, stays on and its own (only its own sign-in’s screens are signed out)');
}
// ---- Names: two of a kind numbered, each told its own, "which one is that?", renamed ------------------------------------
{
  const devs = () => car.req('GET', '/api/car/watchers').then(x => x.body.devices);
  const a = (await devs()).find(d => d.name === 'iPad'), b = (await devs()).find(d => d.name === 'iPad 2');
  ok(a && b, 'two iPads by code: “iPad” and “iPad 2”');
  const lv = () => JSON.parse((heard.split('event: level\ndata: ').pop() || '').split('\n')[0] || '{}');
  ok(lv().me === 'iPad', `each is told the name the vehicle knows it by (${lv().me})`);
  const kn = await mk();
  const as = (await jar('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari').req('GET', `/api/watch/join/${kn.code}?touch=1`)).body.as;
  const asMine = (await tab.req('GET', `/api/watch/join/${kn.code}?touch=1`)).body.as;
  ok(as === 'iPad 3' && asMine === 'iPad', `the join card says the name it will have: a third iPad “${as}”, one joining again its own (“${asMine}”)`);
  // Its events, to see that pointing at one reaches that one alone.
  const ev4 = new AbortController(), r4 = await tab4.req('GET', '/api/watch/events', null, { raw: true, signal: ev4.signal });
  let heard4 = '';
  (async () => { try { const rd = r4.body.getReader(), dec = new TextDecoder(); for (;;) { const { value, done } = await rd.read(); if (done) return; heard4 += dec.decode(value); } } catch {} })();
  await wait(200);
  ok(/"me":"iPad 2"/.test(heard4), '…the second is told “iPad 2”');
  const p = await car.req('POST', '/api/car/watchers/point', { car: CAR, id: a.id });
  await wait(200);
  ok(p.status === 204 && /event: point\ndata: \{"name":"iPad"\}/.test(heard) && !/event: point/.test(heard4), `pointing at “iPad” reaches the iPad alone (${p.status}; the other heard ${/event: point/.test(heard4) ? 'it too' : 'nothing'})`);
  await car.req('POST', '/api/car/watchers/point', { car: CAR, id: b.id });
  await wait(200);
  ok(/event: point\ndata: \{"name":"iPad 2"\}/.test(heard4) && (heard.match(/event: point/g) || []).length === 1, '…and at “iPad 2”, the other alone');
  const offId = (await devs()).find(d => d.name === 'Tablet').id;
  const pOff = await car.req('POST', '/api/car/watchers/point', { car: CAR, id: offId });
  ok(pOff.status === 409 && pOff.body.code === 'NOT_ON', `…one whose page isn’t open: “${pOff.body && pOff.body.error}”`);
  ok((await car.req('POST', '/api/car/watchers/point', { car: CAR, id: 'nobody' })).status === 404, '…one that isn’t this person’s: refused');
  const forged = [await tab.req('POST', '/api/car/watchers/point', { car: CAR, id: b.id }), await tab.req('POST', '/api/car/watchers/name', { car: CAR, id: b.id, name: 'Mine now' }), await tab.req('POST', '/api/car/followers/point', { car: CAR, id: CAR })];
  await wait(150);
  ok(forged.every(x => x.status === 401) && (heard4.match(/event: point/g) || []).length === 1 && (await devs()).find(d => d.id === b.id).name === 'iPad 2', `from a device’s own cookie, pointing and renaming are refused (${forged.map(x => x.status).join(',')}), and nothing happens`);
  // Renamed on the vehicle: kept, told to the device and the lists, sanitised and limited as a screen's name, never numbered.
  const rn = await car.req('POST', '/api/car/watchers/name', { car: CAR, id: b.id, name: '  Back <b>seat</b>\u0007 left with a very long name indeed  ' });
  await wait(300);
  ok(rn.status === 200 && rn.body.name === 'Back bseat/b left with a very' && rn.body.name.length <= 30, `renamed: angle brackets and control characters out, 30 characters at most (“${rn.body && rn.body.name}”)`);
  ok(new RegExp(`"me":"${rn.body.name}"`).test(heard4) && carHeard.join('').includes(`"name":"${rn.body.name}"`) && (await devs()).find(d => d.id === b.id).name === rn.body.name, '…the device and the vehicle’s lists have it at once');
  await wait(1100);
  const disk = (JSON.parse(fs.readFileSync(path.join(dir, 'tesflix.json'), 'utf8')).watchAlong || []).find(x => x.id === b.id) || {};
  ok(disk.name === rn.body.name && disk.named === true, '…kept on its entry, marked renamed (it is never numbered)');
  const taken = await car.req('POST', '/api/car/watchers/name', { car: CAR, id: b.id, name: 'ipad' });
  ok(taken.status === 409 && taken.body.code === 'NAME_TAKEN', `a name another has is refused: “${taken.body && taken.body.error}”`);
  ok((await car.req('POST', '/api/car/watchers/name', { car: CAR, id: b.id, name: ' <> ' })).status === 400, '…and an empty one');
  ok((await car.req('POST', '/api/car/followers/name', { car: CAR, id: CAR, name: 'X' })).status === 404 && (await car.req('POST', '/api/car/followers/point', { car: CAR, id: CAR })).status === 404, 'a screen isn’t its own follower: pointing at or renaming itself that way is refused');
  // Names from before this rule that match: the newer one is numbered, once (lib/watch.js distinct).
  const entry = config.get().watchAlong.find(x => x.id === b.id);
  entry.name = 'iPad'; delete entry.named;
  entry.created = config.get().watchAlong.find(x => x.id === a.id).created + 1000; // (the newer of the two, whatever the clock did between their joins: it was seen stepping back in a container)
  const fixed = (await devs()).find(d => d.id === b.id).name, again = (await devs()).find(d => d.id === b.id).name;
  ok(fixed === 'iPad 2' && again === 'iPad 2' && (await devs()).find(d => d.id === a.id).name === 'iPad', `two named alike: the newer is numbered (“${fixed}”), the older keeps its name, and it stays so`);
  ev4.abort();
}
// The picture: from the splitter, as a rear screen has it (a stand-in stream, kept as lib/mirror.js keeps one).
const piece = (n) => Buffer.alloc(n, 7);
mirror._pipes.set(CAR, [{ id: 999, car: CAR, headers: { 'content-type': 'video/mp4' }, init: [piece(16)], frags: [{ seq: 0, t0: 0, t1: 1, keyAt: 0, buf: piece(1000) }], seq0: 0, nextSeq: 1, bytes: 1000, video: true, ended: false, readers: new Set() }]);
const pic = new AbortController();
const mr = await tab.req('GET', '/api/watch/mirror?t=0.5', null, { raw: true, signal: pic.signal });
ok(mr.status === 200, 'the device gets the vehicle’s own stream');
let got = 0;
const picReading = (async () => { try { const rd = mr.body.getReader(); for (;;) { const { value, done } = await rd.read(); if (done) return 'ended'; got += value.length; } } catch { return 'ended'; } })();
await wait(200);
ok(got === 1016, `…from its start and keyframe (${got} bytes)`);
// A device of another person, or a stranger, never gets it.
ok((await jar().req('GET', '/api/watch/mirror?t=0.5')).status === 401, 'without the cookie: refused');
ok((await jar().req('GET', `/api/car/mirror?car=${CAR}&t=0.5`, null, { headers: { Cookie: `tc_watch=${token}` } })).status === 401, 'with it, the rear screen’s own address: refused');
ok((await jar().req('GET', `/api/car/mirror?car=${CAR}&kind=audio&item=spotify%2Ftr.x&t=0.5`, null, { headers: { Cookie: `tc_watch=${token}` } })).status === 401, '…nor a song’s sound from it (a Spotify song’s, say)');
{ const t0 = Date.now(), r = await car.req('GET', `/api/car/mirror?car=${CAR}&kind=audio&item=spotify%2Ftr.x&t=0.5`); ok(r.status === 409 && r.body.code === 'NOT_FOLLOWING' && Date.now() - t0 < 1000, `a screen of the vehicle’s own that follows nothing: no song’s sound, at once (${r.status})`); }

// ---- Its sound (stage 3) -------------------------------------------------------------------------------------------
// A film's sound is in the picture's own stream (above: the device has it already, decoded once its slider is touched).
// A song's: GET /api/watch/mirror?kind=audio&key=, the song its screen plays now, named by the key it was told.
const viewNow = () => JSON.parse(heard.split('event: state\ndata: ').pop().split('\n')[0]);
let songReading = null;
{
  const r0 = await tab.req('GET', `/api/watch/mirror?kind=audio&key=${viewNow().key}&t=0.5`);
  ok(r0.status === 409 && r0.body.code === 'NOT_PLAYING', `a film playing: no song’s sound, even naming the film (${r0.status}; its sound comes with its picture)`);
  // Stand-in song streams, kept as lib/mirror.js keeps one (sound only): the song playing, and the next one already arriving
  // for a gapless start (newer in the splitter).
  const song = (id, item, n) => ({ id, car: CAR, item, headers: { 'content-type': 'audio/mp4' }, init: [piece(16)], frags: [{ seq: 0, t0: 0, t1: 1, keyAt: 0, buf: piece(n) }], seq0: 0, nextSeq: 1, bytes: n, video: false, audio: true, ended: false, readers: new Set() });
  mirror._pipes.set(CAR, [mirror._pipes.get(CAR)[0], song(997, 'plex/s9', 500), song(998, 'plex/s10', 700)]);
  const at = Date.now();
  await car.req('POST', '/api/car/state', { car: CAR, state: { view: 'music', sk: 'plex', id: 's9', title: 'Song 9', artist: 'An artist', state: 'playing', time: 0.5, duration: 200, i: 0, queue: [{ title: 'Song 9', artist: 'An artist', duration: 200 }], sync: { t: 0.5, playing: true, rate: 1, at, n: 3, cut: at - 5 } } });
  await wait(300);
  const v = viewNow();
  ok(v.view === 'music' && v.sync && v.sync.t === 0.5 && v.sync.playing === true && v.sync.at === at && v.sync.n === 3 && Object.values(v.sync).every(x => typeof x === 'number' || typeof x === 'boolean'), `music: the device is told the vehicle’s place on its song’s stream, numbers only (${JSON.stringify(v.sync)})`);
  const ac = new AbortController();
  const sr = await tab.req('GET', `/api/watch/mirror?kind=audio&key=${v.key}&t=0.5`, null, { raw: true, signal: ac.signal });
  let got2 = 0;
  songReading = (async () => { try { const rd = sr.body.getReader(); for (;;) { const { value, done } = await rd.read(); if (done) return 'ended'; got2 += value.length; } } catch { return 'ended'; } })();
  await wait(200);
  ok(sr.status === 200 && got2 === 516, `the device gets the sound of the song its screen plays, from the splitter (${sr.status}, ${got2} bytes: that song’s, not the next one arriving)`);
  const refusals = [
    ['without the cookie', (await jar().req('GET', `/api/watch/mirror?kind=audio&key=${v.key}&t=0.5`)).status, 401],
    ['naming another song (a key it wasn’t told)', (await tab.req('GET', '/api/watch/mirror?kind=audio&key=AAAAAAAAAA&t=0.5')).body.code, 'OTHER_TITLE'],
    ['naming an item, the next song’s', (await tab.req('GET', '/api/watch/mirror?kind=audio&item=plex%2Fs10&t=0.5')).body.code, 'OTHER_TITLE'],
    ['naming another screen', (await tab.req('GET', `/api/watch/mirror?kind=audio&key=${v.key}&car=watch-test-other-0001&t=0.5`, null, { raw: true, signal: ac.signal })).status, 200],
  ];
  ok(refusals.every(([, got, want]) => got === want), `…refused without the cookie, or for a song its screen isn’t playing; a screen named is ignored (its own song still) (${refusals.map(([w, g]) => `${w}: ${g}`).join('; ')})`);
  // Another screen, or another person's: the device's screen is its own entry's, and its person's (no request names one).
  const dv = watch.deviceOf({ headers: { cookie: `tc_watch=${tab.c.get('tc_watch')}` } });
  const refusedFor = (d) => { try { watch.soundOf(d, v.key); return 'given'; } catch (err) { return err.code; } };
  ok(refusedFor({ ...dv, car: 'watch-test-other-0001' }) === 'NOT_PLAYING' && refusedFor({ ...dv, who: { ...dv.who, uid: 'someone-else' } }) === 'NOT_PLAYING' && refusedFor(dv) === 'given',
    '…for another screen, or the same screen as another person’s device: nothing (watch.soundOf); for its own: its song');
  // The song changes while the device waits for one not yet in the splitter (a Spotify song's comes with its first sound): refused then, not served the old one.
  await car.req('POST', '/api/car/state', { car: CAR, state: { view: 'music', sk: 'plex', id: 's11', title: 'Song 11', artist: 'An artist', state: 'playing', time: 0, duration: 200, sync: { t: 0, playing: true, rate: 1, at: Date.now() } } });
  await wait(200);
  const k11 = viewNow().key, t0 = Date.now();
  const waiting = tab.req('GET', `/api/watch/mirror?kind=audio&key=${k11}&t=0`);
  await wait(400);
  await car.req('POST', '/api/car/state', { car: CAR, state: { view: 'music', sk: 'plex', id: 's9', title: 'Song 9', artist: 'An artist', state: 'playing', time: 0.5, duration: 200, sync: { t: 0.5, playing: true, rate: 1, at: Date.now() } } });
  const w = await waiting;
  ok(w.status === 409 && w.body.code === 'OTHER_TITLE' && Date.now() - t0 < 5500, `waiting for a song’s stream, the vehicle moves on: refused at once, not given the song before (${w.status} ${w.body && w.body.code}, ${Date.now() - t0} ms)`);
  ok(watch.allowed('GET', '/api/watch/mirror') && !watch.allowed('GET', '/api/watch/sound') && !watch.allowed('GET', '/api/car/mirror'), '…the same mirror route as the picture: nothing added to the device’s allow-list');
}

// ---- Removing it ---------------------------------------------------------------------------------------------
const tabId = (await car.req('GET', '/api/car/watchers')).body.devices.find(d => d.name === 'iPad').id;
const t0 = Date.now();
ok((await car.req('POST', '/api/car/watchers/remove', { car: CAR, id: tabId })).status === 200, 'the vehicle removes the iPad');
const [e1, p1, s1] = await Promise.all([Promise.race([reading, wait(2000).then(() => 'open')]), Promise.race([picReading, wait(2000).then(() => 'open')]), Promise.race([songReading, wait(2000).then(() => 'open')])]);
ok(e1 === 'ended' && p1 === 'ended' && s1 === 'ended' && /event: kicked/.test(heard), `its event stream, its picture and its song’s sound end at once (${Date.now() - t0} ms; events ${e1}, picture ${p1}, sound ${s1}${/event: kicked/.test(heard) ? ', told it was removed' : ''})`);
ok((await tab.req('GET', '/api/watch/session')).status === 401 && (await tab.req('GET', '/api/watch/mirror?t=0.5')).status === 401 && (await tab.req('GET', '/api/watch/mirror?kind=audio&key=x&t=0.5')).status === 401, '…and its cookie gets nothing after, a song’s sound included');
events.abort(); pic.abort();
// A browser signed in as the same person joining by code too: its screens are noted on the device (from its sign-in), so
// the main screen's lists show the two as one. A browser with no sign-in notes none.
{
  const kk = await mk();
  const r2 = await car.req('POST', `/api/watch/join/${kk.code}`, {});
  const both = (await car.req('GET', '/api/car/watchers')).body.devices.find(d => d.screens && d.screens.length);
  ok(r2.status === 200 && both && both.screens.includes(CAR) && (await car.req('GET', '/api/car/watchers')).body.devices.filter(d => d.screens && d.screens.length).length === 1, `a signed-in browser joining is linked to its own screens (${both && both.screens.join()}); the others to none`);
  ok(both && both.name === 'Tesla', `…and has its screen’s name, not a number of its own (“${both && both.name}”)`);
  await car.req('POST', '/api/car/watchers/remove', { car: CAR, id: both.id });
  // A name freed by a removed device is free for a new one; the others keep theirs.
  const kf = await mk(), nf = await jar('Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) Safari').req('POST', `/api/watch/join/${kf.code}`, {});
  const names = (await car.req('GET', '/api/car/watchers')).body.devices.map(d => d.name).sort().join();
  ok(nf.body.name === 'iPad' && names.includes('iPad 2'), `the iPad removed, a new iPad is “${nf.body.name}”; “iPad 2” stays (${names})`);
  await car.req('POST', '/api/car/watchers/remove', { car: CAR, id: (await car.req('GET', '/api/car/watchers')).body.devices.find(d => d.name === 'iPad').id });
}

// ---- Every route, with only a watch-along cookie ------------------------------------------------------------------
k = await mk();
const dev = jar('Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)');
ok((await dev.req('POST', `/api/watch/join/${k.code}`, {})).status === 200, 'a device for the walk');
const routes = [];
for (const layer of app.router.stack) {
  if (!layer.route) continue;
  for (const p of [].concat(layer.route.path)) for (const m of Object.keys(layer.route.methods)) if (m !== '_all') routes.push([m.toUpperCase(), p]);
}
const sample = (p) => p.replace(/\*(\w+)/g, 'x').replace(/[{}]/g, '').replace(/:(\w+)/g, (_, n) => (n === 'code' ? 'ZZZZ2222' : n === 'sk' || n === 'source' ? 'plex' : '1'));
// No sign-in needed for these, for anyone: the sign-in screen, codes from the vehicle, the PC app's own token, pages.
const PUBLIC = new Set([
  'GET /', 'GET /index.html', 'GET /connect.html', 'GET /remote.html', 'GET /signin.html', 'GET /pc', 'GET /psn.html', 'GET /spotify.html', 'GET /tv', 'GET /stremio', 'GET /netflix.html', 'GET /web.html', 'GET /admin', 'GET /admin.html', 'GET /watch', 'GET /watch.html',
  'GET /pc/TesFlixSetup.exe', 'GET /pc/TesCastSetup.exe', 'GET /gfn-ads', 'GET /gfn-ads.js', 'GET /gfn-ads.css', 'GET /remote.webmanifest', 'GET /healthz',
  'POST /api/login', 'POST /api/logout', 'GET /api/session', 'GET /api/signin-art', 'GET /api/signin-art/:i',
  'POST /api/auth/device', 'GET /api/auth/device/:code', 'GET /api/auth/device/:code/info', 'POST /api/auth/device/:code/plex/start', 'POST /api/auth/device/:code/plex/check',
  'GET /api/card-art/:t', 'POST /api/remote/join/:code', 'POST /api/remote/leave',
  'GET /api/watch/join/:code', 'GET /api/watch/join/:code/art', 'POST /api/watch/join/:code',
  'GET /api/brand', 'GET /brand/logo', 'GET /invite', 'GET /invite.html', 'POST /api/invite', 'POST /api/invite/plex/start', 'POST /api/invite/plex/check', // (an invite's own page: its link's token is the permission, lib/invites.js)
]);
const isPair = (p) => /^\/api\/(pair\/|spotify\/signin\/|netflix\/signin\/|pc\/|games\/pc\/link|_relay|_guard)|^\/_(relay|guard)\//.test(p);
const out = { allowed: [], refused: [], public: [], bad: [] };
for (const [m, p] of routes) {
  const url = sample(p), key = `${m} ${p}`;
  if (key === 'POST /api/watch/leave') { out.allowed.push(key); continue; } // (asked at the end: it removes the device)
  if (/^\/api\/watch\/(events|mirror|view)$/.test(p) || p === '/api/car/events') { // (streams: the answer's status is all that is looked at)
    const ac = new AbortController(); const st = (await dev.req(m, url, null, { raw: true, signal: ac.signal }).catch(() => ({ status: 0 }))).status; ac.abort();
    (watch.allowed(m, url) ? (st < 400 || st === 409 ? out.allowed : out.bad) : st === 401 || st === 403 ? out.refused : out.bad).push(`${key} ${st}`);
    continue;
  }
  pairing.resetMisses();
  const withIt = (await dev.req(m, url, m === 'GET' ? null : key === 'POST /api/watch/cmd' ? { type: 'toggle' } : {}, { raw: true }).catch(() => ({ status: 0 }))).status; // (a command with no type is refused as malformed, 400: this one is a real one, refused at Watch)
  if (watch.allowed(m, url)) { (withIt < 400 || withIt === 404 || withIt === 409 || (key === 'POST /api/watch/cmd' && withIt === 403) ? out.allowed : out.bad).push(`${key} ${withIt}`); continue; }
  if ([401, 403].includes(withIt)) { out.refused.push(key); continue; }
  pairing.resetMisses();
  const without = (await jar().req(m, url, m === 'GET' ? null : {}, { raw: true }).catch(() => ({ status: 0 }))).status;
  if (withIt === without && (PUBLIC.has(key) || isPair(p))) out.public.push(key);
  else out.bad.push(`${key} (with the watch cookie ${withIt}, with none ${without})`);
}
pairing.resetMisses();
ok(out.bad.length === 0, `${routes.length} routes: ${out.allowed.length} on the device’s allow-list, ${out.refused.length} refused, ${out.public.length} public (the same with no cookie)${out.bad.length ? `; NOT: ${out.bad.join('; ')}` : ''}`);
ok(out.allowed.length === 9 && out.allowed.every(x => / \/api\/watch\//.test(x)), `…the allow-list: ${out.allowed.join(', ')}`);
ok(out.allowed.some(x => x.startsWith('POST /api/watch/cmd 403')), '…its command route among them, refused at Watch');
ok(out.refused.some(x => x.startsWith('POST /api/car/watchers/level')) && out.refused.some(x => x.startsWith('POST /api/car/watch-code')), '…setting a level, and making a code, refused to it');
ok(routes.length > 250, `…the walk found the whole router (${routes.length} routes)`);
{ const mine = ['GET /api/car/mains', 'GET /api/car/still', 'POST /api/car/follow-ask', 'POST /api/car/follow-answer', 'GET /api/car/followers', 'POST /api/car/followers/level', 'POST /api/car/followers/remove', 'POST /api/car/name', 'POST /api/car/followers/point', 'POST /api/car/followers/name', 'POST /api/car/watchers/point', 'POST /api/car/watchers/name']; ok(mine.every(k => routes.some(([m, p]) => `${m} ${p}` === k) && out.refused.some(x => x.startsWith(k))), '…the following screens’ routes (the picker and its stills, asking, levels, names, pointing at one) among the refused'); }
// Sockets: none, whatever the path.
const sock = (p) => new Promise(res => { const ws = new WebSocket(`ws://127.0.0.1:${PORT}${p}`, { headers: { Cookie: `tc_watch=${dev.c.get('tc_watch')}`, Origin: BASE } }); ws.on('open', () => { ws.close(); res('open'); }); ws.on('unexpected-response', (q, s) => res(String(s.statusCode))); ws.on('error', () => res('refused')); });
const socks = [];
for (const p of ['/api/games/play?kind=xbox&id=1', `/api/games/watch?car=${CAR}`, '/api/gfn/signal', '/api/gfn/adview', '/api/netflix/view', '/api/appletv/view']) socks.push(await sock(p));
ok(socks.every(s => s !== 'open'), `every socket refuses it (${socks.join(', ')})`);

ok((await tab3.req('POST', '/api/watch/leave', {})).status === 200 && (await tab3.req('GET', '/api/watch/session')).status === 401 && !(await car.req('GET', '/api/car/watchers')).body.devices.some(x => x.name === 'Tablet'), 'a device that leaves is gone from the vehicle’s list');

// ---- Unused for 30 days, it ends ---------------------------------------------------------------------------------
const d = config.get().watchAlong.find(x => x.hash === crypto.createHash('sha256').update(dev.c.get('tc_watch')).digest('base64url'));
d.seen = d.created = Date.now() - 31 * 864e5;
watch._seen.delete(d.id); // (and the time kept in memory since: as if nothing had been asked since)
ok((await dev.req('GET', '/api/watch/session')).status === 401, 'a device unused for 30 days is refused');
// ---- What each level allows, as the vehicle says it (public/util.js): a line for every level there is ---------------------
{
  const util = await import('../public/util.js'), rm = await import('../lib/remote.js');
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  ok(same(Object.keys(util.LEVEL_SAY), watch.LEVELS) && same(Object.keys(util.LEVEL_SAY), rm.REAR_LEVELS) && same(Object.keys(util.PHONE_SAY), rm.PHONE_LEVELS), 'a line for each level: a follower’s three and a phone’s two, in order');
  const m = util.levelSays(util.LEVEL_SAY, 'control');
  ok(/<span data-say="control" class="on">Also pauses, skips, seeks and stops\.<\/span>/.test(m) && (m.match(/aria-hidden="true"/g) || []).length === 2, '…the chosen level’s line shown, the others there (the place keeps its size) and hidden from screen readers');
}
// ---- Off: no routes, no page -----------------------------------------------------------------------------------
process.env.WATCHALONG = '0';
k = { code: 'ZZZZ2222' };
const off = [(await dev.req('GET', '/watch', null, { raw: true })).status, (await dev.req('GET', '/api/watch/session')).status, (await car.req('POST', '/api/car/watch-code', { car: CAR })).status, (await jar().req('POST', `/api/watch/join/${k.code}`, {})).status, (await car.req('GET', '/api/car/watchers')).status];
ok(off.every(s => s === 404) && (await car.req('GET', '/api/session')).body.watchAlong === false, `with WATCHALONG=0: the page and every route answer 404 (${off.join(',')}), and the vehicle shows no switch`);
process.env.WATCHALONG = '1';

screen.abort();
fs.rmSync(dir, { recursive: true, force: true });
console.log(failed ? `\n${failed} failed` : '\nwatch along: all passed');
process.exit(failed ? 1 : 0);
