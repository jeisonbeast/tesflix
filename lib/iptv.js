// IPTV: Xtream Codes logins, M3U playlists and single stream links, with a programme guide from
// Xtream's short EPG or an XMLTV link. The lineup is loaded when the source
// is added and when you tap Refresh (never on a timer), and kept on disk.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { settings } from './config.js';
import { guardedFetch, readCapped, LOCAL } from './netguard.js';
import { isFinished } from '../public/finished.js';

// The most that is read of one answer: a provider's whole lineup can be large, but not without end.
const MAX_LIST = 64 * 1024 * 1024, MAX_SMALL = 2 * 1024 * 1024;

// The owner's addresses may be on the home network; anyone else's must be on the internet (lib/netguard.js).
// Every fetch here says which, and one that doesn't say is treated as not the owner's.
export const lanOk = (src) => !!src && (!src.uid || src.uid === 'owner');

const UA = 'TesFlix/0.2';
const hash = (s) => crypto.createHash('sha1').update(String(s)).digest('base64url').slice(0, 12);
const VIDEO_EXT = /\.(mp4|mkv|avi|mov|m4v|webm|ts)(\?|$)/i;

async function getText(url, { timeout = 60000, lan = false } = {}) {
  const r = await guardedFetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(timeout), lan }).catch((err) => {
    if (err && (err.code === LOCAL || err.status)) throw err; // (said already)
    const late = !!err && (err.name === 'TimeoutError' || (!!err.cause && err.cause.name === 'TimeoutError'));
    // No answer at all: said as a 504 when the wait ran out. Never the address: a provider's carries its login.
    throw Object.assign(new Error(late ? 'The provider didn’t answer in time. Try again.' : 'The provider couldn’t be reached. Try again.'),
      { status: late ? 504 : 502, raw: late ? `The provider didn’t answer in ${timeout / 1000} s` : `The provider couldn’t be reached: ${(err && err.cause && err.cause.code) || (err && err.code) || (err && err.name) || 'failed'}` });
  });
  if (!r.ok) { console.warn(`IPTV provider answered ${r.status}`); throw Object.assign(new Error('The provider didn’t answer. Try again.'), { status: 502, upstream: r.status }); }
  const buf = await readCapped(r, MAX_LIST);
  return (buf[0] === 0x1f && buf[1] === 0x8b ? zlib.gunzipSync(buf, { maxOutputLength: MAX_LIST }) : buf).toString('utf8');
}
async function getJson(url, opts) {
  const t = await getText(url, opts);
  try { return JSON.parse(t); } catch { throw Object.assign(new Error('The provider sent something that isn’t a valid answer'), { status: 502 }); }
}

