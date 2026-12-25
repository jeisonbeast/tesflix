// Browser (lib/devbrowse.js, lib/devproxy.js, lib/homeaddr.js, lib/devbrowse-media.mjs):
//   - where it isn't offered (BROWSER=0, or no sandbox for its Chrome) every address of it answers 404 and no browser
//     starts; offered, a signed-out request is refused, and so is a person's who hasn't added it;
//   - the figures the page sends are kept without an address or anything typed;
//   - the proxy that is its Chrome's only way out: home-network numbers (192.168.x, 10.x), this machine (127.0.0.1), a
//     name that stands for one, a redirect to one, this home's own address on the internet and ports that aren't the
//     web's are refused;
//   - with a real Chrome where there is one (this machine's; none in the image's own test stage): the same, through
//     Chrome as Browser starts it, plus its WebRTC and WebTransport sending no UDP at all (each against a
//     Chrome without those flags, which does, so the test can see a leak);
//   - the H.264 packetizer's pieces.
// Usage: node test/devbrowse-test.mjs   (part of npm test)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import dgram from 'node:dgram';
import WebSocket from 'ws';

const wait = (ms) => new Promise(r => setTimeout(r, ms));
// Two stand-in servers on this machine: PUB stands for a site on the internet (NETGUARD_TEST_ALLOW), PRIV for a machine
// on the home network (every request it gets is counted: the count must stay 0).
const listen = (handler) => new Promise((ok) => { const s = http.createServer(handler); s.listen(0, '127.0.0.1', () => ok(s)); });
let privHits = 0;
const priv = await listen((req, res) => { privHits++; res.end('the home machine was reached'); });
priv.on('connection', () => { privHits++; });
const PRIV = priv.address().port;
const pub = await listen((req, res) => {
  if (req.url.startsWith('/redir-home')) { res.writeHead(302, { Location: 'http://192.168.1.1/' }); return res.end(); }
  if (req.url.startsWith('/redir-here')) { res.writeHead(302, { Location: `http://127.0.0.1:${PRIV}/` }); return res.end(); }
  res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<!doctype html><title>ok</title><p id="ok">ok</p>');
});
const PUB = pub.address().port;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tesflix-devbrowse-'));
fs.writeFileSync(path.join(dir, 'tesflix.json'), '{}');
const PORT = 18112, BASE = `http://127.0.0.1:${PORT}`;
Object.assign(process.env, { CONFIG_DIR: dir, PORT: String(PORT), ACCESS_CODE: 'DEV', UPDATE_CHECK: '0', YTDLP_AUTOUPDATE: '0', PUBLIC_URL: '', SPOTIFY: '0', NETFLIX: '0', PLEX_URL: 'http://127.0.0.1:9',
  WARM: '0', NETGUARD_TEST_ALLOW: `127.0.0.1:${PUB}` });
process.env.BROWSER = '0';
const { app } = await import('../server.js');
const browser = await import('../lib/browser.js');
const devbrowse = await import('../lib/devbrowse.js');
const devproxy = await import('../lib/devproxy.js');
const homeaddr = await import('../lib/homeaddr.js');
browser._sandboxed(true);
const media = await import('../lib/devbrowse-media.mjs');
void app;

let failed = 0;
const ok = (cond, what) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}`); if (!cond) failed++; };
for (let i = 0; i < 60; i++) { try { if ((await fetch(`${BASE}/healthz`)).status) break; } catch {} await wait(250); }
let cookie = '';
const req = async (method, p, body, { auth = true } = {}) => {
  const r = await fetch(BASE + p, { method, redirect: 'manual', headers: { 'Content-Type': 'application/json', ...(auth && cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  if (auth) for (const sc of r.headers.getSetCookie()) cookie = [cookie, sc.split(';')[0]].filter(Boolean).join('; ');
  return { status: r.status, text: await r.text() };
};
const sock = (withCookie) => new Promise((res) => {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/api/browse/ws`, { headers: { Origin: BASE, ...(withCookie ? { Cookie: cookie } : {}) } });
  ws.on('open', () => res({ status: 'open', ws }));
  ws.on('unexpected-response', (q, s) => res({ status: String(s.statusCode) }));
  ws.on('error', () => res({ status: 'refused' }));
});
ok((await req('POST', '/api/login', { code: 'DEV' })).status === 200, 'the vehicle signs in');

