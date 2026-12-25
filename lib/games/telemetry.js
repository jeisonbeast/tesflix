// Game-stream telemetry: one JSON-lines file per session under
// CONFIG_DIR/telemetry, so a test drive can be reviewed afterwards.
// Lines: {t:"start", ...settings}, {t:"server", ...2 s window}, {t:"car", ...}
// (the car's own stats, every 2 s), {t:"event", ...} and {t:"end", ...}.
// Every line has `ms`: milliseconds since the session started.
// Every service's `car` line has the same `delay` object (public/game-delay.js, and routeDelay below), so sessions can be
// compared across services.
import fs from 'node:fs';
import path from 'node:path';
import { settings } from '../config.js';
import * as who from '../who.js';

const KEEP = 60; // sessions kept
const dir = () => path.join(settings.configDir, 'telemetry');

// ---- the delay figures ----
const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 1e7 ? Math.round(v * 10) / 10 : null);
// What the page may say in its `delay` object (it comes over a socket a friend can hold: numbers only, these names only).
const PAGE_DELAY = ['drawMedMs', 'drawP95Ms', 'drawN', 'pageRttMs', 'pageRttMaxMs', 'pageRttN', 'directRttMs', 'arriveGapMaxMs', 'fps', 'kbps', 'w', 'h'];

/**
 * The route delay estimate of one report period, worked out the same way for every service: about how long a picture
 * takes from leaving the service's network side to being drawn on the vehicle's canvas.
 *   routeMs = half of each round trip on the picture's way + the page's median wait from arrival to drawn
 * The round trips: GeForce NOW's page to its rig (`directRttMs`: routeOf "direct"); for a service relayed by this server,
 * the service to this server (`svcRttMs`, the helper's own figure) and this server to the page (`pageRttMs`, which waits
 * behind any pictures already queued on the socket): routeOf "via server", or "via server, no service leg" where the
 * service's leg isn't known (a PlayStation: chiaki measures none while streaming), which leaves that leg out.
 * Half a round trip stands for one way, true only when both ways are alike (mobile data's way up is often the slower).
 * NOT in it, for any service: the service's own capture and encoding; the picture's own transfer time (its first packet
 * to its last); the vehicle screen's refresh after drawing; the time this server spends passing a picture on (well
 * under a millisecond, unless Auto quality has it make a smaller picture: that encoder's time is not counted); and the
 * controller's way up to the game, which nothing here measures. So it is for comparing routes, not a press-to-picture time.
 */
export function routeDelay(d) {
  if (!d || d.drawMedMs == null) return { routeMs: null, routeOf: null };
  if (d.directRttMs != null) return { routeMs: num(d.directRttMs / 2 + d.drawMedMs), routeOf: 'direct' };
  if (d.pageRttMs == null) return { routeMs: null, routeOf: null };
  if (d.svcRttMs == null) return { routeMs: num(d.pageRttMs / 2 + d.drawMedMs), routeOf: 'via server, no service leg' };
  return { routeMs: num((d.svcRttMs + d.pageRttMs) / 2 + d.drawMedMs), routeOf: 'via server' };
}

/** A `car` line's vibration figures (GeForce NOW's page, gfn-stream.js rumbleMeter): numbers only, these names only. */
export const carRumble = (r) => ({ n: num(r && r.n), gapMaxMs: num(r && r.gapMaxMs) });

/** A `car` line's delay object made safe and whole: the page's numbers, the service's leg as this server last heard it, the route delay. */
export function carDelay(fromPage, svc) {
  const d = {};
  for (const k of PAGE_DELAY) d[k] = num(fromPage && fromPage[k]);
  d.svcRttMs = svc && svc.rttMs != null ? num(svc.rttMs) : null;
  return Object.assign(d, routeDelay(d));
}