export function normalizeServer(url) {
  let u = String(url || '').trim();
  if (!u) throw Object.assign(new Error('Enter the server address'), { status: 400 });
  if (!/^https?:\/\//i.test(u)) u = 'http://' + u;
  const p = new URL(u);
  return (p.origin + p.pathname.replace(/\/(player_api\.php|get\.php)?$/, '')).replace(/\/+$/, '');
}

// ---- Xtream ------------------------------------------------------------------

const xq = (src, params = {}) => `${src.server}/player_api.php?` + new URLSearchParams({ username: src.username, password: src.password, ...params });

export async function xtreamVerify(server, username, password, lan = false) {
  let j;
  try { j = await getJson(xq({ server, username, password }), { timeout: 15000, lan }); }
  catch (e) { throw Object.assign(new Error(e.upstream || e.code === LOCAL ? e.message : `Couldn’t reach ${server}. Check the address.`), { status: 400 }); }
  const u = j && j.user_info;
  if (!u || Number(u.auth) !== 1) throw Object.assign(new Error('The provider didn’t accept that username and password.'), { status: 400 });
  if (u.status && u.status !== 'Active') throw Object.assign(new Error(`The provider says this login is ${String(u.status).toLowerCase()}.`), { status: 400 });
  return { name: (j.server_info && j.server_info.url) || new URL(server).hostname, expires: Number(u.exp_date) || 0, maxConnections: Number(u.max_connections) || 0 };
}

/** An Xtream provider's answer saying the login isn't taken: {user_info: {auth: 0}} where a list should be. */
export const refusedLogin = (j) => !!j && !Array.isArray(j) && typeof j === 'object' && !!j.user_info && Number(j.user_info.auth) === 0;
async function xtreamLoad(src) {
  const o = { lan: lanOk(src) };
  const [lc, ls, vc, vs, sc, ss] = await Promise.all([
    getJson(xq(src, { action: 'get_live_categories' }), o),
    getJson(xq(src, { action: 'get_live_streams' }), o),
    getJson(xq(src, { action: 'get_vod_categories' }), o).catch(() => []),
    getJson(xq(src, { action: 'get_vod_streams' }), o).catch(() => []),
    getJson(xq(src, { action: 'get_series_categories' }), o).catch(() => []),
    getJson(xq(src, { action: 'get_series' }), o).catch(() => []),
  ]);
  // (A login the provider no longer takes is answered with {user_info: {auth: 0}} in place of a list: said so, and the
  //  lineup kept here stays, rather than being replaced by an empty one.)
  if ([lc, ls].some(refusedLogin)) throw Object.assign(new Error('Your provider no longer takes this login. Connect it again.'), { status: 401, code: 'SOURCE_AUTH' });
  const names = (cats) => new Map((Array.isArray(cats) ? cats : []).map(c => [String(c.category_id), c.category_name]));
  const lcn = names(lc), vcn = names(vc), scn = names(sc);
  const arr = (x) => Array.isArray(x) ? x : [];
  return {
    live: arr(ls).map(s => ({ id: String(s.stream_id), name: s.name, logo: s.stream_icon || null, group: lcn.get(String(s.category_id)) || 'Other', epg: s.epg_channel_id || null, num: Number(s.num) || 0 })),
    vod: arr(vs).map(s => ({ id: String(s.stream_id), name: s.name, logo: s.stream_icon || null, group: vcn.get(String(s.category_id)) || 'Other', ext: s.container_extension || 'mp4', year: Number(String(s.year || s.releaseDate || '').slice(0, 4)) || undefined, added: Number(s.added) || 0 })),
    series: arr(ss).map(s => ({ id: String(s.series_id), name: s.name, logo: s.cover || null, group: scn.get(String(s.category_id)) || 'Other', year: Number(String(s.releaseDate || s.year || '').slice(0, 4)) || undefined, added: Number(s.last_modified) || 0 })),
  };
}

// ---- M3U ---------------------------------------------------------------------

// Public lists mark channels that aren't on all day, or only play in their own country.
const PART_TIME = /\[(Not 24\/7|Geo-blocked)\]/i;
// "2GB (1080p)" -> "2GB": the picture size isn't part of the name.
const cleanName = (n) => String(n).replace(/\s*\((?:\d{3,4}[pi]|4K|UHD|HD|SD)\)/gi, '').replace(/\s*\[(?:Not 24\/7|Geo-blocked)\]/gi, '').replace(/\s{2,}/g, ' ').trim();

// One stream's own list (its picture sizes, or its pieces), not a list of channels.
export const isStreamList = (text) => /^#EXT-X-(STREAM-INF|TARGETDURATION|MEDIA-SEQUENCE|MEDIA:)/m.test(String(text));

// A channel may ask to be fetched with a Referer or as a named browser: on its line (http-referrer="…") or on the
// line after (#EXTVLCOPT:http-referrer=…). Kept as request-header lines, as ffmpeg takes them.
const HDR = { 'http-referrer': 'Referer', 'http-referer': 'Referer', 'http-user-agent': 'User-Agent', 'http-origin': 'Origin' };
const hdrLine = (key, value) => {
  const name = HDR[String(key).toLowerCase()], v = String(value || '').trim();
  return name && v && v.length <= 400 && !/[\r\n\0]/.test(v) ? `${name}: ${v}\r\n` : '';
};
/** Those lines as an object, for our own fetch. */
export const headerObj = (lines) => Object.fromEntries(String(lines || '').split('\r\n').filter(Boolean).map(l => [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 1).trim()]));