// ---- A touch's time ----------------------------------------------------------------------------------------------------
{
  const t = devbrowse.touchTimes(), skew = 5e8, way = [30, 80, 35, 140, 60, 30, 31]; // (a screen whose clock is far off, 16 ms between touches)
  const got = way.map((w, i) => t(1e12 + i * 16 - skew, 1e12 + i * 16 + w));
  ok(got.slice(1).every((x, i) => Math.abs(x - got[i] - 16) < 0.5), `touches that arrive unevenly keep their own times (${got.slice(1).map((x, i) => Math.round(x - got[i])).join(',')} ms apart)`);
  ok(got.every((x, i) => x <= 1e12 + i * 16 + way[i]), '…never ahead of now');
  const b = t(2e12, 1e12 + 5000), c = t(2e12 + 16, 1e12 + 5020);
  ok(b === 1e12 + 5000 && c - b >= 15 && c - b < 17, '…another screen’s clock is taken up at once');
  ok(t(undefined, 1e12 + 6000) === 1e12 + 6000 && t(1, 1e12 + 5900) === 1e12 + 6000, '…none given: now; and never before the last');
}
// ---- Not offered ------------------------------------------------------------------------------------------------------------
{
  const got = [];
  for (const p of ['/browse', '/browse.js', '/browse.css', '/browse.html', '/browse-worker.js', '/v/abc/browse.js']) got.push((await req('GET', p)).status);
  got.push((await req('POST', '/api/browse/stats', { fps: 1 })).status, (await req('POST', '/api/browse/stats', { fps: 1 }, { auth: false })).status);
  const s = await sock(true);
  got.push(s.status);
  ok(got.every(x => x === 404 || x === '404'), `BROWSER=0: every address of Browser’s answers 404, signed in or not (${got.join(',')})`);
  ok(browser.count() === 0, '…and no browser started');
  ok(!fs.existsSync(path.join(dir, 'stats', 'devbrowse.jsonl')), '…and nothing kept');
  ok((await req('GET', '/')).status === 200 && JSON.parse((await req('GET', '/api/session')).text).browserOk === false, '…and the app’s session says it isn’t offered');
  delete process.env.BROWSER; browser._sandboxed(false);
  ok((await req('GET', '/browse')).status === 404 && !devbrowse.on(), '…nor is it where its Chrome can’t have its sandbox');
  browser._sandboxed(true);
}

