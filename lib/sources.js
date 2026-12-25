// The media sources this server plays from. Plex keeps its own slot in the
// config (one account); Jellyfin servers and IPTV logins are a list. Every
// source answers the same questions (home, section, children, item, play,
// progress, image, captions) so the car's UI and the stream endpoint don't
// care which one it is. Source keys ("sk") are 'plex' or a short random id.
import crypto from 'node:crypto';
import * as config from './config.js';
import { serviceOfKind } from '../public/services.js';
import * as plex from './plex.js';
import * as jf from './jellyfin.js';
import * as iptv from './iptv.js';
import * as plexlive from './plexlive.js';
import * as youtube from './youtube.js';
import * as twitch from './twitch.js';
import * as spotify from './spotify.js';
import * as ytmusic from './ytmusic.js';
import * as stremio from './stremio.js';
import * as xfiles from './xfiles.js';
import * as pagevideo from './pagevideo.js';
import * as relay from './rangeproxy.js';
import * as guard from './guardrelay.js';
import * as who from './who.js';
import * as friends from './friends.js';
import * as notices from './notices.js';
import { probe, subtitlesToVtt, trackLabel } from './probe.js';

const KIND_LABEL = { plex: 'Plex', jellyfin: 'Jellyfin', xtream: 'IPTV', m3u: 'IPTV', streams: 'IPTV', plexlive: plexlive.NAME, youtube: 'YouTube', spotify: 'Spotify', twitch: 'Twitch', ytmusic: 'YouTube Music', stremio: 'Stremio' };
const YTMUSIC = { id: 'ytmusic', kind: 'ytmusic', name: 'YouTube Music' }; // (part of YouTube: the same sign-in)
const STREMIO = { id: 'stremio', kind: 'stremio', name: 'Stremio' }; // (each person's own account, or the add-ons they added by link)
const XFILE = { id: 'xfile', kind: 'xfile', name: 'X' }; // (X's videos from their own files, as the person's X pages listed them: lib/xfiles.js)

const list = () => config.get().sources || [];
const save = () => config.update({ sources: list() });
// A Live TV source belongs to whoever added it (uid: a friend's own provider); one with no uid is the owner's.
const mineOf = (s) => (s.uid || 'owner') === who.ctx().uid;
// Live TV the owner shares (the admin page's Access → Live TV): one of the owner's own providers, shown to everyone
// or to the people chosen, beside the Live TV they added themselves. It is the owner's login, fetched as the owner's
// is, and nobody else can change, refresh or remove it or see where it is from. What a person does with it is their
// own: their favourites, what they watched last and where they left a film are kept with them (friends.tvSet), never
// with the provider, so nobody sees anyone else's.
//   everyone: true        every person has it
//   sharedWith: [uid]     these people have it (when not everyone)
//   shareGroups: [name]   only these channel groups of it are shared, and no films or series (lib/iptv.js onlyGroups);
//                         none listed: all of it
const sharedTo = (s, uid) => isIptv(s) && !s.uid && (!!s.everyone || (Array.isArray(s.sharedWith) && s.sharedWith.includes(String(uid))));
const PERSONAL = ['favorites', 'recent', 'recentAt', 'resume', 'lengths'];
const OWNERS = ['everyone', 'sharedWith', 'shareGroups']; // (how it is shared is the owner's to know)
function lent(s) {
  const mine = friends.tvSet(who.ctx().uid)[s.id] || {}, view = { ...s, lent: true };
  for (const k of OWNERS) delete view[k];
  for (const k of PERSONAL) { if (mine[k] === undefined) delete view[k]; else view[k] = structuredClone(mine[k]); }
  if (Array.isArray(s.shareGroups) && s.shareGroups.length) { view.onlyGroups = s.shareGroups; view.shownSections = []; view.librariesChosen = true; }
  return view;
}
// Keep what was just changed on a source: a shared one's with the person, any other with the source.
const keep = (s) => { if (s.lent) friends.setTvSet(who.ctx().uid, s.id, Object.fromEntries(PERSONAL.filter(k => s[k] !== undefined).map(k => [k, s[k]]))); else save(); };
/** The owner's Live TV providers and how each is shared, for the admin page: [{id, name, kind, share: 'none'|'all'|'people', people, groups, everyone}]. */
export const tvProviders = () => list().filter(s => isIptv(s) && !s.uid).map(s => ({ id: s.id, name: s.name, kind: s.kind, everyone: !!s.everyone,
  share: s.everyone ? 'all' : (s.sharedWith || []).length ? 'people' : 'none', people: s.everyone ? [] : [...(s.sharedWith || [])], groups: [...(s.shareGroups || [])] }));
const ownTv = (id) => {
  const s = list().find(x => x.id === String(id) && isIptv(x) && !x.uid);
  if (!s) throw Object.assign(new Error('That Live TV source isn’t connected any more'), { status: 404, code: 'NO_SOURCE' });
  return s;
};
/**
 * Share one of the owner's Live TV providers. set: {share: 'none'|'all'|'people', people: [uid], groups: [name]} (each
 * left out stays as it is), or the older {everyone: true|false}.
 */
export function shareTv(id, set = {}) {
  const s = ownTv(id);
  if (typeof set === 'boolean') set = { everyone: set };
  const share = set.share !== undefined ? set.share : set.everyone !== undefined ? (set.everyone ? 'all' : 'none') : undefined;
  if (share !== undefined && !['none', 'all', 'people'].includes(share)) throw Object.assign(new Error('Share it with nobody, everyone or the people chosen.'), { status: 400 });
  const people = Array.isArray(set.people) ? [...new Set(set.people.map(String))].filter(uid => friends.get(uid)).slice(0, 500) : undefined;
  if (share === 'all') { s.everyone = true; delete s.sharedWith; }
  else if (share === 'none') { delete s.everyone; delete s.sharedWith; }
  else if (share === 'people') { delete s.everyone; s.sharedWith = people !== undefined ? people : s.sharedWith || []; }
  else if (people !== undefined && !s.everyone) s.sharedWith = people;
  if (Array.isArray(set.groups)) { const g = [...new Set(set.groups.map(x => String(x).slice(0, 200)))].slice(0, 2000); if (g.length) s.shareGroups = g; else delete s.shareGroups; }
  save();
  homeKept.drop(s.id);
  return tvProviders();
}
/** One of the owner's providers' channel groups, for choosing which are shared: [{name, count}]. */
export async function tvGroups(id) { const s = ownTv(id); return (await iptv.liveGroups({ ...s, hiddenGroups: [] })).groups.map(g => ({ name: g.name, count: g.count })); }
const denied = () => Object.assign(new Error('That’s only for the owner'), { status: 403, code: 'FRIEND_DENIED' });
const sharedOnly = () => Object.assign(new Error('A friend shares this server with you: only which of its libraries show is set here'), { status: 403, code: 'SHARED' });

