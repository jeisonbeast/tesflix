// Friends: people the owner shares his Plex server with, using TesFlix in their
// own cars as themselves. A friend signs in with Plex like the owner does; it's
// their Plex account that has the owner's libraries (Plex's sharing decides
// which), plus any other server on their account.
//
// The owner switches friends on in Settings → People, before or after they
// sign in. A friend who signs in first waits ("Waiting for …") and shows up as
// a request. Someone whose account can't see the owner's server can't sign in
// at all, and a friend the owner stops sharing with on Plex loses access.
//
// That is the server as it comes. On the admin page (Access, lib/access.js) the owner can let people in at once, make
// the server private (the invited only) or open it to anyone with a Plex account, and invite a person by email: an
// invited person needs no share of the Plex server.
//
// config.friends[uid] = {uid, uuid, username, title, thumb, on, requestedAt,
//                        token, seenAt, profiles: {uuid: {token, title, thumb}}, youtube,
//                        plexSet: {<source id>: {shown: [library keys], name}}}
import * as config from './config.js';
import * as plex from './plex.js';
import * as who from './who.js';
import * as live from './live.js';
import * as access from './access.js';

const all = () => config.get().friends || {};
const saveAll = (map) => config.update({ friends: map });
export const get = (uid) => all()[String(uid)] || null;
export const everyone = () => Object.values(all());
/** What a person has used this month: {month, sessions, total}. 'owner' is the owner's household, kept in config.ownerUsage. */
export const usage = (uid) => usageOf(counted(uid));
const counted = (uid) => uid === 'owner' ? { uid: 'owner', usage: config.get().ownerUsage } : get(uid);

