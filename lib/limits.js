// What each person may use, as the owner sets it on the admin page (Access → Limits): how many videos at once, how
// good a picture, and how much data a month. One line for everyone, and a line of their own for anyone it should
// differ for. The container's MAX_STREAMS, FRIEND_STREAMS and MAX_HEIGHT are what holds until something is set here;
// nothing here needs a restart.
//
// config.limits = {total, everyone: {streams, height, gb}, people: {<uid>: {streams, height, gb}}}
//   total     videos playing at once on the whole server (not set: MAX_STREAMS; 0: no limit)
//   streams   videos one person may have at once (not set: the line above it; 0: no limit)
//   height    the tallest picture they are sent: 2160, 1440, 1080, 720, 480 or 360 (not set: the line above it)
//   gb        data a month, in GB (not set: the line above it; 0: no limit)
// The owner's own household has no limit but the server's total.
//
// The picture's size holds for what the server sends through its own player (Plex, Jellyfin, Live TV, YouTube); a
// file the vehicle can play as it is, at or under that size, still goes as it is. A service played from its own web
// page (Netflix and the like) is recorded at the server's size.
// The month's data is everything this server sends the person (lib/friends.js usage). Over it, nothing new starts
// playing until the month turns; what is on the page already stays.
import * as config from './config.js';
import { settings } from './config.js';

export const HEIGHTS = [2160, 1440, 1080, 720, 480, 360];
const bad = (message) => Object.assign(new Error(message), { status: 400 });
const all = () => (config.get() || {}).limits || {};

// One line as it is kept: only what was set, each checked. `null` (or '') takes a field away.
function clean(patch = {}, was = {}) {
  const out = { ...was };
  const num = (k, max, what) => {
    if (patch[k] === undefined) return;
    if (patch[k] === null || patch[k] === '') { delete out[k]; return; }
    const n = Number(patch[k]);
    if (!Number.isFinite(n) || n < 0 || n > max) throw bad(what);
    out[k] = Math.round(n * 1000) / 1000;
  };
  num('streams', 100, 'Videos at once is a number from 0 (no limit) to 100.');
  num('gb', 100000, 'Data a month is a number of GB, 0 for no limit.');
  if (out.streams !== undefined) out.streams = Math.round(out.streams);
  if (patch.height !== undefined) {
    if (patch.height === null || patch.height === '') delete out.height;
    else if (HEIGHTS.includes(Number(patch.height))) out.height = Number(patch.height);
    else throw bad('The picture’s size is 2160, 1440, 1080, 720, 480 or 360.');
  }
  return out;
}

/** What is set, as the admin page shows it: {total, everyone, people}, with what the container says beside it. */
export function shown() {
  const l = all();
  return { total: l.total ?? null, everyone: { ...(l.everyone || {}) }, people: { ...(l.people || {}) },
    server: { total: Number.isFinite(settings.maxStreams) ? settings.maxStreams : 0, streams: Number.isFinite(settings.friendStreams) ? settings.friendStreams : 0, height: settings.maxHeight } };
}
export function setEveryone(patch = {}) {
  const l = all(), next = { ...l, everyone: clean(patch, l.everyone || {}) };
  if (patch.total !== undefined) {
    if (patch.total === null || patch.total === '') delete next.total;
    else { const n = Number(patch.total); if (!Number.isInteger(n) || n < 0 || n > 10000) throw bad('Videos at once on the server is a whole number, 0 for no limit.'); next.total = n; }
  }
  config.update({ limits: next });
}
export function setPerson(uid, patch = {}) {
  const l = all(), people = { ...(l.people || {}) }, line = clean(patch, people[String(uid)] || {});
  if (Object.keys(line).length) people[String(uid)] = line; else delete people[String(uid)];
  config.update({ limits: { ...l, people } });
}

/** Videos at once on the whole server (Infinity: no limit). */
export const total = () => { const t = all().total; return t === undefined || t === null ? settings.maxStreams : t > 0 ? t : Infinity; };
/** What holds for one person now: {streams, height, bytes} (Infinity where there is no limit; a height of 0 is none). */
export function of(uid) {
  const l = all(), mine = (l.people || {})[String(uid)] || {}, every = l.everyone || {};
  const pick = (k) => (mine[k] !== undefined ? mine[k] : every[k]);
  const streams = pick('streams'), gb = pick('gb'), height = pick('height');
  return {
    streams: streams === undefined ? settings.friendStreams : streams > 0 ? streams : Infinity,
    height: Math.min(...[settings.maxHeight, height].filter(Boolean), Infinity) === Infinity ? 0 : Math.min(...[settings.maxHeight, height].filter(Boolean)), // (0: no limit, as MAX_HEIGHT not set is)
    bytes: gb > 0 ? gb * 1e9 : Infinity,
  };
}
