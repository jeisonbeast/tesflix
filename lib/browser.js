// A Chrome for each person and each service of theirs that plays in a browser (Spotify's web player, Netflix, Prime
// Video, Apple TV, YouTube TV, Disney+, HBO Max, Paramount+, Hulu, Crunchyroll, GeForce NOW's advertisements). Each has a pretend
// screen (Xvfb) nobody sees, a pretend sound card that goes nowhere but can be recorded (PulseAudio), and a profile of its
// own kept in /config, so each service's sign-in is kept in its own place and two of a person's services play at once,
// each seen and heard only in its own recording.
//
// Until 2026-12-10 a person had one Chrome, one profile (`<person>/chrome`) and one screen for all of them, so one played
// at a time. Each service's profile starts as a copy of that one (seed()): it is only ever read, never changed, so an
// older TesFlix gone back to finds every sign-in where it left it.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import WebSocket from 'ws';
import * as config from './config.js';
import * as log from './log.js';
import * as who from './who.js';

const { settings } = config;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const fail = (message, status = 502, code) => Object.assign(new Error(message), { status, code });
const CHROME = process.env.SPOTIFY_CHROME || 'google-chrome-stable';
// How many Chromes may run at once on the server, and for one person. Each takes about 0.6 GB with its page open and its
// film recorded (its screen and recorder with it, measured 2026-12-10), a person's first a little more: counted as 0.75 GB.
// BROWSER_MEMORY_GB says how much memory they may have (8 GB: 10 Chromes); BROWSERS_MAX says it as a count and wins.
// BROWSERS_PER_PERSON (4, the owner's choice of 2026-12-12: 3 before) is how many of a person's services run at once;
// past it, one that isn't playing or signing in is let go (room(): one warmed and never opened first), else the person is
// asked about one of theirs (lib/players.js). Four running for a person is 3 GB at most; lib/warm.js may start up to that
// many as they arrive. 0.75 GB is a count, not a measure: what each really uses is read by lib/browsermem.js.
export const GB_EACH = 0.75;
export const MEMORY_GB = Number(process.env.BROWSER_MEMORY_GB) || 8;
export const MAX = Math.max(1, Math.min(64, Number(process.env.BROWSERS_MAX) || Math.floor(MEMORY_GB / GB_EACH)));
export const PER_PERSON = Math.max(1, Math.min(9, Number(process.env.BROWSERS_PER_PERSON) || 4));
// How long a service's Chrome is kept after it was last used (each service's own timer lets it go; a paused title holds
// its place this long too, lib/players.js). An hour, the owner's choice of 2026-12-12 (15 minutes before, Spotify's 20):
// a person back within the hour finds it as they left it. Its page is still put away (a blank one) after half a minute.
export const IDLE = 60 * 60e3;
// Pages are laid out as on a 1280×720 screen and drawn 1.5 times as sharp, so what is
// recorded off the pretend screen is 1920×1080.
export const SCREEN = { w: 1280, h: 720 };
export const SCALE = 1.5;
export const PIXELS = { w: Math.round(SCREEN.w * SCALE), h: Math.round(SCREEN.h * SCALE) };

/** A program kept running beside the server: its last words are logged if it stops by itself. */
export function child(name, cmd, args, opts = {}) {
  const p = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'], ...opts });
  let err = '';
  p.stderr && p.stderr.on('data', d => { err = (err + d).slice(-600); });
  p.on('error', e => console.warn(`${name} didn’t start: ${e.message}`));
  p.on('exit', (code) => { if (code && !p.stopping) console.warn(`${name} stopped (${code})${err ? `: ${err.trim().split('\n').pop().slice(0, 200)}` : ''}`); });
  p.stop = () => { p.stopping = true; try { p.kill('SIGTERM'); } catch {} setTimeout(() => { try { p.kill('SIGKILL'); } catch {} }, 3000).unref(); };
  return p;
}

// One sound server for everyone, one silent sound card each. The server is ours alone: its
// own folder (emptied first: a restarted container keeps /tmp, and a sound server left
// from before would refuse to start), and it stays in front so it stops when TesFlix does.
const SOUND_DIR = '/tmp/tesflix-sound';
export const soundEnv = () => ({ ...process.env, PULSE_SERVER: `unix:${SOUND_DIR}/native` });
const pactl = (args) => spawnSync('pactl', args, { encoding: 'utf8', env: soundEnv() });
let pulse = null, pulseUp = null;
async function sound(sink) {
  if (!pulse) {
    fs.rmSync(SOUND_DIR, { recursive: true, force: true });
    fs.mkdirSync(SOUND_DIR, { recursive: true, mode: 0o700 });
    pulse = child('The sound server', 'pulseaudio', ['-n', '--daemonize=no', '--exit-idle-time=-1', '--disallow-exit', '--use-pid-file=no',
      `--load=module-native-protocol-unix socket=${SOUND_DIR}/native auth-anonymous=1`, '--log-target=stderr', '--log-level=error']);
    const me = pulse;
    for (const ev of ['exit', 'error']) me.on(ev, () => { if (pulse === me) { pulse = null; pulseUp = null; } }); // (one that couldn't start says 'error' and never 'exit')
    pulseUp = (async () => { for (let i = 0; i < 40 && pactl(['info']).status !== 0; i++) await sleep(150); })();
  }
  // (Each start waits for the sound server to answer, not only the one that started it: two Chromes started at once, a
  // multi-view's tiles, had the second's sound card asked for before it could be made, and that tile recorded no sound card.)
  await pulseUp;
  if (!(pactl(['list', 'short', 'sinks']).stdout || '').includes(sink)) pactl(['load-module', 'module-null-sink', `sink_name=${sink}`]);
}

