// End-to-end check of friends and Plex Home profiles against the mock Plex.
// Needs both running:
//   node test/mock-plex.mjs
//   CONFIG_DIR=<empty dir with tesflix.json = {"plex":{"token":"mock-token","user":"mock"},"plexLibs":{"shown":["1"],"chosen":true},"owner":{"provider":"plex","id":"uuid-mockowner","label":"mockowner"}}>
//   PLEX_URL=http://127.0.0.1:32499 PLEX_TV_URL=http://127.0.0.1:32499/tv PLEX_DISCOVER_URL=http://127.0.0.1:32499/discover PORT=8097 ACCESS_CODE=DEV node server.js
// then: node test/friends-test.mjs
import http from 'node:http';
const BASE = process.env.BASE || 'http://127.0.0.1:8097';
const MOCK = process.env.MOCK || 'http://127.0.0.1:32499';
let failed = 0;
const ok = (cond, what) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}`); if (!cond) failed++; };

// A response left open (an event stream) is kept: one nothing refers to is closed when memory is collected (Node 26), and the
// server then takes that screen for off.
const held = [];
function jar() {
  const c = new Map();
  return {
    cookie: () => [...c].map(([k, v]) => `${k}=${v}`).join('; '),
    async req(method, path, body, raw = false) {
      const r = await fetch(BASE + path, {
        method, headers: { 'Content-Type': 'application/json', Cookie: [...c].map(([k, v]) => `${k}=${v}`).join('; ') },
        body: body && method !== 'GET' ? JSON.stringify(body) : undefined,
      });
      for (const sc of r.headers.getSetCookie()) { const [kv] = sc.split(';'); const i = kv.indexOf('='); c.set(kv.slice(0, i), kv.slice(i + 1)); }
      if (raw) { held.push(r); return r; }
      const text = await r.text();
      let j = null; try { j = JSON.parse(text); } catch {}
      return { status: r.status, body: j };
    },
  };
}
const wait = (ms) => new Promise(r => setTimeout(r, ms));

async function plexSignIn(car, user) {
  const d = (await car.req('POST', '/api/auth/device')).body;
  await fetch(`${MOCK}/_nextUser?u=${user}`, { method: 'POST' });
  const phone = jar();
  await phone.req('POST', `/api/auth/device/${d.code}/plex/start`);
  await wait(3300);
  const check = await phone.req('POST', `/api/auth/device/${d.code}/plex/check`);
  const got = await car.req('GET', `/api/auth/device/${d.code}?s=${d.secret}`);
  return { check, got };
}

// The sign-in screen's posters: Plex Discover's public hubs only, open before sign-in.
const stranger = jar();
const art = (await stranger.req('GET', '/api/signin-art')).body;
ok(art.posters.length === 12, 'sign-in posters come from Discover’s trending hub, not the watchlist');
const pimg = await stranger.req('GET', art.posters[0], null, true);
ok(pimg.status === 200 && /^image\//.test(pimg.headers.get('content-type')), '…and load without signing in');
ok((await stranger.req('GET', '/api/signin-art/99', null, true)).status === 404, '…only those posters');

const owner = jar();
ok((await owner.req('POST', '/api/login', { code: 'DEV' })).status === 200, 'owner signs in');
let s = (await owner.req('GET', '/api/session')).body;
// (The servers shared with the owner are listed from plex.tv in the background, never waited on: here within a few seconds.)
for (let i = 0; i < 20 && !(s.sources || []).some(x => x.id === 'plex-sharedsam01x'); i++) { await wait(250); s = (await owner.req('GET', '/api/session')).body; }
// A server a Plex friend shares with the owner: listed after the owner's own, none of its libraries shown until turned on
// in Settings, then read with its own access token; nothing else about it to change.
const sam = (s.sources || []).find(x => x.id === 'plex-sharedsam01x') || {};
ok(s.sources.map(x => x.id).slice(0, 2).join() === 'plex,plex-sharedsam01x' && sam.shared === true && sam.from === 'Sam' && sam.detail === 'Shared by Sam · none shown yet' && sam.librariesChosen === true, 'the owner sees the server Sam shares with them, after their own, marked shared, nothing shown yet');
const seenSam = async () => ((await (await fetch(`${MOCK}/_seen`, { headers: { 'X-Plex-Token': 'mock-token' } })).json()).tokens || {})['sam-share'] || 0;
let samBefore = await seenSam();
let samHome = await owner.req('GET', '/api/src/plex-sharedsam01x/home');
ok(samHome.status === 200 && !samHome.body.continue.length && !samHome.body.sections.length && (await seenSam()) === samBefore, '…its Home is empty, and the server isn’t asked');
const samLibs = (await owner.req('GET', '/api/sources/plex-sharedsam01x/libraries')).body;
ok(samLibs.libraries.length > 1 && samLibs.libraries.every(l => l.hidden), '…its libraries are listed, each turned off');
ok((await owner.req('POST', '/api/sources/plex-sharedsam01x/libraries', { shown: ['1'] })).status === 200, '…one is turned on');
samBefore = await seenSam();
samHome = await owner.req('GET', '/api/src/plex-sharedsam01x/home');
ok(samHome.status === 200 && samHome.body.sections.map(x => x.key).join() === '1' && (samHome.body.continue[0] || {}).sk === 'plex-sharedsam01x' && (await seenSam()) > samBefore, '…then only it shows, read with the access token Plex gave for it');
ok((await owner.req('GET', '/api/session')).body.sources.find(x => x.id === 'plex-sharedsam01x').detail === 'Shared by Sam · 1 library shown', '…and Settings says how many show');
ok((await owner.req('GET', '/api/src/plex-sharedsam01x/section/2')).status === 404, '…a library left off can’t be opened');
// Played as Plex's apps play it: its Plex is asked first; the file as it is when it says so, else its conversion, a subtitle drawn in.
const seenOf = async () => (await (await fetch(`${MOCK}/_seen`, { headers: { 'X-Plex-Token': 'mock-token' } })).json());
let pv = await owner.req('GET', '/api/stream/plex-sharedsam01x/101?t=0', null, true);
let mockSeen = await seenOf();
ok(pv.status === 200 && pv.headers.get('x-video') === 'copy' && mockSeen.decisions.some(d => d.directPlay === '1' && d.direct), '…a title its Plex lets the car play as it is plays as it is, after asking');
await pv.body.cancel();
const before720 = mockSeen.transcodes.length;
pv = await owner.req('GET', '/api/stream/plex-sharedsam01x/101?t=0&q=720', null, true);
mockSeen = await seenOf();
ok(pv.status === 200 && pv.headers.get('x-video') === 'transcode:plex' && mockSeen.transcodes.length === before720 + 1 && mockSeen.transcodes.at(-1).subtitles === 'none', '…at a quality its Plex won’t play as it is, its Plex converts it');
await pv.body.cancel();
pv = await owner.req('GET', '/api/stream/plex-sharedsam01x/101?t=0&s=852703', null, true);
mockSeen = await seenOf();
const burned = mockSeen.transcodes.at(-1) || {};
ok(pv.status === 200 && pv.headers.get('x-video') === 'transcode:plex' && burned.subtitles === 'burn' && burned.subtitleStreamID === '852703' && burned.decidedFirst, '…and a subtitle chosen is drawn in by its Plex, its decision asked first');
ok(burned.location === 'wan' && mockSeen.audioPicks.at(-1).subtitleStreamID === '852703', '…asked as from outside, the subtitle picked on the file first');
await pv.body.cancel();
pv = await owner.req('GET', '/api/stream/plex-sharedsam01x/101?t=0', null, true);
mockSeen = await seenOf();
ok(pv.status === 200 && mockSeen.audioPicks.at(-1).subtitleStreamID === '0', '…and turned off, it is put back to none on that server');
await pv.body.cancel();
pv = await owner.req('GET', '/api/stream/plex-sharedsam01x/101?t=0&s=999', null);
ok(pv.status === 502 && pv.body.code === 'PLEX_REFUSED', '…a conversion its Plex refuses is said to be refused, nothing else tried');
// The owner's own server: a subtitle drawn as pictures (a Blu-ray's) is listed when it has no text twin, and drawn into the
// video by Plex as it converts it; text subtitles still come apart, and the file plays as it is without one.
{
  const film = (await owner.req('GET', '/api/src/plex/item/101')).body || {};
  const subs = (film.tracks || {}).subs || [];
  ok(subs.map(x => `${x.id}${x.picture ? 'p' : ''}${x.forced ? 'f' : ''}`).join() === '701,703pf', 'picture subtitles: listed after the text ones, marked, and one with a text twin left out');
  const before = (await seenOf()).transcodes.length;
  let v = await owner.req('GET', '/api/stream/plex/101?t=0&s=703', null, true);
  let seen = await seenOf();
  const t = seen.transcodes.at(-1) || {};
  ok(v.status === 200 && v.headers.get('x-video') === 'transcode:plex' && seen.transcodes.length === before + 1 && t.subtitles === 'burn' && t.subtitleStreamID === '703', '…one chosen: the owner\'s Plex converts the film with it drawn in');
  await v.body.cancel();
  v = await owner.req('GET', '/api/stream/plex/101?t=0', null, true);
  seen = await seenOf();
  ok(v.status === 200 && v.headers.get('x-video') === 'copy' && seen.transcodes.length === before + 1 && seen.audioPicks.at(-1).subtitleStreamID === '0', '…turned off: the file as it is again, and the subtitle put back to none on the server');
  await v.body.cancel();
}
// Its subtitles are the main screen's, in the picture: never fetched alone (a following screen's or a device's own pick
// can't be delivered), and the screen's report says so to those that copy its picture (lib/remote.js `inPicture`).
{
  const SUBCAR = 'friends-test-subs-01';
  const evStop = new AbortController();
  const ev = await fetch(`${BASE}/api/car/events?car=${SUBCAR}&screen=s1`, { headers: { Cookie: owner.cookie() }, signal: evStop.signal });
  held.push(ev); // (closed below: a screen left on would be counted on Live further down)
  const asked = await seenSam();
  const sr = await owner.req('GET', '/api/src/plex-sharedsam01x/subs/101/852703?from=0');
  ok(ev.status === 200 && sr.status === 404 && sr.body.code === 'SUBS_IN_PICTURE' && (await seenSam()) === asked, '…its subtitles are never fetched alone: 404, its Plex not asked (they come drawn in)');
  const pc = (await owner.req('POST', '/api/car/remote-code', { car: SUBCAR, level: 'control' })).body.code;
  const phone = jar();
  const joined = await phone.req('POST', `/api/remote/join/${pc}`, {});
  const stateOf = async (st) => { await owner.req('POST', '/api/car/state', { car: SUBCAR, state: st }); return ((await phone.req('GET', '/api/remote/session')).body || {}).state || {}; };
  const shared = await stateOf({ view: 'player', sk: 'plex-sharedsam01x', id: '101', title: 'A film', subId: '852703', tracks: { subs: [{ id: '852703', label: 'English' }], audio: [] } });
  const own = await stateOf({ view: 'player', sk: 'plex', id: '101', title: 'A film', inPicture: true, tracks: { subs: [{ id: '852703', label: 'English' }], audio: [] } });
  ok(joined.status === 200 && shared.inPicture === true && shared.subId === '852703' && own.view === 'player' && !('inPicture' in own), `…the report of a title from it is marked inPicture by the server; the owner's own Plex isn't, whatever the screen says (${shared.inPicture}, ${own.inPicture})`);
  await stateOf({ view: 'browse' });
  await phone.req('POST', '/api/remote/leave', {});
  evStop.abort();
  await wait(300);
}
const kim = (await owner.req('GET', '/api/session')).body.sources.find(x => x.id === 'plex-sharedkim02x');
const kimLibs = await owner.req('GET', '/api/sources/plex-sharedkim02x/libraries');
ok(!!kim && kimLibs.status === 403 && kimLibs.body.code === 'NO_SHARE', 'a server plex.tv lists without an access token is never asked with the owner’s own');
ok((await owner.req('POST', '/api/sources/plex-sharedsam01x/remove', {})).status === 403 && (await owner.req('POST', '/api/sources/plex-sharedsam01x', { name: 'Mine' })).status === 403, '…and it can’t be removed or renamed here');
// Skip Intro / Credits and the next episode (Plex markers and the show's episode order).
const ep = (await owner.req('GET', '/api/src/plex/item/102')).body;
ok(ep.markers.map(m => `${m.type}:${m.start}-${m.end}`).join() === 'intro:5-15,credits:50-60', 'an episode carries its intro and credits markers');
ok((await owner.req('GET', '/api/src/plex/next/102')).body.next.id === '103', '…and knows the next episode');
ok((await owner.req('GET', '/api/src/plex/next/101')).body.next === null, '…a movie has none');
ok(s.role === 'owner' && s.friendRequests === 0, 'owner session, no requests');
let fl = (await owner.req('GET', '/api/friends')).body;
ok(fl.friends.map(f => f.name).join() === 'Dana,Jamie,Robin', 'owner sees his Plex friends and Plex Home, not managed users or other servers’ friends');
ok(fl.friends.find(f => f.name === 'Robin').home && fl.friends.find(f => f.name === 'Robin').id === 'p:0123abcd4567ef89', '…Home people marked, by their Plex id');
ok(fl.friends.find(f => f.name === 'Dana').libraries === 6, '…with how many libraries each has');
fl = (await owner.req('POST', `/api/friends/${encodeURIComponent(fl.friends.find(f => f.name === 'Dana').id)}`, { on: true })).body;
ok(fl.friends.find(f => f.name === 'Dana').on, 'owner switches Dana on before Dana signs in');

// A stranger (no access to the owner's server) is turned away.
const strangerCar = jar();
const st = await plexSignIn(strangerCar, 'stranger');
ok(st.check.status === 403 && st.check.body.code === 'NOT_ALLOWED', 'a stranger can’t sign in');

// Jamie signs in before being switched on: waits.
const car = jar();
const j = await plexSignIn(car, 'friend1');
ok(j.check.body.friend === true && j.check.body.waiting === true, 'Jamie signs in as a friend, waiting');
ok(j.got.body.state === 'approved', 'Jamie’s car gets a session');
s = (await car.req('GET', '/api/session')).body;
ok(s.role === 'friend' && s.friend.state === 'waiting' && !s.sources, 'Jamie’s car shows waiting, no sources');
ok((await car.req('GET', '/api/src/plex/home')).body.code === 'FRIEND_WAITING', 'Jamie can’t browse yet');
s = (await owner.req('GET', '/api/session')).body;
ok(s.friendRequests === 1, 'the owner has one request');
fl = (await owner.req('GET', '/api/friends')).body;
const jamie = fl.friends.find(f => f.name === 'Jamie');
ok(jamie.request && !jamie.on && jamie.signedIn, 'Jamie shows as a request');

// Let in.
fl = (await owner.req('POST', `/api/friends/${encodeURIComponent(jamie.id)}`, { on: true })).body;
ok(fl.friends.find(f => f.name === 'Jamie').on, 'owner lets Jamie in');
s = (await car.req('GET', '/api/session')).body;
ok(s.friend.state === 'on' && s.sources.map(x => x.id).join() === 'plex,plex-friendown01x,youtube', 'Jamie sees the owner’s Plex, their own server and YouTube');
const before = (await (await fetch(`${MOCK}/_seen`, { headers: { 'X-Plex-Token': 'mock-token' } })).json()).tokens || {};
let h = await car.req('GET', '/api/src/plex/home');
ok(h.status === 200 && h.body.continue.length > 0, 'Jamie’s Home loads');
let after = (await (await fetch(`${MOCK}/_seen`, { headers: { 'X-Plex-Token': 'mock-token' } })).json()).tokens;
ok((after['friend-access'] || 0) > (before['friend-access'] || 0), '…with Jamie’s own access token');
h = await car.req('GET', '/api/src/plex-friendown01x/home');
ok(h.status === 200 && (h.body.continue[0] || {}).sk === 'plex-friendown01x', 'Jamie’s own server loads, items carry its source');
ok(/\/api\/src\/plex-friendown01x\/img/.test((h.body.continue[0] || {}).thumb || ''), '…and its images go to that server');

// Settings → Sources for a friend's Plex servers (2026-12-10): which libraries show for them, and a name for their own server.
{
  const libs = (await car.req('GET', '/api/sources/plex-friendown01x/libraries')).body, keys = (libs.libraries || []).map(l => String(l.key));
  ok(keys.length > 1 && libs.libraries.every(l => !l.hidden), `Jamie’s own server lists its libraries, all showing until chosen (${keys.join(',')})`);
  const all0 = (await car.req('GET', '/api/src/plex-friendown01x/home')).body.sections.map(x => String(x.key));
  ok((await car.req('POST', '/api/sources/plex-friendown01x/libraries', { shown: [keys[0]] })).status === 200, '…Jamie leaves one on');
  const one = (await car.req('GET', '/api/src/plex-friendown01x/home')).body.sections.map(x => String(x.key));
  const off = all0.find(k => k !== keys[0]);
  ok(all0.length > 1 && one.join() === keys[0] && (await car.req('GET', `/api/src/plex-friendown01x/section/${off}`)).status === 404, `…then only it shows (${all0.join(',')} → ${one.join(',')}), and a library left off can’t be opened`);
  const oLibs = (await car.req('GET', '/api/sources/plex/libraries')).body, oKeys = (oLibs.libraries || []).map(l => String(l.key));
  const ownerBefore = JSON.stringify((await owner.req('GET', '/api/sources/plex/libraries')).body);
  ok(oKeys.length > 0 && (await car.req('POST', '/api/sources/plex/libraries', { shown: [oKeys[0]] })).status === 200 && (await car.req('GET', '/api/src/plex/home')).body.sections.map(x => String(x.key)).join() === oKeys[0], 'Jamie chooses which of the owner’s shared libraries show for them');
  ok(JSON.stringify((await owner.req('GET', '/api/sources/plex/libraries')).body) === ownerBefore, '…the owner’s own choice is as it was');
  const named = await car.req('POST', '/api/sources/plex-friendown01x', { name: '  Den server  ' });
  ok(named.status === 200 && named.body.name === 'Den server' && (await car.req('GET', '/api/session')).body.sources.find(x => x.id === 'plex-friendown01x').name === 'Den server', 'Jamie names their own server');
  ok(!(await owner.req('GET', '/api/session')).body.sources.some(x => x.name === 'Den server'), '…for themselves alone');
  const no = [await car.req('POST', '/api/sources/plex', { name: 'Mine' }), await car.req('POST', '/api/sources/plex-friendown01x/remove', {}), await car.req('POST', '/api/sources/plex/remove', {}), await car.req('POST', '/api/sources/plex-friendown01x/refresh', {}), await car.req('POST', '/api/sources/plex-sharedsam01x/libraries', { shown: ['1'] })];
  ok(no.slice(0, 4).every(r => r.status === 403) && no[4].status === 404, `…never the owner’s name, removing or refreshing a server, or a server that isn’t theirs (${no.map(r => r.status).join(', ')})`);
  // Back to everything, as the checks after this expect.
  await car.req('POST', '/api/sources/plex-friendown01x/libraries', { shown: keys }); await car.req('POST', '/api/sources/plex/libraries', { shown: oKeys });
}

// Live TV is each person's own. The stand-in Plex also serves a playlist (run-friends.mjs lets the server treat
// that one address as being on the internet); every other address on this machine stands for the owner's home network.
{
  const phone = jar();
  ok((await car.req('POST', '/api/pair', {})).status === 403, 'Jamie can’t make a code for "Add a source"');
  let p = (await car.req('POST', '/api/pair', { for: 'tv' })).body;
  ok(String(p.url).endsWith('&t=iptv'), 'Jamie makes a code for Live TV');
  ok((await phone.req('POST', `/api/pair/${p.code}/plex/start`)).status === 404, '…which adds nothing but Live TV');
  const home = (r) => r.status === 400 && String(r.body.error).includes('home network');
  ok(home(await phone.req('POST', `/api/pair/${p.code}/m3u`, { url: 'http://127.0.0.1:9/list.m3u' })), 'Jamie’s playlist on the home network is refused');
  ok(home(await phone.req('POST', `/api/pair/${p.code}/xtream`, { server: '192.168.1.1', username: 'a', password: 'b' })), '…and a provider login there');
  ok(home(await phone.req('POST', `/api/pair/${p.code}/stream`, { url: 'http://nas.lan/cam.m3u8' })), '…and a stream link there');
  ok(home(await phone.req('POST', `/api/pair/${p.code}/stream`, { url: `${MOCK}/iptv/away` })), '…and one on the internet that sends the server on to the home network');
  ok(home(await phone.req('POST', `/api/pair/${p.code}/m3u`, { url: `${MOCK}/iptv/list.m3u`, guide: 'http://10.0.0.5/guide.xml' })), '…and a guide there');
  ok((await phone.req('POST', `/api/pair/${p.code}/m3u`, { url: `${MOCK}/iptv/list.m3u` })).status === 200, 'Jamie adds a playlist that is on the internet');
  ok((await phone.req('POST', `/api/pair/${p.code}/m3u`, { url: `${MOCK}/iptv/list.m3u` })).status === 410, '…and the code works once');
  const mine = (await car.req('GET', '/api/sources')).body.sources.find(x => x.kind === 'm3u');
  ok(!!mine && !(await owner.req('GET', '/api/sources')).body.sources.some(x => x.kind === 'm3u'), 'it is in Jamie’s sources, not the owner’s');
  const g = (await car.req('GET', `/api/src/${mine.id}/live/groups`)).body;
  ok(g.groups.map(x => x.name).join() === 'News,Sports' && (await car.req('GET', `/api/src/${mine.id}/live/channels?group=News`)).body.channels[0].name === 'Friend News', 'Jamie’s channels load');
  ok((await owner.req('GET', `/api/src/${mine.id}/live/groups`)).status === 404 && (await owner.req('POST', `/api/sources/${mine.id}/remove`, {})).status === 404, 'the owner can’t open or remove Jamie’s');
  // A Stremio add-on by its link: each person's own too, with a code that adds nothing else.
  {
    let a = (await car.req('POST', '/api/pair', { for: 'stremio' })).body;
    ok(String(a.url).endsWith('&t=stremio') && (await phone.req('GET', `/api/pair/${a.code}`)).status === 200 && (await phone.req('POST', `/api/pair/${a.code}/m3u`, { url: `${MOCK}/iptv/list.m3u` })).status === 404, 'Jamie makes a code for a Stremio add-on, which adds no Live TV');
    const add = (url) => phone.req('POST', `/api/pair/${a.code}/stremio`, { url });
    ok(home(await add('http://192.168.1.9:3000/manifest.json')) && home(await add(`${MOCK}/addon/away/manifest.json`)), 'Jamie’s add-on on the home network is refused, and one that sends the server on to it');
    const got = await add(`${MOCK}/addon/s3cret/manifest.json`);
    ok(got.status === 200 && got.body.name === 'Mock add-on' && got.body.where === 'stremio' && (await add(`${MOCK}/addon/s3cret/manifest.json`)).status === 410, '…one on the internet is added, and the code works once');
    const src = (await car.req('GET', '/api/sources')).body.sources.find(x => x.id === 'stremio');
    const page = (await car.req('GET', '/api/src/stremio/home')).body, sheet = (await car.req('GET', '/api/stremio/streams/movie%7Cmk1')).body;
    ok(src && src.addons.length === 1 && page.browse.some(r => r.items[0].title === 'Mock film') && sheet.streams[0].name === 'Mock 1080p' && !JSON.stringify([src, page, sheet]).includes('s3cret'), '…its titles and streams show, and no page carries its link');
    ok((await car.req('GET', '/api/src/stremio/item/movie%7Cmk1?play=1')).status !== 200, '…a stream of it at home isn’t played');
    ok(!(await owner.req('GET', '/api/sources')).body.sources.some(x => x.id === 'stremio') && (await owner.req('GET', '/api/stremio/streams/movie%7Cmk1')).status === 404, '…and the owner has none of it');
    await car.req('POST', '/api/stremio/addons/remove', { id: src.addons[0].id });
    ok(!(await car.req('GET', '/api/sources')).body.sources.some(x => x.id === 'stremio'), '…removed, Stremio is gone from Jamie’s sources');
  }
  p = (await owner.req('POST', '/api/pair', { for: 'tv' })).body;
  ok((await phone.req('POST', `/api/pair/${p.code}/m3u`, { url: `${MOCK}/iptv/list.m3u` })).status === 200, 'the owner adds one of their own');
  const theirs = (await owner.req('GET', '/api/sources')).body.sources.find(x => x.kind === 'm3u');
  ok(theirs.id !== mine.id && (await car.req('GET', '/api/sources')).body.sources.filter(x => x.kind === 'm3u').length === 1, 'Jamie doesn’t see the owner’s');
  ok((await car.req('GET', `/api/src/${theirs.id}/live/groups`)).status === 404 && (await car.req('POST', `/api/sources/${theirs.id}/remove`, {})).status === 404
    && (await car.req('POST', `/api/sources/${theirs.id}`, { name: 'Mine now' })).status === 404 && (await car.req('GET', `/api/sources/${theirs.id}/libraries`)).status === 404, '…or open, rename or remove it');
  ok((await car.req('POST', `/api/sources/${mine.id}`, { name: 'Jamie TV', hiddenGroups: ['Sports'] })).status === 200 && (await car.req('POST', `/api/sources/${mine.id}/refresh`, {})).body.channels === 2
    && (await car.req('GET', `/api/sources/${mine.id}/libraries`)).status === 200, 'Jamie renames, hides a group of, and refreshes their own');
  ok((await car.req('GET', '/api/sources')).body.sources.find(x => x.id === mine.id).name === 'Jamie TV', '…and the name is kept');
  ok((await owner.req('POST', `/api/sources/${theirs.id}/remove`, {})).status === 200, 'the owner removes their own');
  ok((await car.req('POST', `/api/sources/${mine.id}/remove`, {})).status === 200 && !(await car.req('GET', '/api/sources')).body.sources.some(x => x.kind === 'm3u'), 'Jamie removes theirs');
}
// Plex Channels (lib/plexlive.js): Plex's free channels on the Live TV page, each person's own switch, read with their own
// Plex sign-in. The stand-in Plex answers as Plex's channel service (run-friends.mjs: PLEX_EPG_URL) and keeps every ask
// with its token and whether TesFlix or ffmpeg made it.
{
  const epg = async () => (await seenOf()).epg;
  const mineOf = async (who) => ((await who.req('GET', '/api/sources')).body.sources || []).find(x => x.id === 'plexlive');
  ok(!(await mineOf(owner)) && !(await mineOf(car)), 'Plex Channels is off for each person until they turn it on');
  ok((await owner.req('POST', '/api/plexlive/enable', { on: true })).body.on === true, 'the owner turns on Plex Channels');
  const info = await mineOf(owner);
  ok(!!info && info.live === true && info.kindLabel === 'Plex Channels' && !(await mineOf(car)), '…a Live TV source of theirs, not Jamie’s');
  let before = (await epg()).length;
  const g = (await owner.req('GET', '/api/src/tv/live/groups')).body;
  let asked = (await epg()).slice(before);
  ok(g.groups.map(x => `${x.name} ${x.count}`).join() === 'Featured 1,Movies 1,News 1,Classics 1,Other 1', `…Plex’s categories are its groups, in Plex’s order (${g.groups.map(x => `${x.name} ${x.count}`).join()})`);
  ok(asked.some(a => a.path === '/epg/lineups/plex/channels' && a.token === 'mock-token') && asked.filter(a => a.path === '/epg/').every(a => a.token === ''), '…the lineup asked with the owner’s Plex token (the categories need none)');
  const news = (await owner.req('GET', '/api/src/tv/live/channels?group=News')).body;
  const ch = news.channels[0] || {};
  ok(news.channels.length === 1 && ch.name === 'Mock News' && ch.sk === 'plexlive' && ch.later === true && ch.now === null, '…News holds one channel (the one with DRM and the hidden one are left out), its guide still to come');
  before = (await epg()).length;
  const gd = (await owner.req('GET', `/api/src/plexlive/live/guide?ids=${encodeURIComponent(ch.id)}`)).body.channels[0] || {};
  const grids = (await epg()).slice(before).filter(a => a.path === '/epg/grid');
  ok(gd.now && gd.now.title === 'Mock Morning' && gd.next && gd.next.title === 'Mock Film' && grids.length === 1 && grids[0].token === 'mock-token', '…its guide once it is in view: now (a show by its name) and next, one ask with the owner’s token');
  const again = (await owner.req('GET', '/api/src/tv/live/channels?group=News')).body.channels[0] || {};
  ok(again.later === false && again.now && again.now.title === 'Mock Morning', '…kept: the list has it from then on');
  const gl = (await owner.req('GET', '/api/src/tv/live/channels?group=News&grid=1')).body.channels[0] || {}, ga = gl.airs || [];
  ok(ga.length === 2 && ga[0].t === 'Mock Morning' && ga[0].se === 1 && ga[0].ep === 4 && ga[1].t === 'Mock Film' && ga[1].y === 1999 && !('airs' in again),
    `…the Live TV page’s grid has its programmes, with an episode’s season and number and a film’s year (${ga.map(a => [a.t, a.se, a.ep, a.y].filter(Boolean).join(' ')).join(', ')})`);
  const all = (await owner.req('GET', `/api/src/tv/live/channels?group=${encodeURIComponent(':all')}&grid=1&start=0`)).body, ga2 = (await owner.req('GET', '/api/src/tv/live/groups')).body;
  ok((all.channels || []).map(c => c.name).join() === 'Mock News,Mock Movies,Odd Channel' && all.total === 3 && all.next === null && ga2.all === 3,
    `…All: every channel once, in the lineup’s own order, with its count (${(all.channels || []).map(c => c.name).join()})`);
  const n0 = Date.now(), sp =(await owner.req('GET', `/api/src/plexlive/live/guide?ids=${encodeURIComponent(ch.id)}&from=${n0 - 1800e3}&to=${n0 + 3 * 3600e3}`)).body.channels[0] || {};
  ok((sp.airs || []).map(a => a.t).join() === 'Mock Morning,Mock Film', '…and a stretch of the grid asked for as the page moves on');
  before = (await epg()).length;
  const pic = await owner.req('GET', `${ch.logo}&w=176&h=176`, null, true);
  ok(pic.status === 200 && /^image\//.test(pic.headers.get('content-type')) && (await epg()).slice(before).every(a => a.token === ''), '…its logo loads, and no token goes with it');
  before = (await epg()).length;
  const st = await owner.req('GET', `/api/stream/plexlive/${encodeURIComponent(ch.id)}?t=0`, null, true);
  let bytes = 0;
  if (st.status === 200) { const rd = st.body.getReader(); while (bytes < 20000) { const x = await rd.read(); if (x.done) break; bytes += x.value.length; } await rd.cancel().catch(() => {}); } else await st.body.cancel().catch(() => {});
  const plays = (await epg()).slice(before), media = plays.filter(a => /^\/epg(-ads)?\/(library|seg)\//.test(a.path));
  ok(st.status === 200 && bytes > 0, `…a channel plays (${st.status}, ${bytes} bytes)`);
  ok(plays.some(a => a.path === '/epg/library/parts/p01.m3u8' && a.token === 'mock-token') && plays.filter(a => /^\/epg\/library\/parts\/p01\/\d+\.m3u8$/.test(a.path)).every(a => a.token === 'mock-token' && a.path === plays.find(b => /^\/epg\/library\/parts\/p01\/\d+\.m3u8$/.test(b.path)).path) && plays.some(a => a.path.startsWith('/epg-ads/seg/')),
    '…its list asked with the owner’s token, one picture size picked, its pieces with no file ending read');
  ok(media.length > 0 && media.every(a => a.ua.startsWith('TesFlix')), `…every part of it fetched by TesFlix’s relay, never by ffmpeg, whose command line would carry the token (${[...new Set(media.map(a => a.ua.split('/')[0]))].join(', ')})`);
  const it = (await owner.req('GET', `/api/src/plexlive/item/${encodeURIComponent(ch.id)}?q=1080`)).body;
  ok(it.live === true && it.guided === true && it.title === 'Mock Morning' && it.station === 'Mock News', '…the player says what is on');
  ok((await owner.req('POST', '/api/src/plexlive/live/fav', { id: ch.id, on: true })).status === 200, '…the owner keeps it as a favorite');
  const og = (await owner.req('GET', '/api/src/tv/live/groups')).body, ofav = (await owner.req('GET', `/api/src/tv/live/channels?group=${encodeURIComponent(':fav')}`)).body;
  ok(og.favorites === 1 && og.recent === 1 && ofav.channels.map(c => c.name).join() === 'Mock News', '…in Favorites, and in Recent from its playing');
  const sent = JSON.stringify([info, g, news, gd, again, gl, all, sp, it, og, ofav,(await owner.req('GET', '/api/session')).body]);
  ok(!sent.includes('mock-token') && !sent.includes('X-Plex-Token'), 'nothing the page is sent carries the Plex token');
  // Jamie: their own switch, their own sign-in, their own favorites and groups.
  ok((await car.req('POST', '/api/plexlive/enable', {})).body.on === true, 'Jamie turns on their own Plex Channels');
  before = (await epg()).length;
  const jg = (await car.req('GET', '/api/src/tv/live/groups')).body;
  asked = (await epg()).slice(before).filter(a => a.path === '/epg/lineups/plex/channels');
  ok(asked.length === 1 && asked[0].token === 'tok-friend1' && jg.favorites === 0 && jg.recent === 0, '…read with Jamie’s own Plex sign-in, without the owner’s favorites or recent channels');
  ok((await car.req('POST', '/api/sources/plexlive', { hiddenGroups: ['Other'] })).status === 200 && !(await car.req('GET', '/api/src/tv/live/groups')).body.groups.some(x => x.name === 'Other')
    && (await owner.req('GET', '/api/src/tv/live/groups')).body.groups.some(x => x.name === 'Other'), '…Jamie hides a group of theirs, and the owner’s stays');
  ok((await car.req('POST', '/api/plexlive/enable', { on: false })).body.on === false && !(await mineOf(car)) && (await car.req('GET', '/api/src/plexlive/live/groups')).status === 404 && !!(await mineOf(owner)), '…and turns theirs off; the owner’s stays on');
  await owner.req('POST', '/api/plexlive/enable', { on: false }); // (as the checks after this expect)
}

// What a friend can't do.
for (const [m, p] of [['GET', '/api/games'], ['POST', '/api/sources/plex'], ['GET', '/api/friends'], ['GET', '/api/access'], ['POST', '/api/pair'], ['GET', '/api/diag'], ['POST', '/api/sources/youtube/remove'],
  // (2026-12-10: the admin page's data, the owner's tools, and a method a route doesn't have, refused by the list itself)
  ['GET', '/api/admin/live'], ['GET', '/api/admin/today'], ['GET', '/api/admin/sessions'], ['GET', '/api/games/telemetry'], ['POST', '/api/diag/notify-test'], ['POST', '/api/stremio/friend-torrents'], ['GET', '/api/stremio/server'],
  ['GET', '/api/car/state'], ['POST', '/api/car/events'], ['POST', '/api/profiles'], ['GET', '/api/sources/0a1b2c3d'], ['POST', '/api/src/plex/home'], ['GET', '/api/twitch/top/x']]) {
  const r = await car.req(m, p, {});
  ok(r.status === 403 && r.body.code === 'FRIEND_DENIED', `a friend can’t ${m} ${p}`);
}
// What a friend's own screens ask for and were once refused (2026-12-10): the account name of a service they signed in to
// (Settings), and whether Spotify is there yet (a song that didn't start). Netflix's name is read only off a tab of the
// person's Chrome already up (none here), so nothing is asked of any service.
{
  const named = await car.req('POST', '/api/accounts/name', { id: 'netflix' }), ready = await car.req('GET', '/api/spotify/ready');
  ok(named.status === 200 && named.body.as === '' && ready.status === 200 && typeof ready.body.available === 'boolean', `a friend’s Settings reads their own sign-ins’ names, and their music asks whether Spotify is ready (${named.status}, ${ready.status})`);
  const art = await car.req('POST', '/api/card-art', { src: 'not a picture' });
  ok(art.status === 400, `…and their Now Playing card asks for its picture: the route is theirs (${art.status}, not refused)`);
}
ok((await car.req('GET', '/api/src/0abc/home')).status === 404, 'a friend can’t reach the owner’s other sources');

// PlayStation through PSN: a friend's own sign-in, while PSN_FRIENDS (lib/games/ps.js) is on. Off, these checks are skipped.
if ((await car.req('GET', '/api/session')).body.psnOk) {
  const mine = await car.req('GET', '/api/ps/psn');
  const pair = await car.req('POST', '/api/ps/pair', {});
  const login = pair.body && pair.body.code ? await stranger.req('GET', `/api/pair/${pair.body.code}/psn`) : { body: {} };
  const ownerLogin = await stranger.req('GET', `/api/pair/${(await owner.req('POST', '/api/ps/pair', {})).body.code}/psn`);
  const duid = (u) => new URL(u).searchParams.get('duid');
  ok(mine.status === 200 && mine.body.allowed === true && mine.body.signedIn === false && pair.status === 200 && /psn\.html#c=/.test(pair.body.url)
    && /^0000000700410080[0-9a-f]{32}$/.test(duid(login.body.login || 'http://x/')) && duid(login.body.login) !== duid(ownerLogin.body.login)
    && (await car.req('GET', `/api/pair/${pair.body.code}/status`)).status === 200,
    'a friend may sign in to their own PlayStation account: a code of their own, and a device id that isn’t the owner’s');
  ok((await car.req('GET', '/api/games/ps/abc/status')).status === 403 && (await car.req('POST', '/api/games/ps/psn/abc/link', {})).status === 403 && (await car.req('GET', '/api/session')).body.psnOk === true,
    'a friend can’t reach the owner’s consoles');
}

// Playing through Plex's transcoder as Jamie.
const r = await car.req('GET', '/api/stream/plex/102?t=5', null, true);
ok(r.status === 200 && r.headers.get('x-video') === 'transcode:plex', 'Jamie plays, converted by Plex');
await r.body.cancel();

// Jamie's own Plex server plays too. It is reached at its address on the internet (the stand-in counts as that here),
// with the home-network checks on and through the relay for what ffmpeg reads.
{
  const mine = (await car.req('GET', '/api/src/plex-friendown01x/home')).body;
  const it = (mine.continue || [])[0];
  const s = await car.req('GET', `/api/stream/plex-friendown01x/${it.id}?t=0`, null, true);
  let got = 0;
  try { for await (const chunk of s.body) { got += chunk.length; if (got > 20000) break; } } catch {}
  try { await s.body.cancel(); } catch {}
  ok(s.status === 200 && got > 20000, `Jamie plays from their own Plex server (${s.status}, ${s.headers.get('x-video')}, ${got} bytes)`);
}

// Profiles: Jamie's kid needs a PIN.
const pr = (await car.req('GET', '/api/profiles')).body;
ok(pr.profiles.length === 2 && pr.profiles.find(p => p.title === 'Jamie’s kid').protected, 'Jamie’s Plex Home profiles');
ok((await car.req('POST', '/api/profiles/switch', { id: 'friend1-kid' })).body.code === 'PIN', 'a PIN is asked for');
ok((await car.req('POST', '/api/profiles/switch', { id: 'friend1-kid', pin: '0000' })).body.code === 'PIN', 'a wrong PIN is refused');
ok((await car.req('POST', '/api/profiles/switch', { id: 'friend1-kid', pin: '1234' })).body.profile === 'friend1-kid', 'the right PIN switches');
const b2 = (await (await fetch(`${MOCK}/_seen`, { headers: { 'X-Plex-Token': 'mock-token' } })).json()).tokens;
h = await car.req('GET', '/api/src/plex/home');
after = (await (await fetch(`${MOCK}/_seen`, { headers: { 'X-Plex-Token': 'mock-token' } })).json()).tokens;
ok(h.status === 200 && (after['friend-kid-access'] || 0) > (b2['friend-kid-access'] || 0), 'Home loads as the kid’s profile');
ok((await car.req('POST', '/api/profiles/switch', { id: 'uuid-friend1' })).body.profile === null, 'back to Jamie (no PIN on the account)');

// The owner's own profiles.
const op = (await owner.req('GET', '/api/profiles')).body;
ok(op.profiles.length === 2, 'the owner’s Plex Home');
ok((await owner.req('POST', '/api/profiles/switch', { id: 'kid1' })).body.profile === 'kid1', 'owner’s car switches to Kids');
const b3 = (await (await fetch(`${MOCK}/_seen`, { headers: { 'X-Plex-Token': 'mock-token' } })).json()).tokens;
h = await owner.req('GET', '/api/src/plex/home');
after = (await (await fetch(`${MOCK}/_seen`, { headers: { 'X-Plex-Token': 'mock-token' } })).json()).tokens;
ok(h.status === 200 && (after['kid-access'] || 0) > (b3['kid-access'] || 0), 'owner’s Home loads as Kids');
ok((await owner.req('POST', '/api/profiles/switch', { id: 'uuid-mockowner' })).body.code === 'PIN', 'the owner’s own profile has a PIN');
ok((await owner.req('POST', '/api/profiles/switch', { id: 'uuid-mockowner', pin: '1234' })).body.profile === null, 'back to the owner with the PIN');
ok(!op.profiles.find(p => p.uuid === 'kid1').protected, 'a profile with an account password but no PIN isn’t locked');
ok((await owner.req('GET', '/api/session')).body.profile.ask === false, 'the pick stays on this car by default');
await owner.req('POST', '/api/profiles/ask', { ask: true });
ok((await owner.req('GET', '/api/session')).body.profile.ask === true, '…or asks each time once switched on');
await owner.req('POST', '/api/profiles/ask', { ask: false });

// A car's id belongs to the account that first used it: the sign-in that opened its events (a screen's report is its own alone
// since 2026-12-10, server.js reportingScreen, so each screen here opens its events first, as a page does).
const ownersCar = 'car-test-owner-0001', oScreen = new AbortController();
held.push(await fetch(`${BASE}/api/car/events?car=${ownersCar}&screen=o1`, { headers: { Cookie: owner.cookie() }, signal: oScreen.signal }));
ok((await owner.req('POST', '/api/car/state', { car: ownersCar, state: { view: 'browse' } }, true)).status === 204, 'the owner’s car uses its id');
let r2 = await car.req('POST', '/api/car/state', { car: ownersCar, state: { view: 'browse' } });
ok(r2.status === 403 && r2.body.code === 'NOT_YOUR_CAR', 'a friend’s car is refused that id');
ok((await car.req('POST', '/api/car/remote-code', { car: ownersCar })).status === 403 && (await car.req('POST', '/api/car/queue/next', { car: ownersCar })).status === 403, '…for phone codes and the queue too');
{ // (2026-12-10: the routes once account-wide, each naming the calling screen: another person's sign-in naming the owner's, on, is refused)
  const tries = [['GET', `/api/car/mirror?car=${ownersCar}&t=0`], ['POST', '/api/car/follow', { car: ownersCar, on: false }], ['GET', `/api/car/mains?car=${ownersCar}`], ['GET', `/api/car/still?car=${ownersCar}&lead=${ownersCar}`],
    ['POST', '/api/car/follow-ask', { car: ownersCar, lead: ownersCar }], ['POST', '/api/car/take', { car: ownersCar, sk: 'netflix' }]];
  const got = []; for (const [m, p, b] of tries) got.push((await car.req(m, p, b || null)).status);
  ok(got.every(s => s === 403), `…nor a screen’s stream, following, the picker’s list and still, asking to follow or a one-player claim as it (${got.join(',')})`);
}
oScreen.abort();
// A phone paired with Jamie's vehicle is Jamie: Jamie's own things, and of those only the phone's list (lib/remote.js PHONE).
const jPhone = jar(), jScreen = new AbortController(); // (a phone code is made by the vehicle's screen itself, on: server.js myScreen)
held.push(await fetch(`${BASE}/api/car/events?car=car-test-jamie-0001&screen=j1`, { headers: { Cookie: car.cookie() }, signal: jScreen.signal }));
ok((await car.req('POST', '/api/car/state', { car: 'car-test-jamie-0001', state: { view: 'browse' } }, true)).status === 204, '…and uses its own');
ok((await jPhone.req('POST', `/api/remote/join/${(await car.req('POST', '/api/car/remote-code', { car: 'car-test-jamie-0001' })).body.code}`, {})).status === 200, 'a phone pairs with Jamie’s vehicle');
const jSrc = ((await jPhone.req('GET', '/api/remote/session')).body.sources || []).map(x => x.id);
ok(jSrc.includes('plex-friendown01x') && jSrc.includes('plex') && (await jPhone.req('GET', '/api/src/plex-friendown01x/home')).status === 200 && (await jPhone.req('GET', '/api/src/0abc/home')).status === 404, `…it browses as Jamie: Jamie’s sources and own server (${jSrc.join(', ')}), never the owner’s others`);
const jDenied = [];
for (const [m, p] of [['GET', '/api/friends'], ['GET', '/api/sources'], ['GET', '/api/stream/plex/102'], ['GET', '/api/src/plex/item/102?q=1080'], ['POST', '/api/src/plex/progress'], ['GET', '/api/car/remotes']]) jDenied.push((await jPhone.req(m, p, {})).body?.code);
ok(jDenied.every(c => c === 'REMOTE_DENIED'), `…and nothing off the phone’s list (${jDenied.join(', ')})`);
const jList = (await car.req('GET', '/api/car/remotes?car=car-test-jamie-0001')).body.phones;
ok(jList.length === 1 && !(await owner.req('GET', '/api/car/remotes')).body.phones.some(x => x.id === jList[0].id) && (await owner.req('POST', '/api/car/remotes/remove', { id: jList[0].id })).status === 404, 'Jamie’s vehicle lists its phone; the owner’s list hasn’t it, and the owner can’t remove it');
jScreen.abort();

// A new PC can register only while the owner has Add a PC open.
const reg = () => fetch(`${BASE}/api/pc/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Test PC', ips: ['192.168.250.250'] }) });
let pcr = await reg();
ok(pcr.status === 403 && (await pcr.json()).code === 'PC_CLOSED', 'a PC can’t register out of the blue');
ok((await car.req('POST', '/api/games/pc/window', {})).status === 403, 'a friend can’t open registration');
ok((await owner.req('POST', '/api/games/pc/window', {})).status === 200 && (await reg()).status === 200, 'with Add a PC open, it can');

