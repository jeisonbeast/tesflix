// Plex Channels: Plex's free live channels (the ones its apps list under Live TV), as one more source on TesFlix's Live
// TV page, beside a person's own providers. Each person reads them with their own Plex sign-in (the owner's, a friend's,
// a Plex Home profile's token): on once they add it in Settings, off when they turn it off there. Their favorites,
// recent channels and hidden groups are kept with them (config.plexLive.people[person]).
//
// Plex's channel service answers the lineup (about 700 channels), its categories (the Live TV page's groups) and each
// channel's guide, one channel and one day per request. The lineup is kept for hours; a guide only for the channels a
// screen shows, as it shows them (guide() below, asked by public/livetv.js), never for the whole lineup.
//
// The token goes to Plex's channel service only. A channel's address carries it, and so do the addresses its list of
// picture sizes names, so what ffmpeg is given is the relay's address on this machine (lib/guardrelay.js, lib/sources.js):
// never a token on ffmpeg's command line, in a log line or in what the page is sent.
import * as config from './config.js';
import * as who from './who.js';
import * as plex from './plex.js';
import { airsOf, guideAt, nowNext } from './iptv.js';
import { guardedFetch, readCapped } from './netguard.js';

const EPG = (process.env.PLEX_EPG_URL || 'https://epg.provider.plex.tv').replace(/\/+$/, ''); // override only for tests
export const ID = 'plexlive', NAME = 'Plex Channels';
const LINEUP_FOR = 6 * 3600e3, GUIDE_FOR = 30 * 60e3, GUIDE_FAILED_FOR = 2 * 60e3, DAY = 864e5;
// The grid's first stretch: from half an hour ago to four hours on. A list says a channel's guide is to come (`later`)
// unless all of that is kept; later stretches are asked for as the page moves on to them (guide()), two days at most an ask.
const FIRST_FROM = 30 * 60e3, FIRST_TO = 4 * 3600e3, SPAN_MAX = 2 * DAY;
// (Plex's own web page asks its guide a channel at a time too, dozens at once: 16 at a time here, from everyone together.)
const MAX_ANSWER = 16 * 1024 * 1024, AT_ONCE = 16, MAX_ASK = 48, MAX_DAYS = 3000;

// ---- Each person's own -------------------------------------------------------------------------
const people = () => (config.get().plexLive || {}).people || {};
const mine = () => people()[who.acct()] || {};
function setMine(patch) {
  const all = { ...people(), [who.acct()]: { ...mine(), ...patch } };
  config.update({ plexLive: { ...(config.get().plexLive || {}), people: all } });
}
/** Has this person turned Plex Channels on, and do they have a Plex sign-in to read them with? */
export const enabled = () => !!mine().on && plex.linked();
export function setEnabled(on) {
  setMine({ on: !!on });
  if (!on) lineups.delete(who.ctx().key);
}
/** This person's source, as lib/sources.js lists it (never a token). */
export function source() {
  const m = mine();
  return { id: ID, kind: ID, name: NAME, favorites: m.favorites || [], recent: m.recent || [], recentAt: m.recentAt || {}, hiddenGroups: m.hiddenGroups || [] };
}
export function setHidden(groups) { setMine({ hiddenGroups: (Array.isArray(groups) ? groups : []).map(String).slice(0, 200) }); }
export function toggleFavorite(channel, on) {
  const id = String(channel).replace(/^live\./, '');
  const set = new Set(mine().favorites || []);
  if (on) set.add(id); else set.delete(id);
  setMine({ favorites: [...set].slice(-500) });
}
export function touchRecent(channel) {
  const id = String(channel).replace(/^live\./, ''), m = mine();
  const recent = [id, ...(m.recent || []).filter(x => x !== id)].slice(0, 20);
  setMine({ recent, recentAt: Object.fromEntries(recent.map(x => [x, x === id ? Date.now() : (m.recentAt || {})[x] || 0])) });
}
/** A friend who is switched off or declined: what is kept for them goes. */
export function forget(uid) {
  const m = who.keyOf(uid);
  config.dropKeys('plexLive', m);
  for (const k of [...lineups.keys()]) if (m(k)) lineups.delete(k);
}

