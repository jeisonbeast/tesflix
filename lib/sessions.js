// Sessions: one video, or one sitting of music, as the vehicle's page reported it (POST /api/health, public/playback.js
// and public/music.js). The page sends the same session again each minute while it goes on and once more as it ends, so
// one that is cut off (the screen closed, the vehicle left) is still kept up to its last minute. Games keep their own
// fuller record (lib/games/telemetry.js); `fromGame` puts one into the same shape for the admin page.
//
// Kept in <config>/sessions.json for 30 days (the newest 2,000). People are kept as lib/log.js keeps them: 'owner' or
// 'friend:<id>', never a name. A title is kept: the owner agreed to titles on the admin page (2026-12-06); what is
// passed on from there has none.
//
// A session's timeline (`tl`) is what happened along it, each [seconds from the start, what, value]:
//   'p' playing, 's' ran dry (a stall), 'z' paused, 'l' the picture's height asked for (value), 'e' stopped by an error,
//   'x' it played to its end (since 2026-12-10: before, the time after an end was drawn as playing), 'c' the page's list
//   was full (200 events) and nothing after was recorded (a list of 200 from before 'c' was full the same way).
// How the sound kept up (public/player.js, pageSpeed): `gaps` and the longest (`gapMax`, ms), the least lined up ahead
// (`leadMin`, ms), the page's long tasks and longest (`long`, `longMax`, ms), its longest hold-up (`hitch`, ms), and what
// class of device it was: `speed` (ms for a fixed piece of work: a slow processor takes longer) and `cores`.
import fs from 'node:fs';
import path from 'node:path';
import { settings } from './config.js';
import * as log from './log.js';

const MAX = 2000, KEEP_MS = 30 * 864e5, EVENTS = 200;
const file = () => path.join(settings.configDir, 'sessions.json');
let data = null, timer = null;

function load() {
  if (data) return data;
  try { data = JSON.parse(fs.readFileSync(file(), 'utf8')); } catch { data = null; }
  if (!data || !Array.isArray(data.list)) data = { list: [] };
  return data;
}
function save() {
  clearTimeout(timer);
  timer = setTimeout(flush, 2000);
  if (timer.unref) timer.unref();
}
/** Written out now (the server is stopping). */
export function flush() {
  clearTimeout(timer); timer = null;
  if (!data) return;
  try { const tmp = `${file()}.tmp`; fs.writeFileSync(tmp, JSON.stringify(data)); fs.renameSync(tmp, file()); } catch {}
}

const num = (x, max) => Math.max(0, Math.min(max, Math.round(Number(x) || 0)));
const txt = (x, n) => String(x == null ? '' : x).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
const CODES = ['p', 's', 'z', 'l', 'e', 'x', 'c'];
/** A timeline as sent, made safe to keep: known events only, in order, no more than 200. */
export function cleanTimeline(tl) {
  if (!Array.isArray(tl)) return [];
  const out = [];
  for (const e of tl.slice(0, EVENTS)) {
    if (!Array.isArray(e) || !CODES.includes(e[1])) continue;
    const t = num(e[0], 1e6);
    if (out.length && t < out[out.length - 1][0]) continue;
    out.push(e[1] === 'l' ? [t, 'l', num(e[2], 4320)] : [t, e[1]]);
  }
  return out;
}

// Why a playback ran dry or was connected again (public/player.js _trouble), in words; `n` is seconds, or the answer's number.
const WHY = {
  page: (n) => `the page was held up for ${n} s`, quiet: (n) => `nothing arrived for ${n} s`, picture: () => 'the sound arrived without the picture', sound: () => 'the picture arrived without the sound', slow: () => 'it arrived too slowly',
  start: (n) => `no answer in ${n} s`, silent: (n) => `nothing arrived for ${n} s`, ended: () => 'the server ended it early', answer: (n) => `the server answered ${n}`, net: () => 'the connection was lost',
  decode: () => 'the vehicle couldn’t decode it', empty: () => 'it had no picture', changed: () => 'it came back in another form', other: () => 'not known' };
