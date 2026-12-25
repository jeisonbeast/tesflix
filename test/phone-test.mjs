// The phone remote (lib/remote.js): its exact allow-list, a title's details with no side effect, and each phone kept on
// the server so one can be removed alone. Runs a server in this process (its own port and an empty config), with a
// stand-in Live TV provider that counts what it is asked for, and walks every route it has: with only a phone's cookie,
// each one is on the phone's list (lib/remote.js PHONE), or refused, or a public one (answers the same with no cookie at
// all, and is on the list of public routes below: a new one shows up here).
// Usage: node test/phone-test.mjs   (part of npm test)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import WebSocket from 'ws';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tesflix-phone-'));
fs.writeFileSync(path.join(dir, 'tesflix.json'), '{}');
const PORT = 18099, BASE = `http://127.0.0.1:${PORT}`;
Object.assign(process.env, { CONFIG_DIR: dir, PORT: String(PORT), ACCESS_CODE: 'DEV', WATCHALONG: '1', UPDATE_CHECK: '0', YTDLP_AUTOUPDATE: '0', PUBLIC_URL: '', SPOTIFY: '0', NETFLIX: '0', PRIMEVIDEO: '0', APPLETV: '0', PLEX_URL: 'http://127.0.0.1:9' });
const { app } = await import('../server.js');
const remote = await import('../lib/remote.js');
const config = await import('../lib/config.js');
const pairing = await import('../lib/pairing.js');
const players = await import('../lib/players.js');
const { friendAllowed } = await import('../lib/friends.js');

