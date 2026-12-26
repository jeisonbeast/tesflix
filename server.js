// TesFlix self-hosted server.
// Serves the car-side player and a small API over HTTP; put it behind a
// Cloudflare tunnel (or any HTTPS reverse proxy) so the car gets HTTPS,
// which the player needs for WebCodecs.
import express from 'express';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as config from './lib/config.js';
import { settings } from './lib/config.js';
import * as auth from './lib/auth.js';
import * as plex from './lib/plex.js';
import * as jf from './lib/jellyfin.js';
import * as iptv from './lib/iptv.js';
import * as plexlive from './lib/plexlive.js';
import * as sources from './lib/sources.js';
import * as pairing from './lib/pairing.js';
import * as remote from './lib/remote.js';
import * as relay from './lib/rangeproxy.js';
import * as guard from './lib/guardrelay.js';
import { webUrl, readCapped, guardedFetch } from './lib/netguard.js';
import * as identity from './lib/identity.js';
import * as xbox from './lib/games/xbox.js';
import * as gfn from './lib/games/gfn.js';
import * as twitch from './lib/twitch.js';
import * as stremio from './lib/stremio.js';
import * as youtube from './lib/youtube.js';
import * as ytmusic from './lib/ytmusic.js';
import * as spotify from './lib/spotify.js';
import * as notices from './lib/notices.js';
import * as signins from './lib/signins.js';
import * as log from './lib/log.js';
import * as tickets from './lib/tickets.js';
import * as selfcheck from './lib/selfcheck.js';
import * as admin from './lib/admin.js';
import * as rollup from './lib/rollup.js';
import { SERVICES, serviceOf, signInAt } from './public/services.js';
import * as netflix from './lib/netflix.js';
import { WEB } from './lib/webservices.js';
import { leaveFilms } from './lib/webvideo.js';
import * as ytv from './lib/youtubetv.js';
import * as ytvplay from './lib/ytvplay.js';
import * as prime from './lib/prime.js';
import * as primeplay from './lib/primeplay.js';
import * as appletv from './lib/appletv.js';
import * as relayed from './lib/relayed.js';
import { CHECKS as serviceChecks } from './lib/servicecheck.js';
import * as browser from './lib/browser.js';
import * as pcs from './lib/games/pcs.js';
import * as ps from './lib/games/ps.js';
import * as ytchannel from './lib/ytchannel.js';
import * as guestgames from './lib/guestgames.js';
import * as telemetry from './lib/games/telemetry.js';
import * as sessions from './lib/sessions.js';
import * as pace from './lib/pace.js';
import * as who from './lib/who.js';
import * as friends from './lib/friends.js';
import { WebSocketServer } from 'ws';
import { ffmpegVersion } from './lib/probe.js';
import { buildArgs, canCopyVideo, hevcOf, kbpsFor, limitsFor, speedOf, ENCODERS, setHlsPickyOption, upstreamOf } from './lib/ffmpeg-args.js';
import QRCode from 'qrcode';
import { trustProxy, ipOf, networkOf } from './lib/clientip.js';
import * as update from './lib/update.js';
import * as notify from './lib/notify.js';
import * as cardart from './lib/cardart.js';
import * as gfnAdview from './lib/games/gfn-adview.js';
import * as mirror from './lib/mirror.js';
import * as multiview from './lib/multiview.js';
import * as watch from './lib/watch.js';
import * as players from './lib/players.js';
import * as warm from './lib/warm.js';
import * as scores from './lib/scores.js';
import * as devbrowse from './lib/devbrowse.js';
import * as invites from './lib/invites.js';
import * as personLimits from './lib/limits.js';
import * as brand from './lib/brand.js';
import * as watchstate from './lib/watchstate.js';
import * as requests from './lib/requests.js';

// The last 50 warnings and errors, for Settings → Diagnostics (the container log has them
// all). Links are cut to their host: they can carry tokens and IPTV passwords.
const problems = [];
const tidyLine = (a) => a.map(x => x instanceof Error ? (x.stack || x.message) : typeof x === 'string' ? x : JSON.stringify(x)).join(' ')
  .replace(/(https?:\/\/)[^\/\s@]*@/g, '$1').replace(/(https?:\/\/[^\/\s'"|]+)\/[^\s'"|]*/g, '$1/…').slice(0, 400);
// An address cut to where it is: what follows can hold a token, a key or a password.
const noPaths = (s) => String(s).replace(/(https?:\/\/)[^\/\s@]*@/g, '$1').replace(/(https?:\/\/[^\/\s'"|]+)\/[^\s'"|]*/g, '$1/…');
for (const level of ['error', 'warn']) {
  const real = console[level].bind(console);
  console[level] = (...a) => {
    real(...a.map(x => typeof x === 'string' ? noPaths(x) : x));
    try { const text = tidyLine(a); problems.push({ at: Date.now(), text }); if (problems.length > 50) problems.shift(); log.note({ svc: 'server', level, text }); } catch {}
  };
}

const VERSION = '1.5.2';
for (const w of config.warnings) console.error(`Settings: ${w}`);
if (notify.misconfigured()) console.error('Settings: NOTIFY_URL isn’t a web address; no notifications will be sent');
if (notify.unknownEvents().length) console.error(`Settings: NOTIFY_EVENTS has ${notify.unknownEvents().join(', ')}, which isn’t one of ${Object.keys(notify.KINDS).join(', ')}`);
const BUILD = (process.env.TESFLIX_BUILD || process.env.TESCAST_BUILD || 'dev').slice(0, 7); // git commit the image was built from

const here = path.dirname(fileURLToPath(import.meta.url));
config.load();
log.setBuild((process.env.TESFLIX_BUILD || process.env.TESCAST_BUILD || 'dev').slice(0, 7));
log.setOnProblem((rec) => tickets.note(rec));
if (!ENCODERS.includes(settings.encoder)) {
  console.error(`VIDEO_ENCODER must be one of ${ENCODERS.join(', ')}`);
  process.exit(1);
}

const app = express();
app.set('trust proxy', trustProxy); // only your own proxy's word is taken for who's calling (lib/clientip.js)
app.disable('x-powered-by');
const smallJson = express.json({ limit: '16kb' });
// How long each request took to begin answering, counted for every service (lib/log.js took): what was asked is the path
// with its ids taken out (/api/src/plex/children/1234 is "GET /src/:source/children/:id" of plex), so like is counted with like.
// A path with the short-lived code in it (a pairing, a phone's sign-in, a join) has that code taken out wherever it is written down.
const CODE_IN = /(\/api\/(?:pair|auth\/device|spotify\/signin|netflix\/signin|web\/[a-z0-9]+\/signin|appletv\/signin|remote\/join|watch\/join)\/)[^/?]+/;
const noCode = (p) => String(p || '').replace(CODE_IN, '$1…');
const partsOf = (req) => { const p = noCode(String(req.originalUrl || '').split('?')[0]).split('/').filter(Boolean); if (p[0] === 'api') p.shift(); return p; }; // (the whole path: inside a route it is cut short)
const opName = (req) => { const p = partsOf(req); const src = p[0] === 'src' || p[0] === 'stream' || p[0] === 'sources';
  return `${req.method} /${p.map((x, i) => (src && i === 1 ? ':source' : i > 0 && (/[0-9]/.test(x) || x.length > 22 || /%/.test(x)) ? ':id' : x)).join('/')}`.slice(0, 80); };
app.use('/api', (req, res, next) => {
  res.set('X-Build', BUILD === 'dev' ? 'dev' : ASSETS); // (what a page's /v/<build>/ address says, so it knows when its files are old)
  const t0 = Date.now(), head = res.writeHead;
  res.writeHead = function (...a) {
    res.writeHead = head;
    try { const p = partsOf(req), w = req.who; log.took({ svc: (p[0] === 'src' || p[0] === 'stream' || p[0] === 'sources') && p[1] ? p[1].slice(0, 24) : p[0] || '', op: opName(req), who: w ? (w.role === 'friend' ? `friend:${w.uid}` : 'owner') : '', car: String(req.get('x-tc-car') || req.query.car || '').slice(0, 12), ms: Date.now() - t0, status: a[0] }); } catch {}
    return head.apply(this, a);
  };
  next();
}); // (a page left open across an update sees it has an old copy of the app: public/core.js)
app.use((req, res, next) => req.path === '/api/pc/games' || req.path === '/api/car/front' || req.path === '/api/car/state' || req.path === '/api/admin/brand/logo' || req.path === '/api/admin/restore' || req.path === '/api/admin/restore/check' ? next() : smallJson(req, res, next)); // the games list, a rear screen's list of songs, and a screen's report (its music queue) have their own limits
// Changes to sources, libraries, access, friends, YouTube or games: screens and phones refresh.
const SETTINGS_POST = /^\/api\/(browse\/(enable|remove)|sources\/[^/]+(\/(libraries|refresh|remove|streams\/remove))?|plex\/link|access\/\w+|friends\/[^/]+(\/decline)?|yt\/(signout|enable|music)|twitch\/(enable|signout)|ytv\/signout|stremio\/(signout|server|friend-torrents|addons\/remove)|pins|xbox\/signout|gfn\/signout|games\/(ps\/register|ps\/[^/]+\/remove|link|pc\/[^/]+\/remove)|pc\/(games|remove))$/;
// Whose screens a change reaches. A person's own sign-ins, pins and sources are theirs alone, the owner's included.
// The owner's Plex is everybody's (the link, and which libraries show), as is Stremio's server and its friends' switch;
// switching a friend on or off is the owner's and that friend's. null: everyone.
function settingsScope(req) {
  const w = req.who;
  if (w && w.role === 'friend') return [w.uid];
  if (/^\/api\/(plex\/link|sources\/plex(\/|$)|stremio\/(server|friend-torrents)$)/.test(req.path)) return null;
  const f = /^\/api\/friends\/([^/]+)/.exec(req.path);
  if (f) { let id = f[1]; try { id = decodeURIComponent(id); } catch {} return id.startsWith('p:') ? null : ['owner', id]; }
  return ['owner'];
}
app.use((req, res, next) => {
  if (req.method === 'POST' && SETTINGS_POST.test(req.path)) res.on('finish', () => { if (res.statusCode < 400) remote.settingsChanged(String(req.get('x-tc-car') || '').slice(0, 64), settingsScope(req)); });
  next();
});
// A service's controls that took long, for the log (its recording, which lasts as long as it plays, logs its own start).
app.use((req, res, next) => {
  if (!/^\/api\/(web\/|netflix\/|prime\/|appletv\/)/.test(req.path)) return next();
  const t0 = Date.now();
  res.on('finish', () => { const ms = Date.now() - t0; if (ms > 2500 && !/^video\//.test(String(res.get('Content-Type') || ''))) console.warn(`slow: ${req.method} ${noCode(req.path)} took ${ms} ms (${res.statusCode})`); }); // (a sign-in's code taken out)
  next();
});

app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'no-referrer');
  res.set('X-Frame-Options', 'DENY');
  // Only our own scripts run, whatever a title from Plex, YouTube or a playlist contains.
  // Styles come from our own files too (public/util.js applies sizes and colors that come
  // from data); pictures may come from anywhere (Steam art), but can't run.
  const host = String(req.get('host') || '').replace(/[^\w.:\-\[\]]/g, '');
  res.set('Content-Security-Policy', `default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self' data:; `
    + `img-src 'self' data: blob: https:; media-src 'self' blob: data:; connect-src 'self' ws://${host} wss://${host}; worker-src 'self' blob:; `
    + `object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`);
  if (req.secure) res.set('Strict-Transport-Security', 'max-age=15552000');
  next();
});

// GeForce NOW's advertisements (public/gfn-ads.js): Google's ad player, in a frame of its own.
// Only this page lets Google's ad addresses in. It is on TesFlix's own address (the owner's
// choice, 2026-12-01: boxed off with `sandbox` Google soon gave it no advertisements), so
// Google's player is trusted here as it is on any site that shows advertisements.
const ADS_HOSTS = 'https://imasdk.googleapis.com https://*.2mdn.net https://*.doubleclick.net https://*.googlesyndication.com https://*.google.com https://*.gstatic.com https://*.googletagservices.com https://*.adtrafficquality.google';
const ADS_CSP = `default-src 'none'; script-src 'self' 'unsafe-inline' ${ADS_HOSTS}; style-src 'self' 'unsafe-inline'; img-src https: data: blob:; media-src https: blob: data:; connect-src https:; font-src https: data:; `
  + `frame-src ${ADS_HOSTS} http://imasdk.googleapis.com; worker-src blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'`;
app.get(['/gfn-ads', '/gfn-ads.js', '/gfn-ads.css'], (req, res) => {
  res.removeHeader('X-Frame-Options');
  res.set({ 'Content-Security-Policy': ADS_CSP, 'Cache-Control': 'no-cache', 'Cross-Origin-Resource-Policy': 'cross-origin', 'Access-Control-Allow-Origin': '*' });
  res.sendFile(path.join(here, 'public', req.path === '/gfn-ads' ? 'gfn-ads.html' : req.path.slice(1)));
});

// Pages point at /v/<build>/… for their scripts and styles, so a new build is a
// new address that no cache has seen (Cloudflare rewrites no-cache on .js/.css
// into a 4-hour browser cache). Module imports are relative, so they follow.
// The files' own contents are part of it too: files changed under the same build (copied in by hand) are a new address as well.
const publicPrint = () => { const h = crypto.createHash('sha1'); const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(js|css|html|svg)$/.test(e.name)) h.update(e.name).update(fs.readFileSync(p)); } }; try { walk(path.join(here, 'public')); } catch {} return h.digest('hex').slice(0, 8); };
const ASSETS = BUILD !== 'dev' ? `${BUILD}-${publicPrint()}` : Date.now().toString(36);
const PAGES = { '/': 'index.html', '/index.html': 'index.html', '/connect.html': 'connect.html', '/remote.html': 'remote.html', '/signin.html': 'signin.html', '/invite': 'invite.html', '/invite.html': 'invite.html', '/pc': 'pc.html', '/psn.html': 'psn.html', '/spotify.html': 'spotify.html', '/tv': 'connect.html', '/stremio': 'connect.html', '/netflix.html': 'netflix.html', '/web.html': 'web.html', '/admin': 'admin.html', '/admin.html': 'admin.html', '/watch': 'watch.html', '/watch.html': 'watch.html' };
// The admin page is the owner's: anyone else asking for it by its address gets nothing (signed out: the front page, to sign in).
app.use((req, res, next) => {
  if (req.path !== '/admin' && !req.path.endsWith('/admin.html')) return next();
  const s = auth.sessionOf(req);
  if (!s) return res.redirect('/');
  if (!isAdmin(s)) return res.status(403).type('text/plain').send('No access.');
  next();
});
// TesFlix for PC's page and its download are for whoever may add a PC: any sign-in but a friend's. Signed out: the front page, and
// back here after signing in (public/app.js). A friend: the front page. (The app itself isn't signed in: it uses /api/pc/….)
app.use((req, res, next) => {
  if (!/^\/pc(\/|$)|\/pc\.html$/i.test(req.path)) return next();
  const s = auth.sessionOf(req);
  if (!s) return res.redirect('/?to=pc');
  if (s.role === 'friend') return res.redirect('/');
  next();
});
const pageCache = new Map();
app.get('/remote.webmanifest', (req, res) => res.type('application/manifest+json').sendFile(path.join(here, 'public', 'remote.webmanifest')));
app.get(Object.keys(PAGES), (req, res, next) => {
  const file = PAGES[req.path];
  if (file === 'watch.html' && !watch.on()) return res.status(404).type('text/plain').send('Not found'); // (watch along is off on this server: lib/watch.js)
  // The vehicle's own pages as a follower's Browse (public/choose.js, public/guest.js) are framed by
  // TesFlix's own pages, over the picture: only then, and only by this same address (every other page, the phone remote's too, may be framed by nothing).
  if (file === 'index.html' && req.query.choose) { res.set('X-Frame-Options', 'SAMEORIGIN'); res.set('Content-Security-Policy', String(res.get('Content-Security-Policy')).replace("frame-ancestors 'none'", "frame-ancestors 'self'")); }
  let html = pageCache.get(file);
  if (!html) {
    try { html = fs.readFileSync(path.join(here, 'public', file), 'utf8'); } catch { return next(); }
    html = html.replace(/(href|src)="((?:fonts\/)?[\w-]+\.(?:js|css|woff2))"/g, `$1="/v/${ASSETS}/$2"`); // (the font too, so its preload is the file the stylesheet asks for)
    if (BUILD !== 'dev') pageCache.set(file, html);
  }
  res.set('Cache-Control', 'no-store');
  res.type('html').send(html);
});
// Browser (lib/devbrowse.js): its addresses answer 404 where it isn't offered, its files included.
app.use(devbrowse.gate, devbrowse.router());
app.use('/v/:build', (req, res, next) => {
  if (req.params.build !== ASSETS) res.set('Cache-Control', 'no-store'); // an old page asking for old files: give it the current ones
  next();
}, express.static(path.join(here, 'public'), {
  index: false,
  // Real builds never change under the same /v/<build>/ path; development builds do.
  setHeaders: (res) => { if (!res.get('Cache-Control')) res.set('Cache-Control', BUILD === 'dev' ? 'no-cache' : 'public, max-age=31536000, immutable'); },
}));
app.use(express.static(path.join(here, 'public'), {
  setHeaders: (res, file) => {
    res.set('Cache-Control', /\.(html|js|css)$/.test(file) ? 'no-cache' : 'public, max-age=86400');
  },
}));

// Healthy means it can do its job: ffmpeg is there and /config can be written.
const ffmpegFound = (() => { try { return spawnSync(settings.ffmpeg, ['-version'], { stdio: 'ignore', timeout: 10000 }).status === 0; } catch { return false; } })();
if (!ffmpegFound) console.error(`ffmpeg wasn’t found (${settings.ffmpeg}): nothing will play`);
const configWritable = () => { try { fs.accessSync(settings.configDir, fs.constants.W_OK); return true; } catch { return false; } };
app.get('/healthz', (req, res) => {
  const writable = configWritable(), ok = ffmpegFound && writable;
  res.status(ok ? 200 : 503).json({ ok, version: VERSION, build: BUILD, ffmpeg: ffmpegFound, configWritable: writable });
});

// ---- Session ---------------------------------------------------------------

app.post('/api/login', (req, res) => { auth.login(req, res); if (res.statusCode === 200) carSignedIn('Access code', false); });
app.post('/api/logout', (req, res) => {
  const s = auth.sessionOf(req);
  freeCars(s);
  auth.logout(req, res);
  if (s && s.role === 'friend') { try { friends.pruneTokens(); } catch {} }
});
// The car's session is answered further down, once we know who it is (owner or friend).
app.get('/api/session', (req, res, next) => {
  if (auth.isAuthed(req) || req.query.choose !== undefined) return next(); // (browsing to choose: the /api gate below says whether it may)
  res.json({ authed: false, accessCode: auth.accessCodeEnabled(), claimable: identity.claimable() });
});

// The sign-in screen's poster wall: Plex's public Trending/Popular titles, never the
// owner's library (anyone can open this page). Kept 12 hours; 10 minutes after a failure.
const signinArt = { at: 0, ttl: 0, list: [], images: new Map() };
async function signinPosters() {
  if (Date.now() - signinArt.at < signinArt.ttl) return signinArt.list;
  signinArt.at = Date.now(); signinArt.ttl = 12 * 3600e3;
  try {
    const list = plex.linked() ? await plex.discoverPosters() : [];
    if (list.join() !== signinArt.list.join()) signinArt.images.clear();
    signinArt.list = list;
  } catch (err) { console.warn(`Sign-in posters: ${err.message}`); signinArt.ttl = 10 * 60e3; }
  return signinArt.list;
}
app.get('/api/signin-art', async (req, res) => {
  const list = await signinPosters().catch(() => []);
  res.set('Cache-Control', 'no-store').json({ posters: list.map((_, i) => `/api/signin-art/${i}`) });
});
app.get('/api/signin-art/:i', async (req, res) => {
  const thumb = signinArt.list[Number(req.params.i)];
  if (!thumb) return res.status(404).end();
  try {
    let img = signinArt.images.get(thumb);
    if (!img) { img = await plex.discoverImage(thumb); if (signinArt.images.size < 60) signinArt.images.set(thumb, img); }
    res.set('Content-Type', img.type).set('Cache-Control', 'public, max-age=43200').send(img.body);
  } catch { res.status(404).end(); }
});

// A route that failed. What the person is told carries a reference when the failure is the server's or a service's
// (500 and up): the same reference is on the record kept of it (lib/log.js), so "it said ref K7Q-3FM" can be looked up.
// A refusal that is the person's to put right (not signed in, not found, a wrong code) has none and isn't recorded.
// The path is kept without a sign-in code in it.
const opOf = (req) => `${req.method} ${noCode(String(req.baseUrl || '') + String(req.path || ''))}`;
function answerError(req, res, err, said) {
  const status = err && err.status >= 400 && err.status < 600 ? err.status : 500;
  let ref;
  if (status >= 500) {
    ref = log.ref();
    log.problem({ ref, op: opOf(req), svc: (/^\/api\/(?:src\/)?([\w-]+)/.exec(String(req.baseUrl || '') + String(req.path || '')) || [])[1], car: String(req.get('x-tc-car') || '').slice(0, 12), error: err && err.message, code: err && err.code, status, build: BUILD, detail: err && typeof err.raw === 'string' ? err.raw : undefined }); // (detail: what the other side said, when the message is ours, as yt-dlp's line: kept with the problem's ticket)
  }
  if (res.headersSent) return res.destroy();
  res.status(status).json({ error: said || (err && err.message) || 'Something went wrong on the server.', code: err && err.code, ref, wait: err && err.wait, inUse: err && err.inUse }); // (wait: seconds before asking again is worth it; inUse: what plays on which other screen, lib/players.js)
}
const wrap = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch(err => {
  answerError(req, res, err);
  if (!err.status || err.status >= 500) console.error(`${req.method} ${req.path}:`, err.message);
});

// ---- Signing a car in from a phone ---------------------------------------------

app.post('/api/auth/device', wrap(async (req, res) => {
  const rear = req.query.rear === '1';
  const d = identity.createDevice(ipOf(req), { rear });
  if (rear) remote.askRearSignin(ipOf(req), { code: d.code, pretty: d.pretty }); // (the front screen may sign it in: /api/car/rear-signin)
  const url = `${origin(req)}/signin.html#c=${d.code}`;
  const qr = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } });
  res.json({ ...d, url, host: hostOf(req), qr });
}));
// The car polls with its secret; once approved it gets its session cookie.
app.get('/api/auth/device/:code', (req, res) => {
  const d = pairing.tooManyMisses(ipOf(req)) ? null : identity.device(req.params.code);
  if (!d) { pairing.miss(ipOf(req)); return res.json({ state: 'expired' }); } // (asking after a code that isn't there counts, as a wrong code does anywhere)
  if (d.state === 'approved') {
    const signed = identity.consume(req.params.code, req.query.s);
    if (!signed) return res.json({ state: 'waiting' });
    auth.startSession(req, res, signed.label, { ...(signed.role === 'friend' ? { role: 'friend', uid: signed.uid } : signed.provider ? { ident: { provider: signed.provider, id: String(signed.id), email: signed.email || '', username: signed.username || '' } } : signed.ident ? { ident: signed.ident } : {}), ...(signed.profile !== undefined ? { profile: signed.profile, profileChosen: signed.profileChosen } : {}) });
    carSignedIn(signed.label, signed.role === 'friend');
    return res.json({ state: 'approved', user: signed.label });
  }
  res.json({ state: d.state, message: d.message || '' });
});
const deviceOf = (req) => {
  if (pairing.tooManyMisses(ipOf(req))) throw Object.assign(new Error('Too many wrong codes. Wait a few minutes.'), { status: 429 });
  const d = identity.device(req.params.code);
  if (!d) { pairing.miss(ipOf(req)); throw Object.assign(new Error('That code expired. Scan the code on the vehicle again.'), { status: 404 }); }
  return d;
};
app.get('/api/auth/device/:code/info', wrap(async (req, res) => {
  const d = deviceOf(req);
  res.json({ state: d.state, claimable: identity.claimable() });
}));
app.post('/api/auth/device/:code/plex/start', wrap(async (req, res) => {
  const d = deviceOf(req);
  const link = await plex.startPhoneLink(`${origin(req)}/signin.html#c=${pairing.clean(req.params.code)}&p=plex`);
  d.data.plexPin = link.id;
  res.json({ authUrl: link.authUrl });
}));
app.post('/api/auth/device/:code/plex/check', wrap(async (req, res) => {
  const d = deviceOf(req);
  if (!d.data.plexPin) return res.status(400).json({ error: 'That sign-in didn’t finish. Start again on the car.' });
  const p = await plex.pinUser(d.data.plexPin);
  if (!p) return res.json({ done: false });
  const r = await identity.approve(req.params.code, identity.plexIdentity(p.user), ipOf(req), { token: p.token, user: p.user });
  // Signing in with Plex also connects that Plex library, if none is connected yet (not a friend's).
  let linked = false;
  if (!r.friend && !plex.linked()) { plex.linkWith(p.token, p.user); linked = true; }
  res.json({ done: true, ...r, linked });
}));

// ---- Phone pairing (the code from the car is the permission) ----------------

const HOST_OK = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?(:[0-9]{1,5})?$/i; // (a host name as a request gives it, with or without a port)
const origin = (req) => settings.publicUrl || `${req.protocol}://${req.get('host')}`;
const hostOf = (req) => settings.publicUrl ? new URL(settings.publicUrl).host : req.get('host');
const str = (v, max = 2000) => String(v ?? '').trim().slice(0, max);

// This server's own name, colour and logo (lib/brand.js): what the pages people meet before they are in show.
app.get('/api/brand', (req, res) => { res.set('Cache-Control', 'no-cache').json(brand.shown()); });
app.get('/brand/logo', (req, res) => {
  const f = brand.logoFile();
  if (!f) return res.status(404).type('text/plain').send('Not found');
  res.set({ 'Content-Type': f.type, 'Cache-Control': req.query.v ? 'public, max-age=31536000, immutable' : 'no-cache', 'X-Content-Type-Options': 'nosniff' });
  fs.createReadStream(f.path).on('error', () => res.status(404).end()).pipe(res);
});
// An invite's own page (invite.html): whoever holds its link accepts it with their Plex account (lib/invites.js).
invites.mountInvite(app, { wrap, origin, ipOf, changed: () => remote.settingsChanged() });

function pairOf(req) {
  if (pairing.tooManyMisses(ipOf(req))) throw Object.assign(new Error('Too many wrong codes. Wait a few minutes.'), { status: 429 });
  const p = pairing.get(req.params.code);
  if (!p) { pairing.miss(ipOf(req)); throw Object.assign(new Error('That code didn’t work. Scan the code on the vehicle again.'), { status: 404, code: 'BAD_CODE' }); }
  if (p.state === 'done') throw Object.assign(new Error('That code was already used. Add the source again on the vehicle for a new one.'), { status: 410, code: 'USED_CODE' });
  // A code made for signing in to Spotify (a friend can make one) adds nothing else.
  if (p.data && p.data.only) { pairing.miss(ipOf(req)); throw Object.assign(new Error('That code didn’t work. Scan the code on the vehicle again.'), { status: 404, code: 'BAD_CODE' }); }
  return p;
}

async function finish(req, res, fields, { add = sources.add, where, message = 'Loading the library…' } = {}) {
  const p = pairing.get(req.params.code);
  pairing.set(req.params.code, { state: 'working', message });
  try {
    const src = await add(fields);
    pairing.set(req.params.code, { state: 'done', message: '', sourceId: src.id, sourceName: src.name, where });
    remote.settingsChanged();
    res.json({ ok: true, name: src.name, where });
  } catch (err) {
    if (p) pairing.set(req.params.code, { state: 'waiting', message: '' });
    throw err;
  }
}

// The code is the owner's own "Add a source", or one made by a person for themselves (a friend can make one), from
// Live TV ('tv') or for a Stremio add-on ('stremio'). Such a code adds that one thing as that person and nothing else.
const ownPairOf = (req, ...only) => {
  const p = pairing.tooManyMisses(ipOf(req)) ? null : pairing.get(req.params.code);
  if (!p || !p.data || !only.includes(p.data.only)) { pairOf(req); return who.OWNER; }
  if (p.state === 'done') throw Object.assign(new Error('That code was already used. Add the source again on the vehicle for a new one.'), { status: 410, code: 'USED_CODE' });
  // (A friend switched off since making the code adds nothing with it.)
  if (p.data.who.role === 'friend' && !(friends.get(p.data.who.uid) || {}).on) throw Object.assign(new Error('That code didn’t work. Scan the code on the vehicle again.'), { status: 404, code: 'BAD_CODE' });
  return p.data.who;
};
const tvPairOf = (req) => ownPairOf(req, 'tv');
// A friend's provider is fetched from inside the owner's home, so its addresses must be on the internet.
const publicOnly = (as, ...urls) => {
  if (as.role !== 'friend') return;
  for (const u of urls) if (u && !webUrl(u, { login: true })) throw Object.assign(new Error('That address is on a home network. It has to be one on the internet.'), { status: 400 });
};

app.get('/api/pair/:code', wrap(async (req, res) => { ownPairOf(req, 'tv', 'stremio'); res.json({ ok: true }); }));

// PlayStation: the phone signs in to Sony and pastes the page it ends on.
// The code is the owner's own (adding a console at home), or one made for a person's own PlayStation sign-in
// (/api/ps/pair: a friend can make one), which signs that person in and adds nothing else.
// (A friend switched off since making a code signs in to nothing with it.)
const friendGone = (w) => !!w && w.role === 'friend' && !(friends.get(w.uid) || {}).on;
const psnPairOf = (req) => {
  const p = pairing.tooManyMisses(ipOf(req)) ? null : pairing.get(req.params.code);
  if (!p || !p.data || p.data.only !== 'psn') return { p: pairOf(req), as: who.OWNER };
  if (p.state === 'done') throw Object.assign(new Error('That code was already used. Start the sign-in again on the vehicle for a new one.'), { status: 410, code: 'USED_CODE' });
  if (friendGone(p.data.who)) throw Object.assign(new Error('That code didn’t work. Scan the code on the vehicle again.'), { status: 404, code: 'BAD_CODE' });
  return { p, as: p.data.who };
};
app.get('/api/pair/:code/psn', wrap(async (req, res) => { const { as } = psnPairOf(req); res.json({ login: who.run(as, () => ps.loginUrl()) }); }));
app.post('/api/pair/:code/psn', wrap(async (req, res) => {
  const { as } = psnPairOf(req);
  await who.run(as, () => ps.signIn((req.body || {}).url));
  pairing.set(req.params.code, { state: 'done', message: '', sourceName: 'PlayStation' });
  remote.settingsChanged();
  res.json({ ok: true });
}));

