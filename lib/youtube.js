// YouTube, signed in the way a smart TV signs in: the car shows a code, you
// approve it at google.com/device on your phone, and TesFlix shows your Home,
// subscriptions, history and library. Account data comes from YouTube's own
// API via youtubei.js; the video itself comes from yt-dlp (H.264 + AAC,
// played through the same player as everything else, so it works in Drive).
//
// To Google this looks like the YouTube TV app signing in. It can send a
// "new sign-in" alert, and YouTube could restrict that sign-in.
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtempSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Innertube, Player, Platform } from 'youtubei.js';
import * as log from './log.js';
import * as config from './config.js';
import { settings } from './config.js';
import * as who from './who.js';
import * as friends from './friends.js';
import { refusedGrant } from './signins.js';
import { isFinished } from '../public/finished.js';

// Each person has their own YouTube: the owner's sign-in and history live in
// config.youtube, a friend's with the friend (friends.js). Profiles share their person's.
const uidNow = () => who.ctx().uid;
const stateFor = (uid) => uid === 'owner' ? config.get().youtube || {} : friends.youtubeState(uid);
const setStateFor = (uid, patch) => uid === 'owner' ? config.update({ youtube: { ...stateFor('owner'), ...patch } }) : friends.setYoutubeState(uid, patch);
const state = () => stateFor(uidNow());
const setState = (patch) => setStateFor(uidNow(), patch);
// YouTube is each person's own switch, like every service someone signs in to themselves.
// Someone who has never chosen follows what the owner had (it was one switch for everyone
// until 2026-12-01, on unless the owner turned it off).
export const enabled = () => { const mine = state().enabled; return mine === undefined ? stateFor('owner').enabled !== false : !!mine; };
export function setEnabled(on) { setState({ enabled: !!on }); }
// YouTube Music (lib/ytmusic.js) is each person's own choice: on once they've signed in to
// YouTube, unless they turned it off; someone signed out can turn it on to search and play.
export const musicOn = () => enabled() && (state().music === undefined ? !!state().credentials : !!state().music);
export function setMusic(on) { setState({ music: !!on }); }
export const musicKey = () => (state().credentials ? uidNow() : ''); // whose library a kept page is

// ---- yt-dlp -----------------------------------------------------------------------

const ytdlpCmd = () => settings.ytdlp; // ['yt-dlp'] or e.g. ['python', '-m', 'yt_dlp'] for development

function run(args, { timeoutMs = 45000, quiet = false } = {}) { // quiet: the error is yt-dlp's own line, not said or logged here
  const [cmd, ...pre] = ytdlpCmd();
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, [...pre, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    const out = []; let err = '';
    const timer = setTimeout(() => { p.kill('SIGKILL'); reject(Object.assign(new Error('YouTube took too long to answer'), { status: 504 })); }, timeoutMs);
    p.stdout.on('data', d => out.push(d));
    p.stderr.on('data', d => { err = (err + d).slice(-3000); });
    p.on('error', e => { clearTimeout(timer); reject(Object.assign(new Error(`yt-dlp isn’t available (${e.message})`), { status: 500 })); });
    p.on('close', code => {
      clearTimeout(timer);
      if (code === 0) return resolve(Buffer.concat(out).toString('utf8'));
      const line = err.trim().split('\n').filter(l => /ERROR/.test(l)).pop() || err.trim().split('\n').pop() || `yt-dlp exited ${code}`;
      if (quiet) return reject(Object.assign(new Error(line), { status: 502, raw: line }));
      const r = refusalOf(line);
      if (!r.kind) console.warn(`YouTube: ${line.replace(/^ERROR:\s*/, '').slice(0, 300)}`);
      reject(Object.assign(new Error(r.message), { status: r.status, code: r.code, kind: r.kind, raw: line })); // (raw: yt-dlp's own line, kept with a problem or a refusal's note)
    });
  });
}

// Movies and shows from YouTube's paid channels (HBO Max, Paramount+…) show up in
// signed-in feeds but can't be played here. Feeds skip what looks paid, and any
// video yt-dlp says needs paying for is remembered and hidden from then on.
const PAID_ERR = /requires payment|purchase|rent this|primetime|paid channel|only available (?:to|for) .*subscri|subscribe to .* to watch/i;
const PAID_JSON = /BADGE_STYLE_TYPE_YPC|ypcTrailer|ypcOffer|PRIMETIME|"offerId"|Free with ads|(?:LOCKUP|TILE)_CONTENT_TYPE_(?:MOVIE|SHOW)|unpluggedRenderer/;
const MOVIE_LINE = /•[^•]*•\s*(?:19|20)\d{2}\b/; // "HBO Max • Action • 2021"
const paidIds = () => new Set(stateFor('owner').paid || []);
function rememberPaid(id) {
  const list = (stateFor('owner').paid || []).filter(x => x !== id);
  list.push(id);
  setStateFor('owner', { paid: list.slice(-500) });
}

/** What YouTube's refusal (yt-dlp's error line, or the reason in a player answer) means: {kind, status, code, message}.
 *  A refusal the video itself makes (age-restricted, private, members only, paid, not in this country, gone, not started)
 *  has a kind and a 4xx: it is said to the person and is not a problem of the server's. YouTube turning the server away (a
 *  bot check, "try again later") and anything not recognised stay failures (5xx, reported). */
export function refusalOf(line) {
  const l = String(line || '').replace(/^ERROR:\s*(\[[^\]]+\]\s*[\w-]+:\s*)?/, '');
  const r = (kind, status, code, message) => ({ kind, status, code, message });
  if (/confirm (?:that )?you.?re not a bot/i.test(l)) return r('', 503, 'YT_BOT', 'YouTube wants to check this isn’t a bot. Try again in a minute.');
  if (/try again later|too many requests|HTTP Error 429/i.test(l)) return r('', 503, 'YT_BUSY', 'YouTube is turning this server away just now. Try again later.');
  if (/confirm your age|age[- ]restricted|inappropriate for some users/i.test(l)) return r('age', 403, 'YT_AGE', 'This video is age-restricted.');
  if (/private video/i.test(l)) return r('private', 403, 'YT_PRIVATE', 'This video is private.');
  if (/members[- ]only|\bmembers\b|join this channel/i.test(l)) return r('members', 403, 'YT_MEMBERS', 'This video is for channel members only.');
  if (PAID_ERR.test(l)) return r('paid', 403, 'YT_PAID', 'This needs a paid YouTube channel, which TesFlix can’t play.');
  if (/available in your country|geo[- ]?restrict/i.test(l)) return r('region', 403, 'YT_REGION', 'This video isn’t available in this country.');
  if (/live event will begin|premieres? in|scheduled/i.test(l)) return r('upcoming', 409, 'YT_UPCOMING', 'This hasn’t started yet.');
  if (/not available on this app|latest version/i.test(l)) return r('', 502, undefined, 'YouTube wouldn’t play this video.'); // (YouTube refusing how it was asked: ours to fix)
  if (/video unavailable|no longer available|has been removed|been terminated|does not exist|(?:is not|isn.t) available/i.test(l)) return r('gone', 404, 'YT_GONE', 'This video isn’t available.');
  return r('', 502, undefined, 'YouTube wouldn’t play this video.');
}

// A refusal is remembered for a while (`${person}:${id}`; no person: the lookup without an account, the same for everyone),
// so a second tap, Try again or a following screen seconds later is answered at once instead of asking YouTube again.
const REFUSED_FOR = { upcoming: 60e3 }, REFUSED_MOST = 10 * 60e3;
const refusedMem = new Map(); // `${uid}:${id}` | `:${id}` -> {at, kind, status, code, message, raw}
function remembered(k) {
  const r = refusedMem.get(k);
  if (r && clock() - r.at < (REFUSED_FOR[r.kind] || REFUSED_MOST)) return r;
  if (r) refusedMem.delete(k);
  return null;
}
function remember(k, id, e) {
  refusedMem.delete(k);
  refusedMem.set(k, { at: clock(), kind: e.kind, status: e.status, code: e.code, message: e.message, raw: e.raw });
  if (refusedMem.size > 500) refusedMem.delete(refusedMem.keys().next().value);
  try { log.note({ svc: 'youtube', op: 'refused', item: id, why: e.kind, code: e.code, raw: e.raw }); } catch {} // (once a look-up, not on an answer from memory)
}
const fromMemory = (r) => Object.assign(new Error(r.message), { status: r.status, code: r.code, kind: r.kind, raw: r.raw });

let jsRuntimes = null; // does this yt-dlp take --js-runtimes (needed for YouTube since late 2025)?
async function baseArgs() {
  if (jsRuntimes === null) {
    // A look that failed (a busy start, yt-dlp replacing itself) isn't an answer: this once goes without, and the next asks
    // again. Kept as "no", every video failed until a restart.
    try { jsRuntimes = /--js-runtimes/.test(await run(['--help'], { timeoutMs: 15000 })); } catch { return ['--no-warnings', '--no-playlist']; }
  }
  return ['--no-warnings', '--no-playlist', ...(jsRuntimes ? ['--js-runtimes', 'node'] : [])];
}

export async function ytdlpVersion() {
  try { return (await run(['--version'], { timeoutMs: 10000 })).trim(); } catch (e) { return null; }
}

// How the daily update went (Settings → Diagnostics shows it).
// Kept in /config so a restart doesn't forget when it last worked.
const update = { on: process.env.YTDLP_AUTOUPDATE !== '0', okAt: 0, failAt: 0, error: '' };
let updateRead = false;
function readUpdate() {
  if (updateRead) return;
  updateRead = true;
  try { const was = stateFor('owner').ytdlpUpdate || {}; update.okAt = Number(was.okAt) || 0; update.failAt = Number(was.failAt) || 0; update.error = String(was.error || '').slice(0, 200); } catch {}
}
const keepUpdate = () => { try { setStateFor('owner', { ytdlpUpdate: { okAt: update.okAt, failAt: update.failAt, error: update.error } }); } catch {} };
export const updateInfo = () => { readUpdate(); return { ...update }; };

// Keep yt-dlp current: YouTube changes often and old versions stop working.
export function autoUpdate() {
  if (process.env.YTDLP_AUTOUPDATE === '0') return;
  const go = () => run(['-U', '--update-to', 'stable'], { timeoutMs: 120000 })
    .then(out => { const l = out.trim().split('\n').pop(); if (l) console.log(`yt-dlp: ${l}`); jsRuntimes = null; readUpdate(); update.okAt = Date.now(); update.error = ''; keepUpdate(); })
    .catch((err) => { readUpdate(); update.failAt = Date.now(); update.error = String(err.raw || err.message || err).replace(/^ERROR:\s*/, '').slice(0, 200); keepUpdate(); console.error(`yt-dlp couldn’t update itself: ${update.error}`); });
  setTimeout(go, 20000);
  setInterval(go, 24 * 3600e3).unref();
}

const resolved = new Map(); // `${id}:${h}` -> {at, info}: looked up without an account, for anyone
const resolving = new Map(); // `${id}:${h}` -> Promise (one yt-dlp run per video at a time)
// Looked up as one person, with their own YouTube sign-in (an age-restricted video): theirs alone, never handed to anyone else.
const resolvedMine = new Map(); // `${uid}:${id}:${h}` -> {at, info}
const resolvingMine = new Map(); // `${uid}:${id}:${h}` -> Promise
const KEEP_LOOKUP = 60 * 60e3;
// A lookup is kept an hour, and never past what its links say they last (`expire`, in their path or query), less 10 minutes.
export function linkExpiry(url) {
  try { const u = new URL(url), seg = u.pathname.split('/'), i = seg.indexOf('expire'); return (Number(i >= 0 ? seg[i + 1] : u.searchParams.get('expire')) || 0) * 1000; } catch { return 0; }
}
const keepUntil = (info, now = Date.now()) => {
  const ends = [info && info.video && info.video.url, info && info.audio && info.audio.url].map(linkExpiry).filter(x => x > 0);
  return Math.min(now + KEEP_LOOKUP, ...ends.map(x => x - 10 * 60e3));
};
const fresh = (hit) => !!hit && Date.now() < (hit.until || hit.at + KEEP_LOOKUP);
/** A video's links were refused (a 403/404/410 from YouTube on a stream): what is kept of it goes, for everyone (the lookup
 *  without an account) and for the person asking (theirs), so the next ask looks it up again. */