// ---- On -------------------------------------------------------------------------------------------------------------
{
  const ses = async () => JSON.parse((await req('GET', '/api/session')).text), none = await ses();
  const before = [(await req('GET', '/browse')).status, (await req('GET', '/api/browse/start')).status, (await sock(true)).status];
  const out = (await req('POST', '/api/browse/enable', {}, { auth: false })).status;
  await wait(200);
  ok(none.browserOk === true && none.browser === false && before.join() === '302,403,403' && out === 401 && browser.count() === 0, `offered, not added: no tab, its page, settings and socket refused, no browser started (${before.join(',')}); adding it takes a sign-in (${out})`);
  devbrowse.keep('owner', { start: 'https://kept.example/' });
  await req('POST', '/api/browse/enable', {});
  const on = await ses();
  await req('POST', '/api/browse/share', { on: true });
  const shared = devbrowse.chosen('owner').share;
  await req('POST', '/api/browse/remove', { clear: false });
  const off = await ses(), kept = devbrowse.keptOf('owner').start;
  await req('POST', '/api/browse/remove', { clear: true });
  const gone = devbrowse.keptOf('owner').start;
  await req('POST', '/api/browse/enable', {});
  ok(on.browser === true && shared && off.browser === false && kept === 'https://kept.example/' && gone === '' && devbrowse.chosen('owner').on && devbrowse.chosen('owner').share === false && !devbrowse.has('someone-else'),
    'added by the person, for themselves alone; removed, it keeps their start page unless they clear it too; sign-ins shared only once turned on, and off again with a removal');
}
{
  const out = [(await req('GET', '/browse', null, { auth: false })).status, (await req('POST', '/api/browse/stats', { fps: 1 }, { auth: false })).status, (await sock(false)).status];
  ok(out[0] === 401 && out[1] === 401 && out[2] === '401', `offered, signed out: the page, the figures and the socket are refused (${out.join(',')})`);
  const page = await req('GET', '/browse');
  ok(page.status === 200 && page.text.includes('/browse.js'), 'signed in: the page');
  const bad = await new Promise((res) => { const ws = new WebSocket(`ws://127.0.0.1:${PORT}/api/browse/ws`, { headers: { Origin: 'http://elsewhere.example', Cookie: cookie } }); ws.on('open', () => { ws.close(); res('open'); }); ws.on('unexpected-response', (q, s) => res(String(s.statusCode))); ws.on('error', () => res('refused')); });
  ok(bad === '403', `…its socket refused from another site's page (${bad})`);
  const r = await req('POST', '/api/browse/stats', { kind: 'webrtc', path: 'track', fps: 59.94, tapMed: 61, url: 'https://example.com/secret', text: 'my password', drive: true, kbps: 'lots', who: 'friend' });
  const lines = fs.readFileSync(path.join(dir, 'stats', 'devbrowse.jsonl'), 'utf8').trim().split('\n');
  const line = JSON.parse(lines[lines.length - 1]);
  ok(r.status === 200 && line.kind === 'webrtc' && line.fps === 59.9 && line.tapMed === 61 && line.drive === true && line.who === 'owner' && typeof line.at === 'string', `…the figures kept, one JSON line (${JSON.stringify(line)})`);
  ok(!/example\.com|password|secret/.test(lines.join('\n')) && !('kbps' in line), '…without an address or anything typed, and only numbers where numbers go');
}
ok(JSON.stringify(devbrowse.fit(1280, 748)) === '{"w":1280,"h":748}' && devbrowse.fit(2560, 1496).w === 1280 && devbrowse.fit(2560, 1496).h === 748 && devbrowse.fit(1281, 801).w % 2 === 0, 'the page’s size: kept up to 1280 wide, larger ones made smaller in shape');
ok(devbrowse.toUrl('example.com') === 'https://example.com/' && devbrowse.toUrl('http://a.example/x') === 'http://a.example/x' && devbrowse.toUrl('cat videos').startsWith('https://www.google.com/search?q=cat%20videos')
  && devbrowse.toUrl('file:///etc/passwd').startsWith('https://www.google.com/search?') && devbrowse.toUrl('3.14').startsWith('https://www.google.com/search?'), 'the address box: an address as written, a name with a dot, else words searched for on Google (never a file)');
{
  // Each person's start page (Settings → Browser) and last page, kept in their own Chrome profile.
  const g0 = JSON.parse((await req('GET', '/api/browse/start')).text);
  const set = await req('POST', '/api/browse/start', { start: 'teslamotorsclub.com/forums' });
  const words = await req('POST', '/api/browse/start', { start: 'cat videos' });
  const file = await req('POST', '/api/browse/start', { start: 'file:///etc/passwd' });
  const g1 = JSON.parse((await req('GET', '/api/browse/start')).text);
  devbrowse.keep('owner', { last: 'https://example.com/page' });
  const kept = devbrowse.keptOf('owner');
  const back = JSON.parse((await req('POST', '/api/browse/start', { start: '' })).text);
  const out = await req('GET', '/api/browse/start', null, { auth: false });
  ok(g0.start === 'https://www.google.com/' && !g0.set && set.status === 200 && g1.start === 'https://teslamotorsclub.com/forums' && g1.set === true && words.status === 400 && file.status === 400,
    `the start page: Google until one is set; an address or a name with a dot kept, words or a file refused (${[set.status, words.status, file.status].join(',')})`);
  ok(kept.start === 'https://teslamotorsclub.com/forums' && kept.last === 'https://example.com/page' && back.start === 'https://www.google.com/' && !back.set && devbrowse.keptOf('owner').last === 'https://example.com/page'
    && devbrowse.startOf('owner') === 'https://www.google.com/' && out.status === 401, '…kept with the page last on in the person’s own profile; Use Google puts it back and leaves the last page; signed out, refused');
}