// What a friend's car (or a phone paired to it) may call: their own Plex and YouTube, the Live TV they add themselves,
// their car's remote, their profiles, a cloud game service with their own account (Xbox), and their own Netflix.
// Of Settings → Sources, also which libraries of their Plex servers show for them and the names of their own servers.
// Nothing of the owner's settings, sources, PCs and consoles,
// Access, Friends, Diagnostics or the admin page. Someone still waiting may only look at their session
// and sign out.
// Each a method and a whole path, as the router has it (test/routes-test.mjs walks every route of the router against
// this list, so a route added later is refused a friend until it is put here on purpose).
const FRIEND_OK = [
  /^GET \/api\/requests(\/search)?$/, /^POST \/api\/requests$/, /^POST \/api\/requests\/[a-z0-9]{1,16}\/cancel$/, // (titles they ask for: their own, lib/requests.js)
  /^GET \/api\/session$/, /^POST \/api\/logout$/, /^GET \/api\/sources$/, /^GET \/api\/stream\/(?![Tt][Ee][Ss][Tt](\/|$))[^/]+\/[^/]+$/,
  // Their sources' pages (each person's own: lib/sources.js answers a friend with theirs and the servers shared with them).
  /^GET \/api\/src\/[^/]+\/(home|search|img|live\/groups|live\/channels|live\/guide)$/, /^GET \/api\/src\/[^/]+\/(section|music)\/[^/]+(\/[^/]+)?$/,
  /^GET \/api\/src\/[^/]+\/(children|item|next|mpl|tracks)\/[^/]+$/, /^GET \/api\/src\/[^/]+\/subs\/[^/]+\/[^/]+$/, /^POST \/api\/src\/[^/]+\/(progress|watched|live\/fav)$/,
  /^POST \/api\/xfile\/warm$/, /^GET \/api\/yt\/(status|signin|autoplay)$/, /^POST \/api\/yt\/(signin|signout|enable|warm|music|music-warm|music-rate|rate|autoplay)$/, /^GET \/api\/yt\/(music-rate|next|related)\/[^/]+$/, /^GET \/api\/spotify\/ready$/, /^POST \/api\/spotify\/(pair|signout|release|liked|speed|picture|seek)$/, /^GET \/api\/spotify\/liked\/[^/]+$/, /^GET \/api\/yt\/feed\/[^/]+$/, /^GET \/api\/yt\/channel\/[^/]+$/, /^GET \/api\/yt\/live(\/[a-z0-9-]{1,30})?$/,
  // Their own screens, what follows them and their phones (every one of these is a screen's or follower's own: server.js
  // checks which screen, lib/remote.js which follower).
  /^GET \/api\/car\/(events|clock|mirror|mirror\/view|mains|still|followers|remotes|watchers)$/,
  /^POST \/api\/car\/(follow|follow-ask|follow-answer|followers\/(level|remove|point|name|stop)|name|rear-signin|front|state|remote-code|remotes\/(disconnect|remove|level)|queue|queue\/next|watch-code|watchers\/(remove|level|point|name)|take)$/,
  /^GET \/api\/remote\/(session|events|games)$/, /^POST \/api\/remote\/(queue|name|cmd)$/, // (their phone remote: lib/remote.js PHONE narrows it further)
  /^GET \/api\/watch\/(session|events|clock|mirror|art|view|subs\/[^/]+)$/, /^POST \/api\/watch\/(cmd|leave)$/, // (a watch-along device of theirs: lib/watch.js lets it only its own few)
  // YouTube TV: their own account (lib/youtubetv.js).
  /^(GET|POST) \/api\/ytv\/signin$/, /^GET \/api\/ytv\/(status|guide|home|category|library|play)$/, /^POST \/api\/ytv\/(signout|open|leave)$/,
  // Netflix: their own account, in their own browser on the server (lib/netflix.js).
  /^GET \/api\/netflix\/(status|playing|home|more|search|subs)$/, /^POST \/api\/netflix\/(pair|control|close|signout|seek|subs|leave|open|profile)$/, /^GET \/api\/netflix\/title\/\d{1,12}$/,
  // Disney+, HBO Max, Paramount+, Hulu, Crunchyroll: their own accounts, played as Netflix is (lib/webvideo.js; each person's own browser).
  /^GET \/api\/web\/[a-z0-9]{2,16}\/(status|playing|home|search|more|subs|profiles\/pic\/\d{1,2})$/, /^POST \/api\/web\/[a-z0-9]{2,16}\/(to-signin|pair|control|close|signout|seek|subs|leave|open|act|profiles|profiles\/pick|profiles\/pin|profiles\/cancel)$/,
  // The name each of their own service sign-ins has, for Settings (server.js NAMES: Netflix, Apple TV, Xbox, YouTube TV; as this person).
  /^POST \/api\/accounts\/name$/,
  // Amazon Prime Video: their own account, in their own browser on the server (lib/prime.js, lib/primeplay.js). (Their /api/src/prime and /api/stream/prime go through the general rules above.)
  /^(GET|POST) \/api\/prime\/signin$/, /^GET \/api\/prime\/(status|playing|home|more|row|guide|search|subs)$/, /^POST \/api\/prime\/(signout|open|seek|control|subs)$/,
  // Apple TV: their own Apple Account, in their own browser on the server (lib/appletv.js). (Its live picture for the sign-in is
  // the socket /api/appletv/view: server.js lets a friend have their own, as Netflix's.)
  /^GET \/api\/appletv\/(status|check|playing|home|row|room|search|subs)$/, /^POST \/api\/appletv\/(signin|pair|signout|open|leave|seek|control|subs)$/,
  /^GET \/api\/profiles$/, /^POST \/api\/profiles\/(ask|switch)$/, /^GET \/api\/avatar$/, /^POST \/api\/pins$/, /^POST \/api\/card-art$/, /^POST \/api\/news\/seen$/, /^POST \/api\/tips\/seen$/, /^POST \/api\/notices\/clear$/, /^POST \/api\/phone-keep$/, /^POST \/api\/client-error$/, /^POST \/api\/vehicle$/, /^POST \/api\/health$/, /^GET \/api\/speed$/, /^(GET|POST) \/api\/xbox\/signin$/, /^GET \/api\/xbox\/(status|games|consoles)$/, /^POST \/api\/xbox\/consoles\/[^/]+\/wake$/, /^GET \/api\/xbox\/consoles\/[^/]+\/status$/, /^POST \/api\/xbox\/signout$/, /^POST \/api\/ps\/(pair|signout)$/, /^GET \/api\/games\/art$/,/^GET \/api\/ps\/psn$/, /^GET \/api\/ps\/psn\/[0-9a-f]{16,128}\/status$/, /^GET \/api\/pair\/[A-Za-z0-9-]{4,20}\/status$/,
  // Live TV: their own provider (a pairing code made for Live TV only: server.js refuses a friend any other), and
  // Settings for the Live TV sources they added (ids are eight hex digits, so never 'plex' or 'youtube'; lib/sources.js checks whose it is).
  /^POST \/api\/pair$/, /^POST \/api\/sources\/[a-f0-9]{8}(\/(libraries|refresh|remove|streams\/remove))?$/, /^GET \/api\/sources\/[a-f0-9]{8}\/libraries$/,
  // Plex Channels, with their own Plex sign-in: switched on and off, and which of its groups show (lib/plexlive.js).
  /^POST \/api\/plexlive\/enable$/, /^POST \/api\/sources\/plexlive$/,
  // Scores: their own switch, leagues and teams, and the strip read with them (lib/scores.js).
  /^(GET|POST) \/api\/scores\/settings$/, /^GET \/api\/scores(\/(teams|img|sample))?$/,
  // A multi-view of their own (lib/multiview.js: of their own sources, on their own screen; server.js checks whose): its stream
  // and state, its tiles (a slot 0 to 3), its shape and the tile heard.
  /^POST \/api\/multi$/, /^(GET|DELETE) \/api\/multi\/[a-f0-9]{12}$/, /^GET \/api\/multi\/[a-f0-9]{12}\/(stream|events)$/,
  /^POST \/api\/multi\/[a-f0-9]{12}\/(tiles|shape|heard)$/, /^(POST|DELETE) \/api\/multi\/[a-f0-9]{12}\/tiles\/[0-3]$/,
  // Their Plex servers (the owner's as Plex shares it with them: 'plex'; the others on their account: plex-<id>): which libraries
  // show for them, and a name for a server of their own. Never removing or refreshing one, never a name for the owner's
  // (lib/sources.js checks which server and whose; what they set is kept with them, plexSet below).
  /^(GET|POST) \/api\/sources\/plex(-[a-z0-9]{1,12})?\/libraries$/, /^POST \/api\/sources\/plex-[a-z0-9]{1,12}$/, /^(GET|POST) \/api\/gfn\/signin$/, /^GET \/api\/gfn\/(status|games)$/, /^POST \/api\/gfn\/signout$/, /^(GET|POST|DELETE) \/api\/gfn\/session$/, /^POST \/api\/gfn\/ad$/, /^GET \/api\/twitch\/(top|categories|search|following)$/, /^GET \/api\/twitch\/(category|channel)\/[^/]+$/, /^POST \/api\/twitch\/(follow|signin|signout|enable)$/, /^GET \/api\/twitch\/(status|signin)$/, /^(GET|POST) \/api\/stremio\/signin$/, /^POST \/api\/stremio\/(signout|stream|addons\/remove)$/, /^GET \/api\/stremio\/streams\/[^/]+$/,
];
const WAITING_OK = [/^GET \/api\/session$/, /^POST \/api\/logout$/];
export function friendAllowed(method, path, waiting = false) {
  const line = `${String(method).toUpperCase()} ${path}`;
  return (waiting ? WAITING_OK : FRIEND_OK).some(r => r.test(line));
}

