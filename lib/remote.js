// Phones as remotes. A car shows a QR code; a passenger scans it and their
// phone gets a remote session bound to that car. The phone can browse the
// library and send commands (play this, pause, seek, captions, quality…);
// brightness stays with whoever is at the car's screen;
// the car receives them over Server-Sent Events and reports back what it's
// playing, which every remote sees live.
//
// Everyone in the car shares one Up Next queue: any phone can add, remove or
// reorder, and the car plays the next item when the current one ends.
//
// A remote session can't stream video itself, change settings or add sources: it may reach the routes in PHONE (the
// bottom of this file) and nothing else; a phone at Queue, those in PHONE_QUEUE alone ("A phone's level"). Each phone is kept here (on its vehicle's entry, as the hash of its cookie's
// random token), so the vehicle can list them and remove one; a restart keeps them.
import crypto from 'node:crypto';
import * as config from './config.js';
import * as pairing from './pairing.js';
import { ipOf, networkOf as net } from './clientip.js';

const COOKIE = 'tc_remote';
const MAX_AGE_MS = 24 * 3600 * 1000; // a road trip; the car can disconnect remotes any time
const PAIR_TTL = 10 * 60 * 1000;
const SCREEN_OFF_MS = 2 * 3600 * 1000; // paired phones stop working this long after the car's screen goes off
const IDLE_MS = 30 * 60 * 1000;         // …and, where the person chose it (phoneKeep 'idle'), this long after a phone last did anything

const cars = new Map(); // carId -> {screens:Set(res), remotes:Set(res), state, queue:[], phones:Map}
const codes = new Map(); // code -> {carId, created}

const validCarId = (id) => /^[A-Za-z0-9-]{8,64}$/.test(String(id || ''));
const sign = (v) => crypto.createHmac('sha256', config.get().secret).update('remote:' + v).digest('base64url');
const epochOf = (carId) => ((config.get().remoteEpochs || {})[carId]) || 0;

function car(carId) {
  if (!cars.has(carId)) {
    const kept = ((config.get() || {}).remoteCars || {})[carId] || {};
    // offAt: when the car's last screen closed (now, if we don't know: a restart doesn't extend it).
    cars.set(carId, { screens: new Set(), remotes: new Set(), state: { view: 'browse' }, queue: kept.queue || [], phones: new Map(kept.phones || []), who: kept.who || null, offAt: kept.offAt || Date.now(), sid: kept.sid || '' });
  }
  return cars.get(carId);
}

// Each car's Up Next queue, phone names and whose car it is survive a restart (kept a
// week after last use), so paired phones keep working before the car reconnects.
const KEEP_MS = 7 * 24 * 3600e3;
const dirty = new Set();
let saveTimer = null;
// A phone past its day is forgotten (none of its cookies can be good by then), unless Up Next still says it added something.
const phonesKept = (c) => [...c.phones].filter(([pid, p]) => Date.now() - sinceOf(p) <= MAX_AGE_MS + 3600e3 || c.queue.some(q => q.by === pid));
function save(carId) {
  if (!config.get()) return; // no config loaded (unit tests)
  dirty.add(carId);
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const all = { ...(config.get().remoteCars || {}) }, now = Date.now();
    for (const id of dirty) { const c = cars.get(id); if (c) all[id] = { at: now, queue: c.queue, phones: phonesKept(c), who: c.who, offAt: c.offAt || 0, sid: c.sid || '' }; }
    dirty.clear();
    for (const [id, v] of Object.entries(all)) if (now - (v.at || 0) > KEEP_MS) delete all[id];
    config.update({ remoteCars: all });
  }, 1000);
}

// Whose car this is (owner or friend, and the Plex Home profile): its phones act as them.
export function setCarWho(carId, w) {
  if (!validCarId(carId) || !w) return;
  const c = car(carId), next = { role: w.role, uid: w.uid, profile: w.profile || null };
  if (JSON.stringify(c.who) === JSON.stringify(next)) return;
  c.who = next;
  save(carId);
}
export const carWhoOf = (carId) => validCarId(carId) ? car(carId).who : null;

// A car's id belongs to the account that first used it (the owner's household, or one
// friend). Anyone else who learns the id is refused, so they can't read its commands,
// make a phone code for it or change its queue. Returns the id.
export function claimCar(carId, w) {
  if (!validCarId(carId)) throw Object.assign(new Error('Bad vehicle id'), { status: 400 });
  const c = car(carId);
  if (c.who && w && c.who.uid !== w.uid) throw Object.assign(new Error('That vehicle belongs to someone else.'), { status: 403, code: 'NOT_YOUR_CAR' });
  if (w) setCarWho(carId, w);
  return carId;
}

// Forget a car (it was signed out) or every car of an account (a friend was removed):
// its phones are signed out and the id is free again.
export function forgetCar(carId) {
  if (!validCarId(carId)) return;
  try { watchHooks.forgot(carId); } catch {} // (its watch-along devices go too: lib/watch.js)
  try { forgetScreen(carId); endStreams(carId); dropAsksOf(carId); endChooser(`s:${carId}`); } catch {} // (its name, its place on its main screens' lists, and its browsing to choose there)
  const kept = (config.get().remoteCars || {})[carId];
  if (!cars.has(carId) && !kept) return;
  disconnectAll(carId);
  const c = cars.get(carId);
  if (c) { for (const r of c.screens) r.end(); cars.delete(carId); }
  dirty.delete(carId);
  const all = { ...(config.get().remoteCars || {}) };
  delete all[carId];
  config.update({ remoteCars: all });
}
export function forgetCarsOf(uid) {
  const ids = new Set(Object.entries(config.get().remoteCars || {}).filter(([, v]) => v.who && v.who.uid === String(uid)).map(([id]) => id));
  for (const [id, c] of cars) if (c.who && c.who.uid === String(uid)) ids.add(id);
  for (const id of ids) forgetCar(id);
}

// Write what's waiting to be saved (the server is stopping).
export function flush() {
  if (!saveTimer || !config.get()) return;
  clearTimeout(saveTimer); saveTimer = null;
  const all = { ...(config.get().remoteCars || {}) }, now = Date.now();
  for (const id of dirty) { const c = cars.get(id); if (c) all[id] = { at: now, queue: c.queue, phones: phonesKept(c), who: c.who, offAt: c.offAt || 0, sid: c.sid || '' }; }
  dirty.clear();
  config.update({ remoteCars: all });
}

function cookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

// The phone's cookie (tc_remote): `<vehicle id>.<token>`, the token 256 random bits. Its vehicle's entry keeps the phone
// (c.phones: pid -> {name, color, hash, created, at, seen, ended}) with only the token's SHA-256. A phone is good for a day
// from pairing, until its vehicle's screen has been off two hours, or (phoneKeep 'idle') until it is idle half an hour;
// removed (removePhone), left, or all of a vehicle's disconnected (disconnectAll), its entry says so and it gets nothing.
// Cookies from before phones were kept (`<id>.<epoch>.<issued>.<mac>`, signed and kept nowhere) are taken until they would
// have ended anyway, a day at most; the first use moves each to a token of its own (keepPhone).
const hashOf = (t) => crypto.createHash('sha256').update(String(t)).digest('base64url');
const sinceOf = (p) => p.created || p.at || 0; // (when it paired; for a phone from before, when it was first seen, which is later)
const known = (carId) => cars.has(carId) || !!(((config.get() || {}).remoteCars || {})[carId]);
const oldToken = (v) => crypto.createHmac('sha256', config.get().secret).update('phone-token:' + v).digest('base64url'); // (the same for every answer to one phone: no race between them)
function parseCookie(req) {
  let v; try { v = cookies(req)[COOKIE]; } catch { return null; } // (a cookie that isn't one: a stranger)
  if (!v) return null;
  const parts = v.split('.');
  if (parts.length === 2) {
    const [carId, token] = parts;
    if (!validCarId(carId) || !/^[A-Za-z0-9_-]{43}$/.test(token) || !known(carId)) return null;
    const c = car(carId), h = hashOf(token);
    const pid = ([...c.phones].find(([, p]) => p.hash === h) || [])[0];
    return pid ? stillPaired(carId, pid, sinceOf(c.phones.get(pid))) : null;
  }
  const [carId, epoch, issued, mac] = parts;
  if (parts.length !== 4 || !validCarId(carId) || !mac) return null;
  const expect = sign(`${carId}.${epoch}.${issued}`);
  if (mac.length !== expect.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(expect))) return null;
  if (Number(epoch) !== epochOf(carId)) return null;
  // A stable id for this phone (its pairing), so the queue can say who added what.
  const pid = sign(`phone:${carId}.${epoch}.${issued}`).slice(0, 12);
  const p = known(carId) && car(carId).phones.get(pid);
  if (p && p.hash && p.hash !== hashOf(oldToken(v))) return null; // (paired again since, with a token of its own)
  const out = stillPaired(carId, pid, Number(issued));
  return out && { ...out, old: v, issued: Number(issued) };
}
function stillPaired(carId, pid, since) {
  if (!(Date.now() - since <= MAX_AGE_MS)) return null;
  // Phones are for the trip: once the car's screen has been off for two hours, they have to
  // scan again. (A phone paired this morning can't reach the car, or a PC stream, tonight.)
  const c = car(carId);
  if (!c.screens.size && c.offAt && Date.now() - c.offAt > SCREEN_OFF_MS && since < c.offAt + SCREEN_OFF_MS) return null;
  const p = c.phones.get(pid);
  if (p && (p.ended || idleOut(c, p))) { endPhone(carId, pid, p.why || 'idle'); return null; }
  if (p) { const now = Date.now(); if (now - (p.seen || 0) > 600e3) { p.seen = now; save(carId); } else p.seen = now; } // (last used, for the lists: written down every ten minutes at most)
  return { carId, pid };
}

// The car this request's remote cookie belongs to, or null.
export function remoteCar(req) {
  const p = parseCookie(req);
  return p ? p.carId : null;
}
/** A phone let through the gate (server.js): one paired before phones were kept here is given its token now, its entry the
 * token's hash, and from then on is a phone like any other (removable alone). Its day still counts from when it paired. */
export function keepPhone(req, res) {
  const p = parseCookie(req);
  if (!p || !p.old) return;
  const e = entryOf(req, p), token = oldToken(p.old);
  if (!e.hash) { e.hash = hashOf(token); e.created = p.issued; save(p.carId); }
  if (e.hash === hashOf(token)) setCookie(req, res, `${p.carId}.${token}`, MAX_AGE_MS - (Date.now() - p.issued));
}
const setCookie = (req, res, value, maxAge) => res.cookie(COOKIE, value, { httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: Math.max(1000, maxAge), path: '/' });

// ---- Phones: a name and a color each ---------------------------------------------------

const COLORS = ['#64D2FF', '#FF9F0A', '#BF5AF2', '#30D158', '#FF6482', '#FFD60A', '#5E5CE6', '#66D4CF'];
/** A name for a device from what its browser says (an iPad says it is a Mac, but has a touch screen). lib/watch.js's too. */
export function deviceName(ua, touch) {
  ua = String(ua || '');
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && touch)) return 'iPad';
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'Phone' : 'Tablet';
  return touch ? 'Tablet' : 'Computer';
}
// A new phone's entry: its browser's name ("iPhone", "iPhone 2"…) and a color no other phone of the vehicle has.
function fresh(c, req, touch = false, now = Date.now()) {
  const others = [...c.phones.values()].filter(x => !x.ended);
  const taken = new Set(others.map(x => x.name)), used = new Set(others.map(x => x.color));
  const base = deviceName(req.headers && req.headers['user-agent'], touch);
  let name = base;
  for (let n = 2; taken.has(name); n++) name = `${base} ${n}`;
  return { name, color: COLORS.find(x => !used.has(x)) || COLORS[c.phones.size % COLORS.length], at: now, created: now, seen: now };
}
function entryOf(req, p) {
  const c = car(p.carId);
  if (!c.phones.has(p.pid)) { c.phones.set(p.pid, fresh(c, req)); save(p.carId); }
  return c.phones.get(p.pid);
}

