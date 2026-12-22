// Who may sign a car in. A car shows a QR code; you scan it and sign in on
// your phone with Plex; if that account is allowed, the car gets a
// session. Nothing is typed on the car and there's no shared password.
//
// Allowed accounts:
//   ALLOWED_USERS (env)      emails and/or Plex usernames, comma separated
//   + the owner: if nothing above is set, the first sign-in claims the server,
//     but only from the server's own internet connection (your home Wi-Fi).
// Everyone else is a friend (lib/friends.js): who may be one is the owner's setting (lib/access.js).
import crypto from 'node:crypto';
import * as config from './config.js';
import * as pairing from './pairing.js';
import * as friends from './friends.js';
import * as access from './access.js';

const env = process.env;
const DEVICE_TTL = 10 * 60 * 1000;

const norm = (s) => String(s || '').trim().toLowerCase();
// SERVER_OWNERS is the setting's name; ALLOWED_USERS, its first name, goes on working, and both are read if both are set.
const envAllowed = () => [...new Set(`${env.SERVER_OWNERS || ''},${env.ALLOWED_USERS || ''}`.split(',').map(norm).filter(Boolean))];
const savedAllowed = () => (config.get().allowedUsers || []).map(norm);

// The list that Settings → Access once kept (people added there used everything of the owner's) is retired
// (2026-12-06): only the owner uses the owner's services, and everyone else signs in as a friend. It still counts on
// a server with no owner named on the container and none claimed, so nobody is locked out of their own server.
const legacy = () => !envAllowed().length && !config.get().owner;
export function allowedList() {
  const owner = config.get().owner;
  return {
    env: envAllowed(),
    saved: legacy() ? savedAllowed() : [],
    owner: owner ? owner.label : null,
  };
}

// An identity is {provider, id, email, username, label}.
function matches(identity, entry) {
  return entry === norm(identity.email) || entry === norm(identity.username) || entry === `${identity.provider}:${norm(identity.id)}`;
}

export function isAllowed(identity) {
  const list = legacy() ? savedAllowed() : envAllowed();
  if (list.some(e => matches(identity, e))) return true;
  const owner = config.get().owner;
  return !!owner && owner.provider === identity.provider && owner.id === String(identity.id);
}

// The server's owners, for what is theirs alone (the admin page): the accounts named in SERVER_OWNERS (or ALLOWED_USERS)
// on the container. With none named, the account that claimed the server; with neither, those on the saved list.
// A session begun before sessions kept who signed in has only its label ({email, username} both set to it).
export function isServerOwner(identity) {
  if (!identity) return false;
  const named = envAllowed();
  if (named.length) return named.some(e => matches(identity, e));
  const owner = config.get().owner;
  if (owner) return identity.id ? owner.provider === identity.provider && owner.id === String(identity.id) : !!identity.username && owner.label === identity.username;
  return savedAllowed().some(e => matches(identity, e));
}

// Nobody configured yet: the first sign-in may claim the server.
export const claimable = () => !envAllowed().length && !savedAllowed().length && !config.get().owner;

export function claim(identity) {
  config.update({ owner: { provider: identity.provider, id: String(identity.id), label: identity.label, at: Date.now() } });
}

/** The retired list is emptied (once, at start). Returns the ids of the signed-in screens that are not an owner's
 *  (a sign-in from before sessions kept who signed in is matched by its name alone), for the server to sign out: those people sign in again as friends, if the Plex server is shared with them. */
export function retireSaved(sessions) {
  const saved = savedAllowed();
  if (legacy() || !saved.length) return [];
  const mine = (s) => s.ident || { provider: 'plex', id: '', email: s.user, username: s.user };
  const out = (sessions || []).filter(s => s.role !== 'friend' && s.user !== 'Access code' && !isAllowed(mine(s)) && !isServerOwner(mine(s))).map(s => s.id);
  config.update({ allowedUsers: [] });
  return out;
}

// ---- The server's own internet address (for the owner claim) -----------------

let wan = { at: 0, v4: null, v6: null };
async function trace(host) {
  try {
    const r = await fetch(`https://${host}/cdn-cgi/trace`, { signal: AbortSignal.timeout(5000) });
    return ((await r.text()).match(/^ip=(.+)$/m) || [])[1] || null;
  } catch { return null; }
}
export async function wanAddresses() {
  if (Date.now() - wan.at < 10 * 60e3 && (wan.v4 || wan.v6)) return wan;
  const [v4, v6] = await Promise.all([trace('1.1.1.1'), trace('[2606:4700:4700::1111]')]);
  wan = { at: Date.now(), v4, v6 };
  return wan;
}
const v6prefix = (ip) => String(ip).toLowerCase().split(':').slice(0, 4).join(':');
export async function fromHome(clientIp) {
  const ip = String(clientIp || '').replace(/^::ffff:/, '');
  const w = await wanAddresses();
  if (w.v4 && ip === w.v4) return true;
  return !!(w.v6 && ip.includes(':') && v6prefix(ip) === v6prefix(w.v6)); // same home /64
}