function patch(uid, fields) {
  const map = { ...all() };
  map[uid] = { ...(map[uid] || { uid }), ...fields };
  saveAll(map);
  return map[uid];
}

// Called once when someone newly asks to be let in (the server tells the owner, see lib/notify.js).
let onRequest = null;
export function setOnRequest(fn) { onRequest = fn; }

// Someone not on the allowed list signed in with Plex. Returns their state, or
// null if they may not be here at all (so they're turned away as before).
//
// Who may be here is the owner's setting (lib/access.js, the admin page's Access): the people the Plex server is
// shared with, only the people invited, or anyone with a Plex account. An invite lets its person in whatever the
// setting, and without the Plex server being shared with them: they then have their own Plex servers and their own
// services here, and nothing of the owner's but what the owner shares with everyone.
export async function signIn(identity, token, user) {
  const uid = String(identity.id);
  const ctx = who.make('friend', uid, null);
  const before = get(uid);
  patch(uid, { uuid: user.uuid || uid, username: user.username || '', title: user.title || user.username || identity.label, thumb: user.thumb || '', email: identity.email || user.email || '', plexId: String(user.id || ''), token, tokenAt: Date.now() });
  plex.forgetAccount(`f:${uid}`);
  accessChecked.delete(uid); // (a new sign-in is checked afresh)
  let shared = false;
  try { shared = await plex.hasHomeAccess(ctx, true); } catch {}
  const invite = access.invitedAs(identity);
  const f0 = get(uid);
  // Switched on ahead of time from the owner's Plex friends list (matched by uuid or username), or already on.
  const pre = (config.get().friendsOn || []).map(String);
  const chosen = !!f0.on || pre.includes(String(f0.uuid)) || (!!f0.username && pre.includes(`u:${f0.username.toLowerCase()}`));
  // Private: the invited, and the people who already have their place here or were given one by hand. Otherwise the people the Plex server is shared with.
  const may = !!invite || access.openToAll() || (access.sharingCounts() ? shared : chosen);
  if (!may) {
    if (!before) { const map = { ...all() }; delete map[uid]; saveAll(map); } // a stranger: keep nothing
    return null;
  }
  const f = get(uid);
  if (!f.on) {
    if (invite || chosen || access.settings().autoApprove) patch(uid, { on: true, declined: false, requestedAt: null });
    else { const fresh = !f.requestedAt; patch(uid, { requestedAt: Date.now(), declined: false }); if (fresh && onRequest) { try { onRequest(get(uid)); } catch {} } }
  }
  return get(uid);
}

