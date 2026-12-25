// What the Scores strip shows, worked out without the page (public/scores.js draws it; test/parsers-test.mjs checks it):
// which games lead a league, whose score is blurred, which league is at the strip's left edge, and which games go on which
// page in "A page at a time".

/** Is this team one of the person's favorites (`favs`: [{league, id}])? */
export const isFav = (favs, league, team) => !!team && (favs || []).some(f => f.league === league && String(f.id) === String(team.id));
/** A league's games as the strip lists them: as they came, or with "Favorites first" a favorite's games first (each
 *  group in the order it came). */
export function ordered(games, league, favs, favFirst) {
  const list = Array.isArray(games) ? games : [];
  if (!favFirst) return list.slice();
  const mine = (g) => (g.teams || []).some(t => isFav(favs, league, t));
  return [...list.filter(mine), ...list.filter(g => !mine(g))];
}
/** A score kept out of sight: with spoilers off, only those of games still being played. */
export const blurred = (game, spoilers) => !spoilers && !!game && game.state === 'in';
/** The team that lost a game that is over (dimmed): 0 or 1, or -1 for none (a draw, a game not over, a score that isn't a number). */
export function loser(game) {
  if (!game || game.state !== 'post' || !game.teams || game.teams.length !== 2) return -1;
  const [a, b] = game.teams.map(t => (/^\d+$/.test(String(t.score)) ? Number(t.score) : NaN));
  if (!Number.isFinite(a) || !Number.isFinite(b) || a === b) return -1;
  return a < b ? 0 : 1;
}
/** Which league's games are at the strip's left edge, scrolled `x` px (0 or less) along a run `half` px long that comes
 *  round again. `marks`: each league's start in the run, [{left, id}] in order. */
export function leagueAt(marks, x, half) {
  if (!marks || !marks.length) return null;
  const edge = half > 0 ? ((-x % half) + half) % half : -x;
  let cur = marks[marks.length - 1]; // (before the first mark: the last league, coming round)
  for (const m of marks) if (m.left <= edge + 4) cur = m;
  return cur.id;
}
/** The moving strip's games, scores only: those being played, then those ended; games not yet started are left out
 *  (a pinned team's card still says when its game starts). Each group as `ordered` lists it. */
export const scored = (games, league, favs, favFirst) => [...ordered((games || []).filter(g => g.state === 'in'), league, favs, favFirst), ...ordered((games || []).filter(g => g.state === 'post'), league, favs, favFirst)];
/** The league box at the strip's left, as the games move under it (the push): {id: the league it names, next: the league
 *  whose marker is going in behind it, p: how far, 0–1}. A marker is wholly behind the box once its back edge has passed
 *  the box's edge; while it goes in, the old name is pushed out by as much (`marks`: [{left, w, id}] of one pass of the
 *  run; `x`: the run's offset; `half`: one pass's width, so the run comes round). */
export function tabAt(marks, x, half) {
  if (!marks || !marks.length) return { id: null, next: null, p: 0 };
  const edge = half > 0 ? ((-x % half) + half) % half : -x;
  let id = marks[marks.length - 1].id, next = null, p = 0; // (before the first mark: the last league, coming round)
  for (const m of marks) {
    const w = Math.max(1, m.w || 0);
    if (m.left + w <= edge) id = m.id;
    else if (m.left < edge) { next = m.id; p = Math.min(1, (edge - m.left) / w); }
  }
  return next === id ? { id, next: null, p: 0 } : { id, next, p };
}
/** "A page at a time": the games' widths (px) in order, in pages of whole games that fit `avail` px: [[i, …], …]. A game
 *  wider than the strip has a page to itself (it can't be split). */
