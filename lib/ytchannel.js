// A YouTube channel's page: its picture, banner and name, and its Videos, Shorts and Live lists, as youtube.com shows them to
// anyone. Asked signed out (a channel's page is the same for everybody, and the person's TV sign-in isn't taken for it), so
// nothing says who looks; each page kept a few minutes for whoever asks next. (Shapes seen 2026-12-22.)
import * as youtube from './youtube.js';

export const ID = /^UC[\w-]{22}$/;
export const TABS = { videos: ['Videos', 'EgZ2aWRlb3PyBgQKAjoA'], shorts: ['Shorts', 'EgZzaG9ydHPyBgUKA5oBAA%3D%3D'], live: ['Live', 'EgdzdHJlYW1z8gYECgJ6AA%3D%3D'] };
const GPIC = /^https:\/\/yt\d?\.(ggpht|googleusercontent)\.com\/[^\s"'<>]{1,900}$/;
const KEEP_MS = 5 * 60e3, MAX = 60;
const kept = new Map(); // '<channel>|<tab>' -> {at, value}

const find = (o, key, out = [], depth = 0) => {
  if (!o || typeof o !== 'object' || depth > 40) return out;
  for (const k in o) { if (k === key) out.push(o[k]); if (o[k] && typeof o[k] === 'object') find(o[k], key, out, depth + 1); }
  return out;
};
const str = (v, max) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** A video's own line under its title there: '32K views · 12h ago', '70 watching'. {<video id>: line, or null for one not on yet} */
export function linesOf(raw) {
  const out = new Map();
  for (const l of find(raw, 'lockupViewModel')) {
    if (!l || typeof l.contentId !== 'string') continue;
    if (/"text":"UPCOMING"|BADGE_STYLE_UPCOMING/.test(JSON.stringify(l.contentImage || {}))) { out.set(l.contentId, null); continue; }
    const parts = find(((l.metadata || {}).lockupMetadataViewModel || {}).metadata, 'metadataParts').flat();
    out.set(l.contentId, parts.map(p => { const t = str(((p || {}).text || {}).content, 60); return t && /PLAY_ARROW/.test(((p || {}).leadingIcon || {}).name || '') ? `${t} views` : t; }).filter(Boolean).join(' · '));
  }
  return out;
}

/** The head of a channel's page: {title, avatar, banner, handle, subs, about, tabs}. */
export function headOf(raw) {
  const meta = ((raw || {}).metadata || {}).channelMetadataRenderer || {}, h = ((((raw || {}).header || {}).pageHeaderRenderer || {}).content || {}).pageHeaderViewModel || {};
  const pic = ((meta.avatar || {}).thumbnails || []).slice(-1)[0], wide = find(h.banner, 'sources')[0] || [];
  const b = wide.find(x => x && x.width >= 1700) || wide[wide.length - 1];
  const parts = find(h.metadata, 'metadataParts').flat().map(p => (p || {}).text || {});
  // (Subscribers and videos come run together, "15.2M6.2K", an icon drawn between: only what stands before it is taken.)
  const n = parts.map(t => (Array.isArray(t.attachmentRuns) && t.attachmentRuns[0] && t.attachmentRuns[0].startIndex > 0 ? String(t.content || '').slice(0, t.attachmentRuns[0].startIndex) : String(t.content || '')))
    .map(s => (/^\s*([\d.,]+\s?[KMB]?)(\s+subscribers?)?\s*$/i.exec(s) || [])[1]).find(Boolean);
  const names = find(raw, 'tabRenderer').map(t => t && t.title);
  return {
    title: str(meta.title, 120), avatar: pic && GPIC.test(String(pic.url)) ? pic.url : '', banner: b && GPIC.test(String(b.url)) ? b.url : '',
    handle: str((parts.find(t => /^@/.test(String(t.content || ''))) || {}).content, 60), subs: n ? n.trim() : '', about: str(meta.description, 400),
    tabs: Object.keys(TABS).filter(k => names.includes(TABS[k][0])),
  };
}

function videosOf(raw, id, name, tab) {
  const lines = linesOf(raw);
  const all = youtube.extractVideos(raw, { limit: 60 }).filter(v => lines.get(v.id) !== null && !!v.short === (tab === 'shorts'))
    .map(v => ({ ...v, channel: v.short ? name : lines.get(v.id) || '', channelId: undefined })); // (its own page: the line says how many watched and when, not the channel's name again)
  // (The page holds several tokens, for its chips and its About panel too: the list's own stands last in the grid, and on a
  // later page last among what is added to it.)
  const rows = [...find(raw, 'richGridRenderer').map(g => (g || {}).contents), ...find(raw, 'appendContinuationItemsAction').map(a => (a || {}).continuationItems)].filter(Array.isArray).flat();
  const token = (find(rows.filter(x => x && x.continuationItemRenderer), 'continuationCommand')[0] || {}).token, next = typeof token === 'string' ? token : '';
  return { items: all.filter(v => !v.short), shorts: all.filter(v => v.short), next: next ? `C|${next}` : '' };
}

/** A tab of channel `id`: {id, title, …headOf, tab, items, shorts, next}; with `next`, only the next page's items. */
export async function channel(id, tab = 'videos', next = '') {
  if (!ID.test(String(id))) throw Object.assign(new Error('No such channel'), { status: 404 });
  if (next) {
    const token = String(next).replace(/^C\|/, '');
    if (token.length > 6000 || !/^[\w%=-]+$/.test(token)) throw Object.assign(new Error('Bad page token'), { status: 400 });
    return videosOf(await youtube.askSignedOut('/browse', { continuation: token }), id, '', tab === 'shorts' ? 'shorts' : 'videos');
  }
  const want = TABS[tab] ? tab : 'videos', key = `${id}|${want}`, k = kept.get(key);
  if (k && Date.now() - k.at < KEEP_MS) return k.value;
  const raw = await youtube.askSignedOut('/browse', { browseId: id, params: TABS[want][1] });
  const head = headOf(raw);
  if (!head.title) throw Object.assign(new Error('YouTube has no page for this channel'), { status: 404, code: 'YT_NO_CHANNEL' });
  youtube.keepAvatar(id, head.avatar);
  // (A channel without this tab answers with its first page instead: nothing of that is said to be the tab's.)
  const value = { ...head, id, tab: want, avatar: head.avatar ? `/api/src/youtube/img?ch=${id}` : '', ...(head.tabs.includes(want) ? videosOf(raw, id, head.title, want) : { items: [], shorts: [], next: '' }) };
  kept.set(key, { at: Date.now(), value });
  while (kept.size > MAX) kept.delete(kept.keys().next().value);
  return value;
}
