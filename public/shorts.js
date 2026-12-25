// YouTube's Shorts as its own app plays them (2026-12-21): no list first. The Shorts tab, or a Short tapped in a row,
// opens the player on one; a swipe up or down, the arrows beside it, the arrow keys, the steering wheel's next and
// previous, or its end move through the person's feed (lib/youtube.js shortsFeed), endless, the next two readied ahead.
// A Short never plays again by itself: at its end the next one starts. The player draws it (public/playback.js,
// #player.shorts); this keeps the run of them and where in it the one playing is. X's videos play the same way (`sk`
// 'xfile', public/web.js): a row's videos from the one tapped, X's own buttons beside it (public/playback.js renderX).
import { api, prefs } from './core.js';
import { enc, goTo } from './util.js';

// A Short, known as one: opened from a Shorts card or gone on to from one (kept for the tab's life, as before).
const KEY = 'tc-ytshorts';
const read = () => { try { const a = JSON.parse(sessionStorage.getItem(KEY) || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } };
export const isShort = (id) => read().includes(id);
export function markShort(id) { try { sessionStorage.setItem(KEY, JSON.stringify([...read().filter(x => x !== id), id].slice(-60))); } catch {} }

// The run: [{id, title, thumb, channel, rated}], `at` the one playing, `next` the feed's token for more ('' : from the
// feed's start, as after a row's Shorts; null: none left), `stepped` once one has been gone on to (a following screen
// isn't asked "Play where?" for each), `asking` the ask for more while it is on its way.
let run = null;
const RX = /^[\w-]{11}$/;
const item = (v) => ({ id: String(v.id), title: v.title || '', thumb: v.thumb || '', channel: v.channel || v.sub || '', rated: '', w: v.w || 0, h: v.h || 0 });

/** The run, as it is (null before any). */
export const shortsRun = () => run;
/** Whether the YouTube video `id` is the run's own, playing now as a Short. */
export const inShorts = (id, sk = 'youtube') => !!run && run.sk === sk && !!run.list[run.at] && run.list[run.at].id === String(id);
/** The run's Short `d` from the one playing (1 the next, -1 the one before), or null. */
export const shortAt = (d) => (run && run.list[run.at + d]) || null;

/** Begin a run at `at` of `list` and open it (`replace`: in the place of the page it opens from, as the Shorts tab is). */
export function playShorts(list, at = 0, next = '', replace = false, sk = 'youtube') {
  const keep = (list || []).filter(v => v && (sk === 'youtube' ? RX.test(String(v.id)) : /^\d{5,25}$/.test(String(v.id))));
  if (!keep.length) return false;
  run = { sk, list: keep.map(item), at: Math.max(0, Math.min(at, keep.length - 1)), next: sk === 'youtube' ? next : null, stepped: false, asking: null };
  open(replace);
  return true;
}
/** Whether there is one `d` from the one playing, or may be once more are asked for. */
export const canStep = (d) => !!shortAt(d) || (d > 0 && !!run && run.next !== null);
/** On to the next (1) or back to the one before (-1). False when there is none; at the run's end, more are asked for and
 *  it goes on once they come (`none`: none did). */
export function stepShorts(d, none = () => {}) {
  if (!run) return false;
  const at = run.at + d, r = run, from = run.at;
  if (!canStep(d)) return false;
  r.stepped = true;
  if (at >= r.list.length) { more().then(() => { if (run !== r || r.at !== from) return; if (r.list[at]) { r.at = at; open(true); } else none(); }); return true; }
  r.at = at;
  open(true);
  return true;
}
function open(replace) {
  const v = run.list[run.at];
  if (run.sk === 'youtube') { markShort(v.id); ahead(); } else aheadX();
  goTo(`#/play/${run.sk}/${enc(v.id)}`, replace);
}
// X's next two: the start of each fetched by the server, once this one has had a moment to start itself.
let aheadT = null;
function aheadX() {
  clearTimeout(aheadT);
  const r = run, at = run.at;
  aheadT = setTimeout(() => {
    if (run !== r || r.at !== at) return;
    const ids = [1, 2].map(shortAt).filter(Boolean).map(v => v.id);
    if (ids.length) api('/api/xfile/warm', { body: { ids } }).catch(() => {});
  }, 1500);
}
// The next two looked up on the server now, so each starts at once; and more of the feed asked for while three are left.
function ahead() {
  const ids = [1, 2].map(shortAt).filter(Boolean).map(v => v.id);
  if (ids.length) api('/api/yt/warm', { body: { ids, q: prefs().quality === 'auto' ? 1080 : Number(prefs().quality) } }).catch(() => {});
  if (run.list.length - run.at <= 3) more();
}
function more() {
  const r = run;
  if (!r || r.next === null) return Promise.resolve();
  return r.asking || (r.asking = askMore(r).finally(() => { r.asking = null; })); // (asked for already: the same answer waited for)
}
async function askMore(r) {
  try {
    const page = await api(`/api/yt/feed/shorts${r.next ? `?next=${enc(r.next)}` : ''}`);
    const have = new Set(r.list.map(v => v.id));
    r.list.push(...(page.shorts || []).filter(v => v && RX.test(String(v.id)) && !have.has(String(v.id))).map(item));
    r.next = page.next || null;
  } catch {}
}
/** Like, dislike or neither, for the Short playing ('like', 'dislike', ''): kept on the person's YouTube. */
export async function rateShort(rating) {
  const v = run && run.list[run.at];
  if (!v) return '';
  const was = v.rated, now = v.rated === rating ? '' : rating;
  v.rated = now;
  try { await api('/api/yt/rate', { body: { id: v.id, rating: now || 'none' } }); } catch (e) { v.rated = was; throw e; }
  return now;
}
