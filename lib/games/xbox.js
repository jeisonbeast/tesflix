// Xbox: Cloud Gaming (signing in, the games an account can play, starting one) and Remote
// Play (the account's own consoles, and playing one). One Microsoft sign-in serves both. The
// stream itself is tc-xcloud.mjs's job (a helper speaking the same framing as tc-chiaki and
// tc-moonlight, see relay.js). check() says how far the sign-in chain gets, for Settings.
//
// Signing in is the way a console app does it: a code typed at microsoft.com/link on a phone.
// The chain after that, each step a token for the next:
//   1. Microsoft account token (kept: only its refresh token, in config.xbox.accounts)
//   2. Xbox Live user token     user.auth.xboxlive.com
//   3. Xbox Live service token  xsts.auth.xboxlive.com, for the game-streaming service
//   4. the streaming service's own token and the regions it offers this account
//      (the cloud's, and for a console the home service's: homeChain)
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as config from '../config.js';
import { relayToCar, sendFrame } from './relay.js';
import * as telemetry from './telemetry.js';
import * as who from '../who.js';
import * as notices from '../notices.js';
import { refusedGrant } from '../signins.js';

const CLIENT_ID = '1f907974-e22b-4810-a9de-d9647380c97e'; // the Xbox app's own: its sign-in is a code at microsoft.com/link
const SCOPE = 'xboxlive.signin openid profile offline_access';
const MS = 'https://login.microsoftonline.com/consumers/oauth2/v2.0';
// The paid service, then the free (ad-supported) one.
const OFFERINGS = [{ id: 'xgpuweb', host: 'https://xgpuweb.gssv-play-prod.xboxlive.com', name: 'Game Pass' }, { id: 'xgpuwebf2p', host: 'https://xgpuwebf2p.gssv-play-prod.xboxlive.com', name: 'Free to play' }];
// A person's own console: the service that introduces it to a player.
const HOME = { id: 'xhome', host: 'https://xhome.gssv-play-prod.xboxlive.com' };
const SERVICE_HOST = /^https:\/\/[a-z0-9.-]+\.xboxlive\.com$/i; // (where a session may be asked for: the service names the address)
const bad = (msg, status = 502) => Object.assign(new Error(msg), { status });

const state = () => config.get().xbox || {};
const accountOf = (key) => (state().accounts || {})[key] || null;
function setAccount(key, acc) {
  const all = { ...(state().accounts || {}) };
  if (acc) all[key] = acc; else delete all[key];
  config.update({ xbox: { ...state(), accounts: all } });
  live.delete(key);
  consoleCache.delete(key);
}
export const signedIn = () => !!accountOf(who.acct());
/** Does this person's account list a console that can be played? (As last heard from Xbox; an account not asked yet is asked now, for next time.) */
export function hasConsole() {
  const acc = accountOf(who.acct());
  if (acc && acc.consoles === undefined) consoles().catch(() => {});
  return !!(acc && acc.consoles);
}
export const account = () => (accountOf(who.acct()) || {}).name || '';
export function signOut() { pending.delete(who.acct()); setAccount(who.acct(), null); }

const form = (o) => new URLSearchParams(o).toString();
async function post(url, body, headers = {}) {
  const json = typeof body !== 'string';
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': json ? 'application/json' : 'application/x-www-form-urlencoded', ...headers }, body: json ? JSON.stringify(body) : body, signal: AbortSignal.timeout(15000) });
  const text = await r.text();
  let j = null; try { j = JSON.parse(text); } catch {}
  return { ok: r.ok, status: r.status, j, text };
}