export function parseM3u(text) {
  const lines = String(text).split(/\r?\n/);
  if (!/^#EXTM3U/.test((lines[0] || '').replace(/^﻿/, ''))) throw Object.assign(new Error('That link isn’t an M3U playlist'), { status: 400 });
  if (isStreamList(text)) throw Object.assign(new Error('That link is one stream, not a playlist'), { status: 400, code: 'IS_STREAM' });
  const head = lines[0];
  const guide = (head.match(/(?:x-tvg-url|url-tvg)="([^"]+)"/) || [])[1] || null;
  const live = [], vod = [];
  let info = null;
  for (const raw of lines.slice(1)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#EXTINF')) {
      const attr = (k) => (line.match(new RegExp(`${k}="([^"]*)"`)) || [])[1] || '';
      // The name follows the first comma after the duration and the quoted attributes
      // (attributes can contain commas, and so can names).
      const rest = line.replace(/^#EXTINF:\s*-?[\d.]+/, '').replace(/\s*[\w-]+="[^"]*"/g, '');
      const comma = rest.indexOf(',');
      const name = (comma >= 0 ? rest.slice(comma + 1) : '').trim() || attr('tvg-name');
      // Public lists tag a channel with several categories ("News;Business"): it shows under each.
      const groups = attr('group-title').split(';').map(g => g.trim()).filter(Boolean);
      info = { name: cleanName(name), logo: attr('tvg-logo') || null, group: groups[0] || 'Other', groups: groups.length ? groups : ['Other'], epg: attr('tvg-id') || null, num: Number(attr('tvg-chno')) || 0, skip: PART_TIME.test(name) };
      const h = Object.keys(HDR).map(k => hdrLine(k, attr(k))).join('');
      if (h) info.headers = h;
    } else if (line.startsWith('#EXTVLCOPT:') && info) {
      const eq = line.indexOf('=');
      const h = eq > 0 ? hdrLine(line.slice(11, eq).trim(), line.slice(eq + 1)) : '';
      if (h && !(info.headers || '').toLowerCase().includes(h.slice(0, h.indexOf(':') + 1).toLowerCase())) info.headers = (info.headers || '') + h; // (the channel's own line wins)
    } else if (line.startsWith('#EXTGRP:') && info) {
      info.group = line.slice(8).trim() || info.group;
      info.groups = [info.group];
    } else if (!line.startsWith('#')) {
      if (!info) info = { name: line.split('/').pop(), logo: null, group: 'Other', groups: ['Other'], epg: null, num: 0 };
      if (info.skip) { info = null; continue; } // part-time or blocked outside its country: leave it out
      if (!/^https?:\/\//i.test(line)) { info = null; continue; } // only web links: never a file path or another protocol
      delete info.skip;
      const entry = { ...info, id: hash(line), url: line };
      // Provider playlists mix films in with channels; files go to Movies.
      if (/\/(movie|series)\//.test(line) || (VIDEO_EXT.test(line) && !/\.ts(\?|$)/i.test(line))) vod.push({ ...entry, ext: (line.match(VIDEO_EXT) || [])[1] });
      else live.push(entry);
      info = null;
    }
  }
  return { live, vod, series: [], guide };
}

// ---- Stream links ------------------------------------------------------------

export const STREAMS_GROUP = 'My streams';
export const streamId = (url) => hash(url);
// A stream with no name given is called by where it comes from.
export function streamName(url, given) {
  const n = String(given || '').trim().slice(0, 60);
  if (n) return n;
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return 'Stream'; }
}

// The start of what a link returns. A stream never ends, so only the first part is read.
export async function peek(url, lan = false) {
  const host = (() => { try { return new URL(url).host; } catch { return 'that address'; } })();
  let r;
  try { r = await guardedFetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15000), lan }); }
  catch (e) { if (e.code === LOCAL) throw e; throw Object.assign(new Error(`Couldn’t reach ${host}. Check the link.`), { status: 400 }); }
  if (!r.ok) {
    if (r.body) r.body.cancel().catch(() => {});
    throw Object.assign(new Error(`${host} answered ${r.status}. Check the link.`), { status: 400 });
  }
  const parts = [];
  let n = 0;
  const reader = r.body.getReader();
  try {
    while (n < 65536) { const { value, done } = await reader.read(); if (done) break; parts.push(value); n += value.length; }
  } catch {} finally { reader.cancel().catch(() => {}); }
  return { type: r.headers.get('content-type') || '', bytes: Buffer.concat(parts) };
}

// What a link gives: 'stream' (one channel), 'list' (a playlist of channels), or null (a web page, or nothing that plays).
export function linkKind({ type = '', bytes }) {
  const b = bytes || Buffer.alloc(0);
  if (b[0] === 0x1f && b[1] === 0x8b) return 'list'; // (a zipped playlist)
  const text = b.toString('utf8').replace(/^\uFEFF/, '');
  if (/^#EXTM3U/.test(text)) return isStreamList(text) ? 'stream' : /^#EXTINF/m.test(text) ? 'list' : null;
  if (b[0] === 0x47 && (b.length < 189 || b[188] === 0x47)) return 'stream'; // (MPEG-TS, as a provider sends a channel)
  if (/^\s*</.test(text) || /html|json|xml|text\/plain/i.test(type)) return null;
  return /^(video|audio)\/|mpegurl|octet-stream/i.test(type) ? 'stream' : null;
}

// The lineup of a person's stream links: each one a channel, in one group.
const streamsLineup = (src) => ({
  live: (src.streams || []).map(s => ({ id: s.id, name: s.name, logo: null, group: STREAMS_GROUP, groups: [STREAMS_GROUP], epg: null, num: 0, url: s.url })),
  vod: [], series: [], guide: null,
});

// ---- XMLTV guide -------------------------------------------------------------

function xmltvTime(s) {
  const m = String(s).match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?\s*([+-]\d{4})?/);
  if (!m) return NaN;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
  if (!m[7]) return t;
  const sign = m[7][0] === '-' ? -1 : 1;
  return t - sign * (Number(m[7].slice(1, 3)) * 60 + Number(m[7].slice(3, 5))) * 60000;
}
const unxml = (s) => String(s).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&amp;/g, '&');

// What the guide says under a programme's name, where the file has it: its season and episode (xmltv_ns counts from 0,
// "4.11.0/1" is S5 E12; or as shown on screen, "S05E12") and whether this airing is its first (<new/>).
function xmltvMore(block) {
  const more = {};
  const ns = (block.match(/<episode-num[^>]*system="xmltv_ns"[^>]*>([^<]*)<\/episode-num>/) || [])[1];
  const on = ns === undefined ? block.match(/<episode-num[^>]*>\s*S(\d{1,4})\s*E(\d{1,5})\s*<\/episode-num>/i) : null;
  const [s, e] = ns !== undefined ? ns.split('.').map(x => parseInt(String(x).split('/')[0], 10) + 1) : on ? [Number(on[1]), Number(on[2])] : [];
  if (s > 0) more.season = s;
  if (e > 0) more.episode = e;
  if (/<new\s*\/>|<new>\s*<\/new>/.test(block)) more.premiere = true;
  return more;
}