/** A conversation with one of Chrome's tabs over its debugging port: commands, and events as they happen. */
export class Cdp {
  constructor() { this.n = 0; this.wait = new Map(); this.on = {}; }
  static async to(url) {
    const c = new Cdp();
    await new Promise((ok, no) => {
      c.ws = new WebSocket(url, { perMessageDeflate: false, maxPayload: 32 * 1024 * 1024 });
      c.ws.on('open', ok);
      c.ws.on('error', no);
      c.ws.on('message', (d) => {
        let m; try { m = JSON.parse(d); } catch { return; }
        if (m.id) { const w = c.wait.get(m.id); if (w) { c.wait.delete(m.id); if (m.error) w.no(new Error(m.error.message)); else w.ok(m.result); } }
        else if (c.on[m.method]) { try { c.on[m.method](m.params || {}, m.sessionId); } catch {} }
      });
      c.ws.on('close', () => { for (const w of c.wait.values()) w.no(new Error('Chrome closed')); c.wait.clear(); });
    });
    return c;
  }
  /** `session`: a frame's own target, joined over this connection (lib/pagevideo.js). */
  send(method, params = {}, session = undefined) {
    return new Promise((ok, no) => {
      if (!this.ws || this.ws.readyState !== 1) return no(new Error('Chrome closed'));
      const id = ++this.n;
      this.wait.set(id, { ok, no });
      this.ws.send(JSON.stringify({ id, method, params, sessionId: session }));
    });
  }
  close() { try { this.ws.close(); } catch {} }
}

let has = null, hasAt = 0;
/** Is what a browser needs in this build? (Chrome arrives a little after the container's first start: asked again until it is there.) */
export function available() {
  if (process.platform !== 'linux') return false;
  if (!has && Date.now() - hasAt > 2000) { // (a "no" is kept two seconds only: kept ten, it outlived Chrome's arrival and a page was told the service isn't in this build, 2026-12-06)
    hasAt = Date.now();
    has = [CHROME, 'Xvfb', 'pulseaudio', 'pactl'].every(b => spawnSync('sh', ['-c', `command -v ${b}`], { stdio: 'ignore' }).status === 0);
  }
  return !!has;
}
/** The server started in the last five minutes: what a hidden browser needs may still be on its way (Chrome is fetched as the container starts). */
export const settling = () => process.platform === 'linux' && process.uptime() < 5 * 60;
/** Chrome alone is what is missing (it is still being put in). */
export const chromeComing = () => process.platform === 'linux' && ['Xvfb', 'pulseaudio', 'pactl'].every(b => spawnSync('sh', ['-c', `command -v ${b}`], { stdio: 'ignore' }).status === 0)
  && spawnSync('sh', ['-c', `command -v ${CHROME}`], { stdio: 'ignore' }).status !== 0;

const safe = (uid) => String(uid).replace(/[^\w-]/g, '_');
/** A person's folder: what each service notes beside their profiles (`netflix`, `appletv`, `appletv-ask`, `ytv`, …, read
 *  by an older TesFlix too), the one profile they had before 2026-12-10 (`chrome`), and each service's own (`profiles/`). */
export const dirOf = (uid) => path.join(settings.configDir, 'browser', safe(uid));
/** A service's own folder for the person: its profile (`chrome`), what to take out of it next start (`forget.json`) and
 *  how it was made (`seeded.json`). */
export const profileOf = (uid, name) => path.join(dirOf(uid), 'profiles', safe(name));
const sharedOf = (uid) => path.join(dirOf(uid), 'chrome');

// Before there was one Chrome a person, Netflix and Spotify each kept a profile of their own.
// The person's one profile starts as their Netflix one if they had it (its sign-in is in the
// profile and nowhere else), else their Spotify one. Spotify's sign-in isn't lost either way:
// its web player is signed in again from the control player by itself (lib/spotify.js).
function adopt(uid) {
  const dir = dirOf(uid), to = path.join(dir, 'chrome');
  if (fs.existsSync(to)) return;
  fs.mkdirSync(dir, { recursive: true });
  const nf = path.join(settings.configDir, 'netflix');
  let names = [];
  try { names = fs.readdirSync(nf).filter(n => n === safe(uid) || n.startsWith(`${safe(uid)}_`)).sort((a, b) => a.length - b.length); } catch {}
  for (const n of names) {
    const from = path.join(nf, n, 'chrome');
    if (!fs.existsSync(from)) continue;
    try { fs.renameSync(from, to); fs.writeFileSync(path.join(dir, 'netflix'), ''); fs.rmSync(path.join(nf, n), { recursive: true, force: true }); return; } catch {}
  }
  const sp = path.join(settings.configDir, 'spotify', safe(uid), 'chrome');
  if (fs.existsSync(sp)) { try { fs.renameSync(sp, to); return; } catch {} }
}

// ---- A service's profile, made once from the person's one profile ---------------------------------
// Left out of the copy: what Chrome fetches or makes again by itself (its caches, the parts it downloads), and the locks a
// running Chrome leaves. Everything a sign-in can live in is copied: cookies, each site's storage, the protected-media
// helper's own (CdmStorage.db, MediaDeviceSalts: the service sees the same browser it saw before), preferences.
const SKIP = new Set(['SingletonLock', 'SingletonCookie', 'SingletonSocket', 'Crashpad', 'component_crx_cache', 'extensions_crx_cache',
  'optimization_guide_model_store', 'OnDeviceHeadSuggestModel', 'WasmTtsEngine', 'GrShaderCache', 'ShaderCache', 'GraphiteDawnCache',
  'GPUPersistentCache', 'BrowserMetrics', 'BrowserMetrics-spare.pma', 'Safe Browsing', 'CertificateRevocation',
  'Default/Cache', 'Default/Code Cache', 'Default/GPUCache', 'Default/DawnGraphiteCache', 'Default/DawnWebGPUCache']);