app.post('/api/pair/:code/xtream', wrap(async (req, res) => {
  const as = tvPairOf(req);
  const b = req.body || {};
  const server = iptv.normalizeServer(b.server);
  const username = str(b.username, 200), password = str(b.password, 200);
  if (!username || !password) return res.status(400).json({ error: 'Enter the username and password from your provider' });
  publicOnly(as, server, str(b.guide));
  await who.run(as, async () => {
    const v = await iptv.xtreamVerify(server, username, password, as.role !== 'friend');
    await finish(req, res, { kind: 'xtream', name: str(b.name, 40) || v.name, server, username, password, guide: str(b.guide) || null });
  });
}));

// A playlist link and a stream link each have their own box on the phone, and either box takes either:
// what the link gives decides (a playlist of channels, or one stream, which joins "My streams").
const addPlaylist = (req, res, b, url) => finish(req, res, { kind: 'm3u', name: str(b.name, 40) || new URL(url).hostname, url, guide: str(b.guide) || null });
const addStreamLink = (req, res, b, url) => finish(req, res, { url, name: str(b.name, 60) }, { add: sources.addStream, where: 'tv' });
const linkOf = (req, what) => {
  const url = str((req.body || {}).url);
  let u = null;
  try { u = new URL(url); } catch {}
  if (!u || !/^https?:$/.test(u.protocol)) throw Object.assign(new Error(`Paste the ${what} link (it starts with http)`), { status: 400 });
  return u.href;
};

app.post('/api/pair/:code/m3u', wrap(async (req, res) => {
  const as = tvPairOf(req);
  const b = req.body || {};
  const url = linkOf(req, 'playlist');
  publicOnly(as, url, str(b.guide));
  await who.run(as, () => addPlaylist(req, res, b, url).catch(err => {
    if (err.code === 'IS_STREAM') return addStreamLink(req, res, { name: '' }, url); // (a playlist's name isn't a channel's)
    throw Object.assign(err, { message: err.status === 400 ? err.message : `Couldn’t load that playlist: ${err.message}`, status: err.status === 400 ? 400 : 502 });
  }));
}));

// A Stremio add-on, by its manifest link (lib/stremio.js addAddon: a friend's must be on the internet).
app.post('/api/pair/:code/stremio', wrap(async (req, res) => {
  const as = ownPairOf(req, 'stremio');
  await who.run(as, () => finish(req, res, str((req.body || {}).url, 8000), { where: 'stremio', message: 'Asking the add-on…',
    add: async (link) => { const a = await stremio.addAddon(link); sources.homeChanged('stremio'); return a; } }));
}));

app.post('/api/pair/:code/stream', wrap(async (req, res) => {
  const as = tvPairOf(req);
  const b = req.body || {};
  const url = linkOf(req, 'stream');
  publicOnly(as, url);
  await who.run(as, async () => {
    const kind = iptv.linkKind(await iptv.peek(url, as.role !== 'friend'));
    if (kind === 'list') return addPlaylist(req, res, { guide: b.guide }, url);
    if (!kind) return res.status(400).json({ error: 'That link isn’t a stream. A stream’s link usually ends in .m3u8.' });
    await addStreamLink(req, res, b, url);
  });
}));

app.post('/api/pair/:code/jellyfin/start', wrap(async (req, res) => {
  const p = pairOf(req);
  const base = jf.normalizeBase((req.body || {}).server);
  const info = await jf.serverInfo(base);
  const qc = await jf.quickConnectStart(base);
  p.data.jellyfin = { base, name: info.ServerName || 'Jellyfin', secret: qc.secret };
  res.json({ quickConnect: qc.quickConnect, code: qc.code, server: info.ServerName });
}));

app.post('/api/pair/:code/jellyfin/check', wrap(async (req, res) => {
  const p = pairOf(req);
  const j = p.data.jellyfin;
  if (!j || !j.secret) return res.status(400).json({ error: 'That sign-in didn’t finish. Start again on the car.' });
  const signed = await jf.quickConnectCheck(j.base, j.secret);
  if (!signed) return res.json({ done: false });
  await finish(req, res, { kind: 'jellyfin', name: j.name, base: j.base, ...signed });
}));

app.post('/api/pair/:code/jellyfin/password', wrap(async (req, res) => {
  const p = pairOf(req);
  const b = req.body || {};
  const base = b.server ? jf.normalizeBase(b.server) : p.data.jellyfin && p.data.jellyfin.base;
  if (!base) return res.status(400).json({ error: 'Enter the server address' });
  const info = await jf.serverInfo(base);
  const signed = await jf.passwordSignIn(base, str(b.username, 200), String(b.password || '').slice(0, 500));
  await finish(req, res, { kind: 'jellyfin', name: info.ServerName || 'Jellyfin', base, ...signed });
}));

app.post('/api/pair/:code/plex/start', wrap(async (req, res) => {
  const p = pairOf(req);
  const link = await plex.startPhoneLink(`${origin(req)}/connect.html#c=${pairing.clean(req.params.code)}&plex=1`);
  p.data.plexPin = link.id;
  res.json({ authUrl: link.authUrl });
}));

app.post('/api/pair/:code/plex/check', wrap(async (req, res) => {
  const p = pairOf(req);
  if (!p.data.plexPin) return res.status(400).json({ error: 'That sign-in didn’t finish. Start again on the car.' });
  const r = await plex.checkLink(p.data.plexPin);
  if (!r.linked) return res.json({ done: false });
  pairing.set(req.params.code, { state: 'done', sourceId: 'plex', sourceName: 'Plex' });
  res.json({ done: true, ok: true, name: 'Plex' });
}));

// ---- Gaming PCs (TesFlix for PC calls these; it isn't signed in) -------------------

// The Windows app, with this server's address appended so it knows where to register.
const PC_EXE = path.join(here, 'pc-bin', 'TesFlixSetup.exe');
app.get(['/pc/TesFlixSetup.exe', '/pc/TesCastSetup.exe'], (req, res) => {
  let exe;
  try { exe = fs.readFileSync(PC_EXE); } catch { return res.status(404).type('text').send('TesFlix for PC isn’t in this build.'); }
  const origin = settings.publicUrl || `${req.protocol}://${req.get('host')}`;
  const tail = Buffer.from(`#TESFLIX#${JSON.stringify({ server: origin })}#END#`);
  res.set('Cache-Control', 'no-store');
  res.attachment('TesFlixSetup.exe');
  res.type('application/vnd.microsoft.portable-executable').send(Buffer.concat([exe, tail]));
});
app.post('/api/pc/register', wrap(async (req, res) => res.json(pcs.register(req.body || {}, ipOf(req)))));
app.get('/api/pc/state', wrap(async (req, res) => res.json(pcs.stateOf(pcs.pcOf(req)))));
app.post('/api/pc/code', wrap(async (req, res) => res.json(pcs.renewCode(pcs.pcOf(req)))));
app.post('/api/pc/games', express.json({ limit: '512kb' }), wrap(async (req, res) => { pcs.setGames(pcs.pcOf(req), req.body || {}); res.json({ ok: true }); }));
app.post('/api/pc/remove', wrap(async (req, res) => { pcs.remove(pcs.pcOf(req).id); res.json({ ok: true }); }));

// ffmpeg reads YouTube files through this (loopback only, see lib/rangeproxy.js).
app.get('/_relay/:token', relay.handle);
// ffmpeg reads a friend's Live TV through this, which checks every address on the way (lib/guardrelay.js).
app.get('/_guard/:token', guard.handle);

// Signing in to Spotify from a phone: the phone isn't signed in to TesFlix, so this is public
// and authorised only by the code from the car's screen, which says whose Spotify it is. The
// phone polls it while it signs in on Spotify's own pages (lib/spotify.js signInStep).
app.get('/api/spotify/signin/:code', wrap(async (req, res) => {
  const ip = ipOf(req), code = String(req.params.code || '');
  const p = pairing.tooManyMisses(ip) ? null : pairing.get(code);
  if (!p || !p.data || p.data.only !== 'spotify' || (p.data.uid !== 'owner' && friendGone({ role: 'friend', uid: p.data.uid }))) { if (!p) pairing.miss(ip); return res.status(403).json({ state: 'error', error: 'That code expired. Scan the code on the vehicle again.' }); }
  if (p.state === 'done') return res.json({ state: 'done', name: p.sourceName || '' });
  // Each poll keeps the code's ten minutes topped up: a sign-in with a password app takes a while.
  pairing.set(code, { state: 'working', message: 'Signing in to Spotify…', created: Date.now() });
  let r;
  try { r = await spotify.signInStep(p.data.uid); }
  catch (err) { return res.json({ state: 'error', error: err.status ? err.message : 'Spotify didn’t start on the server.' }); }
  if (r.state === 'done') { pairing.set(code, { state: 'done', message: '', sourceName: 'Spotify' }); remote.settingsChanged('', p.data.uid); }
  res.json(r);
}));
// The same for Netflix: the phone asks whether the sign-in it is watching (lib/netflix.js view()) is done.
const netflixCode = (code, ip) => { const p = pairing.tooManyMisses(ip) ? null : pairing.get(code); if (!p) pairing.miss(ip); return p && p.data && p.data.only === 'netflix' && p.state !== 'done' && !friendGone(p.data.who) ? p : null; };
app.get('/api/netflix/signin/:code', wrap(async (req, res) => {
  const code = String(req.params.code || ''), was = pairing.get(code);
  if (was && was.data && was.data.only === 'netflix' && was.state === 'done') return res.json({ state: 'done' });
  const p = netflixCode(code, ipOf(req));
  if (!p) return res.status(403).json({ state: 'error', error: 'That code expired. Scan the code on the vehicle again.' });
  pairing.set(code, { state: 'working', message: 'Signing in to Netflix…', created: Date.now() }); // (each look keeps the code's ten minutes topped up)
  const asked = phoneSigns(p, 'netflix', req.query.over); // (Netflix's page comes up for it: not over another of the person's screens without asking)
  if (asked) return res.set('Cache-Control', 'no-store').json(asked);
  const st = await who.run(p.data.who, () => netflix.signIn());
  if (st.signedIn) { pairing.set(code, { state: 'done', message: '' }); players.done(p.data.who, p.data.car, 'netflix'); return res.json({ state: 'done' }); }
  res.set('Cache-Control', 'no-store').json({ state: 'form', form: st.form });
}));
// What the person typed on the phone's form, entered into Netflix's page for them. Never logged, never kept.
app.post('/api/netflix/signin/:code', wrap(async (req, res) => {
  const code = String(req.params.code || ''), p = netflixCode(code, ipOf(req));
  if (!p) return res.status(403).json({ state: 'error', error: 'That code expired. Scan the code on the vehicle again.' });
  pairing.set(code, { state: 'working', message: 'Signing in to Netflix…', created: Date.now() });
  const b = req.body || {}, fields = {};
  const asked = phoneSigns(p, 'netflix', b.over);
  if (asked) return res.set('Cache-Control', 'no-store').json(asked);
  for (const [k, v] of Object.entries(b.fields && typeof b.fields === 'object' ? b.fields : {}).slice(0, 7)) if (/^\d{1,2}$/.test(k) && typeof v === 'string' && v.length <= 200) fields[k] = v;
  const st = await who.run(p.data.who, () => netflix.signInDo({ fields, press: Number(b.press) | 0 }));
  if (st.signedIn) { pairing.set(code, { state: 'done', message: '' }); players.done(p.data.who, p.data.car, 'netflix'); return res.json({ state: 'done' }); }
  res.set('Cache-Control', 'no-store').json({ state: 'form', form: st.form });
}));
// The same for the other services played in a Chrome here (lib/webservices.js): the code is for one service of one person.
const webCode = (svc, code, ip) => { const p = pairing.tooManyMisses(ip) ? null : pairing.get(code); if (!p) pairing.miss(ip); return p && p.data && p.data.only === `web:${svc}` && p.state !== 'done' && !friendGone(p.data.who) ? p : null; };
const EXPIRED = { state: 'error', error: 'That code expired. Scan the code on the vehicle again.' };
app.get('/api/web/:svc/signin/:code', wrap(async (req, res) => {
  const s = WEB.get(String(req.params.svc)), code = String(req.params.code || ''), was = pairing.get(code);
  if (s && was && was.data && was.data.only === `web:${s.id}` && was.state === 'done') return res.json({ state: 'done' });
  const p = s && webCode(s.id, code, ipOf(req));
  if (!p) return res.status(403).json(EXPIRED);
  pairing.set(code, { state: 'working', message: `Signing in to ${s.name}…`, created: Date.now() });
  const asked = phoneSigns(p, s.id, req.query.over); // (its page comes up for it: not over another of the person's screens without asking)
  if (asked) return res.set('Cache-Control', 'no-store').json(asked);
  const st = await who.run(p.data.who, () => s.signIn());
  if (st.signedIn) { pairing.set(code, { state: 'done', message: '' }); players.done(p.data.who, p.data.car, s.id); return res.json({ state: 'done' }); }
  res.set('Cache-Control', 'no-store').json({ state: 'form', form: st.form });
}));
// What the person typed on the phone, entered into the service's page for them. Never logged, never kept.
app.post('/api/web/:svc/signin/:code', wrap(async (req, res) => {
  const s = WEB.get(String(req.params.svc)), code = String(req.params.code || ''), p = s && webCode(s.id, code, ipOf(req));
  if (!p) return res.status(403).json(EXPIRED);
  pairing.set(code, { state: 'working', message: `Signing in to ${s.name}…`, created: Date.now() });
  const b = req.body || {}, fields = {};
  const asked = phoneSigns(p, s.id, b.over);
  if (asked) return res.set('Cache-Control', 'no-store').json(asked);
  for (const [k, v] of Object.entries(b.fields && typeof b.fields === 'object' ? b.fields : {}).slice(0, 7)) if (/^\d{1,2}$/.test(k) && typeof v === 'string' && v.length <= 200) fields[k] = v;
  const st = await who.run(p.data.who, () => s.signInDo({ fields, press: Number(b.press) | 0 }));
  if (st.signedIn) { pairing.set(code, { state: 'done', message: '' }); players.done(p.data.who, p.data.car, s.id); return res.json({ state: 'done' }); }
  res.set('Cache-Control', 'no-store').json({ state: 'form', form: st.form });
}));
// The same for Apple TV (lib/appletv.js): Apple's sign-in dialog, read across its frames, on the same form.
const atvCode = (code, ip) => { const p = pairing.tooManyMisses(ip) ? null : pairing.get(code); if (!p) pairing.miss(ip); return p && p.data && p.data.only === 'appletv' && p.state !== 'done' && !friendGone(p.data.who) ? p : null; };
app.get('/api/appletv/signin/:code', wrap(async (req, res) => {
  const code = String(req.params.code || ''), was = pairing.get(code);
  if (was && was.data && was.data.only === 'appletv' && was.state === 'done') return res.json({ state: 'done' });
  const p = appletv.on() && atvCode(code, ipOf(req));
  if (!p) return res.status(403).json(EXPIRED);
  pairing.set(code, { state: 'working', message: 'Signing in to Apple TV…', created: Date.now() });
  const asked = phoneSigns(p, 'appletv', req.query.over); // (Apple's dialog comes up for it: not over another of the person's screens without asking)
  if (asked) return res.set('Cache-Control', 'no-store').json(asked);
  const st = await who.run(p.data.who, () => appletv.signIn());
  if (st.signedIn) { pairing.set(code, { state: 'done', message: '' }); players.done(p.data.who, p.data.car, 'appletv'); return res.json({ state: 'done' }); }
  res.set('Cache-Control', 'no-store').json({ state: 'form', form: st.form });
}));
// What the person typed, entered into Apple's boxes for them. Never logged, never kept.
app.post('/api/appletv/signin/:code', wrap(async (req, res) => {
  const code = String(req.params.code || ''), p = appletv.on() && atvCode(code, ipOf(req));
  if (!p) return res.status(403).json(EXPIRED);
  pairing.set(code, { state: 'working', message: 'Signing in to Apple TV…', created: Date.now() });
  const b = req.body || {}, fields = {};
  const asked = phoneSigns(p, 'appletv', b.over);
  if (asked) return res.set('Cache-Control', 'no-store').json(asked);
  for (const [k, v] of Object.entries(b.fields && typeof b.fields === 'object' ? b.fields : {}).slice(0, 7)) if (/^\d{1,2}$/.test(k) && typeof v === 'string' && v.length <= 200) fields[k] = v;
  const st = await who.run(p.data.who, () => appletv.signInDo({ fields, press: Number(b.press) | 0 }));
  if (st.signedIn) { pairing.set(code, { state: 'done', message: '' }); players.done(p.data.who, p.data.car, 'appletv'); return res.json({ state: 'done' }); }
  res.set('Cache-Control', 'no-store').json({ state: 'form', form: st.form });
}));

// ---- Everything below needs the car's session ------------------------------

// Phones paired as remotes get their own cookie, good for a short list of calls.
app.post('/api/remote/join/:code', (req, res) => remote.join(req, res, req.params.code));
app.post('/api/remote/leave', remote.leave);

// Watch along (lib/watch.js): a tablet or phone joins with the code from the vehicle's phone sheet, from any connection
// (no network check: phones pair over mobile data). With WATCHALONG=0 every route of it answers 404.
app.use(['/api/watch', '/api/car/watch-code', '/api/car/watchers'], (req, res, next) => (watch.on() ? next() : res.status(404).json({ error: 'That isn’t here any more.' })));
// The code's person, still let in (a friend switched off since gives nothing).
const watchCode = (req) => { const c = watch.codeOf(req, req.params.code); if (friendGone(c.who)) throw Object.assign(new Error('That code didn’t work. Scan the code on the vehicle again.'), { status: 404, code: 'BAD_CODE' }); return c; };
// This browser signed in too, as the same person: its screens, so the main screen's lists show the two as one device.
// (Read from its own sign-in, never from what the page says; used for showing only, it grants nothing.)
const joinScreens = (req, c) => { const s = auth.sessionOf(req), sw = s ? sessionWho(s) : null; return sw && sw.role === c.who.role && String(sw.uid) === c.who.uid ? [...new Set([s.car, ...(s.cars || [])].filter(Boolean))] : []; };
// Before joining: what the vehicle is playing, for the join card (the code is checked, not used).
app.get('/api/watch/join/:code', wrap(async (req, res) => {
  const c = watchCode(req), v = watch.viewOf({ car: c.car, who: c.who }), t = watch.targetOf({ car: c.car, who: c.who });
  // (and what it joins at, from which screen, and the name it will have there: the join card says so before it starts)
  res.set('Cache-Control', 'no-store').json({ title: v.title || '', art: !!v.art, key: v.key || '', level: t && t.lead !== c.car ? 'watch' : c.level || 'watch', name: remote.nameOf(t ? t.lead : c.car),
    as: watch.nameAt(req, c, { touch: req.query.touch === '1', screens: joinScreens(req, c) }) });
}));
app.get('/api/watch/join/:code/art', wrap(async (req, res) => { const c = watchCode(req); await who.run(who.make(c.who.role, c.who.uid, c.who.profile), () => watchArt({ car: c.car, who: c.who }, req, res)); }));
app.post('/api/watch/join/:code', wrap(async (req, res) => {
  const c = watchCode(req);
  const d = watch.join(req, res, req.params.code, { touch: !!(req.body || {}).touch, screens: joinScreens(req, c) });
  res.json({ ok: true, name: d.name });
}));
// The front's picture of what plays (its artwork, as its own screen shows it), for a device: never another picture.
async function watchArt(d, req, res) {
  const t = watch.targetOf(d), s = (t && t.state) || {};
  // (Never a multi-view's: its tile heard's picture would say which service that is. lib/watch.js viewOf says it has none.)
  const m = /^\/api\/src\/([\w-]{1,40})\/img\?(.{1,2000})$/.exec(String((s.view === 'player' && s.sk !== 'multi' ? s.thumb : s.view === 'music' ? s.cover : '') || ''));
  if (!m) return res.status(404).end();
  const q = Object.fromEntries(new URLSearchParams(m[2]));
  const w = Math.min(1280, Math.max(40, Number(req.query.w) || 480)), h = Math.min(1280, Math.max(40, Number(req.query.h) || 270));
  const r = relayed.hasPics(m[1]) ? await relayedPic(m[1], q).catch(() => ({ ok: false })) : await sources.image(m[1], q, w, h).catch(() => ({ ok: false }));
  const type = r.ok ? r.headers.get('content-type') || '' : '';
  // (A source's own picture may be an SVG (a provider's logo, the stand-in's every picture), sandboxed as the vehicle's own
  // route serves it: refused here, the join card's and the device's art was a 404, 2026-12-10. A service's: rasters only.)
  if (!/^image\/(jpeg|png|webp|gif|avif)/.test(type) && !(/^image\/svg\+xml/.test(type) && !relayed.hasPics(m[1]))) return res.status(404).end();
  res.set('Content-Type', type).set('Cache-Control', 'private, max-age=3600').set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox").set('X-Content-Type-Options', 'nosniff');
  res.send(await readCapped(r, 6 * 1024 * 1024));
}

// The vehicle's Now Playing card's picture (lib/cardart.js): fetched by the vehicle, not signed in.
app.get('/api/card-art/:t', (req, res) => {
  const v = cardart.get(req.params.t);
  if (!v) return res.status(404).end();
  cardart.asked(req);
  // Open to any page, as the pictures of the sites whose cards do show are (Spotify's and YouTube's send the
  // same): the vehicle's card is drawn outside our page, and a picture it may not read comes up blank
  // (2026-12-04: ours never showed; a picture at an address nobody could guess gives nothing away by it).
  res.set('Content-Type', v.type).set('Cache-Control', 'public, max-age=21600').set('Content-Security-Policy', "default-src 'none'; sandbox")
    .set('Access-Control-Allow-Origin', '*').set('Cross-Origin-Resource-Policy', 'cross-origin').set('Timing-Allow-Origin', '*').send(v.body);
});

app.use('/api', (req, res, next) => {
  // A watch-along device: its cookie is read here, and only for the few routes it may use (watch.allowed). For anything
  // else the cookie isn't looked at, so it is refused below as a stranger is. (Its join routes are above.)
  if ((req.baseUrl + req.path).startsWith('/api/watch/')) {
    const d = watch.allowed(req.method, req.baseUrl + req.path) ? watch.deviceOf(req) : null;
    if (!d) return res.status(401).json({ error: 'Scan the code on the vehicle’s screen to watch along.', code: 'WATCH' });
    req.watcher = d;
    return next();
  }
  // A follower at Choose, browsing to choose with the vehicle's own pages (public/guest.js): the routes on
  // lib/remote.js CHOOSER alone. `choose=watch`: a watch-along device, by its cookie, read here for those routes only and its
  // level checked on every request (watch.chooser: 403 below Choose). A device's cookie with no other sign-in is taken the
  // same way for pictures alone (GET /api/src/:sk/img: they carry no `choose`); anything else needs `choose=watch`, so a
  // page of its browser that isn't Browse (a plain /remote.html) never acts for its vehicle. `choose=<its screen's id>`: a
  // signed-in following screen, checked below once its sign-in is known (chooseAs). Either acts as the main screen's person
  // and profile, on that main screen, as a phone does.
  {
    const full = req.baseUrl + req.path, cq = req.query.choose;
    if (cq !== undefined && typeof cq !== 'string') return res.status(400).json({ error: 'Bad request', code: 'BAD_CHOOSE' }); // (one, as text)
    const as = (cq || '').slice(0, 64);
    // `choose` is taken off the query, and only the query (not handed on: a picture's route passes its whole query to the
    // source). The path is never touched: what is routed is what was checked.
    if (cq !== undefined) {
      const i = req.url.indexOf('?'), q = new URLSearchParams(req.url.slice(i + 1));
      q.delete('choose');
      const rest = q.toString();
      req.url = req.url.slice(0, i) + (rest ? `?${rest}` : '');
      if (req.baseUrl + req.path !== full) return res.status(400).json({ error: 'Bad request', code: 'BAD_CHOOSE' });
    }
    const picture = req.method === 'GET' && /^\/api\/src\/[^/]+\/img$/.test(full);
    if (as || (picture && watch.hasCookie(req) && !auth.isAuthed(req) && !remote.remoteCar(req))) {
      if (!remote.chooserAllowed(req.method, req.baseUrl + req.path)) return res.status(403).json({ error: 'Only the vehicle can do that.', code: 'REMOTE_DENIED' });
      if (as && as !== 'watch') req.chooseAs = as;
      else {
        const d = watch.deviceOf(req);
        if (!d) return res.status(401).json({ error: 'Scan the code on the vehicle’s screen to watch along.', code: 'WATCH' });
        try { req.chooser = watch.chooser(d); } catch (err) { return answerError(req, res, err); }
        if (req.method !== 'GET') watch.touch(d); // (a device that picks or queues isn't idle: its rights end as a phone's, lib/watch.js lapse)
        const inner = req.chooser.check; req.chooser.check = () => { if (friendGone(d.who)) throw new Error('gone'); return inner(); }; // (a friend switched off: its browsing ends)
        req.remoteCar = req.chooser.lead;
        return next();
      }
    }
  }
  const carId = remote.remoteCar(req);
  if (carId) req.remoteCar = carId; // a signed-in phone can be a remote too
  if (carId && req.method !== 'GET') remote.touchPhone(req); // (a phone that does something isn't idle: lib/remote.js phoneKeep)
  if (auth.isAuthed(req)) return next();
  const full = req.baseUrl + req.path;
  // A phone: the routes on its exact list (lib/remote.js PHONE), nothing else. (keepPhone: one paired before phones were kept is given its token.)
  if (carId && remote.remoteAllowed(req.method, full)) {
    // (At Queue, the routes on its shorter list alone: lib/remote.js PHONE_QUEUE. Its level is read afresh each time.)
    if (!remote.remoteAllowed(req.method, full, remote.phoneLevel(req))) { log.refused({ who: 'a phone', op: opName(req), code: 'PHONE_LOCKED', car: String(carId).slice(0, 12) }); return res.status(403).json({ error: `${remote.nameOf(carId)} has the controls.`, code: 'PHONE_LOCKED' }); }
    remote.keepPhone(req, res); req.remoteCar = carId; return next();
  }
  if (carId) { log.refused({ who: 'a phone', op: opName(req), code: 'REMOTE_DENIED', car: String(carId).slice(0, 12) }); return res.status(403).json({ error: 'Only the vehicle can do that.', code: 'REMOTE_DENIED' }); }
  if (full.startsWith('/api/remote/')) return res.status(401).json({ error: 'Scan the QR code on the vehicle’s screen to use your phone as a remote', code: 'REMOTE' });
  auth.requireAuth(req, res, next);
});

// ---- Who this is for: the owner's household or a friend -------------------------
// A car's session says who it is (and its Plex Home profile); a phone remote acts
// for the car it's paired with. Friends get their own Plex and YouTube, and none
// of the owner's settings, sources, games or friends (lib/friends.js).

const sessionWho = (s) => s.role === 'friend' ? who.make('friend', s.uid, s.profile) : who.make('owner', 'owner', s.profile);
const LEVEL_OK = (q) => [2160, 1440, 1080, 720, 480, 360].includes(Number(q)) ? Number(q) : 1080;