// A friend sees the owner's Plex server, the other servers on their own Plex
// account (plex-<id>, listed once plex.resources() has run for this request)
// and YouTube, and the Live TV they added themselves. Never the owner's Jellyfin or IPTV. A server of their own carries the
// name they gave it here (friends.plexSet), as the owner's does.
// The owner sees, after their own Plex, the servers Plex friends share with them (plex-<id>, `shared`): read-only here,
// every library Plex shares shown, as in Plex's own apps.
const theirSet = (id) => friends.plexSet(who.ctx().uid)[id] || {};
const otherPlex = (o, extra) => ({ id: `plex-${o.machine.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12)}`, kind: 'plex', name: o.name, machine: o.machine, ...(o.owned ? {} : { shared: true, from: o.from }), ...extra });
export function all() {
  const out = [];
  if (who.isFriend()) {
    if (plex.guestMode()) out.push({ id: 'plex', kind: 'plex', name: config.get().plexServerName || 'Plex', friend: true, guest: true }); // (no share of their own: through the account the owner set for guests, lib/plex.js)
    else if (plex.homeShared()) out.push({ id: 'plex', kind: 'plex', name: config.get().plexServerName || 'Plex', user: plex.userName(), friend: true }); // (the owner's server, when Plex shares it with them: a person here by an invite may have none of it)
    for (const o of plex.otherServers()) { const s = otherPlex(o, { friend: true }); out.push(o.owned && theirSet(s.id).name ? { ...s, name: theirSet(s.id).name } : s); }
    for (const s of list()) if (sharedTo(s, who.ctx().uid)) out.push(lent(s)); // (the Live TV the owner shares with everyone, or with them)
    for (const s of list()) if (isIptv(s) && mineOf(s)) out.push(s); // (the Live TV they added themselves)
    if (plexlive.enabled()) out.push(plexlive.source()); // (Plex's free channels, with their own Plex sign-in)
    if (youtube.enabled()) out.push({ id: 'youtube', kind: 'youtube', name: 'YouTube' }); if (youtube.musicOn()) out.push(YTMUSIC); if (twitch.enabled()) out.push({ id: 'twitch', kind: 'twitch', name: 'Twitch' });
    if (spotify.signedIn()) out.push({ id: 'spotify', kind: 'spotify', name: 'Spotify' }); // their own Spotify account
    if (stremio.inUse()) out.push(STREMIO); // their own Stremio account or add-ons
    return out;
  }
  if (plex.linked()) {
    out.push({ id: 'plex', kind: 'plex', name: config.get().plexName || 'Plex', user: plex.userName() });
    for (const o of plex.otherServers()) if (!o.owned) out.push(otherPlex(o));
  }
  for (const s of list()) if (mineOf(s)) out.push(s);
  if (plexlive.enabled()) out.push(plexlive.source());
  if (youtube.enabled()) out.push({ id: 'youtube', kind: 'youtube', name: 'YouTube' }); if (youtube.musicOn()) out.push(YTMUSIC); if (twitch.enabled()) out.push({ id: 'twitch', kind: 'twitch', name: 'Twitch' });
  if (spotify.signedIn()) out.push({ id: 'spotify', kind: 'spotify', name: 'Spotify' });
  if (stremio.inUse()) out.push(STREMIO);
  return out;
}

export function get(sk) {
  // (Not sources anyone adds: what plays under them was kept from a page of the person's own, a friend's as the owner's.)
  const s = sk === 'pagevideo' ? PAGEVIDEO : sk === 'xfile' ? XFILE : who.isFriend() || String(sk).startsWith('plex-') ? all().find(x => x.id === sk)
    : sk === 'plex' ? (plex.linked() ? all()[0] : null)
    : sk === 'youtube' ? (youtube.enabled() ? { id: 'youtube', kind: 'youtube', name: 'YouTube' } : null)
    : sk === 'ytmusic' ? (youtube.musicOn() ? YTMUSIC : null)
    : sk === 'twitch' ? (twitch.enabled() ? { id: 'twitch', kind: 'twitch', name: 'Twitch' } : null)
    : sk === 'spotify' ? (spotify.signedIn() ? { id: 'spotify', kind: 'spotify', name: 'Spotify' } : null)
    : sk === 'stremio' ? (stremio.inUse() ? STREMIO : null)
    : sk === plexlive.ID ? (plexlive.enabled() ? plexlive.source() : null)
    : list().find(x => x.id === sk && mineOf(x));
  if (!s) throw Object.assign(new Error('That source isn’t connected any more'), { status: 404, code: 'NO_SOURCE' });
  return s;
}

// What the car's settings page shows (never credentials).
export function publicInfo(s) {
  const base = { id: s.id, kind: s.kind, kindLabel: KIND_LABEL[s.kind], type: (serviceOfKind(s.kind) || {}).type || 'watch', name: s.name, librariesChosen: !!libState(s).chosen };
  if (s.lent) return { ...base, librariesChosen: true, live: true, lent: true, hiddenGroups: 0, detail: 'Shared by this server’s owner' }; // (never whose login it is or where it is from)
  if (s.kind === 'plex' && s.shared) { const n = (libState(s).shown || []).length; return { ...base, shared: true, from: s.from || '', detail: `${s.from ? `Shared by ${s.from}` : 'Shared with you'} · ${n ? `${n} ${n === 1 ? 'library' : 'libraries'} shown` : 'none shown yet'}` }; }
  if (s.kind === 'plex' && s.guest) return { ...base, guest: true, detail: 'Shared by this server’s owner · your own watch history' };
  if (s.kind === 'plex') return { ...base, detail: s.user ? `Signed in as ${s.user}` : 'Linked' };
  if (s.kind === 'youtube') return { ...base, librariesChosen: true, youtube: true, signedIn: youtube.signedIn(), detail: youtube.signedIn() ? `Signed in${youtube.account() ? ` as ${youtube.account()}` : ''}` : 'Not signed in (search only)' };
  if (s.kind === 'ytmusic') return { ...base, librariesChosen: true, ytmusic: true, signedIn: youtube.signedIn(), detail: youtube.signedIn() ? `Signed in${youtube.account() ? ` as ${youtube.account()}` : ''}` : 'Not signed in (search only)' };
  if (s.kind === 'twitch') return { ...base, librariesChosen: true, twitch: true, signedIn: twitch.signedIn(), detail: twitch.signedIn() ? `Signed in${twitch.account() ? ` as ${twitch.account()}` : ''}` : 'Not signed in (everything but your own follows and subscriptions works)' };
  if (s.kind === 'spotify') return { ...base, librariesChosen: true, spotify: true, signedIn: true, detail: spotify.account() ? `Signed in as ${spotify.account()}` : 'Signed in' };
  if (s.kind === 'stremio') return { ...base, librariesChosen: true, stremio: true, signedIn: stremio.signedIn(), ...(stremio.signedIn() ? {} : { noWatched: true }), addons: stremio.ownAddons(), detail: !stremio.signedIn() ? stremio.ownAddons().map(a => a.name).join(', ') : stremio.account() ? `Signed in as ${stremio.account()}` : 'Signed in', ...(who.isFriend() ? {} : { server: stremio.server(), friendTorrents: stremio.friendTorrents() }) };
  if (s.kind === 'jellyfin') return { ...base, detail: `${s.user} on ${hostOf(s.base)}` };
  if (s.kind === 'plexlive') return { ...base, librariesChosen: true, live: true, hiddenGroups: (s.hiddenGroups || []).length, detail: plex.userName() ? `Signed in as ${plex.userName()}` : 'Signed in' }; // (with their Plex sign-in)
  if (s.kind === 'streams') { const n = (s.streams || []).length; return { ...base, librariesChosen: true, detail: n === 1 ? '1 stream link' : `${n} stream links`, live: true, hiddenGroups: 0, streams: (s.streams || []).map(x => ({ id: x.id, name: x.name, host: hostOf(x.url) })) }; } // (where each is from, never the whole link: it can carry a password)
  if (s.kind === 'xtream') return { ...base, detail: `${s.username} on ${hostOf(s.server)}`, live: true, hiddenGroups: (s.hiddenGroups || []).length };
  return { ...base, detail: hostOf(s.url), live: true, hiddenGroups: (s.hiddenGroups || []).length };
}
const hostOf = (u) => { try { return new URL(u).host; } catch { return ''; } };
// Run a Plex call against this source's server (a friend's other servers have their own).
const px = (s, fn) => s.machine ? plex.onServer(s.machine, s.id, fn) : fn();

