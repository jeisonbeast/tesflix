// Gaming PCs set up with TesFlix for PC.
//
//  1. TesFlix for PC registers: it sends its name and home-network addresses
//     and gets an id, a secret, a code for the car and a PIN.
//  2. The server pairs with Sunshine on that PC right away (Moonlight
//     pairing); the PC app approves the request with the PIN, so nobody types it.
//  3. A signed-in car types the code: the PC appears under Games.
//  4. Tapping a game: the server starts it through Sunshine and tc-moonlight
//     (pc-stream/) streams it; the car plays it like a PlayStation.
// Registration is open (the PC isn't signed in), so a PC does nothing until
// a car links it, and the server only ever connects to home-network addresses
// on Sunshine's port.
import crypto from 'node:crypto';
import net from 'node:net';
import { spawn } from 'node:child_process';
import * as config from '../config.js';
import * as moonlight from './moonlight.js';
import * as telemetry from './telemetry.js';
import { sendFrame, relayToCar } from './relay.js';
import { psPadToMoonlight } from './pcpad.js';

// Smallest payload per input frame type from the car: 3 key, 4 text, 5 mouse position, 6 move, 7 button, 8 scroll.
const INPUT_MIN = { 3: 4, 4: 1, 5: 8, 6: 4, 7: 2, 8: 4 };

const CODE_MS = 60 * 60e3; // a code works for an hour
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I
const SOURCES = new Set(['steam', 'epic', 'desktop', 'bigpicture', 'pc']);
const STEAM_ART = /^https:\/\/([a-z0-9-]+\.)*steamstatic\.com\/[\w./?=&%-]+$/i;

const all = () => { const st = config.get(); if (!Array.isArray(st.pcs)) st.pcs = []; return st.pcs; };
const save = () => config.save();
const hash = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const pairing = new Map(); // pc id -> {pin, error}

function newCode() {
  const b = crypto.randomBytes(8);
  const c = [...b].map(x => ALPHABET[x % ALPHABET.length]).join('');
  return `${c.slice(0, 4)}-${c.slice(4)}`;
}
const normCode = (s) => { const c = String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8); return c.length === 8 ? `${c.slice(0, 4)}-${c.slice(4)}` : ''; };

// Home-network IPv4 only: 10/8, 172.16/12, 192.168/16.
function isHomeIp(ip) {
  if (net.isIPv4(ip) !== true) return false;
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}
const cleanIps = (list) => (Array.isArray(list) ? list : []).map(String).filter(isHomeIp).slice(0, 6);
const cleanName = (s) => String(s || 'Gaming PC').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 60) || 'Gaming PC';

// Forget registrations nobody linked within the hour (and keep the list short).
function tidy() {
  const now = Date.now();
  const st = config.get();
  const before = all().length;
  st.pcs = all().filter(p => p.linked || now - p.added < CODE_MS * 2);
  const pending = st.pcs.filter(p => !p.linked);
  if (pending.length > 10) st.pcs = st.pcs.filter(p => p.linked || pending.slice(-10).includes(p));
  if (st.pcs.length !== before) save();
}

// Limit registrations per address (they're unauthenticated).
const tries = new Map();
function rateLimit(ip) {
  const now = Date.now();
  const t = (tries.get(ip) || []).filter(x => now - x < 3600e3);
  if (t.length >= 12) throw Object.assign(new Error('Too many tries. Wait a while.'), { status: 429 });
  t.push(now);
  tries.set(ip, t);
}

// A new PC can register only while the owner has "Add a PC" open (the car keeps this
// window open; it closes 10 minutes after the page does). Otherwise anyone on the
// internet could add pending PCs and make this server probe home addresses.
let openUntil = 0;
const WINDOW_MS = 10 * 60e3; // (the page asks again every 4 minutes while it is open)
export function openWindow() { openUntil = Date.now() + WINDOW_MS; return { until: openUntil }; }