app.use('/api', (req, res, next) => whoFor(req, res, next).catch(err => answerError(req, res, err)));
// A person's data use (a friend's in Settings → Friends, everyone's on the admin page; the owner's household counts as
// one) is everything this server sends them: video, music, games, pictures and the
// pages' own answers, whichever service it is from. Counted where it leaves, so a new service is counted without
// doing anything. An answer that passes a megabyte is something being watched or played (it can begin a session).
// (GeForce NOW's picture goes from NVIDIA to the vehicle and never passes through here.)
function countOut(res, uid) {
  let total = 0;
  const add = (c) => { const n = typeof c === 'string' ? Buffer.byteLength(c) : c && c.length; if (n > 0) { total += n; friends.addUsage(uid, n, Date.now(), total > 1e6); } };
  const write = res.write, end = res.end;
  res.write = function (c, ...a) { add(c); return write.call(this, c, ...a); };
  res.end = function (c, ...a) { if (typeof c !== 'function') add(c); return end.call(this, c, ...a); };
}
function countSocket(ws, uid) {
  let total = 0;
  const send = ws.send;
  ws.send = function (c, ...a) { const n = typeof c === 'string' ? Buffer.byteLength(c) : c && c.length; if (n > 0) { total += n; friends.addUsage(uid, n, Date.now(), total > 1e6); } return send.call(this, c, ...a); };
}
async function whoFor(req, res, next) {
  const s = req.watcher || req.chooser ? null : auth.sessionOf(req); // (a watch-along device is its vehicle's person, whatever else its browser holds; browsing to choose, its main screen's: req.remoteCar)
  let w;
  if (req.watcher) w = who.make(req.watcher.who.role, req.watcher.who.uid, req.watcher.who.profile);
  else if (s) w = sessionWho(s);
  else if (req.remoteCar) {
    const cw = remote.carWhoOf(req.remoteCar); // kept across restarts
    if (!cw) return res.status(409).json({ error: 'The vehicle’s screen is off. Open TesFlix in the car.', code: 'CAR_OFFLINE' });
    w = who.make(cw.role, cw.uid, cw.profile);
  } else w = who.OWNER;
  if (w.role === 'friend') {
    const st = await friends.state(w.uid);
    req.friendState = st;
    if (st !== 'on' && !friends.friendAllowed(req.method, req.baseUrl + req.path, true)) return res.status(403).json({ error: st === 'ended' ? 'You don’t have access to this TesFlix any more' : st === 'expired' ? 'Plex ended your sign-in. Sign in again.' : 'Waiting to be let in', code: `FRIEND_${st.toUpperCase()}` });
    if (!friends.friendAllowed(req.method, req.baseUrl + req.path)) { log.refused({ who: `friend:${w.uid}`, op: opName(req), code: 'FRIEND_DENIED', car: String(req.get('x-tc-car') || '').slice(0, 12) }); return res.status(403).json({ error: 'That’s only for the owner', code: 'FRIEND_DENIED' }); } // (recorded: a page of ours asking for this by itself is a bug of ours)
    friends.seen(w.uid);
    if (st === 'on') await plex.resources(w).catch(() => {}); // lists their other Plex servers
  } else if (config.get().plex && config.get().plex.token) plex.refreshResources(w); // the servers Plex friends share with the owner: refreshed behind, never waited on
  if (w.role === 'friend') countOut(res, w.uid); else if (s || req.remoteCar || req.watcher) countOut(res, 'owner');
  req.who = w;
  req.carSession = s;
  who.run(w, next, freshOf(req));
}
// A page pulled down to refresh: every service's own copy of its pages is passed over (lib/who.js fresh).
const freshOf = (req) => (req.method === 'GET' && req.get('x-tc-fresh') === '1' ? { fresh: true } : undefined);
// A signed-in following screen browsing to choose (`choose=<its screen's id>`: the gate above): the screen is one this sign-in
// has open now (remote.openedBy: not just any screen of the account, and nothing is claimed here), and at Choose on the main
// screen it acts on (remote.chooserScreen, on every request; 403 below Choose). From here it acts as that main screen's
// person and profile, on that main screen, as a phone does (the same account: it follows only its own).
app.use('/api', (req, res, next) => {
  if (!req.chooseAs) return next();
  try {
    if (!req.carSession || !remote.openedBy(req.chooseAs, req.carSession.id)) throw Object.assign(new Error('Only the vehicle can do that.'), { status: 403, code: 'REMOTE_DENIED' });
    const ch = remote.chooserScreen(req.chooseAs), cw = remote.carWhoOf(ch.lead);
    if (!cw || String(cw.uid) !== String(req.who.uid)) throw Object.assign(new Error('Only the vehicle can do that.'), { status: 403, code: 'REMOTE_DENIED' });
    const inner = ch.check; ch.check = () => { if (friendGone(cw)) throw new Error('gone'); return inner(); }; // (a friend switched off: its browsing ends)
    req.chooser = ch; req.remoteCar = ch.lead; req.carSession = null; // (as a phone: no sign-in of its own from here)
    req.who = who.make(cw.role, cw.uid, cw.profile);
    who.run(req.who, next, freshOf(req));
  } catch (err) { answerError(req, res, err); }
});

// Up to three apps pinned to the dock, kept for each person (their account and Plex Home
// profile), so they follow that person to any car. The ids are the car app's own.
// The newest "what's new" a person has dismissed or opened: kept per person, so it doesn't come back in another car.
app.post('/api/news/seen', (req, res) => {
  const id = String((req.body || {}).id || '');
  if (!/^\d{4}-\d{2}-\d{2}[a-z]?$/.test(id)) return res.status(400).json({ error: 'Bad id' });
  const all = { ...(config.get().newsSeen || {}) };
  if (id > (all[req.who.key] || '')) { all[req.who.key] = id; config.update({ newsSeen: all }); }
  res.json({ ok: true });
});
// A tip on the settings button put away (dismissed, or its action opened): kept per person for what it named (lib/notices.js).
app.post('/api/tips/seen', (req, res) => {
  const b = req.body || {};
  if (!notices.tipSeen(req.who.key, String(b.tip || ''), b.names)) return res.status(400).json({ error: 'Bad tip' });
  res.json({ tipsSeen: notices.tipsSeen(req.who.key) });
});
// A service that ended someone's sign-in, removed or turned off by them in Settings: its notice goes, and the settings
// button's tip and its row under Sources with it (lib/notices.js). Their other screens are told.
app.post('/api/notices/clear', (req, res) => {
  const b = req.body || {}, ids = (Array.isArray(b.ids) ? b.ids : []).filter(x => typeof x === 'string' && /^[\w.-]{1,80}$/.test(x)).slice(0, 10);
  for (const id of ids) notices.clear(req.who.uid, id);
  if (ids.length) remote.settingsChanged('', req.who.uid);
  res.json({ ok: true });
});
const pinsOf = (w) => { const p = (config.get().pins || {})[w.key]; return Array.isArray(p) ? p : []; };
app.post('/api/pins', (req, res) => {
  const list = Array.isArray(req.body && req.body.pins) ? [...new Set(req.body.pins.filter(x => typeof x === 'string' && x.length > 0 && x.length <= 200))] : null;
  if (!list) return res.status(400).json({ error: 'Bad list' });
  if (list.length > 3) return res.status(400).json({ error: 'Three pinned. Remove one first.' });
  const all = { ...(config.get().pins || {}) };
  if (list.length) all[req.who.key] = list; else delete all[req.who.key];
  config.update({ pins: all });
  res.json({ pins: list });
});

// To a follower browsing to choose: what the vehicle's own pages need to be drawn for it, each named here (so anything added
// to a source or to the answer below stays the vehicle's until it is put here too). Not whose accounts these are, where the
// owner's servers are, who asks to be let in, or anything of Settings.
const CHOOSER_SOURCE = ['id', 'kind', 'type', 'name', 'live', 'shared', 'youtube', 'ytmusic', 'twitch', 'spotify', 'stremio', 'signedIn', 'noSearch', 'noWatched', 'slow'];
const chooserSession = (req) => ({
  authed: true, role: req.who.role, version: `${VERSION} (${BUILD})`, chooser: { name: req.chooser.name, main: remote.nameOf(req.remoteCar) },
  sources: sources.all().map(sources.publicInfo).map(s => Object.fromEntries(CHOOSER_SOURCE.filter(k => s[k] !== undefined).map(k => [k, s[k]]))),
  netflix: netflix.enabled() && netflix.kept(), prime: prime.enabled(), appletv: appletv.on() && appletv.kept(),
  ...Object.fromEntries([...WEB.values()].map(s => [s.id, s.enabled() && s.kept()])),
  games: guestgames.any(), // (the Games tab: something of theirs a guest may start)
  pins: pinsOf(req.who), profile: null,
});
app.get('/api/session', wrap(async (req, res) => {
  if (req.chooser) return res.json(chooserSession(req));
  // Where the owner reaches this server (kept for the page a Chrome on the server opens for a friend's advertisements, below).
  if (req.who && req.who.role !== 'friend' && req.protocol === 'https' && HOST_OK.test(String(req.get('host') || '')) && String(req.get('host')).toLowerCase() !== config.get().reachedAt) config.update({ reachedAt: String(req.get('host')).toLowerCase() });
  const w = req.who, s = req.carSession;
  const out = { authed: true, version: `${VERSION} (${BUILD})`, repo: admin.REPO, custom: admin.CUSTOM, release: admin.RELEASE, upstream: admin.UPSTREAM, requests: requests.on(), role: w.role, testSource: settings.testSource };
  if (w.role === 'friend') {
    const f = friends.get(w.uid) || {};
    out.friend = { state: req.friendState, name: f.title || f.username || '', thumb: f.thumb ? '/api/avatar?u=' + encodeURIComponent(f.thumb) : '' };
    if (req.friendState !== 'on') return res.json(out);
  } else { out.friendRequests = friends.requestCount(); out.friendAsking = friends.requests(); out.update = update.info(); } // (friendAsking: who, for the settings button's tip)
  out.sources = sources.all().map(sources.publicInfo);
  out.spotify = spotify.available() || spotify.soon(); // can Spotify be added on this server?
  out.pins = pinsOf(w); // the apps this person pinned to the dock
  out.notices = notices.of(w.uid, (id, at) => (signedInTo[id] ? signedInTo[id]() : sources.backSince(id, at))); // services that ended this person's sign-in (lib/notices.js); a media source's goes once it answers again
  out.xboxAs = xbox.signedIn() ? xbox.account() : ''; out.gfnAs = gfn.signedIn() ? gfn.account() : ''; out.psnAs = ps.psnAccount(); // (whose account each is, for Settings)
  out.psn = ps.psnSignedIn(); out.psnOk = ps.allowed(); // (their own PlayStation account is signed in; and whether it may be: always for the owner)
  out.xhome = xbox.hasConsole(); // (their Xbox account lists a console that can be played: Remote Play)
  out.xbox = xbox.signedIn(); // signed in to Xbox Cloud Gaming (a friend's Games tab appears with it)
  out.phoneKeep = remote.phoneKeep(w); // how long their vehicle keeps its phones
  out.watchAlong = watch.on(); // tablets and phones can watch along (off with WATCHALONG=0: lib/watch.js)
  out.browserOk = devbrowse.on(); out.browser = devbrowse.has(w.role === 'friend' ? w.uid : 'owner'); // Browser (lib/devbrowse.js): offered on this server, and this person added it (its tab in the dock)
  out.scoresOk = scores.on(); out.scores = scores.on() && scores.mine().on; // Scores (lib/scores.js): offered on this server, and this person turned it on
  out.gfn = gfn.signedIn(); // and to GeForce NOW
  out.ytv = ytv.enabled(); out.ytvOk = ytv.on(); out.ytvAs = out.ytv ? ytv.account() : ''; // YouTube TV (ytvOk: offered on this server; ytv: a sign-in kept, with a plan)
  out.netflix = netflix.enabled() && netflix.kept(); out.netflixOk = netflix.enabled(); // netflixOk: offered on this server
  out.netflixAs = out.netflix ? netflix.account() : ''; // Netflix (a sign-in kept): shows in Watch
  for (const s of WEB.values()) { out[`${s.id}Ok`] = s.enabled(); out[s.id] = s.enabled() && s.kept(); out[`${s.id}As`] = out[s.id] ? s.account() : ''; } // (Disney+, HBO Max, …: the same. <id>Ok: on this server, so offered)
  out.primeOk = prime.on(); out.primeListed = prime.listed(); out.prime = prime.enabled(); out.primeAs = prime.account(); // Amazon Prime Video (on this server, and a sign-in kept): shows in Watch
  out.appletvOk = appletv.on(); out.appletvListed = appletv.listed(); out.appletv = appletv.on() && appletv.kept(); // Apple TV (on this server, offered to everyone, and this person signed in): shows in Watch
  out.appletvAs = out.appletv ? appletv.account() : ''; // (the name of the profile in use, once its page has been read)
  out.nameNow = nameNow(); // the services whose missing account name can be read now (POST /api/accounts/name): Settings shows a placeholder for those
  out.newsSeen = String((config.get().newsSeen || {})[w.key] || ''); // the newest "what's new" this person has dealt with (public/news.js)
  out.tipsSeen = notices.tipsSeen(w.key); // what the settings button's tips named when this person put them away (public/signedout.js)
  out.profile = s ? { id: s.profile || null, chosen: !!s.profileChosen, ask: !!s.profileAsk } : null;
  if (s) res.on('finish', () => { warm.present(w); devbrowse.present(w); }); // (a signed-in page of the person's: their likeliest services warmed behind, after this answer, lib/warm.js; and their Browser kept ready, lib/devbrowse.js)
  res.json(out);
}));
// A service's account name for the person asking, read now when it wasn't at the sign-in (public/settings.js asks).
// Netflix, Apple TV and X read theirs off their page, only from a tab of the person's hidden Chrome that is already up: opening
// Settings never starts a Chrome (lib/netflix.js, lib/appletv.js whoIs; their sign-in reads it). Xbox and YouTube TV ask
// their service again. {as}, '' when it can't be had just now. (GeForce NOW, PlayStation and Prime Video have theirs from
// the sign-in's own answer.)
const NAMES = {
  netflix: () => (netflix.enabled() && netflix.kept() ? netflix.whoIs() : ''),
  appletv: () => (appletv.on() && appletv.kept() ? appletv.whoIs() : ''),
  xbox: () => xbox.whoIs(),
  ytv: () => (ytv.enabled() ? ytv.whoIs() : ''),
  xcom: () => { const x = WEB.get('xcom'); return x.enabled() && x.kept() ? x.whoIs() : ''; },
};
// Which of them would be read now rather than answer '' at once (session's nameNow).
const nameNow = () => ['xbox', 'ytv', ...(netflix.enabled() && netflix.nameNow() ? ['netflix'] : []), ...(appletv.on() && appletv.nameNow() ? ['appletv'] : []), ...(WEB.get('xcom').enabled() && WEB.get('xcom').nameNow() ? ['xcom'] : [])];
app.post('/api/accounts/name', wrap(async (req, res) => {
  const fn = NAMES[str((req.body || {}).id, 20)];
  if (!fn) return res.status(404).json({ error: 'No such service' });
  res.json({ as: String((await Promise.resolve(fn()).catch(() => '')) || '') });
}));

// ---- Remote (phone side) ------------------------------------------------------

const needRemote = (req, res) => {
  if (req.remoteCar) return req.remoteCar;
  res.status(401).json({ error: 'Scan the QR code on the vehicle’s screen to use your phone as a remote', code: 'REMOTE' });
  return null;
};
// What a phone can browse: every source, and the services with a Home of their own, each only where this person has added
// it (Netflix, Prime Video, Apple TV: played in their hidden Chrome, lib/relayed.js has their Homes for a phone).
// A phone builds its tabs from this and each one's Home, so a new service needs nothing on the phone.
// `noSearch`: not searched as the phone types (Netflix searches by driving the person's Netflix page). `noWatched`: nothing
// to mark watched here (the service keeps its own place).
// (A phone gets what it needs to browse, not whose account each is or where the owner's servers are.)
const forPhone = ({ detail, server, streams, addons, ...rest }) => rest;
const phoneSources = () => [...sources.all().map(sources.publicInfo).map(forPhone),
  ...(netflix.enabled() && netflix.kept() ? [{ id: 'netflix', kind: 'netflix', name: 'Netflix', noSearch: true, noWatched: true, slow: true }] : []),
  ...(prime.enabled() ? [{ id: 'prime', kind: 'prime', name: 'Prime Video', noWatched: true, slow: true }] : []),
  ...(appletv.on() && appletv.kept() ? [{ id: 'appletv', kind: 'appletv', name: 'Apple TV', noWatched: true, slow: true }] : []),
  ...[...WEB.values()].filter(s => s.enabled() && s.kept()).map(s => ({ id: s.id, kind: s.id, name: s.name, noSearch: true, noWatched: true, slow: true }))]; // (`slow`: read through the server's Chrome, its Home can take seconds: public/remote.js loadSources)
app.get('/api/remote/session', (req, res) => {
  const carId = needRemote(req, res); if (!carId) return;
  const me = req.chooser ? null : remote.phoneOf(req);
  res.json({
    ok: true, version: `${VERSION} (${BUILD})`, sources: phoneSources(), state: remote.stateOf(carId),
    me: me ? { pid: me.pid, name: me.name, color: me.color, level: me.level } : null, queue: remote.queueOf(carId), phones: remote.phonesOnline(carId),
    ...(req.chooser ? { chooser: { name: req.chooser.name, main: remote.nameOf(carId) } } : {}), // (a follower browsing to choose: its name there, and the main screen's)
  });
});
app.post('/api/remote/queue', wrap(async (req, res) => {
  const carId = needRemote(req, res); if (!carId) return;
  if (ownAsked(req)) return res.status(403).json(OWN_LIST);
  const me = req.chooser ? null : remote.phoneOf(req);
  if (!req.chooser) remote.phoneMay(req, 'queue', req.body); // (a phone at Queue: add, remove and move only; for a browser signed in too, which the gate let by)
  const queue = remote.queueOp(carId, me && me.carId === carId ? me.pid : null, req.body, req.chooser && req.chooser.name);
  // (A phone's add while nothing plays on the vehicle starts Up Next there, once: at Queue it has no Play, and at Control the
  // owner chose the same, 2026-12-10. lib/remote.js startIfIdle.)
  const started = !req.chooser && me && me.carId === carId && (req.body || {}).op === 'add' && remote.startIfIdle(carId);
  res.json({ queue, ...(started ? { started: true } : {}) });
}));
app.post('/api/remote/name', wrap(async (req, res) => {
  const carId = needRemote(req, res); if (!carId) return;
  const me = remote.setName(req, (req.body || {}).name);
  res.json({ pid: me.pid, name: me.name, color: me.color });
}));
// The games a guest may start from its pages: names and pictures (lib/guestgames.js). A phone has none.
app.get('/api/remote/games', wrap(async (req, res) => { if (!req.chooser) return res.status(403).json({ error: 'Only the vehicle can do that.', code: 'REMOTE_DENIED' }); res.json(await guestgames.list()); }));
app.get('/api/remote/events', (req, res) => { const carId = needRemote(req, res); if (carId) remote.remoteStream(req, res, carId); });
app.post('/api/remote/cmd', wrap(async (req, res) => {
  const carId = needRemote(req, res); if (!carId) return;
  // A phone acts for its vehicle's screen: playing one of the person's one-player services (lib/players.js) while another
  // of their screens has it is asked on the phone (409 IN_USE), and taken for the vehicle once it confirms (`over`).
  if (ownAsked(req)) return res.status(403).json(OWN_LIST); // (nor played through from a phone, which would hear of each title)
  let b = req.body || {}; const sk = b.type === 'play' || b.type === 'music' ? b.sk : b.type === 'next' ? (remote.queueOf(carId)[0] || {}).sk : '';
  if (req.chooser) remote.chooserMay(req.chooser, b); // (a follower browsing to choose: Choose's commands only)
  else remote.phoneMay(req, 'cmd', b); // (a phone at Queue: none; checked here too for a browser signed in as well, which the gate let by)
  if (players.isOne(sk)) players.claim(remote.carWhoOf(carId), carId, sk, { over: b.over });
  // (A game a guest starts is one on its list, by the name it has there; its level is asked again, the list having taken a moment.)
  if (req.chooser && b.type === 'game') { b = await guestgames.start(b); req.chooser.check(); }
  remote.command(carId, b);
  if (req.chooser) remote.chooserDid(req.chooser, b); // ("iPad chose …" on the main screen, with Undo)
  res.status(204).end();
}));

// ---- Remote (car side) -----------------------------------------------------------

// The car's id, checked: it belongs to the account that first used it (remote.claimCar).
// Its phones act as this car's person, and that follows a profile switch. The session
// remembers the id, so signing the car out in Settings → Access frees it.
// A vehicle's front and rear screens are one browser: one sign-in, and an id each (so the rear can follow the front or
// play its own). The sign-in remembers every id its screens have used (`cars`; `car` is the first, kept for what reads
// it), and all of them are freed when it ends (freeCars). It used to hold one, whichever screen spoke last: the other
// stayed claimed for a week, and the next person to sign in on that browser was told the vehicle was someone else's.
// (A design to come back to: one id a vehicle with a front and a rear seat under it. 2026-12-06.)
function carOf(req) {
  const id = remote.claimCar(String(req.query.car || (req.body || {}).car || ''), req.who);
  const s = req.carSession;
  if (s && !(s.cars || []).includes(id)) { s.cars = [...(s.cars || (s.car ? [s.car] : [])).filter(x => x !== id), id].slice(-4); if (!s.car) s.car = id; config.save(); }
  return id;
}
// (A screen whose id another sign-in has open, or last opened and still lasts, isn't this sign-in's to free: remote.boundSid.)
const liveSid = (sid) => { const x = sid ? auth.byId(sid) : null; return !!x && !auth.expired(x); };
const freeCars = (s) => { for (const id of new Set([s && s.car, ...((s && s.cars) || [])].filter(Boolean))) { const b = remote.boundSid(id); if (b && s && b !== s.id && liveSid(b)) continue; try { remote.forgetCar(id); } catch {} } };
// A screen's events: opened by its sign-in (`sid`), and its id is that sign-in's while it lasts. Another sign-in naming it,
// the same person's included, is told it is taken (`busy`, as a second tab is) and takes an id of its own.
app.get('/api/car/events', wrap(async (req, res) => {
  const want = String(req.query.car || ''), sid = req.carSession ? req.carSession.id : '', b = remote.boundSid(want), taken = !!(b && b !== sid && liveSid(b));
  remote.screenStream(req, res, taken ? want : carOf(req), { ip: ipOf(req), screen: str(req.query.screen, 64), rear: req.query.rear === '1', ua: str(req.get('user-agent'), 220), touch: req.query.touch === '1', sid, taken });
}));
// What follows a screen is managed from that screen alone (a security review, 2026-12-10): its followers' levels, names,
// pointing, Stop and Remove, answering an ask, its phone code and phones, Up Next, its own name, its watch-along codes and
// devices. `myScreen`: the screen named (`car`) is one this sign-in has open now (remote.openedBy: it opened its events),
// not merely one of the account's, which any of its screens could name; `main`: and a main screen. A following screen,
// whatever its level, never manages the main screen it follows, nor raises itself there.
function myScreen(req, { main = false } = {}) {
  const id = String(req.query.car || (req.body || {}).car || ''), s = req.carSession;
  if (!s || !remote.openedBy(id, s.id) || (main && remote.roleOf(id) !== 'main')) throw Object.assign(new Error(main ? 'Only the main screen can do that.' : 'Only that screen can do that.'), { status: 403, code: main ? 'NOT_MAIN' : 'NOT_THIS_SCREEN' });
  return id;
}
// The routes the security review left account-wide, bound too (2026-12-10): what a screen reports it plays, the main screen's
// stream and its game's picture as a following screen reads them, following and unfollowing, asking to follow, the picker's
// list and stills each name the calling screen (myScreen: open now in this sign-in), never another screen of the account.
// What a main screen is asked about (`lead`) stays any of the account's: a screen chooses and asks before it follows.
// A screen's report: as myScreen, and an id another account holds is said so (NOT_YOUR_CAR), as before: the page takes a new id
// (public/phones.js publishState).
function reportingScreen(req) {
  const id = String((req.body || {}).car || req.query.car || ''), s = req.carSession;
  if (s && remote.openedBy(id, s.id)) return id;
  const w = remote.carWhoOf(id);
  if (w && req.who && String(w.uid) !== String(req.who.uid)) throw Object.assign(new Error('That vehicle belongs to someone else.'), { status: 403, code: 'NOT_YOUR_CAR' });
  throw Object.assign(new Error('Only that screen can do that.'), { status: 403, code: 'NOT_THIS_SCREEN' });
}
// A screen not another sign-in's (remote.boundSid: the sign-in that last opened its events, which no other may open while that
// one lasts, the rule /api/car/events keeps), on or for a moment off: one-player claims and acts (lib/players.js), a service's
// live page, and a game's picture handed to its followers. Not openedBy there: a screen reconnecting for a few seconds must not
// lose its own player, pause or game meanwhile, nor a page opening on a new id before its events have.
const boundTo = (req, id, s = req.carSession) => { if (!id || !s || !s.id) return false; const b = remote.boundSid(id); return !b || b === s.id || !liveSid(b); };
// One of this person's watch-along devices, managed from screen `car` (myScreen): from the screen it joined from; and
// (`fromMain`: its name, which one it is, removing it) from another main screen of theirs. Never from a following screen of
// another screen's devices: what a device may do is the screen it joined from's to say.
function myDevice(req, id, { fromMain = false } = {}) {
  const car = myScreen(req), d = watch.listFor(req.who.uid).find(x => x.id === id);
  if (!d) throw Object.assign(new Error('That device was already removed.'), { status: 404 });
  if (d.car !== car && !(fromMain && remote.roleOf(car) === 'main')) throw Object.assign(new Error(`Only ${remote.nameOf(d.car)} can do that.`), { status: 403, code: 'NOT_THIS_SCREEN' });
  return d;
}
// A following screen (lib/remote.js "Following", lib/mirror.js): the server's clock, for keeping two screens in step;
// the main screen's stream from the splitter (only while it follows it: leadOf, which only a screen allowed to follow
// has); on its own, following again or following the screen it chose; and the main screen's Stop.
app.get('/api/car/clock', (req, res) => { res.set('Cache-Control', 'no-store'); res.json({ now: Date.now() }); });
app.get('/api/car/mirror', wrap(async (req, res) => {
  const fid = myScreen(req), lead = remote.leadOf(fid); // (this sign-in's own following screen: never another's named, to read a stream it wasn't allowed)
  // A song's sound (`kind=audio`, the song by `item`): asked for only by a following screen that turned its sound on, and allowed to follow.
  const audio = req.query.kind === 'audio', still = () => remote.leadOf(fid) === lead && remote.mayFollow(lead, fid);
  if (!lead || (audio && !still())) return res.status(409).json({ error: 'Not following another screen', code: 'NOT_FOLLOWING' });
  // (A Spotify song's stream comes only with its first sound, after the main screen has said which song: waited for, a few
  // seconds at most, while this screen still follows that one and is still asking. lib/mirror.js soon.)
  let gone = false;
  res.once('close', () => { gone = true; });
  // (A multi-view: its own stream, never the title's before it, from where it holds that second: viewRead.)
  const hold = () => { const let_go = remote.holdStream(fid, () => { if (!res.writableEnded) res.end(); try { res.socket && res.socket.destroy(); } catch {} }); res.once('close', let_go); }; // (cut at once when it stops following, or is removed)
  if (!audio && remote.stateOf(lead).sk === 'multi') return viewRead(lead, req, res, () => gone || !still(), hold);
  const at = audio ? await mirror.soon(lead, Number(req.query.t) || 0, { audio: true, item: str(req.query.item, 260) }, 6000, () => gone || !still())
    : mirror.find(lead, Number(req.query.t) || 0);
  if (gone) return;
  if (audio && !still()) return res.status(409).json({ error: 'Not following another screen', code: 'NOT_FOLLOWING' });
  if (!at) return res.status(409).json({ error: 'The main screen’s stream doesn’t hold that moment', code: 'NOT_HELD' });
  hold();
  mirror.serve(at, req, res);
}));
// A following screen's view of the multi-view its main screen plays (lib/multiview.js stateOf, as that screen has it): as
// it changes (server-sent events), or once (?once=1, while those can't be had). Only while it follows that screen, is
// allowed to, and the view is the same person's; cut the moment it stops following, or is removed (holdStream).
app.get('/api/car/mirror/view', wrap(async (req, res) => {
  const fid = myScreen(req), lead = remote.leadOf(fid), v = lead && remote.mayFollow(lead, fid) ? viewPlayed(lead) : null;
  if (!v || v.uid !== String(req.who.uid)) return res.status(409).json({ error: 'Not following a multi-view', code: 'NOT_FOLLOWING' });
  viewEvents(v, req, res, multiview.stateOf, (r) => { const let_go = remote.holdStream(fid, () => { if (!r.writableEnded) r.end(); }); r.once('close', let_go); });
}));
app.post('/api/car/follow', (req, res) => { const b = req.body || {}; if (b.dry) { const lead = remote.leadOf(myScreen(req)); if (lead) remote.toScreens(lead, 'dry', {}); } else remote.setOnItsOwn(myScreen(req), !b.on, b.on ? str(b.lead, 64) : ''); res.status(204).end(); });
// The main screens this following screen may choose from (the picker: public/follow.js), and a recent still of what one
// plays: any main screen of its own account (the same person's sign-in, and TesFlix's own
// pictures), never another account's. Following one still asks first, on any network (mayFollow).
app.get('/api/car/mains', (req, res) => { res.set('Cache-Control', 'no-store').json({ mains: remote.mainsFor(myScreen(req)) }); });
app.get('/api/car/still', wrap(async (req, res) => {
  const fid = myScreen(req), lead = str(req.query.lead, 64);
  if (!remote.mayPeek(lead, fid)) return res.status(404).json({ error: 'That screen isn’t on.', code: 'NO_MAIN' });
  const jpg = await mirror.still(lead);
  if (!jpg) return res.status(404).json({ error: 'No picture yet', code: 'NO_STILL' });
  res.set('Content-Type', 'image/jpeg').set('Cache-Control', 'no-store').send(jpg);
}));
// Asking to follow a main screen (on any network: lib/remote.js "Asking to follow"), the main screen's answer, and giving up.
app.post('/api/car/follow-ask', (req, res) => {
  const b = req.body || {}, fid = myScreen(req); // (the asking screen names itself: this sign-in's own)
  if (b.cancel) { remote.cancelAsk(fid, str(b.lead, 64)); return res.status(204).end(); }
  try { res.json(remote.askToFollow(fid, str(b.lead, 64), ipOf(req))); }
  catch (err) { if (err.code !== 'ASK_WAIT') throw err; res.status(429).json({ error: err.message, code: err.code, until: err.until }); } // (when it may ask again: the page enables Ask again then, saying no time)
});
app.post('/api/car/follow-answer', (req, res) => { const b = req.body || {}; res.json(remote.answerAsk(myScreen(req, { main: true }), str(b.id, 64), b.allow === true)); });
// On the main screen: the screens that follow it (and have), each one's level, Stop (on its own until this title ends) and
// Remove (its allowance goes, and its stream with it: it must ask again). The main screen's own, from itself (myScreen).
app.get('/api/car/followers', (req, res) => { const lead = myScreen(req); res.set('Cache-Control', 'no-store').json({ name: remote.nameOf(lead), screens: remote.followersList(lead), asks: remote.asksOf(lead) }); });
app.post('/api/car/followers/level', (req, res) => { const b = req.body || {}; res.json({ level: remote.setFollowerLevel(myScreen(req, { main: true }), str(b.id, 64), str(b.level, 10)) }); });
app.post('/api/car/followers/remove', (req, res) => { if (!remote.removeFollower(myScreen(req, { main: true }), str((req.body || {}).id, 64))) return res.status(404).json({ error: 'That screen was already removed.' }); res.json({ removed: 1 }); });
// Which one is that: a following screen shows its name for a moment; and renaming one. Its own followers only (lib/remote.js).
app.post('/api/car/followers/point', (req, res) => { remote.pointAt(myScreen(req, { main: true }), str((req.body || {}).id, 64)); res.status(204).end(); });
app.post('/api/car/followers/name', (req, res) => {
  const b = req.body || {}, id = str(b.id, 64), name = remote.cleanName(str(b.name, 200)), lead = myScreen(req, { main: true });
  watch.checkName(req.who.uid, name, { screen: id, car: lead }); // (no two followers of this screen of one name)
  res.json({ name: remote.renameFollower(lead, id, name) });
});
// This screen's name (Settings → Display).
app.post('/api/car/name', (req, res) => res.json({ name: remote.setScreenName(myScreen(req), (req.body || {}).name) }));
// The main screen signs a following screen in as itself. The code is the one it shows; it must
// have been asked for from the rear link, on this screen's own network, and still be waiting.
app.post('/api/car/rear-signin', (req, res) => {
  const s = needCar(req);
  if (pairing.tooManyMisses(ipOf(req))) return res.status(429).json({ error: 'Too many wrong codes. Wait a few minutes.' });
  const code = pairing.clean(str((req.body || {}).code, 20)), d = identity.device(code);
  if (!d || !d.rear || d.state !== 'waiting' || networkOf(d.ip) !== networkOf(ipOf(req)) || !identity.approveFrom(code, s)) { pairing.miss(ipOf(req)); return res.status(404).json({ error: 'That sign-in isn’t waiting any more.' }); }
  res.json({ ok: true });
});
// A script error on a page, sent by the page itself (public/core.js): otherwise nobody would ever hear of it.
// What a vehicle's page says of itself as it opens (public/phones.js): the size of its screen, its browser, which build of
// the page it runs and which screen it is. Kept per vehicle, for telling one vehicle's trouble from another's (a sign-in
// page that didn't fit one screen; a page left open on an old build).
app.post('/api/vehicle', (req, res) => {
  const b = req.body || {}, id = str(b.car, 64);
  if (!/^[A-Za-z0-9-]{8,64}$/.test(id)) return res.status(400).json({ error: 'Bad vehicle id' });
  const all = { ...(config.get().vehicles || {}) }, was = all[id] || {}, w = req.who;
  const now = { who: w.role === 'friend' ? `friend:${w.uid}` : 'owner', screen: str(b.screen, 64), ua: str(req.get('user-agent'), 220), build: str(b.build, 12), role: b.rear ? 'rear' : 'front', lang: str(b.lang, 12), first: was.first || Date.now(), seen: Date.now() };
  if (req.carSession && req.carSession.car !== id) { req.carSession.car = id; config.save(); } // (which sign-in this screen is: Settings → People shows its screens by person)
  // Saved when something about it changed, or once a day: not at every page load.
  if (['who', 'screen', 'ua', 'build', 'role'].some(k => was[k] !== now[k]) || now.seen - (was.seen || 0) > 864e5) {
    all[id] = now;
    const ids = Object.keys(all); if (ids.length > 200) for (const k of ids.sort((x, y) => (all[x].seen || 0) - (all[y].seen || 0)).slice(0, ids.length - 200)) delete all[k];
    config.update({ vehicles: all });
  }
  res.status(204).end();
});
// ---- The admin page (/admin) and its data (lib/admin.js): the server's owner alone --------------------------------
// The owner is an account named in SERVER_OWNERS (or ALLOWED_USERS) on the container (identity.isServerOwner), on its
// own Plex profile. Not a friend, not a Plex Home profile picked on the vehicle, and not a sign-in by the access code
// (a code anyone holding it shares, not a person).
const isAdmin = (s) => !!s && s.role !== 'friend' && s.user !== 'Access code' && !s.profile && identity.isServerOwner(s.ident || { email: s.user, username: s.user });
const adminOnly = (fn) => wrap(async (req, res) => {
  if (!isAdmin(req.carSession)) return res.status(403).json({ error: 'This is for the server’s owner.', code: 'OWNER_ONLY' });
  return fn(req, res);
});
admin.mount(app, { adminOnly, version: VERSION, build: BUILD, active: () => active, streams: () => [...streams], str });
// Access: who may sign in, invites by email and Live TV for everyone (lib/invites.js, lib/access.js).
invites.mountAdmin(app, { adminOnly, origin, signOut: (uid) => remote.forgetCarsOf(uid), changed: () => remote.settingsChanged(), bigJson: express.json({ limit: '600kb' }), hugeJson: express.json({ limit: '64mb' }), version: VERSION, restart: () => shutdown('a backup was restored') });
// Titles people ask for (lib/requests.js): from the search page, each person their own. Off, there is nothing here (404).
const reqOn = (fn) => wrap(async (req, res) => { if (!requests.on()) return res.status(404).json({ error: 'Requests are off on this server.' }); return fn(req, res); });
const askerName = () => { const c = who.ctx(); return c.role === 'friend' ? ((friends.get(c.uid) || {}).title || (friends.get(c.uid) || {}).username || 'Someone') : 'You'; };
app.get('/api/requests', reqOn(async (req, res) => res.json({ search: requests.hasSeerr(), mine: requests.mine(who.ctx().uid) })));
app.get('/api/requests/search', reqOn(async (req, res) => res.json({ results: await requests.search(who.acct(), str(req.query.q, 100)) })));
app.post('/api/requests', reqOn(async (req, res) => { const b = req.body || {}; res.json({ made: await requests.make(who.ctx().uid, askerName(), who.acct(), b.tmdb !== undefined ? { mediaType: str(b.mediaType, 5), tmdb: Number(b.tmdb), note: b.note } : { title: b.title, note: b.note }), mine: requests.mine(who.ctx().uid) }); }));
app.post('/api/requests/:id/cancel', reqOn(async (req, res) => { requests.cancel(who.ctx().uid, req.params.id); res.json({ mine: requests.mine(who.ctx().uid) }); }));
app.post('/api/client-error', (req, res) => {
  const b = req.body || {};
  log.problem({ svc: 'page', op: 'script error', error: str(b.msg, 300), where: str(b.at, 120), page: str(b.page, 60), build: str(b.build, 12), car: String(req.get('x-tc-car') || '').slice(0, 12) });
  res.status(204).end();
});
app.post('/api/phone-keep', (req, res) => { remote.setPhoneKeep(req.who, str((req.body || {}).keep, 10)); res.json({ keep: remote.phoneKeep(req.who) }); });
// A following screen's command to its main screen (play, pause, seek, stop; at "choose" also what plays): its level there.
app.post('/api/car/front', express.json({ limit: '256kb' }), (req, res) => {
  const b = req.body || {};
  if (b.type === 'queue' && !(typeof b.title === 'string')) b.title = '';
  remote.fromRear(myScreen(req), { ...b, car: undefined }); // (its own level: a screen this sign-in has open, never another follower's named)
  res.status(204).end();
});
app.post('/api/car/followers/stop', (req, res) => { remote.stopFollowers(myScreen(req, { main: true }), str((req.body || {}).id, 64) || ''); res.status(204).end(); });
remote.setSubsHooks({ inPicture: (sk) => sources.subsInPicture(sk) }); // (a report's title from a server a Plex friend shares: its subtitles are in the picture)
remote.setMultiHooks({ hasTile: (car, slot) => { const v = viewPlayed(car); return !!v && !!v.tiles[slot]; } }); // (a command to hear a tile: one the view on that screen has)
// (Its own limit: music reports its queue, up to 250 songs (public/phones.js carState), which passed 16 kB and was refused,
// so nobody else heard the music was playing: a following screen, watch along and the phones saw nothing. 2026-12-09.)
app.post('/api/car/state', express.json({ limit: '256kb' }), wrap(async (req, res) => {
  remote.setState(reportingScreen(req), (req.body || {}).state); // (only the screen itself: not another sign-in reporting as the main screen)
  res.status(204).end();
}));
app.post('/api/car/remote-code', wrap(async (req, res) => {
  const p = remote.createCode(myScreen(req), str((req.body || {}).level, 10)); // (a phone for this screen, from this screen: never for the main screen another follows. "Allow": Queue unless Control)
  const url = `${origin(req)}/remote.html#c=${p.code}`;
  const qr = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } });
  res.json({ ...p, url, host: hostOf(req), qr });
}));
app.post('/api/car/remotes/disconnect', wrap(async (req, res) => { remote.disconnectAll(myScreen(req)); res.json({ ok: true }); }));
// This person's phones (Settings → Devices; `car`: the vehicle sheet's, that vehicle's alone), and removing one.
// (The `car` filter is a filter only: the same person's phones, which the list without it gives any of their sign-ins; the id
// named is neither claimed nor made this person's here, as carOf did.)
app.get('/api/car/remotes', (req, res) => res.json({ phones: remote.phonesOf(req.who.uid, str(req.query.car, 64)) }));
app.post('/api/car/remotes/remove', (req, res) => {
  if (!remote.removePhone(req.who.uid, str((req.body || {}).id, 40))) return res.status(404).json({ error: 'That phone was already removed.' });
  res.json({ removed: 1 });
});
// What one of this person's phones may do (Queue or Control): set on the screen it paired with alone, open in this sign-in
// (myScreen; lib/remote.js setPhoneLevel). Not on a phone's list: a phone never sets its own.
app.post('/api/car/remotes/level', (req, res) => { const b = req.body || {}; res.json({ level: remote.setPhoneLevel(myScreen(req), req.who.uid, str(b.id, 40), str(b.level, 10)) }); });
// The car finished something: what's next in the shared queue (and take it off).
app.post('/api/car/queue/next', wrap(async (req, res) => { res.json({ next: remote.queueNext(myScreen(req)) }); }));
app.post('/api/car/queue', wrap(async (req, res) => {
  const b = req.body || {};
  res.json({ queue: remote.queueOp(myScreen(req), null, b) }); // (a following screen adds to its main screen's at Choose only: /api/car/front)
}));