export function cleanTroubles(list) {
  return (Array.isArray(list) ? list : []).slice(0, 40).filter(e => Array.isArray(e) && ['s', 'r', 'b', 'e'].includes(e[1]) && (e[1] === 'b' || Object.hasOwn(WHY, e[2])))
    .map(e => [num(e[0], 1e6), e[1], e[1] === 'b' ? '' : e[2], dec(e[3], 1e5)]);
}
const mark = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
/** What went wrong and why, for the admin page: [['Why it stopped', words]], or none. */
export function troubleFacts(s) {
  const list = (s && s.troubles) || [], say = { s: 'ran dry, ', r: 'connected again, ', e: 'stopped, ' };
  const facts = list.length ? [['Why it stopped', list.map(([t, k, why, n]) => (k === 'b' ? `${mark(t)} arriving again after ${n} s` : `${mark(t)} ${say[k]}${WHY[why](n)}`)).join('; ')]] : [];
  const runs = (s && s.pace && s.pace.runs) || [];
  if (list.some(e => e[1] === 'r' || e[1] === 'e') && runs.length) facts.push(['Sent by the server', runs.map(r => `${mark(Math.max(0, (r.at - s.start) / 1000))} for ${mark(r.ms / 1000)}${r.by ? `, ended by the ${r.by}` : ''}${r.took >= 1000 ? `, nothing taken for the last ${Math.round(r.took / 1000)} s` : ''}`).join('; ')]);
  return facts;
}

/** The page reported a session (again, or for the last time): it is found by its id or begun. Returns it. */
export function note(rec, now = Date.now()) {
  const sid = txt(rec && rec.sid, 40).replace(/[^\w-]/g, '');
  if (!sid) return null;
  const d = load(), secs = num(rec.secs, 1e6);
  let s = d.list.find(x => x.sid === sid);
  if (!s) {
    s = { sid, who: txt(rec.who, 60), car: txt(rec.car, 12), kind: rec.kind === 'music' ? 'music' : 'video', svc: txt(rec.svc, 24), start: now - secs * 1000 };
    d.list.push(s);
    const old = now - KEEP_MS;
    d.list = d.list.filter(x => (x.end || x.start) >= old).slice(-MAX);
  }
  // The page reports each minute: one heard from after much longer was held still in between (the screen asleep, the
  // browser put aside). That stretch is kept as a hole, [seconds from the start, to], and is not counted as watched.
  if (s.end && now - s.end > 150e3 && (s.holes || []).length < 50) (s.holes = s.holes || []).push([Math.round((s.end - s.start) / 1000), Math.round((now - s.start) / 1000)]);
  Object.assign(s, {
    title: txt(rec.title, 120), sub: txt(rec.sub, 120), live: !!rec.live, end: now, secs, done: !!rec.done, build: txt(rec.build, 12),
    size: txt(rec.size, 20), mode: txt(rec.mode, 40), codec: txt(rec.codec, 40), screen: txt(rec.screen, 64),
    drawn: num(rec.drawn, 1e8), dropped: num(rec.dropped, 1e8), stalls: num(rec.stalls, 1e5), reconnects: num(rec.reconnects, 1e5),
    songs: num(rec.songs, 1e5), errors: num(rec.errors, 1e5), tl: cleanTimeline(rec.tl), troubles: cleanTroubles(rec.troubles),
    gaps: num(rec.gaps, 1e5), gapMax: num(rec.gapMax, 6e4), leadMin: rec.leadMin == null ? null : num(rec.leadMin, 6e4), long: num(rec.long, 1e6), longMax: num(rec.longMax, 6e4), hitch: num(rec.hitch, 6e4),
    speed: Math.round(Math.max(0, Math.min(1e4, Number(rec.speed) || 0)) * 10) / 10, cores: num(rec.cores, 256),
  });
  // How a recording kept up and how long it waited on the connection (lib/pace.js): the server's own count, not the page's.
  if (rec.pace) s.pace = rec.pace;
  // What the screen could draw (public/player.js stats): only from a page that measured it, so an older one is told apart.
  if (rec.over != null) Object.assign(s, { over: num(rec.over, 1e8), turns: num(rec.turns, 1e9), playMs: num(rec.playMs, 1e10), unseen: num(rec.unseen, 1e8), fps: dec(rec.fps, 240), step: dec(rec.step, 1000) });
  // The wait to start, kept with the session as it begins: the server's own record of it is held in memory only a while.
  if (s.wait == null && now - s.start < 5 * 60e3) { const w = waitFor(s, log.read({ kind: 'time', n: 1000 })); if (w) Object.assign(s, w); }
  save();
  return s;
}
const dec = (x, max) => Math.round(Math.max(0, Math.min(max, Number(x) || 0)) * 10) / 10;