/** Is this path, relative to a profile, left out of a copy? */
export const skipped = (rel) => { const r = String(rel).split(path.sep).join('/'); return SKIP.has(r) || [...SKIP].some(s => r.startsWith(`${s}/`)); };
const PART = 'chrome.part';
async function filesOf(root, rel = '') {
  const out = [];
  for (const e of await fs.promises.readdir(path.join(root, rel), { withFileTypes: true })) {
    const r = rel ? path.join(rel, e.name) : e.name;
    if (e.isDirectory()) out.push(...await filesOf(root, r)); else if (e.isFile()) out.push(r);
  }
  return out;
}
const hashOf = (f) => new Promise((ok, no) => { const h = crypto.createHash('sha256'); fs.createReadStream(f).on('error', no).on('data', d => h.update(d)).on('end', () => ok(h.digest('hex'))); });
// How many cookies the copied profile holds that outlive a restart and haven't run out (what Chrome will read back; read
// with the database Node has, 0 when it hasn't one). Chrome counts its expiry in microseconds since 1601.
export async function cookieRows(profile) {
  try {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(path.join(profile, 'Default', 'Cookies'), { readOnly: true });
    try { const now = (Date.now() + 11644473600000) * 1000; return Number(db.prepare('SELECT COUNT(*) AS n FROM cookies WHERE is_persistent = 1 AND (has_expires = 0 OR expires_utc > ?)').get(now).n) || 0; }
    finally { db.close(); }
  } catch { return 0; }
}
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const writeJson = (f, v) => { const t = `${f}.${process.pid}.tmp`; fs.writeFileSync(t, JSON.stringify(v)); fs.renameSync(t, f); };

/**
 * The service's own profile for the person, made if it isn't there: a copy of their one profile from before (caches left
 * out), else an empty one. The copy is made under a name of its own (`chrome.part…`), checked file by file (size and
 * SHA-256 against the original), and only then renamed to `chrome`, so a copy cut short never passes for a profile; a
 * part left by one is removed the next time. The original is only read. Sign-ins taken out since (`forget.json` beside
 * it, which an older TesFlix still applies to the original) are taken out of the copy as it first starts.
 * Answers {made: 'copy' | 'empty' | '', files, bytes, cookies}.
 */
export async function seed(uid, name) {
  const home = profileOf(uid, name), to = path.join(home, 'chrome');
  if (fs.existsSync(to)) return { made: '' };
  fs.mkdirSync(home, { recursive: true });
  for (const n of fs.readdirSync(home)) if (n.startsWith(PART)) fs.rmSync(path.join(home, n), { recursive: true, force: true }); // (a copy cut short)
  const from = sharedOf(uid);
  if (!fs.existsSync(path.join(from, 'Default')) && !fs.existsSync(path.join(from, 'Local State'))) {
    fs.mkdirSync(to, { recursive: true });
    writeJson(path.join(home, 'seeded.json'), { made: 'empty', at: Date.now() });
    return { made: 'empty' };
  }
  const part = path.join(home, `${PART}-${process.pid}-${Date.now()}`);
  try {
    await fs.promises.cp(from, part, { recursive: true, preserveTimestamps: true, filter: (src) => { const r = path.relative(from, src); return !r || !skipped(r); } });
    const files = await filesOf(part);
    let bytes = 0;
    for (const r of files) {
      const a = await fs.promises.stat(path.join(from, r)), b = await fs.promises.stat(path.join(part, r));
      if (a.size !== b.size || await hashOf(path.join(from, r)) !== await hashOf(path.join(part, r))) throw new Error(`${r} differs from the original`);
      bytes += b.size;
    }
    if (!files.some(r => r.split(path.sep).join('/') === 'Default/Cookies') && fs.existsSync(path.join(from, 'Default', 'Cookies'))) throw new Error('its cookies weren’t copied');
    const cookies = await cookieRows(part);
    const pending = readJson(path.join(dirOf(uid), 'forget.json'), []);
    if (Array.isArray(pending) && pending.length) writeJson(path.join(home, 'forget.json'), [...new Set(pending.filter(x => typeof x === 'string'))]);
    fs.renameSync(part, to);
    const out = { made: 'copy', at: Date.now(), files: files.length, bytes, cookies };
    writeJson(path.join(home, 'seeded.json'), out);
    return out;
  } catch (err) {
    fs.rmSync(part, { recursive: true, force: true });
    throw fail(`Couldn’t make this service’s browser profile (${err.message}).`, 500, 'PROFILE');
  }
}

// ---- The running Chromes -----------------------------------------------------------------------------
const inst = new Map(); // 'uid|service' -> that browser
const keyOf = (uid, name) => `${uid}|${name}`;
const lose = {};        // service -> what it does when another takes the screen and sound
const gone = {};        // service -> what it does when Chrome has stopped
/** `fn(uid)` when another service takes the screen and sound of the Chrome it is in. (Each service has a Chrome of its own
 *  since 2026-12-10, so only one that shares one, should there be such, is ever told.) */
