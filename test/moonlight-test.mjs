// Pairs lib/games/moonlight.js with a fake Sunshine that follows Sunshine's
// own pairing code (src/nvhttp.cpp), then calls serverinfo/applist over HTTPS
// with the pinned certificate, and launches, resumes and quits a game the way
// Sunshine's launch/resume/cancel answer. Also checks the generated certificate.
import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';

process.env.CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-ml-'));
const config = await import('../lib/config.js');
config.load();
const { makeClientCert, certSignature } = await import('../lib/games/x509.js');
const ml = await import('../lib/games/moonlight.js');
// A script stands in for tc-moonlight (same commands and framing).
process.env.TC_MOONLIGHT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-moonlight.mjs');
const pcs = await import('../lib/games/pcs.js');
const { psPadToMoonlight } = await import('../lib/games/pcpad.js');

let failed = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${msg}`); if (!cond) failed++; };

// The generated certificate is real X.509, self-signed, and its signature is what we extract.
const c = makeClientCert();
const x = new crypto.X509Certificate(c.cert);
ok(x.verify(x.publicKey), 'client certificate is self-signed and valid');
ok(x.subject.includes('NVIDIA GameStream Client'), 'client certificate has the GameStream name');
ok(certSignature(c.cert).length === 256, 'signature extracted (256 bytes for RSA-2048)');

// ---- fake Sunshine ----
const srv = makeClientCert('Sunshine Gamestream Host');
const PIN = '4827';
let sunPin = PIN; // the PIN typed into Sunshine
const sha = (b) => crypto.createHash('sha256').update(b).digest();
const aes = (key, data, dec) => { const k = (dec ? crypto.createDecipheriv : crypto.createCipheriv)('aes-128-ecb', key, null); k.setAutoPadding(false); return Buffer.concat([k.update(data), k.final()]); };
const xml = (fields, code = 200) => `<?xml version="1.0" encoding="utf-8"?><root status_code="${code}">${Object.entries(fields).map(([k, v]) => `<${k}>${v}</${k}>`).join('')}</root>`;
const sess = {};
let pairedCert = null;
let current = 0; // Sunshine's running app
const calls = [];

const httpSrv = http.createServer((req, res) => {
  const q = new URL(req.url, 'http://x').searchParams;
  if (req.url.startsWith('/serverinfo')) return res.end(xml({ hostname: 'FAKE-PC', appversion: '7.1.431.-1', PairStatus: 0 }));
  if (q.get('phrase') === 'getservercert') {
    sess.cert = Buffer.from(q.get('clientcert'), 'hex').toString();
    const salt = Buffer.from(q.get('salt'), 'hex');
    // Sunshine waits for the PIN in its web UI; here it's "approved" after a moment.
    return setTimeout(() => { sess.key = sha(Buffer.concat([salt, Buffer.from(sunPin)])).subarray(0, 16); res.end(xml({ paired: 1, plaincert: Buffer.from(srv.cert).toString('hex') })); }, 150);
  }
  if (q.has('clientchallenge')) {
    const ch = aes(sess.key, Buffer.from(q.get('clientchallenge'), 'hex'), true);
    sess.serversecret = crypto.randomBytes(16);
    sess.serverchallenge = crypto.randomBytes(16);
    const h = sha(Buffer.concat([ch, certSignature(srv.cert), sess.serversecret]));
    return res.end(xml({ paired: 1, challengeresponse: aes(sess.key, Buffer.concat([h, sess.serverchallenge])).toString('hex') }));
  }
  if (q.has('serverchallengeresp')) {
    sess.clienthash = aes(sess.key, Buffer.from(q.get('serverchallengeresp'), 'hex'), true);
    const sig = crypto.sign('sha256', sess.serversecret, srv.key);
    return res.end(xml({ paired: 1, pairingsecret: Buffer.concat([sess.serversecret, sig]).toString('hex') }));
  }
  if (q.has('clientpairingsecret')) {
    const b = Buffer.from(q.get('clientpairingsecret'), 'hex');
    const secret = b.subarray(0, 16), sig = b.subarray(16);
    const h = sha(Buffer.concat([sess.serverchallenge, certSignature(sess.cert), secret]));
    const good = h.equals(sess.clienthash) && crypto.verify('sha256', secret, new crypto.X509Certificate(sess.cert).publicKey, sig);
    if (good) pairedCert = sess.cert;
    return res.end(xml({ paired: good ? 1 : 0 }));
  }
  res.end(xml({}, 400));
});

const httpsSrv = https.createServer({ cert: srv.cert, key: srv.key, requestCert: true, rejectUnauthorized: false }, (req, res) => {
  const peer = req.socket.getPeerCertificate();
  const known = pairedCert && peer && peer.raw && peer.raw.equals(new crypto.X509Certificate(pairedCert).raw);
  if (!known) { res.statusCode = 401; return res.end(xml({}, 401)); }
  if (req.url.startsWith('/pair')) return res.end(xml({ paired: 1 }));
  if (req.url.startsWith('/serverinfo')) return res.end(xml({ hostname: 'FAKE-PC', appversion: '7.1.431.-1', GfeVersion: '3.23.0.74', ServerCodecModeSupport: 259, PairStatus: 1, state: current ? 'SUNSHINE_SERVER_BUSY' : 'SUNSHINE_SERVER_FREE', currentgame: current }));
  const u = new URL(req.url, 'https://x');
  const q = u.searchParams;
  if (['/launch', '/resume', '/cancel'].includes(u.pathname)) calls.push(u.pathname.slice(1));
  if (u.pathname === '/cancel') { current = 0; return res.end(xml({ cancel: 1 })); }
  if (u.pathname === '/launch' || u.pathname === '/resume') {
    // Sunshine's checks (nvhttp.cpp launch/resume).
    if (!q.get('rikey') || !q.get('rikeyid') || !q.has('localAudioPlayMode')) return res.end(xml({ resume: 0 }, 400));
    sess.launch = q;
    if (u.pathname === '/launch') {
      if (current) return res.end(xml({ resume: 0 }, 400));
      if (q.get('appid') === '999') return res.end(xml({ gamesession: 0 }, 500));
      current = Number(q.get('appid'));
      return res.end(xml({ sessionUrl0: 'rtspenc://127.0.0.1:48010', gamesession: 1 }));
    }
    if (!current) return res.end(xml({ resume: 0 }, 503));
    return res.end(xml({ sessionUrl0: 'rtspenc://127.0.0.1:48010', resume: 1 }));
  }
  if (req.url.startsWith('/applist')) return res.end(`<?xml version="1.0"?><root status_code="200"><App><IsHdrSupported>0</IsHdrSupported><AppTitle>Desktop</AppTitle><ID>881448767</ID></App><App><AppTitle>Portal 2 &amp; More</AppTitle><ID>123</ID></App></root>`);
  res.end(xml({}, 404));
});

await new Promise(r => httpSrv.listen(0, '127.0.0.1', r));
await new Promise(r => httpsSrv.listen(0, '127.0.0.1', r));
ml.usePorts(httpSrv.address().port, httpsSrv.address().port);

try {
  const p = await ml.probe('127.0.0.1');
  ok(p.name === 'FAKE-PC', 'probe finds the PC');
  const cert = await ml.pair('127.0.0.1', PIN);
  ok(pairedCert && cert.includes('BEGIN CERTIFICATE'), 'pairs with the right PIN');
  const info = await ml.serverInfo('127.0.0.1', cert);
  ok(info.paired && !info.busy, 'serverinfo over HTTPS with our certificate');
  const apps = await ml.appList('127.0.0.1', cert);
  ok(apps.length === 2 && apps[1].name === 'Portal 2 & More', 'applist parsed');

  // Launch, resume the same game, switch to another, refuse, quit.
  let r = await ml.startApp('127.0.0.1', cert, { appId: 123, width: 1920, height: 1080, fps: 60, coreParams: '&corever=1' });
  ok(r.verb === 'launch' && r.rtspUrl === 'rtspenc://127.0.0.1:48010' && current === 123, 'launch starts the game and gives the RTSP address');
  ok(r.appVersion === '7.1.431.-1' && r.gfeVersion === '3.23.0.74' && (r.codecSupport & ml.SCM_HEVC), 'launch passes on the versions and codecs');
  const lq = sess.launch;
  ok(lq.get('mode') === '1920x1080x60' && lq.get('corever') === '1' && lq.get('surroundAudioInfo') === '196610' && lq.get('gcmap') === '1', 'launch query has mode, corever, stereo and one controller');
  ok(Buffer.from(lq.get('rikey'), 'hex').equals(r.key) && r.key.length === 16, 'rikey is the stream key');
  ok(Number(lq.get('rikeyid')) === r.iv.readInt32BE(0) && Number(lq.get('rikeyid')) >= 0 && r.iv.subarray(4).every(b => b === 0), 'rikeyid is the IV’s first 4 bytes, the rest zeros (as Sunshine rebuilds it)');
  calls.length = 0;
  r = await ml.startApp('127.0.0.1', cert, { appId: 123, width: 1280, height: 720, fps: 60 });
  ok(r.verb === 'resume' && calls.join() === 'resume', 'the running game is resumed, not relaunched');
  calls.length = 0;
  r = await ml.startApp('127.0.0.1', cert, { appId: 881448767, width: 1280, height: 720, fps: 60 });
  ok(r.verb === 'launch' && calls.join() === 'cancel,launch' && current === 881448767, 'another game running: quit it, then launch');
  await ml.cancel('127.0.0.1', cert);
  let refusedLaunch = '';
  try { await ml.startApp('127.0.0.1', cert, { appId: 999, width: 1280, height: 720, fps: 60 }); } catch (e) { refusedLaunch = e.message; }
  ok(refusedLaunch && current === 0, 'a refused launch throws');
  ok(ml.parseLaunch(xml({ sessionUrl0: 'rtsp://10.0.0.5:48010' })) === 'rtsp://10.0.0.5:48010', 'parseLaunch reads sessionUrl0');

  let refused = false;
  try { await ml.serverInfo('127.0.0.1', makeClientCert().cert); } catch { refused = true; }
  ok(refused, 'refuses a PC whose certificate changed');

  // ---- A whole PC stream: car WebSocket -> launch -> helper -> car, pad back, quit ----
  config.get().pcs = [{ id: 'abc123abc123', name: 'Gaming PC', host: '127.0.0.1', ips: ['127.0.0.1'], serverCert: cert, paired: true, linked: true, secretHash: 'x',
    games: [{ key: 'steam:620', name: 'Portal 2 & More', source: 'steam' }, { key: 'app:Desktop', name: 'Desktop', source: 'desktop' }] }];
  ok(JSON.stringify(pcs.parsePlayId('abc123abc123:steam:620')) === '{"pcId":"abc123abc123","key":"steam:620"}' && !pcs.parsePlayId('abc') && !pcs.parsePlayId(':x'), 'play ids: PC id, then the game key');
  ok(pcs.findApp([{ id: 5, name: 'Desktop' }], ' desktop ').id === 5 && !pcs.findApp([{ id: 5, name: 'Desktop' }], 'Steam'), 'Sunshine apps are matched by name');
  const fakeWs = () => {
    const w = new EventEmitter();
    Object.assign(w, { readyState: 1, bufferedAmount: 0, texts: [], bins: [] });
    w.send = (d) => { if (typeof d === 'string') w.texts.push(JSON.parse(d)); else w.bins.push(Buffer.from(d)); };
    w.close = () => { if (w.readyState !== 1) return; w.readyState = 3; w.emit('close', 1000); };
    return w;
  };
  const waitFor = async (fn, ms = 5000) => { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > ms) return false; await new Promise(r => setTimeout(r, 20)); } return true; };
  await ml.cancel('127.0.0.1', cert);
  calls.length = 0;
  const car = fakeWs();
  await pcs.stream(car, 'abc123abc123:steam:620', { height: 1080, fps: 60, kbps: 15000, hevc: true });
  ok(await waitFor(() => car.texts.some(t => t.t === 'connected') && car.bins.length >= 2), 'stream: the car gets events, video and audio');
  ok(calls.join() === 'launch' && current === 123, 'stream: the game was launched by name (Sunshine app 123)');
  const started = car.texts.find(t => t.t === 'starting'), args = car.texts.find(t => t.t === 'args');
  ok(started && started.codec === 'h265' && started.height === 1080, 'stream: HEVC when the car and the PC both can');
  ok(args && args.args[0] === '127.0.0.1' && args.args[3] === 'rtspenc://127.0.0.1:48010' && args.args.slice(5, 9).join() === '1920,1080,60,15000', 'stream: helper gets host, RTSP address and mode');
  ok(args && args.key === sess.launch.get('rikey') && Buffer.from(args.iv, 'hex').readInt32BE(0) === Number(sess.launch.get('rikeyid')), 'stream: helper gets the same key and IV Sunshine got');
  ok(car.bins[0][0] === 1 && car.bins[0][1] === 0 && car.bins.some(b => b[0] === 2 && b.subarray(1).toString() === 'opus'), 'stream: video [1][flags][AU] and audio [2][Opus] reach the car');
  const psPad = Buffer.alloc(16); psPad.writeUInt32LE(1 | (1 << 15), 0); psPad.writeInt16LE(-20000, 8);
  car.emit('message', Buffer.concat([Buffer.from([1]), psPad]), true);
  ok(await waitFor(() => car.texts.some(t => t.t === 'echo')) && car.texts.find(t => t.t === 'echo').pad === psPadToMoonlight(psPad).toString('hex'), 'stream: the car’s pad reaches the helper in Moonlight’s layout');
  // Keyboard (A down), typed text and a mouse position pass through to the helper as sent; a bad size is dropped.
  car.emit('message', Buffer.from([3, 0x41, 0, 1, 0]), true);
  car.emit('message', Buffer.concat([Buffer.from([4]), Buffer.from('héllo')]), true);
  car.emit('message', Buffer.from([5, 10, 0, 20, 0, 0x80, 7, 0x38, 4]), true);
  car.emit('message', Buffer.from([7, 1]), true);
  const ins = () => car.texts.filter(t => t.t === 'echo-in');
  ok(await waitFor(() => ins().length >= 3) && ins()[0].type === 3 && ins()[0].data === '41000100' && ins()[1].type === 4 && Buffer.from(ins()[1].data, 'hex').toString() === 'héllo' && ins()[2].type === 5, 'stream: keyboard, text and mouse reach the helper');
  ok(!ins().some(t => t.type === 7), 'stream: input of the wrong size is dropped');
  // The delay figures: the page's round trip is answered on the same socket; the helper's
  // figures for the way to the PC stay on the server and go into the route delay of the page's next report.
  car.emit('message', Buffer.from('{"cmd":"ping","n":7}'), false);
  car.emit('message', Buffer.from('{"cmd":"ping","n":"x"}'), false);
  ok(await waitFor(() => car.texts.some(t => t.t === 'pong')) && car.texts.filter(t => t.t === 'pong').map(t => t.n).join() === '7', 'stream: a round trip asked by the page is answered with its number (and only a number)');
  ok(!car.texts.some(t => t.t === 'svc'), 'stream: the helper’s figures for the way to the PC are not passed to the page');
  car.emit('message', Buffer.from(JSON.stringify({ cmd: 'stats', s: { video: { decoded: 120 }, delay: { drawMedMs: 5, drawP95Ms: 9, drawN: 120, pageRttMs: 10, fps: 60, kbps: 15000, w: 1920, h: 1080, routeMs: 1, svcRttMs: 'x', note: 'words' } } })), false);
  const telDir = path.join(process.env.CONFIG_DIR, 'telemetry');
  const carLine = () => { try { return fs.readdirSync(telDir).flatMap(f => fs.readFileSync(path.join(telDir, f), 'utf8').split('\n')).filter(Boolean).map(l => JSON.parse(l)).find(l => l.t === 'car' && l.delay) || null; } catch { return null; } };
  ok(await waitFor(() => carLine()), 'stream: the page’s report is in the session’s log');
  const cd = (carLine() || {}).delay || {};
  ok(cd.svcRttMs === 3 && cd.pageRttMs === 10 && cd.drawMedMs === 5 && cd.routeMs === 11.5 && cd.routeOf === 'via server', `stream: the route delay is half of both round trips and the page's wait (3 + 10) / 2 + 5: ${JSON.stringify(cd)}`);
  ok(!('note' in cd) && cd.directRttMs === null && cd.arriveGapMaxMs === null, 'stream: only the known delay fields, numbers or null, are kept from the page');
  car.emit('message', Buffer.from('{"cmd":"quit"}'), false);
  ok(await waitFor(() => current === 0 && car.readyState === 3), 'stream: Quit game stops the stream and quits the game on the PC');
  const srvLine = () => { try { return fs.readdirSync(telDir).flatMap(f => fs.readFileSync(path.join(telDir, f), 'utf8').split('\n')).filter(Boolean).map(l => JSON.parse(l)).find(l => l.t === 'server' && l.svc) || null; } catch { return null; } };
  ok(await waitFor(() => srvLine()), 'stream: the server’s line carries the way to the PC');
  const sv = (srvLine() || {}).svc || {};
  ok(sv.rttMs === 3 && sv.rttVarMs === 1 && sv.heldFrames === 0 && !('host' in sv) && typeof (srvLine() || {}).backlogMs === 'number', `stream: as numbers only, with the socket's backlog in ms: ${JSON.stringify(srvLine())}`);
  ok(!fs.readdirSync(telDir).some(f => /"t":"event","ev":"svc"|"t":"svc"/.test(fs.readFileSync(path.join(telDir, f), 'utf8'))), 'stream: the helper’s figures are not written as events of their own');
  const car2 = fakeWs();
  await pcs.stream(car2, 'abc123abc123:app:Nope', {});
  const q = car2.texts.find(t => t.t === 'quit');
  ok(q && q.error && /doesn’t list Nope/.test(q.text) && car2.readyState === 3, 'stream: a game the PC no longer has ends with a clear message');

  // Linking: a code typed before the pairing is done waits for it; one whose pairing went wrong, or was cut off, says so.
  const realGet = http.get, realHttps = https.get; // (a PC's address is a home one: sent to the stand-in here)
  const home = (get) => (o, cb) => get({ ...o, host: '127.0.0.1' }, cb);
  http.get = home(realGet); https.get = home(realHttps);
  pcs.openWindow();
  const reg = pcs.register({ name: 'Link PC', ips: ['192.168.9.9'] }, '1.1.1.1');
  const entry = config.get().pcs.find(p => p.id === reg.id);
  sunPin = reg.pin;
  ok(!pcs.stateOf(entry).paired && !pcs.stateOf(entry).error, 'link: just registered, the PC isn’t paired yet, and nothing is wrong');
  const got = await pcs.link(reg.code);
  ok(got.id === reg.id && entry.paired && entry.linked, 'link: a code typed before the pairing is done waits for it');
  const bad = pcs.register({ name: 'Bad PC', ips: ['192.168.9.9'] }, '1.1.1.1');
  sunPin = bad.pin === '0000' ? '0001' : '0000';
  const why = await pcs.link(bad.code).then(() => '', e => e.message);
  ok(/^The PC isn’t ready: /.test(why) && pcs.stateOf(config.get().pcs.find(p => p.id === bad.id)).error, `link: a pairing that went wrong says why (${why})`);
  config.get().pcs.push({ id: 'cut', name: 'Cut PC', ips: [], paired: false, linked: false, code: 'ABCDEFGH', codeExpires: Date.now() + 60e3, games: [], added: Date.now() });
  ok(/interrupted/.test(pcs.stateOf(config.get().pcs.find(p => p.id === 'cut')).error), 'link: a pairing cut off by a restart of the server says so to the PC');
  ok(await pcs.link('ZZZZ-ZZZZ').then(() => 0, e => e.status) === 404, 'link: a wrong code is still a wrong code');
  http.get = realGet; https.get = realHttps; sunPin = PIN;

  pairedCert = null;
  let wrong = false;
  try { await ml.pair('127.0.0.1', '0000'); } catch { wrong = true; }
  ok(wrong && !pairedCert, 'a wrong PIN fails');
} catch (err) {
  ok(false, 'pairing threw: ' + err.message);
}
httpSrv.close(); httpsSrv.close();
fs.rmSync(process.env.CONFIG_DIR, { recursive: true, force: true });
if (failed) { console.log(`${failed} failed`); process.exit(1); }
console.log('moonlight: all good');
process.exit(0); // (nothing else to wait for)