// The server's timing of a session's start (lib/log.js 'time' records: 'video start', a recorded service's 'first picture',
// Spotify's 'first sound'): the same person and service (a second Plex is 'plex-<id>'), the same screen where both say,
// the nearest to its beginning within two minutes before and one after. {wait: ms, waitHow: 'cold · step 120 · …'} or null.
const STARTS = /start|first (picture|sound)/i;
export function waitFor(s, records) {
  const near = (records || []).filter(r => r && r.kind === 'time' && !r.slow && r.ms >= 0 && r.who === s.who && STARTS.test(r.op || '') && (r.svc === s.svc || String(r.svc || '').startsWith(`${s.svc}-`))
    && (!r.car || !s.car || r.car === s.car) && r.at > s.start - 120e3 && r.at < s.start + 60e3).sort((a, b) => Math.abs(a.at - s.start) - Math.abs(b.at - s.start))[0];
  return near ? { wait: near.ms, waitHow: [near.start || near.state, ...(near.steps || [])].filter(Boolean).join(' · ').slice(0, 200) } : null;
}
// Sessions kept before the wait was kept with them: looked for once, in the kept log files, without holding the server up.
let backfilled = false;
export async function fillWaits() {
  if (backfilled) return; backfilled = true;
  const want = load().list.filter(s => s.wait == null && !s.waitLooked);
  if (!want.length) return;
  const times = await log.timesSince(Math.min(...want.map(s => s.start)) - 120e3).catch(() => []);
  for (const s of want) { const w = waitFor(s, times); if (w) Object.assign(s, w); s.waitLooked = true; }
  save();
}
/** Every session kept, the latest to begin first. */
export const list = () => load().list.slice().sort((a, b) => b.start - a.start);
/** The sessions reported since `since` (ms), as kept, in no order (the admin's Live view: stalls in the last minutes). */
export const recent = (since) => load().list.filter(s => (s.end || s.start || 0) >= since);

/** A session's timeline as stretches, each [kind, seconds]: 'wait' (before the first picture), 'ok', 'low' (playing
 *  at a lower picture than it began with), 'stall', 'pause', 'error' (stopped by an error, from that moment), 'end' (it
 *  had played to its end), 'gap' (not recorded: the page's list was full). Empty when the page sent no timeline. */
export function segments(s) {
  const tl = (s && s.tl) || [];
  if (!tl.some(e => e[1] === 'p')) return [];
  const out = [], total = Math.max(s.secs || 0, tl[tl.length - 1][0]);
  let at = 0, state = 'wait', first = 0, level = 0;
  const kind = () => state === 'ok' && first && level && level < first ? 'low' : state;
  const push = (to) => { const n = to - at; if (n > 0) { const k = kind(), last = out[out.length - 1]; if (last && last[0] === k) last[1] += n; else out.push([k, n]); } at = to; };
  for (const [t, what, v] of tl) {
    if (what === 'l') { push(t); if (!first) first = v; level = v; continue; }
    push(t);
    // A stall ends when it plays again; a pause too. An error, an end or a full list holds until it plays again (none does after a full list).
    state = what === 'p' ? 'ok' : what === 's' ? (state === 'pause' ? 'pause' : 'stall') : what === 'z' ? 'pause' : what === 'e' ? 'error' : what === 'x' ? 'end' : 'gap';
  }
  if (full(tl) && state !== 'gap') { push(tl[tl.length - 1][0]); state = 'gap'; } // (a full list from before 'c': what came after its last event is not known)
  push(total);
  return out;
}
/** Seconds of a session that were watched, heard or played. `secs` is how long its player was open, which goes on
 *  through a pause, after the end, and while the screen sleeps: a video counts its playing stretches only (and what a
 *  full list left unrecorded), and nothing counts a hole (`note`). Without a timeline, the time open less its holes. */
