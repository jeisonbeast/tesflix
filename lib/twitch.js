// Twitch: what's live, categories, search, a channel's past broadcasts, and following.
// It works without signing in: the lists are the ones Twitch's own site shows a visitor, and
// "Following" is the person's own Twitch follows, shown once they sign in (until 2026-12-01 a
// list kept here stood in for it).
// Signing in is the way a TV does it: a code typed at twitch.tv/activate on a phone. Then the
// person's own Twitch follows are listed too, and streams are asked for as them, so what
// their subscriptions or Turbo give (no ads there, subscriber-only streams) applies.
// The stream's address (HLS) is built from Twitch's own playback token; yt-dlp is the fallback.
//
// Ids: a channel's login ("somechannel") is its live stream; "v.<number>" is a past broadcast.
import { spawn } from 'node:child_process';
import * as config from './config.js';
import { settings } from './config.js';
import * as who from './who.js';
import * as notices from './notices.js';
import * as relay from './rangeproxy.js';
import { webUrl } from './netguard.js';

const GQL = 'https://gql.twitch.tv/gql';
const CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko'; // the one Twitch's website sends for visitors (yt-dlp uses it too)
const TV_ID = 'ue6666qo983tsx6so1t0vnawi233wa'; // Twitch's own TV app: the one whose sign-in is a code at twitch.tv/activate
const OAUTH = 'https://id.twitch.tv/oauth2';
const SCOPES = 'channel_read chat:read user_blocks_edit user_blocks_read user_follows_edit user_read';
const LOGIN = /^[a-z0-9_]{2,25}$/;
const VOD = /^v\.(\d{6,12})$/;
const bad = (msg, status = 404) => Object.assign(new Error(msg), { status });

const state = () => config.get().twitch || {};
// Twitch is each person's own choice (`ons[person]`), like every source someone signs in to
// themselves. Someone who has never chosen has it if the owner turned it on before 2026-12-01,
// when it was one switch for the whole server (`on`).
export const enabled = () => { const mine = (state().ons || {})[who.acct()]; return mine === undefined ? !!state().on : !!mine; };
export function setEnabled(on) { config.update({ twitch: { ...state(), ons: { ...(state().ons || {}), [who.acct()]: !!on } } }); }