let failed = 0;
const ok = (cond, what) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}`); if (!cond) failed++; };
const wait = (ms) => new Promise(r => setTimeout(r, ms));
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/140 Mobile Safari/537.36';
// A response left open (an event stream) is kept: one nothing refers to is closed when memory is collected (Node 26), and the
// server then takes that screen for off.
const held = [];
function jar(ua = IPHONE) {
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
// An event stream read as it comes: `heard` is all of it, `ended` resolves when the server ends it.
async function listen(j, p) {
  const ac = new AbortController(), r = await j.req('GET', p, null, { raw: true, signal: ac.signal });
  const s = { status: r.status, heard: '', abort: () => ac.abort() };
  s.ended = (async () => { try { const rd = r.body.getReader(), dec = new TextDecoder(); for (;;) { const { value, done } = await rd.read(); if (done) return 'ended'; s.heard += dec.decode(value); } } catch { return 'aborted'; } })();
  return s;
}
for (let i = 0; i < 60; i++) { try { if ((await fetch(`${BASE}/healthz`)).status) break; } catch {} await wait(250); }

// ---- A stand-in Live TV provider: a playlist with a channel and a film, counting every request -------------------------
const asked = [];
const stub = http.createServer((q, s) => {
  asked.push(q.url);
  if (q.url === '/list.m3u') { s.writeHead(200, { 'Content-Type': 'audio/x-mpegurl' }); return s.end(`#EXTM3U\n#EXTINF:-1 group-title="News",Stub News\nhttp://127.0.0.1:${stub.address().port}/live/news.ts\n#EXTINF:-1 group-title="Films",Stub Film\nhttp://127.0.0.1:${stub.address().port}/movie/film.mp4\n`); }
  s.writeHead(404); s.end();
});
await new Promise(r => stub.listen(0, '127.0.0.1', r));
const media = () => asked.filter(u => /^\/(movie|live)\//.test(u));

// ---- The vehicle: signed in, its screen on, a Live TV source of its person's -------------------------------------------
const car = jar('Mozilla/5.0 (X11; Linux x86_64) Chrome/140 Tesla');
ok((await car.req('POST', '/api/login', { code: 'DEV' })).status === 200, 'the vehicle signs in');
const CAR = 'phone-test-car-0001';
const screen = await listen(car, `/api/car/events?car=${CAR}&screen=s1`);
ok(screen.status === 200, 'the vehicle’s screen is on');
const tv = (await car.req('POST', '/api/pair', { for: 'tv' })).body;
ok((await jar().req('POST', `/api/pair/${tv.code}/m3u`, { url: `http://127.0.0.1:${stub.address().port}/list.m3u` })).status === 200, 'a Live TV playlist is added (the stand-in)');
const SK = (await car.req('GET', '/api/sources')).body.sources.find(x => x.kind === 'm3u').id;
await car.req('POST', `/api/sources/${SK}/libraries`, { shown: ['live', 'vod'] }); // (its Movies shown)

// ---- Signing a new screen in from this one hands over the account: only for a screen on its own network ----------------
// (Following needs allowing on every network since 2026-12-10; this handover keeps its same-network rule.)
{
  const identity = await import('../lib/identity.js');
  const away = identity.createDevice('203.0.113.9', { rear: true }), near = (await car.req('POST', '/api/auth/device?rear=1')).body;
  ok((await car.req('POST', '/api/car/rear-signin', { car: CAR, code: away.code })).status === 404, 'a new screen’s sign-in from another network can’t be approved from this screen');
  ok(near && near.code && (await car.req('POST', '/api/car/rear-signin', { car: CAR, code: near.code })).status === 200, '…one on this screen’s own network can');
  pairing.resetMisses();
}

// ---- Pairing ---------------------------------------------------------------------------------------------------------------
// (`level`: "Allow" on the vehicle's sheet; Queue unless Control is asked for. The two phones walked below are at Control.)
const code = async (level) => (await car.req('POST', '/api/car/remote-code', { car: CAR, ...(level ? { level } : {}) })).body.code;
const pair = async (ua, body = {}, level) => { const j = jar(ua); const r = await j.req('POST', `/api/remote/join/${await code(level)}`, body); return Object.assign(j, { joined: r }); };
const a = await pair(IPHONE, { touch: true }, 'control');
const sc = a.set.find(x => x.startsWith('tc_remote=')) || '';
const tokenA = a.c.get('tc_remote');
ok(a.joined.status === 200 && a.joined.body.name === 'iPhone', `a phone pairs, named from its browser (${a.joined.body && a.joined.body.name})`);
ok(/HttpOnly/i.test(sc) && /SameSite=Lax/i.test(sc) && /Max-Age=86400/.test(sc) && new RegExp(`^${CAR}\\.[A-Za-z0-9_-]{43}$`).test(tokenA), `its cookie is HttpOnly, a day, the vehicle and a 256-bit token (${sc.split(';').slice(1).map(x => x.trim().split('=')[0]).join(', ')})`);
const b = await pair(ANDROID, {}, 'control');
ok(b.joined.body.name === 'Phone' && (await b.req('GET', '/api/remote/session')).body.me.name === 'Phone', 'a second phone pairs: an Android phone is “Phone”');
await wait(1200);
const saved = JSON.parse(fs.readFileSync(path.join(dir, 'tesflix.json'), 'utf8')).remoteCars[CAR].phones;
const tok = tokenA.split('.')[1];
ok(saved.some(([, p]) => p.hash === crypto.createHash('sha256').update(tok).digest('base64url')) && !JSON.stringify(saved).includes(tok), 'the server keeps each phone with its token’s hash, never the token');
let list = (await car.req('GET', `/api/car/remotes?car=${CAR}`)).body.phones;
ok(list.map(p => p.name).join() === 'iPhone,Phone' && list[0].color !== list[1].color, `the vehicle lists them (${list.map(p => p.name).join(', ')}), a color each`);

// ---- Every route, with only a phone's cookie -----------------------------------------------------------------------------
const routes = [];
for (const layer of app.router.stack) {
  if (!layer.route) continue;
  for (const p of [].concat(layer.route.path)) for (const m of Object.keys(layer.route.methods)) if (m !== '_all') routes.push([m.toUpperCase(), p]);
}
const sample = (p) => p.replace(/\*(\w+)/g, 'x').replace(/[{}]/g, '').replace(/:(\w+)/g, (_, n) => (n === 'code' ? 'ZZZZ2222' : n === 'sk' || n === 'source' ? 'plex' : n === 'kind' ? 'home' : '1'));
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
const isPair = (p) => /^\/api\/(pair\/|spotify\/signin\/|netflix\/signin\/|web\/[^/]+\/signin\/|appletv\/signin\/|pc\/|games\/pc\/link|_relay|_guard)|^\/_(relay|guard)\//.test(p);
const GATE = ['REMOTE', 'REMOTE_DENIED'];
const out = { allowed: [], refused: [], public: [], bad: [] };
for (const [m, p] of routes) {
  const url = sample(p), key = `${m} ${p}`;
  if (key === 'POST /api/remote/leave' || key === 'POST /api/remote/join/:code') { out.public.push(key); continue; } // (asked below: one ends the phone, the other pairs it)
  if (/\/events$|\/mirror$/.test(p)) { // (streams: the answer's status, and its refusal's code, are all that is looked at)
    const s = await listen(a, url).catch(() => ({ status: 0, abort() {} })); s.abort();
    (remote.remoteAllowed(m, url) ? (s.status === 200 ? out.allowed : out.bad) : [401, 403].includes(s.status) ? out.refused : out.bad).push(`${key} ${s.status}`);
    continue;
  }
  pairing.resetMisses();
  const withIt = await a.req(m, url, m === 'GET' ? null : {}).catch(() => ({ status: 0, body: null }));
  const gate = [401, 403].includes(withIt.status) && GATE.includes((withIt.body || {}).code);
  if (remote.remoteAllowed(m, url)) { (gate || !withIt.status ? out.bad : out.allowed).push(`${key} ${withIt.status}`); continue; }
  if (gate || withIt.status === 401) { out.refused.push(key); continue; }
  pairing.resetMisses();
  const without = (await jar().req(m, url, m === 'GET' ? null : {}).catch(() => ({ status: 0 }))).status;
  if (withIt.status === without && (PUBLIC.has(key) || isPair(p))) out.public.push(key);
  else out.bad.push(`${key} (with the phone’s cookie ${withIt.status}, with none ${without})`);
}
pairing.resetMisses();
ok(out.bad.length === 0, `${routes.length} routes: ${out.allowed.length} on the phone’s list, ${out.refused.length} refused, ${out.public.length} public (the same with no cookie)${out.bad.length ? `; NOT: ${out.bad.join('; ')}` : ''}`);
const rx = (r) => new RegExp(`^${r.replace(/:\w+/g, '[^/]+')}$`);
const unused = remote.PHONE.filter(r => !routes.some(([m, p]) => rx(r).test(`${m} ${sample(p)}`) || rx(`${m} ${p}`).test(r.replace(/:\w+/g, 'x'))));
{ const r = await a.req('GET', `/api/car/mirror?car=${CAR}&kind=audio&item=spotify%2Ftr.x&t=1`); ok([401, 403].includes(r.status), `a song’s sound from the splitter (a Spotify song’s, say): refused to a phone (${r.status})`); }
ok(remote.PHONE.length === 20 && !unused.length, `…the list is ${remote.PHONE.length} routes, each one the router has${unused.length ? `; NOT: ${unused.join(', ')}` : ''}`);
console.log(`     allowed: ${out.allowed.map(x => x.replace(/ \d+$/, '')).join(', ')}`);
ok(routes.length > 250, `…the walk found the whole router (${routes.length} routes)`);
{ const mine = ['GET /api/car/mains', 'GET /api/car/still', 'POST /api/car/follow-ask', 'POST /api/car/follow-answer', 'GET /api/car/followers', 'POST /api/car/followers/level', 'POST /api/car/followers/remove', 'POST /api/car/name']; ok(mine.every(k => routes.some(([m, p]) => `${m} ${p}` === k) && out.refused.includes(k)), '…the following screens’ routes (the picker and its stills, asking, levels, names) among the refused'); }
// Watch later and Liked videos are the person's own: their videos are never a phone's, however the list is named.
{ const own = []; for (const id of ['pl.WL', 'WL', 'pl.LL', 'LL', 'pl.LM', 'pl.VLWL']) own.push((await a.req('GET', `/api/src/youtube/children/${id}`)).body?.code); ok(own.every(c => c === 'REMOTE_DENIED'), `a phone isn’t given Watch later or Liked videos (${own.join(', ')})`);
  const more = [await a.req('GET', '/api/src/ytmusic/mpl/pl.WL'), await a.req('GET', '/api/src/ytmusic/mpl/pl.LL'), await a.req('POST', '/api/remote/cmd', { type: 'play', sk: 'youtube', id: 'aaaaaaaaaaa', list: 'pl.WL' }), await a.req('POST', '/api/remote/cmd', { type: 'music', from: 'mpl', sk: 'ytmusic', id: 'pl.LL' }), await a.req('POST', '/api/remote/queue', { op: 'add', sk: 'ytmusic', id: 'pl.WL', title: 'x', music: 'mpl' })];
  ok(more.every(r => r.status === 403 && r.body.code === 'REMOTE_DENIED'), `…nor by YouTube Music’s list of one, a command to play one, or an add to Up Next (${more.map(r => r.status).join(', ')})`);
  const video = await a.req('POST', '/api/remote/cmd', { type: 'play', sk: 'youtube', id: 'WLaaaaaaaaa' }), list = await a.req('POST', '/api/remote/cmd', { type: 'play', sk: 'youtube', id: 'aaaaaaaaaaa', list: 'pl.PLaaaa' });
  ok((video.body || {}).code !== 'REMOTE_DENIED' && (list.body || {}).code !== 'REMOTE_DENIED', `…and a video whose id begins so, or another playlist, isn’t taken for one (${video.status}, ${list.status})`);
  const mine = await car.req('GET', '/api/src/youtube/children/pl.WL');
  ok((mine.body || {}).code !== 'REMOTE_DENIED', `…while the vehicle itself is (${mine.status})`); }
// Look-alikes of the routes on the list, a deeper path, another method: refused at the gate, never answered.
const look = [['GET', '/api/src/plex/imgX'], ['GET', '/api/src/plex/homeanything'], ['GET', '/api/src/plex/searchXYZ'], ['GET', '/api/src/plex/live/groupsZ'], ['GET', '/api/src/plex/children/1/2'], ['GET', '/api/remote/anything'], ['GET', '/api/yt/feed/history'], ['POST', '/api/src/plex/home'], ['GET', '/api/src/plex/home/'], ['GET', '/API/src/plex/home']];
const lr = [];
for (const [m, p] of look) lr.push((await a.req(m, p, m === 'GET' ? null : {})).body?.code);
ok(lr.every(c => c === 'REMOTE_DENIED'), `look-alike paths are refused (${look.map(([m, p], i) => `${m} ${p} ${lr[i]}`).join('; ')})`);
// Sockets: none, whatever the path.
const sock = (p) => new Promise(res => { const ws = new WebSocket(`ws://127.0.0.1:${PORT}${p}`, { headers: { Cookie: a.cookie(), Origin: BASE } }); ws.on('open', () => { ws.close(); res('open'); }); ws.on('unexpected-response', (q, s) => res(String(s.statusCode))); ws.on('error', () => res('refused')); });
const socks = [];
for (const p of ['/api/games/play?kind=xbox&id=1', `/api/games/watch?car=${CAR}`, '/api/gfn/signal', '/api/netflix/view', '/api/appletv/view']) socks.push(await sock(p));
ok(socks.every(s => s !== 'open'), `every socket refuses it (${socks.join(', ')})`);
// A friend's phone: the same list, each route of it a friend's too (lib/friends.js), so neither list widens the other.
ok(remote.PHONE.every(r => { const [m, p] = r.split(' '); return friendAllowed(m, sample(p)); }), 'a friend’s phone: every route on the phone’s list is a friend’s too (the two together are the phone’s list)');

// ---- A title's details from a phone: no side effect --------------------------------------------------------------------------
ok((await a.req('GET', `/api/src/${SK}/home`)).status === 200, 'the phone browses the Live TV source');
const film = ((await a.req('GET', `/api/src/${SK}/section/vod?start=0`)).body.items || [])[0];
ok(film && film.title === 'Stub Film' && film.type === 'movie', 'its film is listed with what its card and details show (title, kind)');
let before = media().length;
const det = await a.req('GET', `/api/src/${SK}/item/${encodeURIComponent(film.id)}?q=1080`);
await wait(700);
ok(det.status === 403 && det.body.code === 'REMOTE_DENIED' && media().length === before, `a phone asking for the title’s item (?q=1080, “get ready to play”) is refused, and the provider is asked nothing (${det.status}, ${media().length - before} requests)`);
await a.req('GET', `/api/src/${SK}/children/${encodeURIComponent(film.id)}`); await a.req('GET', `/api/src/${SK}/search?q=Stub`);
await wait(300);
ok(media().length === before, 'the phone’s details and search ask the provider for no stream either');
const pressed = await a.req('POST', '/api/remote/cmd', { type: 'play', sk: SK, id: film.id });
await wait(200);
ok(pressed.status === 204 && screen.heard.includes(`"type":"play","sk":"${SK}","id":"${film.id}"`) && media().length === before, 'Play on the phone goes to the vehicle as a command; the server prepares nothing for it');
// One player a service (lib/players.js): a phone acts for its vehicle's screen. Playing Netflix while another of the person's
// screens (a laptop) plays it is asked on the phone, naming that screen, and taken for the vehicle once confirmed.
{
  const LAP = 'phone-test-lap-0001', lap = await listen(car, `/api/car/events?car=${LAP}&screen=s2`);
  await car.req('POST', '/api/car/state', { car: LAP, state: { view: 'player', sk: 'netflix', id: 'film', title: 'Sintel', state: 'playing' } });
  const q = await a.req('POST', '/api/remote/cmd', { type: 'play', sk: 'netflix', id: '80000001' });
  ok(q.status === 409 && q.body.code === 'IN_USE' && q.body.inUse.svc === 'Netflix' && q.body.inUse.title === 'Sintel' && /Windows|Screen|Tesla/.test(q.body.inUse.screen) && !screen.heard.includes('"id":"80000001"'), `the phone’s Play while another screen plays Netflix: asked on the phone (“${q.body.error}”), nothing sent to the vehicle`);
  const t = await a.req('POST', '/api/remote/cmd', { type: 'play', sk: 'netflix', id: '80000001', over: q.body.inUse.n });
  await wait(200);
  ok(t.status === 204 && screen.heard.includes('"id":"80000001"') && lap.heard.includes('event: moved\ndata: {"sk":"netflix"'), '…confirmed: the vehicle is told to play it, and the other screen hears it moved');
  ok((await a.req('POST', '/api/car/take', { car: CAR, sk: 'netflix' })).status === 403, '…the phone can’t use the take route itself (only the vehicle can)');
  // Signing in: a phone signing in by the vehicle's code (not signed in to TesFlix) brings the service's page up for the
  // vehicle, so it is asked on that phone first; the vehicle's own sign-in on the screen is asked on the vehicle.
  players._reset();
  await car.req('POST', '/api/car/state', { car: CAR, state: { view: 'browse' } });
  await car.req('POST', '/api/car/state', { car: LAP, state: { view: 'player', sk: 'netflix', id: 'film', title: 'Moana', state: 'playing' } });
  const pc = pairing.create(); pairing.set(pc.code, { data: { only: 'netflix', who: { role: 'owner', uid: 'owner' }, car: CAR } });
  const movedAt = lap.heard.length;
  const s1 = await jar().req('GET', `/api/netflix/signin/${pc.code}`);
  ok(s1.status === 200 && s1.body.state === 'busy' && s1.body.inUse.svc === 'Netflix' && s1.body.inUse.title === 'Moana' && !lap.heard.slice(movedAt).includes('event: moved'), `a phone signing in to Netflix by the Tesla’s code while the laptop plays Netflix: asked on the phone, nothing taken (${s1.body && s1.body.state})`);
  await jar().req('GET', `/api/netflix/signin/${pc.code}?over=${s1.body.inUse.n}`);
  await wait(200);
  ok(/event: moved\ndata: \{"sk":"netflix","svc":"Netflix","to":"[^"]+","title":"Moana","signin":"Netflix"/.test(lap.heard.slice(movedAt)), '…Sign in now: taken for the Tesla, and the laptop hears “Netflix stopped · Tesla is signing in to Netflix”');
  players._reset();
  await car.req('POST', '/api/car/state', { car: LAP, state: { view: 'player', sk: 'appletv', id: 'film', title: 'Moana', state: 'playing' } });
  const sv = await car.req('POST', '/api/appletv/signin', {}, { headers: { 'X-TC-Car': CAR } });
  ok(sv.status === 409 && sv.body.code === 'IN_USE' && sv.body.inUse.svc === 'Apple TV', `Apple TV’s sign-in started on the vehicle without asking: refused, with what plays where (${sv.status})`);
  // "Play for everyone" from a following screen at Choose: claimed for its main screen, asked on the following screen.
  const REAR = 'phone-test-rear-001', rear = await listen(car, `/api/car/events?car=${REAR}&screen=s3&rear=1`);
  await wait(100);
  remote.askToFollow(REAR, CAR, '127.0.0.1'); remote.answerAsk(CAR, REAR, true); remote.setOnItsOwn(REAR, false, CAR);
  await car.req('POST', '/api/car/state', { car: LAP, state: { view: 'player', sk: 'netflix', id: 'film', title: 'Moana', state: 'playing' } });
  remote.setFollowerLevel(CAR, REAR, 'watch');
  const w0 = await car.req('POST', '/api/car/take', { car: REAR, sk: 'netflix', everyone: true });
  remote.setFollowerLevel(CAR, REAR, 'choose');
  const w1 = await car.req('POST', '/api/car/take', { car: REAR, sk: 'netflix', everyone: true, title: 'Sintel' });
  ok(w0.status === 403 && w0.body.code === 'REAR_LOCKED' && w1.status === 409 && w1.body.inUse.svc === 'Netflix' && w1.body.inUse.here === remote.nameOf(CAR), `a following screen’s Play for everyone: refused at Watch (${w0.status}); at Choose asked about the laptop’s Netflix, for ${w1.body && w1.body.inUse && w1.body.inUse.here}`);
  const w2 = await car.req('POST', '/api/car/take', { car: REAR, sk: 'netflix', everyone: true, over: w1.body.inUse.n });
  ok(w2.status === 200 && w2.body.took && players.holding('owner').car === CAR && (await car.req('POST', '/api/car/take', { car: CAR, sk: 'netflix' })).status === 200, '…confirmed there: the main screen’s, which then opens it with no question');
  rear.abort(); lap.abort(); players._reset();
}
if (spawnSync(config.settings.ffprobe, ['-version']).status === 0) {
  const vr = await car.req('GET', `/api/src/${SK}/item/${encodeURIComponent(film.id)}?q=1080`);
  ok(vr.status === 200 && media().length > before, `…the vehicle’s player asks for the item itself, and only then is the film probed (${media().length - before} requests)`);
} else console.log('     (no ffprobe here: the vehicle’s own probe isn’t looked at)');

// ---- Removing one phone ---------------------------------------------------------------------------------------------------------
const ea = await listen(a, '/api/remote/events'), eb = await listen(b, '/api/remote/events');
await wait(200);
list = (await car.req('GET', `/api/car/remotes?car=${CAR}`)).body.phones;
ok(list.every(p => p.online), 'both are connected');
const t0 = Date.now();
ok((await car.req('POST', '/api/car/remotes/remove', { car: CAR, id: list.find(p => p.name === 'iPhone').id })).status === 200, 'the vehicle removes the iPhone');
const ended = await Promise.race([ea.ended, wait(1000).then(() => 'open')]);
ok(ended === 'ended' && /event: kicked\ndata: \{"why":"removed"\}/.test(ea.heard), `its event stream ends at once, saying why (${Date.now() - t0} ms, ${ended})`);
const sa = await a.req('GET', '/api/remote/session'), sb = await b.req('GET', '/api/remote/session');
ok(sa.status === 401 && sb.status === 200, `its cookie gets nothing after (${sa.status}); the other phone still works (${sb.status})`);
ok(await Promise.race([eb.ended, wait(300).then(() => 'open')]) === 'open', '…and the other’s event stream stays open');
ok((await car.req('GET', `/api/car/remotes?car=${CAR}`)).body.phones.map(p => p.name).join() === 'Phone', '…and the list has the one left');
ok((await car.req('POST', '/api/car/remotes/remove', { car: CAR, id: list.find(p => p.name === 'iPhone').id })).status === 404, 'removing it again: already removed');
ok(!remote.removePhone('someone-else', list.find(p => p.name === 'Phone').id), 'a phone is removed only by its vehicle’s person');
// The same browser pairing again keeps its place; its old cookie is done.
const oldB = b.c.get('tc_remote');
const again = await b.req('POST', `/api/remote/join/${await code()}`, {});
ok(again.body.name === 'Phone' && b.c.get('tc_remote') !== oldB && (await car.req('GET', `/api/car/remotes?car=${CAR}`)).body.phones.length === 1, 'the same phone pairing again keeps its name and place');
ok((await jar().req('GET', '/api/remote/session', null, { headers: { Cookie: `tc_remote=${oldB}` } })).status === 401, '…and its old cookie is refused');
// Leaving: the cookie is good for nothing after, a copy of it included.
const c3 = await pair(IPHONE), copy = c3.c.get('tc_remote');
ok(c3.joined.body.name === 'iPhone' && (await c3.req('POST', '/api/remote/leave', {})).status === 200 && (await jar().req('GET', '/api/remote/session', null, { headers: { Cookie: `tc_remote=${copy}` } })).status === 401, 'a phone that leaves: its cookie, a copy of it too, gets nothing');

// ---- A phone paired before phones were kept (its cookie signed, kept nowhere) ------------------------------------------------
const oldCookie = (issued) => { const v = `${CAR}.${(config.get().remoteEpochs || {})[CAR] || 0}.${issued}`; return `${v}.${crypto.createHmac('sha256', config.get().secret).update('remote:' + v).digest('base64url')}`; };
const legacy = jar(ANDROID);
legacy.c.set('tc_remote', oldCookie(Date.now() - 3600e3));
const lv = legacy.c.get('tc_remote');
let lr1 = await legacy.req('GET', '/api/remote/session');
const moved = legacy.c.get('tc_remote'), ms = legacy.set.find(x => x.startsWith('tc_remote=')) || '';
ok(lr1.status === 200 && new RegExp(`^${CAR}\\.[A-Za-z0-9_-]{43}$`).test(moved) && Math.abs(Number((/Max-Age=(\d+)/.exec(ms) || [])[1]) - 23 * 3600) < 60, `a cookie from before still works, and is moved to a token of its own; its day still counts from its pairing (Max-Age ${(/Max-Age=(\d+)/.exec(ms) || [])[1]})`);
{ const cmdsBefore = screen.heard.split('event: cmd').length, t = await legacy.req('POST', '/api/remote/cmd', { type: 'toggle' }); await wait(150);
  ok(lr1.body.me.level === 'control' && t.status === 204 && screen.heard.split('event: cmd').length === cmdsBefore + 1, `…a phone whose entry has no level (paired before levels) acts at Control: its pause reaches the vehicle (${lr1.body.me.level}, ${t.status})`); }
const twice = await jar().req('GET', '/api/remote/session', null, { raw: true, headers: { Cookie: `tc_remote=${lv}` } });
ok(twice.status === 200 && (twice.headers.getSetCookie()[0] || '').startsWith(`tc_remote=${moved};`), '…the same token each time it is asked with (answers on their way at once can’t disagree)');
ok((await legacy.req('GET', '/api/remote/session')).status === 200, '…which works');
const lid = (await car.req('GET', `/api/car/remotes?car=${CAR}`)).body.phones.find(p => p.name === 'Phone 2');
ok(!!lid && (await car.req('POST', '/api/car/remotes/remove', { id: lid.id })).status === 200, 'it is listed (“Phone 2”) and removed alone');
ok((await legacy.req('GET', '/api/remote/session')).status === 401 && (await jar().req('GET', '/api/remote/session', null, { headers: { Cookie: `tc_remote=${lv}` } })).status === 401, '…its token and its old cookie both refused from then');
ok((await jar().req('GET', '/api/remote/session', null, { headers: { Cookie: `tc_remote=${oldCookie(Date.now() - 25 * 3600e3)}` } })).status === 401, 'a cookie from before older than a day is refused, as it always was');
const forged = oldCookie(Date.now()).replace(/.$/, (ch) => (ch === 'A' ? 'B' : 'A'));
ok((await jar().req('GET', '/api/remote/session', null, { headers: { Cookie: `tc_remote=${forged}` } })).status === 401, '…and one not signed by this server');

// ---- A phone's level: Queue (Up Next only) or Control (2026-12-10) ------------------------------------------------------------------
{
  ok(remote.PHONE_QUEUE.length === 18 && remote.PHONE_QUEUE.every(r => remote.PHONE.includes(r)) && !remote.PHONE_QUEUE.includes('POST /api/remote/cmd') && !remote.PHONE_QUEUE.includes('POST /api/src/:sk/watched'), `Queue's list: ${remote.PHONE_QUEUE.length} of the phone's routes, without commands and marking watched`);
  const q = await pair(IPHONE);
  const qs = (await q.req('GET', '/api/remote/session')).body;
  const qid = qs.me.pid;
  const row = async () => (await car.req('GET', `/api/car/remotes?car=${CAR}`)).body.phones.find(p => p.id === qid);
  ok(qs.me.level === 'queue' && (await row()).level === 'queue', 'a phone pairing with the sheet’s code as it opens joins at Queue (its session and the vehicle’s list say so)');
  const qe = await listen(q, '/api/remote/events');
  await wait(150);
  ok(/event: level\ndata: \{"level":"queue"\}/.test(qe.heard), '…its event stream says its level as it opens');
  // Every command a phone has, each with a body it would be taken with: all of them refused at Queue, none reaching the vehicle.
  const CMDS = {
    play: { sk: SK, id: film.id }, toggle: {}, pause: {}, resume: {}, stop: {}, seek: { t: 10 }, skip: { d: 30 }, quality: { q: '720' }, sub: { subId: null }, audio: { audio: 1 }, fav: { on: true },
    next: {}, chan: { d: 1 }, music: { from: 'album', sk: SK, id: 'a1' }, mqueue: { sk: SK, id: 't1', at: 'next' }, mtoggle: {}, mnext: {}, mprev: {}, mstop: {}, mseek: { t: 5 }, mjump: { i: 1 },
    mshuffle: { on: true }, mrepeat: { on: true }, kbtext: { text: 'hi' }, kbkey: { key: 'enter' }, game: { kind: 'pc', id: 'desk' }, mlist: { list: [{ sk: SK, id: 't1' }], i: 0 }, nav: { hash: '#/' },
  };
  const cmdsBefore = screen.heard.split('event: cmd').length;
  const refused = [];
  for (const [type, extra] of Object.entries(CMDS)) { const r = await q.req('POST', '/api/remote/cmd', { type, ...extra }); if (!(r.status === 403 && r.body.code === 'PHONE_LOCKED')) refused.push(`${type} ${r.status}`); }
  await wait(200);
  ok(!refused.length && screen.heard.split('event: cmd').length === cmdsBefore, `at Queue, every one of the ${Object.keys(CMDS).length} commands is refused (403) and nothing reaches the vehicle: ${Object.keys(CMDS).join(', ')}${refused.length ? `; NOT: ${refused.join(', ')}` : ''}`);
  const clr = await q.req('POST', '/api/remote/queue', { op: 'clear' }), wt = await q.req('POST', `/api/src/${SK}/watched`, { id: film.id, watched: true });
  ok(clr.status === 403 && clr.body.code === 'PHONE_LOCKED' && wt.status === 403, `…and clearing Up Next, and marking watched (${clr.status}, ${wt.status})`);
  // Up Next: add, move, remove; browsing.
  const add1 = await q.req('POST', '/api/remote/queue', { op: 'add', sk: SK, id: film.id, title: 'Stub Film' });
  const add2 = await q.req('POST', '/api/remote/queue', { op: 'add', sk: SK, id: 'other-1', title: 'Another' });
  const second = (add2.body.queue || []).find(x => x.id === 'other-1');
  const mv = await q.req('POST', '/api/remote/queue', { op: 'move', qid: second && second.qid, to: 0 });
  const rm = await q.req('POST', '/api/remote/queue', { op: 'remove', qid: second && second.qid });
  ok(add1.status === 200 && add2.status === 200 && mv.status === 200 && mv.body.queue[0].id === 'other-1' && rm.status === 200 && !rm.body.queue.some(x => x.id === 'other-1') && rm.body.queue.some(x => x.id === film.id && x.by === qid), `at Queue it adds to Up Next, reorders and removes (${add1.status}, ${add2.status}, ${mv.status}, ${rm.status})`);
  const br = [await q.req('GET', `/api/src/${SK}/home`), await q.req('GET', `/api/src/${SK}/search?q=Stub`), await q.req('GET', `/api/src/${SK}/section/vod?start=0`), await q.req('GET', `/api/src/${SK}/live/groups`), await q.req('POST', '/api/remote/name', { name: 'Back left' })].map(r => r.status);
  ok(br.every(s => s === 200), `…browses, searches and names itself (${br.join(', ')})`);
  // It can't raise itself, by any route.
  const self = [await q.req('POST', '/api/car/remotes/level', { car: CAR, id: qid, level: 'control' }), await q.req('POST', '/api/car/remote-code', { car: CAR, level: 'control' })];
  ok(self.every(r => r.status === 403 && r.body.code === 'REMOTE_DENIED') && (await row()).level === 'queue', `the phone can’t raise itself: setting its level or making a Control code from it is refused (${self.map(r => r.status).join(', ')})`);
  // Only the screen it paired with: not another sign-in of the same person, nor a following screen of this one's sign-in.
  const other = jar();
  await other.req('POST', '/api/login', { code: 'DEV' });
  const OTHER = 'phone-test-other-01', os = await listen(other, `/api/car/events?car=${OTHER}&screen=o1`);
  const FOL = 'phone-test-folw-001', fs2 = await listen(car, `/api/car/events?car=${FOL}&screen=f1&rear=1`);
  await wait(150);
  const tries = [await other.req('POST', '/api/car/remotes/level', { car: CAR, id: qid, level: 'control' }), await other.req('POST', '/api/car/remotes/level', { car: OTHER, id: qid, level: 'control' }), await car.req('POST', '/api/car/remotes/level', { car: FOL, id: qid, level: 'control' })];
  ok(tries.every(r => r.status === 403) && (await row()).level === 'queue', `another sign-in (naming the vehicle, or its own screen) and a following screen can’t change it (${tries.map(r => `${r.status} ${r.body.code}`).join(', ')})`);
  ok((await car.req('POST', '/api/car/remotes/level', { car: CAR, id: qid, level: 'everything' })).status === 400, '…an unknown level is refused');
  os.abort(); fs2.abort();
  // The vehicle raises it: its open page hears at once, and its commands go through; lowered again, refused again.
  const up = await car.req('POST', '/api/car/remotes/level', { car: CAR, id: qid, level: 'control' });
  await wait(200);
  const t1 = await q.req('POST', '/api/remote/cmd', { type: 'toggle' });
  await wait(150);
  ok(up.status === 200 && up.body.level === 'control' && /event: level\ndata: \{"level":"control"\}/.test(qe.heard) && t1.status === 204 && screen.heard.split('event: cmd').length === cmdsBefore + 1, `the vehicle sets it to Control: its open event stream hears it, and its pause reaches the vehicle (${up.status}, ${t1.status})`);
  ok((await row()).level === 'control' && (await q.req('GET', '/api/remote/session')).body.me.level === 'control', '…the list and its session say Control');
  await car.req('POST', '/api/car/remotes/level', { car: CAR, id: qid, level: 'queue' });
  await wait(150);
  const t2 = await q.req('POST', '/api/remote/cmd', { type: 'toggle' });
  const heardLv = (l) => qe.heard.split(`event: level\ndata: {"level":"${l}"}`).length - 1;
  ok(heardLv('queue') === 2 && heardLv('control') === 1 && t2.status === 403, `…back to Queue: heard too (as it opened, and now), and refused again (${t2.status})`);
  await wait(1300);
  const kept = JSON.parse(fs.readFileSync(path.join(dir, 'tesflix.json'), 'utf8')).remoteCars[CAR].phones.find(([pid]) => pid === qid);
  ok(kept && kept[1].level === 'queue', 'its level is kept on its entry in the config (a restart keeps it: test/remote-test.mjs reloads one)');
  // A code at Control: the phone joins at Control; the same browser pairing again with the Queue code is at Queue (the code's level).
  const ctl = await pair(ANDROID, {}, 'control');
  const ctlMe = (await ctl.req('GET', '/api/remote/session')).body.me;
  const again2 = await ctl.req('POST', `/api/remote/join/${await code()}`, {});
  ok(ctlMe.level === 'control' && again2.status === 200 && (await ctl.req('GET', '/api/remote/session')).body.me.level === 'queue', 'a phone joining with a Control code is at Control; pairing again with the Queue code puts it at Queue');
  const c1 = await code('control'), c0 = await code();
  pairing.resetMisses();
  ok((await jar().req('POST', `/api/remote/join/${c1}`, {})).status === 404 && c0 !== c1, '…one code a vehicle: the sheet back at Queue ends the Control code');
  pairing.resetMisses();
  // A browser signed in too (it passes the gate as a sign-in): the phone's level still holds on the remote's own routes.
  const both = jar();
  await both.req('POST', '/api/login', { code: 'DEV' });
  await both.req('POST', `/api/remote/join/${await code()}`, {});
  const bc = await both.req('POST', '/api/remote/cmd', { type: 'toggle' }), bq = await both.req('POST', '/api/remote/queue', { op: 'clear' }), ba = await both.req('POST', '/api/remote/queue', { op: 'add', sk: SK, id: 'both-1', title: 'Both' });
  ok(bc.status === 403 && bc.body.code === 'PHONE_LOCKED' && bq.status === 403 && ba.status === 200, `a phone at Queue that is signed in too: its command and clearing refused, adding taken (${bc.status}, ${bq.status}, ${ba.status})`);
  qe.abort();
}

// ---- A phone with nothing playing: its add starts Up Next on the vehicle, once, at Queue and at Control (2026-12-10) ------------------------------
{
  const qp = await pair(IPHONE), cp = await pair(ANDROID, {}, 'control');
  const ups = () => screen.heard.split('event: upnext').length - 1, cmds = () => screen.heard.split('event: cmd').length;
  const st = (state) => car.req('POST', '/api/car/state', { car: CAR, state });
  const add = async (j, id) => (await j.req('POST', '/api/remote/queue', { op: 'add', sk: SK, id, title: id })).body || {};
  const heard = async (fn) => { const n = ups(); const r = await fn(); await wait(150); return { n: ups() - n, r }; };
  const film1 = { view: 'player', sk: SK, id: film.id, title: 'Stub Film' };
  await car.req('POST', '/api/car/queue', { car: CAR, op: 'clear' });
  const busy = [];
  for (const [i, s] of [{ ...film1, state: 'playing' }, { ...film1, state: 'paused' }, { ...film1, state: 'loading' }, { ...film1, state: 'error' }, { view: 'music', sk: SK, id: 't1', title: 'Song', state: 'paused' }, { view: 'game', kind: 'pc', title: 'Desk' }].entries()) {
    await st(s); busy.push((await heard(() => add(qp, `on-${i}`))).n);
  }
  ok(busy.every(n => n === 0), `while a title plays, is paused, loads or failed, music is paused or a game is on, its add only queues (${busy.join(',')} starts)`);
  await car.req('POST', '/api/car/queue', { car: CAR, op: 'clear' });
  await st({ view: 'browse', hash: '#/' });
  const n0 = ups(), c0 = cmds();
  const burst = await Promise.all(['b-1', 'b-2', 'b-3'].map(id => add(qp, id)));
  await wait(150);
  ok(ups() - n0 === 1 && burst.filter(b => b.started).length === 1 && burst.every(b => Array.isArray(b.queue)) && cmds() === c0, `three adds at once while the vehicle shows Home: Up Next starts there once (${ups() - n0}), the others queue; no command is sent`);
  ok((await heard(() => add(qp, 'b-4'))).n === 0, '…an add after it, before the vehicle has said anything plays, only queues');
  await st({ ...film1, id: 'b-1', state: 'playing' }); await st({ view: 'browse', hash: '#/' });
  const back = await heard(() => add(qp, 'b-5'));
  await st({ ...film1, state: 'playing' }); await st({ ...film1, state: 'ended' });
  const ended = await heard(() => add(qp, 'b-6'));
  await st({ view: 'music', sk: SK, id: 't1', title: 'Song', state: 'playing' }); await st({ view: 'music', sk: SK, id: 't1', title: 'Song', state: 'ended' });
  const mended = await heard(() => add(qp, 'b-7'));
  ok(back.n === 1 && back.r.started && ended.n === 1 && mended.n === 1, `after something played: back at Home, at a title's end card and with music ended, an add starts Up Next again (${back.n}, ${ended.n}, ${mended.n})`);
  await st({ ...film1, state: 'playing' }); await st({ view: 'browse', hash: '#/' });
  const ctl = await heard(() => add(cp, 'c-1')), own = await heard(() => car.req('POST', '/api/car/queue', { car: CAR, op: 'add', sk: SK, id: 'c-2', title: 'c-2' }));
  ok(ctl.n === 1 && ctl.r.started === true && own.n === 0, `a phone at Control starts Up Next the same way; the vehicle’s own add only queues (${ctl.n}, ${own.n})`);
  await car.req('POST', '/api/car/queue', { car: CAR, op: 'clear' });
}

// ---- Disconnect all, as before ------------------------------------------------------------------------------------------------------
ok((await car.req('POST', '/api/car/remotes/disconnect', { car: CAR })).status === 200 && (await b.req('GET', '/api/remote/session')).status === 401 && !(await car.req('GET', `/api/car/remotes?car=${CAR}`)).body.phones.length, '“Hold to disconnect all”: every phone is out, the list empty');

ea.abort(); eb.abort(); screen.abort();
stub.close();
fs.rmSync(dir, { recursive: true, force: true });
console.log(failed ? `\n${failed} failed` : '\nphone remote: all passed');
process.exit(failed ? 1 : 0);
