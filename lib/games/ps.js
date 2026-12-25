// PlayStation Remote Play, through tc-chiaki (ps/, built on chiaki-ng).
//
// Linking, once:
//  1. Sony sign-in on the phone gives your PSN account ID (an 8-byte number;
//     we keep only that, never the sign-in tokens).
//  2. On the PS5: Settings → System → Remote Play → Link Device shows an
//     8-digit code; TesFlix registers with it and keeps the console's keys.
// Playing: tc-chiaki streams the console's own H.264/HEVC + Opus; we pass it
// to the car over a WebSocket and the car's controller input back.
import { spawn } from 'node:child_process';
import net from 'node:net';
import os from 'node:os';
import fs from 'node:fs';
import crypto from 'node:crypto';
import * as config from '../config.js';
import * as who from '../who.js';
import * as notices from '../notices.js';
import * as log from '../log.js';
import { refusedGrant } from '../signins.js';
import * as telemetry from './telemetry.js';
import { sendFrame as send, relayToCar } from './relay.js';

const HELPER = process.env.TC_CHIAKI || 'tc-chiaki';

// Sony's Remote Play client (the same one chiaki-ng and other open-source
// Remote Play apps use) and its sign-in pages.
const CLIENT_ID = 'ba495a24-818c-472b-b12d-ff231c1b5745';
const CLIENT_SECRET = 'mvaiZkRsAsI1IBkY';
const REDIRECT = 'https://remoteplay.dl.playstation.net/remoteplay/redirect';
const SCOPE = 'psn:clientapp referenceDataService:countryConfig.read pushNotification:webSocket.desktop.connect sessionManager:remotePlaySession.system.update';
const TOKEN_URL = 'https://auth.api.sonyentertainmentnetwork.com/2.0/oauth/token';
// Sony is told which device is signing in (an id of our own making, kept: a console reached through PSN is asked for by it).
const deviceId = () => { const s = acctMake(); if (!/^[0-9a-f]{48}$/.test(s.duid || '')) { s.duid = '0000000700410080' + crypto.randomBytes(16).toString('hex'); save(); } return s.duid; };
export const loginUrl = () => 'https://auth.api.sonyentertainmentnetwork.com/2.0/oauth/authorize?' + new URLSearchParams({
  service_entity: 'urn:service-entity:psn', response_type: 'code', client_id: CLIENT_ID, redirect_uri: REDIRECT,
  scope: SCOPE, request_locale: 'en_US', ui: 'pr', service_logo: 'ps', layout_type: 'popup', smcid: 'remoteplay',
  prompt: 'always', PlatformPrivacyWs1: 'minimal', duid: deviceId(),
}).toString();

const st = () => { const s = config.get(); if (!s.ps) s.ps = { accountId: '', consoles: [] }; return s.ps; };
// Whose PlayStation account. The owner's is kept at the top of these settings, as it always was (a console linked
// at home is linked with it); a friend's is kept under accounts, by who they are. Each holds {accountId, duid, psn}.
const me = () => who.isFriend() ? `f:${who.ctx().uid}` : 'owner';
const acct = (key = me()) => key === 'owner' ? st() : (st().accounts || {})[key] || null;
const acctMake = (key = me()) => { if (key === 'owner') return st(); const s = st(); if (!s.accounts) s.accounts = {}; if (!s.accounts[key]) s.accounts[key] = {}; return s.accounts[key]; };
// Friends playing their own consoles through PSN: one flag, here, while it is being proven. Set it to false and push
// to take it away from every friend at once (they are offered nothing and refused); the owner's is untouched.
export const PSN_FRIENDS = true;
export const friendsOn = () => PSN_FRIENDS;
export const allowed = () => !who.isFriend() || friendsOn();
export function mustBeAllowed() { if (!allowed()) throw fail('PlayStation isn’t switched on for friends on this server', 403); }
const save = () => config.save();
const fail = (msg, status = 400) => Object.assign(new Error(msg), { status });

// ---- tc-chiaki ----

