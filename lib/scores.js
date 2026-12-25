// Scores: live sports scores in a strip under the player's picture (public/scores.js), for each person who turns it on in
// Settings → Playback → Scores, with the leagues and favorite teams they pick. Off for everyone until they do; SCORES=0 takes it
// off the whole server (no route answers, no settings page, no button).
//
// The scores are ESPN's public scoreboard (site.api.espn.com: unofficial, no key, no promise it stays as it is). The
// SERVER asks it, never the page: one league at most every 10 s, only while some page is asking, the answer shared by
// everyone. A read that fails is answered from the last copy for a few minutes, then with nothing; whatever comes is
// outside data, so every field is checked and cut to size (parseBoard), and anything odd is left out, never shown as an
// error. Nothing about a person goes with a request: a plain browser's name and the league, nothing else.
// Logos go through /api/scores/img (the page's pictures are our own origin's): only addresses a scoreboard or a team list
// named, on ESPN's picture host, asked of its resizer at the size the page draws them.
//
// Each person's choices are kept with them (config.scores.people[who key]: the account and Plex Home profile, as pins),
// friends' too; a friend who is gone takes theirs (forget).
import * as config from './config.js';
import * as who from './who.js';
import { readCapped } from './netguard.js';

export const on = () => process.env.SCORES !== '0';
// Where the scoreboards are (override only for tests: a stand-in on this machine).
const SRC = () => (process.env.SCORES_URL || 'https://site.api.espn.com/apis/site/v2/sports').replace(/\/+$/, '');
const EVERY = 10e3, STALE_FOR = 5 * 60e3, TEAMS_FOR = 24 * 3600e3, TIMEOUT = 10000, BACK_OFF = 30e3;
const MAX_ANSWER = 4 * 1024 * 1024, MAX_PIC = 200 * 1024, MAX_GAMES = 80, MAX_TEAMS = 1000, MAX_FAVS = 30;
const UA = 'Mozilla/5.0 (compatible)'; // (a plain one: nothing of this server or its people)

// The leagues offered, in the strip's order: our id, ESPN's path, the strip's short name and Settings' full one.
export const LEAGUES = [
  { id: 'nfl', path: 'football/nfl', short: 'NFL', name: 'NFL' },
  { id: 'nba', path: 'basketball/nba', short: 'NBA', name: 'NBA' },
  { id: 'wnba', path: 'basketball/wnba', short: 'WNBA', name: 'WNBA' },
  { id: 'ufl', path: 'football/ufl', short: 'UFL', name: 'UFL' },
  { id: 'nhl', path: 'hockey/nhl', short: 'NHL', name: 'NHL' },
  { id: 'mlb', path: 'baseball/mlb', short: 'MLB', name: 'MLB' },
  { id: 'cfb', path: 'football/college-football', short: 'NCAAF', name: 'College football' },
  { id: 'cbb', path: 'basketball/mens-college-basketball', short: 'NCAAM', name: 'College basketball' },
  { id: 'epl', path: 'soccer/eng.1', short: 'EPL', name: 'Premier League' },
  { id: 'mls', path: 'soccer/usa.1', short: 'MLS', name: 'MLS' },
  // (More of the scores service's leagues, each checked to answer with two-team games and a team list, 2026-12-20.)
  { id: 'cbbw', path: 'basketball/womens-college-basketball', short: 'NCAAW', name: 'Women’s college basketball' },
  { id: 'cbase', path: 'baseball/college-baseball', short: 'CBASE', name: 'College baseball' },
  { id: 'chock', path: 'hockey/mens-college-hockey', short: 'NCAAH', name: 'College hockey' },
  { id: 'nwsl', path: 'soccer/usa.nwsl', short: 'NWSL', name: 'NWSL' },
  { id: 'ucl', path: 'soccer/uefa.champions', short: 'UCL', name: 'Champions League' },
  { id: 'uel', path: 'soccer/uefa.europa', short: 'UEL', name: 'Europa League' },
  { id: 'laliga', path: 'soccer/esp.1', short: 'LALIGA', name: 'La Liga' },
  { id: 'bund', path: 'soccer/ger.1', short: 'BUND', name: 'Bundesliga' },
  { id: 'seriea', path: 'soccer/ita.1', short: 'SERIE A', name: 'Serie A' },
  { id: 'ligue1', path: 'soccer/fra.1', short: 'LIGUE 1', name: 'Ligue 1' },
  { id: 'ligamx', path: 'soccer/mex.1', short: 'LIGA MX', name: 'Liga MX' },
  { id: 'wc', path: 'soccer/fifa.world', short: 'WORLD CUP', name: 'World Cup' },
  { id: 'pll', path: 'lacrosse/pll', short: 'PLL', name: 'Premier Lacrosse League' },
  { id: 'cvb', path: 'volleyball/womens-college-volleyball', short: 'NCAAV', name: 'Women’s college volleyball' },
];
const BY_ID = new Map(LEAGUES.map(l => [l.id, l]));