export function onLose(name, fn) { lose[name] = fn; }
/** `fn(uid)` when the service's Chrome for the person has stopped (by itself, let go, or let go for another): what was held of it is no more. */
export function onGone(name, fn) { gone[name] = fn; }
// Chrome draws only the tab in front, and a page behind it runs no drawing: one that waits to be seen before asking for
// what it shows asks nothing there (Apple TV's, 2026-12-08). A service's read may bring its own tab up for that, but never
// over another's that is being seen or heard. With a Chrome a service that is always its own; said still, for the order in
// which idle ones are let go (one being seen or heard last).
const using = {}; // service -> fn(uid): is its tab being seen or heard just now?
/** `fn(uid)`: is the service's tab being seen or heard just now? (Said by each service that may be taken from.) */
export function onUsing(name, fn) { using[name] = fn; }
const usingNow = (uid, name) => { try { return !!using[name] && !!using[name](uid); } catch { return false; } };
let heldFn = () => false;
/** `fn(uid, service)`: is it playing or signing in on one of the person's screens (lib/players.js)? Such a Chrome is never let go for another. */
export const onHeld = (fn) => { heldFn = fn; };
const heldNow = (uid, name) => { try { return !!heldFn(uid, name); } catch { return false; } };
const parked = {}; // service -> fn(uid): is its page put away just now?
/** `fn(uid)`: is the service's page put away (its quiet page, nothing playing)? Said by those that keep a note of it. */
export function onParked(name, fn) { parked[name] = fn; }
const parkedNow = (uid, name) => { try { return !!parked[name] && !!parked[name](uid); } catch { return false; } };
// What a Chrome is doing, for the memory kept of it (lib/browsermem.js): 'starting'; 'using', playing or signing in on a
// screen, or its page seen or heard (a recording is always one of these); 'away', idle with its page put away; 'idle'.
const stateOf = (b) => (!b.at ? 'starting' : heldNow(b.uid, b.name) || usingNow(b.uid, b.name) ? 'using' : parkedNow(b.uid, b.name) ? 'away' : 'idle');
/** May `name` bring its tab up for a read of its own? Only when no service has the screen, it has it already, or the one
 *  that has it is idle. One that hasn't said (Spotify, whose music plays out of its tab) is never taken from. */
export const mayTake = (b, name) => !!b && (!b.front || b.front === name || (!!using[b.front] && !using[b.front](b.uid)));
/** The person's browser for this service if it is running. */
export const running = (uid, name) => { const b = inst.get(keyOf(String(uid), name)); return b && b.up ? b : null; };
/** How many Chromes are running (or starting). */
export const count = () => inst.size;
/** How many people have one running. */
export const people = () => new Set([...inst.values()].map(b => b.uid)).size;
/** The Chromes running (or starting), for the admin's Live view and the memory kept (lib/browsermem.js): whose, for which
 *  service, which of the MAX it is (`n`, from 0), when it was last used, whether its service's tab is seen or heard now,
 *  what it is doing (`state`), when a warm-up started it if the person hasn't opened it since (`warm`, else 0), and its
 *  processes (`pids`: Chrome, its screen). */
export const list = () => [...inst.values()].map(b => ({ uid: b.uid, name: b.name, n: b.n, at: b.at, usedAt: b.usedAt, starting: !b.at, using: usingNow(b.uid, b.name),
  state: stateOf(b), warm: b.warm || 0, pids: [b.chrome && b.chrome.pid, b.xvfb && b.xvfb.pid].filter(Boolean) }));

/**
 * Is there room for one more Chrome, for person `uid`? `list`: the Chromes there are, [{uid, name, usedAt, starting, warm}];
 * `held(uid, name)`: playing or signing in on a screen. Answers {ok: true} with `evict`, the one to let go first, or
 * {ok: false, full: 'person' | 'server'}: the person's own are all held ('person', also when the server is full and some
 * of the held ones are theirs), or other people's are.
 * The order (2026-12-12): never one held or still starting; one being seen or heard last; first one a warm-up started that
 * the person hasn't opened since (`warm`, when it was warmed: the earliest warmed first), as it was a guess and the
 * person has shown it wasn't needed yet; then the least recently used.
 */
export function room(list, uid, { max = MAX, each = PER_PERSON, held = heldFn, seen = usingNow } = {}) {
  uid = String(uid);
  const free = (xs) => xs.filter(b => !b.starting && !held(b.uid, b.name)).sort((a, b) => (seen(a.uid, a.name) - seen(b.uid, b.name))
    || ((b.warm ? 1 : 0) - (a.warm ? 1 : 0)) || (a.warm && b.warm ? a.warm - b.warm : a.usedAt - b.usedAt));
  const mine = list.filter(b => String(b.uid) === uid);
  if (mine.length >= each) { const v = free(mine)[0]; return v ? { ok: true, evict: v } : { ok: false, full: 'person' }; }
  if (list.length >= max) { const v = free(list)[0]; return v ? { ok: true, evict: v } : { ok: false, full: mine.length ? 'person' : 'server' }; }
  return { ok: true };
}
let listFn = null; // (the tests' own list of Chromes)
/** For the tests: `fn()` gives the Chromes there are, as room() takes them. */
export const _list = (fn) => { listFn = fn; };
const listed = () => (listFn ? listFn() : [...inst.values()].map(b => ({ uid: b.uid, name: b.name, usedAt: b.usedAt, starting: !b.at, warm: b.warm || 0 })));
/** Room for the person's `name` now (already running counts as room): what room() answers, `held` as it is asked. */
export function roomFor(uid, name, held = heldFn) {
  uid = String(uid);
  if (listFn ? listFn().some(b => String(b.uid) === uid && b.name === name) : inst.has(keyOf(uid, name))) return { ok: true };
  return room(listed(), uid, { held });
}

function stop(b) {
  if (inst.get(b.key) !== b) return;
  inst.delete(b.key);
  clearInterval(b.looking);
  for (const t of b.tabs.values()) t.cdp.close();
  b.tabs.clear();
  for (const k of ['chrome', 'xvfb']) { if (b[k]) { b[k].stop(); b[k] = null; } }
  for (const name of new Set([b.name, ...b.holds])) { if (gone[name]) { try { gone[name](b.uid); } catch {} } }
}
/** Stop everything (the server is closing). */
export function shutdown() { for (const b of [...inst.values()]) stop(b); if (pulse) pulse.stop(); }

/** Can Chrome's own sandbox run here? It keeps a page that breaks into Chrome from the server's files and network. It
 *  starts in namespaces of its own where the container allows them, else through the image's helper
 *  (docker/chrome-sandbox.c), which works in Docker as it comes. */
