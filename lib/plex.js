// Plex: account linking (PIN flow, run from this server so Plex sees your own
// home IP), server discovery, library browsing and progress reporting.
// The Plex token never leaves this server; the car only sees our own API.
import crypto from 'node:crypto';
import * as config from './config.js';
import * as who from './who.js';
import { settings } from './config.js';
import { subtitlesToVtt, trackLabel, TEXT_SUBS } from './probe.js';
import { pickVersion, versionOf } from './ffmpeg-args.js';
import { guardedFetch, readCapped, webUrl, LOCAL } from './netguard.js';
import * as guard from './guardrelay.js';
import * as log from './log.js';
import * as watch from './watchstate.js';
import { isFinished } from '../public/finished.js';

// A friend's own Plex server (one on their account that isn't the owner's) is reached from inside the owner's home,
// like their Live TV: at its address on the internet only, with the checks of lib/netguard.js on every fetch, and
// through the relay for what ffmpeg reads. So is a server a Plex friend shares with the owner. Such a server is marked
// `guarded`. The owner's server, and a friend's use of it, is fetched as it always was.
const sfetch = (s, url, opts = {}) => s && s.guarded ? guardedFetch(url, { method: opts.method, headers: opts.headers, signal: opts.signal }) : fetch(url, opts);
/** What ffmpeg is given for something on this server: {url, headers}. */
const forFfmpeg = (s, url, headers) => s.guarded ? { url: guard.wrap(url, headers), headers: '' } : { url, headers };
/** The addresses to try for a server from plex.tv's list, in order. `publicOnly`: those on the internet, and none on a home network. Exported for the test. */
export function candidatesOf(s, publicOnly = false) {
  const conns = [...(s.connections || [])].filter(c => !c.relay).sort((a, b) => (b.local ? 1 : 0) - (a.local ? 1 : 0));
  const out = [];
  for (const c of conns) {
    out.push(c.uri);
    if (c.local && c.address && c.port) out.push(`http://${c.address}:${c.port}`);
  }
  return publicOnly ? out.filter(u => webUrl(u)) : out.filter(Boolean);
}

const PLEX_TV = (process.env.PLEX_TV_URL || 'https://plex.tv') + '/api/v2'; // override only for tests

export function headers(token) {
  const h = {
    Accept: 'application/json',
    'X-Plex-Product': 'TesFlix',
    'X-Plex-Version': '0.1.0',
    'X-Plex-Client-Identifier': config.get().clientId,
    'X-Plex-Device-Name': 'TesFlix server',
    'X-Plex-Platform': 'Chrome',
  };
  if (token) h['X-Plex-Token'] = token;
  return h;
}

// ---- What failed, said by side and step -----------------------------------------------
// A failure towards plex.tv or a Plex server says which of the two it was and what was being done, in the message a
// person sees and in the problem's detail (`raw`): "plex.tv didn’t answer in 10 s (asking where the Plex server is)",
// "The Plex server didn’t answer in 15 s (/library/sections)". Never a token, a query or an address.
const secs = (ms) => `${Math.round(ms / 100) / 10} s`;
const timedOut = (e) => !!e && (e.name === 'TimeoutError' || (!!e.cause && e.cause.name === 'TimeoutError'));
/** One failed try, in a few words: "no answer in 5 s", "no connection (ECONNREFUSED)". */
const tryOf = (e, ms) => timedOut(e) ? `no answer in ${secs(ms)}` : `no connection (${(e && e.cause && e.cause.code) || (e && e.code) || (e && e.name) || 'failed'})`;
const tail = (step, tries) => ` (${step})${tries.length > 1 ? `; tries: ${tries.join(', ')}` : ''}`;

// plex.tv's reads (GET) are tried up to three times when there is no answer, no connection or a 5xx: 5 s, then 5 s, then
// 10 s, with a short pause between. A stuck connection is usually through on the next try, and the whole wait stays near
// 20 s, well inside the minute a page waits. An answer plex.tv gives (401, 403, 404) is its answer and isn't asked again.
// Sign-in steps that change something (the PIN and profile-switch POSTs) are asked once. Exported for the test.
export const tvTries = { limits: [5000, 5000, 10000], pauses: [500, 1000] };
async function tvAsk(url, { method = 'GET', headers: h, step, retry = method === 'GET', limits = tvTries.limits }) {
  const each = retry ? limits : limits.slice(-1);
  const tries = [];
  for (let i = 0; i < each.length; i++) {
    if (i) await new Promise(r => setTimeout(r, tvTries.pauses[i - 1] ?? 1000));
    const last = i === each.length - 1;
    let r;
    try { r = await fetch(url, { method, headers: h, signal: AbortSignal.timeout(each[i]) }); }
    catch (err) {
      tries.push(tryOf(err, each[i]));
      if (!last) { log.note({ svc: 'plex', op: 'plex.tv asked again', error: `${tries[i]} (${step})` }); continue; }
      const late = timedOut(err);
      throw Object.assign(new Error(late ? 'plex.tv didn’t answer in time. Try again.' : 'plex.tv couldn’t be reached. Try again.'),
        { status: late ? 504 : 502, raw: `plex.tv ${late ? `didn’t answer in ${secs(each[i])}` : `couldn’t be reached: ${tries[i]}`}${tail(step, tries)}` });
    }
    if (r.status >= 500 && !last) {
      tries.push(`answered ${r.status}`);
      if (r.body) r.body.cancel().catch(() => {});
      log.note({ svc: 'plex', op: 'plex.tv asked again', error: `${tries[i]} (${step})` });
      continue;
    }
    r.tries = [...tries, r.ok ? 'answered' : `answered ${r.status}`]; r.limit = each[i];
    return r;
  }
}
/** plex.tv answered, but not with what was asked for. A 5xx is plex.tv's trouble (502); a 4xx is passed on as it was. */
const tvRefused = (r, step) => Object.assign(new Error('plex.tv didn’t answer. Try again.'), { status: r.status >= 500 ? 502 : r.status, raw: `plex.tv answered ${r.status}${tail(step, r.tries)}` });
/** The answer's body, which can also stop coming. */
async function tvBody(r, step, read) {
  try { return await read(); }
  catch (err) {
    const late = timedOut(err);
    throw Object.assign(new Error(late ? 'plex.tv didn’t answer in time. Try again.' : 'plex.tv couldn’t be reached. Try again.'),
      { status: late ? 504 : 502, raw: `plex.tv stopped answering part way: ${tryOf(err, r.limit)}${tail(step, r.tries)}` });
  }
}
// What each plex.tv request is for, in plain words (a caller can say it more exactly).
const STEPS = [[/^\/resources/, 'listing the Plex servers'], [/^\/pins\/[^/?]+/, 'checking a Plex sign-in'], [/^\/pins/, 'starting a Plex sign-in'],
  [/^\/user\b/, 'reading the Plex account'], [/^\/home\/users\/[^/]+\/switch/, 'switching Plex Home profile'], [/^\/home\/users/, 'listing Plex Home profiles']];
const stepOf = (p) => (STEPS.find(([re]) => re.test(p)) || [])[1] || p.split('?')[0];

async function plexTv(pathAndQuery, { method = 'GET', token, step = stepOf(pathAndQuery), retry } = {}) {
  const r = await tvAsk(PLEX_TV + pathAndQuery, { method, headers: headers(token), step, retry });
  if (r.status === 401) throw Object.assign(new Error('Plex rejected the saved sign-in. Link Plex again.'), { status: 401, code: 'PLEX_UNLINKED' }); // (plex.tv refused the token itself: not "didn't answer")
  if (!r.ok) { console.warn(`plex.tv answered ${r.status} (${step})`); throw tvRefused(r, step); }
  return tvBody(r, step, () => r.json());
}
export { plexTv };