// ---- Signing in ---------------------------------------------------------------------------
const pending = new Map(); // person -> {device, code, url, every, until, last, state, message}
/** Ask Microsoft for a code to type at microsoft.com/link. {code, url} */
export async function startSignIn() {
  const r = await post(`${MS}/devicecode`, form({ client_id: CLIENT_ID, scope: SCOPE }));
  if (!r.ok || !r.j || !r.j.device_code) throw bad('Microsoft didn’t give a code. Try again in a moment.');
  const j = r.j;
  pending.set(who.acct(), { device: j.device_code, code: j.user_code, url: j.verification_uri || 'https://www.microsoft.com/link', every: Math.max(5, j.interval || 5) * 1000, until: Date.now() + (j.expires_in || 900) * 1000, last: 0, state: 'waiting', message: '' });
  return { code: j.user_code, url: `${j.verification_uri || 'https://www.microsoft.com/link'}?otc=${encodeURIComponent(j.user_code)}` };
}
/** How the sign-in is going: {state: 'none'|'waiting'|'done'|'error', message}. */
export async function signInStatus() {
  const key = who.acct(), p = pending.get(key);
  if (!p) return { state: signedIn() ? 'done' : 'none' };
  if (p.state !== 'waiting') { if (p.state === 'done') pending.delete(key); return { state: p.state, message: p.message }; }
  if (Date.now() > p.until) { pending.delete(key); return { state: 'none' }; }
  if (Date.now() - p.last < p.every) return { state: 'waiting' };
  p.last = Date.now();
  try {
    const r = await post(`${MS}/token`, form({ client_id: CLIENT_ID, device_code: p.device, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }));
    if (r.ok && r.j && r.j.access_token) {
      setAccount(key, { refresh: r.j.refresh_token || '', name: '' });
      live.set(key, { ms: r.j.access_token, msUntil: Date.now() + ((r.j.expires_in || 3600) - 120) * 1000 });
      try { const c = await chain(key); const acc = accountOf(key); if (acc && c.gamertag) setAccountName(key, c.gamertag); } catch { /* signed in; check() says where the chain stops */ }
      p.state = 'done';
    } else if (!r.j || !/authorization_pending|slow_down/.test(String(r.j.error || ''))) { p.state = 'error'; p.message = 'Microsoft didn’t accept the sign-in. Start again.'; }
  } catch { /* a dropped connection: the next ask tries again */ }
  return { state: p.state, message: p.message };
}
/** The account's name (its gamertag), asked of Xbox Live now when it wasn't at the sign-in (Settings asks, showing a placeholder meanwhile). */
export async function whoIs() {
  const key = who.acct();
  if (accountOf(key) && !account()) try { const x = await xsts(await userToken(key), 'http://xboxlive.com'); const gt = String((((x.DisplayClaims || {}).xui || [])[0] || {}).gtg || '').slice(0, 40); if (gt) setAccountName(key, gt); } catch {}
  return account();
}
function setAccountName(key, name) {
  const all = { ...(state().accounts || {}) };
  if (!all[key]) return;
  all[key] = { ...all[key], name };
  config.update({ xbox: { ...state(), accounts: all } });
}

// ---- The chain of tokens (kept in memory; only the refresh token is saved) -------------------
const live = new Map(); // person -> {ms, msUntil, gs: {token, until, offering, regions}, gamertag}
async function msToken(key) {
  const l = live.get(key) || {};
  if (l.ms && Date.now() < l.msUntil) return l.ms;
  const acc = accountOf(key);
  if (!acc || !acc.refresh) throw bad('Sign in to Xbox again', 401);
  const r = await post(`${MS}/token`, form({ client_id: CLIENT_ID, grant_type: 'refresh_token', refresh_token: acc.refresh, scope: SCOPE }));
  if (!r.ok || !r.j || !r.j.access_token) {
    // Microsoft ended it ("invalid_grant": revoked, expired unused, the password changed; "interaction_required": it wants the
    // person to sign in again): signed out here too, and the person is told. Any other refusal or no answer keeps it.
    if (refusedGrant(r.status, r.j, ['interaction_required'])) { setAccount(key, null); notices.ended(key, 'xbox'); }
    throw bad('Sign in to Xbox again', 401);
  }
  if (r.j.refresh_token && r.j.refresh_token !== acc.refresh) { const all = { ...(state().accounts || {}) }; all[key] = { ...acc, refresh: r.j.refresh_token }; config.update({ xbox: { ...state(), accounts: all } }); }
  live.set(key, { ...l, ms: r.j.access_token, msUntil: Date.now() + ((r.j.expires_in || 3600) - 120) * 1000 });
  return r.j.access_token;
}
/** For lib/signins.js: Microsoft is asked to renew this person's sign-in now. Resolves when it holds or Microsoft ended it
 *  (cleared, the person told); throws when it couldn't be asked. */