export function register(body, fromIp) {
  rateLimit(fromIp);
  if (Date.now() > openUntil) throw Object.assign(new Error('In TesFlix, open Settings → Sources → Games → Add → Gaming PC, then try again.'), { status: 403, code: 'PC_CLOSED' });
  tidy();
  const ips = cleanIps(body && body.ips);
  if (!ips.length) throw Object.assign(new Error('This PC has no home-network address'), { status: 400 });
  const secret = crypto.randomBytes(24).toString('hex');
  const pc = {
    id: crypto.randomBytes(6).toString('hex'), name: cleanName(body.name), secretHash: hash(secret),
    ips, host: '', serverCert: '', paired: false, linked: false,
    code: newCode(), codeExpires: Date.now() + CODE_MS, games: [], added: Date.now(), version: String((body && body.version) || '').slice(0, 20),
  };
  all().push(pc);
  save();
  const pin = String(crypto.randomInt(0, 10000)).padStart(4, '0');
  const p = { pin, error: '' };
  pairing.set(pc.id, p);
  p.done = startPairing(pc, pin); // (never rejects)
  return { id: pc.id, secret, code: pc.code, pin, expires: pc.codeExpires };
}

// Find the address that answers, then pair. The PC app approves it with the PIN.
async function startPairing(pc, pin) {
  const failed = (error) => { const p = pairing.get(pc.id); if (p) p.error = error; }; // (none: removed meanwhile)
  for (const ip of pc.ips) {
    try { await moonlight.probe(ip); } catch { continue; }
    try {
      pc.serverCert = await moonlight.pair(ip, pin);
      pc.host = ip;
      pc.paired = true;
      save();
      console.log(`Games: paired with ${pc.name} (${ip})`);
    } catch (err) {
      console.error(`Games: pairing with ${pc.name} at ${ip} failed: ${err.message}`);
      failed(err.message);
    }
    return;
  }
  console.error(`Games: couldn’t reach ${pc.name} at ${pc.ips.join(', ')}`);
  failed('This server couldn’t reach the PC.');
}

/** The PC calling us: X-TesFlix-PC + X-TesFlix-Secret headers (X-TesCast-* from PCs set up before the rename). */
export function pcOf(req) {
  const id = String(req.get('x-tesflix-pc') || req.get('x-tescast-pc') || '');
  const secret = String(req.get('x-tesflix-secret') || req.get('x-tescast-secret') || '');
  const pc = all().find(p => p.id === id);
  if (!pc || !secret || !crypto.timingSafeEqual(Buffer.from(hash(secret)), Buffer.from(pc.secretHash))) {
    throw Object.assign(new Error('This PC was removed from TesFlix'), { status: 410 });
  }
  pc.seen = Date.now();
  return pc;
}

// Why it isn't paired. (Nothing known of it: the server was restarted halfway.)
const pairError = (pc) => pc.paired ? '' : pairing.has(pc.id) ? pairing.get(pc.id).error : 'Pairing was interrupted. Try again on the PC.';

export function stateOf(pc) {
  const live = !pc.linked && pc.code && pc.codeExpires > Date.now();
  return { paired: pc.paired, linked: pc.linked, code: live ? pc.code : '', expires: live ? pc.codeExpires : 0, error: pairError(pc) };
}

export function renewCode(pc) {
  if (!pc.linked) { pc.code = newCode(); pc.codeExpires = Date.now() + CODE_MS; save(); }
  return stateOf(pc);
}

export function setGames(pc, body) {
  const list = Array.isArray(body && body.games) ? body.games.slice(0, 3000) : [];
  pc.games = list.map(g => ({
    key: String(g.key || '').slice(0, 100), name: String(g.name || '').replace(/[\u0000-\u001f]/g, '').slice(0, 120),
    source: SOURCES.has(g.source) ? g.source : 'pc', steam: Number.isInteger(g.steam) && g.steam > 0 ? g.steam : undefined,
    // Covers come from Steam's image servers only (the car loads them directly).
    art: typeof g.art === 'string' && g.art.length < 400 && STEAM_ART.test(g.art) ? g.art : (g.art === undefined ? undefined : ''),
  })).filter(g => g.key && g.name);
  const ips = cleanIps(body && body.ips);
  if (ips.length) pc.ips = ips;
  pc.gamesAt = Date.now();
  save();
}

export function remove(id) {
  const st = config.get();
  st.pcs = all().filter(p => p.id !== id);
  pairing.delete(id);
  save();
}