export function pagesOf(widths, avail) {
  const pages = [];
  let page = [], used = 0;
  (widths || []).forEach((w, i) => {
    if (page.length && used + w > avail) { pages.push(page); page = []; used = 0; }
    page.push(i); used += w;
  });
  if (page.length) pages.push(page);
  return pages;
}
/** Every league's pages in turn, as [{league, page, of}]: `counts` is [{id, pages}]. */
export const pageSteps = (counts) => (counts || []).flatMap(c => Array.from({ length: c.pages }, (_, page) => ({ league: c.id, page, of: c.pages })));
/** Which pinned teams' cards show, `n` at a time (one beside the moving games; two with the strip to themselves): those
 *  playing today in play first, then about to start (the soonest first), then finished, each kept in the person's order
 *  otherwise. More take turns, `n` at a time from `turn` × `n` (wrapping round); `held` (keys, `league|id`): ones whose
 *  moment is showing come first, whatever the turn. Two pinned teams playing each other are one card. */
const PIN_ORDER = { in: 0, pre: 1, post: 2 };
export const pinKey = (p) => `${p.league}|${p.id}`;
export const onePerGame = (pins) => (pins || []).filter((p, i, all) => !p.game || !p.game.id || all.findIndex(o => o.league === p.league && o.game && o.game.id === p.game.id) === i);
export function pinsShown(pins, turn = 0, held = [], n = 1) {
  const all = onePerGame(pins).sort((a, b) => (PIN_ORDER[a.game.state] - PIN_ORDER[b.game.state]) || (a.game.state === 'pre' ? a.game.start - b.game.start : 0));
  if (all.length <= n) return all;
  const at = ((turn * n) % all.length + all.length) % all.length, page = Array.from({ length: n }, (_, i) => all[(at + i) % all.length]);
  const first = all.filter(p => held.includes(pinKey(p)));
  return [...first, ...page.filter(p => !first.includes(p))].slice(0, n);
}
/** The step `d` on from `i` of `n`, coming round at either end. */
export const stepOn = (i, d, n) => (n > 0 ? (((i + d) % n) + n) % n : 0);
/** How fast the strip moves, px a millisecond: about 60 px a second on a screen 1920 wide, in step with its width. */
export const speedFor = (width) => 0.06 * Math.max(320, Number(width) || 1920) / 1920;

// ---- A pinned team's card (public/scorecard.js draws it) ----------------------------------------------------------------
const SPORT = { nfl: 'football', cfb: 'football', ufl: 'football', nhl: 'hockey', chock: 'hockey', pll: 'lacrosse', epl: 'soccer', mls: 'soccer', nwsl: 'soccer', ucl: 'soccer', uel: 'soccer', laliga: 'soccer', bund: 'soccer', seriea: 'soccer', ligue1: 'soccer', ligamx: 'soccer', wc: 'soccer',
  mlb: 'baseball', cbase: 'baseball', nba: 'basketball', wnba: 'basketball', cbb: 'basketball', cbbw: 'basketball', cvb: 'volleyball' };
export const sportOf = (league) => SPORT[league] || '';
/** Does a pinned team play today (`game`: its card's)? Being played, or starting or ended today here. Only then is its card shown. */
export const playsToday = (game, now = new Date()) => !!game && (game.state === 'in' || (!!game.start && new Date(game.start).toDateString() === now.toDateString()));
const num = (v) => { const n = Number(v); return v !== '' && v != null && Number.isFinite(n) ? n : null; };
const scoresOf = (g) => ((g && g.teams) || []).map(t => num(t.score));
/** Which side (0 away, 1 home) has the ball: football's possession, baseball's team at bat; null in the other sports, between
 *  halves, and with nobody said. */
export const ballSide = (g) => { const i = g && g.state === 'in' && g.poss ? g.teams.findIndex(t => t.id === g.poss) : -1; return i < 0 ? null : i; };

/** What just happened in a game, from two answers about it, or null: {t: the side (0 away, 1 home), s: the scene that acts it
 *  out (public/scoreballs.js SCENES), text: its word, big, quiet: the side isn't lit}, or {t, soft: true} for a basket or a
 *  point too usual for a scene; halftime is one too ('half'). The bigger of two at once. `td`: this game's last touchdown {t, at} (two points soon after one by
 *  the same side are a conversion, not a safety); `hide`: spoilers kept out of sight, so every score is the same ("SCORE",
 *  no side lit), and what isn't a score says nothing. The score decides, not the play: the two can be an answer apart. */