{
  // A service's sign-in for the person's Browser, read from its Chrome's own cookie file (lib/browser.js cookiesOf): made-up cookies,
  // kept as Chrome keeps them on Linux (v10, the "peanuts" key, behind a hash of the host).
  const crypto = await import('node:crypto');
  const key = crypto.pbkdf2Sync('peanuts', 'saltysalt', 1, 16, 'sha1');
  const seal = (host, v) => { const c = crypto.createCipheriv('aes-128-cbc', key, Buffer.alloc(16, ' ')); return Buffer.concat([Buffer.from('v10'), c.update(Buffer.concat([crypto.createHash('sha256').update(host).digest(), Buffer.from(v)])), c.final()]); };
  const prof = path.join(browser.profileOf('owner', 'netflix'), 'chrome', 'Default');
  fs.mkdirSync(prof, { recursive: true });
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path.join(prof, 'Cookies'));
  db.exec('CREATE TABLE cookies (host_key TEXT, name TEXT, value TEXT, encrypted_value BLOB, path TEXT, expires_utc INTEGER, is_secure INTEGER, is_httponly INTEGER, samesite INTEGER, priority INTEGER, top_frame_site_key TEXT, is_persistent INTEGER, has_expires INTEGER)');
  const later = (Date.now() + 864e5 + 11644473600000) * 1000, gone = (Date.now() - 864e5 + 11644473600000) * 1000;
  const put = db.prepare('INSERT INTO cookies VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)');
  put.run('.netflix.com', 'NetflixId', '', seal('.netflix.com', 'made-up-1'), '/', later, 1, 1, 0, 1, '', 1, 1);
  put.run('www.netflix.com', 'lang', 'en', Buffer.alloc(0), '/', later, 1, 0, 1, 1, '', 1, 1);
  put.run('.netflix.com', 'old', '', seal('.netflix.com', 'x'), '/', gone, 1, 0, 0, 1, '', 1, 1);
  put.run('.netflix.com', 'inside', '', seal('.netflix.com', 'x'), '/', later, 1, 0, 0, 1, 'https://other.example', 1, 1);
  put.run('.elsewhere.example', 'theirs', '', seal('.elsewhere.example', 'x'), '/', later, 1, 0, 0, 1, '', 1, 1);
  db.close();
  const got = await browser.cookiesOf('owner', 'netflix', ['netflix.com', 'netflix.net']);
  const byName = Object.fromEntries(got.map(c => [c.name, c]));
  ok(got.length === 2 && byName.NetflixId.value === 'made-up-1' && byName.NetflixId.domain === '.netflix.com' && byName.NetflixId.httpOnly === true && byName.NetflixId.sameSite === 'None' && byName.NetflixId.expires > Date.now() / 1000
    && byName.lang.value === 'en' && byName.lang.url === 'https://www.netflix.com/' && !('domain' in byName.lang) && byName.lang.sameSite === 'Lax',
    `a service’s sign-in for Browser: its cookies read from its own file, their values opened as Chrome keeps them; one for its host alone kept so; run out, partitioned and other sites’ left (${got.map(c => c.name).join(',')})`);
  ok(browser.plainOf('', Buffer.from('v11junk'), 'x') === null && browser.plainOf('plain', null, 'x') === 'plain' && (await browser.cookiesOf('owner', 'nobody', ['netflix.com'])).length === 0 && devbrowse.SHARE().some(x => x[0] === 'xcom'),
    '…one it can’t open left out, a service with no profile gives nothing, and the web services are offered too');
}