const MAX_FRIEND_TV = 8; // (each keeps a lineup file on the owner's disk)
// What a friend may change in Settings: the Live TV they added (Plex Channels included: always their own), and for a Plex server of theirs (`plexToo`: get() answers a
// friend only with the servers Plex gives their account) which libraries show and, a server of their own, its name.
// Nothing else.
function own(sk, plexToo) {
  const s = get(sk);
  if (who.isFriend() && !(isIptv(s) && mineOf(s)) && s.kind !== 'plexlive' && !(plexToo && s.kind === 'plex')) throw denied();
  return s;
}

export async function add(fields) {
  if (who.isFriend() && !isIptv(fields)) throw denied();
  if (who.isFriend() && list().filter(x => isIptv(x) && mineOf(x)).length >= MAX_FRIEND_TV) throw Object.assign(new Error(`You can have ${MAX_FRIEND_TV} Live TV sources. Remove one first.`), { status: 400 });
  const s = { id: crypto.randomBytes(4).toString('hex'), addedAt: Date.now(), ...fields, ...(who.isFriend() ? { uid: who.ctx().uid } : {}) };
  if (isIptv(s)) await iptv.refresh(s); // fails before saving if the lineup won't load
  config.get().sources = [...list(), s];
  save();
  return s;
}

export function update(sk, patch) {
  const mine = own(sk, true);
  if (mine.shared || (mine.friend && sk === 'plex')) throw sharedOnly(); // (a friend: the owner's server is shared with them too)
  if (mine.friend) { const name = String(patch.name === undefined ? '' : patch.name).trim().slice(0, 40); if (name) friends.setPlexSet(who.ctx().uid, mine.id, { name }); return; }
  if (sk === 'plex') { if (patch.name) config.update({ plexName: String(patch.name).slice(0, 40) }); return; }
  if (mine.kind === 'plexlive') { if (Array.isArray(patch.hiddenGroups)) plexlive.setHidden(patch.hiddenGroups); return; } // (its name is Plex's)
  const s = get(sk);
  if (patch.name !== undefined) s.name = String(patch.name).trim().slice(0, 40) || s.name;
  if (Array.isArray(patch.hiddenGroups)) s.hiddenGroups = patch.hiddenGroups.map(String).slice(0, 2000);
  save();
}

export async function remove(sk) {
  if (who.isFriend() || String(sk).startsWith('plex-')) { if (own(sk).shared) throw sharedOnly(); }
  homeKept.drop(sk);
  if (sk === 'plex') { plex.unlink(); return; }
  if (sk === 'youtube') { await youtube.signOut(); youtube.setEnabled(false); return; }
  if (sk === 'twitch') { twitch.setEnabled(false); return; }
  if (sk === 'ytmusic') { youtube.setMusic(false); return; }
  if (sk === plexlive.ID) { plexlive.setEnabled(false); return; }
  if (sk === 'spotify') { spotify.signOut(); return; }
  if (sk === 'stremio') { await stremio.signOut(); return; }
  const s = get(sk);
  if (s.kind === 'jellyfin') await jf.signOut(s);
  if (isIptv(s)) iptv.forget(s);
  config.get().sources = list().filter(x => x.id !== sk);
  save();
}

export async function refresh(sk) {
  homeKept.drop(sk);
  const s = own(sk);
  if (isIptv(s)) { await watched(s, iptv.refresh(s)); save(); return iptv.summary(s); } // (a login refused fails here and keeps the lineup it had)
  if (s.kind === 'plexlive') return plexlive.refresh();
  return {}; // Plex and Jellyfin are always live
}

// What ffmpeg is given to play: the owner's link as it is, a friend's through the relay that checks every
// address on the way (lib/guardrelay.js), since ffmpeg does its own fetching.
const playUrl = (s, url, headers = '') => iptv.lanOk(s) ? url : guard.wrap(url, headers);

// A friend who is turned away takes their Live TV with them.
export function dropPerson(uid) {
  const theirs = list().filter(s => s.uid && s.uid === String(uid));
  if (!theirs.length) return;
  for (const s of theirs) { homeKept.drop(s.id); iptv.forget(s); }
  config.get().sources = list().filter(s => !theirs.includes(s));
  save();
}

export const isIptv = (s) => s.kind === 'xtream' || s.kind === 'm3u' || s.kind === 'streams';

// Stream links: each is one channel, and they are kept together as one source ("My streams").
const MAX_STREAMS = 200;
export async function addStream({ url, name }) {
  const item = { id: iptv.streamId(url), name: iptv.streamName(url, name), url };
  const s = list().find(x => x.kind === 'streams' && mineOf(x));
  if (!s) { await add({ kind: 'streams', name: iptv.STREAMS_GROUP, streams: [item], librariesChosen: true, shownSections: [] }); return item; }
  if (s.streams.some(x => x.id === item.id)) throw Object.assign(new Error('That stream is already in My streams.'), { status: 400 });
  if (s.streams.length >= MAX_STREAMS) throw Object.assign(new Error(`My streams holds ${MAX_STREAMS}. Remove one first.`), { status: 400 });
  s.streams.push(item);
  await iptv.refresh(s);
  save();
  return item;
}
// Taking the last one away takes the source with it.
export async function removeStream(sk, id) {
  const s = own(sk);
  if (s.kind !== 'streams' || !s.streams.some(x => x.id === id)) throw Object.assign(new Error('That stream isn’t here any more.'), { status: 404 });
  if (s.streams.length === 1) { await remove(sk); return { gone: true }; }
  s.streams = s.streams.filter(x => x.id !== id);
  s.favorites = (s.favorites || []).filter(x => x !== id);
  s.recent = (s.recent || []).filter(x => x !== id);
  await iptv.refresh(s);
  save();
  return { gone: false };
}

// ---- Browsing --------------------------------------------------------------------

// Which libraries are shown. Only libraries you ticked are shown: a new
// source shows nothing until you choose, and a library added later (say, an
// adult one) stays hidden until you tick it too.
function libState(s) {
  if (s.friend) { // a friend sees what Plex shares with them, until they choose here (friends.plexSet); a server someone else shares with them, nothing until turned on, as the owner's
    const set = theirSet(s.id);
    // (Through the guests' account: the libraries the owner chose for guests, and of those the ones this person left on.)
    const may = s.guest ? plex.guestLibs() : null;
    if (may) return { chosen: true, shown: Array.isArray(set.shown) ? set.shown.filter(k => may.has(String(k))) : [...may] };
    return Array.isArray(set.shown) ? { chosen: true, shown: set.shown } : s.shared ? { chosen: true, shown: [] } : { chosen: true, all: true };
  }
  if (s.shared) return { chosen: true, shown: ((config.get().sharedLibs || {})[s.machine] || {}).shown || [] }; // (a server a Plex friend shares with the owner: none shown until turned on in Settings)
  if (s.kind === 'stremio') return { chosen: true, all: true }; // (its rows are the person's own add-ons, in their order)
  if (s.kind === 'plex') return config.get().plexLibs || {};
  return { shown: s.shownSections, chosen: s.librariesChosen };
}
const hiddenOf = (s) => {
  if (libState(s).all) return { has: () => false };
  const shown = new Set((libState(s).shown || []).map(String));
  return { has: (key) => !shown.has(String(key)) };
};

