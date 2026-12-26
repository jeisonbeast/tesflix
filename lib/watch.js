// Watch along: a tablet or phone in the vehicle shows what the vehicle's screen is playing, in step; its sound, for
// headphones, once the person touches its slider (stage 3: a film's from its picture's stream, a song's from soundOf).
//
// Joining: the vehicle's phone sheet has a second side, Watch along, with its own QR and short code (POST
// /api/car/watch-code). A code is good once, for two minutes, for the vehicle screen that made it and that screen's
// person; a new one each time the side is shown. Opened at /watch, the code gives the device its own cookie (tc_watch):
// a random 256-bit token, kept here only as its SHA-256. It is not a sign-in: the device may reach the few routes in
// ALLOWED and nothing else (server.js reads the cookie at one place, for those routes alone). It sees what that one
// vehicle screen is playing (title, picture, state) and takes the picture from the same splitter as a following rear
// screen (lib/mirror.js): the front's own stream, never a second conversion.
//
// Kept on the server per person (config.watchAlong), so the vehicle can list and remove them, and a restart keeps them;
// one unused for 30 days ends. At most four a person. Removing one ends its streams at once.
// On unless WATCHALONG=0 (docs/settings.md): then its routes answer 404 and the vehicle shows no switch.
import crypto from 'node:crypto';
import * as config from './config.js';
import * as pairing from './pairing.js';
import * as remote from './remote.js';
import { ipOf } from './clientip.js';
import { stage } from './stage.js';

export const on = () => stage('WATCHALONG') !== 'off';
export const COOKIE = 'tc_watch';
export const CODE_TTL = 2 * 60e3;
export const IDLE_MS = 30 * 24 * 3600e3;
export const MAX = 4; // a person's devices at once

// What a watch-along device may do on the main screen it watches (its level, set with the code and on the main screen):
// 'watch' (its own brightness and subtitles), 'control' (also play, pause, skip, seek and stop it: remote.fromWatcher) or
// 'choose' (also browse the main screen's library and pick what plays, as the phone remote does: `chooser` below and
// lib/remote.js CHOOSER). A new code joins at Watch.
export const LEVELS = ['watch', 'control', 'choose'];
const levelIn = (v) => (LEVELS.includes(v) ? v : 'watch');

// What a watch-along device may ask for. Everything else is refused (server.js, the /api gate); at Choose, the phone
// remote's browsing too (lib/remote.js CHOOSER, checked against its level on every request: `chooser`).
// (view: a multi-view's state while its screen plays one, its tiles' titles and times only: server.js, lib/multiview.js guestStateOf.)
const ALLOWED = [
  /^GET \/api\/watch\/(session|events|clock|mirror|art|view)$/,
  /^GET \/api\/watch\/subs\/[A-Za-z0-9_.:-]{1,40}$/,
  /^POST \/api\/watch\/(leave|cmd)$/,
];
export const allowed = (method, p) => ALLOWED.some(r => r.test(`${String(method).toUpperCase()} ${p}`));

const codes = new Map();   // code -> {car, who, created}
const streams = new Map(); // device id -> Set(res): its event stream and its picture, cut when it is removed
const seen = new Map();    // device id -> ms (written down at most hourly)

const hash = (t) => crypto.createHash('sha256').update(String(t)).digest('base64url');
const all = () => ((config.get() || {}).watchAlong) || [];
const usedAt = (d) => Math.max(seen.get(d.id) || 0, d.seen || 0, d.created || 0);
const live = (d, now = Date.now()) => now - usedAt(d) <= IDLE_MS;
const keep = (list) => config.update({ watchAlong: list.map(d => ({ ...d, seen: usedAt(d) })) });
const fail = (status, error, code) => Object.assign(new Error(error), { status, code });

// ---- The vehicle's code ---------------------------------------------------------------------
/** A code for the vehicle screen `car` of person `w`. `level`: what a device joining with it may do there ("Allow" on the
 * sheet; Watch unless said). One code a screen: the sheet shown again gets the one already shown, unused and at the same
 * level, while it has REUSE_LEFT or more to run (a code someone has just been shown stays good: a new one each showing ended
 * it within a second when the sheet was opened again, 2026-12-10); another level, or one nearly run out, is a new code and
 * the one before is gone. */
