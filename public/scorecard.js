// A pinned team's card in the score bar (public/scores.js): the two teams face to face, away on the left and home on the
// right, each side in its color, the clock and one line of detail between them, and a thin line along the foot that shows the
// game at a glance (scoresview.js lineOf). What happens is acted out where the clock is (public/scoreballs.js): the clock steps
// aside first, so a ball never passes over words, and is back when it is done. The away team plays to the right, the home
// team to the left, and only the side that scored lights up. One thing at a time: a newer answer ends what is playing.
//
// A big moment of the person's own team (the pinned one) is celebrated: its word larger, landing letter by letter, a wave running
// along it, and fireworks either side. The other team's has its word alone. Halftime has fireworks in the two teams' colors.
//
// With reduced motion nothing moves: the words change, and a moment is its word alone.
import { esc } from './util.js';
import { FIREWORKS, KIND, SCENES, ballArt, ballSvg, easeOut, fireworks, waveAt } from './scoreballs.js';
import { ballSide, colorsOf, light, lineOf, loser, midOf, momentOf, sportOf, turnOf } from './scoresview.js';

const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const wait = (ms) => new Promise(r => setTimeout(r, ms));
const EASE = 'cubic-bezier(.2,.8,.2,1)', WORD_MS = 2000;
const BASES = [[27, 17], [19, 9], [11, 17]]; // (first, second, third)

const sideHtml = (t, i, name, pic) => `<div class="sf-side${i ? ' r' : ''}">${pic}<span class="sf-col"><span class="sf-nm">${esc(name)}</span><span class="sf-to" hidden><i></i><i></i><i></i></span></span><span class="sc-s"></span><span class="sf-slot"></span></div>`;

/** One card. `p`: the pinned team as the server sends it, its game in `p.game`; `o`: {hide, only, td: the game's last touchdown
 *  (scoresview.js momentOf), ours: the ids of the pinned teams, logo(url), said(game)}. */