export function phoneOf(req) {
  const p = parseCookie(req);
  if (!p) return null;
  const e = entryOf(req, p);
  return { carId: p.carId, pid: p.pid, ...e, level: phoneLevelOf(e) };
}

// ---- A phone's level ------------------------------------------------------------------
// 'queue': Up Next only (browse, add, remove and reorder what is coming); nothing that touches what plays now. 'control':
// everything a phone does. Kept on the phone's entry (c.phones: across a reconnect and a restart); a new phone takes its
// code's ("Allow" on the vehicle's sheet, Queue unless Control is chosen); an entry with none was paired before levels
// and keeps the full control it was given. Set only from the screen the phone paired with (setPhoneLevel; server.js
// myScreen), never by the phone. Checked on every request: the /api gate (remoteAllowed with the phone's level) and, for a
// browser that is signed in too, the remote's own routes (phoneMay).
export const PHONE_LEVELS = ['queue', 'control'];
export const phoneLevelOf = (p) => (p && p.level === 'queue' ? 'queue' : 'control');
/** This request's phone's level, or null for a request with no phone's cookie. */
export function phoneLevel(req) {
  const p = parseCookie(req);
  return p ? phoneLevelOf(car(p.carId).phones.get(p.pid)) : null;
}
// At Queue: Up Next's own changes, these three (not `clear`, which no phone offers), and no command at all.
export const QUEUE_OPS = ['add', 'remove', 'move'];
const locked = (carId) => Object.assign(new Error(`${nameOf(carId)} has the controls.`), { status: 403, code: 'PHONE_LOCKED' });
/** A phone's command (`cmd`) or Up Next change (`queue`), at its level: refused (403) at Queue unless on its list. */
export function phoneMay(req, kind, body) {
  const p = parseCookie(req);
  if (!p || phoneLevelOf(car(p.carId).phones.get(p.pid)) !== 'queue') return;
  if (kind === 'queue' && QUEUE_OPS.includes(body && body.op)) return;
  throw locked(p.carId);
}
/** The screen a phone paired with (`carId`: server.js myScreen) sets what it may do. Told to the phone and the lists at once. */
export function setPhoneLevel(carId, uid, pid, level) {
  if (!PHONE_LEVELS.includes(level)) throw Object.assign(new Error('Unknown level'), { status: 400 });
  const p = phonesOf(uid).find(x => x.id === String(pid || ''));
  if (!p) throw Object.assign(new Error('That phone was already removed.'), { status: 404 });
  if (p.car !== carId) throw Object.assign(new Error(`Only ${nameOf(p.car)} can do that.`), { status: 403, code: 'NOT_THIS_SCREEN' });
  const c = car(carId), e = c.phones.get(p.id);
  e.level = level;
  save(carId);
  for (const r of c.remotes) if (r.pid === p.id) send(r, 'level', { level });
  broadcast(carId, 'screens', 'remotes', { count: phonesOnline(carId).length }); // (its rows drawn again: public/phones.js renderPhones)
  return level;
}

export function setName(req, name) {
  const me = phoneOf(req);
  if (!me) throw Object.assign(new Error('Scan the QR code on the vehicle’s screen first'), { status: 401 });
  const clean = String(name || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 20);
  if (!clean) throw Object.assign(new Error('Enter a name'), { status: 400 });
  car(me.carId).phones.get(me.pid).name = clean;
  sendQueue(me.carId);
  sendPhones(me.carId);
  return phoneOf(req);
}

// How long a vehicle keeps its phones, the person's choice (Settings → Devices): 'day' (the trip: until the screen has been
// off two hours, a day at most) or 'idle' (a phone that has done nothing for half an hour is disconnected: passengers who
// have left can't go on changing what plays).
const PHONE_KEEPS = ['day', 'idle'];
export const phoneKeep = (w) => { const v = ((config.get() || {}).phoneKeeps || {})[keyOf(w)]; return PHONE_KEEPS.includes(v) ? v : 'day'; };
export function setPhoneKeep(w, keep) {
  if (!PHONE_KEEPS.includes(keep)) throw Object.assign(new Error('Unknown choice'), { status: 400 });
  config.update({ phoneKeeps: { ...((config.get() || {}).phoneKeeps || {}), [keyOf(w)]: keep } });
}
const idleOut = (c, p) => phoneKeep(c.who) === 'idle' && Date.now() - (p.at || (p.at = Date.now())) > IDLE_MS; // (a phone from before this was kept starts counting now)
/** Whether rights given at `since` on screen `carId` (a watch-along device's level above Watch: lib/watch.js) have ended by
 * the rules a phone remote ends by: a day after, once that screen has been off two hours since, or (its person's phoneKeep
 * 'idle') half an hour after `at`, the last thing done. '' while they hold, else why ('day', 'off', 'idle'). */
export function rightsLapsed(carId, since, at) {
  const now = Date.now(), c = validCarId(carId) && known(carId) ? car(carId) : null;
  if (!(now - since <= MAX_AGE_MS)) return 'day';
  if (c && !c.screens.size && c.offAt && now - c.offAt > SCREEN_OFF_MS && since < c.offAt + SCREEN_OFF_MS) return 'off';
  if (c && phoneKeep(c.who) === 'idle' && now - Math.max(at || 0, since) > IDLE_MS) return 'idle';
  return '';
}
/** This phone did something (a press, something queued): it isn't idle. */
export function touchPhone(req) {
  const me = parseCookie(req);
  const p = me && car(me.carId).phones.get(me.pid);
  if (p) p.at = Date.now();
}
// A phone ends (idle, removed, or it left): its entry stays, saying so, until its day would have ended (one from before
// phones were kept may have no entry yet: it is given one, so its old cookie is refused too). Its event stream is cut now.
function endPhone(carId, pid, why = 'idle') {
  const c = car(carId);
  let p = c.phones.get(pid);
  if (!p) { p = { name: '', color: '', at: Date.now(), created: Date.now() }; c.phones.set(pid, p); }
  const was = p.ended;
  p.ended = true; p.why = p.why || why;
  for (const r of [...c.remotes]) if (r.pid === pid) { send(r, 'kicked', { why }); r.end(); c.remotes.delete(r); }
  if (!was) { save(carId); sendPhones(carId); }
}
const alive = (c, p) => !p.ended && Date.now() - sinceOf(p) <= MAX_AGE_MS && !idleOut(c, p)
  && !(!c.screens.size && c.offAt && Date.now() - c.offAt > SCREEN_OFF_MS && sinceOf(p) < c.offAt + SCREEN_OFF_MS);
/** A person's phones still paired (Settings → Devices; `carId`: the vehicle sheet's, that vehicle's alone), oldest first. */
export function phonesOf(uid, carId) {
  const ids = carId ? [carId] : [...new Set([...cars.keys(), ...Object.keys((config.get() || {}).remoteCars || {})])];
  const out = [];
  for (const id of ids) {
    if (!validCarId(id) || !known(id)) continue;
    const c = car(id);
    if (!c.who || String(c.who.uid) !== String(uid)) continue;
    const on = new Set([...c.remotes].map(r => r.pid));
    for (const [pid, p] of c.phones) if (alive(c, p)) out.push({ id: pid, name: p.name, color: p.color, car: id, level: phoneLevelOf(p), online: on.has(pid), seen: p.seen || p.at || sinceOf(p), since: sinceOf(p) });
  }
  return out.sort((a, b) => a.since - b.since).map(({ since, ...p }) => p);
}
/** Remove one of a person's phones: its cookie gets nothing from now, and its event stream ends saying why. */
export function removePhone(uid, pid) {
  const p = phonesOf(uid).find(x => x.id === String(pid || ''));
  if (!p) return false;
  endPhone(p.car, p.id, 'removed');
  return true;
}
// Looked at every minute, so the vehicle's count of phones drops when one goes, not when it next tries something.
setInterval(() => { for (const [id, c] of cars) for (const [pid, p] of c.phones) if (!p.ended && idleOut(c, p)) endPhone(id, pid); }, 60e3).unref();
export function phonesOnline(carId) {
  const c = car(carId);
  const seen = new Set();
  const out = [];
  for (const r of c.remotes) {
    if (!r.pid || seen.has(r.pid)) continue;
    seen.add(r.pid);
    const p = c.phones.get(r.pid);
    if (p) out.push({ pid: r.pid, name: p.name, color: p.color });
  }
  return out;
}
function sendPhones(carId) {
  const list = phonesOnline(carId);
  broadcast(carId, 'remotes', 'phones', list);
  broadcast(carId, 'screens', 'remotes', { count: list.length });
}

// ---- Up Next -------------------------------------------------------------------------------

const QUEUE_MAX = 50;
const okText = (v) => v == null || (typeof v === 'string' && v.length <= 200);
// Artwork must be one of our own image-proxy URLs; nothing else gets drawn on the car.
const okThumb = (v) => v == null || v === '' || (typeof v === 'string' && v.length <= 600 && /^\/api\/src\/[A-Za-z0-9_-]{1,40}\/img\?[A-Za-z0-9%._~&=+:,;@!*()/-]{0,560}$/.test(v)); // (the whole of it: letters an address is made of, and no quote or bracket)
const okSk = (v) => typeof v === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(v); // (a source's id goes into links on the vehicle's page)

export function queueOf(carId) {
  const c = car(carId);
  return c.queue.map(q => {
    const p = q.by ? c.phones.get(q.by) : null;
    return { qid: q.qid, sk: q.sk, id: q.id, title: q.title, sub: q.sub, thumb: q.thumb, live: q.live, music: q.music || null, by: q.by, byName: p ? p.name : q.byName || 'The vehicle', byColor: p ? p.color : '#F5F5F7' };
  });
}
function sendQueue(carId) {
  save(carId);
  const q = queueOf(carId);
  broadcast(carId, 'remotes', 'queue', q);
  broadcast(carId, 'screens', 'queue', q);
  watchHooks.changed(carId); // (a watch-along device's idle card shows Up Next's titles: lib/watch.js viewOf)
}

// op: add {sk,id,title,sub,thumb,live} · remove {qid} · move {qid,to} · clear. `byName`: who added it, when not a phone
// (a follower choosing: its name on the main screen's list).
const MUSIC_FROM = ['track', 'album', 'artist', 'mpl'];
export function queueOp(carId, by, b, byName) {
  if (!validCarId(carId)) throw Object.assign(new Error('Bad vehicle id'), { status: 400 });
  const c = car(carId);
  const bad = () => Object.assign(new Error('That can’t go in Up Next'), { status: 400 });
  switch (b && b.op) {
    case 'add': {
      // (Music too: one Up Next for everything. `music` says what it is: a song, or an album, artist or playlist to play through.)
      if (!COMMANDS.play(b) || !okText(b.title) || !okText(b.sub) || !okThumb(b.thumb) || (b.music !== undefined && b.music !== null && !MUSIC_FROM.includes(b.music))) throw bad();
      if (c.queue.length >= QUEUE_MAX) throw Object.assign(new Error('Up Next is full'), { status: 409 });
      if (c.queue.some(q => q.sk === b.sk && q.id === b.id)) throw Object.assign(new Error('Already in Up Next'), { status: 409, code: 'QUEUED' });
      c.queue.push({ qid: crypto.randomBytes(6).toString('base64url'), sk: b.sk, id: b.id, title: b.title || '', sub: b.sub || '', thumb: b.thumb || '', live: !!b.live, music: b.music || null, by: by || null, ...(!by && byName ? { byName: String(byName).slice(0, 40) } : {}) });
      break;
    }
    case 'remove': c.queue = c.queue.filter(q => q.qid !== b.qid); break;
    case 'move': {
      const i = c.queue.findIndex(q => q.qid === b.qid);
      if (i < 0) break;
      const to = Math.max(0, Math.min(c.queue.length - 1, Number(b.to) | 0));
      const [it] = c.queue.splice(i, 1);
      c.queue.splice(to, 0, it);
      break;
    }
    case 'clear': c.queue = []; break;
    default: throw bad();
  }
  sendQueue(carId);
  return queueOf(carId);
}

// The car finished something (or someone pressed Next): take the first item.
export function queueNext(carId) {
  if (!validCarId(carId)) throw Object.assign(new Error('Bad vehicle id'), { status: 400 });
  const q = queueOf(carId)[0] || null;
  if (q) { car(carId).queue.shift(); sendQueue(carId); }
  return q;
}