// ---- The car's side ----

const PAIR_WAIT = 20e3;

export async function link(code) {
  tidy();
  const c = normCode(code);
  const find = () => c && all().find(p => !p.linked && p.code === c);
  let pc = find();
  // Its code can be typed before the last of the pairing is done: wait for that, instead of asking for another try.
  const p = pc && !pc.paired && pairing.get(pc.id);
  if (p && p.done) {
    let t;
    await Promise.race([p.done, new Promise(r => { t = setTimeout(r, PAIR_WAIT); })]);
    clearTimeout(t);
    pc = find();
  }
  if (!pc || pc.codeExpires < Date.now()) throw Object.assign(new Error('That code didn’t match. Check it on the PC.'), { status: 404 });
  if (!pc.paired) {
    const err = pairError(pc);
    throw Object.assign(new Error(err ? `The PC isn’t ready: ${err}` : 'The PC is still setting up. Try again in a moment.'), { status: 409 });
  }
  pc.linked = true;
  pc.code = '';
  save();
  return publicInfo(pc);
}

// The PC app looks up each game's real cover (newer games' plain address is a
// blank placeholder). Older PC apps didn't send one: fall back to the plain address.
const art = (g) => g.art !== undefined ? g.art : g.steam ? `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${g.steam}/header.jpg` : '';

export function publicInfo(pc) {
  const order = { desktop: 0, bigpicture: 1 };
  const games = [...(pc.games || [])].sort((a, b) => (order[a.source] ?? 2) - (order[b.source] ?? 2));
  return { id: pc.id, name: pc.name, games: games.map(g => ({ key: g.key, name: g.name, source: g.source, art: art(g), steam: Number(g.steam) || undefined })) };
}

export const linked = () => all().filter(p => p.linked).map(publicInfo);

const statusCache = new Map(); // id -> {at, value}
export async function status(id) {
  const pc = all().find(p => p.id === id && p.linked);
  if (!pc) throw Object.assign(new Error('That isn’t here any more.'), { status: 404 });
  const c = statusCache.get(id);
  if (c && Date.now() - c.at < 8000) return c.value;
  let value;
  try {
    const info = await reach(pc);
    value = { online: true, paired: info.paired, busy: info.busy };
  } catch (err) {
    value = { online: false, error: err.message };
  }
  statusCache.set(id, { at: Date.now(), value });
  return value;
}

// The PC's address can change (DHCP): if the one we paired on stops
// answering, try the others it last told us about, and remember the one that works.
async function reach(pc) {
  try { return await moonlight.serverInfo(pc.host, pc.serverCert); } catch (err) {
    for (const ip of pc.ips || []) {
      if (ip === pc.host) continue;
      try { const info = await moonlight.serverInfo(ip, pc.serverCert); pc.host = ip; save(); return info; } catch {}
    }
    throw err;
  }
}

// ---- Streaming ----
// One stream per PC, the same wire format as the PlayStation's (ps.js): the
// car's WebSocket gets [1][flags][access unit] video, [2][Opus] audio and JSON
// events, and sends [1][16-byte pad] (PlayStation layout, translated in
// pcpad.js) and {"cmd":"idr"|"quit"|"stop"|"stats"}.
//
// Leaving: like Moonlight, closing the stream leaves the game running on the
// PC, so tapping it again picks up where you were (a car drops out of Wi-Fi and
// coverage often). "Quit <game>" in the menu, or starting a different game,
// quits it (Sunshine's /cancel; TesFlix for PC's close-game command then closes
// Steam and Epic games). Nothing quits a game on a timer: that could lose progress.

const HELPER = process.env.TC_MOONLIGHT || 'tc-moonlight';
// (Tests point TC_MOONLIGHT at a script standing in for it.)
const runHelper = (args, o) => /\.m?js$/.test(HELPER) ? spawn(process.execPath, [HELPER, ...args], o) : spawn(HELPER, args, o);
const fail = (msg, status = 400) => Object.assign(new Error(msg), { status });
const live = new Map(); // pc id -> {proc, ws}

