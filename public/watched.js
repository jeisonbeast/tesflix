// The long-press menu on a card: watched, unwatched, Up Next and the rest.
import { $, esc } from './util.js';
import { routeNow } from './util.js';
import { route } from './app.js';
import { api, homeCache, homeLoading, homeRefreshed, loadHomes, sized, toast, view } from './core.js';
import { epCode, itemsByKey } from './cards.js';
import { QUEUE_AT, carId, closeSheet } from './phones.js';

// ---- Watched / unwatched ----------------------------------------------------------
// Long-press a poster, an episode or a season (or ⋯ on a show page) to mark it
// watched or unwatched, or take it off Continue Watching. Plex and Jellyfin keep
// the status, so every other app sees it. The card changes at once; Undo in the
// toast puts it back (a long press is easy to make by accident in a moving car).
export const MORE_SVG = '<svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="2.1"></circle><circle cx="12" cy="12" r="2.1"></circle><circle cx="19" cy="12" r="2.1"></circle></svg>';
function itemActions(it, inContinue) {
  if (it.queueOnly) return [['queue', 'Add to Up Next']]; // (a service that keeps its own place: Prime Video, Apple TV)
  const acts = [];
  if (it.type === 'show' || it.type === 'season') {
    const what = it.type, total = it.leafCount || 0, seen = it.viewedLeafCount || 0;
    const left = it.unwatched != null ? it.unwatched : total - seen;
    if (left > 0 || !total) acts.push(['watched', `Mark ${what} watched`]);
    if (seen > 0 || !total) acts.push(['unwatched', `Mark ${what} unwatched`]);
  } else if (it.watched) acts.push(['unwatched', 'Mark as unwatched']);
  else { acts.push(['watched', 'Mark as watched']); if (it.viewOffset > 0 && it.sk !== 'youtube') acts.push(['unwatched', 'Mark as unwatched']); } // (partway: either end of it, and unwatched forgets the place. Not for YouTube, where the two did the same: its place is all that's kept)
  if (it.type === 'movie' || it.type === 'episode' || it.type === 'video') acts.push(['queue', 'Add to Up Next']);
  return acts;
}
function itemHeading(it) {
  if (it.queueOnly) return [it.title, it.sub || ''];
  if (it.type === 'episode') return [it.grandparent || it.title, [epCode(it), it.title].filter(Boolean).join(': ')];
  if (it.type === 'season') return [it.parent || it.grandparent || it.title, it.title];
  if (it.type === 'video') return [it.title, it.channel || ''];
  return [it.title, it.year ? String(it.year) : ''];
}
function openItemSheet(key, inContinue) {
  const it = itemsByKey.get(key);
  if (!it || !$('sheet').hidden) return;
  const [name, sub] = itemHeading(it);
  const wide = it.type === 'episode' || it.type === 'video' || it.queueOnly;
  const art = wide ? (it.thumb || it.art) : (it.poster || it.thumb);
  const card = $('sheet-card');
  card.classList.add('compact');
  card.innerHTML = `<div class="item-sheet">
    <div class="is-head">${art ? `<img src="${sized(art, wide ? 320 : 200, wide ? 180 : 300)}" alt="" class="${wide ? 'wide' : ''}">` : ''}<div><b>${esc(name)}</b>${sub ? `<span>${esc(sub)}</span>` : ''}</div></div>
    ${itemActions(it, inContinue).map(([a, label]) => `<button class="btn ghost block" type="button" data-ia="${a}">${esc(label)}</button>`).join('')}
    <button class="btn ghost block is-cancel" type="button" data-ia="cancel">Cancel</button>
  </div>`;
  card.onclick = (e) => {
    const b = e.target.closest('[data-ia]');
    if (!b) return;
    closeSheet();
    if (b.dataset.ia === 'queue') addToUpNext(it);
    else if (b.dataset.ia !== 'cancel') setWatched(key, b.dataset.ia);
  };
  $('sheet').hidden = false;
  card.querySelector('[data-ia]').focus({ focusVisible: false }); // ready for a keyboard, no ring after a touch
}
async function addToUpNext(it) {
  const [title, sub] = itemHeading(it);
  const art = it.type === 'episode' ? (it.thumb || it.art) : (it.poster || it.thumb);
  try {
    await api(QUEUE_AT, { body: { car: carId, op: 'add', sk: it.sk, id: it.id, title, sub, thumb: art && art.startsWith('/api/src/') ? art : '' } });
    toast('Added to Up Next');
  } catch (err) { toast(err.code === 'QUEUED' ? 'Already in Up Next' : err.message); }
}
async function setWatched(key, act, undoing) {
  const it = itemsByKey.get(key);
  if (!it) return;
  try {
    await api(`/api/src/${it.sk}/watched`, { body: { id: it.id, watched: act === 'watched' } });
  } catch (err) { toast(err.message); return; }
  it.watched = act === 'watched';
  it.viewOffset = 0;
  if (it.leafCount) { it.viewedLeafCount = it.watched ? it.leafCount : 0; it.unwatched = it.watched ? 0 : it.leafCount; }
  // Show it on every card for this item at once; then catch up with the server.
  for (const el of view.querySelectorAll(`[data-item="${CSS.escape(key)}"]`)) {
    el.querySelectorAll('.prog, .badge').forEach(x => x.remove());
    const art = el.querySelector('.art');
    if (el.classList.contains('ep') && art) {
      const done = art.querySelector('.done');
      if (it.watched && !done) art.insertAdjacentHTML('beforeend', '<span class="done">✓</span>');
      if (!it.watched && done) done.remove();
    }
  }
  if (homeCache) Promise.resolve(homeLoading).catch(() => {}).then(() => loadHomes(() => homeRefreshed()));
  if ((it.type === 'season' || it.type === 'show') && routeNow().startsWith('#/show/')) route();
  if (it.type === 'video' && routeNow().startsWith('#/yt')) route(); // (YouTube's own page keeps its Continue watching row: draw it again)
  if (undoing) return;
  toast(act === 'watched' ? 'Marked as watched' : 'Marked as unwatched', { label: 'Undo', run: () => setWatched(key, act === 'watched' ? 'unwatched' : 'watched', true) });
}