export function startSession(meta) {
  const t0 = Date.now();
  const name = `${new Date(t0).toISOString().replace(/[:.]/g, '-')}-${String(meta.kind || 'game').replace(/\W/g, '')}.jsonl`;
  let out = null;
  try {
    fs.mkdirSync(dir(), { recursive: true });
    out = fs.createWriteStream(path.join(dir(), name), { flags: 'a' });
    out.on('error', () => { out = null; });
    prune();
  } catch { out = null; }
  // What the vehicle's page reports comes over a socket a friend can hold too: one such line a second, none over 4,000
  // letters, and no more than 8 MB a session, so the folder can't be filled from outside.
  let bytes = 0, lastCar = 0;
  const write = (o) => {
    if (!out) return;
    const now = Date.now();
    if (o && o.t === 'car') { if (now - lastCar < 900) return; lastCar = now; }
    let line; try { line = JSON.stringify({ ...o, ms: now - t0 }); } catch { return; }
    if (line.length > 4000 || (bytes += line.length) > 8 * 1024 * 1024) return;
    out.write(line + '\n');
  };
  // Whose game it is, as lib/log.js keeps people ('owner' or 'friend:<id>'): the admin page's Sessions says who played.
  const w = who.ctx();
  write({ t: 'start', at: new Date(t0).toISOString(), who: w.role === 'friend' ? `friend:${w.uid}` : 'owner', ...meta, car: String(meta.car || '').slice(0, 12) }); // (car: the screen it is played on, as lib/sessions.js keeps it)
  let svc = null; // the way between this server and the service, as its helper last said (relay.js); stale after 10 s
  return {
    name,
    log: write,
    /** The vehicle page's two-second report: its `delay` object is rebuilt here (numbers only) with the route delay, and its `rumble` too. */
    car(s) {
      if (!s || typeof s !== 'object') return;
      const fresh = svc && Date.now() - svc.at < 10e3 ? svc.o : null;
      const { rumble, ...rest } = s;
      write({ ...rest, ...(s.delay && typeof s.delay === 'object' ? { delay: carDelay(s.delay, fresh) } : {}), ...(rumble && typeof rumble === 'object' ? { rumble: carRumble(rumble) } : {}), t: 'car' });
    },
    /** What a helper says of the way to the service (numbers only: relay.js svcFigures). */
    service(o) { svc = { o, at: Date.now() }; },
    end(o) { write({ t: 'end', ...o }); try { out && out.end(); } catch {} out = null; },
  };
}

function prune() {
  const files = fs.readdirSync(dir()).filter(f => f.endsWith('.jsonl')).sort();
  for (const f of files.slice(0, Math.max(0, files.length - KEEP))) { try { fs.unlinkSync(path.join(dir(), f)); } catch {} }
}

// Sessions, newest first, each with a short summary for picking one to read.
export function list() {
  let files = [];
  try { files = fs.readdirSync(dir()).filter(f => f.endsWith('.jsonl')).sort().reverse(); } catch { return []; }
  return files.map((f) => {
    const s = { file: f, size: 0 };
    try {
      const text = fs.readFileSync(path.join(dir(), f), 'utf8');
      s.size = text.length;
      const lines = text.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
      const start = lines.find(l => l.t === 'start') || {}, end = lines.find(l => l.t === 'end');
      const car = lines.filter(l => l.t === 'car' && l.audio), srv = lines.filter(l => l.t === 'server');
      const sum = (a, k) => a.reduce((n, l) => n + (Number(k(l)) || 0), 0);
      Object.assign(s, {
        at: start.at, kind: start.kind, who: start.who || '', route: start.route || '', game: start.game || (lines.find(l => l.t === 'event' && l.ev === 'game') || {}).name || '', console: start.console || '', car: start.car || '', height: start.height, fps: start.fps, kbps: start.kbps, codec: { h264: 'H.264', h265: 'HEVC' }[(lines.filter(l => l.t !== 'car' && l.codec).at(-1) || {}).codec] || (['xbox', 'xhome', 'gfn'].includes(start.kind) ? 'H.264' : ''),
        seconds: Math.round((lines.at(-1) || { ms: 0 }).ms / 1000), ended: end ? end.reason || '' : '(still running or cut off)',
        audioUnderruns: sum(car, l => l.audio.underruns), audioTrimmedMs: sum(car, l => l.audio.trimmedMs),
        audioGapsOver40ms: sum(car, l => l.net && l.net.audioGaps40), worstAudioGapMs: Math.max(0, ...car.map(l => (l.net && l.net.audioGapMax) || 0)),
        videoDroppedCar: sum(car, l => l.video && l.video.dropped), videoSkippedServer: sum(srv, l => l.vSkipped),
        worstBacklogKB: Math.round(Math.max(0, ...srv.map(l => l.backlogMax || 0)) / 1024),
        worstStallMs: Math.max(0, ...car.map(l => l.stallMax || 0)), worstWaitMs: Math.max(0, ...car.map(l => (l.delay && l.delay.arriveGapMaxMs) || 0)),
        shown: sum(car, l => l.video && l.video.decoded), segs: phases(lines),
        // GeForce NOW's vibration: messages read, and the longest wait from one still vibrating to the next.
        rumbleN: sum(lines, l => l.t === 'car' && l.rumble && l.rumble.n), rumbleGapMaxMs: Math.max(0, ...lines.map(l => (l.t === 'car' && l.rumble && l.rumble.gapMaxMs) || 0)),
        // The delay figures over the whole session (each the median of its two-second periods; routeP95Ms the 95th), to set sessions side by side.
        ...delaySummary(lines.filter(l => l.t === 'car' && l.delay).map(l => l.delay), srv),
      });
    } catch {}
    return s;
  });
}