export function watched(s) {
  if (!s) return 0;
  if (s.watched != null) return s.watched; // (a sitting: its parts' together)
  const holes = s.holes || [], away = (a, b) => holes.reduce((n, [x, y]) => n + Math.max(0, Math.min(b, y) - Math.max(a, x)), 0);
  const seg = s.kind === 'video' ? segments(s) : [];
  if (!seg.length) return Math.max(0, (s.secs || 0) - away(0, s.secs || 0));
  let at = 0, n = 0;
  for (const [k, len] of seg) { if (k === 'ok' || k === 'low' || k === 'gap') n += len - away(at, at + len); at += len; }
  return Math.max(0, Math.round(n));
}
/** The page's list was full: nothing after its last event was recorded. */
export const full = (tl) => !!tl && (tl.some(e => e[1] === 'c') || tl.length >= EVENTS);

const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
/** The pictures of a video session, as % of those that came due while it played in view: `lost`, dropped though the
 *  screen's drawing loop had a turn while they were due (not ready in time); `over`, those it had no turn for (a
 *  60-a-second video on a screen that draws 50: never drawable, not a fault; public/player.js counts them one by one);
 *  `measured`, false for a page that didn't tell them apart (then `lost` is every dropped picture). */
export function pictures(s) {
  const due = (s.drawn || 0) + (s.dropped || 0), measured = s.over != null;
  if (!due) return { lost: 0, over: 0, measured };
  const over = measured ? Math.min(s.dropped || 0, s.over) : 0;
  return { lost: ((s.dropped || 0) - over) / due * 100, over: over / due * 100, measured };
}
/** How a session went: {v: 'good' | 'warn' | 'bad' | 'unk', went: words, rough}. Rough is over 1% of pictures dropped
 *  that the screen had a turn for, a stall over two seconds, a reconnect, more than two gaps in the sound, or an end by an
 *  error. From a page that didn't tell lost pictures from those the screen had no turn for (built before
 *  2026-12-09), drops alone are 'unk', not measured: likely the audio clock's steps. Without a timeline a stall's
 *  length isn't known: more than three stalls count. `now` tells one still going (reported in the last two minutes, not
 *  ended) from one cut off. */
export function verdict(s, now = Date.now()) {
  const tl = s.tl || [], seg = segments(s), going = !s.done && now - (s.end || 0) < 150e3;
  const gaps = s.gaps > 2 ? plural(s.gaps, 'sound gap') : '';
  if (s.kind === 'music') {
    if (s.errors) return { v: s.songs > s.errors ? 'warn' : 'bad', went: `${plural(s.errors, 'song')} didn’t play`, rough: true };
    if (gaps) return { v: 'warn', went: `Rough: ${gaps}`, rough: true };
    return { v: 'good', went: going ? 'Smooth so far' : 'Smooth', rough: false };
  }
  const lastEv = tl.filter(e => e[1] !== 'c').pop(); // (a full list's mark says nothing of how it ended)
  if (lastEv && lastEv[1] === 'e') return { v: 'bad', went: 'Ended by an error', rough: true };
  const pic = pictures(s);
  const long = seg.filter(x => x[0] === 'stall' && x[1] > 2), stalled = long.reduce((n, x) => n + x[1], 0);
  const parts = [];
  if (pic.lost > 1 && pic.measured) parts.push(`${pic.lost.toFixed(1)}% dropped`);
  if (long.length) parts.push(`${plural(long.length, 'stall')}, ${stalled} s`);
  else if (!seg.length && s.stalls > 3) parts.push(plural(s.stalls, 'stall'));
  if (s.reconnects) parts.push(plural(s.reconnects, 'reconnect'));
  if (gaps) parts.push(gaps);
  if (parts.length) return { v: 'warn', went: `Rough: ${parts.join('; ')}`, rough: true };
  if (pic.lost > 1) return { v: 'unk', went: `Not measured: ${pic.lost.toFixed(1)}% dropped`, rough: false };
  const levels = tl.filter(e => e[1] === 'l').map(e => e[2]), down = levels.length > 1 && levels[levels.length - 1] < levels[0];
  return { v: 'good', went: `${going ? 'Smooth so far' : 'Smooth'}${down ? `; stepped down to ${levels[levels.length - 1]}p` : ''}`, rough: false };
}

