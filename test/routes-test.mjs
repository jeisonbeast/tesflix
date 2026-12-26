// Routes that more than one service shares a pattern with (/api/src/<service>/home, /search): each service's own comes
// before the general one, which would take it for a source, and answers as that service. A merge once dropped Prime
// Video's and Apple TV's phone routes without a word (the phone and Up Next could no longer browse them): this finds that.
// Runs a server in this process (its own port and an empty config), with Prime Video and Apple TV switched off so their
// routes answer with their own refusal on any machine.
// Usage: node test/routes-test.mjs   (part of npm test)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tesflix-routes-'));
fs.writeFileSync(path.join(dir, 'tesflix.json'), '{}');
const PORT = 18096, BASE = `http://127.0.0.1:${PORT}`;
Object.assign(process.env, { CONFIG_DIR: dir, PORT: String(PORT), ACCESS_CODE: 'DEV', UPDATE_CHECK: '0', YTDLP_AUTOUPDATE: '0', PUBLIC_URL: '', SPOTIFY: '0', NETFLIX: '0', PRIMEVIDEO: '0', APPLETV: '0', PLEX_URL: 'http://127.0.0.1:9',
  TEST_SOURCE: '1' }); // (the test pattern: a multi-view's tiles, below)
const { app } = await import('../server.js');
const { WEB } = await import('../lib/webservices.js');

