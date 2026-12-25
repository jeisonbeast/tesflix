// Stremio: each person's own Stremio account. Stremio holds no films itself: an account is a
// list of add-ons, and each add-on is a small web service answering in JSON (the protocol is
// open: github.com/Stremio/stremio-addon-sdk). Their catalogs are the rows, their meta the title
// pages and episodes, their streams what plays, their subtitles the captions. The account's
// library is Continue, and what is watched here is written back, so the person's other
// Stremio apps carry on from the same place.
//
// A stream is a web address (played like any other), a YouTube video, or a torrent. A torrent
// plays through the owner's Stremio streaming server (the stremio/server container, or the
// Stremio app on a computer, port 11470), which turns it into a web address, as it does for
// Stremio's own apps.
//
// An add-on can also be added here by its manifest link, kept only in this server's settings and
// never sent to Stremio. With those, the account is optional: titles then come from Cinemeta, Stremio's
// public catalog, and nothing is kept of what was watched.
//
// Signing in is Stremio's TV code (link.stremio.com): the code is approved on the person's
// phone, and only the key Stremio returns is kept, per person.
import crypto from 'node:crypto';
import { isLocalHost, webUrl, guardedFetch, readCapped } from './netguard.js';
import * as guard from './guardrelay.js';
import * as config from './config.js';
import * as who from './who.js';
import * as notices from './notices.js';

const API = 'https://api.strem.io/api';
const LINK = 'https://link.stremio.com/api/v2';
const bad = (msg, status = 404, code) => Object.assign(new Error(msg), { status, ...(code ? { code } : {}) });

const state = () => (config.get() || {}).stremio || {};

// ---- Signing in (each person their own account) --------------------------------------------
const accountOf = (key) => (state().accounts || {})[key] || null;
function setAccount(key, acc) {
  const all = { ...(state().accounts || {}) };
  if (acc) all[key] = acc; else delete all[key];
  config.update({ stremio: { ...state(), accounts: all } });
  accountDown.delete(key);
  for (const k of [...kept.keys()]) if (k.startsWith(`${key}|`)) kept.delete(k);
}
const me = () => accountOf(who.acct());
export const signedIn = () => !!me();
// The add-ons a person added here by link: {id, base, name}. The address is a secret (it can carry the add-on's own
// sign-in): it stays on the server, and pages get the name and the host.
const ownOf = (key) => (state().own || {})[key] || [];
/** Is Stremio one of this person's sources: signed in, or with an add-on added by link? */
export const inUse = () => signedIn() || ownOf(who.acct()).length > 0;
export const ownAddons = () => ownOf(who.acct()).map(a => ({ id: a.id, name: a.name, host: new URL(a.base).host }));
export const account = () => (me() || {}).email || '';