// Keeps programmes from an hour ago to `hours` ahead for the channels we
// have, reading the file as it downloads (guides can be hundreds of MB).
export function xmltvParser(wanted, { now = Date.now(), hours = 12 } = {}) {
  const from = now - 3600e3, to = now + hours * 3600e3;
  const out = new Map();
  let buf = '';
  const take = (chunk) => {
    buf += chunk;
    let end;
    while ((end = buf.indexOf('</programme>')) >= 0) {
      const start = buf.lastIndexOf('<programme', end);
      const block = buf.slice(start, end);
      buf = buf.slice(end + 12);
      if (start < 0) continue;
      const ch = (block.match(/channel="([^"]*)"/) || [])[1];
      if (!ch || (wanted && !wanted.has(ch))) continue;
      const s = xmltvTime((block.match(/start="([^"]*)"/) || [])[1]);
      const e = xmltvTime((block.match(/stop="([^"]*)"/) || [])[1]);
      if (!(e > from && s < to)) continue;
      const title = unxml((block.match(/<title[^>]*>([\s\S]*?)<\/title>/) || [])[1] || '').trim();
      if (!out.has(ch)) out.set(ch, []);
      out.get(ch).push({ start: s, stop: e, title, ...xmltvMore(block) });
    }
    if (buf.length > 1e6 && buf.indexOf('<programme') < 0) buf = buf.slice(-2000);
  };
  const done = () => { for (const l of out.values()) l.sort((a, b) => a.start - b.start); return out; };
  return { take, done };
}

async function loadXmltv(url, wanted, lan = false) {
  const r = await guardedFetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(300000), lan });
  if (!r.ok) throw new Error(`guide answered ${r.status}`);
  const p = xmltvParser(wanted);
  let stream = r.body;
  const gz = /\.gz(\?|$)/i.test(url) || /gzip/.test(r.headers.get('content-type') || '');
  if (gz) stream = stream.pipeThrough(new DecompressionStream('gzip'));
  const reader = stream.pipeThrough(new TextDecoderStream()).getReader();
  for (;;) { const { value, done } = await reader.read(); if (done) break; p.take(value); }
  return p.done();
}

// ---- Lineup cache ------------------------------------------------------------

const lineups = new Map(); // source id -> lineup
const guides = new Map();  // source id -> {at, map, loading}
const allowedImages = new Map(); // source id -> Set(url)

const lineupFile = (id) => path.join(settings.configDir, 'iptv', `${id}.json`);

function index(src, l) {
  l.liveById = new Map(l.live.map(c => [c.id, c]));
  l.vodById = new Map(l.vod.map(c => [c.id, c]));
  l.seriesById = new Map(l.series.map(c => [c.id, c]));
  const imgs = new Set();
  for (const x of [...l.live, ...l.vod, ...l.series]) if (x.logo) imgs.add(x.logo);
  allowedImages.set(src.id, imgs);
  lineups.set(src.id, l);
  return l;
}

export async function refresh(src) {
  const l = src.kind === 'streams' ? streamsLineup(src) : src.kind === 'xtream' ? await xtreamLoad(src) : parseM3u(await getText(src.url, { timeout: 120000, lan: lanOk(src) }));
  if (src.kind === 'm3u' && !src.guide && l.guide) src.guideFromPlaylist = l.guide;
  l.loadedAt = Date.now();
  fs.mkdirSync(path.dirname(lineupFile(src.id)), { recursive: true });
  fs.writeFileSync(lineupFile(src.id), JSON.stringify({ loadedAt: l.loadedAt, live: l.live, vod: l.vod, series: l.series, guide: l.guide || null }));
  guides.delete(src.id);
  return index(src, l);
}

export async function lineup(src) {
  if (lineups.has(src.id)) return lineups.get(src.id);
  try { return index(src, JSON.parse(fs.readFileSync(lineupFile(src.id), 'utf8'))); }
  catch { return refresh(src); }
}

export function forget(src) {
  lineups.delete(src.id); guides.delete(src.id); allowedImages.delete(src.id);
  try { fs.unlinkSync(lineupFile(src.id)); } catch {}
}

export async function summary(src) {
  const l = await lineup(src);
  return { channels: l.live.length, movies: l.vod.length, series: l.series.length, loadedAt: l.loadedAt };
}

// ---- Guide (now / next) ----------------------------------------------------------

const b64 = (s) => { try { return Buffer.from(String(s || ''), 'base64').toString('utf8'); } catch { return ''; } };
const shortEpg = new Map(); // `${src}:${stream}` -> {at, list}