// May this person be here without the owner's Plex server being shared with them? Invited; or the server is open to
// anyone with a Plex account; or it is private, where the people already let in keep their place until the owner
// switches them off (Settings → People) or takes their invite back.
const withoutShare = (uid) => !access.sharingCounts() || access.openToAll() || access.invited(uid);
export const via = (uid, shared) => access.invited(uid) ? 'invite' : shared ? 'share' : access.openToAll() ? 'open' : 'share';

// What a friend's car may do right now: 'on', 'waiting', 'declined', 'ended' (they may not be here any more: the
// server isn't shared with them, their invite was taken back, or the server stopped being open) or 'expired' (Plex
// refused their saved sign-in: they sign in again).
const accessChecked = new Map(); // uid -> {at, ok}
access.setOnChanged(() => accessChecked.clear());
export async function state(uid) {
  const f = get(uid);
  if (!f || !f.token) return 'ended';
  if (f.declined) return 'declined';
  if (!f.on) return 'waiting';
  const kept = accessChecked.get(uid);
  if (!kept || Date.now() - kept.at > 10 * 60e3) {
    let ok = kept ? kept.ok : true, expired = false;
    // Their own Plex sign-in first (plex.tv refusing it, 401, is theirs to put right; anything else is plex.tv down: keep
    // the last answer), then whether the owner's server is among their servers. An owner with no Plex has none to share.
    let theirs = null;
    try { theirs = await plex.resources(who.make('friend', uid, null), true); } catch (err) { expired = err.status === 401; }
    if (theirs) {
      try { const machine = await plex.homeMachine(); ok = theirs.some(r => r.clientIdentifier === machine); }
      catch { if (!plex.linked()) ok = false; }
    }
    if (!ok && !expired && withoutShare(uid)) ok = true;
    accessChecked.set(uid, { at: Date.now(), ok, expired });
  }
  const a = accessChecked.get(uid);
  return a.expired ? 'expired' : a.ok ? 'on' : 'ended';
}
// Data each person's streams send (video, music, YouTube: everything through the server's
// player), and how many times they sat down to it: a session starts with the first stream
// after half an hour of none. Counted as it goes, saved at most once a minute:
// {month: 'YYYY-MM', bytes, total, sessions}.
const pendingUse = new Map(); // uid -> bytes not saved yet
const pendingSessions = new Map(); // uid -> sessions begun and not saved yet
const lastUse = new Map(); // uid -> when their last stream sent anything
const SESSION_GAP = 30 * 60e3;
let useTimer = null;
const thisMonth = () => new Date().toISOString().slice(0, 7);
// `sitting`: this is something being watched, played or listened to (it can begin a session); a page's own small answers aren't.
export function addUsage(uid, bytes, now = Date.now(), sitting = true) {
  if (!uid || !(bytes > 0) || !counted(uid)) return;
  live.sent(uid, bytes, now); // (the admin's Live view: how much each person is sent each second)
  pendingUse.set(uid, (pendingUse.get(uid) || 0) + bytes);
  if (sitting) {
    if (now - (lastUse.get(uid) || 0) > SESSION_GAP) pendingSessions.set(uid, (pendingSessions.get(uid) || 0) + 1);
    lastUse.set(uid, now);
  }
  if (!useTimer) useTimer = setTimeout(flushUsage, 60e3);
}
export function flushUsage() {
  clearTimeout(useTimer); useTimer = null;
  const month = thisMonth();
  for (const [uid, bytes] of pendingUse) {
    const f = counted(uid);
    if (!f) continue;
    const u = f.usage && f.usage.month === month ? f.usage : { month, bytes: 0, sessions: 0, total: (f.usage && f.usage.total) || 0 };
    const usage = { month, bytes: u.bytes + bytes, sessions: (u.sessions || 0) + (pendingSessions.get(uid) || 0), total: (u.total || 0) + bytes };
    if (uid === 'owner') config.update({ ownerUsage: usage }); else patch(uid, { usage });
  }
  pendingUse.clear(); pendingSessions.clear();
}
const usageOf = (f) => {
  if (!f) return null;
  const month = thisMonth(), u = f.usage || {}, extra = pendingUse.get(f.uid) || 0;
  return { month: (u.month === month ? u.bytes || 0 : 0) + extra, sessions: (u.month === month ? u.sessions || 0 : 0) + (pendingSessions.get(f.uid) || 0), total: (u.total || 0) + extra };
};