// ---- Watch along: the vehicle's side (lib/watch.js) -------------------------------------------------
// A code for this screen (single use, two minutes; asked for afresh each time the sheet's Watch along side is shown).
app.post('/api/car/watch-code', wrap(async (req, res) => {
  // ("Allow": Watch unless Control or Choose is chosen. For this screen, from this screen: a device of a following screen
  // acts at Watch while it follows, at Control at most on its own, watch.levelNow, so a code never hands out more than that.)
  const p = watch.createCode(myScreen(req), req.who, str((req.body || {}).level, 10));
  const url = `${origin(req)}/watch#c=${p.code}`;
  const qr = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } });
  res.json({ ...p, url, host: hostOf(req), qr });
}));
// This person's devices (Settings → Devices; `car`: only those joined from that screen), and removing one, or all of a screen's.
app.get('/api/car/watchers', (req, res) => res.json({ devices: watch.listFor(req.who.uid, str(req.query.car, 64)) })); // (a filter only, as /api/car/remotes)
app.post('/api/car/watchers/remove', wrap(async (req, res) => {
  const b = req.body || {};
  if (b.all) return res.json({ removed: watch.removeAllOf(req.who.uid, myScreen(req)) });
  const d = myDevice(req, str(b.id, 40), { fromMain: true });
  watch.remove(d.id);
  res.json({ removed: 1 });
}));
// What one of this person's devices may do on the screen it watches (Watch, Control or Choose): the player's list, Settings →
// Devices, on the screen it joined from (myDevice).
app.post('/api/car/watchers/level', (req, res) => { const b = req.body || {}; myDevice(req, str(b.id, 40)); res.json({ level: watch.setLevel(req.who.uid, str(b.id, 40), str(b.level, 10)) }); });
// Which one is that (the device shows its name for a moment), and renaming one: the same person's devices only.
app.post('/api/car/watchers/point', (req, res) => { myDevice(req, str((req.body || {}).id, 40), { fromMain: true }); watch.point(req.who.uid, str((req.body || {}).id, 40)); res.status(204).end(); });
app.post('/api/car/watchers/name', (req, res) => { const b = req.body || {}; myDevice(req, str(b.id, 40), { fromMain: true }); res.json({ name: watch.setName(req.who.uid, str(b.id, 40), str(b.name, 200)) }); });

// ---- Watch along: the device's side. Only these routes, and only with its cookie (the gate above, watch.allowed). -------
app.get('/api/watch/session', (req, res) => {
  watch.refresh(req, res); // (used: its 30 days start again)
  res.set('Cache-Control', 'no-store').json({ ok: true, name: req.watcher.name, version: `${VERSION} (${BUILD})` });
});
app.get('/api/watch/events', (req, res) => watch.events(req, res, req.watcher));
app.get('/api/watch/clock', (req, res) => { res.set('Cache-Control', 'no-store'); res.json({ now: Date.now() }); });
// The front's own stream from the splitter (lib/mirror.js), as a following rear screen has it: one conversion for everyone.
// Each device reads at its own pace; one that falls behind what is kept is cut off and asks again where the front is.
// A film's sound is in that same stream (the device decodes it once its slider is touched). A song's (`kind=audio`, for the
// same slider): the song its screen plays now, named by the key the device was told (watch.soundOf), never by an id; its
// stream is the main screen's own in the splitter, as a following screen has it (/api/car/mirror kind=audio), waited for a
// few seconds (a Spotify song's comes with its first sound) while the device is still joined and that song still plays.
app.get('/api/watch/mirror', wrap(async (req, res) => {
  const d = req.watcher;
  if (req.query.kind === 'audio') {
    const key = str(req.query.key, 40), { lead, item } = watch.soundOf(d, key), still = () => watch.soundStill(d, lead, key);
    let gone = false;
    res.once('close', () => { gone = true; });
    const at = await mirror.soon(lead, Number(req.query.t) || 0, { audio: true, item }, 6000, () => gone || !still());
    if (gone) return;
    if (!still()) return res.status(409).json({ error: 'Another song is playing', code: 'OTHER_TITLE' });
    if (!at) return res.status(409).json({ error: 'The main screen’s stream doesn’t hold that moment', code: 'NOT_HELD' });
    watch.track(d, res); // (cut at once when the device is removed)
    return mirror.serve(at, req, res);
  }
  const t = watch.targetOf(d);
  if (!t || t.state.view !== 'player') return res.status(409).json({ error: 'Nothing is playing', code: 'NOT_PLAYING' });
  if (t.state.sk === 'multi') { let gone = false; res.once('close', () => { gone = true; }); return viewRead(t.lead, req, res, () => gone, () => watch.track(d, res)); } // (a multi-view: viewRead)
  const at = mirror.find(t.lead, Number(req.query.t) || 0);
  if (!at) return res.status(409).json({ error: 'The main screen’s stream doesn’t hold that moment', code: 'NOT_HELD' });
  watch.track(d, res);
  mirror.serve(at, req, res);
}));
app.get('/api/watch/art', wrap(async (req, res) => watchArt(req.watcher, req, res)));
// A multi-view the main screen plays: its state as a device has it (lib/multiview.js guestStateOf: titles and times, no ids,
// sources or pictures), as it changes or once (?once=1), as a following screen's (/api/car/mirror/view). Cut when it is removed.
app.get('/api/watch/view', wrap(async (req, res) => {
  const d = req.watcher, t = watch.targetOf(d), v = t && viewPlayed(t.lead);
  if (!v || v.uid !== d.who.uid) return res.status(409).json({ error: 'Nothing is playing', code: 'NOT_PLAYING' });
  viewEvents(v, req, res, multiview.guestStateOf, (r) => watch.track(d, r));
}));
// The subtitles of what the front plays, one of its own tracks; ?from=: the stretch the main screen asks for (watch.subsAsk).
app.get('/api/watch/subs/:sub', wrap(async (req, res) => {
  const a = watch.subsAsk(req.watcher, req.params.sub, req.query.from, SUB_WINDOW);
  if (!a) return res.status(404).json({ error: 'No such subtitles' });
  const job = sources.subtitle(a.sk, a.id, a.sub, a.win);
  const out = await Promise.race([job.then(v => ({ v }), err => ({ err })), new Promise(r => setTimeout(r, 20000, null))]);
  if (!out) { job.catch(() => {}); return res.status(202).json({ pending: true }); }
  if (out.err) return subsRefused(req, res, out.err);
  res.set('Content-Type', 'text/vtt; charset=utf-8').set('Cache-Control', 'private, max-age=3600').send(out.v);
}));
// A command to the main screen it watches: at Control, play or pause, skip, seek and stop (its film or music), checked
// against the device's level on every one (watch.command, remote.fromWatcher); at Watch, refused.
app.post('/api/watch/cmd', (req, res) => { watch.command(req.watcher, req.body); res.status(204).end(); });
app.post('/api/watch/leave', (req, res) => { watch.remove(req.watcher.id); res.clearCookie(watch.COOKIE, { path: '/' }); res.json({ ok: true }); });

app.post('/api/pair', wrap(async (req, res) => {
  const only = ['tv', 'stremio'].find(k => k === (req.body || {}).for);
  if (req.who.role === 'friend' && !only) return res.status(403).json({ error: 'That’s only for the owner', code: 'FRIEND_DENIED' });
  const p = pairing.create();
  if (only) pairing.set(p.code, { data: { only, who: { ...req.who } } }); // (Live TV and Stremio's add-ons are each person's own: the phone adds them as whoever made the code)
  const page = (req.body || {}).for === 'psn' ? 'psn.html' : 'connect.html';
  const url = `${origin(req)}/${page}#c=${p.code}${only ? `&t=${only === 'tv' ? 'iptv' : only}` : ''}`; // (the phone opens on that form)
  const qr = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } });
  res.json({ code: p.code, pretty: p.pretty, expiresIn: p.expiresIn, url, host: hostOf(req), qr });
}));
app.get('/api/pair/:code/status', (req, res) => {
  let p = pairing.tooManyMisses(ipOf(req)) ? null : pairing.get(req.params.code);
  // Only the vehicle the code was made on asks how it is going: a code for one person's own sign-in answers that person, any other the owner.
  const whose = p && p.data ? (p.data.who ? p.data.who.uid : p.data.uid) : undefined;
  if (p && (whose !== undefined ? String(whose) !== String(req.who.uid) : req.who.role === 'friend')) p = null;
  if (!p) { pairing.miss(ipOf(req)); return res.json({ state: 'expired' }); }
  res.json({ state: p.state, message: p.message, sourceId: p.sourceId, sourceName: p.sourceName, where: p.where });
});

// Linking Plex from the car itself (plex.tv/link) still works too.
app.post('/api/plex/link', wrap(async (req, res) => res.json(await plex.startLink())));
app.get('/api/plex/link/:id', wrap(async (req, res) => res.json(await plex.checkLink(req.params.id))));

// ---- People (Settings → People): the owner's signed-in screens; friends are below ------------
// Only the owner uses the owner's services: nobody is added here (the list Settings → Access once kept is retired,
// identity.retireSaved). Everyone else is a friend, who signs in to each service themselves.

// What is known of a signed-in screen: what its browser says it is, and, once its page has reported (POST
// /api/vehicle), front or rear, its size and whether it is on now. A Tesla's browser doesn't say which model.
const screenOf = (x) => { const v = (x.car && (config.get().vehicles || {})[x.car]) || null; return { id: x.id, sid: log.screenId(x.car), device: x.device || 'Browser', role: v ? v.role : '', size: v ? (/^[0-9]+[x×][0-9]+/.exec(String(v.screen || '')) || [''])[0].replace('x', '×') : '', created: x.created, seen: x.seen || x.created, online: !!x.car && remote.screenOnline(x.car), current: !!x.current }; };
const friendsOut = async () => { const r = await friends.list(); for (const f of r.friends) f.carList = (f.carList || []).map(screenOf); return r; };
app.get('/api/access', (req, res) => {
  const groups = new Map();
  for (const x of auth.listSessions(auth.sessionOf(req))) { if (!groups.has(x.user)) groups.set(x.user, []); groups.get(x.user).push(screenOf(x)); }
  res.json({ owners: [...groups].map(([name, screens]) => ({ name, you: screens.some(c => c.current), screens: screens.sort((a, b) => b.current - a.current || b.online - a.online || b.seen - a.seen) })).sort((a, b) => b.you - a.you),
    usage: friends.usage('owner'), accessCode: auth.accessCodeEnabled() });
});
app.post('/api/access/revoke', wrap(async (req, res) => {
  const s = auth.byId(String((req.body || {}).id || ''));
  if (s) { auth.revoke(s.id); freeCars(s); }
  res.json({ ok: true });
}));

// ---- Friends (the owner's side) ---------------------------------------------------

friends.setLastSeen(auth.seenAt);
// Things the owner hears about outside TesFlix, if a webhook is set (lib/notify.js).
const tell = (n, opts) => notify.event({ icon: settings.publicUrl ? `${settings.publicUrl}/icon-192.png` : '', ...n, link: settings.publicUrl ? `${settings.publicUrl}/${n.page || ''}` : '' }, opts);
friends.setOnRequest((f) => tell({
  kind: 'friend', title: 'Someone wants to use TesFlix', page: '#/settings/people',
  message: 'Someone signed in and is waiting. Open Settings → People to approve or decline.',
  fields: [notify.names() && ['Who', f.title || f.username]],
}));
// A car signed in (a new sign-in, not a car coming back).
const carSignedIn = (label, friend) => tell({
  kind: 'car', title: 'A vehicle signed in', page: '#/settings/people',
  message: friend ? 'A friend’s vehicle is now signed in. You can sign it out in Settings → People.' : 'A vehicle is now signed in to your TesFlix. If that wasn’t you, sign it out in Settings → People.',
  fields: [['Account', friend ? 'A friend' : 'Yours'], notify.names() && ['Who', label]],
}, { key: `${friend ? 'f' : 'o'}|${label}`, every: 60e3 });
plex.setOnUnlinked(() => tell({
  kind: 'source', title: 'Plex needs linking again', page: '#/settings/sources',
  message: 'Plex refused the saved sign-in, so nothing from Plex will play until it’s linked again in Settings.',
}, { key: 'plex', every: 24 * 3600e3 }));
// A friend switched off or declined: every sign-in of theirs goes, with the Live TV they added and their Chrome on
// the server. (Their Plex and YouTube sign-ins go in lib/friends.js.) Switched back on, they sign in to each again.
friends.setOnGone((uid) => {
  const steps = [['Spotify', () => spotify.signOut(uid)], ['Twitch', () => twitch.forget(uid)], ['YouTube', () => youtube.forget(uid)], ['YouTube TV', () => { ytv.forget(uid); ytvplay.forget(uid); }], ['Stremio', () => stremio.forget(uid)], ['Xbox', () => xbox.forget(uid)],
    ['GeForce NOW', () => gfn.forget(uid)], ['PlayStation', () => ps.forget(uid)], ['Netflix', () => netflix.forget(uid)], ['Amazon Prime Video', () => { prime.forget(uid); primeplay.forget(uid); }], ['Apple TV', () => appletv.forget(uid)], ...[...WEB.values()].map(s => [s.name, () => s.forget(uid)]), ['Live TV', () => sources.dropPerson(uid)], ['watch history', () => watchstate.forgetPerson(uid)], ['Plex Channels', () => plexlive.forget(uid)], ['Browser', () => devbrowse.forget(uid)], ['browser', () => browser.drop(uid)], ['notices', () => notices.forget(uid)], ['warm-ups', () => warm.forget(uid)], ['Scores', () => scores.forget(uid)]];
  for (const [name, fn] of steps) { try { fn(); } catch (err) { console.warn(`Forgetting a friend: ${name} failed (${err.message})`); } }
});
// A service ended someone's saved sign-in (lib/notices.js): their screens are told at once, and the owner, for their
// own, also gets the server's notification. Every service comes through here, a new one included.
spotify.setOnSignedOut((uid) => notices.ended(uid, 'spotify'));
youtube.setOnSignInEnded((uid) => notices.ended(uid, 'youtube'));
notices.setOnEnded((uid, id) => {
  remote.settingsChanged('', uid);
  if (uid !== 'owner') return;
  const name = (serviceOf(id) || {}).name || who.run(who.OWNER, () => sources.nameOf(id)) || id;
  tell({ kind: 'source', title: `${name} needs signing in again`, page: signInAt(id), // (the link opens its sign-in, as the vehicle's tip does)
    message: id === 'youtube' ? 'Google ended the saved YouTube sign-in. Search still works; your Home, subscriptions and history are back once you sign in again.' : `${name} ended the saved sign-in. Sign in again to use it.` }, { key: id, every: 24 * 3600e3 });
});
// Is this person signed in to that service (again)? Its notice goes when they are. A new service adds its line here.
const signedInTo = { spotify: () => spotify.signedIn(), youtube: () => youtube.signedIn(), twitch: () => twitch.signedIn(), ytv: () => ytv.signedIn(), stremio: () => stremio.signedIn(),
  netflix: () => netflix.kept(), prime: () => prime.signedIn(), appletv: () => appletv.kept(), xbox: () => xbox.signedIn(), gfn: () => gfn.signedIn(), psn: () => ps.psnSignedIn(), ...Object.fromEntries([...WEB.values()].map(s => [s.id, () => s.kept()])) };
// Sign-ins looked at ahead of time (lib/signins.js), each ending going through its service's own path above. A token kept
// here: the service's own renewal or "who am I" about once a day, for the people here in the last two weeks (Prime Video's
// is Amazon's device renewal). (Spotify's control player and GeForce NOW's own renewals are found at the point of use.)
// While a service's Chrome is up for something else: Apple TV's sign-in cookie, and Netflix asked from its tab if that
// is up and quiet.
const SIGNIN_CHECKS = {
  prime: { has: () => prime.on() && prime.signedIn(), run: () => prime.proveSignin() },
  youtube: { has: () => youtube.signedIn(), run: () => youtube.proveSignin() },
  ytv: { has: () => ytv.on() && ytv.signedIn(), run: () => ytv.proveSignin() },
  twitch: { has: () => twitch.signedIn(), run: () => twitch.proveSignin() },
  stremio: { has: () => stremio.signedIn(), run: () => stremio.proveSignin() },
  xbox: { has: () => xbox.signedIn(), run: () => xbox.proveSignin() },
  psn: { has: () => ps.psnSignedIn(), run: () => ps.proveSignin() },
};
// The people who used TesFlix lately: a vehicle of theirs seen in the last two weeks (a friend still let in).
const recentPeople = () => {
  const out = new Map();
  for (const s of config.get().sessions || []) {
    if (Date.now() - Math.max(s.seen || 0, auth.seenAt(s.id), s.created || 0) > signins.ACTIVE_MS) continue;
    const w = s.role === 'friend' ? { role: 'friend', uid: String(s.uid) } : { role: 'owner', uid: 'owner' };
    if (!friendGone(w)) out.set(w.uid, w);
  }
  return [...out.values()];
};
signins.cookieRule('appletv', { host: 'tv.apple.com', names: ['media-user-token'], has: (uid) => appletv.on() && appletv.keptBy(uid), ended: (uid) => appletv.endedBy(uid) }); // (Apple's own sign-in token for tv.apple.com, seen in a signed-in profile 2026-12-08; a visitor has none)
signins.pageRule('netflix', { has: (uid) => netflix.enabled() && netflix.keptBy(uid), ask: (uid) => netflix.proveSignin(uid), ended: (uid) => netflix.endedBy(uid) }); // (its cookie is kept for a visitor too)
browser.setOnRunning((uid, read, name, made) => signins.lookCookies(uid, read, Date.now(), name, made)); // (each service's Chrome, its own sign-in)
update.setOnNewer((latest, running) => tell({
  kind: 'update', title: 'A TesFlix update is out', page: '#/settings/about',
  message: 'Update the container when it suits you.', fields: [['New build', latest], ['Running', running]],
}, { key: latest }));
pairing.setOnLimit((what) => tell({
  kind: 'codes', title: 'A lot of wrong sign-in codes', page: '#/settings/diagnostics',
  message: what === 'everyone' ? 'Wrong codes are coming from many addresses, so every code is slowed down for now. Nobody got in.' : 'One network sent 10 wrong codes and is blocked for 10 minutes. Nobody got in.',
}, { key: what, every: 3600e3 }));
app.post('/api/diag/notify-test', wrap(async (req, res) => {
  const why = await notify.send({ title: 'TesFlix can reach you', message: 'This is a test. Real messages look like this one.', fields: [['Sent for', notify.events().map(k => notify.KINDS[k].label).join(', ')]], link: settings.publicUrl ? `${settings.publicUrl}/#/settings/diagnostics` : '', icon: settings.publicUrl ? `${settings.publicUrl}/icon-192.png` : '' });
  if (why) throw Object.assign(new Error(`It didn’t send: ${why}`), { status: 502 });
  res.json({ ok: true });
}));
app.get('/api/friends', wrap(async (req, res) => res.json(await friendsOut())));
app.post('/api/friends/:id', wrap(async (req, res) => {
  const on = !!(req.body || {}).on;
  const uid = friends.setOn(req.params.id, on);
  if (!on && uid) remote.forgetCarsOf(uid); // their cars' phones go too
  res.json(await friendsOut());
}));
app.post('/api/friends/:id/cars/:sid/signout', wrap(async (req, res) => {
  const s = friends.signOutCar(req.params.id, req.params.sid);
  freeCars(s);
  res.json(await friendsOut());
}));
app.post('/api/friends/:id/decline', wrap(async (req, res) => { friends.decline(req.params.id); remote.forgetCarsOf(req.params.id); res.json(await friendsOut()); }));

// ---- Plex Home profiles (Select User) -----------------------------------------