async function xtreamNowNext(src, ids) {
  const now = Date.now();
  const need = ids.filter(id => { const h = shortEpg.get(`${src.id}:${id}`); return !h || now - h.at > 15 * 60e3; });
  let i = 0;
  const worker = async () => {
    while (i < need.length) {
      const id = need[i++];
      try {
        const j = await getJson(xq(src, { action: 'get_short_epg', stream_id: id, limit: '3' }), { timeout: 8000, lan: lanOk(src) });
        const list = (j.epg_listings || []).map(e => ({ start: Number(e.start_timestamp) * 1000, stop: Number(e.stop_timestamp) * 1000, title: b64(e.title) }));
        shortEpg.set(`${src.id}:${id}`, { at: now, list });
      } catch { shortEpg.set(`${src.id}:${id}`, { at: now, list: [] }); }
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  return new Map(ids.map(id => [id, (shortEpg.get(`${src.id}:${id}`) || {}).list || []]));
}

async function xmltvFor(src, l) {
  const url = src.guide || src.guideFromPlaylist || l.guide || (src.kind === 'xtream' ? null : null);
  if (!url) return null;
  const g = guides.get(src.id);
  if (g && (g.loading || Date.now() - g.at < 6 * 3600e3)) return g.loading ? (g.map || null) : g.map;
  const entry = { at: Date.now(), map: g && g.map, loading: true };
  guides.set(src.id, entry);
  const wanted = new Set(l.live.map(c => c.epg).filter(Boolean));
  loadXmltv(url, wanted, lanOk(src)).then(map => { entry.map = map; entry.at = Date.now(); })
    .catch(e => { console.warn(`guide for ${src.name}: ${e.message}`); entry.at = Date.now() - 6 * 3600e3 + 5 * 60e3; }) // (asked again in five minutes)
    .finally(() => { entry.loading = false; });
  return entry.map || null; // first load happens in the background
}

/** The programme on at a moment and the one after it, from a guide list in order: {now, next} (either may be missing). */
export function nowNext(list, now = Date.now()) {
  if (!list || !list.length) return {};
  const i = list.findIndex(p => p.start <= now && p.stop > now);
  if (i < 0) { const n = list.find(p => p.start > now); return n ? { next: n } : {}; }
  return { now: list[i], next: list[i + 1] };
}

// Each channel's guide list ({start, stop, title}, in order): the XMLTV file when there is one, else Xtream's short guide
// (each kept 15 minutes, xtreamNowNext). Nothing is fetched here that the Live TV list wouldn't fetch.
async function guideLists(src, l, list) {
  const xml = await xmltvFor(src, l);
  if (xml) return new Map(list.map(c => [c.id, c.epg ? xml.get(c.epg) : null]));
  if (src.kind === 'xtream') return xtreamNowNext(src, list.slice(0, 80).map(c => c.id));
  return new Map();
}

/** A guide list as the Live TV page's grid draws it: the programmes that overlap [from, to), each {b, e, t} and, where
 *  the guide says them, `se` and `ep` (season and episode), `y` (a film's year) and `nw` (its first airing). */
export function airsOf(list, from, to) {
  const out = [];
  for (const p of list || []) {
    if (!(p && p.stop > p.start && p.stop > from && p.start < to)) continue;
    const a = { b: p.start, e: p.stop, t: String(p.title || '').slice(0, 120) };
    if (p.season !== undefined) a.se = p.season;
    if (p.episode !== undefined) a.ep = p.episode;
    if (p.year) a.y = p.year;
    if (p.premiere) a.nw = 1;
    out.push(a);
  }
  return out;
}

/** What is on at a moment (ms) in one channel's guide list: {title, prog: {b, e}, next: {t, b, e} or null}, or null
 *  when nothing is known to be on then. (`next.e` is left out when the guide gives the next programme no end.) */
export function guideAt(list, at) {
  const { now: a, next: n } = nowNext(list, at);
  if (!a || !(a.stop > a.start)) return null;
  return { title: String(a.title || ''), prog: { b: a.start, e: a.stop }, next: n ? { t: String(n.title || ''), b: n.start, ...(n.stop > n.start ? { e: n.stop } : {}) } : null };
}

/** What is on a live channel at a moment (ms), from the guide the Live TV list reads (guideAt), or null. */
export async function programmeAt(src, channelId, at = Date.now()) {
  const l = await lineup(src), c = l.liveById.get(channelId);
  if (!c) return null;
  return guideAt((await guideLists(src, l, [c])).get(c.id), at);
}

// ---- What the car asks for ---------------------------------------------------------

// A provider its owner shares with only some of its channel groups (`onlyGroups`, on the copy of the source a person is
// given: lib/sources.js). For that person a channel in none of those groups isn't there at all: not listed, not found,
// not played. Nor are the provider's films and series: the share is of live channels.
const shareOf = (src) => (Array.isArray(src.onlyGroups) ? new Set(src.onlyGroups) : null);
const inShare = (src, c) => { const o = shareOf(src); return !o || (c.groups || [c.group]).some(g => o.has(g)); };
const notShared = () => Object.assign(new Error('That isn’t here any more.'), { status: 404 });

// All of a provider's channels, in its own order, each once; a channel in a group its Settings hide is left out.
function allOf(src, l) {
  const hidden = new Set(src.hiddenGroups || []), seen = new Set();
  return l.live.filter(c => !seen.has(c.id) && seen.add(c.id) && inShare(src, c) && !(c.groups || [c.group]).some(g => hidden.has(g)));
}
/** The Live TV page's All, as {id, name} in order (lib/sources.js hands it out a part at a time). */
export async function liveAll(src) { return allOf(src, await lineup(src)).map(c => ({ id: c.id, name: c.name })); }

export async function liveGroups(src) {
  const l = await lineup(src);
  const counts = new Map();
  const only = shareOf(src);
  for (const c of l.live) for (const g of c.groups || [c.group]) if (!only || only.has(g)) counts.set(g, (counts.get(g) || 0) + 1);
  const hidden = new Set(src.hiddenGroups || []);
  const here = (id) => l.liveById.has(id) && inShare(src, l.liveById.get(id));
  return {
    favorites: (src.favorites || []).filter(here).length,
    recent: (src.recent || []).filter(here).length,
    all: allOf(src, l).length,
    groups: [...counts].map(([name, count]) => ({ name, count, hidden: hidden.has(name) })),
  };
}

// `grid`: each channel also carries its programmes from half an hour ago on, as the page's grid draws them (airsOf).
// `ids` (group ':ids'): these channels, in this order (a part of All).
export async function liveChannels(src, group, { grid = false, ids = [] } = {}) {
  const l = await lineup(src), now = Date.now();
  let list;
  if (group === ':fav') list = (src.favorites || []).map(id => l.liveById.get(id)).filter(Boolean);
  else if (group === ':recent') list = (src.recent || []).map(id => l.liveById.get(id)).filter(Boolean);
  else if (group === ':ids') list = ids.map(id => l.liveById.get(id)).filter(Boolean);
  else list = l.live.filter(c => (c.groups || [c.group]).includes(group));
  list = list.filter(c => inShare(src, c)).slice(0, 400);
  const fav = new Set(src.favorites || []);
  const epg = await guideLists(src, l, list);
  return {
    channels: list.map(c => {
      const nn = nowNext(epg.get(c.id));
      return {
        sk: src.id, id: `live.${c.id}`, name: c.name, num: c.num || undefined, fav: fav.has(c.id),
        at: (src.recentAt || {})[c.id] || 0, // (when it was last watched: Recent across providers is in this order)
        logo: c.logo ? imgUrl(src, c.logo) : null,
        now: nn.now ? { title: nn.now.title, start: nn.now.start, stop: nn.now.stop } : null,
        next: nn.next ? { title: nn.next.title, start: nn.next.start } : null,
        ...(grid ? { airs: airsOf(epg.get(c.id), now - 30 * 60e3, Infinity) } : {}),
      };
    }),
  };
}

const imgUrl = (src, u) => `/api/src/${src.id}/img?u=${encodeURIComponent(u)}`;

function vodItem(src, v) {
  return { sk: src.id, id: `vod.${v.id}`, type: 'movie', title: v.name, year: v.year, thumb: v.logo ? imgUrl(src, v.logo) : null, art: null, summary: '', duration: (src.lengths || {})[`vod.${v.id}`] || 0, viewOffset: resumeOf(src, `vod.${v.id}`) }; // (its length as last played: the list doesn't say, and a part-watched card needs it for its bar)
}
function seriesItem(src, s) {
  return { sk: src.id, id: `series.${s.id}`, type: 'show', title: s.name, year: s.year, thumb: s.logo ? imgUrl(src, s.logo) : null, art: null, summary: '' };
}

export async function libraries(src) {
  const l = await lineup(src);
  const out = [];
  if (l.vod.length) out.push({ key: 'vod', title: 'Movies', type: 'movie' });
  if (l.series.length) out.push({ key: 'series', title: 'Series', type: 'show' });
  return out;
}

export async function home(src, hidden = new Set()) {
  if (shareOf(src)) hidden = new Set(['vod', 'series']);
  const l = await lineup(src);
  const sections = [];
  if (l.vod.length && !hidden.has('vod')) sections.push({ key: 'vod', title: 'Movies', type: 'movie' });
  if (l.series.length && !hidden.has('series')) sections.push({ key: 'series', title: 'Series', type: 'show' });
  const resumeIds = Object.keys(src.resume || {}).reverse().filter(id => resumeOf(src, id));
  const cont = resumeIds.map(id => id.startsWith('vod.') && !hidden.has('vod') ? l.vodById.get(id.slice(4)) : null).filter(Boolean).slice(0, 20).map(v => vodItem(src, v));
  // "Recently Added" rows, for providers that say when a title arrived (Xtream does; an M3U list doesn't).
  const rows = [];
  if (!hidden.has('vod')) { const items = newest(l.vod); if (items.length) rows.push({ title: 'Recently Added Movies', section: 'vod', library: 'Movies', items: items.map(v => vodItem(src, v)) }); }
  if (!hidden.has('series')) { const items = newest(l.series); if (items.length) rows.push({ title: 'Recently Added Series', section: 'series', library: 'Series', items: items.map(x => seriesItem(src, x)) }); }
  return { continue: cont, sections, rows, live: l.live.length > 0 };
}

// The n titles that arrived last (those with a date), newest first.
export function newest(list, n = 24) {
  return list.filter(x => x.added > 0).sort((a, b) => b.added - a.added).slice(0, n);
}

export async function section(src, key, start = 0, size = 60, group) {
  if (shareOf(src)) throw notShared();
  const l = await lineup(src);
  const all = key === 'series' ? l.series : l.vod;
  const groups = [...new Set(all.map(x => x.group))];
  const list = group ? all.filter(x => x.group === group) : all;
  const page = list.slice(start, start + size);
  return {
    title: key === 'series' ? 'Series' : 'Movies', total: list.length, start, groups,
    items: page.map(x => key === 'series' ? seriesItem(src, x) : vodItem(src, x)),
  };
}

export async function search(src, q, hidden = new Set()) {
  const l = await lineup(src);
  const needle = q.toLowerCase();
  const hit = (x) => String(x.name).toLowerCase().includes(needle);
  const fav = new Set(src.favorites || []);
  return {
    channels: l.live.filter(c => hit(c) && inShare(src, c)).slice(0, 30).map(c => ({ sk: src.id, id: `live.${c.id}`, name: c.name, num: c.num || undefined, fav: fav.has(c.id), logo: c.logo ? imgUrl(src, c.logo) : null, now: null, next: null })),
    items: shareOf(src) ? [] : [...(hidden.has('vod') ? [] : l.vod.filter(hit).slice(0, 30).map(v => vodItem(src, v))), ...(hidden.has('series') ? [] : l.series.filter(hit).slice(0, 20).map(s => seriesItem(src, s)))],
  };
}

const seriesInfo = new Map(); // `${src}:${id}` -> {at, info}
async function getSeries(src, id) {
  const k = `${src.id}:${id}`;
  const hit = seriesInfo.get(k);
  if (hit && Date.now() - hit.at < 30 * 60e3) return hit.info;
  const info = await getJson(xq(src, { action: 'get_series_info', series_id: id }), { lan: lanOk(src) });
  const imgs = allowedImages.get(src.id) || new Set();
  for (const eps of Object.values(info.episodes || {})) for (const e of eps) if (e.info && e.info.movie_image) imgs.add(e.info.movie_image);
  if (info.info && info.info.cover) imgs.add(info.info.cover);
  seriesInfo.set(k, { at: Date.now(), info });
  return info;
}

export async function children(src, id) {
  if (shareOf(src)) throw notShared();
  const [kind, sid, season] = id.split('.');
  if (kind !== 'series' && kind !== 'season') throw Object.assign(new Error('That isn’t here any more.'), { status: 404 });
  const info = await getSeries(src, sid);
  const name = (info.info && info.info.name) || 'Series';
  const eps = info.episodes || {};
  if (kind === 'series') {
    return {
      title: name,
      items: Object.keys(eps).sort((a, b) => a - b).map(n => ({
        sk: src.id, id: `season.${sid}.${n}`, type: 'season', title: `Season ${n}`, leafCount: eps[n].length,
        thumb: info.info && info.info.cover ? imgUrl(src, info.info.cover) : null,
      })),
    };
  }
  return {
    title: `${name} · Season ${season}`,
    items: (eps[season] || []).map(e => ({
      sk: src.id, id: `ep.${sid}.${e.id}.${e.container_extension || 'mp4'}`, type: 'episode', title: e.title, grandparent: name, showId: `series.${sid}`,
      index: Number(e.episode_num), parentIndex: Number(season), summary: (e.info && e.info.plot) || '',
      duration: Number(e.info && e.info.duration_secs) || (src.lengths || {})[`ep.${sid}.${e.id}.${e.container_extension || 'mp4'}`] || 0, viewOffset: resumeOf(src, `ep.${sid}.${e.id}.${e.container_extension || 'mp4'}`, Number(e.info && e.info.duration_secs)),
      thumb: e.info && e.info.movie_image ? imgUrl(src, e.info.movie_image) : null,
    })),
  };
}

// A channel whose link is an HLS master playlist (several picture sizes): pick one size
// here and hand ffmpeg that one. Given the master, ffmpeg opens every size at once and can
// start on one it hasn't measured yet ("dimensions not set"). The largest at or under
// maxHeight wins; anything that goes wrong leaves the link as it was.
export async function pickVariant(url, maxHeight = 1080, lan = false, headers = '') {
  if (!/\.m3u8?(\?|$)/i.test(url)) return url;
  try {
    const r = await guardedFetch(url, { headers: { 'User-Agent': UA, ...headerObj(headers) }, signal: AbortSignal.timeout(6000), lan });
    if (!r.ok) return url;
    const text = (await readCapped(r, MAX_SMALL)).toString('utf8');
    if (!text.includes('#EXT-X-STREAM-INF')) return url;
    const lines = text.split(/\r?\n/).map(l => l.trim());
    const v = [];
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].startsWith('#EXT-X-STREAM-INF')) continue;
      const uri = lines.slice(i + 1).find(l => l && !l.startsWith('#'));
      if (!uri) continue;
      const res = /RESOLUTION=(\d+)x(\d+)/i.exec(lines[i]);
      v.push({ uri, h: res ? Number(res[2]) : 0, bw: Number((/BANDWIDTH=(\d+)/i.exec(lines[i]) || [])[1]) || 0 });
    }
    if (!v.length) return url;
    const fit = v.filter(x => !x.h || x.h <= maxHeight);
    const best = (fit.length ? fit : v).sort((a, b) => fit.length ? (b.h - a.h || b.bw - a.bw) : (a.h - b.h || a.bw - b.bw))[0];
    return new URL(best.uri, r.url).href;
  } catch { return url; }
}