{
  // Favorites (the address box's star): kept in the person's own profile, a short name each, only a picture as an icon.
  const png = 'data:image/png;base64,iVBORw0KGgo=';
  devbrowse.keep('owner', { favs: [{ url: 'https://espn.com/', name: 'ESPN', icon: png }, { url: 'https://espn.com/', name: 'Again' }, { url: 'file:///etc/passwd', name: 'x' },
    { url: 'https://weather.gov/', name: 'A name far longer than twenty characters', icon: 'data:text/html;base64,PHNjcmlwdD4=' }, ...Array.from({ length: 40 }, (_, i) => ({ url: `https://s${i}.example/`, name: `S${i}` }))] });
  const f = devbrowse.keptOf('owner').favs;
  ok(f.length === devbrowse.MAX_FAVS && f[0].icon === png && f[1].url === 'https://weather.gov/' && f[1].name.length === 20 && f[1].icon === '' && !f.some(x => x.name === 'Again' || x.url.startsWith('file:')),
    `favorites: each site once, web addresses only, a name of 20 characters at most, an icon only as a picture, ${devbrowse.MAX_FAVS} at most`);
  ok(devbrowse.favName('Tesla Motors Club', 'Forums | Tesla Motors Club', 'https://teslamotorsclub.com/') === 'Tesla Motors Club' && devbrowse.favName('', 'ESPN - Serving Sports Fans', 'https://www.espn.com/') === 'ESPN'
    && devbrowse.favName('', 'A very very very long page title without breaks', 'https://www.weather.gov/x') === 'Weather', '…named first by the site’s own name, else its title to its first “ - ”, else its address');
  ok(devbrowse.favName('X (formerly Twitter)', 'Home / X', 'https://x.com/home') === 'X', '…a site name’s bracketed aside left out (“X (formerly Twitter)” is X)');
  const listed = JSON.parse((await req('GET', '/api/browse/start')).text).favs;
  const after = JSON.parse((await req('POST', '/api/browse/favs/remove', { url: 'https://espn.com/' })).text).favs;
  ok(listed[0].name === 'ESPN' && !('icon' in listed[0]) && after.length === devbrowse.MAX_FAVS - 1 && after[0].url === 'https://weather.gov/' && (await req('POST', '/api/browse/favs/remove', { url: 'x' }, { auth: false })).status === 401,
    '…listed in Settings → Browser and removed there; signed out, refused');
  devbrowse.keep('owner', { favs: [] });
}
{
  // Filling in the address box: from the person's favorites, then the sites they go to most; never across a space.
  devbrowse.keep('owner', { sites: [] });
  for (let i = 0; i < 3; i++) devbrowse.visited('owner', 'https://www.youtube.com/', 'YouTube');
  devbrowse.visited('owner', 'https://yourstore.example/shop', 'A shop page');
  devbrowse.visited('owner', 'http://old.example/', 'Old');
  const k = devbrowse.keptOf('owner');
  const r = devbrowse.suggest('yout', { favs: [{ url: 'https://espn.com/', name: 'ESPN' }], sites: k.sites });
  const f = devbrowse.suggest('es', { favs: [{ url: 'https://www.espn.com/', name: 'ESPN' }], sites: k.sites });
  const www = devbrowse.suggest('www.you', { sites: k.sites });
  ok(k.sites[0].host === 'youtube.com' && k.sites[0].n === 3 && k.sites[0].title === 'YouTube' && k.sites.find(x => x.host === 'yourstore.example').title === '' && k.sites.find(x => x.host === 'old.example').scheme === 'http:'
    && r.inline === 'youtube.com' && r.items.map(x => x.sub).join() === 'youtube.com' && f.inline === 'espn.com' && f.items[0].kind === 'fav' && www.inline === 'youtube.com'
    && devbrowse.suggest('cat videos', k).inline === '' && devbrowse.suggest('', k).items.length === 0 && devbrowse.suggest('yo', { sites: k.sites }).items.map(x => x.sub).join() === 'youtube.com,yourstore.example',
    'the address box filled in: an address what was typed begins, a favorite first, then the sites gone to most; words with a space are searched');
  const listed = JSON.parse((await req('GET', '/api/browse/start')).text).sites;
  const forgot = JSON.parse((await req('POST', '/api/browse/sites/forget', {})).text).forgot;
  ok(listed === 3 && forgot === 3 && devbrowse.keptOf('owner').sites.length === 0 && (await req('POST', '/api/browse/sites/forget', {}, { auth: false })).status === 401, '…the sites it fills in from forgotten from Settings → Browser; signed out, refused');
}

