// What the admin page reads (public/admin.html, at /admin): the owner's alone. Each answer is put together here from what
// the server already keeps (lib/tickets.js, lib/log.js, lib/selfcheck.js, the vehicles' own facts), with people given
// their names, which the records themselves never hold.
import * as config from './config.js';
import { settings } from './config.js';
import * as tickets from './tickets.js';
import * as sessions from './sessions.js';
import * as telemetry from './games/telemetry.js';
import * as ps from './games/ps.js';
import * as log from './log.js';
import * as selfcheck from './selfcheck.js';
import * as friends from './friends.js';
import * as remote from './remote.js';
import * as browser from './browser.js';
import * as update from './update.js';
import * as live from './live.js';
import * as mirror from './mirror.js';
import * as watch from './watch.js';
import * as rollup from './rollup.js';
import * as browsermem from './browsermem.js';
import { NAMES as BROWSER_SERVICES } from './players.js';
import { SPECS as WEB_SPECS } from './webservices.js';

// The owner by their Plex name: the account that claimed the server, or the name on the owner's latest sign-in.
const ownerName = () => { const o = config.get().owner; if (o && o.label) return o.label; const s = (config.get().sessions || []).filter(x => x.role !== 'friend' && x.user && x.user !== 'Access code').sort((a, b) => (b.seen || 0) - (a.seen || 0))[0]; return s ? s.user : 'Owner'; };
const nameOf = (w) => { if (!w) return 'Someone'; if (w === 'owner') return ownerName(); const f = friends.get(String(w).replace(/^friend:/, '')) || {}; return f.title || f.username || 'A friend'; };
const browserOf = (ua) => { const m = /(Chrome|Firefox|Version)[/]([0-9]+)/.exec(String(ua || '')); const kind = /Tesla|QtCarBrowser/i.test(ua) ? 'Tesla' : /iPhone|iPad/.test(ua) ? 'iPhone or iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Tesla or Linux' : 'Browser'; return { kind, browser: m ? `${m[1] === 'Version' ? 'Safari' : m[1]} ${m[2]}` : '' }; };
const vehicles = () => Object.entries(config.get().vehicles || {}).map(([id, v]) => ({ id: id.slice(0, 12), sid: log.screenId(id), full: id, who: v.who, screen: v.screen || '', role: v.role || 'front', build: v.build || '', first: v.first || 0, seen: v.seen || 0, ...browserOf(v.ua), online: remote.screenOnline(id) }));
const vehicleOf = (list, car) => { const v = car && list.find(x => x.id === String(car).slice(0, 12)); return v ? { sid: v.sid, kind: v.kind, role: v.role, screen: v.screen, browser: v.browser, build: v.build } : null; };
// What a screen is showing, in a few words.
function doing(state) {
  const s = state || {};
  if (s.view === 'player') return [s.title, s.sub].filter(Boolean).join(', ') || 'Watching';
  if (s.view === 'game') return s.title ? `Playing ${s.title}` : 'Playing a game';
  if (s.view === 'music' && (s.title || s.artist)) return [s.title, s.artist].filter(Boolean).join(', ');
  return s.view && s.view !== 'offline' ? 'Browsing' : '';
}
// Is a screen playing now, by its own report? (Paused, browsing, a page: no. A game: yes.)
const playingNow = (s) => !!s && (s.view === 'game' || ((s.view === 'player' || s.view === 'music') && s.state === 'playing'));
// A stream's X-Video, converted by this server's own encoder (not Plex's, not a hidden browser's recording, not sent as it is).
const isHere = (mode) => /^transcode:/.test(String(mode || '')) && mode !== 'transcode:plex';
const mbps = (x) => Math.round((x || 0) * 10) / 10;
const brief = (t) => ({ n: t.n, svc: t.svc, op: t.op, title: t.title, code: t.code, state: t.state, back: !!t.back, first: t.first, last: t.last, count: t.count, people: t.people.map(nameOf), firstBuild: t.firstBuild });
// Did the same thing work for the same person soon after the latest failure? (Something timed for that service within ten minutes.)
function recovered(t) {
  const at = t.times[0];
  if (!at || !t.svc) return false;
  return log.read({ kind: 'time', svc: t.svc, n: 1000 }).some(r => r.who === at.who && r.at > at.at && r.at < at.at + 10 * 60e3 && !r.slow);
}