// ---- Asking Plex's channel service --------------------------------------------------------------
// Said as plex.js says its failures: which side, at which step; never an address or a token.
const secs = (ms) => `${Math.round(ms / 100) / 10} s`;
const timedOut = (e) => !!e && (e.name === 'TimeoutError' || (!!e.cause && e.cause.name === 'TimeoutError'));
async function ask(pathAndQuery, step, { token = true, timeout = 15000 } = {}) {
  let r;
  try { r = await fetch(EPG + pathAndQuery, { headers: plex.headers(token ? plex.account().token : null), signal: AbortSignal.timeout(timeout) }); }
  catch (err) {
    const late = timedOut(err);
    throw Object.assign(new Error(late ? 'Plex’s channel service didn’t answer in time. Try again.' : 'Plex’s channel service couldn’t be reached. Try again.'),
      { status: late ? 504 : 502, raw: `Plex’s channel service ${late ? `didn’t answer in ${secs(timeout)}` : `couldn’t be reached: ${(err && err.cause && err.cause.code) || (err && err.code) || (err && err.name) || 'failed'}`} (${step})` });
  }
  if (!r.ok) {
    if (r.body) r.body.cancel().catch(() => {});
    if (r.status === 401) throw Object.assign(new Error('Plex didn’t take your sign-in for its channels. Sign in to Plex again.'), { status: 401, raw: `Plex’s channel service answered 401 (${step})` });
    throw Object.assign(new Error('Plex’s channel service didn’t answer. Try again.'), { status: 502, raw: `Plex’s channel service answered ${r.status} (${step})` });
  }
  try { return JSON.parse((await readCapped(r, MAX_ANSWER)).toString('utf8')); }
  catch { throw Object.assign(new Error('Plex’s channel service sent something that isn’t a valid answer.'), { status: 502, raw: `Plex’s channel service sent no valid answer (${step})` }); }
}

// ---- The lineup ------------------------------------------------------------------------------------
const listOf = (j) => { const m = (j && j.MediaContainer) || {}; return Array.isArray(m.Channel) ? m.Channel : Array.isArray(m.Metadata) ? m.Metadata : []; };
const PART = /^\/library\/parts\/[\w.-]{1,120}\.m3u8$/;
/** The service's answers made into the Live TV page's channels: {live: [{id, name, logo, groups, num, grid, part}], order}.
 *  `feature`: GET / (its grid's categories); `featured`: the Featured lineup, when there is one. A channel that is hidden,
 *  has DRM or no list to play is left out. Its groups are the categories its genres match, in Plex's order. Exported for the test. */
export function parseLineup(channels, feature, featured) {
  const grid = ((((feature || {}).MediaProvider || {}).Feature) || []).find(f => f && f.type === 'grid') || {};
  const cats = (grid.GridChannelFilter || []).filter(f => f && f.genreRatingKey && f.title).map(f => ({ key: String(f.genreRatingKey), title: String(f.title).trim() }));
  const top = (grid.PromotedGridChannelFilter || [])[0];
  const topName = top && top.title ? String(top.title).trim() : '';
  const topIds = new Set(featured ? listOf(featured).map(c => String(c && c.id)) : []);
  const live = [], seen = new Set();
  for (const c of listOf(channels)) {
    if (!c || c.hidden) continue;
    const media = Array.isArray(c.Media) ? c.Media : [];
    if (!media.length || media.some(m => !m || m.drm)) continue;
    const m = media[0];
    if (m.protocol && m.protocol !== 'hls') continue;
    const part = ((m.Part || [])[0] || {}).key;
    const id = String(c.id || '');
    if (!PART.test(String(part || '')) || !/^[A-Za-z0-9_-]{1,100}$/.test(id) || seen.has(id)) continue;
    seen.add(id);
    const genres = new Set((c.genreRatingKeys || []).map(String));
    const groups = [...(topName && topIds.has(id) ? [topName] : []), ...cats.filter(k => genres.has(k.key)).map(k => k.title)];
    live.push({
      id, name: String(c.title || c.shortTitle || c.slug || 'Channel').trim().slice(0, 80),
      logo: /^https?:\/\//i.test(String(c.thumb || '')) ? String(c.thumb) : null,
      group: groups[0] || 'Other', groups: groups.length ? groups : ['Other'], num: Number(c.vcn) || 0,
      grid: /^[\w-]{1,64}$/.test(String(c.gridKey || '')) ? String(c.gridKey) : '', part,
    });
  }
  return { live, order: [...(topName && topIds.size ? [topName] : []), ...cats.map(k => k.title)] };
}