export async function libraries(sk) {
  const s = own(sk, true);
  const all = s.kind === 'plex' ? await px(s, () => plex.libraries()) : s.kind === 'jellyfin' ? await jf.libraries(s) : s.kind === 'plexlive' ? [] : await iptv.libraries(s);
  const h = hiddenOf(s), may = s.guest ? plex.guestLibs() : null; // (a guest is offered only the libraries the owner chose for guests)
  return { chosen: !!libState(s).chosen, libraries: all.filter(l => !may || may.has(String(l.key))).map(l => ({ ...l, hidden: h.has(String(l.key)) })) };
}

export function setLibraries(sk, shown) {
  const s = own(sk, true);
  const list = (Array.isArray(shown) ? shown : []).map(String).slice(0, 500);
  if (s.friend) friends.setPlexSet(who.ctx().uid, s.id, { shown: list });
  else if (s.shared) config.update({ sharedLibs: { ...(config.get().sharedLibs || {}), [s.machine]: { shown: list } } });
  else if (s.kind === 'plex') config.update({ plexLibs: { shown: list, chosen: true } });
  else { s.shownSections = list; s.librariesChosen = true; save(); }
  homeKept.drop(sk); // a library just hidden must not linger on Home
}

// ---- A source that refused its saved sign-in ----------------------------------------------------
// Plex's token, a Jellyfin key or an IPTV login its service no longer takes. Where it is used, the card to connect it again
// (public/app.js); and the person is told once, as for any service (lib/notices.js), under the source's own id. The notice
// goes when that source answers again, or once it is gone (connected again, or removed). A friend's Plex has its own way
// back (lib/friends.js: their vehicle asks them to sign in again).
const okAt = new Map(); // `${person}|${source id}` -> when it last answered
const answered = (s) => okAt.set(`${who.acct()}|${s.id}`, Date.now());
const REFUSED = ['PLEX_UNLINKED', 'SOURCE_AUTH'];
function refusedBy(s, err) {
  if (!err || !REFUSED.includes(err.code) || (s.kind === 'plex' && who.isFriend())) return;
  if (err.code === 'PLEX_UNLINKED' && !plex.linked()) return; // (never linked, or unlinked here: nothing was ended)
  notices.ended(who.acct(), s.id);
}
// The answer of a read of one source, with what it says of its sign-in noted.
const watched = (s, p) => p.then((v) => { answered(s); return v; }, (err) => { refusedBy(s, err); throw err; });
/** For server.js: has this person's source answered since its notice (`at`), or is it gone? */
export function backSince(id, at) {
  try { get(id); } catch { return true; }
  return (okAt.get(`${who.acct()}|${id}`) || 0) > at;
}
/** A source's name, for what the owner is sent (lib/notify.js); '' when there is none by that id. */
export const nameOf = (id) => ((list().find(x => x.id === id) || (id === 'plex' ? { name: config.get().plexName || 'Plex' } : null)) || {}).name || '';

// Home rows per source, kept for a while: a slow or briefly unreachable server
// (Plex busy after a restart, a scan…) answers from the last good copy after
// 5 s instead of holding Home up, and the fresh copy replaces it when it lands.
const homeKept = new Map(); // `${who key}|${sk}` -> {at, data, pending}
homeKept.drop = (sk) => { for (const k of [...homeKept.keys()]) if (k.endsWith(`|${sk}`)) homeKept.delete(k); };
// What's watched just changed (marked watched, taken off Continue Watching, playback
// stopped): the next Home asks the source again instead of answering from the last 30 s.
export function homeChanged(sk) {
  homeGen++; // an answer already on its way was asked before the change: don't keep it as fresh
  for (const [k, v] of homeKept) if (k.endsWith(`|${sk}`)) { v.at = 0; v.pending = null; }
}
let homeGen = 0;
/** What a source's Home held is let go for everyone (who may see it, or what of it, just changed). */
export function forgetHome(sk) { homeGen++; homeKept.drop(sk); }
export async function home(sk) {
  const hk = `${who.ctx().key}|${sk}`;
  const kept = homeKept.get(hk);
  if (kept && !who.fresh() && Date.now() - kept.at < 30e3) return kept.data;
  const gen = homeGen;
  const job = kept && kept.pending || homeFresh(sk).then(data => { homeKept.set(hk, { at: gen === homeGen ? Date.now() : 0, data }); return data; })
    .finally(() => { const k = homeKept.get(hk); if (k && k.pending === job) k.pending = null; });
  if (!kept) return job;
  kept.pending = job;
  job.catch(() => {});
  return Promise.race([job, new Promise(r => setTimeout(r, 5000, { ...kept.data, stale: true }))]);
}

async function homeFresh(sk) {
  const s = get(sk);
  return s.kind === 'plex' || s.kind === 'jellyfin' ? watched(s, homeOf(s)) : homeOf(s); // (Live TV's Home is the lineup kept here: its provider answers at a refresh, below)
}
async function homeOf(s) {
  if (s.kind === 'youtube') return { continue: youtube.continueList(), sections: [] };
  // `browse`: rows for a source with no libraries of its own, which a phone shows as that source's tab
  // (the vehicle has pages of its own for them, so its Home leaves these out).
  if (s.kind === 'twitch') {
    const [mine, top] = await Promise.all([twitch.following().catch(() => []), twitch.top().catch(() => [])]);
    const live = mine.filter(c => c.live).map(c => c.live);
    return { continue: [], sections: [], browse: [...(live.length ? [{ title: 'Following', items: live }] : []), { title: 'Live now', items: top }] };
  }
  if (s.kind === 'ytmusic') return { continue: [], sections: [{ key: 'library', title: 'YouTube Music', type: 'music' }] };
  // Spotify is one music library (its pages are the Music pages).
  if (s.kind === 'spotify') return { continue: [], sections: [{ key: 'library', title: 'Spotify', type: 'music' }] };
  if (s.kind === 'stremio') return stremio.home();
  if (s.kind === 'plexlive') return { continue: [], sections: [] }; // (its channels are the Live TV page's)
  const hidden = hiddenOf(s);
  if (s.shared && !(libState(s).shown || []).length) return { continue: [], sections: [] }; // (nothing of it turned on: not asked at all)
  if (s.kind === 'plex') { const h = await px(s, () => plex.home(hidden)); return { continue: h.continue, sections: h.sections, rows: h.rows }; }
  if (s.kind === 'jellyfin') return jf.home(s, hidden);
  return iptv.home(s, hidden);
}

export async function section(sk, key, start, group, opts = {}) {
  const s = get(sk);
  if (hiddenOf(s).has(String(key))) throw Object.assign(new Error('That library is hidden'), { status: 404 });
  if (s.kind === 'stremio') return stremio.section(key, start);
  if (s.kind === 'plex') return px(s, () => plex.section(key, start, 60, opts));
  if (s.kind === 'jellyfin') return jf.section(s, key, start, 60, opts);
  if (s.kind === 'plexlive') throw Object.assign(new Error('That library is hidden'), { status: 404 });
  return iptv.section(s, key, start, 60, group);
}