export function makeCard(p, o) {
  const el = document.createElement('div'), g0 = p.game, kind = KIND[sportOf(p.league)] || '';
  el.className = 'sc-face';
  const name = (t) => (o.only && t.nick) || t.abbr || t.name;
  el.innerHTML = `${sideHtml(g0.teams[0], 0, name(g0.teams[0]), o.logo(g0.teams[0].logo))}
    <div class="sf-mid"><div class="sf-info"><svg class="sf-dia sc-art" viewBox="0 0 38 30" aria-hidden="true" hidden>${BASES.map(([x, y]) => `<path d="M${x} ${y - 6.4}l6.4 6.4-6.4 6.4-6.4-6.4z" stroke-width="1.8"/>`).join('')}</svg><div class="sf-say"><div class="sf-clk"></div><div class="sf-dn"><span></span><span class="sf-outs" hidden><i></i><i></i><i></i></span><b class="sf-rz" hidden>Red zone</b></div></div></div><svg class="sf-scene sc-art" viewBox="0 0 236 67" aria-hidden="true"></svg><svg class="sf-fire sc-art" viewBox="0 0 340 70" aria-hidden="true"></svg><div class="sf-word off" role="status"></div></div>
    ${sideHtml(g0.teams[1], 1, name(g0.teams[1]), o.logo(g0.teams[1].logo))}
    <div class="sf-line" hidden><span class="sf-ez"></span><span class="sf-ez r"></span><div class="sf-in"><span class="sf-past"></span><span class="sf-red"></span><span class="sf-red r"></span><span class="sf-fill"></span><span class="sf-fill"></span><span class="sf-ticks"></span><span class="sf-marks"></span><span class="sf-fd"></span><span class="sf-dot"></span></div></div>`;
  const q = (s) => el.querySelector(s), all = (s) => [...el.querySelectorAll(s)];
  const sides = all('.sf-side'), scores = all('.sc-s'), slots = all('.sf-slot'), info = q('.sf-info'), scene = q('.sf-scene'), fire = q('.sf-fire'), word = q('.sf-word'), line = q('.sf-line'), dot = q('.sf-dot'), dia = q('.sf-dia');
  const [c0, c1] = colorsOf(g0.teams);
  el.style.setProperty('--c0', c0); el.style.setProperty('--c1', c1);
  const color = (c) => (c === 'red' ? '#FF3B30' : `var(--c${c})`);
  const S = { p, o, tok: 0, last: null, marks: 0, ticks: '', busy: false };
  const live = (id) => id === S.tok && el.isConnected;

  // ---- What stands still
  const points = (g) => { const lose = loser(g); g.teams.forEach((t, i) => { scores[i].textContent = g.state === 'pre' ? '' : t.score; sides[i].classList.toggle('lose', i === lose); }); el.classList.toggle('hide', S.o.hide); };
  const words = (g) => {
    const m = midOf(S.p.league, g, S.o.hide), x = g.x || {};
    q('.sf-clk').textContent = g.state === 'pre' ? S.o.said(g) : m.clk;
    q('.sf-dn > span').textContent = [m.sub, S.o.only && !S.o.hide && g.state === 'in' && !m.count ? g.last : ''].filter(Boolean).join(' · ');
    q('.sf-rz').hidden = !m.red;
    const outs = q('.sf-outs'); outs.hidden = !m.count; dia.toggleAttribute('hidden', !m.count);
    if (m.count) { [...outs.children].forEach((e, i) => e.classList.toggle('on', i < m.count.outs)); [...dia.children].forEach((e, i) => e.classList.toggle('on', !!m.count.on[i])); }
    sides.forEach((s, i) => { const to = s.querySelector('.sf-to'), n = g.state === 'in' && x.to ? x.to[i] : null; to.hidden = n == null; if (n != null) [...to.children].forEach((e, k) => e.classList.toggle('used', k >= n)); });
  };
  const drawLine = (g, jump = false) => {
    const l = lineOf(S.p.league, g, S.o.hide);
    line.hidden = !l; el.classList.toggle('lined', !!l);
    if (!l) return;
    line.classList.toggle('jump', jump); line.classList.toggle('field', l.ends);
    const place = (e, x, w) => { e.style.left = `${x}%`; if (w != null) e.style.width = `${w}%`; };
    all('.sf-fill').forEach((e, i) => { const f = l.fills[i]; e.style.opacity = f ? (f.dim ? .4 : .88) : 0; if (f) { place(e, f.x, f.w); e.style.background = color(f.c); } });
    q('.sf-past').style.width = `${l.past || 0}%`;
    dot.hidden = l.dot == null; if (l.dot != null) place(dot, l.dot);
    const fd = q('.sf-fd'); fd.style.opacity = l.fd == null ? 0 : 1; if (l.fd != null) place(fd, l.fd);
    all('.sf-red').forEach((e, i) => e.classList.toggle('on', l.red === i));
    const tk = JSON.stringify([l.ticks, l.mid]);
    if (tk !== S.ticks) { S.ticks = tk; q('.sf-ticks').replaceChildren(...[...l.ticks, ...(l.mid ? [50] : [])].map((x, i) => { const e = document.createElement('i'); if (i >= l.ticks.length) e.className = 'mid'; place(e, x); return e; })); }
    q('.sf-marks').replaceChildren(...l.marks.map((m, i) => { const e = document.createElement('i'); if (!jump && i >= S.marks) e.className = 'new'; place(e, m.x, m.w); e.style.background = color(m.c); return e; }));
    S.marks = l.marks.length;
    if (jump) void line.offsetWidth;
    line.classList.remove('jump');
  };
  const clear = () => { all('.sf-fill, .sf-fd').forEach(e => { e.style.opacity = 0; }); all('.sf-red').forEach(e => e.classList.remove('on')); }; // (a drive over: only the field and the ball)
  const balls = (who) => slots.forEach((s, i) => { if (i !== who) s.replaceChildren(); else if (!s.firstChild) s.innerHTML = ballSvg(kind, '', sportOf(S.p.league) === 'baseball' ? 'At bat' : 'Has the ball'); });
  const rest = (jump = false) => {
    const g = S.p.game;
    points(g); words(g); drawLine(g, jump); balls(ballSide(g));
    el.classList.remove('lit'); info.classList.remove('off'); word.classList.add('off'); scene.replaceChildren(); fire.replaceChildren(); scene.style.opacity = '';
    S.busy = false;
  };

  // ---- What moves
  const frames = (ms, id, fn) => new Promise(r => { const t0 = performance.now(), go = (t) => { if (!live(id)) return r(false); const k = Math.min(1, Math.max(0, (t - t0) / ms)); fn(k); if (k < 1) requestAnimationFrame(go); else r(true); }; requestAnimationFrame(go); });
  const spin = (slot, turns, ms, id) => { const b = slot.firstChild; return b ? frames(ms, id, k => { b.innerHTML = ballArt(kind, easeOut(k) * turns); }) : Promise.resolve(live(id)); };
  const showWord = async (text, id, ms = WORD_MS) => { word.classList.remove('sf-cel'); word.textContent = text; word.classList.remove('off'); await wait(ms); return live(id); };
  const pale = (c, k) => `color-mix(in srgb, ${c}, #fff ${k}%)`;
  // (White and gold: on a card lit in the team's color, its own would not show.)
  async function celebrate(text, id) {
    word.classList.add('sf-cel'); word.setAttribute('aria-label', text);
    word.replaceChildren(...[...text].map(l => { const e = document.createElement('i'); e.textContent = l === ' ' ? '\u00a0' : l; e.style.opacity = 0; e.setAttribute('aria-hidden', 'true'); return e; }));
    word.classList.remove('off');
    const ms = FIREWORKS.win.ms, letters = [...word.children];
    const ok = await frames(ms, id, p => {
      const t = p * ms;
      letters.forEach((e, k) => { const { land, over, up } = waveAt(t, k); e.style.opacity = land; e.style.transform = `translateY(${((1 - land) * .9 - .34 * up).toFixed(3)}em) scale(${(.6 + .4 * land + .14 * over + .07 * up).toFixed(3)})`; e.style.color = `rgb(255, ${Math.round(255 - 46 * up)}, ${Math.round(255 - 190 * up)})`; });
      fire.innerHTML = fireworks('win', t, ['#ffd257', '#ffd257', '#fff']);
    });
    return ok;
  }
  async function halftime(id) {
    S.busy = true; info.classList.add('off'); balls(null); clear();
    if (!reduced()) { await wait(200); if (!live(id)) return; }
    showWord('HALFTIME', id, 0);
    if (reduced()) await wait(WORD_MS); else await frames(FIREWORKS.half.ms, id, p => { fire.innerHTML = fireworks('half', p * FIREWORKS.half.ms, [pale(c0, 28), pale(c1, 28), '#fff']); });
    if (live(id)) rest();
  }
  // A score or another big moment: the clock steps aside, it is acted out, its word stands, and the clock is back.
  async function moment(m, id) {
    const g = S.p.game, sc = SCENES[m.s], left = m.t === 0;
    S.busy = true;
    info.classList.add('off'); balls(null);
    if (sportOf(S.p.league) === 'football') clear();
    el.style.setProperty('--lit', `linear-gradient(${left ? 90 : 270}deg, color-mix(in srgb, ${color(m.t)} ${light([c0, c1][m.t].slice(1)) > .25 ? 58 : 78}%, #000) 45%, transparent 82%)`);
    el.classList.toggle('lit', !m.quiet);
    const count = () => { points(g); if (sportOf(S.p.league) !== 'football') drawLine(g); };
    if (sc && !reduced()) {
      await wait(200); if (!live(id)) return;
      if (/^(td|fg|xp|two|safety)$/.test(m.s) && !line.hidden && !S.o.hide) { dot.hidden = false; dot.style.left = left ? '102%' : '-2%'; }
      let done = false;
      const ok = await frames(sc.ms, id, k => { scene.innerHTML = left ? sc.draw(k, kind) : `<g transform="translate(236 0) scale(-1 1)">${sc.draw(k, kind)}</g>`; if (k >= sc.at && !done) { done = true; count(); } });
      if (!ok) return;
      scene.style.opacity = 0;
    } else count();
    const ours = m.big && !m.quiet && !reduced() && (S.o.ours || []).includes(g.teams[m.t].id);
    if (await (ours ? celebrate(m.text, id) : showWord(m.text, id))) rest(true);
  }
  // The ball goes over: the middle is empty before it crosses, a kick end over end, and the dot runs down the field with it.
  async function turn(t, id) {
    S.busy = true;
    info.classList.add('off'); clear();
    if (!slots[t.from].firstChild) balls(t.from);
    await wait(240); if (!live(id)) return;
    const x0 = slots[t.from].getBoundingClientRect().left;
    balls(t.to);
    const b = slots[t.to].firstChild, dx = x0 - slots[t.to].getBoundingClientRect().left, ms = t.kick ? 1100 : 750, r = t.kick ? Math.sign(-dx) * 540 : 0, l = lineOf(S.p.league, S.p.game, S.o.hide);
    line.classList.add('long'); if (l && l.dot != null) { dot.hidden = false; dot.style.left = `${l.dot}%`; }
    if (b) b.animate([{ transform: `translate(${dx}px, 0) rotate(0deg)` }, { transform: `translate(${dx / 2}px, ${t.kick ? '-.45em' : '0'}) rotate(${r}deg)` }, { transform: `translate(0, 0) rotate(${2 * r}deg)` }], { duration: ms, easing: 'ease-in-out' });
    if (t.kick) await wait(ms); else await spin(slots[t.to], 1, ms, id);
    line.classList.remove('long');
    if (!live(id) || (t.word && !(await showWord(t.word, id, 1600)))) return;
    rest(true);
  }
  // A basket or a point: the ball drops in beside the score, bounces once and is gone.
  async function bounce(i, id) {
    rest(); balls(i);
    const s = slots[i], b = s.firstChild;
    if (!b) return;
    b.animate([{ transform: 'translateY(-1.4em)', opacity: 0 }, { transform: 'translateY(.15em) scale(1.1, .88)', opacity: 1, offset: .4 }, { transform: 'translateY(-.4em)', offset: .62 }, { transform: 'none' }], { duration: 700, easing: 'ease-out' });
    if (!await spin(s, 1, 900, id)) return;
    await wait(500); if (!live(id)) return;
    await b.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.3)' }], { duration: 380, easing: EASE, fill: 'forwards' }).finished.catch(() => {});
    if (live(id)) balls(ballSide(S.p.game));
  }

  rest(true);
  return {
    el,
    /** The game as it now is: what changed is played, if the card can be seen; else drawn. */
    update(p2, o2) {
      const was = S.p.game, g = p2.game, same = JSON.stringify([was, S.o.hide]) === JSON.stringify([g, o2.hide]);
      if (same) { S.p = p2; S.o = o2; if (!S.busy) words(g); return; }
      const w = ballSide(was); if (w != null) S.last = w;
      const hide = o2.hide, m = momentOf(p2.league, was, g, { td: o2.td, hide }), t = m && !m.soft ? null : turnOf(p2.league, was, g, S.last, hide);
      const settled = S.busy; // (what was playing ends here: everything is put where it was before the next begins)
      const id = ++S.tok;
      if (settled) rest(true);
      S.p = p2; S.o = o2;
      if (!el.isConnected || document.hidden || !el.offsetWidth) return rest(true);
      if (m && m.s === 'half') return void halftime(id);
      if (m && !m.soft) return void moment(m, id);
      if (reduced()) return rest(true);
      if (t) return void turn(t, id);
      if (m) return void bounce(m.t, id);
      rest();
      const who = ballSide(g), play = (g.x || {}).play || '';
      if (who != null && (g.x || {}).pid && g.x.pid !== (was.x || {}).pid) spin(slots[who], /pass/i.test(play) ? 2 : 1, /pass/i.test(play) ? 1500 : 1000, id);
    },
  };
}
