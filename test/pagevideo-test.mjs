// "Play in TesFlix" in Browser (lib/pagevideo.js): HLS lists read, the right size and the right list chosen; a protected
// video, one on a home network and another person's left alone; and with a real Chrome where there is one, pages with a
// file, an HLS video fed to the page piece by piece, and one set in from another site, each found, paused at its second
// and played through the server's own stream route.
// Usage: node test/pagevideo-test.mjs   (part of npm test)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { findChrome } from './headless-chrome.mjs';

const wait = (ms) => new Promise(r => setTimeout(r, ms));
let failed = 0;
const ok = (cond, what) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}`); if (!cond) failed++; };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tesflix-pagevideo-')), clip = path.join(dir, 'clip');
fs.mkdirSync(clip); fs.writeFileSync(path.join(dir, 'tesflix.json'), '{}');
const ff = (...a) => { const r = spawnSync(process.env.FFMPEG || 'ffmpeg', ['-v', 'error', '-y', ...a], { cwd: clip }); if (r.status) throw new Error(String(r.stderr)); };
const src = (s) => ['-f', 'lavfi', '-i', `testsrc=size=640x360:rate=25:duration=${s}`, '-f', 'lavfi', '-i', `sine=440:duration=${s}`, '-c:v', 'libx264', '-profile:v', 'main', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '25', '-c:a', 'aac', '-shortest'];
ff(...src(30), '-movflags', '+faststart', 'film.mp4');
for (const [n, s] of [['main', 30], ['ad', 12]]) ff(...src(s), '-f', 'hls', '-hls_time', '4', '-hls_playlist_type', 'vod', '-hls_segment_type', 'fmp4', '-hls_fmp4_init_filename', `${n}-init.mp4`, '-hls_segment_filename', `${n}-%d.m4s`, `${n}.m3u8`);
fs.writeFileSync(path.join(clip, 'master.m3u8'), '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=640x360\nmain.m3u8\n');
// (The sound apart from the picture, each one long file its list names the parts of, as many sites have it.)
for (const [n, m] of [['pic', '0:v'], ['snd', '0:a']]) ff('-i', 'film.mp4', '-map', m, '-c', 'copy', '-f', 'hls', '-hls_time', '4', '-hls_playlist_type', 'vod', '-hls_segment_type', 'fmp4', '-hls_flags', 'single_file', '-hls_segment_filename', `${n}.m4s`, `${n}.m3u8`);
fs.writeFileSync(path.join(clip, 'apart.m3u8'), '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="s",NAME="s",DEFAULT=YES,URI="snd.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=640x360,AUDIO="s"\npic.m3u8\n');
fs.writeFileSync(path.join(clip, 'locked.m3u8'), fs.readFileSync(path.join(clip, 'main.m3u8'), 'utf8').replace('#EXT-X-MAP', '#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://x"\n#EXT-X-MAP'));

const PAGES = {
  '/file': '<title>File page</title><video id=v src=/film.mp4 muted width=640 height=360 loop></video>',
  // (As a site's own player does it: the list read by script, its pieces fed to the video, an advertisement's list asked for too.)
  '/hls': '<title>x</title><meta property="og:title" content="A long  film"><video id=v muted width=640 height=360></video><script>(async()=>{await fetch("ad.m3u8");await fetch("master.m3u8");const t=await(await fetch("main.m3u8")).text();const ms=new MediaSource();v.src=URL.createObjectURL(ms);await new Promise(r=>ms.onsourceopen=r);const b=ms.addSourceBuffer(\'video/mp4; codecs="avc1.4d401e,mp4a.40.2"\');for(const f of["main-init.mp4",...t.split(/\\s+/).filter(x=>/m4s$/.test(x))]){b.appendBuffer(await(await fetch(f)).arrayBuffer());await new Promise(r=>b.onupdateend=r)}ms.endOfStream()})()</script>',
  // (A broadcast as X's player has it: its length so far, growing while it is live, still in its replay; `label`: its player says LIVE.)
  '/air': '<title>A launch / X</title><div data-testid=videoPlayer><video id=v muted width=640 height=360></video><span id=l></span></div><script>const how=location.search.slice(1);if(how==="label")l.textContent="LIVE";(async()=>{const t=await(await fetch("main.m3u8")).text();const ms=new MediaSource();v.src=URL.createObjectURL(ms);await new Promise(r=>ms.onsourceopen=r);ms.duration=30;const b=ms.addSourceBuffer(\'video/mp4; codecs="avc1.4d401e,mp4a.40.2"\');for(const f of["main-init.mp4",...t.split(/\\s+/).filter(x=>/m4s$/.test(x))]){b.appendBuffer(await(await fetch(f)).arrayBuffer());await new Promise(r=>b.onupdateend=r)}if(how==="grow")setInterval(()=>{ms.duration+=1},500)})()</script>',
  '/small': '<title>s</title><video id=v src=/film.mp4 muted width=160 height=90></video>',
};
const asked = [];
const site = http.createServer((q, r) => {
  const u = new URL(q.url, 'http://x'); asked.push({ path: u.pathname, h: q.headers });
  if (u.pathname === '/framed') { r.writeHead(200, { 'content-type': 'text/html' }); return r.end(`<title>Framed</title><iframe id=f width=700 height=400 src="http://localhost:${PORT_SITE}/hls"></iframe>`); }
  if (PAGES[u.pathname]) { r.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'secret=1' }); return r.end('<!doctype html>' + PAGES[u.pathname]); }
  const f = path.join(clip, path.basename(u.pathname)); if (!fs.existsSync(f)) { r.writeHead(404); return r.end(); }
  const b = fs.readFileSync(f), type = f.endsWith('m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp4', m = /bytes=(\d+)-(\d*)/.exec(q.headers.range || '');
  if (!m) { r.writeHead(200, { 'content-type': type, 'accept-ranges': 'bytes', 'content-length': b.length }); return r.end(b); }
  const a = Number(m[1]), z = m[2] ? Math.min(Number(m[2]), b.length - 1) : b.length - 1;
  r.writeHead(206, { 'content-type': type, 'accept-ranges': 'bytes', 'content-range': `bytes ${a}-${z}/${b.length}`, 'content-length': z - a + 1 }); r.end(b.subarray(a, z + 1));
});
await new Promise(r => site.listen(0, r));
const PORT_SITE = site.address().port, PORT = 18117, BASE = `http://127.0.0.1:${PORT}`, SITE = `http://127.0.0.1:${PORT_SITE}`;
Object.assign(process.env, { CONFIG_DIR: dir, PORT: String(PORT), ACCESS_CODE: 'DEV', UPDATE_CHECK: '0', YTDLP_AUTOUPDATE: '0', PUBLIC_URL: '', SPOTIFY: '0', NETFLIX: '0', PLEX_URL: 'http://127.0.0.1:9', WARM: '0', NETGUARD_TEST_ALLOW: `127.0.0.1:${PORT_SITE},localhost:${PORT_SITE}` });
await import('../server.js');
const pv = await import('../lib/pagevideo.js'), sources = await import('../lib/sources.js'), who = await import('../lib/who.js'), { Cdp } = await import('../lib/browser.js');
for (let i = 0; i < 60; i++) { try { if ((await fetch(`${BASE}/healthz`)).status) break; } catch {} await wait(250); }