let boxed = null;
export function sandboxed() {
  if (boxed === null) boxed = process.platform === 'linux' && (() => { const ok = (cmd, args) => { try { return spawnSync(cmd, args, { stdio: 'ignore', timeout: 5000 }).status === 0; } catch { return false; } };
    return ok('unshare', ['--user', '--pid', '--net', '--fork', 'true']) || ok('/opt/google/chrome/chrome-sandbox', ['--check']); })();
  return boxed;
}
/** For the tests: as if it could (or not). */
export const _sandboxed = (v) => { boxed = v; };

/** The person's browser for service `name`, started if it isn't running; held by `name` until release(). Past the
 *  ceilings (MAX, PER_PERSON) one that isn't playing or signing in is let go first (room()). One started inside a warm-up
 *  (lib/warm.js) is marked so (`warm`) until the person opens it (opened(), use()).
 *  `opts` (only as it starts): {screen: {w, h}, scale} in place of SCREEN and SCALE, `args`: more flags for Chrome, and
 *  `fresh`: an empty profile made anew each start, never a copy of the person's; `own`: a profile of its own, kept from
 *  one start to the next, never a copy of the person's (the browser's: lib/devbrowse.js); and
 *  `prefs`: more of Chrome's preferences to start with ({"dotted.name": value}); `sandbox`: with Chrome's own sandbox,
 *  for a browser that opens any site (sandboxed(), below). */
export function start(uid, name, opts = {}) {
  uid = String(uid);
  if (!name) throw fail('Which service is this browser for?', 500);
  const key = keyOf(uid, name);
  let b = inst.get(key);
  if (!b) {
    if (!available()) throw fail('This needs Google Chrome on the server, which isn’t there.', 404);
    const r = room(listed(), uid);
    if (!r.ok) {
      throw r.full === 'person'
        ? fail(`${PER_PERSON === 1 ? 'One service plays' : `${PER_PERSON} services play`} at once at most, and yours all are. Close one first.`, 409, 'BROWSERS_FULL')
        : fail('The server is playing as much as it can for other people right now. Try again in a while.', 503, 'BROWSERS_FULL');
    }
    if (r.evict) {
      const v = inst.get(keyOf(String(r.evict.uid), r.evict.name));
      if (v) { log.note({ svc: v.name, op: 'browser let go for another', who: v.uid === 'owner' ? 'owner' : `friend:${v.uid}`, for: name, ...(v.warm ? { warmed: 'not opened' } : {}) }); stop(v); }
    }
    const used = new Set([...inst.values()].map(x => x.n));
    let n = 0;
    while (used.has(n)) n++;
    if (n >= 64) throw fail('The server is playing as much as it can for other people right now. Try again in a while.', 503, 'BROWSERS_FULL');
    b = { key, uid, name, n, dir: profileOf(uid, name), cdpPort: 39220 + n, display: `:${90 + n}`, sink: `tesflix_b${n}`, chrome: null, xvfb: null, up: null, tabs: new Map(), holds: new Set(), front: '', usedAt: Date.now(), at: 0,
      warm: who.store().warming ? Date.now() : 0, screen: opts.screen || SCREEN, scale: opts.scale || SCALE };
    inst.set(key, b);
    const timed = log.timer('browser', 'start', { who: uid === 'owner' ? 'owner' : `friend:${uid}`, for: name });
    b.up = (async () => {
      if (opts.fresh) { fs.rmSync(b.dir, { recursive: true, force: true }); fs.mkdirSync(path.join(b.dir, 'chrome'), { recursive: true }); b.seeded = { made: '' }; }
      else if (opts.own) { fs.mkdirSync(path.join(b.dir, 'chrome'), { recursive: true }); b.seeded = { made: '' }; } // (its own, as it was left; what was chosen before its first start, a start page, stays)
      else { adopt(uid); b.seeded = await seed(uid, name); }
      if (b.seeded.made) { log.note({ svc: name, op: 'browser profile made', who: uid === 'owner' ? 'owner' : `friend:${uid}`, how: b.seeded.made, files: b.seeded.files || 0, mb: Math.round((b.seeded.bytes || 0) / 1048576) }); timed.step(`profile ${b.seeded.made}`); }
      if (inst.get(key) !== b) throw fail('Chrome was let go as it started.'); // (dropped meanwhile)
      await sound(b.sink);
      const prof = path.join(b.dir, 'chrome');
      try { fs.rmSync(`/tmp/.X${b.display.slice(1)}-lock`, { force: true }); } catch {}
      for (const f of ['SingletonLock', 'SingletonCookie', 'SingletonSocket']) { try { fs.rmSync(path.join(prof, f), { force: true }); } catch {} } // left by a container that was stopped
      quiet(prof, opts.prefs);
      b.xvfb = child('A browser’s screen', 'Xvfb', [b.display, '-screen', '0', `${Math.round(b.screen.w * b.scale)}x${Math.round(b.screen.h * b.scale)}x24`, '-nolisten', 'tcp']);
      await sleep(600);
      timed.step('sound and screen');
      // No sandbox, but for `sandbox` (sandboxed()). It runs as that user, inside the container, and a tab a person can steer
      // (Netflix's) is kept to that service's own pages (see lib/netflix.js).
      // Nothing of Chrome's own may pop up (no warning bar, no "Restore pages?", no prompts,
      // no new windows): the screen is recorded. Its cache is kept to 256 MB: a person may have nine of these.
      b.chrome = child('A browser', CHROME, [
        `--user-data-dir=${prof}`, ...(opts.sandbox ? [] : ['--no-sandbox']), '--no-first-run', '--no-default-browser-check', '--disable-dev-shm-usage', '--disk-cache-size=268435456',
        '--password-store=basic', '--allow-browser-signin=false', // (signed in to Google on a page, Chrome offers to sign the browser itself in: a panel outside the page, over whatever is recorded)
         '--autoplay-policy=no-user-gesture-required', `--window-size=${b.screen.w},${b.screen.h}`, `--force-device-scale-factor=${b.scale}`, '--window-position=0,0', '--test-type', '--hide-crash-restore-bubble', '--kiosk',
        `--remote-debugging-port=${b.cdpPort}`, '--disable-features=Translate,MediaRouter', '--deny-permission-prompts', '--disable-notifications', '--disable-infobars', '--disable-save-password-bubble', '--block-new-web-contents',
        '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', ...(opts.args || []), 'about:blank', // (a tab that isn't in front, Spotify's while it plays music, is to run as if it were)
      ], { env: { ...soundEnv(), DISPLAY: b.display, PULSE_SINK: b.sink } });
      b.chrome.on('exit', () => stop(b));
      let ok = false;
      for (let i = 0; i < 80 && !ok; i++) {
        try { ok = Array.isArray(await (await fetch(`http://127.0.0.1:${b.cdpPort}/json`, { signal: AbortSignal.timeout(1500) })).json()); } catch {}
        if (!ok) await sleep(400);
      }
      if (!ok) { const err = fail('Chrome didn’t start on the server.'); timed.fail(err); throw err; }
      timed.step('Chrome answering');
      b.at = Date.now(); // (since when it has been up: a service's failure notes how new its browser was)
      await forgetNow(b);
      if (b.seeded.made === 'copy') checkSeed(b).catch(() => {});
      timed.end();
      // (Its sign-in cookies looked at a minute after it starts and every half hour while it runs: lib/signins.js says when it really reads them.)
      setTimeout(() => look(b), 60e3).unref();
      b.looking = setInterval(() => look(b), 30 * 60e3); b.looking.unref();
      return b;
    })();
    b.up.catch(() => stop(b));
  }
  b.usedAt = Date.now();
  if (name) b.holds.add(name);
  return b.up;
}