const needCar = (req) => { if (!req.carSession) throw Object.assign(new Error('Only the vehicle can do that.'), { status: 403 }); return req.carSession; };
const avatar = (u) => u ? '/api/avatar?u=' + encodeURIComponent(u) : '';
app.get('/api/profiles', wrap(async (req, res) => {
  const s = needCar(req);
  let list = [];
  try { list = await plex.profiles(who.make(req.who.role, req.who.uid, null)); } catch {}
  res.json({ profiles: list.map(p => ({ ...p, thumb: avatar(p.thumb) })), current: s.profile || null, chosen: !!s.profileChosen, ask: !!s.profileAsk });
}));
app.post('/api/profiles/ask', wrap(async (req, res) => {
  const s = needCar(req);
  auth.setProfileAsk(s.id, !!(req.body || {}).ask);
  res.json({ ok: true, ask: !!(req.body || {}).ask });
}));
app.post('/api/profiles/switch', wrap(async (req, res) => {
  const s = needCar(req);
  const { id, pin } = req.body || {};
  const base = who.make(req.who.role, req.who.uid, null);
  const list = await plex.profiles(base);
  const p = list.find(x => x.uuid === String(id));
  if (!p) return res.status(404).json({ error: 'That profile isn’t on this Plex account any more.' });
  if (p.protected && !/^\d{4}$/.test(String(pin || ''))) return res.status(403).json({ error: 'Enter the PIN', code: 'PIN' });
  // Plex checks the PIN; the account's own profile keeps the account's token.
  const token = p.protected || !p.admin ? await plex.switchProfile(p.uuid, p.protected ? String(pin) : '', base) : null;
  if (p.admin) auth.setProfile(s.id, null);
  else {
    const saved = { token, title: p.title, thumb: p.thumb };
    if (req.who.role === 'friend') friends.saveProfile(req.who.uid, p.uuid, saved);
    else config.update({ plexProfiles: { ...(config.get().plexProfiles || {}), [p.uuid]: saved } });
    plex.forgetAccount(who.make(req.who.role, req.who.uid, p.uuid).key);
    auth.setProfile(s.id, p.uuid);
  }
  res.json({ ok: true, profile: p.admin ? null : p.uuid });
}));
// Plex profile pictures come from plex.tv; the car loads them through us.
app.get('/api/avatar', wrap(async (req, res) => {
  let u;
  try { u = new URL(String(req.query.u || '')); } catch { return res.status(400).end(); }
  if (u.protocol !== 'https:' || !(u.hostname === 'plex.tv' || u.hostname.endsWith('.plex.tv'))) return res.status(400).end();
  const r = await fetch(u, { signal: AbortSignal.timeout(10000) });
  const type = r.headers.get('content-type') || '';
  if (!r.ok || !/^image\//.test(type)) return res.status(404).end();
  res.set('Content-Type', type);
  res.set('Cache-Control', 'private, max-age=86400');
  res.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
  res.send(Buffer.from(await r.arrayBuffer()));
}));

// ---- YouTube ------------------------------------------------------------------

app.get('/api/yt/status', wrap(async (req, res) => res.json({ enabled: youtube.enabled(), signedIn: youtube.signedIn(), account: youtube.account() })));
app.post('/api/yt/signin', wrap(async (req, res) => {
  const r = await youtube.startSignIn();
  const qr = await QRCode.toString(r.url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } });
  res.json({ ...r, qr });
}));
app.get('/api/yt/signin', (req, res) => res.json(youtube.signInStatus()));
app.post('/api/yt/signout', wrap(async (req, res) => { await youtube.signOut(); res.json({ ok: true }); }));

// ---- One player a service (lib/players.js) ------------------------------------------------------------------------
// Each service played in a hidden Chrome has the person's Chrome of its own. Starting one takes it for the screen that
// asks, unless another of the person's screens is playing that service, or the person's services all are with no room for
// one more: then 409 IN_USE (the page asks first, POST /api/car/take with `over`); other people's filling the server, 503. The screen is the one a request names: a POST's X-TC-Car, a stream's `car`, the person's own.
// (A screen of this sign-in's: boundTo. Another sign-in of the account naming the main screen is no screen here, so it is asked
// about the main screen's service, and can't act on it, as any other screen of the person: not that screen itself.)
const playerScreen = (req) => { const id = String(req.get('x-tc-car') || req.query.car || '').slice(0, 64), w = id && remote.carWhoOf(id); return w && req.who && String(w.uid) === String(req.who.uid) && boundTo(req, id) ? id : ''; };
// (A tile of a multi-view still leaving that service, its page being put back, is waited for first: lib/multiview/screen.js.)
const afterTiles = (req, sk, fn) => { const p = req.who && multiview.leavingOf(req.who.uid, sk); if (!p) return fn(); p.then(fn, fn); };
const takes = (skOf) => (req, res, next) => {
  const sk = skOf(req);
  if (!players.isOne(sk)) return next();
  afterTiles(req, sk, () => {
    const car = playerScreen(req);
    try { players.claim(req.who, car, sk, { title: str((req.body || {}).title, 200) }); } catch (err) { return answerError(req, res, err); }
    res.on('finish', () => { if (res.statusCode >= 400) players.failed(req.who, car, sk); }); // (it didn't start: nothing holds it)
    next();
  });
};
// Acting on one (pause, seek, subtitles, leave, close, release) is for the screen that has it: from any other (one that just
// lost it and is closing its player) it is answered as done, and nothing is done.
const acts = (skOf) => (req, res, next) => (players.mayAct(req.who, playerScreen(req), skOf(req)) ? next() : res.json({ ok: true, moved: true }));
players.setStandIn(settings.testSource); // (the built-in test stream, which exists only with TEST_SOURCE=1, counts as one of them: a stand-in for testing this)
const svcOfPath = (req) => (req.params && req.params.svc) || String(req.path).split('/')[2] || '';
app.post(['/api/netflix/open', '/api/prime/open', '/api/appletv/open', '/api/ytv/open', '/api/web/:svc/open'], takes(svcOfPath));
// A service really opened by the person (its Home, or one of its titles): lib/warm.js warms the ones they used last first.
const usedNow = (req, res, next) => { warm.used(req.who, svcOfPath(req)); next(); };
app.get(['/api/netflix/home', '/api/prime/home', '/api/appletv/home', '/api/web/:svc/home'], usedNow);
app.post(['/api/netflix/open', '/api/prime/open', '/api/appletv/open', '/api/web/:svc/open'], usedNow);
// What lib/warm.js may warm: each service's own "signed in" note, and the same Home read as its route. Spotify and YouTube TV
// aren't here: their catalogues aren't read in their Chrome, which starts only to play.
warm.setup({
  held: (uid, sk) => !!players.holding(uid, sk),
  services: [
    { id: 'netflix', name: 'Netflix', signedIn: () => netflix.enabled() && netflix.kept(), read: () => netflix.home('home') },
    { id: 'prime', name: 'Prime Video', signedIn: () => prime.enabled(), read: () => primeplay.browse('home') },
    { id: 'appletv', name: 'Apple TV', signedIn: () => appletv.on() && appletv.kept(), read: () => appletv.browse() },
    ...[...WEB.values()].map(s => ({ id: s.id, name: s.name, signedIn: () => s.enabled() && s.kept(), read: () => s.home('home') })),
  ],
});
app.get('/api/stream/:sk/:id', takes((req) => req.params.sk));
app.get('/api/stream/test', takes(() => 'test'));
app.post(['/api/netflix/:act', '/api/web/:svc/:act'], (req, res, next) => (['leave', 'close', 'control', 'seek', 'subs'].includes(req.params.act) ? acts(svcOfPath)(req, res, next) : next()));
app.post(['/api/prime/:act', '/api/appletv/:act', '/api/ytv/:act'], (req, res, next) => (['leave', 'control', 'seek', 'subs'].includes(req.params.act) ? acts(svcOfPath)(req, res, next) : next()));
app.post('/api/spotify/:act', (req, res, next) => (['seek', 'speed', 'picture', 'release'].includes(req.params.act) ? acts(() => 'spotify')(req, res, next) : next()));
// Starting a sign-in that brings the service's own page up (Apple TV's dialog, a service's sign-in page on the screen): a
// claim as playing is (`signin`; the page asks first, POST /api/car/take). Its live page is refused otherwise (the upgrade).
const signs = (skOf) => (req, res, next) => {
  const sk = skOf(req);
  if (!players.isOne(sk)) return next();
  const car = playerScreen(req);
  try { players.claim(req.who, car, sk, { signin: true, over: (req.body || {}).over }); } catch (err) { return answerError(req, res, err); }
  res.on('finish', () => { if (res.statusCode >= 400) players.done(req.who, car, sk); }); // (it didn't start: nothing holds it)
  next();
};
app.post(['/api/appletv/signin', '/api/web/:svc/to-signin'], signs(svcOfPath));
// A phone signing in by a screen's code (Netflix, Disney+, …): the same claim, for the screen that showed the code, asked on
// the phone ({state: 'busy', inUse}; it asks again with `over`). null when it may go on.
function phoneSigns(p, sk, over) {
  try { players.claim(p.data.who, p.data.car || '', sk, { signin: true, over }); return null; }
  catch (err) { if (err.code === 'IN_USE' && err.inUse) return { state: 'busy', inUse: err.inUse }; throw err; }
}
// A screen about to play one: {ok} when it may; else 409 IN_USE with what plays where ({sk, svc, screen, title, n, here},
// `locked` for a following screen below Choose). `over` (that answer's n) takes it; `auto` (Up Next going on by itself) never does.
// `signin`: about to sign in on the service's own page. `everyone`: a following screen at Choose playing it for everyone:
// taken for its main screen (which plays it), asked on the following screen.
app.post('/api/car/take', wrap(async (req, res) => {
  const b = req.body || {}, sk = str(b.sk, 40), o = { over: b.over, auto: b.auto === true, title: str(b.title, 200), signin: b.signin === true };
  await multiview.leavingOf(req.who.uid, sk); // (a tile of the multi-view this screen just closed, still leaving it)
  if (b.everyone !== true) { // (the screen itself: never one another sign-in has, to play over its question or a following screen's lock)
    if (!boundTo(req, String(req.query.car || b.car || ''))) throw Object.assign(new Error('Only that screen can do that.'), { status: 403, code: 'NOT_THIS_SCREEN' });
    return res.json(players.claim(req.who, carOf(req), sk, o));
  }
  const fid = myScreen(req), main = remote.frontOf(fid); // (its own level there: a screen this sign-in has open, not another follower's)
  if (!main || !remote.screenOnline(main)) throw Object.assign(new Error('The main screen isn’t on.'), { status: 409, code: 'NO_FRONT' });
  if (!remote.mayFollow(main, fid) || remote.levelOf(main, fid) !== 'choose') throw Object.assign(new Error(`${remote.nameOf(main)} has the controls.`), { status: 403, code: 'REAR_LOCKED' }); // (as remote.fromRear)
  res.json(players.claim(req.who, main, sk, { over: o.over, title: o.title, by: fid }));
}));

// A title's page, for a follower browsing to choose: what the page shows, each field named here. Its sound tracks, versions and
// markers are the player's, and nothing plays there. Only a library's titles and music: another service's answers what plays now.
// (Ahead of every service's own address for an item, which would answer first.)
const CHOOSER_ITEM_KINDS = new Set(['plex', 'jellyfin', 'stremio', 'spotify', 'ytmusic']);
const CHOOSER_ITEM = ['sk', 'id', 'type', 'title', 'year', 'duration', 'viewOffset', 'watched', 'unwatched', 'leafCount', 'viewedLeafCount', 'thumb', 'poster', 'art', 'bg', 'logo', 'cover', 'hero',
  'summary', 'contentRating', 'genres', 'resolution', 'grandparent', 'parent', 'parentIndex', 'index', 'showId', 'artist', 'artistId', 'album', 'albumId', 'subtitle'];
app.use('/api/src/:sk/item/:id', (req, res, next) => {
  if (!req.chooser) return next();
  wrap(async () => {
    const s = sources.all().find(x => x.id === req.params.sk);
    if (!s || !CHOOSER_ITEM_KINDS.has(s.kind)) return res.status(403).json({ error: 'Only the vehicle can do that.', code: 'REMOTE_DENIED' });
    const m = await sources.item(s.id, req.params.id);
    res.json(Object.fromEntries(CHOOSER_ITEM.filter(k => m[k] !== undefined).map(k => [k, m[k]])));
  })(req, res);
});
// ---- YouTube TV (lib/youtubetv.js): each person's own account, signed in with a code as its TV app is. ----
app.get('/api/ytv/status', (req, res) => res.json({ signedIn: ytv.signedIn(), plan: ytv.plan(), on: ytv.enabled(), account: ytv.account() }));
app.post('/api/ytv/signin', wrap(async (req, res) => {
  const r = await ytv.startSignIn();
  const qr = await QRCode.toString(r.url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } });
  res.json({ ...r, qr });
}));
app.get('/api/ytv/signin', wrap(async (req, res) => res.json(await ytv.signInStatus())));
app.post('/api/ytv/signout', wrap(async (req, res) => { ytv.signOut(); await ytvplay.signOut().catch(() => {}); res.json({ ok: true }); }));
const ytvOn = (fn) => wrap(async (req, res) => { if (!ytv.enabled()) return res.status(404).json({ error: ytv.signedIn() ? 'This Google account has no YouTube TV plan' : 'Sign in to YouTube TV first', code: 'NO_SOURCE' }); res.json(await fn(req)); });
// The guide a day at a time (0 is from now; YouTube TV's own goes a week ahead). What a programme is about and its picture
// are left out but for what is on now: the whole day for every channel is asked for at once.
app.get('/api/ytv/guide', ytvOn(async (req) => {
  const g = await ytv.guide(Number(req.query.day) || 0), now = Date.now();
  return { day: g.day, days: g.days, begin: g.begin, end: g.end, now, more: g.day < g.days - 1,
    rows: g.rows.map(r => ({ id: r.id, name: r.name, logo: r.logo, mark: r.mark, play: r.play, airs: r.airs.map(a => { const on = a.b <= now && a.e > now; return { t: a.t, b: a.b, e: a.e, kind: a.kind, pic: on ? a.pic : undefined, play: on && !a.locked ? a.play || r.play : undefined, locked: a.locked }; }) })) };
}));
app.get('/api/ytv/home', ytvOn(() => ytv.home()));
// Playing (lib/ytvplay.js): YouTube TV's own TV app plays the channel in the person's hidden Chrome, signed in with the same code.
app.get('/api/ytv/play', ytvOn(() => ytvplay.status()));
app.post('/api/ytv/open', ytvOn((req) => ytvplay.open(str((req.body || {}).id, 24))));
app.post('/api/ytv/leave', ytvOn(() => { ytvplay.leave(); return { ok: true }; }));
app.get('/api/src/ytv/item/:id', ytvOn(async (req) => { const from = await ytvplay.from().catch(() => 0); const at = Math.max(0, Number(req.query.at) || 0), t = ytv.titleOf(String(req.params.id), at) || {}, when = at || Date.now(), on = t.b <= when && t.e > when; return { from, guided: true, prog: on ? { b: t.b, e: t.e } : null /* (the programme's own start and end: the player's bar is the programme) */, next: on && t.next || null, type: 'movie', title: t.title || 'YouTube TV', station: t.channel || '', live: true, duration: 0, viewOffset: 0, thumb: t.pic || '', art: t.pic || '' }; }));
app.get('/api/src/ytv/next/:id', (req, res) => res.json({ next: null }));
app.post('/api/src/ytv/progress', (req, res) => res.status(204).end());
app.get('/api/ytv/category', ytvOn((req) => ytv.category(str(req.query.p, 200))));
app.get('/api/ytv/library', ytvOn(() => ytv.library()));

// ---- Amazon Prime Video (lib/prime.js, lib/primeplay.js): each person's own (Linux; listed by default, off with PRIMEVIDEO=0). ----
// Every route here is 404 while prime.on() is false, so the whole service is invisible and inert then.
const primeOn = (fn) => wrap(async (req, res) => { if (!prime.on()) return res.status(404).json({ error: 'Amazon Prime Video is not enabled on this server' }); return res.json(await fn(req)); });
// Ask Amazon for a code; the person approves it at amazon.com/code. The QR code opens that page with the code already
// filled in (cbl-code, as the codes on Amazon's own devices do); the code is still shown, to type if it isn't.
app.post('/api/prime/signin', primeOn(async () => {
  const r = await prime.startSignin();
  const qr = await QRCode.toString(`${r.url}?cbl-code=${encodeURIComponent(r.code)}`, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } });
  return { ...r, qr };
}));
app.get('/api/prime/signin', primeOn(() => prime.pollSignin()));    // poll until it is approved
app.get('/api/prime/status', primeOn(async () => ({ on: prime.on(), signedIn: prime.signedIn(), account: prime.account(), ...(await primeplay.status()) })));
app.post('/api/prime/signout', primeOn(async () => { prime.signOut(); await primeplay.signOut().catch(() => {}); return { ok: true }; }));
app.post('/api/prime/open', primeOn((req) => primeplay.open(str((req.body || {}).id, 40), str((req.body || {}).title, 200), str((req.body || {}).station, 120), !!(req.body || {}).onAir))); // play one title (from the person's own place in it), live event or live channel; answers with the resolution
app.get('/api/prime/home', primeOn((req) => primeplay.browse(str(req.query.tab, 8))));    // a page (home | movie | tv | sports | news | live): featured titles and its first rows; Live TV's with its guide
app.get('/api/prime/more', primeOn((req) => primeplay.more(str(req.query.tab, 8), Number(req.query.page) || 2))); // its next rows, a part at a time as it is scrolled
app.get('/api/prime/row', primeOn((req) => primeplay.row(str(req.query.id, 40), Number(req.query.page) || 1))); // one row's own page (See more), a part at a time
app.get('/api/prime/guide', primeOn((req) => primeplay.guide(str(req.query.chip, 40), Number(req.query.page) || 1))); // Live TV's guide for one category chip, a part at a time
app.get('/api/prime/search', primeOn((req) => primeplay.search(str(req.query.q, 120))));   // titles for the words typed
// (relay: a title played on the server and passed on as it plays. timing: a film's length and place, for its time bar; a channel is live, with no scrubber. top: the tallest picture it comes at.
//  A live channel or event also says what is on at `at` (ms), as YouTube TV's does: guided, prog {b, e}, next {t, b, e}.)
app.get('/api/src/prime/item/:id', primeOn(async (req) => ({ type: 'movie', title: 'Amazon Prime Video', relay: true, top: primeplay.TOP, ...(await primeplay.timing(req.params.id)), quality: prime.quality(), ...primeplay.info(req.params.id, Number(req.query.at) || 0) })));
app.post('/api/prime/seek', primeOn((req) => primeplay.seek(str((req.body || {}).id, 40), (req.body || {}).t))); // move the title playing (the vehicle's player's time bar)
app.post('/api/prime/control', primeOn((req) => primeplay.control(str((req.body || {}).id, 40), !!(req.body || {}).play))); // play or pause it
app.get('/api/prime/playing', primeOn(() => primeplay.finished())); // whether the title has finished, as its recording ends
app.get('/api/prime/subs', primeOn((req) => primeplay.subs(str(req.query.id, 40), req.query.fresh === '1'))); // its own subtitles and audio languages
app.post('/api/prime/subs', primeOn((req) => primeplay.setSubs(str((req.body || {}).id, 40), str((req.body || {}).kind, 8), str((req.body || {}).track, 200))));

// ---- Apple TV (lib/appletv.js): each person's own, in their own Chrome on the server (Linux; listed by default, off with APPLETV=0). ----
// Every route here is 404 while appletv.on() is false, so the whole service is invisible and inert then. A friend may
// use their own (lib/friends.js), as Netflix and Prime Video; /api/appletv/first is the owner's, for trying a title.
const appletvOn = (fn) => wrap(async (req, res) => { if (!appletv.on()) return res.status(404).json({ error: 'Apple TV is not enabled on this server' }); return res.json(await fn(req)); });
app.get('/api/appletv/status', appletvOn(() => appletv.status()));
app.get('/api/appletv/check', appletvOn(() => appletv.check()));       // signed in or not, found out (the tab is started for it)
app.post('/api/appletv/signin', appletvOn(() => appletv.signin()));   // Apple TV's page up in the person's tab, for the live picture (/api/appletv/view)
// Signing in on TesFlix's own form: a code for this person and this screen, which the QR code on the vehicle carries to a
// phone (web.html), or which this screen uses itself when it has a keyboard of its own (/api/appletv/signin/:code, above).
app.post('/api/appletv/pair', appletvOn(async (req) => {
  if (!appletv.available()) throw Object.assign(new Error(appletv.whyNot()), { status: 404 });
  const p = pairing.create();
  pairing.set(p.code, { data: { only: 'appletv', who: { ...req.who }, car: playerScreen(req) } }); // (car: the screen its sign-in is for, lib/players.js)
  const url = `${origin(req)}/web.html#s=appletv&c=${p.code}`;
  const qr = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } });
  return { code: p.code, pretty: p.pretty, expiresIn: p.expiresIn, url, qr };
}));
app.post('/api/appletv/signout', appletvOn(async () => { await appletv.signOut(); return { ok: true }; }));
app.get('/api/appletv/first', appletvOn(() => appletv.first()));      // the address of a title to try
app.get('/api/appletv/home', appletvOn((req) => appletv.browse(false, { upNext: req.query.upnext === '1' }))); // Apple TV's own page: its featured titles, rows and Continue Watching (upnext=1: Continue Watching alone, once read)
app.get('/api/appletv/row', appletvOn((req) => appletv.row(str(req.query.shelf, 120), str(req.query.next, 60)))); // the next titles of one row
app.get('/api/appletv/room', appletvOn((req) => appletv.room(str(req.query.id, 120)))); // one of Apple TV's collections, as titles
app.get('/api/appletv/search', appletvOn((req) => appletv.search(str(req.query.q, 120)))); // titles for the words typed
app.post('/api/appletv/open', appletvOn((req) => appletv.open(str((req.body || {}).id, 400), str((req.body || {}).title, 200)))); // play one title; answers with the resolution
app.post('/api/appletv/leave', appletvOn(() => { appletv.leave(); return { ok: true }; }));
// (Prime Video and Apple TV go on to the next episode by themselves, as Netflix does: the player's "next episode" has none of its own.)
app.get('/api/src/prime/next/:id', (req, res) => res.json({ next: null }));
app.get('/api/src/appletv/next/:id', (req, res) => res.json({ next: null }));
app.get('/api/src/appletv/item/:id', appletvOn(async (req) => ({ type: 'movie', title: 'Apple TV', relay: true, top: appletv.TOP, ...(await appletv.timing(req.params.id)), quality: appletv.quality(), ...appletv.info(req.params.id) })));
app.post('/api/appletv/seek', appletvOn((req) => appletv.seek(str((req.body || {}).id, 400), (req.body || {}).t))); // move the title playing (the vehicle's player's time bar)
app.post('/api/appletv/control', appletvOn((req) => appletv.control(str((req.body || {}).id, 400), !!(req.body || {}).play))); // play or pause it
app.get('/api/appletv/playing', appletvOn(() => appletv.finished())); // whether the title has finished, as its recording ends
app.get('/api/appletv/subs', appletvOn((req) => appletv.subs(str(req.query.id, 400), req.query.fresh === '1'))); // its own subtitles and audio languages
app.post('/api/appletv/subs', appletvOn((req) => appletv.setSubs(str((req.body || {}).id, 400), str((req.body || {}).kind, 8), str((req.body || {}).track, 200))));

// ---- Netflix (lib/netflix.js): each person's own, in their own Chrome on the server. ----
const ownerOnly = (req, res, next) => (req.who && req.who.role === 'owner' ? next() : res.status(403).json({ error: 'Not for friends yet.' }));
app.get('/api/netflix/status', wrap(async (req, res) => res.json(await netflix.status())));
// Signing in from a phone: the vehicle shows a QR code; the phone that scans it is let see and
// touch that person's Netflix (its sign-in page) for as long as the code lasts, and nothing else.
app.post('/api/netflix/pair', wrap(async (req, res) => {
  if (!netflix.available()) return res.status(404).json({ error: netflix.whyNot() });
  const p = pairing.create();
  pairing.set(p.code, { data: { only: 'netflix', who: { ...req.who }, car: playerScreen(req) } }); // (car: the screen its sign-in is for, lib/players.js)
  const url = `${origin(req)}/netflix.html#c=${p.code}`;
  const qr = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } });
  res.json({ code: p.code, pretty: p.pretty, expiresIn: p.expiresIn, url, qr });
}));
app.get('/api/netflix/playing', wrap(async (req, res) => res.json(await netflix.playing())));
app.post('/api/netflix/control', wrap(async (req, res) => { await netflix.playPause(!!(req.body || {}).play); res.json(await netflix.playing()); }));
app.get('/api/netflix/home', wrap(async (req, res) => res.json(await netflix.home(String(req.query.tab || 'home'), req.query.fresh === '1'))));
app.get('/api/netflix/more', wrap(async (req, res) => res.json(await netflix.more(String(req.query.tab || 'home').slice(0, 8), Number(req.query.page) || 2)))); // its next rows, a part at a time as it is scrolled
app.get('/api/netflix/search', wrap(async (req, res) => res.json(await netflix.search(String(req.query.q || '')))));
app.post('/api/netflix/profile', wrap(async (req, res) => res.json(await netflix.profile(String((req.body || {}).id || ''), (req.body || {}).pin == null ? '' : String((req.body || {}).pin))) /* (a profile's PIN goes to Netflix's page and is kept and logged nowhere) */));
app.get('/api/netflix/title/:id', wrap(async (req, res) => res.json(await netflix.title(String(req.params.id)))));
app.post('/api/netflix/open', wrap(async (req, res) => res.json(await netflix.open(String((req.body || {}).id || '')))));
app.post('/api/netflix/seek', wrap(async (req, res) => res.json(await netflix.seek((req.body || {}).t))));
// Its own subtitles and audio languages (lib/subtitles.js): what it offers, and choosing one ({kind: 'subs'|'audio', track}).
app.get('/api/netflix/subs', wrap(async (req, res) => res.json(await netflix.subs(req.query.fresh === '1'))));
app.post('/api/netflix/subs', wrap(async (req, res) => res.json(await netflix.setSubs(str((req.body || {}).kind, 8), str((req.body || {}).track, 200)))));
app.post('/api/netflix/leave', wrap(async (req, res) => { await netflix.leave(); res.json({ ok: true }); }));
app.post('/api/netflix/close', wrap(async (req, res) => { netflix.close(); res.json({ ok: true }); }));
app.post('/api/netflix/signout', wrap(async (req, res) => { await netflix.signOut(); res.json({ ok: true }); }));