export function seen(uid) {
  const f = get(uid);
  if (f && Date.now() - (f.seenAt || 0) > 10 * 60e3) patch(uid, { seenAt: Date.now() });
}

// ---- The owner's side (Settings → Friends) ----------------------------------------------

// The people the owner shares this Plex server with, plus the people in his Plex
// Home who have their own Plex account (they're friends here too: no Games).
// Managed Home users have no account to sign in with. From plex.tv; 5 minutes.
let plexFriends = { at: 0, list: [] };
async function sharedWith() {
  if (Date.now() - plexFriends.at < 5 * 60e3) return plexFriends.list;
  const machine = await plex.homeMachine();
  const users = await plex.plexUsers(who.OWNER);
  const list = users.map(u => {
    const here = u.servers.find(s => s.machine === machine);
    if (!here && !(u.home && u.username)) return null;
    return { ...u, uuid: u.uuid || `u:${u.username.toLowerCase()}`, libraries: here ? here.libraries : 0 };
  }).filter(Boolean);
  plexFriends = { at: Date.now(), list };
  return list;
}

let carsList = (uid) => cars(uid);
export function setLastSeen(fn) { carsList = (uid) => cars(uid, fn); }

export async function list() {
  let shared = [], error = null;
  try { shared = await sharedWith(); } catch (err) { console.warn(`Friends: plex.tv users list: ${err.message}`); error = 'Plex didn’t send your friends list. Friends who sign in still show up here.'; }
  const pre = new Set((config.get().friendsOn || []).map(String));
  const byUuid = new Map(Object.values(all()).flatMap(f => [[String(f.uuid), f], ...(f.username ? [[`u:${f.username.toLowerCase()}`, f]] : [])]));
  const out = [];
  const signedIn = (uid) => (config.get().sessions || []).filter(s => s.role === 'friend' && s.uid === uid);
  const row = (f, u) => {
    const cars = f ? signedIn(f.uid) : [];
    return {
      id: f ? f.uid : `p:${u.uuid}`, uuid: String((u && u.uuid) || (f && f.uuid) || ''),
      name: (u && (u.title || u.username)) || (f && (f.title || f.username)) || 'Plex user',
      username: (u && u.username) || (f && f.username) || '',
      email: (u && u.email) || (f && f.email) || '', plexId: String((u && u.id) || (f && f.plexId) || ''), // (the account a request came from, for the owner to check)
      thumb: (u && u.thumb) || (f && f.thumb) || '',
      on: f ? !!f.on && !f.declined : pre.has(String(u.uuid)),
      request: !!(f && !f.on && !f.declined && f.requestedAt),
      requestedAt: f && f.requestedAt || null,
      invited: !!f && access.invited(f.uid), // (here by an invite: the admin page's Access takes it back)
      signedIn: !!f && !!f.token, cars: cars.length, carList: f ? carsList(f.uid) : [], seenAt: f && f.seenAt || null, usage: usageOf(f),
      device: cars.length ? cars[cars.length - 1].device : null,
      libraries: u ? u.libraries || 0 : null, home: !!(u && u.home),
    };
  };
  for (const u of shared) out.push(row(byUuid.get(String(u.uuid)) || (u.username && byUuid.get(`u:${u.username.toLowerCase()}`)) || null, u));
  // Friends who signed in but aren't in the list (Plex didn't answer, or sharing ended).
  const inList = (f) => shared.some(u => String(u.uuid) === String(f.uuid) || (f.username && u.username.toLowerCase() === f.username.toLowerCase()));
  for (const f of Object.values(all())) if (!inList(f)) { const r = row(f, null); out.push({ ...r, notShared: !error && !withoutShare(f.uid) }); } // (invited, or on a private or open server: no share is needed)
  out.sort((a, b) => (b.request - a.request) || (b.on - a.on) || a.name.localeCompare(b.name));
  return { friends: out, error };
}