// A copied profile, as its Chrome first reads it: does Chrome see every cookie the copy holds? (One it couldn't read, say
// encrypted with another key, it drops without a word: that would be a sign-in lost.) Noted in seeded.json and the log.
async function checkSeed(b) {
  const want = b.seeded.cookies || 0;
  const saw = (await cookieNames(b)).length;
  const f = path.join(b.dir, 'seeded.json');
  writeJson(f, { ...readJson(f, {}), saw, checkedAt: Date.now() });
  if (want && saw < want) log.note({ svc: b.name, op: 'browser profile made', who: b.uid === 'owner' ? 'owner' : `friend:${b.uid}`, error: `Chrome read ${saw} of the ${want} cookies copied` });
}

// Chrome's own offers to keep a password, an address or a card are turned off in the person's profile before Chrome
// starts: they are panels of Chrome's, outside the page, and the screen is recorded. (A person who had just typed their
// Apple password saw "Save password?" over the film, 2026-12-07: the flag for it above is no longer read by Chrome.)
// Nothing a person types into a service's sign-in is ever kept by the browser.
function quiet(dir, more) {
  const file = path.join(dir, 'Default', 'Preferences');
  let p = {}; try { p = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch {}
  const put = (o, keys, v) => { let at = o; for (const k of keys.slice(0, -1)) at = (at[k] && typeof at[k] === 'object') ? at[k] : (at[k] = {}); at[keys[keys.length - 1]] = v; };
  put(p, ['credentials_enable_service'], false);
  put(p, ['credentials_enable_autosignin'], false);
  put(p, ['profile', 'password_manager_enabled'], false);
  put(p, ['profile', 'password_manager_leak_detection'], false);
  put(p, ['autofill', 'profile_enabled'], false);
  put(p, ['autofill', 'credit_card_enabled'], false);
  for (const [k, v] of Object.entries(more || {})) put(p, k.split('.'), v); // (a caller's own, as dotted names: lib/devbrowse.js)
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(p)); } catch {}
}

/** The service's own tab in its browser (made at `url` the first time): a Cdp. */
export async function tab(b, name, url) {
  b.usedAt = Date.now();
  const have = b.tabs.get(name);
  if (have && have.cdp.ws && have.cdp.ws.readyState === 1) return have.cdp;
  const made = b.making || (b.making = new Map());
  if (made.has(name)) return made.get(name);
  const p = (async () => {
    const t = await (await fetch(`http://127.0.0.1:${b.cdpPort}/json/new?${url || "about:blank"}`, { method: 'PUT', signal: AbortSignal.timeout(8000) })).json();
    const cdp = await Cdp.to(t.webSocketDebuggerUrl);
    // A page's own "Leave site?" (or any other box of its own) is answered at once: it is a window of Chrome's over the
    // recorded screen, and it holds the tab until someone answers.
    cdp.on['Page.javascriptDialogOpening'] = () => { cdp.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {}); };
    cdp.send('Page.enable').catch(() => {});
    // A site's passkey request is answered at once by a stand-in security key with no passkeys on it: Chrome's own
    // passkey window would sit over the recorded screen, out of the picture, and hold every tap (X's sign-in, 2026-12-20).
    // The site then offers its other ways in. (A key, not one built into a computer: sites don't ask to make a passkey on it.)
    cdp.send('WebAuthn.enable', { enableUI: false }).then(() => cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'usb', hasResidentKey: false, hasUserVerification: false, automaticPresenceSimulation: true } })).catch(() => {});
    b.tabs.set(name, { id: t.id, cdp });
    // (A new tab opens in front: whichever service has the screen keeps it.)
    const front = b.front && b.front !== name ? b.tabs.get(b.front) : null;
    if (front) await front.cdp.send('Page.bringToFront').catch(() => {});
    return cdp;
  })();
  made.set(name, p);
  try { return await p; } finally { made.delete(name); }
}
/** Close the service's tab and let go of the browser; Chrome stops when nothing holds it. */
export function release(b, name) {
  const t = b.tabs.get(name);
  if (t) { b.tabs.delete(name); t.cdp.close(); fetch(`http://127.0.0.1:${b.cdpPort}/json/close/${t.id}`, { signal: AbortSignal.timeout(3000) }).catch(() => {}); }
  b.holds.delete(name);
  if (b.front === name) b.front = '';
  if (!b.holds.size) stop(b);
}
/** Person `uid` really opened service `name` (its Home or a title: lib/warm.js used()): a Chrome a warm-up started for it
 *  is now one like any other. */