const lineups = new Map(); // who key (account + profile: each has its own token) -> {at, data, job}
// The categories, asked twice before going without: a lineup read without them has every channel under Other.
async function categories() {
  for (let n = 0; n < 2; n++) {
    try { return await ask('/', 'listing Plex’s channel categories', { token: false }); }
    catch (err) { console.warn(`Plex Channels: ${err.raw || err.message}`); if (!n) await new Promise(r => setTimeout(r, 1500)); }
  }
  return null;
}
async function load() {
  const [feature, channels] = await Promise.all([
    categories(), // (without them every channel is under Other)
    ask('/lineups/plex/channels', 'listing Plex’s channels'),
  ]);
  const grid = ((((feature || {}).MediaProvider || {}).Feature) || []).find(f => f && f.type === 'grid') || {};
  const top = (grid.PromotedGridChannelFilter || [])[0];
  const featured = top && /^\/lineups\/[\w/?=&.-]{1,200}$/.test(String(top.key || '')) ? await ask(top.key, 'listing Plex’s featured channels').catch(() => null) : null;
  const l = parseLineup(channels, feature, featured);
  l.byId = new Map(l.live.map(c => [c.id, c]));
  l.logos = new Set(l.live.map(c => c.logo).filter(Boolean));
  l.bare = !l.order.length; // (no categories came: not kept for long, lineup())
  return l;
}
/** This person's lineup, kept for hours. One that can't be read again is answered from the last copy (and asked again in
 *  five minutes); one never read says why. */
async function lineup() {
  const k = who.ctx().key, hit = lineups.get(k);
  if (hit && hit.data && Date.now() - hit.at < LINEUP_FOR) return hit.data;
  if (hit && hit.job) return hit.data || hit.job;
  const entry = { at: hit ? hit.at : 0, data: hit ? hit.data : null, job: null };
  entry.job = load().then(data => {
    // (One read without its categories is asked again in five minutes, and never takes the place of a copy that has them.)
    if (data.bare) { if (!entry.data || entry.data.bare) entry.data = data; entry.at = Date.now() - LINEUP_FOR + 5 * 60e3; return entry.data; }
    entry.data = data; entry.at = Date.now(); return data;
  }, err => {
    console.warn(`Plex Channels: ${err.raw || err.message}`);
    if (!entry.data) { lineups.delete(k); throw err; } // (a failure is not an answer to keep)
    entry.at = Date.now() - LINEUP_FOR + 5 * 60e3;
    return entry.data;
  }).finally(() => { entry.job = null; });
  lineups.set(k, entry);
  return entry.data || entry.job;
}
export async function summary() { const l = await lineup(); return { channels: l.live.length, movies: 0, series: 0 }; }
export async function refresh() { lineups.delete(who.ctx().key); return summary(); }

// ---- Guides ----------------------------------------------------------------------------------------
/** One channel's guide for one day, as {start, stop, title} in ms (each airing of a programme; a show's episode by the
 *  show's name), with what Plex's guide says under the name where the answer has it: an episode's `season` and
 *  `episode`, a film's `year`, and `premiere` for an airing that is its first. Exported for the test. */
