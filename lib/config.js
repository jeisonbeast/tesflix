// Settings from the environment plus a small JSON file in CONFIG_DIR that
// holds what the server generates or learns (client id, cookie secret,
// access code, Plex token, Jellyfin/IPTV sources). Mount CONFIG_DIR as a volume so it survives updates.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const env = process.env;
// A number setting, checked: a typo falls back to the default and is reported at start
// (NaN would quietly switch a limit off).
export const warnings = [];
function num(name, def, min, max) {
  const raw = env[name];
  if (raw === undefined || raw === '') return def;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min || n > max) { warnings.push(`${name}=${raw} isn’t a number from ${min} to ${max}; using ${def}`); return def; }
  return Math.round(n);
}
function ytdlpCmd() {
  if (!env.YTDLP_CMD) return ['yt-dlp'];
  try { const a = JSON.parse(env.YTDLP_CMD); if (Array.isArray(a) && a.length && a.every(x => typeof x === 'string')) return a; } catch {}
  warnings.push('YTDLP_CMD isn’t a JSON list of words; using yt-dlp');
  return ['yt-dlp'];
}
// The address people reach TesFlix at, for QR codes and links (otherwise taken from each request).
// Forgiving about how it's typed: "tesflix.example.com" gets https://, and a trailing
// slash or page after the address is dropped.
export function publicUrl(value = env.PUBLIC_URL) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
    if ((u.protocol === 'https:' || u.protocol === 'http:') && (u.hostname.includes('.') || u.hostname === 'localhost')) return u.origin;
  } catch {}
  warnings.push(`PUBLIC_URL=${raw} isn’t an address like https://tesflix.example.com; ignoring it`);
  return '';
}
export const settings = {
  port: num('PORT', 8080, 1, 65535),
  publicUrl: publicUrl(),
  configDir: env.CONFIG_DIR || path.resolve('config'),
  plexUrl: (env.PLEX_URL || '').replace(/\/+$/, ''),
  encoder: env.VIDEO_ENCODER || 'libx264',
  // Not set (0): no limit of the owner's; each quality has its own height and rate (lib/ffmpeg-args.js QUALITIES). Set, a cap.
  maxHeight: num('MAX_HEIGHT', 0, 144, 4320),
  maxKbps: num('MAX_VIDEO_KBPS', 0, 200, 100000),
  // Videos playing at once. Not set (or 0): as many as are asked for; the owner sets a number for a small server.
  // One friend has two of them unless FRIEND_STREAMS says otherwise (0: no limit for a friend either).
  maxStreams: num('MAX_STREAMS', 0, 0, 10000) || Infinity,
  friendStreams: num('FRIEND_STREAMS', 2, 0, 10000) || Infinity,
  // Multi-views at once on the whole server (lib/multiview.js): each decodes up to four channels and encodes a 1080p
  // sheet, the work of several videos. Four, whoever's (each also counts as one video playing); fewer for a small server;
  // 0 switches them off.
  maxMultiviews: num('MAX_MULTIVIEWS', 4, 0, 100),
  ffmpeg: env.FFMPEG_PATH || 'ffmpeg',
  ffprobe: env.FFPROBE_PATH || 'ffprobe',
  // yt-dlp command as a JSON array if it isn't simply `yt-dlp` (e.g. ["python","-m","yt_dlp"]).
  ytdlp: ytdlpCmd(),
  testSource: env.TEST_SOURCE === '1', // built-in test stream, for development
};

const file = () => path.join(settings.configDir, 'tesflix.json');
// The name before TesFlix. Read at start when it is newer than tesflix.json (an older version was run since) or
// tesflix.json is missing or damaged; written beside it at every save, so going back to an older image loses nothing.
const OLD_FILE = 'tescast.json';
const oldFile = () => path.join(settings.configDir, OLD_FILE);
let state = null;

// A file replaced whole or not at all: written beside it, flushed to the disk, then renamed over it.
function writeWhole(to, text) {
  const tmp = `${to}.tmp`;
  const fd = fs.openSync(tmp, 'w', 0o600);
  try { fs.writeSync(fd, text); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, to);
}