export const REUSE_LEFT = 20e3;
export function createCode(car, w, level) {
  const now = Date.now(), lv = levelIn(level), uid = String(w.uid);
  for (const [k, v] of codes) {
    if (now - v.created > CODE_TTL) { codes.delete(k); continue; }
    if (v.car !== car) continue;
    if (v.level === lv && v.who.uid === uid && CODE_TTL - (now - v.created) >= REUSE_LEFT) return { code: k, pretty: pairing.pretty(k), expiresIn: Math.floor((CODE_TTL - (now - v.created)) / 1000), level: lv };
    codes.delete(k);
  }
  let code;
  do code = pairing.newCode(); while (codes.has(code));
  codes.set(code, { car, who: { role: w.role, uid: String(w.uid), profile: w.profile || null }, created: now, level: levelIn(level) });
  return { code, pretty: pairing.pretty(code), expiresIn: CODE_TTL / 1000, level: levelIn(level) };
}
/** The code's entry, checked as every code is: wrong ones count against the network and against everyone (lib/pairing.js). */
export function codeOf(req, raw) {
  const ip = ipOf(req);
  if (pairing.tooManyMisses(ip)) throw fail(429, 'Too many wrong codes. Wait a few minutes.');
  const c = codes.get(pairing.clean(raw));
  // (Still the same person's screen: a vehicle signed out since gives nothing.)
  const cw = c && remote.carWhoOf(c.car);
  if (!c || Date.now() - c.created > CODE_TTL || !cw || String(cw.uid) !== c.who.uid) { pairing.miss(ip); throw fail(404, 'That code didn’t work. Scan the code on the vehicle again.', 'BAD_CODE'); }
  return c;
}

// A name for the device from what its browser says (the phone remote's, lib/remote.js).
export const nameFor = (ua, touch) => remote.deviceName(ua, touch);

// ---- Its name: one no other follower of the person's has --------------------------------------------------------------
// From its browser ("iPad"), numbered past the person's other devices and the screens following the main screen it joined
// from ("iPad 2", the lowest number free), and kept on its entry: the same across a reconnect, a restart and joining again.
// A device that is also a signed-in screen (`screens`) has that screen's name. One renamed on the main screen (`named`)
// keeps that name and is never numbered.
const linkedScreen = (uid, screens) => remote.screenNamesOf(uid).find(s => (screens || []).includes(s.id)) || null;
function freeName(uid, car, base, { skip = null, screens = [] } = {}) {
  const taken = new Set([...remote.followerNamesOf(car).filter(s => !screens.includes(s.id)).map(s => s.name), ...all().filter(d => live(d) && d.who.uid === uid && d.id !== skip).map(d => d.name)]);
  let name = base;
  for (let n = 2; taken.has(name); n++) name = `${base} ${n}`;
  return name;
}
const cleanScreens = (screens) => (Array.isArray(screens) ? screens : []).filter(x => typeof x === 'string' && x.length <= 64).slice(0, 4);
/** The name a device joining with code entry `c` is given (and is shown on its join card before it joins). */
export function nameAt(req, c, { touch = false, screens = [] } = {}) {
  const mine = deviceOf(req);
  if (mine && mine.who.uid === c.who.uid) return mine.name; // (joining again: its own name)
  const link = linkedScreen(c.who.uid, cleanScreens(screens));
  return link ? link.name : freeName(c.who.uid, c.car, nameFor(req.get('user-agent'), touch), { screens: cleanScreens(screens) });
}
// Names made before this rule could match (two devices "iPad", or a device and a screen): the newer of two is numbered,
// once, and keeps that number. Run as a person's devices or screens change, and as their lists are read.
function distinct(uid) {
  uid = String(uid || '');
  if (!uid) return;
  const own = remote.screenNamesOf(uid), mine = all().filter(d => live(d) && d.who.uid === uid).sort((a, b) => (a.created || 0) - (b.created || 0));
  const named = mine.filter(d => d.named), before = new Set(), changed = [];
  for (const d of mine) {
    const link = own.find(s => (d.screens || []).includes(s.id));
    let want = d.name;
    if (!d.named && link) want = link.name;
    else if (!d.named) {
      const clash = new Set([...remote.followerNamesOf(d.car).map(s => s.name), ...named.map(x => x.name), ...before]);
      if (clash.has(want)) {
        const base = d.base || String(d.name).replace(/\s+\d+$/, '') || 'Device', taken = new Set([...clash, ...mine.filter(x => x !== d).map(x => x.name)]);
        want = base;
        for (let n = 2; taken.has(want); n++) want = `${base} ${n}`;
      }
    }
    before.add(want);
    if (want !== d.name) { d.name = want; changed.push(d); }
  }
  if (!changed.length) return;
  keep(all());
  for (const d of changed) { for (const r of streams.get(d.id) || []) if (r.isEvents) sendLevel(r, d); tellCar(d.car); }
}

