// Titles people ask for: something that isn't in the library, asked for from the app's search page, for the owner to
// see on the admin page (Access → Requests) and, where the owner runs Overseerr, to hand on to it.
//
// config.requests = {on, auto, overseerr: {url, key}, list: [request]}
//   on     people may ask (off: the search page offers nothing, and the routes answer 404)
//   auto   a request goes to Overseerr as it is made; off, it waits for the owner to approve it
//   request {id, uid, who, at, mediaType: 'movie'|'tv'|'', tmdb, title, year, poster, note,
//            state: 'waiting'|'sent'|'available'|'declined'|'failed', oid (Overseerr's id), error, checkedAt}
//
// With Overseerr set, a person searches its catalogue (TMDB's) and picks a title; the request the server keeps is
// made from what Overseerr answered for that search, never from what the page sends back. Without it, a request is
// a title and a note in the person's own words.
// Overseerr is spoken to with its API key (X-Api-Key), which acts as its admin: a request it takes is approved there
// at once. The key is kept on this server and never sent to a page.
import crypto from 'node:crypto';
import * as config from './config.js';

const MAX_LIST = 500, MAX_OPEN = 15; // (kept in all; waiting or on their way, for one person)
const bad = (message, status = 400, code) => Object.assign(new Error(message), { status, code });
const str = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
const cfg = () => (config.get() || {}).requests || {};
const save = (patch) => config.update({ requests: { ...cfg(), ...patch } });
const list = () => cfg().list || [];