// A copy of the file from each of the last 7 days it changed, in CONFIG_DIR/backups
// (same secrets as the file itself: keep them as private).
const KEEP_BACKUPS = 7;
const backupDir = () => path.join(settings.configDir, 'backups');
// Oldest first, by the day in the name (tescast-<day> and tesflix-<day> have the day in the same place), then by when written.
const backups = () => { try { const t = (f) => { try { return fs.statSync(path.join(backupDir(), f)).mtimeMs; } catch { return 0; } }; return fs.readdirSync(backupDir()).filter(f => /^tes(cast|flix)-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort((a, b) => a.slice(8).localeCompare(b.slice(8)) || t(a) - t(b)); } catch { return []; } };
let backedUp = '';
function backupToday() {
  const day = new Date().toISOString().slice(0, 10);
  if (backedUp === day) return;
  try {
    const to = path.join(backupDir(), `tesflix-${day}.json`);
    if (fs.existsSync(to)) { backedUp = day; return; }
    if (!fs.existsSync(file())) return; // a new server: nothing to copy yet
    backedUp = day;
    const text = fs.readFileSync(file(), 'utf8');
    JSON.parse(text); // only a file that reads back is worth keeping
    fs.mkdirSync(backupDir(), { recursive: true });
    writeWhole(to, text);
    for (const f of backups().slice(0, -KEEP_BACKUPS)) fs.unlinkSync(path.join(backupDir(), f));
  } catch (err) { console.warn(`Config backup skipped: ${err.message}`); }
}

// A settings file as read: null when there is none, {bad} when it doesn't read back as settings, else {state, text}.
function readSettings(f) {
  let text;
  try { text = fs.readFileSync(f, 'utf8'); } catch (err) { if (err.code === 'ENOENT') return null; throw new Error(`Can't read ${f}: ${err.message}`); }
  try { const v = JSON.parse(text); if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object'); return { state: v, text }; }
  catch (err) { return { bad: err.message || 'empty' }; }
}

export function load() {
  fs.mkdirSync(settings.configDir, { recursive: true });
  let cur = readSettings(file());
  let old = null;
  try { old = readSettings(oldFile()); } catch {} // (unreadable: as if it weren't there)
  const mtime = (f) => { try { return fs.statSync(f).mtimeMs; } catch { return -1; } };
  // tescast.json first, before any backup: when tesflix.json is missing, empty or damaged (a copy cut short), or
  // when an older version has written tescast.json since (only an older version writes it alone: its settings win).
  if (old && old.state && (!cur || !cur.state || mtime(oldFile()) > mtime(file()))) {
    if (cur && !cur.state) { try { fs.renameSync(file(), `${file()}.damaged-${Date.now()}`); } catch {} }
    writeWhole(file(), old.text);
    console.log(`Config: ${OLD_FILE} copied to ${path.basename(file())}${cur && !cur.state ? ` (${path.basename(file())} was damaged: ${cur.bad}; kept beside it)` : ''}`);
    cur = old;
  }
  if (!cur && !(old && old.bad)) state = {}; // a new server
  else if (cur && cur.state) state = cur.state;
  else {
    // Damaged (a full disk, a cut-off write), and no tescast.json to take: never start empty over it. Keep it aside
    // and go back to the newest backup that reads; with none, start fresh but say so loudly.
    const why = cur ? cur.bad : `${OLD_FILE} ${old.bad}`;
    const damaged = cur ? file() : oldFile(), aside = `${damaged}.damaged-${Date.now()}`;
    try { fs.renameSync(damaged, aside); } catch {}
    state = null;
    for (const f of backups().reverse()) {
      try { state = JSON.parse(fs.readFileSync(path.join(backupDir(), f), 'utf8')); console.error(`CONFIG: ${file()} was damaged (${why}). Restored ${f}; the damaged file is kept as ${aside}.`); break; } catch {}
    }
    if (!state) { state = {}; console.error(`CONFIG: ${file()} was damaged (${why}) and there is no backup. Starting fresh; the damaged file is kept as ${aside}.`); }
    save();
  }
  let changed = false;
  if (!state.clientId) { state.clientId = crypto.randomUUID(); changed = true; }
  if (!state.secret) { state.secret = crypto.randomBytes(32).toString('hex'); changed = true; }
  if (state.accessCode) { delete state.accessCode; changed = true; } // replaced by phone sign-in
  if (changed) save();
  return state;
}

export function save() {
  backupToday();
  const text = JSON.stringify(state, null, 2);
  try { writeWhole(oldFile(), text); } catch (err) { console.warn(`Config: ${OLD_FILE} not written (${err.message})`); } // (first: tesflix.json is the newer of the two)
  writeWhole(file(), text);
}

export const get = () => state;

/** Take a person's entries out of every per-person table of one service (config.<section>.accounts and the like). Returns how many. */
// Sign-ins once kept per Plex Home profile ('owner:<profile>', 'f:<uid>:<profile>') belong to the account now
// ('owner', 'f:<uid>'): each is moved to its account if the account has none, and dropped otherwise. Run at start.
export function foldProfiles(sections) {
  let n = 0;
  const patch = {};
  for (const section of sections) {
    const st = { ...(state[section] || {}) };
    let changed = false;
    for (const [field, v] of Object.entries(st)) {
      if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
      const o = { ...v };
      for (const k of Object.keys(o)) {
        const m = /^(owner|f:[^:|]+):[^|]+((?:|.*)?)$/.exec(k);
        if (!m) continue;
        const to = m[1] + m[2];
        if (!(to in o)) o[to] = o[k];
        delete o[k]; n++; changed = true;
      }
      st[field] = o;
    }
    if (changed) patch[section] = st;
  }
  if (n) update(patch);
  return n;
}
export function dropKeys(section, match) {
  const st = { ...(state[section] || {}) };
  let n = 0;
  for (const [field, v] of Object.entries(st)) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
    const o = { ...v };
    for (const k of Object.keys(o)) if (match(k)) { delete o[k]; n++; }
    st[field] = o;
  }
  if (n) update({ [section]: st });
  return n;
}

export function update(patch) {
  Object.assign(state, patch);
  save();
}