// ---- The other services played the same way (lib/webservices.js): /api/web/<service>/… ----
const webOf = (req) => { const s = WEB.get(String(req.params.svc)); if (!s) throw Object.assign(new Error('That isn’t here any more.'), { status: 404 }); return s; };
app.get('/api/web/:svc/status', wrap(async (req, res) => res.json(await webOf(req).status())));
app.post('/api/web/:svc/to-signin', wrap(async (req, res) => { await webOf(req).toSignIn(); res.json({ ok: true }); }));
app.post('/api/web/:svc/pair', wrap(async (req, res) => {
  const s = webOf(req);
  if (!s.available()) return res.status(404).json({ error: s.whyNot() });
  const p = pairing.create();
  pairing.set(p.code, { data: { only: `web:${s.id}`, who: { ...req.who }, car: playerScreen(req) } }); // (car: the screen its sign-in is for, lib/players.js)
  const url = `${origin(req)}/web.html#s=${s.id}&c=${p.code}`;
  const qr = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } });
  res.json({ code: p.code, pretty: p.pretty, expiresIn: p.expiresIn, url, qr });
}));
app.get('/api/web/:svc/playing', wrap(async (req, res) => res.json(await webOf(req).playing())));
app.post('/api/web/:svc/control', wrap(async (req, res) => { const s = webOf(req); await s.playPause(!!(req.body || {}).play); res.json(await s.playing()); }));
app.get('/api/web/:svc/home', wrap(async (req, res) => res.json(await webOf(req).home(str(req.query.tab || 'home', 20), req.query.fresh === '1', str(req.query.cat || '', 40)))));
app.get('/api/web/:svc/search', wrap(async (req, res) => res.json(await webOf(req).search(str(req.query.q || '', 80)))));
app.get('/api/web/:svc/more', wrap(async (req, res) => res.json(await webOf(req).more())));
app.post('/api/web/:svc/act', wrap(async (req, res) => { const b = req.body || {}; res.json(await webOf(req).act(str(b.post, 25), str(b.sn, 15), str(b.what, 10))); })); // (X's Like, Repost, Bookmark and Follow, as the person: public/playback.js)
app.post('/api/web/:svc/open', wrap(async (req, res) => res.json(await webOf(req).open(str((req.body || {}).id || '', 400)))));
app.post('/api/web/:svc/seek', wrap(async (req, res) => res.json(await webOf(req).seek((req.body || {}).t))));
app.get('/api/web/:svc/subs', wrap(async (req, res) => res.json(await webOf(req).subs(req.query.fresh === '1'))));
app.post('/api/web/:svc/subs', wrap(async (req, res) => res.json(await webOf(req).setSubs(str((req.body || {}).kind, 8), str((req.body || {}).track, 200)))));
app.post('/api/web/:svc/leave', wrap(async (req, res) => { await webOf(req).leave(); res.json({ ok: true }); }));
app.post('/api/web/:svc/close', wrap(async (req, res) => { webOf(req).close(); res.json({ ok: true }); }));
app.post('/api/web/:svc/signout', wrap(async (req, res) => { await webOf(req).signOut(); res.json({ ok: true }); }));
// Who is watching (TesFlix's own sheet, public/svcwho.js): the service's profiles as its page draws them, one pressed there,
// and a locked one's PIN typed into its page's boxes. The PIN comes in the body alone and is passed on, never kept or logged.
// (A POST: reading them takes its tab to that page, closing a live picture of it. `cancel`: the sheet put away with no pick.)
app.post('/api/web/:svc/profiles', wrap(async (req, res) => res.json(await webOf(req).profiles())));
app.post('/api/web/:svc/profiles/pick', wrap(async (req, res) => res.json(await webOf(req).chooseProfile(str((req.body || {}).name, 40)))));
app.post('/api/web/:svc/profiles/pin', wrap(async (req, res) => res.json(await webOf(req).profilePin(typeof (req.body || {}).pin === 'string' ? req.body.pin.slice(0, 8) : ''))));
app.post('/api/web/:svc/profiles/cancel', wrap(async (req, res) => { await webOf(req).profilesCancel(); res.json({ ok: true }); }));
// A profile's picture, fetched only from an address the last read of its profiles named (never one sent by the page), by https.
app.get('/api/web/:svc/profiles/pic/:n', wrap(async (req, res) => {
  const u = /^\d{1,2}$/.test(req.params.n) ? webOf(req).profilePic(Number(req.params.n), str(req.query.v, 16)) : '';
  const r = /^https:\/\//.test(u) ? await guardedFetch(u, { signal: AbortSignal.timeout(10000) }).catch(() => ({ ok: false })) : { ok: false }; // (outside data: never a home-network address, on any hop)
  const type = r.ok ? String(r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase() : ''; // (the bare type, as lib/scores.js sends: never the header as it came)
  if (!/^image\/(jpeg|png|webp|gif|avif)$/.test(type)) { if (r.body) r.body.cancel().catch(() => {}); return res.status(404).end(); }
  res.set('Content-Type', type).set('Cache-Control', 'private, max-age=86400').set('Content-Security-Policy', "default-src 'none'; sandbox");
  res.send(await readCapped(r, 2 * 1024 * 1024));
}));

// ---- Spotify (lib/spotify.js) -------------------------------------------------------------
// Is Spotify there yet? (Just after an update or restart it is still being put in: a page waits on this.)
app.get('/api/spotify/ready', (req, res) => res.json({ available: spotify.available(), soon: spotify.soon() }));
// A code for the phone page where this person signs in to their own Spotify account.
app.post('/api/spotify/pair', wrap(async (req, res) => {
  if (!spotify.available()) return res.status(404).json({ error: spotify.whyNot(), code: spotify.soon() ? 'NOT_READY' : undefined });
  const p = pairing.create();
  pairing.set(p.code, { data: { only: 'spotify', uid: req.who.uid } });
  const url = `${origin(req)}/spotify.html#c=${p.code}`;
  const qr = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } });
  res.json({ code: p.code, pretty: p.pretty, expiresIn: p.expiresIn, url, host: hostOf(req), qr });
}));
// The heart on the music player: each person's own Liked Songs.
app.get('/api/spotify/liked/:id', wrap(async (req, res) => res.json(await spotify.liked(String(req.params.id)))));
app.post('/api/spotify/liked', wrap(async (req, res) => { const r = await spotify.setLiked(String((req.body || {}).id || ''), !!(req.body || {}).on); sources.homeChanged('spotify'); res.json(r); }));
app.post('/api/spotify/speed', wrap(async (req, res) => res.json(await spotify.speed((req.body || {}).speed))));
app.post('/api/spotify/seek', wrap(async (req, res) => res.json(await spotify.seek((req.body || {}).t))));
app.post('/api/spotify/picture', wrap(async (req, res) => res.json(await spotify.picture(!!(req.body || {}).on))));
app.post('/api/spotify/release', (req, res) => { spotify.release(); res.json({ ok: true }); });
app.post('/api/spotify/signout', wrap(async (req, res) => { spotify.signOut(); sources.homeChanged('spotify'); res.json({ ok: true }); }));
app.post('/api/yt/enable', wrap(async (req, res) => { const on = (req.body || {}).on !== false; if (!on) await youtube.signOut(); youtube.setEnabled(on); res.json({ ok: true, on }); })); // (each person's own: {on: false} signs them out and turns theirs off)
// YouTube Music is each person's own switch (it uses their YouTube sign-in).
app.post('/api/yt/music', wrap(async (req, res) => { youtube.setMusic(!!(req.body || {}).on); res.json({ ok: true, on: youtube.musicOn() }); }));
// Autoplay: the video YouTube would play after this one, and the person's own switch for going on to it (public/playback.js).
app.get('/api/yt/next/:id', wrap(async (req, res) => {
  const skip = String(req.query.skip || '').split(',').filter(Boolean);
  res.json({ on: youtube.autoplayOn(), next: await youtube.nextAfter(String(req.params.id), skip, req.query.short === '1') });
}));
app.get('/api/yt/autoplay', (req, res) => res.json({ on: youtube.autoplayOn() })); // (the person's Autoplay, which X's videos go on by too: public/playback.js webNext)
app.post('/api/yt/autoplay', (req, res) => { youtube.setAutoplay((req.body || {}).on !== false); res.json({ ok: true, on: youtube.autoplayOn() }); });
// More like this: the videos YouTube suggests beside one, page after page (public/morelike.js).
app.get('/api/yt/related/:id', wrap(async (req, res) => res.json(await youtube.related(String(req.params.id), String(req.query.page || '')))));
app.get('/api/yt/music-rate/:id', wrap(async (req, res) => res.json(await ytmusic.rating(String(req.params.id)))));
app.post('/api/yt/rate', wrap(async (req, res) => { await youtube.rate(String((req.body || {}).id), String((req.body || {}).rating)); res.json({ ok: true }); })); // (a Short's Like and Dislike: public/shorts.js)
app.post('/api/yt/music-rate', wrap(async (req, res) => res.json(await ytmusic.rate(String((req.body || {}).id), String((req.body || {}).rating)))));
app.post('/api/yt/music-warm', (req, res) => { ytmusic.warm((Array.isArray((req.body || {}).ids) ? req.body.ids : []).slice(0, 2).map(String)); res.status(204).end(); });
// GeForce NOW (lib/games/gfn.js): signing in, the account, its games, and the wait for a rig. The car holds the stream itself (/api/gfn/signal).
app.get('/api/gfn/status', wrap(async (req, res) => res.json(await gfn.check())));
app.post('/api/gfn/signin', wrap(async (req, res) => {
  const r = await gfn.startSignIn();
  // (the QR carries the code, so the phone only has to confirm it)
  res.json({ code: r.code, url: r.url, expires: r.expires, qr: await QRCode.toString(r.link || r.url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } }) });
}));
app.get('/api/gfn/signin', wrap(async (req, res) => res.json(await gfn.signInStatus())));
app.get('/api/gfn/games', wrap(async (req, res) => res.json(gfn.signedIn() ? { signedIn: true, account: gfn.account(), games: await gfn.games() } : { signedIn: false, games: [] })));
app.post('/api/gfn/signout', wrap(async (req, res) => { gfn.signOut(); res.json({ ok: true }); }));
// Stage 2: a session asked for, watched and ended (no picture yet).
app.post('/api/gfn/session', wrap(async (req, res) => res.json(await gfn.startSession(str((req.body || {}).id, 12), { height: Number((req.body || {}).height), fps: Number((req.body || {}).fps) }))));
app.get('/api/gfn/session', wrap(async (req, res) => { if (req.query.here === '1') return res.json({ waiting: gfn.sessionHere() }); const session = await gfn.sessionStatus(); res.json({ session, ended: session ? undefined : gfn.endedWhy() || undefined, open: req.query.open === '1' ? await gfn.openSessions() : undefined }); }));
// What the car's ad player really did with an advertisement, passed on to the session.
app.post('/api/gfn/ad', wrap(async (req, res) => { const b = req.body || {}; res.json({ session: await gfn.reportAd({ id: str(b.id, 80), event: str(b.event, 24), watchedMs: Number(b.watchedMs) || 0, durationMs: Number(b.durationMs) || 0, playedMs: Number(b.playedMs) || 0, clips: Number(b.clips) || 0, totalMs: Number(b.totalMs) || 0, note: str(b.note, 120) }) }); }));
app.delete('/api/gfn/session', wrap(async (req, res) => res.json({ ok: await gfn.stopSession(str(req.query.id, 80)) })));
// Xbox Cloud Gaming (lib/games/xbox.js): signing in, the games the account can play. Playing goes over /api/games/play like the others.
app.get('/api/xbox/status', wrap(async (req, res) => res.json(await xbox.check())));
app.post('/api/xbox/signin', wrap(async (req, res) => {
  const r = await xbox.startSignIn();
  res.json({ ...r, qr: await QRCode.toString(r.url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } }) });
}));
app.get('/api/xbox/signin', wrap(async (req, res) => res.json(await xbox.signInStatus())));
app.get('/api/xbox/games', wrap(async (req, res) => res.json(xbox.signedIn() ? { signedIn: true, account: xbox.account(), games: await xbox.games() } : { signedIn: false, games: [] })));
// The person's own consoles that can be played (Remote Play): none for an account without one, and its part of Games stays away.
app.get('/api/xbox/consoles', wrap(async (req, res) => res.json({ consoles: xbox.signedIn() ? (await xbox.consoles({ fresh: req.query.fresh === '1' })).map(c => ({ id: c.id, name: c.name, type: c.type, state: xbox.consoleState(c.power) })) : [] })));
app.post('/api/xbox/consoles/:id/wake', wrap(async (req, res) => res.json(await xbox.wake(str(req.params.id, 40)))));
app.get('/api/xbox/consoles/:id/status', wrap(async (req, res) => res.json(await xbox.consoleNow(str(req.params.id, 40))))); // {state, app}: its power, and the game in front
app.post('/api/xbox/signout', wrap(async (req, res) => { xbox.signOut(); res.json({ ok: true }); }));
// Stremio (lib/stremio.js): each person signs in to their own account (a code approved on
// their phone); the streaming server that plays torrents is the owner's.
app.post('/api/stremio/signin', wrap(async (req, res) => {
  const r = await stremio.startSignIn();
  res.json({ ...r, qr: await QRCode.toString(r.url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } }) });
}));
app.get('/api/stremio/signin', wrap(async (req, res) => res.json(await stremio.signInStatus())));
app.post('/api/stremio/signout', wrap(async (req, res) => { await stremio.signOut(); sources.homeChanged('stremio'); res.json({ ok: true }); }));
app.post('/api/stremio/addons/remove', wrap(async (req, res) => { stremio.removeAddon(str((req.body || {}).id, 20)); sources.homeChanged('stremio'); res.json({ ok: true }); }));
app.get('/api/stremio/server', wrap(async (req, res) => { if (who.isFriend()) return res.status(403).json({ error: 'Only the owner sets this' }); res.json({ server: stremio.server() }); }));
// Whether friends' torrents may play through the owner's streaming server (off unless the owner says so).
app.post('/api/stremio/friend-torrents', wrap(async (req, res) => {
  if (who.isFriend()) return res.status(403).json({ error: 'Only the owner sets this' });
  res.json({ on: stremio.setFriendTorrents(!!(req.body || {}).on) });
}));
app.post('/api/stremio/server', wrap(async (req, res) => {
  if (who.isFriend()) return res.status(403).json({ error: 'Only the owner sets this' });
  res.json({ server: await stremio.setServer(str((req.body || {}).server, 200)) });
}));
const stremioOn = (fn) => wrap(async (req, res) => { if (!stremio.inUse()) return res.status(404).json({ error: 'Sign in to Stremio first', code: 'NO_SOURCE' }); res.json(await fn(req)); });
// The streams for one video, and which plays (the player's "Streams" sheet).
app.get('/api/stremio/streams/:id', stremioOn((req) => stremio.streamChoices(str(req.params.id, 700))));
app.post('/api/stremio/stream', stremioOn(async (req) => { const { id, key } = req.body || {}; stremio.choose(str(id, 700), str(key, 120)); return { ok: true }; }));

// Scores (lib/scores.js): each person's own strip under the player's picture. SCORES=0: none of these answer.
app.use('/api/scores', (req, res, next) => (scores.on() ? next() : res.status(404).json({ error: 'Scores are switched off on this server.' })));
app.get('/api/scores', wrap(async (req, res) => { res.set('Cache-Control', 'no-store'); res.json(await scores.now()); }));
app.get('/api/scores/sample', wrap(async (req, res) => res.json(await scores.sample()))); // (a few real games for the What's new picture)
app.get('/api/scores/settings', (req, res) => res.json({ settings: scores.mine(), leagues: scores.catalogue() }));
app.post('/api/scores/settings', (req, res) => res.json({ settings: scores.setMine(req.body || {}) }));
app.get('/api/scores/teams', wrap(async (req, res) => res.json({ teams: await scores.teamsOf(str(req.query.league, 10)) })));
app.get('/api/scores/img', wrap(async (req, res) => {
  const pic = await scores.image(req.query);
  if (!pic) return res.status(404).end();
  res.set('Content-Type', pic.type).set('Cache-Control', 'private, max-age=86400').set('Content-Security-Policy', "default-src 'none'; sandbox");
  res.send(pic.body);
}));
// Twitch (lib/twitch.js): nobody signs in; the channels a person follows are kept here.
// Plex Channels (lib/plexlive.js): each person's own switch, read with their own Plex sign-in. {on: false} turns theirs off.
app.post('/api/plexlive/enable', wrap(async (req, res) => { plexlive.setEnabled((req.body || {}).on !== false); res.json({ ok: true, on: plexlive.enabled() }); }));
app.post('/api/twitch/enable', wrap(async (req, res) => { twitch.setEnabled((req.body || {}).on !== false); res.json({ ok: true, on: twitch.enabled() }); })); // (each person's own: {on: false} turns theirs off)
const twitchOn = (fn) => wrap(async (req, res) => { if (!twitch.enabled()) return res.status(404).json({ error: 'Twitch isn’t turned on', code: 'NO_SOURCE' }); res.json(await fn(req)); });
app.get('/api/twitch/status', twitchOn(async () => ({ signedIn: twitch.signedIn(), account: twitch.account() })));
app.post('/api/twitch/signin', twitchOn(async () => {
  const r = await twitch.startSignIn();
  return { ...r, qr: await QRCode.toString(r.url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } }) };
}));
app.get('/api/twitch/signin', twitchOn(() => twitch.signInStatus()));
app.post('/api/twitch/signout', twitchOn(async () => { twitch.signOut(); return { ok: true }; }));
app.get('/api/twitch/top', twitchOn(async () => ({ items: await twitch.top() })));
app.get('/api/twitch/categories', twitchOn(async () => ({ items: await twitch.categories() })));
app.get('/api/twitch/category/:name', twitchOn((req) => twitch.category(String(req.params.name))));
app.get('/api/twitch/search', twitchOn(async (req) => ({ channels: await twitch.search(String(req.query.q || '').slice(0, 80)) })));
app.get('/api/twitch/following', twitchOn(async () => ({ channels: await twitch.following() })));
app.get('/api/twitch/channel/:login', twitchOn((req) => twitch.channel(String(req.params.login))));
app.post('/api/twitch/follow', twitchOn(async (req) => { twitch.follow(String((req.body || {}).login || ''), !!(req.body || {}).on); return { ok: true }; }));
app.get('/api/yt/live', (req, res) => res.json({ categories: youtube.liveCategories() }));
app.get('/api/yt/live/:cat', wrap(async (req, res) => res.json(await youtube.liveCategory(String(req.params.cat)))));
// Asked by a phone, or a watch-along device choosing: in with a code alone. (By who the request acts as, whoFor above, and not
// by what else its browser holds: a friend's signed-in tablet watching along acts as the vehicle's person.)
const onlyCode = (req) => (req.chooser ? req.chooser.kind === 'watch' : !req.carSession);
app.get('/api/yt/channel/:id', wrap(async (req, res) => res.json(await ytchannel.channel(req.params.id, String(req.query.tab || 'videos'), req.query.next ? String(req.query.next).slice(0, 6200) : ''))));
app.get('/api/yt/feed/:kind', wrap(async (req, res) => {
  const r = await youtube.feed(req.params.kind, req.query.next ? String(req.query.next).slice(0, 6200) : undefined);
  res.json(r.playlists && onlyCode(req) ? { ...r, playlists: r.playlists.filter(p => !youtube.ownList(p.id)) } : r); // (a phone's, or a watch-along device's: without the person's own two)
}));

// ---- Sources ----------------------------------------------------------------

// ---- Games (the car) -------------------------------------------------------------

app.get('/api/games', (req, res) => res.json({ pcs: pcs.linked(), ps: { account: ps.hasAccount(), consoles: ps.consoles() } }));
// The picture each console's panel opens with (the game last played), asked for when the page loads so the Games
// page has it at once: {"ps:<id>": {name, art, logo}, "xhome:<id>": …}. A service that isn't answering is left out.
app.get('/api/games/art', wrap(async (req, res) => {
  const out = {};
  const [p, x] = await Promise.all([ps.panelArt().catch(() => ({})), xbox.consoleArt().catch(() => ({}))]);
  for (const [id, g] of Object.entries(p)) out['ps:' + id] = g;
  for (const [id, g] of Object.entries(x)) out['xhome:' + id] = g;
  res.json(out);
}));
// Game-stream telemetry, one file per session, to review after a test in the car.
app.get('/api/games/telemetry', (req, res) => res.json(telemetry.list()));
app.get('/api/games/telemetry/:file', (req, res) => { const f = telemetry.file(req.params.file); if (!f) return res.status(404).json({ error: 'No such session' }); res.type('text/plain').sendFile(f); });
// PlayStation through PSN: each person's own Sony sign-in and the consoles it lists, wherever they are.
// A friend has these while PSN_FRIENDS in lib/games/ps.js is true.
app.post('/api/ps/pair', wrap(async (req, res) => {
  ps.mustBeAllowed();
  const p = pairing.create();
  pairing.set(p.code, { data: { only: 'psn', who: { ...req.who } } });
  const url = `${origin(req)}/psn.html#c=${p.code}`;
  const qr = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } });
  res.json({ code: p.code, pretty: p.pretty, expiresIn: p.expiresIn, url, host: hostOf(req), qr });
}));
app.get('/api/ps/psn', wrap(async (req, res) => {
  const base = { allowed: ps.allowed() };
  try { const list = await ps.psnConsoles({ fresh: req.query.fresh === '1' }); res.json({ ...base, ...list, account: ps.psnAccount() }); }
  catch (err) { res.json({ ...base, signedIn: ps.psnSignedIn(), account: ps.psnAccount(), consoles: [], error: err.message }); } // (signed in, and Sony isn't answering)
}));
app.get('/api/ps/psn/:id/status', wrap(async (req, res) => res.json(await ps.psnStatus(str(req.params.id, 130).toLowerCase()))));
app.post('/api/ps/signout', wrap(async (req, res) => { ps.psnSignOut(); remote.settingsChanged('', req.who.uid); res.json({ ok: true }); }));
app.post('/api/games/ps/psn/:id/link', wrap(async (req, res) => res.json(await ps.psnLink(str(req.params.id, 80))))); // (experiment: link through PSN)
app.get('/api/games/ps/scan', wrap(async (req, res) => { const found = await ps.scan(typeof req.query.ip === 'string' ? req.query.ip : '', ipOf(req)); res.json({ found, looked: found.blind ? 0 : found.looked, why: found.why, ref: found.ref }); }));
app.post('/api/games/ps/register', wrap(async (req, res) => res.json(await ps.register((req.body || {}).ip, (req.body || {}).pin))));
app.get('/api/games/ps/:id/status', wrap(async (req, res) => res.json(await ps.status(req.params.id))));
app.post('/api/games/ps/:id/wake', wrap(async (req, res) => res.json(await ps.wake(req.params.id))));
app.post('/api/games/ps/:id/remove', wrap(async (req, res) => { ps.remove(req.params.id); res.json({ ok: true }); }));
app.post('/api/games/pc/window', wrap(async (req, res) => res.json(pcs.openWindow())));
app.post('/api/games/link', wrap(async (req, res) => {
  if (pairing.tooManyMisses(ipOf(req))) throw Object.assign(new Error('Too many wrong codes. Wait a few minutes.'), { status: 429 });
  try { res.json({ pc: await pcs.link((req.body || {}).code) }); }
  catch (err) { if (err.status === 404) pairing.miss(ipOf(req)); throw err; }
}));
app.get('/api/games/pc/:id/status', wrap(async (req, res) => res.json(await pcs.status(req.params.id))));
app.post('/api/games/pc/:id/remove', wrap(async (req, res) => { pcs.remove(req.params.id); res.json({ ok: true }); }));

app.get('/api/sources', (req, res) => res.json({ sources: sources.all().map(sources.publicInfo).map(x => req.remoteCar && !req.carSession ? forPhone(x) : x) }));
app.post('/api/sources/:sk', wrap(async (req, res) => {
  const b = req.body || {};
  sources.update(req.params.sk, { name: b.name, hiddenGroups: b.hiddenGroups });
  res.json(sources.publicInfo(sources.get(req.params.sk)));
}));
app.get('/api/sources/:sk/libraries', wrap(async (req, res) => res.json(await sources.libraries(req.params.sk))));
app.post('/api/sources/:sk/libraries', wrap(async (req, res) => { sources.setLibraries(req.params.sk, (req.body || {}).shown); res.json({ ok: true }); }));
app.post('/api/sources/:sk/streams/remove', wrap(async (req, res) => res.json(await sources.removeStream(req.params.sk, str((req.body || {}).id, 40)))));
app.post('/api/sources/:sk/refresh', wrap(async (req, res) => res.json(await sources.refresh(req.params.sk))));
app.post('/api/sources/:sk/remove', wrap(async (req, res) => { await sources.remove(req.params.sk); res.json({ ok: true }); }));

// ---- Browsing ---------------------------------------------------------------

const sk = (req) => req.params.sk;
// Netflix, for a phone: the person's rows as a source with no libraries of its own (`browse`). Its titles
// play like any other (the vehicle's player opens the title in their Netflix first: public/playback.js).
app.get('/api/src/netflix/home', wrap(async (req, res) => {
  if (!(netflix.enabled() && netflix.kept())) return res.json({ continue: [], sections: [], browse: [] });
  const h = await netflix.home('home');
  const item = (t) => { const pic = relayed.picUrl('netflix', t.art || ''); return { sk: 'netflix', id: String(t.id), type: 'movie', title: String(t.title || ''), year: t.year || undefined, art: pic, thumb: pic, viewOffset: t.at || 0, duration: t.len || 0 }; }; // (its pictures through our address: Up Next draws only ours)
  res.json({ continue: [], sections: [], browse: (h.rows || []).filter(r => r.items && r.items.length).map(r => ({ title: r.title, items: r.items.filter(t => t && t.id).map(item) })) });
}));
// Prime Video and Apple TV, for a phone, the same way (lib/relayed.js): the person's own pages as rows, and their search.
// Never a read of the tab while a title is opening, open or recording: what was read last is given then, or `wait`, and
// the phone asks again. Their titles play like any other (public/playback.js opens them in the person's tab first).
// (Before the general /api/src/:sk/home below, which would take them for sources: test/routes-test.mjs checks they answer here.)
app.get('/api/src/prime/home', primeOn(async (req) => { const tab = str(req.query.tab, 8) || 'home'; return relayed.primeHome(await primeplay.browse(tab), tab); }));
app.get('/api/src/prime/search', primeOn(async (req) => { const q = str(req.query.q, 100); return q.length < 2 ? { items: [], channels: [] } : relayed.primeFound(await primeplay.search(q)); }));
app.get('/api/src/appletv/home', appletvOn(async () => relayed.appleHome(await appletv.browse())));
app.get('/api/src/appletv/search', appletvOn(async (req) => { const q = str(req.query.q, 100); return q.length < 2 ? { items: [], channels: [] } : relayed.appleFound(await appletv.search(q)); }));
// The other services played in a Chrome here, the same way (lib/webservices.js).
app.get('/api/src/:sk/home', (req, res, next) => {
  const s = WEB.get(req.params.sk);
  if (!s) return next();
  wrap(async () => {
    if (!(s.enabled() && s.kept())) return res.json({ continue: [], sections: [], browse: [] });
    const h = await s.home('home');
    const item = (t) => { const pic = relayed.picUrl(s.id, t.art || ''); return { sk: s.id, id: t.id, type: 'movie', title: t.title, art: pic, thumb: pic }; }; // (its pictures through our address: Up Next draws only ours)
    res.json({ continue: [], sections: [], browse: (h.rows || []).map(r => ({ title: r.title, items: r.items.map(item) })) });
  })(req, res);
});
app.get('/api/src/:sk/home', wrap(async (req, res) => res.json(await sources.home(sk(req)))));
const libOpts = (q) => ({
  sort: ['title', 'added', 'year', 'rating'].includes(q.sort) ? q.sort : 'title',
  unwatched: q.unwatched === '1',
  genre: q.genre ? str(q.genre, 64) : undefined,
});
app.get('/api/src/:sk/section/:key', wrap(async (req, res) =>
  res.json(await sources.section(sk(req), req.params.key, Math.max(0, Number(req.query.start) || 0), req.query.group ? str(req.query.group, 200) : undefined, libOpts(req.query)))));
app.get('/api/src/:sk/section/:key/:what', wrap(async (req, res) =>
  res.json(await sources.sectionExtra(sk(req), req.params.key, req.params.what, libOpts(req.query)))));
app.get('/api/src/:sk/search', wrap(async (req, res) => {
  const q = str(req.query.q, 100);
  res.json(q.length < 2 ? { items: [], channels: [] } : await sources.search(sk(req), q));
}));
// (Watch later and Liked videos, asked for by a phone or a watch-along device: lib/youtube.js ownList)
const youtubeOwn = (req, sk = req.params.sk, id = req.params.id) => (sk === 'youtube' || sk === 'ytmusic') && youtube.ownList(id, sk) && onlyCode(req);
// (A command or an add naming one: a video's `list`, or music `from` a playlist or kept in Up Next as one.)
const ownAsked = (req) => { const b = req.body || {}; return (b.list !== undefined && youtubeOwn(req, b.sk, b.list)) || ((b.from === 'mpl' || b.music === 'mpl') && youtubeOwn(req, b.sk, b.id)); };
const OWN_LIST = { error: 'Only the vehicle can open that.', code: 'REMOTE_DENIED' };
app.get('/api/src/:sk/children/:id', wrap(async (req, res) => youtubeOwn(req) ? res.status(403).json(OWN_LIST) : res.json(await sources.children(sk(req), req.params.id))));
// Netflix isn't a source with a library: what the player needs to know about "the film on now" comes from Netflix's page.
// How tall a service played on the server sends this title, for the player's quality list (that height and those below it): its
// known cap, else what its own video says, read again a moment later should it still be sharpening, as a step at least 480 tall.
const TOP_STEPS = [480, 540, 720, 1080];
async function topOf(now, again, known = 0) {
  if (known) return known;
  let h = Number(now.h) || 0;
  if (h < 720) { await new Promise(r => setTimeout(r, 1500)); h = Math.max(h, Number((await again().catch(() => ({}))).h) || 0); }
  return TOP_STEPS.find(s => s >= h * 0.95) || 1080;
}
app.get('/api/src/netflix/item/:id', wrap(async (req, res) => {
  const now = await netflix.playingSoon();
  if (!now.has) return res.status(409).json({ error: 'Nothing is playing on Netflix. Start a film, then watch it here.' });
  const top = await topOf(now, () => netflix.playing());
  res.json({ type: now.episode ? 'episode' : 'movie', title: now.title || 'Netflix', grandparent: now.show || '', parentIndex: now.season || null, index: now.episode || null, live: !(now.dur > 0), duration: now.dur || 0, viewOffset: now.live ? 0 : now.t || 0, top, topSeen: true, thumb: netflix.openedArt() || undefined, tracks: { audio: [], subs: [] } });
}));
app.get('/api/src/netflix/next/:id', (req, res) => res.json({ next: null })); // (Netflix goes on to the next episode by itself)
app.post('/api/src/netflix/progress', (req, res) => res.status(204).end()); // (Netflix keeps its own place)
// The same for the other services played in a Chrome here: the film on now, from the service's page.
app.get('/api/src/:sk/item/:id', (req, res, next) => {
  const s = WEB.get(req.params.sk);
  if (!s) return next();
  wrap(async () => {
    const now = await s.playingSoon();
    if (!now.has) return res.status(409).json({ error: `Nothing is playing on ${s.name}. Start something, then watch it here.` });
    const top = await topOf(now, () => s.playing(), s.spec.top);
    res.json({ type: 'movie', title: now.title || s.name, live: !(now.dur > 0), duration: now.dur || 0, viewOffset: now.live ? 0 : now.t || 0, top, topSeen: !s.spec.top, ...(now.station ? { station: now.station } : {}), ...(now.live && now.back ? { began: Date.now() - Math.round(now.back * 1000) } : {}), thumb: relayed.picUrl(s.id, s.openedArt()) || s.openedArt() || undefined, tracks: { audio: [], subs: [] } }); // (ours where it can be: what the vehicle shows is passed on to phones)
  })(req, res);
});
app.get('/api/src/:sk/next/:id', (req, res, next) => (WEB.has(req.params.sk) ? res.json({ next: null }) : next()));
app.post('/api/src/:sk/progress', (req, res, next) => (WEB.has(req.params.sk) ? res.status(204).end() : next()));
app.get('/api/src/:sk/item/:id', wrap(async (req, res) => res.json(await sources.item(sk(req), req.params.id, { maxHeight: LEVEL_OK(req.query.q) ? Math.min(LEVEL_OK(req.query.q), settings.maxHeight || Infinity, capFor(req).maxHeight || Infinity) : LEVEL_OK(req.query.q), // (the version chosen within the owner's cap, as the stream is)
    play: req.query.q !== undefined, at: Math.max(0, Number(req.query.at) || 0), maxKbps: limits(req).maxKbps, hevc: hevcOf(req.query.hevc), v: req.query.v })))); // (q: asked by the player, which needs what will play; at: what was on then, for a live channel with a guide)