// Where the bytes are, for the stream endpoint.
export async function locate(src, id) {
  const l = await lineup(src);
  const parts = id.split('.');
  const enc = encodeURIComponent;
  if (parts[0] === 'live') {
    const c = l.liveById.get(parts[1]);
    if (!c || !inShare(src, c)) throw Object.assign(new Error('That channel isn’t in the lineup any more'), { status: 404 });
    const url = c.url || `${src.server}/live/${enc(src.username)}/${enc(src.password)}/${c.id}.ts`;
    return { url, live: true, title: c.name, num: c.num || 0, channelId: c.id, headers: c.headers || '', logo: c.logo ? imgUrl(src, c.logo) : null };
  }
  if (shareOf(src)) throw notShared(); // (films and series aren't part of a share of some channel groups)
  if (parts[0] === 'vod') {
    const v = l.vodById.get(parts[1]);
    if (!v) throw Object.assign(new Error('That film isn’t in the lineup any more'), { status: 404 });
    return { url: v.url || `${src.server}/movie/${enc(src.username)}/${enc(src.password)}/${v.id}.${v.ext || 'mp4'}`, live: false, title: v.name };
  }
  if (parts[0] === 'ep' && src.kind === 'xtream') {
    const [, sid, eid, ext] = parts;
    const info = await getSeries(src, sid).catch(() => null);
    let title = 'Episode', dur = 0;
    for (const eps of Object.values((info && info.episodes) || {})) for (const e of eps) if (String(e.id) === eid) { title = e.title; dur = Number(e.info && e.info.duration_secs) || 0; }
    return { url: `${src.server}/series/${enc(src.username)}/${enc(src.password)}/${eid}.${/^[a-z0-9]{2,5}$/i.test(ext) ? ext : 'mp4'}`, live: false, title, duration: dur };
  }
  throw Object.assign(new Error('That isn’t here any more.'), { status: 404 });
}