// The game connection only answers pages from this site.
const upgrade = (origin) => new Promise((resolve) => {
  const u = new URL(BASE);
  const req = http.request({ host: u.hostname, port: u.port, path: '/api/games/play?kind=zz', headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', Origin: origin, Cookie: owner.cookie() } });
  req.on('response', (res) => { resolve(res.statusCode); res.resume(); });
  req.on('upgrade', (res, socket) => { resolve(101); socket.destroy(); });
  req.on('error', () => resolve(0));
  req.end();
});
ok(await upgrade('https://elsewhere.example') === 403, 'a game connection from another site is refused');
ok(await upgrade(BASE) === 101, '…from this site it opens');

// The owner sees Jamie's car and can sign that one car out; with no car left, Jamie's saved Plex sign-in is deleted.
fl = (await owner.req('GET', '/api/friends')).body;
let jm = fl.friends.find(f => f.name === 'Jamie');
ok(jm.carList.length === 1 && jm.carList[0].id && jm.signedIn, 'the owner sees Jamie’s car');
const car2 = jar();
await plexSignIn(car2, 'friend1');
fl = (await owner.req('GET', '/api/friends')).body;
jm = fl.friends.find(f => f.name === 'Jamie');
ok(jm.carList.length === 2, 'a second car shows too');
const second = jm.carList[jm.carList.length - 1]; // the newest
fl = (await owner.req('POST', `/api/friends/${encodeURIComponent(jamie.id)}/cars/${encodeURIComponent(second.id)}/signout`, {})).body;
jm = fl.friends.find(f => f.name === 'Jamie');
ok(jm.carList.length === 1 && jm.signedIn && jm.on, 'signing one car out leaves the other, and Jamie stays on');
const stillIn = (await car.req('GET', '/api/session')).body.authed === true, outNow = (await car2.req('GET', '/api/session')).body.authed === false;
ok(stillIn && outNow, '…only that car is signed out');

// Switched off: Jamie's cars are signed out and the saved Plex sign-in is deleted.
fl = (await owner.req('POST', `/api/friends/${encodeURIComponent(jamie.id)}`, { on: false })).body;
jm = fl.friends.find(f => f.name === 'Jamie');
ok((await car.req('GET', '/api/session')).body.authed === false && (await car2.req('GET', '/api/session')).body.authed === false, 'switched off, Jamie’s cars are signed out');
ok(!jm.signedIn && !jm.on && jm.carList.length === 0, '…and Jamie’s Plex sign-in is no longer kept');
ok((await jPhone.req('GET', '/api/remote/session')).status === 401, '…and the phone paired with Jamie’s vehicle gets nothing');
// Signing in again asks again; declined, the car is signed out.
const again = await plexSignIn(car, 'friend1');
ok(again.check.body.waiting === true && (await car.req('GET', '/api/session')).body.friend.state === 'waiting', 'Jamie signs in again and waits');
await owner.req('POST', `/api/friends/${encodeURIComponent(jamie.id)}/decline`);
ok((await car.req('GET', '/api/session')).body.authed === false, 'declined, Jamie’s car is signed out');

// A friend whose Plex sign-in has ended (plex.tv answers 401) is told to sign in again, and is back once they have.
const car5 = jar();
await plexSignIn(car5, 'friend5');
fl = (await owner.req('GET', '/api/friends')).body;
const five = fl.friends.find(f => f.name === 'friend5');
await owner.req('POST', `/api/friends/${encodeURIComponent(five.id)}`, { on: true });
ok((await car5.req('GET', '/api/session')).body.friend.state === 'on', 'a new friend, switched on, is in');
// What a friend's own pages ask for and were once refused: the Now Playing card's picture and YouTube's Live tab.
ok((await car5.req('POST', '/api/card-art', { src: 'x' })).status === 400 && (await car5.req('GET', '/api/yt/live')).status === 200, 'a friend may ask for the card’s picture and YouTube’s live list');
await fetch(`${MOCK}/_expire?t=tok-friend5`, { method: 'POST' });
const car5b = jar();
await plexSignIn(car5b, 'friend5'); // (a second vehicle signing in has the sign-in checked afresh, as the ten-minute check would)
const exp = (await car5.req('GET', '/api/session')).body, expHome = await car5.req('GET', '/api/src/plex/home');
ok(exp.authed === true && exp.friend.state === 'expired' && expHome.status === 403 && expHome.body.code === 'FRIEND_EXPIRED', 'Plex ended their sign-in: the vehicle is told to sign in again');
await fetch(`${MOCK}/_expire?t=tok-friend5&on=0`, { method: 'POST' });
await plexSignIn(car5, 'friend5');
ok((await car5.req('GET', '/api/session')).body.friend.state === 'on', 'signed in again, they are back');

// The admin page is the server owner's alone: the Plex account that owns the server, on its own profile.
const boss = jar();
await plexSignIn(boss, 'mockowner');
const page = await boss.req('GET', '/admin', null, true), pageText = await page.text();
const td = await boss.req('GET', '/api/admin/today');
ok(page.status === 200 && pageText.includes('TesFlix admin') && td.status === 200 && td.body.people.some(p => p.who === 'owner') && Array.isArray(td.body.todo), 'the owner opens the admin page and its data');
ok((await boss.req('GET', '/api/admin/tickets')).status === 200 && (await boss.req('GET', '/api/admin/server')).body.checks.length > 0 && (await boss.req('GET', '/api/admin/person?who=owner')).status === 200, '…and its problems, server and person views answer');
ok((await boss.req('GET', '/api/admin/today')).body.people.find(p => p.who === 'owner').month > 0, '…and the owner’s own data use is counted, like a friend’s');
const acc = await boss.req('GET', '/api/access'), flist = await boss.req('GET', '/api/friends');
ok(acc.status === 200 && acc.body.owners.some(o => o.name === 'mockowner' && o.screens.some(c => c.current)) && !('allowed' in acc.body), 'People: the owner’s screens are listed under their Plex name, this one marked');
ok((await boss.req('POST', '/api/access/allow', { who: 'someone' })).status === 404, '…and nobody can be added to use the owner’s services');
ok(flist.body.friends.some(f => f.username === 'friend1' && f.email === 'j@example.com' && f.plexId === '2'), '…and a friend’s row says which Plex account it is (username, email, id)');
// A screen that has reported itself has a short id and its size, the same id on the People page and the admin page.
await boss.req('POST', '/api/vehicle', { car: 'test-screen-0001-abcd', screen: '1920x1200 at 1x (screen 1920x1200)', build: 'test' });
const scr = ((await boss.req('GET', '/api/access')).body.owners.find(o => o.name === 'mockowner') || { screens: [] }).screens.find(c => c.current) || {};
const adminScr = (await boss.req('GET', '/api/admin/person?who=owner')).body.vehicles.map(v => v.sid);
ok(/^[0-9A-F]{6}$/.test(scr.sid) && scr.size === '1920×1200' && adminScr.includes(scr.sid) && !JSON.stringify(scr).includes('test-screen'), `a screen has a short id and its size, the same on the admin page (${scr.sid} ${scr.size})`);
const rdy = await boss.req('GET', '/api/spotify/ready');
ok(rdy.status === 200 && typeof rdy.body.available === 'boolean' && typeof rdy.body.soon === 'boolean', 'a page can ask whether Spotify is there yet');
// A playback the page reports is kept as a session, under whose it is, and the admin page lists it with how it went.
await boss.req('POST', '/api/health', { sid: 'test-session-1', done: false, kind: 'plex', title: 'Harbor Lights', sub: 'S2 E4', size: '1920×1080', drawn: 1800, dropped: 0, stalls: 0, reconnects: 0, secs: 60, tl: [[0, 'l', 1080], [1, 'p']] });
await boss.req('POST', '/api/health', { sid: 'test-session-1', done: true, kind: 'plex', title: 'Harbor Lights', sub: 'S2 E4', size: '1920×1080', drawn: 3600, dropped: 90, over: 0, turns: 7000, playMs: 119000, stalls: 1, reconnects: 0, secs: 120, tl: [[0, 'l', 1080], [1, 'p'], [60, 's'], [65, 'p']] });
await car5.req('POST', '/api/health', { sid: 'test-session-2', done: true, music: true, kind: 'spotify', songs: 3, errors: 0, secs: 400 });
const ses = await boss.req('GET', '/api/admin/sessions');
const sv = (ses.body.list || []).find(x => x.id === 'test-session-1'), sm = (ses.body.list || []).find(x => x.id === 'test-session-2');
ok(ses.status === 200 && ses.body.list.filter(x => x.id === 'test-session-1').length === 1 && sv.who === 'owner' && sv.name === 'mockowner' && sv.what === 'Harbor Lights, S2 E4' && sv.svc === 'Plex' && sv.secs === 114 && sv.open === 120 && sv.rough && /2.4% dropped; 1 stall, 5 s/.test(sv.went) && sv.segs.some(s => s[0] === 'stall'), `a playback reported twice is one session on the admin page, with how it went (${sv && sv.went})`);
ok(sm && sm.kind === 'music' && /^friend:/.test(sm.who) && sm.what === '3 songs' && sm.v === 'good', 'a friend’s sitting of music is a session under their name');
// Live (GET /api/admin/live): a screen that is on and says it is playing counts as playing, the same in the line at the top
// of every view (Today's answer too) and on Live; paused, it is here but not playing; browsing, it is here and not playing.
// A screen is named by its short id, never by the id the vehicle keeps.
const LIVE_CAR = 'test-screen-0001-abcd', evStop = new AbortController();
const ev = await fetch(`${BASE}/api/car/events?car=${LIVE_CAR}&screen=live1`, { headers: { Cookie: boss.cookie() }, signal: evStop.signal });
await wait(150);
const say = (state) => boss.req('POST', '/api/car/state', { car: LIVE_CAR, state });
await say({ view: 'player', sk: 'plex', id: '1', title: 'Harbor Lights', sub: 'Season 2, Episode 4', state: 'playing', time: 30, duration: 2490, sync: { t: 30, playing: true, rate: 1, at: Date.now() - 2000 } });
const lv = await boss.req('GET', '/api/admin/live'), ltd = await boss.req('GET', '/api/admin/today');
const lme = lv.body && lv.body.people.find(p => p.who === 'owner'), ls = lme && lme.screens[0];
ok(ev.status === 200 && lv.status === 200 && lv.body.status.playing === 1 && ltd.body.status.playing === 1 && lv.body.server.playing === 1 && lv.body.status.connected === ltd.body.status.connected && ls && ls.title === 'Harbor Lights' && ls.svc === 'Plex' && ls.state === 'playing' && ls.t >= 31 && ls.dur === 2490 && ls.role === 'main',
  `Live: the playing screen under its person, where it is in the title now, and the line at the top agrees (${JSON.stringify(lv.body && lv.body.status)})`);
ok(/^[0-9A-F]{6}$/.test(ls.key) && !JSON.stringify(lv.body).includes(LIVE_CAR) && lv.body.server.series.length === 24 && Array.isArray(ls.series) && Array.isArray(ls.phones) && Array.isArray(ls.devices) && typeof lv.body.status.sending === 'number' && typeof lv.body.status.converted === 'number' && lv.body.peopleN >= 1,
  'Live: a screen by its short id only, two minutes of the server’s rate (a screen with no stream yet has none), and the line’s new counts');
await say({ view: 'player', sk: 'plex', id: '1', title: 'Harbor Lights', state: 'paused', time: 40, duration: 2490 });
const lp = (await boss.req('GET', '/api/admin/live')).body;
ok(lp.status.playing === 0 && lp.people.some(p => p.who === 'owner' && p.screens[0].state === 'paused' && p.screens[0].t === 40), 'paused: still here with its title, not counted as playing');
await say({ view: 'browse' });
const lb = (await boss.req('GET', '/api/admin/live')).body;
ok(!lb.people.some(p => p.who === 'owner') && lb.idle.some(p => p.who === 'owner' && p.screens.length === 1), 'browsing: here, not playing');
evStop.abort();
ok((await car5.req('GET', '/api/admin/live')).status === 403, 'a friend gets no Live view');
const codeToday = await owner.req('GET', '/api/admin/today'), codePage = await owner.req('GET', '/admin', null, true);
ok(codeToday.status === 403 && codeToday.body.code === 'OWNER_ONLY' && codePage.status === 403, 'a sign-in by the access code gets no admin page');
const fPage = await car5.req('GET', '/admin', null, true), fFile = await car5.req('GET', '/admin.html', null, true), fData = await car5.req('GET', '/api/admin/today'), fSes = await car5.req('GET', '/api/admin/sessions');
ok(fPage.status === 403 && fFile.status === 403 && fData.status === 403 && fSes.status === 403 && !(await fPage.text()).includes('admin.js'), 'a friend who opens /admin by its address gets no access');
const outPage = await jar().req('GET', '/admin', null, true);
ok(outPage.redirected && !(await outPage.text()).includes('TesFlix admin'), 'signed out, /admin goes to the sign-in page');
// TesFlix for PC's page and its download: for whoever may add a PC, so not a friend, and nobody signed out.
const PC_FILES = ['/pc', '/pc.html', '/v/x/pc.html', '/pc/TesFlixSetup.exe'];
const pcTo = async (j) => { const out = []; for (const p of PC_FILES) { const r = await j.req('GET', p, null, true); out.push(r.redirected ? new URL(r.url).pathname + new URL(r.url).search : r.status); } return out; };
const pcOut = await pcTo(jar()), pcFriend = await pcTo(car5), pcOwner = await owner.req('GET', '/pc', null, true);
ok(pcOut.every(x => x === '/?to=pc'), `signed out, /pc and its download go to the sign-in page (${pcOut.join(', ')})`);
ok(pcFriend.every(x => x === '/'), `a friend who opens /pc by its address goes home (${pcFriend.join(', ')})`);
ok(pcOwner.status === 200 && !pcOwner.redirected && (await pcOwner.text()).includes('Download for Windows'), 'the owner gets it');
await boss.req('POST', '/api/profiles/switch', { id: 'kid1' });
ok((await boss.req('GET', '/api/admin/today')).status === 403, 'on a Plex Home profile that isn’t the account’s own, no admin page either');

console.log(failed ? `${failed} failed` : 'friends: all good');
process.exit(failed ? 1 : 0);