// ---- The proxy ------------------------------------------------------------------------------------------------------
// A stand-in for the name lookup: names that stand for home-network numbers, and this machine.
const NAMES = { 'home.test': '203.0.113.9', 'rebind.test': '192.168.1.10', 'loop.test': '127.0.0.1', 'ten.test': '10.1.2.3' };
const lookup = (host, opts, cb) => { if (typeof opts === 'function') { cb = opts; opts = {}; } const a = NAMES[host]; if (!a) return cb(Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' })); const list = [{ address: a, family: 4 }]; return opts.all ? cb(null, list) : cb(null, a, 4); };
const HOME = homeaddr.listOf(['203.0.113.9', '2001:db8:1:200::5', '192.168.1.5']), home = (a) => homeaddr.isHome(a, HOME);
const rules = devproxy.rules({ lookup, home });
ok(['192.168.1.1', '10.0.0.1', '127.0.0.1', 'localhost', '::1', '0.0.0.0', 'router.lan', '172.16.0.5'].every(h => !rules.hostOk(h, 80)) && rules.hostOk('example.com', 443), 'home-network numbers, this machine and home names refused as written, for everyone');
ok(!rules.hostOk('203.0.113.9', 443) && !rules.hostOk('::ffff:203.0.113.9', 443) && !rules.hostOk('[2001:db8:1:2ff::1]', 443) && rules.hostOk('203.0.113.10', 443) && rules.hostOk('2001:db8:2::1', 443), 'this home’s own address on the internet refused, and its IPv6 range; the ones beside them not');
ok([22, 25, 445, 3389, 32400].every(p => !rules.hostOk('example.com', p)) && [80, 443, 8080, 8443].every(p => rules.hostOk('example.com', p)), 'only the web’s ports');
{
  const id = Buffer.alloc(12, 3), m = Buffer.concat([Buffer.from([1, 1, 0, 12, 0x21, 0x12, 0xa4, 0x42]), id, Buffer.from([0, 0x20, 0, 8, 0, 1, 0, 0, 203 ^ 0x21, 0 ^ 0x12, 113 ^ 0xa4, 9 ^ 0x42])]);
  ok(homeaddr.stunSays(m, id) === '203.0.113.9' && homeaddr.stunSays(m, Buffer.alloc(12, 4)) === '' && homeaddr.stunSays(m.subarray(0, 22), id) === '', 'that address read from a STUN answer; an answer to something else, or cut short, isn’t taken');
}

// Asks the proxy as Chrome does: a plain address whole, an https one as CONNECT.
const viaProxy = (port, url) => new Promise((res) => { const r = http.request({ host: '127.0.0.1', port, method: 'GET', path: url, headers: { Host: new URL(url).host } }, (x) => { let b = ''; x.on('data', d => { b += d; }); x.on('end', () => res({ status: x.statusCode, headers: x.headers, body: b })); }); r.on('error', (e) => res({ status: 0, err: e.message })); r.end(); });
const connectVia = (port, target) => new Promise((res) => { const s = net.connect(port, '127.0.0.1', () => s.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`)); let b = ''; s.on('data', d => { b += d; if (b.includes('\r\n\r\n')) { s.destroy(); res(Number((/^HTTP\/1\.1 (\d+)/.exec(b) || [])[1]) || 0); } }); s.on('error', () => res(0)); setTimeout(() => { s.destroy(); res(-1); }, 4000); });
{
  const fp = await devproxy.start({ lookup, home });
  const before = privHits;
  const res = {
    pub: (await viaProxy(fp.port, `http://127.0.0.1:${PUB}/ok`)).status,
    v192: (await viaProxy(fp.port, 'http://192.168.1.1/')).status,
    v10: (await viaProxy(fp.port, 'http://10.0.0.1/')).status,
    loop: (await viaProxy(fp.port, `http://127.0.0.1:${PRIV}/`)).status,
    name192: (await viaProxy(fp.port, 'http://rebind.test/')).status,
    nameLoop: (await viaProxy(fp.port, `http://loop.test:${PRIV}/`)).status,
    c192: await connectVia(fp.port, '192.168.1.1:443'), c10: await connectVia(fp.port, '10.0.0.1:443'), cLoop: await connectVia(fp.port, `127.0.0.1:${PRIV}`),
    cName: await connectVia(fp.port, 'ten.test:443'), cHome: await connectVia(fp.port, 'home.test:443'), cNameLoop: await connectVia(fp.port, `loop.test:${PRIV}`), cPub: await connectVia(fp.port, `127.0.0.1:${PUB}`),
  };
  const redir = await viaProxy(fp.port, `http://127.0.0.1:${PUB}/redir-home`);
  const then = await viaProxy(fp.port, redir.headers.location || 'http://192.168.1.1/');
  const redir2 = await viaProxy(fp.port, `http://127.0.0.1:${PUB}/redir-here`);
  const then2 = await viaProxy(fp.port, redir2.headers.location);
  ok(res.pub === 200 && res.cPub === 200, `the proxy: a site on the internet opens, plain and as CONNECT (${res.pub}, ${res.cPub})`);
  ok(res.v192 === 403 && res.v10 === 403 && res.loop === 403 && res.c192 === 403 && res.c10 === 403 && res.cLoop === 403, `…192.168.x, 10.x and 127.0.0.1 refused, plain and as CONNECT (${res.v192} ${res.v10} ${res.loop} / ${res.c192} ${res.c10} ${res.cLoop})`);
  ok(res.name192 === 403 && res.nameLoop === 403 && res.cName === 403 && res.cNameLoop === 403 && res.cHome === 403, `…a public name that stands for a home-network number, this machine or this home’s own address refused as it is looked up (${res.name192} ${res.nameLoop} ${res.cName} ${res.cNameLoop})`);
  ok(redir.status === 302 && then.status === 403 && redir2.status === 302 && then2.status === 403, `…a redirect to 192.168.1.1 or this machine: the next address asked for is refused (${redir.status}→${then.status}, ${redir2.status}→${then2.status})`);
  ok(privHits === before, `…and the stand-in home machine was never reached (${privHits - before} requests)`);
  ok(fp.refused() >= 12, `…each refusal counted, nothing else kept (${fp.refused()})`);
  fp.close();
}

// ---- Through a real Chrome, started as Browser starts it ---------------------------------------------------
const { findChrome, startChrome } = await import('./headless-chrome.mjs');
const chromePath = findChrome();
if (!chromePath) console.log('skip a real Chrome through the proxy: no Chrome on this machine');
else {
  const udp = dgram.createSocket('udp4'); let udpGot = 0;
  udp.on('message', () => { udpGot++; });
  await new Promise(r => udp.bind(0, '127.0.0.1', r));
  const UDP = udp.address().port;
  const sandbox = process.platform === 'linux' ? ['--no-sandbox'] : [];
  // The page's own tries: WebRTC asking a STUN server here, and WebTransport (QUIC) to here. Each sends UDP if it may.
  const leakJs = `(async () => {
    try { const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:${UDP}' }, { urls: 'stun:192.168.1.1:${UDP}' }] }); pc.createDataChannel('x');
      await pc.setLocalDescription(await pc.createOffer()); await new Promise(r => setTimeout(r, 2500)); pc.close(); } catch {}
    try { const t = new WebTransport('https://127.0.0.1:${UDP}/'); t.ready.catch(() => {}); t.closed.catch(() => {}); await new Promise(r => setTimeout(r, 1500)); } catch {}
    return true; })()`;
  const nested = (dotted) => { const o = {}; for (const [k, v] of Object.entries(dotted || {})) { let at = o; const ks = k.split('.'); ks.slice(0, -1).forEach(x => { at = at[x] = at[x] || {}; }); at[ks[ks.length - 1]] = v; } return o; };
  async function chromeRun(flags, prefs) {
    const b = await startChrome(chromePath, [...flags, ...sandbox], prefs ? nested(prefs) : null);
    try {
      const { targetId } = await b.send('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await b.send('Target.attachToTarget', { targetId, flatten: true });
      const s = (m, p) => b.send(m, p, sessionId);
      await s('Page.enable'); await s('Runtime.enable');
      const ev = async (expr) => (await s('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })).result.value;
      const go = async (url) => { await s('Page.navigate', { url }).catch(() => {}); await wait(1200); return String(await ev('location.href + " " + (document.body ? document.body.innerText.slice(0, 40) : "")')); };
      return { go, ev, done: () => b.cleanup() };
    } catch (err) { await b.cleanup(); throw err; }
  }
  const fp = await devproxy.start({ lookup, home });
  const set = devbrowse.chromeFor(fp.port); // (exactly as Browser starts it)
  const c = await chromeRun(set.args, set.prefs);
  const before = privHits;
  const seen = {
    pub: await c.go(`http://127.0.0.1:${PUB}/ok`),
    v192: await c.go('http://192.168.1.1/'), v10: await c.go('http://10.0.0.1/'), loop: await c.go(`http://127.0.0.1:${PRIV}/`),
    name: await c.go(`http://loop.test:${PRIV}/`), redirHome: await c.go(`http://127.0.0.1:${PUB}/redir-home`), redirHere: await c.go(`http://127.0.0.1:${PUB}/redir-here`),
  };
  await c.go(`http://127.0.0.1:${PUB}/ok`);
  const hitsBefore = privHits, refusedBefore = fp.refused();
  const fromPage = await c.ev(`(async () => { const out = []; for (const u of ['http://127.0.0.1:${PRIV}/x', 'http://192.168.1.1/']) { try { await fetch(u, { mode: 'no-cors' }); out.push('reached'); } catch { out.push('refused'); } }
    out.push(await new Promise(r => { try { const w = new WebSocket('ws://127.0.0.1:${PRIV}/'); w.onopen = () => r('reached'); w.onerror = () => r('refused'); } catch { r('refused'); } })); return out.join(','); })()`);
  ok(seen.pub.includes('ok'), `Chrome as Browser starts it: a site on the internet opens (${seen.pub.slice(0, 60)})`);
  const blocked = (v) => !v.includes('home machine was reached') && !/\bok\b$/.test(v.trim());
  ok(blocked(seen.v192) && blocked(seen.v10) && blocked(seen.loop) && blocked(seen.name) && blocked(seen.redirHome) && blocked(seen.redirHere), `…192.168.1.1, 10.0.0.1, 127.0.0.1, a name for this machine, and redirects to them: none opened (${Object.values(seen).slice(1).map(v => v.split(' ')[0].slice(0, 28)).join(' | ')})`);
  await wait(300);
  ok(privHits === hitsBefore && fp.refused() - refusedBefore >= 3, `…a page’s own fetch and WebSocket to them stopped at the proxy (${fp.refused() - refusedBefore} refused, the home machine reached ${privHits - hitsBefore} times)`);
  ok(privHits === before, `…and the stand-in home machine was never reached (${privHits - before})`);
  udpGot = 0;
  await c.ev(leakJs);
  await wait(500);
  const oursUdp = udpGot;
  await c.done();
  const plain = await chromeRun([]);
  await plain.go(`http://127.0.0.1:${PUB}/ok`);
  udpGot = 0;
  await plain.ev(leakJs);
  await wait(500);
  const plainUdp = udpGot;
  await plain.done();
  ok(plainUdp > 0, `(a Chrome without those flags does send UDP from a page: ${plainUdp} packets, so a leak would be seen)`);
  ok(oursUdp === 0, `…Browser’s sends none: WebRTC and WebTransport from a page reach no UDP address (${oursUdp} packets)`);
  fp.close(); udp.close();
}

// ---- The packetizer -------------------------------------------------------------------------------------------------
{
  const big = Buffer.alloc(5000, 7); big[0] = 0x65; // (an IDR slice)
  const au = Buffer.concat([Buffer.from([0, 0, 0, 1, 0x09, 0xf0]), Buffer.from([0, 0, 0, 1, 0x67, 1, 2, 3]), Buffer.from([0, 0, 1, 0x68, 4, 5]), Buffer.from([0, 0, 0, 1]), big]);
  const p = media.payloadsOf(au, 1200);
  const fu = p.filter(x => (x.payload[0] & 0x1f) === 28);
  const joined = Buffer.concat([Buffer.from([(fu[0].payload[0] & 0xe0) | (fu[0].payload[1] & 0x1f)]), ...fu.map(x => x.payload.subarray(2))]);
  ok(p.length === 2 + fu.length && (p[0].payload[0] & 0x1f) === 7 && (p[1].payload[0] & 0x1f) === 8, 'H.264 into RTP: the delimiter left out, SPS and PPS whole');
  ok(fu.length === 5 && fu[0].payload[1] & 0x80 && fu[fu.length - 1].payload[1] & 0x40 && joined.equals(big) && p.every(x => x.payload.length <= 1200), `…a slice bigger than a packet in FU-A pieces that join back into it (${fu.length})`);
  ok(p.filter(x => x.last).length === 1 && p[p.length - 1].last, '…the frame’s last packet marked, and only it');
  const sdp = 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=ice-ufrag:x\r\na=ice-pwd:y\r\na=candidate:1 1 udp 1 172.17.0.2 8771 typ host\r\na=end-of-candidates\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=ice-pwd:y\r\na=candidate:2 1 udp 1 10.0.0.2 8771 typ host\r\n';
  const out = media.withCandidates(sdp, ['203.0.113.7'], 8771);
  ok(!/172\.17|10\.0\.0\.2/.test(out) && (out.match(/a=candidate:1 1 udp \d+ 203\.0\.113\.7 8771 typ host/g) || []).length === 2, 'the offer: the server’s own addresses replaced by the one it is reached at, on the one UDP port');
}

ok(browser.count() === 0, 'no browser was started by any of this');
priv.close(); pub.close();
fs.rmSync(dir, { recursive: true, force: true });
console.log(failed ? `\n${failed} failed` : '\nBrowser: all passed');
process.exit(failed ? 1 : 0);