// ---- Figures over days (the charts) -------------------------------------------------------------------------------
// Days and hours are the owner's own: the page sends its time zone (?tz=), the server's is used without one. The log's
// figures come summed up a day at a time (lib/rollup.js); sessions and games from what is kept of them.
const tzOf = (req) => typeof req.query.tz === 'string' ? req.query.tz.slice(0, 64) : '';
/** A moment's weekday (Monday 0) and hour in that zone. */
function clockIn(tz) {
  const o = { weekday: 'short', hour: 'numeric', hourCycle: 'h23' }, W = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };
  let f;
  try { f = new Intl.DateTimeFormat('en-US', { ...o, timeZone: tz || undefined }); f.format(0); } catch { f = new Intl.DateTimeFormat('en-US', o); }
  return (at) => { const p = f.formatToParts(at); return [W[(p.find(x => x.type === 'weekday') || {}).value] || 0, Number((p.find(x => x.type === 'hour') || {}).value || 0) % 24]; };
}
const median = (a) => a.length ? rollup.quantile(a, 0.5) : null;
// Games' records are read from their files (lib/games/telemetry.js): read again at most every 30 s for the figures.
let gamesMemo = { at: 0, list: [] };
const gamesKept = (fresh) => { if (fresh || Date.now() - gamesMemo.at > 30e3) gamesMemo = { at: Date.now(), list: telemetry.list().filter(g => g.at).map(g => ({ ...sessions.fromGame(g), id: g.kind })) }; return gamesMemo.list; };
/** Every session and game kept, each with how it went. */
const keptSessions = (now, fresh) => [...sessions.list().map(s => ({ ...s, id: s.svc, ...sessions.verdict(s, now) })), ...gamesKept(fresh)];
/** Minutes watched each day of `list`, by kind (video, music, game), by the day each began. */
function watchedByDay(rows, list, key) {
  const at = new Map(list.map((d, i) => [d, i])), out = { video: list.map(() => 0), music: list.map(() => 0), game: list.map(() => 0) };
  for (const r of rows) { const i = at.get(key(r.start)); if (i != null && out[r.kind]) out[r.kind][i] += sessions.watched(r) / 60; }
  for (const k of Object.keys(out)) out[k] = out[k].map(m => Math.round(m));
  return out;
}
const judged = (rows) => { const good = rows.filter(r => r.v === 'good').length, rough = rows.filter(r => r.rough).length; return { good, rough, n: good + rough }; };
/** Minutes watched in each hour of the week (Monday first), everyone together, over the days in `days`. */
function hoursOfWeek(rows, days, key, tz) {
  const grid = Array.from({ length: 7 }, () => Array(24).fill(0)), parts = clockIn(tz);
  for (const r of rows) {
    if (!days.has(key(r.start))) continue;
    const end = r.start + sessions.watched(r) * 1000; // (drawn from its start: a pause in the middle is not placed)
    for (let t = r.start; t < end;) { const next = Math.min(end, (Math.floor(t / 36e5) + 1) * 36e5); const [d, h] = parts(t); grid[d][h] += (next - t) / 60e3; t = next; }
  }
  return grid.map(row => row.map(m => Math.round(m)));
}

