// GeForce NOW, as each person's own account: signing in, what the account is (membership,
// time left), the games it can play, a session (the queue, the free membership's
// advertisements) and the handshake with the rig. The car holds the stream itself.
//
// The server is a client of NVIDIA's service, the way lib/games/xbox.js is of Xbox's:
//   1. Sign-in with a code typed on a phone (the way NVIDIA's TV apps sign in): no password
//      comes near TesFlix and there is no developer key. Kept: only the refresh token, per
//      person, in config.gfn.accounts.
//   2. The catalogue (GraphQL): the games, their artwork, and which this account owns.
//   3. A session: POST /v2/session on the nearest zone, a queue, then WebRTC from the car.
// How NVIDIA's service is spoken to was learned from two MIT-licensed open-source clients,
// CloudNow (github.com/owenselles/CloudNow) and OpenNOW (github.com/OpenCloudGaming/OpenNOW).
import crypto from 'node:crypto';
import WebSocket from 'ws';
import * as config from '../config.js';
import * as who from '../who.js';
import * as notices from '../notices.js';
import * as telemetry from './telemetry.js';
import { isLocalHost } from '../netguard.js';

const LOGIN = 'https://login.nvidia.com';
const DEVICE_CLIENT = 'zp4TWyCwtbLiUfcG0_ecveyZEK1OlNiee-8qthakGn8'; // NVIDIA's own id for clients that sign in with a code
const MAIN_CLIENT = 'ZU7sPN-miLujMD95LfOQ453IB0AtjM8sMyvgJ9wCXEQ'; // NVIDIA's id for its own apps: the service takes tokens made out to this one
const SCOPES = 'openid consent email tk_client age';
const SERVICE = 'https://prod.cloudmatchbeta.nvidiagrid.net';
const CATALOGUE = 'https://games.geforce.com/graphql';
const MEMBERSHIP = 'https://mes.geforcenow.com/v4/subscriptions';
const APP_CLIENT = 'ec7e38d4-03af-4b58-b131-cfb0495903ab'; // (the id NVIDIA's own PC and web apps send)
const APP_VERSION = '2.0.86.124';
const AGENT = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36 NVIDIACEFClient/HEAD/debb5919f6 GFN-PC/${APP_VERSION}`;

const fail = (msg, status, code) => Object.assign(new Error(msg), { status, code });
const state = () => config.get().gfn || {};
const accountOf = (key) => (state().accounts || {})[key] || null;
function setAccount(key, acc) {
  const all = { ...(state().accounts || {}) };
  if (acc) all[key] = acc; else delete all[key];
  config.update({ gfn: { ...state(), accounts: all } });
}
const usable = (acc) => !!acc && !!(acc.ct || acc.refresh);
export const signedIn = () => usable(accountOf(who.acct()));
export const account = () => (accountOf(who.acct()) || {}).name || '';
export function signOut() { const k = who.acct(); pending.delete(k); tokens.delete(k); setAccount(k, null); }

async function form(url, fields, extra = {}) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', Accept: 'application/json', 'User-Agent': AGENT, ...extra },
    body: new URLSearchParams(fields), signal: AbortSignal.timeout(20000) });
  let j = {}; try { j = await r.json(); } catch {}
  return { ok: r.ok, status: r.status, j };
}

// ---- Signing in (a code typed on a phone) -------------------------------------------------

const pending = new Map(); // person -> {device, code, url, every, until, at}
const tokens = new Map(); // person -> {id, until} (the short-lived token the service takes)

/** Start a sign-in: the code to type and where. */
export async function startSignIn() {
  const key = who.acct();
  const { ok, j } = await form(`${LOGIN}/device/authorize`, { client_id: DEVICE_CLIENT, scope: SCOPES, device_id: crypto.randomUUID(), display_name: 'TesFlix' });
  if (!ok || !j.device_code || !j.user_code) throw fail((console.warn(`GeForce NOW sign-in: ${j.error_description || j.error || 'no code given'}`), 'NVIDIA didn’t start the sign-in. Try again.'), 502);
  pending.set(key, { device: j.device_code, code: String(j.user_code), url: j.verification_uri || 'https://static-login.nvidia.com/service/gfn/pin', link: j.verification_uri_complete || '',
    every: Math.max(5, Number(j.interval) || 5) * 1000, until: Date.now() + (Number(j.expires_in) || 600) * 1000, at: 0 });
  const p = pending.get(key);
  return { code: p.code, url: p.url, link: p.link, expires: p.until };
}

/** How the sign-in is going: none | pending | done | error. Asks NVIDIA at most as often as it allows. */
export async function signInStatus() {
  const key = who.acct(), p = pending.get(key);
  if (!p) return { state: signedIn() ? 'done' : 'none' };
  if (Date.now() > p.until) { pending.delete(key); return { state: 'error', message: 'The code ran out. Start again.' }; }
  if (Date.now() - p.at < p.every) return { state: 'pending', code: p.code, url: p.url };
  p.at = Date.now();
  const { ok, j } = await form(`${LOGIN}/token`, { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: p.device, client_id: DEVICE_CLIENT });
  if (!ok) {
    if (j.error === 'authorization_pending') return { state: 'pending', code: p.code, url: p.url };
    if (j.error === 'slow_down') { p.every += 5000; return { state: 'pending', code: p.code, url: p.url }; }
    pending.delete(key);
    return { state: 'error', message: j.error === 'access_denied' ? 'The sign-in was refused on the phone.' : 'NVIDIA didn’t accept the sign-in.' };
  }
  pending.delete(key);
  const me = await userInfo(j.access_token).catch(() => ({}));
  const sub = me.sub || claims(j.id_token).sub || '';
  setAccount(key, { ...(accountOf(key) || {}), name: me.preferred_username || me.email || '', sub });
  keepTokens(key, j, accountOf(key));
  // What a code sign-in gives is made out to the sign-in's own id and (seen 2026-12-01) comes
  // with no refresh token. NVIDIA's apps keep a sign-in with a "client token" instead: one is
  // fetched, and exchanged for tokens made out to the apps' id, which the service takes.
  const kept = await rebind(key, j.access_token, sub);
  if (!kept && !usable(accountOf(key))) { setAccount(key, null); tokens.delete(key); return { state: 'error', message: 'NVIDIA signed you in but gave nothing to keep the sign-in with. Try again.' }; }
  return { state: 'done' };
}

// The middle of a signed token, read (not checked: it only ever came from NVIDIA over TLS).
export function claims(jwt) {
  try { return JSON.parse(Buffer.from(String(jwt).split('.')[1] || '', 'base64url').toString('utf8')) || {}; } catch { return {}; }
}
// The client token: asked for with a fresh access token, good for a while (NVIDIA says how
// long), and exchanged for new tokens when the short-lived ones run out.
const NVFILE = { Origin: 'https://nvfile', Accept: 'application/json, text/plain, */*' };
async function clientToken(access) {
  const r = await fetch(`${LOGIN}/client_token`, { headers: { Authorization: `Bearer ${access}`, 'User-Agent': AGENT, ...NVFILE }, signal: AbortSignal.timeout(20000) });
  const j = r.ok ? await r.json().catch(() => ({})) : {};
  if (!j.client_token) { console.warn(`GeForce NOW: no client token (HTTP ${r.status})`); return null; }
  return { ct: String(j.client_token), ctUntil: Date.now() + (Number(j.expires_in) || 86400) * 1000 };
}
async function byClientToken(ct, sub) {
  let last = { ok: false, status: 0, j: {} };
  for (const client_id of [MAIN_CLIENT, DEVICE_CLIENT]) {
    last = await form(`${LOGIN}/token`, { grant_type: 'urn:ietf:params:oauth:grant-type:client_token', client_token: ct, client_id, sub }, NVFILE);
    if (last.ok || last.status < 400 || last.status >= 500) break;
  }
  return last;
}
/** From a fresh access token: a client token, new tokens through it, and a client token for those. True when the sign-in can now be kept. */
async function rebind(key, access, sub) {
  try {
    const first = await clientToken(access);
    if (!first) return false;
    setAccount(key, { ...accountOf(key), ...first });
    const r = await byClientToken(first.ct, sub);
    if (!r.ok) { console.warn(`GeForce NOW: the client token wasn't taken (HTTP ${r.status} ${r.j.error || ''})`); return true; } // (kept all the same: tried again at the next renewal)
    keepTokens(key, r.j, accountOf(key));
    const next = r.j.access_token ? await clientToken(r.j.access_token) : null;
    if (next) setAccount(key, { ...accountOf(key), ...next });
    console.log(`GeForce NOW: sign-in kept (tokens for ${Math.round((Number(r.j.expires_in) || 0) / 60)} min, client token for ${Math.round(((next || first).ctUntil - Date.now()) / 3600e3)} h, refresh token ${r.j.refresh_token ? 'given' : 'not given'})`);
    return true;
  } catch (err) { console.warn(`GeForce NOW: keeping the sign-in failed (${err.message})`); return false; }
}
function keepTokens(key, j, was) {
  // The service is spoken to with the id token; a refresh token is used once and replaced.
  const id = j.id_token || j.access_token;
  const exp = claims(id).exp;
  tokens.set(key, { id, until: exp ? exp * 1000 : Date.now() + (Number(j.expires_in) || 3600) * 1000 });
  // The short-lived token is kept with the sign-in too, so a restart uses it for as long as it lasts: NVIDIA
  // allows an account only so many live ones at a time, and refuses to renew past that (seen 2026-12-05,
  // after a day of restarts: "Max allowed simultaneous valid access_token exceeded").
  setAccount(key, { ...(accountOf(key) || was), live: tokens.get(key), ...(j.refresh_token ? { refresh: j.refresh_token } : {}) });
}
async function userInfo(access) {
  const r = await fetch(`${LOGIN}/userinfo`, { headers: { Authorization: `Bearer ${access}`, Accept: 'application/json', 'User-Agent': AGENT }, signal: AbortSignal.timeout(15000) });
  return r.ok ? r.json() : {};
}