// A phone, at Queue or Control, adds to Up Next while nothing plays on its screen: the screen takes the
// first item from Up Next as it does when a title ends (`upnext`: public/phones.js, playNext going on by itself, which never
// takes a one-player service from another screen). Nothing plays: the screen is on, follows nothing, and shows a page
// (`browse`), or a title or music that has ended (its end card: the vehicle would have taken Up Next itself there). Playing,
// paused, loading, failed, a game, the small player: something is on, and the add only queues. The screen checks again
// itself before it starts (its report may be a moment behind). Once for each time nothing plays: the adds after it, a burst
// included, only queue until the screen has reported something on (or UPNEXT_MS passes with nothing started).
const UPNEXT_MS = 10e3;
const idleNow = (c) => !!c && c.screens.size > 0 && !c.follows && !!c.state && (c.state.view === 'browse' || ((c.state.view === 'player' || c.state.view === 'music') && c.state.state === 'ended'));
export function startIfIdle(carId) {
  const c = validCarId(carId) && cars.get(carId);
  if (!idleNow(c) || !c.queue.length || (c.upNextAt && Date.now() - c.upNextAt < UPNEXT_MS)) return false;
  c.upNextAt = Date.now();
  broadcast(carId, 'screens', 'upnext', {});
  return true;
}

// ---- Pairing a remote (car side) ---------------------------------------------------

// `level`: what a phone joining with it may do ("Allow": Queue unless Control is chosen). One code a vehicle at a time: a
// code at the other level is gone, so going back to Queue (or the sheet opening again, at Queue) ends a Control code.
export function createCode(carId, level) {
  if (!validCarId(carId)) throw Object.assign(new Error('Bad vehicle id'), { status: 400 });
  const now = Date.now(), lv = PHONE_LEVELS.includes(level) ? level : 'queue';
  for (const [k, v] of codes) if (now - v.created > PAIR_TTL || (v.carId === carId && v.level !== lv)) codes.delete(k);
  // One QR for everyone in the car: the code works for any number of phones until it expires.
  for (const [k, v] of codes) if (v.carId === carId && now - v.created < PAIR_TTL - 60e3) return { code: k, pretty: pairing.pretty(k), level: lv };
  let code;
  do code = pairing.newCode(); while (codes.has(code)); // separate from add-a-source codes
  codes.set(code, { carId, created: now, level: lv });
  return { code, pretty: pairing.pretty(code), level: lv };
}

export function join(req, res, rawCode) {
  const ip = ipOf(req);
  if (pairing.tooManyMisses(ip)) return res.status(429).json({ error: 'Too many wrong codes. Wait a few minutes.' });
  const c = codes.get(pairing.clean(rawCode));
  if (!c || Date.now() - c.created > PAIR_TTL) {
    pairing.miss(ip);
    return res.status(404).json({ error: 'That code didn’t work. Scan the code on the vehicle again.', code: 'BAD_CODE' });
  }
  // The phone's entry, with its token's hash. The same browser pairing again (still paired with this vehicle) keeps its
  // place: its name, its color and what it added to Up Next. Its level is the code's, either way (the vehicle chose it).
  const v = car(c.carId), now = Date.now(), token = crypto.randomBytes(32).toString('base64url');
  const mine = parseCookie(req);
  const pid = mine && mine.carId === c.carId ? mine.pid : crypto.randomBytes(9).toString('base64url');
  if (!v.phones.has(pid)) v.phones.set(pid, fresh(v, req, !!(req.body || {}).touch, now));
  Object.assign(v.phones.get(pid), { hash: hashOf(token), created: now, at: now, seen: now, ended: false, why: undefined, level: PHONE_LEVELS.includes(c.level) ? c.level : 'queue' });
  save(c.carId);
  setCookie(req, res, `${c.carId}.${token}`, MAX_AGE_MS);
  broadcast(c.carId, 'screens', 'remote-joined', {});
  sendPhones(c.carId); // (the vehicle's list of phones has it at once)
  res.json({ ok: true, name: v.phones.get(pid).name });
}

// The phone leaves: its cookie is good for nothing from now (a copy of it included).
export function leave(req, res) {
  const me = parseCookie(req);
  if (me) endPhone(me.carId, me.pid, 'left');
  res.clearCookie(COOKIE, { path: '/' });
  res.json({ ok: true });
}

// Signs out every phone paired with this car.
// keepQueue: the phones go, Up Next stays (the car came back after a long stop).
export function disconnectAll(carId, keepQueue = false) {
  if (!validCarId(carId)) throw Object.assign(new Error('Bad vehicle id'), { status: 400 });
  config.update({ remoteEpochs: { ...(config.get().remoteEpochs || {}), [carId]: epochOf(carId) + 1 } });
  for (const [k, v] of codes) if (v.carId === carId) codes.delete(k);
  const c = car(carId);
  for (const r of c.remotes) { send(r, 'kicked', {}); r.end(); }
  c.remotes.clear();
  c.phones.clear();
  if (!keepQueue) c.queue = [];
  sendQueue(carId);
  broadcast(carId, 'screens', 'remotes', { count: 0 });
}

// ---- Event streams ------------------------------------------------------------------

function send(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function broadcast(carId, who, event, data) {
  const c = cars.get(carId);
  if (!c) return;
  if (who === 'remotes') recheckChoosers(carId, c);
  for (const r of c[who]) send(r, event, data);
}
// A follower browsing to choose is checked again whenever its main screen's phones are told anything (what plays, Up Next,
// who is here): still at Choose there, for this main screen (`check`: lib/watch.js chooser, chooserScreen, a friend still let
// in). Choose lost any way (its level, the main screen off, it follows another, it was signed out…): its browsing ends.
function recheckChoosers(carId, c) {
  for (const r of [...c.remotes]) {
    if (!r.chooserCheck) continue;
    let ok = false;
    try { ok = r.chooserCheck() === carId; } catch {}
    if (!ok) { c.remotes.delete(r); try { send(r, 'kicked', { why: 'level' }); r.end(); } catch {} }
  }
}

function openStream(req, res, onClose) {
  res.status(200).set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    'X-Accel-Buffering': 'no',
    Connection: 'keep-alive',
  });
  res.flushHeaders();
  res.write('retry: 3000\n\n');
  // Proxies (Cloudflare) drop connections that stay silent for ~100 s.
  const beat = setInterval(() => res.write(': ping\n\n'), 20000);
  let closed = false;
  const close = () => { if (closed) return; closed = true; clearInterval(beat); onClose(); };
  req.on('close', close);
  // The page left before this ran (reloaded as it connected): its close has been and gone, and the screen would stay on for good.
  if (res.closed || res.destroyed || (req.socket && req.socket.destroyed)) setImmediate(close);
}

// Something in Settings changed (a source, libraries, friends, a PC or PlayStation…):
// every screen and phone refreshes what it shows, so no one is left on a stale page.
let settingsTimer = null;
// `from`: the car screen that made the change; it has already redrawn itself.
let settingsFrom = new Set();
// `uids`: the people it changes anything for ('owner', a friend's uid; one or a list): only their vehicles and phones
// refresh. Without it, everyone's do (server.js settingsScope says which changes those are).
let settingsFor = new Set();
export function settingsChanged(from, uids) {
  clearTimeout(settingsTimer);
  settingsFrom.add(from || '');
  for (const u of (uids === undefined || uids === null || uids === '' ? [''] : [].concat(uids))) settingsFor.add(String(u));
  settingsTimer = setTimeout(() => {
    const skip = settingsFrom.size === 1 ? [...settingsFrom][0] : ''; // changes from several screens: refresh them all
    const only = settingsFor.has('') ? null : settingsFor;
    settingsFrom = new Set(); settingsFor = new Set();
    for (const id of cars.keys()) {
      if (only) { const w = carWhoOf(id); if (!w || !only.has(String(w.uid))) continue; }
      if (id !== skip) broadcast(id, 'screens', 'settings', {}); broadcast(id, 'remotes', 'settings', {});
    }
  }, 300);
}

// The car's screen listens for commands. `info`: {ip, screen (this tab's own id), rear (this screen
// is a following one: it may follow a main screen, see "Following" below), ask (it hasn't said which
// screen it is yet), ua and touch (for its name: screenName)}.
export function screenStream(req, res, carId, info = {}) {
  if (!validCarId(carId)) return res.status(400).json({ error: 'Bad vehicle id' });
  const c = car(carId);
  // Another screen of the same browser already has this id (the main and a following screen sharing
  // one browser): this one takes an id of its own, so each screen is a vehicle to the server.
  // A screen's id is also its sign-in's while that sign-in lasts (`taken`: server.js, the sign-in that opened it, `sid`):
  // another sign-in, the same person's included, is told the same and takes an id of its own. So a screen is never opened,
  // and never managed (openedBy), as another: a following screen can't pass as the main screen it follows.
  if (info.taken || (info.sid && [...c.screens].some(r => r.sid && r.sid !== info.sid))) { openStream(req, res, () => {}); send(res, 'busy', {}); return; }
  if (info.screen) for (const r of c.screens) if (r.screen && r.screen !== info.screen) {
    openStream(req, res, () => {});
    send(res, 'busy', {});
    return;
  }
  res.screen = info.screen || '';
  res.sid = info.sid || '';
  if (info.sid && c.sid !== info.sid) { c.sid = info.sid; save(carId); }
  c.ip = info.ip || ''; c.rear = !!info.rear; c.tesla = isTeslaUa(info.ua || '');
  recheckScreenChooser(carId); // (a following screen that became a main screen picks nothing as a follower any more)
  // Back after more than two hours off: the phones from before are signed out for good (and a watch-along device's rights
  // above Watch given before then end the same way: lib/watch.js).
  // (Every time, not only when a phone is known: one that paired but never opened the remote has no entry.)
  if (!c.screens.size && c.offAt && Date.now() - c.offAt > SCREEN_OFF_MS) { try { watchHooks.lapse(carId); } catch {} disconnectAll(carId, true); }
  c.screens.add(res);
  c.offAt = 0;
  seeScreen(carId, info);
  openStream(req, res, () => {
    c.screens.delete(res);
    if (!c.screens.size) {
      c.offAt = Date.now(); save(carId); c.state = { view: 'offline' }; broadcast(carId, 'remotes', 'state', c.state);
      if (c.follows) { const lead = c.follows; c.follows = null; endStreams(carId); droppedFrom(lead, carId); tellFollowers(lead); }
      c.offer = ''; c.pick = null;
      dropAsksOf(carId);
      relink(c.who && c.who.uid);
      watchHooks.changed(carId);
    }
  });
  { const wl = watchHooks.hello(carId); if (wl) send(res, 'watchers', wl); } // (who is watching along from this screen: lib/watch.js)
  send(res, 'remotes', { count: phonesOnline(carId).length });
  send(res, 'queue', queueOf(carId));
  send(res, 'me', { name: nameOf(carId) });
  send(res, 'gaming', { on: c.beside = gameBeside(carId) });
  if (c.follows && cars.get(c.follows)) send(res, 'follow', { lead: c.follows, state: cars.get(c.follows).state, ...leadInfo(c.follows, carId) });
  if (followersOf(carId).length) send(res, 'followers', followersNow(carId));
  for (const [fid] of asksTo(carId)) send(res, 'followask', askInfo(carId, fid));
  c.mainsSaid = ''; // (a page just opened is told what is on)
  relink(c.who && c.who.uid);
  // A following screen that may follow nothing playing now is told it isn't following as it connects: a page still showing
  // what it followed before a restart (or before following needed allowing, 2026-12-10) leaves it and is offered the ask,
  // instead of asking for a stream it can't have. (Not while one it may follow plays: it follows again with no gap.)
  if (c.rear && !c.follows && ![...cars.entries()].some(([lid, l]) => isMain(l) && playingVideo(l) && mayFollow(lid, carId))) send(res, 'follow', { lead: null, why: '', name: '' });
}