// Look up YouTube videos ahead of a tap (the top of a feed, a card being touched).
app.post('/api/yt/warm', (req, res) => { const b = req.body || {}; youtube.warm((Array.isArray(b.ids) ? b.ids : []).slice(0, 4).map(String), LEVEL_OK(b.q)); res.status(204).end(); });
// X's next videos in a run: the start of each fetched ahead (lib/rangeproxy.js ahead).
app.post('/api/xfile/warm', (req, res) => { const b = req.body || {}; sources.warmX((Array.isArray(b.ids) ? b.ids : []).slice(0, 2).map(String)); res.status(204).end(); });
app.get('/api/src/:sk/music/:key', wrap(async (req, res) => res.json(await sources.musicHome(sk(req), req.params.key))));
app.get('/api/src/:sk/music/:key/:what', wrap(async (req, res) => res.json(await sources.musicList(sk(req), req.params.key, req.params.what, Math.max(0, Number(req.query.start) || 0), String(req.query.sort || 'title')))));
app.get('/api/src/:sk/mpl/:id', wrap(async (req, res) => youtubeOwn(req) ? res.status(403).json(OWN_LIST) : res.json(await sources.playlistItems(sk(req), req.params.id))));
app.get('/api/src/:sk/tracks/:id', wrap(async (req, res) => res.json(await sources.allTracks(sk(req), req.params.id))));
app.get('/api/src/:sk/next/:id', wrap(async (req, res) => res.json({ next: await sources.nextEpisode(sk(req), req.params.id) })));
app.post('/api/src/:sk/progress', wrap(async (req, res) => {
  const { id, state, time, duration } = req.body || {};
  if (!id || !['playing', 'paused', 'stopped'].includes(state)) return res.status(400).json({ error: 'bad progress' });
  await sources.progress(sk(req), String(id), state, Number(time) || 0, Number(duration) || 0);
  if (state === 'stopped') sources.homeChanged(sk(req));
  res.status(204).end();
}));
// Mark a movie, episode, season or show watched / unwatched.
app.post('/api/src/:sk/watched', wrap(async (req, res) => {
  const { id, watched } = req.body || {};
  if (!id || typeof watched !== 'boolean') return res.status(400).json({ error: 'bad request' });
  await sources.setWatched(sk(req), String(id), watched);
  sources.homeChanged(sk(req));
  res.status(204).end();
}));
// A picture of Netflix's, Prime Video's or Apple TV's own (lib/relayed.js): fetched only from that service's picture servers.
const relayedPic = (sk, q) => { const u = relayed.picAt(sk, String((q || {}).u || '')); return u ? fetch(u, { signal: AbortSignal.timeout(10000) }) : Promise.resolve({ ok: false }); };
app.get('/api/src/:sk/img', (req, res, next) => (relayed.hasPics(sk(req)) ? wrap(async () => {
  const r = await relayedPic(sk(req), req.query).catch(() => ({ ok: false }));
  const type = r.ok ? r.headers.get('content-type') || '' : '';
  if (!/^image\/(jpeg|png|webp|gif|avif)/.test(type)) return res.status(404).end();
  res.set('Content-Type', type).set('Cache-Control', 'private, max-age=86400').set('Content-Security-Policy', "default-src 'none'; sandbox");
  res.send(await readCapped(r, 6 * 1024 * 1024));
})(req, res) : next()));
app.get('/api/src/:sk/img', wrap(async (req, res) => {
  const w = Math.min(1920, Math.max(40, Number(req.query.w) || 300)); // 1920: Home's full-width billboard
  const h = Math.min(1200, Math.max(40, Number(req.query.h) || 450));
  const r = await sources.image(sk(req), req.query, w, h);
  if (!r.ok) return res.status(404).end();
  const type = r.headers.get('content-type') || 'image/jpeg';
  if (!/^image\//.test(type)) return res.status(415).end();
  res.set('Content-Type', type);
  res.set('Cache-Control', 'private, max-age=86400');
  // Logos come from IPTV providers; an SVG opened directly must not run script on our origin.
  res.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
  res.send(await readCapped(r, 12 * 1024 * 1024)); // (a picture, from wherever a provider or an add-on said)
}));
// What's playing's picture, copied where the vehicle's own Now Playing card can fetch it (above).
app.post('/api/card-art', wrap(async (req, res) => {
  const src = String((req.body || {}).src || ''), m = /^\/api\/src\/([\w-]{1,40})\/img\?(.{1,2000})$/.exec(src), game = m ? null : cardart.cover(src); // (a source's picture, or a game's cover from its service: lib/cardart.js)
  if (!m && !game) return res.status(400).json({ error: 'bad request' });
  const q = m ? Object.fromEntries(new URLSearchParams(m[2])) : null;
  const r = game ? await game : relayed.hasPics(m[1]) ? await relayedPic(m[1], q) : await sources.image(m[1], q, 512, 512);
  if (!r.ok) return res.status(404).end();
  const type = r.headers.get('content-type') || 'image/jpeg';
  if (!/^image\/(jpeg|png|webp|gif)/.test(type)) return res.status(415).end();
  const body = await readCapped(r, 3e6).catch(() => null);
  if (!body) return res.status(413).end();
  // Three sizes of it in its own shape, each said to be a JPEG, as the sites whose pictures the vehicle's card
  // does show give theirs (YouTube Music's page: 60 to 544 across, each `image/jpeg`; YouTube's: one of 320x180).
  const made = await Promise.all([128, 256, 512].map((n) => cardart.fit(body, n)));
  const pics = [];
  for (const p of made) if (p && !pics.some(x => x.w === p.w && x.h === p.h)) pics.push({ url: `/api/card-art/${cardart.put(p.body, 'image/jpeg')}`, w: p.w, h: p.h, type: 'image/jpeg' }); // (a small picture comes out the same at every size: once)
  if (!pics.length) return res.json({ url: `/api/card-art/${cardart.put(body, type)}`, pics: [] });
  cardart.madeBy((req.body || {}).build, req.get('user-agent'), pics.map(p => `${p.w}x${p.h}`).join(' '));
  res.json({ url: pics[pics.length - 1].url, pics });
}));
const SUB_WINDOW = 900; // seconds of subtitles per request (public/playback.js asks in the same steps)
// Subtitles that didn't come. An answer from memory (`quiet`: lib/youtube.js subtitle() waiting before asking YouTube again)
// isn't logged, so screens asking every few seconds don't fill the log; every answer to wait says how long (Retry-After, `wait`).
function subsRefused(req, res, err) {
  if (err.wait) res.set('Retry-After', String(err.wait));
  if (err.quiet) return res.status(err.status || 503).json({ error: err.message, code: err.code, wait: err.wait });
  answerError(req, res, err);
  if (!err.status || err.status >= 500) console.error(`${req.method} ${req.path}:`, err.message);
}
app.get('/api/src/:sk/subs/:id/:sub', wrap(async (req, res) => {
  // Embedded subtitles can take minutes to extract: answer 202 after 20 s and let the player ask again.
  // ?from=: one stretch from there (the player asks as it goes); a track that comes whole ignores it.
  const from = req.query.from === undefined ? NaN : Number(req.query.from);
  // ?pick=1: the person chose this track just now (YouTube may be asked again sooner, lib/youtube.js subtitle()).
  const job = sources.subtitle(sk(req), req.params.id, req.params.sub, Number.isFinite(from) && from >= 0 ? { from: Math.floor(from), len: SUB_WINDOW + 5 } : {}, { pick: req.query.pick === '1' });
  const out = await Promise.race([job.then(v => ({ v }), err => ({ err })), new Promise(r => setTimeout(r, 20000, null))]);
  if (!out) { job.catch(() => {}); return res.status(202).json({ pending: true }); }
  if (out.err) return subsRefused(req, res, out.err);
  const vtt = out.v;
  res.set('Content-Type', 'text/vtt; charset=utf-8');
  res.set('Cache-Control', 'private, max-age=3600');
  res.send(vtt);
}));

// Live TV as one list, every provider a person has added together ("tv" stands where one source's id would).
app.get('/api/src/tv/live/groups', wrap(async (req, res) => res.json(await sources.liveGroupsAll())));
// (?grid=1: each channel with its programmes, as the Live TV page's grid draws them. group=:all is every channel, a part
// at a time from &start=: {channels, total, next}.)
app.get('/api/src/tv/live/channels', wrap(async (req, res) => res.json(await sources.liveChannelsAll(str(req.query.group, 200), { grid: req.query.grid === '1', start: Number(req.query.start) || 0 }))));
app.get('/api/src/:sk/live/groups', wrap(async (req, res) => res.json(await sources.liveGroups(sk(req)))));
app.get('/api/src/:sk/live/channels', wrap(async (req, res) => res.json(await sources.liveChannels(sk(req), str(req.query.group, 200), { grid: req.query.grid === '1' }))));
// The guide for the channels drawn that came without it (`later`, lib/plexlive.js): ?ids=live.a,live.b (at most 48), and
// for a stretch of the grid &from=&to= (ms): its programmes.
app.get('/api/src/:sk/live/guide', wrap(async (req, res) => res.json(await sources.liveGuide(sk(req), str(req.query.ids, 6000).split(',').filter(Boolean).slice(0, 48),
  { from: Number(req.query.from) || 0, to: Number(req.query.to) || 0 }))));
app.post('/api/src/:sk/live/fav', wrap(async (req, res) => {
  const b = req.body || {};
  sources.favorite(sk(req), str(b.id, 100), !!b.on);
  res.json({ ok: true });
}));

// ---- Diagnostics --------------------------------------------------------------

// A short download the car times, to choose the quality a video starts at (public/playback.js).
// Up to 2 MB of noise (nothing can shrink it on the way); the car stops reading after 0.7 s.
const NOISE = crypto.randomBytes(64 * 1024);
app.get('/api/speed', (req, res) => {
  res.set({ 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no', 'Content-Encoding': 'identity' });
  let left = 32;
  const more = () => { while (left > 0 && !res.destroyed) { left--; if (!res.write(NOISE)) return res.once('drain', more); } res.end(); };
  more();
});

// How playbacks went on each vehicle, sent by its page each minute while one goes on and as it closes. Kept as a
// session (lib/sessions.js: the admin page's Sessions); the last 30 that ended are also held here for GET /api/diag.
const playbacks = [];
app.post('/api/health', (req, res) => {
  const b = req.body || {}, n = (x, max) => Math.max(0, Math.min(max, Math.round(Number(x) || 0))), t = (x) => String(x || '').replace(/[^\w .+×:-]/g, '').slice(0, 40);
  const w = req.who, f = w.role === 'friend' ? friends.get(w.uid) || {} : null;
  playbacks.push({ at: Date.now(), who: f ? f.title || f.username || 'A friend' : 'You', kind: t(b.kind), live: !!b.live, size: t(b.size), screen: t(b.screen), mode: t(b.mode), codec: t(b.codec),
    drawn: n(b.drawn, 1e8), dropped: n(b.dropped, 1e8), stalls: n(b.stalls, 1e5), reconnects: n(b.reconnects, 1e5), secs: n(b.secs, 1e6) });
  if (b.music || (b.sid && b.done === false)) playbacks.pop(); // (music, or (still going: only the session is brought up to date)
  if (playbacks.length > 30) playbacks.shift();
  // (a page from before sessions sends no id: each of its reports is a session that has ended)
  sessions.note({ ...b, pace: b.music ? null : pace.since(paceKey(req, req.get('x-tc-car')), Date.now() - n(b.secs, 1e6) * 1000 - 10e3), sid: b.sid || crypto.randomBytes(9).toString('base64url'), done: b.done !== false, kind: b.music ? 'music' : 'video', svc: t(b.kind), who: w.role === 'friend' ? `friend:${w.uid}` : 'owner', car: String(req.get('x-tc-car') || '').slice(0, 12), build: b.build });
  res.status(204).end();
});
// The steering-wheel presses the check page received lately, for the owner to read after a drive.
// The records kept by lib/log.js (the owner's only: Diagnostics isn't a friend's). ?ref= finds one reference; ?kind=problem|time|note, ?svc= and ?n= narrow the rest.
// What was timed, summed up over days (lib/rollup.js, from the log summed up a day at a time): cold starts against warm ones.
app.get('/api/diag/timings', wrap(async (req, res) => { const days = Math.max(1, Math.min(30, Number(req.query.days) || 30)); res.json({ days, list: await rollup.summary(days), requests: await rollup.requests(days, { who: req.query.who ? str(req.query.who, 60) : undefined }) }); }));
app.get('/api/diag/log', (req, res) => {
  const q = req.query, want = String(q.ref || '').toUpperCase().replace(/[^A-Z2-9]/g, '').replace(/^(.{3})(.{3}).*$/, '$1-$2');
  if (q.ref && !log.isRef(want)) return res.status(400).json({ error: 'A reference looks like K7Q-3FM.' });
  res.json({ records: log.read({ ref: q.ref ? want : undefined, kind: ['problem', 'time', 'note'].includes(q.kind) ? q.kind : undefined, svc: q.svc ? str(q.svc, 30) : undefined, n: Number(q.n) || 200 }) });
});
app.get('/api/diag', wrap(async (req, res) => res.json({
  version: `${VERSION} (${BUILD})`, node: process.version, ffmpeg: await ffmpegVersion(), cardArt: cardart.recent(), cardMade: cardart.recentMade(),
  encoder: settings.encoder, ...(({ maxHeight, maxKbps }) => ({ maxHeight, maxKbps }))(limitsFor(1080, settings)), // (what a 1080p screen is sent: the caps, or their defaults when unset)
  maxStreams: Number.isFinite(settings.maxStreams) ? settings.maxStreams : 0, friendStreams: Number.isFinite(settings.friendStreams) ? settings.friendStreams : 0, activeStreams: active, ytdlp: await youtube.ytdlpVersion(), // (streams: 0 is no limit)
  ytdlpUpdate: youtube.updateInfo(), update: update.info(), configWritable: configWritable(), publicUrl: settings.publicUrl, notify: notify.enabled(), notifyService: notify.service(), notifyEvents: notify.enabled() ? notify.events().map(k => notify.KINDS[k].label) : [], https: req.secure, host: req.get('host'),
  // Which user the server runs as (the container drops from root to PUID:PGID; see docker-entrypoint.sh).
  spotify: spotify.available() ? spotify.running() : null,
  runsAs: process.getuid ? `${process.getuid()}:${process.getgid()}` : '',
  checks: selfcheck.latest().checks, startup: selfcheck.latest().startup, admin: isAdmin(req.carSession), // (the owner's Diagnostics links to /admin)
  problems: problems.slice().reverse(), playbacks: playbacks.slice().reverse(),
})));

// How fast is the link from this server to the screen asking? Sends data that can't be
// squeezed for up to 6 seconds (or 60 MB); the page times what arrives.
const speedChunk = crypto.randomBytes(64 * 1024);
app.get('/api/diag/speed', (req, res) => {
  res.set({ 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no', 'Content-Encoding': 'identity' });
  const until = Date.now() + 6000;
  let sent = 0;
  const pump = () => {
    while (!res.destroyed && Date.now() < until && sent < 60e6) {
      sent += speedChunk.length;
      if (!res.write(speedChunk)) return res.once('drain', pump);
    }
    res.end();
  };
  pump();
});

// Does each source, PC and console answer, and how quickly? (Asked fresh, one after another.)
// (Owner only, like the rest of Diagnostics: for working out how to read a YouTube Music library.)
app.get('/api/diag/ytmusic', wrap(async (req, res) => res.json(await youtube.musicProbe())));
app.get('/api/diag/sources', wrap(async (req, res) => {
  const timed = async (fn) => { const t0 = Date.now(); try { const detail = await Promise.race([fn(), new Promise((_, no) => setTimeout(() => no(new Error('no answer in 15 s')), 15000))]); return { ok: true, ms: Date.now() - t0, detail: detail || '' }; } catch (err) { return { ok: false, ms: Date.now() - t0, detail: String(err.message || err).slice(0, 160) }; } };
  const out = [];
  for (const s of sources.all()) {
    if (s.kind === 'plexlive') { out.push({ name: s.name, kind: s.kind, ...(await timed(async () => `${(await plexlive.summary()).channels} channels`)) }); continue; } // (its lineup: Plex's channel service answering)
    if (s.kind === 'youtube') { out.push({ name: 'YouTube', kind: 'youtube', ...(await timed(async () => { const f = await youtube.feed('home'); return f.signedOut ? 'not signed in (search and Live still work)' : (f.items || []).length ? `${f.items.length} videos on Home` : ''; })) }); continue; }
    out.push({ name: s.name, kind: s.kind, ...(await timed(async () => { sources.homeChanged(s.id); const h = await sources.home(s.id); return h.stale ? 'slow: answered from the last copy' : `${(h.sections || []).length} ${(h.sections || []).length === 1 ? 'library' : 'libraries'}`; })) });
  }
  // The services signed in to with no source of their own (Netflix, Xbox, …): every one in public/services.js, each by its check (lib/servicecheck.js).
  for (const svc of SERVICES.filter(v => v.flag)) { const c = serviceChecks[svc.id]; if (c && c.on()) out.push({ name: svc.name, kind: svc.id, plain: true, ...(await timed(c.check)) }); }
  for (const pc of pcs.linked()) out.push({ name: pc.name, kind: 'pc', ...(await timed(async () => { const st = await pcs.status(pc.id); if (!st.online) throw new Error(st.error || 'not reachable (off, asleep, or TesFlix for PC isn’t running)'); return st.busy ? 'on, a game is running' : 'on'; })) });
  for (const c of ps.consoles()) out.push({ name: c.name, kind: 'ps', ...(await timed(async () => { const st = await ps.status(c.id); return st.state === 'ready' ? `on${st.app ? `, ${st.app}` : ''}` : st.state === 'standby' ? 'in rest mode (can be woken)' : (() => { throw new Error('not found on the network (off, or rest mode without network features)'); })(); })) });
  res.json({ list: out });
}));

// Which ways of converting video work on this server: a one-second test of each.
// (Hardware ones need the GPU passed to the container: /dev/dri for Intel and AMD.)
const ENCODER_TEST = {
  libx264: ['-c:v', 'libx264', '-preset', 'veryfast'],
  h264_qsv: ['-vf', 'format=nv12', '-c:v', 'h264_qsv'],
  h264_vaapi: ['-vaapi_device', process.env.VAAPI_DEVICE || '/dev/dri/renderD128', '-vf', 'format=nv12,hwupload', '-c:v', 'h264_vaapi'],
  h264_nvenc: ['-c:v', 'h264_nvenc'],
};
let encoderTest = null;
function testEncoder(name) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    let err = '', p;
    try { p = spawn(settings.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30', '-t', '1', ...ENCODER_TEST[name], '-f', 'null', '-'], { stdio: ['ignore', 'ignore', 'pipe'] }); }
    catch (e) { return resolve({ name, ok: false, why: e.message }); }
    const timer = setTimeout(() => p.kill('SIGKILL'), 15000);
    p.stderr.on('data', d => { err = (err + d).slice(-600); });
    p.on('error', e => { clearTimeout(timer); resolve({ name, ok: false, why: e.message }); });
    p.on('close', code => { clearTimeout(timer); resolve({ name, ok: code === 0, ms: Date.now() - t0, why: code === 0 ? '' : (err.trim().split('\n').pop() || `ffmpeg exited ${code}`).slice(0, 200) }); });
  });
}
app.get('/api/diag/encoders', wrap(async (req, res) => {
  if (!encoderTest || Date.now() - encoderTest.at > 10 * 60e3 || req.query.again) {
    const list = [];
    for (const name of ENCODERS) list.push(await testEncoder(name)); // one at a time: they share the GPU
    encoderTest = { at: Date.now(), inUse: settings.encoder, gpu: fs.existsSync('/dev/dri'), list };
  }
  res.json(encoderTest);
}));

// ---- Streams --------------------------------------------------------------

let active = 0;
const streams = new Set(); // what's playing: {stop}

// Is there room for one more video playing, for the person asking (who.ctx)? (friends.roomFor: MAX_STREAMS for everybody
// together, FRIEND_STREAMS of them for one friend.) A screen that changes what it plays asks for the new one a moment before
// it lets go of the old: wait that moment (the front and the rear changing at once, a quick run through channels) before
// saying no. Taken: an entry among the videos playing (`fields` with it: the admin's Live view, and its `stop`), counted
// until its `free()`. Null when there was no room (answered: 503) or the request went.
// A month's data used up (lib/limits.js): nothing new starts playing for that person until the month turns. What is
// already playing goes on to its end, and browsing goes on. Asked before anything is fetched for the video, so a
// provider's stream isn't opened for nothing. True: the request was answered (403).
function outOfData(res, me = who.ctx()) {
  if (me.role !== 'friend') return false;
  const cap = personLimits.of(me.uid).bytes;
  if (!Number.isFinite(cap) || ((friends.usage(me.uid) || {}).month || 0) < cap) return false;
  res.status(403).json({ error: 'You have used this month’s data on this TesFlix. It starts again on the 1st.', code: 'DATA_CAP' });
  return true;
}
async function takeRoom(req, res, fields) {
  const me = who.ctx();
  const mine = () => [...streams].filter(e => e.uid === me.uid).length;
  // What the owner set for this person on the admin page (lib/limits.js), else the container's MAX_STREAMS and FRIEND_STREAMS.
  const lim = me.role === 'friend' ? personLimits.of(me.uid) : null, most = personLimits.total();
  if (outOfData(res, me)) return null;
  const room = () => friends.roomFor(active, mine(), me.role === 'friend', most, lim ? lim.streams : Infinity);
  for (let i = 0; i < 12 && !room() && !res.destroyed; i++) await new Promise(r => setTimeout(r, 250));
  if (res.destroyed) return null;
  if (!room()) {
    res.status(503).json({ error: active >= most ? 'Too many videos are playing. Stop one and try again.' : 'You have as many videos playing as one person can. Stop one and try again.', code: 'BUSY' });
    return null;
  }
  active++;
  let freed = false;
  const entry = { uid: me.uid, stop: () => {}, car: String(req.query.car || '').slice(0, 64), at: Date.now(), ...fields,
    free: () => { if (!freed) { freed = true; active--; streams.delete(entry); } } };
  streams.add(entry);
  return entry;
}

// info.fallback: called instead of answering 502 when ffmpeg ends before any
// video (Plex's transcoder refused: convert here instead). info.done: cleanup.
// A video the vehicle stopped waiting for: recorded as a problem only once it had waited this long (s) for its first part.
const STALL_S = 20;
async function sendStream(req, res, args, info) {
  const entry = await takeRoom(req, res, { mode: info.mode || '', height: info.height || 0, kbps: limits(req).maxKbps || 0 }); // (the admin's Live view: which screen, how it is sent, its ffmpeg)
  if (!entry) { if (info.done) info.done(); return; }
  let ff;
  try { ff = spawn(settings.ffmpeg, args, { stdio: ['ignore', 'pipe', 'pipe'] }); }
  catch (err) { entry.free(); throw err; } // (it never ran: its place among the videos playing is given back)
  let stderr = '';
  let done = false, quit = ''; // (quit: ended by us before it finished, 'left' (the vehicle closed the request) or 'stopped' (another took its place))
  const began = Date.now();
  const finish = () => { if (!done) { done = true; entry.free(); if (info.done) info.done(); } };
  entry.stop = () => { quit = quit || 'stopped'; try { ff.kill('SIGKILL'); } catch {} finish(); };
  entry.pid = ff.pid;
  ff.stderr.on('data', d => { stderr = (stderr + d).slice(-4000); });
  ff.on('error', err => {
    finish();
    console.error('ffmpeg failed to start:', err.message);
    if (!res.headersSent) res.status(500).json({ error: 'ffmpeg isn’t available on the server' });
  });
  // Answer only once ffmpeg produces something: if it fails first (a source
  // refusing the request, a bad URL), the car gets a real error and retries.
  let started = false;
  ff.stdout.once('data', (chunk) => {
    if (req.timed) { req.timed.step('first of it sent'); req.timed.end({ mode: info && info.mode, height: info && info.height }); req.timed = null; }
    if (res.destroyed) return;
    started = true;
    res.status(200);
    res.set({
      'Content-Type': 'video/mp4',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
      'X-Duration': String(info.duration || 0),
      'X-Start': String(info.start || 0),
      'X-Video': info.mode,
      'X-Live': info.live ? '1' : '0',
      'X-Dvr': String(info.dvr || 0), 'X-Behind': String(info.behind || 0), // a live stream: how far back it can go (s), and how far back this one starts
      'X-Height': String(info.height || ''),
      'X-Speed': String(info.speed || 1),
    });
    res.write(chunk);
    mirror.tap(req, res, chunk, ff.stdout); // (a rear screen following this vehicle's front)
    ff.stdout.pipe(res);
  });
  ff.on('close', code => {
    finish();
    const why = stderr.trim().split('\n').slice(-3).join(' | ');
    if (code && code !== 255 && !res.destroyed) console.error(`ffmpeg exited ${code}: ${noPaths(why)}`);
    if (!started && quit) {
      // Ended by the vehicle (or another video) before the first of it came: not the source failing. A wait long enough to
      // be a stall is still recorded, saying so; a short one is nothing to record.
      const s = Math.round((Date.now() - began) / 1000), timed = req.timed; req.timed = null;
      if (s >= STALL_S) {
        const said = `the vehicle gave up after ${s} s with no video`;
        if (timed) timed.fail(new Error(said), { ref: log.ref(), detail: `${why} [tried: ${info.mode || '?'}; ${quit}]` });
        else log.problem({ ref: log.ref(), svc: 'video', op: 'stream', error: said, detail: `${why} [tried: ${info.mode || '?'}; ${quit}]` });
      }
      return;
    }
    if (!started) {
      const up = upstreamOf(why);
      if (info.stale && up.refused && !res.headersSent && !res.destroyed) {
        const was = req.timed; req.timed = null; // (the try that follows is timed by itself)
        const again = info.stale();
        if (again) { console.warn(`The source refused a kept link (${up.said}); looking it up again`); return Promise.resolve(again).catch((err) => answerError(req, res, err)); }
        req.timed = was;
      }
      if (info.fallback && !res.headersSent && !res.destroyed) {
        console.error(`Plex couldn’t convert this (${why.slice(0, 200)}); converting here instead`);
        return info.fallback();
      }
      if (info.refused && !res.headersSent && !res.destroyed) { // (a server shared with this account would not convert it: there is nothing else to try)
        info.refused();
        res.status(502).json({ error: 'The Plex server this is shared from wouldn’t convert it for this vehicle.', code: 'PLEX_REFUSED' });
        if (req.timed) { req.timed.fail(new Error('the shared server refused to convert')); req.timed = null; }
        return;
      }
      // One failure, one record: the service's own start (timed) when there is one, else the stream's; it says what the source
      // answered (status and host), so the ticket alone tells a refused link from a source that is down.
      // The record also says which way was being tried (info.mode) and, when Plex's own conversion was refused first, what Plex
      // said of it: asked of Plex already, so the answer to the screen doesn't wait for it.
      const ref = log.ref(), said = up.said ? `the source answered ${up.said}` : 'ffmpeg sent no video';
      const timed = req.timed; req.timed = null;
      const asked = info.ask ? Promise.resolve().then(info.ask).catch(() => '') : ''; // (the source asked for the file itself, now: its status in full)
      Promise.all([req.plexSaid || '', asked]).then(([plexSaid, fileSaid]) => {
        const detail = `${why} [tried: ${info.mode || '?'}${fileSaid ? `; asked again for the file, the source answered ${String(fileSaid).slice(0, 200)}` : ''}${plexSaid ? `; before it Plex would not convert, saying ${String(plexSaid).slice(0, 300)}` : ''}]`;
        if (timed) timed.fail(new Error(said), { ref, detail, upstream: up.said || undefined, retried: !!req.retried || undefined });
        else log.problem({ ref, svc: 'video', op: 'stream', error: said, detail, code, upstream: up.said || undefined });
      });
      if (!res.headersSent && !res.destroyed) res.status(502).json({ error: 'The source didn’t send any video. Trying again usually helps.', detail: noPaths(why).slice(0, 300), ref });
      return;
    }
    res.end();
  });
  req.on('close', () => { if (!done) { quit = quit || 'left'; ff.kill('SIGKILL'); } });
}

// Stopping (an update, a restart): no new requests, end every stream (that tells Plex to
// stop converting), leave every service's film as a person would (its site gives back the stream it counts; 2 s at most),
// then stop the browsers, end game sessions, write what's waiting to be saved, and exit.
let stopping = false;
function shutdown(why, code = 0) {
  if (stopping) return;
  stopping = true;
  console.log(`Stopping (${why})`);
  setTimeout(() => process.exit(code), 5000).unref(); // never hang: Docker kills at 10 s
  const step = (fn) => { try { fn(); } catch (err) { console.error('While stopping:', err.message); } };
  step(() => server.close());
  step(() => watchstate.flush()); // (what people watched in the last few seconds: lib/watchstate.js)
  step(() => { for (const s of [...streams]) s.stop(); });
  step(() => multiview.endAll()); // (each is among the streams too: this is for one that hadn't been counted yet)
  step(() => { for (const ws of wss.clients) ws.close(1001, 'server stopping'); });
  const t0 = Date.now();
  Promise.resolve().then(() => leaveFilms(WEB.values(), 2000)).catch(() => false).then((all) => {
    if (!all) console.warn(`While stopping: a film was still being left after ${Date.now() - t0} ms; its browser is stopped anyway`);
    stopRest(code, step);
  });
}
function stopRest(code, step) {
  step(() => spotify.shutdown());
  step(() => netflix.shutdown());
  for (const s of WEB.values()) step(() => s.shutdown());
  step(() => ytvplay.shutdown());
  step(() => primeplay.shutdown());
  step(() => appletv.shutdown());
  step(() => devbrowse.shutdown());
  step(() => remote.flush());
  step(() => auth.flush());
  step(() => friends.flushUsage());
  step(() => log.flush());
  step(() => tickets.flush());
  step(() => sessions.flush());
  step(() => warm.flush());
  step(() => config.save());
  setTimeout(() => process.exit(code), 800); // time for Plex to hear "stop" and game helpers to end
}
for (const sig of ['SIGTERM', 'SIGINT']) process.once(sig, () => shutdown(sig));
// Last resort. A promise nobody handled: log it and carry on. Anything worse: log it,
// stop cleanly and let Docker start the container again.
process.on('unhandledRejection', (err) => console.error('Unhandled:', err && err.stack || err));
process.on('uncaughtException', (err) => { console.error('Crashed:', err && err.stack || err); shutdown('crash', 1); });

const startOf = (req) => Math.max(0, Number(req.query.t) || 0);
// The picture a request may be sent: the size its screen asked for (q), under the server's own (MAX_HEIGHT, MAX_VIDEO_KBPS)
// and, for a friend, under the size the owner set for them (lib/limits.js).
const capFor = (req) => { const w = req.who || who.ctx(), h = w.role === 'friend' ? personLimits.of(w.uid).height : 0; return h ? { maxHeight: h, maxKbps: kbpsFor(h, settings) } : settings; }; // (a height of 0: no limit of their own)
const limits = (req) => ({ ...limitsFor(Number(req.query.q) || 0, capFor(req)), encoder: settings.encoder });

app.get('/api/stream/test', (req, res) => {
  if (!settings.testSource) return res.status(404).end();
  const start = startOf(req);
  const lim = limits(req);
  const args = buildArgs({
    input: 'testsrc2=size=1280x720:rate=30', inputFormat: 'lavfi',
    extraInputs: [{ input: 'sine=frequency=330:sample_rate=48000:beep_factor=4', inputFormat: 'lavfi' }],
    start, duration: Math.max(1, 600 - start), speed: speedOf(req.query.speed), ...lim,
  });
  sendStream(req, res, args, { duration: 600, start, speed: speedOf(req.query.speed), mode: `transcode:${settings.encoder}`, height: Math.min(720, lim.maxHeight) });
});

const paceKey = (req, car) => `${req.who && req.who.role === 'friend' ? req.who.uid : 'owner'}|${String(car || '').slice(0, 64)}`;
app.get('/api/stream/:sk/:id', wrap((req, res) => streamRoute(req, res)));
async function streamRoute(req, res) {
  if (outOfData(res)) return; // (whichever service the video is from)
  pace.watch(res, paceKey(req, req.query.car));
  if (req.params.sk === 'netflix') return netflix.streamFilm(req, res);
  if (WEB.has(req.params.sk)) return WEB.get(req.params.sk).streamFilm(req, res);
  if (req.params.sk === 'ytv') return ytvplay.stream(req, res, req.params.id);
  if (req.params.sk === 'prime') { if (!prime.on()) return res.status(404).json({ error: 'Amazon Prime Video is not enabled on this server' }); return primeplay.stream(req, res, req.params.id); }
  if (req.params.sk === 'appletv') { if (!appletv.on()) return res.status(404).json({ error: 'Apple TV is not enabled on this server' }); return appletv.stream(req, res, req.params.id); }
  const a = req.query.a !== undefined && req.query.a !== '' ? Number(req.query.a) : undefined;
  const lim = limits(req);
  // How long a video takes to start, from any source: found and checked, then the first of it sent (sendStream ends the timing).
  req.timed = log.timer(req.params.sk.slice(0, 24), 'video start', { item: `${req.params.sk}/${String(req.params.id).slice(0, 60)}`, car: String(req.get('x-tc-car') || '').slice(0, 12) });
  let p;
  try { p = await sources.playable(req.params.sk, req.params.id, { audio: Number.isInteger(a) ? a : undefined, maxHeight: lim.maxHeight, maxKbps: lim.maxKbps, hevc: hevcOf(req.query.hevc), v: req.query.v }); } // (v: a title's version chosen, else the best for this car)
  catch (err) { if (!(err.status < 500)) req.timed.fail(err); req.timed = null; throw err; } // (a refusal the video makes, a 4xx, is said to the person and is no problem of the server's)
  req.timed.step('found and checked');
  if (p.spotify) req.timed = null; // (Spotify times its own first sound: lib/spotify.js)
  let start = p.live ? startOf(req) : Math.min(startOf(req), Math.max(0, (p.duration || Infinity) - 1));
  // A source that has to be started partway in by its own means (a Twitch past broadcast): it answers with where to read from and the time that begins at.
  let restamp = false;
  if (p.fromTime && start > 0) { const r = await p.fromTime(start); p.url = r.url; start = r.start; restamp = true; }
  // Music: sound only (AAC in the same fragmented MP4 the car's player reads).
  if (p.spotify) return spotify.stream(req, res, req.params.id, start, { speed: req.query.speed, video: req.query.v === '1', dark: req.query.dark === '1', ctx: str(req.query.ctx, 40), after: str(req.query.after, 40) }); // Spotify's own player makes the sound (and an episode's picture)
  // A link the source no longer takes (a kept YouTube, YouTube Music or Twitch lookup, or a Stremio add-on's kept answer, whose address answers 403/404/410): what is kept goes,
  // it is looked up again and this same request runs once more, from the same place, before anyone is told (sendStream).
  // A second refusal drops it again and is said: Try again then looks it up afresh too.
  const stale = p.stale ? () => { p.stale(); if (req.retried) return null; req.retried = true; return streamRoute(req, res); } : null;
  if (p.audioOnly) return sendStream(req, res, buildArgs({ input: p.url, inputHls: !!p.inputHls, headers: p.headers, start, audioOnly: true }), { duration: p.duration, start, height: 0, mode: 'audio', stale });
  const copyVideo = canCopyVideo(p, { ...lim, hevc: hevcOf(req.query.hevc) }); // ('hevc': the screen decodes it; sent as it is)
  const height = copyVideo ? p.height : Math.min(p.height || lim.maxHeight, lim.maxHeight);
  const speed = p.live ? 1 : speedOf(req.query.speed);
  // A live stream that keeps its last while (YouTube): played from so many seconds behind live.
  const dvr = p.live && p.dvr ? p.dvr : null;
  const liveBack = dvr ? Math.round(Math.max(0, Math.min(Number(req.query.behind) || 0, dvr.window - 30)) / dvr.seg) : 0;
  const ours = () => {
    const args = buildArgs({ input: p.url, inputHls: !!p.inputHls, headers: p.headers, extraInputs: p.extraInputs || [], start, restamp, copyVideo, audioStream: p.audioStream, live: !!p.live, deinterlace: !!p.interlaced, speed, liveBack, ...lim });
    sendStream(req, res, args, { duration: p.duration, start, live: p.live, height, speed, dvr: dvr ? dvr.window : 0, behind: dvr ? Math.round(liveBack * dvr.seg) : 0, mode: copyVideo === 'hevc' ? 'copy:hevc' : copyVideo ? 'copy' : `transcode:${settings.encoder}`, stale, ask: p.ask });
  };
  // Plex converts what the car can't take as it is, like a Plex app; we only repackage it. A friend's shared server is
  // played as Plex's apps play it: the file as it is when its Plex says so and no subtitle is wanted, else its conversion,
  // with the chosen subtitle drawn in (`s`). Nothing else is tried there: a conversion it refuses is the answer.
  // On the owner's server, a subtitle drawn as pictures (a Blu-ray's) is drawn in the same way (`s`: lib/plex.js itemInfo
  // lists those only where Plex converts); text subtitles come apart from the picture.
  const sub = (p.plexOnly || (p.transcode && plex.transcodeEnabled())) && /^\d{1,12}$/.test(String(req.query.s || '')) ? String(req.query.s) : null;
  if (!sub && p.subtitleOff) await p.subtitleOff(); // (one TesFlix picked there before is put back to none)
  if (p.plexOnly && !sub && copyVideo && await p.decide({ maxHeight: lim.maxHeight, maxKbps: lim.maxKbps, hevc: copyVideo === 'hevc' }) === 'direct') return ours();
  if ((!copyVideo || p.plexOnly || sub) && p.transcode && (plex.transcodeEnabled() || p.plexOnly)) { // (PLEX_TRANSCODE=0 is for the owner's own server: a shared one's file is never converted here)
    const t = await p.transcode({ start, maxHeight: lim.maxHeight, maxKbps: lim.maxKbps, subtitle: sub });
    start = Math.floor(start); // (Plex starts on a whole second: its times are counted from there)
    const args = buildArgs({ input: t.url, inputHls: true, headers: t.headers, start, restamp: true, copyVideo: true, speed, ...lim });
    // If Plex refuses, convert here, and ask Plex why so Diagnostics can say.
    // (What Plex said is kept with the request: if converting here fails too, the problem's record says both. Problem #1016.)
    const fallback = () => { req.plexSaid = t.why().catch(() => ''); req.plexSaid.then(w => console.error(`Plex wouldn’t convert “${String(p.title || req.params.id).slice(0, 60)}”. Plex says ${w}`)); ours(); };
    const refused = () => { t.why().then(w => console.error(`The shared Plex server wouldn’t convert “${String(p.title || req.params.id).slice(0, 60)}”. Plex says ${w}`)).catch(() => {}); };
    return sendStream(req, res, args, { duration: p.duration, start, height, speed, mode: 'transcode:plex', done: t.stop, fallback: p.plexOnly ? null : fallback, refused: p.plexOnly ? refused : null });
  }
  ours();
}

// ---- Multi-view (lib/multiview.js, public/multiview.js) -------------------------------------------------------------
// One to four tiles from any of the person's sources on one screen, as one stream. A view is the person's and the screen's
// that started it (a screen of this sign-in's: playerScreen): nobody else reads, changes or ends it, another screen of
// theirs neither. A screen has one: a new one takes the place of the one it had. It counts as one video playing
// (takeRoom), and MAX_MULTIVIEWS of them run on the whole server, whoever's and whichever screen's (each is the work of
// several videos). Every change answers with the view's state (multiview.stateOf), which its events route sends again on
// every change.
const multiStarting = new Map(); // screen -> views being set up for it (counted with those playing, so two asked for at once can't both pass the limit)
const MULTI_START_MS = 40e3; // (set up in this long, or given up: a source that never answers holds no place)
const multiBusy = (n) => (n === 1 ? 'This server plays one multi-view at a time, and one is playing. Close it and try again.' : `This server plays ${n} multi-views at a time, and ${n} are playing. Close one and try again.`);
// A tile asked for: its source and title, and (a film) the second to start at.
const tileSpec = (t) => ({ sk: str(t && t.sk, 40), id: str(t && t.id, 300), t: t && t.t !== undefined && t.t !== null && t.t !== '' && Number.isFinite(Number(t.t)) ? Number(t.t) : undefined });
function viewOf(req) {
  const v = multiview.get(str(req.params.id, 24));
  if (!v || v.uid !== String(req.who.uid)) throw Object.assign(new Error('That multi-view has ended.'), { status: 404, code: 'MULTI_GONE' });
  if (playerScreen(req) !== v.car) throw Object.assign(new Error('Only the screen it plays on can do that.'), { status: 403, code: 'NOT_THIS_SCREEN' });
  return v;
}
app.post('/api/multi', wrap(async (req, res) => {
  const b = req.body || {}, car = playerScreen(req);
  if (!car) throw Object.assign(new Error('Only that screen can do that.'), { status: 403, code: 'NOT_THIS_SCREEN' });
  const tiles = Array.isArray(b.tiles) ? b.tiles.slice(0, 5).map(tileSpec) : [];
  if (tiles.length < 1 || tiles.length > 4 || tiles.some(t => !t.sk || !t.id)) throw Object.assign(new Error('A multi-view has one to four tiles.'), { status: 400, code: 'MULTI_TILES' });
  if (b.shape !== undefined && !multiview.SHAPES.includes(b.shape)) throw Object.assign(new Error('There is no such layout.'), { status: 400, code: 'MULTI_SHAPE' });
  for (const was of multiview.onScreen(car)) multiview.end(was); // (this screen's own: the new one takes its place)
  if (!settings.maxMultiviews) throw Object.assign(new Error('Multi-view is switched off on this server.'), { status: 403, code: 'MULTI_OFF' });
  // (Views being set up for this screen aren't counted: whichever is made last takes their place, below.)
  const starting = [...multiStarting].reduce((n, [c, k]) => n + (c === car ? 0 : k), 0);
  if (multiview.count() + starting >= settings.maxMultiviews) return res.status(503).json({ error: multiBusy(settings.maxMultiviews), code: 'MULTI_BUSY' }); // (as a video with no room is told: takeRoom)
  multiStarting.set(car, (multiStarting.get(car) || 0) + 1);
  let entry = null, v, timer = null, late = false;
  try {
    entry = await takeRoom(req, res, { car, mode: `multi:${settings.encoder}`, height: 1080, kbps: kbpsFor(1080, settings) });
    if (!entry) return;
    const made = multiview.create({ car, uid: req.who.uid, tiles, shape: b.shape === undefined ? 'grid' : b.shape });
    const deadline = new Promise((_, no) => { timer = setTimeout(() => { late = true; no(Object.assign(new Error('The multi-view didn’t start. Try again.'), { status: 503, code: 'MULTI_SLOW' })); }, MULTI_START_MS); });
    try { v = await Promise.race([made, deadline]); }
    catch (err) { if (late) { console.warn('Multi-view: not set up in 40 s; given up'); made.then(o => multiview.end(o), () => {}); } throw err; } // (what was half made ends when it is made)
  } catch (err) { if (entry) entry.free(); throw err; }
  finally { clearTimeout(timer); const n = (multiStarting.get(car) || 1) - 1; if (n > 0) multiStarting.set(car, n); else multiStarting.delete(car); }
  for (const o of multiview.onScreen(car)) if (o !== v) multiview.end(o); // (two asked for this screen at once: one view a screen, the last made)
  entry.stop = () => multiview.end(v);
  entry.pid = v.sheet.enc && v.sheet.enc.pid;
  v.onEnd.push(entry.free);
  res.json(multiview.stateOf(v));
}));
app.get('/api/multi/:id', wrap(async (req, res) => res.json(multiview.stateOf(viewOf(req)))));
// (Answered once its tiles have let their services go: a film of one of them played straight after finds its tab its own.)
app.delete('/api/multi/:id', wrap(async (req, res) => { await multiview.end(viewOf(req)); res.json({ ok: true }); }));
// The view's state as it changes (an event `state`, the whole of it each time): at once, on every change, and at least every
// 10 s; the last with `ended`, then the stream closes.
app.get('/api/multi/:id/events', wrap(async (req, res) => {
  const v = viewOf(req);
  res.status(200).set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no', Connection: 'keep-alive' });
  res.flushHeaders();
  res.write('retry: 3000\n\n');
  const stop = multiview.watch(v, (st) => res.write(`event: state\ndata: ${JSON.stringify(st)}\n\n`), () => res.end());
  req.on('close', stop);
}));
// A tile added in the lowest free slot (four already: 409), one taken away (the last: the view ends), one paused, played,
// moved in its film or brought back to live, and the shape and large tile.
app.post('/api/multi/:id/tiles', wrap(async (req, res) => {
  const v = viewOf(req), t = tileSpec(req.body);
  if (!t.sk || !t.id) throw Object.assign(new Error('Which title?'), { status: 400, code: 'MULTI_TILES' });
  await multiview.addTile(v, t);
  res.json(multiview.stateOf(v));
}));
app.delete('/api/multi/:id/tiles/:slot', wrap(async (req, res) => { const v = viewOf(req); multiview.removeTile(v, req.params.slot); res.json(multiview.stateOf(v)); }));
app.post('/api/multi/:id/tiles/:slot', wrap(async (req, res) => {
  const v = viewOf(req), b = req.body || {}, num = (x) => (x === undefined || x === null || x === '' ? undefined : Number(x));
  multiview.control(v, req.params.slot, { play: typeof b.play === 'boolean' ? b.play : undefined, seek: num(b.seek), skip: num(b.skip), live: b.live === true });
  res.json(multiview.stateOf(v));
}));
app.post('/api/multi/:id/shape', wrap(async (req, res) => {
  const v = viewOf(req), b = req.body || {};
  multiview.setShape(v, { shape: b.shape === undefined ? undefined : str(b.shape, 10), large: b.large === undefined || b.large === null ? undefined : Number(b.large) });
  res.json(multiview.stateOf(v));
}));
// The tile heard, as the screen chose it (which has switched already: public/multiview.js hearSlot). Its following screens
// and watch-along devices hear it from the view's state.
app.post('/api/multi/:id/heard', wrap(async (req, res) => { const v = viewOf(req); multiview.setHeard(v, (req.body || {}).slot); res.json(multiview.stateOf(v)); }));
// The view main screen `lead` plays now (what it reports names it): null when it plays none.
function viewPlayed(lead) {
  const v = multiview.forCar(lead), s = remote.stateOf(lead) || {};
  return v && !v.ended && s.view === 'player' && s.sk === 'multi' && String(s.id) === v.id ? v : null;
}
// A follower's read of the view `lead` plays (a following screen's, a watch-along device's): from the splitter's copy of
// the view's own stream, where it holds second ?t= (multiview.place), X-Start saying where, as its own screen reads it. It
// never counts as reading the view (multiview.reading): the view ends with its screen, whoever follows it. `keep()`
// registers the response to be cut when the follower goes (remote.holdStream, watch.track).
async function viewRead(lead, req, res, gone, keep) {
  const v = viewPlayed(lead);
  if (!v) return res.status(409).json({ error: 'The main screen’s stream doesn’t hold that moment', code: 'NOT_HELD' });
  const where = await multiview.place(v, req.query.t === undefined || req.query.t === '' ? NaN : Number(req.query.t), gone);
  if (gone()) { if (!res.headersSent) res.status(409).end(); return; }
  if (!where) return res.status(409).json({ error: 'The main screen’s stream doesn’t hold that moment', code: 'NOT_HELD' });
  res.set('X-Start', String(where.start));
  keep();
  mirror.serve(where.at, req, res);
}
// A follower's events of view `v`'s state (`view`: what it is told), or the state once (?once=1). `keep(res)`: as viewRead's.
function viewEvents(v, req, res, view, keep) {
  if (req.query.once === '1') return res.set('Cache-Control', 'no-store').json(view(v));
  res.status(200).set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no', Connection: 'keep-alive' });
  res.flushHeaders();
  res.write('retry: 3000\n\n');
  keep(res);
  const stop = multiview.watch(v, (st) => res.write(`event: state\ndata: ${JSON.stringify(st)}\n\n`), () => res.end(), view);
  req.on('close', stop);
}
// The sheet's stream from second ?t= of it (lib/multiview.js place): the splitter's copy, which every reader of the view
// shares (a reconnect reads on from where it was, the view carrying on meanwhile). Its X-Start is where it starts.
app.get('/api/multi/:id/stream', wrap(async (req, res) => {
  const v = viewOf(req);
  const done = multiview.reading(v);
  let gone = false;
  res.on('close', () => { gone = true; done(); });
  const where = await multiview.place(v, req.query.t === undefined || req.query.t === '' ? NaN : Number(req.query.t), () => gone);
  if (gone) return;
  if (!where) return res.status(v.ended ? 404 : 503).json({ error: v.ended ? 'That multi-view has ended.' : 'The multi-view didn’t start. Try again.', code: v.ended ? 'MULTI_GONE' : 'MULTI_SLOW' });
  res.set('X-Start', String(where.start));
  mirror.serve(where.at, req, res);
}));

app.use('/api', (req, res) => res.status(404).json({ error: 'That isn’t here any more.' }));
// Anything a route let slip: a plain answer, and a line in the log.
app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  const status = err.status && err.status >= 400 && err.status < 600 ? err.status : 500;
  if (status >= 500) console.error(`${req.method} ${req.path}:`, err.stack || err.message);
  answerError(req, res, err, status >= 500 ? 'Something went wrong on the server.' : err.message);
});

relay.setPort(settings.port);
guard.setPort(settings.port);
// Does this ffmpeg's HLS reader take -extension_picky? (YouTube audio needs it off.)
try { setHlsPickyOption(/extension_picky/.test(spawnSync(settings.ffmpeg, ['-hide_banner', '-h', 'demuxer=hls'], { encoding: 'utf8' }).stdout || '')); } catch {}
const server = app.listen(settings.port, () => {
  if (config.get().plex && config.get().plex.token) plex.refreshResources(who.OWNER); // (the servers shared with the owner, known before the first vehicle asks)
  // Warm-ups are for the people most recently here, the owner counted as anyone else: the five whose vehicles were last seen.
  const lastHere = (uid) => Math.max(0, ...(config.get().sessions || []).filter(s => (s.role === 'friend' ? String(s.uid) : 'owner') === String(uid)).map(s => s.seen || s.created || 0));
  const recent = (uids) => [...uids].sort((a, b) => lastHere(b) - lastHere(a)).slice(0, 5);
  netflix.warm(recent); // (each of those people's Netflix front page is read now, so it opens at once)
  signins.start({ people: recentPeople, checks: SIGNIN_CHECKS }); // (the first a few minutes from now, then one at a time)
  setTimeout(() => spotify.warm(recent), 2000).unref();
  // The builds this server has run, newest last (a problem is tied to the update it came in with), and its own checks:
  // now, and again once Chrome has had time to be fetched.
  const ran = config.get().builds || [];
  if (!ran.length || ran[ran.length - 1].build !== BUILD) config.update({ builds: [...ran, { build: BUILD, version: VERSION, at: Date.now() }].slice(-60) });
  log.note({ svc: 'server', op: 'started', who: 'owner', build: BUILD, version: VERSION });
  try { console.log(ps.networkLine()); } catch { /* a line for the log, no more */ }
  try { selfcheck.run(); } catch (err) { console.warn(`Start-up check: ${err.message}`); }
  setTimeout(() => { try { selfcheck.run({ late: true }); } catch {} }, 4 * 60e3).unref(); // (Spotify's pages then open without waiting for the control player)
  console.log(`TesFlix ${VERSION} (${BUILD}) listening on :${settings.port} (encoder ${settings.encoder}, max ${settings.maxHeight ? `${settings.maxHeight}p` : 'no height cap'} / ${settings.maxKbps ? `${settings.maxKbps} kb/s` : 'no rate cap'})`);
  { const gone = identity.retireSaved(config.get().sessions || []); for (const id of gone) { const s = auth.byId(id); if (s) { auth.revoke(id); freeCars(s); } } if (gone.length) console.log(`The list of people allowed in Settings is retired: ${gone.length} screen${gone.length === 1 ? '' : 's'} signed out. They sign in again as friends.`); }
  const allowed = identity.allowedList();
  if (allowed.env.length) console.log(`Sign-in allowed for: ${allowed.env.join(', ')}`);
  else if (identity.claimable()) console.log('No owner yet: the first Plex sign-in from your home internet becomes the owner. Set ALLOWED_USERS to choose who may sign in.');
  if (auth.accessCodeEnabled()) console.log('ACCESS_CODE is set: vehicles can also sign in with it.');
  youtube.autoUpdate();
  update.start(BUILD);
  const tidySessions = () => { for (const s of auth.prune()) freeCars(s); };
  tidySessions();
  setInterval(() => { try { tidySessions(); friends.pruneTokens(); } catch {} }, 6 * 3600e3).unref();
  const pruned = friends.pruneTokens();
  const folded = config.foldProfiles(['twitch', 'stremio', 'xbox', 'gfn', 'ytv']); // (lib/who.js acct: a sign-in is the account's, not a profile's)
  if (folded) console.log(`Sign-ins kept per Plex Home profile now belong to the account (${folded} moved)`);
  if (pruned) console.log(`Friends: deleted ${pruned} saved Plex sign-in${pruned === 1 ? '' : 's'} with no vehicle signed in`);
  const list = sources.all();
  console.log(list.length ? `Sources: ${list.map(x => `${x.name} (${x.kind})`).join(', ')}` : 'No sources yet: add one from the vehicle (Settings → Sources)');
});

// ---- Game streams (WebSocket /api/games/play) ----------------------------------
// The car opens /api/games/play?kind=ps&id=…&h=1080&fps=60&kbps=15000&hevc=1
// (kind=pc: id is <pc id>:<game key>).
// Same sign-in cookie as the rest of the API.
const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024, perMessageDeflate: false });
server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, 'http://x');
  if (devbrowse.isSocket(url.pathname)) return void devbrowse.upgrade(req, socket, head).catch(() => socket.destroy()); // (Browser: its own checks)
  const gfnSignal = url.pathname === '/api/gfn/signal'; // (GeForce NOW's handshake only: the car holds that stream itself)
  const nfView = url.pathname === '/api/netflix/view'; // (a live picture of the person's Netflix: lib/netflix.js)
  const webView = WEB.get((/^\/api\/web\/([a-z0-9]+)\/view$/.exec(url.pathname) || [])[1]) || null; // (the same for Disney+, HBO Max, …)
  const atvView = url.pathname === '/api/appletv/view' && appletv.on(); // (a live picture of the person's Apple TV tab, for its sign-in: lib/appletv.js; refused outright while it is off)
  const gfnAds = url.pathname === '/api/gfn/adview'; // (GeForce NOW's advertisements, played in a Chrome here: lib/games/gfn-adview.js)
  const watch = url.pathname === '/api/games/watch'; // (the rear screen watching the front's game: lib/mirror.js)
  if (url.pathname !== '/api/games/play' && !gfnSignal && !gfnAds && !nfView && !atvView && !webView && !watch) return socket.destroy();
  req.get = (h) => req.headers[String(h).toLowerCase()];
  // Only from our own pages: a browser always says where a socket was opened from.
  let from = ''; try { from = new URL(req.headers.origin).host; } catch {}
  if (!from || (from !== req.headers.host && from !== req.headers['x-forwarded-host'])) { socket.write('HTTP/1.1 403 Forbidden\r\n\r\n'); return socket.destroy(); }
  const gs = auth.sessionOf(req);
  // A PC and a PlayStation are the owner's. A cloud game service is each person's own
  // account (their own sign-in), so a friend who is let in may play theirs.
  const refuse = () => { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); socket.destroy(); };
  if (!gs || (gs.role === 'friend' && !nfView && !atvView && !webView && !watch && !['xbox', 'xhome'].includes(url.searchParams.get('kind')) && !(url.searchParams.get('kind') === 'ps' && String(url.searchParams.get('id') || '').startsWith('psn:')) && !gfnSignal && !gfnAds)) return refuse();
  const open = () => wss.handleUpgrade(req, socket, head, (ws) => who.run(sessionWho(gs), () => { // (as this person: their own Xbox sign-in)
    countSocket(ws, gs.role === 'friend' ? gs.uid : 'owner'); // (a game, Netflix's live picture, a rear screen's copy: countOut, above)
    const q = url.searchParams;
    if (gfnAds) {
      // The player's page is opened at the address this server is reached at (Google asks where an advertisement is shown); with none, at its own.
      // A Chrome on this server opens it, so it is never where a friend's request says the server is: PUBLIC_URL if set, else where
      // the owner last reached this server (their own request may say), else this machine.
      const said = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https' && HOST_OK.test(String(req.headers.host || '')) ? String(req.headers.host).toLowerCase() : '';
      if (said && gs.role !== 'friend' && said !== config.get().reachedAt) config.update({ reachedAt: said });
      const at = gs.role !== 'friend' ? said : (config.get().reachedAt || '');
      const pub = settings.publicUrl || (at ? `https://${at}` : '');
      gfnAdview.view(ws, `${pub || `http://127.0.0.1:${settings.port}`}/gfn-ads`).catch((err) => { try { ws.send(JSON.stringify({ t: 'error', reason: log.withRef(err.message, { svc: 'gfn', op: 'advertisements' }) })); ws.close(); } catch {} });
      return;
    }
    // A service's live page brings its tab to the front: not while another of the person's screens plays that service
    // (lib/players.js; another service has a Chrome of its own). (A phone signing in by its code is let through: `c`.)
    const viewSk = nfView ? 'netflix' : atvView ? 'appletv' : webView ? webView.id : '';
    const other = viewSk && !q.get('c') ? players.elsewhere(sessionWho(gs), q.get('car'), viewSk) : null;
    if (other) { try { ws.send(JSON.stringify({ t: 'error', reason: players.said(other) })); ws.close(); } catch {} return; }
    // A sign-in this screen claimed (POST /api/car/take with `signin`) holds while its live page is open.
    if (nfView || webView || atvView) ws.on('close', players.viewing(sessionWho(gs), q.get('car'), nfView ? 'netflix' : atvView ? 'appletv' : webView.id));
    if (nfView) { netflix.view(ws).catch((err) => { try { ws.send(JSON.stringify({ t: 'error', reason: log.withRef(err.message, { svc: 'netflix', op: 'live picture', code: err.code }) })); ws.close(); } catch {} }); return; }
    if (webView) { webView.view(ws).catch((err) => { try { ws.send(JSON.stringify({ t: 'error', reason: log.withRef(err.message, { svc: webView.id, op: 'live picture', code: err.code }) })); ws.close(); } catch {} }); return; }
    if (atvView) { appletv.view(ws).catch((err) => { try { ws.send(JSON.stringify({ t: 'error', reason: log.withRef(err.message, { svc: 'appletv', op: 'live picture', code: err.code }) })); ws.close(); } catch {} }); return; }
    if (watch) {
      let lead = null, fid = '';
      { const id = String(q.get('car') || ''); if (remote.openedBy(id, gs.id)) { fid = id; lead = remote.leadOf(fid); } } // (this sign-in's own following screen, open now: never another's named, to watch or play a game it wasn't allowed)
      if (!lead || !mirror.watchGame(lead, ws, () => remote.leadOf(fid) === lead && remote.levelOf(lead, fid) !== 'watch')) { ws.close(4004, 'nothing to watch'); return; } // (its controller reaches the game at "control" and above: this screen's level there)
      const let_go = remote.holdStream(fid, () => { try { ws.close(4004, 'not following'); } catch {} }); // (cut at once when it stops following, or is removed)
      ws.on('close', let_go);
      return;
    }
    if (q.get('car') && boundTo(null, String(q.get('car')), gs)) mirror.tapGame(String(q.get('car')), ws); // (a rear screen may watch it. The screen's own: another sign-in's game never takes the place of its game for its followers)
    const ownScreen = (id) => id && boundTo(null, String(id), gs) ? String(id) : ''; // (which screen it is played on, for the session's log)
    if (gfnSignal) { try { gfn.signal(ws, { kbps: Number(q.get('kbps')) || 12000, car: ownScreen(q.get('screen')) }); } catch (err) { try { ws.send(JSON.stringify({ t: 'quit', error: true, reason: log.withRef(err.message, { svc: 'gfn', op: 'game' }) })); ws.close(); } catch {} } return; }
    try {
      const opts = { height: Number(q.get('h')), fps: Number(q.get('fps')), kbps: Number(q.get('kbps')), hevc: q.get('hevc') === '1', pad: q.get('pad') === 'ps' ? 'ps' : '', auto: q.get('auto') === '1', car: ownScreen(q.get('car')) }; // (auto: the picture follows the vehicle's connection, lib/games/relay.js)
      const failed = (err) => { const ref = log.fail({ svc: q.get('kind') || 'game', op: 'game start', error: err.message, code: err.code, status: err.status }); try { ws.send(JSON.stringify({ t: 'quit', error: true, ref, reason: err.message, text: q.get('kind') === 'pc' && err.status ? err.message : undefined })); ws.close(); } catch {} };
      // How long a game takes from being asked for to its stream being set going (the session's own log has the rest).
      const gt = log.timer(String(q.get('kind') || 'game').slice(0, 12), 'game start');
      const timedStart = (pr) => pr.then(() => gt.end(), (err) => { gt.end({ failed: true }); failed(err); });
      if (q.get('kind') === 'ps') timedStart(ps.stream(ws, String(q.get('id') || ''), opts));
      else if (q.get('kind') === 'pc') timedStart(pcs.stream(ws, String(q.get('id') || ''), opts));
      else if (q.get('kind') === 'xbox') timedStart(xbox.stream(ws, String(q.get('id') || '').slice(0, 40), opts));
      else if (q.get('kind') === 'xhome') timedStart(xbox.stream(ws, String(q.get('id') || '').slice(0, 40), { ...opts, home: true })); // (the person's own console)
      else ws.close(4000, 'unknown');
    } catch (err) {
      try { ws.send(JSON.stringify({ t: 'quit', error: true, reason: err.message })); ws.close(); } catch {}
    }
  }));
  if (gs.role !== 'friend') return open();
  friends.state(gs.uid).then(st => (st === 'on' ? open() : refuse()), refuse);
});

// For the tests (test/watch-test.mjs walks every route this server has).
export { app, server };