function run(args, timeoutMs = 20000, env = null) { // (env: what the helper is told apart from its arguments, such as a token)
  return new Promise((resolve, reject) => {
    let out = '', err = '';
    let p;
    try { p = spawn(HELPER, args, { stdio: ['ignore', 'pipe', 'pipe'], env: env ? { ...process.env, ...env } : process.env }); } catch (e) { return reject(e); }
    const timer = setTimeout(() => p.kill('SIGKILL'), timeoutMs);
    p.stdout.on('data', (c) => { out += c; });
    p.stderr.on('data', (c) => { err += c; if (err.length > 20000) err = err.slice(-10000); });
    p.on('error', (e) => { clearTimeout(timer); reject(e.code === 'ENOENT' ? fail('PlayStation support isn’t in this build', 501) : e); });
    p.on('close', (code, signal) => {
      clearTimeout(timer);
      const lines = out.split('\n').map(l => l.trim()).filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
      if (process.env.TC_CHIAKI_DEBUG && err) console.error(err.trim());
      const errLines = err.split('\n').map(l => l.trim());
      lines.steps = errLines.filter(l => l.startsWith('[psn] ')).map(l => l.slice(6)); // (through PSN: how far it got)
      lines.tail = errLines.filter(l => l.startsWith('[E]') || l.startsWith('[W]')).slice(-6);
      lines.broke = signal ? (signal === 'SIGKILL' ? 'took too long' : `stopped by ${signal}`) : code ? `ended with ${code}` : ''; // (the helper itself failed: not the same as nothing found)
      resolve(lines);
    });
  });
}

const isHomeIp = (ip) => {
  if (!net.isIPv4(ip)) return false;
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
};

/** Ask these addresses whether a PlayStation is there. */
export async function discover(ips) {
  const list = [...new Set(ips.filter(isHomeIp))].slice(0, 1024);
  if (!list.length) return [];
  // In helpers of 32 addresses, all at once: one helper asking a whole network the server is itself on took 15 seconds
  // (measured: 254 addresses, against 3 seconds for 32), and was stopped at its limit.
  const parts = [];
  for (let i = 0; i < list.length; i += 32) parts.push(list.slice(i, i + 32));
  const runs = await Promise.all(parts.map(p => run(['discover', ...p], 15000)));
  const seen = new Set(), found = runs.flat().filter(h => h && h.ip && !seen.has(h.ip) && seen.add(h.ip));
  const bad = runs.filter(r => r.broke);
  found.broke = bad.length === runs.length ? bad[0].broke : ''; // (the search couldn't run at all)
  found.tail = bad.flatMap(r => r.tail || []).slice(-6);
  return found;
}

