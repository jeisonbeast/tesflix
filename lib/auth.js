// Car sessions. A car is signed in by an allowed account (see identity.js),
// or with ACCESS_CODE if you set one. Each session is stored on the server so
// Settings → Access can list cars and sign any of them out.
import crypto from 'node:crypto';
import * as config from './config.js';
import { ipOf } from './clientip.js';
import * as pairing from './pairing.js';

const COOKIE = 'tc_session';
const MAX_AGE_MS = 365 * 24 * 3600 * 1000;
const attempts = new Map(); // ip -> {n, until}

const sign = (v) => crypto.createHmac('sha256', config.get().secret).update('session:' + v).digest('base64url');
const sessions = () => config.get().sessions || [];
// A sign-in nobody has used for 90 days ends (a sold car, an old browser), whatever its age.
export const IDLE_MS = 90 * 24 * 3600 * 1000;
const usedAt = (s) => Math.max(lastSeen.get(s.id) || 0, s.seen || 0, s.created || 0);
export const expired = (s, now = Date.now()) => now - s.created > MAX_AGE_MS || now - usedAt(s) > IDLE_MS;
// Drop ended sign-ins. Returns the ones dropped (their car ids can be freed).
export function prune() {
  const gone = sessions().filter(s => expired(s));
  if (gone.length) { config.get().sessions = sessions().filter(s => !expired(s)); config.save(); }
  return gone;
}

function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

const lastSeen = new Map(); // sid -> ms, written to disk at most every 10 minutes
let seenSaved = Date.now();

export function sessionOf(req) {
  const v = parseCookies(req)[COOKIE];
  if (!v) return null;
  const [sid, mac] = v.split('.');
  if (!sid || !mac) return null;
  const expect = sign(sid);
  if (mac.length !== expect.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(expect))) return null;
  const s = sessions().find(x => x.id === sid);
  if (!s || expired(s)) return null;
  lastSeen.set(sid, Date.now());
  // Remember what browser this car uses (for Settings → Access and troubleshooting).
  const ua = String(req.get('user-agent') || '').slice(0, 300);
  if (ua && s.ua !== ua) { s.ua = ua; s.device = deviceLabel(ua); seenSaved = 0; }
  if (Date.now() - seenSaved > 10 * 60e3) {
    seenSaved = Date.now();
    for (const x of sessions()) if (lastSeen.has(x.id)) x.seen = lastSeen.get(x.id);
    config.save();
  }
  return s;
}
export const isAuthed = (req) => !!sessionOf(req);
// Write last-seen times now (the server is stopping).
export function flush() {
  for (const x of sessions()) if (lastSeen.has(x.id)) x.seen = lastSeen.get(x.id);
  config.save();
}

// The Tesla browser doesn't always say "Tesla": it can look like plain Chrome on Linux.
const deviceLabel = (ua) => /Tesla|QtCarBrowser/i.test(ua) ? 'Tesla' : /iPhone|iPad/i.test(ua) ? 'iPhone or iPad' : /Android/i.test(ua) ? 'Android' : /Mac OS/i.test(ua) ? 'Mac' : /Windows/i.test(ua) ? 'Windows' : /X11; Linux/i.test(ua) ? 'Tesla (or Linux)' : 'Browser';

// Start a session for this browser (the car) and set its cookie. `extra`:
// {role: 'friend', uid} for a friend's car (default: the owner's household).
export function startSession(req, res, who, extra = {}) {
  const s = { id: crypto.randomBytes(12).toString('base64url'), user: who, device: deviceLabel(req.get('user-agent') || ''), created: Date.now(), seen: Date.now(), ...extra };
  config.get().sessions = [...sessions().filter(x => Date.now() - x.created < MAX_AGE_MS), s]; // (no limit on how many: one that has run out is dropped, nobody's is pushed out by another's)
  config.save();
  res.cookie(COOKIE, `${s.id}.${sign(s.id)}`, { httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: MAX_AGE_MS, path: '/' });
  return s;
}

export function listSessions(current) {
  return sessions().filter(s => s.role !== 'friend').map(s => ({ id: s.id, user: s.user, device: s.device, car: s.car || '', ua: s.ua || '', created: s.created, seen: lastSeen.get(s.id) || s.seen, current: current && current.id === s.id }));
}

// The Plex Home profile this car is watching as (null: the account itself).
export function setProfile(id, profile) {
  const s = sessions().find(x => x.id === id);
  if (!s) return;
  s.profile = profile || null;
  s.profileChosen = true;
  config.save();
}
// Ask which user it is every time TesFlix opens on this car (otherwise the last pick stays).
export function setProfileAsk(id, ask) {
  const s = sessions().find(x => x.id === id);
  if (!s) return;
  s.profileAsk = !!ask;
  config.save();
}
export const seenAt = (id) => lastSeen.get(id) || 0;
export const byId = (id) => sessions().find(x => x.id === id) || null;

export function revoke(id) {
  config.get().sessions = sessions().filter(s => s.id !== id);
  config.save();
}

export const accessCodeEnabled = () => !!process.env.ACCESS_CODE;
const clientIp = ipOf;

// Optional fallback: ACCESS_CODE set in the container.
export function login(req, res) {
  if (!accessCodeEnabled()) return res.status(404).json({ error: 'Sign in with your phone instead.' });
  const ip = clientIp(req);
  const a = attempts.get(ip);
  if ((a && a.n >= 8 && Date.now() < a.until) || pairing.tooManyMisses(ip)) return res.status(429).json({ error: 'Too many tries. Wait 10 minutes.' });
  const given = String((req.body && req.body.code) || '').trim().toUpperCase();
  const want = String(process.env.ACCESS_CODE).trim().toUpperCase();
  const ok = given.length === want.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(want));
  if (!ok) {
    const n = (a && Date.now() < a.until ? a.n : 0) + 1;
    attempts.set(ip, { n, until: Date.now() + 10 * 60 * 1000 });
    pairing.miss(ip);
    return res.status(401).json({ error: 'That code didn’t match.' });
  }
  attempts.delete(ip);
  startSession(req, res, 'Access code');
  res.json({ ok: true });
}

export function logout(req, res) {
  const s = sessionOf(req);
  if (s) revoke(s.id);
  res.clearCookie(COOKIE, { path: '/' });
  res.json({ ok: true });
}

export function requireAuth(req, res, next) {
  if (isAuthed(req)) return next();
  res.status(401).json({ error: 'Sign in first', code: 'AUTH' });
}