// Long press (½ s, held still) opens the sheet; the tap that ends it doesn't open
// the item. A right-click or the browser's own long-press menu does the same.
let press = null;
view.addEventListener('pointerdown', (e) => {
  const el = e.target.closest('[data-item]');
  if (!el || (e.pointerType === 'mouse' && e.button !== 0)) return;
  const p = press = { el, x: e.clientX, y: e.clientY, fired: false };
  p.timer = setTimeout(() => {
    if (press !== p) return;
    p.fired = true;
    if (navigator.vibrate) try { navigator.vibrate(10); } catch {}
    openItemSheet(el.dataset.item, !!el.closest('[data-cw]'));
  }, 500);
});
view.addEventListener('pointermove', (e) => { if (press && !press.fired && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 10) { clearTimeout(press.timer); press = null; } });
view.addEventListener('pointercancel', () => { if (press) { clearTimeout(press.timer); press = null; } });
view.addEventListener('pointerup', () => {
  if (!press) return;
  if (!press.fired) { clearTimeout(press.timer); press = null; return; }
  const p = press;
  setTimeout(() => { if (press === p) press = null; }, 400); // the click that may follow is swallowed below
});
view.addEventListener('click', (e) => {
  if (press && press.fired) { e.preventDefault(); e.stopPropagation(); press = null; return; }
  const more = e.target.closest('[data-item-menu]');
  if (more) { e.preventDefault(); openItemSheet(more.dataset.itemMenu, false); }
  const queue = e.target.closest('[data-item-queue]'); // (a phone's film page: Up Next beside Start over)
  if (queue && itemsByKey.has(queue.dataset.itemQueue)) { e.preventDefault(); addToUpNext(itemsByKey.get(queue.dataset.itemQueue)); }
}, true);
view.addEventListener('contextmenu', (e) => {
  const el = e.target.closest('[data-item]');
  if (!el) return;
  e.preventDefault();
  if (press) { clearTimeout(press.timer); press.fired = true; }
  openItemSheet(el.dataset.item, !!el.closest('[data-cw]'));
});