export function momentOf(league, before, after, o = {}) {
  const m = scoredOf(league, before, after, o), half = (g) => /^half.?time$|^HT$/i.test(g.detail || '');
  // Halftime, as it begins, in the sports that have one: it says nothing of the score, so it shows with spoilers hidden too.
  const begins = !!before && !!after && before.id === after.id && before.state === 'in' && after.state === 'in' && /^(football|basketball|soccer)$/.test(sportOf(league)) && half(after) && !half(before);
  return begins && (!m || m.soft) ? { t: 0, s: 'half', text: 'HALFTIME', big: false, quiet: true } : m;
}
function scoredOf(league, before, after, { td = null, now = Date.now(), hide = false }) {
  if (!before || !after || before.id !== after.id || before.state !== 'in') return null;
  const was = scoresOf(before), is = scoresOf(after), sport = sportOf(league), x = after.x || {}, wx = before.x || {};
  if ([...was, ...is].some(v => v == null) || is.length !== 2) return null;
  if (after.state === 'post') return is[0] === is[1] ? { t: 0, s: null, text: 'FINAL', big: false, quiet: true } : { t: is[0] > is[1] ? 0 : 1, s: null, text: `${after.teams[is[0] > is[1] ? 0 : 1].abbr} WINS`, big: true };
  if (after.state !== 'in') return null;
  const words = `${x.play || ''} ${after.last || ''}`, newPlay = !!x.pid && x.pid !== wx.pid;
  const d = [is[0] - was[0], is[1] - was[1]], t = d[1] > d[0] ? 1 : 0, n = d[t];
  if (n > 0) {
    if (hide) return sport === 'basketball' ? null : { t, s: 'plain', text: 'SCORE', big: false, quiet: true };
    const say = (s, text, big = false) => ({ t, s, text, big });
    if (sport === 'football') {
      if (n >= 6) return say('td', 'TOUCHDOWN', true);
      if (n === 3) return say('fg', 'FIELD GOAL');
      if (n === 1) return say('xp', 'EXTRA POINT');
      const soon = td && td.t === t && now - td.at < 5 * 60e3;
      return !/safety/i.test(words) && (soon || /two.?point|2.?p(oin)?t/i.test(words)) ? say('two', 'TWO-POINT') : say('safety', 'SAFETY');
    }
    if (sport === 'hockey') return say('puck', 'GOAL', true);
    if (sport === 'soccer' || sport === 'lacrosse') return say('goal', 'GOAL', true);
    if (sport === 'baseball') return /home run|homers?\b|homered|grand slam/i.test(words) ? say('hr', 'HOME RUN', true) : say('plain', n === 1 ? 'RUN SCORES' : `${n} RUNS`);
    if (sport === 'volleyball') return say('spike', 'SET WON', true);
    // (Basketball: three at once is a three-pointer unless the play says free throws; another number is baskets.)
    if (sport === 'basketball') return n === 3 && !/free.?throw/i.test(words) ? say('three', 'THREE') : { t, soft: true };
    return say('plain', 'SCORE');
  }
  if (hide) return null;
  if (sport === 'football' && newPlay) {
    const by = x.by != null ? x.by : ballSide(before);
    if (by != null && /field goal/i.test(x.play) && /miss|block|no good/i.test(x.play)) return { t: ballSide(before) != null ? ballSide(before) : by, s: 'miss', text: 'NO GOOD', big: false, quiet: true };
  }
  if (sport === 'soccer') {
    const reds = (e) => [0, 1].map(i => (e.ev || []).filter(v => v.red && v.t === i).length), a = reds(wx), b = reds(x), i = b[1] > a[1] ? 1 : 0;
    if (b[i] > a[i]) return { t: i, s: 'card', text: 'RED CARD', big: false, quiet: true };
  }
  if (sport === 'volleyball' && x.pt && wx.pt && x.q === wx.q) { const i = x.pt[1] > wx.pt[1] ? 1 : 0; if (x.pt[i] > wx.pt[i]) return { t: i, soft: true }; }
  return null;
}
/** The ball going from one side to the other: {from, to, kick: it went end over end, word: how it was lost}, or null. `last`:
 *  the side that had it before a gap (a kickoff, the middle of an inning). */