export function isAllowedImage(src, url) {
  const s = allowedImages.get(src.id);
  return !!(s && s.has(url));
}

export async function image(src, q) {
  const u = String(q.u || '');
  if (!lineups.has(src.id)) await lineup(src).catch(() => {});
  if (!/^https?:\/\//i.test(u) || !isAllowedImage(src, u)) throw Object.assign(new Error('Unknown image'), { status: 404 });
  return guardedFetch(u, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(10000), lan: lanOk(src) });
}

// Favorites, recently watched and hidden groups live with the source.
export function toggleFavorite(src, channel, on) {
  const id = String(channel).replace(/^live\./, '');
  const set = new Set(src.favorites || []);
  if (on) set.add(id); else set.delete(id);
  src.favorites = [...set];
}
export function touchRecent(src, channel) {
  const id = String(channel).replace(/^live\./, '');
  src.recent = [id, ...(src.recent || []).filter(x => x !== id)].slice(0, 20);
  src.recentAt = Object.fromEntries(src.recent.map(x => [x, x === id ? Date.now() : (src.recentAt || {})[x] || 0]));
}
// Where each title was left, and (beside it) how long it is: an IPTV list rarely says, and a part-watched card shows its bar from the two.
// A title finished (public/finished.js: under a tenth of it left, 30 s to 5 minutes) is let go: it leaves Continue Watching
// and plays from the start.
export function setResume(src, id, t, duration) {
  src.resume = src.resume || {};
  src.lengths = src.lengths || {};
  delete src.resume[id];
  delete src.lengths[id];
  if (t > 30 && !isFinished(t, duration)) {
    src.resume[id] = Math.round(t);
    if (duration > 0) src.lengths[id] = Math.round(duration);
  }
  const keys = Object.keys(src.resume);
  if (keys.length > 50) { delete src.resume[keys[0]]; delete src.lengths[keys[0]]; }
  for (const k of Object.keys(src.lengths)) if (!(k in src.resume)) delete src.lengths[k];
}
/** Where title `id` was left (s), or 0: none kept, or finished by its length (`duration`, else the one kept beside it; a place
 *  kept before the finished rule can fall inside it). */
export function resumeOf(src, id, duration) {
  const t = Number((src.resume || {})[id]) || 0, d = Number(duration) || Number((src.lengths || {})[id]) || 0;
  return t > 0 && !isFinished(t, d) ? t : 0;
}