/** The home networks written in a text, as "a.b.c.0/24": an address in a link (http://192.168.1.5:32400), or in one of Plex's names (192-168-1-5.<id>.plex.direct). Exported for the test. */
export function homeNetsIn(text) {
  const nets = [];
  const add = (ip) => { if (isHomeIp(ip)) nets.push(ip.replace(/\.\d+$/, '.0/24')); };
  for (const m of String(text || '').matchAll(/https?:\/\/(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})(?=[:/"\s]|$)/g)) add(m[1]);
  for (const m of String(text || '').matchAll(/(\d{1,3}-\d{1,3}-\d{1,3}-\d{1,3})\.[0-9a-f]+\.plex\.direct/g)) add(m[1].replace(/-/g, '.'));
  return [...new Set(nets)];
}
/** Where the server stands, for the admin page and the container's log (never a person's page): how it looks to be
 *  connected, its own addresses, and the home networks a search covers with what each is known from. `asker`: the
 *  address of whoever is asking, when there is one. */
export function network(asker = '') {
  const own = [], inside = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) for (const i of list || []) {
    if (i.internal || i.family !== 'IPv4') continue;
    // Docker's own bridges on a host (docker0, br-…, veth…): seen only when the container shares the host's network.
    if (/^(docker|br-|veth)/.test(name)) inside.push(i.address); else own.push(i.address);
  }
  let inDocker = false;
  try { inDocker = fs.existsSync('/.dockerenv'); } catch { /* not known */ }
  // A guess, and said as one: a container on Docker's bridge has one address, in 172.16–31, and sees none of Docker's bridges.
  const mode = inside.length ? 'host' : inDocker && own.length === 1 && /^172\.(1[6-9]|2\d|3[01])\./.test(own[0]) ? 'bridge' : inDocker ? 'container' : 'plain';
  const INNER = 'the server’s own (Docker’s inner network)';
  const nets = []; // [{net, from}], the likeliest first: no more than four networks are asked at a time
  const add = (ip, from) => {
    ip = String(ip || '').replace(/^::ffff:/, '');
    if (!isHomeIp(ip)) return;
    const n = ip.replace(/\.\d+$/, '.0/24');
    if (mode === 'bridge' && own[0].startsWith(n.slice(0, -4))) from = INNER; // (whoever asks through Docker comes from its inner network too: not a home network)
    if (nets.length < 4 && !nets.some(x => x.net === n)) nets.push({ net: n, from });
  };
  const fixed = String(process.env.PS_SCAN || '').split(/[\s,]+/).filter(Boolean);
  for (const n of fixed) if (/^\d+\.\d+\.\d+\.\d+\/24$/.test(n)) add(n.replace(/\/24$/, ''), 'PS_SCAN');
  for (const pc of config.get().pcs || []) for (const ip of pc.ips || []) add(ip, 'a gaming PC');
  add(asker, 'the device asking');
  let kept = '';
  try { kept = JSON.stringify(config.get()); } catch { /* nothing to read */ }
  for (const n of homeNetsIn(`${process.env.PLEX_URL || ''} ${kept}`)) add(n.replace(/\.0\/24$/, '.1'), 'a source at home');
  // The server's own network is the home's when it shares the host's, and Docker's inner one on a bridge: asked either way (it is quick).
  for (const ip of own) add(ip, mode === 'bridge' ? INNER : 'the server’s own');
  return { mode, own, nets, single: fixed.filter(n => net.isIPv4(n)) };
}
const MODES = { host: 'on the host’s network (it looks so)', bridge: 'on Docker’s inner network, not the home’s (it looks so)', container: 'in a container, on a network of its own', plain: 'not in a container' };
/** The same in a line, for the log. */
export function networkLine(asker = '') {
  const n = network(asker);
  const home = n.nets.filter(x => !/inner network/.test(x.from));
  return `Network: the server is ${MODES[n.mode]}, at ${n.own.join(', ') || 'no address'}. Home networks a PlayStation search covers: ${home.length ? home.map(x => `${x.net} (${x.from})`).join(', ') : 'none known yet'}.`;
}

// Where to look: consoles we know, then the networks above. The container can't broadcast to the home network, so
// each address is asked directly.
function scanTargets(asker = '') {
  const out = new Set(st().consoles.map(c => c.ip));
  const n = network(asker);
  for (const ip of n.single) out.add(ip);
  for (const x of n.nets) { const base = x.net.replace(/0\/24$/, ''); for (let i = 1; i < 255; i++) out.add(base + i); }
  return [...out];
}

const WHY_SAID = { nothome: 'not a home address', far: 'the server can’t reach it', there: 'a device is there, not answering as a console', open: 'Remote Play open, no answer to the search' };
/** The consoles that answered. `asker`: the address of whoever is asking. On the list: `looked` (how many addresses were
 *  asked), `why` (for an address that was typed and gave none) and `ref` (the reference of what was recorded about it). */
export async function scan(extraIp, asker = '') {
  const targets = [...scanTargets(asker), ...(extraIp ? [extraIp] : [])];
  const found = await discover(targets);
  const looked = new Set(targets.filter(isHomeIp)).size;
  // An address that was typed and gave no console: why, as far as the server can tell from where it stands.
  let why = '', ref = '';
  extraIp = String(extraIp || '').trim();
  if (extraIp && !found.some(h => h.ip === extraIp)) why = !isHomeIp(extraIp) ? 'nothome' : await reach(extraIp);
  const where = networkLine(asker);
  if (!found.length && looked && found.broke) {
    // The search itself didn't run (the helper ended badly): said before anything else, since then no console can answer.
    why = 'helper';
    ref = log.fail({ svc: 'ps', op: 'console search', error: `the search helper ${found.broke}`, detail: `${(found.tail || []).join(' | ').slice(0, 300)} ${where}`.trim() });
    console.log(`PlayStation search ${ref}: the search helper ${found.broke}. ${where}`);
  } else if (why) {
    // A person typed an address and no console was there: a problem with a reference, for whoever runs the server.
    ref = log.fail({ svc: 'ps', op: 'console search', error: `no console at the address typed: ${WHY_SAID[why]}`, detail: `${isHomeIp(extraIp) ? extraIp : 'an address outside the home ranges'}; ${looked} address${looked === 1 ? '' : 'es'} asked. ${where}` });
    console.log(`PlayStation search ${ref}: no console at ${isHomeIp(extraIp) ? extraIp : 'the address typed'} (${WHY_SAID[why]}). ${where}`);
  } else if (!found.length) log.note({ svc: 'ps', op: 'console search', text: `no console answered: ${looked} address${looked === 1 ? '' : 'es'} asked. ${where}` });
  // `blind`: nothing of the home was asked by itself (no network of it is known), which the page says in its own words.
  const n = network(asker), blind = !st().consoles.length && !n.single.length && !n.nets.some(x => !/inner network/.test(x.from));
  return Object.assign(await shown(found), { looked, why, ref, blind });
}
/** What is at a home address that didn't answer as a console: 'open' (it takes Remote Play's connection), 'there' (a device that refuses it), 'far' (nothing the server can reach). */
export function reach(ip, ms = 2500) {
  return new Promise((resolve) => {
    const s = net.connect({ host: ip, port: 9295 });
    const done = (v) => { s.destroy(); resolve(v); };
    s.setTimeout(ms, () => done('far'));
    s.on('connect', () => done('open'));
    s.on('error', (e) => done(e && e.code === 'ECONNREFUSED' ? 'there' : 'far'));
  });
}
async function shown(found) {
  return found.map(h => ({ ip: h.ip, name: h.name, ps5: !!h.ps5, state: h.state, id: h.id, linked: st().consoles.some(c => c.id === h.id) }));
}

// ---- Sony sign-in → account ID ----

export const hasAccount = () => !!st().accountId;

/** The phone pastes the address Sony's sign-in ended on (…/redirect?code=…). */
export async function signIn(pasted) {
  mustBeAllowed();
  let code = String(pasted || '').trim();
  try { const u = new URL(code); code = u.searchParams.get('code') || ''; } catch { /* they pasted just the code */ }
  if (!/^[\w-]{4,200}$/.test(code)) throw fail('That isn’t the right link. Copy the address of the page Sony opened after you signed in.');
  const basic = 'Basic ' + Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64');
  const r = await fetch(TOKEN_URL, {
    method: 'POST', headers: { Authorization: basic, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, scope: SCOPE, redirect_uri: REDIRECT }),
    signal: AbortSignal.timeout(15000),
  });
  const tok = await r.json().catch(() => ({}));
  if (!r.ok || !tok.access_token) throw fail('Sony didn’t accept that sign-in. Sign in again and paste the new link (they only work once).');
  const who = await fetch(`${TOKEN_URL}/${encodeURIComponent(tok.access_token)}`, { headers: { Authorization: basic }, signal: AbortSignal.timeout(15000) });
  const info = await who.json().catch(() => ({}));
  if (!who.ok || !/^\d+$/.test(String(info.user_id || ''))) throw fail('Couldn’t read your PlayStation account.');
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(info.user_id));
  const a = acctMake();
  a.accountId = b.toString('base64');
  // The renewing token is kept: Sony is asked for the account's consoles with it, and a console is reached through PSN with it.
  if (tok.refresh_token) a.psn = { refresh: tok.refresh_token, name: onlineId(info) };
  if (tok.access_token) psnLive.set(me(), { token: tok.access_token, until: Date.now() + (Math.max(120, Number(tok.expires_in) || 3600) - 60) * 1000 }); else psnLive.delete(me());
  clientsKept.delete(me());
  save();
  return { ok: true };
}