// A phone listens for what the car is doing, the queue and who else is here.
export function remoteStream(req, res, carId) {
  const c = car(carId);
  const me = req.chooser ? null : phoneOf(req);
  res.pid = me && me.carId === carId ? me.pid : null;
  res.chooser = req.chooser ? req.chooser.key : null; // (a follower browsing to choose: cut when its level drops, endChooser)
  res.chooserCheck = (req.chooser && req.chooser.check) || null; // (…and checked again as its main screen's phones are told anything: recheckChoosers)
  c.remotes.add(res);
  openStream(req, res, () => {
    c.remotes.delete(res);
    sendPhones(carId);
  });
  send(res, 'state', c.screens.size ? c.state : { view: 'offline' });
  send(res, 'queue', queueOf(carId));
  if (res.pid) send(res, 'level', { level: phoneLevelOf(c.phones.get(res.pid)) }); // (as it is now: changed while its stream was away, too)
  sendPhones(carId);
}

const STATE_KEYS = ['view', 'sk', 'id', 'title', 'sub', 'thumb', 'art', 'live', 'relay', 'onAir', 'fav', 'chan', 'more', 'state', 'time', 'duration', 'quality', 'level', 'height', 'levels', 'subId', 'audio', 'tracks', 'error', 'hash', 'sync', 'kind',
  // music
  'artist', 'album', 'cover', 'hero', 'i', 'shuffled', 'repeat', 'queue'];

// The car reports what it's showing; remotes get it straight away.
export function setState(carId, s) {
  if (!validCarId(carId) || !s || typeof s !== 'object') return;
  const clean = {};
  for (const k of STATE_KEYS) if (s[k] !== undefined) clean[k] = s[k];
  // Said by the server, never by the screen: its subtitles come drawn into the picture (a server a Plex friend shares), so
  // a following screen or a device offers none of its own (public/follow.js, lib/watch.js subsAsk).
  if (clean.view === 'player' && typeof clean.sk === 'string' && subsHooks.inPicture(clean.sk)) clean.inPicture = true;
  const json = JSON.stringify(clean);
  if (json.length > 200000) return; // (music's queue: 250 songs of up to 200 characters each, public/phones.js carState)
  const c = car(carId);
  // Music's queue (up to 250 songs, ~24 kB) comes only when it changed (public/phones.js): a report naming the queue it
  // had (`qkey`) carries none, and the one kept here is put back, so followers, watch along and phones always have it,
  // joining later too. One not kept here (the server started again): that screen is asked for it.
  if (clean.view === 'music') {
    const qkey = typeof s.qkey === 'string' ? s.qkey.slice(0, 40) : '';
    if (Array.isArray(clean.queue)) c.keptQueue = qkey ? { key: qkey, queue: clean.queue } : null;
    else if (qkey && c.keptQueue && c.keptQueue.key === qkey) clean.queue = c.keptQueue.queue;
    else if (qkey) broadcast(carId, 'screens', 'resend', {});
  }
  const before = c.state, seen = clean; // (what its followers and watch-along devices are told: all of it, a multi-view's too)
  const was = before && before.view, wasItem = before && `${before.sk}/${before.id}/${before.kind || ''}/${before.title || ''}`;
  c.state = clean;
  if (!idleNow(c)) c.upNextAt = 0; // (something is on: the next time nothing plays, a phone's add starts Up Next again)
  // What it last played and where it was in it: a following screen that stops with it may keep watching there (the stop offer).
  // (Not a multi-view: its view ends with it, and there is nothing of it to keep watching on another screen.)
  if (seen.view === 'player' && okSk(clean.sk) && clean.sk !== 'multi' && typeof clean.id === 'string' && !clean.live) c.lastPlay = { sk: clean.sk, id: clean.id, title: String(clean.title || '').slice(0, 200), time: Number(clean.time) || 0, playing: clean.state === 'playing', at: Date.now() };
  else if (seen.view === 'player') c.lastPlay = null;
  // A title ending and the next one starting (Up Next, the next episode, another title picked from the mini player) can
  // pass through a moment of nothing playing: its following screens stay with it for that moment, and only a stop that
  // lasts (the player's ✕) stops them (STOP_GRACE_MS: relink).
  const wasPlaying = was === 'player' || was === 'game' || was === 'music', nowPlaying = playingVideo(c);
  if (wasPlaying && !nowPlaying && followersOf(carId).length) { c.stoppedAt = Date.now(); const t = setTimeout(() => relink(c.who && c.who.uid), STOP_GRACE_MS + 100); t.unref?.(); }
  if (nowPlaying) { if (!wasPlaying) c.started = ++starts; c.stoppedAt = 0; }
  broadcast(carId, 'remotes', 'state', clean);
  for (const f of followersOf(carId)) broadcast(f, 'screens', 'lead', seen); // (the rear keeps in step with what the front is showing)
  try { playHooks.state(carId, clean); } catch {} // (whether it still plays a one-player service, and since when paused: lib/players.js)
  if (was !== seen.view || (seen.view === 'player' || seen.view === 'game') && wasItem !== `${seen.sk}/${seen.id}/${seen.kind || ''}/${seen.title || ''}`) relink(c.who && c.who.uid); // (a new title on the front: a rear that picked it follows)
  watchHooks.changed(carId);
}

// ---- Watch along (lib/watch.js) ---------------------------------------------------------------
// A tablet or phone joined from a vehicle screen sees what that screen plays: the screen itself, or the front it is
// following. Only while the screen is on and is still its person's. Told when anything a screen plays changes.
const watchHooks = { changed() {}, hello: () => null, forgot() {}, names: () => [], renamed() {}, chosen() {}, lapse() {} };
export const setWatchHooks = (h) => Object.assign(watchHooks, h);
// One player a person (lib/players.js): told each screen's report as it comes.
const playHooks = { state() {} };
export const setPlayHooks = (h) => Object.assign(playHooks, h);
// Whether a source's subtitles come in the picture (server.js: lib/sources.js subsInPicture, as the reporting screen's person).
const subsHooks = { inPicture: () => false };
export const setSubsHooks = (h) => Object.assign(subsHooks, h);
/** 'main' or 'following' for a screen that is on, '' for one that is off. */
export const roleOf = (id) => { const c = cars.get(id); return c && c.screens.size ? (c.rear ? 'following' : 'main') : ''; };
/** The sign-in a screen's id is bound to: the one that last opened its events (server.js keeps another from opening it). */
export const boundSid = (id) => { const c = validCarId(id) && (cars.get(id) || (known(id) ? car(id) : null)); return (c && c.sid) || ''; };
/** Whether screen `id` is on now, opened by sign-in `sid` (its /api/car/events: server.js). What follows a screen (levels,
 * names, codes, its phones) is managed only from the screen itself: not by another screen of the same account. */
export const openedBy = (id, sid) => { const c = validCarId(id) && cars.get(id); return !!(c && sid && c.screens.size && c.sid === sid && [...c.screens].every(r => r.sid === sid)); };
/** A one-player service was taken from this screen (lib/players.js): the screens following it stop with that reason, not "stopped". */
export function markMoved(carId, d) { const c = validCarId(carId) && cars.get(carId); if (c) c.moved = { ...d, at: Date.now() }; }
export const toScreens = (carId, event, data) => broadcast(carId, 'screens', event, data);
export function watchTarget(carId, uid) {
  const c = cars.get(carId);
  if (!c || !c.screens.size || !c.who || String(c.who.uid) !== String(uid)) return null;
  const lid = c.follows && playingVideo(cars.get(c.follows)) ? c.follows : carId;
  return { lead: lid, state: cars.get(lid).state || {} };
}

// ---- Screens: a name each, and which screens may follow which ---------------------------------------------
// Kept for each screen (config.screens, by its id): its person, its name (from its browser until it is renamed in
// Settings → Display: `auto`), whether it is a main screen or a following one, when it was last on, and on a main
// screen the screens that have followed it (`followers`): what each may do there (its level) and whether it may follow
// (`allowed`: asked once and allowed, on any network, remembered until removed). Forgotten after 180 days unused.
const SCREEN_KEEP_MS = 180 * 864e5;
const screensAll = () => ((config.get() || {}).screens) || {};
const recOf = (id) => screensAll()[id] || null;
function putRec(id, fn) {
  if (!config.get()) return;
  const all = { ...screensAll() }, now = Date.now();
  const was = all[id] || {};
  const next = fn({ ...was, followers: { ...(was.followers || {}) } });
  if (next) all[id] = next; else delete all[id];
  for (const [k, v] of Object.entries(all)) if (now - (v.seen || 0) > SCREEN_KEEP_MS) delete all[k];
  config.update({ screens: all });
}
const isTeslaUa = (ua) => /Tesla|QtCarBrowser/i.test(ua) || (/X11/.test(ua) && /Linux/.test(ua) && !/Android/i.test(ua)); // (as public/app.js tells: a Tesla doesn't say which model)
/** A screen's name from its browser: "Tesla" for the vehicle's main screen, "Tesla rear" for its following one, else the device's. */
export function screenName(ua, touch, following) {
  ua = String(ua || '');
  if (isTeslaUa(ua)) return following ? 'Tesla rear' : 'Tesla';
  if (/iPhone|iPad|Android/.test(ua) || (/Macintosh/.test(ua) && touch)) return deviceName(ua, touch);
  if (/CrOS/.test(ua)) return 'Chromebook';
  if (/Macintosh/.test(ua)) return 'Mac';
  if (/Windows/.test(ua)) return 'Windows';
  return deviceName(ua, touch);
}
// A screen opening: its person, its role and its name are kept (written when something changed, or once a day).
function seeScreen(carId, info) {
  const c = cars.get(carId);
  if (!c || !c.who || !config.get()) return;
  const r = recOf(carId) || {}, role = c.rear ? 'following' : 'main';
  let name = r.name;
  if (!name || (r.auto && r.role !== role)) {
    // (Numbered past the person's other screens and their watch-along devices, so no two followers of a main screen share a
    // name: "iPad", "iPad 2". A device of this same browser is this screen: its name isn't counted.)
    const base = screenName(info.ua, info.touch, c.rear), taken = new Set([...Object.entries(screensAll()).filter(([id, v]) => id !== carId && v.uid === c.who.uid).map(([, v]) => v.name), ...watchHooks.names(c.who.uid, carId)]);
    name = base; for (let n = 2; taken.has(name); n++) name = `${base} ${n}`;
  }
  if (r.uid === c.who.uid && r.name === name && r.role === role && Date.now() - (r.seen || 0) < 864e5) return;
  putRec(carId, (x) => ({ ...x, uid: c.who.uid, name, auto: r.name === name ? (r.auto !== false) : true, role, seen: Date.now() }));
}
export const nameOf = (id) => (recOf(id) && recOf(id).name) || 'Screen';
/** A person's screens and their names (lib/watch.js numbers its devices past them). */
export const screenNamesOf = (uid) => Object.entries(screensAll()).filter(([, v]) => v.uid === String(uid) && v.name).map(([id, v]) => ({ id, name: v.name }));
/** The screens on main screen `lead`'s list of followers (following it now, or allowed to), and their names: lib/watch.js
 * numbers the devices joined there past them, so the list never shows two of one name. */