export function drop(id) {
  const mine = `${uidNow()}:${id}:`;
  for (const k of [...resolved.keys()]) if (k.startsWith(`${id}:`)) resolved.delete(k);
  for (const k of [...resolvedMine.keys()]) if (k.startsWith(mine)) resolvedMine.delete(k);
}

// Stream URLs plus metadata for one video, at most `maxHeight` tall. A lookup takes
// ~5 s (yt-dlp), so results are kept an hour and overlapping asks share one run.
// Every video is looked up without an account. Only when YouTube says it is age-restricted, and the person asking is signed
// in to YouTube here, is it asked again as them (`asPerson`); never for a warm-up, which nobody has asked to play yet.
export function resolve(id, maxHeight = 1080, { warm = false } = {}) {
  if (!/^[\w-]{11}$/.test(id)) return Promise.reject(Object.assign(new Error('Not a YouTube video'), { status: 404 }));
  const key = `${id}:${maxHeight}`;
  const hit = resolved.get(key);
  if (fresh(hit)) return Promise.resolve(hit.info);
  const uid = uidNow();
  const mine = resolvedMine.get(`${uid}:${key}`);
  if (fresh(mine)) return Promise.resolve(mine.info);
  const no = remembered(`:${id}`);
  if (no) return no.kind === 'age' && !warm ? asPerson(id, maxHeight, uid) : Promise.reject(fromMemory(no));
  // (For a while after a bot check the signed-out look-up rests: the signed-in go straight to theirs, warm-ups wait.)
  if (resting()) {
    if (warm) return Promise.reject(Object.assign(new Error('YouTube wants to check this isn’t a bot. Try again in a minute.'), { status: 503, code: 'YT_BOT', kind: '' }));
    if (stateFor(uid).credentials) return asPerson(id, maxHeight, uid);
  }
  if (!resolving.has(key)) {
    resolving.set(key, (stand.anon || lookup)(id, maxHeight, key)
      .catch((e) => { if (e.kind) remember(`:${id}`, id, e); if (botLike(e)) botAt = clock(); throw e; })
      .finally(() => resolving.delete(key)));
  }
  const p = resolving.get(key);
  // (A bot check is YouTube turning this server's signed-out look-ups away for a while, more of them the more it looks up:
  // played, the video is looked up as the person instead, as an age-restricted one is, when they are signed in here.)
  return warm ? p : p.catch((e) => { if (e.kind === 'age' || (botLike(e) && stateFor(uid).credentials)) return asPerson(id, maxHeight, uid); throw e; });
}

let stand = {}; // (tests: stand-ins for the two look-ups)
const BOT_REST = 15 * 60e3; // after a bot check, the signed-out look-up rests this long
let botAt = -Infinity;
const resting = () => clock() - botAt < BOT_REST;
export const botLike = (e) => !!e && (e.code === 'YT_BOT' || e.code === 'YT_BUSY');
// An age-restricted video, for the person asking: as them if they are signed in to YouTube here, else they are told to sign in.
function asPerson(id, maxHeight, uid) {
  if (!stateFor(uid).credentials) return Promise.reject(Object.assign(new Error('This video is age-restricted. Sign in to YouTube to play it.'), { status: 403, code: 'YT_SIGNIN', kind: 'age' }));
  const no = remembered(`${uid}:${id}`);
  if (no) return Promise.reject(fromMemory(no));
  const k = `${uid}:${id}:${maxHeight}`;
  if (!resolvingMine.has(k)) {
    resolvingMine.set(k, (stand.mine || lookupAs)(id, maxHeight, k)
      .catch((e) => { if (e.kind) remember(`${uid}:${id}`, id, e); throw e; })
      .finally(() => resolvingMine.delete(k)));
  }
  return resolvingMine.get(k);
}
// What is kept of one person's: gone when they sign out of YouTube or are no longer a friend.
function dropMine(uid) {
  for (const m of [resolvedMine, refusedMem]) for (const k of [...m.keys()]) if (k.startsWith(`${uid}:`)) m.delete(k);
}
/** A friend switched off or declined (server.js): what is kept here of their YouTube goes. */
export function forget(uid) { dropMine(uid); clients.delete(uid); homeKept.delete(uid); }

// Look up a few videos before they're tapped (the top of a feed, or a card touched),
// one at a time in the background.
const warmQueue = [];
let warming = false;
export function warm(ids, maxHeight = 1080) {
  for (const id of ids) {
    if (!/^[\w-]{11}$/.test(id) || fresh(resolved.get(`${id}:${maxHeight}`)) || warmQueue.some(w => w.id === id)) continue;
    warmQueue.push({ id, maxHeight });
  }
  warmQueue.splice(0, Math.max(0, warmQueue.length - 6)); // only the latest few
  if (warming) return;
  warming = true;
  (async () => {
    while (warmQueue.length) {
      const w = warmQueue.pop(); // newest first: the card just touched
      await resolve(w.id, w.maxHeight, { warm: true }).catch(() => {}); // (without an account only: this loop runs as whoever started it, not whoever queued the video)
    }
    warming = false;
  })();
}

async function lookup(id, maxHeight, key) {
  // HLS first: its small segments are what YouTube's servers still hand out
  // freely; plain file links refuse big byte ranges (those go through the relay).
  const H = maxHeight;
  const fmt = `bv*[vcodec^=avc1][protocol^=m3u8][height<=${H}]+ba[protocol^=m3u8]/b[protocol^=m3u8][vcodec^=avc1][height<=${H}]/bv*[vcodec^=avc1][height<=${H}]+ba[ext=m4a]/b[ext=mp4][height<=${H}]/b[height<=${H}]/b`;
  let raw;
  try { raw = await run([...(await baseArgs()), '-J', '-f', fmt, `https://www.youtube.com/watch?v=${id}`]); }
  catch (e) { if (PAID_ERR.test(String(e.raw || e.message))) rememberPaid(id); throw e; }
  const d = JSON.parse(raw);
  const parts = d.requested_formats || [d];
  const v = parts.find(f => f.vcodec && f.vcodec !== 'none') || parts[0];
  // With two parts the other one is the audio (HLS audio often doesn't say its codec).
  const a = parts.find(f => f !== v && f.acodec && f.acodec !== 'none') || (parts.length > 1 ? parts.find(f => f !== v) : null);
  const hdr = (f) => Object.entries(f.http_headers || {}).map(([k, val]) => `${k}: ${val}\r\n`).join('');
  // (entry: yt-dlp's own for the track, as it says to fetch it (`impersonate`: as a browser would); subtitle() below hands it back)
  const subs = Object.entries(d.subtitles || {}).filter(([lang]) => lang !== 'live_chat').map(([lang, list]) => ({
    id: lang, label: (list.find(x => x.name) || {}).name || lang, url: (list.find(x => x.ext === 'vtt') || {}).url, entry: list.find(x => x.ext === 'vtt'),
  })).filter(x => x.url);
  const info = {
    id, title: d.fulltitle || d.title, channel: d.channel || d.uploader || '', channelId: d.channel_id, // (`title` of a live stream has the date and time put after it: `fulltitle` is the stream's own)
    duration: d.is_live ? 0 : Number(d.duration) || 0, live: !!d.is_live,
    began: d.is_live ? Number(d.release_timestamp) * 1000 || 0 : 0, // (when a live stream began, ms; 0 unknown)
    video: { url: v.url, headers: hdr(v), hls: /m3u8/.test(v.protocol || ''), codec: String(v.vcodec || '').startsWith('avc1') ? 'h264' : v.vcodec, height: v.height, kbps: Math.round(v.tbr || 0) },
    audio: a ? { url: a.url, headers: hdr(a), hls: /m3u8/.test(a.protocol || '') } : null,
    subs,
  };
  resolved.set(key, { at: Date.now(), until: keepUntil(info), info });
  if (resolved.size > 200) resolved.delete(resolved.keys().next().value);
  return info;
}

// ---- An age-restricted video, looked up as the person --------------------------------------
//
// yt-dlp can't use the sign-in TesFlix holds (its account sign-in is by browser cookies; it dropped this kind of sign-in in
// 2024), so the person's own player answer is asked for here, as YouTube's TV app asks for it with their sign-in, and turned
// into the same `info` a yt-dlp lookup gives. The TV app's links need no proof-of-origin token; they are scrambled the way
// YouTube's player unscrambles them, so youtubei.js runs that part of YouTube's player (fetched from YouTube, kept 6 hours).
// That code is YouTube's, so it never runs in the server (which holds everyone's sign-ins): each answer is worked out by a
// node of its own (lib/yt-eval.js) with Node's permission model (it may read its own script and nothing else: no writing,
// no network, no programs, no workers), no environment, an empty working folder, killed after 5 s, its answer at most
// 64 KB and only two strings taken from it; inside, a fresh vm context with a time limit as well.
const EVAL_JS = fileURLToPath(new URL('./yt-eval.js', import.meta.url));
const PERMISSION = process.allowedNodeEnvironmentFlags.has('--permission') ? '--permission' : process.allowedNodeEnvironmentFlags.has('--experimental-permission') ? '--experimental-permission' : '';
let evalDir = null;
/** YouTube's unscrambling code `code` run on {n, sp, sig}, in a node of its own: {sig, n} (strings or undefined). */
export function evalPlayer(code, env = {}, { timeoutMs = 5000, most = 64 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    if (!evalDir) { try { evalDir = mkdtempSync(join(tmpdir(), 'tesflix-yteval-')); } catch { evalDir = tmpdir(); } }
    const args = PERMISSION ? [PERMISSION, `--allow-fs-read=${EVAL_JS}`, EVAL_JS] : [EVAL_JS];
    const keep = process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot || 'C:\\Windows' } : {}; // (Windows can't start node without it; nothing else is passed)
    const p = spawn(process.execPath, args, { cwd: evalDir, env: keep, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let out = '', size = 0, over = false, done = false;
    const end = (fn, v) => { if (done) return; done = true; clearTimeout(timer); try { p.kill('SIGKILL'); } catch {} fn(v); };
    const timer = setTimeout(() => end(reject, new Error('YouTube’s player code took too long')), timeoutMs);
    p.stdout.on('data', (d) => { size += d.length; if (size > most) { over = true; end(reject, new Error('YouTube’s player code answered too much')); } else out += d; });
    p.stderr.on('data', () => {});
    p.on('error', (e) => end(reject, e));
    p.on('close', () => {
      if (over) return;
      let r = null; try { r = JSON.parse(out); } catch {}
      if (!r || typeof r !== 'object') return end(reject, new Error('YouTube’s player code gave no answer'));
      if (!r.ok) return end(reject, new Error(`YouTube’s player code failed: ${String(r.error || '').slice(0, 200)}`));
      const str = (v) => (typeof v === 'string' && v.length <= 4096 ? v : undefined);
      end(resolve, { sig: str(r.sig), n: str(r.n) });
    });
    p.stdin.on('error', () => {});
    p.stdin.end(JSON.stringify({ code: String(code), n: env.n, sp: env.sp, sig: env.sig }));
  });
}
Platform.shim.eval = (data, env) => evalPlayer(data.output, env);
const TV_UA = 'Mozilla/5.0 (ChromiumStylePlatform) Cobalt/Version'; // (youtubei.js's TV client: the links are fetched as it)
let ytPlayer = null, ytPlayerAsking = null; // {at, p}
function unscrambler() {
  if (ytPlayer && Date.now() - ytPlayer.at < 6 * 3600e3) return Promise.resolve(ytPlayer.p);
  if (!ytPlayerAsking) ytPlayerAsking = Player.create(undefined).then((p) => { ytPlayer = { at: Date.now(), p }; return p; }).finally(() => { ytPlayerAsking = null; });
  return ytPlayerAsking;
}
const notPlayed = (raw) => Object.assign(new Error('YouTube wouldn’t play this video.'), { status: 502, raw: String(raw).slice(0, 300) });