export function turnOf(league, before, after, last = null, hide = false) {
  const to = ballSide(after), was = ballSide(before), from = was != null ? was : last;
  if (to == null || from == null || from === to || !before || before.id !== after.id) return null;
  const p = String((after.x || {}).play || '');
  return { from, to, kick: /punt|kickoff|field goal/i.test(p), word: hide || sportOf(league) !== 'football' ? '' : /interception/i.test(p) ? 'INTERCEPTION' : /fumble/i.test(p) ? 'FUMBLE' : '' };
}

/** The card's middle: {clk, sub, red: football's red zone, count: baseball's {on, outs}}. `hide`: nothing that says the score. */
export function midOf(league, g, hide = false) {
  const x = g.x || {}, sport = sportOf(league), live = g.state === 'in';
  const m = /^(\d+:\d\d|\d+\.\d) - (.+)$/.exec(g.detail || ''), clk = m ? `${m[2]} ${m[1]}` : g.detail || '';
  if (!live) return { clk, sub: '' };
  if (sport === 'football') return { clk, sub: g.down || '', red: !!x.red && !!g.down };
  if (sport === 'baseball') return x.bat == null || x.o == null ? { clk, sub: '' } : { clk, sub: x.b != null && x.s != null ? `${x.b}-${x.s}` : '', count: { on: x.on || [], outs: x.o } };
  if (sport === 'volleyball') return hide || !x.pt ? { clk, sub: '' } : { clk: `${x.pt[0]} – ${x.pt[1]}`, sub: `Set ${x.q}` };
  if (hide) return { clk, sub: '' };
  if (sport === 'basketball') {
    const [a, b] = scoresOf(g), d = (b || 0) - (a || 0), t = d >= 0 ? 1 : 0, win = x.win && x.win[t];
    return { clk, sub: `${d ? `${g.teams[t].abbr} by ${Math.abs(d)}` : 'Tied'}${win ? ` · ${g.teams[t].abbr} ${win}% to win` : ''}` };
  }
  if (sport === 'soccer') return { clk, sub: [0, 1].map(t => [t, (x.ev || []).filter(e => e.red && e.t === t).length]).filter(([, n]) => n).map(([t, n]) => `${g.teams[t].abbr} down to ${11 - n}`).join(' · ') };
  return { clk, sub: '' };
}
/** The thin line along the card's foot, in percents of its length, or null for none: {ticks, mid: a stronger tick in the middle,
 *  ends: football's two end zones, dot: now (or the ball), past: how much has been played, fills: [{x, w, c}] and marks: [{x, w, c}]
 *  (c: the side whose color, or 'red'), fd: the first-down mark, red: the lit red zone's side}. The away team is on the left
 *  and plays to the right. */