// ---- Signing in (each person their own account) -------------------------------------------
const accountOf = (key) => (state().accounts || {})[key] || null;
function setAccount(key, acc) {
  const all = { ...(state().accounts || {}) };
  if (acc) all[key] = acc; else delete all[key];
  config.update({ twitch: { ...state(), accounts: all } });
  cache.clear();
}
export const signedIn = () => !!accountOf(who.acct());
export const account = () => (accountOf(who.acct()) || {}).name || '';
export function signOut() { pending.delete(who.acct()); setAccount(who.acct(), null); }
const form = (o) => new URLSearchParams(o).toString();
const post = (path, o) => fetch(`${OAUTH}/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form(o), signal: AbortSignal.timeout(12000) });

const pending = new Map(); // person -> {device, code, url, every, until, last, state, message}
/** Ask Twitch for a code to type at twitch.tv/activate. {code, url} */
export async function startSignIn() {
  const r = await post('device', { client_id: TV_ID, scopes: SCOPES });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j || !j.device_code) throw bad('Twitch didn’t give a code. Try again in a moment.', 502);
  pending.set(who.acct(), { device: j.device_code, code: j.user_code, url: `https://www.twitch.tv/activate?device-code=${encodeURIComponent(j.user_code)}`, every: Math.max(5, j.interval || 5) * 1000, until: Date.now() + (j.expires_in || 1800) * 1000, last: 0, state: 'waiting', message: '' });
  return { code: j.user_code, url: pending.get(who.acct()).url };
}
/** How the sign-in is going: {state: 'none'|'waiting'|'done'|'error', message}. Asks Twitch at most as often as it allows. */
export async function signInStatus() {
  const key = who.acct(), p = pending.get(key);
  if (!p) return { state: signedIn() ? 'done' : 'none' };
  if (p.state !== 'waiting') { if (p.state === 'done') pending.delete(key); return { state: p.state, message: p.message }; }
  if (Date.now() > p.until) { pending.delete(key); return { state: 'none' }; }
  if (Date.now() - p.last < p.every) return { state: 'waiting' };
  p.last = Date.now();
  try {
    const r = await post('token', { client_id: TV_ID, device_code: p.device, scopes: SCOPES, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' });
    const j = await r.json().catch(() => ({}));
    if (r.ok && j.access_token) {
      const acc = { token: j.access_token, refresh: j.refresh_token || '', name: '', login: '' };
      try { const me = await gqlAs(acc, 'query { currentUser { login displayName } }'); if (me.currentUser) { acc.login = me.currentUser.login; acc.name = me.currentUser.displayName || me.currentUser.login; } } catch {}
      setAccount(key, acc);
      p.state = 'done';
    } else if (!/pending|slow/i.test(String(j.message || ''))) { p.state = 'error'; p.message = 'Twitch didn’t accept the sign-in. Start again.'; }
  } catch { /* a dropped connection: the next ask tries again */ }
  return { state: p.state, message: p.message };
}
// A token Twitch refused is renewed once. Not renewed (no renewing token, or Twitch said no to it), Twitch is asked whether
// the token it has is still good: only its own "invalid access token" signs the person out here, and they are told. No
// answer from Twitch keeps the sign-in.
async function renew(key) {
  const acc = accountOf(key);
  if (!acc) return null;
  if (acc.refresh) {
    const r = await post('token', { client_id: TV_ID, grant_type: 'refresh_token', refresh_token: acc.refresh }).catch(() => null);
    if (!r) return acc; // (couldn't reach Twitch: keep the sign-in)
    const j = await r.json().catch(() => ({}));
    if (r.ok && j.access_token) { const next = { ...acc, token: j.access_token, refresh: j.refresh_token || acc.refresh }; setAccount(key, next); return next; }
    if (r.status !== 400 && r.status !== 401) return null; // (Twitch not itself just now: the sign-in is kept)
  }
  if (await tokenGood(acc.token) === false) { setAccount(key, null); notices.ended(key, 'twitch'); }
  return null;
}
/** Twitch's own word on a token: true (good), false (it says the token is invalid), null (no answer, or another). */
export async function tokenGood(token) {
  try {
    const r = await fetch(`${OAUTH}/validate`, { headers: { Authorization: `OAuth ${token}` }, signal: AbortSignal.timeout(12000) });
    return r.status === 200 ? true : r.status === 401 ? false : null;
  } catch { return null; }
}
/** For lib/signins.js: is this person's Twitch sign-in still good? (Twitch asks apps to check this way.) A token Twitch calls
 *  invalid is renewed, and the sign-in ended (cleared, the person told) only when it can't be; throws when Twitch didn't answer. */
export async function proveSignin() {
  const key = who.acct(), acc = accountOf(key);
  if (!acc) return;
  const good = await tokenGood(acc.token);
  if (good === null) throw bad('Twitch didn’t answer', 502);
  if (good === false) await renew(key);
}

// ---- Following (kept here, per person) -----------------------------------------------
export const follows = () => { const f = (state().follows || {})[who.acct()]; return Array.isArray(f) ? f : []; };
export function follow(login, on) {
  login = String(login || '').toLowerCase();
  if (!LOGIN.test(login)) throw bad('Not a Twitch channel', 400);
  const list = follows().filter(x => x !== login);
  if (on) list.unshift(login);
  const all = { ...(state().follows || {}) };
  if (list.length) all[who.acct()] = list.slice(0, 200); else delete all[who.acct()];
  config.update({ twitch: { ...state(), follows: all } });
}

// ---- Twitch's listings ------------------------------------------------------------------
const cache = new Map(); // key -> {at, v}; lists are asked for at most once a minute
async function ask(headers, query, variables) {
  const r = await fetch(GQL, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables }), signal: AbortSignal.timeout(12000) });
  const j = await r.json().catch(() => null);
  return { status: r.status, data: r.ok && j && j.data ? j.data : null };
}
const gqlAs = async (acc, query, variables = {}) => {
  const r = await ask({ 'Client-Id': TV_ID, Authorization: `OAuth ${acc.token}` }, query, variables);
  if (!r.data) throw bad('Twitch didn’t answer. Try again in a moment.', r.status === 401 ? 401 : 502);
  return r.data;
};
// Asked as the person when they're signed in (their follows, their subscriptions), else as a visitor.
async function gql(query, variables = {}, keepMs = 60e3) {
  const me = who.acct();
  let acc = accountOf(me);
  const key = (acc ? me : '') + '|' + query + JSON.stringify(variables);
  const hit = cache.get(key);
  if (keepMs && hit && !who.fresh() && Date.now() - hit.at < keepMs) return hit.v;
  let data = null;
  if (acc) {
    try { data = await gqlAs(acc, query, variables); }
    catch (e) { if (e.status === 401) { acc = await renew(me); if (acc) data = await gqlAs(acc, query, variables).catch(() => null); } }
  }
  if (!data) { // a visitor, or the signed-in ask failed: what any visitor is shown
    const r = await ask({ 'Client-Id': CLIENT_ID }, query, variables);
    if (!r.data) throw bad('Twitch didn’t answer. Try again in a moment.', 502);
    data = r.data;
  }
  if (cache.size > 300) cache.clear();
  if (keepMs) cache.set(key, { at: Date.now(), v: data });
  return data;
}
const STREAM = 'id title viewersCount previewImageURL(width: 640, height: 360) broadcaster { login displayName profileImageURL(width: 70) } game { name displayName }';
const USER_STREAM = 'login displayName profileImageURL(width: 150) stream { id title viewersCount previewImageURL(width: 640, height: 360) game { name displayName } }';
const pic = (u) => u ? `${u}?tc=1` : ''; // (the car adds &w=&h= to every picture address)
const count = (n) => n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)}K` : String(n || 0);
// A live stream as the car's cards want it.
function liveItem(s, user) {
  const b = user || s.broadcaster || {};
  if (!s || !b.login) return null;
  return { sk: 'twitch', id: b.login, type: 'video', live: true, title: s.title || b.displayName, channel: b.displayName || b.login, login: b.login,
    watching: count(s.viewersCount), game: (s.game && (s.game.displayName || s.game.name)) || '', thumb: pic(s.previewImageURL), art: pic(s.previewImageURL), avatar: b.profileImageURL || '' };
}
const edges = (x) => ((x && x.edges) || []).map(e => e.node || e.item).filter(Boolean);

/** The most watched live streams. */
export async function top() {
  const d = await gql(`query { streams(first: 30) { edges { node { ${STREAM} } } } }`);
  return edges(d.streams).map(s => liveItem(s)).filter(Boolean);
}
/** The most watched categories: [{name, title, watching, art}]. */
export async function categories() {
  const d = await gql('query { games(first: 48) { edges { node { name displayName viewersCount boxArtURL(width: 285, height: 380) } } } }', {}, 5 * 60e3);
  return edges(d.games).map(g => ({ name: g.name, title: g.displayName || g.name, watching: count(g.viewersCount), art: pic(g.boxArtURL) }));
}
/** What's live in one category. */
export async function category(name) {
  const d = await gql(`query($n: String!) { game(name: $n) { displayName streams(first: 30) { edges { node { ${STREAM} } } } } }`, { n: String(name).slice(0, 120) });
  if (!d.game) throw bad('That category isn’t on Twitch');
  return { title: d.game.displayName, items: edges(d.game.streams).map(s => liveItem(s)).filter(Boolean) };
}
/** Channels matching a search: [{login, name, avatar, live: item|null}], live ones first. */
export async function search(q) {
  const d = await gql(`query($q: String!) { searchFor(userQuery: $q, platform: "web", options: { targets: [{ index: CHANNEL }] }) { channels { edges { item { ... on User { ${USER_STREAM} } } } } } }`, { q: String(q).slice(0, 80) });
  const list = edges(d.searchFor && d.searchFor.channels).filter(u => u.login).map(chan);
  return [...list.filter(c => c.live), ...list.filter(c => !c.live)];
}
const chan = (u) => ({ login: u.login, name: u.displayName || u.login, avatar: u.profileImageURL || '', live: u.stream ? liveItem(u.stream, u) : null });
/** The channels this person follows on Twitch, live ones first. Signed out there are none:
 *  nothing is kept here to stand in for them (a page shows only what its name says). */
export async function following() {
  if (!signedIn()) return [];
  const d = await gql(`query { currentUser { follows(first: 100) { edges { node { ${USER_STREAM} } } } } }`);
  const got = edges(d.currentUser && d.currentUser.follows).filter(u => u.login).map(chan);
  return [...got.filter(c => c.live), ...got.filter(c => !c.live)];
}
/** One channel: whether it's live, and its past broadcasts. */
export async function channel(login) {
  login = String(login || '').toLowerCase();
  if (!LOGIN.test(login)) throw bad('Not a Twitch channel');
  const d = await gql(`query($l: String!) { user(login: $l) { ${USER_STREAM} description videos(first: 24, type: ARCHIVE, sort: TIME) { edges { node { id title lengthSeconds previewThumbnailURL(width: 640, height: 360) publishedAt } } } } }`, { l: login });
  if (!d.user) throw bad('That channel isn’t on Twitch');
  const c = chan(d.user);
  return { ...c, about: d.user.description || '', 
    videos: edges(d.user.videos).map(v => ({ sk: 'twitch', id: `v.${v.id}`, type: 'video', title: v.title, channel: c.name, duration: v.lengthSeconds || 0, thumb: pic(v.previewThumbnailURL), art: pic(v.previewThumbnailURL) })) };
}

// ---- Playing ------------------------------------------------------------------------------
function ytdlp(args) {
  const [cmd, ...pre] = settings.ytdlp;
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, [...pre, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    const out = []; let err = '';
    const t = setTimeout(() => p.kill('SIGKILL'), 45000);
    p.stdout.on('data', c => out.push(c));
    p.stderr.on('data', c => { err = (err + c).slice(-2000); });
    p.on('error', e => { clearTimeout(t); reject(e); });
    p.on('close', code => { clearTimeout(t); code === 0 ? resolve(Buffer.concat(out).toString()) : reject(Object.assign(new Error(/offline|not currently live/i.test(err) ? 'That channel isn’t live right now' : 'Twitch didn’t give that stream'), { status: /offline|not currently live/i.test(err) ? 404 : 502, raw: err })); });
  });
}
// The stream's address from Twitch's own playback token (asked as the person when signed in),
// then the tallest H.264 version that fits from the list Twitch answers with.
const PARAMS = 'params: { platform: "web", playerBackend: "mediaplayer", playerType: "site" }';
async function direct(id, vod, maxHeight) {
  const d = vod
    ? await gql(`query($v: ID!) { t: videoPlaybackAccessToken(id: $v, ${PARAMS}) { value signature } video(id: $v) { title lengthSeconds owner { displayName } } }`, { v: vod }, 0)
    : await gql(`query($l: String!) { t: streamPlaybackAccessToken(channelName: $l, ${PARAMS}) { value signature } user(login: $l) { displayName stream { title createdAt } } }`, { l: id }, 0);
  if (!d.t) throw bad('Twitch didn’t give that stream', 502);
  const q = new URLSearchParams({ sig: d.t.signature, token: d.t.value, allow_source: 'true', player: 'twitchweb', playlist_include_framerate: 'true', supported_codecs: 'avc1', p: String(Math.floor(Math.random() * 1e7)) });
  const r = await fetch(`https://usher.ttvnw.net/${vod ? `vod/${vod}` : `api/channel/hls/${id}`}.m3u8?${q}`, { signal: AbortSignal.timeout(12000) });
  if (!r.ok) throw bad(vod ? 'Twitch didn’t give that broadcast' : 'That channel isn’t live right now', r.status === 404 || r.status === 403 ? 404 : 502);
  const pick = pickVariant(await r.text(), maxHeight);
  if (!pick) throw bad('Twitch didn’t give that stream', 502);
  const live = !vod;
  return { id, live, title: live ? ((d.user && d.user.stream && d.user.stream.title) || id) : ((d.video && d.video.title) || id), channel: live ? ((d.user && d.user.displayName) || id) : ((d.video && d.video.owner && d.video.owner.displayName) || ''),
    began: live ? Date.parse((d.user && d.user.stream && d.user.stream.createdAt) || '') || 0 : 0, // (when the stream went live, ms)
    duration: live ? 0 : Number(d.video && d.video.lengthSeconds) || 0, thumb: live ? pic(`https://static-cdn.jtvnw.net/previews-ttv/live_user_${id}-640x360.jpg`) : '', video: { url: pick.url, headers: '', hls: true, codec: 'h264', height: pick.height, kbps: pick.kbps } };
}
/**
 * A past broadcast from `start` seconds in. ffmpeg can't jump inside Twitch's lists (it reads
 * every piece from the first), so it is handed a copy of the list that begins at the piece
 * holding that time. {url, start}: where to read it, and the time that piece begins at.
 */