export function followerNamesOf(lead) {
  const r = recOf(lead) || {}, l = cars.get(lead), lu = (l && l.who && l.who.uid) || r.uid;
  return [...new Set([...Object.keys(r.followers || {}), ...followersOf(lead)])].filter(fid => fid !== lead && recOf(fid) && recOf(fid).name && (!lu || recOf(fid).uid === lu)).map(fid => ({ id: fid, name: recOf(fid).name }));
}
/** A name as a person typed it, for a screen or a device: no control characters or angle brackets, at most 30 characters. */
export function cleanName(name) {
  const clean = String(name || '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 30).trim();
  if (!clean) throw Object.assign(new Error('Enter a name'), { status: 400 });
  return clean;
}
/** This screen's name, as its person chose it (Settings → Display, or its main screen's list of followers). */
export function setScreenName(carId, name) {
  const clean = cleanName(name);
  const c = cars.get(carId);
  putRec(carId, (x) => ({ ...x, uid: (c && c.who && c.who.uid) || x.uid, name: clean, auto: false, seen: Date.now() }));
  broadcast(carId, 'screens', 'me', { name: clean });
  // The screens that show it hear: its main screens (their lists), and the screens following it (its name on their controls).
  const uid = (c && c.who && c.who.uid) || (recOf(carId) || {}).uid;
  for (const [id, o] of cars) if (o.screens.size && o.who && uid && o.who.uid === uid && id !== carId) { o.offer = ''; if (followersOf(id).length) broadcast(id, 'screens', 'followers', followersNow(id)); if (o.follows === carId) broadcast(id, 'screens', 'level', leadInfo(carId, id)); }
  relink(uid);
  try { watchHooks.renamed(uid); } catch {} // (a device of the same browser takes the name; an unrenamed one it now matches is numbered)
  return clean;
}

// ---- Following: a following screen shows what a main screen plays ------------------------------------------------
// A following screen (`rear`: its person said so, Settings → Display or when asked) follows, while it isn't playing
// anything of its own, a main screen of the same account that is playing, once that main screen has allowed it. It asks
// first, from any network, and the main screen must allow it (a hold, on the main screen): it is remembered from then on,
// until it is removed there (one rule, and a shared network isn't consent). Until
// allowed it gets nothing of that screen's stream, picture or state; it may see only the title, its poster and a still,
// to choose (mainsFor, mayPeek). The network (the same address; for IPv6 the same /64, as each device in the vehicle may
// have its own) grants nothing: it is shown ("This network"), picks which main screen to follow when several may, and
// keys the wait after a refusal. It shows the main screen's stream from the server's splitter
// (lib/mirror.js), silent, in step with the main screen's clock. When the main screen stops playing, a following screen
// stops with it (and is offered to keep watching on its own: public/follow.js); it follows again on the next thing the
// main screen plays. "Stop" on the main screen, or "Just this screen" on the following one, keeps it on its own until that
// title ends. Only what is played is followed: the main screen's pages, menus and picture-in-picture stay its own.
const STOP_GRACE_MS = 1500;
// A multi-view is followed as any video (2026-12-15): its following screens and watch-along devices show its tiles, the
// tile heard heard (public/mvmirror.js), from the view's own stream and state (server.js /api/car/mirror and
// /api/car/mirror/view, /api/watch/view). Its report is the tile heard's, as if that alone played (public/phones.js carState),
// so the phones, and Control's commands from anyone, act on that tile.
let starts = 0; // (counts up as screens start playing: `started`, which one was last)
const playingVideo = (c) => !!c && c.screens.size > 0 && c.state && (c.state.view === 'player' || (c.state.view === 'game' && c.state.kind !== 'gfn') || c.state.view === 'music'); // (a game too, except GeForce NOW's, which never passes through the server; and music: its title and place, and its sound from the splitter for a screen that turns its sound on)
export const followersOf = (lead) => [...cars.entries()].filter(([, c]) => c.follows === lead && c.screens.size).map(([id]) => id);
export const leadOf = (carId) => (validCarId(carId) && cars.get(carId) && cars.get(carId).follows) || null;
const sameNet = (a, b) => !!(a && b && a.ip && b.ip && net(a.ip) === net(b.ip));
const sameAccount = (a, b) => !!(a && b && a.who && b.who && a.who.uid === b.who.uid);
// Another screen of the same vehicle (two Tesla browsers of one person on one network) plays a game. A controller paired to
// the vehicle reaches both pages, and it is the game's: this one leaves it alone (public/app.js initNav).
function gameBeside(id) {
  const c = cars.get(id);
  return !!c && !!c.tesla && [...cars.entries()].some(([oid, o]) => oid !== id && o.tesla && o.screens.size > 0 && sameAccount(o, c) && sameNet(o, c) && !!o.state && o.state.view === 'game');
}
const isMain = (c) => !!c && c.screens.size > 0 && !c.rear && !c.follows;
/** Whether screen `fid` may follow (and act on) main screen `lead` now: the same account, and allowed there (on any network). */
export function mayFollow(lead, fid) {
  const l = cars.get(lead), f = cars.get(fid);
  if (!l || !f || lead === fid || !sameAccount(l, f)) return false;
  const e = ((recOf(lead) || {}).followers || {})[fid];
  return !!(e && e.allowed);
}
// A screen kept on a main screen's list but never allowed: it followed there on the same network before following needed
// allowing (before 2026-12-10). It isn't let through; it asks once by itself (offerInfo `known`, public/follow.js).
const followedBefore = (lead, fid) => { const e = ((recOf(lead) || {}).followers || {})[fid]; return !!e && !e.allowed; };
const asksFirst = (lead, fid) => !mayFollow(lead, fid);
/** Whether screen `fid` may see a still of what `lead` plays (the picker): any main screen of its own account that is on.
 * Following it (its stream, sound, place and commands) still needs mayFollow. */
export function mayPeek(lead, fid) {
  const l = cars.get(lead), f = cars.get(fid);
  return !!(l && f && lead !== fid && isMain(l) && f.screens.size && sameAccount(l, f));
}

// What a following screen may do on a main screen: 'watch' (its own brightness, subtitles and sound), 'control' (also play,
// pause, seek and stop the main screen, and play its game with its controller) or 'choose' (also pick what plays for
// everyone: films, music and games; and add to Up Next). Set for each following screen, on the main screen (its player's
// menu, Settings → Devices); checked by the server on every command (fromRear). A screen's first level is its person's
// level from before levels were per screen (config.rearLevels), else Watch.
export const REAR_LEVELS = ['watch', 'control', 'choose'];
const keyOf = (w) => !w ? '' : w.role === 'friend' ? (w.profile ? `f:${w.uid}:${w.profile}` : `f:${w.uid}`) : (w.profile ? `owner:${w.profile}` : 'owner');
export const rearLevel = (w) => { const v = ((config.get() || {}).rearLevels || {})[keyOf(w)]; return REAR_LEVELS.includes(v) ? v : 'watch'; };
export function levelOf(lead, fid) {
  const e = ((recOf(lead) || {}).followers || {})[fid];
  if (e && REAR_LEVELS.includes(e.level)) return e.level;
  return rearLevel(cars.get(lead) && cars.get(lead).who);
}
// A screen allowed to follow is kept on its main screen's list, with its level.
function keepFollower(lead, fid, extra = {}) {
  const r = recOf(lead), e = ((r || {}).followers || {})[fid];
  if (e && Object.keys(extra).every(k => e[k] === extra[k]) && Date.now() - (e.at || 0) < 864e5) return;
  putRec(lead, (x) => ({ ...x, followers: { ...x.followers, [fid]: { level: levelOf(lead, fid), allowed: false, ...(e || {}), ...extra, at: Date.now() } } }));
}
// Told when a following screen's level changes (lib/mirror.js: one that drops below Control gives back the game it holds).
const levelHooks = new Set();
/** fn(lead, fid, level) on every level change; answers a function that stops it. */
export function onLevel(fn) { levelHooks.add(fn); return () => levelHooks.delete(fn); }
/** The main screen sets what one of its following screens may do. */
export function setFollowerLevel(lead, fid, level) {
  if (!REAR_LEVELS.includes(level)) throw Object.assign(new Error('Unknown level'), { status: 400 });
  if (!followerKnown(lead, fid)) throw Object.assign(new Error('That screen isn’t joined to this one.'), { status: 404 });
  keepFollower(lead, fid, { level });
  for (const fn of levelHooks) { try { fn(lead, fid, level); } catch {} }
  if (level !== 'choose') endChooser(`s:${fid}`); // (browsing to choose ends with Choose)
  const f = cars.get(fid);
  if (f && f.screens.size && frontOf(fid) === lead) { broadcast(fid, 'screens', 'level', leadInfo(lead, fid)); f.offer = ''; }
  if (followersOf(lead).length) broadcast(lead, 'screens', 'followers', followersNow(lead));
  const l = cars.get(lead); relink(l && l.who && l.who.uid);
  return level;
}
const followerKnown = (lead, fid) => !!(((recOf(lead) || {}).followers || {})[fid]) || (cars.get(fid) && cars.get(fid).follows === lead);
// One of this main screen's own followers: known there, and the same person's (the lists show no other).
function ownFollower(lead, fid) {
  const l = cars.get(lead), lu = (l && l.who && l.who.uid) || (recOf(lead) || {}).uid, f = cars.get(fid), fu = (f && f.who && f.who.uid) || (recOf(fid) || {}).uid;
  if (lead === fid || !followerKnown(lead, fid) || !lu || String(fu) !== String(lu)) throw Object.assign(new Error('That screen isn’t joined to this one.'), { status: 404 });
  return f;
}
/** "Which one is that?": the main screen points at one of its following screens, which shows its name for a moment
 * (public/follow.js pointed). Only while it is on. */
export function pointAt(lead, fid) {
  const f = ownFollower(lead, fid);
  if (!f || !f.screens.size) throw Object.assign(new Error(`${nameOf(fid)} isn’t on.`), { status: 409, code: 'NOT_ON' });
  broadcast(fid, 'screens', 'point', { name: nameOf(fid) });
}
/** The main screen renames one of its following screens (as Settings → Display there would). */
export function renameFollower(lead, fid, name) {
  ownFollower(lead, fid);
  return setScreenName(fid, name);
}
// What a following screen is told of the main screen it follows or may act on: its name and this screen's level there.
const leadInfo = (lead, fid) => ({ level: levelOf(lead, fid), name: nameOf(lead), id: lead });

// The main screen's view of its following screens now (its player's menu): each one's name, level and network. One whose
// page dropped while following stays DROP_MS, `off` (its initial greys in the player's tools), then goes; back, it is on.
const DROP_MS = 30e3;
const dropped = new Map(); // lead -> Map(fid -> when its page dropped)
function droppedFrom(lead, fid) {
  const m = dropped.get(lead) || new Map();
  m.set(fid, Date.now()); dropped.set(lead, m);
  const t = setTimeout(() => tellFollowers(lead), DROP_MS + 50); t.unref?.();
}
function followersNow(lead) {
  const l = cars.get(lead), now = followersOf(lead), list = now.map(fid => ({ id: fid, name: nameOf(fid), level: levelOf(lead, fid), near: sameNet(l, cars.get(fid)) }));
  const m = dropped.get(lead);
  if (m) for (const [fid, at] of [...m]) {
    if (Date.now() - at >= DROP_MS || now.includes(fid) || !followerKnown(lead, fid)) { m.delete(fid); continue; }
    list.push({ id: fid, name: nameOf(fid), level: levelOf(lead, fid), near: false, off: true });
  }
  if (m && !m.size) dropped.delete(lead);
  return { count: now.length, list };
}
function tellFollowers(lead) { if (cars.has(lead)) broadcast(lead, 'screens', 'followers', followersNow(lead)); }

// The streams a following screen is reading from its main screen (lib/mirror.js serves them; the game's watch socket
// too): cut at once when it stops following, or is removed. server.js registers each (holdStream).
const streams = new Map(); // fid -> Set(close)
export function holdStream(fid, close) {
  if (!streams.has(fid)) streams.set(fid, new Set());
  const s = streams.get(fid);
  s.add(close);
  return () => { s.delete(close); if (!s.size && streams.get(fid) === s) streams.delete(fid); };
}
function endStreams(fid) { const s = streams.get(fid); streams.delete(fid); if (s) for (const close of s) { try { close(); } catch {} } }

// A following screen on its own is told about the main screens it could follow (for asking by itself and the picker):
// which one it would follow, what that one is playing, whether it asks first (and whether it followed there before
// following needed allowing: `known`, it asks once by itself), this screen's level there, and how many main screens of
// its account are on (more than one: it may choose, public/follow.js).
function offer(id, info) {
  const c = cars.get(id);
  const json = JSON.stringify(info);
  if (!c || c.offer === json) return;
  c.offer = json;
  broadcast(id, 'screens', 'front', info);
}
function offerInfo(fid, mains) {
  const c = cars.get(fid);
  const pick = c.pick && mains.find(([lid]) => lid === c.pick);
  const near = mains.filter(([, l]) => sameNet(l, c)), allowed = mains.filter(([lid]) => mayFollow(lid, fid));
  const one = pick || (near.length === 1 ? near[0] : !near.length && allowed.length === 1 ? allowed[0] : mains.length === 1 ? mains[0] : null);
  if (!one) return { present: false, title: '', level: 'watch', count: mains.length };
  const [lid, l] = one, asks = asksFirst(lid, fid);
  return { present: !asks, id: lid, name: nameOf(lid), asks, known: asks && followedBefore(lid, fid), title: playingVideo(l) ? l.state.title || 'Video' : '', level: asks ? 'watch' : levelOf(lid, fid), count: mains.length };
}
function setFollow(id, lead, why = '') {
  const c = cars.get(id);
  if (!c || c.follows === lead) return;
  const was = c.follows;
  c.follows = lead;
  endStreams(id); // (what it was reading of the main screen before is cut now: it asks again of the one it follows)
  if (lead) { keepFollower(lead, id); offer(id, { present: true, id: lead, name: nameOf(lead), asks: false, title: '', level: levelOf(lead, id), count: 0 }); }
  // Stopping with it: why, and what it was showing and where, so it may keep watching on its own (public/follow.js).
  const lp = was && cars.get(was) && cars.get(was).lastPlay;
  const item = !lead && lp && (why === 'stopped' || why === 'off') ? { sk: lp.sk, id: lp.id, title: lp.title, t: Math.max(0, lp.time + (lp.playing ? (Date.now() - lp.at) / 1000 : 0)) } : null;
  const moved = why === 'moved' && was && cars.get(was) ? cars.get(was).moved : null; // (its main screen's player went to another screen: said as such)
  broadcast(id, 'screens', 'follow', lead ? { lead, state: cars.get(lead).state, ...leadInfo(lead, id) } : { lead: null, why, name: was ? nameOf(was) : '', item, ...(moved ? { moved: { svc: moved.svc, to: moved.to, title: moved.title, signin: moved.signin, instead: moved.instead } } : {}) });
  if (was) tellFollowers(was);
  if (lead) tellFollowers(lead);
  recheckScreenChooser(id); // (browsing to choose for the main screen it no longer acts on ends)
  watchHooks.changed(id);
}

function relink(uid) {
  if (!uid) return;
  const mine = [...cars.entries()].filter(([, c]) => c.who && c.who.uid === uid && c.screens.size);
  for (const [id, c] of mine) { const on = gameBeside(id); if (on !== !!c.beside) { c.beside = on; broadcast(id, 'screens', 'gaming', { on }); } }
  for (const [id, c] of mine) {
    if (c.optOut && !playingVideo(cars.get(c.optOut))) c.optOut = null; // (the main screen's title ended: next time it follows again)
    if (c.follows) {
      const l = cars.get(c.follows);
      if (playingVideo(l) && mayFollow(c.follows, id)) continue;
      if (l && l.screens.size && l.stoppedAt && Date.now() - l.stoppedAt < STOP_GRACE_MS && mayFollow(c.follows, id)) continue; // (between two titles: not a stop yet)
      setFollow(id, null, !l || !l.screens.size ? 'off' : !mayFollow(c.follows, id) ? 'removed' : l.moved && Date.now() - l.moved.at < 10e3 ? 'moved' : 'stopped');
    }
    if (!c.rear) continue;
    const mains = mine.filter(([lid, l]) => lid !== id && isMain(l));
    const leads = mains.filter(([lid, l]) => playingVideo(l) && mayFollow(lid, id) && c.optOut !== lid);
    let lead = null;
    if (c.pick) lead = (leads.find(([lid]) => lid === c.pick) || [])[0] || null; // (it chose one: that one only)
    else { const near = leads.filter(([, l]) => sameNet(l, c)); lead = near.length === 1 ? near[0][0] : !near.length && leads.length === 1 ? leads[0][0] : null; } // (of those it is allowed to follow: the one on its own network; else the only one)
    if (lead && c.state && (c.state.view === 'browse' || c.force || c.picked)) { c.picked = false; setFollow(id, lead); continue; } // (not while it plays its own, unless asked or it picked what the main screen plays)
    offer(id, offerInfo(id, mains)); // (on its own: the picker, and whether it can play things for everyone)
  }
  for (const [id, c] of mine) tellMains(id, c, mine);
}
// Every screen hears which other main screens of its account are on and what each plays (the top bar's Join button:
// public/join.js), and which one it has joined: the one it follows, or would as soon as that one plays.
function tellMains(id, c, mine) {
  const mains = mine.filter(([lid, l]) => lid !== id && l.screens.size && isMain(l));
  const one = c.rear && !c.follows ? offerInfo(id, mains) : null;
  const info = { list: mains.map(([lid, l]) => ({ id: lid, name: nameOf(lid), title: playingVideo(l) ? String(l.state.title || 'Video').slice(0, 200) : '' })), joined: c.follows || (one && one.present && !one.title && c.optOut !== one.id ? one.id : null) };
  const json = JSON.stringify(info);
  if (c.mainsSaid === json) return;
  c.mainsSaid = json;
  broadcast(id, 'screens', 'mains', info);
}

export const _relink = (uid) => relink(uid);
export const _followersNow = (lead) => followersNow(lead); // (for the tests: a dropped follower's place in the list) // (for the tests: time moved on past STOP_GRACE_MS)

/** The following screen chose to be on its own (`own`), or to follow again: `lead`, a main screen it chose (the picker). */
export function setOnItsOwn(carId, own, lead) {
  const c = cars.get(carId);
  if (!c) return;
  if (own) { if (c.follows) { c.optOut = c.follows; setFollow(carId, null, 'own'); relink(c.who && c.who.uid); } return; } // (relink: it hears what it could join)
  if (lead !== undefined && lead !== null && lead !== '') {
    const l = cars.get(String(lead));
    if (!validCarId(lead) || !l || !sameAccount(l, c) || !isMain(l)) throw Object.assign(new Error('That screen isn’t on.'), { status: 404, code: 'NO_MAIN' });
    if (!c.rear) throw Object.assign(new Error('This is a main screen.'), { status: 409, code: 'NOT_FOLLOWING_SCREEN' });
    if (asksFirst(String(lead), carId)) throw Object.assign(new Error('Ask first.'), { status: 403, code: 'ASK_FIRST' });
    c.pick = String(lead);
    if (c.follows && c.follows !== c.pick) setFollow(carId, null, 'own');
  }
  c.optOut = null; c.force = true; relink(c.who && c.who.uid); c.force = false; // (asked for: even over what it plays itself)
}

/** The main screens a following screen may choose from (the picker): each one's name, whether it is on this network,
 * whether following it asks first, and what it plays (title, poster, and for one it may follow, whether a still can be had). */
export function mainsFor(fid) {
  const c = cars.get(fid);
  if (!c || !c.who) return [];
  return [...cars.entries()].filter(([lid, l]) => lid !== fid && isMain(l) && sameAccount(l, c)).sort(([, a], [, b]) => (playingVideo(b) ? b.started || 1 : 0) - (playingVideo(a) ? a.started || 1 : 0)).map(([lid, l]) => {
    const s = l.state || {}, playing = playingVideo(l);
    const thumb = typeof s.thumb === 'string' && okThumb(s.thumb) ? s.thumb : typeof s.cover === 'string' && okThumb(s.cover) ? s.cover : '';
    const wide = s.view === 'music' ? s.hero || s.cover : s.art, live = !!s.live, len = live ? 0 : Number(s.duration) || 0; // (its wide picture: none, and the asking screen gets a still)
    return { id: lid, name: nameOf(lid), near: sameNet(l, c), asks: asksFirst(lid, fid), following: c.follows === lid, picked: c.pick === lid,
      playing, view: playing ? s.view : '', kind: s.view === 'game' ? s.kind || '' : '', title: playing ? String(s.title || '').slice(0, 200) : '', sub: playing ? String(s.view === 'music' ? s.artist || '' : s.sub || '').slice(0, 200) : '', thumb: playing ? thumb : '', art: playing && typeof wide === 'string' && okThumb(wide) ? wide : '',
      live: playing && live, paused: playing && s.state === 'paused', left: playing && s.view === 'player' && len > 0 ? Math.max(0, Math.round(len - (Number(s.time) || 0))) : null,
      pct: playing && Number(s.duration) > 0 ? Math.max(0, Math.min(100, Math.round((Number(s.time) || 0) / Number(s.duration) * 1000) / 10)) : null };
  }).sort((a, b) => (b.playing - a.playing) || (a.playing ? 0 : (b.near - a.near) || a.name.localeCompare(b.name, undefined, { numeric: true }))); // (those that play, the last to start first; then the others by name)
}

// ---- Asking to follow -------------------------------------------------------------------------------------------------
// A following screen asks, on any network; the main screen's person allows it (a hold) or not. One ask at a time
// for each screen; it waits two minutes for an answer. A refusal (and "Not now") makes that screen, and its network,
// wait before asking that main screen again: a minute, doubling with each refusal, up to an hour; the count is forgotten
// a day after the last one. Kept in memory: a restart forgets the waits, never an allowance. A refused screen that had
// followed there before following needed allowing (followedBefore) leaves the list: it isn't asked for by itself again.
const ASK_MS = 2 * 60e3, WAIT0 = 60e3, WAIT_MAX = 3600e3, WAIT_FORGET = 864e5, ASKS_MAX = 5;
const asks = new Map(); // lead -> Map(fid -> {at, ip, timer})
const waits = new Map(); // `${lead}|f:${fid}` or `${lead}|n:${network}` -> {n, until, at}
const asksTo = (lead) => asks.get(lead) || new Map();
const askInfo = (lead, fid) => ({ id: fid, name: nameOf(fid), near: sameNet(cars.get(lead), cars.get(fid)) });
const waitKeys = (lead, fid, ip) => [`${lead}|f:${fid}`, `${lead}|n:${net(ip)}`];
/** When `fid` (at `ip`) may next ask `lead` (ms; 0: now). */
export function askWait(lead, fid, ip) {
  const now = Date.now();
  let until = 0;
  for (const k of waitKeys(lead, fid, ip)) { const w = waits.get(k); if (w && now - w.at > WAIT_FORGET) waits.delete(k); else if (w) until = Math.max(until, w.until); }
  return until > now ? until : 0;
}
export function askToFollow(fid, lead, ip) {
  const f = cars.get(fid), l = cars.get(String(lead || ''));
  if (!f || !f.screens.size || !f.rear) throw Object.assign(new Error('Only a joined screen can ask.'), { status: 409, code: 'NOT_FOLLOWING_SCREEN' });
  if (!validCarId(lead) || !l || !isMain(l) || !sameAccount(l, f)) throw Object.assign(new Error('That screen isn’t on.'), { status: 404, code: 'NO_MAIN' });
  if (mayFollow(lead, fid)) return { allowed: true };
  const until = askWait(lead, fid, ip || f.ip);
  if (until) throw Object.assign(new Error('Not yet.'), { status: 429, code: 'ASK_WAIT', until });
  const m = asks.get(lead) || new Map();
  if (!m.has(fid) && m.size >= ASKS_MAX) throw Object.assign(new Error('Not yet.'), { status: 429, code: 'ASK_WAIT', until: Date.now() + WAIT0 });
  const was = m.get(fid);
  if (was) clearTimeout(was.timer);
  const a = { at: Date.now(), ip: ip || f.ip, timer: setTimeout(() => endAsk(lead, fid, 'timeout'), ASK_MS) };
  a.timer.unref?.();
  m.set(fid, a); asks.set(lead, m);
  broadcast(lead, 'screens', 'followask', askInfo(lead, fid));
  return { asked: true, until: a.at + ASK_MS };
}
function endAsk(lead, fid, result, extra = {}) {
  const m = asks.get(lead), a = m && m.get(fid);
  if (!a) return null;
  clearTimeout(a.timer); m.delete(fid); if (!m.size) asks.delete(lead);
  broadcast(lead, 'screens', 'followasked', { id: fid, result });
  broadcast(fid, 'screens', 'askanswer', { lead, name: nameOf(lead), result, ...extra });
  return a;
}
/** The main screen's answer. `allow`: it may follow, from any network, until removed. */
export function answerAsk(lead, fid, allow) {
  const m = asks.get(lead), a = m && m.get(fid);
  if (!a) throw Object.assign(new Error('That screen isn’t asking any more.'), { status: 404, code: 'NO_ASK' });
  if (allow) {
    keepFollower(lead, fid, { allowed: true });
    endAsk(lead, fid, 'allowed');
    const f = cars.get(fid);
    if (f) { f.pick = lead; f.optOut = null; f.force = true; relink(f.who && f.who.uid); f.force = false; }
    return { allowed: true };
  }
  const now = Date.now();
  let until = 0;
  for (const k of waitKeys(lead, fid, a.ip)) {
    const w = waits.get(k), n = w && now - w.at < WAIT_FORGET ? w.n + 1 : 1;
    const u = now + Math.min(WAIT_MAX, WAIT0 * 2 ** (n - 1));
    waits.set(k, { n, until: u, at: now });
    until = Math.max(until, u);
  }
  if (followedBefore(lead, fid)) putRec(lead, (x) => { delete x.followers[fid]; return x; });
  endAsk(lead, fid, 'refused', { until });
  return { allowed: false, until };
}
/** The asking screen gave up. */
export function cancelAsk(fid, lead) { endAsk(String(lead || ''), fid, 'cancelled'); }
// A screen goes off: its asks go, and asks to it are answered "no answer" (not a refusal).
function dropAsksOf(id) {
  for (const [lead, m] of [...asks]) if (m.has(id)) endAsk(lead, id, 'cancelled');
  for (const [fid] of [...asksTo(id)]) endAsk(id, fid, 'timeout');
}
export const asksOf = (lead) => [...asksTo(lead)].map(([fid]) => askInfo(lead, fid));

/** The main screen's following screens, for Settings → Devices: every screen it remembers, each with its name, level,
 * whether it is allowed (not: it followed before following needed allowing, and asks first), and now: on or off,
 * following or on its own, on this network or another. */
export function followersList(lead) {
  const l = cars.get(lead), r = recOf(lead) || {}, out = [];
  const ids = new Set([...Object.keys(r.followers || {}), ...followersOf(lead)]);
  for (const fid of ids) {
    const e = (r.followers || {})[fid] || {}, f = cars.get(fid), on = !!(f && f.screens.size && sameAccount(f, l));
    if (f && f.who && l && l.who && f.who.uid !== l.who.uid) continue;
    out.push({ id: fid, name: nameOf(fid), level: levelOf(lead, fid), allowed: !!e.allowed, on, following: on && f.follows === lead, near: on && sameNet(l, f), seen: (recOf(fid) || {}).seen || e.at || 0 });
  }
  return out.sort((a, b) => (b.on - a.on) || (b.following - a.following) || a.name.localeCompare(b.name));
}
/** Remove a following screen from a main screen: its allowance and level go, and if it is following, its stream is cut
 * now. It must ask again, from any network. (Stop instead puts one on its own only until this title ends.) */
export function removeFollower(lead, fid) {
  if (!followerKnown(lead, fid)) return false;
  putRec(lead, (x) => { delete x.followers[fid]; return x; });
  endChooser(`s:${fid}`);
  const f = cars.get(fid);
  if (f && f.follows === lead) setFollow(fid, null, 'removed');
  if (f && f.pick === lead) f.pick = null;
  const l = cars.get(lead); relink(l && l.who && l.who.uid);
  tellFollowers(lead);
  return true;
}
// A screen signed out: it goes from every list, and its own list goes.
function forgetScreen(id) {
  if (!config.get() || !screensAll()[id] && !Object.values(screensAll()).some(v => v.followers && v.followers[id])) return;
  const all = { ...screensAll() };
  delete all[id];
  for (const [k, v] of Object.entries(all)) if (v.followers && v.followers[id]) { const f = { ...v.followers }; delete f[id]; all[k] = { ...v, followers: f }; }
  config.update({ screens: all });
}

/** A following screen (opened with the rear link) is showing its sign-in code: the screens of the
 * same network hear of it, to sign it in as themselves (POST /api/car/rear-signin). */
export function askRearSignin(ip, d) {
  for (const [id, c] of cars) if (c.screens.size && !c.rear && c.who && c.ip && net(c.ip) === net(ip)) broadcast(id, 'screens', 'rearsignin', d);
}
/** The main screen a following screen acts on: the one it follows, else the one it chose, else of the main screens it
 * is allowed to follow, the one on its network (or, with none there, the only one). */
export function frontOf(rearId) {
  const c = cars.get(rearId);
  if (!c || !c.rear || !c.who) return null;
  if (c.follows) return c.follows;
  const mains = [...cars.entries()].filter(([lid, l]) => lid !== rearId && isMain(l) && sameAccount(l, c) && mayFollow(lid, rearId));
  if (c.pick) return mains.some(([lid]) => lid === c.pick) ? c.pick : null;
  const near = mains.filter(([, l]) => sameNet(l, c));
  return near.length === 1 ? near[0][0] : !near.length && mains.length === 1 ? mains[0][0] : null;
}
const AT = {
  control: ['toggle', 'pause', 'resume', 'seek', 'skip', 'stop', 'hear', 'mtoggle', 'mnext', 'mprev', 'mseek', 'mstop'], // (hear: which tile of a multi-view is heard, for everyone)
  choose: ['play', 'music', 'mlist', 'mqueue', 'game', 'queue'],
};
// A command's type, as sent: a string, or the command is refused (400). (Made a string, ["play"] passed as "play".)
const typeOf = (body) => { const t = body && typeof body === 'object' ? body.type : undefined; if (typeof t !== 'string') throw Object.assign(new Error('Unknown command'), { status: 400 }); return t; };
/** A command from a following screen to its main screen, if the main screen allows that screen it. Returns the main screen. */
export function fromRear(rearId, body) {
  const front = frontOf(rearId);
  if (!front || !screenOnline(front)) throw Object.assign(new Error('The main screen isn’t on.'), { status: 409, code: 'NO_FRONT' });
  const level = levelOf(front, rearId), type = typeOf(body);
  const ok = AT.control.includes(type) ? level !== 'watch' : AT.choose.includes(type) ? level === 'choose' : false;
  if (!ok) throw Object.assign(new Error(`${nameOf(front)} has the controls.`), { status: 403, code: 'REAR_LOCKED' });
  if (type === 'stop' && body && body.view) stopsWhatItShows(rearId, front, body);
  if (type === 'queue') { queueOp(front, null, { ...body, op: 'add' }); return front; }
  command(front, body);
  // It picked a film or a game for everyone: it follows the main screen as that starts.
  if (type === 'play' || type === 'game') { const r = cars.get(rearId); r.optOut = null; r.picked = true; }
  if (type === 'play' || type === 'game' || type === 'music' || type === 'mlist') tellChosen(front, nameOf(rearId)); // (the main screen says who chose: "iPad chose …", with Undo)
  return front;
}
// A follower chose what plays on main screen `lead`: the main screen says who ("iPad chose …", with Undo: public/playback.js),
// and so do the others that follow it (its following screens, its watch-along devices, and a follower browsing to choose:
// public/guest.js), so two choosers each know whose pick is playing. The later pick wins.
function tellChosen(lead, by) {
  broadcast(lead, 'screens', 'chosen', { by });
  for (const f of followersOf(lead)) broadcast(f, 'screens', 'chosenby', { by });
  broadcast(lead, 'remotes', 'chosen', { by });
  try { watchHooks.chosen(lead, by); } catch {}
}

/** A command from a watch-along device (lib/watch.js command) to the main screen it watches, at its level there: at
 * Control (and Choose), Control's commands (as fromRear's), for a film or music on that screen; nothing at Watch. (Choose's
 * picks come by the phone remote's routes, as a chooser: CHOOSER below.) */
export function fromWatcher(lead, level, body) {
  if (!screenOnline(lead)) throw Object.assign(new Error('The main screen isn’t on.'), { status: 409, code: 'NO_FRONT' });
  const type = typeOf(body), view = (cars.get(lead).state || {}).view;
  if ((level !== 'control' && level !== 'choose') || !AT.control.includes(type) || (view !== 'player' && view !== 'music')) throw Object.assign(new Error(`${nameOf(lead)} has the controls.`), { status: 403, code: 'REAR_LOCKED' });
  command(lead, body);
}

// "Stop for everyone" names what the following screen shows (public/follow.js stopForAll), and only that is stopped. A screen
// still showing what its main screen has already stopped or moved on from (it missed being told: a dropped connection) stops
// nothing there: it is told what is so, and closes (nothing plays, or it isn't following), or catches up (another title).
// A screen not following any more that shows what the main screen still plays stops it, and closes too.
function stopsWhatItShows(rearId, front, b) {
  const r = cars.get(rearId), l = cars.get(front), s = (l && l.state) || {}, playing = playingVideo(l);
  const same = playing && s.view === b.view && (s.view !== 'player' || (s.sk === b.sk && String(s.id) === String(b.id))) && (s.view !== 'game' || s.kind === b.kind);
  if (r.follows !== front) broadcast(rearId, 'screens', 'follow', { lead: null, why: '', name: nameOf(front) });
  else if (!playing) setFollow(rearId, null, 'own');
  else if (!same) broadcast(rearId, 'screens', 'lead', s);
  if (!playing) throw Object.assign(new Error(`${nameOf(front)} isn’t playing anything.`), { status: 409, code: 'NOT_PLAYING' });
  if (!same) throw Object.assign(new Error(`${nameOf(front)} is playing ${s.title ? String(s.title).slice(0, 80) : 'something else'} now.`), { status: 409, code: 'OTHER_TITLE' });
}

/** "Stop" on the main screen: its following screens (or one of them, `fid`) are on their own until its title ends. */
export function stopFollowers(lead, fid) {
  const all = followersOf(lead).filter(id => !fid || id === fid);
  for (const id of all) { cars.get(id).optOut = lead; setFollow(id, null, 'own'); }
  if (all.length) { const w = cars.get(lead).who; relink(w && w.uid); }
}

/** The vehicles with a screen open now: [{id, who, state}]. */
export const online = () => [...cars.entries()].filter(([, c]) => c.screens.size).map(([id, c]) => ({ id, who: c.who || null, state: c.state || {} }));
export function screenOnline(carId) { const c = cars.get(carId); return !!(c && c.screens.size); }
export function stateOf(carId) { const c = cars.get(carId); return c && c.screens.size ? c.state : { view: 'offline' }; }

// ---- Commands -------------------------------------------------------------------------

const COMMANDS = {
  play: (b) => okSk(b.sk) && typeof b.id === 'string' && b.id.length < 200 && (b.list === undefined || (typeof b.list === 'string' && /^pl\.[\w-]{2,64}$/.test(b.list))) && (b.shuffle === undefined || typeof b.shuffle === 'boolean'), // (`list`: the YouTube playlist it is played from)
  toggle: () => true, pause: () => true, resume: () => true, stop: () => true,
  seek: (b) => Number.isFinite(b.t) && b.t >= 0,
  skip: (b) => Number.isFinite(b.d) && Math.abs(b.d) <= 600,
  quality: (b) => ['auto', '2160', '1440', '1080', '720', '480', '360'].includes(String(b.q)),
  sub: (b) => b.subId === null || ['string', 'number'].includes(typeof b.subId),
  audio: (b) => Number.isInteger(b.audio),
  fav: (b) => typeof b.on === 'boolean',
  next: () => true,
  chan: (b) => b.d === 1 || b.d === -1, // (a live channel: the next or previous one in the list it was opened from)
  // Music: play an album / artist / playlist / song (from song i, maybe shuffled), add a song
  // after the current one or at the end, and the music transport.
  music: (b) => ['album', 'artist', 'mpl', 'track'].includes(b.from) && okSk(b.sk) && typeof b.id === 'string' && b.id.length < 200
    && (b.i === undefined || (Number.isInteger(b.i) && b.i >= 0 && b.i < 5000)) && (b.shuffle === undefined || typeof b.shuffle === 'boolean'),
  mqueue: (b) => okSk(b.sk) && typeof b.id === 'string' && b.id.length < 200 && ['next', 'end'].includes(b.at),
  mtoggle: () => true, mnext: () => true, mprev: () => true, mstop: () => true,
  mseek: (b) => Number.isFinite(b.t) && b.t >= 0,
  mjump: (b) => Number.isInteger(b.i) && b.i >= 0 && b.i < 5000,
  mshuffle: (b) => typeof b.on === 'boolean', mrepeat: (b) => typeof b.on === 'boolean',
  // The phone's keyboard during a PC game: text to type, or a named key (n times).
  kbtext: (b) => typeof b.text === 'string' && b.text.length > 0 && b.text.length <= 200,
  kbkey: (b) => ['enter', 'backspace', 'tab', 'esc', 'up', 'down', 'left', 'right'].includes(b.key) && (b.n === undefined || (Number.isInteger(b.n) && b.n >= 1 && b.n <= 50)),
  // From a rear screen allowed to choose (fromRear): a game, and songs as the rear's list had them.
  game: (b) => ['pc', 'ps', 'xbox', 'xhome', 'gfn'].includes(b.kind) && typeof b.id === 'string' && b.id.length < 200 && (b.name === undefined || (typeof b.name === 'string' && b.name.length < 200)) && (b.where === undefined || (typeof b.where === 'string' && b.where.length < 120)),
  mlist: (b) => Array.isArray(b.list) && b.list.length > 0 && b.list.length <= 250 && b.list.every(t => t && typeof t === 'object' && typeof t.sk === 'string' && typeof t.id === 'string' && t.sk.length < 40 && t.id.length < 200)
    && Number.isInteger(b.i) && b.i >= 0 && b.i < b.list.length && (b.shuffle === undefined || typeof b.shuffle === 'boolean') && JSON.stringify(b.list).length < 200000,
  nav: (b) => typeof b.hash === 'string' && /^#\/[A-Za-z0-9/%:._~-]*$/.test(b.hash) && !/^#\/(settings|add)/.test(b.hash),
  hear: (b) => Number.isInteger(b.slot) && b.slot >= 0 && b.slot < 4, // (a multi-view's tile, by its slot: heard, for everyone)
};
// Whether the multi-view a screen plays has a tile in a slot (server.js: lib/multiview.js), for a command to hear it.
const multiHooks = { hasTile: () => false };
export const setMultiHooks = (h) => Object.assign(multiHooks, h);

export function command(carId, body) {
  const b = body || {};
  const check = typeof b.type === 'string' && Object.hasOwn(COMMANDS, b.type) ? COMMANDS[b.type] : null; // (a command's own name only: not ["play"], nor "constructor" from the object's prototype)
  if (!check || !check(b)) throw Object.assign(new Error('Unknown command'), { status: 400 });
  if (!screenOnline(carId)) throw Object.assign(new Error('The vehicle’s screen is off. Open TesFlix in the car.'), { status: 409, code: 'CAR_OFFLINE' });
  if (b.type === 'hear' && !multiHooks.hasTile(carId, b.slot)) throw Object.assign(new Error('There is no tile there.'), { status: 409, code: 'MULTI_NO_TILE' });
  // Typing goes to the PC only while the car is showing a PC game or the PC's desktop.
  if ((b.type === 'kbtext' || b.type === 'kbkey') && (stateOf(carId).view !== 'game' || (stateOf(carId).kind && stateOf(carId).kind !== 'pc'))) throw Object.assign(new Error('The keyboard works while a PC game or the desktop is on the vehicle’s screen.'), { status: 409, code: 'NO_PC_STREAM' });
  const cmd = {};
  for (const k of ['type', 'sk', 'id', 't', 'd', 'q', 'subId', 'audio', 'on', 'hash', 'from', 'i', 'shuffle', 'at', 'text', 'key', 'n', 'kind', 'name', 'where', 'list', 'slot']) if (b[k] !== undefined) cmd[k] = b[k];
  broadcast(carId, 'screens', 'cmd', cmd);
}

// What a paired phone may ask for besides joining and leaving (which come before the gate): each a method and a whole
// path, a :parameter one part of it. Made from what the phone's page (public/remote.js) asks for: the remote itself,
// browsing (each source's Home and search, a library, a show's seasons and episodes, music, Live TV's lists, pictures),
// YouTube's feeds (Home, subscriptions, and playlists without Watch later and Liked videos, whose videos it isn't given
// either: lib/youtube.js ownList) and marking something watched. Nothing that plays or gets ready to play (a title's `item`, which
// probes streams and reads a service's tab, is the vehicle's: a phone's Play goes to the vehicle as a command), no
// settings, no streams. server.js reads the phone's cookie at one place, the /api gate, and lets it these alone; a route
// added later is refused until it is put here. test/phone-test.mjs walks every route with only a phone's cookie.
export const PHONE = [
  'GET /api/remote/session', 'GET /api/remote/events', 'POST /api/remote/queue', 'POST /api/remote/name', 'POST /api/remote/cmd',
  'GET /api/yt/feed/home', 'GET /api/yt/feed/subs', 'GET /api/yt/feed/library',
  'GET /api/src/:sk/home', 'GET /api/src/:sk/search', 'GET /api/src/:sk/img',
  'GET /api/src/:sk/section/:key', 'GET /api/src/:sk/section/:key/:what', 'GET /api/src/:sk/children/:id',
  'GET /api/src/:sk/music/:key', 'GET /api/src/:sk/music/:key/:what', 'GET /api/src/:sk/mpl/:id',
  'GET /api/src/:sk/live/groups', 'GET /api/src/:sk/live/channels',
  'POST /api/src/:sk/watched',
];
// A phone at Queue (its level, above): browsing and Up Next, naming itself; no command (`/api/remote/cmd`: everything there
// acts on what plays, or on the vehicle's screen) and no marking watched (the person's own library, not what is coming).
export const PHONE_QUEUE = [
  'GET /api/remote/session', 'GET /api/remote/events', 'POST /api/remote/queue', 'POST /api/remote/name',
  'GET /api/yt/feed/home', 'GET /api/yt/feed/subs', 'GET /api/yt/feed/library',
  'GET /api/src/:sk/home', 'GET /api/src/:sk/search', 'GET /api/src/:sk/img',
  'GET /api/src/:sk/section/:key', 'GET /api/src/:sk/section/:key/:what', 'GET /api/src/:sk/children/:id',
  'GET /api/src/:sk/music/:key', 'GET /api/src/:sk/music/:key/:what', 'GET /api/src/:sk/mpl/:id',
  'GET /api/src/:sk/live/groups', 'GET /api/src/:sk/live/channels',
];
const PHONE_RX = PHONE.map(r => new RegExp(`^${r.replace(/:\w+/g, '[^/]+')}$`));
const PHONE_QUEUE_RX = PHONE_QUEUE.map(r => new RegExp(`^${r.replace(/:\w+/g, '[^/]+')}$`));
/** Whether a phone may reach this route: at `level` ('queue': PHONE_QUEUE; 'control', or not given: PHONE). */
export const remoteAllowed = (method, p, level) => (level === 'queue' ? PHONE_QUEUE_RX : PHONE_RX).some(r => r.test(`${String(method).toUpperCase()} ${p}`));

// ---- Choosing from a follower (storyboard stage 7, 2026-12-09) ----------------------------------------------------------
// A follower at Choose (a following screen at its level here; a watch-along device at its own: lib/watch.js chooser) browses
// and picks as a phone remote does: the vehicle's own pages (public/guest.js), its
// routes and their handlers, acting as the main screen's person and profile (carWhoOf, as for a phone), on that main
// screen. server.js lets a chooser through only for a route on CHOOSER and checks its level on every request; at Watch or
// Control it is refused (403). Its commands are Choose's (CHOOSER_CMDS): Control's, and picking what plays.
// (The phone's list, less naming a phone: a follower's name is the main screen's to give. And four the vehicle's own pages ask,
// public/guest.js: who they are for and a title's page, each answered to a chooser with what it needs and no more (server.js
// chooserSession, CHOOSER_ITEM), the Live TV guide, and the games it may start: lib/guestgames.js.)
export const CHOOSER = [...PHONE.filter(r => r !== 'POST /api/remote/name'), 'GET /api/session', 'GET /api/src/:sk/item/:id', 'GET /api/src/:sk/live/guide', 'GET /api/remote/games'];
const CHOOSER_RX = CHOOSER.map(r => new RegExp(`^${r.replace(/:\w+/g, '[^/]+')}$`));
export const chooserAllowed = (method, p) => CHOOSER_RX.some(r => r.test(`${String(method).toUpperCase()} ${p}`));
const PICKS = ['play', 'music', 'next', 'game'];
// (Not the main screen's subtitles, sound track or quality, a channel's star, the PC's keyboard or a page: Control's and Choose's only.)
export const CHOOSER_CMDS = [...AT.control, ...PICKS, 'chan', 'mjump', 'mshuffle', 'mrepeat'];
/** A following screen browsing to choose: the main screen it acts on, while it is at Choose there. */
export function chooserScreen(fid) {
  const lead = frontOf(fid);
  if (!lead || !screenOnline(lead)) throw Object.assign(new Error('The main screen isn’t on.'), { status: 409, code: 'NO_FRONT' });
  if (levelOf(lead, fid) !== 'choose') throw Object.assign(new Error(`${nameOf(lead)} has the controls.`), { status: 403, code: 'REAR_LOCKED' });
  return { kind: 'screen', id: fid, key: `s:${fid}`, name: nameOf(fid), lead, check: () => chooserScreen(fid).lead };
}
// A following screen's browsing to choose that no longer may (its level, its main screen, its role changed) ends now.
function recheckScreenChooser(id) { let lead = null; try { lead = chooserScreen(id).lead; } catch {} endChooser(`s:${id}`, lead); }
/** A chooser's command, before it goes (POST /api/remote/cmd): Choose's commands only. A game on the main screen may be
 * stopped, whoever started it (the owner's decision, 2026-12-10; at Watch and Control a device still can't), and nothing else
 * of it (no play, pause or skip). Stop names what it stops (the main screen's view, and a film's source and id, or a game's
 * kind and title, as the page has them): a page a title behind stops nothing. */
export function chooserMay(ch, body) {
  const type = typeOf(body), s = (cars.get(ch.lead) && cars.get(ch.lead).state) || {};
  const locked = () => Object.assign(new Error(`${nameOf(ch.lead)} has the controls.`), { status: 403, code: 'REAR_LOCKED' });
  if (!CHOOSER_CMDS.includes(type)) throw locked();
  if (AT.control.includes(type) && type !== 'stop' && s.view === 'game') throw locked();
  if (type === 'stop' || type === 'mstop') {
    if (!screenOnline(ch.lead) || !['player', 'music', 'game'].includes(s.view)) throw Object.assign(new Error(`${nameOf(ch.lead)} isn’t playing anything.`), { status: 409, code: 'NOT_PLAYING' });
    const same = body.view === s.view && (type === 'stop' || s.view === 'music') && (s.view !== 'player' || (body.sk === s.sk && String(body.id) === String(s.id))) && (s.view !== 'game' || (body.kind === s.kind && String(body.title || '') === String(s.title || '')));
    if (!same) throw Object.assign(new Error(`${nameOf(ch.lead)} is playing ${s.title ? String(s.title).slice(0, 80) : 'something else'} now.`), { status: 409, code: 'OTHER_TITLE' });
  }
}
/** …and once it went: a pick is said on the main screen ("iPad chose …", with Undo) and to the others following it; a
 * following screen that picked a film follows it as it starts (as fromRear). */
export function chooserDid(ch, body) {
  const type = String((body || {}).type || '');
  if (!PICKS.includes(type)) return;
  if (ch.kind === 'screen' && type !== 'music') { const r = cars.get(ch.id); if (r) { r.optOut = null; r.picked = true; } }
  tellChosen(ch.lead, ch.name);
}
/** A follower's level went below Choose, or it was removed: its browsing ends now (its event stream says so, `level`).
 * `keepOn`: the main screen it still may choose for (its browsing there stays; anywhere else ends). */
export function endChooser(key, keepOn = null) {
  for (const [id, c] of cars) if (id !== keepOn) for (const r of [...c.remotes]) if (r.chooser === key) { try { send(r, 'kicked', { why: 'level' }); r.end(); } catch {} c.remotes.delete(r); }
}