export async function proveSignin() {
  const key = who.acct();
  if (!accountOf(key)) return;
  const l = live.get(key);
  if (l) live.set(key, { ...l, ms: null, msUntil: 0 }); // (what is kept in memory is let go: the renewal itself is the proof)
  try { await msToken(key); } catch (err) { if (accountOf(key)) throw err; }
}
// A session that waits in "ReadyToConnect" is claimed with a second Microsoft token, made for exactly that.
async function transferToken(key) {
  const acc = accountOf(key);
  if (!acc || !acc.refresh) throw bad('Sign in to Xbox again', 401);
  const r = await post('https://login.live.com/oauth20_token.srf', form({ client_id: CLIENT_ID, grant_type: 'refresh_token', refresh_token: acc.refresh, scope: 'service::http://Passport.NET/purpose::PURPOSE_XBOX_CLOUD_CONSOLE_TRANSFER_TOKEN' }));
  if (!r.ok || !r.j || !r.j.access_token) throw Object.assign(bad('Microsoft didn’t give the token to claim the session'), { step: 'transfer', detail: `${r.status} ${(r.j && (r.j.error_description || r.j.error)) || ''}`.slice(0, 200) });
  return r.j.access_token;
}
const XBL = { 'x-xbl-contract-version': '1' };
async function xsts(userToken, relyingParty) {
  const r = await post('https://xsts.auth.xboxlive.com/xsts/authorize', { RelyingParty: relyingParty, TokenType: 'JWT', Properties: { UserTokens: [userToken], SandboxId: 'RETAIL' } }, XBL);
  if (!r.ok || !r.j || !r.j.Token) throw Object.assign(bad('Xbox Live refused this account'), { step: 'xsts', detail: `${r.status} ${(r.j && (r.j.XErr || r.j.Message)) || r.text.slice(0, 120)}` });
  return r.j;
}
/** Every step for this person; throws with {step, detail} at the one that fails. */
async function userToken(key) {
  const ms = await msToken(key);
  const u = await post('https://user.auth.xboxlive.com/user/authenticate', { RelyingParty: 'http://auth.xboxlive.com', TokenType: 'JWT', Properties: { AuthMethod: 'RPS', SiteName: 'user.auth.xboxlive.com', RpsTicket: `d=${ms}` } }, XBL);
  if (!u.ok || !u.j || !u.j.Token) throw Object.assign(bad('Xbox Live didn’t accept the sign-in'), { step: 'user', detail: `${u.status} ${u.text.slice(0, 120)}` });
  return u.j.Token;
}
/** What the streaming service gave at its sign-in, as the rest of this file uses it. */
export function readLogin(j, offering) {
  if (!j || !j.gsToken) return null;
  const regions = ((j.offeringSettings || {}).regions || []).map(x => ({ name: x.name, base: x.baseUri, main: !!x.isDefault })).filter(r => SERVICE_HOST.test(String(r.base || '')));
  return { token: j.gsToken, until: Date.now() + Math.max(60, (Number(j.durationInSeconds) || 3600) - 120) * 1000, offering: offering.name || '', offeringId: offering.id, regions };
}
async function chain(key) {
  const l = live.get(key) || {};
  if (l.gs && Date.now() < l.gs.until) return { ...l.gs, gamertag: l.gamertag || '' };
  const user = await userToken(key);
  let gamertag = '';
  try { const x = await xsts(user, 'http://xboxlive.com'); gamertag = (((x.DisplayClaims || {}).xui || [])[0] || {}).gtg || ''; } catch { /* the name only */ }
  const g = await xsts(user, 'http://gssv.xboxlive.com/');
  let last = '';
  for (const o of OFFERINGS) {
    const r = await post(`${o.host}/v2/login/user`, { token: g.Token, offeringId: o.id }, { 'x-gssv-client': 'XboxComBrowser' });
    const gs = r.ok ? readLogin(r.j, o) : null;
    if (gs) {
      live.set(key, { ...(live.get(key) || {}), gs, gamertag });
      return { ...gs, gamertag };
    }
    last = `${o.id}: ${r.status} ${r.text.slice(0, 100)}`;
  }
  throw Object.assign(bad('Xbox Cloud Gaming isn’t available for this account'), { step: 'service', detail: last });
}
/** The same, for the service that reaches a person's own console. */
async function homeChain(key) {
  const l = live.get(key) || {};
  if (l.home && Date.now() < l.home.until) return l.home;
  const g = await xsts(await userToken(key), 'http://gssv.xboxlive.com/');
  const r = await post(`${HOME.host}/v2/login/user`, { token: g.Token, offeringId: HOME.id }, { 'x-gssv-client': 'XboxComBrowser' });
  const home = r.ok ? readLogin(r.j, HOME) : null;
  if (!home || !home.regions.length) throw Object.assign(bad('Xbox didn’t let this account reach its console'), { step: 'home', detail: `${r.status} ${r.text.slice(0, 100)}` });
  live.set(key, { ...(live.get(key) || {}), home });
  return home;
}