// ---- Through PSN ----
// A person's own consoles as Sony lists them, wherever they are, played through PSN with no code. Each person
// signs in for their own: the owner, and friends while the owner leaves it on for them.
const psnLive = new Map(); // who → {token, until}: kept in memory; only the renewing token is saved
export const psnSignedIn = () => { const a = acct(); return allowed() && !!(a && a.psn && a.psn.refresh); };
/** Sony's name for the account (its online ID), shown in Settings. '' until it has been read. */
export const psnAccount = () => { const a = acct(); return psnSignedIn() ? String(a.psn.name || '') : ''; };
const onlineId = (info) => { const n = String((info && info.online_id) || ''); return n.length <= 40 ? n : ''; };
/** Forget this person's Sony sign-in. The owner's account number stays: his consoles at home are linked with it. */
export function psnSignOut() {
  const key = me();
  if (key === 'owner') delete st().psn; else if (st().accounts) delete st().accounts[key];
  psnLive.delete(key); clientsKept.delete(key);
  save();
}
export async function psnToken() {
  const key = me(), a = acct(key), was = psnLive.get(key);
  if (was && Date.now() < was.until) return was.token;
  if (!psnSignedIn()) throw fail('Sign in to PlayStation again', 401);
  const basic = 'Basic ' + Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64');
  const r = await fetch(TOKEN_URL, { method: 'POST', headers: { Authorization: basic, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: a.psn.refresh, scope: SCOPE, redirect_uri: REDIRECT }), signal: AbortSignal.timeout(15000) });
  const tok = await r.json().catch(() => ({}));
  if (!r.ok || !tok.access_token) { if (refusedGrant(r.status, tok)) { delete a.psn; save(); notices.ended(key, 'psn'); } throw fail('Sign in to PlayStation again', 401); } // (only Sony's "invalid_grant" ends it: any other refusal or no answer keeps it)
  if (tok.refresh_token && tok.refresh_token !== a.psn.refresh) { a.psn = { ...a.psn, refresh: tok.refresh_token }; save(); }
  if (!a.psn.name) { // (a sign-in kept from before the name was: read it once)
    const info = await fetch(`${TOKEN_URL}/${encodeURIComponent(tok.access_token)}`, { headers: { Authorization: basic }, signal: AbortSignal.timeout(15000) }).then(x => x.json()).catch(() => null);
    if (onlineId(info)) { a.psn.name = onlineId(info); save(); }
  }
  psnLive.set(key, { token: tok.access_token, until: Date.now() + (Math.max(120, Number(tok.expires_in) || 3600) - 60) * 1000 });
  return tok.access_token;
}
/** For lib/signins.js: Sony is asked to renew this person's sign-in now. Resolves when it holds or Sony ended it (cleared,
 *  the person told); throws when it couldn't be asked. */