const renewing = new Map(); // person -> Promise (a refresh token works once: never two renewals at a time)
/** The token the service takes for this person, renewed when it is about to run out. */
async function token(key, force = false) {
  const acc = accountOf(key);
  if (!usable(acc)) throw fail('Sign in to GeForce NOW first', 409, 'GFN_SIGNIN');
  const t = tokens.get(key) || (acc.live && acc.live.id ? acc.live : null); // (after a restart: the one kept with the sign-in)
  if (t && t.until - Date.now() > 120e3 && !force) { if (!tokens.has(key)) tokens.set(key, { id: t.id, until: t.until }); return t.id; }
  if (!renewing.has(key)) {
    renewing.set(key, (async () => {
      // With the client token first (as NVIDIA's apps do), else the refresh token.
      let r = acc.ct ? await byClientToken(acc.ct, acc.sub || '') : { ok: false, status: 0, j: {} };
      if (!r.ok && acc.refresh) r = await form(`${LOGIN}/token`, { grant_type: 'refresh_token', refresh_token: acc.refresh, client_id: DEVICE_CLIENT });
      const { ok, status, j } = r;
      if (ok && j.access_token) { const next = await clientToken(j.access_token).catch(() => null); if (next) setAccount(key, { ...accountOf(key), ...next }); }
      if (!ok) {
        // Why, in the log (never the tokens): this has ended a sign-in once without a word (2026-12-01).
        console.warn(`GeForce NOW: renewing a sign-in failed: HTTP ${status} ${String(j.error || '').slice(0, 60)} ${String(j.error_description || '').slice(0, 160)} (client token ${acc.ct ? `kept, ${Math.round(((acc.ctUntil || 0) - Date.now()) / 3600e3)} h left by its own account` : 'none'}, refresh token ${acc.refresh ? 'kept' : 'none'})`);
        // Only NVIDIA saying the saved sign-in itself is no good ends it; anything else is tried again later. Not
        // "unauthorized_client": that is NVIDIA refusing the grant to the client id (ours, the same for everyone, fixed
        // above), not the person's token.
        if (status >= 400 && status < 500 && /^(invalid_grant|invalid_token|access_denied)$/i.test(String(j.error || ''))) { tokens.delete(key); setAccount(key, null); notices.ended(key, 'gfn'); throw fail('GeForce NOW signed you out. Sign in again.', 409, 'GFN_SIGNIN'); }
        throw fail('Couldn’t renew the GeForce NOW sign-in. Try again in a minute.', 502);
      }
      keepTokens(key, j, acc);
      return tokens.get(key).id;
    })().finally(() => renewing.delete(key)));
  }
  return renewing.get(key);
}