export async function fromTime(listUrl, start) {
  if (!webUrl(listUrl)) throw bad('Twitch didn’t give that broadcast', 502);
  const r = await fetch(listUrl, { signal: AbortSignal.timeout(12000) });
  if (!r.ok) throw bad('Twitch didn’t give that broadcast', 502);
  const cut = cutList(await r.text(), listUrl, start);
  return { url: relay.registerText(cut.text), start: cut.start };
}
/** The list from the piece that holds `start`, every address made whole. {text, start} */
export function cutList(text, listUrl, start) {
  const whole = (u) => new URL(u, listUrl).href;
  const lines = String(text || '').split(/\r?\n/), out = [];
  let t = 0, began = null;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.startsWith('#EXTINF:')) {
      const d = parseFloat(l.slice(8)) || 0;
      let j = i + 1; while (j < lines.length && (!lines[j] || lines[j].startsWith('#'))) j++;
      if (t + d > start && lines[j]) { if (began === null) began = t; out.push(l, whole(lines[j].trim())); }
      t += d; i = j;
    } else if (l.startsWith('#EXT-X-MAP:')) out.push(l.replace(/URI="([^"]+)"/, (m, u) => `URI="${whole(u)}"`));
    else if (l.startsWith('#EXT-X-MEDIA-SEQUENCE') || l.startsWith('#EXT-X-TWITCH-')) continue;
    else if (l.startsWith('#')) out.push(l);
  }
  if (!out.includes('#EXT-X-ENDLIST')) out.push('#EXT-X-ENDLIST');
  return { text: out.join('\n') + '\n', start: began === null ? 0 : began };
}