export function lineOf(league, g, hide = false) {
  const x = g.x, sport = sportOf(league), live = g.state === 'in', out = { ticks: [], mid: false, ends: false, dot: null, past: null, fills: [], marks: [], fd: null, red: null };
  if (!x || g.state === 'pre') return null;
  const [a, b] = scoresOf(g).map(v => v || 0);
  if (sport === 'football') {
    const who = ballSide(g), at = x.spot, r = { ...out, ends: true, mid: true, ticks: [10, 20, 30, 40, 60, 70, 80, 90] };
    if (!live || at == null) return r;
    r.dot = at;
    if (who == null || !g.down) return r;
    const dir = who ? -1 : 1, togo = who ? at : 100 - at;
    if (x.start != null && x.start !== at) r.fills = [{ x: Math.min(x.start, at), w: Math.abs(at - x.start), c: who, dim: (at - x.start) * dir < 0 }];
    if (x.dist && x.dist < togo) r.fd = at + dir * x.dist;
    if (togo <= 20) r.red = who ? 0 : 1;
    return r;
  }
  if (sport === 'baseball') {
    const n = Math.max(9, x.q || 0), w = 100 / n, runs = x.runs || [[], []];
    const r = { ...out, ticks: Array.from({ length: n - 1 }, (_, i) => (i + 1) * w), marks: hide ? [] : [0, 1].flatMap(t => runs[t].map((v, i) => (v ? { x: (i + (t ? .75 : .25)) * w, w: w * .34, c: t } : null)).filter(Boolean)) };
    if (live && x.q) { r.dot = (x.q - 1 + (x.half ? .75 : .25)) * w; r.past = r.dot; }
    return r;
  }
  if (sport === 'hockey' || sport === 'lacrosse') {
    const over = (x.q || 0) > x.n, T = x.n * x.len + (over ? 5 : 0), pc = (m) => Math.min(100, m / T * 100);
    return { ...out, ticks: Array.from({ length: over ? x.n : x.n - 1 }, (_, i) => pc((i + 1) * x.len)), marks: hide ? [] : (x.goals || []).map(e => ({ x: pc(e.m), w: 1.1, c: e.t })), dot: live && x.at != null ? pc(x.at) : null, past: live && x.at != null ? pc(x.at) : 100 };
  }
  if (sport === 'soccer') {
    const T = Math.max(90, x.at || 0, x.q > 2 ? 120 : 0), pc = (m) => Math.min(100, m / T * 100);
    return { ...out, mid: T === 90, ticks: T === 90 ? [] : [pc(45), pc(90)], marks: hide ? [] : (x.ev || []).map(e => ({ x: pc(e.m), w: e.red ? .8 : 1.1, c: e.red ? 'red' : e.t })), dot: live ? pc(x.at || 0) : null, past: live ? pc(x.at || 0) : 100 };
  }
  if (sport === 'basketball') {
    const d = Math.max(-20, Math.min(20, b - a)), at = 50 + d * 2.4;
    return { ...out, mid: true, ticks: [2, 14, 26, 38, 62, 74, 86, 98], fills: hide || !d ? [] : [{ x: Math.min(50, at), w: Math.abs(at - 50), c: d > 0 ? 1 : 0 }], dot: hide ? null : at };
  }
  if (sport === 'volleyball') {
    const pt = x.pt || [0, 0], to = Math.max(x.q === 5 ? 15 : 25, Math.min(...pt) + 2), half = (v) => Math.min(50, v / to * 50);
    return { ...out, mid: true, ticks: [10, 20, 30, 40, 60, 70, 80, 90], fills: hide || !live ? [] : [{ x: 0, w: half(pt[0]), c: 0 }, { x: 100 - half(pt[1]), w: half(pt[1]), c: 1 }] };
  }
  return null;
}

// The two teams' colors as a card can show them: on the dark strip (a near-black one won't do, nor a near-white one with white
// words over it), and told apart from each other: the team's own where it can be, else its other one, else its own lightened.
const rgb = (h) => [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16));
export const light = (h) => rgb(h).map(v => (v /= 255) <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((t, v, i) => t + v * [.2126, .7152, .0722][i], 0);
const lift = (h, k) => rgb(h).map(v => Math.round(v + (255 - v) * k).toString(16).padStart(2, '0')).join('');
const apart = (a, b) => Math.hypot(...rgb(a).map((v, i) => v - rgb(b)[i]));
export function colorsOf(teams) {
  // (Each choice with what it costs: its own 0, its other one 1, a near-black or near-white one made visible 2.5, a gray 4.)
  const opts = [0, 1].map(i => { const t = (teams || [])[i] || {}; return [...[t.color, t.alt].map((h, k) => { if (!/^[0-9a-f]{6}$/.test(h || '')) return null; const l = light(h); return l > .72 ? [h, 5] : l < .018 ? [lift(h, .35), 2.5 + k / 10] : [l < .07 ? lift(h, .22) : h, k]; }).filter(Boolean), ['7a7a86', 4], ['c0c0ca', 4.1]]; });
  const pairs = opts[0].flatMap(([a, x]) => opts[1].map(([b, y]) => [a, b, x + y])).sort((p, q) => p[2] - q[2]);
  return (pairs.find(([a, b]) => apart(a, b) >= 95) || pairs[0]).slice(0, 2).map(h => `#${h}`);
}