const asking = () => Object.values(all()).filter(f => !f.on && !f.declined && f.requestedAt);
export const requestCount = () => asking().length;
/** Who is asking to be let in, oldest first: [{id, name, at}] (the owner's settings button names them: public/signedout.js). */
export const requests = () => asking().sort((a, b) => a.requestedAt - b.requestedAt).map(f => ({ id: String(f.uid), name: f.title || f.username || '', at: f.requestedAt }));

// Switch a friend on or off. `id` is a signed-in friend's uid, or p:<plex uuid> for
// someone in the Plex list who hasn't signed in yet.
export function setOn(id, on) {
  id = String(id);
  if (id.startsWith('p:')) {
    const uuid = id.slice(2);
    const signed = Object.values(all()).find(f => String(f.uuid) === uuid || (f.username && `u:${f.username.toLowerCase()}` === uuid));
    if (signed) return setOn(signed.uid, on);
    const pre = new Set((config.get().friendsOn || []).map(String));
    if (on) pre.add(uuid); else pre.delete(uuid);
    config.update({ friendsOn: [...pre] });
    return null;
  }
  const f = get(id);
  if (!f) throw Object.assign(new Error('That person isn’t in your Plex friends any more.'), { status: 404 });
  patch(id, { on: !!on, declined: false, requestedAt: on ? null : f.requestedAt });
  accessChecked.delete(id);
  if (!on) signOutAll(id); // their cars are signed out and their sign-ins deleted; switched back on, they sign in again
  const pre = new Set((config.get().friendsOn || []).map(String));
  if (on) pre.add(String(f.uuid)); else pre.delete(String(f.uuid));
  config.update({ friendsOn: [...pre] });
  return id;
}