/** The car plays "<pc id>:<game key>" (game keys have colons of their own). */
export function parsePlayId(id) {
  const s = String(id || '');
  const i = s.indexOf(':');
  return i > 0 && i < s.length - 1 ? { pcId: s.slice(0, i), key: s.slice(i + 1) } : null;
}

// Sunshine's app IDs aren't stable (they're worked out from the list), but TesFlix
// for PC names each app exactly as the car shows the game, so match by name.
const norm = (n) => String(n || '').trim().toLowerCase();
export function findApp(apps, name) {
  return apps.find(a => norm(a.name) === norm(name)) || null;
}
export function gameName(pc, key) {
  const g = (pc.games || []).find(x => x.key === key);
  if (g) return g.name;
  return key.startsWith('app:') ? key.slice(4) : null;
}

// What this build of tc-moonlight puts in the launch query (asked once).
let params = null;
function helperParams() {
  if (params) return params;
  params = new Promise((resolve, reject) => {
    let out = '';
    let p;
    try { p = runHelper(['params'], { stdio: ['ignore', 'pipe', 'ignore'] }); } catch (e) { return reject(e); }
    p.stdout.on('data', (c) => { out += c; });
    p.on('error', (e) => reject(e.code === 'ENOENT' ? fail('PC streaming isn’t in this build', 501) : e));
    p.on('close', () => { try { resolve(JSON.parse(out)); } catch { reject(fail('PC streaming isn’t working in this build', 501)); } });
  });
  params.catch(() => { params = null; });
  return params;
}