const whole = (n) => (Number.isInteger(Number(n)) && Number(n) >= 0 && n !== null && n !== '' ? Number(n) : undefined);
export function parseGrid(j) {
  const out = [];
  for (const m of ((j && j.MediaContainer) || {}).Metadata || []) {
    if (!m) continue;
    const ep = m.type === 'episode';
    const title = String((ep && m.grandparentTitle) || m.title || '').trim().slice(0, 120);
    const more = {};
    if (ep && whole(m.parentIndex) !== undefined) more.season = whole(m.parentIndex);
    if (ep && whole(m.index) !== undefined) more.episode = whole(m.index);
    if (m.type === 'movie' && whole(m.year) > 1800) more.year = whole(m.year);
    for (const a of m.Media || []) {
      const start = Number(a && a.beginsAt) * 1000, stop = Number(a && a.endsAt) * 1000;
      if (title && stop > start) out.push({ start, stop, title, ...more, ...(a.premiere ? { premiere: true } : {}) });
    }
  }
  out.sort((a, b) => a.start - b.start);
  return out.filter((p, i) => !i || p.start !== out[i - 1].start);
}
// A guide is the same for everyone: kept once per channel and day (asked with the person's own token), for half an hour.
const days = new Map(); // `${grid key}|${YYYY-MM-DD}` -> {at, list, failed, job}
const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
// At most AT_ONCE asks at a time, from everyone together, and at most MAX_WAITING waiting their turn: an ask past that is
// refused at once (`BUSY`), kept for nobody, and the page asks again later (guide() leaves that channel out).
let running = 0;
const waiting = [], MAX_WAITING = 400;
const busy = () => Object.assign(new Error('Plex’s channel service is busy'), { code: 'BUSY', status: 503 });
async function inTurn(fn) {
  if (running >= AT_ONCE) { if (waiting.length >= MAX_WAITING) throw busy(); await new Promise(r => waiting.push(r)); } else running++;
  try { return await fn(); } finally { const next = waiting.shift(); if (next) next(); else running--; }
}
let warnedAt = 0;
const fresh = (e) => !!e && !e.job && Date.now() - e.at < (e.failed ? GUIDE_FAILED_FOR : GUIDE_FOR);
// A day's guide is shared by everyone, but it is asked with one person's token (whoever asked first). A refusal of that
// token (401) is about them, not the guide: it is kept for nobody, the one refused gets nothing, and anyone else who was
// waiting on that ask asks again with their own. Other failures are the service's, kept for everyone for two minutes.
const REFUSED = Symbol('refused');
function day(grid, date) {
  const k = `${grid}|${date}`, hit = days.get(k), me = who.ctx().key;
  // (What an ask came to, for one who asked: a list; nothing for the one refused; again, with their own token, for another.)
  const settle = (e) => (r) => { if (r instanceof Error) throw r; return r !== REFUSED ? r : e.by === me ? [] : day(grid, date); };
  if (hit && hit.job) return hit.job.then(settle(hit));
  if (hit && fresh(hit)) return Promise.resolve(hit.list);
  const entry = { at: 0, list: hit ? hit.list : [], failed: false, job: null, by: me };
  entry.job = inTurn(() => ask(`/grid?${new URLSearchParams({ channelGridKey: grid, date })}`, 'reading a channel’s guide', { timeout: 10000 }))
    .then(j => { entry.list = parseGrid(j); entry.failed = false; return entry.list; }, err => {
      if (err.code === 'BUSY' || err.status === 401) { if (days.get(k) === entry) days.delete(k); return err.code === 'BUSY' ? err : REFUSED; }
      entry.failed = true;
      if (Date.now() - warnedAt > 60e3) { warnedAt = Date.now(); console.warn(`Plex Channels: ${err.raw || err.message}`); }
      return entry.list;
    })
    .then(r => { entry.at = Date.now(); entry.job = null; return r; });
  days.delete(k);
  days.set(k, entry);
  if (days.size > MAX_DAYS) days.delete(days.keys().next().value);
  return entry.job.then(settle(entry));
}
// The days a moment's now and next can be in: its own, the one before (a programme begun before midnight) and the one after.
const daysAround = (at) => [dayOf(at - 86400e3), dayOf(at), dayOf(at + 86400e3)];
const join = (lists) => { const all = lists.flat().sort((a, b) => a.start - b.start); return all.filter((p, i) => !i || p.start !== all[i - 1].start); };
/** A channel's programmes around a moment, asked for where they aren't kept. */
async function around(c, at = Date.now()) {
  if (!c.grid) return [];
  const [before, today, after] = daysAround(at);
  let list = await day(c.grid, today);
  if (!list.some(p => p.start <= at && p.stop > at)) list = join([await day(c.grid, before), list]);
  if (!list.some(p => p.start > at)) list = join([list, await day(c.grid, after)]);
  return list;
}
/** What is kept of a channel's guide around now, without asking: {list, stale} (stale: part of it is missing or old). */
function kept(c, at = Date.now()) {
  if (!c.grid) return { list: [], stale: false };
  const held = daysAround(at).map(d => days.get(`${c.grid}|${d}`));
  const list = join(held.map(e => (e ? e.list : [])));
  const nn = nowNext(list, at);
  return { list, stale: !fresh(held[1]) || !nn.now || !nn.next };
}
const nowOf = (nn) => ({ now: nn.now ? { title: nn.now.title, start: nn.now.start, stop: nn.now.stop } : null, next: nn.next ? { title: nn.next.title, start: nn.next.start } : null });