export async function proveSignin() {
  if (!psnSignedIn()) return;
  psnLive.delete(me()); // (what is kept in memory is let go: the renewal itself is the proof)
  try { await psnToken(); } catch (err) { if (psnSignedIn()) throw err; }
}
/** Link one of the account's consoles through PSN, with no code (experiment). {ok, name, steps, error}; its keys are kept as a console linked at home has them. */
export async function psnLink(id) {
  const list = (await psnConsoles()).consoles;
  const con = list.find(c => c.id === id);
  if (!con) throw fail('That console isn’t in this PlayStation account’s list', 404);
  const lines = await run(['psnlink', con.id, '1', st().accountId], 180000, { TC_PSN_TOKEN: await psnToken() });
  const r = lines[0] || { ok: false, error: 'no answer' };
  if (r.ok) { st().psnLinked = { ...(st().psnLinked || {}), [con.id]: { name: r.name || con.name, registKey: r.regist_key, rpKey: r.rp_key, at: Date.now() } }; save(); }
  return { ok: !!r.ok, name: r.name || con.name, error: r.error || '', steps: lines.steps, tail: r.ok ? undefined : lines.tail };
}
/** Sony's list of an account's consoles as [{id, name, remotePlay, wake}]. wake: it says it can be turned on from the network. */
export function readPsnConsoles(j) {
  return ((j && j.clients) || []).filter(c => c && /^[0-9a-fA-F]{16,128}$/.test(String(c.duid || '')))
    .map(c => ({ id: String(c.duid).toLowerCase(), name: String((c.device || {}).name || 'PS5').slice(0, 40), remotePlay: ((c.device || {}).enabledFeatures || []).includes('remotePlay'), wake: ((c.device || {}).wakeupEnabledPowerModes || []).length > 0 }));
}
// Sony's list for a person, with each console's games: asked at most every five minutes (fresh: now).
const clientsKept = new Map(); // who → {at, j}
async function clientsOf(fresh = false) {
  const key = me(), was = clientsKept.get(key);
  if (!fresh && !who.fresh() && was && Date.now() - was.at < 300e3) return was.j;
  const r = await fetch('https://web.np.playstation.com/api/cloudAssistedNavigation/v2/users/me/clients?platform=PS5&includeFields=device,systemData&limit=10&offset=0', { headers: { Authorization: `Bearer ${await psnToken()}`, 'Accept-Language': 'en-US' }, signal: AbortSignal.timeout(20000) });
  const text = await r.text();
  let j = null; try { j = JSON.parse(text); } catch {}
  if (!r.ok || !j) throw Object.assign(fail('Sony didn’t list this account’s consoles', 502), { detail: `${r.status} ${text.slice(0, 160)}` });
  clientsKept.set(key, { at: Date.now(), j });
  return j;
}
/** {signedIn, consoles}: the PS5 consoles this person's PSN account has. home: one of them is linked at home already (the owner's), and is played that way. */
export async function psnConsoles({ fresh = false } = {}) {
  if (!psnSignedIn()) return { signedIn: false, consoles: [] };
  const atHome = who.isFriend() ? [] : st().consoles.map(c => c.name);
  return { signedIn: true, consoles: readPsnConsoles(await clientsOf(fresh)).map(c => ({ ...c, home: atHome.includes(c.name) })) };
}
/** One of this person's consoles, reached through PSN: {state: 'ready'|'off', name, note, game}. Sony doesn't say whether a console is on or resting: one it lists with Remote Play on is Ready, and is woken by being asked. */
export async function psnStatus(id) {
  const con = (await psnConsoles()).consoles.find(c => c.id === id);
  if (!con) return { state: 'off', app: '', name: '', note: 'Not in this PlayStation account’s list' };
  if (!con.remotePlay) return { state: 'off', app: '', name: con.name, note: 'Turn on Remote Play on the console' };
  const game = await Promise.race([lastPlayed(con.name, id).catch(() => null), new Promise(r => setTimeout(r, 3000, null))]);
  return { state: 'ready', app: '', name: con.name, ...(game ? { game } : {}) };
}