// An HLS list of every size: the size to play (H.264, the tallest up to `H`) and its sound when that is a list of its own.
export function pickHls(master, base, H) {
  const lines = String(master || '').split(/\r?\n/), abs = (u) => new URL(u.trim(), base).toString();
  const attr = (l, k) => { const m = new RegExp(`(?:^|[:,])${k}=("[^"]*"|[^,]*)`).exec(l); return m ? m[1].replace(/^"|"$/g, '') : ''; };
  const out = [];
  lines.forEach((l, i) => {
    if (!l.startsWith('#EXT-X-STREAM-INF:')) return;
    const uri = lines.slice(i + 1).find(x => x && !x.startsWith('#'));
    const codecs = attr(l, 'CODECS');
    if (!uri || (codecs && !/avc1/.test(codecs))) return;
    out.push({ url: abs(uri), height: Number((attr(l, 'RESOLUTION').split('x')[1])) || 0, kbps: Math.round(Number(attr(l, 'BANDWIDTH')) / 1000) || 0, group: attr(l, 'AUDIO') });
  });
  out.sort((a, b) => b.height - a.height || b.kbps - a.kbps);
  const v = out.find(x => x.height <= H) || out[out.length - 1];
  if (!v) return null;
  let audio = null;
  if (v.group) {
    const media = lines.filter(l => l.startsWith('#EXT-X-MEDIA:') && attr(l, 'TYPE') === 'AUDIO' && attr(l, 'GROUP-ID') === v.group && attr(l, 'URI'));
    const m = media.find(l => attr(l, 'DEFAULT') === 'YES') || media[0];
    if (m) audio = abs(attr(m, 'URI'));
  }
  return { video: v, audio };
}

// From a player answer's plain links: the H.264 picture (the tallest up to `H`) and the AAC sound (the original language's).
export function pickFiles(sd, H) {
  const ok = (f) => (f.url || f.signatureCipher || f.cipher) && !f.drmFamilies;
  const all = (sd && sd.adaptiveFormats) || [];
  const vids = all.filter(f => ok(f) && /^video\/mp4/.test(f.mimeType || '') && /avc1/.test(f.mimeType || '')).sort((a, b) => (b.height || 0) - (a.height || 0) || (b.bitrate || 0) - (a.bitrate || 0));
  const auds = all.filter(f => ok(f) && /^audio\/mp4/.test(f.mimeType || '') && (!f.audioTrack || f.audioTrack.audioIsDefault))
    .sort((a, b) => (a.isDrc ? 1 : 0) - (b.isDrc ? 1 : 0) || (b.bitrate || 0) - (a.bitrate || 0));
  const v = vids.find(f => (f.height || 0) <= H) || vids[vids.length - 1];
  if (v && auds[0]) return { video: v, audio: auds[0] };
  const both = ((sd && sd.formats) || []).filter(f => ok(f) && /avc1/.test(f.mimeType || '')).sort((a, b) => (b.height || 0) - (a.height || 0));
  const b = both.find(f => (f.height || 0) <= H) || both[both.length - 1];
  return b ? { video: b, audio: null } : null;
}

// YouTube's TV app at an older version (yt-dlp's `tv_downgraded`, 2026-12): asked for the same player answer with the same
// sign-in, it gives every H.264 size as a link. The current version (youtubei.js's TV client) gave them only as SABR, so
// 1080p was asked for and 360p played (2026-12-10). The request is made here: youtubei.js always sends its own version.
const TV_OLD = '5.20260707';
async function askPlayerOld(i, id, sts) {
  const o = i.session.oauth;
  if (o.shouldRefreshToken()) await o.refreshAccessToken();
  const token = o.oauth2_tokens && o.oauth2_tokens.access_token, c = i.session.context.client || {};
  if (!token) throw new Error('no access token');
  const r = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
    method: 'POST', signal: AbortSignal.timeout(15000),
    headers: { 'Content-Type': 'application/json', 'User-Agent': TV_UA, 'X-Youtube-Client-Name': '7', 'X-Youtube-Client-Version': TV_OLD, Origin: 'https://www.youtube.com', 'X-Goog-Visitor-Id': c.visitorData || '', Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      context: { client: { clientName: 'TVHTML5', clientVersion: TV_OLD, userAgent: TV_UA, hl: c.hl || 'en', gl: c.gl || 'US', visitorData: c.visitorData } },
      videoId: id, racyCheckOk: true, contentCheckOk: true,
      playbackContext: { contentPlaybackContext: { signatureTimestamp: sts, html5Preference: 'HTML5_PREF_WANTS' } },
    }),
  });
  if (!r.ok) throw new Error(`the player answered ${r.status}`);
  return r.json();
}
async function lookupAs(id, H, k) {
  const i = await client(); // (a sign-in Google has ended is ended here, and the person is signed out)
  if (!signedIn()) throw Object.assign(new Error('This video is age-restricted. Sign in to YouTube to play it.'), { status: 403, code: 'YT_SIGNIN', kind: 'age' });
  let pl, d;
  // The TV app's answer has no title or channel name (2026-12-09: its videoDetails has the length and the channel's id only):
  // those come from YouTube's public oEmbed, asked alongside, with no account.
  const named = fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}`, { signal: AbortSignal.timeout(8000) })
    .then(r => (r.ok ? r.json() : {})).catch(() => ({}));
  const timed = log.timer('youtube', 'age-restricted lookup'); // (each step's time: Settings → Diagnostics; kept only when it plays)
  try { pl = await unscrambler(); timed.step('player script'); } catch (e) { console.warn(`YouTube: couldn’t read YouTube’s player (${e.message})`); throw notPlayed(`player script: ${e.message}`); }
  try {
    // The TV app at an older version first: the current one gives the picture only as SABR (no links), so only its 360p
    // picture-and-sound file could play. The current one is asked only when the older one gives nothing to play.
    d = await askPlayerOld(i, id, pl.signature_timestamp).catch((e) => ({ failed: e }));
    const ps0 = d.playabilityStatus || {};
    if (d.failed || (ps0.status === 'OK' && !(pickFiles(d.streamingData, 1080) || {}).audio && !(d.streamingData || {}).hlsManifestUrl)) {
      if (d.failed) console.warn(`YouTube (as the person, older TV app): ${d.failed.message}`);
      const r = await i.actions.execute('/player', {
        videoId: id, racyCheckOk: true, contentCheckOk: true, client: 'TV', parse: false,
        playbackContext: { contentPlaybackContext: { signatureTimestamp: pl.signature_timestamp, html5Preference: 'HTML5_PREF_WANTS' } },
      });
      d = (r && r.data) || r || {};
    }
  } catch (e) {
    if (await endIfRefused(e)) throw signedOutErr();
    console.warn(`YouTube (as the person): ${e.message}`);
    throw Object.assign(new Error('YouTube didn’t answer. Try again.'), { status: 502, raw: String(e.message).slice(0, 300) });
  }
  timed.step('player answer');
  const ps = d.playabilityStatus || {};
  if (ps.status !== 'OK') {
    const em = ((ps.errorScreen || {}).playerErrorMessageRenderer) || {};
    const why = [text(ps.reason), text(em.reason), text(em.subreason)].filter(x => typeof x === 'string' && x).join(' ');
    const raw = `${ps.status || 'no status'}: ${why}`.slice(0, 300);
    const r = refusalOf(why);
    // Still age-restricted with the person's sign-in: their account isn't one YouTube lets watch it (not shown to be an adult).
    if (r.kind === 'age' || /AGE_|CONTENT_CHECK/.test(String(ps.status))) throw Object.assign(new Error('YouTube won’t play this age-restricted video for your account.'), { status: 403, code: 'YT_REFUSED', kind: 'age', raw });
    if (!r.kind) console.warn(`YouTube (as the person): ${raw}`);
    throw Object.assign(new Error(r.message), { status: r.status, code: r.code, kind: r.kind, raw });
  }
  const sd = d.streamingData || {}, vd = d.videoDetails || {};
  const live = !!vd.isLive || (!!vd.isLiveContent && !(Number(vd.lengthSeconds) > 0) && !!sd.hlsManifestUrl), headers = `User-Agent: ${TV_UA}\r\n`; // (the TV app's answer says isLiveContent, not isLive)
  let video = null, audio = null;
  if (sd.hlsManifestUrl) {
    const m = await fetch(sd.hlsManifestUrl, { headers: { 'User-Agent': TV_UA }, signal: AbortSignal.timeout(10000) }).then(r => (r.ok ? r.text() : '')).catch(() => '');
    const p = pickHls(m, sd.hlsManifestUrl, H);
    if (p) {
      video = { url: p.video.url, headers, hls: true, codec: 'h264', height: p.video.height, kbps: p.video.kbps };
      audio = p.audio ? { url: p.audio, headers, hls: true } : null;
    }
  }
  if (!video) {
    const p = pickFiles(sd, H);
    if (!p) {
      const n = ((sd.adaptiveFormats || []).length) + ((sd.formats || []).length);
      throw notPlayed(`as the person: no plain links (${n} formats${sd.serverAbrStreamingUrl ? ', SABR' : ''}${sd.hlsManifestUrl ? ', HLS unreadable' : ''})`);
    }
    const seen = new Map(); // (one n-parameter answer per lookup, as youtubei.js keeps it)
    try {
      video = { url: await pl.decipher(p.video.url, p.video.signatureCipher, p.video.cipher, seen), headers, hls: false, codec: 'h264', height: p.video.height || 0, kbps: Math.round((p.video.bitrate || 0) / 1000) };
      audio = p.audio ? { url: await pl.decipher(p.audio.url, p.audio.signatureCipher, p.audio.cipher, seen), headers, hls: false } : null;
    } catch (e) { console.warn(`YouTube: couldn’t unscramble a link (${e.message})`); ytPlayer = null; throw notPlayed(`unscramble: ${e.message}`); } // (next time YouTube's player is read again)
  }
  timed.step('links');
  const langs = new Set();
  const subs = ((((d.captions || {}).playerCaptionsTracklistRenderer) || {}).captionTracks || [])
    .filter(t => t && t.baseUrl && t.kind !== 'asr' && t.languageCode && !langs.has(t.languageCode) && langs.add(t.languageCode))
    .map(t => { const u = new URL(t.baseUrl, 'https://www.youtube.com'); u.searchParams.set('fmt', 'vtt'); return { id: t.languageCode, label: text(t.name) || t.languageCode, url: u.toString() }; });
  const began = live ? Date.parse(((((d.microformat || {}).playerMicroformatRenderer) || {}).liveBroadcastDetails || {}).startTimestamp || '') || 0 : 0;
  const o = await named;
  const info = {
    id, title: vd.title || String(o.title || ''), channel: vd.author || String(o.author_name || ''), channelId: vd.channelId,
    duration: live ? 0 : Number(vd.lengthSeconds) || 0, live, began,
    video, audio, subs, mine: true,
  };
  timed.end();
  resolvedMine.set(k, { at: Date.now(), until: keepUntil(info), info });
  if (resolvedMine.size > 200) resolvedMine.delete(resolvedMine.keys().next().value);
  return info;
}

// ---- Subtitles --------------------------------------------------------------------
//
// Every caption YouTube hands out comes from one address, www.youtube.com/api/timedtext: a track's own link, the subtitle
// renditions of its HLS manifest, YouTube's own web player. Asked too often from one network, Google answers it with its
// "Sorry… automated queries" page (429) for hours, to everything on that network: on 2026-12-08 every way of asking was
// refused, signed in or not, through yt-dlp as a browser, and YouTube's own site in Chrome. So the server alone decides
// when YouTube is asked, however many screens want a track:
// - one ask at a time for a video's track, shared by everyone waiting for it;
// - a track that came is kept 6 hours (the latest 40), every screen answered from here;
// - a track the video doesn't have is "none" (404) at once, nothing asked;
// - a refusal (429, 403, an empty or non-VTT answer, no answer) is remembered and the asks after it are answered from
//   memory (503 with `wait`, the seconds left) until YouTube is asked again: 1 min after the first refusal, doubling to
//   30 min (1, 2, 4, 8, 16, 30, 30…). A hiccup is over in a minute; Google's block lasts hours, and asking during it keeps
//   it going. A 429 refuses the whole address: every track waits it out. Choosing the track again on the main screen
//   (`pick`) asks again once the last ask is a minute old;
// - at most 6 asks a minute in all: a person starting videos or changing tracks asks a few, screens add none, so a burst
//   or a bug can't become a flood.
// Logged once per track and once when the address is refused (and when it is no longer), not on every ask.
const SUB_KEEP = 6 * 3600e3, SUB_KEPT = 40, SUB_FIRST = 60e3, SUB_MOST = 30 * 60e3, SUB_CEIL = 6;
const subMem = new Map(); // `${id}:${lang}` -> { vtt, at } | { fails, until, last, flight, why }
const subAsks = []; // when YouTube was asked for subtitles, the last minute's
let subHold = 0, subLast = 0, subRefused = false; // the address refused until; YouTube last asked at; the refusal logged
let clock = () => Date.now();
const subErr = (status, message, code, ms, quiet) => Object.assign(new Error(message), { status, code, quiet: !!quiet, ...(ms > 0 ? { wait: Math.ceil(ms / 1000) } : {}) });
const inMin = (ms) => (ms <= 60e3 ? 'a minute' : `${Math.ceil(ms / 60e3)} minutes`);
const isVtt = (t) => /^\uFEFF?WEBVTT/.test(String(t || ''));

// A video's tracks from whichever lookup is kept (any height: the one that plays; the person's own, for one looked up as
// them), else a new one.
function tracksOf(id) {
  for (const [k, hit] of resolved) if (k.startsWith(`${id}:`) && fresh(hit)) return Promise.resolve(hit.info);
  const mine = `${uidNow()}:${id}:`;
  for (const [k, hit] of resolvedMine) if (k.startsWith(mine) && fresh(hit)) return Promise.resolve(hit.info);
  return resolve(id);
}
/** A video's title, channel and length from whichever lookup is kept (lib/sources.js, a progress report), else a new one. */
export const details = (id) => tracksOf(id);

/** The WebVTT of video `id`'s subtitles `lang`. pick: the person chose the track just now. Throws 404 (no such track) or 503
 *  with `wait` seconds (YouTube refused, or it isn't time to ask again); `quiet`: an answer from memory, not to be logged. */
export async function subtitle(id, lang, { pick = false } = {}) {
  const key = `${id}:${lang}`;
  const kept = (m) => m && m.vtt != null && clock() - m.at < SUB_KEEP;
  let m = subMem.get(key);
  if (kept(m)) return m.vtt;
  if (m && m.flight) return m.flight;
  const sub = ((await tracksOf(id)).subs || []).find(x => x.id === String(lang));
  if (!sub) throw subErr(404, 'This video has no subtitles in that language', 'NO_SUBS');
  m = subMem.get(key); // (as it is now: another ask may have begun while the tracks were looked up)
  if (kept(m)) return m.vtt;
  if (m && m.flight) return m.flight;
  if (!m || m.vtt != null) m = { fails: 0, until: 0, last: 0 };
  const now = clock();
  if (pick) { m.fails = 0; m.until = Math.min(m.until, m.last + SUB_FIRST); subHold = Math.min(subHold, subLast + SUB_FIRST); }
  const until = Math.max(m.until, subHold);
  if (now < until) throw subErr(503, `${m.why || 'YouTube isn’t sending subtitles to this server just now'}. Trying again in ${inMin(until - now)}.`, 'SUBS_WAIT', until - now, true);
  while (subAsks.length && now - subAsks[0] >= 60e3) subAsks.shift();
  if (subAsks.length >= SUB_CEIL) throw subErr(503, 'Many subtitles were just asked of YouTube. Trying again in a minute.', 'SUBS_BUSY', subAsks[0] + 60e3 - now, true);
  subAsks.push(now); subLast = m.last = now;
  subMem.delete(key); subMem.set(key, m);
  m.flight = (async () => {
    const got = await askSub(id, sub).catch(e => ({ status: 0, text: '', error: e.message }));
    if (got.status === 200 && isVtt(got.text)) {
      subMem.delete(key); subMem.set(key, { vtt: got.text, at: clock() });
      let n = 0; for (const x of subMem.values()) if (x.vtt != null) n++;
      for (const [k, x] of subMem) { if (n <= SUB_KEPT) break; if (x.vtt != null) { subMem.delete(k); n--; } }
      if (subRefused) { subRefused = false; console.log('YouTube: sends subtitles again'); }
      return got.text;
    }
    m.fails++;
    const wait = Math.min(SUB_MOST, SUB_FIRST * 2 ** (m.fails - 1));
    m.until = clock() + wait;
    const said = got.status ? `${got.status}${got.status === 200 ? ', not subtitles' : ''}` : got.error || 'no answer';
    let first = m.fails === 1;
    if (got.status === 429) { // (Google refusing the address: no track is asked for meanwhile)
      subHold = Math.max(subHold, m.until);
      m.why = 'YouTube isn’t sending subtitles to this server just now';
      first = !subRefused;
      if (first) { subRefused = true; console.warn(`YouTube: refuses subtitles from this server’s address (429); asking again in ${inMin(wait)}, then less often`); }
    } else {
      m.why = 'YouTube didn’t send the subtitles';
      if (first) console.warn(`YouTube: no subtitles for ${id} (${lang}): ${said}; asking again in ${inMin(wait)}, then less often`);
      if (got.status !== 0) for (const k of [...resolved.keys()]) if (k.startsWith(`${id}:`)) resolved.delete(k); // (its links may be stale: new ones next time)
    }
    throw subErr(503, `${m.why}. Trying again in ${inMin(wait)}.`, 'SUBS_WAIT', wait, !first);
  })().finally(() => { m.flight = null; });
  for (const [k, x] of subMem) { if (subMem.size <= 400) break; if (!x.flight) subMem.delete(k); }
  return m.flight;
}

// How YouTube is asked for a track: by yt-dlp, from the lookup it already made (nothing looked up again), fetching it the
// way it says to (as a browser: the track's `impersonate`); the link fetched here when yt-dlp can't (none, or it failed
// without YouTube answering). {status, text}; status 0: YouTube didn't answer.
let askSub = async (id, sub) => {
  if (sub.entry) {
    const dir = await mkdtemp(join(tmpdir(), 'tesflix-subs-'));
    try {
      const lang = String(sub.id).replace(/[^\w-]/g, '');
      const info = { id, title: id, _type: 'video', extractor: 'youtube', extractor_key: 'Youtube', webpage_url: `https://www.youtube.com/watch?v=${id}`,
        formats: [{ format_id: 'none', url: 'https://www.youtube.com/', ext: 'mp4', protocol: 'https' }], subtitles: { [lang]: [sub.entry] } }; // (the format is never fetched: --skip-download)
      await writeFile(join(dir, 'info.json'), JSON.stringify(info));
      await run(['--no-warnings', '--load-info-json', join(dir, 'info.json'), '--skip-download', '--write-subs', '--sub-langs', lang, '--sub-format', 'vtt', '-P', dir, '-o', 's.%(ext)s'], { timeoutMs: 30000, quiet: true });
      const file = (await readdir(dir)).find(f => f.endsWith('.vtt'));
      if (file) return { status: 200, text: await readFile(join(dir, file), 'utf8') };
    } catch (e) {
      const http = /HTTP Error (\d{3})/.exec(String(e.raw || ''));
      if (http) return { status: Number(http[1]), text: '' };
    } finally { rm(dir, { recursive: true, force: true }).catch(() => {}); }
  }
  const r = await fetch(sub.url, { signal: AbortSignal.timeout(20000) });
  return { status: r.status, text: r.ok ? await r.text() : '' };
};