let failed = 0;
const ok = (cond, what) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}`); if (!cond) failed++; };
const wait = (ms) => new Promise(r => setTimeout(r, ms));
for (let i = 0; i < 60; i++) { try { if ((await fetch(`${BASE}/healthz`)).status) break; } catch {} await wait(250); }
let cookie = '';
const req = async (method, p, body) => {
  const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', Cookie: cookie, 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) Chrome/140 Tesla' }, body: body ? JSON.stringify(body) : undefined });
  for (const sc of r.headers.getSetCookie()) cookie = [cookie, sc.split(';')[0]].filter(Boolean).join('; ');
  let b = null; try { b = JSON.parse(await r.text()); } catch {}
  return { status: r.status, body: b };
};
ok((await req('POST', '/api/login', { code: 'DEV' })).status === 200, 'the vehicle signs in');

// The router's routes in order: the first that matches a path is the one that answers it.
const order = [];
for (const layer of app.router.stack) if (layer.route) for (const p of [].concat(layer.route.path)) for (const m of Object.keys(layer.route.methods)) if (m !== '_all') order.push(`${m.toUpperCase()} ${p}`);
const at = (k) => order.indexOf(k);

// Prime Video and Apple TV for a phone and Up Next (lib/relayed.js): each route there, ahead of the general one, and calling its helper.
const source = fs.readFileSync(new URL('../server.js', import.meta.url), 'utf8');
const PHONE = [
  ['/api/src/prime/home', '/api/src/:sk/home', 'primeHome', 'Amazon Prime Video is not enabled on this server'],
  ['/api/src/prime/search?q=dune', '/api/src/:sk/search', 'primeFound', 'Amazon Prime Video is not enabled on this server'],
  ['/api/src/appletv/home', '/api/src/:sk/home', 'appleHome', 'Apple TV is not enabled on this server'],
  ['/api/src/appletv/search?q=dune', '/api/src/:sk/search', 'appleFound', 'Apple TV is not enabled on this server'],
];
for (const [url, general, helper, refusal] of PHONE) {
  const p = url.split('?')[0], line = source.split('\n').find(l => l.startsWith(`app.get('${p}',`)) || '';
  ok(at(`GET ${p}`) >= 0 && at(`GET ${p}`) < at(`GET ${general}`), `GET ${p} is a route of its own, before ${general}`);
  ok(line.includes(`relayed.${helper}(`), `…and answers with relayed.${helper}()`);
  const r = await req('GET', url);
  ok(r.status === 404 && r.body && r.body.error === refusal, `…and answers as the service's own (switched off here: ${r.status} “${r.body && r.body.error}”)`);
}
// The services played the same way (lib/webservices.js) and Netflix: their Home for a phone, never a source's.
for (const id of ['netflix', ...WEB.keys()]) {
  const r = await req('GET', `/api/src/${id}/home`);
  ok(r.status === 200 && r.body && Array.isArray(r.body.browse), `GET /api/src/${id}/home answers as ${id}'s own rows (${r.status}, ${r.body && Array.isArray(r.body.browse) ? `${r.body.browse.length} rows` : 'no rows'})`);
}

// Every service offered only where it can run (`needs` in public/services.js) has that field in the session.
const { SERVICES } = await import('../public/services.js');
const sess = (await req('GET', '/api/session')).body || {}, missing = SERVICES.filter(s => s.needs && typeof sess[s.needs] !== 'boolean').map(s => `${s.id}: ${s.needs}`);
ok(!missing.length, `each service's \`needs\` is a field of /api/session${missing.length ? ` (not: ${missing.join(', ')})` : ''}`);

// The settings button's tips (public/signedout.js): put away, kept on the server for that person; the session carries it.
ok(Array.isArray(sess.tipsSeen && sess.tipsSeen.signedout) && Array.isArray(sess.friendAsking), 'the session carries what the settings button’s tips were put away for, and who asks to join');
const put = await req('POST', '/api/tips/seen', { tip: 'signedout', names: ['netflix:1765000000000'] });
ok(put.status === 200 && (await req('GET', '/api/session')).body.tipsSeen.signedout.join() === 'netflix:1765000000000', 'POST /api/tips/seen keeps it, and the session says so after');
ok((await req('POST', '/api/tips/seen', { tip: 'other', names: [] })).status === 400, '…and refuses a tip that isn’t one');

// A screen's report carries music's queue (up to 250 songs, public/phones.js carState): it has its own limit. Under the
// 16 kB every other request has, a long queue was refused and nobody else heard the music was playing (2026-12-09).
{
  const remote = await import('../lib/remote.js');
  const CAR = 'scr-routes-music-0001';
  const queue = Array.from({ length: 250 }, (_, k) => ({ title: `A song with a long enough title, number ${k}, as it is named`, artist: 'An artist and another artist', duration: 215 }));
  const state = { view: 'music', sk: 'ytmusic', id: 'tr.a', title: 'A song', artist: 'An artist', state: 'playing', time: 1, duration: 215, i: 0, queue };
  const ac = new AbortController(); // (the screen is on: its events are open, so the server reports its state)
  const events = await fetch(`${BASE}/api/car/events?car=${CAR}&screen=s1`, { headers: { Cookie: cookie }, signal: ac.signal }); // (kept: one nothing refers to is closed when memory is collected)
  const r = await req('POST', '/api/car/state', { car: CAR, state });
  ok(JSON.stringify(state).length > 16 * 1024 && r.status === 204 && remote.stateOf(CAR).view === 'music' && remote.stateOf(CAR).queue.length === 250, 'a report with a 250-song queue (over 16 kB) is taken: the server has the music and its queue');
  // The queue goes only when it changed (2026-12-10): a report naming the queue it had (`qkey`) carries none, and the server
  // puts back the one it kept; one naming a queue it hasn't got asks the screen for it ('resend' on its events).
  let heard = '';
  (async () => { try { const rd = events.body.getReader(), dec = new TextDecoder(); for (;;) { const { value, done } = await rd.read(); if (done) break; heard += dec.decode(value); } } catch {} })();
  await req('POST', '/api/car/state', { car: CAR, state: { ...state, qkey: '250.abc' } });
  const small = { ...state, time: 6, qkey: '250.abc' }; delete small.queue;
  const r2 = await req('POST', '/api/car/state', { car: CAR, state: small });
  ok(JSON.stringify(small).length < 1024 && r2.status === 204 && remote.stateOf(CAR).time === 6 && remote.stateOf(CAR).queue.length === 250 && remote.stateOf(CAR).queue[249].title === queue[249].title,
    `…a report naming the same queue carries none (${JSON.stringify(small).length} bytes) and the server keeps the queue for followers, watch along and phones`);
  ok(!heard.includes('event: resend'), '…and asks for nothing');
  await req('POST', '/api/car/state', { car: CAR, state: { ...small, qkey: '250.other' } });
  for (let i = 0; i < 20 && !heard.includes('event: resend'); i++) await wait(50);
  ok(!remote.stateOf(CAR).queue && heard.includes('event: resend'), '…one naming a queue the server hasn’t got: no queue, and the screen is asked to send it');
  ac.abort(); void events;
  const huge = await req('POST', '/api/car/state', { car: CAR, state: { ...state, pad: 'x'.repeat(270 * 1024) } });
  ok(huge.status === 413, '…a report over 256 kB is still refused');
  const other = await req('POST', '/api/car/follow', { car: CAR, on: false, pad: 'x'.repeat(20 * 1024) });
  ok(other.status === 413, '…and other routes keep the small limit (20 kB to /api/car/follow refused)');
}

// A watch-along device's list (lib/watch.js ALLOWED): its command route added (2026-12-09), nothing else changed. Each a
// method and a whole path; test/watch-test.mjs walks every route with only that cookie.
{
  const watch = await import('../lib/watch.js');
  const yes = ['GET /api/watch/session', 'GET /api/watch/events', 'GET /api/watch/clock', 'GET /api/watch/mirror', 'GET /api/watch/art', 'GET /api/watch/view', 'GET /api/watch/subs/3', 'POST /api/watch/leave', 'POST /api/watch/cmd'];
  const no = ['GET /api/watch/cmd', 'POST /api/watch/view', 'GET /api/watch/view/x', 'POST /api/watch/cmd/x', 'POST /api/watch/cmdx', 'POST /api/watch/level', 'POST /api/car/watchers/level', 'POST /api/car/front', 'POST /api/remote/cmd', 'POST /api/watch/session', 'GET /api/watch/leave', 'PUT /api/watch/cmd'];
  ok(yes.every(k => watch.allowed(...k.split(' '))) && !no.some(k => watch.allowed(...k.split(' '))), `a watch-along cookie: these ${yes.length} routes and no others (${no.length} near ones refused)`);
  ok(order.includes('POST /api/watch/cmd') && order.includes('POST /api/car/watchers/level'), '…its command route and the vehicle’s level route are routes of the router');
  // "Which one is that?" and renaming a follower (2026-12-09): the main screen's alone, on no other list.
  const remote = await import('../lib/remote.js');
  const mainOnly = ['POST /api/car/followers/point', 'POST /api/car/followers/name', 'POST /api/car/watchers/point', 'POST /api/car/watchers/name'];
  ok(mainOnly.every(k => order.includes(k)) && !mainOnly.some(k => watch.allowed(...k.split(' ')) || remote.remoteAllowed(...k.split(' '))), `pointing at a follower and renaming one: ${mainOnly.length} routes, on neither a device’s nor a phone’s list`);
  // What follows a screen is managed from that screen alone (a security review, 2026-12-10): each of these names its screen
  // through myScreen (a screen this sign-in has open now) or myDevice (a device of one), never carOf (any screen of the
  // account, which a following screen could name). test/watch-test.mjs tries each from a following screen.
  const managed = ['POST /api/car/follow-answer', 'GET /api/car/followers', 'POST /api/car/followers/level', 'POST /api/car/followers/remove', 'POST /api/car/followers/point', 'POST /api/car/followers/name', 'POST /api/car/followers/stop', 'POST /api/car/name',
    'POST /api/car/remote-code', 'POST /api/car/remotes/disconnect', 'POST /api/car/queue/next', 'POST /api/car/queue', 'POST /api/car/watch-code', 'POST /api/car/watchers/remove', 'POST /api/car/watchers/level', 'POST /api/car/watchers/point', 'POST /api/car/watchers/name', 'POST /api/car/front',
    'POST /api/car/remotes/level']; // (a phone's level, 2026-12-10: the screen it paired with alone)
  const handler = (k) => { const [m, p] = k.split(' '), i = source.indexOf(`app.${m.toLowerCase()}('${p}',`); if (i < 0) return ''; const j = source.indexOf('\napp.', i + 1); return source.slice(i, j < 0 ? undefined : j); };
  const loose = managed.filter(k => { const h = handler(k); return !h || !/\bmy(Screen|Device)\(/.test(h) || /\bcarOf\(/.test(h); });
  ok(!loose.length && managed.every(k => order.includes(k)), `${managed.length} routes that manage what follows a screen (or act with a following screen’s level) each check it is this sign-in’s own screen, open now${loose.length ? ` (NOT: ${loose.join(', ')})` : ''}`);
  // The ones left account-wide by that review, bound since (2026-12-10): the screen's report, a following screen's stream, following,
  // asking, the picker's list and stills name this sign-in's own screen (myScreen, or reportingScreen for the report); a one-player
  // claim, a screen not another sign-in's (boundTo). The two lists filter by the id named and claim nothing. test/watch-test.mjs tries each.
  const bound = { 'POST /api/car/state': /\breportingScreen\(/, 'GET /api/car/mirror': /\bmyScreen\(/, 'GET /api/car/mirror/view': /\bmyScreen\(/, 'POST /api/car/follow': /\bmyScreen\(/, 'GET /api/car/mains': /\bmyScreen\(/, 'GET /api/car/still': /\bmyScreen\(/, 'POST /api/car/follow-ask': /\bmyScreen\(/, 'POST /api/car/take': /\bboundTo\(/ };
  const unbound = Object.entries(bound).filter(([k, rx]) => { const h = handler(k); return !h || !rx.test(h) || (k !== 'POST /api/car/take' && /\bcarOf\(/.test(h)); }).map(([k]) => k);
  const claims = ['GET /api/car/remotes', 'GET /api/car/watchers'].filter(k => /\bcarOf\(/.test(handler(k)));
  const carOfLeft = (source.match(/(?<!function )\bcarOf\(req\)/g) || []).length; // (/api/car/events, and /api/car/take once boundTo has passed)
  ok(!unbound.length && !claims.length && carOfLeft === 2, `${Object.keys(bound).length} more routes check the screen is this sign-in’s own; the two lists claim nothing; carOf is left only where a screen opens its events and claims for itself (${carOfLeft})${unbound.length ? ` (NOT: ${unbound.join(', ')})` : ''}${claims.length ? ` (CLAIM: ${claims.join(', ')})` : ''}`);
  // A follower at Choose browsing (2026-12-09, lib/remote.js CHOOSER): the phone remote's routes less naming a phone, each a
  // route of the router; nothing of the main screen's own, nothing that plays. test/watch-test.mjs walks them at each level.
  const ch = remote.CHOOSER, OWN_PAGES = ['GET /api/session', 'GET /api/src/:sk/item/:id', 'GET /api/src/:sk/live/guide', 'GET /api/remote/games'];
  const routeFor = (k) => { const s = k.replace(/:(\w+)/g, 'x1'); return order.some(r => new RegExp(`^${r.replace(/:\w+/g, '[^/]+')}$`).test(s)); };
  ok(ch.length === 23 && ch.every(routeFor) && ch.every(k => remote.PHONE.includes(k) || OWN_PAGES.includes(k)) && !ch.includes('POST /api/remote/name'), `a chooser’s list: ${ch.length} routes, each the router’s, and the phone’s but for the four the vehicle’s own pages ask`);
  const never = ['POST /api/remote/name', 'GET /api/src/plex/item/1/x', 'GET /api/src/plex/tracks/1', 'GET /api/src/plex/next/1', 'POST /api/src/plex/progress', 'GET /api/yt/status', 'POST /api/yt/warm', 'POST /api/xfile/warm', 'POST /api/pins', 'GET /api/games', 'GET /api/games/art', 'GET /api/xbox/games', 'POST /api/games/ps/1/wake', 'GET /api/remote/games/1', 'GET /api/car/events', 'GET /api/stream/plex/1', 'POST /api/car/front', 'POST /api/car/watchers/level', 'POST /api/car/followers/level', 'GET /api/sources', 'GET /api/yt/feed/history', 'GET /api/yt/channel/UCLA_DiR1FfKNvjuUpBHmylQ', 'POST /api/src/plex/live/fav', 'GET /api/remote/sessionx', 'GET /api/src/plex/home/x'];
  const fa = async (p) => { const r = await fetch(BASE + p); return `${(/frame-ancestors [^;]+/.exec(r.headers.get('content-security-policy') || '') || [''])[0]} / ${r.headers.get('x-frame-options')}`; };
  const [asChooser, asGuest, asPhone, app] = [await fa('/remote.html?choose=watch'), await fa('/?choose=watch'), await fa('/remote.html'), await fa('/')];
  ok(asGuest === "frame-ancestors 'self' / SAMEORIGIN" && asChooser === asPhone && asPhone === "frame-ancestors 'none' / DENY" && app === "frame-ancestors 'none' / DENY", `the vehicle's own pages may be framed by our own pages only as a chooser's Browse (${asGuest}); the phone remote's, asked for as one too, and every other page, by nothing (${asChooser}; ${app})`);
  ok(!never.some(k => remote.chooserAllowed(...k.split(' '))) && remote.chooserAllowed('GET', '/api/src/plex/home') && remote.chooserAllowed('POST', '/api/remote/cmd'), `…none of ${never.length} near ones (naming itself, a song list, a stream, levels, pins, games, other feeds, a deeper path)`);
}

// Multi-view (lib/multiview.js): its routes ahead of the API's "not here", none for a stranger; a screen's second view takes
// the place of its first, two asked for at once too; MAX_MULTIVIEWS (4 unless set) for the whole server, whoever's and
// whichever screen's; a view is its own person's and screen's, to read, change or end.
{
  const multiview = await import('../lib/multiview.js');
  const ROUTES = ['POST /api/multi', 'GET /api/multi/:id', 'DELETE /api/multi/:id', 'GET /api/multi/:id/stream', 'GET /api/multi/:id/events', 'POST /api/multi/:id/tiles',
    'DELETE /api/multi/:id/tiles/:slot', 'POST /api/multi/:id/tiles/:slot', 'POST /api/multi/:id/shape', 'POST /api/multi/:id/heard'];
  const notHere = app.router.stack.findLastIndex(l => !l.route && l.handle && /isn’t here any more/.test(l.handle.toString()));
  const idx = (k) => app.router.stack.findIndex(l => l.route && [].concat(l.route.path).includes(k.split(' ')[1]) && l.route.methods[k.split(' ')[0].toLowerCase()]);
  ok(notHere > 0 && ROUTES.every(k => idx(k) > 0 && idx(k) < notHere), `the ${ROUTES.length} multi-view routes are the router's, ahead of its “not here”`);
  const bare = await Promise.all(ROUTES.map(k => k.split(' ')).map(([m, p]) => [m, p.replace(':id', '0a1b2c3d4e5f').replace(':slot', '1')])
    .map(([m, p]) => fetch(BASE + p, { method: m, headers: { 'Content-Type': 'application/json' }, body: m === 'POST' ? '{"tiles":[]}' : undefined }).then(r => r.status)));
  ok(bare.every(s => s === 401), `…each refuses a request with no sign-in (${bare.join(', ')})`);
  const ac = new AbortController(), A = 'scr-routes-multi-a01', B = 'scr-routes-multi-b01', C = 'scr-routes-multi-c01';
  for (const c of [A, B, C]) await fetch(`${BASE}/api/car/events?car=${c}&screen=s1`, { headers: { Cookie: cookie }, signal: ac.signal }); // (three screens of this sign-in's, on)
  const tiles = [{ sk: 'test', id: '1' }, { sk: 'test', id: '2' }];
  const first = await req('POST', `/api/multi?car=${A}`, { tiles }), second = await req('POST', `/api/multi?car=${A}`, { tiles });
  ok(first.status === 200 && second.status === 200 && second.body.id !== first.body.id && !multiview.get(first.body.id) && !!multiview.get(second.body.id) && multiview.count() === 1,
    'a second view on the same screen takes the place of the first (the first ends)');
  ok((await req('GET', `/api/multi/${first.body.id}?car=${A}`)).status === 404, '…the first is gone');
  const config = await import('../lib/config.js');
  ok(config.settings.maxMultiviews === 4, `MAX_MULTIVIEWS is four unless the owner sets it (${config.settings.maxMultiviews})`);
  const onB = await req('POST', `/api/multi?car=${B}`, { tiles });
  ok(onB.status === 200 && multiview.count() === 2 && !!multiview.get(second.body.id), `another screen has a view of its own beside it (${onB.status}, ${multiview.count()} playing)`);
  // Another person's view (a friend's, on a screen of theirs; made here as the server keeps one): this sign-in may not read, change or end it.
  const theirs = { id: 'fa1b2c3d4e5f', uid: 'friend-55', car: 'scr-routes-friend', ended: false, tiles: [], subs: new Set(), onEnd: [], epochs: [] };
  multiview._views.set(theirs.id, theirs);
  const atTheirs = await Promise.all([['GET', ''], ['GET', '/events'], ['POST', '/shape', { shape: 'side' }], ['DELETE', '']].map(([m, p, b]) => req(m, `/api/multi/${theirs.id}${p}?car=${A}`, b).then(r => r.status)));
  ok(atTheirs.every(x => x === 404) && multiview.get(theirs.id) === theirs && multiview.count() === 3, `two people each hold a view at once; neither may touch the other's (${atTheirs.join(', ')})`);
  config.settings.maxMultiviews = 3;
  const busy = await req('POST', `/api/multi?car=${C}`, { tiles });
  ok(busy.status === 503 && busy.body.code === 'MULTI_BUSY' && /plays 3 multi-views at a time, and 3 are playing/.test(busy.body.error) && multiview.count() === 3,
    `the limit reached (three here): a fourth screen's view is refused, said plainly (${busy.status} “${busy.body && busy.body.error}”)`);
  ok((await req('POST', `/api/multi?car=${A}`, { tiles })).status === 200 && multiview.count() === 3, '…while a screen that has one may still start another in its place');
  multiview.end(theirs); config.settings.maxMultiviews = 4;
  const whoM = await import('../lib/who.js');
  const friendTest = await whoM.run(whoM.make('friend', '55', null), () => multiview.create({ car: 'scr-routes-friend', uid: '55', tiles: [{ sk: 'test', id: '1' }] })).then((v) => { multiview.end(v); return 'made'; }, (e) => e.code);
  ok(friendTest === 'MULTI_NO_SOURCE', `a friend's multi-view has no test-pattern tile (the test stream is the owner's, as on the stream route: ${friendTest})`);
  const twice = await Promise.all([1, 2].map(() => req('POST', `/api/multi?car=${C}`, { tiles })));
  ok(twice.every(r => r.status === 200) && multiview.onScreen(C).length === 1 && twice.filter(r => multiview.get(r.body.id)).length === 1, `two asked for one screen at once: one view there (${twice.map(r => r.status).join(', ')}; ${multiview.onScreen(C).length} on it)`);
  for (const v of [...multiview.onScreen(B), ...multiview.onScreen(C)]) await multiview.end(v);
  second.body.id = multiview.forCar(A).id;
  const id2 = second.body.id, asB = await Promise.all([['GET', ''], ['GET', '/stream?t=0'], ['GET', '/events'], ['POST', '/tiles', { sk: 'test', id: '3' }], ['DELETE', '/tiles/1'], ['POST', '/tiles/1', { play: false }], ['POST', '/shape', { shape: 'side' }], ['DELETE', '']]
    .map(([m, p, b]) => req(m, `/api/multi/${id2}${p}${p.includes('?') ? '&' : '?'}car=${B}`, b).then(r => r.status)));
  const still = multiview.get(id2);
  ok(asB.every(s => s === 403) && still && still.tiles.filter(Boolean).length === 2 && still.shape === 'grid' && still.tiles[1].status !== 'paused', `…and that screen may not read, change or end it (${asB.join(', ')})`);
  ok((await req('POST', `/api/multi?car=${A}`, { tiles: [] })).status === 400 && (await req('POST', `/api/multi?car=${A}`, { tiles: [...tiles, ...tiles, tiles[0]] })).status === 400 && multiview.get(id2), 'no tile, or five, is refused (one to four)');
  ok((await req('POST', `/api/multi?car=${A}`, { tiles, shape: 'nothing' })).status === 400 && multiview.get(id2), '…and a shape there is not (the view playing left as it was)');
  const solo = await req('POST', `/api/multi?car=${A}`, { tiles: [tiles[0]], shape: 'over' });
  ok(solo.status === 200 && solo.body.tiles.length === 1 && solo.body.shape === 'over' && solo.body.large === 0 && solo.body.epochs[0].cells[0].w === 1440, `one tile is a view (${solo.status}, ${solo.body && solo.body.shape}, its cell ${solo.body && solo.body.epochs && solo.body.epochs[0].cells.map(c => `${c.w}×${c.h}`).join()})`);
  second.body.id = solo.body.id;
  ok((await req('DELETE', `/api/multi/${second.body.id}?car=${A}`)).status === 200 && multiview.count() === 0, 'its own screen ends it');
  const after = await req('POST', `/api/multi?car=${B}`, { tiles });
  ok(after.status === 200 && multiview.count() === 1, '…and then the other screen may start one');
  multiview.endAll();
  ac.abort();
}

// What a friend may call (lib/friends.js friendAllowed, each a method and a whole path since 2026-12-10): every route of the
// router behind the sign-in gate (the routes ahead of it answer to a code or token of their own), each answered as listed
// here. A route added later fails here until it is put in one list on purpose. The admin page's are refused by their prefix
// (the server owner's alone; adminOnly checks again), so a new one of those needs nothing here.
{
  const { friendAllowed } = await import('../lib/friends.js');
  const remote = await import('../lib/remote.js'), watch = await import('../lib/watch.js');
  let gate = false; const gated = new Set();
  for (const layer of app.router.stack) {
    if (!layer.route && layer.handle && /\bwhoFor\(/.test(layer.handle.toString())) gate = true;
    if (gate && layer.route) for (const p of [].concat(layer.route.path)) for (const m of Object.keys(layer.route.methods)) if (m !== '_all') gated.add(`${m.toUpperCase()} ${p}`);
  }
  const car = ['GET events', 'GET clock', 'GET mirror', 'GET mirror/view', 'GET mains', 'GET still', 'GET followers', 'GET remotes', 'GET watchers', 'POST follow', 'POST follow-ask', 'POST follow-answer', 'POST followers/level', 'POST followers/remove', 'POST followers/point',
    'POST followers/name', 'POST followers/stop', 'POST name', 'POST rear-signin', 'POST front', 'POST state', 'POST remote-code', 'POST remotes/disconnect', 'POST remotes/remove', 'POST remotes/level', 'POST queue', 'POST queue/next', 'POST watch-code',
    'POST watchers/remove', 'POST watchers/level', 'POST watchers/point', 'POST watchers/name', 'POST take'].map(k => k.replace(' ', ' /api/car/'));
  const svc = (base, gets, posts) => [...gets.map(a => `GET ${base}/${a}`), ...posts.map(a => `POST ${base}/${a}`)];
  const YES = new Set([
    'GET /api/session', 'POST /api/news/seen', 'POST /api/tips/seen', 'POST /api/notices/clear', 'POST /api/pins', 'POST /api/accounts/name', 'POST /api/vehicle', 'POST /api/client-error', 'POST /api/phone-keep', 'POST /api/card-art', 'GET /api/speed', 'POST /api/health', 'GET /api/avatar',
    'GET /api/profiles', 'POST /api/profiles/ask', 'POST /api/profiles/switch', 'POST /api/pair', 'GET /api/pair/:code/status', ...car,
    ...svc('/api/remote', ['session', 'events'], ['queue', 'name', 'cmd']), ...svc('/api/watch', ['session', 'events', 'clock', 'mirror', 'art', 'view', 'subs/:sub'], ['cmd', 'leave']),
    'GET /api/requests', 'GET /api/requests/search', 'POST /api/requests', 'POST /api/requests/:id/cancel',
    'GET /api/sources', 'POST /api/sources/:sk', 'GET /api/sources/:sk/libraries', 'POST /api/sources/:sk/libraries', 'POST /api/sources/:sk/streams/remove', 'POST /api/sources/:sk/refresh', 'POST /api/sources/:sk/remove', // (their own Live TV's: eight hex digits)
    'GET /api/stream/:sk/:id', 'GET /api/src/netflix/home', 'GET /api/src/prime/home', 'GET /api/src/prime/search', 'GET /api/src/appletv/home', 'GET /api/src/appletv/search', 'GET /api/src/netflix/item/:id', 'GET /api/src/netflix/next/:id', 'POST /api/src/netflix/progress',
    'GET /api/src/ytv/item/:id', 'GET /api/src/ytv/next/:id', 'POST /api/src/ytv/progress', 'GET /api/src/prime/item/:id', 'GET /api/src/prime/next/:id', 'GET /api/src/appletv/next/:id', 'GET /api/src/appletv/item/:id',
    ...svc('/api/src/:sk', ['home', 'section/:key', 'section/:key/:what', 'search', 'children/:id', 'item/:id', 'next/:id', 'music/:key', 'music/:key/:what', 'mpl/:id', 'tracks/:id', 'img', 'subs/:id/:sub', 'live/groups', 'live/channels', 'live/guide'], ['progress', 'watched', 'live/fav']),
    'GET /api/src/tv/live/groups', 'GET /api/src/tv/live/channels', 'POST /api/plexlive/enable', // (Plex Channels: their own switch)
    'GET /api/scores', 'GET /api/scores/settings', 'POST /api/scores/settings', 'GET /api/scores/teams', 'GET /api/scores/img', 'GET /api/scores/sample', // (Scores: their own settings and strip)
    ...svc('/api/yt', ['status', 'signin', 'music-rate/:id', 'live', 'live/:cat', 'feed/:kind', 'channel/:id', 'next/:id', 'related/:id', 'autoplay'], ['signin', 'signout', 'enable', 'warm', 'music', 'music-rate', 'rate', 'music-warm', 'autoplay']),
    ...svc('/api/ytv', ['status', 'signin', 'guide', 'home', 'play', 'category', 'library'], ['signin', 'signout', 'open', 'leave']),
    ...svc('/api/prime', ['signin', 'status', 'playing', 'home', 'more', 'row', 'guide', 'search', 'subs'], ['signin', 'signout', 'open', 'seek', 'control', 'subs']),
    ...svc('/api/appletv', ['status', 'check', 'playing', 'home', 'row', 'room', 'search', 'subs'], ['signin', 'pair', 'signout', 'open', 'leave', 'seek', 'control', 'subs']),
    ...svc('/api/netflix', ['status', 'playing', 'home', 'more', 'search', 'title/:id', 'subs'], ['pair', 'control', 'profile', 'open', 'seek', 'subs', 'leave', 'close', 'signout']),
    ...svc('/api/web/:svc', ['status', 'playing', 'home', 'search', 'more', 'subs', 'profiles/pic/:n'], ['to-signin', 'pair', 'control', 'open', 'act', 'seek', 'subs', 'leave', 'close', 'signout', 'profiles', 'profiles/pick', 'profiles/pin', 'profiles/cancel']), // (profiles: their own sheet, public/svcwho.js)
    ...svc('/api/spotify', ['ready', 'liked/:id'], ['pair', 'liked', 'speed', 'seek', 'picture', 'release', 'signout']),
    ...svc('/api/gfn', ['status', 'signin', 'games', 'session'], ['signin', 'signout', 'session', 'ad']), 'DELETE /api/gfn/session',
    ...svc('/api/xbox', ['status', 'signin', 'games', 'consoles', 'consoles/:id/status'], ['signin', 'consoles/:id/wake', 'signout']),
    ...svc('/api/stremio', ['signin', 'streams/:id'], ['signin', 'signout', 'stream', 'addons/remove']),
    ...svc('/api/twitch', ['status', 'signin', 'top', 'categories', 'category/:name', 'search', 'following', 'channel/:login'], ['enable', 'signin', 'signout', 'follow']),
    'GET /api/games/art', 'GET /api/remote/games', 'POST /api/xfile/warm', 'POST /api/ps/pair', 'GET /api/ps/psn', 'GET /api/ps/psn/:id/status', 'POST /api/ps/signout',
    'POST /api/multi', 'GET /api/multi/:id', 'DELETE /api/multi/:id', 'GET /api/multi/:id/stream', 'GET /api/multi/:id/events', // (a multi-view of their own, on their own screen)
    'POST /api/multi/:id/tiles', 'DELETE /api/multi/:id/tiles/:slot', 'POST /api/multi/:id/tiles/:slot', 'POST /api/multi/:id/shape', 'POST /api/multi/:id/heard',
  ]);
  // A route of several actions (`:act`): the actions a friend has, and near ones refused. (Each action's own route, where it has
  // one, is listed above.)
  const ACTS = { 'POST /api/netflix/:act': [['leave', 'close', 'control', 'seek', 'subs'], ['anything-else']], 'POST /api/web/:svc/:act': [['leave', 'close', 'control', 'seek', 'subs'], ['anything']],
    'POST /api/prime/:act': [['control', 'seek', 'subs'], ['leave']], 'POST /api/appletv/:act': [['leave', 'control', 'seek', 'subs'], ['home']], 'POST /api/ytv/:act': [['leave'], ['control', 'seek', 'subs']],
    'POST /api/spotify/:act': [['seek', 'speed', 'picture', 'release'], ['ready', 'play']] };
  const NO = new Set(['GET /api/access', 'POST /api/access/revoke', 'GET /api/friends', 'POST /api/friends/:id', 'POST /api/friends/:id/cars/:sid/signout', 'POST /api/friends/:id/decline', 'POST /api/plex/link', 'GET /api/plex/link/:id',
    'POST /api/diag/notify-test', 'GET /api/diag', 'GET /api/diag/timings', 'GET /api/diag/log', 'GET /api/diag/speed', 'GET /api/diag/ytmusic', 'GET /api/diag/sources', 'GET /api/diag/encoders', 'GET /api/stream/test',
    'GET /api/appletv/first', 'GET /api/stremio/server', 'POST /api/stremio/server', 'POST /api/stremio/friend-torrents',
    'GET /api/games', 'GET /api/games/telemetry', 'GET /api/games/telemetry/:file', 'POST /api/games/ps/psn/:id/link', 'GET /api/games/ps/scan', 'POST /api/games/ps/register', 'GET /api/games/ps/:id/status', 'POST /api/games/ps/:id/wake',
    'POST /api/games/ps/:id/remove', 'POST /api/games/pc/window', 'POST /api/games/link', 'GET /api/games/pc/:id/status', 'POST /api/games/pc/:id/remove']);
  const admin = (k) => / \/api\/admin\//.test(k);
  const SAMPLE = { sk: 'plex', id: '101', code: 'ABCD2345', svc: 'disney', key: '1', what: 'all', sub: '3', name: 'x', login: 'someone', kind: 'home', cat: 'gaming', file: 'x', n: '1', sid: 'x' };
  const OVER = { '/api/multi/': { id: '0a1b2c3d4e5f', slot: '3' }, '/api/sources/': { sk: '0a1b2c3d' }, '/api/ps/psn/': { id: '0123456789abcdef' }, '/api/netflix/title/': { id: '81758875' }, '/api/xbox/consoles/': { id: 'F400000000000001' } };
  const fill = (k) => { const [m, p] = k.split(' '), o = Object.entries(OVER).find(([pre]) => p.startsWith(pre)); return [m, p.replace(/:(\w+)/g, (_, n) => (o && o[1][n]) || SAMPLE[n] || 'x1')]; };
  const unlisted = [...gated].filter(k => !YES.has(k) && !NO.has(k) && !ACTS[k] && !admin(k));
  const stale = [...YES, ...NO, ...Object.keys(ACTS)].filter(k => !gated.has(k));
  ok(!unlisted.length && !stale.length, `friends: each of the router's ${gated.size} routes behind the sign-in is listed as a friend's or not${unlisted.length ? ` (NOT LISTED: ${unlisted.join(', ')})` : ''}${stale.length ? ` (no such route: ${stale.join(', ')})` : ''}`);
  const wrongYes = [...YES].filter(k => !friendAllowed(...fill(k))), wrongNo = [...NO, ...[...gated].filter(admin)].filter(k => friendAllowed(...fill(k)));
  ok(!wrongYes.length, `friends: the ${YES.size} that are a friend's own are allowed${wrongYes.length ? ` (REFUSED: ${wrongYes.join(', ')})` : ''}`);
  ok(!wrongNo.length && [...gated].some(admin), `friends: the ${NO.size} owner's and ${[...gated].filter(admin).length} admin routes are refused${wrongNo.length ? ` (ALLOWED: ${wrongNo.join(', ')})` : ''}`);
  const actWrong = Object.entries(ACTS).flatMap(([k, [yes, no]]) => [...yes.filter(a => !friendAllowed(...fill(k.replace(':act', a)))), ...no.filter(a => friendAllowed(...fill(k.replace(':act', a))))].map(a => k.replace(':act', a)));
  ok(!actWrong.length, `friends: the routes of several actions answer each action as listed${actWrong.length ? ` (WRONG: ${actWrong.join(', ')})` : ''}`);
  // Near ones: a method a route doesn't have, a deeper or longer path, another source's settings, case, the test stream.
  const near = ['GET /api/car/state', 'POST /api/car/events', 'GET /api/car/follow', 'POST /api/car/statex', 'POST /api/car/state/x', 'GET /api/car/followers/level', 'POST /api/profiles', 'GET /api/profiles/switch', 'GET /api/sources/0a1b2c3d', 'GET /api/sources/0a1b2c3d/remove',
    'POST /api/sources/plex', 'POST /api/sources/youtube/remove', 'POST /api/sources/plex/remove', 'POST /api/sources/plex-friendown01x/remove', 'POST /api/sources/plex-friendown01x/refresh', 'POST /api/sources/plex-friendown01x/streams/remove', 'GET /api/sources/plex-friendown01x', 'POST /api/sources/plex-FRIENDOWN/libraries', 'POST /api/sources/plex-/libraries', 'POST /api/sources/plex-friendown01xyz/libraries', 'POST /api/sources/plexx/libraries', 'GET /api/sources/youtube/libraries', 'POST /api/sources/plex-a/libraries/x', 'POST /api/src/plex/home', 'DELETE /api/src/plex/home', 'GET /api/src/plex/home/x', 'GET /api/src/plex/progress', 'GET /api/src/plex/item/1/x',
    'GET /api/stream/test', 'GET /api/stream/TEST/x', 'POST /api/multi/0a1b2c3d4e5f/tiles/4', 'DELETE /api/multi/0a1b2c3d4e5f/tiles/x', 'PUT /api/multi/0a1b2c3d4e5f/shape', 'GET /api/multi/0a1b2c3d4e5f/tiles', 'GET /api/stream/plex/1/x', 'GET /api/twitch/top/x', 'GET /api/twitch/category', 'GET /api/yt/feed/a/b', 'POST /api/yt/status', 'GET /api/yt/enable', 'POST /api/netflix/status', 'GET /api/netflix/open',
    'POST /api/web/disney/home', 'GET /api/web/disney/pair', 'GET /api/web/disney/profiles/pick', 'GET /api/web/disney/profiles', 'GET /api/web/disney/profiles/cancel', 'GET /api/web/disney/profiles/pic/123', 'GET /api/web/disney/profiles/pic/x', 'POST /api/web/disney/profiles/pin/1', 'POST /api/remote/session', 'GET /api/remote/cmd', 'POST /api/watch/events', 'GET /api/watch/cmd', 'GET /api/accounts/name', 'GET /api/spotify/pair', 'POST /api/spotify/ready',
    'GET /api/admin/live', 'GET /api/Admin/live', 'GET /API/car/state', 'POST /api/CAR/state', 'GET /api/diag/', 'PUT /api/car/state', 'DELETE /api/car/queue'];
  // Their Plex servers: which libraries show for them (the owner's as shared with them, and the others on their account), and a name for one of their own.
  const plexOwn = ['GET /api/sources/plex/libraries', 'POST /api/sources/plex/libraries', 'GET /api/sources/plex-friendown01x/libraries', 'POST /api/sources/plex-friendown01x/libraries', 'POST /api/sources/plex-friendown01x'].filter(k => !friendAllowed(...k.split(' ')));
  ok(!plexOwn.length, `friends: their Plex servers’ libraries, and a name for their own${plexOwn.length ? ` (REFUSED: ${plexOwn.join(', ')})` : ''}`);
  const nearWrong = near.filter(k => friendAllowed(...k.split(' ')));
  ok(!nearWrong.length, `friends: ${near.length} near ones refused (a method a route doesn't have, a longer path, another source's settings, case)${nearWrong.length ? ` (ALLOWED: ${nearWrong.join(', ')})` : ''}`);
  // A friend's phone, watch-along device and chooser reach no more than a friend does (each list sits inside this one).
  const inside = (list) => list.filter(r => !friendAllowed(...fill(r)));
  const out = [...inside(remote.PHONE), ...inside(remote.CHOOSER), ...inside(['GET /api/watch/session', 'GET /api/watch/events', 'GET /api/watch/clock', 'GET /api/watch/mirror', 'GET /api/watch/art', 'GET /api/watch/view', 'GET /api/watch/subs/:sub', 'POST /api/watch/cmd', 'POST /api/watch/leave'].filter(k => watch.allowed(...fill(k))))];
  ok(!out.length, `friends: a friend's phone (${remote.PHONE.length}), a chooser (${remote.CHOOSER.length}) and a watch-along device reach only what a friend may${out.length ? ` (NOT A FRIEND'S: ${out.join(', ')})` : ''}`);
}

fs.rmSync(dir, { recursive: true, force: true });
console.log(failed ? `\n${failed} failed` : '\nroutes: all passed');
process.exit(failed ? 1 : 0);