// Library page extras: rows | genres | collections | letters. Plex and Jellyfin only.
// (Jellyfin collections aren't tied to a library, so they could show hidden ones: left out.)
export async function sectionExtra(sk, key, what, opts = {}) {
  const s = get(sk);
  if (hiddenOf(s).has(String(key))) throw Object.assign(new Error('That library is hidden'), { status: 404 });
  // Rows of one or two titles look broken; the A–Z bar is # and A–Z only (other scripts sort after Z).
  const tidy = (r) => r.rows ? { rows: r.rows.filter(x => x.items.length >= 3 || /continue/i.test(x.title)) }
    : r.letters ? { letters: r.letters.filter(x => /^[A-Z#]$/.test(x.letter)) } : r;
  const none = what === 'rows' ? { rows: [] } : what === 'letters' ? { letters: [] } : what === 'genres' ? { genres: [] } : { items: [] };
  if (s.kind === 'plex') {
    if (what === 'rows') return tidy({ rows: await px(s, () => plex.sectionRows(key)) });
    if (what === 'genres') return tidy({ genres: await px(s, () => plex.genres(key)) });
    if (what === 'collections') return tidy({ items: await px(s, () => plex.collections(key)) });
    if (what === 'letters') return tidy({ letters: await px(s, () => plex.letters(key, opts)) });
  }
  if (s.kind === 'jellyfin') {
    if (what === 'rows') return tidy({ rows: await jf.sectionRows(s, key) });
    if (what === 'genres') return tidy({ genres: await jf.genres(s, key) });
    if (what === 'letters') return tidy({ letters: await jf.letters(s, key, opts) });
  }
  if (!['rows', 'genres', 'collections', 'letters'].includes(what)) throw Object.assign(new Error('That isn’t here any more.'), { status: 404 });
  return none;
}

export async function search(sk, q) {
  const s = get(sk);
  if (s.kind === 'youtube') return { items: await youtube.search(q), channels: [] };
  if (s.kind === 'twitch') return { items: (await twitch.search(q)).filter(x => x.live).map(x => x.live), channels: [] }; // (channels that are live now)
  if (s.kind === 'spotify') return { ...(await spotify.search(q)), channels: [] };
  if (s.kind === 'ytmusic') return { ...(await ytmusic.search(q)), channels: [] };
  if (s.kind === 'stremio') return { items: await stremio.search(q), channels: [] };
  if (s.kind === 'plexlive') return { items: [], channels: await plexlive.search(q) };
  const hidden = hiddenOf(s);
  if (s.shared && !(libState(s).shown || []).length) return { items: [], channels: [] };
  if (s.kind === 'plex') return { items: await px(s, () => plex.search(q, hidden)), channels: [] };
  if (s.kind === 'jellyfin') return { items: await jf.search(s, q, hidden), channels: [] };
  return iptv.search(s, q, hidden);
}

export async function children(sk, id) {
  const s = get(sk);
  if (s.kind === 'youtube') return youtube.playlist(id);
  if (s.kind === 'spotify') return spotify.children(id);
  if (s.kind === 'ytmusic') return ytmusic.children(id);
  if (s.kind === 'stremio') return stremio.children(id);
  if (s.kind === 'plexlive') throw Object.assign(new Error('That isn’t here any more.'), { status: 404 });
  if (s.kind === 'plex') return px(s, () => plex.childrenOf(id));
  if (s.kind === 'jellyfin') return jf.children(s, id);
  return iptv.children(s, id);
}

// (`pick`: a title's version asked for, `v`, and what the car can take, `maxKbps` and `hevc`, to choose one by: Plex and Jellyfin.)
// An X video kept from the person's X pages (lib/xfiles.js); gone (a restart since), it is found again by opening X.
const xfileOf = (id) => xfiles.get(id) || (() => { throw Object.assign(new Error('Open X again to play this video.'), { status: 404, code: 'X_GONE' }); })();
/** The start of these X videos fetched ahead: the next ones of a run (public/shorts.js). One not kept is passed over. */
export const warmX = (ids) => { for (const v of ids.map(id => xfiles.get(id)).filter(Boolean)) relay.ahead(v.url); };
const PAGEVIDEO = { id: 'pagevideo', kind: 'pagevideo', name: 'Browser' }; // (a video from a page in Browser: lib/pagevideo.js)
const pageOf = (id) => pagevideo.get(who.ctx().uid, id) || (() => { throw Object.assign(new Error('Open the page in Browser again to play this video.'), { status: 404, code: 'PAGE_GONE' }); })();
export async function item(sk, id, { maxHeight = 1080, play = false, at = 0, ...pick } = {}) {
  const s = get(sk);
  if (s.kind === 'stremio') return stremioItem(id, { maxHeight, play });
  if (s.kind === 'xfile') { const v = xfileOf(id); return { sk, id, type: 'video', title: v.title, channel: v.name, live: false, duration: v.secs, viewOffset: 0, thumb: v.art, art: v.art, w: v.w, h: v.h, x: v.x || null, tracks: { audio: [], subs: [] } }; }
  if (s.kind === 'pagevideo') { const v = pageOf(id); return { sk, id, type: 'video', title: v.title, channel: v.host, live: v.live, duration: v.live ? 0 : v.secs, viewOffset: 0, w: v.w, h: v.h, tracks: { audio: [], subs: [] } }; }
  if (s.kind === 'spotify') return spotify.item(id);
  if (s.kind === 'ytmusic') return ytmusic.item(id);
  if (s.kind === 'twitch') {
    const v = await twitch.resolve(id, maxHeight);
    return { sk, id, type: 'video', title: v.title, channel: v.channel, live: v.live, began: v.began || undefined, duration: v.duration, viewOffset: 0, thumb: v.thumb, tracks: { audio: [], subs: [] } };
  }
  if (s.kind === 'youtube') {
    const v = await youtube.resolve(id, maxHeight); // the stream's height, so it's one lookup
    return {
      sk, id, type: 'video', title: v.title, channel: v.channel, channelId: /^UC[\w-]{22}$/.test(String(v.channelId || '')) ? v.channelId : undefined, live: v.live, began: v.began || undefined, duration: v.duration, viewOffset: youtube.resumeOf(id),
      thumb: youtube.thumb(id) + '&t=hq', tracks: { audio: [], subs: v.subs.map(x => ({ id: x.id, label: x.label })) },
    };
  }
  if (s.kind === 'plex') return px(s, () => plex.itemInfo(id, { ...pick, maxHeight }));
  if (s.kind === 'jellyfin') return jf.itemInfo(s, id, { ...pick, maxHeight });
  const loc = s.kind === 'plexlive' ? await plexlive.channel(id).then(c => ({ live: true, title: c.name, num: c.num, channelId: c.channelId, logo: c.logo })) : await iptv.locate(s, id);
  if (loc.live) {
    const out = { sk, id, type: 'live', title: loc.title, live: true, logo: loc.logo || undefined, fav: (s.favorites || []).includes(loc.channelId), tracks: { audio: [], subs: [] } };
    // A channel with a guide says what is on (`at`: then, for someone watching behind), as Prime Video's do; one without stays as it was.
    const p = await (s.kind === 'plexlive' ? plexlive.programmeAt(loc.channelId, at || Date.now()) : iptv.programmeAt(s, loc.channelId, at || Date.now())).catch(() => null);
    return p ? { ...out, guided: true, title: p.title || loc.title, station: loc.num ? `${loc.num} ${loc.title}` : loc.title, prog: p.prog, next: p.next } : out;
  }
  const info = await probe(playUrl(s, loc.url)).catch(() => null);
  return {
    sk, id, type: id.startsWith('ep.') ? 'episode' : 'movie', title: loc.title,
    duration: (info && info.duration) || loc.duration || 0, viewOffset: iptv.resumeOf(s, id, (info && info.duration) || loc.duration),
    tracks: info ? { audio: info.audio.map(a => ({ id: a.index, label: a.label })), subs: info.subs.map(x => ({ id: x.index, label: x.label })) } : { audio: [], subs: [] },
  };
}

// Music (Plex, Jellyfin, Spotify, YouTube Music): a library's front page, lists, playlists, an artist's tracks.
function musicOf(sk, key) {
  const s = get(sk);
  if (!['plex', 'jellyfin', 'spotify', 'ytmusic'].includes(s.kind)) throw Object.assign(new Error('That source has no music'), { status: 404 });
  if (s.kind !== 'spotify' && s.kind !== 'ytmusic' && key !== undefined && hiddenOf(s).has(String(key))) throw Object.assign(new Error('That isn’t here any more.'), { status: 404 });
  return s;
}
export async function musicHome(sk, key) { const s = musicOf(sk, key); return s.kind === 'ytmusic' ? ytmusic.musicHome() : s.kind === 'spotify' ? spotify.musicHome() : s.kind === 'plex' ? px(s, () => plex.musicHome(key)) : jf.musicHome(s, key); }
export async function musicList(sk, key, what, start, sort) { const s = musicOf(sk, key); return s.kind === 'ytmusic' ? ytmusic.musicList(what, start) : s.kind === 'spotify' ? spotify.musicList(what, start, 48) : s.kind === 'plex' ? px(s, () => plex.musicList(key, what, start, 60, sort)) : jf.musicList(s, key, what, start, 60, sort); }
export async function playlistItems(sk, id) { const s = musicOf(sk); return s.kind === 'ytmusic' ? ytmusic.playlistItems(id) : s.kind === 'spotify' ? spotify.playlistItems(id) : s.kind === 'plex' ? px(s, () => plex.playlistItems(id)) : jf.playlistItems(s, id); }
export async function allTracks(sk, id) { const s = musicOf(sk); return s.kind === 'ytmusic' ? ytmusic.allTracks(id) : s.kind === 'spotify' ? spotify.allTracks(id) : s.kind === 'plex' ? px(s, () => plex.allTracks(id)) : jf.allTracks(s, id); }

// The episode after this one (Plex and Jellyfin), for "Next episode" at the end.
export async function nextEpisode(sk, id) {
  const s = get(sk);
  if (s.kind === 'plex') return px(s, () => plex.nextEpisode(id));
  if (s.kind === 'jellyfin') return jf.nextEpisode(s, id);
  if (s.kind === 'stremio') return stremio.nextEpisode(id);
  return null;
}

async function ytPlayable(id, maxHeight) {
  const v = await youtube.resolve(id, maxHeight);
  // YouTube refuses big byte ranges, so files go through the local relay (live streams are HLS and don't).
  const via = (x) => v.live || x.hls ? { input: x.url, headers: x.headers, hls: !!x.hls } : { input: relay.register(x.url, x.headers), headers: '' };
  const vid = via(v.video);
  return {
    title: v.title, url: vid.input, headers: vid.headers, inputHls: !!vid.hls, live: v.live, duration: v.duration,
    dvr: v.live && vid.hls ? await youtube.dvrOf(vid.input, vid.headers) : null, // how far back this live stream can be played
    extraInputs: v.audio ? [via(v.audio)] : [],
    videoCodec: v.video.codec, height: v.video.height, bitrateKbps: v.video.kbps,
    stale: () => youtube.drop(id), // (its links refused: looked up again once by the stream route)
  };
}

// Stremio: the stream an add-on gave (lib/stremio.js picks which), read like any file.
// A torrent's first look waits while the streaming server finds it; a probe that fails then
// still plays, converted here.
async function stremioStream(id) {
  const st = await stremio.chosenStream(id);
  const at = stremio.addressOf(st);
  const info = at.url ? await probe(at.url, { headers: at.headers || undefined }).catch(() => ({})) : {};
  return { st, at, info };
}
async function stremioItem(id, { maxHeight, play }) {
  const base = await stremio.info(id);
  if (!play || base.type === 'show' || base.type === 'season') return base;
  const [{ st, at, info }, subs] = await Promise.all([stremioStream(id), stremio.addonSubtitles(id).catch(() => [])]);
  const stream = { name: st.name, addon: st.addon, lines: st.lines, count: st.list.filter(x => x.playable).length };
  if (at.ytId) { const v = await youtube.resolve(at.ytId, maxHeight); return { ...base, duration: v.duration, stream, tracks: { audio: [], subs: [] } }; }
  return {
    ...base, duration: info.duration || base.duration, live: !!base.live, stream,
    tracks: {
      audio: (info.audio || []).map(a => ({ id: a.index, label: a.label })),
      subs: [...(info.subs || []).map(x => ({ id: x.index, label: x.label })), ...subs.map((x, i) => ({ id: `a${i}`, label: `${trackLabel(x.lang, '', 'Subtitles')}${x.n > 1 ? ` ${x.n}` : ''}` }))],
    },
  };
}
async function stremioPlayable(id, { audio, maxHeight }) {
  const { st, at, info } = await stremioStream(id);
  if (at.ytId) return ytPlayable(at.ytId, maxHeight);
  const chosen = (info.audio || []).find(a => a.index === audio);
  const live = st.how === 'url' && (await stremio.info(id).catch(() => ({}))).live;
  return {
    title: st.name, url: at.url, headers: at.headers, live: !!live, duration: live ? 0 : (info.duration || 0),
    videoCodec: info.videoCodec, height: info.height, bitrateKbps: info.bitrateKbps, interlaced: info.interlaced, bitDepth: info.bitDepth, hdr: info.hdr, profile: info.profile,
    audioStream: chosen ? chosen.index : undefined,
    // (an add-on's link its host refused: the add-ons asked again once by the stream route. A torrent's address is the streaming
    // server's, made from the torrent itself: asking again gives the same one, so it has none. A YouTube one has YouTube's, above.)
    stale: st.how === 'url' ? () => stremio.dropStreams(id, st) : undefined,
  };
}

// Everything the stream endpoint needs to build the ffmpeg command.
export async function playable(sk, id, { audio, maxHeight = 1080, ...pick } = {}) {
  const s = get(sk);
  if (s.kind === 'xfile') { const v = xfileOf(id); return { title: v.title, url: relay.register(v.url, ''), headers: '', duration: v.secs, extraInputs: [], height: v.h || undefined, live: false }; } // (a plain file, through the local relay as YouTube's are)
  if (s.kind === 'pagevideo') return pagevideo.playable(pageOf(id), maxHeight);
  if (s.kind === 'spotify') return { spotify: true, audioOnly: true, duration: ((await spotify.item(id).catch(() => null)) || {}).duration || 0 }; // played by lib/spotify.js, not from an address
  if (s.kind === 'ytmusic') {
    const p = await ytmusic.playable(id);
    // (a plain file goes through the local relay, as YouTube's videos do)
    return { ...(p.hls ? { ...p, inputHls: true } : { ...p, url: relay.register(p.url, p.headers), headers: '' }), stale: () => ytmusic.stale(id) };
  }
  if (s.kind === 'twitch') {
    const v = await twitch.resolve(id, maxHeight);
    return { title: v.title, url: v.video.url, headers: v.video.headers, inputHls: true, live: v.live, duration: v.duration, extraInputs: [], videoCodec: v.video.codec, height: v.video.height, bitrateKbps: v.video.kbps,
      fromTime: v.live ? null : (t) => twitch.fromTime(v.video.url, t), stale: () => twitch.drop(id) }; // a past broadcast is started partway in by cutting its list (see lib/twitch.js)
  }
  if (s.kind === 'youtube') return ytPlayable(id, maxHeight);
  if (s.kind === 'stremio') return stremioPlayable(id, { audio, maxHeight });
  // (A server a Plex friend shares: played as its Plex decides, the file as it is or its conversion, subtitles drawn in. server.js)
  if (s.kind === 'plex') return px(s, () => plex.playable(id, { audio, ...pick, maxHeight })).then(p => s.shared ? { ...p, plexOnly: true } : p);
  if (s.kind === 'jellyfin') return jf.playable(s, id, { audio, ...pick, maxHeight });
  if (s.kind === 'plexlive') return plexlivePlayable(id, maxHeight);
  const loc = await iptv.locate(s, id);
  if (loc.live) loc.url = await iptv.pickVariant(loc.url, maxHeight, iptv.lanOk(s), loc.headers); // (one picture size, see lib/iptv.js)
  // Headers a channel asks for (a Referer, a browser's name): ffmpeg sends the owner's; the relay sends a friend's.
  const headers = iptv.lanOk(s) ? (loc.headers || '') : '';
  loc.url = playUrl(s, loc.url, loc.headers);
  const info = await probe(loc.url, { live: loc.live, headers: headers || undefined }).catch(e => {
    if (!loc.live) return {};
    console.warn(`IPTV channel: ${e.message}`);
    // A provider's login counts how many streams are open; a link from a list has no such limit, it has just stopped answering.
    throw Object.assign(new Error(s.kind === 'xtream' ? 'The provider didn’t send this channel. Most plans allow one or two streams at a time.' : 'This channel’s link didn’t answer. Lists often carry links that have stopped working.'), { status: 502, code: 'PROVIDER' });
  });
  if (loc.live) { iptv.touchRecent(s, id); keep(s); }
  const chosen = (info.audio || []).find(a => a.index === audio);
  return {
    title: loc.title, url: loc.url, headers: headers || undefined, live: loc.live,
    duration: loc.live ? 0 : (info.duration || loc.duration || 0),
    videoCodec: info.videoCodec, height: info.height, bitrateKbps: info.bitrateKbps, interlaced: info.interlaced, bitDepth: info.bitDepth, hdr: info.hdr, profile: info.profile,
    audioStream: chosen ? chosen.index : undefined,
    sound: info.audio ? info.audio.length > 0 : undefined, // (a multi-view's tile reads no sound from a channel that has none: lib/multiview.js)
  };
}

// A Plex channel plays as a Live TV channel does: one picture size picked from its list (iptv.pickVariant), probed, and
// repackaged by ffmpeg. Its address and the addresses its lists name carry the person's Plex token, so ffmpeg is always given
// the relay's address on this machine (lib/guardrelay.js), whoever is watching: the token is never on ffmpeg's command line or
// in a log line. Its pieces' addresses can have no file ending (Plex's advertisements): read as HLS, which allows them.
async function plexlivePlayable(id, maxHeight) {
  const loc = await plexlive.locate(id);
  const url = guard.wrap(await iptv.pickVariant(loc.url, maxHeight, false));
  const info = await probe(url, { live: true, hls: true }).catch(e => {
    console.warn(`Plex channel: ${e.message}`);
    throw Object.assign(new Error('Plex didn’t send this channel. Try again, or try another channel.'), { status: 502, code: 'PROVIDER' });
  });
  plexlive.touchRecent(id);
  return { title: loc.title, url, inputHls: true, live: true, duration: 0, videoCodec: info.videoCodec, height: info.height, bitrateKbps: info.bitrateKbps, interlaced: info.interlaced, bitDepth: info.bitDepth, hdr: info.hdr, profile: info.profile, sound: info.audio ? info.audio.length > 0 : undefined };
}

export async function progress(sk, id, state, time, duration) {
  const s = get(sk);
  if (s.kind === 'spotify') return spotify.progress(state);
  if (s.kind === 'twitch' || s.kind === 'ytmusic' || s.kind === 'xfile' || s.kind === 'pagevideo') return; // (nothing is kept about what was played there)
  if (s.kind === 'stremio') return stremio.progress(id, state, time, duration);
  if (s.kind === 'youtube') {
    const v = await youtube.details(id).catch(() => ({ id, title: '', channel: '', duration })); // (the lookup that plays, whatever its height: no new one)
    youtube.recordProgress({ ...v, id }, state, time);
    if (state === 'playing') youtube.markWatched(id);
    return;
  }
  if (s.kind === 'plex') return px(s, () => plex.timeline(id, state, time, duration));
  if (s.kind === 'jellyfin') return jf.progress(s, id, state, time);
  if (id.startsWith('live.')) return;
  // IPTV has no server-side resume, so keep it here; write at most once a minute while playing.
  const k = `${s.lent ? `${who.acct()}|` : ''}${sk}:${id}`;
  if (state === 'playing' && Date.now() - (lastResumeSave.get(k) || 0) < 60e3) return;
  lastResumeSave.set(k, Date.now());
  iptv.setResume(s, id, time, duration);
  keep(s);
}
const lastResumeSave = new Map();

// Watched status and Continue Watching live on the media server (Plex, Jellyfin); YouTube's are TesFlix's own.
const noWatched = () => Object.assign(new Error('This source doesn’t keep watched status'), { status: 400 });
export async function setWatched(sk, id, watched) {
  const s = get(sk);
  if (s.kind === 'plex') return px(s, () => plex.setWatched(id, watched));
  if (s.kind === 'jellyfin') return jf.setWatched(s, id, watched);
  if (s.kind === 'youtube') return youtube.setWatched(id, watched); // (TesFlix keeps YouTube's Continue watching itself)
  if (s.kind === 'stremio') return stremio.setWatched(id, watched); // (written to the person's Stremio library, as its apps do)
  throw noWatched();
}

export async function image(sk, q, w, h) {
  const s = get(sk);
  if (s.kind === 'spotify') return spotify.image(q);
  if (s.kind === 'ytmusic') return ytmusic.image(q, w);
  if (s.kind === 'stremio') return stremio.image(q);
  if (s.kind === 'youtube') {
    if (q.ch) { // a live channel's picture (only ones the Live page listed)
      const u = youtube.avatarUrl(String(q.ch));
      if (!u) throw Object.assign(new Error('Bad image'), { status: 404 });
      return fetch(u.replace(/=s\d+[^/]*$/, '=s88-c-k-c0x00ffffff-no-rj'), { signal: AbortSignal.timeout(10000) });
    }
    const id = String(q.id || '');
    if (!/^[\w-]{11}$/.test(id)) throw Object.assign(new Error('Bad image'), { status: 400 });
    // Shorts have a portrait frame (oar2); videos a 16:9 one.
    const r = await fetch(`https://i.ytimg.com/vi/${id}/${q.t === 'short' ? 'oar2' : q.t === 'hq' ? 'hq720' : 'mqdefault'}.jpg`, { signal: AbortSignal.timeout(10000) });
    return r.ok ? r : fetch(`https://i.ytimg.com/vi/${id}/mqdefault.jpg`, { signal: AbortSignal.timeout(10000) });
  }
  if (s.kind === 'plex') return px(s, () => plex.image(q, w, h));
  if (s.kind === 'jellyfin') return jf.image(s, q, w, h);
  if (s.kind === 'plexlive') return plexlive.image(q);
  return iptv.image(s, q);
}

// A server a Plex friend shares: its subtitles come drawn into the picture by its Plex (`subtitles=burn`, the main screen's
// choice, in the one stream its followers copy). Never fetched alone: inside the film that means downloading it.
export function subsInPicture(sk) { if (!String(sk).startsWith('plex-')) return false; try { const s = get(sk); return s.kind === 'plex' && !!s.shared; } catch { return false; } }

// win: { from, len } asks for one stretch of a track that sits inside the video file (the rest come whole).
// pick: the person chose the track just now (YouTube: may be asked again sooner after a refusal, lib/youtube.js subtitle()).
export async function subtitle(sk, id, subId, win = {}, { pick = false } = {}) {
  const s = get(sk);
  if (s.kind === 'plex' && s.shared) throw Object.assign(new Error('This title’s subtitles come in the picture'), { status: 404, code: 'SUBS_IN_PICTURE' }); // (404: a screen asks no more)
  if (s.kind === 'youtube') return youtube.subtitle(id, String(subId), { pick }); // (kept, shared and spaced out there)
  if (s.kind === 'plex') return px(s, () => plex.subtitle(id, subId, win));
  if (s.kind === 'jellyfin') return jf.subtitle(s, id, subId);
  if (s.kind === 'stremio') {
    const a = /^a(\d{1,2})$/.exec(String(subId));
    if (a) {
      const sub = (await stremio.addonSubtitles(id))[Number(a[1])];
      if (!sub) throw Object.assign(new Error('No such subtitles'), { status: 404 });
      return subtitlesToVtt(`stremio:${sub.url}`, { input: stremio.forFfmpeg(sub.url).url });
    }
    const { at } = await stremioStream(id);
    if (!at.url) throw Object.assign(new Error('No such subtitles'), { status: 404 });
    return subtitlesToVtt(`stremio:${at.url}:${subId}`, { input: at.url, headers: at.headers || undefined, streamIndex: Number(subId), ...win });
  }
  if (s.kind === 'plexlive') throw Object.assign(new Error('No captions for live channels'), { status: 404 });
  const loc = await iptv.locate(s, id);
  if (loc.live) throw Object.assign(new Error('No captions for live channels'), { status: 404 });
  return subtitlesToVtt(`${sk}:${id}:${subId}`, { input: playUrl(s, loc.url), streamIndex: Number(subId), ...win });
}

// ---- Live TV -------------------------------------------------------------------------

// Live TV as one list: every provider this person has added, and Plex Channels when they have turned it on, together.
const isLive = (s) => isIptv(s) || s.kind === 'plexlive';
const tvOf = (s) => (s.kind === 'plexlive' ? plexlive : iptv); // (the two answer the Live TV page's questions the same way)
const liveMine = () => all().filter(isLive);
// Groups with the same name are one group. A group a provider's Settings hides is left out of it.
export async function liveGroupsAll() {
  const counts = new Map();
  let favorites = 0, recent = 0, all = 0;
  for (const s of liveMine()) {
    const g = await tvOf(s).liveGroups(s).catch(() => null); // (one provider that can't be read doesn't empty the page)
    if (!g) continue;
    favorites += g.favorites; recent += g.recent; all += g.all || 0;
    for (const x of g.groups) if (!x.hidden) counts.set(x.name, (counts.get(x.name) || 0) + x.count);
  }
  return { favorites, recent, all, groups: [...counts].map(([name, count]) => ({ name, count })) };
}
// All: every channel of every Live TV source, as one list in the order the sources are listed (a person's own providers,
// then Plex Channels), each in its own order. Long (a provider can have thousands), so it is handed out a part at a time:
// {channels, total, next} (`next`: where the next part starts, or null). A channel names its provider where two in the
// whole list share a name. Exported for the test.
export const ALL_PART = 80;
export async function liveAllPart(start = 0, opts = {}) {
  const mine = liveMine();
  const got = await Promise.allSettled(mine.map(s => tvOf(s).liveAll(s)));
  const order = got.flatMap((x, k) => (x.status === 'fulfilled' ? x.value.map(c => ({ ...c, s: mine[k] })) : []));
  if (!order.length && got.length && got.every(x => x.status === 'rejected')) throw got[0].reason; // (none could be read: say why)
  const names = new Map();
  for (const c of order) { const k = String(c.name).toLowerCase(); names.set(k, (names.get(k) || new Set()).add(c.s.id)); }
  const from = Math.max(0, Math.floor(Number(start) || 0)), part = order.slice(from, from + ALL_PART);
  const runs = []; // (the part's channels source by source, in order)
  for (const c of part) { const r = runs[runs.length - 1]; if (r && r.s === c.s) r.ids.push(c.id); else runs.push({ s: c.s, ids: [c.id] }); }
  const lists = await Promise.all(runs.map(r => tvOf(r.s).liveChannels(r.s, ':ids', { ...opts, ids: r.ids }).then(x => x.channels, () => [])));
  const shared = (c) => (names.get(String(c.name).toLowerCase()) || new Set()).size > 1;
  const channels = lists.flatMap((l, k) => l.map(({ at, ...c }) => (shared(c) ? { ...c, from: runs[k].s.name } : c)));
  return { channels, total: order.length, next: from + ALL_PART < order.length ? from + ALL_PART : null };
}
// Join each provider's channels for a group. Exported for the test.
// lists: [{from: the provider's name, channels}]. Recent is latest first; a channel names its provider only where two share a name.
export function joinChannels(lists, group, max = 400) {
  let out = lists.flatMap(l => l.channels.map(c => ({ ...c, from: l.from })));
  if (group === ':recent') out.sort((a, b) => (b.at || 0) - (a.at || 0));
  out = out.slice(0, max);
  const names = new Map();
  for (const c of out) { const k = String(c.name).toLowerCase(); names.set(k, (names.get(k) || new Set()).add(c.sk)); }
  return out.map(({ from, at, ...c }) => names.get(String(c.name).toLowerCase()).size > 1 ? { ...c, from } : c);
}
// `opts.grid`: each channel with its programmes, as the page's grid draws them (`airs`).
export async function liveChannelsAll(group, opts = {}) {
  if (group === ':all') return liveAllPart(opts.start, opts);
  const mine = liveMine().filter(s => String(group).startsWith(':') || !(s.hiddenGroups || []).includes(group));
  const got = await Promise.allSettled(mine.map(s => tvOf(s).liveChannels(s, group, opts).then(r => ({ from: s.name, channels: r.channels }))));
  const lists = got.filter(x => x.status === 'fulfilled').map(x => x.value);
  if (!lists.length && got.length) throw got[0].reason; // (none could be read: say why)
  return { channels: joinChannels(lists, group) };
}
export async function liveGroups(sk) { const s = get(sk); return tvOf(s).liveGroups(s); }
export async function liveChannels(sk, group, opts = {}) { const s = get(sk); return tvOf(s).liveChannels(s, group, opts); }
// The guide for channels the page draws that came without it (`later`: Plex Channels, whose guides are asked for one channel
// at a time): now and next, and for a stretch of the grid (`win`: {from, to}) its programmes. A provider's list carries all it has.
export async function liveGuide(sk, ids, win) { const s = get(sk); return s.kind === 'plexlive' ? plexlive.guide(ids, win) : { channels: [] }; }
export function favorite(sk, channel, on) {
  const s = get(sk);
  if (s.kind === 'twitch') return twitch.follow(channel, on);
  if (s.kind === 'plexlive') return plexlive.toggleFavorite(channel, on);
  iptv.toggleFavorite(s, channel, on); keep(s);
}