// ---- Restarts joined into one sitting ---------------------------------------------------------------------------------
// The same person on the same screen starting the same title again within a few minutes of its last start ending (a
// reconnect by hand, a page reloaded) reads as one row: from its first start, all its parts' lengths together, how many
// starts, and the worst of their judgements. Joined as the list is read: what is kept stays one record a start.
export const JOIN_GAP = 5 * 60e3;
const WORST = ['good', 'unk', 'warn', 'bad'];
/** `rows` (sessions with their verdicts, any order) as sittings, the latest first. A sitting of two or more starts has
 *  `parts` (the starts, the first first) and `starts`. */
export function sittings(rows, gap = JOIN_GAP) {
  const key = (r) => [r.kind, r.who, r.car || '', r.svc, r.title || '', r.sub || ''].join('\u0001');
  const out = [], open = new Map();
  for (const r of rows.slice().sort((a, b) => a.start - b.start)) {
    const k = key(r), g = open.get(k);
    if (g && r.title && r.start - g.end <= gap) { g.parts.push(r); g.end = Math.max(g.end, r.end || r.start); continue; }
    const n = { parts: [r], end: r.end || r.start };
    open.set(k, n); out.push(n);
  }
  return out.map(({ parts }) => {
    if (parts.length === 1) return parts[0];
    const worst = parts.reduce((w, p) => WORST.indexOf(p.v) > WORST.indexOf(w.v) ? p : w, parts[0]), last = parts[parts.length - 1];
    return { ...parts[0], sid: `join:${parts[0].sid}`, end: Math.max(...parts.map(p => p.end || p.start)), secs: parts.reduce((n, p) => n + (p.secs || 0), 0), watched: parts.reduce((n, p) => n + watched(p), 0), done: last.done,
      v: worst.v, went: worst.went, rough: parts.some(p => p.rough), starts: parts.length, parts };
  }).sort((a, b) => b.start - a.start);
}

/** The rows `filter` lets through ({who, kind, rough}: 'all' or '' for any), and the counts that go with them: each kind
 *  chip's number is what the list would hold with that kind chosen and the other filters as they are, and so is Rough
 *  only's; the line under them sums the rows shown. */
export function view(rows, { who = 'all', kind = 'all', rough = false } = {}) {
  const mine = rows.filter(r => !who || who === 'all' || r.who === who), ofKind = (k) => (r) => !k || k === 'all' || r.kind === k;
  const counts = Object.fromEntries(['all', 'video', 'music', 'game'].map(k => [k, mine.filter(ofKind(k)).filter(r => !rough || r.rough).length]));
  counts.rough = mine.filter(ofKind(kind)).filter(r => r.rough).length;
  const list = mine.filter(ofKind(kind)).filter(r => !rough || r.rough);
  return { list, counts, secs: list.reduce((n, r) => n + (r.secs || 0), 0), smooth: list.filter(r => r.v === 'good').length,
    roughN: list.filter(r => r.rough).length, unknown: list.filter(r => !r.rough && r.v === 'unk').length };
}

const GAMES = { pc: 'PC', ps: 'PlayStation', xbox: 'Xbox Cloud', xhome: 'Xbox', gfn: 'GeForce NOW' };
const FROM = { pc: 'PC', ps: 'PlayStation', xbox: 'Xbox', xhome: 'Xbox', gfn: 'NVIDIA' };
/** A game's delay, and where it comes from: {usual, worst, parts: [[where, ms]], unmeasured}; null when none was measured.
 *  Each part is its own middle figure, half a round trip for a leg (telemetry.js routeDelay), and `usual` is their sum. */