// The Live TV page's grid: a stretch of time [from, to) a channel at a time. The days it falls on (Plex's days are UTC
// dates), and the day before where nothing on them is on at its start (a programme begun before midnight).
const datesOf = (from, to) => { const out = []; for (let t = Date.parse(dayOf(from)); t < to; t += DAY) out.push(dayOf(t)); return out; };
/** What is kept of a channel's guide for a stretch, without asking: {list, stale} (stale: part of it is missing or old). */
function keptSpan(c, from, to) {
  if (!c.grid) return { list: [], stale: false };
  const held = datesOf(from, to).map(d => days.get(`${c.grid}|${d}`));
  let list = join(held.map(e => (e ? e.list : []))), stale = held.some(e => !fresh(e));
  if (!list.some(p => p.start <= from && p.stop > from)) {
    const e = days.get(`${c.grid}|${dayOf(from - DAY)}`);
    if (e) list = join([e.list, list]);
    if (!fresh(e)) stale = true;
  }
  return { list, stale };
}
/** A channel's programmes for a stretch, asked for where they aren't kept. */
async function spanOf(c, from, to) {
  if (!c.grid) return [];
  let list = join(await Promise.all(datesOf(from, to).map(d => day(c.grid, d))));
  if (!list.some(p => p.start <= from && p.stop > from)) list = join([await day(c.grid, dayOf(from - DAY)), list]);
  return list;
}

// ---- What the vehicle asks for --------------------------------------------------------------------
const imgUrl = (u) => `/api/src/${ID}/img?u=${encodeURIComponent(u)}`;
export async function liveGroups(src = source()) {
  const l = await lineup();
  const counts = new Map(l.order.map(n => [n, 0]));
  for (const c of l.live) for (const g of c.groups) counts.set(g, (counts.get(g) || 0) + 1);
  const hidden = new Set(src.hiddenGroups || []);
  return {
    favorites: (src.favorites || []).filter(id => l.byId.has(id)).length,
    recent: (src.recent || []).filter(id => l.byId.has(id)).length,
    all: allOf(src, l).length,
    groups: [...counts].filter(([, n]) => n > 0).map(([name, count]) => ({ name, count, hidden: hidden.has(name) })),
  };
}
// All of the lineup, in Plex's own order (as its Live TV page lists it), each channel once; one in a group this person
// hides is left out.
function allOf(src, l) { const hidden = new Set(src.hiddenGroups || []); return l.live.filter(c => !c.groups.some(g => hidden.has(g))); }
/** The Live TV page's All, as {id, name} in order (lib/sources.js hands it out a part at a time). */
export async function liveAll(src = source()) { return allOf(src, await lineup()).map(c => ({ id: c.id, name: c.name })); }
/** A group's channels, as lib/iptv.js gives them. Now and next come from what is kept; a channel whose guide isn't kept
 *  (or is old) says `later: true`, and the page asks for it as it draws the channel (guide()). Every channel here
 *  carries `later`, so the page keeps the room for its guide on its rows. `grid`: each also carries its programmes as
 *  the page's grid draws them (`airs`, lib/iptv.js airsOf), and `later` is about the grid's first stretch. `ids` (group
 *  ':ids'): these channels, in this order (a part of All). */
