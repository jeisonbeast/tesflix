// X's videos played from their own files, not recorded off X's page in the server's Chrome (2026-12-21): sharper (up to
// 1080p, as X keeps them), quicker to start, seekable, and timed by the file itself. X lists each video's files in its own
// answers (lib/x-home.js TAP_JS); they are public (video.twimg.com answers with no sign-in, tried 2026-12-21), so nothing of
// the person's is sent. Kept here by post id as the person's X pages are read, for the player (lib/sources.js, kind 'xfile').
import * as who from './who.js';

const kept = new Map(); // '<person>|<post id>' -> {url, secs, w, h, title, name, art, at}
const MAX = 3000;
const keyOf = (id) => `${who.acct()}|${id}`; // (each person's own: it says what they liked, saved and follow)
export const FILE = /^https:\/\/video\.twimg\.com\/[\w/.-]{1,400}\.mp4(\?[\w=&.-]{0,200})?$/;

/** Keep a video's file: `id` its post's id, `v` {url, secs, w, h, title, name, art}. Anything not an X file is let go. */
export function keep(id, v) {
  const at = keyOf(id);
  if (!/^\d{5,25}$/.test(String(id)) || !v || !FILE.test(String(v.url || ''))) return false;
  kept.delete(at);
  kept.set(at, { url: String(v.url), secs: Number(v.secs) > 0 ? Number(v.secs) : 0, w: v.w || 0, h: v.h || 0, title: String(v.title || ''), name: String(v.name || ''), art: String(v.art || ''), x: v.x && typeof v.x === 'object' ? v.x : null, at: Date.now() });
  if (kept.size > MAX) kept.delete(kept.keys().next().value);
  return true;
}
/** The video kept for post `id`, or null. */
export const get = (id) => kept.get(keyOf(id)) || null;
/** The post id in a video's link (/<user>/status/<id>/video/1), or ''. */
export const postOf = (href) => (/^\/[A-Za-z0-9_]{1,15}\/status\/(\d{5,25})\/video\/1$/.exec(String(href || '')) || [])[1] || '';