// "Decline" a request: they stay out and their cars are signed out.
export function decline(id) {
  const f = get(id);
  if (!f) throw Object.assign(new Error('That person isn’t in your Plex friends any more.'), { status: 404 });
  patch(id, { on: false, declined: true, requestedAt: null });
  signOutAll(id);
}

// A friend's Plex sign-in is theirs, sitting in our config and its backups: it is kept only
// while one of their cars is signed in. Switched off or declined, their YouTube sign-in goes too.
const carsOf = (uid) => (config.get().sessions || []).filter(s => s.role === 'friend' && s.uid === String(uid));
function signOutAll(uid) {
  config.update({ sessions: (config.get().sessions || []).filter(s => !(s.role === 'friend' && s.uid === String(uid))) });
  const f = get(uid);
  if (f) patch(uid, { token: '', youtube: {}, profiles: {} });
  try { onGone(String(uid)); } catch {}
}
// fn(uid): this friend's saved sign-ins were just deleted (the server deletes their Spotify one too).
let onGone = () => {};
export function setOnGone(fn) { onGone = fn; }
// Called at start and whenever a friend's car signs out.
export function pruneTokens() {
  let n = 0;
  // (Not in the first minutes after signing in: the phone signs in a little before the car collects its session.)
  for (const f of Object.values(all())) if (f.token && !carsOf(f.uid).length && Date.now() - (f.tokenAt || 0) > 15 * 60e3) { patch(f.uid, { token: '', profiles: {} }); n++; } // (the Plex Home profiles' sign-ins with it: nothing of theirs is kept with no vehicle signed in)
  return n;
}
// A friend's signed-in cars, for Settings → Friends.
export function cars(uid, lastSeen = () => 0) {
  return carsOf(uid).map(s => ({ id: s.id, device: s.device || 'Browser', car: s.car || '', created: s.created, seen: lastSeen(s.id) || s.seen || s.created }));
}
// Sign one of a friend's cars out. Returns the session (so its car id can be freed), or null.
export function signOutCar(uid, sid) {
  const s = carsOf(uid).find(x => x.id === String(sid));
  if (!s) return null;
  config.update({ sessions: (config.get().sessions || []).filter(x => x.id !== s.id) });
  pruneTokens();
  return s;
}

// What a friend set for their Plex servers in Settings → Sources (lib/sources.js): which libraries show for them, a server at a
// time, and the names they gave their own servers. It narrows what they see, never what Plex shares with them.
export const plexSet = (uid) => (get(uid) || {}).plexSet || {};
export function setPlexSet(uid, id, fields) {
  if (!get(uid)) return;
  const was = plexSet(uid);
  patch(uid, { plexSet: { ...was, [id]: { ...(was[id] || {}), ...fields } } });
}

// What a person keeps of a Live TV provider the owner shares with everyone (lib/sources.js): their own favourites,
// what they watched last and where they left a film. {<source id>: {favorites, recent, recentAt, resume, lengths}}
export const tvSet = (uid) => (get(uid) || {}).tvSet || {};
export function setTvSet(uid, id, fields) {
  if (!get(uid)) return;
  patch(uid, { tvSet: { ...tvSet(uid), [id]: fields } });
}

// A friend's YouTube sign-in and history live with them (see youtube.js).
export function youtubeState(uid) { return (get(uid) || {}).youtube || {}; }
export function setYoutubeState(uid, fields) { patch(uid, { youtube: { ...youtubeState(uid), ...fields } }); }

export function saveProfile(uid, uuid, data) {
  const f = get(uid);
  if (!f) return;
  patch(uid, { profiles: { ...(f.profiles || {}), [uuid]: data } });
}

/**
 * Is there room for one more video? `max` for everybody together; a friend has `friendMax` of them (two screens: a
 * front and a rear), so one person can't take them all from the rest.
 */
export const roomFor = (total, mine, isFriend, max, friendMax) => total < max && (!isFriend || mine < Math.min(friendMax, max));
