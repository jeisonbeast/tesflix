// Who a request is for. The owner (and anyone on the allowed list) uses the
// server's own sources; a friend uses their own Plex account, their own sign-ins and the Live TV they add. A
// Plex Home profile picked on a car narrows that to the profile.
//
// The context follows the request through every await (AsyncLocalStorage), so
// plex.js, youtube.js and sources.js read it instead of taking a parameter.
// Anything that runs outside a request (startup, timers) is the owner.
import { AsyncLocalStorage } from 'node:async_hooks';

const als = new AsyncLocalStorage();

// {role: 'owner'|'friend', uid, profile, key}
//   uid      'owner', or the friend's Plex account id
//   profile  Plex Home profile uuid chosen on this car (null: the account itself)
//   key      what caches are kept per (account + profile)
export const OWNER = Object.freeze({ role: 'owner', uid: 'owner', profile: null, key: 'owner' });

export function make(role, uid, profile) {
  const base = role === 'friend' ? `f:${uid}` : 'owner';
  return { role, uid: role === 'friend' ? String(uid) : 'owner', profile: profile || null, key: profile ? `${base}:${profile}` : base };
}

export const run = (who, fn, extra) => als.run({ who, ...extra }, fn);
export const ctx = () => (als.getStore() || {}).who || OWNER;
export const isFriend = () => ctx().role === 'friend';
// The account, whichever Plex Home profile is picked: 'owner' or 'f:<uid>'. A sign-in to a service of the person's own
// (Twitch, Stremio, Xbox, GeForce NOW, and YouTube, Spotify, Netflix, PlayStation by their uid) belongs to the account:
// a profile is part of it, so picking one doesn't sign anything out. What a profile has of its own is what Plex keeps
// per profile (its Continue Watching) and its pins.
export const acct = () => { const c = ctx(); return c.role === 'friend' ? `f:${c.uid}` : 'owner'; };

// A nested scope with extra values (plex.js uses it for "which Plex server").
export const store = () => als.getStore() || {};
export const withValues = (values, fn) => als.run({ ...store(), who: ctx(), ...values }, fn);
// A page pulled down to refresh (public/pullrefresh.js: its requests carry X-TC-Fresh): what each service keeps of its
// pages for a while is passed over, and the service asked again.
export const fresh = () => !!store().fresh;

/**
 * Is this key a friend's? Per-person tables are keyed "f:<uid>" or "f:<uid>:<profile>", and caches start with one of
 * those ("f:<uid>|…"). Used to forget everything of a friend who is switched off.
 */
export const keyOf = (uid) => { const base = `f:${uid}`; return (k) => { k = String(k); return k === base || k.startsWith(`${base}:`) || k.startsWith(`${base}|`); }; };