/** Join with a code: the device's cookie is set, the code is used up. Returns the device. `screens`: the ids of the signed-in
 * screens of the same person in this same browser (server.js reads them from its sign-in): the main screen's lists show a
 * device that is both as one. */
export function join(req, res, raw, { touch = false, screens = [] } = {}) {
  const c = codeOf(req, raw);
  const mine = deviceOf(req); // (the same browser joining again: it takes its own place, and keeps its name)
  const others = all().filter(d => live(d) && d.who.uid === c.who.uid && !(mine && d.id === mine.id));
  if (others.length >= MAX) throw fail(409, 'Four are watching along already. Remove one on the vehicle first.', 'WATCH_FULL');
  const name = nameAt(req, c, { touch, screens }), same = mine && mine.who.uid === c.who.uid;
  codes.delete(pairing.clean(raw));
  if (mine) remove(mine.id, { quiet: true });
  const token = crypto.randomBytes(32).toString('base64url');
  const d = { id: crypto.randomBytes(9).toString('base64url'), hash: hash(token), who: c.who, car: c.car, name, base: same && mine.base ? mine.base : nameFor(req.get('user-agent'), touch), ...(same && mine.named ? { named: true } : {}),
    created: same && mine.created ? mine.created : Date.now(), seen: Date.now(), level: levelIn(c.level), ...(levelIn(c.level) !== 'watch' ? { raised: Date.now() } : {}), screens: cleanScreens(screens) };
  keep([...all().filter(x => live(x) && (!mine || x.id !== mine.id)), d]);
  setCookie(req, res, token);
  tellCar(c.car);
  return d;
}
/** Renaming on the main screen: a name another follower has (in any case: another of the person's devices, or a screen
 * following that main screen, `car`) is refused, so its lists never hold two of one name. `screen`, `device`: the one being
 * renamed (and the other half of the same browser). */
export function checkName(uid, name, { screen = '', device = '', car = '' } = {}) {
  uid = String(uid);
  const d = device && all().find(x => x.id === device), same = (x) => String(x).toLowerCase() === String(name).toLowerCase();
  const mineScreens = new Set([screen, ...((d && d.screens) || [])].filter(Boolean));
  const other = remote.followerNamesOf(car || (d && d.car)).find(s => !mineScreens.has(s.id) && same(s.name))
    || all().find(x => live(x) && x.who.uid === uid && x.id !== device && !(screen && (x.screens || []).includes(screen)) && same(x.name));
  if (other) throw fail(409, `${other.name} is taken. Choose another name.`, 'NAME_TAKEN');
}
/** The main screen (or Settings) renames one of its person's devices. Told to the device and the lists at once. */
export function setName(uid, id, name) {
  const clean = remote.cleanName(name);
  const d = all().find(x => x.id === id && live(x) && x.who.uid === String(uid));
  if (!d) throw fail(404, 'That device was already removed.');
  checkName(uid, clean, { device: d.id });
  d.name = clean; d.named = true;
  keep(all());
  distinct(uid); // (an unrenamed device with this name now is numbered)
  for (const r of streams.get(d.id) || []) if (r.isEvents) sendLevel(r, d);
  tellCar(d.car);
  return clean;
}
/** "Which one is that?": the main screen points at one of its person's devices, which shows its name for a moment
 * (public/watch.js). Only while its page is open. */
