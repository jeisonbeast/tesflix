// TesFlix for PC's page (/pc): the wall behind it, and the PC once one is linked.
import { gameCount, gameWall } from './wall.js';
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const show = gameWall($('wall'), (x, y) => -Math.hypot(x - 0.75, y - 0.45)); // (clearest right of the middle, mid-height)

const TICK = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
try {
  const r = await fetch('/api/games');
  const pcs = r.ok ? (await r.json()).pcs || [] : [];
  if (pcs.length) {
    $('linked').innerHTML = pcs.map(pc => `<div><span class="tick">${TICK}</span><span class="t"><b>${esc(pc.name)}</b><span>${gameCount(pc)} in your vehicle</span></span></div>`).join('');
    $('linked').hidden = false;
    $('steps').hidden = true;
    $('new').hidden = false;
    show(pcs.flatMap(pc => pc.games.map(g => g.art)));
  }
} catch {} // (the page works without it)
