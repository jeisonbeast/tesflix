// "Not in the library? Ask for it": under the search page's results, where the server's owner lets people ask
// (the admin page's Access → Requests; lib/requests.js on the server). With Overseerr set, the search is of its
// catalogue and a title is asked for with one press; without, a title is asked for in the person's own words.
// Each person sees their own requests and how they stand, and can take back one that still waits.
import { esc, enc } from './util.js';
import { api, session, toast } from './core.js';

const TMDB = 'https://image.tmdb.org/t/p/w342';
const STATE = { waiting: 'Waiting', sent: 'On its way', available: 'In the library', declined: 'Declined' };
const poster = (p, title) => (/^\/[A-Za-z0-9_-]{1,60}\.(?:jpg|png)$/.test(p || '') ? `<img src="${TMDB}${esc(p)}" alt="" loading="lazy">` : `<span class="rq-none">${esc(title)}</span>`);
const kind = (t) => (t === 'tv' ? 'Show' : t === 'movie' ? 'Film' : '');

/** Put the block under the search results for `q`. `box`: its own element, left alone by the results as they are drawn again. */
export async function requestBlock(box, q) {
  if (!session.requests) { box.innerHTML = ''; return; }
  let info;
  try { info = await api('/api/requests'); } catch { box.innerHTML = ''; return; }
  let found = null, busy = false;
  const mineRows = (list) => list.length ? `<h3>Your requests</h3><div class="rq-mine">${list.map(r => `<div class="rq-row"><span class="grow"><b>${esc(r.title)}</b><span>${esc([kind(r.mediaType), r.year || '', r.note].filter(Boolean).join(' · '))}</span></span>
      <span class="rq-state s-${esc(r.state)}">${STATE[r.state] || ''}</span>${r.state === 'waiting' ? `<button class="btn-s" data-rq-cancel="${esc(r.id)}">Cancel</button>` : ''}</div>`).join('')}</div>` : '';
  const draw = () => {
    box.innerHTML = `<section class="rq">
      <div class="rq-head"><span class="grow"><h2>Not in the library?</h2><p>Ask for it, and this server’s owner sees your request.</p></span>
        ${info.search ? `<button class="btn" id="rq-find"${busy ? ' disabled' : ''}>${busy ? 'Searching…' : `Find “${esc(q)}”`}</button>` : ''}</div>
      ${info.search ? (found ? (found.length ? `<div class="rq-grid">${found.map(x => `<div class="rq-card"><div class="rq-art">${poster(x.poster, x.title)}</div><span class="t">${esc(x.title)}</span><span class="s">${esc([kind(x.mediaType), x.year || ''].filter(Boolean).join(' · '))}</span>
            ${x.standing === 'available' ? '<span class="rq-state s-available">In the library</span>' : x.standing ? '<span class="rq-state s-sent">Already asked for</span>' : `<button class="btn-s primary" data-rq-ask="${esc(x.mediaType)}:${x.tmdb}">Request</button>`}</div>`).join('')}</div>` : '<p class="muted">Nothing by that name. Try its full title.</p>') : '')
      : `<form class="rq-own" id="rq-own"><input class="rq-in" id="rq-title" maxlength="120" value="${esc(q)}" aria-label="Title"><input class="rq-in" id="rq-note" maxlength="200" placeholder="A note: the year, the season…" aria-label="A note"><button class="btn" type="submit">Request</button></form>`}
      ${mineRows(info.mine)}</section>`;
    const find = box.querySelector('#rq-find');
    if (find) find.onclick = async () => { busy = true; draw(); try { found = (await api(`/api/requests/search?q=${enc(q)}`)).results; } catch (err) { toast(err.message); found = null; } busy = false; draw(); };
    box.querySelectorAll('[data-rq-ask]').forEach(b => { b.onclick = async () => {
      const [mediaType, tmdb] = b.dataset.rqAsk.split(':');
      b.disabled = true;
      try { const r = await api('/api/requests', { body: { mediaType, tmdb: Number(tmdb) } }); info.mine = r.mine; const hit = (found || []).find(x => x.mediaType === mediaType && String(x.tmdb) === tmdb); if (hit) hit.standing = 'requested'; toast(`Asked for ${r.made.title}`); }
      catch (err) { toast(err.message); }
      draw();
    }; });
    const own = box.querySelector('#rq-own');
    if (own) own.onsubmit = async (e) => {
      e.preventDefault();
      try { const r = await api('/api/requests', { body: { title: box.querySelector('#rq-title').value, note: box.querySelector('#rq-note').value } }); info.mine = r.mine; toast(`Asked for ${r.made.title}`); }
      catch (err) { toast(err.message); }
      draw();
    };
    box.querySelectorAll('[data-rq-cancel]').forEach(b => { b.onclick = async () => { try { info.mine = (await api(`/api/requests/${enc(b.dataset.rqCancel)}/cancel`, { body: {} })).mine; } catch (err) { toast(err.message); } draw(); }; });
  };
  draw();
}