export function point(uid, id) {
  const d = all().find(x => x.id === id && live(x) && x.who.uid === String(uid));
  if (!d) throw fail(404, 'That device was already removed.');
  if (!connected(d.id)) throw fail(409, `${d.name} isn’t on.`, 'NOT_ON');
  for (const r of streams.get(d.id) || []) if (r.isEvents) r.write(`event: point\ndata: ${JSON.stringify({ name: d.name })}\n\n`);
}
const setCookie = (req, res, token) => res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'strict', secure: req.secure, maxAge: IDLE_MS, path: '/' });
/** Used: the cookie's 30 days start again (the token is the same). */
export function refresh(req, res) { const t = tokenOf(req); if (t) setCookie(req, res, t); }

function tokenOf(req) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === COOKIE) { const v = part.slice(i + 1).trim(); return /^[A-Za-z0-9_-]{43}$/.test(v) ? v : null; }
  }
  return null;
}
/** Whether this request carries a watch-along cookie at all (whether it is good is deviceOf's). */
export const hasCookie = (req) => !!tokenOf(req);
/** The watch-along device this request's cookie belongs to, or null. */
export function deviceOf(req) {
  if (!on()) return null;
  const t = tokenOf(req);
  if (!t) return null;
  const h = hash(t), d = all().find(x => x.hash === h);
  if (!d || !live(d)) return null;
  const now = Date.now();
  seen.set(d.id, now);
  if (now - (d.seen || 0) > 3600e3) { d.seen = now; config.save(); }
  return d;
}

/** Remove a device: its cookie is good for nothing from now, and what it has open is cut. */
export function remove(id, { quiet = false } = {}) {
  const d = all().find(x => x.id === id);
  if (!d) return false;
  keep(all().filter(x => x.id !== id && live(x)));
  dropped.delete(id);
  for (const r of streams.get(id) || []) { try { if (r.isEvents) r.end('event: kicked\ndata: {}\n\n'); else r.destroy(); } catch {} } // (its picture is cut where it is; its events end saying why)
  streams.delete(id);
  remote.endChooser(`w:${id}`); // (and its browsing, if it was choosing)
  if (!quiet) tellCar(d.car);
  return true;
}
/** A person's devices (Settings → Devices, the vehicle's sheet). `car`: only those joined from that screen. */
export function listFor(uid, car) {
  distinct(uid);
  return all().filter(d => live(d) && d.who.uid === String(uid) && (!car || d.car === car)).map(d => {
    const online = connected(d.id);
    const t = online && remote.watchTarget(d.car, d.who.uid);
    return { id: d.id, name: d.name, car: d.car, carName: remote.nameOf(d.car), online, watching: !!t && t.state.view === 'player', seen: usedAt(d), level: levelIn(d.level), screens: d.screens || [] };
  });
}

// ---- Its level -----------------------------------------------------------------------------------------------------
// Kept on the device's entry (config.watchAlong), so it holds across a reconnect and a restart. It is for the screen it
// joined from: a device of a screen that is itself following another (its picture is that one's) acts there at Watch,
// whatever its entry says, as a code from a following screen must not hand out more than that screen has.
// Rights above Watch end as a phone remote's do (lib/remote.js rightsLapsed: a day after they were given, `raised`; once the
// screen it joined from has been off two hours since; or, where its person keeps phones only while used, half an hour after
// it last did anything, `acted`). Then it is at Watch, as if set there: stored, told (its chip goes grey), its browsing to
// choose cut, the main screen's lists say Watch. It stays joined, watching; the person may raise it again.
const entryOf = (d) => all().find(x => x.id === d.id) || d; // (keep() writes copies: the stored one, not one read before)
function lapse(d) {
  const e = entryOf(d);
  if (levelIn(e.level) === 'watch') { d.level = e.level; return false; }
  if (!e.raised) { e.raised = d.raised = Date.now(); keep(all()); return false; } // (one raised before this was kept starts counting now)
  if (!remote.rightsLapsed(e.car, e.raised, e.acted)) return false;
  e.level = d.level = 'watch'; delete e.raised; delete d.raised; keep(all());
  remote.endChooser(`w:${e.id}`);
  for (const r of streams.get(e.id) || []) if (r.isEvents) sendLevel(r, e);
  told.delete(e.car); tellCar(e.car);
  return true;
}
/** This device did something (a command, a pick, something queued): it isn't idle (lapse). */
export function touch(d) { if (d) entryOf(d).acted = d.acted = Date.now(); }
// Looked at every minute, so a device's rights end when they do, not when it next tries something.
setInterval(() => { for (const d of all()) if (live(d)) lapse(d); }, 60e3).unref();

