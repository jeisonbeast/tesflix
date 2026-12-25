// YouTube TV: live channels, the guide for the week ahead, what it picks for the person, and their library.
//
// Signed in the way its app on a TV signs in: the vehicle shows a code, the person approves it at google.com/device.
// That gives a token for YouTube TV's own app (it has its own identity, separate from YouTube's: the token of
// lib/youtube.js is refused here), and with it YouTube TV's data answers: the guide (a day an answer, a week in all),
// Home's shelves, the library. A person with no plan is told so and nothing is added.
//
// The video itself is protected and plays only in a browser signed in to Google: that part is the person's hidden
// Chrome on the server (lib/browser.js), as Netflix's is.
//
// Each answer is read by a small function that takes the answer and nothing else (identityOf, guideOf, homeOf,
// libraryOf, hasPlan): the tests cover those.
import * as config from './config.js';
import * as who from './who.js';
import * as notices from './notices.js';
import { refusedGrant } from './signins.js';

const UA = 'Mozilla/5.0 (ChromiumStylePlatform) Cobalt/Version'; // (what its TV app's own browser says it is)
const APP = 'https://www.youtube.com/tv/upg'; // the TV app's page: its identity and version are read from it
const YT = 'https://www.youtube.com';
const SCOPE = 'https://www.googleapis.com/auth/youtube'; // (asked for with "paid content" as YouTube's own sign-in does, Google answers restricted_client)
const fail = (message, status = 502, code) => Object.assign(new Error(message), { status, code });
const text = (t) => !t ? '' : typeof t === 'string' ? t : t.simpleText || (t.runs || []).map(r => r.text || '').join('') || '';
// A picture's address, the largest given. Only Google's own picture hosts are passed on.
const PIC = /^https:\/\/([a-z0-9-]+\.)*(ggpht\.com|googleusercontent\.com|ytimg\.com|gstatic\.com)\//i;
const pic = (t) => { const a = t && t.thumbnails; if (!Array.isArray(a) || !a.length) return ''; let u = String(a[a.length - 1].url || ''); if (u.startsWith('//')) u = `https:${u}`; return PIC.test(u) ? u : ''; };
const VIDEO = /^[A-Za-z0-9_-]{6,20}$/;

// ---- Whose it is (each person their own account) -------------------------------------------
const state = () => config.get().ytv || {};
const accountOf = (key) => (state().accounts || {})[key] || null;
function setAccount(key, acc) {
  const all = { ...(state().accounts || {}) };
  if (acc) all[key] = acc; else delete all[key];
  config.update({ ytv: { ...state(), accounts: all } });
  for (const k of [...kept.keys()]) if (k.startsWith(`${key}|`)) kept.delete(k);
}
export const signedIn = () => !!accountOf(who.acct());
/** Signed in and with something to watch: a plan. (For trying it on an account without one, which gets YouTube TV's
 *  20-minute preview: `YTV_NO_PLAN_OK=1`, or `"noPlanOk": true` under `ytv` in the config file.) */
const noPlanOk = () => process.env.YTV_NO_PLAN_OK === '1' || state().noPlanOk === true;
/** Does this server offer YouTube TV at all? (Switched off with YOUTUBETV=0.) */
export const on = () => process.env.YOUTUBETV !== '0';
export const enabled = () => { const a = accountOf(who.acct()); return on() && !!a && (a.plan === true || noPlanOk()); };
export const account = () => (accountOf(who.acct()) || {}).name || '';
export const plan = () => { const a = accountOf(who.acct()); return a ? a.plan === true : null; };
export function signOut() { pending.delete(who.acct()); setAccount(who.acct(), null); }
export function forget(uid) {
  const m = who.keyOf(uid);
  config.dropKeys('ytv', m);
  for (const map of [pending, kept]) for (const k of [...map.keys()]) if (m(k.split('|')[0])) map.delete(k);
}