// ---- Lists ----------------------------------------------------------------------------------------------------------
{
  const m = pv.readList('#EXTM3U\r\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="x",DEFAULT=YES,URI="snd/a.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080,CODECS="avc1.64,mp4a.40",AUDIO="a"\nhi.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=640x360,AUDIO="a"\nlo.m3u8\n', 'https://s.example/v/m.m3u8');
  ok(m.variants.length === 2 && m.variants[0].h === 1080 && m.variants[0].audio === 'https://s.example/v/snd/a.m3u8', 'a list of sizes: each with its height and its separate sound');
  ok(pv.variantFor(m.variants, 720).url === 'https://s.example/v/lo.m3u8' && pv.variantFor(m.variants, 1080).h === 1080 && pv.variantFor(m.variants, 240).h === 360, '…the largest that fits is played, else the smallest');
  const l = pv.readList('#EXTM3U\n#EXTINF:4.0,\na.ts\n#EXTINF:3.5,\nb.ts\n#EXT-X-ENDLIST', 'https://s.example/'), live = pv.readList('#EXTM3U\n#EXTINF:4,\na.ts', 'https://s.example/');
  ok(l.secs === 7.5 && !l.live && live.live && !l.locked && pv.readList('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="k"\n#EXTINF:4,\na.ts', 'https://s.example/').locked && pv.readList('<html>', 'https://s.example/') === null, '…how long a list is, live or not, with keys or not; a page isn’t one');
  ok(pv.ytOf('https://www.youtube.com/watch?v=abcdefghijk&t=3') === 'abcdefghijk' && pv.ytOf('https://www.youtube-nocookie.com/embed/abcdefghijk?x') === 'abcdefghijk' && !pv.ytOf('https://evil.example/watch?v=abcdefghijk') && !pv.ytOf('https://www.youtube.com/'), 'a YouTube video by its page or its player set in another');
}
// ---- What may be played ----------------------------------------------------------------------------------------------
const L = (n) => ({ url: `${SITE}/${n}.m3u8`, headers: 'Referer: https://news.example/' });
{
  const r = await pv.resolve({ src: 'blob:x', secs: 30 }, [L('ad'), L('main'), L('master')]);
  ok(r && r.variants && r.secs === 30, 'of an advertisement’s list, one size and the list of sizes, the last is taken (as long as the video)');
  ok(await pv.resolve({ src: 'blob:x', secs: 30 }, [L('locked')]) === null && await pv.resolve({ src: 'blob:x', secs: 77 }, [L('master')]) === null, 'a list with keys is left in the page, and so is one of another length');
  ok(await pv.resolve({ src: 'http://192.168.1.5/film.mp4', secs: 30 }, []) === null && await pv.resolve({ src: 'http://127.0.0.1:1/film.mp4', secs: 30 }, []) === null && await pv.resolve({ src: 'file:///etc/passwd', secs: 30 }, []) === null, 'nothing on a home network, this machine or its disk');
  ok(asked.some(a => a.path === '/main.m3u8' && a.h.referer === 'https://news.example/'), 'the page it is on is said to its site');
  const id = pv.keep('owner', r, { title: ' A\n film ', host: 'news.example' }), as = (role, uid, fn) => who.run(who.make(role, uid, null), fn);
  ok((await as('owner', 'owner', () => sources.item('pagevideo', id))).title === 'A film', 'the person whose page it was has it');
  const code = await as('friend', 'uuid-friend1', () => sources.item('pagevideo', id)).then(() => 'played', e => e.code);
  ok(code === 'PAGE_GONE', `…and nobody else (${code})`);
  const xf = await as('friend', 'uuid-friend1', () => sources.item('xfile', '123456')).then(() => 'played', e => e.code);
  ok(xf === 'X_GONE', `a friend’s X videos are looked for as the owner’s are (${xf})`);
  const xfiles = await import('../lib/xfiles.js'), xv = { url: 'https://video.twimg.com/a/b.mp4', secs: 9, x: { liked: true } };
  await as('owner', 'owner', () => xfiles.keep('123456', xv));
  ok(await as('owner', 'owner', () => !!xfiles.get('123456')) && await as('friend', 'uuid-friend1', () => xfiles.get('123456')) === null, 'an X video kept for one person, with what they liked, is nobody else’s');
}
{
  const c = pv.cut('#EXTM3U\n#EXT-X-MAP:URI="i"\n#EXTINF:4,\n#EXT-X-BYTERANGE:10@5\nf\n#EXTINF:4,\n#EXT-X-BYTERANGE:20\nf\n#EXTINF:4,\n#EXT-X-BYTERANGE:30\nf\n#EXT-X-ENDLIST', 5);
  ok(c.start === 4 && c.text.includes('#EXT-X-MAP') && !c.text.includes('10@5') && c.text.includes('20@15') && c.text.includes('30@35'), 'a list started partway in begins at a piece’s edge, each part of a long file still where it was');
  const r = await pv.resolve({ src: 'blob:x', secs: 30 }, [L('apart')]), p = await pv.playable(r, 1080), at = await p.fromTime(9);
  const { buildArgs } = await import('../lib/ffmpeg-args.js'), out = path.join(dir, 'out.mp4');
  for (const [say, args] of [['from its start', { input: p.url, start: 0 }], ['partway in', { input: at.url, start: at.start, restamp: true }]]) {
    const x = await new Promise((done) => { const f = spawn(process.env.FFMPEG || 'ffmpeg', buildArgs({ inputHls: true, headers: '', copyVideo: true, ...args }), { stdio: ['ignore', 'pipe', 'inherit'] }), b = []; f.stdout.on('data', d => b.push(d)); f.on('close', () => done(Buffer.concat(b))); });
    fs.writeFileSync(out, x);
    const j = JSON.parse(spawnSync(process.env.FFPROBE || 'ffprobe', ['-v', 'error', '-of', 'json', '-show_streams', '-show_packets', out], { maxBuffer: 1e9 }).stdout.toString() || '{}'), s = Object.fromEntries((j.streams || []).map(q => { const k = (j.packets || []).filter(z => z.stream_index === q.index).map(z => Number(z.pts_time)); return [q.codec_type, [Math.min(...k), Math.max(...k)]]; }));
    ok(s.video && s.audio && Math.abs(s.video[0] - s.audio[0]) < 0.2 && Math.abs(s.video[1] - s.audio[1]) < 0.3 && Math.abs(s.video[0] - args.start) < 0.3 && s.video[1] > 29, `sound apart from the picture, ${say}: both, in step (picture ${s.video}, sound ${s.audio})`);
  }
}
// ---- In a real Chrome ---------------------------------------------------------------------------------------------------
const chrome = findChrome();
if (!chrome) console.log('skip in Chrome: none here');
else {
  let cookie = ''; { const r = await fetch(`${BASE}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"code":"DEV"}' }); cookie = r.headers.getSetCookie().map(x => x.split(';')[0]).join('; '); }
  const prof = path.join(dir, 'chrome'), p = spawn(chrome, ['--headless=new', '--no-sandbox', '--no-first-run', '--site-per-process', '--autoplay-policy=no-user-gesture-required', '--remote-debugging-port=0', `--user-data-dir=${prof}`, '--window-size=1280,800', 'about:blank'], { stdio: 'ignore' });
  let port = 0; for (let i = 0; i < 80 && !port; i++) { try { port = Number(fs.readFileSync(path.join(prof, 'DevToolsActivePort'), 'utf8').split('\n')[0]); } catch {} await wait(250); }
  const tab = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t => t.type === 'page');
  const c = await Cdp.to(tab.webSocketDebuggerUrl), drive = await Cdp.to(tab.webSocketDebuggerUrl);
  await drive.send('Runtime.enable'); await drive.send('Page.enable');
  let on = false; const w = await pv.watch(c, { uid: 'owner', say: (x) => { on = x; } });
  const until = async (fn, ms = 15000) => { for (const t = Date.now(); Date.now() - t < ms;) { if (fn()) return true; await wait(100); } return false; };
  const run = (e) => drive.send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true, userGesture: true }).then(r => r.result.value);
  const go = async (u) => { await drive.send('Page.navigate', { url: SITE + u }); await until(() => !on, 4000); await wait(1200); };
  const plays = async (v) => { const r = await fetch(`${BASE}/api/stream/${v.sk}/${v.id}?t=5&q=720`, { headers: { Cookie: cookie } }).catch(() => null); if (!r || !r.ok) return `answered ${r && r.status}`; let n = 0; const rd = r.body.getReader(); while (n < 60000) { const x = await rd.read(); if (x.done) break; n += x.value.length; } rd.cancel().catch(() => {}); return n > 20000 ? 'plays' : `${n} bytes`; };
  try {
    await go('/file'); ok(!on, 'a page whose video hasn’t played: no button');
    await run('v.currentTime = 8; v.play()'); ok(await until(() => on), 'a file playing on a page: the button');
    let t = await w.take(), it = t && await sources.item(t.sk, t.id);
    ok(t && t.sk === 'pagevideo' && t.at >= 8 && t.at < 24 && await run('v.paused') && it.title === 'File page' && it.channel === '127.0.0.1' && Math.round(it.duration) === 30, `…taken at its second (${t && t.at.toFixed(1)}), with its title, and paused there`);
    let s = await plays(t); ok(s === 'plays', `…and the server’s stream route plays it (${s})`);
    await go('/hls'); ok(!on, 'another page: the button goes');
    await run('v.play()'); ok(await until(() => on), 'an HLS video the page feeds itself: the button');
    t = await w.take(); it = t && await sources.item(t.sk, t.id); s = t && await plays(t);
    ok(it && it.title === 'A long film' && Math.round(it.duration) === 30 && s === 'plays', `…the film’s own list, not the advertisement’s, and it plays (${s})`);
    await go('/framed'); await wait(1500); await drive.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
    const inner = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(x => x.type === 'iframe');
    ok(!!inner, '(a player set in from another site is a page of its own to Chrome)');
    const f = await Cdp.to(inner.webSocketDebuggerUrl); await f.send('Runtime.evaluate', { expression: 'v.play()', userGesture: true });
    ok(await until(() => on), 'a video in a player set in from another site: the button');
    t = await w.take(); s = t && await plays(t);
    ok(s === 'plays' && (await f.send('Runtime.evaluate', { expression: 'v.paused', returnByValue: true })).result.value, `…paused there, and it plays (${s})`); f.close();
    // Live or a replay (lib/webvideo.js watchJs, spec.live), asked of the page as the server asks it.
    const { makeService, titleOf } = await import('../lib/webvideo.js'), X = (await import('../lib/webservices.js')).WEB.get('xcom').spec;
    const { SCRIPTS } = makeService({ ...X, live: /\/air$/i, watch: /\/air$/i });
    const read = async (u) => { await go(u); await run('v.play()'); await run(SCRIPTS.WATCH); await wait(2500); return JSON.parse(await run(SCRIPTS.WATCH)); };
    const grows = await read('/air?grow'), says = await read('/air?label'), over = await read('/air');
    ok(grows.air && grows.air.to > 31 && grows.air.from === 0, `a broadcast whose length grows is live, back to its start (${JSON.stringify(grows.air)})`);
    ok(says.air && Math.round(says.air.to) === 30, '…and one whose player says LIVE');
    ok(!over.air && Math.round(over.dur) >= 29, `…a replay is a film with its length (${over.dur})`);
    ok(titleOf(X, over.title) === 'A launch' && titleOf(X, '(3) Some One on X: “hello” / X') === '“hello”' && titleOf(X, 'X') === '', 'X’s own words around a video’s name are left off');
    await go('/small'); await run('v.play()'); ok(!(await until(() => on, 4000)), 'a small video beside the text: no button');
    const ours = asked.filter(a => !/Chrome/.test(a.h['sec-ch-ua'] || '') && !a.h['sec-fetch-mode']); // (ffmpeg's and the server's own requests)
    ok(ours.length > 5 && ours.every(a => !a.h.cookie), `the site’s cookies are never sent on (${ours.length} requests of the server’s)`);
  } catch (e) { ok(false, `in Chrome: ${e.stack}`); }
  c.close(); drive.close(); p.kill(); await wait(500);
}
site.close();
try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