/** What device `d` may do now, the main screen it watches and that screen's name: {level, name}. */
export function levelNow(d) {
  lapse(d);
  const t = targetOf(d);
  let level = t && t.lead !== d.car ? 'watch' : levelIn(d.level);
  if (level === 'choose' && remote.roleOf(d.car) !== 'main') level = 'control'; // (Choose picks for a main screen: a following screen's device, even one playing on its own, picks nothing)
  return { level, name: remote.nameOf(t ? t.lead : d.car) };
}
/** A device browsing to choose (public/guest.js; server.js, the /api gate, on every request): the main screen
 * it picks for, while it is at Choose there. Refused (403) at Watch or Control, as its commands are. */
export function chooser(d) {
  const t = targetOf(d);
  if (!t) throw fail(409, 'The main screen isn’t on.', 'NO_FRONT');
  if (levelNow(d).level !== 'choose') throw fail(403, `${remote.nameOf(t.lead)} has the controls.`, 'REAR_LOCKED');
  // (`check`: asked again as its main screen's phones are told anything, lib/remote.js recheckChoosers: still joined, still at Choose, for that screen.)
  return { kind: 'watch', id: d.id, key: `w:${d.id}`, name: d.name, lead: t.lead, check: () => { const x = all().find(y => y.id === d.id && live(y)); if (!x) throw fail(403, 'That device was removed.', 'REAR_LOCKED'); return chooser(x).lead; } };
}
/** The main screen (or Settings) sets what one of its person's devices may do. Told to the device at once. */
export function setLevel(uid, id, level) {
  if (!LEVELS.includes(level)) throw fail(400, 'Unknown level');
  const d = all().find(x => x.id === id && live(x) && x.who.uid === String(uid));
  if (!d) throw fail(404, 'That device was already removed.');
  d.level = level; if (level === 'watch') delete d.raised; else d.raised = Date.now(); // (given above Watch, again too: its day starts now, lapse)
  keep(all());
  if (level !== 'choose') remote.endChooser(`w:${d.id}`); // (browsing to choose ends with Choose)
  for (const r of streams.get(d.id) || []) if (r.isEvents) sendLevel(r, d);
  told.delete(d.car); tellCar(d.car);
  return level;
}
/** A command from device `d` to the main screen it watches: at Control, the same commands as a following screen's at
 * Control, for a film or music (a game stays the main screen's: its controller isn't passed on for a device yet). Stop
 * names what the device shows (`key`), and only that is stopped. */
export function command(d, body) {
  const b = body && typeof body === 'object' ? body : {};
  if (typeof b.type !== 'string') throw fail(400, 'Unknown command');
  const t = targetOf(d);
  if (!t) throw fail(409, 'The main screen isn’t on.', 'NO_FRONT');
  const { level } = levelNow(d), s = t.state || {}; // (rights that lapsed are gone before this command counts as doing something)
  if (b.type === 'dry') { remote.toScreens(t.lead, 'dry', {}); return t.lead; } // (its picture ran dry: nothing its person did, at any level)
  touch(d);
  if (b.type === 'stop' && level !== 'watch') {
    if (s.view !== 'player' && s.view !== 'music') throw fail(409, `${remote.nameOf(t.lead)} isn’t playing anything.`, 'NOT_PLAYING');
    if (b.key !== keyOf(s)) throw fail(409, `${remote.nameOf(t.lead)} is playing ${s.title ? String(s.title).slice(0, 80) : 'something else'} now.`, 'OTHER_TITLE');
  }
  const cmd = {};
  for (const k of ['type', 't', 'd', 'slot']) if (b[k] !== undefined) cmd[k] = b[k]; // (slot: a multi-view's tile to hear, at Control)
  remote.fromWatcher(t.lead, level, cmd);
  return t.lead;
}
function sendLevel(res, d) {
  const json = JSON.stringify({ ...levelNow(d), me: d.name }); // (and the name the main screen knows it by: its cards show it)
  if (json === res.lastLevel) return;
  res.lastLevel = json;
  res.write(`event: level\ndata: ${json}\n\n`);
}
export const removeAllOf = (uid, car) => { let n = 0; for (const d of listFor(uid, car)) if (remove(d.id)) n++; return n; };
const connected = (id) => [...(streams.get(id) || [])].some(r => r.isEvents);