export function gameDelay(g) {
  const from = FROM[g.kind] || 'PC', half = (v) => Math.round(v / 2), has = (v) => typeof v === 'number';
  if (!has(g.drawMedMs) || (!has(g.directRttMedMs) && !has(g.pageRttMedMs))) return null;
  const parts = has(g.directRttMedMs) ? [[`${from} to vehicle`, half(g.directRttMedMs)]]
    : [...(has(g.svcRttMedMs) ? [[`${from} to server`, half(g.svcRttMedMs)]] : []), ['Server to vehicle', half(g.pageRttMedMs)]];
  parts.push(['Drawing in the vehicle', Math.round(g.drawMedMs)]);
  const usual = parts.reduce((n, p) => n + p[1], 0);
  return { usual, worst: Math.max(usual, Math.round(g.routeMaxMs || 0)), parts, unmeasured: !has(g.directRttMedMs) && !has(g.svcRttMedMs) ? `${from} to server` : '' };
}
/** A game's record (lib/games/telemetry.js list()) in a session's shape, with how it went. */
export function fromGame(g) {
  const start = Date.parse(g.at) || 0, secs = g.seconds || 0, lostN = (g.videoDroppedCar || 0) + (g.videoSkippedServer || 0);
  const cut = /error|fail|lost|cut off/i.test(g.ended || ''), gaps = g.audioGapsOver40ms || 0, freeze = Math.max(g.worstStallMs || 0, g.worstWaitMs || 0);
  const delay = gameDelay(g), lost = g.shown ? lostN / (g.shown + lostN) : 0;
  const parts = [];
  if (delay && delay.usual > 100) parts.push(`slow to respond, ${delay.usual} ms usually`);
  if (lost > 0.2) parts.push(`${Math.round(lost * 100)}% of pictures lost`);
  if (freeze > 2000) parts.push(`a freeze of ${(freeze / 1000).toFixed(1)} s`);
  if (gaps > 5) parts.push(`${gaps} sound gaps`);
  // (No picture ever came: it was left before one did, or it didn't start.)
  const v = g.shown === 0 ? (!g.ended || /^(ended|stop)$|^closed on the vehicle|^game quit|still running/.test(g.ended) ? { v: 'unk', went: 'Left before a picture came', rough: false } : { v: 'bad', went: `Didn’t start: ${g.ended}`, rough: true })
    : /error|fail|lost/i.test(g.ended || '') ? { v: 'bad', went: `Ended: ${g.ended}`, rough: true }
    : parts.length ? { v: 'warn', went: `Rough: ${parts.join('; ')}`, rough: true } : { v: 'good', went: cut ? 'No end recorded' : `Smooth${delay ? `, ${delay.usual} ms` : ''}`, rough: false };
  return { sid: `game:${g.file}`, kind: 'game', who: g.who || '', car: g.car || '', svc: GAMES[g.kind] || 'PC', title: g.game || g.console || '', start, end: start + secs * 1000, secs, done: true, file: g.file,
    height: g.height || 0, fps: g.fps || 0, route: g.route || (g.kind === 'gfn' ? '' : 'through this server'), ended: g.ended || '', dropped: lostN, droppedCar: g.videoDroppedCar || 0, skippedServer: g.videoSkippedServer || 0,
    gaps, freeze, tl: [], segs: g.segs || [], delay, drawn: g.fpsMed || 0, kbps: g.kbps || 0, got: g.kbpsMed || 0, codec: g.codec || '', ...v };
}

/** What the admin page says of a recording's `pace` (lib/pace.js): the server's side, then the connection's. */
export function paceFacts(p) {
  if (!p) return [];
  const s = (ms) => `${(ms / 1000).toFixed(1)} s`;
  const c = p.pics, a = (n) => n.toFixed(1);
  return [...(c && c.src != null ? [['Sent by the service', [c.size, `${a(c.src)} pictures a second`, c.lost ? `${c.lost} dropped by the server’s browser` : ''].filter(Boolean).join(', ')]] : []),
    ['Recording', [p.gaps ? `stopped ${p.gaps} time${p.gaps === 1 ? '' : 's'}, ${s(p.gapMax)} at most` : 'kept up', c ? `${a(c.rec)} pictures a second` : '',
      c && c.low != null && c.rec - c.low > 1 ? `${a(c.low)} in its lowest half minute${c.lowSrc != null ? `, when the service sent ${a(c.lowSrc)}` : ''}` : ''].filter(Boolean).join('; ')],
    ['Waited for the connection', p.waited >= 500 ? `${s(p.waited)}, ${s(p.waitMax)} at most` : 'no']];
}