/** For the tests: what asks YouTube, a video's tracks, the clock, and the memory emptied. */
export const subsForTest = {
  ask: (fn) => { askSub = fn; }, clock: (fn) => { clock = fn; },
  tracks: (id, subs) => resolved.set(`${id}:1080`, { at: Date.now(), info: { subs } }),
  reset: () => { subMem.clear(); subAsks.length = 0; subHold = subLast = 0; subRefused = false; },
};
/** For the tests: what is kept of lookups and refusals, set and read directly. */
export const lookupsForTest = {
  refuse: (k, e) => remember(k, k.split(':')[1], e), remembered: (k) => remembered(k),
  mine: (uid, id, h, info) => resolvedMine.set(`${uid}:${id}:${h}`, { at: Date.now(), info }),
  anon: (id, h, info) => resolved.set(`${id}:${h}`, { at: Date.now(), info }),
  reset: () => { resolved.clear(); resolvedMine.clear(); refusedMem.clear(); stand = {}; botAt = -Infinity; },
  stand: (s) => { stand = s || {}; },
  keepUntil, kept: () => [...resolved.keys(), ...resolvedMine.keys()],
};

// ---- YouTube account (youtubei.js) -----------------------------------------------

// Google said no to the saved sign-in (revoked, expired), as opposed to not being reachable.
export const signInRefused = (msg) => /Invalid tokens|No tokens available|Access token not found|refresh access token: 4\d\d|Authorization server returned an error/i.test(String(msg));
// A saved sign-in ended by itself (server.js: lib/notices.js tells the person).
let onSignInEnded = () => {};
export const setOnSignInEnded = (fn) => { onSignInEnded = fn; };
// Is this failure Google ending the sign-in? A renewal youtubei.js says was refused ("Failed to refresh access token: 401")
// is asked of Google once more here, for its own word: only "invalid_grant" ends it. A 401 is also what a wrong client id
// read off YouTube's TV page gets (invalid_client), and that is ours to put right, not the person's sign-in gone.
async function refusedNow(i, creds, e) {
  const m = String((e && e.message) || '');
  if (!signInRefused(m)) return false;
  if (!/refresh access token: 4\d\d/.test(m)) return true; // (the tokens kept can't be used at all)
  const c = i && i.session && i.session.oauth && i.session.oauth.client_id, rt = creds && creds.refresh_token;
  if (!c || !c.client_id || !rt) return false;
  try {
    const r = await fetch('https://www.youtube.com/o/oauth2/token', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client_id: c.client_id, client_secret: c.client_secret, refresh_token: rt, grant_type: 'refresh_token' }), signal: AbortSignal.timeout(15000) });
    return refusedGrant(r.status, await r.json().catch(() => ({})));
  } catch { return false; } // (no answer: kept)
}
function endSignIn(uid) {
  setStateFor(uid, { credentials: null, account: null });
  homeKept.delete(uid);
  dropMine(uid);
  try { onSignInEnded(uid); } catch {}
}
// A request as this person failed: if Google ended their sign-in, it ends here (as at the start), and true is said.
async function endIfRefused(e) {
  const uid = uidNow(), creds = stateFor(uid).credentials;
  if (!creds || !(await refusedNow(clients.get(uid), creds, e))) return false;
  console.warn('YouTube sign-in no longer valid:', e.message);
  clients.delete(uid);
  endSignIn(uid);
  return true;
}
const signedOutErr = () => Object.assign(new Error('YouTube signed you out. Sign in again in Settings.'), { status: 401, code: 'YT_SIGNIN' });
/** For lib/signins.js: Google is asked to renew this person's sign-in now, as using it does each hour. Resolves when it holds
 *  or Google ended it (cleared, the person told); throws when Google couldn't be asked. */