/** Keep this response (its events or its picture) to be cut when the device is removed. */
export function track(d, res, { events = false } = {}) {
  if (!streams.has(d.id)) streams.set(d.id, new Set());
  res.isEvents = events;
  streams.get(d.id).add(res);
  res.on('close', () => {
    const s = streams.get(d.id); if (s) { s.delete(res); if (!s.size) streams.delete(d.id); }
    if (!events) return;
    if (!connected(d.id) && all().some(x => x.id === d.id)) { dropped.set(d.id, Date.now()); const t = setTimeout(() => tellCar(d.car), DROP_MS + 50); t.unref?.(); } // (its initial greys a while: it may be back)
    tellCar(d.car);
  });
  if (events) { dropped.delete(d.id); tellCar(d.car); }
}

// ---- What the device is shown ------------------------------------------------------------------
// The vehicle screen it joined from (or the front that screen follows): what it plays, never anything more of the
// person's. `key` stands for the title (it changes when the title does) without saying which item of the library it is.
// (A multi-view's: the view's alone, whichever tile is heard.)
const keyOf = (s) => crypto.createHash('sha256').update(s.sk === 'multi' ? `multi/${s.id}/` : `${s.sk}/${s.id}/${s.title || ''}`).digest('base64url').slice(0, 10);
// Whether it has a picture the device may be sent: one of TesFlix's own picture routes, as server.js watchArt reads it (any
// other address said "art" and was then a 404).
const ART = /^\/api\/src\/([\w-]{1,40})\/img\?(.{1,2000})$/;
export const hasArt = (u) => ART.test(String(u || ''));
export function viewOf(d) {
  const t = remote.watchTarget(d.car, d.who.uid);
  if (!t) return { view: 'off' };
  const s = t.state || {}, txt = (v, n = 200) => (typeof v === 'string' ? v.slice(0, n) : '');
  // A multi-view (`multi`): what the screen reports is the tile heard's; its tiles come from the view's own state
  // (/api/watch/view, titles and times only). Its key is the view's alone, so another tile heard isn't another title. No
  // picture (a tile's would say which service), no subtitles.
  if (s.view === 'player' && s.sk === 'multi') {
    const sync = s.sync && Number.isFinite(s.sync.t) ? { t: s.sync.t, playing: !!s.sync.playing, rate: Number(s.sync.rate) || 1, at: Number(s.sync.at) || 0 } : null;
    return { view: 'player', multi: true, key: keyOf(s), title: txt(s.title), sub: '', live: !!s.live, state: txt(s.state, 20), duration: Number(s.duration) || 0, sync, subId: null, subs: [], art: false };
  }
  if (s.view === 'player') {
    // (`shift`: how far the film's time is from its stream's, once a film recorded on the server has been moved: the time and subtitles shown go by it.)
    const sync = s.sync && Number.isFinite(s.sync.t) ? { t: s.sync.t, playing: !!s.sync.playing, rate: Number(s.sync.rate) || 1, at: Number(s.sync.at) || 0, ...(Number.isFinite(Number(s.sync.shift)) && Number(s.sync.shift) ? { shift: Number(s.sync.shift) } : {}) } : null;
    const subs = (s.tracks && Array.isArray(s.tracks.subs) ? s.tracks.subs : []).slice(0, 40).map(x => ({ id: String(x.id), label: txt(x.label, 80) }));
    return { view: 'player', key: keyOf(s), title: txt(s.title), sub: txt(s.sub), live: !!s.live, state: txt(s.state, 20), duration: Number(s.duration) || 0, sync, subId: s.subId == null ? null : String(s.subId), subs, ...(s.inPicture ? { inPicture: true } : {}), art: hasArt(s.thumb) }; // (inPicture: its subtitles are the main screen's, in the picture: none of the device's own)
  }
  // Music: the vehicle's Now Playing (public/watch.js draws it as the vehicle does): the song, its place (`time` at the
  // server's moment `at`), and Up next, each song's title, artist and length only.
  if (s.view === 'music') {
    const queue = (Array.isArray(s.queue) ? s.queue : []).slice(0, 250).map(x => ({ title: txt(x && x.title, 120), artist: txt(x && x.artist, 80), duration: Number(x && x.duration) || 0 }));
    // (`sync`: the vehicle's place on its song stream's own clock, as a following screen has it, numbers only: the device's sound
    // keeps in step by it. `n`, a live recording's stream number, and `cut`, when the song before stopped being heard.)
    const y = s.sync || {}, num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
    const sync = Number.isFinite(y.t) ? { t: num(y.t), playing: !!y.playing, rate: num(y.rate) || 1, at: num(y.at), ...(y.n ? { n: num(y.n) } : {}), ...(y.cut ? { cut: num(y.cut) } : {}) } : null;
    return { view: 'music', key: keyOf(s), title: txt(s.title), sub: txt(s.artist), album: txt(s.album), state: txt(s.state, 20), art: hasArt(s.cover),
      time: Number(s.time) || 0, duration: Number(s.duration) || 0, at: (s.sync && Number(s.sync.at)) || 0, sync, queue, i: Number.isInteger(s.i) ? s.i : -1 };
  }
  if (s.view === 'game') return { view: 'game', key: keyOf({ sk: s.kind, id: '', title: s.title }), title: txt(s.title), sub: '', art: false };
  // Nothing playing: the screen's Up Next, each title and its line under it only (no ids, pictures or who added it).
  const upNext = remote.queueOf(t.lead).slice(0, 50).map(q => ({ title: txt(q.title, 120), sub: txt(q.sub, 120) }));
  return { view: 'idle', ...(upNext.length ? { upNext } : {}) };
}
/** A device asking for the sound of the song its screen plays (`key`: the song as viewOf names it, never an id): the main
 * screen's splitter and the song's own stream there, or why not. As a following screen's (server.js /api/car/mirror
 * kind=audio), only the song that screen reports now; a film's sound is in its picture's stream already. */