export async function stream(ws, id, opts = {}) {
  const p = parsePlayId(id);
  const pc = p && all().find(x => x.id === p.pcId && x.linked);
  if (!pc) throw fail('This PC isn’t linked any more', 404);
  const name = gameName(pc, p.key);
  if (!name) throw fail('That game isn’t on this PC any more. Open TesFlix for PC and choose Refresh.', 404);
  const core = await helperParams();
  const old = live.get(pc.id);
  if (old) { // another screen: end its session (the game keeps running and is resumed below)
    try { old.ws.close(4001, 'taken over'); } catch {}
    if (old.proc) {
      sendFrame(old.proc, 2, Buffer.from('stop'));
      await new Promise(r => { old.proc.once('close', r); setTimeout(r, 4000); });
      try { old.proc.kill('SIGKILL'); } catch {}
    }
  }

  const height = opts.height >= 1080 ? 1080 : 720;
  const width = height === 1080 ? 1920 : 1280;
  const fps = opts.fps >= 60 ? 60 : 30;
  const kbps = Math.max(2000, Math.min(Number(opts.kbps) || (height >= 1080 ? 20000 : 10000), 40000));
  const tel = telemetry.startSession({ kind: 'pc', car: opts.car, pc: pc.name, game: name, height, fps, kbps, hevc: !!opts.hevc });
  const me = { proc: null, ws };
  live.set(pc.id, me);
  const quit = (text, reason) => {
    tel.end({ reason });
    if (live.get(pc.id) === me) live.delete(pc.id);
    try { ws.send(JSON.stringify({ t: 'quit', error: true, reason, text })); ws.close(); } catch {}
  };

  let start, app;
  try {
    await reach(pc).catch(() => { throw fail(`${pc.name} isn’t answering. Check it’s on and awake, with Sunshine running.`, 503); });
    app = findApp(await moonlight.appList(pc.host, pc.serverCert), name);
    if (!app) throw fail(`${pc.name} doesn’t list ${name} any more. Open TesFlix for PC and choose Refresh.`, 404);
    tel.log({ t: 'event', ev: 'launch', app: app.id });
    start = await moonlight.startApp(pc.host, pc.serverCert, { appId: app.id, width, height, fps, coreParams: core.launch || '' });
  } catch (err) {
    console.error(`PC stream on ${pc.name}: ${err.message}`);
    return quit(err.status ? err.message : `${pc.name} couldn’t start ${name}. Try again.`, err.message);
  }
  tel.log({ t: 'event', ev: start.verb, app: app.id, rtsp: start.rtspUrl.replace(/\/\/[^/]*/, '//pc') });
  if (ws.readyState !== 1) { // the car left while the game was starting
    tel.end({ reason: 'closed on the vehicle while starting' });
    if (live.get(pc.id) === me) live.delete(pc.id);
    return;
  }

  const asPs = opts.pad === 'ps'; // the car holds a PlayStation controller: the PC is told so
  let codec = opts.hevc && (start.codecSupport & moonlight.SCM_HEVC) ? 'h265' : 'h264';
  const proc = runHelper(['stream', pc.host, start.appVersion, start.gfeVersion, start.rtspUrl, String(start.codecSupport), String(width), String(height), String(fps), String(kbps), codec], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, TC_RIKEY: start.key.toString('hex'), TC_RIIV: start.iv.toString('hex'), TC_PAD: asPs ? 'ps' : 'xbox' },
  });
  me.proc = proc;
  ws.send(JSON.stringify({ t: 'starting', codec, height, fps }));
  tel.log({ t: 'event', ev: 'stream', height, fps, kbps, codec, pad: asPs ? 'ps' : 'xbox', resumed: start.verb === 'resume' });
  const relay = relayToCar(proc, ws, {
    tel, hevc: () => codec === 'h265', adapt: opts.auto ? { height, fps, kbps } : null,
    // The codec the PC actually chose (it can say no to HEVC).
    onEvent: (text) => { if (/"t":"video"/.test(text)) { try { codec = JSON.parse(text).codec === 'h265' ? 'h265' : 'h264'; } catch {} } return false; },
  });
  let errTail = '', quitGame = false, carClosed = false;
  proc.stderr.on('data', (c) => { errTail = (errTail + c).slice(-4000); if (process.env.TC_MOONLIGHT_DEBUG) process.stderr.write(c); });
  proc.on('error', (e) => { try { ws.send(JSON.stringify({ t: 'quit', error: true, reason: e.message })); ws.close(); } catch {} });
  proc.on('close', async (code) => {
    relay.done();
    if (live.get(pc.id) === me) live.delete(pc.id);
    const lastErr = code && errTail ? errTail.trim().split('\n').slice(-3) : undefined;
    tel.end({ reason: quitGame ? 'game quit from the vehicle' : carClosed ? 'closed on the vehicle' : code ? 'helper exited' : 'ended', code, err: lastErr });
    if (code && errTail) console.error(`PC stream ended (${code}): ${lastErr.join(' | ')}`);
    try { ws.close(1000, 'ended'); } catch {}
    if (quitGame) { try { await moonlight.cancel(pc.host, pc.serverCert); } catch (err) { console.error(`Games: couldn’t quit the game on ${pc.name}: ${err.message}`); } }
  });

  ws.removeAllListeners('message');
  ws.removeAllListeners('close');
  ws.on('message', (data, isBinary) => {
    if (isBinary) {
      if (data.length >= 17 && data[0] === 1) sendFrame(proc, 1, psPadToMoonlight(data.subarray(1, 17), asPs));
      // Keyboard, typed text, mouse and scroll go to the helper as they came (see tc-moonlight.c).
      else if (data[0] >= 3 && data[0] <= 8 && data.length - 1 >= INPUT_MIN[data[0]] && data.length - 1 <= (data[0] === 4 ? 400 : 8)) sendFrame(proc, data[0], data.subarray(1));
      return;
    }
    let m = {};
    try { m = JSON.parse(String(data)); } catch { return; }
    if (m.cmd === 'ping') return relay.pong(m.n);
    if (m.cmd === 'stats' && m.s && typeof m.s === 'object') { tel.car(m.s); return; }
    if (m.cmd === 'idr') { relay.win.carIdr++; sendFrame(proc, 2, Buffer.from('idr')); }
    if (m.cmd === 'quit') quitGame = true;
    if (m.cmd === 'quit' || m.cmd === 'stop') sendFrame(proc, 2, Buffer.from('stop'));
  });
  ws.on('close', (wsCode) => {
    carClosed = true;
    tel.log({ t: 'event', ev: 'vehicle closed', code: wsCode });
    sendFrame(proc, 2, Buffer.from('stop'));
    setTimeout(() => { try { proc.kill(); } catch {} }, 3000);
  });
}