export async function proveSignin() {
  if (!signedIn()) return;
  const i = await client(); // (a sign-in Google refuses is ended here already)
  if (!signedIn()) return;
  try { await i.session.oauth.refreshAccessToken(); }
  catch (e) { if (await endIfRefused(e)) return; throw e; }
}

const clients = new Map(); // uid -> Innertube
const starting = new Map(); // uid -> Promise<Innertube>
async function client() {
  const uid = uidNow();
  if (clients.has(uid)) return clients.get(uid);
  if (!starting.has(uid)) {
    starting.set(uid, (async () => {
      const i = await Innertube.create({ retrieve_player: false, generate_session_locally: true, lang: 'en', location: 'US' });
      i.session.on('update-credentials', ({ credentials }) => { if (credentials) setStateFor(uid, { credentials }); });
      const creds = stateFor(uid).credentials;
      if (creds) {
        try {
          await i.session.signIn(creds);
          // Signed in before we kept the account, or it couldn't be read then: look it up now.
          const acc = stateFor(uid).account;
          if (!acc || !acc.includes('@')) accountName(i).then(a => { if (a && a !== acc) setStateFor(uid, { account: a }); }).catch(() => {});
        }
        catch (e) {
          // Only Google refusing the saved sign-in ends it. Anything else (no internet as the
          // server starts, Google answering 500, a client id read wrong) keeps it, and the next request tries again.
          if (!(await refusedNow(i, creds, e))) throw Object.assign(new Error((console.warn(`YouTube: couldn’t sign in just now (${e.message})`), 'Couldn’t reach YouTube. Try again in a minute.')), { status: 502 });
          console.warn('YouTube sign-in no longer valid:', e.message);
          endSignIn(uid);
        }
      }
      clients.set(uid, i);
      return i;
    })().finally(() => { starting.delete(uid); }));
  }
  return starting.get(uid);
}

export const signedIn = () => !!state().credentials;
export const account = () => state().account || null;

const signins = new Map(); // uid -> {state, url, code, expires, message}
export async function startSignIn() {
  const uid = uidNow();
  let signin = signins.get(uid);
  if (signin && signin.state === 'pending' && Date.now() < signin.expires - 60e3) return signin;
  // A fresh session for signing in, so a half-finished attempt can't disturb the current one.
  const i = await Innertube.create({ retrieve_player: false, generate_session_locally: true, lang: 'en', location: 'US' });
  return new Promise((resolve, reject) => {
    let settled = false;
    i.session.on('auth-pending', (d) => {
      signin = { state: 'pending', url: d.verification_url, code: d.user_code, expires: Date.now() + d.expires_in * 1000 };
      signins.set(uid, signin);
      if (!settled) { settled = true; resolve(signin); }
    });
    i.session.on('auth', async ({ credentials }) => {
      setStateFor(uid, { credentials, account: null });
      clients.set(uid, i);
      i.session.on('update-credentials', ({ credentials: c }) => { if (c) setStateFor(uid, { credentials: c }); });
      signin = { ...signin, state: 'done' };
      signins.set(uid, signin);
      setStateFor(uid, { account: await accountName(i).catch(() => null) });
    });
    i.session.on('auth-error', (err) => {
      signin = { ...(signin || {}), state: 'error', message: err.message || 'Google didn’t accept the sign-in' };
      signins.set(uid, signin);
    });
    i.session.signIn().catch((err) => {
      if (!settled) { settled = true; reject(Object.assign(new Error((console.warn(`YouTube sign-in: ${err.message}`), 'Couldn’t start the YouTube sign-in. Try again.')), { status: 502 })); }
      else if (signin && signin.state === 'pending') signins.set(uid, signin = { ...signin, state: 'error', message: err.message });
    });
  });
}
export const signInStatus = () => { const signin = signins.get(uidNow()); return signin && Date.now() < signin.expires ? signin : { state: signedIn() ? 'done' : 'none' }; };

// What Settings shows for the signed-in account: its email when YouTube gives one, else its name.
async function accountName(i) {
  // The raw answers, not the library's parsed ones: its parser throws when YouTube changes the layout.
  const tries = [
    () => i.actions.execute('/account/accounts_list', { client: 'TV' }),
    () => i.actions.execute('/account/accounts_list', { client: 'WEB', requestType: 'ACCOUNTS_LIST_REQUEST_TYPE_CHANNEL_SWITCHER', callCircumstance: 'SWITCHING_USERS_FULL' }),
    () => i.account.getInfo(),
  ];
  let name = null, why = '';
  for (const t of tries) {
    try {
      const r = await t();
      const raw = JSON.stringify((r && r.data) || r);
      const email = (raw.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/) || [])[0];
      if (email) return email;
      name = name || (raw.match(/"account_?[nN]ame":\{[^}]*?"(?:text|simpleText)":"([^"]+)"/) || raw.match(/"channelHandle":\{[^}]*?"(?:text|simpleText)":"([^"]+)"/) || [])[1] || null;
    } catch (e) { why = e.message; }
  }
  if (!name) console.warn(`YouTube: couldn't read the account's name${why ? ` (${why})` : ''}`);
  return name;
}

export async function signOut() {
  const uid = uidNow();
  try { if (clients.has(uid) && signedIn()) await clients.get(uid).session.signOut(); } catch {}
  setState({ credentials: null, account: null });
  clients.delete(uid);
  homeKept.delete(uid);
  dropMine(uid);
}

// ---- Turning YouTube's pages into TesFlix items ------------------------------------

const text = (t) => !t ? '' : typeof t === 'string' ? t : t.simpleText || t.content || (t.runs || []).map(r => r.text).join('') || '';
const toSeconds = (s) => String(s || '').split(':').reduce((acc, n) => acc * 60 + (Number(n) || 0), 0);
export const thumb = (id) => `/api/src/youtube/img?id=${id}`;