export function soundOf(d, key) {
  const t = targetOf(d), s = (t && t.state) || {};
  if (!t || s.view !== 'music') throw fail(409, 'Nothing is playing', 'NOT_PLAYING');
  if (typeof key !== 'string' || key !== keyOf(s)) throw fail(409, 'Another song is playing', 'OTHER_TITLE');
  return { lead: t.lead, item: `${s.sk}/${s.id}` };
}
/** Still so (asked again after waiting for the song's stream): the device still joined, its screen still playing that song. */
export function soundStill(d, lead, key) {
  const e = all().find(x => x.id === d.id && live(x));
  if (!e) return false;
  try { return soundOf(e, key).lead === lead; } catch { return false; }
}
/** The front's own: its place in the splitter (lib/mirror.js), its picture's address, its subtitles' item. */
export const targetOf = (d) => remote.watchTarget(d.car, d.who.uid);
/** What a device's ask for subtitles `sub` reads: one of the tracks of what the front plays now, else null. With `from`, the
 * stretch of `win` seconds holding that second, cut as the main screen's own asks are (server.js SUB_WINDOW): the same
 * stretch, so a track inside the file is read once for everyone, in seconds (the whole file can take minutes). */
export function subsAsk(d, sub, from, win) {
  const s = (targetOf(d) || {}).state || {};
  const subs = s.view === 'player' && !s.inPicture && s.tracks && Array.isArray(s.tracks.subs) ? s.tracks.subs : []; // (inPicture: drawn in by a friend's Plex, never fetched alone)
  if (!subs.some(x => String(x.id) === String(sub))) return null;
  const f = from === undefined || from === '' ? NaN : Number(from);
  return { sk: String(s.sk), id: String(s.id), sub: String(sub), win: Number.isFinite(f) && f >= 0 ? { from: Math.floor(f / win) * win, len: win + 5 } : {} };
}