// ---- Consoles ----

export function consoles() {
  return st().consoles.map(c => ({ id: c.id, name: c.name, ps5: c.ps5, ip: c.ip }));
}

export async function register(ip, pin) {
  if (!hasAccount()) throw fail('Sign in to PlayStation first');
  if (!isHomeIp(String(ip))) throw fail('That address isn’t on your home network');
  const digits = String(pin || '').replace(/\D/g, '');
  if (digits.length !== 8) throw fail('The code has 8 digits.');
  const [host] = await discover([ip]);
  if (!host) throw fail('No PlayStation answered at that address', 404);
  const [r] = await run(['register', ip, st().accountId, digits, host.ps5 ? '1' : '0'], 40000);
  if (!r || !r.ok) throw fail(r && r.error === 'timeout' ? 'The PS5 didn’t answer. Is the Link Device screen still open?' : 'That code didn’t work. Check it on the PS5 (it changes every few minutes).');
  const c = { id: host.id, name: r.name || host.name, ps5: !!host.ps5, ip, registKey: r.regist_key, rpKey: r.rp_key, added: Date.now() };
  st().consoles = [...st().consoles.filter(x => x.id !== c.id), c];
  save();
  return { id: c.id, name: c.name, ps5: c.ps5 };
}

export function remove(id) {
  st().consoles = st().consoles.filter(c => c.id !== id);
  save();
}

const consoleOf = (id) => {
  const c = st().consoles.find(x => x.id === id);
  if (!c) throw fail('Not found', 404);
  return c;
};

/** ready | standby | off, following the console if its address changed. */
export async function status(id) {
  const c = consoleOf(id);
  // Asked beside the console and given three seconds: Sony's first answer can be slow, and a late one is kept for the next time.
  const last = Promise.race([lastPlayed(c.name).catch(() => null), new Promise(r => setTimeout(r, 3000, null))]);
  let [h] = await discover([c.ip]);
  if (!h) {
    const all = await discover(scanTargets());
    h = all.find(x => x.id === c.id);
    if (h && h.ip !== c.ip) { c.ip = h.ip; save(); }
  }
  if (h && h.name && h.name !== c.name) { c.name = String(h.name).slice(0, 40); save(); } // renamed on the console
  const game = await last;
  return { state: h ? h.state : 'off', app: h ? h.app || '' : '', name: c.name, ...(game ? { game } : {}) };
}

// ---- last played ----
// A PS5 doesn't say what it is running. Sony's list of the account's consoles has each one's games and when each
// was last opened, and the Store's page for a game has its pictures: that is the panel's picture, where the
// person has signed in so that Sony's token is kept.