// Walks a raw YouTube response and picks out every video, whatever renderer
// it's wrapped in (web, TV, lockup view models, tiles).
export function extractVideos(raw, { limit = 60 } = {}) {
  const out = new Map();
  const hidden = paidIds();
  const visit = (o, depth) => {
    if (!o || typeof o !== 'object' || depth > 40 || out.size >= limit) return;
    if (Array.isArray(o)) { for (const x of o) visit(x, depth + 1); return; }
    let id = null, title = '', channel = '', by = '', dur = 0, live = false, short = false;
    if (o.overlayMetadata && o.onTap) {
      const m = JSON.stringify(o.onTap).match(/"videoId":"([\w-]{11})"/);
      if (m) { id = m[1]; title = text((o.overlayMetadata || {}).primaryText); channel = text((o.overlayMetadata || {}).secondaryText); short = true; }
    } else if (typeof o.videoId === 'string' && (o.title || o.headline)) {
      short = !!(o.navigationEndpoint && o.navigationEndpoint.reelWatchEndpoint) || !!o.headline && !o.title;
      id = o.videoId; title = text(o.title || o.headline);
      channel = text(o.ownerText || o.shortBylineText || o.longBylineText);
      by = (/"browseId":"(UC[\w-]{22})"/.exec(JSON.stringify(o.ownerText || o.shortBylineText || o.longBylineText || {})) || [])[1] || '';
      if (PAID_JSON.test(JSON.stringify(o.badges || [])) || o.upcomingEventData && /PRIMETIME/.test(JSON.stringify(o))) id = null;
      const overlay = (o.thumbnailOverlays || []).map(x => x.thumbnailOverlayTimeStatusRenderer).find(Boolean);
      dur = toSeconds(text(o.lengthText) || (overlay ? text(overlay.text) : ''));
      live = !!(o.badges || []).some(b => /LIVE/.test(JSON.stringify(b)));
    } else if (typeof o.contentId === 'string' && /VIDEO|SHORT/.test(String(o.contentType || ''))) {
      id = o.contentId;
      short = /SHORT/.test(String(o.contentType || ''));
      const m = o.metadata || {};
      title = text((m.lockupMetadataViewModel || {}).title) || text((m.tileMetadataRenderer || {}).title);
      const s = JSON.stringify(o);
      const tile = m.tileMetadataRenderer || {};
      const lines = (tile.lines || []).map(l => ((l.lineRenderer || {}).items || []).map(x => text((x.lineItemRenderer || {}).text)).join('')).filter(Boolean);
      channel = lines[0] || (s.match(/"metadataParts":\[\{"text":\{"content":"([^"]+)"/) || [])[1] || '';
      if (PAID_JSON.test(s) || lines.some(l => MOVIE_LINE.test(l)) || MOVIE_LINE.test(channel)) id = null;
      channel = channel.split(/\s*•\s*/)[0];
      by = (/"browseId":"(UC[\w-]{22})"/.exec(s) || [])[1] || ''; // (whose it is: its picture's link, or "Go to channel" in its menu)
      const d = s.match(/"text":"(\d{1,2}:\d{2}(?::\d{2})?)"/) || s.match(/"simpleText":"(\d{1,2}:\d{2}(?::\d{2})?)"/);
      dur = d ? toSeconds(d[1]) : 0;
      live = /"LIVE"|BADGE_STYLE_TYPE_LIVE/.test(s);
    }
    if (id && /^[\w-]{11}$/.test(id) && title && !out.has(id) && !hidden.has(id)) {
      out.set(id, { sk: 'youtube', id, type: 'video', title, channel, ...(by && !short ? { channelId: by } : {}), duration: dur, live, short, thumb: thumb(id) + (short ? '&t=short' : ''), art: thumb(id) + (short ? '&t=short' : '&t=hq') });
    }
    for (const k in o) if (o[k] && typeof o[k] === 'object') visit(o[k], depth + 1);
  };
  visit(raw, 0);
  return [...out.values()];
}

function extractPlaylists(raw) {
  const out = new Map();
  const visit = (o, depth) => {
    if (!o || typeof o !== 'object' || depth > 40) return;
    if (Array.isArray(o)) { for (const x of o) visit(x, depth + 1); return; }
    let id = null, title = '';
    if (typeof o.playlistId === 'string' && o.title && !o.videoId) { id = o.playlistId; title = text(o.title); }
    else if (typeof o.contentId === 'string' && /PLAYLIST/.test(String(o.contentType || ''))) {
      id = o.contentId; title = text(((o.metadata || {}).lockupMetadataViewModel || {}).title) || text(((o.metadata || {}).tileMetadataRenderer || {}).title);
    }
    if (id && title && !['WL', 'LL'].includes(id) && !out.has(id)) out.set(id, { sk: 'youtube', id: `pl.${id}`, type: 'playlist', title });
    for (const k in o) if (o[k] && typeof o[k] === 'object') visit(o[k], depth + 1);
  };
  visit(raw, 0);
  return [...out.values()];
}

// Signed-in pages are tried as the web client first, then as the TV client
// (TV sign-ins are only accepted by some YouTube clients).
async function browseWith(ids) {
  const i = await client();
  let lastErr = null;
  // YouTube now and then answers 503 for a moment (seen in the first minute after a start, 2026-12-06, when several
  // things ask at once; the TV client's refusal then arrives as a body that can't be unpacked). That is asked once
  // more after a second before anyone is told; a refusal of another kind (not signed in, not found) is not.
  for (let go = 0; go < 2; go++) {
    for (const [browseId, clientName] of ids) {
      try {
        const r = await i.actions.execute('/browse', { browseId, parse: false, ...(clientName ? { client: clientName } : {}) });
        const data = r && (r.data || r);
        if (data && Object.keys(data).length) return { data, clientName: clientName || '' };
      } catch (e) { lastErr = e; }
    }
    if (go || !lastErr || !/status code 5[0-9][0-9]|decompress|fetch failed|ECONN|ETIMEDOUT|EAI_AGAIN|socket|aborted|timeout/i.test(String(lastErr.message))) break;
    await new Promise(r => setTimeout(r, 1000));
  }
  if (lastErr && await endIfRefused(lastErr)) throw signedOutErr();
  throw Object.assign(new Error((lastErr && console.warn(`YouTube: ${lastErr.message}`), 'YouTube didn’t answer. Try again.')), { status: 502 });
}
const browse = (ids) => browseWith(ids).then(r => r.data);

// Feeds go on forever: each page ends with a token for the next one.
function continuationOf(raw) {
  let token = '';
  const visit = (o, depth) => {
    if (!o || typeof o !== 'object' || depth > 40) return;
    if (Array.isArray(o)) { for (const x of o) visit(x, depth + 1); return; }
    if (o.continuationCommand && typeof o.continuationCommand.token === 'string') token = o.continuationCommand.token;
    else if (o.nextContinuationData && typeof o.nextContinuationData.continuation === 'string') token = o.nextContinuationData.continuation;
    for (const k in o) if (o[k] && typeof o[k] === 'object') visit(o[k], depth + 1);
  };
  visit(raw, 0);
  return token;
}
// "next" handed to the car: which client asked, and YouTube's token.
const packNext = (clientName, token) => token ? `${clientName || 'WEB'}|${token}` : '';
async function more(next) {
  const [clientName, token] = String(next).split('|');
  if (!token || token.length > 6000 || !/^[\w%=-]+$/.test(token)) throw Object.assign(new Error('Bad page token'), { status: 400 });
  const i = await client();
  let r;
  try { r = await i.actions.execute('/browse', { continuation: token, parse: false, ...(clientName && clientName !== 'WEB' ? { client: clientName } : {}) }); }
  catch (e) { if (await endIfRefused(e)) throw signedOutErr(); throw e; }
  return { data: r && (r.data || r), clientName: clientName === 'WEB' ? '' : clientName };
}
const page = ({ data, clientName }, limit = 90) => {
  const all = extractVideos(data, { limit });
  return { items: all.filter(v => !v.short), shorts: all.filter(v => v.short), next: packNext(clientName, continuationOf(data)) };
};

const needSignIn = () => { if (!signedIn()) throw Object.assign(new Error('Sign in to YouTube first'), { status: 409, code: 'YT_SIGNIN' }); };

// YouTube's Home, kept per person: answered at once from the last copy (up to 30 min
// old) and refreshed in the background once it's 2 min old. Two pages, since the
// first only has about 7 videos.
const homeKept = new Map(); // uid -> {at, value, refreshing}
const homeAsking = new Map(); // uid -> the request for their Home that is under way
// YouTube's own Shorts for the person, as youtube.com's Shorts tab has them: a feed with no Short to start from (seedless),
// asked as they are signed in; each page a few Shorts (their ids only: a title comes as one plays), the next asked with
// its token. YouTube leaves the Shorts row out of Home asked this way (seen 2026-12-20: none in 86 videos, where
// youtube.com's own Home had 19), so Home's row comes from here too.
// (As youtube.com's own Shorts tab asks, signed in, seen 2026-12-20: with an empty player request as well YouTube answered 400.)
// Signed in, asked as the TV client: the person's sign-in is a TV one, and only the TV client's Shorts feed takes it (tried
// 2026-12-21: web, mobile web, Android and iOS answered 400; TV gave the person's own Shorts, about 9 a page, endless). Its
// later pages give their next token as `continuation`, where youtube.com's give a continuationEndpoint.
const SEEDLESS = { params: 'CA8%3D', inputType: 'REEL_WATCH_INPUT_TYPE_SEEDLESS', disablePlayerResponse: true };
const reelIds = (o) => [...new Set((JSON.stringify(o || {}).match(/"videoId":"([\w-]{11})"/g) || []).map(s => s.slice(11, 22)))];
const shortOf = (id, n = {}) => ({ sk: 'youtube', id, type: 'video', title: n.title || '', channel: n.channel || '', duration: 0, live: false, short: true, thumb: thumb(id) + '&t=short', art: thumb(id) + '&t=short' });
// A Short's title and channel, from YouTube's public oEmbed answer (the feed gives ids only); kept, a few thousand at most.
const shortNames = new Map();
async function namesOf(ids) {
  await Promise.all(ids.filter(id => !shortNames.has(id)).map(async (id) => {
    try {
      const r = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/shorts/${id}`)}`, { signal: AbortSignal.timeout(4000) });
      if (!r.ok) return;
      const j = await r.json();
      if (shortNames.size > 5000) shortNames.clear();
      shortNames.set(id, { title: String(j.title || '').slice(0, 300), channel: String(j.author_name || '').slice(0, 120) });
    } catch {}
  }));
  return (id) => shortNames.get(id) || {};
}
/** A page of the person's Shorts: {items: [], shorts: [{…, short: true}], next}. `next`: the token a page gave. */
// Signed out, for Shorts YouTube won't give as the person: its popular ones (A| on the page token: later pages asked the same way).
const refused4xx = (e) => /status code 4\d\d/.test(String(e && e.message));
export async function shortsFeed(next) {
  const raw = typeof next === 'string' ? next : '', asAnon = raw.startsWith('A|');
  const token = raw.replace(/^[SA]\|/, '');
  if (token && (token.length > 6000 || !/^[\w%=-]+$/.test(token))) throw Object.assign(new Error('Bad page token'), { status: 400 });
  if (asAnon) return reelPage(await anonClient(), token, 'A|');
  try { return await reelPage(await client(), token, 'S|'); } catch (e) {
    if (e.code === 'YT_SIGNIN' || !signedIn() || !refused4xx(e)) throw e;
    console.warn(`YouTube wouldn’t give Shorts as the person (${String(e.message).slice(-60)}); its popular ones instead`);
    return reelPage(await anonClient(), '', 'A|');
  }
}
async function reelPage(i, token, mark) {
  let ids = [];
  const as = mark === 'S|' ? { client: 'TV' } : {}; // (signed in: the TV client, above)
  try {
    if (!token) {
      const r = await i.actions.execute('/reel/reel_item_watch', { ...SEEDLESS, parse: false, ...as });
      const d = (r && (r.data || r)) || {};
      ids = reelIds(d.replacementEndpoint);
      token = typeof d.sequenceContinuation === 'string' ? d.sequenceContinuation : '';
    }
    if (token) {
      const r = await i.actions.execute('/reel/reel_watch_sequence', { sequenceParams: token, parse: false, ...as });
      const d = (r && (r.data || r)) || {};
      ids = [...ids, ...reelIds(d.entries)];
      const c = d.continuationEndpoint && d.continuationEndpoint.continuationCommand;
      token = c && typeof c.token === 'string' ? c.token : typeof d.continuation === 'string' ? d.continuation : '';
    }
  } catch (e) { if (mark === 'S|' && await endIfRefused(e)) throw signedOutErr(); throw e; }
  const hidden = paidIds(), keep = [...new Set(ids)].filter(id => /^[\w-]{11}$/.test(id) && !hidden.has(id)).slice(0, 40), name = await namesOf(keep);
  return { items: [], shorts: keep.map(id => shortOf(id, name(id))), next: token ? `${mark}${token}` : '' };
}
async function homeFeed() {
  const value = await homeVideos();
  // (Home's Shorts row: YouTube's own Shorts for the person, when its Home has none.)
  if (!value.shorts.length) { try { value.shorts = (await shortsFeed()).shorts.slice(0, 16); } catch {} }
  return value;
}
async function homeVideos() {
  const first = page(await browseWith([['FEwhat_to_watch'], ['default', 'TV']]));
  if (first.items.length >= 16 || !first.next) return first;
  try {
    const second = page(await more(first.next));
    const seen = new Set(first.items.map(v => v.id));
    return { items: [...first.items, ...second.items.filter(v => !seen.has(v.id))], shorts: [...first.shorts, ...second.shorts], next: second.next };
  } catch { return first; }
}

// Pulled down to refresh: YouTube answers the same session with much the same picks, reshuffled (measured 2026-12-17:
// 13 of 21 again, where youtube.com's own reload kept 8, as it tells YouTube what it has shown). So a refresh reads one page
// more and puts first, in YouTube's order, what this person hasn't been shown lately; what they have comes after.
const homeSeen = new Map(); // uid -> the ids of the videos Home showed them lately (newest last)
function sawHome(uid, value) {
  const was = homeSeen.get(uid) || [], ids = [...value.items.slice(0, 24), ...value.shorts.slice(0, 10)].map(v => v.id);
  homeSeen.set(uid, [...was.filter(id => !ids.includes(id)), ...ids].slice(-150));
}
export function unseenFirst(value, seen) {
  const s = new Set(seen), by = (list) => [...list.filter(v => !s.has(v.id)), ...list.filter(v => s.has(v.id))];
  return { ...value, items: by(value.items), shorts: by(value.shorts) };
}
async function homeAgain(uid) {
  let value = await homeFeed();
  if (value.next) {
    try {
      const after = page(await more(value.next)), had = new Set([...value.items, ...value.shorts].map(v => v.id));
      value = { items: [...value.items, ...after.items.filter(v => !had.has(v.id))], shorts: [...value.shorts, ...after.shorts.filter(v => !had.has(v.id))], next: after.next };
    } catch {} // (the first pages are the answer)
  }
  value = unseenFirst(value, homeSeen.get(uid) || []);
  if (value.items.length) homeKept.set(uid, { at: Date.now(), value });
  return value;
}

export async function feed(kind, next) {
  if (kind === 'shorts') return shortsFeed(next); // (signed out too, as youtube.com's: popular Shorts)
  if (['home', 'subs', 'history'].includes(kind) && next) { needSignIn(); return page(await more(next)); }
  if (kind === 'home') {
    // Signed out, YouTube's front page is empty ("try searching"), so only ask when signed in.
    if (!signedIn()) return { items: [], signedOut: true };
    const uid = uidNow(), k = homeKept.get(uid);
    // (asked once at a time for a person: Home, Diagnostics and a warm-up asking together were three requests at YouTube)
    const fresh = () => { let f = homeAsking.get(uid); if (!f) { f = homeFeed().then(value => { if (value.items.length) homeKept.set(uid, { at: Date.now(), value }); return value; }).finally(() => homeAsking.delete(uid)); homeAsking.set(uid, f); } return f; };
    if (k && !who.fresh() && Date.now() - k.at < 30 * 60e3) {
      if (Date.now() - k.at > 2 * 60e3 && !k.refreshing) { k.refreshing = true; fresh().catch(() => { k.refreshing = false; }); }
      sawHome(uid, k.value);
      return k.value;
    }
    const value = await (who.fresh() ? homeAgain(uid) : fresh()).catch((e) => { if (e.code === 'YT_SIGNIN') return { items: [], signedOut: true }; throw e; }); // (Google ended the sign-in just now: Home as signed out)
    if (value.items.length) sawHome(uid, value);
    return value;
  }
  needSignIn();
  if (kind === 'subs') return page(await browseWith([['FEsubscriptions'], ['FEsubscriptions', 'TV']]));
  if (kind === 'history') return page(await browseWith([['FEhistory'], ['FEhistory', 'TV']]));
  if (kind === 'library') {
    const raw = await browse([['FElibrary'], ['FEplaylist_aggregation'], ['FElibrary', 'TV']]).catch(() => ({}));
    return {
      playlists: [
        { sk: 'youtube', id: 'pl.WL', type: 'playlist', title: 'Watch later' },
        { sk: 'youtube', id: 'pl.LL', type: 'playlist', title: 'Liked videos' },
        ...extractPlaylists(raw),
      ],
    };
  }
  throw Object.assign(new Error('Unknown feed'), { status: 404 });
}

const PL_MAX = 1000, PL_PAGES = 30, PL_MS = 15000, PL_FOR = 5 * 60e3;
/** Watch later and Liked videos (and, asked of YouTube, Liked Music): the person's own, never shown to a phone or a device
 *  that only scanned a code. (YouTube Music's own Liked music is in its library, which phones browse.) */
export const ownList = (id, sk = 'youtube') => (sk === 'ytmusic' ? /^(pl\.)?(VL)?(WL|LL([\w-]{22})?)$/ : /^(pl\.)?(VL)?(WL|LM|LL([\w-]{22})?)$/).test(String(id));
// A playlist read is kept five minutes for its person (opened again, it isn't paged through again).
const plKept = new Map(); // `${uid}|${playlist}` -> {at, value}
export async function playlist(id) {
  const pid = String(id).replace(/^pl\./, '');
  if (!/^[\w-]{2,64}$/.test(pid)) throw Object.assign(new Error('Bad playlist'), { status: 400 });
  const k = `${uidNow()}|${pid}`, kept = plKept.get(k);
  if (kept && !who.fresh() && Date.now() - kept.at < PL_FOR) return kept.value;
  const value = await readPlaylist(pid);
  plKept.delete(k); plKept.set(k, { at: Date.now(), value });
  if (plKept.size > 200) plKept.delete(plKept.keys().next().value);
  return value;
}
async function readPlaylist(pid) {
  const first = await browseWith([[`VL${pid}`], [`VL${pid}`, 'TV']]), raw = first.data;
  const title = pid === 'WL' ? 'Watch later' : pid === 'LL' ? 'Liked videos'
    : text((((raw.header || {}).playlistHeaderRenderer || {}).title)) || (JSON.stringify(raw.header || {}).match(/"title":\{"(?:simpleText|content)":"([^"]+)"/) || [])[1] || 'Playlist';
  // A playlist comes a page at a time (a hundred videos, or far fewer from the TV client): its next pages are asked for
  // here, so a long one is whole. Up to PL_MAX videos and PL_PAGES pages, PL_MS in all (what was read by then is the
  // playlist); a page that brings nothing new ends it.
  const items = new Map(extractVideos(raw, { limit: PL_MAX }).map(v => [v.id, v]));
  let token = continuationOf(raw);
  for (let n = 0, until = Date.now() + PL_MS; token && n < PL_PAGES && items.size < PL_MAX && Date.now() < until; n++) {
    let r;
    try { r = await more(packNext(first.clientName, token)); } catch { break; } // (what was read so far is still the playlist)
    const before = items.size;
    for (const v of extractVideos(r.data, { limit: PL_MAX })) if (!items.has(v.id) && items.size < PL_MAX) items.set(v.id, v);
    if (items.size === before) break;
    token = continuationOf(r.data);
  }
  return { title, items: [...items.values()] };
}

// A signed-out session: search needs no account, and YouTube has started refusing
// (400) some searches made with a TV sign-in.
let anon = null;
const anonClient = () => anon || (anon = Innertube.create({ retrieve_player: false, generate_session_locally: true, lang: 'en', location: 'US' }).catch((e) => { anon = null; throw e; }));

// ---- Autoplay: the video YouTube itself would play after this one ----------------------
// Each person's own switch, on until they turn it off. Off, the video after is still offered at the end, without a count.
export const autoplayOn = () => state().autoplay !== false;
export function setAutoplay(on) { setState({ autoplay: !!on }); }
// YouTube's own pick (its "autoplay" video) when it is one to play here, else the first video it suggests; never a
// short, a live stream or one in `skip` (what this vehicle has just played, so two videos don't take turns). Asked as the
// person (their history, their suggestions), else signed out. Kept two minutes per person and video.
const nextKept = new Map(); // `${uid}|${id}|${skip}` -> {at, value}
const NEXT_FOR = 2 * 60e3;
export function pickNext(raw, id, skip = []) {
  const s = JSON.stringify(raw || {}), auto = (s.match(/"autoplayVideo":\{.*?"videoId":"([\w-]{11})"/) || [])[1];
  const no = new Set([id, ...skip]);
  const vids = extractVideos(raw, { limit: 40 }).filter(v => !v.short && !v.live && !no.has(v.id));
  return vids.find(v => v.id === auto) || vids[0] || null;
}
// A Short goes on to another Short: the ones YouTube's own Shorts player would play after it (its reel sequence), never an
// ordinary video. None: nothing.
export const pickShort = (ids, id, skip = []) => { const no = new Set([id, ...skip]); const s = ids.find(x => /^[\w-]{11}$/.test(x) && !no.has(x)); return s ? { sk: 'youtube', id: s, type: 'video', short: true, title: '', thumb: thumb(s) + '&t=short' } : null; };
export async function nextAfter(id, skip = [], short = false) {
  if (!/^[\w-]{11}$/.test(String(id))) throw Object.assign(new Error('Bad video'), { status: 400 });
  skip = skip.filter(x => /^[\w-]{11}$/.test(x)).slice(-30);
  const k = `${uidNow()}|${id}|${short ? 's' : ''}|${skip.join(',')}`, kept = nextKept.get(k);
  if (kept && Date.now() - kept.at < NEXT_FOR) return kept.value;
  if (short) {
    const reel = async (i) => { const info = await i.getShortsVideoInfo(id); return pickShort((info.watch_next_feed || []).map(e => e && e.payload && e.payload.videoId), id, skip); };
    let value = null;
    if (signedIn()) { try { value = await reel(await client()); } catch {} }
    if (!value) value = await reel(await anonClient()).catch(() => null);
    nextKept.delete(k); nextKept.set(k, { at: Date.now(), value });
    return value;
  }
  const ask = async (i, clientName) => { const r = await i.actions.execute('/next', { videoId: id, parse: false, ...(clientName ? { client: clientName } : {}) }); return pickNext(r && (r.data || r), id, skip); };
  let value = null;
  if (signedIn()) { for (const c of ['', 'TV']) { try { value = await ask(await client(), c); if (value) break; } catch {} } }
  if (!value) value = await ask(await anonClient(), '');
  nextKept.delete(k); nextKept.set(k, { at: Date.now(), value });
  if (nextKept.size > 200) nextKept.delete(nextKept.keys().next().value);
  return value;
}

// ---- More like this: the videos YouTube suggests beside one, a page at a time -----------------
// Asked as the person (their suggestions), else signed out; the token for the next page says which, so it is asked the same
// way. Shorts are left out (one opens the Shorts player, which has its own way on), and so is the video itself.
// Each page is kept ten minutes per person. YouTube's token grows with every page (past 7 kB by the seventh), so the app is
// handed a short name for it, kept here an hour for the person it was made for.
const relKept = new Map(); // `${uid}|${id}|${page}` -> {at, value}
const relPages = new Map(); // name -> {uid, as, token, at}
const REL_FOR = 10 * 60e3, REL_PAGE_FOR = 60 * 60e3;
const pageName = (as, token) => {
  const name = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  relPages.set(name, { uid: uidNow(), as, token, at: Date.now() });
  if (relPages.size > 3000) relPages.delete(relPages.keys().next().value);
  return name;
};
export function relatedOf(d, id, paged) {
  const box = paged ? (d.onResponseReceivedEndpoints || []).flatMap(e => (e.appendContinuationItemsAction || {}).continuationItems || [])
    : ((((d.contents || {}).twoColumnWatchNextResults || {}).secondaryResults || {}).secondaryResults || {}).results || [];
  return { items: extractVideos(box, { limit: 60 }).filter(v => !v.short && v.id !== id), token: continuationOf(box) };
}
export async function related(id, page = '') {
  if (!/^[\w-]{11}$/.test(String(id))) throw Object.assign(new Error('Bad video'), { status: 400 });
  page = String(page || '');
  const named = page ? relPages.get(page) : null;
  if (page && (!named || named.uid !== uidNow() || Date.now() - named.at > REL_PAGE_FOR)) throw Object.assign(new Error('That list has ended. Open it again.'), { status: 410 });
  const k = `${uidNow()}|${id}|${page}`, kept = relKept.get(k);
  if (kept && Date.now() - kept.at < REL_FOR) return kept.value;
  const read = async (as) => {
    const i = as === 'me' ? await client() : await anonClient();
    const r = await i.actions.execute('/next', page ? { continuation: named.token, parse: false } : { videoId: id, parse: false });
    const { items, token } = relatedOf((r && r.data) || r || {}, id, !!page);
    return { items, more: token && items.length ? pageName(as, token) : '' };
  };
  let value = null;
  try {
    if (page) value = await read(named.as);
    else {
      if (signedIn()) { try { value = await read('me'); } catch {} }
      if (!value || !value.items.length) value = await read('anon');
    }
  } catch (e) { console.warn(`YouTube (more like this): ${e.message}`); throw Object.assign(new Error('YouTube didn’t answer. Try again.'), { status: 502 }); }
  relKept.delete(k); relKept.set(k, { at: Date.now(), value });
  if (relKept.size > 300) relKept.delete(relKept.keys().next().value);
  return value;
}

// A person's music library, asked for the way YouTube's TV app asks (the one client that
// shows it to a TV sign-in: YouTube Music's own refuses, see musicProbe below).
export async function musicTv(body) {
  needSignIn();
  try { const r = await (await client()).actions.execute('/browse', { ...body, client: 'TV', parse: false }); return (r && r.data) || r; }
  catch (e) { if (await endIfRefused(e)) throw signedOutErr(); throw Object.assign(new Error((console.warn(`YouTube Music (library): ${e.message}`), 'YouTube Music didn’t answer. Try again.')), { status: 502 }); }
}

// Which of YouTube's clients show this person's music library to our sign-in? (Diagnostics,
// while YouTube Music refuses the sign-in.) Each page is asked for as each client, and what
// came back is described: how big, which kinds of thing are in it, a few names, one trimmed sample.
export async function musicProbe() {
  const i = signedIn() ? await client() : await anonClient(); // (signed out it still runs, to show what a visitor gets)
  const CLIENTS = ['YTMUSIC', 'YTMUSIC_ANDROID', 'TV', 'TV_SIMPLY', 'TV_EMBEDDED', 'WEB', 'MWEB', 'ANDROID', 'IOS'];
  const PAGES = ['FEmusic_liked_playlists', 'FEmusic_liked_albums', 'FEmusic_library_landing', 'FEmusic_home', 'VLLM', 'FEmusic_liked_videos', 'FEmusic_library_corpus_track_artists', 'FEplaylist_aggregation', 'FElibrary', 'FEtopics_music', 'FEmusic_last_played', 'FEmusic_library_corpus_artists', 'FEmusic_history'];
  const strip = (o) => JSON.parse(JSON.stringify(o, (k, v) => (/trackingParams|loggingContext|accessibility|menu|overlay|badges/i.test(k) ? undefined : v)));
  const describe = (data) => {
    const text = JSON.stringify(data);
    const kinds = {};
    for (const m of text.matchAll(/"(\w+Renderer)":/g)) kinds[m[1]] = (kinds[m[1]] || 0) + 1;
    const top = Object.entries(kinds).sort((a, b) => b[1] - a[1]).slice(0, 14);
    const names = [...text.matchAll(/"(?:simpleText|text|content)":"([^"]{3,50})"/g)].map(m => m[1]).filter((x, n, all) => all.indexOf(x) === n).slice(0, 14);
    // The commonest kind that looks like one item of a list, cut short.
    const item = (top.find(([k]) => /tile|TwoRow|ResponsiveListItem|lockup|playlistVideo|gridPlaylist|compact/i.test(k)) || [])[0];
    let sample = '';
    if (item) { const find = (o) => { if (!o || typeof o !== 'object') return null; if (o[item]) return o[item]; for (const k in o) { const r = find(o[k]); if (r) return r; } return null; }; sample = JSON.stringify(strip(find(data))).slice(0, 1800); }
    return { bytes: text.length, signInAsked: text.length < 6000 && /Sign in/.test(text), kinds: top.map(([k, n]) => `${k}:${n}`).join(' '), names, item, sample };
  };
  const out = [];
  await Promise.all(CLIENTS.map(async (c) => {
    for (const page of PAGES) {
      try { const r = await i.actions.execute('/browse', { browseId: page, client: c, parse: false }); out.push({ client: c, page, ok: true, ...describe((r && r.data) || r) }); }
      catch (e) { out.push({ client: c, page, ok: false, error: String(e.message).replace(/https?:\S+/g, '').slice(0, 90) }); }
    }
  }));
  return { signedIn: signedIn(), list: out.sort((a, b) => CLIENTS.indexOf(a.client) - CLIENTS.indexOf(b.client)) };
}

// A thumbs up or down on a video, or neither ('like' | 'dislike' | 'none'), on the person's
// account. A TV sign-in is only taken by some of YouTube's clients, so each is tried in turn.
export async function rate(id, rating) {
  needSignIn();
  if (!/^[\w-]{11}$/.test(String(id))) throw Object.assign(new Error('Not a YouTube video'), { status: 404 });
  const path = { like: '/like/like', dislike: '/like/dislike', none: '/like/removelike' }[rating];
  if (!path) throw Object.assign(new Error('Bad rating'), { status: 400 });
  const i = await client();
  let why = '';
  for (const c of ['TV', '', 'YTMUSIC']) {
    try { await i.actions.execute(path, { target: { videoId: id }, parse: false, ...(c ? { client: c } : {}) }); return; }
    catch (e) { why = e.message; }
  }
  throw Object.assign(new Error((console.warn(`YouTube: rating a video failed (${why})`), 'YouTube didn’t take that. Try again.')), { status: 502 });
}

// One of YouTube Music's pages, asked as this person when they're signed in. YouTube Music
// refuses some sign-ins, and then it's asked signed out (what anyone can see).
export async function music(path, body) {
  const ask = async (i) => { const r = await i.actions.execute(path, { ...body, client: 'YTMUSIC', parse: false }); return (r && r.data) || r; };
  try {
    if (!signedIn()) return await ask(await anonClient());
    try { return await ask(await client()); }
    catch (e) { if (!/status code 4\d\d/.test(e.message) && !(await endIfRefused(e))) throw e; return await ask(await anonClient()); }
  } catch (e) { throw Object.assign(new Error((console.warn(`YouTube Music: ${e.message}`), 'YouTube Music didn’t answer. Try again.')), { status: e.status || 502 }); }
}

// Signed in, asked as the TV client: the person's sign-in is a TV one, and the web client refuses it (400), as it does for
// Shorts (shortsFeed). Tried 2026-12-21: the TV client's results were the person's own (the channels they watch first),
// as fast as signed out.
export async function search(q) {
  const run = async (i, as = {}) => {
    const r = await i.actions.execute('/search', { query: q, params: 'EgIQAQ%3D%3D', parse: false, ...as }); // videos only
    return extractVideos(r.data || r, { limit: 40 });
  };
  if (!signedIn()) return run(await anonClient());
  try { return await run(await client(), { client: 'TV' }); }
  catch (e) {
    if (await endIfRefused(e)) return run(await anonClient()); // (Google ended the sign-in: searched signed out)
    if (!/status code 4\d\d/.test(e.message)) throw e;
    console.warn(`YouTube search refused while signed in (${e.message.match(/status code \d+/)[0]}); searching signed out`);
    return run(await anonClient());
  }
}

// Watching in the car counts as watched on YouTube too (best effort).
const synced = new Set();
export async function markWatched(id) {
  const k = `${uidNow()}:${id}`;
  if (!signedIn() || synced.has(k)) return;
  synced.add(k);
  try { const info = await (await client()).getBasicInfo(id); await info.addToWatchHistory(); } catch {}
}

// ---- History kept by TesFlix (resume points for what you watch here) -----------------

const lastSave = new Map(); // person -> when their history was last saved (each their own: one person playing used to hold back another's)
export function recordProgress(meta, playState, t) {
  const me = who.ctx().uid;
  const h = (state().history || []).filter(x => x.id !== meta.id);
  const done = isFinished(t, meta.duration); // (public/finished.js: under a tenth left, 30 s to 5 minutes; the length not known, never)
  h.unshift({ id: meta.id, title: meta.title, channel: meta.channel, duration: meta.duration, t: done ? 0 : Math.round(t), at: Date.now() });
  const now = Date.now();
  if (playState === 'playing' && now - (lastSave.get(me) || 0) < 60e3) { state().history = h.slice(0, 60); return; }
  lastSave.set(me, now);
  setState({ history: h.slice(0, 60) });
}
/** Marked watched or unwatched from a card: either way its place is forgotten, so it leaves Continue watching
 *  and next plays from the start. Watched also goes to the person's YouTube history, as watching it would. */
export function setWatched(id, watched) {
  const h = state().history || [], x = h.find(v => v.id === id);
  if (x && x.t) { x.t = 0; setState({ history: h }); }
  if (watched) markWatched(id);
}
// (A place kept before the finished rule that falls inside it now counts as finished too.)
export const resumeOf = (id) => { const x = (state().history || []).find(v => v.id === id); return x && x.t && !isFinished(x.t, x.duration) ? x.t : 0; };
export function continueList() {
  return (state().history || []).filter(x => x.t > 30 && !isFinished(x.t, x.duration)).slice(0, 12).map(x => ({
    sk: 'youtube', id: x.id, type: 'video', title: x.title, channel: x.channel, duration: x.duration, viewOffset: x.t, at: x.at, thumb: thumb(x.id), art: thumb(x.id) + '&t=hq',
  }));
}

// ---- Live: official 24/7 streams, picked by hand -----------------------------------
// Each channel's Live tab is read signed out; a category is fetched at most every 10
// minutes. [channel id, how many of its live streams to show].
const LIVE_CATS = [
  { key: 'news', name: 'News', ch: [['UCBi2mrWuNuyYy4gbM6fU18Q', 1], ['UCeY0bbntWzzVIaj2z3QigXg', 1], ['UCb8m18O6r3QZV0RhHSqM_hg', 1], ['UC8p1vwvWtl6T73JiExfWs1g', 1], ['UCXIJgqnII2ZOINSWNOGFThA', 1], ['UC16niRr50-MSBwiO3YDb3RA', 1], ['UCoMdktPbSTixAyNGwb-UYkQ', 2], ['UCknLrEdhRCp1aegoMqRaCZg', 1], ['UCQfwfsi5VrQ8yKZ-UWmAEFg', 1], ['UCNye-wNBqNL5ZzHSJj3l8Bg', 1], ['UCSrZ3UV4jOidv8ppoVuvW9Q', 1]] },
  { key: 'espanol', name: 'En español', ch: [['UCajrNVKvG2xVlVcSr3GcsDA', 1], ['UC_lEiu6917IJz03TnntWUaQ', 1], ['UCT4Jg8h03dD0iN3Pb5L0PMA', 1], ['UCUdOoVWuWmgo1wByzcsyKDQ', 1], ['UCEJs1fTF3KszRJGxJY14VrA', 1]] },
  { key: 'business', name: 'Business', ch: [['UCIALMKvObZNtJ6AmdCLP7Lg', 2], ['UCEAZeUIeJs0IjQiqTCdVSIg', 1], ['UCrp_UI8XtuYfpiqluWLD7Lw', 1]] },
  { key: 'weather', name: 'Weather', ch: [['UC1FbPiXx59_ltnFVx7IxWow', 1], ['UCGTUbwceCMibvpbd2NaIP7A', 1], ['UCuYqi3hOfz6-3Hdp6tEJjAg', 1]] },
  { key: 'space', name: 'Space', ch: [['UCLA_DiR1FfKNvjuUpBHmylQ', 3], ['UCkvW_7kp9LJrztmgA4q4bJQ', 2], ['UCtI0Hodo5o5dUb67FeUjDeA', 1], ['UCryGec9PdUCLjpJW2mgCuLw', 1]] },
  { key: 'kids', name: 'Kids', ch: [['UCrNnk0wFBnCS1awGjq_ijGQ', 8]] },
  { key: 'music', name: 'Music', ch: [['UCSJ4gkVC6NrvII8umztf0Ow', 8], ['UCOxqgCwgOqC2lMqC5PYz_Dg', 4]] },
  { key: 'nature', name: 'Nature', ch: [['UC-2KSeUU5SMCX6XLRD-AEvw', 8], ['UCaG0IHN1RMOZ4-U3wDXAkwA', 8]] },
];
const LIVE_TAB = 'EgdzdHJlYW1z8gYECgJ6AA%3D%3D'; // a channel's Live tab
const liveCache = new Map(); // category -> {at, items}
const avatars = new Map();   // channel id -> picture url (the image route serves only these)
export const liveCategories = () => LIVE_CATS.map(c => ({ key: c.key, name: c.name }));
export const avatarUrl = (channelId) => avatars.get(channelId) || null;

/** YouTube asked as anyone, signed out (lib/ytchannel.js). */
export async function askSignedOut(path, body) { const r = await (await anonClient()).actions.execute(path, { ...body, parse: false }); return (r && (r.data || r)) || {}; }
/** A channel's picture, for the image route (avatarUrl). */
export const keepAvatar = (channelId, url) => { if (/^https:\/\/yt\d?\.(ggpht|googleusercontent)\.com\//.test(String(url || ''))) { if (avatars.size > 2000) avatars.clear(); avatars.set(channelId, url); } };

async function channelLive(channelId, max) {
  const i = await anonClient();
  const r = await i.actions.execute('/browse', { browseId: channelId, params: LIVE_TAB, parse: false });
  const raw = r.data || r;
  const s = JSON.stringify(raw);
  const meta = (raw.metadata || {}).channelMetadataRenderer || {};
  const pic = (((meta.avatar || {}).thumbnails) || []).slice(-1)[0];
  if (pic && /^https:\/\/yt\d?\.(ggpht|googleusercontent)\.com\//.test(pic.url)) avatars.set(channelId, pic.url);
  return extractVideos(raw, { limit: 40 }).filter(v => v.live).slice(0, max).map(v => {
    const at = s.indexOf(`"${v.id}"`);
    const watching = at >= 0 ? (s.slice(at, at + 8000).match(/"([\d.,]+[KM]?) watching"/) || [])[1] || '' : '';
    return { ...v, channel: meta.title || v.channel, channelId, avatar: avatars.has(channelId) ? `/api/src/youtube/img?ch=${channelId}` : null, watching };
  });
}

/** The live streams in one category, in the order the channels are listed. */
export async function liveCategory(key) {
  const c = LIVE_CATS.find(x => x.key === key) || LIVE_CATS[0];
  const hit = liveCache.get(c.key);
  if (hit && !who.fresh() && Date.now() - hit.at < 10 * 60e3) return { key: c.key, items: hit.items };
  const lists = await Promise.all(c.ch.map(([id, max]) => channelLive(id, max).catch((e) => { console.warn(`YouTube Live: ${id}: ${e.message}`); return []; })));
  const items = lists.flat();
  if (items.length) liveCache.set(c.key, { at: Date.now(), items });
  return { key: c.key, items };
}

// How far back a live stream can be played: YouTube's own list for it names every piece it
// still holds (an hour's worth for many channels, a few seconds for some). { window, seg }
// in seconds, or null. Asked at most every half minute for each stream.
const dvrCache = new Map();
export async function dvrOf(url, headers = '') {
  const hit = dvrCache.get(url);
  if (hit && Date.now() - hit.at < 30e3) return hit.v;
  let v = null;
  try {
    const h = {}; for (const line of String(headers || '').split(/\r?\n/)) { const i = line.indexOf(':'); if (i > 0) h[line.slice(0, i).trim()] = line.slice(i + 1).trim(); }
    const r = await fetch(url, { headers: h, signal: AbortSignal.timeout(6000) });
    v = r.ok ? dvrFromList(await r.text()) : null;
  } catch {}
  if (dvrCache.size > 50) dvrCache.clear();
  dvrCache.set(url, { at: Date.now(), v });
  return v;
}
export function dvrFromList(text) {
  const d = String(text || '').split('\n').filter(l => l.startsWith('#EXTINF:')).map(l => parseFloat(l.slice(8))).filter(x => x > 0);
  if (d.length < 12) return null; // (a list of the last few pieces only: nothing to go back to)
  const total = d.reduce((a, b) => a + b, 0);
  return { window: Math.floor(total), seg: total / d.length };
}


