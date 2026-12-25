// The wall of games behind a page: our own drawings (the same as in the PC app's window, pc/ui/index.html), each turning
// over to a cover of yours. For TesFlix for PC's page (pc.js) and Add your gaming PC (games.js). Its styles: wall.css.
const DRAWN = [
  '<path d="M7.5 7h9a5 5 0 0 1 4.9 4.1l.9 4.7a2.6 2.6 0 0 1-4.7 1.9L16 15.5H8l-1.6 2.2a2.6 2.6 0 0 1-4.7-1.9l.9-4.7A5 5 0 0 1 7.5 7z"/><path d="M8 9.5v3M6.5 11h3"/><circle cx="15" cy="12" r=".7"/><circle cx="17" cy="10" r=".7"/>',
  '<path d="M9 3h6v6h6v6h-6v6H9v-6H3V9h6z"/>',
  '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/>',
  '<circle cx="12" cy="5.5" r="2.8"/><circle cx="12" cy="18.5" r="2.8"/><circle cx="5.5" cy="12" r="2.8"/><circle cx="18.5" cy="12" r="2.8"/>',
  '<rect x="8.5" y="4" width="7" height="7" rx="1.6"/><rect x="1" y="12.5" width="7" height="7" rx="1.6"/><rect x="8.5" y="12.5" width="7" height="7" rx="1.6"/><rect x="16" y="12.5" width="7" height="7" rx="1.6"/>',
  '<rect x="6.5" y="3" width="11" height="18" rx="5.5"/><path d="M12 7v3.5"/>',
  '<path d="M7 4h10v5a5 5 0 0 1-10 0zM7 5.5H3.5a3.5 3.5 0 0 0 3.7 4M17 5.5h3.5a3.5 3.5 0 0 1-3.7 4M12 14v3.5M8.5 20.5h7M9.5 17.5h5"/>',
  '<path d="M12 20s-8-4.9-8-10.6A4.4 4.4 0 0 1 12 7a4.4 4.4 0 0 1 8 2.4C20 15.1 12 20 12 20z"/>',
  '<path d="M5 21V4M5 4.5h13l-3 4 3 4H5"/>',
  '<path d="M4 15v-3a8 8 0 0 1 16 0v3"/><rect x="2.5" y="14" width="4.5" height="6.5" rx="2"/><rect x="17" y="14" width="4.5" height="6.5" rx="2"/>',
  '<rect x="2" y="6" width="20" height="12" rx="2.5"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7.5 14h9"/>',
  '<rect x="4" y="4" width="16" height="16" rx="3.5"/><circle cx="8.5" cy="8.5" r=".8"/><circle cx="15.5" cy="8.5" r=".8"/><circle cx="12" cy="12" r=".8"/><circle cx="8.5" cy="15.5" r=".8"/><circle cx="15.5" cy="15.5" r=".8"/>',
  '<path d="M13 2.5l-8 11h6l-1 8 8-11h-6z"/>',
  '<path d="M12 3l2.7 5.7 6.3.8-4.6 4.3 1.2 6.2-5.6-3-5.6 3 1.2-6.2L3 9.5l6.3-.8z"/>',
  '<path d="M4 8h4.3a2.4 2.4 0 1 1 4.4 0H17v4.3a2.4 2.4 0 1 1 0 4.4V21H4z"/>',
  '<rect x="2.5" y="4" width="19" height="12.5" rx="2"/><path d="M12 16.5V20M8 20h8"/>',
  '<circle cx="12" cy="5.5" r="3"/><path d="M12 8.5V15"/><rect x="4" y="15" width="16" height="5.5" rx="2"/>',
  '<path d="M3.5 18.5L2.5 7 8 11.5l4-7 4 7L21.5 7l-1 11.5z"/>',
  '<path d="M12 3l8 3v5.5c0 5-3.4 8-8 9.5-4.6-1.5-8-4.5-8-9.5V6z"/>',
  '<path d="M12 2.5c3.5 2.5 5 6 5 9.5l-1.5 5h-7L7 12c0-3.5 1.5-7 5-9.5zM7 12l-3 3.5V19l4.5-2M17 12l3 3.5V19l-4.5-2M12 19v2.5"/><circle cx="12" cy="9.5" r="1.7"/>',
  '<path d="M7 4h10l4.5 6L12 20.5 2.5 10zM2.5 10h19M9 10l3 10.5L15 10"/>',
  '<circle cx="7.5" cy="12" r="4.5"/><path d="M12 12h9.5v3.5M17.5 12v3"/>',
  '<path d="M20 4l-1 4.5-9 9L6.5 14l9-9zM4.5 14l5.5 5.5M7 17l-3.5 3.5"/>',
  '<circle cx="12" cy="12" r="7"/><path d="M12 2v5M12 17v5M2 12h5M17 12h5"/>',
];
const HUES = [215, 265, 190, 340, 20, 150, 240, 300, 45, 170, 280, 0, 200, 100, 320, 60];
// What each tile shows: a drawing and a color picked at random, never one that a tile near it has. `was`: the tiles picked already.
const any = (list) => list[Math.floor(Math.random() * list.length)];
function mix(n, cols, was = []) {
  const out = [...was];
  for (let i = out.length; i < n; i++) {
    const near = (d) => out.filter((_, k) => Math.hypot(k % cols - i % cols, Math.floor(k / cols) - Math.floor(i / cols)) < d);
    const apart = (h) => Math.min(...near(1.5).map(o => { const a = Math.abs(o.h - h) % 360; return Math.min(a, 360 - a); }), 360);
    const drawn = DRAWN.filter(d => !near(3.2).some(o => o.d === d)), hues = HUES.filter(h => apart(h) >= 40);
    out.push({ d: any(drawn.length ? drawn : DRAWN), h: hues.length ? any(hues) : HUES.reduce((a, b) => apart(b) > apart(a) ? b : a) });
  }
  return out;
}
const TILE = '<span><i><span><svg viewBox="0 0 24 24" fill="none" stroke="rgba(255,255,255,.82)" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"></svg></span><b></b></i></span>';
// (its color set here: the page takes styles from our own files only, not from HTML)
const dress = (t, { d, h }) => {
  if (t.dressed === d + h) return;
  t.dressed = d + h;
  t.querySelector('svg').innerHTML = d;
  t.querySelector('span').style.background = `linear-gradient(135deg, hsl(${h} 58% 40%), hsl(${h + 35} 60% 20%))`;
};