export const on = () => !!cfg().on;
const seerr = () => { const o = cfg().overseerr || {}; return o.url && o.key ? o : null; };
export const hasSeerr = () => !!seerr();
/** What the admin page shows: never the key. */
export const shown = () => ({ on: on(), auto: !!cfg().auto, overseerr: { url: (cfg().overseerr || {}).url || '', hasKey: !!(cfg().overseerr || {}).key, ready: hasSeerr() }, list: [...list()].sort((a, b) => b.at - a.at) });
export function set(b = {}) {
  const next = {};
  if (b.on !== undefined) next.on = !!b.on;
  if (b.auto !== undefined) next.auto = !!b.auto;
  if (b.url !== undefined || b.key !== undefined) {
    const was = cfg().overseerr || {};
    let url = b.url !== undefined ? str(b.url, 300).replace(/\/+$/, '') : was.url || '';
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(url) && !/^https?:\/\//i.test(url)) throw bad('That isn’t an address. Give Overseerr’s, such as http://192.168.1.10:5055.');
    if (url && !/^https?:\/\//i.test(url)) url = `http://${url}`;
    if (url) { try { const u = new URL(url); if (!/^https?:$/.test(u.protocol) || u.username || u.password) throw 0; url = u.origin + u.pathname.replace(/\/+$/, ''); } catch { throw bad('That isn’t an address. Give Overseerr’s, such as http://192.168.1.10:5055.'); } }
    // A key typed replaces the one saved; left empty it stays, unless the address was taken away too.
    const key = typeof b.key === 'string' && b.key.trim() ? b.key.trim().slice(0, 200) : url ? was.key || '' : '';
    next.overseerr = { url, key };
  }
  save(next);
  return shown();
}

// ---- Overseerr ----------------------------------------------------------------------------------------------------
async function ask(path, { method = 'GET', body, o = seerr() } = {}) {
  if (!o) throw bad('Overseerr isn’t set up yet.', 400, 'SEERR_UNSET');
  let r;
  try { r = await fetch(`${o.url}/api/v1${path}`, { method, headers: { 'X-Api-Key': o.key, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(12000) }); }
  catch (err) { throw bad(`Overseerr didn’t answer at ${o.url} (${err.cause && err.cause.code ? err.cause.code : err.name === 'TimeoutError' ? 'no answer in 12 s' : err.message}).`, 400, 'SEERR_DOWN'); }
  if (r.status === 401 || r.status === 403) throw bad('Overseerr refused the API key. Copy it again from Overseerr: Settings → General.', 400, 'SEERR_KEY');
  const text = await r.text();
  let j = null; try { j = JSON.parse(text); } catch {}
  if (!r.ok) throw bad(`Overseerr answered ${r.status}${j && j.message ? `: ${str(j.message, 160)}` : ''}.`, 400, 'SEERR_SAID');
  if (!j) throw bad('That address answered, but not as Overseerr does. Check it.', 400, 'SEERR_NOT');
  return j;
}
/** Is Overseerr there, and does it take the key? {version}. */
export async function test() {
  const s = await ask('/status');
  await ask('/settings/about').catch((err) => { if (err.code === 'SEERR_KEY') throw err; }); // (the status is open to anyone: this one needs the key)
  return { version: str(s.version, 40) };
}
const POSTER = /^\/[A-Za-z0-9_-]{1,60}\.(?:jpg|png)$/;
// How a title stands in Overseerr (its media status): 5 here, 4 partly, 3 being fetched, 2 asked for.
const standing = (m) => { const n = m && Number(m.status); return n === 5 ? 'available' : n === 4 ? 'partly' : n === 3 || n === 2 ? 'requested' : ''; };
const found = new Map(); // person -> Map('movie:123' -> what Overseerr said), from their last searches
export async function search(person, q) {
  q = str(q, 100);
  if (q.length < 2) return [];
  const j = await ask(`/search?query=${encodeURIComponent(q)}&page=1`);
  const out = (j.results || []).filter(x => x.mediaType === 'movie' || x.mediaType === 'tv').slice(0, 20).map(x => ({
    mediaType: x.mediaType, tmdb: Number(x.id), title: str(x.title || x.name, 200), year: Number(String(x.releaseDate || x.firstAirDate || '').slice(0, 4)) || 0,
    poster: POSTER.test(x.posterPath || '') ? x.posterPath : '', overview: str(x.overview, 300), standing: standing(x.mediaInfo),
  })).filter(x => x.tmdb > 0 && x.title)
    // (one somebody here has asked for, and that waits or is on its way, is marked too)
    .map(x => (!x.standing && list().some(r => r.tmdb === x.tmdb && r.mediaType === x.mediaType && ['waiting', 'sent', 'failed'].includes(r.state)) ? { ...x, standing: 'requested' } : x));
  const mine = found.get(person) || new Map();
  for (const x of out) mine.set(`${x.mediaType}:${x.tmdb}`, x);
  while (mine.size > 200) mine.delete(mine.keys().next().value);
  found.set(person, mine);
  if (found.size > 500) found.delete(found.keys().next().value);
  return out;
}
async function send(r) {
  try {
    const j = await ask('/request', { method: 'POST', body: { mediaType: r.mediaType, mediaId: r.tmdb, ...(r.mediaType === 'tv' ? { seasons: 'all' } : {}) } });
    return { state: 'sent', oid: Number(j.id) || 0, error: '', checkedAt: Date.now() };
  } catch (err) { return { state: 'failed', error: str(err.message, 300) }; }
}
// How the ones handed to Overseerr stand now: asked at most every ten minutes each, a few at a time, behind an answer.
let checking = false;
function refresh() {
  if (checking || !hasSeerr()) return;
  const due = list().filter(r => r.state === 'sent' && r.oid && Date.now() - (r.checkedAt || 0) > 10 * 60e3).slice(0, 8);
  if (!due.length) return;
  checking = true;
  (async () => {
    for (const r of due) {
      let patch = { checkedAt: Date.now() };
      try { const j = await ask(`/request/${r.oid}`); if (Number(j.status) === 3) patch.state = 'declined'; else if (j.media && Number(j.media.status) === 5) patch.state = 'available'; } catch {}
      update(r.id, patch);
    }
  })().finally(() => { checking = false; });
}

// ---- the requests themselves ----------------------------------------------------------------------------------------
function update(id, patch) { save({ list: list().map(r => (r.id === id ? { ...r, ...patch } : r)) }); return list().find(r => r.id === id); }
/** What a person is shown of their own: no one else's, and nothing of Overseerr's own ids. */
const mineView = (r) => ({ id: r.id, at: r.at, mediaType: r.mediaType, title: r.title, year: r.year, poster: r.poster, note: r.note, state: r.state === 'failed' ? 'waiting' : r.state });
export function mine(uid) { refresh(); return list().filter(r => r.uid === String(uid)).sort((a, b) => b.at - a.at).slice(0, 30).map(mineView); }
/** A person asks for a title: {mediaType, tmdb} picked from their search, or {title, note} in their own words. */
export async function make(uid, who, person, b = {}) {
  if (!on()) throw bad('Requests are off on this server.', 404);
  uid = String(uid);
  if (list().filter(r => r.uid === uid && (r.state === 'waiting' || r.state === 'failed')).length >= MAX_OPEN) throw bad(`You have ${MAX_OPEN} requests waiting. Wait for some to be answered.`, 429);
  let r;
  if (b.tmdb !== undefined) {
    const hit = (found.get(person) || new Map()).get(`${b.mediaType}:${Number(b.tmdb)}`);
    if (!hit) throw bad('Search for the title again, then ask for it.', 400);
    if (hit.standing === 'available') throw bad('That one is already in the library.', 409);
    if (list().some(x => x.tmdb === hit.tmdb && x.mediaType === hit.mediaType && ['waiting', 'sent', 'failed'].includes(x.state))) throw bad('That one has already been asked for.', 409, 'ASKED');
    r = { mediaType: hit.mediaType, tmdb: hit.tmdb, title: hit.title, year: hit.year, poster: hit.poster, note: str(b.note, 200) };
  } else {
    const title = str(b.title, 120);
    if (title.length < 2) throw bad('Say which title you’d like.');
    r = { mediaType: '', tmdb: 0, title, year: 0, poster: '', note: str(b.note, 200) };
  }
  r = { id: crypto.randomBytes(5).toString('hex'), uid, who: str(who, 60), at: Date.now(), ...r, state: 'waiting' };
  if (r.tmdb && cfg().auto && hasSeerr()) Object.assign(r, await send(r));
  save({ list: [...list(), r].sort((a, b) => a.at - b.at).slice(-MAX_LIST) });
  return mineView(r);
}
/** A person takes back one of their own that is still waiting. */
export function cancel(uid, id) {
  const r = list().find(x => x.id === String(id) && x.uid === String(uid));
  if (!r) throw bad('That request isn’t there any more.', 404);
  if (r.state !== 'waiting' && r.state !== 'failed') throw bad('That one is already on its way.', 409);
  save({ list: list().filter(x => x.id !== r.id) });
}
/** The owner: 'approve' (hand it to Overseerr, or mark a title in words as taken care of), 'decline', 'available', 'remove'. */
export async function act(id, action) {
  const r = list().find(x => x.id === String(id));
  if (!r) throw bad('That request isn’t there any more.', 404);
  if (action === 'remove') { save({ list: list().filter(x => x.id !== r.id) }); return; }
  if (action === 'decline') { update(r.id, { state: 'declined', error: '' }); return; }
  if (action === 'available') { update(r.id, { state: 'available', error: '' }); return; }
  if (action !== 'approve') throw bad('That isn’t something to do with a request.');
  if (r.tmdb && hasSeerr()) { const got = await send(r); update(r.id, got); if (got.state === 'failed') throw bad(got.error); return; }
  update(r.id, { state: 'sent', error: '', checkedAt: Date.now() }); // (no Overseerr, or a title in words: the owner sees to it themselves)
}
/** How many wait for the owner. */
export const waiting = () => list().filter(r => r.state === 'waiting' || r.state === 'failed').length;
export function adminList() { refresh(); return shown(); }