// How a game went along the way, for its bar on the admin page, as lib/sessions.js segments: [what, seconds] in order.
//   'wait' until its first picture, 'ok', 'stall' no new picture for over a second, 'lag' slow to respond (over LAG_MS),
//   'slow' a fifth or more of the pictures lost on the way here (not a game that makes fewer: a still desktop, one that
//   runs at 30), 'low' on Auto, a smaller or slower picture than asked for, 'gap' no report from the page. 'lag' and 'slow' show from SHORT seconds up: one bad report is no stretch.
export const LAG_MS = 100, LOST = 0.2;
const SHORT = 6;
export function phases(lines) {
  const cars = lines.filter(l => l.t === 'car' && l.video), secs = Math.min(86400, Math.round((lines.at(-1) || { ms: 0 }).ms / 1000));
  const first = cars.find(l => l.video.decoded > 0);
  if (!first || secs < 2) return [];
  const mark = new Array(secs).fill('gap'), fill = (from, to, k) => { for (let i = Math.max(0, Math.round(from)); i < Math.min(secs, Math.round(to)); i++) mark[i] = k; };
  const skipped = lines.filter(l => l.t === 'server'), start = lines.find(l => l.t === 'start') || {};
  const levels = lines.filter(l => l.t === 'event' && l.ev === 'quality');
  const lower = (ms) => { const q = levels.filter(l => l.ms <= ms).at(-1); return !!q && ((q.height > 0 && q.height < start.height) || (q.fps > 0 && q.fps < start.fps)); };
  let at = Math.max(0, first.ms / 1000 - 2), si = 0;
  const began = at;
  for (const l of cars) {
    const end = l.ms / 1000;
    if (end <= at) continue;
    let lost = l.video.dropped || 0;
    while (si < skipped.length && skipped[si].ms <= l.ms) lost += skipped[si++].vSkipped || 0;
    const d = l.delay || {}, drawn = l.video.decoded || 0;
    fill(end - at > 10 ? end - 2 : at, end, lost > 0 && lost >= LOST * (drawn + lost) ? 'slow' : d.routeMs > LAG_MS ? 'lag' : lower(l.ms) ? 'low' : 'ok');
    at = end;
  }
  if (secs - at < 10) fill(at, secs, mark[Math.round(at) - 1] || 'ok');
  for (const l of cars) { const ms = Math.max(l.stallMax || 0, (l.delay && l.delay.arriveGapMaxMs) || 0); if (ms >= 1000) fill(Math.max(began, l.ms / 1000 - ms / 1000), l.ms / 1000, 'stall'); }
  fill(0, began, 'wait');
  const runs = (a) => a.reduce((o, [k, n]) => { if (n && o.length && o.at(-1)[0] === k) o.at(-1)[1] += n; else if (n) o.push([k, n]); return o; }, []);
  return runs(runs(mark.map(k => [k, 1])).map(([k, n]) => [(k === 'lag' || k === 'slow') && n < SHORT ? 'ok' : k, n]));
}

const rank = (list, p) => { const s = list.filter(v => typeof v === 'number').sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))] : null; };
export function delaySummary(delays, srv = []) {
  const of = (k, p = 0.5) => rank(delays.map(d => d[k]), p);
  const ways = {}; for (const d of delays) if (d.routeOf) ways[d.routeOf] = (ways[d.routeOf] || 0) + 1;
  return {
    routeMedMs: of('routeMs'), routeP95Ms: of('routeMs', 0.95), routeMaxMs: of('routeMs', 1), routeOf: Object.keys(ways).sort((a, b) => ways[b] - ways[a])[0] || '',
    drawMedMs: of('drawMedMs'), drawP95Ms: of('drawP95Ms'), pageRttMedMs: of('pageRttMs'), svcRttMedMs: of('svcRttMs'), directRttMedMs: of('directRttMs'),
    fpsMed: of('fps'), kbpsMed: of('kbps'), worstBacklogMs: Math.max(0, ...srv.map(l => l.backlogMs || 0)),
  };
}

export function file(name) {
  if (!/^[\w.-]+\.jsonl$/.test(name)) return null;
  const f = path.join(dir(), name);
  return fs.existsSync(f) ? f : null;
}