export function opened(uid, name) { const b = inst.get(keyOf(String(uid), name)); if (b) b.warm = 0; }
/** The service is about to be seen or heard: its tab to the front (and another service sharing its Chrome, should one, puts its page away). */
export async function use(b, name) {
  b.usedAt = Date.now();
  if (!who.store().warming) b.warm = 0; // (brought up for a person, not for a warm-up's own read)
  if (b.front !== name) {
    const was = b.front;
    b.front = name;
    if (was && lose[was]) { try { await lose[was](b.uid); } catch {} }
  }
  const t = b.tabs.get(name);
  if (t) await t.cdp.send('Page.bringToFront').catch(() => {});
}

// ---- What the profile holds, looked at while Chrome is up anyway ------------------------------
// lib/signins.js judges a service's sign-in by a cookie of its own while the service's Chrome is running for something
// else (it is never started for this). Only each cookie's name, site and expiry leave here, never its value.
let onRunning = null;
/** fn(uid, read, name, made): the person's Chrome for service `name` is up; read() gives its cookies as [{name, domain,
 *  expires}]. `made`: its profile was made as it started ('copy', 'empty'), else ''. */
export const setOnRunning = (fn) => { onRunning = fn; };
async function cookieNames(b) {
  const v = await (await fetch(`http://127.0.0.1:${b.cdpPort}/json/version`, { signal: AbortSignal.timeout(3000) })).json();
  const cdp = await Cdp.to(v.webSocketDebuggerUrl); // (the browser itself: no page of the person's is touched)
  try { return (((await cdp.send('Storage.getCookies')) || {}).cookies || []).map(c => ({ name: String(c.name || ''), domain: String(c.domain || ''), expires: Number(c.expires) })); }
  finally { cdp.close(); }
}
function look(b) {
  if (!onRunning || inst.get(b.key) !== b) return;
  const made = (b.seeded && b.seeded.made) || '';
  if (b.seeded) b.seeded = { made: '' }; // (said once: the looks after it are of a profile like any other)
  Promise.resolve().then(() => onRunning(b.uid, () => cookieNames(b), b.name, made)).catch(() => {});
}

// ---- Forgetting one service's sign-in -------------------------------------------------------
// Signing out of one service takes that service's cookies and storage out of each of the person's profiles (each began
// as a copy of their one profile, so another service's may hold it too). Asked while a Chrome isn't running, it is noted
// beside its profile and done the next time it starts. It is noted in the person's folder as well, where an older
// TesFlix finds it and takes it out of the one profile from before (and a profile made later is made without it).
const noteOf = (dir) => path.join(dir, 'forget.json');
const noted = (dir) => { const v = readJson(noteOf(dir), []); return Array.isArray(v) ? v.filter(x => typeof x === 'string') : []; };
const addNote = (dir, sites) => { try { fs.mkdirSync(dir, { recursive: true }); writeJson(noteOf(dir), [...new Set([...noted(dir), ...sites])]); } catch {} };
async function forgetNow(b) {
  const sites = noted(b.dir);
  if (!sites.length) return;
  const list = await (await fetch(`http://127.0.0.1:${b.cdpPort}/json`, { signal: AbortSignal.timeout(3000) })).json();
  const page = list.find(t => t.type === 'page');
  if (!page) return;
  const cdp = await Cdp.to(page.webSocketDebuggerUrl);
  try {
    const all = ((await cdp.send('Storage.getCookies')) || {}).cookies || [];
    for (const c of all) {
      const d = String(c.domain || '').replace(/^\./, '');
      if (sites.some(s => d === s || d.endsWith(`.${s}`))) await cdp.send('Network.deleteCookies', { name: c.name, domain: c.domain, path: c.path }).catch(() => {});
    }
    for (const s of sites) for (const o of [`https://${s}`, `https://www.${s}`, `https://open.${s}`, `https://accounts.${s}`]) await cdp.send('Storage.clearDataForOrigin', { origin: o, storageTypes: 'all' }).catch(() => {});
    fs.rmSync(noteOf(b.dir), { force: true });
  } finally { cdp.close(); }
}
// ---- A service's sign-in, for the person's Browser (lib/devbrowse.js) ----------------------------------------------------
// The cookies of `sites` in the person's profile for service `name`, as Chrome's DevTools sets them (Network.setCookie):
// asked of its Chrome where it runs (its cookie file is then held shut by it), else read from that file. On Linux with
// --password-store=basic Chrome keeps a value as v10: AES-128-CBC with a key made from "peanuts" (one it chose for
// exactly this case), since Chrome 130 behind a SHA-256 of the cookie's host. Nothing is written anywhere: what is read
// is handed to the other Chrome and gone. A partitioned cookie (one site's inside another's) is left out.
const PEANUTS = crypto.pbkdf2Sync('peanuts', 'saltysalt', 1, 16, 'sha1');
const ofSites = (sites) => (domain) => { const d = String(domain || '').replace(/^\./, '').toLowerCase(); return sites.some(s => d === s || d.endsWith(`.${s}`)); };
/** A cookie's value as Chrome kept it in its file (`value`, or `encrypted` with its `host`): null when it can't be read. */
export function plainOf(value, encrypted, host) {
  const e = encrypted ? Buffer.from(encrypted) : Buffer.alloc(0);
  if (!e.length) return String(value || '');
  if (e.subarray(0, 3).toString() !== 'v10') return null; // (v11: a keyring this server's Chrome doesn't use)
  try {
    const d = crypto.createDecipheriv('aes-128-cbc', PEANUTS, Buffer.alloc(16, ' '));
    let out = Buffer.concat([d.update(e.subarray(3)), d.final()]);
    if (out.length >= 32 && out.subarray(0, 32).equals(crypto.createHash('sha256').update(String(host)).digest())) out = out.subarray(32);
    return out.toString('utf8');
  } catch { return null; }
}
// A cookie as DevTools sets it: a domain one by its domain, one for its host alone by an address of that host.
const toSet = ({ name, value, domain, path: p, secure, httpOnly, sameSite, expires, priority }) => ({ name, value,
  ...(String(domain).startsWith('.') ? { domain } : { url: `http${secure ? 's' : ''}://${domain}${p || '/'}` }), path: p || '/', secure: !!secure, httpOnly: !!httpOnly,
  ...(sameSite ? { sameSite } : {}), ...(expires > 0 ? { expires } : {}), ...(priority ? { priority } : {}) });