// ---- The TV app's identity ----------------------------------------------------------------
/** What the TV app's page and its script say it is: {id, secret, name, ver, num}, or null when they don't. */
export function identityOf(html, js) {
  const m = /clientId:"(?<id>[0-9a-z.-]+\.apps\.googleusercontent\.com)",[^"]*?:"(?<secret>[^"]{8,80})"/.exec(String(js || ''));
  const h = String(html || '');
  const name = (/"INNERTUBE_CLIENT_NAME":"([A-Z0-9_]{3,40})"/.exec(h) || [])[1], ver = (/"INNERTUBE_CLIENT_VERSION":"([0-9A-Za-z._-]{1,40})"/.exec(h) || [])[1], num = (/"INNERTUBE_CONTEXT_CLIENT_NAME":([0-9]{1,4})/.exec(h) || [])[1];
  return m && name && ver && num ? { id: m.groups.id, secret: m.groups.secret, name, ver, num } : null;
}
/** The address of the TV app's script, from its page. */
export const scriptOf = (html) => { const m = /<script[^>]+src="([^"]+m=base)"/.exec(String(html || '')); if (!m) return ''; try { const u = new URL(m[1], YT); return u.origin === YT ? u.href : ''; } catch { return ''; } };
let ident = null, identAt = 0, identAsk = null;
async function identity() {
  if (ident && Date.now() - identAt < 6 * 3600e3) return ident;
  if (!identAsk) identAsk = (async () => {
    const get = async (url) => { const r = await fetch(url, { headers: { 'user-agent': UA, referer: `${YT}/tv`, 'accept-language': 'en-US' }, signal: AbortSignal.timeout(15000) }); if (!r.ok) throw fail(`YouTube TV’s app page answered ${r.status}`); return r.text(); };
    const html = await get(APP), src = scriptOf(html);
    if (!src) throw fail('YouTube TV’s app page has changed: its script wasn’t found');
    const got = identityOf(html, await get(src));
    if (!got) throw fail('YouTube TV’s app page has changed: its identity wasn’t found');
    ident = got; identAt = Date.now();
    return got;
  })().finally(() => { identAsk = null; });
  return identAsk;
}
const oauth = async (path, body) => {
  const r = await fetch(`${YT}/o/oauth2/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': UA }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
  return { status: r.status, j: await r.json().catch(() => ({})) };
};

// ---- Signing in: a code approved at google.com/device ---------------------------------------
const pending = new Map(); // person -> {device, code, url, every, until, last, state, message}
/** Ask Google for a code. {code, url} */
export async function startSignIn() {
  const key = who.acct(), was = pending.get(key);
  if (was && was.state === 'waiting' && Date.now() < was.until - 60e3) return { code: was.code, url: was.url };
  const id = await identity();
  const { j } = await oauth('device/code', { client_id: id.id, scope: SCOPE, device_id: crypto.randomUUID(), device_model: 'ytlr::' });
  if (!j.device_code || !j.user_code) throw fail(`Google didn’t give a code${j.error ? ` (${String(j.error).slice(0, 40)})` : ''}. Try again in a moment.`);
  const url = /^https:\/\/www\.google\.com\/device/.test(String(j.verification_url || '')) ? j.verification_url : 'https://www.google.com/device';
  pending.set(key, { device: j.device_code, code: j.user_code, url, every: Math.max(5, Number(j.interval) || 5) * 1000, until: Date.now() + (Number(j.expires_in) || 1800) * 1000, last: 0, state: 'waiting' });
  return { code: j.user_code, url };
}
/** How the sign-in is going: {state: 'none'|'waiting'|'done'|'error', plan, account, message}. Asks Google at most as often as it allows. */
export async function signInStatus() {
  const key = who.acct(), p = pending.get(key), done = () => ({ state: 'done', plan: plan(), account: account() });
  if (!p) return signedIn() ? done() : { state: 'none' };
  if (p.state === 'done') { pending.delete(key); return done(); }
  if (p.state !== 'waiting') return { state: p.state, message: p.message };
  if (Date.now() > p.until) { pending.delete(key); return { state: 'none' }; }
  if (Date.now() - p.last < p.every) return { state: 'waiting' };
  p.last = Date.now();
  try {
    const id = await identity();
    const { j } = await oauth('token', { client_id: id.id, client_secret: id.secret, code: p.device, grant_type: 'http://oauth.net/grant_type/device/1.0' });
    if (j.access_token) {
      setAccount(key, { token: j.access_token, refresh: j.refresh_token || '', until: Date.now() + (Number(j.expires_in) || 3000) * 1000, name: '', plan: null, planAt: 0 });
      await readPlan().catch(() => {});
      p.state = 'done';
      return done();
    }
    if (j.error && !/pending|slow_down/.test(String(j.error))) { p.state = 'error'; p.message = 'Google didn’t accept the sign-in. Start again.'; }
  } catch { /* a dropped connection: the next ask tries again */ }
  return { state: p.state, message: p.message };
}
// The token is renewed a few minutes before it runs out; if Google refuses the renewing one ("invalid_grant": revoked, the
// password changed), the person is signed out here and told. Any other refusal is the TV app's identity read wrong off its
// page (invalid_client, unauthorized_client): it is read again next time, and the sign-in kept. `force`: renewed now.
const renewing = new Map();
async function token(force = false) {
  const key = who.acct(), acc = accountOf(key);
  if (!acc) throw fail('Sign in to YouTube TV first', 401, 'YTV_SIGNED_OUT');
  if (!force && acc.token && Date.now() < (acc.until || 0) - 120e3) return acc.token;
  if (!renewing.has(key)) renewing.set(key, (async () => {
    const id = await identity();
    const { status, j } = await oauth('token', { client_id: id.id, client_secret: id.secret, refresh_token: acc.refresh, grant_type: 'refresh_token' });
    if (j.access_token) { setAccount(key, { ...accountOf(key), token: j.access_token, until: Date.now() + (Number(j.expires_in) || 3000) * 1000 }); return j.access_token; }
    if (refusedGrant(status, j)) { setAccount(key, null); notices.ended(key, 'ytv'); throw fail('YouTube TV signed you out.', 401, 'YTV_SIGNED_OUT'); }
    if (status === 400 || status === 401) ident = null; // (the identity is read off the TV app's page again next time)
    throw fail(`Google answered ${status}${j.error ? ` (${String(j.error).slice(0, 40)})` : ''} when renewing the YouTube TV sign-in`);
  })().finally(() => renewing.delete(key)));
  return renewing.get(key);
}
/** For lib/signins.js and the player: Google is asked to renew this person's sign-in now. Resolves true when it holds, false
 *  when Google ended it (cleared, the person told) or there is none; throws when Google couldn't be asked. */
export async function proveSignin() {
  if (!signedIn()) return false;
  try { await token(true); return true; }
  catch (err) { if (err.code === 'YTV_SIGNED_OUT') return false; throw err; }
}

// ---- Asking YouTube TV ----------------------------------------------------------------------
async function ask(path, body, { timeout = 30000 } = {}) {
  const id = await identity(), tok = await token();
  let r;
  try {
    r = await fetch(`${YT}/youtubei/v1/${path}?prettyPrint=false`, { method: 'POST', signal: AbortSignal.timeout(timeout),
      headers: { 'content-type': 'application/json', 'user-agent': UA, authorization: `Bearer ${tok}`, 'x-youtube-client-name': id.num, 'x-youtube-client-version': id.ver },
      body: JSON.stringify({ context: { client: { clientName: id.name, clientVersion: id.ver, hl: 'en', gl: 'US' } }, ...body }) });
  } catch (e) { throw fail(e && e.name === 'TimeoutError' ? 'YouTube TV took too long to answer' : 'Couldn’t reach YouTube TV'); }
  if (r.status === 401) { const key = who.acct(), a = accountOf(key); if (a) setAccount(key, { ...a, until: 0 }); throw fail('YouTube TV refused the sign-in just now. Try again.', 502); }
  if (!r.ok) throw fail(`YouTube TV answered ${r.status} to ${path}`);
  const j = await r.json().catch(() => null);
  if (!j) throw fail(`YouTube TV’s answer to ${path} couldn’t be read`);
  return j;
}
// What was read is kept a short while per person (the guide is five megabytes an answer).
const kept = new Map(); // `${person}|${what}` -> {at, v}
async function keptFor(what, ms, fn) {
  const k = `${who.acct()}|${what}`, had = kept.get(k);
  if (had && !who.fresh() && Date.now() - had.at < ms) return had.v;
  const v = await fn();
  kept.set(k, { at: Date.now(), v });
  if (kept.size > 80) for (const x of [...kept.keys()].slice(0, kept.size - 80)) kept.delete(x);
  return v;
}

// ---- The guide -------------------------------------------------------------------------------
const info = (a) => (a.infoPanel && a.infoPanel.epgInfoPanelRenderer) || {};
const line = (c) => { const items = c && c.unpluggedBadgedTextRenderer && c.unpluggedBadgedTextRenderer.items; if (!Array.isArray(items)) return ''; for (const i of items) { const t = i.unpluggedTextRenderer && text(i.unpluggedTextRenderer.text); if (t) return t; } return ''; };
const pagesIn = (j) => { const out = []; const walk = (v, d) => { if (!v || typeof v !== 'object' || d > 8) return; if (v.epgPaginationRenderer) { out.push(v.epgPaginationRenderer); return; } for (const k of Object.keys(v)) if (k !== 'headerRenderer') walk(v[k], d + 1); }; walk(j, 0); return out; };
/** One answer of the guide as TesFlix's: {begin, end, rows: [{id, name, logo, mark, play, airs: [{t, b, e, kind, about, pic, play, locked}]}]}.
 *  `play` is what to hand the player (empty for a programme that isn't on yet); `locked`: it needs more than the account has. */
export function guideOf(j) {
  const p = pagesIn(j)[0];
  if (!p || !Array.isArray(p.contents)) return { begin: 0, end: 0, rows: [] };
  const rows = [];
  for (const c of p.contents) {
    const r = c && c.epgRowRenderer, st = (r && r.station && r.station.epgStationRenderer) || {};
    if (!r || !Array.isArray(r.airings)) continue;
    const name = text(st.name) || text(st.callSign) || (((st.icon || {}).accessibility || {}).accessibilityData || {}).label || '';
    const airs = [];
    for (const x of r.airings) {
      const a = x && x.epgAiringRenderer; if (!a) continue;
      const b = Number(a.beginTimeMs), e = Number(a.endTimeMs), t = text(a.primaryText) || text(a.title);
      if (!t || !(e > b)) continue;
      const w = a.navigationEndpoint && a.navigationEndpoint.watchEndpoint, i = info(a);
      airs.push({ t: t.slice(0, 160), b, e, kind: line(i.tertiaryContainer).slice(0, 80), about: line(i.secondaryContainer).slice(0, 300), pic: pic(i.thumbnail) || pic(a.thumbnail), play: w && VIDEO.test(String(w.videoId || '')) ? w.videoId : '',
        locked: !!(a.navigationEndpoint && a.navigationEndpoint.unpluggedInitiateInlinePurchaseCommand) || undefined }); // (locked: the account's membership doesn't include it)
    }
    const id = String(st.stationId || r.stationId || name).slice(0, 40);
    if (!id || !airs.length) continue;
    const w = r.navigationEndpoint && r.navigationEndpoint.watchEndpoint;
    rows.push({ id, name: name.slice(0, 60), logo: pic(st.icon), mark: pic(st.secondaryIcon), play: w && VIDEO.test(String(w.videoId || '')) ? w.videoId : '', airs });
  }
  return { begin: Number(p.beginTimeMs) || 0, end: Number(p.endTimeMs) || 0, rows };
}
/** Does this guide answer come from an account with a plan? A channel the account's membership doesn't include has, in
 *  place of "play this", an offer to buy what it needs (YouTube TV's own page draws a lock on it). With no plan that was
 *  95 of the 237 channels with something on (2026-12-06). With a plan (the main one, seen 2026-12-07) the guide lists
 *  only the 143 channels the membership has, none locked. So: a plan when under a quarter are locked. YouTube TV's own
 *  web page says the same in `YTU_UAS_USER_HAS_BASE_PACKAGE`, read where a channel is played (lib/ytvplay.js). */
export function hasPlan(j) {
  let locked = 0, on = 0;
  for (const p of pagesIn(j)) for (const c of p.contents || []) {
    const a = (((c.epgRowRenderer || {}).airings || [])[0] || {}).epgAiringRenderer, n = a && a.navigationEndpoint;
    if (!n) continue;
    if (n.unpluggedInitiateInlinePurchaseCommand) { locked++; on++; } else if (n.watchEndpoint) on++;
  }
  return on > 0 && locked / on < 0.25;
}
const DAYS = 7, DAY = 864e5, HALF = 30 * 60e3; // (a week: as far ahead as YouTube TV's own guide goes)
// What the guide is asked for: a start and a length, as YouTube TV's own page asks (seen in its requests, 2026-12-06).
const span = (from) => ({ browseId: 'FEunplugged_epg', unpluggedBrowseOptions: { epgOptions: { maxAiringsPerStation: 60, initialEpgFetchStartTimeMs: String(from), initialEpgFetchDurationMs: DAY, maxDurationMs: String(DAYS * DAY) } } });
/** A day's answer cut to that day: a channel's list can run on past it. */
export function dayOf(g, from) { const to = from + DAY; return { begin: from, end: to, rows: g.rows.map(r => ({ ...r, airs: r.airs.filter(x => x.b < to && x.e > from) })).filter(r => r.airs.length) }; }
/** The guide for a day: 0 is from now (the last half hour), 1 the 24 hours after that, to 6. Each is its own answer, asked for when it is wanted. */
export async function guide(day = 0) {
  day = Math.max(0, Math.min(DAYS - 1, Number(day) | 0));
  const from = Math.floor(Date.now() / HALF) * HALF + day * DAY;
  return keptFor(`guide${day}@${from}`, day ? 30 * 60e3 : 3 * 60e3, async () => {
    const j = await ask('browse', span(from), { timeout: 45000 });
    if (!day) notePlan(hasPlan(j));
    return { day, days: DAYS, ...dayOf(guideOf(j), from) };
  });
}
function notePlan(has) { const key = who.acct(), a = accountOf(key); if (a && (a.plan !== has || Date.now() - (a.planAt || 0) > 6 * 3600e3)) { const all = { ...(state().accounts || {}) }; all[key] = { ...a, plan: has, planAt: Date.now() }; config.update({ ytv: { ...state(), accounts: all } }); } }
/** Read whether the account has a plan (the guide says), and its name. */
export async function readPlan() {
  await guide(0).finally(() => learnName()); // (reading the guide notes whether there is a plan; the name is asked for even when the guide fails)
  return plan();
}
async function learnName() {
  if (!account()) try { const n = nameOf(await ask('account/accounts_list', {})); const key = who.acct(), a = accountOf(key); if (n && a) { const all = { ...(state().accounts || {}) }; all[key] = { ...a, name: n }; config.update({ ytv: { ...state(), accounts: all } }); } } catch {}
}
/** The account's name, asked of Google now when it wasn't at the sign-in (Settings asks, showing a placeholder meanwhile). */
export async function whoIs() {
  if (signedIn() && !account()) await learnName();
  return account();
}
/** Google's id for the account an accounts list is of (the one in use, else the first). YouTube TV's own app keeps its sign-in under it (lib/ytvplay.js). */
export function gaiaOf(j) {
  const raw = JSON.stringify(j || {}), all = [...raw.matchAll(/"obfuscatedGaiaId":"([0-9]{10,30})"/g)].map(m => m[1]);
  const used = (raw.match(/"isSelected":true[^{}]*?"obfuscatedGaiaId":"([0-9]{10,30})"/) || raw.match(/"obfuscatedGaiaId":"([0-9]{10,30})"[^{}]*?"isSelected":true/) || [])[1];
  return used || all[0] || '';
}
/** What YouTube TV's own app needs to be signed in as this person: {refresh, gaia}; null when they aren't signed in. */
export async function credentials() {
  const key = who.acct();
  if (!accountOf(key)) return null;
  await token(); // (a sign-in Google has ended is found out here, and the person told)
  if (!accountOf(key).gaia) {
    const g = gaiaOf(await ask('account/accounts_list', {}));
    if (g) { const all = { ...(state().accounts || {}) }; all[key] = { ...accountOf(key), gaia: g }; config.update({ ytv: { ...state(), accounts: all } }); }
  }
  const a = accountOf(key);
  return a ? { refresh: a.refresh || '', gaia: a.gaia || '' } : null;
}
/** Whose account an accounts list is: its email when there is one, else its name. */
export function nameOf(j) {
  const raw = JSON.stringify(j || {});
  const email = (raw.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/) || [])[0];
  return email || (raw.match(/"account_?[nN]ame":\{[^}]*?"(?:text|simpleText)":"([^"]{1,80})"/) || [])[1] || '';
}

// ---- Home and the library ---------------------------------------------------------------------
const card = (v) => {
  const w = v.navigationEndpoint && v.navigationEndpoint.watchEndpoint, t = [text(v.primaryText), text(v.primaryTextSecondLine)].filter(Boolean).join(' · ') || text(v.episodeTitle) || text(v.title);
  if (!t) return null;
  const b = Number(v.startTimeSeconds) * 1000 || 0, e = Number(v.endTimeSeconds) * 1000 || 0, badge = v.badge && v.badge.unpluggedTextBadgeRenderer;
  return { t: t.slice(0, 160), sub: text(v.secondaryText).slice(0, 160), pic: pic(v.thumbnail), b, e, live: !!badge && badge.type === 'LIVE', play: w && VIDEO.test(String(w.videoId || '')) ? w.videoId : '',
    offer: !(v.navigationEndpoint && (v.navigationEndpoint.watchEndpoint || v.navigationEndpoint.browseEndpoint)) || undefined }; // (offer: it leads to nothing to watch and no page of its own; YouTube TV is selling it)
};
// A show, film or team on a shelf (not something on now: it has a page of its own on YouTube TV).
const shown = (b) => { const t = text(b.primaryText) || text(b.title); return t ? { t: t.slice(0, 160), sub: text(b.secondaryText).slice(0, 160), pic: pic(b.thumbnail), b: 0, e: 0, live: false, play: '' } : null; };
/** YouTube TV's own categories, as it offers them to this person (Shows, Movies, Sports, News… and some of their own):
 *  [{title, p}], `p` being what its page is asked for with. */
export function chipsOf(j) {
  const out = [], seen = new Set();
  const walk = (v, d) => {
    if (!v || typeof v !== 'object' || d > 14 || out.length >= 40) return;
    const c = v.unpluggedChipRenderer;
    if (c) { const e = (c.navigationEndpoint || {}).browseEndpoint || {}, t = text(c.title), p = String(e.params || ''); if (t && e.browseId === 'FEunplugged_chips' && CHIP.test(p) && !seen.has(p)) { seen.add(p); out.push({ title: t.slice(0, 40), p }); } return; }
    for (const k of Object.keys(v)) walk(v[k], d + 1);
  };
  walk(j, 0);
  return out;
}
const CHIP = /^[A-Za-z0-9_%=-]{1,200}$/;
/** Home's shelves: [{title, items: [{t, sub, pic, b, e, live, play}]}]. */
export function homeOf(j) {
  const out = [], secs = (((j || {}).contents || {}).sectionListRenderer || {}).contents;
  for (const s of Array.isArray(secs) ? secs : []) {
    const sh = s.unpluggedHomeShelfRenderer || s.shelfRenderer; if (!sh) continue;
    const list = ((sh.content || {}).horizontalListRenderer || {}).items || [];
    const items = list.map(i => (i.unpluggedGridVideoRenderer && card(i.unpluggedGridVideoRenderer)) || (i.unpluggedBrowseItemRenderer && shown(i.unpluggedBrowseItemRenderer))).filter(Boolean);
    if (items.length && items.every(i => i.offer)) continue; // (a shelf of things to buy, "Add to membership": not something to watch)
    if (items.length) out.push({ title: (text(sh.primaryText) || text(sh.title)).slice(0, 80), items: items.slice(0, 30) });
  }
  return out;
}
/** The library: {items: [{t, sub, pic, id, kind}], empty} (`empty`: YouTube TV's own words when there is nothing). */
export function libraryOf(j) {
  const items = []; let empty = '';
  const walk = (v, d) => {
    if (!v || typeof v !== 'object' || d > 14) return;
    if (v.unpluggedEmptyStateRenderer) { empty = empty || text(v.unpluggedEmptyStateRenderer.primaryText).slice(0, 120); return; }
    const b = v.unpluggedBrowseItemRenderer;
    if (b) { const t = text(b.primaryText) || text(b.title); const id = ((b.navigationEndpoint || {}).browseEndpoint || {}).browseId || ''; if (t) items.push({ t: t.slice(0, 160), sub: [text(b.secondaryText), line(b.quaternaryContainer)].filter(Boolean).join(' · ').slice(0, 160), pic: pic(b.thumbnail), id: /^[A-Za-z0-9_-]{4,60}$/.test(id) ? id : '', kind: /^[A-Z_]{2,20}$/.test(String(b.contentType || '')) ? b.contentType : '' }); return; }
    for (const k of Object.keys(v)) walk(v[k], d + 1);
  };
  walk((j || {}).contents, 0);
  return { items: items.slice(0, 200), empty };
}
export const home = () => keptFor('home', 3 * 60e3, async () => { const j = await ask('browse', { browseId: 'FEunplugged_home' }); return { rows: homeOf(j), chips: chipsOf(j) }; });
/** One of YouTube TV's categories: its shelves, and the narrower categories it offers under it. */
export function category(p) {
  p = String(p || '');
  if (!CHIP.test(p)) throw fail('Not a YouTube TV category', 400);
  return keptFor(`cat:${p}`, 3 * 60e3, async () => { const j = await ask('browse', { browseId: 'FEunplugged_chips', params: p }); return { rows: homeOf(j), chips: chipsOf(j) }; });
}
export const library = () => keptFor('library', 3 * 60e3, async () => libraryOf(await ask('browse', { browseId: 'FEunplugged_library' })));

/** What a channel or programme being played is called, from the guide held for this person: {title, channel, pic, b, e, next}, or null.
 *  `next`: what follows it on that channel, {t, b, e}, or null. */
export function titleOf(id, at = 0) {
  const mine = `${who.acct()}|guide`, now = at || Date.now(); // (`at`: what was on then, for someone watching behind live)
  for (const [k, had] of kept) {
    if (!k.startsWith(mine)) continue;
    for (const r of had.v.rows || []) {
      // (A channel has one id for whatever it is showing: what is on now is the programme, not the first one listed with that id.)
      const a = r.play === id || r.airs.some(x => x.play === id) ? r.airs.find(x => x.b <= now && x.e > now) || r.airs[0] : null;
      if (a) return { title: a.t, channel: r.name, pic: a.pic || '', b: a.b, e: a.e, next: nextAiring(r.airs, a) };
    }
  }
  return null;
}
/** The airing after `a` in a channel's airings (any order): the first to begin once it has begun, {t, b, e}; or null. */
export function nextAiring(airs, a) {
  let n = null;
  for (const x of airs || []) if (x && x !== a && x.b > a.b && x.e > x.b && (!n || x.b < n.b)) n = x;
  return n ? { t: n.t, b: n.b, e: n.e } : null;
}
/** For Diagnostics: a few words when it answers, an error saying what is wrong when it doesn't. */
export async function check() {
  const g = await guide(0);
  if (!g.rows.length) throw new Error('YouTube TV gave an empty guide');
  return `${g.rows.length} channels${account() ? `, signed in as ${account()}` : ''}`;
}