async function getJson(url, { timeout = 12000, method = 'GET', body } = {}) {
  const r = await fetch(url, {
    method, signal: AbortSignal.timeout(timeout),
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) throw bad(`answered ${r.status}`, 502);
  return r.json();
}

// Stremio's own API: {result} or {error: {message, code}}. A key Stremio no longer knows
// (signed out everywhere, the password changed) signs the person out here too.
async function call(method, body) {
  const acc = me();
  if (!acc) throw bad('Sign in to Stremio first.', 401, 'NO_SOURCE');
  let j;
  try { j = await getJson(`${API}/${method}`, { method: 'POST', body: { authKey: acc.authKey, ...body } }); }
  catch { throw bad('Stremio didn’t answer. Try again in a moment.', 502); }
  if (j && j.error) {
    if (signedOutAnswer(j.error)) { setAccount(who.acct(), null); notices.ended(who.acct(), 'stremio'); throw bad('Stremio signed you out. Sign in again in Settings.', 401, 'NO_SOURCE'); }
    throw bad('Stremio didn’t accept that. Try again in a moment.', 502);
  }
  if (!acc.email && method !== 'getUser') learnEmail(who.acct(), acc);
  return j ? j.result : null;
}
/** Stremio's own answer for a key it no longer knows: {code: 1, message: "Session does not exist"} (asked 2026-12-08). Nothing else ends a sign-in. */
export const signedOutAnswer = (e) => !!e && Number(e.code) === 1 && /session does not exist/i.test(String(e.message || ''));
/** For lib/signins.js: Stremio is asked who this person is with their kept key. Resolves when it knows them, or when it
 *  doesn't any more (the sign-in is ended: cleared, the person told); throws when Stremio couldn't be asked. */
export async function proveSignin() {
  if (!signedIn()) return;
  try { await call('getUser', { type: 'GetUser' }); }
  catch (err) { if (signedIn()) throw err; }
}
// The account's email, for Settings, when the sign-in's own ask for it (signInStatus) came back without one: asked again
// behind, with the kept key (a plain call to Stremio), whenever Stremio is used, at most every ten minutes.
const emailAt = new Map(); // person -> when it was last asked for
function learnEmail(key, acc) {
  if (Date.now() - (emailAt.get(key) || 0) < 10 * 60e3) return;
  emailAt.set(key, Date.now());
  getJson(`${API}/getUser`, { method: 'POST', body: { type: 'GetUser', authKey: acc.authKey } }).then((j) => {
    const email = j && j.result && j.result.email, now = accountOf(key);
    if (!email || !now || now.authKey !== acc.authKey || now.email) return;
    const all = { ...(state().accounts || {}) }; all[key] = { ...now, email: String(email).slice(0, 120) };
    config.update({ stremio: { ...state(), accounts: all } }); // (not setAccount: what was kept of the person's add-ons stays)
  }).catch(() => {});
}

const pending = new Map(); // person -> {code, link, until, last, state, message}
/** A code to approve at link.stremio.com. {code, url} */
export async function startSignIn() {
  let j;
  try { j = await getJson(`${LINK}/create?type=Create`); } catch { j = null; }
  const r = j && j.result;
  if (!r || !/^[A-Z0-9]{3,12}$/.test(String(r.code || ''))) throw bad('Stremio didn’t give a code. Try again in a moment.', 502);
  const url = `https://link.stremio.com/${r.code}`;
  pending.set(who.acct(), { code: r.code, url, until: Date.now() + 15 * 60e3, last: 0, state: 'waiting', message: '' });
  return { code: r.code, url };
}
/** How the sign-in is going: {state: 'none'|'waiting'|'done'|'error', message}. */
export async function signInStatus() {
  const key = who.acct(), p = pending.get(key);
  if (!p) return { state: signedIn() ? 'done' : 'none' };
  if (p.state !== 'waiting') { if (p.state === 'done') pending.delete(key); return { state: p.state, message: p.message }; }
  if (Date.now() > p.until) { pending.delete(key); return { state: 'none' }; }
  if (Date.now() - p.last < 2500) return { state: 'waiting' };
  p.last = Date.now();
  try {
    const j = await getJson(`${LINK}/read?type=Read&code=${encodeURIComponent(p.code)}`);
    const authKey = j && j.result && j.result.authKey;
    if (typeof authKey === 'string' && authKey.length > 8) {
      const acc = { authKey, email: '' };
      setAccount(key, acc);
      try { const u = await call('getUser', { type: 'GetUser' }); if (u && u.email) setAccount(key, { ...acc, email: String(u.email).slice(0, 120) }); } catch {}
      p.state = 'done';
    }
  } catch { /* not approved yet, or a dropped connection: the next ask tries again */ }
  return { state: p.state, message: p.message };
}
export async function signOut() {
  const key = who.acct(), acc = accountOf(key);
  pending.delete(key);
  if (acc) await getJson(`${API}/logout`, { method: 'POST', body: { type: 'Logout', authKey: acc.authKey } }).catch(() => {});
  setAccount(key, null);
}

// ---- The streaming server (the owner's) ----------------------------------------------------
export const server = () => state().server || '';
// A torrent plays from the owner's streaming server, so the owner's home connection joins it. For friends that is off
// unless the owner turns it on (Settings → Sources → Stremio): their other streams (direct ones, a debrid service's) play all the same.
export const friendTorrents = () => !!state().friendTorrents;
export function setFriendTorrents(on) { config.update({ stremio: { ...state(), friendTorrents: !!on } }); return !!on; }
const torrentsOk = () => lanOk() || friendTorrents();
/** The address as typed ("192.168.1.20", "stremio:11470", "http://…"): checked by asking it for its settings. */
export async function setServer(raw) {
  const text = String(raw || '').trim();
  if (!text) { config.update({ stremio: { ...state(), server: '' } }); return ''; }
  let u;
  try { u = new URL(/^https?:\/\//i.test(text) ? text : `http://${text}`); } catch { throw bad('That isn’t an address. Try one like 192.168.1.20:11470.', 400); }
  if (!/^https?:$/.test(u.protocol)) throw bad('That isn’t an address. Try one like 192.168.1.20:11470.', 400);
  if (!u.port && u.protocol === 'http:') u.port = '11470';
  const base = u.origin;
  try {
    const j = await getJson(`${base}/settings`, { timeout: 6000 });
    if (!j || !(j.options || j.values)) throw new Error('not it');
  } catch { throw bad(`No Stremio streaming server answered at ${base}. Is it running, on port 11470?`, 400); }
  config.update({ stremio: { ...state(), server: base } });
  return base;
}

// ---- Add-ons ---------------------------------------------------------------------------------
// What a person's own calls are kept for a while: `${person}|${what}` -> {at, value}.
const kept = new Map();
let keptSize = 0;
async function keep(what, ms, fn, { shared = false } = {}) {
  // (Shared answers are shared among those who may reach the same add-ons: the owner's home-network ones aren't handed to a friend.)
  const k = `${shared ? (lanOk() ? '*' : '*f') : who.acct()}|${what}`, hit = kept.get(k);
  if (hit && !who.fresh() && Date.now() - hit.at < ms) return hit.value;
  const value = await fn();
  let size = 0; try { size = JSON.stringify(value).length; } catch {}
  const old = kept.get(k); if (old) keptSize -= old.size || 0;
  kept.delete(k);
  kept.set(k, { at: Date.now(), value, size });
  keptSize += size;
  // No more than 3,000 answers or 96 MB of them: the oldest go first.
  while (kept.size > 1 && (kept.size > 3000 || keptSize > 96 * 1024 * 1024)) { const first = kept.keys().next().value; keptSize -= kept.get(first).size || 0; kept.delete(first); }
  return value;
}

// Addresses from add-ons. Pictures and add-ons a friend uses must be on the internet;
// the owner's may be on the home network too (an add-on they run themselves).
// (The checks themselves are in lib/netguard.js, which Live TV uses too.)
export { isLocalHost, webUrl };
const lanOk = () => !who.isFriend();
// What ffmpeg is given: the owner's address as it is; a friend's through the relay that checks every address
// on the way (a redirect, a name that stands for a home-network number), since ffmpeg does its own fetching.
export const forFfmpeg = (url, headers = '') => lanOk() ? { url, headers } : { url: guard.wrap(url, headers), headers: '' };

/** The add-ons in a person's collection, in their order, as {base, name, manifest}. */
export function addonsOf(result) {
  const list = (result && Array.isArray(result.addons)) ? result.addons : [];
  const out = [];
  for (const a of list) {
    const m = a && a.manifest;
    const t = String((a && a.transportUrl) || '');
    if (!m || !/\/manifest\.json(\?.*)?$/.test(t)) continue;
    const base = t.replace(/\/manifest\.json(\?.*)?$/, '');
    out.push({ base, name: String(m.name || 'Add-on').slice(0, 60), manifest: m });
  }
  return out;
}
const accountAddons = () => keep('addons', 10 * 60e3, async () => addonsOf(await call('addonCollectionGet', { type: 'AddonCollectionGet', update: true })));

// ---- Add-ons added by link -------------------------------------------------------------------
const MAX_OWN = 10;
const CINEMETA = { base: 'https://v3-cinemeta.strem.io', name: 'Cinemeta' };
/** A manifest link as pasted (https, http or Stremio's own stremio://), as the add-on's base address. */
export function baseOf(raw) {
  const text = String(raw || '').trim().replace(/^stremio:\/\//i, 'https://');
  let u = null;
  try { u = new URL(text); } catch {}
  if (!u || !/^https?:$/.test(u.protocol)) throw bad('Paste the add-on’s manifest link. It starts with http and ends in manifest.json.', 400);
  if (/\/configure\/?$/.test(u.pathname)) throw bad('That’s the add-on’s setup page. Finish the setup there, then copy its manifest link.', 400);
  if (!/\/manifest\.json$/.test(u.pathname)) throw bad('That isn’t a manifest link. It ends in manifest.json.', 400);
  if (u.username || u.password) throw bad('A link with a name and password before the address can’t be used.', 400);
  return `${u.origin}${u.pathname.replace(/\/manifest\.json$/, '')}`;
}
async function readManifest(base) {
  const url = `${base}/manifest.json`;
  const local = () => bad('That address is on a home network. It has to be one on the internet.', 400);
  if (!webUrl(url, { lan: lanOk() })) throw local();
  let r;
  try { r = await guardedFetch(url, { signal: AbortSignal.timeout(6000), lan: lanOk() }); }
  catch (e) { throw e.code === 'LOCAL_ADDRESS' ? local() : bad('That add-on didn’t answer. Check that this server can reach its address.', 400); }
  if (!r.ok) { if (r.body) r.body.cancel().catch(() => {}); throw bad(`That add-on answered ${r.status}. Check the link.`, 400); }
  let m = null;
  try { m = JSON.parse((await readCapped(r, 2 * 1024 * 1024)).toString('utf8')); } catch {}
  if (!m || typeof m !== 'object' || typeof m.id !== 'string' || typeof m.name !== 'string' || !Array.isArray(m.resources)) throw bad('That link didn’t give a Stremio add-on.', 400);
  if (m.behaviorHints && m.behaviorHints.configurationRequired) throw bad('That add-on isn’t set up yet. Finish its setup page, then copy its manifest link.', 400);
  return { ...m, types: Array.isArray(m.types) ? m.types : [], catalogs: Array.isArray(m.catalogs) ? m.catalogs : [] };
}
// Their manifests: read again every ten minutes, one ask at a time however many wait for it. An add-on that doesn't answer
// is left alone for a minute, its last manifest standing in, so it holds nothing else up.
const manifests = new Map(); // `${person}|${base}` -> {at, down, manifest, going}
function manifestOf(base) {
  const k = `${who.acct()}|${base}`, had = manifests.get(k) || { at: 0 };
  if (had.going) return had.going;
  if (Date.now() - had.at < (who.fresh() ? 10e3 : had.down ? 60e3 : 10 * 60e3)) return Promise.resolve(had.manifest || null);
  const next = { ...had };
  next.going = readManifest(base).then(m => { next.manifest = m; next.down = false; }, () => { next.down = true; })
    .then(() => { next.at = Date.now(); next.going = null; return next.manifest || null; });
  manifests.set(k, next);
  return next.going;
}
const withManifest = async (a, own) => { const manifest = await manifestOf(a.base); return manifest && { base: a.base, name: a.name, manifest, own }; };
function setOwn(key, list) {
  const all = { ...(state().own || {}) };
  if (list.length) all[key] = list; else delete all[key];
  config.update({ stremio: { ...state(), own: all } });
}
/** Add one by its link, once it has answered. {id, name} */
export async function addAddon(raw) {
  const key = who.acct(), base = baseOf(raw);
  const manifest = await readManifest(base);
  const list = ownOf(key), was = list.find(a => a.base === base); // (added again: the same one, its name brought up to date)
  if (!was && list.length >= MAX_OWN) throw bad(`You can add up to ${MAX_OWN} add-ons by link. Remove one first.`, 400);
  const one = { id: was ? was.id : crypto.randomBytes(4).toString('hex'), base, name: words(manifest.name, 60) || 'Add-on' };
  setOwn(key, was ? list.map(a => a === was ? one : a) : [...list, one]);
  manifests.set(`${key}|${base}`, { at: Date.now(), manifest });
  forgetAnswers(key, 'streams|');
  return { id: one.id, name: one.name };
}
export function removeAddon(id) {
  const key = who.acct(), list = ownOf(key), gone = list.find(a => a.id === id);
  if (!gone) return;
  setOwn(key, list.filter(a => a !== gone));
  manifests.delete(`${key}|${gone.base}`);
}
function forgetAnswers(key, what) {
  for (const [k, v] of [...kept]) if (k.startsWith(`${key}|${what}`)) { keptSize -= v.size || 0; kept.delete(k); }
}

/** This person's add-ons: the account's in its order (Cinemeta alone without one), then those added here (`own`). */
const accountDown = new Map(); // person -> when Stremio last didn't answer
async function addons() {
  const mine = ownOf(who.acct());
  if (!mine.length) return accountAddons();
  const key = who.acct(), last = () => (kept.get(`${key}|addons`) || {}).value || null; // (Stremio not answering: what it last said, and not asked again for a minute)
  const account = !signedIn() ? null : Date.now() - (accountDown.get(key) || 0) < 60e3 ? last() : accountAddons().catch(() => { accountDown.set(key, Date.now()); return last(); });
  const [first, ...own] = await Promise.all([Promise.resolve(account).then(async l => l || [await withManifest(CINEMETA, false)]), ...mine.map(a => withManifest(a, true))]);
  const bases = new Set(mine.map(a => a.base));
  return [...first.filter(a => a && !bases.has(a.base)), ...own.filter(Boolean)];
}

// Does this add-on answer `resource` for this type and id? (A resource is a name, or
// {name, types, idPrefixes} narrowing the manifest's own types and idPrefixes.)
export function serves(manifest, resource, type, id) {
  for (const r of manifest.resources || []) {
    const name = typeof r === 'string' ? r : r && r.name;
    if (name !== resource) continue;
    const types = (typeof r === 'object' && r.types) || manifest.types || [];
    const prefixes = (typeof r === 'object' && r.idPrefixes) || manifest.idPrefixes;
    if (types.length && !types.includes(type)) continue;
    if (id != null && Array.isArray(prefixes) && prefixes.length && !prefixes.some(p => String(id).startsWith(p))) continue;
    return true;
  }
  return false;
}

async function fromAddon(a, resource, type, id, extra = '', { timeout = 12000 } = {}) {
  const url = `${a.base}/${resource}/${encodeURIComponent(type)}/${encodeURIComponent(id)}${extra ? `/${extra}` : ''}.json`;
  if (!webUrl(url, { lan: lanOk() })) throw bad('That add-on’s address can’t be used here.', 400);
  // (a friend's add-on is fetched with the checks of lib/netguard.js at every step; the owner's as before)
  const r = await guardedFetch(url, { signal: AbortSignal.timeout(timeout), lan: lanOk() }).catch(e => { throw e.code === 'LOCAL_ADDRESS' ? bad('That add-on’s address can’t be used here.', 400) : e; });
  if (!r.ok) { if (r.body) r.body.cancel().catch(() => {}); throw bad(`answered ${r.status}`, 502); }
  try { return JSON.parse((await readCapped(r, 6 * 1024 * 1024)).toString('utf8')); } // (an add-on's answer, up to a size)
  catch (e) { throw bad(e.code === 'TOO_LARGE' ? 'That add-on sent too much.' : 'That add-on sent something that isn’t an answer.', 502); }
}

// ---- What TesFlix shows --------------------------------------------------------------------
// Item ids: "<stremio type>|<meta id>" for a title, "…|<video id>" for an episode, and
// "…|#<season>" for a season (Stremio has no seasons of its own: episodes carry a number).
export function parseId(id) {
  const parts = String(id || '').split('|');
  const [type, metaId] = parts;
  const rest = parts.slice(2).join('|');
  if (!/^[a-z][a-z0-9_]{1,20}$/.test(type || '') || !metaId || metaId.length > 300 || rest.length > 300) throw bad('That isn’t here any more.');
  return { type, metaId, season: /^#\d{1,4}$/.test(rest) ? Number(rest.slice(1)) : null, videoId: rest && !rest.startsWith('#') ? rest : null };
}

// Pictures are fetched by the server (the vehicle never asks add-on hosts), and only ones an
// add-on sent. The address is sealed: it can carry the add-on's own key, and the picture route
// can't be used to fetch others. The same address always gives the same one, so browsers keep the picture.
const picKey = (what) => crypto.createHmac('sha256', String((config.get() || {}).secret || '')).update(`stremio pictures ${what}`).digest();
function seal(u) {
  const iv = crypto.createHmac('sha256', picKey('iv')).update(u).digest().subarray(0, 12);
  const c = crypto.createCipheriv('aes-256-gcm', picKey('key'), iv);
  const body = Buffer.concat([c.update(u, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64url');
}
/** The address inside a sealed one, or '' when it isn't one of ours. */
export function unseal(t) {
  try {
    const b = Buffer.from(String(t || ''), 'base64url');
    const d = crypto.createDecipheriv('aes-256-gcm', picKey('key'), b.subarray(0, 12), { authTagLength: 16 });
    d.setAuthTag(b.subarray(12, 28));
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
  } catch { return ''; }
}
export function img(raw) {
  const u = webUrl(raw, { lan: true });
  return u ? `/api/src/stremio/img?u=${seal(u)}` : null;
}
export async function image(q) {
  const u = unseal(q.u);
  if (!u || !webUrl(u, { lan: lanOk() })) throw bad('Bad image', 400);
  return guardedFetch(u, { signal: AbortSignal.timeout(12000), lan: lanOk() });
}

const TYPE = { movie: 'movie', series: 'show', channel: 'show', tv: 'movie' };
const yearOf = (m) => { const y = /\b(19|20)\d{2}\b/.exec(String(m.releaseInfo || m.year || m.released || '').slice(0, 60)); return y ? Number(y[0]) : undefined; };
const minutesOf = (r) => { r = String(r || '').slice(0, 40); const h = /(\d+)\s*h/i.exec(r), mm = /(\d+)\s*m/i.exec(r); return (h ? Number(h[1]) * 60 : 0) + (mm ? Number(mm[1]) : 0); };
const words = (s, n) => String(s || '').slice(0, n);

/** A title from a catalog or a meta answer. */
export function itemOf(m) {
  const type = TYPE[m.type] || (Array.isArray(m.videos) && m.videos.length ? 'show' : 'movie');
  const poster = img(m.poster), back = img(m.background) || poster;
  return {
    sk: 'stremio', id: `${m.type}|${m.id}`, type,
    title: words(m.name, 200), year: yearOf(m), summary: words(m.description, 1200),
    genres: (Array.isArray(m.genres) ? m.genres : Array.isArray(m.genre) ? m.genre : []).slice(0, 3).map(g => words(g, 30)),
    contentRating: '', duration: minutesOf(m.runtime) * 60, viewOffset: 0, watched: false,
    thumb: poster || back, poster: poster || back, art: back, bg: back, logo: img(m.logo),
    ...(m.type === 'tv' ? { live: true } : {}),
  };
}
const released = (v) => !v.released || Date.parse(v.released) <= Date.now() + 864e5;
/** One of a title's videos (an episode). */
export function episodeOf(m, v) {
  const n = v.episode ?? v.number;
  return {
    sk: 'stremio', id: `${m.type}|${m.id}|${v.id}`, type: 'episode',
    title: words(v.title || v.name || (n != null ? `Episode ${n}` : m.name), 200),
    index: n ?? undefined, parentIndex: v.season ?? undefined,
    showId: `${m.type}|${m.id}`, grandparent: words(m.name, 200), parent: v.season != null ? (v.season ? `Season ${v.season}` : 'Specials') : '',
    summary: words(v.overview || v.description, 1200), duration: 0, viewOffset: 0, watched: false,
    thumb: img(v.thumbnail) || img(m.background) || img(m.poster), poster: img(m.poster), art: img(v.thumbnail) || img(m.background), bg: img(m.background) || img(m.poster), logo: img(m.logo),
  };
}
/** A title's seasons, in order (null when its videos carry no season numbers). */
export function seasonsOf(m) {
  const vids = (m.videos || []).filter(released);
  if (!vids.length || !vids.some(v => v.season != null)) return null;
  const nums = [...new Set(vids.map(v => Number(v.season) || 0))].sort((a, b) => a - b);
  return nums.map(n => ({ sk: 'stremio', id: `${m.type}|${m.id}|#${n}`, type: 'season', title: n ? `Season ${n}` : 'Specials', index: n, parent: '', grandparent: words(m.name, 200), thumb: img(m.poster), poster: img(m.poster), unwatched: 0 }));
}
/** A season's episodes (or every video, when there are no seasons), in order. */
export function episodesOf(m, season) {
  const vids = (m.videos || []).filter(released).filter(v => season == null || (Number(v.season) || 0) === season);
  const num = (v) => Number(v.episode ?? v.number) || 0;
  if (season != null) vids.sort((a, b) => num(a) - num(b));
  return vids.map(v => episodeOf(m, v));
}

// The catalogs a person's add-ons offer for browsing: the ones that need nothing typed
// (search catalogs only answer a search).
const kindWord = { movie: 'Movies', series: 'Series', channel: 'Channels', tv: 'TV' };
export function catalogsOf(list) {
  const out = [];
  for (const a of list) {
    for (const c of a.manifest.catalogs || []) {
      if (!c || !c.id || !c.type) continue;
      const extra = Array.isArray(c.extra) ? c.extra : [];
      const required = [...extra.filter(e => e && e.isRequired).map(e => e.name), ...(c.extraRequired || [])];
      const searchable = extra.some(e => e && e.name === 'search') || (c.extraSupported || []).includes('search');
      const key = crypto.createHash('sha1').update(`${a.base}|${c.type}|${c.id}`).digest('hex').slice(0, 12);
      out.push({ key, addon: a, type: c.type, id: c.id, title: words(`${c.name || a.name} ${kindWord[c.type] || ''}`.trim(), 80), browse: !required.length, searchable, skip: extra.some(e => e && e.name === 'skip') || (c.extraSupported || []).includes('skip') });
    }
  }
  return out;
}
const catalogs = async () => catalogsOf(await addons());
async function catalogPage(c, start = 0) {
  const j = await keep(`cat|${c.key}|${start}`, 10 * 60e3, () => fromAddon(c.addon, 'catalog', c.type, c.id, start && c.skip ? `skip=${start}` : ''), { shared: true });
  return (j && Array.isArray(j.metas) ? j.metas : []).filter(m => m && m.id && m.type).map(itemOf);
}

// A title's full meta: from the first add-on in the person's order that has it.
const metaOf = async (type, metaId) => (await metaFrom(type, metaId)).meta;
async function metaFrom(type, metaId) {
  const list = (await addons()).filter(a => serves(a.manifest, 'meta', type, metaId));
  for (const a of list) {
    try {
      const j = await keep(`meta|${a.base}|${type}|${metaId}`, 30 * 60e3, () => fromAddon(a, 'meta', type, metaId), { shared: true });
      if (j && j.meta && j.meta.id) return { meta: j.meta, own: !!a.own };
    } catch {}
  }
  throw bad('None of your add-ons knows this title.');
}

// The person's Stremio library (what they added, and what they watched without adding).
const library = () => keep('library', 60e3, async () => {
  const r = await call('datastoreGet', { collection: 'libraryItem', ids: [], all: true });
  return Array.isArray(r) ? r : [];
});
/** Continue: what was left partway, latest first (Stremio's own rule). */
export function continueOf(items) {
  return items.filter(x => x && x.type !== 'other' && (!x.removed || x.temp) && x.state && x.state.timeOffset > 0)
    .sort((a, b) => String((b.state || {}).lastWatched || b._mtime || '').localeCompare(String((a.state || {}).lastWatched || a._mtime || '')));
}

// ---- The source's answers (lib/sources.js) -------------------------------------------------
export async function home() {
  const [lib, cats] = await Promise.all([library().catch(() => []), catalogs()]);
  const cont = await Promise.all(continueOf(lib).slice(0, 12).map(async x => {
    const st = x.state, vid = st.video_id && st.video_id !== x._id ? st.video_id : null;
    const m = await metaOf(x.type, x._id).catch(() => null);
    const v = m && vid ? (m.videos || []).find(e => e.id === vid) : null;
    const base = v ? episodeOf(m, v) : m ? itemOf(m) : itemOf({ id: x._id, type: x.type, name: x.name, poster: x.poster });
    return { ...base, ...(vid && !v ? { id: `${x.type}|${x._id}|${vid}` } : {}), viewOffset: st.timeOffset / 1000, duration: st.duration / 1000 || base.duration, at: Date.parse(st.lastWatched || x._mtime || '') || undefined };
  }));
  const browse = cats.filter(c => c.browse);
  const rows = await Promise.all(browse.slice(0, 12).map(c => catalogPage(c, 0)
    .then(items => ({ title: c.title, section: c.key, library: c.title, items: items.slice(0, 24) })).catch(() => null)));
  // The catalogs are Stremio's own page (one app in the dock, however many add-ons there are);
  // Home gets only what is left partway.
  return { continue: cont, sections: [], browse: rows.filter(r => r && r.items.length) };
}

export async function section(key, start = 0) {
  const c = (await catalogs()).find(x => x.key === String(key) && x.browse);
  if (!c) throw bad('That isn’t here any more.');
  const items = await catalogPage(c, c.skip ? start : 0);
  const more = c.skip && items.length > 0;
  return { title: c.title, start, items: !c.skip && start ? [] : items, total: start + items.length + (more ? 1 : 0), open: true };
}

export async function search(q) {
  const cats = (await catalogs()).filter(c => c.searchable);
  const pages = await Promise.all(cats.slice(0, 12).map(c => keep(`search|${c.key}|${q}`, 5 * 60e3, () => fromAddon(c.addon, 'catalog', c.type, c.id, `search=${encodeURIComponent(q)}`), { shared: true })
    .then(j => (j && Array.isArray(j.metas) ? j.metas : []).filter(m => m && m.id && m.type).map(itemOf)).catch(() => [])));
  const seen = new Set();
  return pages.flat().filter(it => !seen.has(it.id) && seen.add(it.id)).slice(0, 40);
}

const stateOf = (lib, metaId) => { const x = lib.find(i => i && i._id === metaId); return x && x.state ? x.state : null; };
export async function children(id) {
  const { type, metaId, season } = parseId(id);
  const [m, lib] = await Promise.all([metaOf(type, metaId), library().catch(() => [])]);
  const st = stateOf(lib, metaId);
  const mark = (ep) => st && st.video_id && ep.id.endsWith(`|${st.video_id}`) ? { ...ep, viewOffset: st.timeOffset / 1000, duration: st.duration / 1000 } : ep;
  const seasons = seasonsOf(m);
  if (seasons && season == null) {
    // The show page opens on a season with something left: the one with the episode in progress.
    const at = st && st.video_id && (m.videos || []).find(v => v.id === st.video_id);
    return { title: m.name, items: seasons.map(x => at && x.index === (Number(at.season) || 0) ? { ...x, unwatched: 1 } : x) };
  }
  return { title: season != null ? `${m.name} · ${season ? `Season ${season}` : 'Specials'}` : m.name, items: episodesOf(m, season).map(mark) };
}

/** A title's page, or (for an episode) the episode. */
export async function info(id) {
  const { type, metaId, videoId, season } = parseId(id);
  const [m, lib] = await Promise.all([metaOf(type, metaId), library().catch(() => [])]);
  const st = stateOf(lib, metaId);
  if (videoId) {
    const v = (m.videos || []).find(e => e.id === videoId);
    const ep = v ? episodeOf(m, v) : { ...itemOf(m), id, type: 'episode', showId: `${type}|${metaId}`, grandparent: m.name };
    return st && st.video_id === videoId ? { ...ep, viewOffset: st.timeOffset / 1000, duration: st.duration / 1000 } : ep;
  }
  if (season != null) return { ...itemOf(m), id, type: 'season', title: season ? `Season ${season}` : 'Specials', grandparent: m.name };
  const it = itemOf(m);
  return st && (!st.video_id || st.video_id === metaId) && st.timeOffset > 0 ? { ...it, viewOffset: st.timeOffset / 1000, duration: st.duration / 1000 || it.duration } : it;
}

// The episode after this one (in season order, then the next season).
export async function nextEpisode(id) {
  const { type, metaId, videoId } = parseId(id);
  if (!videoId) return null;
  const m = await metaOf(type, metaId);
  const vids = (m.videos || []).filter(released).sort((a, b) => ((Number(a.season) || 0) - (Number(b.season) || 0)) || ((Number(a.episode ?? a.number) || 0) - (Number(b.episode ?? b.number) || 0)));
  const at = vids.findIndex(v => v.id === videoId);
  const next = at >= 0 ? vids.slice(at + 1).find(v => (Number(v.season) || 0) > 0 || !(Number(vids[at].season) > 0)) : null;
  return next ? episodeOf(m, next) : null;
}

// ---- Streams -------------------------------------------------------------------------------
// One add-on stream as TesFlix reads it. `how`: 'url' | 'torrent' | 'youtube' | null (can't play here).
export function streamOf(s, addonName) {
  if (!s || typeof s !== 'object') return null;
  const hints = s.behaviorHints || {};
  const lines = String(s.title || s.description || '').split('\n').map(x => x.trim()).filter(Boolean);
  const base = { addon: words(addonName, 60), name: words(String(s.name || addonName).replace(/\n/g, ' '), 80), lines: lines.slice(0, 3).map(x => words(x, 120)), group: hints.bingeGroup ? words(hints.bingeGroup, 200) : '' };
  if (typeof s.infoHash === 'string' && /^[0-9a-f]{40}$/i.test(s.infoHash)) {
    // (as Stremio's apps pass them to the server: "tracker:<address>" and "dht:<hash>")
    const trackers = (Array.isArray(s.sources) ? s.sources : []).map(x => String(x)).filter(x => /^(tracker:(udp|https?|wss?):\/\/[^\s]{3,300}|dht:[0-9a-f]{40})$/i.test(x)).slice(0, 40);
    const fileIdx = Number.isInteger(s.fileIdx) && s.fileIdx >= 0 ? s.fileIdx : -1;
    return { ...base, how: 'torrent', key: `t:${s.infoHash.toLowerCase()}:${fileIdx}`, infoHash: s.infoHash.toLowerCase(), fileIdx, trackers, file: hints.filename ? words(hints.filename, 200) : '' };
  }
  if (typeof s.ytId === 'string' && /^[\w-]{11}$/.test(s.ytId)) return { ...base, how: 'youtube', key: `y:${s.ytId}`, ytId: s.ytId };
  if (typeof s.url === 'string') {
    const m = /^magnet:\?.*xt=urn:btih:([0-9a-f]{40})/i.exec(s.url);
    if (m) return { ...base, how: 'torrent', key: `t:${m[1].toLowerCase()}:-1`, infoHash: m[1].toLowerCase(), fileIdx: -1, trackers: [], file: '' };
    if (/^https?:\/\//i.test(s.url)) {
      const req = (hints.proxyHeaders && hints.proxyHeaders.request) || {};
      const headers = Object.entries(req).filter(([k, v]) => /^[\w-]{1,60}$/.test(k) && typeof v === 'string' && !/[\r\n]/.test(v)).slice(0, 10).map(([k, v]) => `${k}: ${v}\r\n`).join('');
      return { ...base, how: 'url', key: `u:${crypto.createHash('sha1').update(s.url).digest('hex').slice(0, 16)}`, url: s.url, headers };
    }
  }
  return { ...base, how: null, key: `x:${crypto.createHash('sha1').update(JSON.stringify(s).slice(0, 2000)).digest('hex').slice(0, 16)}` };
}
const canPlay = (st) => !!st && (st.how === 'url' || st.how === 'youtube' || (st.how === 'torrent' && !!server() && torrentsOk()));

/** Every add-on's streams for one video, each with `playable`: those added here first (they were added to be used), then the account's in its order. */
export async function streams(id) {
  const { type, metaId, videoId } = parseId(id);
  const vid = videoId || metaId;
  const list = (await addons()).filter(a => serves(a.manifest, 'stream', type, vid)).sort((a, b) => Number(!!b.own) - Number(!!a.own));
  const answers = await Promise.all(list.map(a => keep(`streams|${a.base}|${type}|${vid}`, 10 * 60e3, () => fromAddon(a, 'stream', type, vid, '', { timeout: 15000 }))
    .then(j => (j && Array.isArray(j.streams) ? j.streams : []).slice(0, 100).map(s => streamOf(s, a.name)).filter(Boolean)).catch(() => [])));
  const seen = new Set();
  return answers.flat().filter(s => !seen.has(s.key) && seen.add(s.key)).map(s => ({ ...s, playable: canPlay(s) }));
}

// Which stream plays: the one chosen for this video, else one from the add-on and group the
// last episode of this title played from (as Stremio does), else the first that can play here.
const choices = new Map(); // `${person}|${id}` -> stream key
const groups = new Map(); // `${person}|${type}|${metaId}` -> bingeGroup
const relinked = new Map(); // `${person}|${id}` -> {addon, name, lines}: the stream whose link was refused (dropStreams)
export function choose(id, key) {
  parseId(id);
  if (!/^[tuyx]:[\w:-]{1,80}$/.test(String(key))) throw bad('That stream isn’t here any more.', 400);
  choices.set(`${who.acct()}|${id}`, String(key));
  relinked.delete(`${who.acct()}|${id}`);
  if (choices.size > 2000) choices.delete(choices.keys().next().value);
}
// (A link's key is made from its address, so the same stream with a new link has a new key: `like` finds it by add-on, name and lines.)
const sameAs = (s, like) => !!like && s.addon === like.addon && s.name === like.name && (s.lines || []).join('\n') === like.lines;
export function pick(list, { chosen, group, like } = {}) {
  const ok = list.filter(s => s.playable);
  return ok.find(s => chosen && s.key === chosen) || ok.find(s => sameAs(s, like)) || ok.find(s => group && s.group === group) || ok[0] || null;
}
/**
 * An add-on's link refused by its host before any video (403, 404, 410: an expired or withdrawn address; the stream route).
 * This person's kept answers for this video go, so the add-ons are asked again; the stream that played is remembered, so
 * the try that follows plays the same one with its new link where the add-on still gives it.
 */
export function dropStreams(id, st) {
  const { type, metaId, videoId } = parseId(id);
  const pre = `${who.acct()}|streams|`, end = `|${type}|${videoId || metaId}`;
  for (const [k, v] of [...kept]) if (k.startsWith(pre) && k.endsWith(end)) { keptSize -= v.size || 0; kept.delete(k); }
  if (st) {
    relinked.set(`${who.acct()}|${id}`, { addon: st.addon, name: st.name, lines: (st.lines || []).join('\n') });
    if (relinked.size > 200) relinked.delete(relinked.keys().next().value);
  }
}
export async function chosenStream(id) {
  const { type, metaId } = parseId(id);
  const list = await streams(id);
  const st = pick(list, { chosen: choices.get(`${who.acct()}|${id}`), like: relinked.get(`${who.acct()}|${id}`), group: groups.get(`${who.acct()}|${type}|${metaId}`) });
  if (!st) {
    if (list.some(s => s.how === 'torrent') && !torrentsOk()) throw bad('Only torrent streams were found for this, and those aren’t switched on for friends here.', 404);
    if (list.some(s => s.how === 'torrent') && !server()) throw bad('These streams need a Stremio streaming server. Add its address in Settings → Sources → Stremio.', 409, 'NO_STREAM_SERVER');
    throw bad(list.length ? 'None of these streams can play here.' : 'None of your add-ons has a stream for this.', 404);
  }
  if (st.group) groups.set(`${who.acct()}|${type}|${metaId}`, st.group);
  return { ...st, list };
}
/** The streams for the player's sheet, and which one plays now. */
export async function streamChoices(id) {
  const { type, metaId } = parseId(id);
  const list = await streams(id);
  const cur = pick(list, { chosen: choices.get(`${who.acct()}|${id}`), like: relinked.get(`${who.acct()}|${id}`), group: groups.get(`${who.acct()}|${type}|${metaId}`) });
  return { chosen: cur ? cur.key : null, server: !!server(), streams: list.map(s => ({ key: s.key, name: s.name, addon: s.addon, lines: s.lines, playable: s.playable, torrent: s.how === 'torrent' })) };
}
/** Where ffmpeg reads a stream from: {url, headers} or {ytId}. */
export function addressOf(st, base = server()) {
  if (st.how === 'youtube') return { ytId: st.ytId };
  if (st.how === 'torrent') {
    if (!torrentsOk()) throw bad('Torrent streams aren’t switched on for friends here.', 403);
    if (!base) throw bad('Add your Stremio streaming server’s address in Settings → Sources → Stremio.', 409, 'NO_STREAM_SERVER');
    const q = new URLSearchParams(st.trackers.map(t => ['tr', t]));
    return { url: `${base}/${st.infoHash}/${st.fileIdx}${q.toString() ? `?${q}` : ''}`, headers: '' };
  }
  if (st.how === 'url') {
    // An add-on that answers with the streaming server's own address on the machine it runs on.
    // (The owner's own add-ons only: a friend's add-on doesn't get to choose a path on the owner's streaming server.)
    const local = lanOk() && /^https?:\/\/(127\.0\.0\.1|localhost):11470(\/.*)?$/i.exec(st.url);
    if (local && base) return { url: `${base}${local[2] || '/'}`, headers: st.headers };
    if (!webUrl(st.url, { lan: lanOk() })) throw bad('That stream’s address can’t be used here.', 400);
    return forFfmpeg(st.url, st.headers);
  }
  throw bad('That stream can’t play here.', 400);
}

// Subtitles from the person's subtitle add-ons: a few per language, at most 40.
export async function addonSubtitles(id) {
  const { type, metaId, videoId } = parseId(id);
  const vid = videoId || metaId;
  const list = (await addons()).filter(a => serves(a.manifest, 'subtitles', type, vid));
  const answers = await Promise.all(list.map(a => keep(`subs|${a.base}|${type}|${vid}`, 30 * 60e3, () => fromAddon(a, 'subtitles', type, vid, '', { timeout: 8000 }))
    .then(j => (j && Array.isArray(j.subtitles) ? j.subtitles : [])).catch(() => [])));
  const per = new Map(), out = [];
  for (const s of answers.flat()) {
    const url = s && webUrl(s.url, { lan: lanOk() });
    if (!url) continue;
    const lang = String(s.lang || '').slice(0, 12);
    const n = (per.get(lang) || 0) + 1;
    per.set(lang, n);
    if (n > 3 || out.length >= 40) continue;
    out.push({ url, lang, n });
  }
  return out;
}

// ---- Progress, written back to the person's Stremio library --------------------------------
// The same fields Stremio's apps write (stremio-core: LibraryItem). Everything else about the
// item is kept as it was; a title not in the library yet is added as Stremio adds one that was
// only watched (removed, temp), so it shows in Continue without joining their library.
export function progressed(item, { meta, videoId, timeSec, durationSec, now = new Date(), finished = false }) {
  const base = item || {
    _id: meta.id, name: String(meta.name || ''), type: meta.type, poster: meta.poster || null, posterShape: meta.posterShape || 'poster',
    removed: true, temp: true, _ctime: now.toISOString(), behaviorHints: {},
    state: { lastWatched: null, timeWatched: 0, timeOffset: 0, overallTimeWatched: 0, timesWatched: 0, flaggedWatched: 0, duration: 0, video_id: null, watched: null, noNotif: false },
  };
  const st = { ...base.state };
  const ms = Math.max(0, Math.round(timeSec * 1000));
  st.lastWatched = now.toISOString();
  st.video_id = videoId || meta.id;
  if (durationSec > 0) st.duration = Math.round(durationSec * 1000);
  if (finished) { st.timeOffset = 0; st.timesWatched = (st.timesWatched || 0) + 1; if (!videoId) st.flaggedWatched = 1; }
  else st.timeOffset = ms;
  return { ...base, _mtime: now.toISOString(), state: st };
}
/** Marked watched or unwatched from a card: the place is forgotten, so the title leaves Continue (Stremio's own
 *  rule: something left partway). Watched also counts a film as seen, as finishing it does. An episode's own
 *  tick in Stremio's apps is kept in a field of the whole series, which is left as it was. */
export function marked(item, { watched, videoId, now = new Date() }) {
  const st = { ...item.state, timeOffset: 0 };
  if (watched) { st.timesWatched = (st.timesWatched || 0) + 1; if (!videoId) st.flaggedWatched = 1; }
  return { ...item, _mtime: now.toISOString(), state: st };
}
export async function setWatched(id, watched) {
  if (!signedIn()) throw bad('Sign in to Stremio to keep what you’ve watched.', 400);
  const { metaId, videoId } = parseId(id);
  const got = await call('datastoreGet', { collection: 'libraryItem', ids: [metaId], all: false });
  const item = (Array.isArray(got) ? got : []).find(x => x && x._id === metaId);
  if (!item || !item.state) return; // (never played here: nothing is kept about it)
  await call('datastorePut', { collection: 'libraryItem', changes: [marked(item, { watched, videoId })] });
  kept.delete(`${who.acct()}|library`);
  lastSave.delete(`${who.acct()}|${id}`);
}
const lastSave = new Map();
export async function progress(id, stateName, timeSec, durationSec) {
  const { type, metaId, videoId } = parseId(id);
  if (!signedIn()) return; // (add-ons added by link alone: there is no library to keep it in)
  const k = `${who.acct()}|${id}`;
  if (stateName === 'playing' && Date.now() - (lastSave.get(k) || 0) < 60e3) return;
  if (stateName === 'playing' && timeSec < 30) return; // (only once something has been watched)
  lastSave.set(k, Date.now());
  if (lastSave.size > 2000) lastSave.delete(lastSave.keys().next().value);
  const finished = stateName === 'stopped' && durationSec > 0 && timeSec > durationSec * 0.9;
  const [got, from] = await Promise.all([call('datastoreGet', { collection: 'libraryItem', ids: [metaId], all: false }), metaFrom(type, metaId).catch(() => ({ meta: { id: metaId, type, name: '' } }))]);
  const meta = from.own ? { ...from.meta, poster: null } : from.meta; // (a picture's address from an add-on added here can carry its link: not sent to Stremio)
  const item = (Array.isArray(got) ? got : []).find(x => x && x._id === metaId) || null;
  await call('datastorePut', { collection: 'libraryItem', changes: [progressed(item, { meta: { ...meta, type }, videoId, timeSec, durationSec, finished })] });
  kept.delete(`${who.acct()}|library`);
}

/** A friend who is switched off or declined: their sign-in here, and what is kept of it in memory, goes. */
export function forget(uid) {
  const m = who.keyOf(uid);
  config.dropKeys('stremio', m);
  for (const map of [pending, kept, manifests, accountDown, choices, groups, lastSave, relinked]) for (const k of [...map.keys()]) if (m(k)) map.delete(k);
}