export async function liveChannels(src = source(), group, { grid = false, ids = [] } = {}) {
  const l = await lineup();
  let list;
  if (group === ':fav') list = (src.favorites || []).map(id => l.byId.get(id)).filter(Boolean);
  else if (group === ':recent') list = (src.recent || []).map(id => l.byId.get(id)).filter(Boolean);
  else if (group === ':ids') list = ids.map(id => l.byId.get(String(id))).filter(Boolean);
  else list = l.live.filter(c => c.groups.includes(group));
  const fav = new Set(src.favorites || []), now = Date.now();
  return {
    channels: list.slice(0, 400).map(c => {
      const k = grid ? keptSpan(c, now - FIRST_FROM, now + FIRST_TO) : kept(c, now);
      return {
        sk: ID, id: `live.${c.id}`, name: c.name, num: c.num || undefined, fav: fav.has(c.id), at: (src.recentAt || {})[c.id] || 0,
        logo: c.logo ? imgUrl(c.logo) : null, ...nowOf(nowNext(k.list, now)), later: k.stale && !!c.grid,
        ...(grid ? { airs: airsOf(k.list, now - FIRST_FROM, now + FIRST_TO) } : {}), // (the first stretch only: a long group's answer stays small)
      };
    }),
  };
}
/** The guide for the channels a screen draws (ids as `live.<id>`, at most MAX_ASK), each asked for where it isn't kept:
 *  now and next, and with a stretch (`from`, `to` in ms: the grid's) its programmes then (`airs`). */
export async function guide(ids, { from, to } = {}) {
  const l = await lineup(), now = Date.now();
  const want = [...new Set((ids || []).map(x => String(x).replace(/^live\./, '')))].slice(0, MAX_ASK).map(id => l.byId.get(id)).filter(Boolean);
  const f = Math.max(now - DAY, Number(from) || 0), t = Math.min(now + 4 * DAY, Number(to) || 0, f + SPAN_MAX); // (a day back at most, four on)
  const got = await Promise.all(want.map(async c => {
    if (!(t > f)) return { id: `live.${c.id}`, ...nowOf(nowNext(await around(c, now), now)) };
    const list = await spanOf(c, f, t);
    return { id: `live.${c.id}`, ...nowOf(nowNext(list, now)), airs: airsOf(list, f, t) };
  }).map(p => p.catch(e => { if (e && e.code === 'BUSY') return null; throw e; }))); // (too much waiting: that channel is left out, and asked for again)
  return { channels: got.filter(Boolean) };
}
/** What is on a channel at a moment (ms), as lib/iptv.js programmeAt says it, or null. */
// (Only within guide()'s window, a day back to four on: any other moment is not asked of Plex, nor kept.)
export async function programmeAt(channelId, at = Date.now()) {
  const now = Date.now(), t = Number(at);
  if (!(t >= now - DAY && t <= now + 4 * DAY)) return null;
  const c = (await lineup()).byId.get(String(channelId));
  return c ? guideAt(await around(c, t), t) : null;
}
export async function search(q) {
  const l = await lineup(), needle = String(q).toLowerCase(), fav = new Set(mine().favorites || []);
  return l.live.filter(c => c.name.toLowerCase().includes(needle)).slice(0, 30)
    .map(c => ({ sk: ID, id: `live.${c.id}`, name: c.name, num: c.num || undefined, fav: fav.has(c.id), logo: c.logo ? imgUrl(c.logo) : null, now: null, next: null }));
}
/** A channel of this person's lineup: {name, num, channelId}. */
export async function channel(id) {
  const parts = String(id).split('.');
  const c = parts[0] === 'live' ? (await lineup()).byId.get(parts[1]) : null;
  if (!c) throw Object.assign(new Error('That channel isn’t in the lineup any more'), { status: 404 });
  return { name: c.name, num: c.num, channelId: c.id, logo: c.logo ? imgUrl(c.logo) : null };
}
/** Where a channel's list is, with this person's token in it: for lib/sources.js to hand on through the relay, never further. */
export async function locate(id) {
  const parts = String(id).split('.');
  const c = parts[0] === 'live' ? (await lineup()).byId.get(parts[1]) : null;
  if (!c) throw Object.assign(new Error('That channel isn’t in the lineup any more'), { status: 404 });
  return { url: `${EPG}${c.part}?${new URLSearchParams({ 'X-Plex-Token': plex.account().token })}`, live: true, title: c.name, num: c.num || 0, channelId: c.id };
}
/** A channel's logo, only one this person's lineup names (from Plex's picture host: no token goes with it). */
export async function image(q) {
  const u = String((q || {}).u || '');
  const l = await lineup().catch(() => null);
  if (!l || !l.logos.has(u)) throw Object.assign(new Error('Unknown image'), { status: 404 });
  return guardedFetch(u, { headers: { 'User-Agent': 'TesFlix/0.2' }, signal: AbortSignal.timeout(10000) });
}