// The people this account shares with and its Plex Home, from plex.tv's older
// XML list (what Plex's "Manage Library Access" page shows), with which servers
// and how many libraries each can see.
const unxml = (s) => s.replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const attrs = (s) => Object.fromEntries([...s.matchAll(/([\w:]+)="([^"]*)"/g)].map(m => [m[1], unxml(m[2])]));
export async function plexUsers(c = who.ctx()) {
  const step = 'listing who the Plex server is shared with';
  const r = await tvAsk((process.env.PLEX_TV_URL || 'https://plex.tv') + '/api/users/', {
    headers: { ...headers(account(c).home), Accept: 'application/xml' }, step, limits: [8000, 8000, 15000], // (a long list for a big account: its last try has the 15 s it always had)
  });
  if (!r.ok) { console.warn(`plex.tv answered ${r.status} (${step})`); throw tvRefused(r, step); }
  const xml = await tvBody(r, step, () => r.text());
  return [...xml.matchAll(/<User\b([^>]*?)(\/>|>([\s\S]*?)<\/User>)/g)].map(m => {
    const u = attrs(m[1]);
    const servers = [...(m[3] || '').matchAll(/<Server\b([^>]*?)\/?>/g)].map(s => attrs(s[1]))
      .map(s => ({ machine: s.machineIdentifier || '', libraries: Number(s.numLibraries) || 0, all: s.allLibraries === '1' }));
    // plex.tv's avatar address carries the account's uuid.
    const uuid = ((u.thumb || '').match(/\/users\/([0-9a-f]{8,})\//i) || [])[1] || '';
    return { id: u.id, uuid, title: u.title || u.username || '', username: u.username || '', email: u.email || '',
      thumb: u.thumb || '', home: u.home === '1', restricted: u.restricted === '1', servers };
  });
}

// ---- Plex Discover (public titles, for the sign-in screen) ----------------------------
// The sign-in screen shows before anyone signs in, so its posters come from Plex's
// public Trending/Popular lists: never the owner's library, watchlist or activity.
const DISCOVER = process.env.PLEX_DISCOVER_URL || 'https://discover.provider.plex.tv'; // override only for tests
const PUBLIC_HUB = /trend|popular|top/i;
const PERSONAL_HUB = /watchlist|continue|friend|recommend|because|history|activity|for you|your|\bmy\b/i;
async function discoverGet(path) {
  const url = (/^https?:/.test(path) ? path : DISCOVER + path);
  const r = await fetch(url + (url.includes('?') ? '&' : '?') + 'includeMeta=1', { headers: headers(account(who.OWNER).home), signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw Object.assign(new Error(`Plex Discover answered ${r.status}`), { status: 502 });
  return r.json();
}
export async function discoverPosters(max = 40) {
  const home = await discoverGet('/hubs/sections/home');
  const hubs = ((home.MediaContainer || {}).Hub || []).filter(h => {
    const name = `${h.hubIdentifier || ''} ${h.title || ''}`;
    return PUBLIC_HUB.test(name) && !PERSONAL_HUB.test(name);
  });
  const out = [];
  for (const h of hubs.slice(0, 6)) {
    let items = h.Metadata || [];
    if (items.length < 8 && h.key) { try { items = ((await discoverGet(h.key)).MediaContainer || {}).Metadata || items; } catch {} }
    for (const m of items) if ((m.type === 'movie' || m.type === 'show') && m.thumb && !out.includes(m.thumb)) out.push(m.thumb);
    if (out.length >= max) break;
  }
  return out.slice(0, max);
}
// One of those posters. Only Plex's own hosts and TMDB; the token goes to Discover only.
export async function discoverImage(thumb) {
  let url = thumb.startsWith('/') ? DISCOVER + thumb : thumb;
  const host = new URL(url).hostname;
  const own = url.startsWith(DISCOVER);
  if (!own && !/(^|\.)plex\.tv$/.test(host) && host !== 'image.tmdb.org') throw Object.assign(new Error('Not a Plex image'), { status: 404 });
  if (host === 'image.tmdb.org') url = url.replace('/t/p/original/', '/t/p/w342/');
  const r = await fetch(url, { headers: own ? headers(account(who.OWNER).home) : {}, signal: AbortSignal.timeout(10000) });
  const type = r.headers.get('content-type') || '';
  if (!r.ok || !type.startsWith('image/')) throw Object.assign(new Error(`Poster answered ${r.status}`), { status: 502 });
  const body = Buffer.from(await r.arrayBuffer());
  if (body.length > 3e6) throw Object.assign(new Error('Poster too big'), { status: 502 });
  return { type, body };
}

// ---- Linking -------------------------------------------------------------

export async function startLink() {
  const pin = await plexTv('/pins', { method: 'POST' }); // short code for plex.tv/link
  return { id: pin.id, code: pin.code, expiresIn: pin.expiresIn };
}

// "Sign in with Plex" on a phone: a strong PIN plus Plex's own sign-in page,
// which sends the phone back to `forwardUrl` when you approve.
export async function startPhoneLink(forwardUrl) {
  const pin = await plexTv('/pins?strong=true', { method: 'POST' });
  const q = new URLSearchParams({
    clientID: config.get().clientId, code: pin.code, forwardUrl,
    'context[device][product]': 'TesFlix', 'context[device][device]': 'TesFlix server',
  });
  return { id: pin.id, authUrl: `https://app.plex.tv/auth#?${q}` };
}

// Who signed in on a phone-sign-in PIN, and their token.
export async function pinUser(id) {
  const pin = await plexTv(`/pins/${encodeURIComponent(id)}`, { retry: false }); // (the page asks again by itself every few seconds)
  if (!pin.authToken) return null;
  return { user: await plexTv('/user', { token: pin.authToken }), token: pin.authToken };
}

// Use a sign-in's token as the Plex source (only when none is linked yet).
export function linkWith(token, user) {
  config.update({ plex: { token, user: user.username || user.title || '' } });
  forgetServers();
}

export async function checkLink(id) {
  const pin = await plexTv(`/pins/${encodeURIComponent(id)}`, { retry: false }); // (polled, as above)
  if (!pin.authToken) return { linked: false };
  const user = await plexTv('/user', { token: pin.authToken }).catch(() => ({}));
  config.update({ plex: { token: pin.authToken, user: user.username || user.title || '' } });
  forgetServers();
  return { linked: true, user: config.get().plex.user };
}

export function unlink() {
  config.update({ plex: null, plexLibs: null }); // a relinked Plex chooses its libraries again
  forgetServers();
}

const friendOf = (uid) => (config.get().friends || {})[uid];
export const linked = () => who.isFriend() ? !!(friendOf(who.ctx().uid) || {}).token : !!(config.get().plex && config.get().plex.token);
export const userName = () => who.isFriend() ? (friendOf(who.ctx().uid) || {}).username || '' : (config.get().plex && config.get().plex.user) || '';

// ---- Whose Plex account --------------------------------------------------------
// The owner's is the linked one (config.plex). A friend's is the one they signed
// in with (config.friends[uid].token). A Plex Home profile picked on a car has its
// own token, kept when it was picked (config.plexProfiles / friend.profiles).
// `home` is the account's own token: it lists and switches profiles.
export function account(c = who.ctx()) {
  const cfg = config.get();
  if (c.role === 'friend') {
    const f = friendOf(c.uid);
    if (!f || !f.token) throw Object.assign(new Error('Sign in with Plex again'), { status: 401, code: 'AUTH' });
    const p = c.profile && (f.profiles || {})[c.profile];
    return { token: p ? p.token : f.token, home: f.token };
  }
  const t = cfg.plex && cfg.plex.token;
  if (!t) throw Object.assign(new Error('Plex isn’t linked yet'), { status: 409, code: 'PLEX_UNLINKED' });
  const p = c.profile && (cfg.plexProfiles || {})[c.profile];
  return { token: p ? p.token : t, home: t };
}

// ---- Server discovery ----------------------------------------------------
// "home" is the owner's Plex server, the one TesFlix was set up with. A friend
// reaches it at the same address with their own access token; a friend's other
// servers are found from their account and get their own source ("plex-<id>").

let own = null; // the owner's server {base, token, name, machine}
const servers = new Map(); // `${who key}|${machine}` -> {base, token, name, machine}
const resourceCache = new Map(); // who key -> {at, list}
// One lookup at a time: whoever needs what is already being looked up waits for that lookup ('own', 'srv|<key>|<machine>',
// 'list|<key>'). A failed one isn't kept, so the next caller asks again. Forgetting an account takes its lookups out of
// here too; a lookup taken out answers its own callers and keeps nothing (it may be the account before a relink).
const inHand = new Map();
function once(k, run) {
  const had = inHand.get(k);
  if (had) return had.p;
  const entry = {};
  entry.p = (async () => run(() => inHand.get(k) === entry))().finally(() => { if (inHand.get(k) === entry) inHand.delete(k); });
  inHand.set(k, entry);
  return entry.p;
}
function forgetServers() { own = null; servers.clear(); resourceCache.clear(); inHand.clear(); }
export { forgetServers };

async function reachable(base, token, guarded = false) {
  try {
    const r = await sfetch({ guarded }, base + '/identity', { headers: headers(token), signal: AbortSignal.timeout(guarded ? 6000 : 3000) });
    return r.ok;
  } catch { return false; }
}

// The id a Plex server at this address gives (`token` null: asked without one; Plex answers /identity to anyone).
async function machineOf(base, token) {
  try {
    const r = await fetch(base + '/identity', { headers: headers(token), signal: AbortSignal.timeout(3000) });
    return r.ok ? ((await r.json()).MediaContainer || {}).machineIdentifier || null : null;
  } catch { return null; }
}

// The token a server from plex.tv's list is asked with: the access token plex.tv gives for it. Only a server the account
// owns may be sent the account's own instead; one it doesn't own and has no access token for gets nothing (null).
const tokenFor = (s, own) => s.accessToken || (s.owned ? own : null);

async function reach(s, token, guarded = false) {
  const t = tokenFor(s, token);
  if (!t) return null;
  for (const base of candidatesOf(s, guarded)) {
    if (await reachable(base, t, guarded)) return { base: base.replace(/\/+$/, ''), token: t, name: s.name, machine: s.clientIdentifier, guarded };
  }
  return null;
}

// The owner's server, found with the owner's own account: at PLEX_URL when that is set; otherwise at the address it last
// answered at, when it is still the same server there; otherwise where plex.tv says it is.
async function ownerServer() {
  if (own) return own;
  return once('own', findOwner);
}
async function findOwner(still) {
  const account = config.get().plex && config.get().plex.token;
  if (!account) throw Object.assign(new Error('Plex isn’t linked yet'), { status: 409, code: 'PLEX_UNLINKED' });
  let o;
  if (settings.plexUrl) {
    let name = config.get().plexServerName || 'Plex';
    try { // the server's own name ("Sam's Plex"), as Plex apps show it
      const r = await fetch(settings.plexUrl + '/', { headers: headers(account), signal: AbortSignal.timeout(3000) });
      if (r.ok) name = (await r.json()).MediaContainer.friendlyName || name;
    } catch {}
    // Plex not answering yet (TesFlix started first, after a reboot): its id is the one learnt before, and this
    // answer isn't kept, so the next call asks again. Kept without an id, everyone but the owner was told the
    // server isn't shared with them until a restart.
    const machine = await machineOf(settings.plexUrl, account);
    o = { base: settings.plexUrl, token: account, name, machine: machine || config.get().plexMachine || null };
    if (!machine) return o;
  } else {
    const saved = await savedServer(account);
    try { o = saved.found || await lookUp(account); }
    catch (err) { throw saved.said && err.raw ? Object.assign(new Error(err.message), { status: err.status, code: err.code, raw: `${saved.said}; then ${err.raw}` }) : err; }
  }
  if (!still()) return o; // (the account changed meanwhile: this caller has its answer, and nothing is kept)
  own = o;
  remember(o, account);
  return o;
}

// After a restart nothing is known of where the server is but what was kept: the address it last answered at. That is
// asked first, without any token, and used only when the server there gives the id it had. plex.tv is asked only when
// it doesn't answer, or another server answers there. (A slow plex.tv can't hold up the first request after a restart.)
async function savedServer(account) {
  const cfg = config.get(), url = cfg.plex && cfg.plex.serverUrl, machine = cfg.plexMachine;
  if (!url || !machine) return {};
  const there = await machineOf(url, null);
  if (there === machine) return { found: { base: url, token: account, name: cfg.plexServerName || 'Plex', machine } };
  const said = there ? 'another Plex server answers where the Plex server last was' : `the Plex server didn’t answer in ${secs(3000)} where it last was`;
  log.note({ svc: 'plex', op: 'finding the Plex server', error: `${said}; asking plex.tv` });
  return { said };
}
// Where plex.tv says the owner's server is. The owner's own server if they have one, and only that: with it still
// starting, a server someone shares with them would answer first and be taken for home (its id is what friends are then
// judged against). A list plex.tv gave in the last minute is used as it is (the one asked for at start, most often).
async function lookUp(account) {
  const kept = resourceCache.get('owner');
  const list = [...(kept && Date.now() - kept.at < 60e3 ? kept.list : await resources(who.OWNER, true, 'asking where the Plex server is'))]
    .sort((a, b) => (b.owned ? 1 : 0) - (a.owned ? 1 : 0));
  const mine = list.filter(s => s.owned), tried = mine.length ? mine : list;
  for (const s of tried) { const o = await reach(s, account); if (o) return { ...o, owned: !!s.owned }; }
  const n = tried.reduce((t, s) => t + candidatesOf(s).length, 0);
  throw Object.assign(new Error('Couldn’t reach your Plex server. Set PLEX_URL to its LAN address.'), { status: 502, code: 'PLEX_UNREACHABLE',
    raw: `plex.tv listed ${tried.length} Plex server${tried.length === 1 ? '' : 's'} with ${n} address${n === 1 ? '' : 'es'}; none answered in ${secs(3000)}` });
}
// What was found is kept for the next start, written only when it changed: the server's id and name, and the address it
// answered at. The address is kept with the Plex sign-in (config.plex), so linking another account, or unlinking,
// takes it away with the old sign-in; and only for a server the account owns, the only kind its own token may be sent to.
function remember(o, account) {
  const cfg = config.get();
  if (!o.machine || !(cfg.plex && cfg.plex.token === account)) return;
  const patch = {};
  if (cfg.plexMachine !== o.machine || cfg.plexServerName !== o.name) Object.assign(patch, { plexMachine: o.machine, plexServerName: o.name });
  if (!settings.plexUrl) {
    const url = o.owned === false ? undefined : o.base;
    if (cfg.plex.serverUrl !== url) patch.plex = { ...cfg.plex, serverUrl: url };
  }
  if (Object.keys(patch).length) config.update(patch);
}

// The Plex servers this account (or profile) can use, from plex.tv; 10 minutes. `step`: what it is asked for, as a
// failure says it.
export async function resources(c = who.ctx(), fresh = false, step = 'listing the Plex servers') {
  const kept = resourceCache.get(c.key);
  if (kept && !fresh && Date.now() - kept.at < 10 * 60e3) return kept.list;
  const token = account(c).token;
  return once(`list|${c.key}`, async (still) => {
    const list = (await plexTv('/resources?includeHttps=1&includeRelay=0&includeIPv6=0', { token, step }).catch((err) => {
      if (err.code === 'PLEX_UNLINKED' && c.key === 'owner' && still()) { own = null; try { onUnlinked(); } catch {} } // (the owner's sign-in refused by plex.tv: told, as when the server refuses it)
      throw err;
    })).filter(r => String(r.provides).includes('server'));
    if (still()) resourceCache.set(c.key, { at: Date.now(), list });
    return list;
  });
}
// The same list kept fresh without anyone waiting on plex.tv: asked in the background when it is old or missing, and a
// failure isn't asked again for 2 minutes. What the list holds until then is what was last known.
const refreshing = new Map(); // who key -> {at, busy}
export function refreshResources(c = who.ctx()) {
  const kept = resourceCache.get(c.key), r = refreshing.get(c.key) || {};
  if (r.busy || (kept && Date.now() - kept.at < 10 * 60e3) || (r.at && Date.now() - r.at < 2 * 60e3)) return;
  refreshing.set(c.key, { busy: true, at: Date.now() });
  resources(c, true).then(() => refreshing.delete(c.key), () => refreshing.set(c.key, { busy: false, at: Date.now() }));
}
// Is the owner's server shared with this account? (Plex decides; a friend unshared loses access.)
export const homeMachine = async () => config.get().plexMachine || (await ownerServer()).machine;
export async function hasHomeAccess(c = who.ctx(), fresh = false) {
  const machine = await homeMachine();
  return (await resources(c, fresh)).some(r => r.clientIdentifier === machine);
}
// Does this account have the owner's server, by what is already known (no asking)? A person here by an invite, or on a
// server open to anyone with a Plex account, may not: they then have no "Plex" of the owner's to show (lib/sources.js).
// Not known yet (nothing listed for them so far): yes while the owner has a server at all, as it has always been.
export function homeShared(c = who.ctx()) {
  const home = config.get().plexMachine;
  if (!home) return false;
  const kept = resourceCache.get(c.key);
  return kept ? kept.list.some(r => r.clientIdentifier === home) : true;
}
// This account's servers other than the owner's (its own, or shared with it by a Plex friend: `from`, whose it is), from the cache.
export function otherServers(c = who.ctx()) {
  const kept = resourceCache.get(c.key);
  const home = config.get().plexMachine;
  return kept ? kept.list.filter(r => r.clientIdentifier && r.clientIdentifier !== home).map(r => ({ machine: r.clientIdentifier, name: r.name, owned: !!r.owned, from: r.owned ? '' : String(r.sourceTitle || '') })) : [];
}

const noShare = () => Object.assign(new Error('This Plex server isn’t shared with you any more'), { status: 403, code: 'NO_SHARE' });

// ---- Plex for guests -----------------------------------------------------------------------------------------------
// One Plex account the owner sets on the admin page (Access → Plex for guests) that everyone who has a place here but
// no share of the owner's Plex server watches it through: a second account the owner shares some libraries with, or
// the owner's own. A person the server IS shared with is untouched: they keep their own Plex view, as ever.
// Plex keeps what was watched per Plex account, so for these people TesFlix keeps it itself, a person at a time
// (lib/watchstate.js), and reports nothing to Plex: nobody's history mixes with anyone's, or with the account's own.
//
// config.guestPlex = {own: true} | {token, user, at}, with libs: [section keys] (not set: every library the account has)
const guestCfg = () => config.get().guestPlex || null;
export const guestOn = () => { const g = guestCfg(); return !!g && (g.own ? !!(config.get().plex && config.get().plex.token) : !!g.token); };
/** The libraries guests may see: a Set of section keys, or null for all the account has. */
export const guestLibs = () => { const g = guestCfg(); return g && Array.isArray(g.libs) ? new Set(g.libs.map(String)) : null; };
/**
 * Does this person reach the owner's server through the guests' account? A friend whose own Plex account doesn't have
 * the server (by the list last read for them), with a guests' account set. Never on another server of theirs.
 */
export function guestMode(c = who.ctx()) {
  if (c.role !== 'friend' || who.store().plexMachine || !guestOn()) return false;
  const home = config.get().plexMachine, kept = resourceCache.get(c.key);
  return !!home && guestReaches && !!kept && !kept.list.some(r => r.clientIdentifier === home);
}
let guestList = { at: 0, list: null };
let guestReaches = true; // (does the guests' account have the owner's server, as last found: not yet looked for counts as yes)
// The owner's server as the guests' account reaches it: the owner's own address, with that account's token for it.
async function guestServer(o) {
  const g = guestCfg();
  if (!guestOn()) return null;
  if (g.own) { guestReaches = true; return { base: o.base, token: o.token, name: o.name, machine: o.machine, guest: true }; }
  if (!guestList.list || Date.now() - guestList.at > 10 * 60e3) {
    try {
      const list = (await plexTv('/resources?includeHttps=1&includeRelay=0&includeIPv6=0', { token: g.token, step: 'listing the guests’ account’s Plex servers' })).filter(r => String(r.provides).includes('server'));
      guestList = { at: Date.now(), list };
      if (g.ended) config.update({ guestPlex: { ...guestCfg(), ended: 0 } });
    } catch (err) {
      // plex.tv refusing the sign-in itself: the account was signed out. Kept, marked, for the admin page to say.
      if (err.status === 401 || err.code === 'PLEX_UNLINKED') { if (!g.ended) config.update({ guestPlex: { ...guestCfg(), ended: Date.now() } }); guestReaches = false; return null; }
      if (!guestList.list) throw err;
    }
  }
  const r = guestList.list.find(x => x.clientIdentifier === o.machine), t = r && tokenFor(r, g.token);
  guestReaches = !!t;
  return t ? { base: o.base, token: t, name: o.name, machine: o.machine, guest: true } : null;
}
/** What the admin page shows of it: {on, own, user, ended, reaches, libs, libraries: [{key, title, type}]}. Never a token. */
export async function guestInfo() {
  const g = guestCfg();
  if (!g) return { on: false };
  const out = { on: guestOn(), own: !!g.own, user: g.own ? (config.get().plex && config.get().plex.user) || '' : g.user || '', ended: !!g.ended, reaches: false, libs: Array.isArray(g.libs) ? g.libs.map(String) : null, libraries: [] };
  try {
    const srv = await guestServer(await ownerServer());
    if (srv) {
      out.reaches = true;
      const j = await pmsAt(srv, '/library/sections');
      out.libraries = (j.MediaContainer.Directory || []).filter(d => d.type === 'movie' || d.type === 'show' || d.type === 'artist').map(d => ({ key: String(d.key), title: d.title, type: d.type === 'artist' ? 'music' : d.type }));
    }
  } catch {}
  out.ended = !!(guestCfg() || {}).ended;
  return out;
}
const guestChanged = () => { guestList = { at: 0, list: null }; guestReaches = true; for (const k of [...servers.keys()]) if (!k.startsWith('owner')) servers.delete(k); };
/** Set the guests' account: {own: true}, or {token, user} from a Plex sign-in. Its libraries start as all it has. */
export function setGuest(g) {
  config.update({ guestPlex: g.own ? { own: true, at: Date.now() } : { token: String(g.token), user: String(g.user || ''), at: Date.now() } });
  guestChanged();
}
export function clearGuest() { const c = config.get(); delete c.guestPlex; config.save(); guestChanged(); }
export function setGuestLibs(list) {
  const g = guestCfg();
  if (!g) return;
  const next = { ...g };
  if (Array.isArray(list)) next.libs = [...new Set(list.map(String))].slice(0, 500); else delete next.libs;
  config.update({ guestPlex: next });
}
// A library the guests may not see isn't there for them, asked for by a title's own id either.
function guestMay(section) {
  if (section == null || !guestMode()) return;
  const libs = guestLibs();
  if (libs && !libs.has(String(section))) throw Object.assign(new Error('That isn’t here any more.'), { status: 404 });
}
// This person's own watch history, when they watch through the guests' account: its key, or null for anyone else.
const mine = () => (guestMode() ? who.ctx().key : null);

export async function getServer() {
  const c = who.ctx();
  const machine = who.store().plexMachine || 'home';
  const k = `${c.key}|${machine}`;
  if (servers.has(k)) return servers.get(k);
  return once(`srv|${k}`, async (still) => { // (one lookup per person and server at a time: Home asks for several things at once)
    let srv;
    if (machine === 'home') {
      const o = await ownerServer();
      if (c.key === 'owner') srv = o;
      else {
        const r = (await resources(c)).find(x => x.clientIdentifier === o.machine);
        if (r && tokenFor(r, null)) srv = { base: o.base, token: tokenFor(r, null), name: o.name, machine: o.machine };
        else { srv = await guestServer(o); if (!srv) throw noShare(); } // (no share of their own: through the guests' account, where the owner set one)
      }
    } else {
      const r = (await resources(c)).find(x => x.clientIdentifier === machine);
      if (!r || !tokenFor(r, account(c).token)) throw noShare();
      const away = c.role === 'friend' || !r.owned; // (a friend's own server, or one shared with the owner: on the internet, never at a home-network address)
      srv = await reach(r, account(c).token, away);
      const n = candidatesOf(r, away).length;
      if (!srv) throw Object.assign(new Error(away ? `Couldn’t reach ${r.name}. It has to be reachable from outside its home (Remote Access in Plex).` : `Couldn’t reach ${r.name}`), { status: 502, code: 'PLEX_UNREACHABLE',
        raw: `plex.tv listed ${n} address${n === 1 ? '' : 'es'} for that Plex server${away ? ' on the internet' : ''}; none answered in ${secs(away ? 6000 : 3000)}` });
    }
    if (srv.machine && still()) servers.set(k, srv); // (found without its id, Plex not answering yet: asked again)
    return srv;
  });
}
// The server didn't answer where it was last found: that address isn't kept (its home's address can change, and a
// friend's own server is found by an address with its home's in it). With PLEX_URL the owner's is where it is said to be.
const dropReach = () => {
  const c = who.ctx();
  servers.delete(`${c.key}|${who.store().plexMachine || 'home'}`);
  if (!settings.plexUrl) { own = null; for (const k of [...servers.keys()]) if (k.endsWith('|home')) servers.delete(k); }
};
const dropServer = () => {
  const c = who.ctx(), machine = who.store().plexMachine || 'home';
  servers.delete(`${c.key}|${machine}`);
  resourceCache.delete(c.key);
  if (c.key === 'owner' && machine === 'home') { own = null; try { onUnlinked(); } catch {} } // (another server refusing is that server's share ending, not the owner's sign-in)
};
// The owner's saved Plex sign-in was refused (the server tells the owner, see lib/notify.js).
let onUnlinked = () => {};
export const setOnUnlinked = (fn) => { onUnlinked = fn; };

// Run fn against one of a friend's other servers (sources.js does this per source).
export const onServer = (machine, sk, fn) => who.withValues({ plexMachine: machine, plexSk: sk }, fn);

// No answer at all from a Plex server: said by side and by what was asked (its path, never its query: a query can hold a
// search). A wait that ran out is a 504; no connection is a 502.
const PMS_MS = 15000;
function serverLost(err, path, ms) {
  if (err && (err.code === LOCAL || err.status)) return err; // (said already: netguard's refusal of a home-network address)
  const late = timedOut(err), side = who.store().plexMachine ? 'The other Plex server' : 'The Plex server';
  return Object.assign(new Error(late ? 'The Plex server didn’t answer in time. Try again.' : 'The Plex server couldn’t be reached. Try again.'),
    { status: late ? 504 : 502, raw: `${side} ${late ? `didn’t answer in ${secs(ms)}` : `couldn’t be reached: ${tryOf(err, ms)}`} (${path})` });
}

export async function pms(pathAndQuery, extraHeaders = {}) {
  const s = await getServer();
  try { return await pmsAt(s, pathAndQuery, extraHeaders); }
  catch (err) {
    // No connection at all where the server was (not a wait that ran out: that person has waited 15 s already): where it
    // is was forgotten and is looked up now, and a read is asked once more only when the server is found at another
    // address (it moved). Never an action ('/:/…', a progress report): it is asked once, as it always was.
    if (!err.lost || pathAndQuery.startsWith('/:/')) throw err;
    const again = await getServer().catch(() => null);
    if (!again || again.base === s.base) throw err;
    log.note({ svc: 'plex', op: 'Plex server moved', error: `${err.raw}; found at another address and asked once more` });
    return pmsAt(again, pathAndQuery, extraHeaders);
  }
}
async function pmsAt(s, pathAndQuery, extraHeaders) {
  const path = pathAndQuery.split('?')[0];
  let r;
  try { r = await sfetch(s, s.base + pathAndQuery, { headers: { ...headers(s.token), ...extraHeaders }, signal: AbortSignal.timeout(PMS_MS) }); }
  catch (err) { dropReach(); throw Object.assign(serverLost(err, path, PMS_MS), { lost: !timedOut(err) && !(err && (err.code === LOCAL || err.status)) }); } // (no answer at all: where the server is gets looked up again next time, it may have moved)
  if (r.status === 401) { dropServer(); if (who.store().plexMachine) throw noShare(); throw Object.assign(new Error('Plex rejected the saved sign-in. Link Plex again.'), { status: 401, code: 'PLEX_UNLINKED' }); }
  if (!r.ok) {
    // What was asked (no query: it can hold a search) and Plex's own words, for Diagnostics.
    const said = (await textOf(s, r, 64 * 1024).catch(() => '')).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
    console.warn(`Plex answered ${r.status} to ${path}${said ? `: ${said}` : ''}`);
    throw Object.assign(new Error('Plex didn’t answer. Try again.'), { status: 502, raw: `The Plex server answered ${r.status} (${path})${said ? `: ${said}` : ''}` });
  }
  try { return await jsonOf(s, r); }
  catch (err) { throw timedOut(err) || (err && err.name === 'TypeError') ? serverLost(err, path, PMS_MS) : err; } // (the answer stopped coming part way)
}
// A guarded server's answer is read up to a size: it can send anything, for as long as it likes.
const MAX_JSON = 16 * 1024 * 1024;
const textOf = async (s, r, max) => s.guarded ? (await readCapped(r, max)).toString('utf8') : r.text();
const jsonOf = async (s, r) => s.guarded ? JSON.parse(await textOf(s, r, MAX_JSON)) : r.json();

// ---- Shaping Plex metadata for the car -------------------------------------

const skNow = () => who.store().plexSk || 'plex';
const img = (p) => p ? `/api/src/${skNow()}/img?p=${encodeURIComponent(p)}` : null;
// A title's clear logo: listed in Image[] by newer servers; otherwise ask by path (a 404 means none).
const logoPath = (m) => {
  const listed = (m.Image || []).find(i => i.type === 'clearLogo');
  if (listed && m.type !== 'episode') return listed.url;
  const key = m.type === 'episode' ? m.grandparentRatingKey : m.type === 'season' ? m.parentRatingKey : m.ratingKey;
  return key ? `/library/metadata/${key}/clearLogo` : null;
};

function item(m) {
  const media = (m.Media || [])[0] || {};
  // Watching through the guests' account: what this person has watched is their own (lib/watchstate.js), never the account's.
  const who_ = mine(), st = who_ ? watch.get(who_, m.ratingKey) : null;
  if (who_) {
    const done = m.leafCount && (m.type === 'show' || m.type === 'season') ? Math.min(m.leafCount, watch.finished(who_, m.ratingKey, m.type)) : 0;
    m = { ...m, viewOffset: st && !st.w ? Math.round((st.t || 0) * 1000) : 0, viewCount: st && st.w ? 1 : 0, lastViewedAt: st && st.at ? Math.round(st.at / 1000) : undefined, viewedLeafCount: done };
  }
  return {
    sk: skNow(),
    id: m.ratingKey,
    section: m.librarySectionID != null ? String(m.librarySectionID) : undefined,
    type: m.type, // movie, show, season, episode
    title: m.title,
    parent: m.parentTitle || '',
    showId: m.type === 'episode' ? m.grandparentRatingKey : m.type === 'season' ? m.parentRatingKey : undefined,
    grandparent: m.grandparentTitle || '',
    index: m.index,
    parentIndex: m.parentIndex,
    year: m.year,
    summary: m.summary || '',
    duration: (m.duration || media.duration || 0) / 1000,
    viewOffset: (m.viewOffset || 0) / 1000,
    watched: !!m.viewCount && !m.viewOffset,
    at: who_ ? (st && st.at) || undefined : m.lastViewedAt ? m.lastViewedAt * 1000 : undefined, // when it was last watched: Home's Continue Watching goes by it (a guest's own, to the millisecond: two titles in one second keep their order)
    leafCount: m.leafCount, viewedLeafCount: m.viewedLeafCount,
    unwatched: m.leafCount ? m.leafCount - (m.viewedLeafCount || 0) : 0,
    thumb: img(m.type === 'episode' ? (m.thumb || m.grandparentThumb) : (m.thumb || m.parentThumb || m.grandparentThumb)),
    // Poster for rows of posters: an episode shows its show's poster, as Plex does.
    poster: img(m.type === 'episode' ? (m.grandparentThumb || m.parentThumb || m.thumb) : (m.thumb || m.parentThumb || m.grandparentThumb)),
    art: img(m.type === 'episode' ? (m.thumb || m.art) : (m.art || m.thumb)),
    // Home's billboard: the show's own fanart (not the episode's still) and its title logo.
    bg: img(m.type === 'episode' ? (m.grandparentArt || m.art || m.thumb) : (m.art || m.thumb)),
    logo: img(logoPath(m)),
    resolution: media.videoResolution || null,
    contentRating: m.contentRating || '',
    // Music: the artist and album names and ids, and the artist's wide background art
    // ("hero"), which Plex keeps on the artist and tracks and albums point back to.
    ...(m.type === 'track' || m.type === 'album' || m.type === 'artist' ? {
      artist: m.type === 'track' ? (m.originalTitle || m.grandparentTitle || '') : m.type === 'album' ? (m.parentTitle || '') : m.title,
      album: m.type === 'track' ? (m.parentTitle || '') : undefined,
      artistId: m.type === 'track' ? m.grandparentRatingKey : m.type === 'album' ? m.parentRatingKey : m.ratingKey,
      albumId: m.type === 'track' ? m.parentRatingKey : undefined,
      hero: img(m.type === 'track' ? (m.grandparentArt || m.art) : m.type === 'album' ? (m.parentArt || m.art) : m.art) || null,
      cover: img(m.type === 'track' ? (m.parentThumb || m.thumb) : m.thumb) || null,
    } : {}),
    genres: (m.Genre || []).slice(0, 3).map(g => g.tag),
  };
}

export async function libraries() {
  const j = await pms('/library/sections');
  return (j.MediaContainer.Directory || []).filter(d => d.type === 'movie' || d.type === 'show' || d.type === 'artist')
    .map(d => ({ key: String(d.key), title: d.title, type: d.type === 'artist' ? 'music' : d.type }));
}

// The rows Plex itself shows for a library ("Recently Added Movies",
// "Recently Released Movies", "Recently Added TV"…).
const HUBS = /recentlyadded|recentlyreleased|recentlyaired|newest/i;
export async function hubs(key) {
  const j = await pms(`/hubs/sections/${encodeURIComponent(key)}?count=24&excludeFields=summary`);
  return (j.MediaContainer.Hub || [])
    .filter(h => HUBS.test(h.hubIdentifier || h.key || '') && (h.Metadata || []).length)
    .slice(0, 2)
    .map(h => ({ title: h.title, items: h.Metadata.map(item) }));
}

// Continue Watching for someone watching through the guests' account, from their own history: what they left part-way,
// and the next episode of each show whose last one they finished. Latest first, as Plex's own On Deck is.
async function ownDeck(key) {
  const going = watch.left(key).slice(0, 20), after = watch.lastFinished(key).slice(0, 8);
  const byIds = async (ids) => (ids.length ? ((await pms(`/library/metadata/${ids.map(encodeURIComponent).join(',')}`)).MediaContainer.Metadata || []) : []);
  const [part, next] = await Promise.all([
    byIds(going.map(([id]) => id)).catch(() => []),
    Promise.all(after.map(e => nextEpisode(e.id).then(n => (n && !n.watched && !n.viewOffset ? { ...n, at: e.at } : null), () => null))),
  ]);
  const libs = guestLibs();
  return [...part.filter(m => !libs || m.librarySectionID == null || libs.has(String(m.librarySectionID))).map(item), ...next.filter(Boolean)].sort((a, b) => (b.at || 0) - (a.at || 0)).slice(0, 20);
}

export async function home(hidden = new Set()) {
  const own_ = mine();
  const [deck, libs] = await Promise.all([own_ ? ownDeck(own_).then(list => ({ own: list })) : pms('/library/onDeck').catch(() => ({ MediaContainer: {} })), libraries()]);
  const sections = libs.filter(l => !hidden.has(l.key));
  const visible = new Set(sections.map(l => l.key));
  // Music has its own page; Home's rows are films and shows.
  const rows = (await Promise.all(sections.filter(l => l.type !== 'music').map(l => hubs(l.key).then(list => list.map(r => ({ ...r, section: l.key, library: l.title }))).catch(() => [])))).flat();
  return {
    server: (await getServer()).name,
    rows,
    // On Deck spans every library; keep only what's in a visible one.
    continue: (deck.own || (deck.MediaContainer.Metadata || []).map(item)).filter(i => !i.section || visible.has(i.section)).slice(0, 20),
    sections,
  };
}

// Library pages. opts: sort (title|added|year|rating), unwatched, genre (id).
const SORTS = { title: 'titleSort', added: 'addedAt:desc', year: 'year:desc,titleSort', rating: 'audienceRating:desc,titleSort' };
function filters({ unwatched, genre } = {}) {
  const p = new URLSearchParams();
  if (unwatched) p.set('unwatched', '1');
  if (genre && /^\d+$/.test(String(genre))) p.set('genre', String(genre));
  return p;
}
const SHOWABLE = new Set(['movie', 'show', 'season', 'episode', 'collection']);

export async function section(key, start = 0, size = 60, opts = {}) {
  const p = filters(opts);
  p.set('sort', SORTS[opts.sort] || SORTS.title);
  const j = await pms(`/library/sections/${encodeURIComponent(key)}/all?${p}`, {
    'X-Plex-Container-Start': String(start), 'X-Plex-Container-Size': String(size),
  });
  const mc = j.MediaContainer;
  return { title: mc.title1 || mc.librarySectionTitle, total: mc.totalSize ?? mc.size, start, items: (mc.Metadata || []).map(item) };
}

// Where each first letter starts in the title-sorted list (for the A–Z bar).
export async function letters(key, opts = {}) {
  const j = await pms(`/library/sections/${encodeURIComponent(key)}/firstCharacter?${filters(opts)}`);
  let offset = 0;
  return (j.MediaContainer.Directory || []).map(d => { const r = { letter: d.title, offset }; offset += Number(d.size) || 0; return r; });
}

// Every row Plex shows for this library (Continue Watching, Recently Released, More in Action…).
export async function sectionRows(key) {
  const j = await pms(`/hubs/sections/${encodeURIComponent(key)}?count=24&excludeFields=summary`);
  return (j.MediaContainer.Hub || [])
    .map(h => ({ title: h.title, items: (h.Metadata || []).filter(m => SHOWABLE.has(m.type)).map(item) }))
    .filter(h => h.items.length);
}

export async function genres(key) {
  const j = await pms(`/library/sections/${encodeURIComponent(key)}/genre`);
  return (j.MediaContainer.Directory || []).map(d => ({ id: String(d.key).match(/(\d+)$/)?.[1] || String(d.key), title: d.title })).filter(g => /^\d+$/.test(g.id));
}

export async function collections(key) {
  const j = await pms(`/library/sections/${encodeURIComponent(key)}/collections`);
  return (j.MediaContainer.Metadata || []).map(item);
}

export async function search(q, hidden = new Set()) {
  const j = await pms(`/search?query=${encodeURIComponent(q)}&limit=60`);
  return (j.MediaContainer.Metadata || []).filter(m => ['movie', 'show', 'episode', 'artist', 'album', 'track'].includes(m.type)).map(item) // (music too: it used to be left out)
    .filter(i => !i.section || !hidden.has(i.section)).slice(0, 40);
}

export async function childrenOf(id) {
  let j = await pms(`/library/metadata/${encodeURIComponent(id)}/children`).catch(() => ({ MediaContainer: {} }));
  // Collections keep their items under /library/collections.
  if (!(j.MediaContainer.Metadata || []).length) j = await pms(`/library/collections/${encodeURIComponent(id)}/children`).catch(() => j);
  const mc = j.MediaContainer;
  guestMay(mc.librarySectionID != null ? mc.librarySectionID : ((mc.Metadata || [])[0] || {}).librarySectionID);
  return { title: mc.title2 || mc.title1, items: (mc.Metadata || []).map(item) };
}

// ---- Music ---------------------------------------------------------------------------------
const MUSIC_TYPES = { albums: 9, artists: 8, tracks: 10 };
const MUSIC_SORTS = { title: 'titleSort', added: 'addedAt:desc', year: 'year:desc,titleSort', played: 'lastViewedAt:desc' };
export async function playlists() {
  const j = await pms('/playlists?playlistType=audio').catch(() => ({ MediaContainer: {} }));
  return (j.MediaContainer.Metadata || []).map(m => ({ ...item(m), type: 'mplaylist', count: m.leafCount || 0, thumb: img(m.composite || m.thumb), cover: img(m.composite || m.thumb) }));
}
// A music library's front page: its own rows (recently played, recently added), artists, playlists.
export async function musicHome(key) {
  const [hub, artists, pls] = await Promise.all([
    pms(`/hubs/sections/${encodeURIComponent(key)}?count=20&excludeFields=summary`).catch(() => ({ MediaContainer: {} })),
    pms(`/library/sections/${encodeURIComponent(key)}/all?type=8&sort=titleSort`, { 'X-Plex-Container-Start': '0', 'X-Plex-Container-Size': '30' }).catch(() => ({ MediaContainer: {} })),
    playlists(),
  ]);
  const rows = (hub.MediaContainer.Hub || []).filter(h => (h.Metadata || []).length && /album|artist|track/.test(h.type || h.Metadata[0].type))
    .slice(0, 4).map(h => ({ title: h.title, items: h.Metadata.map(item) }));
  return { rows, artists: (artists.MediaContainer.Metadata || []).map(item), playlists: pls };
}
export async function musicList(key, what, start = 0, size = 60, sort = 'title') {
  const type = MUSIC_TYPES[what] || 9;
  const j = await pms(`/library/sections/${encodeURIComponent(key)}/all?type=${type}&sort=${MUSIC_SORTS[sort] || MUSIC_SORTS.title}`, {
    'X-Plex-Container-Start': String(start), 'X-Plex-Container-Size': String(size),
  });
  const mc = j.MediaContainer;
  return { total: mc.totalSize ?? mc.size ?? 0, start, items: (mc.Metadata || []).map(item) };
}
// A smart playlist says what it holds as a library query, written one of two ways:
//   server://<id>/com.plexapp.plugins.library/library/sections/11/all?type=10&…
//   library://<id>/directory/%2Flibrary%2Fsections%2F11%2Fall%3Ftype%3D10…
// The query itself, or '' when it isn't a library one.
export function smartPath(content) {
  const dec = (x) => { try { return decodeURIComponent(x); } catch { return x; } };
  const m = /(\/library\/sections\/\d+\/all)\?([^#]*)$/.exec(dec(String(content || '')));
  if (!m) return '';
  // Each part is written out again safely (a filter's key can end in > or <).
  const q = m[2].split('&').filter(Boolean).map(p => { const i = p.indexOf('='); return i < 0 ? encodeURIComponent(dec(p)) : `${encodeURIComponent(dec(p.slice(0, i)))}=${encodeURIComponent(dec(p.slice(i + 1)))}`; });
  return `${m[1]}?${q.join('&')}`;
}
const PLAYLIST_MAX = 500; // songs sent to the car for one playlist
export async function playlistItems(id) {
  const page = { 'X-Plex-Container-Start': '0', 'X-Plex-Container-Size': String(PLAYLIST_MAX) };
  const shape = (mc, title) => ({ title: title || mc.title, total: mc.totalSize ?? mc.size ?? (mc.Metadata || []).length, items: (mc.Metadata || []).map(item) });
  try { return shape((await pms(`/playlists/${encodeURIComponent(id)}/items`, page)).MediaContainer); }
  catch (err) {
    if (err.code === 'PLEX_UNLINKED') throw err;
    // Some servers refuse a smart playlist's songs; ask the library the playlist's own question instead.
    const pl = (((await pms(`/playlists/${encodeURIComponent(id)}`)).MediaContainer.Metadata) || [])[0] || {};
    const q = smartPath(pl.content);
    if (!q) { console.warn(`Playlist ${id}: no library query to fall back on (smart: ${pl.smart ? 'yes' : 'no'}, kind: ${String(pl.content || '').replace(/^(\w+:\/\/)[^/]+/, '$1…').slice(0, 200) || 'none'})`); throw err; }
    console.log(`Playlist ${id}: read through its library query`);
    return shape((await pms(q, page)).MediaContainer, pl.title);
  }
}
// Every track of an artist (for Play / Shuffle on the artist's page).
export async function allTracks(id) {
  const j = await pms(`/library/metadata/${encodeURIComponent(id)}/allLeaves`);
  return { items: (j.MediaContainer.Metadata || []).map(item) };
}

export async function details(id, query = '') {
  const j = await pms(`/library/metadata/${encodeURIComponent(id)}${query}`);
  const m = (j.MediaContainer.Metadata || [])[0];
  if (!m) throw Object.assign(new Error('That isn’t here any more.'), { status: 404 });
  guestMay(m.librarySectionID);
  return m;
}

// A version's file: Plex lists a title's versions as its Media, each with its file as its first Part.
function partOf(m, i = 0) {
  const media = (m.Media || [])[i];
  const part = media && (media.Part || [])[0];
  if (!part) throw Object.assign(new Error('This item has no playable file'), { status: 404 });
  return { media, part, streams: part.Stream || [] };
}
// A version as the copy decision reads it (lib/ffmpeg-args.js canCopyVideo).
const versionFacts = (md) => {
  const v = (((md.Part || [])[0] || {}).Stream || []).find(x => x.streamType === 1);
  return { videoCodec: md.videoCodec, height: md.height, bitrateKbps: md.bitrate, interlaced: (v || {}).scanType === 'interlaced', ...pictureOf(v) };
};
// What a version is called in the menus: "4K · HEVC · HDR · 58 Mb/s".
const RES = { '4k': '4K', sd: 'SD' };
function versionLabel(md) {
  const f = versionFacts(md), res = md.videoResolution ? RES[String(md.videoResolution).toLowerCase()] || `${md.videoResolution}p` : f.height ? `${f.height}p` : '';
  const codec = { h264: 'H.264', hevc: 'HEVC', av1: 'AV1', vp9: 'VP9', mpeg2video: 'MPEG-2' }[String(f.videoCodec || '').toLowerCase()] || String(f.videoCodec || '').toUpperCase();
  return [res, codec, f.hdr ? 'HDR' : '', f.bitrateKbps ? `${Math.round(f.bitrateKbps / 100) / 10} Mb/s` : ''].filter(Boolean).join(' · ') || 'Version';
}
// The version to play (`pick`: {v, maxHeight, maxKbps, hevc}): the one asked for, else the best for this car (pickVersion).
function chosenVersion(m, pick = {}) {
  const list = (m.Media || []).filter(md => (md.Part || []).length);
  const asked = versionOf(pick.v, (m.Media || []).length);
  if (asked !== null && ((m.Media[asked].Part || []).length)) return asked;
  const auto = pickVersion(list.map(versionFacts), pick);
  return Math.max(0, (m.Media || []).indexOf(list[auto]));
}

const PICTURE_SUBS = new Set(['pgs', 'hdmv_pgs_subtitle', 'vobsub', 'dvd_subtitle', 'dvb_subtitle', 'dvbsub']);
export async function itemInfo(id, pick = {}) {
  const m = await details(id, '?includeMarkers=1');
  let tracks = { audio: [], subs: [] };
  const at = chosenVersion(m, pick), many = (m.Media || []).length > 1;
  // A title with more than one version lists them, and which plays (`version`) and which it would pick (`autoVersion`).
  const versions = many ? { versions: m.Media.map((md, i) => ({ id: i, label: versionLabel(md) })), version: at, autoVersion: chosenVersion(m, { ...pick, v: null }) } : {};
  try {
    const { streams } = partOf(m, at);
    // Subtitles drawn as pictures (a Blu-ray's) are drawn into the video by Plex as it converts it (transcode, `subtitles=burn`):
    // listed where Plex converts, and only those with no text twin (the same language, kind and name), which costs nothing.
    const srv = await getServer().catch(() => null), drawn = transcodeEnabled() || !!(srv && srv.guarded);
    const kind = (s) => String(s.codec).toLowerCase();
    const texts = streams.filter(s => s.streamType === 3 && TEXT_SUBS.has(kind(s)) && (s.key || Number.isInteger(s.index)));
    const twin = (a, b) => (a.languageCode || '') === (b.languageCode || '') && !!a.forced === !!b.forced && String(a.title || '').toLowerCase() === String(b.title || '').toLowerCase();
    const pics = drawn ? streams.filter(s => s.streamType === 3 && PICTURE_SUBS.has(kind(s)) && !texts.some(t => twin(t, s))) : [];
    const sub = (s, picture) => ({ id: s.id, label: trackLabel(s.languageCode || s.language, s.displayTitle || s.title, s.codec), default: !!s.selected, lang: s.languageTag || s.languageCode || '', forced: !!s.forced, ...(picture ? { picture: true } : {}) });
    tracks = {
      // (`lang`: its language's code, as the player matches it to the person's; `forced`: a track for only the lines in another language)
      audio: streams.filter(s => s.streamType === 2).map(s => ({ id: s.index ?? s.id, label: trackLabel(s.languageCode || s.language, s.displayTitle || s.title, s.codec), default: !!s.selected, lang: s.languageTag || s.languageCode || '' })),
      subs: [...texts.map(s => sub(s, false)), ...pics.map(s => sub(s, true))], // (text first: chosen first when both would do, playback.js autoSub)
    };
  } catch {}
  // Intro and credits markers (Plex's own detection), in seconds.
  const markers = (m.Marker || []).filter(k => k.type === 'intro' || k.type === 'credits')
    .map(k => ({ type: k.type, start: (k.startTimeOffset || 0) / 1000, end: (k.endTimeOffset || 0) / 1000, ...(k.final ? { final: true } : {}) })) // (`final`: credits with nothing after them, where the next episode is offered)
    .filter(k => k.end > k.start);
  // (`srcHeight`: its tallest version's picture, so a screen offers qualities up to it and no higher.)
  const srcHeight = Math.max(0, ...(m.Media || []).map(md => Number(versionFacts(md).height) || 0));
  return { ...item(m), tracks, markers, ...versions, ...(srcHeight ? { srcHeight } : {}) };
}

// The episode after this one, in the show's order (null for the last one or a movie).
export async function nextEpisode(id) {
  const m = await details(id);
  if (m.type !== 'episode' || !m.grandparentRatingKey) return null;
  const j = await pms(`/library/metadata/${encodeURIComponent(m.grandparentRatingKey)}/allLeaves`);
  const eps = (j.MediaContainer.Metadata || []).filter(e => e.type === 'episode');
  const i = eps.findIndex(e => String(e.ratingKey) === String(id));
  return i >= 0 && eps[i + 1] ? item(eps[i + 1]) : null;
}

// Text subtitles as WebVTT: sidecar files come from Plex directly, embedded
// ones are pulled out of the file by ffmpeg.
export async function subtitle(id, streamId, win = {}) {
  const m = await details(id);
  // (A track of whichever version plays: Plex numbers every stream of its library on its own, so the id is enough.)
  const parts = (m.Media || []).map(md => (md.Part || [])[0]).filter(Boolean);
  const part = parts.find(x => (x.Stream || []).some(y => y.streamType === 3 && String(y.id) === String(streamId))) || parts[0];
  const st = part && (part.Stream || []).find(s => s.streamType === 3 && String(s.id) === String(streamId));
  if (!st) throw Object.assign(new Error('No such captions track'), { status: 404 });
  const s = await getServer();
  const tok = `X-Plex-Token: ${s.token}\r\n`;
  const side = forFfmpeg(s, s.base + (st.key || part.key), tok);
  if (st.key) return subtitlesToVtt(`plex:${s.machine || s.base}:${st.id}`, { input: side.url, headers: side.headers || undefined });
  return subtitlesToVtt(`plex:${s.machine || s.base}:${st.id}`, { input: side.url, headers: side.headers || undefined, streamIndex: st.index, ...win });
}

// A video stream's bit depth and whether it is HDR (PQ, HLG or Dolby Vision), as Plex lists it.
const pictureOf = (v) => !v ? {} : { profile: v.profile, bitDepth: Number(v.bitDepth) || undefined, hdr: ['smpte2084', 'arib-std-b67'].includes(v.colorTrc) || !!v.DOVIPresent };

// What the stream endpoint needs: the file to read and how to treat it.
// (`pick`: the version asked for, and what the car can take, to pick one when none was: chosenVersion.)
export async function playable(id, { audio: wantAudio, ...pick } = {}) {
  const m = await details(id);
  const at = chosenVersion(m, pick);
  const { media, part, streams } = partOf(m, at);
  const audio = streams.filter(s => s.streamType === 2);
  const chosen = audio.find(s => s.index === wantAudio) || audio.find(s => s.selected) || audio.find(s => s.default) || audio[0];
  const s = await getServer();
  // A sound track picked here is kept as this person's choice on that Plex server, as Plex's own apps keep it: the next time
  // the title opens (here or in a Plex app) it starts with it. Plex's conversion waits for it (transcode below).
  const kept = wantAudio !== undefined && chosen && chosen.index === wantAudio && chosen.id && !chosen.selected ? pmsDo(`/library/parts/${part.id}?audioStreamID=${chosen.id}&allParts=1`, 'PUT', s, [403, 404]).catch(() => {}) : null;
  return {
    title: m.title,
    duration: (m.duration || media.duration || part.duration || 0) / 1000,
    ...forFfmpeg(s, s.base + part.key, `X-Plex-Token: ${s.token}\r\n`),
    videoCodec: media.videoCodec,
    height: media.height,
    bitrateKbps: media.bitrate,
    interlaced: (streams.find(x => x.streamType === 1) || {}).scanType === 'interlaced',
    ...pictureOf(streams.find(x => x.streamType === 1)), // (HEVC sent as it is: lib/ffmpeg-args.js canCopyVideo)
    audioStream: chosen && Number.isInteger(chosen.index) ? chosen.index : undefined,
    audioOnly: m.type === 'track',
    // When the car can't take the file as it is, Plex converts it (see transcode below).
    transcode: (opts) => transcode(s, id, part.id, kept, { ...opts, version: at }),
    decide: (opts) => decide(s, id, { ...opts, version: at }),
    subtitleOff: () => pickSubtitle(s, part.id, null),
    // After a start that failed: what Plex answers for the file itself, asked for its first byte as this person. ffmpeg says
    // only "5XX"; this is the status, and Plex's words with it when it sends any. (Problem #1016.)
    ask: async () => {
      try {
        const r = await sfetch(s, s.base + part.key, { headers: { ...headers(s.token), Range: 'bytes=0-0' }, signal: AbortSignal.timeout(5000) });
        if (r.ok) { if (r.body) r.body.cancel().catch(() => {}); return String(r.status); }
        const said = (await textOf(s, r, 16 * 1024)).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
        return `${r.status}${said ? `: ${said}` : ''}`;
      } catch (err) { return `no answer (${err.name === 'TimeoutError' ? 'timed out' : err.message})`; }
    },
  };
}

// ---- Converting with Plex's own transcoder -----------------------------------------
// Like a Plex app: we ask the server for H.264 at the car's size and bitrate
// (HLS), and our ffmpeg only repackages it for the car's player. Plex's
// transcoder uses the server's hardware, shows the session in Plex's dashboard,
// and a friend's server does its own converting. PLEX_TRANSCODE=0 turns it off.
export const transcodeEnabled = () => process.env.PLEX_TRANSCODE !== '0';

// (H.264's level: 4.1 to 1080p; 5.1 above, for 1440p and 4K on a screen that shows them.)
const profileExtra = (h = 1080) => [
  'add-transcode-target(type=videoProfile&context=streaming&protocol=hls&container=mpegts&videoCodec=h264&audioCodec=aac)',
  `add-limitation(scope=videoCodec&scopeName=h264&type=upperBound&name=video.level&value=${h > 1080 ? 51 : 41})`,
].join('+');

// Plex's own say on how this car may play a title, asked as its apps ask before they play: 'direct' (the file as it is)
// or 'convert'. Its server weighs its owner's limits for remote playing in it; anything else it says is 'convert'.
// (`hevc`: the car's decoder takes the file's HEVC, so Plex is told this client plays HEVC files as they are.)
async function decide(s, id, { maxHeight = 1080, maxKbps = 6000, hevc = false, version = 0 } = {}) {
  const extra = hevc ? `${profileExtra(maxHeight)}+add-direct-play-profile(type=videoProfile&container=mkv,mp4,mov,ts,mpegts&videoCodec=hevc&audioCodec=*)` : profileExtra(maxHeight);
  const q = new URLSearchParams({
    path: `/library/metadata/${id}`, mediaIndex: String(version), partIndex: '0', protocol: 'http', directPlay: '1', directStream: '1',
    videoQuality: '100', maxVideoBitrate: String(maxKbps), videoResolution: `${Math.round(maxHeight * 16 / 9)}x${maxHeight}`,
    location: 'wan', session: crypto.randomUUID(), hasMDE: '1', 'X-Plex-Client-Profile-Extra': extra,
  });
  try {
    const r = await sfetch(s, `${s.base}/video/:/transcode/universal/decision?${q}`, { headers: { ...headers(s.token), Accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
    const m = r.ok ? (await jsonOf(s, r)).MediaContainer || {} : {};
    if (!r.ok && r.body) r.body.cancel().catch(() => {});
    return Number(m.directPlayDecisionCode) === 1000 ? 'direct' : 'convert';
  } catch { return 'convert'; }
}

async function transcode(s, id, partId, kept, { start = 0, maxHeight = 1080, maxKbps = 6000, subtitle = null, version = 0 } = {}) {
  // The transcoder converts the part's selected audio track; choose it the way Plex apps do. (A server shared with this
  // account may not let it choose: Plex then converts the track its owner chose.)
  if (kept) await kept;
  await pickSubtitle(s, partId, subtitle);
  const session = crypto.randomUUID();
  const width = Math.round(maxHeight * 16 / 9);
  const q = new URLSearchParams({
    path: `/library/metadata/${id}`, mediaIndex: String(version), partIndex: '0', protocol: 'hls',
    offset: String(Math.max(0, Math.floor(start))), fastSeek: '1', directPlay: '0', directStream: '1',
    directStreamAudio: '0', videoQuality: '100', maxVideoBitrate: String(maxKbps), videoResolution: `${width}x${maxHeight}`,
    subtitles: subtitle ? 'burn' : 'none', ...(subtitle ? { subtitleStreamID: String(subtitle) } : {}), audioBoost: '100', location: s.guarded ? 'wan' : 'lan', session, copyts: '0', hasMDE: '1',
    'X-Plex-Session-Identifier': session, 'X-Plex-Client-Profile-Extra': profileExtra(maxHeight),
  });
  const h = headers(s.token);
  // Asked first, as Plex's own apps do: a server shared with this account sets the conversion up only after it (without, its start answers 400).
  await sfetch(s, `${s.base}/video/:/transcode/universal/decision?${q}`, { headers: { ...h, Accept: 'application/json' }, signal: AbortSignal.timeout(8000) })
    .then(r => r.body && r.body.cancel()).catch(() => {});
  return {
    session,
    ...forFfmpeg(s, `${s.base}/video/:/transcode/universal/start.m3u8?${q}`, ['X-Plex-Token', 'X-Plex-Client-Identifier', 'X-Plex-Product', 'X-Plex-Version', 'X-Plex-Platform', 'X-Plex-Device-Name']
      .map(k => `${k}: ${h[k]}\r\n`).join('') + 'X-Plex-Device: TesFlix\r\n'),
    stop: () => pmsDo(`/video/:/transcode/universal/stop?session=${session}`, 'GET', s, [404]).catch(() => {}), // (404: Plex had already ended it)
    // Plex's own words for why it won't convert this (asked only after it refused).
    why: async () => {
      try {
        const r = await sfetch(s, `${s.base}/video/:/transcode/universal/decision?${q}`, { headers: { ...h, Accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
        const text = await textOf(s, r, 256 * 1024);
        let said = '';
        try { const m = JSON.parse(text).MediaContainer || {}; said = [m.generalDecisionText, m.transcodeDecisionText, m.directPlayDecisionText].filter(Boolean).join('; ') || `decision ${m.generalDecisionCode || '?'}/${m.transcodeDecisionCode || '?'}`; }
        catch { said = text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200); }
        return `${r.status}${said ? `: ${said}` : ''}`;
      } catch (err) { return `no answer (${err.message})`; }
    },
  };
}

// A subtitle drawn in is the part's selected one, picked as Plex's apps pick it (on the person's account on that server);
// one TesFlix picked is put back to none when subtitles are turned off, so the person's other Plex apps don't open with it.
const picked = new Set(); // `${who key}|${machine}|${part}`
async function pickSubtitle(s, partId, subtitle) {
  const k = `${who.ctx().key}|${s.machine}|${partId}`;
  if (!subtitle && !picked.has(k)) return;
  if (subtitle) picked.add(k); else picked.delete(k);
  await pmsDo(`/library/parts/${partId}?subtitleStreamID=${subtitle ? encodeURIComponent(subtitle) : 0}&allParts=1`, 'PUT', s, [403, 404]).catch(() => {});
}

// An action that answers with no JSON (marking watched). `expected`: refusals that are a known answer to it, not logged.
async function pmsDo(pathAndQuery, method = 'GET', srv = null, expected = []) {
  const s = srv || await getServer();
  const path = pathAndQuery.split('?')[0];
  const r = await sfetch(s, s.base + pathAndQuery, { method, headers: headers(s.token), signal: AbortSignal.timeout(PMS_MS) }).catch((err) => { throw serverLost(err, path, PMS_MS); }); // (an action: asked once)
  if (r.body) r.body.cancel().catch(() => {});
  if (r.status === 401) {
    if (!srv) dropServer();
    if (s.guarded || who.store().plexMachine) throw noShare(); // (a server shared with this account refusing it: that share ended, not the sign-in)
    throw Object.assign(new Error('Plex rejected the saved sign-in. Link Plex again.'), { status: 401, code: 'PLEX_UNLINKED' });
  }
  if (!r.ok) { if (!expected.includes(r.status)) console.warn(`Plex answered ${r.status} to ${method} ${path}`); throw Object.assign(new Error('Plex didn’t answer. Try again.'), { status: 502, raw: `The Plex server answered ${r.status} (${method} ${path})` }); }
}

// Watched / unwatched, the way Plex's own apps set it: works on a movie, an
// episode, a season or a whole show, and every other Plex app sees it.
export async function setWatched(id, watched) {
  if (!/^\d+$/.test(id)) throw Object.assign(new Error('Bad item'), { status: 400 });
  const own_ = mine();
  if (own_) { // (kept here, for this person alone: Plex is told nothing)
    const m = await details(id);
    const leaves = m.type === 'show' || m.type === 'season' ? ((await pms(`/library/metadata/${encodeURIComponent(id)}/allLeaves`)).MediaContainer.Metadata || []).filter(e => e.type === 'episode') : [m];
    for (const e of leaves) {
      if (watched) watch.set(own_, e.ratingKey, { t: 0, d: (e.duration || 0) / 1000, w: true, type: e.type, show: e.grandparentRatingKey, season: e.parentRatingKey });
      else watch.remove(own_, e.ratingKey);
    }
    return;
  }
  const q = new URLSearchParams({ identifier: 'com.plexapp.plugins.library', key: id });
  await pmsDo(`/:/${watched ? 'scrobble' : 'unscrobble'}?${q}`);
}

// Plex's own player reports progress this way; it keeps On Deck and
// watched status in sync with every other Plex app.
export async function timeline(id, state, timeSec, durationSec) {
  const own_ = mine();
  if (own_) { // (through the guests' account: where this person is in it is kept here, and Plex is told nothing)
    const had = watch.get(own_, id);
    let about = had && had.type ? had : null;
    if (!about) { const m = await details(id).catch(() => null); if (!m) return; about = { type: m.type, show: m.grandparentRatingKey, season: m.parentRatingKey }; }
    if (about.type !== 'movie' && about.type !== 'episode') return; // (music has no place to come back to)
    const t = Math.max(0, Number(timeSec) || 0), d = Math.max(0, Number(durationSec) || 0);
    const done = isFinished(t, d);
    if (!done && t < 30) { if (had && !had.w) watch.set(own_, id, { type: about.type, show: about.show, season: about.season, t, d, w: false }); return; } // (a title just opened isn't yet one being watched, and one finished stays finished)
    watch.set(own_, id, { type: about.type, show: about.show, season: about.season, t: done ? 0 : t, d, w: done });
    return;
  }
  const q = new URLSearchParams({
    ratingKey: id, key: `/library/metadata/${id}`, state,
    time: String(Math.round(timeSec * 1000)), duration: String(Math.round(durationSec * 1000)),
  });
  await pms('/:/timeline?' + q.toString()).catch(() => {});
}

export async function image(q, w, h) {
  return thumb(String(q.p || ''), w, h);
}

export async function thumb(pathOnServer, w, h) {
  // /library/… for posters and art; /playlists/<id>/composite/… for a playlist's picture.
  if (!/^\/(library\/|playlists\/\d+\/composite\/)/.test(pathOnServer) || pathOnServer.includes('..')) throw Object.assign(new Error('Bad image path'), { status: 400 });
  const s = await getServer();
  const q = new URLSearchParams({ width: String(w), height: String(h), minSize: '1', upscale: '1', url: pathOnServer });
  return sfetch(s, `${s.base}/photo/:/transcode?${q}`, { headers: headers(s.token), signal: AbortSignal.timeout(PMS_MS) }).catch((err) => { throw serverLost(err, '/photo/:/transcode', PMS_MS); });
}

// ---- Plex Home profiles ----------------------------------------------------------------
// The people on this Plex account (Plex Home), for Select User.
export async function profiles(c = who.ctx()) {
  const j = await plexTv('/home/users', { token: account(c).home }).catch(() => null);
  return ((j && j.users) || []).map(u => ({
    uuid: String(u.uuid || u.id), title: u.title || u.username || 'Profile', thumb: u.thumb || '',
    protected: !!u.protected, admin: !!u.admin,
  }));
}

// Switch to a profile (its PIN, if it has one, is checked by plex.tv): its own token.
export async function switchProfile(uuid, pin, c = who.ctx()) {
  const q = pin ? `?pin=${encodeURIComponent(pin)}` : '';
  try {
    const u = await plexTv(`/home/users/${encodeURIComponent(uuid)}/switch${q}`, { method: 'POST', token: account(c).home });
    if (!u.authToken) throw new Error('no token');
    return u.authToken;
  } catch (err) {
    if (err.status === 401 || err.status === 403 || err.status === 400) throw Object.assign(new Error('That PIN isn’t right'), { status: 403, code: 'PIN' });
    throw Object.assign(new Error('Plex didn’t switch profiles. Try again.'), { status: 502 });
  }
}

// Forget what was looked up for an account (after a switch, a friend turned off…).
export function forgetAccount(keyPrefix) {
  for (const k of [...servers.keys()]) if (k.startsWith(keyPrefix)) servers.delete(k);
  for (const k of [...resourceCache.keys()]) if (k.startsWith(keyPrefix)) resourceCache.delete(k);
  for (const k of [...inHand.keys()]) if (k.startsWith(`srv|${keyPrefix}`) || k.startsWith(`list|${keyPrefix}`)) inHand.delete(k); // (a lookup begun with the old sign-in keeps nothing)
}