/** The device's event stream: what plays, as it changes; 'kicked' when it is removed. */
export function events(req, res, d) {
  res.status(200).set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no', Connection: 'keep-alive' });
  res.flushHeaders();
  res.write('retry: 3000\n\n');
  res.lastView = ''; res.lastLevel = '';
  const beat = setInterval(() => res.write(': ping\n\n'), 20000);
  req.on('close', () => clearInterval(beat));
  track(d, res, { events: true });
  sendLevel(res, d);
  sendView(res, d);
}
function sendView(res, d) {
  const json = JSON.stringify(viewOf(d));
  if (json === res.lastView) return;
  res.lastView = json;
  res.write(`event: state\ndata: ${json}\n\n`);
}

// The vehicle's screen hears who is watching along from it (the front's notice, the sheet, the player's ringed initials and
// its list of followers), as that changes: each one's name and level, and the signed-in screens of its browser (`screens`,
// so a device that is both shows once). One whose page dropped stays for DROP_MS, `off` (its initial greys), then goes.
const DROP_MS = 30e3;
const dropped = new Map(); // device id -> when its page's events ended
const watchersOf = (car) => all().filter(d => d.car === car && live(d) && (connected(d.id) || Date.now() - (dropped.get(d.id) || 0) < DROP_MS))
  .map(d => ({ id: d.id, name: d.name, level: levelIn(d.level), screens: d.screens || [], ...(connected(d.id) ? {} : { off: true }) }));
const told = new Map(); // car -> what it was last told
function tellCar(car) {
  const list = watchersOf(car), json = JSON.stringify(list);
  if (told.get(car) === json) return;
  told.set(car, json);
  remote.toScreens(car, 'watchers', list);
}

remote.setWatchHooks({
  // Something a vehicle screen plays changed, or a screen came or went: each device whose screen it is hears it.
  changed() {
    for (const d of all()) for (const r of streams.get(d.id) || []) if (r.isEvents) { sendLevel(r, d); sendView(r, d); } // (its level too: the screen it watches may be another now)
    // (A device browsing to choose that no longer may, or not for that main screen: the screen it joined from now follows
    // another, is a following screen, or went off. Its browsing ends there now.)
    for (const d of all()) if (levelIn(d.level) === 'choose') { let lead = null; try { lead = chooser(d).lead; } catch {} remote.endChooser(`w:${d.id}`, lead); }
  },
  // The screen a device joined from is back after two hours off: rights above Watch given before then end (as its phones do).
  lapse(car) { for (const d of all().filter(x => x.car === car && live(x))) lapse(d); },
  hello: (car) => { if (!on()) return null; const cw = remote.carWhoOf(car); if (cw) distinct(cw.uid); return watchersOf(car); },
  // A person's device names (a new screen is numbered past them; one of this same browser, `car`, is that screen and isn't
  // counted), and a screen renamed: devices take or give way to its name.
  names: (uid, car) => all().filter(d => live(d) && d.who.uid === String(uid) && !(d.screens || []).includes(car)).map(d => d.name),
  renamed: (uid) => distinct(uid),
  // A follower chose what main screen `lead` plays: each device watching it hears who ("iPad chose …": public/watch.js).
  chosen(lead, by) { for (const d of all()) { const t = targetOf(d); if (t && t.lead === lead) for (const r of streams.get(d.id) || []) if (r.isEvents) r.write(`event: chosen\ndata: ${JSON.stringify({ by: String(by || '') })}\n\n`); } },
  // A vehicle signed out (or a friend removed): the devices joined from it go with it.
  forgot(car) { for (const d of all().filter(x => x.car === car)) remove(d.id, { quiet: true }); told.delete(car); },
});

// For the tests.
export const _codes = codes, _streams = streams, _seen = seen, _dropped = dropped;