// ---- Device sign-in codes (the QR on the car) ----------------------------------

const devices = new Map(); // code -> {created, state, identity, consumed, data, ip}
const perIp = new Map();

// `opts.rear`: the rear screen's sign-in, which a signed-in screen on the same network may approve (approveFrom).
export function createDevice(ip, opts = {}) {
  const now = Date.now();
  for (const [k, v] of devices) if (now - v.created > DEVICE_TTL) devices.delete(k);
  const n = [...devices.values()].filter(d => d.ip === ip).length;
  if (n >= 10) throw Object.assign(new Error('Too many sign-in codes. Wait a few minutes.'), { status: 429 });
  let code;
  do code = pairing.newCode(); while (devices.has(code));
  // The QR carries only the code; collecting the session also needs this
  // secret, which only the car has, so whoever scans can't take the car's session.
  const secret = crypto.randomBytes(16).toString('base64url');
  devices.set(code, { created: now, state: 'waiting', ip, secret, data: {}, rear: !!opts.rear });
  return { code, secret, pretty: pairing.pretty(code), expiresIn: DEVICE_TTL / 1000 };
}

export function device(code) {
  const d = devices.get(pairing.clean(code));
  if (!d || Date.now() - d.created > DEVICE_TTL) return null;
  return d;
}

// Decide whether `identity` may sign this car in, and record the result.
// plexLogin {token, user}: a Plex sign-in, which may be a friend's (friends.js).
export async function approve(code, identity, phoneIp, plexLogin = null) {
  const d = device(code);
  if (!d) throw Object.assign(new Error('That code expired. Scan the code on the vehicle again.'), { status: 410 });
  if (d.state === 'approved') return { ok: true, label: identity.label };
  let owner = false;
  if (!isAllowed(identity)) {
    if (claimable()) {
      if (!(await fromHome(phoneIp))) {
        d.state = 'denied'; d.message = 'To set up TesFlix, sign in from your home Wi-Fi the first time (or set ALLOWED_USERS on the server).';
        throw Object.assign(new Error(d.message), { status: 403, code: 'CLAIM_HOME_ONLY' });
      }
      claim(identity);
      owner = true;
    } else {
      // Someone the owner shares his Plex server with: in as a friend (who may still have to wait to be let in).
      const f = plexLogin && identity.provider === 'plex' ? await friends.signIn(identity, plexLogin.token, plexLogin.user) : null;
      if (f) {
        d.state = 'approved';
        d.identity = { ...identity, role: 'friend', uid: f.uid };
        return { ok: true, label: identity.label, friend: true, waiting: !f.on };
      }
      d.state = 'denied'; d.message = access.sharingCounts() ? `${identity.label} isn’t allowed on this TesFlix. The owner shares their Plex server with the people who may sign in, or invites them.`
        : `${identity.label} isn’t on this TesFlix. It is private: its owner invites the people who may sign in.`;
      throw Object.assign(new Error(d.message), { status: 403, code: 'NOT_ALLOWED' });
    }
  }
  d.state = 'approved';
  d.identity = identity;
  return { ok: true, label: identity.label, owner };
}

// The front screen signs the rear in as itself: the same account (owner or friend) and Plex Home profile.
export function approveFrom(code, s) {
  const d = device(code);
  if (!d || d.state !== 'waiting') return false;
  d.state = 'approved';
  d.identity = { label: s.user, ...(s.role === 'friend' ? { role: 'friend', uid: s.uid } : {}), ...(s.ident ? { ident: s.ident } : {}), profile: s.profile || null, profileChosen: !!s.profileChosen };
  return true;
}

// The car collects its session once.
export function consume(code, secret) {
  const d = device(code);
  if (!d || d.state !== 'approved' || d.consumed) return null;
  if (String(secret || '').length !== d.secret.length || !crypto.timingSafeEqual(Buffer.from(String(secret)), Buffer.from(d.secret))) return null;
  d.consumed = true;
  return d.identity;
}

// ---- Plex identity ----------------------------------------------------------------

export function plexIdentity(user) {
  return { provider: 'plex', id: String(user.uuid || user.id), email: user.email || '', username: user.username || '', label: user.username || user.email || 'Plex user' };
}