// ---- A person's own consoles (Remote Play) -------------------------------------------------
// The account's list says which consoles it has and which of them have remote features on;
// only those can be played. Kept ten minutes a person (Games asks again when it opens).
const consoleCache = new Map(); // person -> {at, list}
const CONSOLE_KINDS = { XboxSeriesX: 'Xbox Series X', XboxSeriesS: 'Xbox Series S', XboxOne: 'Xbox One', XboxOneS: 'Xbox One S', XboxOneX: 'Xbox One X' };
/** A console's state in the Games page's words, from what Xbox says of its power: on is ready, its standby is resting, anything else off. */
export const consoleState = (power) => /^on$/i.test(String(power || '')) ? 'ready' : /standby/i.test(String(power || '')) ? 'resting' : 'off';
/** The account's device list as [{id, name, type, power, remote}]. remote: remote features are on. */
export function readConsoles(j) {
  return ((j && j.result) || []).filter(d => d && /^[A-Za-z0-9]{8,40}$/.test(String(d.id || '')))
    .map(d => ({ id: String(d.id), name: String(d.name || 'Xbox').slice(0, 40), type: CONSOLE_KINDS[d.consoleType] || 'Xbox', power: String(d.powerState || ''), remote: !!d.consoleStreamingEnabled }));
}
// What Xbox's console service is asked with: who this is, as Xbox Live knows them.
const xuids = new Map();
async function xccsHeaders(key) {
  const x = await xsts(await userToken(key), 'http://xboxlive.com');
  const uhs = (((x.DisplayClaims || {}).xui || [])[0] || {}).uhs || '';
  const xid = String((((x.DisplayClaims || {}).xui || [])[0] || {}).xid || '');
  if (/^\d{1,20}$/.test(xid)) xuids.set(key, xid); // (the account's number: its play history is asked for by it)
  return { Authorization: `XBL3.0 x=${uhs};${x.Token}`, 'x-xbl-contract-version': '4', 'Accept-Language': 'en-US', skillplatform: 'RemoteManagement', 'Content-Type': 'application/json' };
}
/** Was the wake taken? Xbox answers 200 either way; its status says whether the console could be told. */
export const wakeTaken = (j) => !!j && String((j.status || j).errorCode || '') === 'OK';
/** Ask a resting console to turn on, and wait for it (up to a minute). {state: 'ready'|'resting'|'off', asked}: asked is false when Xbox couldn't reach the console at all. */
export async function wake(id) {
  const key = who.acct();
  const con = (await consoles()).find(x => x.id === id);
  if (!con) throw bad('That Xbox isn’t in this account’s list', 404);
  const r = await fetch('https://xccs.xboxlive.com/commands', { method: 'POST', headers: await xccsHeaders(key), body: JSON.stringify({ destination: 'Xbox', type: 'Power', command: 'WakeUp', sessionId: crypto.randomUUID(), sourceId: 'com.microsoft.smartglass', parameters: [{}], linkedXboxId: con.id }), signal: AbortSignal.timeout(15000) });
  const text = await r.text();
  let j = null; try { j = JSON.parse(text); } catch {}
  const now = async () => { const st = (await consoleNow(id)).state; return st === 'playing' ? 'ready' : st; };
  if (!r.ok || !wakeTaken(j)) return { state: await now().catch(() => 'off'), asked: false };
  for (let i = 0; i < 20; i++) { // (a console takes a quarter of a minute or so to come up)
    await sleep(3000);
    const st = await now().catch(() => '');
    if (st === 'ready') return { state: 'ready', asked: true };
  }
  return { state: 'resting', asked: true };
}
// What one console is doing now: its power from Xbox's console service, and the game in front from the
// account's presence (the console service's own "app in front" stays empty with a game running).
// Presence is the account's, by kind of console: a Series console is "Scarlett" there, an Xbox One "XboxOne".
const familyOf = (type) => /Series/i.test(String(type || '')) ? 'Scarlett' : 'XboxOne';
/** The games this account has in front on its consoles, as {Scarlett: name, XboxOne: name}. */
export function readPresence(j) {
  const out = {};
  for (const d of (j && j.devices) || []) {
    if (!d || !['Scarlett', 'XboxOne'].includes(d.type)) continue;
    const t = (d.titles || []).find(x => x && x.placement === 'Full' && x.state === 'Active' && x.name && x.name !== 'Home');
    if (t) out[d.type] = String(t.name).slice(0, 80);
  }
  return out;
}
/** One console's answer as {state: 'playing'|'ready'|'resting'|'off', app}: playing when the account has a game in front on a console of its kind. */
export function readConsoleNow(j, type, playing = {}) {
  const state = consoleState(j && j.powerState);
  const app = state === 'ready' ? playing[familyOf(type)] || '' : '';
  return { state: app ? 'playing' : state, app };
}
export async function consoleNow(id) {
  const key = who.acct();
  const con = (await consoles()).find(x => x.id === id);
  if (!con) throw bad('That Xbox isn’t in this account’s list', 404);
  const h = await xccsHeaders(key);
  const r = await fetch(`https://xccs.xboxlive.com/consoles/${encodeURIComponent(id)}`, { headers: h, signal: AbortSignal.timeout(15000) });
  const one = await r.json().catch(() => null);
  if (!r.ok || !one) throw Object.assign(bad('Xbox didn’t answer about this console'), { detail: String(r.status) });
  let playing = {};
  if (consoleState(one.powerState) === 'ready') { // (a console that is on: is a game in front?)
    try { const p = await fetch('https://userpresence.xboxlive.com/users/me?level=all', { headers: { ...h, 'x-xbl-contract-version': '3' }, signal: AbortSignal.timeout(10000) }); if (p.ok) playing = readPresence(await p.json()); } catch { /* the state without the game */ }
  }
  const now = readConsoleNow(one, con.type, playing);
  let game = null; // (the panel's picture: the game in front, else the last one played on a console of this kind)
  try { game = pickGame(await history(key, h), con.type, now.app); } catch { /* the state without the picture */ }
  return game ? { ...now, game } : now;
}
const HISTORY_DEVICE = { Scarlett: 'XboxSeries', XboxOne: 'XboxOne' };
const artUrl = (u) => /^https?:\/\/[^\s"'<>]+$/.test(String(u || '')) ? String(u).replace(/^http:/, 'https:') : '';
const sized = (u, w) => u ? `${u}?w=${w}` : ''; // (Xbox's pictures come as large as 4K; its image server scales them)
/** Xbox's list of what this account played as [{name, at, devices, art, logo}], newest first. art: the game's wide picture with no title on it (else the one with it, and then no logo beside it). */
export function readHistory(j) {
  return ((j && j.titles) || []).filter(t => t && t.name && (!t.type || t.type === 'Game')).map(t => {
    const img = (type) => artUrl(((t.images || []).find(i => i && i.type === type) || {}).url);
    const plain = img('SuperHeroArt');
    return { name: String(t.name).slice(0, 80), at: Date.parse((t.titleHistory || {}).lastTimePlayed) || 0, devices: (t.devices || []).map(String), art: sized(plain || img('TitledHeroArt'), 1280), logo: plain ? sized(img('Logo'), 480) : '' };
  }).sort((a, b) => b.at - a.at);
}
const shortName = (n) => n.split(' for Xbox ')[0].trim() || n; // ("A Game for Xbox Series X|S" is A Game)
/** The game a console's panel shows, as {name, art, logo} or null: the one in front, else the last played on a console of its kind (the list is the account's, and doesn't say which console). */
export function pickGame(list, type, playing = '') {
  const want = HISTORY_DEVICE[familyOf(type)];
  const has = list.filter(x => x.art);
  const g = playing ? has.find(x => x.name === playing)
    : has.find(x => x.devices.includes(want)) || has.find(x => x.devices.some(d => /^Xbox/.test(d)));
  return g && g.art ? { name: shortName(g.name), art: g.art, logo: g.logo } : null;
}
/** The picture each of this person's consoles' panels opens with, before the console is asked anything: {id: {name, art, logo}} from what was last played on a console of its kind. */
export async function consoleArt() {
  const key = who.acct(), list = await consoles();
  if (!list.length) return {};
  const played = await history(key, await xccsHeaders(key)), out = {};
  for (const c of list) { const g = pickGame(played, c.type); if (g) out[c.id] = g; }
  return out;
}
const historyCache = new Map();
async function history(key, h) {
  const c = historyCache.get(key);
  if (c && !who.fresh() && Date.now() - c.at < 300e3) return c.list;
  if (!xuids.get(key)) throw bad('Xbox didn’t say whose history this is');
  const r = await fetch(`https://titlehub.xboxlive.com/users/xuid(${xuids.get(key)})/titles/titlehistory/decoration/Image,TitleHistory?maxItems=25`, { headers: { ...h, 'x-xbl-contract-version': '2' }, signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw bad('Xbox didn’t list what was played');
  const list = readHistory(await r.json());
  historyCache.set(key, { at: Date.now(), list });
  return list;
}
async function deviceList(key) {
  const r = await fetch('https://xccs.xboxlive.com/lists/devices?queryCurrentDevice=false&includeStorageDevices=false', { headers: await xccsHeaders(key), signal: AbortSignal.timeout(15000) });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j) throw Object.assign(bad('Xbox didn’t list this account’s consoles'), { step: 'consoles', detail: String(r.status) });
  return readConsoles(j);
}
/** This person's consoles that can be played: [{id, name, type, power}]. all: the others too (with remote: false). */
export async function consoles({ fresh = false, all = false } = {}) {
  const key = who.acct();
  if (!accountOf(key)) return [];
  let c = consoleCache.get(key);
  if (fresh || who.fresh() || !c || Date.now() - c.at > 600e3) {
    c = { at: Date.now(), list: await deviceList(key) }; consoleCache.set(key, c);
    // How many can be played is kept with the account, so the session can say whether this person has Remote Play without asking Xbox.
    const n = c.list.filter(x => x.remote).length, acc = accountOf(key);
    if (acc && acc.consoles !== n) { const all = { ...(state().accounts || {}) }; all[key] = { ...acc, consoles: n }; config.update({ xbox: { ...state(), accounts: all } }); }
  }
  return all ? c.list : c.list.filter(x => x.remote);
}

/** How far this person's sign-in gets (no tokens in it): for Settings and for debugging. */
export async function check() {
  const key = who.acct();
  if (!accountOf(key)) return { signedIn: false };
  try {
    const c = await chain(key);
    if (c.gamertag && !accountOf(key).name) setAccountName(key, c.gamertag);
    const out = { signedIn: true, ok: true, account: c.gamertag || account(), service: c.offering, regions: c.regions.map(r => r.name), region: (c.regions.find(r => r.main) || c.regions[0] || {}).name || '' };
    try { out.titles = (await titles()).filter(t => t.mine).length; } catch (e) { out.titlesError = `${e.step || ''} ${e.detail || e.message}`.trim(); }
    try { out.consoles = (await consoles({ fresh: true, all: true })).map(x => ({ name: x.name, type: x.type, remote: x.remote, state: consoleState(x.power) })); } catch { out.consoles = []; }
    return out;
  } catch (e) {
    return { signedIn: !!accountOf(key), ok: false, account: account(), step: e.step || 'sign-in', error: e.message, detail: e.detail || '' };
  }
}

/** Every game the service streams: [{titleId, productId, mine, minutes}]. `mine`: this account may play it (it owns it, or it's free); `minutes`: how long one session may last (0: no limit). */
export async function titles() {
  const c = await chain(who.acct());
  const region = c.regions.find(r => r.main) || c.regions[0];
  if (!region) throw Object.assign(bad('Xbox offered no region'), { step: 'region' });
  const r = await fetch(`${region.base}/v2/titles`, { headers: { Authorization: `Bearer ${c.token}`, 'x-gssv-client': 'XboxComBrowser' }, signal: AbortSignal.timeout(15000) });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j) throw Object.assign(bad('Xbox didn’t list its games'), { step: 'titles', detail: String(r.status) });
  return (j.results || []).map(t => { const d = t.details || {}; return { titleId: t.titleId, productId: d.productId || '', mine: !!d.hasEntitlement || !!d.isFreeInStore, minutes: Math.round((Number(d.maxSessionLengthInSeconds) || 0) / 60) }; }).filter(t => t.titleId);
}

// ---- The games this person can play, with names and pictures -------------------------------
// The service's list says which (of a few thousand) the account may play; the store's
// catalogue gives each one's name and artwork. Kept 6 hours per product.
const catalogue = new Map(); // productId -> {at, name, art, titled, poster}
const pic = (o) => (o && o.URL ? `${String(o.URL).startsWith('//') ? 'https:' : ''}${o.URL}` : '');
async function describe(ids) {
  const want = ids.filter(id => !(catalogue.get(id) && Date.now() - catalogue.get(id).at < 6 * 3600e3));
  for (let i = 0; i < want.length; i += 100) {
    const r = await post('https://catalog.gamepass.com/v3/products?market=US&language=en-US&hydration=RemoteHighSapphire0', { Products: want.slice(i, i + 100) }, { 'ms-cv': '0', 'calling-app-name': 'Xbox Cloud Gaming Web', 'calling-app-version': '24.17.36' }).catch(() => null);
    const got = (r && r.j && r.j.Products) || {};
    for (const id of want.slice(i, i + 100)) { const p = got[id]; if (p) catalogue.set(id, { at: Date.now(), name: p.ProductTitle || '', art: pic(p.Image_Hero) || pic(p.Image_TitledHero) || pic(p.Image_Tile), titled: pic(p.Image_TitledHero), poster: pic(p.Image_Poster) || pic(p.Image_Tile) }); }
  }
}
/** [{id, name, art, titled, poster, minutes, played, logo}], by name. played: when the account last played it (0: not known). titled is the wide picture with the game's own name on it, where the store has one. */
export async function games() {
  const mine = (await titles()).filter(t => t.mine && t.productId).map(t => ({ ...t, productId: t.productId.toUpperCase() })); // (the catalogue knows them in capitals)
  await describe(mine.map(t => t.productId));
  // When the account last played each, from its play history (which doesn't say where: a play on the person's own
  // console counts too), and the game's logo from there. Without the history the list is as it was.
  let played = [];
  try { const key = who.acct(); played = await history(key, await xccsHeaders(key)); } catch { /* no dates this time */ }
  const onXbox = played.filter(h => h.devices.some(d => d.startsWith('Xbox'))); // (the cloud plays as an Xbox; a play of the PC copy isn't this game's)
  const last = (name) => onXbox.find(h => h.name === name || shortName(h.name) === shortName(name)) || {};
  return mine.map(t => { const d = catalogue.get(t.productId) || {}; const h = last(d.name || ''); return { id: t.productId, name: d.name || t.titleId, art: d.art || '', titled: d.titled || '', poster: d.poster || '', minutes: t.minutes, played: h.at || 0, logo: d.art && d.art !== d.titled ? h.logo || '' : '' }; })
    .sort((a, b) => a.name.localeCompare(b.name));
}

// ---- A game session (the part before the stream) ------------------------------------------
// What the service is told about the player it is sending to (it picks the picture's size by it).
// (It sends 720p to what says it is a phone and 1080p to a desktop, whatever else it is told: `small`, for Balanced and Data
// saver. There is no asking it for 30 pictures a second.)
export const osOf = (small) => (small ? 'android' : 'windows');
export const deviceInfo = (small) => JSON.stringify({ appInfo: { env: { clientAppId: 'www.xbox.com', clientAppType: 'browser', clientAppVersion: '26.1.97', clientSdkVersion: '10.3.7', httpEnvironment: 'prod', sdkInstallId: '' } },
  dev: { hw: { make: 'Microsoft', model: 'unknown', sdktype: 'web' }, os: { name: osOf(small), ver: '22631.2715', platform: 'desktop' }, displayInfo: { dimensions: { widthInPixels: small ? 1280 : 1920, heightInPixels: small ? 720 : 1080 }, pixelDensity: { dpiX: 1, dpiY: 1 } }, browser: { browserName: 'chrome', browserVersion: '130.0' } } });
async function gs(c, path, { method = 'GET', body } = {}) {
  const region = c.regions.find(r => r.main) || c.regions[0];
  const r = await fetch(`${region.base}${path}`, { method, headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json', 'x-gssv-client': 'XboxComBrowser', 'x-ms-device-info': deviceInfo(c.small) }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20000) });
  const text = await r.text();
  let j = null; try { j = JSON.parse(text); } catch {}
  return { ok: r.ok, status: r.status, j, text };
}
// ---- Playing: a session, then the helper (tc-xcloud.mjs) that streams it ----------------------
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const HELPER = fileURLToPath(new URL('./tc-xcloud.mjs', import.meta.url));
const PLAY = (titleId, serverId = '', small = false) => ({ titleId, systemUpdateGroup: '', clientSessionId: '', settings: { nanoVersion: 'V3;WebrtcTransport.dll', enableTextToSpeech: false, highContrast: 0, locale: 'en-US', useIceConnection: false, timezoneOffsetMinutes: 120, sdkType: 'web', osName: osOf(small) }, serverId, fallbackRegionNames: [] });
/** Ask for a session of one game (or, with a console's id, of that console) and wait until it can be connected to. {c, path}; onState(text) says how it's going. */
async function openSession(key, titleId, onState = () => {}, consoleId = '', small = false) {
  const c = { ...(consoleId ? await homeChain(key) : await chain(key)), small };
  const play = await gs(c, consoleId ? '/v5/sessions/home/play' : '/v5/sessions/cloud/play', { method: 'POST', body: PLAY(titleId, consoleId, small) });
  if (consoleId && (!play.ok || !play.j || !play.j.sessionPath)) throw Object.assign(bad(NO_CONSOLE), { detail: `${play.status} ${play.text.slice(0, 160)}` });
  if (!play.ok || !play.j || !play.j.sessionPath) throw bad(play.status === 401 || play.status === 403 ? 'This Xbox account can’t play that game' : 'Xbox didn’t start that game', 502);
  const path = `/${play.j.sessionPath}`;
  let claimed = false, last = '';
  for (let i = 0; i < (consoleId ? 45 : 180); i++) { // (a queue for a server can take minutes; a console answers in seconds or not at all)
    const s = await gs(c, `${path}/state`);
    const st = (s.j && s.j.state) || '';
    if (st !== last) { last = st; onState(st); }
    if (st === 'Provisioned') return { c, path };
    if (st === 'ReadyToConnect' && !claimed) { claimed = true; await gs(c, `${path}/connect`, { method: 'POST', body: { userToken: await transferToken(key) } }); }
    if (/Fail/i.test(st) && consoleId) { await gs(c, path, { method: 'DELETE' }).catch(() => {}); throw Object.assign(bad(NO_CONSOLE), { detail: JSON.stringify((s.j && s.j.errorDetails) || {}).slice(0, 200) }); }
    if (/Fail/i.test(st)) { await gs(c, path, { method: 'DELETE' }).catch(() => {}); throw bad(`Xbox couldn’t start that game${s.j && s.j.errorDetails && s.j.errorDetails.message ? `: ${s.j.errorDetails.message}` : ''}`); }
    await sleep(1000);
  }
  await gs(c, path, { method: 'DELETE' }).catch(() => {});
  throw bad(consoleId ? NO_CONSOLE : 'Xbox didn’t have a server free. Try again in a few minutes.');
}
const NO_CONSOLE = 'Your Xbox isn’t answering. Check it’s on or asleep, and that remote features are on.';
function startHelper(c, path, opts = {}) {
  const { width = 1280, height = 720 } = opts;
  const proc = spawn(process.execPath, [HELPER], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, ...(opts.debug ? { XC_DEBUG: '1' } : {}) } });
  const region = c.regions.find(r => r.main) || c.regions[0];
  sendFrame(proc, 2, Buffer.from(`start ${JSON.stringify({ base: region.base, token: c.token, path, width, height, kbps: opts.kbps, home: !!opts.home })}`));
  return proc;
}

// One stream per person. The car's WebSocket gets what a PlayStation or PC stream gives it
// (relay.js) and sends the same back: binary [1][16-byte pad], text {"cmd":"idr"|"home"|"stop"}.
const playing = new Map(); // person -> {proc, ws, end}
export async function stream(ws, id, opts = {}) {
  const key = who.acct();
  const old = playing.get(key);
  if (old) { try { old.ws.close(4001, 'taken over'); } catch {} await old.end(); }
  // A console of the person's own (opts.home), or a game from the cloud.
  let t = null, con = null;
  if (opts.home) {
    con = (await consoles()).find(x => x.id === id) || (await consoles({ fresh: true })).find(x => x.id === id);
    if (!con) throw bad('That Xbox isn’t in this account’s list', 404);
  } else {
    const all = await titles();
    t = all.find(x => String(x.productId).toUpperCase() === String(id).toUpperCase()) || all.find(x => String(x.titleId).toUpperCase() === String(id).toUpperCase());
    if (!t) throw bad('That game isn’t in this Xbox account’s list', 404);
  }
  const tel = telemetry.startSession(con ? { kind: 'xhome', car: opts.car, console: con.type, height: opts.height, kbps: opts.kbps } : { kind: 'xbox', car: opts.car, title: t.titleId, game: t.name || '', height: opts.height, kbps: opts.kbps });
  const small = opts.height > 0 && opts.height <= 720, height = small ? 720 : 1080;
  ws.send(JSON.stringify({ t: 'starting', codec: 'h264', height, fps: 60 }));
  let gone = false, chosen = null; // (`chosen`: the quality picked in the menu while a server is waited for)
  ws.on('close', () => { gone = true; });
  ws.on('message', (d, bin) => { if (bin) return; try { const m = JSON.parse(String(d)); if (m.cmd === 'rate') chosen = m; } catch {} });
  const { c, path } = await openSession(key, con ? '' : t.titleId, (st) => tel.log({ t: 'event', ev: 'session', state: st }), con ? con.id : '', small).catch((e) => { tel.end({ reason: 'no session', err: e.detail || e.message }); throw e; });
  // (`most`: the data limit chosen, which can change during the game, {cmd: 'rate'}. Auto goes below it as the connection needs.)
  const rateOf = (k) => Math.max(2000, Math.min(Number(k) || 12000, 30000)), TOP = 15000;
  let most = rateOf(chosen ? chosen.kbps : opts.kbps), fits = chosen ? !!chosen.auto : !!opts.auto, asked = TOP;
  const proc = startHelper(c, path, { width: small ? 1280 : 1920, height, kbps: most, home: !!con, debug: !!process.env.TC_XCLOUD_DEBUG });
  let ended = false;
  const end = async () => {
    if (ended) return; ended = true;
    sendFrame(proc, 2, Buffer.from('stop'));
    await Promise.race([new Promise(r => proc.once('close', r)), sleep(2500)]);
    try { proc.kill('SIGKILL'); } catch {}
    await gs(c, path, { method: 'DELETE' }).catch(() => {}); // or the session holds a server (and the account's one stream) until it times out
  };
  const me = { proc, ws, end };
  playing.set(key, me);
  if (gone) { await end(); playing.delete(key); tel.end({ reason: 'closed on the vehicle before it began' }); return; }
  // A friend's game counts in their data use, like their video does.
  const player = who.ctx();
  // Auto quality: the service is asked for as much picture as the vehicle's connection carries (it makes the picture; nothing is converted here).
  const relay = relayToCar(proc, ws, { tel, hevc: () => false, adapt: { kbps: TOP, height, fps: 60, on: () => fits, setKbps: (k) => { asked = k; sendFrame(proc, 2, Buffer.from(`kbps ${Math.min(k, most)}`)); } } });
  let errTail = '';
  proc.stderr.on('data', (d) => { errTail = (errTail + d).slice(-4000); if (process.env.TC_XCLOUD_DEBUG) process.stderr.write(d); });
  proc.on('close', (code) => {
    relay.done();
    if (playing.get(key) === me) playing.delete(key);
    tel.end({ reason: code ? 'helper exited' : 'ended', code, err: code && errTail ? errTail.trim().split(String.fromCharCode(10)).slice(-3) : undefined });
    end();
    try { ws.close(1000, 'ended'); } catch {}
  });
  ws.removeAllListeners('message');
  ws.removeAllListeners('close');
  ws.on('message', (data, isBinary) => {
    if (isBinary) { if (data.length >= 17 && data[0] === 1) sendFrame(proc, 1, data.subarray(1, 17)); return; }
    let m = {}; try { m = JSON.parse(String(data)); } catch { return; }
    if (m.cmd === 'ping') return relay.pong(m.n);
    if (m.cmd === 'stats' && m.s && typeof m.s === 'object') { tel.car(m.s); return; }
    if (m.cmd === 'rate') { // (the quality chosen in the game's menu)
      most = rateOf(m.kbps); fits = !!m.auto;
      if (!fits) { relay.best(); asked = TOP; }
      tel.log({ t: 'event', ev: 'rate', kbps: most, auto: fits });
      return sendFrame(proc, 2, Buffer.from(`kbps ${Math.min(asked, most)}`));
    }
    if (m.cmd === 'idr') relay.win.carIdr++;
    if (['idr', 'home', 'stop'].includes(m.cmd)) sendFrame(proc, 2, Buffer.from(m.cmd));
  });
  ws.on('close', (wsCode) => { tel.log({ t: 'event', ev: 'vehicle closed', code: wsCode }); end(); });
}

/** A friend who is switched off or declined: their sign-in here, and what is kept of it in memory, goes. */
export function forget(uid) {
  const m = who.keyOf(uid);
  config.dropKeys('xbox', m);
  for (const map of [pending, live, consoleCache, xuids]) for (const k of [...map.keys()]) if (m(k)) map.delete(k);
}