/** From Twitch's list of versions: the tallest H.264 one no taller than maxHeight (else the smallest). {url, height, kbps} */
export function pickVariant(text, maxHeight) {
  const lines = String(text || '').split(/\r?\n/), out = [];
  for (let i = 0; i < lines.length - 1; i++) {
    if (!lines[i].startsWith('#EXT-X-STREAM-INF')) continue;
    const res = /RESOLUTION=\d+x(\d+)/.exec(lines[i]), bw = /BANDWIDTH=(\d+)/.exec(lines[i]);
    const url = lines.slice(i + 1).find(l => l && !l.startsWith('#'));
    if (res && url && /avc1/.test(lines[i])) out.push({ url: url.trim(), height: Number(res[1]), kbps: Math.round(Number(bw ? bw[1] : 0) / 1000) });
  }
  out.sort((a, b) => b.height - a.height || b.kbps - a.kbps);
  return out.find(v => v.height <= maxHeight) || out[out.length - 1] || null;
}

const resolved = new Map(); // `${person}:${id}:${h}` -> {at, info}; a live stream's address is good for a few minutes
/** The stream's address and what it is, at most `maxHeight` tall. */
export async function resolve(id, maxHeight = 1080) {
  id = String(id || '');
  const vod = VOD.exec(id);
  if (!vod && !LOGIN.test(id)) throw bad('Not on Twitch');
  const key = `${signedIn() ? who.acct() : ''}:${id}:${maxHeight}`, hit = resolved.get(key);
  if (hit && Date.now() - hit.at < (vod ? 30 : 4) * 60e3) return hit.info;
  const keep = (info) => {
    // (A stream's address is Twitch's own, on the internet: one that names a home network or isn't a web address is not played.)
    if (info && info.video && !webUrl(info.video.url)) throw bad('Twitch didn’t give a stream that can play here.', 502);
    if (resolved.size > 100) resolved.delete(resolved.keys().next().value); resolved.set(key, { at: Date.now(), info }); return info;
  };
  try { return keep(await direct(id, vod && vod[1], maxHeight)); }
  catch (e) { if (e.status === 404 || signedIn()) throw e; } // (signed in: yt-dlp would ask as a visitor and lose what the account gives)
  const H = maxHeight;
  const raw = await ytdlp(['--no-warnings', '--no-playlist', '-J', '-f', `b[vcodec^=avc1][height<=${H}]/b[height<=${H}]/b`, vod ? `https://www.twitch.tv/videos/${vod[1]}` : `https://www.twitch.tv/${id}`]);
  const d = JSON.parse(raw), f = (d.requested_formats || [d])[0];
  const live = !vod && d.is_live !== false;
  const info = {
    id, live, title: (live ? d.description : d.title) || d.title || id, channel: d.uploader || d.channel || d.uploader_id || '', duration: live ? 0 : Number(d.duration) || 0,
    began: live ? Number(d.timestamp) * 1000 || 0 : 0, // (yt-dlp gives a live stream's start as its `timestamp`)
    thumb: pic(d.thumbnail || ''),
    video: { url: f.url, headers: Object.entries(f.http_headers || {}).map(([k, v]) => `${k}: ${v}\r\n`).join(''), hls: true, codec: String(f.vcodec || '').startsWith('avc1') ? 'h264' : (f.vcodec || 'h264'), height: f.height || 0, kbps: Math.round(f.tbr || 0) },
  };
  return keep(info);
}

/** A stream's address was refused (the stream route): what is kept for it goes, for this person, so it is asked for again. */
export function drop(id) { const pre = `${signedIn() ? who.acct() : ''}:${String(id || '')}:`; for (const k of [...resolved.keys()]) if (k.startsWith(pre)) resolved.delete(k); }
/** A friend who is switched off or declined: their sign-in here, and what is kept of it in memory, goes. */
export function forget(uid) {
  const m = who.keyOf(uid);
  config.dropKeys('twitch', m);
  for (const map of [pending, cache, resolved]) for (const k of [...map.keys()]) if (m(k)) map.delete(k);
}