// ---- The service ----------------------------------------------------------------------------

// What NVIDIA's own app says about itself with every request.
const headers = (jwt, extra = {}) => ({
  Accept: 'application/json, text/plain, */*', Origin: 'https://play.geforcenow.com', Referer: 'https://play.geforcenow.com/', 'User-Agent': AGENT,
  ...(jwt ? { Authorization: `GFNJWT ${jwt}` } : {}),
  'nv-client-id': APP_CLIENT, 'nv-client-type': 'NATIVE', 'nv-client-version': APP_VERSION, 'nv-client-streamer': 'NVIDIA-CLASSIC',
  'nv-device-os': 'WINDOWS', 'nv-device-type': 'DESKTOP', 'nv-device-make': 'UNKNOWN', 'nv-device-model': 'UNKNOWN', 'nv-browser-type': 'CHROME', ...extra,
});

/** Where the service is for this connection: the nearest zone's id, and every region's address. */
let zoneKept = null;
export async function zone(jwt) {
  if (zoneKept && Date.now() - zoneKept.at < 30 * 60e3) return zoneKept.value;
  const r = await fetch(`${SERVICE}/v2/serverInfo`, { headers: headers(jwt), signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw fail('GeForce NOW didn’t answer. Try again.', 502);
  const value = zoneOf(await r.json());
  zoneKept = { at: Date.now(), value };
  return value;
}
/** Read /v2/serverInfo: {id, region, regions: [{name, url}]}. */
export function zoneOf(j) {
  const meta = new Map(((j && j.metaData) || []).map(m => [m.key, m.value]));
  const names = String(meta.get('gfn-regions') || '').split(',').map(s => s.trim()).filter(Boolean);
  return { id: ((j && j.requestStatus) || {}).serverId || '', region: meta.get('local-region') || '',
    regions: names.map(name => ({ name, url: meta.get(name) || '' })).filter(x => /^https:\/\/[\w.-]+\.nvidiagrid\.net$/.test(x.url)) };
}

const GAMES_QUERY = `query GetFilterBrowseResults($vpcId: String!, $locale: String!, $sortString: String!, $fetchCount: Int!, $cursor: String!, $filters: AppFilterFields!) {
  apps(vpcId: $vpcId, language: $locale, orderBy: $sortString, first: $fetchCount, after: $cursor, filters: $filters) {
    numberReturned pageInfo { hasNextPage endCursor totalCount }
    items { id title images { GAME_BOX_ART TV_BANNER HERO_IMAGE MARQUEE_HERO_IMAGE KEY_ART GAME_LOGO }
      variants { id appStore gfn { status library { status selected lastPlayedDate } } }
      gfn { playabilityState minimumMembershipTierLabel playType } } } }`;
const OWNED = { variants: { gfn: { library: { status: { notEquals: 'NOT_OWNED' } } } } };

async function catalogue(jwt, vpcId, filters, { size = 200, pages = 5 } = {}) {
  const out = [];
  for (let cursor = '', n = 0; n < pages; n++) {
    const r = await fetch(CATALOGUE, { method: 'POST', headers: headers(jwt, { 'Content-Type': 'application/json' }), signal: AbortSignal.timeout(25000),
      body: JSON.stringify({ query: GAMES_QUERY, variables: { vpcId, locale: 'en_US', sortString: 'sortName:ASC', fetchCount: size, cursor, filters } }) });
    if (r.status === 401) throw fail('GeForce NOW signed you out. Sign in again.', 409, 'GFN_SIGNIN');
    if (!r.ok) throw fail((console.warn(`GeForce NOW catalogue: ${r.status}`), 'GeForce NOW didn’t list its games. Try again.'), 502);
    const apps = (((await r.json()) || {}).data || {}).apps || {};
    out.push(...(apps.items || []));
    if (!(apps.pageInfo || {}).hasNextPage || !(apps.items || []).length) break;
    cursor = apps.pageInfo.endCursor || '';
  }
  return out;
}
const STORES = { STEAM: 'Steam', EPIC: 'Epic Games', XBOX: 'Xbox', UBISOFT: 'Ubisoft', EA_APP: 'EA', BATTLENET: 'Battle.net', GOG: 'GOG', NVIDIA: 'GeForce NOW' };
// When the account last played a copy, as the service gives it ("2026-12-05T00:25:36.000", in UTC, with no zone on it).
const playedAt = (s) => (s ? Date.parse(/[zZ]$|[+-]\d\d:?\d\d$/.test(String(s)) ? s : s + 'Z') || 0 : 0);
/** One game of the catalogue as the Games page wants it. `id` is what a session is started
 *  with: the copy (store) this account owns, or the one it chose, else the first available. */
export function gameOf(item) {
  const vs = (item.variants || []).filter(v => v && v.id);
  const lib = (v) => ((v.gfn || {}).library) || {};
  const mine = vs.filter(v => lib(v).status && lib(v).status !== 'NOT_OWNED');
  const v = mine.find(x => lib(x).selected) || mine[0] || vs.find(x => (x.gfn || {}).status === 'AVAILABLE') || vs[0];
  if (!v || !item.title) return null;
  const img = item.images || {}, g = item.gfn || {};
  const ok = (u) => (typeof u === 'string' && /^https:\/\/img\.nvidiagrid\.net\//.test(u) ? u : '');
  return { id: String(v.id), app: String(item.id || ''), name: String(item.title), store: STORES[v.appStore] || String(v.appStore || '').toLowerCase(), owned: mine.length > 0,
    art: ok(img.TV_BANNER) || ok(img.HERO_IMAGE), poster: ok(img.GAME_BOX_ART), hero: ok(img.HERO_IMAGE), marquee: ok(img.MARQUEE_HERO_IMAGE), key: ok(img.KEY_ART), logo: ok(img.GAME_LOGO), played: Math.max(0, ...mine.map(x => playedAt(lib(x).lastPlayedDate))), available: (v.gfn || {}).status === 'AVAILABLE',
    tier: g.minimumMembershipTierLabel || '', playable: g.playabilityState || '' };
}

/** The games this person's account owns on GeForce NOW. */
export async function games() {
  const key = who.acct(), jwt = await token(key);
  const z = await zone(jwt);
  return (await catalogue(jwt, z.id, OWNED)).map(gameOf).filter(Boolean);
}

/** Is the sign-in good, and what does the account get? Never throws: says where it stopped. */
export async function check() {
  const key = who.acct(), acc = accountOf(key);
  if (!acc) return { signedIn: false };
  const out = { signedIn: true, account: acc.name || '' };
  try {
    const jwt = await token(key);
    out.step = 'zone';
    const z = await zone(jwt);
    out.zone = z.id; out.region = z.region; out.regions = z.regions.length;
    out.step = 'membership';
    const sub = (accountOf(key) || {}).sub || claims(jwt).sub || '';
    const r = await fetch(`${MEMBERSHIP}?${new URLSearchParams({ serviceName: 'gfn_pc', languageCode: 'en_US', vpcId: z.id, userId: sub })}`, { headers: headers(jwt), signal: AbortSignal.timeout(15000) });
    if (r.ok) { const m = membershipOf(await r.json()); Object.assign(out, m); } else out.membershipError = `HTTP ${r.status}`;
    out.step = 'games';
    out.titles = (await catalogue(jwt, z.id, OWNED, { size: 200, pages: 1 })).length;
    out.ok = true; delete out.step;
  } catch (err) { out.ok = false; out.error = err.message; if (err.code === 'GFN_SIGNIN') out.signedIn = false; }
  return out;
}
/** Read the membership answer: the tier's name and how much play time is left this month. */
export function membershipOf(j) {
  const s = Array.isArray(j) ? j[0] || {} : j || {};
  const num = (x) => (Number.isFinite(Number(x)) ? Number(x) : null);
  return { tier: String(s.membershipTier || s.productName || ''), minutesLeft: num(s.remainingTimeInMinutes), minutesAll: num(s.totalTimeInMinutes) };
}

// ---- A session (STAGE 2, 2026-12-01: asked for, waited for, ended; nothing is streamed yet) --
// POST <service>/v2/session asks for a rig with the game on it. The answer is polled (GET
// /v2/session/<id>) while its status is 1 (in the queue, or being set up) until 2 (ready to
// connect; 3 is streaming). An account has one session at a time. DELETE ends it.

const live = new Map(); // person -> { id, base, host, clientId, device, app }
/** This server's id as a device, per person (NVIDIA's apps send a stable one). */
function deviceOf(key) {
  const acc = accountOf(key);
  if (acc && /^[0-9a-f-]{36}$/.test(acc.device || '')) return acc.device;
  const device = crypto.randomUUID(); // (the shape NVIDIA's web client sends)
  if (acc) setAccount(key, { ...acc, device });
  return device;
}
// An address arrives as text, a list, a 32-bit number, or {value: …}.
export function addressOf(v) {
  if (v && typeof v === 'object' && !Array.isArray(v)) v = v.value;
  if (Array.isArray(v)) v = v[0];
  if (typeof v === 'number' && Number.isFinite(v)) return [v >>> 24, (v >>> 16) & 255, (v >>> 8) & 255, v & 255].join('.');
  return typeof v === 'string' ? v.trim() : '';
}
// (A rig is somewhere on the internet: an answer naming this machine or a home network is not taken.)
const hostOk = (h) => /^[a-z0-9.-]{3,200}$/i.test(h || '') && !h.startsWith('.') && !isLocalHost(h) ? h : '';
/** Read a session answer: where it has got to and, when ready, where to connect. */
export function sessionOf(j) {
  const s = (j && j.session) || {}, setup = s.seatSetupInfo || {}, prog = s.sessionProgress || s.progressInfo || {};
  const conns = Array.isArray(s.connectionInfo) ? s.connectionInfo : [];
  const at = (c) => { let h = hostOk(addressOf(c.ip)); if (!h) { try { h = hostOk(new URL(String(c.resourcePath)).hostname); } catch {} } return h; };
  const sig = conns.find(c => c.usage === 14);
  // Two addresses: the zone that answers questions about the session (`control`), and, once
  // a rig is given, the rig itself (`host`: the signalling entry, "rtsps://<rig>:322").
  const control = hostOk(addressOf((s.sessionControlInfo || {}).ip));
  const host = (sig && at(sig)) || '';
  // The picture and sound: usage 2, else 17, else the signalling entry's own address.
  let media = null;
  for (const c of [conns.find(x => x.usage === 2), conns.find(x => x.usage === 17), ...conns.filter(x => x.usage === 14).sort((a, b) => b.port - a.port)]) {
    if (!c || !(c.port > 0)) continue;
    const h = at(c) || (c.usage === 14 ? host : '');
    if (h) { const dashed = /^(\d+)-(\d+)-(\d+)-(\d+)\./.exec(h); media = { ip: dashed ? dashed.slice(1, 5).join('.') : h, port: c.port }; break; }
  }
  const ads = (Array.isArray(s.sessionAds) ? s.sessionAds : []).map(a => ({ id: String(a.adId || ''), seconds: Number(a.adLengthInSeconds || a.duration) || 0, state: Number(a.adState) || 0,
    url: /^https:\/\//.test(a.adUrl || '') ? String(a.adUrl) : '', files: (Array.isArray(a.adMediaFiles) ? a.adMediaFiles : []).map(f => ({ url: String(f.mediaFileUrl || ''), profile: String(f.encodingProfile || '') })).filter(f => /^https:\/\//.test(f.url)) }));
  const opp = s.opportunity || {};
  return {
    id: String(s.sessionId || ''), status: Number(s.status) || 0, gpu: String(s.gpuType || ''),
    queue: [s.queuePosition, setup.queuePosition, prog.queuePosition].map(Number).find(n => n > 0) || 0,
    step: Number(s.seatSetupStep ?? setup.seatSetupStep) || 0, etaMs: Number(setup.seatSetupEta) > 0 ? Number(setup.seatSetupEta) : 0,
    control, host, signalling: host ? (sig && /^wss:\/\//.test(sig.resourcePath || '') && (() => { try { return !!hostOk(new URL(sig.resourcePath).hostname); } catch { return false; } })() ? sig.resourcePath : `wss://${host}:443${sig && String(sig.resourcePath || '').startsWith('/') ? sig.resourcePath : '/nvst/'}`) : '',
    media, ice: ((s.iceServerConfiguration || {}).iceServers || []).length,
    adsRequired: !!(s.sessionAdsRequired ?? s.isAdsRequired ?? prog.isAdsRequired), ads, queuePaused: !!(s.isQueuePaused ?? opp.queuePaused),
    error: ((j && j.requestStatus) || {}).statusCode === 1 ? '' : String(((j && j.requestStatus) || {}).statusDescription || ''),
  };
}
// A session is asked for as NVIDIA's WEB client asks (seen 2026-12-01): only then is the rig
// set up to send its picture by WebRTC. Asked for as the Windows app (as the reference
// clients do), it is set up for that app's own protocol and never offers a stream.
const WEB_VERSION = '2.0.91.121';
const sessionHeaders = (jwt, s) => headers(jwt, { 'Content-Type': 'application/json', Accept: 'application/json', 'nv-client-id': s.clientId, 'x-device-id': s.device,
  'nv-client-type': 'BROWSER', 'nv-client-streamer': 'WEBRTC', 'nv-client-version': WEB_VERSION, 'User-Agent': WEB_AGENT });
const WEB_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
/** The picture a session is asked for: 16:9 at one of the heights the service has, 30 or 60 a second. 1080p60 unless told otherwise.
 * The size is fixed when the rig is asked for (the account's plan may give less), so it is chosen then and kept with the session. */
export function sizeFor({ height, fps } = {}) {
  const h = [720, 1080, 1440, 2160].includes(Number(height)) ? Number(height) : 1080;
  return { width: Math.round(h * 16 / 9), height: h, fps: Number(fps) === 30 ? 30 : 60 };
}
/** What is asked for: the game (the copy's id from games()), the picture's size and rate. */
export function sessionRequest(appId, device, { width = 1920, height = 1080, fps = 60 } = {}) {
  let zone = 'UTC'; try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch {}
  return { sessionRequestData: {
    appId: Number(appId), audioMode: 2, remoteControllersBitmap: 0, sdrHdrMode: 0, networkTestSessionId: null, availableSupportedControllers: [], clientVersion: '30.0', deviceHashId: device, internalTitle: null, clientPlatformName: 'browser',
    metaData: [['SubSessionId', crypto.randomUUID()], ['wssignaling', '1'], ['clientTimezone', zone], ['GSStreamerType', 'WebRTC'], ['networkType', 'Unknown'], ['ClientImeSupport', '0'],
      ['clientPhysicalResolution', JSON.stringify({ horizontalPixels: width, verticalPixels: height })], ['surroundAudioInfo', '2']].map(([key, value]) => ({ key, value })),
    surroundAudioInfo: 0, clientTimezoneOffset: -new Date().getTimezoneOffset() * 60000, clientIdentification: 'GFN-PC', parentSessionId: null, streamerVersion: 1,
    clientRequestMonitorSettings: [{ widthInPixels: width, heightInPixels: height, framesPerSecond: fps, sdrHdrMode: 0, displayData: { desiredContentMaxLuminance: 0, desiredContentMinLuminance: 0, desiredContentMaxFrameAverageLuminance: 0 }, dpi: 0 }],
    appLaunchMode: 1, sdkVersion: '1.0', enhancedStreamMode: 1, useOps: true, clientDisplayHdrCapabilities: null, accountLinked: true, partnerCustomData: '', enablePersistingInGameSettings: false, secureRTSPSupported: false, userAge: 26,
    requestedStreamingFeatures: { reflex: false, bitDepth: 0, cloudGsync: false, enabledL4S: false, profile: 1, fallbackToLogicalResolution: false, chromaFormat: 0, prefilterMode: 0, hudStreamingMode: 0, dlssOverrides: { srMode: 0, srModel: 0, srScale: 100, rrModel: 0, fgMode: 0, fgModel: 0 } },
  } };
}
const DEBUG = process.env.GFN_DEBUG === '1'; // (the service's own answers go out with ours, to learn their shape)
async function call(url, opts) {
  const r = await fetch(url, { ...opts, signal: AbortSignal.timeout(20000) });
  const text = await r.text();
  let j = null;
  try { j = JSON.parse(text); } catch {}
  return { ok: r.ok, status: r.status, j, text: j ? '' : text.slice(0, 300) };
}
/** The sessions this account has open anywhere (it can have one). */
export async function openSessions() {
  const key = who.acct(), jwt = await token(key);
  const s = { clientId: crypto.randomUUID(), device: deviceOf(key) };
  const r = await call(`${SERVICE}/v2/session`, { headers: sessionHeaders(jwt, s) });
  if (!r.ok || !r.j) throw fail(`GeForce NOW didn’t answer (${r.status}${DEBUG ? `: ${r.j ? JSON.stringify(r.j.requestStatus || r.j).slice(0, 300) : r.text}` : ''}).`, 502);
  return (r.j.sessions || []).filter(x => [1, 2, 3].includes(x.status)).map(x => ({ id: String(x.sessionId), status: x.status, app: String(((x.sessionRequestData || {}).appId && typeof (x.sessionRequestData || {}).appId === 'object' ? (x.sessionRequestData || {}).appId.value : (x.sessionRequestData || {}).appId) ?? '') }));
}
/** Ask for a rig with this game. Answers with where it has got to (see sessionOf). */
export async function startSession(appId, size = {}) {
  if (!/^\d{1,12}$/.test(String(appId))) throw fail('That isn’t a GeForce NOW game.', 400);
  const key = who.acct(), jwt = await token(key);
  ended.delete(key);
  const open = await openSessions();
  if (open.length) throw fail('This GeForce NOW account already has a game open. End it first.', 409, 'GFN_BUSY');
  const s = { clientId: crypto.randomUUID(), device: deviceOf(key), base: SERVICE, app: String(appId), size: sizeFor(size) };
  const r = await call(`${SERVICE}/v2/session?${new URLSearchParams({ keyboardLayout: 'en_US', languageCode: 'en_US' })}`, { method: 'POST', headers: sessionHeaders(jwt, s), body: JSON.stringify(sessionRequest(appId, s.device, s.size)) });
  const out = sessionOf(r.j);
  if (!r.ok || !out.id || out.error) {
    if (out.id) call(`${SERVICE}/v2/session/${out.id}`, { method: 'DELETE', headers: sessionHeaders(jwt, s) }).catch(() => {}); // (half made: not left behind)
    throw Object.assign(fail(`GeForce NOW wouldn’t start it: ${out.error || r.text || `HTTP ${r.status}`}`.slice(0, 300), 502), DEBUG ? { raw: r.j } : {});
  }
  const kept = { ...s, id: out.id, host: out.control, last: DEBUG ? { ...out, raw: r.j } : out, lastAt: Date.now(), askedAt: Date.now() };
  live.set(key, kept);
  keep(key);
  return kept.last;
}
/** Is a game of this person's being waited for or played from here? Asks nobody: one started
 *  somewhere else is left alone (looking at it would start the clock that ends it). */
export const sessionHere = () => live.has(who.acct());
/** Where this person's session has got to; null when they have none from here. */
export async function sessionStatus() {
  const key = who.acct();
  let s = live.get(key);
  if (!s) {
    // One left open from before a restart (or started elsewhere) is picked up again.
    const open = await openSessions().catch(() => []);
    if (open.length !== 1) return null;
    s = { clientId: crypto.randomUUID(), device: deviceOf(key), base: SERVICE, app: open[0].app, id: open[0].id, host: '' };
    live.set(key, s);
  }
  s.askedAt = Date.now();
  keep(key);
  if (!s.last || Date.now() - s.lastAt > 6000) await ask(key, s);
  return live.get(key) === s ? s.last : null;
}
// One question to the service about a session; what it said is kept on it.
// The free plan gives a rig only after advertisements have played, and waits about ten minutes
// for them (seen 2026-12-01: Google had none to give for nine minutes, and the session was
// closed with SESSION_WAITING_ADS_TIME_EXPIRED). The session is over then: it is let go, and
// the page is told why once.
const ended = new Map(); // person -> {why, at}
const adsExpired = (r) => !!(r && r.j && ((r.j.requestStatus || r.j).statusCode === 79 || /ADS_TIME_EXPIRED/.test(String((r.j.requestStatus || r.j).statusDescription || ''))));
/** Why this person's last session ended by itself ('ads' or ''), told once, within a few minutes of it. */
export function endedWhy() {
  const key = who.acct(), e = ended.get(key);
  ended.delete(key);
  return e && Date.now() - e.at < 5 * 60e3 ? e.why : '';
}
async function ask(key, s) {
  const jwt = await token(key);
  // The session's own zone is asked once it is known (the front address may hand the question
  // to a zone that has never heard of it); the front address is the fallback.
  let r = await call(`${s.host ? `https://${s.host}` : s.base}/v2/session/${s.id}`, { headers: sessionHeaders(jwt, s) });
  if (s.host && !r.ok && r.status !== 404 && r.status !== 410) r = await call(`${s.base}/v2/session/${s.id}`, { headers: sessionHeaders(jwt, s) });
  if (r.status === 404 || r.status === 410) { drop(key, s); return; }
  if (adsExpired(r)) { ended.set(key, { why: 'ads', at: Date.now() }); drop(key, s); return; }
  if (!r.ok || !r.j) throw fail(`GeForce NOW didn’t answer (${r.status}${DEBUG ? `: ${r.j ? JSON.stringify(r.j.requestStatus || r.j).slice(0, 300) : r.text}` : ''}).`, 502);
  const out = sessionOf(r.j);
  // 7: the rig has gone and the session is being cleared away (seen 2026-12-04, each time a game ended or its
  // stream was lost for good). It never comes back from there, so the wait is over: it used to say 'Setting up your rig…' for good.
  if (out.status === 7) { ended.set(key, { why: '', at: Date.now() }); drop(key, s); return; }
  if (out.control) s.host = out.control;
  s.last = DEBUG ? { ...out, raw: r.j } : out; s.lastAt = Date.now();
}
// An advertisement's progress, as NVIDIA's web client tells it (seen 2026-12-01): each thing
// Google's player says happened goes as adAction 6 with its name; 1 once as the first one
// starts and 4 once when they are over. The answer is the session, so it doubles as a question.
const AD_EVENTS = ['LOADED', 'IMPRESSION', 'STARTED', 'FIRST_QUARTILE', 'MIDPOINT', 'THIRD_QUARTILE', 'COMPLETE'];
export function adUpdate({ id, event, watchedMs = 0, durationMs = 0 }) {
  const ms = (x) => Math.max(0, Math.min(600000, Math.round(Number(x) || 0)));
  const base = { adId: String(id), clientTimestamp: Math.floor(Date.now() / 1000), watchedTimeInMs: ms(watchedMs), pausedTimeInMs: 0, adDurationInMs: ms(durationMs) };
  if (event === 'START') return { ...base, adAction: 1 };
  if (event === 'FINISH') return { ...base, adAction: 4 };
  if (AD_EVENTS.includes(event)) return { ...base, adAction: 6, eventName: event };
  return null;
}
/** Tell the session what the car's ad player did. Answers with the session as it now stands. */
export async function reportAd(what) {
  const key = who.acct(), s = live.get(key);
  if (!s) throw fail('No GeForce NOW game is waiting.', 409);
  const sec = (ms) => Math.round((Number(ms) || 0) / 1000);
  const sofar = `${Number(what.clips) || 0} played to the end, ${sec(what.totalMs)} s`;
  // Google had none to give: kept in the log, and nothing is told to NVIDIA.
  if (what.event === 'NONE') { console.log(`GeForce NOW advert: none given (${String(what.note || '').replace(/[^\w .,:-]/g, '').slice(0, 120).trim()}; so far ${sofar})`); return s.last; }
  const update = adUpdate(what);
  if (!update || !/^[\w-]{8,80}$/.test(update.adId)) throw fail('That isn’t something an advertisement does.', 400);
  s.askedAt = Date.now();
  const jwt = await token(key);
  const r = await call(`${s.host ? `https://${s.host}` : s.base}/v2/session/${s.id}`, { method: 'PUT', headers: sessionHeaders(jwt, s), body: JSON.stringify({ action: 6, adUpdates: [update] }) });
  if (adsExpired(r)) { ended.set(key, { why: 'ads', at: Date.now() }); drop(key, s); throw fail('GeForce NOW ended the wait.', 410, 'GFN_ENDED'); }
  if (!r.ok || !r.j) throw fail(`GeForce NOW didn’t take it (${r.status}${DEBUG ? `: ${r.j ? JSON.stringify(r.j.requestStatus || r.j).slice(0, 300) : r.text}` : ''}).`, 502);
  const out = sessionOf(r.j);
  if (out.id) { if (out.control) s.host = out.control; s.last = DEBUG ? { ...out, raw: r.j } : out; s.lastAt = Date.now(); }
  // (What was told and taken is kept in the log: without it a wait that went wrong can't be read back.)
  if (['START', 'COMPLETE', 'FINISH'].includes(what.event)) console.log(`GeForce NOW advert: ${what.event} taken (${what.event === 'COMPLETE' ? `on screen ${sec(what.playedMs)} s, says it is ${sec(update.adDurationInMs)} s; ` : ''}so far ${sofar}; more wanted: ${out.adsRequired ? 'yes' : 'no'})`);
  return s.last;
}
function drop(key, s) { clearInterval(s.timer); if (live.get(key) === s) live.delete(key); }
// A place in the queue is lost if nobody asks after it, and a car's page that isn't in front
// asks far too seldom (seen 2026-12-01: once a minute). So the server asks, every 5 s, for as
// long as someone has looked at it in the last 10 minutes; after that the session is ended,
// so a rig is never left running on someone's play time with nobody there.
const UNWATCHED_MS = 10 * 60e3;
function keep(key) {
  const s = live.get(key);
  if (!s || s.timer) return;
  s.askedAt = s.askedAt || Date.now();
  s.timer = setInterval(() => {
    if (live.get(key) !== s) return clearInterval(s.timer);
    if (Date.now() - s.askedAt > UNWATCHED_MS && !s.streaming) { end(key, s).catch(() => {}); return; }
    ask(key, s).catch(() => {});
  }, 5000);
  s.timer.unref();
}
async function end(key, s) {
  drop(key, s);
  const jwt = await token(key);
  const r = await call(`${s.host ? `https://${s.host}` : SERVICE}/v2/session/${s.id}`, { method: 'DELETE', headers: sessionHeaders(jwt, s) });
  if (!r.ok && r.status !== 404 && r.status !== 410) throw fail(`GeForce NOW didn’t end it (${r.status}).`, 502);
}
/** End this person's session (or, with an id, one that was left open from somewhere else). */
export async function stopSession(id) {
  const key = who.acct(), s = live.get(key);
  const sid = id && /^[\w-]{8,80}$/.test(id) ? id : s && s.id;
  if (!sid) return false;
  await end(key, s && s.id === sid ? s : { id: sid, host: '', clientId: crypto.randomUUID(), device: deviceOf(key) });
  return true;
}

// A client token runs out if it is never used: each kept sign-in is renewed well before then,
// so a person who hasn't played for a while is still signed in.
setInterval(() => {
  for (const [key, acc] of Object.entries(state().accounts || {})) {
    if (acc && acc.ct && acc.ctUntil && acc.ctUntil - Date.now() < 10 * 3600e3) token(key, true).catch(err => console.warn(`GeForce NOW: renewing a sign-in failed (${err.message})`));
  }
}, 2 * 3600e3).unref();

// ---- The handshake, passed on (STAGE 3: the car holds the stream itself) ---------------------
// The rig's signalling socket wants NVIDIA's Origin, which a page can't send, so the car's
// page talks to us and we talk to the rig. We do the socket's own housekeeping (who is who,
// acknowledgements, the heartbeat) and pass on only what matters: the rig's offer and address
// to the car, the car's answer and addresses to the rig. No picture or sound comes this way.
export function nvstSdp(answer, { width = 1280, height = 720, fps = 60, kbps = 12000 } = {}, offer = '') {
  const g = (re) => ((String(answer).match(re) || [])[1] || '').trim();
  const max = Math.max(2000, Math.min(Number(kbps) || 12000, 30000)), min = Math.max(1500, Math.round(max * 0.35)), first = Math.max(min, Math.round(max * 0.7));
  const prt = Number((String(offer).match(/ri\.partialReliableThresholdMs[: ]+(\d+)/) || [])[1]) || 300;
  return ['v=0', 'o=SdpTest test_id_13 14 IN IPv4 127.0.0.1', 's=-', 't=0 0',
    `a=general.icePassword:${g(/^a=ice-pwd:(.+)$/m)}`, `a=general.iceUserNameFragment:${g(/^a=ice-ufrag:(.+)$/m)}`, `a=general.dtlsFingerprint:${g(/^a=fingerprint:sha-256 (.+)$/m)}`,
    'm=video 0 RTP/AVP', 'a=msid:fbc-video-0', 'a=vqos.fec.rateDropWindow:10', 'a=vqos.fec.repairPercent:5', 'a=vqos.drc.enable:0', 'a=vqos.dfc.enable:0', 'a=video.enableRtpNack:1', 'a=video.packetSize:1140',
    'a=bwe.useOwdCongestionControl:1', 'a=vqos.resControl.cpmRtc.enable:0', 'a=vqos.resControl.cpmRtc.minResolutionPercent:100', `a=video.clientViewportWd:${width}`, `a=video.clientViewportHt:${height}`, `a=video.maxFPS:${fps}`,
    `a=video.initialBitrateKbps:${first}`, `a=video.initialPeakBitrateKbps:${max}`, `a=vqos.bw.maximumBitrateKbps:${max}`, `a=vqos.bw.minimumBitrateKbps:${min}`, `a=vqos.bw.peakBitrateKbps:${max}`, 'a=video.bitDepth:8', 'a=video.chromaFormat:0',
    'm=audio 0 RTP/AVP', 'a=msid:audio', 'm=application 0 RTP/AVP', 'a=msid:input_1', `a=ri.partialReliableThresholdMs:${prt}`, 'a=ri.hidDeviceMask:0', 'a=ri.enablePartiallyReliableTransferGamepad:0', 'a=ri.enablePartiallyReliableTransferHid:0', ''].join('\r\n');
}
/** `car`: the WebSocket from the car's page. Runs as the person whose session it is. */
export function signal(car, size = {}) {
  const key = who.acct(), s = live.get(key);
  const quit = (reason) => { try { car.send(JSON.stringify({ t: 'quit', error: true, reason })); car.close(); } catch {} };
  if (!s || !s.last || s.last.status < 2 || !s.last.signalling) return quit('No GeForce NOW rig is ready. Start the game again.');
  // The picture is the one the session was asked for (the page is told); only the bitrate is the page's to choose.
  // (A session picked up after a restart has no size kept: 720p is assumed, as it was asked for before sizes were kept.)
  size = { width: 1280, height: 720, fps: 60, ...(s.size || {}), kbps: size.kbps, car: size.car };
  try { car.send(JSON.stringify({ t: 'size', width: size.width, height: size.height, fps: size.fps })); } catch {}
  const name = `peer-${String(crypto.randomInt(1e9, 1e10 - 1))}`;
  const url = new URL(s.last.signalling.endsWith('/') ? `${s.last.signalling}sign_in` : `${s.last.signalling}/sign_in`);
  url.search = new URLSearchParams({ peer_id: name, version: '3.0', peer_role: '1', pairing_id: s.id }).toString();
  const rig = new WebSocket(url, [`x-nv-sessionid.${s.id}`], { headers: { Origin: 'https://play.geforcenow.com', 'User-Agent': WEB_AGENT }, handshakeTimeout: 10000, maxPayload: 1024 * 1024 });
  let ack = 0, me = 2, them = 1, offer = '', over = false, odd = 0, named = false;
  const send = (o) => { try { if (rig.readyState === 1) rig.send(JSON.stringify(o)); } catch {} };
  const peer = (payload) => send({ ackid: ++ack, peer_msg: { from: me, to: them, msg: JSON.stringify(payload) } });
  const beat = setInterval(() => send({ hb: 1 }), 5000);
  // The car's socket says nothing once the stream is up, and a socket that says nothing is cut on the way
  // (seen 2026-12-04: closed from outside, code 1006, 90 s after every start, and the game went with it).
  // A ping every 20 s keeps it; the browser answers by itself.
  const carBeat = setInterval(() => { try { if (car.readyState === 1) car.ping(); } catch {} }, 20000);
  // The session's log (Settings → Diagnostics): the picture goes from the rig to the vehicle, so what is known of it is what
  // the vehicle's page reports over this socket (public/gfn-stream.js), every two seconds.
  const tel = telemetry.startSession({ kind: 'gfn', car: size.car, route: 'rig to vehicle (not through this server)', height: size.height, fps: size.fps, kbps: size.kbps });
  const end = (reason) => { if (over) return; tel.end({ reason: reason || 'ended' }); over = true; clearInterval(beat); clearInterval(carBeat); s.streaming = false; s.askedAt = Date.now(); try { rig.close(); } catch {} if (reason) quit(reason); else { try { car.close(); } catch {} } };
  s.streaming = true; // (someone is playing: the session isn't ended for want of being looked at)
  rig.on('message', (d) => {
    let m; try { m = JSON.parse(d.toString()); } catch { return; }
    if (m.peer_info && m.peer_info.name === name) me = m.peer_info.id;
    if (m.ackid != null && !(m.peer_info && m.peer_info.id === me)) send({ ack: m.ackid });
    if (m.hb) return send({ hb: 1 });
    if (m.error) return end(m.error === 'peerRemoved' ? 'GeForce NOW ended the game.' : 'GeForce NOW refused the connection.');
    if (!m.peer_msg) return;
    if (m.peer_msg.from != null) them = m.peer_msg.from;
    if (String(m.peer_msg.msg).trim() === 'BYE') return end('GeForce NOW ended the game.');
    let inner; try { inner = JSON.parse(m.peer_msg.msg); } catch { return; }
    try {
      if (inner.type === 'offer' && typeof inner.sdp === 'string' && inner.sdp.length < 20000) { offer = inner.sdp; car.send(JSON.stringify({ t: 'offer', sdp: inner.sdp })); }
      else if (typeof inner.candidate === 'string' && inner.candidate.length < 600) car.send(JSON.stringify({ t: 'candidate', candidate: inner.candidate.replace(/^a=/, '').trim(), sdpMid: inner.sdpMid ?? '0', sdpMLineIndex: inner.sdpMLineIndex ?? 0 }));
    } catch {}
  });
  rig.on('close', () => end('The connection to GeForce NOW was lost'));
  rig.on('error', () => end('Couldn’t reach the GeForce NOW rig'));
  rig.on('unexpected-response', () => end('The GeForce NOW rig refused the connection'));
  car.on('message', (d) => {
    let m; try { m = JSON.parse(d.toString()); } catch { return; }
    if (m.t === 'answer' && typeof m.sdp === 'string' && m.sdp.length < 20000) peer({ type: 'answer', sdp: m.sdp, nvstSdp: nvstSdp(m.sdp, size, offer) });
    else if (m.t === 'candidate' && typeof m.candidate === 'string' && m.candidate.length < 600) peer({ candidate: m.candidate, sdpMid: m.sdpMid ?? '0', sdpMLineIndex: m.sdpMLineIndex ?? 0 });
    else if (m.t === 'keyframe') { tel.log({ t: 'event', ev: 'keyframe asked' }); peer({ type: 'request_keyframe', reason: 'decoder_recovery', backlogFrames: 0, attempt: 1 }); }
    else if (m.t === 'stats' && m.s && typeof m.s === 'object') tel.car(m.s); // (with the route delay worked out, as every service's: telemetry.js)
    else if (m.t === 'game' && typeof m.name === 'string' && !named) { named = true; tel.log({ t: 'event', ev: 'game', name: m.name.replace(/[\u0000-\u001f]/g, '').slice(0, 80) }); }
    // (A message from the rig's input channel the page didn't understand, for the log: hex only, the first 20 of a session.)
    else if (m.t === 'input' && typeof m.hex === 'string' && /^(?:[0-9a-f]{2}){1,64}$/.test(m.hex) && odd++ < 20) tel.log({ t: 'event', ev: 'input message', n: Math.max(0, Math.min(1e6, Math.round(Number(m.n)) || 0)), hex: m.hex });
  });
  car.on('close', () => end(''));
  car.on('error', () => end(''));
}

/** A friend who is switched off or declined: their sign-in here, and what is kept of it in memory, goes. */
export function forget(uid) {
  const m = who.keyOf(uid);
  config.dropKeys('gfn', m);
  for (const map of [pending, tokens, renewing, live, ended]) for (const k of [...map.keys()]) if (m(k)) map.delete(k);
}