// ---- Reading an answer -------------------------------------------------------------------------------------------------
// Text from outside: no control characters, trimmed, at most `max` long.
const text = (v, max) => (typeof v === 'string' || typeof v === 'number' ? String(v).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');
const idOf = (v) => { const s = text(v, 40); return /^[\w-]{1,40}$/.test(s) ? s : ''; };
// A picture's address, only on ESPN's picture host (or, in a test, the stand-in's own), https unless it is the stand-in's.
const PIC_HOST = /^a\d?\.espncdn\.com$/i;
export function picUrl(v) {
  try {
    const u = new URL(String(v || ''));
    if (u.username || u.password || String(v).length > 400) return null;
    const stand = process.env.SCORES_URL ? new URL(SRC()) : null;
    if (u.protocol === 'https:' && PIC_HOST.test(u.hostname) && !u.port) return u.href;
    if (stand && u.origin === stand.origin) return u.href;
  } catch {}
  return null;
}
// A league's logo: the one drawn for dark backgrounds where there is one.
function logoOf(logos) {
  const list = (Array.isArray(logos) ? logos : []).filter(l => l && typeof l === 'object');
  const rel = (l) => (Array.isArray(l.rel) ? l.rel.map(String) : []);
  const pick = list.find(l => rel(l).includes('dark')) || list.find(l => rel(l).includes('default')) || list[0];
  return pick ? picUrl(pick.href) : null;
}
const STATES = new Set(['pre', 'in', 'post']);
const hex = (v) => (/^[0-9a-f]{6}$/i.test(String(v || '')) ? String(v).toLowerCase() : '');
// What a pinned team's card draws besides the score (public/scorecard.js), by sport, each value checked; a side is 0 (away) or
// 1 (home). Seen live 2026-12-21: football's, basketball's and hockey's. Baseball's situation (count, outs, runners) and
// volleyball's points during a set are as its finished games and ESPN's other answers have them, not yet seen live.
const int = (v, lo, hi) => { const n = Number(v); return v != null && v !== '' && Number.isFinite(n) && n >= lo && n <= hi ? Math.round(n) : null; };
const sportOf = (league) => league.path.split('/')[0];
/** Minutes a period lasts and how many there are, where a clock runs down. */
const PERIODS = { hockey: [20, 3], lacrosse: [12, 4] };
function extraOf(c, pair, teams, league, state) {
  const sport = sportOf(league), sit = c.situation && typeof c.situation === 'object' ? c.situation : {}, st = c.status && typeof c.status === 'object' ? c.status : {};
  const lp = sit.lastPlay && typeof sit.lastPlay === 'object' ? sit.lastPlay : {}, side = (id) => { const i = teams.findIndex(t => t.id && t.id === idOf(id)); return i < 0 ? null : i; };
  const clk = text(st.displayClock, 8), q = int(st.period, 0, 40) || 0;
  const x = { sport, q, play: text((lp.type || {}).text, 40), pid: idOf(lp.id), by: side((lp.team || {}).id), pts: int(lp.scoreValue, 0, 9) || 0 };
  const lines = pair.map(t => (Array.isArray(t.linescores) ? t.linescores : []).slice(0, 40).map(l => int(l && l.value, 0, 99) || 0));
  if (sport === 'football') {
    // The ball's place: 0 is the away team's goal line, 100 the home team's. (Its words, "CHI 34", before yardLine, which counts from the home team's.)
    const m = /^(?:(.{1,8}) )?(\d{1,2})$/.exec(text(sit.possessionText, 16)), yl = int(sit.yardLine, 0, 100), own = m && m[1] ? teams.findIndex(t => t.abbr === m[1]) : -1;
    x.spot = m && Number(m[2]) === 50 ? 50 : own >= 0 ? (own ? 100 - Number(m[2]) : Number(m[2])) : yl == null ? null : 100 - yl;
    if (Number(sit.down) === 0) x.spot = null; // (the coin toss: "yard line 0")
    // (After a kickoff the down is said a play before who has the ball: the last play says who ended with it.)
    if (!idOf(sit.possession) && text(sit.downDistanceText, 32)) x.has = side(((lp.end || {}).team || {}).id);
    x.dist = int(sit.distance, 0, 99); x.red = sit.isRedZone === true;
    x.to = [int(sit.awayTimeouts, 0, 3), int(sit.homeTimeouts, 0, 3)];
    if (league.id !== 'nfl' && !x.to[0] && !x.to[1]) x.to = null; // (college answers 0 and 0 all game long)
  } else if (sport === 'baseball') {
    const d = text(((st.type || {}).shortDetail), 40);
    x.bat = state !== 'in' ? null : /^top/i.test(d) ? 0 : /^bot/i.test(d) ? 1 : null;
    x.half = /^(bot|end)/i.test(d) ? 1 : 0;
    x.b = int(sit.balls, 0, 4); x.s = int(sit.strikes, 0, 3); x.o = int(sit.outs, 0, 3); x.on = [!!sit.onFirst, !!sit.onSecond, !!sit.onThird];
    x.runs = lines;
  } else if (PERIODS[sport]) {
    const [len, n] = PERIODS[sport], [mm, ss] = clk.split(':').map(Number), left = Number.isFinite(mm) ? mm + (Number.isFinite(ss) ? ss / 60 : 0) : 0;
    x.len = len; x.n = n;
    x.at = state === 'post' ? null : Math.max(0, Math.round(((q > n ? n * len + 5 : q * len) - left) * 100) / 100);
    x.goals = [];
  } else if (sport === 'soccer') {
    x.at = state === 'post' ? 90 : Math.min(120, int((/^\d{1,3}/.exec(clk) || [])[0], 0, 130) || 0);
    x.ev = (Array.isArray(c.details) ? c.details : []).slice(0, 60).filter(d => d && typeof d === 'object' && !d.shootout && (d.scoringPlay === true || d.redCard === true))
      .map(d => ({ m: int((/^\d{1,3}/.exec(text((d.clock || {}).displayValue, 12)) || [])[0], 0, 130), t: side((d.team || {}).id), red: d.redCard === true })).filter(d => d.m != null && d.t != null);
  } else if (sport === 'basketball') {
    const pr = lp.probability && typeof lp.probability === 'object' ? lp.probability : {}, pct = (v) => (Number(v) >= 0 && Number(v) <= 1 && v != null ? Math.max(1, Math.min(99, Math.round(Number(v) * 100))) : null);
    x.win = [pct(pr.awayWinPercentage), pct(pr.homeWinPercentage)];
  } else if (sport === 'volleyball') x.pt = lines.map(l => (l.length ? l[l.length - 1] : 0));
  return x;
}
// What the answers don't say, remembered from one to the next (for everyone: a game, nothing of a person): where a football
// drive began (ESPN's own drive.start was seen wrong, "yard line 0"), and when each hockey goal was scored.
const games = new Map(); // `league|game` -> {poss, start, was: [away, home], goals: [{m, t}], seen}
export function remember(l, board, now = Date.now()) {
  for (const g of board.games) {
    const x = g.x;
    if (!x || !(x.sport === 'football' || PERIODS[x.sport])) continue;
    const k = `${l.id}|${g.id}`, s = g.teams.map(t => int(t.score, 0, 999) || 0);
    let h = games.get(k);
    if (!h) { h = { poss: '', start: null, was: null, goals: [], seen: now }; games.set(k, h); }
    h.seen = now;
    if (x.sport === 'football') {
      if (g.state !== 'in') continue;
      const ko = /kickoff/i.test(x.play), kick = ko && !g.down; // (between a score and the next drive: no drive yet)
      if (ko && x.pid !== h.ko) { h.start = null; h.poss = ''; } // (a kickoff always begins a new one)
      if (ko && !kick) h.ko = x.pid;
      if (g.poss && x.spot != null && !kick && (g.poss !== h.poss || h.start == null || h.scored)) { h.start = x.spot; h.poss = g.poss; h.scored = false; }
      if (h.was && (s[0] !== h.was[0] || s[1] !== h.was[1])) h.scored = true;
      x.start = g.poss === h.poss ? h.start : null;
    } else {
      if (h.was) for (const t of [0, 1]) {
        for (let n = h.was[t]; n < s[t]; n++) h.goals.push({ m: x.at == null ? x.n * x.len + 5 : x.at, t });
        for (let n = s[t]; n < h.was[t]; n++) { const i = h.goals.findLastIndex(e => e.t === t); if (i >= 0) h.goals.splice(i, 1); } // (one taken back)
      }
      x.goals = h.goals.map(e => ({ ...e }));
    }
    h.was = s;
  }
  if (games.size > 400) for (const [k, h] of games) if (now - h.seen > 6 * 3600e3) games.delete(k);
}
/** A hockey game's goals from its own page's plays: [{m, t}], `away` the away team's id. Exported for the test. */
export function goalsOf(j, away, len, n) {
  return (j && Array.isArray(j.plays) ? j.plays : []).filter(p => p && p.scoringPlay === true && p.team && p.period).slice(0, 60).map(p => {
    const [mm, ss] = text((p.clock || {}).displayValue, 8).split(':').map(Number), q = int(p.period.number, 1, 20) || 1;
    return Number.isFinite(mm) ? { m: Math.round(((q > n ? n * len + 5 : q * len) - mm - (ss || 0) / 60) * 100) / 100, t: idOf(p.team.id) === away ? 0 : 1 } : null;
  }).filter(Boolean);
}
// A pinned hockey game with goals from before anyone here watched it: its plays asked once (again after 5 minutes at the soonest).
function missedGoals(l, g) {
  const x = g && g.x, h = games.get(`${l.id}|${g && g.id}`);
  if (!x || !PERIODS[x.sport] || !h || h.job || h.goals.length >= h.was[0] + h.was[1] || (h.asked && Date.now() - h.asked < 5 * 60e3)) return;
  h.asked = Date.now();
  h.job = ask(`/${l.path}/summary?event=${encodeURIComponent(g.id)}`).then(j => { const got = goalsOf(j, g.teams[0].id, x.len, x.n); if (got.length === h.was[0] + h.was[1]) h.goals = got; }, err => warn(`${l.short} goals`, err)).finally(() => { h.job = null; });
}
/** One league's scoreboard answer as the strip draws it: {id, name, logo, games: [{id, state, detail, start, poss, down, last,
 *  teams: [{id, abbr, name, score, logo, color}]}]}, the away team first (poss: the team with the ball or at bat, down: "2nd & 7 at CHI
 *  34", last: the last play's words, where the answer says them, for a pinned team's card; x: what that card draws besides, extraOf). A game without two teams, a state or an id is left out; an answer
 *  that isn't a scoreboard gives no games. `league`: one of LEAGUES. Exported for the test. */
export function parseBoard(j, league) {
  const out = { id: league.id, name: league.short, logo: null, games: [] };
  if (!j || typeof j !== 'object') return out;
  const lg = Array.isArray(j.leagues) && j.leagues[0] && typeof j.leagues[0] === 'object' ? j.leagues[0] : {};
  out.logo = logoOf(lg.logos);
  const seen = new Set();
  for (const e of Array.isArray(j.events) ? j.events : []) {
    if (out.games.length >= MAX_GAMES) break;
    const c = e && Array.isArray(e.competitions) ? e.competitions[0] : null;
    if (!c || typeof c !== 'object') continue;
    const id = idOf(e.id), st = ((c.status || e.status || {}).type) || {}, state = String(st.state || '');
    if (!id || seen.has(id) || !STATES.has(state)) continue;
    const cs = (Array.isArray(c.competitors) ? c.competitors : []).filter(x => x && typeof x === 'object' && x.team && typeof x.team === 'object');
    if (cs.length !== 2) continue;
    const away = cs.find(x => x.homeAway === 'away'), home = cs.find(x => x.homeAway === 'home');
    const pair = away && home && away !== home ? [away, home] : cs; // (no home and away said: as listed)
    const teams = pair.map(x => {
      const score = text(typeof x.score === 'object' && x.score ? x.score.displayValue : x.score, 8);
      return { id: idOf(x.team.id), abbr: text(x.team.abbreviation, 8), name: text(x.team.displayName || x.team.name, 60),
        score: /^[\w.\/()+-]{1,8}$/.test(score) ? score : '', logo: picUrl(x.team.logo), nick: text(x.team.shortDisplayName || x.team.name, 30), color: hex(x.team.color), alt: hex(x.team.alternateColor) };
    });
    if (teams.some(t => !t.abbr && !t.name)) continue;
    for (const t of teams) if (!t.abbr) t.abbr = t.name.slice(0, 4).toUpperCase();
    const start = Date.parse(String(e.date || c.date || ''));
    seen.add(id);
    const sit = c.situation && typeof c.situation === 'object' ? c.situation : {};
    const last = sit.lastPlay && typeof sit.lastPlay === 'object' ? text(sit.lastPlay.text, 120) : '';
    const x = state === 'pre' ? null : extraOf(c, pair, teams, league, state);
    out.games.push({ id, state, detail: text(st.shortDetail || st.detail || st.description, 40), start: Number.isFinite(start) ? start : 0, teams,
      poss: state !== 'in' ? '' : x.bat != null ? teams[x.bat].id : idOf(sit.possession) || (x.has != null ? teams[x.has].id : ''), // (baseball: the team at bat)
      down: state === 'in' ? text(sit.downDistanceText || sit.shortDownDistanceText, 32) : '', last: state === 'in' ? last : '',
      x });
  }
  return out;
}
/** A league's team list answer as Settings' search reads it: [{id, abbr, name, logo}], by name. Exported for the test. */
export function parseTeams(j) {
  const lg = j && Array.isArray(j.sports) && j.sports[0] && Array.isArray(j.sports[0].leagues) ? j.sports[0].leagues[0] : null;
  const out = [], seen = new Set();
  for (const x of (lg && Array.isArray(lg.teams) ? lg.teams : []).slice(0, MAX_TEAMS)) {
    const t = x && x.team && typeof x.team === 'object' ? x.team : null;
    const id = t ? idOf(t.id) : '';
    if (!id || seen.has(id)) continue;
    const name = text(t.displayName || t.name, 60), abbr = text(t.abbreviation, 8);
    if (!name) continue;
    seen.add(id);
    const logos = Array.isArray(t.logos) ? t.logos.filter(l => l && typeof l === 'object') : [];
    const rel = (l) => (Array.isArray(l.rel) ? l.rel.map(String) : []);
    const pick = logos.find(l => rel(l).includes('default')) || logos[0];
    out.push({ id, abbr: abbr || name.slice(0, 4).toUpperCase(), name, nick: text(t.shortDisplayName || t.name, 30), logo: pick ? picUrl(pick.href) : null, color: /^[0-9a-f]{6}$/i.test(String(t.color || '')) ? String(t.color).toLowerCase() : '' });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

// ---- Asking ESPN -------------------------------------------------------------------------------------------------------
const named = new Set(); // every picture address an answer has named (the picture route serves only these)
const MAX_NAMED = 6000;
function name(u) { if (!u || named.has(u)) return; named.add(u); if (named.size > MAX_NAMED) named.delete(named.values().next().value); }
async function ask(pathAndQuery) {
  const r = await fetch(SRC() + pathAndQuery, { headers: { 'User-Agent': UA, Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT) });
  if (!r.ok) { if (r.body) r.body.cancel().catch(() => {}); throw Object.assign(new Error(`answered ${r.status}`), { status: 502 }); }
  return JSON.parse((await readCapped(r, MAX_ANSWER)).toString('utf8'));
}
// (Said once a minute at most, a league and what went wrong: never a person, never an address.)
let warnedAt = 0;
const warn = (what, err) => { if (Date.now() - warnedAt < 60e3) return; warnedAt = Date.now(); console.warn(`Scores: ${what}: ${err && err.name === 'TimeoutError' ? `no answer in ${TIMEOUT / 1000} s` : (err && err.message) || 'failed'}`); };

// One scoreboard per league, for everyone: read again once it is 20 s old and someone asks; a failed read keeps the last
// copy for five minutes from when it was read, then nothing. After a failed read the source isn't asked again for 30 s
// (BACK_OFF: one refusing isn't asked on every poll of every strip), the last copy or nothing answering meanwhile.
const boards = new Map(); // league id -> {at, data, job, failedAt}
function board(l) {
  const hit = boards.get(l.id), now = Date.now();
  if (hit && hit.data && now - hit.at < EVERY) return Promise.resolve(hit.data);
  if (hit && hit.job) return hit.job;
  if (hit && hit.failedAt && now - hit.failedAt < BACK_OFF) return Promise.resolve(hit.data && now - hit.at < STALE_FOR ? hit.data : null);
  const entry = hit || { at: 0, data: null, job: null, failedAt: 0 };
  boards.set(l.id, entry);
  entry.job = ask(`/${l.path}/scoreboard`).then(j => {
    const data = parseBoard(j, l);
    remember(l, data);
    name(data.logo); for (const g of data.games) for (const t of g.teams) name(t.logo);
    entry.data = data; entry.at = Date.now(); entry.failedAt = 0;
    return data;
  }, err => {
    warn(`${l.short} scores`, err);
    entry.failedAt = Date.now();
    if (entry.data && Date.now() - entry.at < STALE_FOR) return entry.data;
    entry.data = null;
    return null;
  }).finally(() => { entry.job = null; });
  return entry.job;
}
const teamLists = new Map(); // league id -> {at, list, job, failedAt}
function teams(l) {
  const hit = teamLists.get(l.id), now = Date.now();
  if (hit && hit.list && now - hit.at < TEAMS_FOR) return Promise.resolve(hit.list);
  if (hit && hit.job) return hit.job;
  if (hit && hit.failedAt && now - hit.failedAt < BACK_OFF) return Promise.resolve(hit.list || []); // (as a scoreboard's: not asked again for 30 s)
  const entry = hit || { at: 0, list: null, job: null, failedAt: 0 };
  teamLists.set(l.id, entry);
  entry.job = ask(`/${l.path}/teams?limit=${MAX_TEAMS}`).then(j => {
    const list = parseTeams(j);
    for (const t of list) name(t.logo);
    entry.list = list; entry.at = Date.now(); entry.failedAt = 0;
    return list;
  }, err => {
    warn(`${l.short} teams`, err);
    if (entry.list) { entry.at = Date.now() - TEAMS_FOR + 10 * 60e3; return entry.list; } // (the last list, asked again in ten minutes)
    entry.failedAt = Date.now();
    return [];
  }).finally(() => { entry.job = null; });
  return entry.job;
}

// ---- What the page is sent ----------------------------------------------------------------------------------------------
const imgUrl = (u) => (u ? `/api/scores/img?u=${encodeURIComponent(u)}` : null);
const shown = ({ x, ...g }) => ({ ...g, teams: g.teams.map(t => ({ ...t, logo: imgUrl(t.logo) })) }); // (x: a pinned card's only)
/** A pinned team's game on its league's board: the one being played, else the next, else the last. Exported for the test. */
export function pinGame(games, id) {
  const mineOf = (games || []).filter(g => g.teams.some(t => t.id === id));
  return mineOf.find(g => g.state === 'in') || mineOf.filter(g => g.state === 'pre').sort((a, b) => a.start - b.start)[0]
    || mineOf.filter(g => g.state === 'post').sort((a, b) => b.start - a.start)[0] || null;
}
/** This person's leagues' games now: {on, settings, leagues: [{id, name, logo, games}], pins: [{league, id, abbr, nick, name,
 *  logo, color, game}], fav: [{state, start}]}, only leagues with games (the strip draws them as their settings say, so a
 *  change made on another screen reaches it with its next ask). A pinned or favorite team's league is asked for even when
 *  it isn't one of the strip's: `fav` is each favorite team's game (for Only on game days and On pages too). */
export async function now() {
  const m = mine();
  if (!m.on) return { on: false, settings: m, leagues: [], pins: [], fav: [] };
  const pinned = m.teams.filter(t => t.pin); // (any favorite may be pinned: the strip shows two at a time, public/scores.js)
  const wanted = LEAGUES.filter(l => m.leagues.includes(l.id) || m.teams.some(t => t.league === l.id));
  const got = new Map((await Promise.all(wanted.map(l => board(l).catch(() => null)))).filter(Boolean).map(b => [b.id, b]));
  const pins = await Promise.all(pinned.map(async (t) => {
    const b = got.get(t.league), g = b ? pinGame(b.games, t.id) : null;
    if (g && g.state !== 'pre') missedGoals(BY_ID.get(t.league), g);
    const me = g ? g.teams.find(x => x.id === t.id) : (await teams(BY_ID.get(t.league)).catch(() => [])).find(x => x.id === t.id);
    return { league: t.league, id: t.id, abbr: (me && me.abbr) || t.abbr, nick: (me && me.nick) || t.name, name: (me && me.name) || t.name, logo: imgUrl(me && me.logo), color: (me && me.color) || '', game: g ? { ...shown(g), x: g.x } : null };
  }));
  const fav = m.teams.map(t => { const b = got.get(t.league), g = b ? pinGame(b.games, t.id) : null; return g ? { state: g.state, start: g.start } : null; }).filter(Boolean);
  return { on: true, settings: m, pins, fav, leagues: LEAGUES.filter(l => m.leagues.includes(l.id)).map(l => got.get(l.id)).filter(b => b && b.games.length).map(b => ({ ...b, logo: imgUrl(b.logo), games: b.games.map(shown) })) };
}
/** A few real games for the picture on the What's new slide, whether or not the person has Scores on: the first of their
 *  leagues that has any (asked for as the strip's are, so at most every 10 s a league). {league: {name, logo}, games} or {}. */
export async function sample() {
  for (const l of LEAGUES.filter(x => mine().leagues.includes(x.id))) {
    const b = await board(l).catch(() => null);
    if (b && b.games.length) return { league: { name: b.name, logo: imgUrl(b.logo) }, games: b.games.slice(0, 3).map(g => ({ state: g.state, detail: g.detail, teams: g.teams.map(t => ({ abbr: t.abbr, score: t.score, logo: imgUrl(t.logo) })) })) };
  }
  return {};
}
/** A league's teams for Settings' search: [{id, abbr, name, logo}]. */
export async function teamsOf(id) {
  const l = BY_ID.get(String(id));
  if (!l) throw Object.assign(new Error('No such league'), { status: 404 });
  return (await teams(l)).map(t => ({ ...t, logo: imgUrl(t.logo) }));
}
/** The leagues offered, for Settings: [{id, name, logo}] (a logo where a scoreboard has been read). */
export const catalogue = () => LEAGUES.map(l => { const b = boards.get(l.id); return { id: l.id, name: l.name, logo: imgUrl(b && b.data && b.data.logo) }; });

// A logo: only one an answer named, from ESPN's resizer at the size asked (snapped, so a few sizes are kept), kept here a
// day for everyone, 200 kB at most. {type, body} or null. Strips asking for the same one at once share one fetch of it.
const SIZES = [48, 96, 160];
const pics = new Map(); // `${size}|${address}` -> {at, type, body}
const fetching = new Map(); // `${size}|${address}` -> its fetch under way
const MAX_PICS = 500;
export async function image(q) {
  const u = String((q || {}).u || '');
  if (!named.has(u) || !picUrl(u)) return null;
  const want = Math.max(Number(q.w) || 0, Number(q.h) || 0) || 96, size = SIZES.find(s => s >= want) || SIZES[SIZES.length - 1];
  const k = `${size}|${u}`, hit = pics.get(k);
  if (hit && Date.now() - hit.at < TEAMS_FOR) return hit;
  if (fetching.has(k)) return fetching.get(k);
  const job = fetchPic(k, u, size).finally(() => fetching.delete(k));
  fetching.set(k, job);
  return job;
}
async function fetchPic(k, u, size) {
  const url = new URL(u);
  // (ESPN's resizer takes the picture's path; a combiner address already names its picture in `img`.)
  const at = PIC_HOST.test(url.hostname) ? `https://a.espncdn.com/combiner/i?${new URLSearchParams({ img: url.pathname === '/combiner/i' ? url.searchParams.get('img') || '' : url.pathname, w: String(size), h: String(size), transparent: 'true' })}` : u;
  try {
    const r = await fetch(at, { headers: { 'User-Agent': UA }, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT) });
    const type = r.ok ? String(r.headers.get('content-type') || '') : '';
    if (!/^image\/(png|jpeg|webp|gif)$/.test(type.split(';')[0].trim())) { if (r.body) r.body.cancel().catch(() => {}); return null; }
    const pic = { at: Date.now(), type: type.split(';')[0].trim(), body: await readCapped(r, MAX_PIC) };
    pics.delete(k); pics.set(k, pic);
    if (pics.size > MAX_PICS) pics.delete(pics.keys().next().value);
    return pic;
  } catch (err) { warn('a logo', err); return null; }
}

// ---- Each person's own -------------------------------------------------------------------------------------------------
export const DEFAULTS = Object.freeze({ on: false, leagues: ['nfl', 'nba', 'nhl'], teams: [], favFirst: true, move: 'scroll', spoilers: true, gameDays: false, pinsOnly: false, pages: 'off' });
export const PAGES = ['off', 'playing', 'always']; // (On pages too: never, while a favorite team plays, always)
/** Settings as kept: `patch` checked field by field over `base` (a field that isn't right keeps base's). Exported for the test. */
export function clean(patch, base = DEFAULTS) {
  const p = patch && typeof patch === 'object' ? patch : {}, out = { ...DEFAULTS, ...base };
  for (const k of ['on', 'favFirst', 'spoilers', 'gameDays', 'pinsOnly']) if (typeof p[k] === 'boolean') out[k] = p[k];
  if (p.move === 'scroll' || p.move === 'page') out.move = p.move;
  if (PAGES.includes(p.pages)) out.pages = p.pages;
  if (Array.isArray(p.leagues)) out.leagues = LEAGUES.map(l => l.id).filter(id => p.leagues.slice(0, 50).includes(id));
  if (Array.isArray(p.teams)) {
    const seen = new Set();
    out.teams = p.teams.slice(0, 200).filter(t => t && typeof t === 'object' && BY_ID.has(String(t.league)) && idOf(t.id))
      .map(t => ({ league: String(t.league), id: idOf(t.id), abbr: text(t.abbr, 8), name: text(t.name, 60), pin: t.pin === true }))
      .filter(t => { const k = `${t.league}|${t.id}`; if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, MAX_FAVS);
  }
  return { on: out.on, leagues: out.leagues, teams: out.teams, favFirst: out.favFirst, move: out.move, spoilers: out.spoilers, gameDays: out.gameDays, pinsOnly: out.pinsOnly, pages: out.pages };
}
const people = () => (config.get().scores || {}).people || {};
/** This person's settings. */
export const mine = () => clean(people()[who.ctx().key] || {});
export function setMine(patch) {
  const next = clean(patch, mine());
  config.update({ scores: { ...(config.get().scores || {}), people: { ...people(), [who.ctx().key]: next } } });
  return next;
}
/** A friend who is switched off or declined: what is kept for them goes. */
export function forget(uid) { config.dropKeys('scores', who.keyOf(uid)); }