/** Rows of a Cookies file (its table's columns) as DevTools sets them, for `sites`, those still good at `now` (ms). */
export function rowsToCookies(rows, sites, now = Date.now()) {
  const want = ofSites(sites), out = [];
  for (const r of rows) {
    if (!want(r.host_key) || (r.top_frame_site_key && String(r.top_frame_site_key))) continue;
    const expires = r.has_expires && r.is_persistent ? (r.exp_s != null ? Number(r.exp_s) : Number(r.expires_utc) / 1e6 - 11644473600) : 0; // (exp_s: seconds, worked out by the database, Chrome's microseconds since 1601 being too large a number here)
    if (expires && expires * 1000 < now) continue;
    const value = plainOf(r.value, r.encrypted_value, r.host_key);
    if (value == null) continue;
    out.push(toSet({ name: r.name, value, domain: r.host_key, path: r.path, secure: !!r.is_secure, httpOnly: !!r.is_httponly,
      sameSite: ({ 0: 'None', 1: 'Lax', 2: 'Strict' })[Number(r.samesite)] || '', expires, priority: ({ 0: 'Low', 2: 'High' })[Number(r.priority)] || '' }));
  }
  return out.slice(0, 3000);
}
export async function cookiesOf(uid, name, sites) {
  uid = String(uid);
  const want = ofSites(sites), b = inst.get(keyOf(uid, name));
  if (b && b.up) {
    await b.up;
    const list = await (await fetch(`http://127.0.0.1:${b.cdpPort}/json`, { signal: AbortSignal.timeout(3000) })).json();
    const page = list.find(t => t.type === 'page');
    if (!page) return [];
    const cdp = await Cdp.to(page.webSocketDebuggerUrl);
    try { return (((await cdp.send('Storage.getCookies')) || {}).cookies || []).filter(c => want(c.domain) && !c.partitionKey).slice(0, 3000).map(toSet); }
    finally { cdp.close(); }
  }
  const file = path.join(profileOf(uid, name), 'chrome', 'Default', 'Cookies');
  if (!fs.existsSync(file)) return [];
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(file, { readOnly: true });
  try { return rowsToCookies(db.prepare('SELECT host_key, name, value, encrypted_value, path, is_secure, is_httponly, samesite, priority, top_frame_site_key, is_persistent, has_expires, expires_utc / 1000000 - 11644473600 AS exp_s FROM cookies').all(), sites); } finally { db.close(); }
}
/** The person's service profiles there are: their folders. */
const profilesOf = (uid) => { try { return fs.readdirSync(path.join(dirOf(uid), 'profiles')).map(n => path.join(dirOf(uid), 'profiles', n)).filter(d => fs.existsSync(path.join(d, 'chrome'))); } catch { return []; } };
/** Take the sign-ins for these sites (`['netflix.com']`) out of each of the person's profiles. */
export async function forget(uid, sites) {
  uid = String(uid);
  addNote(dirOf(uid), sites);
  for (const d of profilesOf(uid)) addNote(d, sites);
  for (const b of [...inst.values()].filter(x => x.uid === uid)) { try { await b.up; await forgetNow(b); } catch {} }
}

/** The same for the person's profile for service `name` alone. */
export async function forgetIn(uid, name, sites) {
  addNote(profileOf(String(uid), name), sites);
  const b = inst.get(keyOf(String(uid), name));
  if (b) { try { await b.up; await forgetNow(b); } catch {} }
}

/** A friend who is switched off or declined: their Chromes stop and their whole folder (every profile, every sign-in) is deleted. */
export function drop(uid) {
  uid = String(uid);
  if (!uid || uid === 'owner') return;
  for (const b of [...inst.values()].filter(x => x.uid === uid)) stop(b);
  const rm = () => { try { fs.rmSync(dirOf(uid), { recursive: true, force: true }); } catch {} };
  rm();
  setTimeout(rm, 4000).unref(); // (a Chrome that was running writes a little as it closes)
}

const sizeOf = (d) => { let n = 0; try { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) n += sizeOf(p); else if (e.isFile()) n += fs.statSync(p).size; } } catch {} return n; };
/** What the person's profiles take on disk, in bytes: {name: bytes}, `chrome` being the one from before. */
export function diskOf(uid) {
  const out = {};
  if (fs.existsSync(sharedOf(uid))) out.chrome = sizeOf(sharedOf(uid));
  for (const d of profilesOf(uid)) out[path.basename(d)] = sizeOf(d);
  return out;
}
/** What everyone's browser folders take on disk, in MB (for Diagnostics; worked out at most once a minute). */
let disk = { at: 0, mb: 0 };
export function diskMb() {
  if (Date.now() - disk.at > 60e3) disk = { at: Date.now(), mb: Math.round(sizeOf(path.join(settings.configDir, 'browser')) / 1048576) };
  return disk.mb;
}
