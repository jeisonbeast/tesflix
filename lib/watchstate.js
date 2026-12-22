// What each person has watched of the Plex library when they reach it through the shared Plex account (lib/plex.js,
// "Plex for guests"): where they left a film or an episode, and what they have finished. Plex keeps this per Plex
// account, and here several people watch through one, so TesFlix keeps it itself, a person at a time, and tells Plex
// nothing: nobody sees anyone else's history, and the shared account's own stays as it was.
//
// <config>/watch/<person>.json = {items: {<ratingKey>: {t, d, w, at, type, show, season}}}
//   t      seconds in, where it was left (0 once finished)      d      its length in seconds
//   w      finished                                              at     when it was last watched (ms)
//   show, season   an episode's show and season (their ratingKeys), for a show's count of what is left
// A person is who.ctx().key: the account, or one Plex Home profile of it, each with its own.
// Kept in memory once read; written a few seconds after a change, whole, by a rename (never a half-written file).
import fs from 'node:fs';
import path from 'node:path';
import { settings } from './config.js';

const MAX_ITEMS = 4000; // (the oldest go first)
const dir = () => path.join(settings.configDir, 'watch');
const nameOf = (key) => `${String(key).replace(/[^A-Za-z0-9_.-]/g, '_')}.json`;
const stores = new Map(); // person -> {items, timer}

function store(key) {
  let s = stores.get(key);
  if (s) return s;
  s = { items: {}, timer: null };
  try { const j = JSON.parse(fs.readFileSync(path.join(dir(), nameOf(key)), 'utf8')); if (j && j.items && typeof j.items === 'object') s.items = j.items; } catch {}
  stores.set(key, s);
  return s;
}
function write(key) {
  const s = stores.get(key);
  if (!s) return;
  clearTimeout(s.timer); s.timer = null;
  try {
    fs.mkdirSync(dir(), { recursive: true });
    const file = path.join(dir(), nameOf(key)), tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ items: s.items }));
    fs.renameSync(tmp, file);
  } catch (err) { console.warn(`Watch history: couldn’t be saved (${err.message})`); }
}
const later = (key) => { const s = store(key); if (!s.timer) { s.timer = setTimeout(() => write(key), 5000); if (s.timer.unref) s.timer.unref(); } };
/** Let go of everything read, writing nothing (a backup was just put in its place: lib/backup.js). */
export function reset() { for (const s of stores.values()) clearTimeout(s.timer); stores.clear(); }
/** Write what is waiting (the server stopping). */
export function flush() { for (const [key, s] of stores) if (s.timer) write(key); }
process.once('exit', flush);

export const get = (key, id) => store(key).items[String(id)] || null;
export function set(key, id, fields) {
  const s = store(key), was = s.items[String(id)] || {};
  s.items[String(id)] = { ...was, ...fields, at: fields.at || Date.now() };
  const ids = Object.keys(s.items);
  if (ids.length > MAX_ITEMS) for (const k of ids.sort((a, b) => (s.items[a].at || 0) - (s.items[b].at || 0)).slice(0, ids.length - MAX_ITEMS)) delete s.items[k];
  later(key);
}
export function remove(key, id) { const s = store(key); if (s.items[String(id)]) { delete s.items[String(id)]; later(key); } }
/** How many episodes of a show (or a season) this person has finished. */
export function finished(key, id, type) {
  const f = type === 'season' ? 'season' : 'show';
  let n = 0;
  for (const x of Object.values(store(key).items)) if (x.w && String(x[f]) === String(id)) n++;
  return n;
}
/** What was left part-way, latest first: [[id, entry]]. */
export const left = (key) => Object.entries(store(key).items).filter(([, x]) => !x.w && x.t > 0).sort((a, b) => (b[1].at || 0) - (a[1].at || 0));
/** The episode finished last in each show, latest first: [{id, show, at}]. A show with something of it part-way watched since is left out. */
export function lastFinished(key) {
  const items = store(key).items, byShow = new Map(), going = new Map();
  for (const [id, x] of Object.entries(items)) {
    if (!x.show) continue;
    if (x.w) { const had = byShow.get(String(x.show)); if (!had || (x.at || 0) > had.at) byShow.set(String(x.show), { id, show: String(x.show), at: x.at || 0 }); }
    else if (x.t > 0) going.set(String(x.show), Math.max(going.get(String(x.show)) || 0, x.at || 0));
  }
  return [...byShow.values()].filter(e => !(going.get(e.show) > e.at)).sort((a, b) => b.at - a.at);
}
/** Everything kept for an account and its profiles is deleted (a person switched off). */
export function forgetPerson(uid) {
  const base = `f:${uid}`;
  for (const key of [...stores.keys()]) if (key === base || key.startsWith(`${base}:`)) { clearTimeout(stores.get(key).timer); stores.delete(key); }
  try { for (const f of fs.readdirSync(dir())) if (f === nameOf(base) || f.startsWith(nameOf(`${base}:`).replace(/\.json$/, ''))) fs.unlinkSync(path.join(dir(), f)); } catch {}
}