// Where the code is kept: a build's hash links to its commit there, the version to the page itself (here and in
// Settings → About, which gets it with the session). REPO_URL moves it.
export const REPO = String(process.env.REPO_URL || 'https://github.com/jeisonbeast/tesflix').replace(/[/]+$/, '');
// This copy's own line in Settings → About and at the foot of the admin page, beside the version. (TesFlix itself is TesFlix/tesflix: UPSTREAM.)
export const CUSTOM = 'Custom Version By Jeison';
export const UPSTREAM = 'https://github.com/TesFlix/tesflix';
// This copy's own release: its number only goes up, whatever version of TesFlix it is built on (docs/releases.md has each one).
export const RELEASE = 5;
export function mount(app, { adminOnly, version, build, str, streams = () => [] }) {
  rollup.start(); // (days not yet summed up are, in the background, a minute after the start)
  browsermem.start(); // (each hidden Chrome's memory, once a minute, for the Server view's table)
  const people =() => [{ who: 'owner' }, ...friends.everyone().filter(f => f.on && !f.declined).map(f => ({ who: `friend:${f.uid}`, uid: f.uid }))];
  // A person's screens that are on (lib/remote.js online(): each with whose it is and what it reports).
  const screensOf = (p, online) => online.filter(c => c.who && (p.uid ? c.who.role === 'friend' && String(c.who.uid) === String(p.uid) : c.who.role !== 'friend'));
  // The line that is always there, the same on every view: Live and People count from the same screens' reports.
  // Playing: screens whose report says playing (a game: playing). Converted here: this server's own conversions (not Plex's).
  const statusNow = (online = remote.online()) => {
    const conv = streams().filter(e => isHere(e.mode));
    return { open: tickets.raw().filter(t => t.state === 'open').length, connected: people().filter(p => screensOf(p, online).length).length, playing: online.filter(c => playingNow(c.state)).length,
      converted: conv.length, browsers: browser.count(), browsersMax: browser.MAX, sending: mbps(live.total().rate(5)), upSecs: Math.round(process.uptime()), version, build, repo: REPO, custom: CUSTOM, release: RELEASE };
  };

  // The front page: what needs the owner, what was dealt with without them, who is here, and what was refused.
  app.get('/api/admin/today', adminOnly(async (req, res) => {
    const now = Date.now(), day0 = new Date().setHours(0, 0, 0, 0), all = tickets.raw(), veh = vehicles();
    const todo = [], dealt = [];
    for (const t of all.filter(x => x.state === 'open').sort((a, b) => b.last - a.last)) {
      const lately = t.times.filter(x => now - x.at < 864e5).length;
      const row = { ...brief(t), lately };
      if (!t.back && lately < 3 && recovered(t)) { if (t.last >= day0) dealt.push({ at: t.last, kind: 'worked', ticket: row }); }
      else todo.push({ kind: 'ticket', ticket: row });
    }
    const up = update.info();
    if (up.available) todo.push({ kind: 'update', running: up.running, latest: up.latest });
    for (const r of log.read({ kind: 'note', n: 1000 })) if (r.at >= day0 && r.op === 'sign-in ended by the service') dealt.push({ at: r.at, kind: 'signedout', who: nameOf(r.who), svc: r.svc });
    const began = now - process.uptime() * 1000, bad = selfcheck.latest().checks.filter(c => !c.ok);
    if (began >= day0) dealt.push({ at: began, kind: 'restart', build, ok: !bad.length });
    const online = remote.online();
    const rows = people().map(p => {
      const mine = veh.filter(v => v.who === p.who).sort((a, b) => b.seen - a.seen);
      const here = screensOf(p, online);
      const use = friends.usage(p.uid || 'owner'), says = here.map(c => doing(c.state)).filter(Boolean);
      return { who: p.who, name: nameOf(p.who), connected: here.length, doing: says.find(d => d !== 'Browsing') || says[0] || '', vehicles: mine.slice(0, 4).map(v => ({ sid: v.sid, kind: v.kind, role: v.role, screen: v.screen, online: v.online })),
        seen: Math.max(0, ...mine.map(v => v.seen), p.uid ? (friends.get(p.uid) || {}).seenAt || 0 : 0), month: use ? use.month : null,
        problems: all.reduce((n, t) => n + t.times.filter(x => x.who === p.who && x.at >= day0).length, 0) };
    });
    const refused = await rollup.refusedList(30);
    res.json({
      status: statusNow(online),
      todo: todo.slice(0, 12), more: Math.max(0, todo.length - 12), dealt: dealt.sort((a, b) => b.at - a.at).slice(0, 12), people: rows,
      refusals: refused.slice(0, 30).map(r => ({ ...r, name: nameOf(r.who), often: r.n >= 20 })),
      week: await thisWeek(tzOf(req), now),
    });
  }));
  // Today's tiles: the last 14 days, day by day (the week before, then this one): watched, how much went smoothly, a
  // video's first picture, times something failed.
  async function thisWeek(tz, now) {
    const key = rollup.dayKey(tz), list = rollup.dayList(14, key, now), at = new Map(list.map((d, i) => [d, i]));
    const kept = keptSessions(now), w = watchedByDay(kept, list, key), d = await rollup.daily(14, { tz }, now);
    const runs = sessions.sittings(kept), smooth = list.map(() => []);
    for (const r of runs) { const i = at.get(key(r.start)); if (i != null) smooth[i].push(r); }
    return { days: list, watched: list.map((_, i) => w.video[i] + w.music[i] + w.game[i]), smooth: smooth.map(judged),
      first: d.first, firstWeek: median(d.firstRaw.slice(7).flat()), firstBefore: median(d.firstRaw.slice(0, 7).flat()),
      fails: d.fails.map(x => Object.values(x).reduce((a, b) => a + b, 0)), full: d.full };
  }
  const buildsRan = () => (config.get().builds || []).map(b => ({ build: b.build, at: b.at }));

  // Speed: how long things take to start, by what and how it started, against this server's own 30 days and what is
  // expected of its kind; the requests that kept people waiting, by service and route, with their bands of time; the
  // three figures of this server's normal. All from the summed-up log (lib/rollup.js).
  app.get('/api/admin/speed', adminOnly(async (req, res) => {
    const days = Number(req.query.days) === 7 ? 7 : 30, tz = tzOf(req), now = Date.now();
    const list = await rollup.summary(days, now), reqs = await rollup.requests(days, {}, now), d = await rollup.daily(days, { tz }, now), share = await rollup.slowShare(days, now);
    const fig = (a) => a.length ? { typical: rollup.quantile(a, 0.5), most: rollup.quantile(a, 0.9), n: a.length } : null;
    res.json({ days, list, requests: reqs.filter(r => r.slow || r.failed).slice(0, 25),
      daily: { days: d.days, slow: d.slow, failed: d.failed, n: d.n, first: d.first, cold: d.cold, full: d.full },
      tiles: { first: fig(d.firstRaw.flat()), cold: fig(d.coldRaw.flat()), slow: share }, builds: buildsRan(), names: SVC });
  }));

  // Live: who is here now, on which screens, what each plays, how it goes out and how hard the server works for it, and
  // whether it struggled in the last five minutes. Only from what the server holds in memory (the screens' reports, the
  // streams going out and their meters, the hidden browsers, the log's last records, the sessions, the last look at its
  // processes: lib/live.js): no log file is read, so the page can ask every 5 s.
  app.get('/api/admin/live', adminOnly((req, res) => { res.set('Cache-Control', 'no-store'); res.json(liveNow()); }));
  const GAMES = { pc: 'PC', ps: 'PlayStation', xbox: 'Xbox Cloud', xhome: 'Xbox', gfn: 'GeForce NOW' };
  const txt = (v, n = 200) => (typeof v === 'string' ? v.slice(0, n) : '');
  function liveNow(now = Date.now()) {
    const online = remote.online(), sys = live.system(), pipes = mirror.streams(), ents = streams(), brs = browser.list(), veh = vehicles();
    const since = now - 5 * 60e3, probs = log.read({ kind: 'problem', n: 1000 }).filter(r => r.at >= since), recent = sessions.recent(since), open = tickets.raw().filter(t => t.state === 'open');
    const rate = (m) => (m ? mbps(m.rate(5, now)) : 0), series = (m) => (m ? m.series(24, 5, now) : []);
    const newest = (list) => list.slice().sort((a, b) => b.at - a.at)[0] || null;
    // A hidden browser's CPU, and its memory as it really is (lib/browsermem.js: each process's share, not the sum of their
    // RSS, which counts what they share once for each); the RSS only until that has been read.
    browsermem.now();
    const treeOf = (b) => { let cpu = null, rss = 0, seen = false; for (const pid of b.pids || []) { const u = live.usage(pid, { tree: true }); if (!u) continue; seen = true; rss += u.rss; if (u.cpu != null) cpu = (cpu || 0) + u.cpu; } const m = browsermem.of(b); return seen || m ? { cpu, mb: m ? m.mb : Math.round(rss / 1048576) } : null; };
    const usedBrowsers = new Set();
    const screen = (c, p, devices) => {
      const s = c.state || {}, id = c.id, car = id.slice(0, 12), uid = p.uid ? String(p.uid) : 'owner', lead = remote.leadOf(id);
      const out = { key: log.screenId(id), name: remote.nameOf(id), kind: (veh.find(v => v.id === car) || {}).kind || '', role: remote.roleOf(id) || 'main', view: s.view || '' };
      if (lead) Object.assign(out, { following: log.screenId(lead), level: remote.levelOf(lead, id) });
      const shows = s.view === 'player' || s.view === 'music' || s.view === 'game';
      if (shows) {
        const sync = s.sync && Number(s.sync.at) ? s.sync : null, dur = Number(s.duration) || 0;
        let t = Number(s.time) || 0;
        if (s.state === 'playing' && sync) t += Math.max(0, Math.min(30, (now - sync.at) / 1000)) * (Number(sync.rate) || 1); // (where it is now: its report is up to 5 s old)
        Object.assign(out, { svc: s.view === 'game' ? GAMES[s.kind] || 'Game' : SVC[s.sk] || BROWSER_SERVICES[s.sk] || txt(s.sk, 24), title: txt(s.title), sub: txt(s.view === 'music' ? s.artist : s.sub),
          state: s.view === 'game' ? 'playing' : txt(s.state, 20), t: Math.round(dur ? Math.min(t, dur) : t), dur: Math.round(dur), live: !!s.live });
      }
      // How it goes out: a following screen reads the main screen's own stream (lib/mirror.js); a main screen's stream, by its X-Video.
      let meter = null, how = null, srv = null, at = 0;
      if (lead) { how = { kind: 'copy' }; meter = live.copyMeter(`c:${id}`); }
      else if (shows) {
        const pipe = newest(pipes.filter(x => x.car === id)), ent = newest(ents.filter(e => e.car === id)), mode = pipe ? pipe.mode : ent ? ent.mode : '';
        const [svcKey, enc] = mode.split(':'), height = (pipe && pipe.height) || (ent && ent.height) || Number(s.height) || 0;
        const inBrowser = BROWSER_SERVICES[svcKey] || (BROWSER_SERVICES[s.sk] && (mode === 'audio' || mode === 'spotify')) ? (BROWSER_SERVICES[svcKey] ? svcKey : s.sk) : '';
        if (s.view === 'game') how = { kind: 'game', away: s.kind === 'gfn' };
        else if (inBrowser) {
          const b = brs.find(x => String(x.uid) === uid && x.name === inBrowser);
          if (b) usedBrowsers.add(b);
          how = { kind: 'browser', slot: b ? b.n + 1 : 0, of: browser.MAX, encoder: mode === 'audio' ? '' : enc || '', height: mode === 'audio' ? 0 : height, sound: mode === 'audio' };
          srv = b ? treeOf(b) : null;
        } else if (mode === 'copy' || mode === 'copy:hevc') how = { kind: 'as-is', height, hevc: mode === 'copy:hevc' };
        else if (mode === 'transcode:plex') how = { kind: 'plex', height };
        else if (isHere(mode)) how = { kind: 'here', encoder: enc || '', height, kbps: (ent && ent.kbps) || 0 };
        else if (mode === 'audio') how = { kind: 'sound' };
        if (!srv && ent && how && how.kind !== 'browser') { const u = live.usage(ent.pid); if (u) srv = { cpu: u.cpu, mb: Math.round(u.rss / 1048576) }; }
        meter = pipe ? pipe.meter : null;
        at = (pipe && pipe.at) || (ent && ent.at) || 0;
      }
      Object.assign(out, { how, srv, since: at, rate: rate(meter), series: series(meter) });
      // The last five minutes: stalls its page reported (its session, each minute) and problems recorded for this screen.
      const stalls = [];
      for (const x of recent) if (x.who === p.who && x.car === car) for (const e of x.tl || []) if (e[1] === 's' && x.start + e[0] * 1000 >= since) stalls.push(x.start + e[0] * 1000);
      const mine = probs.filter(r => r.who === p.who && r.car === car), last = Math.max(0, ...stalls, ...mine.map(r => r.at));
      const ticket = (mine.length || stalls.length) ? open.find(t => t.times.some(x => x.who === p.who && x.at >= since && (!x.car || x.car === car))) : null;
      out.lately = stalls.length || mine.length ? { stalls: stalls.length, problems: mine.length, last, ticket: ticket ? ticket.n : 0 } : null;
      out.phones = remote.phonesOnline(id).map(x => ({ name: txt(x.name, 60) }));
      out.devices = devices.filter(d => d.car === id).map(d => { const m = live.copyMeter(`w:${d.id}`); return { key: String(d.id).slice(0, 8), name: txt(d.name, 60), level: d.level, rate: rate(m), series: series(m) }; });
      return out;
    };
    const active = [], idle = [];
    for (const p of people()) {
      const mine = screensOf(p, online);
      if (!mine.length) continue;
      const uid = p.uid ? String(p.uid) : 'owner', devices = watch.listFor(uid).filter(d => d.online);
      const list = mine.map(c => screen(c, p, devices));
      // A following screen goes under the main screen it follows; one on its own stands by itself.
      const top = list.filter(x => !x.following || !list.some(y => y.key === x.following));
      for (const x of top) x.followers = list.filter(y => y.following === x.key);
      top.sort((a, b) => (a.role === 'main' ? 0 : 1) - (b.role === 'main' ? 0 : 1) || a.name.localeCompare(b.name));
      const spare = brs.filter(b => String(b.uid) === uid && !usedBrowsers.has(b)).map(b => ({ svc: BROWSER_SERVICES[b.name] || b.name, slot: b.n + 1, of: browser.MAX, unused: Math.max(0, now - (b.usedAt || now)), starting: b.starting, srv: treeOf(b) }));
      const m = live.personMeter(uid), row = { who: p.who, name: nameOf(p.who), rate: rate(m), series: series(m), screens: top, browsers: spare };
      (list.some(x => x.view === 'player' || x.view === 'music' || x.view === 'game') ? active : idle).push(row);
    }
    const conv = ents.filter(e => isHere(e.mode)), mem = sys.memory;
    const browsersMb = brs.reduce((n, b) => n + ((treeOf(b) || {}).mb || 0), 0);
    return { at: now, status: statusNow(online), peopleN: people().length, people: active, idle,
      server: { screens: online.length, playing: online.filter(c => playingNow(c.state)).length, converted: conv.length, encoders: [...new Set(conv.map(e => e.mode.slice(10)))], browsers: brs.length, browsersMax: browser.MAX,
        memory: mem ? { usedMb: Math.round(mem.used / 1048576), limitMb: Math.round(mem.limit / 1048576), of: mem.of } : null, browsersMb, looked: sys.at, sending: rate(live.total()), series: series(live.total()) } };
  }

  // With the list: times something failed each day for 30 days, by service (the chart above it), and the builds run.
  app.get('/api/admin/tickets', adminOnly(async (req, res) => {
    const state = ['open', 'fixed', 'ignored'].includes(req.query.state) ? req.query.state : '', w = req.query.who ? str(req.query.who, 80) : '';
    const d = await rollup.daily(30, { tz: tzOf(req) });
    res.json({ counts: tickets.counts(), list: tickets.raw().filter(t => (!state || t.state === state) && (!w || t.people.includes(w))).sort((a, b) => b.last - a.last || b.n - a.n).map(brief),
      fails: { days: d.days, bySvc: d.fails, full: d.full }, builds: buildsRan() });
  }));
  // One ticket whole: each time with the person's name and their vehicle's facts, when it began against the builds the server has run, and the block to pass on.
  app.get('/api/admin/tickets/:n', adminOnly((req, res) => { const t = whole(req.params.n); if (!t) return res.status(404).json({ error: 'No such problem' }); res.json(t); }));
  app.post('/api/admin/tickets/:n', adminOnly((req, res) => {
    const b = req.body || {};
    if (!tickets.set(req.params.n, { state: b.state === undefined ? undefined : str(b.state, 10), notes: b.notes === undefined ? undefined : String(b.notes) })) return res.status(404).json({ error: 'No such problem' });
    res.json(whole(req.params.n));
  }));
  const serverLine = () => { const c = selfcheck.latest().checks.filter(x => !x.ok).map(x => x.name); return `Server: ${version} (${build}), encoder ${settings.encoder}${c.length ? `, start-up checks failing: ${c.join('; ')}` : ', start-up checks all passing'}`; };
  function whole(n) {
    const t = tickets.get(n);
    if (!t) return null;
    const veh = vehicles(), ran = config.get().builds || [], since = ran.find(b => b.build === t.firstBuild);
    return { ...t, people: t.people.map(nameOf), times: t.times.map(x => ({ ...x, name: nameOf(x.who), vehicle: vehicleOf(veh, x.car) })),
      began: { buildSince: since ? since.at : 0, running: build, earlier: ran.filter(b => since && b.at < since.at).length },
      bundle: tickets.bundle(n, { lines: [serverLine()] }) };
  }
  app.get('/api/admin/tickets/:n/bundle', adminOnly((req, res) => { const text = tickets.bundle(req.params.n, { lines: [serverLine()] }); if (!text) return res.status(404).json({ error: 'No such problem' }); res.type('text/plain').send(text); }));

  // One person: their vehicles, their problems, what kept them waiting and what they were refused.
  app.get('/api/admin/person', adminOnly(async (req, res) => {
    const w = str(req.query.who, 80);
    if (w !== 'owner' && !friends.get(w.replace(/^friend:/, ''))) return res.status(404).json({ error: 'No such person' });
    const reqs = await rollup.requests(30, { who: w }), refused = await rollup.refusedList(30);
    res.json({ who: w, name: nameOf(w), vehicles: vehicles().filter(v => v.who === w).sort((a, b) => b.seen - a.seen).map(({ full, who: _w, ...v }) => v),
      tickets: tickets.raw().filter(t => t.people.includes(w)).sort((a, b) => b.last - a.last).slice(0, 40).map(brief),
      requests: reqs.filter(r => r.slow || r.failed).slice(0, 20), refusals: refused.filter(r => r.who === w) });
  }));
  // Sessions: each video, sitting of music and game, the latest first, with how it went (lib/sessions.js). A row says
  // only what was recorded: a game's record has no vehicle, a session from an older page has no timeline or title.
  const SVC = { ...BROWSER_SERVICES, plex: 'Plex', jellyfin: 'Jellyfin', xtream: 'Live TV', m3u: 'Live TV', streams: 'Live TV', youtube: 'YouTube', ytmusic: 'YouTube Music', twitch: 'Twitch', spotify: 'Spotify', stremio: 'Stremio', netflix: 'Netflix', ...Object.fromEntries(WEB_SPECS.map(s => [s.id, s.name])) };
  const count = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
  // How the sound kept up and how quick the vehicle's page was (public/player.js pageSpeed). Nothing from a page that
  // didn't measure it (an older build).
  const soundFacts = (s) => !s.speed ? [] : [
    ['Sound gaps', s.gaps ? `${s.gaps} (longest ${s.gapMax} ms)` : 'none'],
    ['Page', [`speed test ${s.speed} ms, ${s.cores} cores`, s.kind === 'video' ? `held up ${s.hitch} ms at most, ${count(s.long, 'long task')}` : '', s.leadMin != null ? `sound lined up ${s.leadMin} ms ahead at least` : ''].filter(Boolean).join('; ')],
  ];
  // ?who= &kind= &rough=1 narrow the list; the counts follow them (sessions.view). Restarts of one title on one screen
  // within five minutes are one row (sessions.sittings), whose parts open from it.
  app.get('/api/admin/sessions', adminOnly((req, res) => {
    const now = Date.now(), veh = vehicles(), times = log.read({ kind: 'time', n: 1000 }), all = tickets.raw();
    sessions.fillWaits().catch(() => {}); // (sessions kept before their wait was: once, in the background)
    const games = gamesKept(true);
    const mb = (kbps) => Math.round(kbps / 100) / 10;
    const shape = (s) => {
      // The wait to start: kept with the session as it began; a game's from what the server still holds in memory.
      const w = s.wait != null ? s : s.kind === 'game' ? sessions.waitFor({ who: s.who, svc: s.id, start: s.start }, times) || {} : {};
      const hit = s.who ? all.find(t => t.times.some(x => x.who === s.who && x.at >= s.start && x.at <= s.end + 60e3)) : null;
      const pic = sessions.pictures(s), segs = s.kind === 'video' ? sessions.segments(s) : s.kind === 'game' ? s.segs : [];
      const stalls = segs.filter(x => x[0] === 'stall'), pc = (x) => `${x.toFixed(1)}%`;
      const facts = s.kind === 'game' ? [
        ['Picture', [s.height ? `${s.height}p${s.fps ? ` at ${s.fps}` : ''} asked for` : '', s.drawn ? `${Math.round(s.drawn)} a second drawn` : ''].filter(Boolean).join(', ')],
        ['Data rate', s.got ? `${mb(s.got)} Mb/s${s.kbps ? `, ${mb(s.kbps)} asked for` : ''}` : ''], ['Sent as', s.codec], ['Route', s.route], ['Pictures dropped', `${s.dropped}${s.dropped ? ` (server skipped ${s.skippedServer}, vehicle dropped ${s.droppedCar})` : ''}`],
        ['Longest freeze', s.freeze ? `${s.freeze} ms` : 'none'], ['Sound gaps', s.gaps ? `${s.gaps} over 40 ms` : 'none'], ['How it ended', s.ended || 'normally'],
      ] : s.kind === 'music' ? [
        ['Songs played', `${s.songs} of ${s.songs + s.errors}`], ['Stalls', s.stalls ? String(s.stalls) : 'none'], ...soundFacts(s),
      ] : [
        ['Picture', [s.size, s.mode].filter(Boolean).join(', ')], ['Frames dropped', pic.lost < 0.05 ? 'none' : pic.measured ? pc(pic.lost) : `${pc(pic.lost)}, not measured against the screen`],
        ['More than the screen draws', pic.over >= 0.05 ? pc(pic.over) : ''],
        ['Drawing', s.turns != null && s.playMs > 0 ? [`up to ${Math.round(s.turns / s.playMs * 1000)} a second`, s.fps ? `stream ${s.fps} a second` : '', s.step ? `sound clock in steps of ${s.step} ms` : ''].filter(Boolean).join('; ') : ''],
        ['Out of view', s.unseen ? `${s.unseen} pictures went by unseen` : ''],
        ['Stalls', !s.stalls ? 'none' : stalls.length ? `${s.stalls} (${stalls.slice(0, 6).map(x => `${x[1]} s`).join(', ')})` : String(s.stalls)], ['Reconnects', s.reconnects ? String(s.reconnects) : 'none'],
        ...sessions.troubleFacts(s),
        ...sessions.paceFacts(s.pace),
        ...soundFacts(s), ['Sent as', s.codec], ['Screen', String(s.screen || '').replace(/ at (\d+\.\d{3,})x/, (m, n) => ` at ${Math.round(Number(n) * 100) / 100}x`)], ['Page build', s.build],
      ];
      if (w.waitHow) facts.push(['Start', w.waitHow]);
      const svc = SVC[s.id] || s.svc || s.id || '';
      const sub = String(s.sub || '').replace(` · ${svc}`, '') === svc ? '' : String(s.sub || '').replace(` · ${svc}`, ''); // (an older page's line carried the service's name: shown once, in its own place)
      return { id: s.sid, kind: s.kind, at: s.start, end: s.end, going: !s.done && now - s.end < 150e3, who: s.who, name: s.who ? nameOf(s.who) : '', svc,
        what: s.kind === 'music' ? count(s.songs + s.errors, 'song') : [s.title, sub].filter(Boolean).join(', '), vehicle: vehicleOf(veh, s.car), secs: sessions.watched(s), open: s.secs, wait: w.wait != null ? w.wait : null,
        v: s.v, went: s.went, rough: s.rough, ticket: hit ? hit.n : 0, segs, facts: facts.filter(f => f[1]), file: s.file || '', delay: s.delay || null };
    };
    const kept = [...sessions.list().map(s => ({ ...s, id: s.svc, ...sessions.verdict(s, now) })), ...games];
    const rows = sessions.sittings(kept).slice(0, 300).map(j => !j.parts ? shape(j) : { ...shape(j), id: j.sid, end: j.end, secs: j.watched, open: j.secs, v: j.v, went: j.went, rough: j.rough, starts: j.starts,
      going: !j.done && now - j.end < 150e3, segs: [], facts: [], ticket: (j.parts.map(shape).find(p => p.ticket) || {}).ticket || 0, parts: j.parts.map(shape) });
    const q = req.query, v = sessions.view(rows, { who: q.who ? str(q.who, 80) : 'all', kind: ['video', 'music', 'game'].includes(q.kind) ? q.kind : 'all', rough: q.rough === '1' });
    const people = [...new Map(rows.filter(r => r.who).map(r => [r.who, r.name])).entries()];
    res.json({ list: v.list, counts: v.counts, secs: v.secs, smooth: v.smooth, rough: v.roughN, unknown: v.unknown, people, since: rows.length ? rows[rows.length - 1].at : 0,
      charts: sessionCharts(kept, veh, tzOf(req), now) });
  }));
  // Sessions' charts, everyone together (a person's own hours are not drawn): watched each day by kind, the hours of the
  // week, and how video went on each kind of vehicle; for 30 days and for the last 7.
  function sessionCharts(kept, veh, tz, now) {
    const key = rollup.dayKey(tz), list = rollup.dayList(30, key, now), week = new Set(list.slice(-7)), all = new Set(list);
    const byVehicle = (inDays) => {
      const groups = new Map();
      for (const s of kept) {
        if (s.kind !== 'video' || !inDays.has(key(s.start))) continue;
        const v = vehicleOf(veh, s.car), name = !v ? 'Not recorded' : `${v.kind}${v.role === 'rear' ? ', joined screen' : v.kind === 'Tesla' ? ', main screen' : ''}`;
        if (!groups.has(name)) groups.set(name, []);
        groups.get(name).push(s);
      }
      return [...groups].map(([name, a]) => {
        const j = judged(a), waits = a.filter(s => s.wait != null).map(s => s.wait), measured = a.filter(s => s.over != null && (s.drawn || s.dropped));
        const heard = a.filter(s => s.speed), hours = heard.reduce((n, s) => n + sessions.watched(s), 0) / 3600;
        return { name, n: a.length, smooth: j.n ? j.good / j.n : null, first: median(waits), dropped: measured.length ? median(measured.map(s => sessions.pictures(s).lost)) : null,
          gaps: hours >= 0.25 ? heard.reduce((n, s) => n + (s.gaps || 0), 0) / hours : null };
      }).sort((a, b) => (a.name === 'Not recorded') - (b.name === 'Not recorded') || b.n - a.n);
    };
    return { days: list, watched: watchedByDay(kept, list, key), hours: { 30: hoursOfWeek(kept, all, key, tz), 7: hoursOfWeek(kept, week, key, tz) },
      vehicles: { 30: byVehicle(all), 7: byVehicle(week) }, games: { kept: gamesKept().length, since: gamesKept().length ? Math.min(...gamesKept().map(g => g.start)) : 0 } };
  }

  app.get('/api/admin/server', adminOnly(async (req, res) => res.json({ version, build, repo: REPO, node: process.version, encoder: settings.encoder, runsAs: process.getuid ? `${process.getuid()}:${process.getgid()}` : '', upSecs: Math.round(process.uptime()),
    memoryMb: Math.round(process.memoryUsage().rss / 1048576), browsers: browser.count(), browsersMax: browser.MAX, browsersEach: browser.PER_PERSON, browserPeople: browser.people(), browserDiskMb: browser.diskMb(), browsersMemMb: Math.round([...browsermem.now().each.values()].reduce((n, x) => n + (Number(x && x.mb) || 0), 0)), browserMemory: await browserMemory(), update: update.info(), builds: await buildFigures(), network: { ...ps.network(), line: ps.networkLine() }, ...selfcheck.latest() })));
  // The hidden browsers' memory over the last 7 days, by service and what each was doing (lib/browsermem.js), with the
  // container's own beside what BROWSER_MEMORY_GB allows them. Nothing when nothing was sampled (off Linux, or just updated).
  async function browserMemory() {
    const s = await browsermem.summary(7);
    if (!s.minutes) return null;
    return { days: s.days, minutes: s.minutes, most: s.most, container: s.container, limitMb: s.limitMb, allowMb: Math.round(browser.MEMORY_GB * 1024),
      services: s.services.map(x => ({ svc: x.svc === 'gfnads' ? 'GeForce NOW adverts' : SVC[x.svc] || x.svc, states: x.states })) };
  }
  // Each build this server has run (the newest 12), over its first three days (or until the next began): problems
  // recorded on it, how much went smoothly, and a video's first picture, usually. The page puts each beside the one before.
  async function buildFigures(now = Date.now()) {
    const ran = config.get().builds || [];
    const wins = ran.map((b, i) => { const next = ran[i + 1]; return { build: b.build, version: b.version, at: b.at, until: next ? next.at : 0, from: b.at, to: Math.min(next ? next.at : now, b.at + 3 * 864e5) }; }).slice(-12);
    const figs = await rollup.windows(wins, now), kept = sessions.sittings(keptSessions(now));
    return wins.map((w, i) => {
      const j = judged(kept.filter(r => r.start >= w.from && r.start < w.to));
      return { build: w.build, version: w.version, at: w.at, until: w.until, span: Math.max(0, w.to - w.from), fails: figs[i].known ? figs[i].fails : null, first: figs[i].first, smooth: j.n ? j.good / j.n : null, judged: j.n };
    }).reverse();
  }
}