/** One console of Sony's list → its games as [{name, concept, at}], the last opened first. */
export function readPsnGames(client) {
  return ((((client || {}).systemData || {}).installedTitles || {}).titles || [])
    .filter(t => t && t.comment && /^\d{1,12}$/.test(String(t.conceptId || '')))
    .map(t => ({ name: String(t.comment).slice(0, 80), concept: String(t.conceptId), at: Date.parse(t.lastAccessDateTime) || 0 }))
    .sort((a, b) => b.at - a.at);
}
/** The Store's page for a game → {art, logo}: its wide picture with no title on it and its logo, else its banner alone. */
export function readStoreArt(html) {
  const by = {};
  for (const m of String(html || '').matchAll(/"role":"([A-Z_0-9]+)","type":"IMAGE","url":"(https:\/\/image\.api\.playstation\.com\/[^"\\\s<>]+)"/g)) if (!by[m[1]]) by[m[1]] = m[2];
  if (by.BACKGROUND) return { art: by.BACKGROUND, logo: by.LOGO || '' };
  return { art: by.SIXTEEN_BY_NINE_BANNER || by.GAMEHUB_COVER_ART || '', logo: '' };
}
// The Store answers slowly or not at all at times, so a game's pictures, once found, are kept with the settings
// (the last forty games) and asked for again after a month; a miss is tried again after five minutes.
const artMisses = new Map(), artAsking = new Map();
function artOf(concept) {
  const kept = (st().art || {})[concept];
  if (kept && kept.art && Date.now() - kept.at < 30 * 86400e3) return Promise.resolve(kept);
  if (Date.now() - (artMisses.get(concept) || 0) < 300e3) return Promise.resolve(kept || { art: '', logo: '' });
  if (!artAsking.has(concept)) artAsking.set(concept, askArt(concept, kept).finally(() => artAsking.delete(concept)));
  return artAsking.get(concept);
}
async function askArt(concept, kept) {
  let found = { art: '', logo: '' };
  try {
    const r = await fetch(`https://store.playstation.com/en-us/concept/${concept}`, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36', 'Accept-Language': 'en-US' }, signal: AbortSignal.timeout(20000) });
    if (r.ok) found = readStoreArt(await r.text());
  } catch { /* no picture this time */ }
  if (!found.art) { artMisses.set(concept, Date.now()); return kept || found; }
  const all = { ...(st().art || {}), [concept]: { at: Date.now(), ...found } };
  st().art = Object.fromEntries(Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, 40));
  save();
  return st().art[concept];
}
/** The game last opened on this person's console (by its id in Sony's list, else its name), as {name, art, logo}, or null (not signed in for it, no game, no picture). */
export async function lastPlayed(name, id = '') {
  if (!psnSignedIn()) return null;
  const list = ((await clientsOf()) || {}).clients || [];
  const client = (id && list.find(x => String((x || {}).duid || '').toLowerCase() === id)) || list.find(x => ((x || {}).device || {}).name === name) || (list.length === 1 ? list[0] : null);
  const [g] = readPsnGames(client);
  if (!g) return null;
  const a = await artOf(g.concept);
  return a.art ? { name: g.name, art: a.art, logo: a.logo } : null;
}

/** The picture each PlayStation panel opens with, before the console is asked anything: {"<id>" | "psn:<id>": {name, art, logo}} for the owner's consoles at home and this person's own through PSN. */
export async function panelArt() {
  if (!psnSignedIn()) return {};
  const out = {};
  const put = async (key, name, id) => { const g = await lastPlayed(name, id).catch(() => null); if (g) out[key] = g; };
  const mine = (await psnConsoles().catch(() => ({ consoles: [] }))).consoles;
  await Promise.all([...(who.isFriend() ? [] : st().consoles.map(c => put(c.id, c.name, ''))), ...mine.filter(c => c.remotePlay && !c.home).map(c => put('psn:' + c.id, c.name, c.id))]);
  return out;
}

export async function wake(id) {
  const c = consoleOf(id);
  await run(['wake', c.ip, c.registKey, c.ps5 ? '1' : '0'], 10000);
  for (let i = 0; i < 20; i++) { // up to ~30 s to come out of rest mode
    await new Promise(r => setTimeout(r, 1500));
    const [h] = await discover([c.ip]);
    if (h && h.state === 'ready') return { state: 'ready' };
  }
  return { state: 'standby' };
}

// ---- Streaming ----
// One stream per console. The car's WebSocket gets binary messages
// [type][payload] (1 video: [flags][access unit], 2 audio: Opus packet) and
// text messages (JSON events). It sends binary [1][16-byte pad state] and
// text {"cmd":"idr"|"home"|"rest"|"stop"}.

const live = new Map(); // console id -> {proc, ws}

export async function stream(ws, id, opts = {}) {
  // EXPERIMENT: "psn:<id from Sony's list>" plays a console through PSN, wherever it is. The helper is given
  // its id where a console at home gives its key, and the account's token apart from the arguments.
  let c;
  if (String(id).startsWith('psn:')) {
    mustBeAllowed();
    const con = (await psnConsoles()).consoles.find(x => x.id === String(id).slice(4));
    if (!con) throw fail('That console isn’t in this PlayStation account’s list', 404);
    c = { id, name: con.name, ps5: true, ip: 'psn', registKey: con.id, rpKey: '-', accountId: acct().accountId, env: { TC_PSN_TOKEN: await psnToken() } };
  } else if (who.isFriend()) throw fail('That PlayStation is the owner’s', 403); // (a console linked at home)
  else c = consoleOf(id);
  const old = live.get(id);
  if (old) { // another screen: end its session and give the console a moment
    try { old.ws.close(4001, 'taken over'); } catch {}
    send(old.proc, 2, Buffer.from('stop'));
    await new Promise(r => { old.proc.once('close', r); setTimeout(r, 4000); });
    try { old.proc.kill('SIGKILL'); } catch {}
    await new Promise(r => setTimeout(r, 1500));
  }
  if (ws.readyState !== 1) return; // (gone while that was waited for: a stream started now would hold the console with nobody watching)
  const tel = telemetry.startSession({ kind: 'ps', car: opts.car, console: (c.ps5 ? 'PS5' : 'PS4') + (c.ip === 'psn' ? ' through PSN' : ''), height: opts.height, fps: opts.fps, kbps: opts.kbps, hevc: !!opts.hevc });
  startStream(ws, c, id, opts, 0, tel);
}