/** Lay the wall in `wall` (class g-wall, on the page already). `clear(x, y)`, 0 to 1 across and down the window: how clear the
 *  page leaves the wall there, the highest first for a cover. Gives back `show(covers)`, which puts those addresses up. */
export function gameWall(wall, clear) {
  // Enough tiles for the window, and more as it grows.
  const free = [];
  let count = 1, cols = 0, look = [];
  wall.innerHTML = TILE;
  function lay() {
    const were = cols;
    const cs = getComputedStyle(wall);
    cols = cs.gridTemplateColumns.split(' ').length;
    const need = cols * Math.ceil(wall.clientHeight / (wall.firstElementChild.offsetHeight + parseFloat(cs.rowGap)));
    if (need > count) { wall.insertAdjacentHTML('beforeend', TILE.repeat(need - count)); count = need; }
    look = mix(count, cols, cols === were ? look : []); // (another number across: other tiles are neighbors now)
    [...wall.children].forEach((t, i) => dress(t, look[i]));
    // Covers go first where the page leaves the wall clearest: what the page says of each place (`clear`).
    const seen = (t) => { const r = t.parentElement.getBoundingClientRect(); return clear((r.left + r.right) / 2 / innerWidth, (r.top + r.bottom) / 2 / innerHeight); };
    free.splice(0, free.length, ...[...wall.querySelectorAll('i:not([data-u])')].map((t) => ({ t, at: seen(t) })).sort((a, b) => b.at - a.at).map(x => x.t));
  }

  // A cover only goes up once it has loaded: a missing one never leaves a grey gap.
  let popAt = 0;
  function put(u, again) {
    const t = free.shift();
    t.dataset.u = again ? 'again' : 'first';
    t.cover = u;
    t.lastElementChild.style.backgroundImage = `url("${u}")`;
    const now = performance.now();
    popAt = Math.max(popAt, now) + 45; // (one after another)
    setTimeout(() => t.classList.add('in'), popAt - now);
  }
  const up = []; // the covers on the wall, in the order they went up
  const cover = (u) => new Promise((done) => {
    const img = new Image();
    img.onload = () => { if (img.naturalWidth >= 100) { up.push(u); if (free.length) put(u); } done(); };
    img.onerror = done;
    img.src = u;
  });
  // Every cover is up and there is wall left: they go up again, each time the one whose copies are farthest away.
  // With only a few games the drawings stay (the same few covers over and over look worse).
  let all = false;
  function fill() {
    if (!all || up.length < 12) return;
    const tiles = [...wall.querySelectorAll('i')], at = new Map(up.map(u => [u, []]));
    const spot = (t) => { const i = tiles.indexOf(t); return [i % cols, Math.floor(i / cols)]; };
    for (const t of tiles) if (t.dataset.u) at.get(t.cover).push(spot(t));
    while (free.length) {
      const [x, y] = spot(free[0]);
      let best = up[0], far = -1;
      for (const u of up) { const d = Math.min(...at.get(u).map(([a, b]) => Math.hypot(a - x, b - y))); if (d > far) { far = d; best = u; } }
      at.get(best).push([x, y]);
      put(best, true);
    }
  }
  lay();
  addEventListener('resize', function again() {
    if (!wall.isConnected) return removeEventListener('resize', again); // (its page is gone)
    const was = cols;
    lay();
    if (cols !== was) { for (const t of wall.querySelectorAll('i[data-u="again"]')) delete t.dataset.u; lay(); } // (the tiles moved: the second copies are chosen anew)
    fill();
  });
  return async (covers) => {
    await Promise.all([...new Set(covers)].filter(a => /^https:\/\/[^"\\]+$/.test(a || '')).map(cover));
    all = true;
    fill();
  };
}

/** `covers` laid over a grid of cols by rows, a list of addresses row by row: every cover once, from the middle outward, then
 *  again, each time the one whose copies are farthest away. */
export function spread(covers, cols, rows) {
  const list = [...new Set(covers)], at = new Map(list.map(u => [u, []])), out = Array(cols * rows).fill('');
  if (!list.length) return out;
  const spots = out.map((_, i) => ({ i, x: i % cols, y: Math.floor(i / cols) }));
  const off = (s) => Math.hypot(s.x - (cols - 1) / 2, s.y - (rows - 1) / 2);
  for (const s of spots.sort((a, b) => off(a) - off(b))) {
    let best = list[0], far = -1;
    for (const u of list) { const d = Math.min(...at.get(u).map(([x, y]) => Math.hypot(x - s.x, y - s.y))); if (d > far) { far = d; best = u; } } // (not up yet: Infinity)
    at.get(best).push([s.x, s.y]);
    out[s.i] = best;
  }
  return out;
}

/** The games of a linked PC, not counting the desktop and Big Picture: "61 games". */
export const gameCount = (pc) => { const n = pc.games.filter(g => g.source === 'steam' || g.source === 'epic').length; return `${n} game${n === 1 ? '' : 's'}`; };