// The PS5 keeps the last session for a few seconds after it ends: if it still
// says it's in use, wait and try again (twice).
function startStream(ws, c, id, opts, attempt, tel) {
  const height = opts.height >= 1080 ? 1080 : 720;
  const fps = opts.fps >= 60 ? 60 : 30;
  const kbps = Math.max(2000, Math.min(Number(opts.kbps) || (height >= 1080 ? 15000 : 10000), 30000));
  const codec = opts.hevc && c.ps5 ? 'h265' : 'h264';
  const proc = spawn(HELPER, ['stream', c.ip, c.ps5 ? '1' : '0', c.registKey, c.rpKey, c.accountId || st().accountId || 'AAAAAAAAAAA=', String(height), String(fps), String(kbps), codec], { stdio: ['pipe', 'pipe', 'pipe'], env: c.env ? { ...process.env, ...c.env } : process.env });
  const me = { proc, ws };
  live.set(id, me);
  ws.send(JSON.stringify({ t: 'starting', codec, height, fps }));
  tel.log({ t: 'event', ev: 'stream', attempt, height, fps, kbps, codec });
  let inUse = false, carClosed = false;
  const relay = relayToCar(proc, ws, {
    tel, hevc: () => codec === 'h265', adapt: opts.auto ? { height, fps, kbps } : null,
    // In use: retried below, once the helper has exited.
    onEvent: (text) => /"t":"quit"/.test(text) && /in use/i.test(text) && attempt < 2 && (inUse = true),
  });
  const win = relay.win;
  let errTail = '';
  proc.stderr.on('data', (c2) => { errTail = (errTail + c2).slice(-4000); if (process.env.TC_CHIAKI_DEBUG) process.stderr.write(c2); });
  proc.on('error', (e) => { try { ws.send(JSON.stringify({ t: 'quit', error: true, reason: e.code === 'ENOENT' ? 'PlayStation support isn’t in this build' : e.message })); ws.close(); } catch {} });
  proc.on('close', (code) => {
    relay.done();
    if (live.get(id) === me) live.delete(id);
    if (inUse && attempt < 2 && ws.readyState === 1) {
      ws.send(JSON.stringify({ t: 'waiting' }));
      setTimeout(() => { if (ws.readyState === 1) startStream(ws, c, id, opts, attempt + 1, tel); }, 4000);
      return;
    }
    const lastErr = code && errTail ? errTail.trim().split('\n').slice(-3) : undefined;
    tel.end({ reason: carClosed ? 'closed on the vehicle' : code ? 'helper exited' : 'ended', code, err: lastErr });
    if (code && errTail) console.error(`PlayStation stream ended (${code}): ${errTail.trim().split('\n').slice(-3).join(' | ')}`);
    try { ws.close(1000, 'ended'); } catch {}
  });

  ws.removeAllListeners('message');
  ws.removeAllListeners('close');
  ws.on('message', (data, isBinary) => {
    if (isBinary) {
      if (data.length >= 17 && data[0] === 1) send(proc, 1, data.subarray(1, 17));
      return;
    }
    let m = {};
    try { m = JSON.parse(String(data)); } catch { return; }
    if (m.cmd === 'ping') return relay.pong(m.n);
    if (m.cmd === 'stats' && m.s && typeof m.s === 'object') { tel.car(m.s); return; }
    if (m.cmd === 'idr') win.carIdr++;
    if (['idr', 'home', 'rest', 'stop'].includes(m.cmd)) send(proc, 2, Buffer.from(m.cmd));
  });
  ws.on('close', (wsCode) => {
    carClosed = true;
    tel.log({ t: 'event', ev: 'vehicle closed', code: wsCode });
    inUse = false;
    send(proc, 2, Buffer.from('stop'));
    setTimeout(() => { try { proc.kill(); } catch {} }, 3000);
  });
}

/** A friend who is switched off or declined: their sign-in here, and what is kept of it in memory, goes. */
export function forget(uid) {
  const m = who.keyOf(uid);
  config.dropKeys('ps', m);
  for (const map of [psnLive, clientsKept]) for (const k of [...map.keys()]) if (m(k)) map.delete(k);
}
