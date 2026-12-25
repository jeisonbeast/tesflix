// X's pages, read as TesFlix's Watch page draws them (lib/webvideo.js reader): video first, as X's own TV app is. The posts
// with a video on the page showing (its tab: For you, Following, a topic the person follows on X, which the page's chips
// pick), and its live broadcasts. A video's id is its post's video page (/<user>/status/<id>/video/1), which opens X's own
// viewer, the film handed to the vehicle's player as any service's is. Text-only posts and advertisements are left out.
//
// They are read from X's own answers as its page receives them (TAP_JS, put in the page before X's own scripts): each
// answer is a page of about 35 posts, with each video's length, its shape and its picture at full size. More are had as
// X's page has them, by going to its end, where X asks for the next page itself; nothing is asked of X that its page
// doesn't ask. Its answers, seen signed in on 2026-12-21: For you is HomeTimeline, Following HomeLatestTimeline (both on
// /home, the tab chosen in place), a topic its own page (/i/nhl: SportsProductLeagueMediaSeries), a search SearchTimeline;
// each post a Tweet (legacy: full_text, created_at, extended_entities.media[] with video_info and original_info; core.
// user_results the poster), an advertisement's entry named promoted-tweet-…. Going back to a tab X has already shown
// asks nothing again (the "Live on X" box beside them is an answer of its own, /i/api/fleets/v1/fleetline: broadcasts on now,
// from accounts the person doesn't follow too, asked for again every little while), so each tab's answers are kept, a first page starting them afresh and a next page (one with a
// cursor) adding to them. Without them (the tap not in place) what the page draws is read, scrolled through, as before.

// Put in X's page before its own scripts: keeps the posts with a video, or a live broadcast, out of each of its answers.
import * as xfiles from './xfiles.js';

export const TAP_JS = String.raw`(() => {
  if (window.__tfX) return;
  const X = window.__tfX = { runs: {}, n: 0, live: [] };
  const LIVE = /\/i\/api\/fleets\/v1\/fleetline/;
  const want = (u) => LIVE.test(String(u || '')) || /\/i\/api\/graphql\/[^/]+\/[A-Za-z]+/.test(String(u || ''));
  // The "Live on X" box: its broadcasts on now (a Space is sound alone, and one behind a subscription wouldn't play: left out).
  const box = (j) => ((j && j.threads) || []).map(t => (t && t.live_content && t.live_content.livevideo) || null)
    .filter(v => v && v.state === 'RUNNING' && !v.is_locked && /^[A-Za-z0-9]{6,40}$/.test(String(v.id || '')))
    .map(v => ({ k: 'l', href: '/i/broadcasts/' + v.id, name: v.user_display_name || v.username || '', text: v.status || '', art: v.image_url || '' }));
  const un = (r) => (r && r.__typename === 'TweetWithVisibilityResults' ? r.tweet : r);
  const posts = (j) => {
    const out = [], seen = new Set();
    const take = (r, ad) => {
      let t = un(r);
      if (!t || !t.legacy || ad) return;
      const rt = t.legacy.retweeted_status_result; if (rt && rt.result) t = un(rt.result); // (a repost: the post itself)
      if (!t || !t.legacy || seen.has(t.rest_id)) return;
      seen.add(t.rest_id);
      const u = ((t.core || {}).user_results || {}).result || {}, uc = u.core || {}, ul = u.legacy || {};
      const name = uc.name || ul.name || '', sn = uc.screen_name || ul.screen_name || '';
      const nt = (((t.note_tweet || {}).note_tweet_results || {}).result || {}).text;
      const text = String(nt || t.legacy.full_text || '').replace(/\s*https:\/\/t\.co\/\w+\s*$/, '').replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&'); // (X sends its words with these written as codes)
      // (A live broadcast: linked in the post's words, or only in its card, with none in its words.)
      const card = JSON.stringify(t.card || {});
      const bc = ((t.legacy.entities || {}).urls || []).map(x => /\/i\/broadcasts\/([A-Za-z0-9]{6,40})/.exec(String(x.expanded_url || ''))).find(Boolean)
        || /\/i\/broadcasts\/([A-Za-z0-9]{6,40})/.exec(card) || /"key":"broadcast_id","value":\{"string_value":"([A-Za-z0-9]{6,40})"/.exec(card);
      if (bc) { const pic = (/https:\/\/pbs\.twimg\.com\/[^"\\]+/.exec(card) || [''])[0]; out.push({ k: 'l', href: '/i/broadcasts/' + bc[1], name, text, art: pic }); return; }
      const m = ((t.legacy.extended_entities || {}).media || []).find(x => x.type === 'video');
      if (!m || !sn) return;
      const o = m.original_info || {}, vi = m.video_info || {};
      // (Its own file, as X lists them: the sharpest of 1080 lines at most, played straight from X: lib/xfiles.js.)
      const f = (vi.variants || []).filter(x => x && x.content_type === 'video/mp4' && /^https:\/\/video\.twimg\.com\//.test(String(x.url || '')))
        .map(x => ({ u: String(x.url), b: x.bitrate || 0, lines: +((/\/\d+x(\d+)\//.exec(String(x.url)) || [])[1] || 0) })).filter(x => x.lines <= 1080).sort((a, b) => b.b - a.b)[0];
      out.push({ k: 'v', href: '/' + sn + '/status/' + t.rest_id + '/video/1', name, text, art: m.media_url_https || '', w: o.width || 0, h: o.height || 0, secs: Math.round((vi.duration_millis || 0) / 1000), when: t.legacy.created_at || '', f: f ? f.u : '',
        // (What the player shows beside it, as X's app does: its counts, and whether this person has liked, reposted or
        // bookmarked it and follows who posted it.)
        sn, lk: t.legacy.favorite_count || 0, rp: t.legacy.retweet_count || 0, re: t.legacy.reply_count || 0, liked: !!t.legacy.favorited, rted: !!t.legacy.retweeted,
        saved: !!t.legacy.bookmarked, fol: !!(((u.relationship_perspectives || {}).following) || ul.following), av: ((u.avatar || {}).image_url) || ul.profile_image_url_https || '' });
    };
    const walk = (o, ad) => {
      if (!o || typeof o !== 'object') return;
      if (Array.isArray(o)) { for (const x of o) walk(x, ad); return; }
      const isAd = ad || /^promoted/.test(String(o.entryId || '')) || !!o.promotedMetadata || !!(o.itemContent && o.itemContent.promotedMetadata);
      if (o.tweet_results) { take(o.tweet_results.result, isAd); return; }
      for (const k in o) walk(o[k], isAd);
    };
    walk(j, false);
    return out;
  };
  const put = (u, j, body) => {
    try {
      if (LIVE.test(String(u))) { X.live = box(j); return; } // (all of them each time: one that ended is gone)
      const op = (/graphql\/[^/]+\/([A-Za-z]+)/.exec(String(u)) || [])[1] || '';
      const got = posts(j);
      if (!got.length) return;
      const key = op === 'HomeTimeline' ? 'home:0' : op === 'HomeLatestTimeline' ? 'home:1' : 'p:' + location.pathname + location.search;
      let more = false; try { more = /cursor/.test(decodeURIComponent(String(u)) + String(body || '')); } catch { more = /cursor/.test(String(u) + String(body || '')); }
      const run = X.runs[key];
      if (!more || !run) X.runs[key] = { at: Date.now(), posts: got };
      else { const have = new Set(run.posts.map(p => p.href)); run.posts.push(...got.filter(p => !have.has(p.href))); run.posts.splice(300); run.at = Date.now(); }
      X.n++;
    } catch {}
  };
  // X's viewer starts a video again when it ends (seen 2026-12-21: an 11 s clip back at 0:00 and playing): held at its end
  // instead, and said so (__tfOver, read by lib/webvideo.js), so the vehicle's player goes on to the next. A seek of the
  // person's own, anywhere but the start, lets it play again.
  document.addEventListener('ended', (e) => { const v = e.target; if (v && v.tagName === 'VIDEO') v.__tfOver = true; }, true);
  document.addEventListener('play', (e) => { const v = e.target; if (v && v.__tfOver) v.pause(); }, true);
  document.addEventListener('seeked', (e) => { const v = e.target; if (v && v.__tfOver && v.currentTime > 1) v.__tfOver = false; }, true);
  const f = window.fetch;
  if (f) window.fetch = async function (...a) {
    const r = await f.apply(this, a);
    try { const u = (a[0] && a[0].url) || a[0]; if (want(u)) r.clone().json().then(j => put(u, j, a[1] && a[1].body)).catch(() => {}); } catch {}
    return r;
  };
  const open = XMLHttpRequest.prototype.open, send = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (m, u, ...rest) { this.__tfU = String(u); return open.call(this, m, u, ...rest); };
  XMLHttpRequest.prototype.send = function (...a) {
    const body = a[0];
    if (want(this.__tfU)) this.addEventListener('load', () => { try { put(this.__tfU, JSON.parse(this.responseText), typeof body === 'string' ? body : ''); } catch {} });
    return send.apply(this, a);
  };
})()`;

// Whose account it is: the @name in X's side bar (its Profile link, else the account button at its foot). '' where there is none.
export const WHO_JS = String.raw`(() => {
  if (!/(^|\.)(x|twitter)\.com$/.test(location.hostname)) return '';
  const a = document.querySelector('a[data-testid="AppTabBar_Profile_Link"]'), b = document.querySelector('[data-testid="SideNav_AccountSwitcher_Button"]');
  const m = /^\/([A-Za-z0-9_]{1,15})$/.exec((a && a.getAttribute('href')) || '') || /@([A-Za-z0-9_]{1,15})/.exec((b && b.textContent) || '');
  return m ? '@' + m[1] : '';
})()`;

// The tab showing has X's own answer in (TAP_JS): lib/webvideo.js readRows reads it then.
const KEY = String.raw`(location.pathname === '/home' ? 'home:' + Math.max(0, [...document.querySelectorAll('[role="tab"]')].findIndex(t => t.getAttribute('aria-selected') === 'true')) : 'p:' + location.pathname + location.search)`;
export const ARRIVED_JS = String.raw`(() => { try { const X = window.__tfX; return !!(X && X.runs[${KEY}]); } catch { return false; } })()`;
// Run in X's viewer while a video plays: the videos it has lined up after it (its own answers on that page, TAP_JS), as READ_JS gives them.
export const MORE_JS = String.raw`(() => {
  try {
    const X = window.__tfX, at = 'p:' + location.pathname;
    const ps = X ? Object.keys(X.runs).filter(k => k.startsWith(at)).flatMap(k => X.runs[k].posts) : [];
    const clock = (s) => Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
    const me = (/\/status\/(\d+)/.exec(location.pathname) || [])[1];
    return JSON.stringify({ tapped: true, live: [], videos: ps.filter(p => p.k === 'v' && !p.href.includes('/status/' + me + '/')).map(p => ({ href: p.href, name: p.name, text: p.text, art: p.art, w: p.w, h: p.h, dur: p.secs > 0 && p.secs < 3600 ? clock(p.secs) : '', when: p.when })) });
  } catch { return null; }
})()`;

// Run in X's page: {live: [{href, name, text, art}], videos: [{href, name, text, art, dur, when, w, h}], tapped} as a JSON
// string. The tab showing's posts out of X's answers (TAP_JS), its end gone to until there are enough; else read off the page.
export const READ_JS = String.raw`(async () => {
  try {
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    const clock = (s) => (s >= 3600 ? Math.floor(s / 3600) + ':' + String(Math.floor(s / 60) % 60).padStart(2, '0') : Math.floor(s / 60)) + ':' + String(s % 60).padStart(2, '0');
    const X = window.__tfX;
    const key = () => location.pathname === '/home' ? 'home:' + Math.max(0, [...document.querySelectorAll('[role="tab"]')].findIndex(t => t.getAttribute('aria-selected') === 'true')) : 'p:' + location.pathname + location.search;
    const run = () => (X && X.runs[key()]) || null;
    if (X) {
      for (let i = 0; i < 60 && !run(); i++) await sleep(100); // (its first answer for the tab: often in already)
      const vids = () => (run() ? run().posts.filter(p => p.k === 'v').length : 0);
      // Its next pages: X asks for one as its page nears its end, kept there (looked at again every 0.2 s) until it has. Each
      // came in about 0.6 s, seen 2026-12-21; up to 4 s each, and 30 videos or four pages, whichever is first.
      for (let i = 0; i < 4 && run() && vids() < 30; i++) {
        const had = run().posts.length;
        for (let w = 0; w < 20 && run() && run().posts.length === had; w++) { scrollTo(0, document.documentElement.scrollHeight); await sleep(200); }
        if (!run() || run().posts.length === had) break;
      }
      scrollTo(0, 0);
      const r = run();
      if (r) {
        const ps = r.posts;
        return JSON.stringify({ tapped: true,
          live: [...(location.pathname === '/home' ? X.live : []), ...ps.filter(p => p.k === 'l')].slice(0, 20).map(({ href, name, text, art }) => ({ href, name, text, art })),
          videos: ps.filter(p => p.k === 'v').slice(0, 60).map(p => ({ href: p.href, name: p.name, text: p.text, art: p.art, w: p.w, h: p.h, dur: p.secs > 0 && p.secs < 86400 ? clock(p.secs) : '', when: p.when, f: p.f || '', secs: p.secs || 0, sn: p.sn, lk: p.lk, rp: p.rp, re: p.re, liked: p.liked, rted: p.rted, saved: p.saved, fol: p.fol, av: p.av })) });
      }
    }
    const videos = new Map(), live = new Map();
    const txt = (e) => String((e && e.innerText) || '').replace(/\s+/g, ' ').trim();
    const read = () => {
      for (const a of document.querySelectorAll('article[data-testid="tweet"]')) {
        if (a.querySelector('[data-testid="placementTracking"]') && /(^|\n)\s*(Ad|Promoted)\s*(\n|$)/.test(a.innerText || '')) continue;
        const un = a.querySelector('[data-testid="User-Name"]');
        const name = txt(un && (un.querySelector('a span') || un)).split('@')[0].trim();
        const text = txt(a.querySelector('[data-testid="tweetText"]'));
        const bc = a.querySelector('a[href*="/i/broadcasts/"]');
        if (bc) {
          const id = (/\/i\/broadcasts\/([A-Za-z0-9]{6,40})/.exec(bc.getAttribute('href') || '') || [])[1];
          const img = bc.querySelector('img');
          if (id && !live.has(id)) live.set(id, { href: '/i/broadcasts/' + id, name, text: text || txt(bc), art: img ? img.src : '' });
          continue;
        }
        const v = a.querySelector('[data-testid="videoPlayer"] video');
        const t = a.querySelector('a[href*="/status/"] time');
        const m = /^\/([A-Za-z0-9_]{1,15})\/status\/(\d{5,25})/.exec(t ? (t.closest('a').getAttribute('href') || '') : '');
        if (!v || !m || videos.has(m[2])) continue;
        const secs = Number.isFinite(v.duration) && v.duration > 0 && v.duration < 86400 ? Math.round(v.duration) : 0; // (known once X's player has loaded it)
        const dur = secs ? (secs >= 3600 ? Math.floor(secs / 3600) + ':' + String(Math.floor(secs / 60) % 60).padStart(2, '0') : Math.floor(secs / 60)) + ':' + String(secs % 60).padStart(2, '0')
          : [...a.querySelectorAll('[data-testid="videoPlayer"] *')].map(e => (e.childElementCount ? '' : String(e.textContent || '').trim())).find(s => /^\d{1,2}:\d{2}(:\d{2})?$/.test(s)) || '';
        videos.set(m[2], { href: '/' + m[1] + '/status/' + m[2] + '/video/1', name, text, art: v.poster || '', dur, when: t.getAttribute('datetime') || '' });
      }
    };
    read();
    for (let i = 0; i < 8 && videos.size < 30; i++) { scrollBy(0, innerHeight * 1.5); await new Promise(r => setTimeout(r, 700)); read(); }
    scrollTo(0, 0);
    return JSON.stringify({ live: [...live.values()].slice(0, 20), videos: [...videos.values()].slice(0, 40) });
  } catch { return null; }
})()`;

const CTRL = /[\u0000-\u001f\u200b-\u200f\u2066-\u2069]/g;
const str = (v, max) => (typeof v === 'string' ? v.replace(CTRL, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');
// A post's video page, or a live broadcast's.
const LINK = /^\/([A-Za-z0-9_]{1,15}\/status\/\d{5,25}\/video\/1|i\/broadcasts\/[A-Za-z0-9]{6,40})$/;
export const linkOf = (v) => (typeof v === 'string' && LINK.test(v) ? v : '');
// X's pictures come from its own picture server, a live broadcast's latest one from its video servers (its address signed: whole or not at all).
export const pic = (v) => {
  try {
    const u = new URL(String(v));
    if (u.protocol === 'https:' && /^prod-[a-z0-9-]{1,60}\.video\.pscp\.tv$/.test(u.hostname) && /^\/[\w/.-]{1,300}$/.test(u.pathname) && u.href.length <= 1000) return u.href;
    return u.protocol === 'https:' && u.hostname === 'pbs.twimg.com' && /^\/[\w/.-]{1,300}$/.test(u.pathname) ? u.href.slice(0, 600) : '';
  } catch { return ''; }
};
/** How long ago, as X says it: 40m, 5h, 2d. */
export function agoOf(when, now = Date.now()) {
  const t = Date.parse(String(when || ''));
  if (!Number.isFinite(t)) return '';
  const m = Math.max(0, Math.round((now - t) / 60e3));
  return m < 60 ? `${Math.max(1, m)}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
}

/** What READ_JS gave (a JSON string or the parsed object), checked and cut to size: {hero: [{id, title, about, art}],
 *  rows: [{title, shape, items: [{id, title, sub, art}]}]}, or null. `now` for the times said ("5h"). */
export function homeOf(raw, now = Date.now()) {
  try { if (typeof raw === 'string') raw = JSON.parse(raw); } catch { return null; }
  if (!raw || typeof raw !== 'object') return null;
  const seen = new Set();
  const one = (x, isLive) => {
    const id = linkOf(x && x.href), name = str(x && x.name, 60), text = str(x && x.text, 280);
    if (!id || seen.has(id) || (!name && !text)) return null;
    seen.add(id);
    const dur = typeof x.dur === 'string' && /^\d{1,2}:\d{2}(:\d{2})?$/.test(x.dur) ? x.dur : '';
    const sub = isLive ? name : [dur, name, agoOf(x.when, now)].filter(Boolean).join(' · ');
    const w = Number.isInteger(x.w) && x.w > 0 && x.w < 10000 ? x.w : 0, h = Number.isInteger(x.h) && x.h > 0 && x.h < 10000 ? x.h : 0;
    const title = text || `${name}’s video`, art = pic(x.art);
    // (A video whose own file X listed: kept for the player, which plays it straight from X: lib/xfiles.js.)
    const n = (v) => (Number.isInteger(v) && v >= 0 ? v : 0), sn = /^[A-Za-z0-9_]{1,15}$/.test(String(x.sn || '')) ? x.sn : (/^\/([A-Za-z0-9_]{1,15})\//.exec(id) || [])[1] || '';
    const file = !isLive && xfiles.keep(xfiles.postOf(id), { url: x.f, secs: Number(x.secs) || 0, w, h, title, name, art,
      x: { sn, likes: n(x.lk), reposts: n(x.rp), replies: n(x.re), liked: x.liked === true, reposted: x.rted === true, saved: x.saved === true, following: x.fol === true, avatar: pic(x.av) } });
    return { id, title, sub, art, name, text, w, h, ...(file ? { file: true } : {}), ...(isLive ? { live: true } : {}) };
  };
  const live = (Array.isArray(raw.live) ? raw.live : []).slice(0, 20).map(x => one(x, true)).filter(Boolean);
  const videos = (Array.isArray(raw.videos) ? raw.videos : []).slice(0, 40).map(x => one(x, false)).filter(Boolean);
  const rows = [
    live.length && { title: 'Live', shape: 'wide', items: live },
    videos.length && { title: 'Videos', shape: 'wide', items: videos },
  ].filter(Boolean).map(r => ({ ...r, items: r.items.map(({ id, title, sub, art, file, live: on, name }) => ({ id, title, sub, art, ...(file ? { file } : {}), ...(on ? { live: true, by: name } : {}) })) }));
  // The page's billboard: its live broadcasts with a picture, then its videos with a wide one big enough to fill it (a
  // picture X has only as big as the video, often a phone's, taller than wide, was stretched to fill it, 2026-12-21).
  // Read off the page, a picture's shape isn't known: taken as wide, as before. With none wide, its first video with a
  // picture, said to be tall (drawn whole, at its own shape, public/web.js).
  const wide = (x) => !x.w || !x.h || (x.w >= x.h * 1.3 && x.w >= 960);
  const leads = [...live.filter(x => x.art), ...videos.filter(x => x.art && wide(x))].slice(0, 5);
  const first = videos.find(x => x.art);
  const hero = leads.length ? leads.map(x => ({ id: x.id, title: x.name || x.title, about: x.text, art: x.art, ...(x.file ? { file: true } : {}), ...(x.live ? { live: true } : {}) }))
    : first ? [{ id: first.id, title: first.name || first.title, about: first.text, art: first.art, tall: true, ...(first.file ? { file: true } : {}) }] : [];
  return { hero, rows };
}

// Like, repost, bookmark or follow on X as the person, done in TesFlix's X tab on the post's own page by pressing X's own
// buttons (lib/webvideo.js act), as they would: nothing of X's is asked for any other way. `what`: like, unlike, repost,
// unrepost, save, unsave, follow, unfollow. Answers {liked, reposted, saved, following} as the page then shows, or {error}.
export const ACTS = ['like', 'unlike', 'repost', 'unrepost', 'save', 'unsave', 'follow', 'unfollow'];
export const actJs = (what) => String.raw`(async () => {
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const what = ${JSON.stringify(ACTS.includes(what) ? what : '')};
  const post = () => document.querySelector('article[tabindex="-1"]') || document.querySelector('article');
  const find = (sel, root) => (root || document).querySelector(sel);
  const until = async (fn, ms) => { for (let i = 0; i < ms / 100; i++) { const v = fn(); if (v) return v; await sleep(100); } return null; };
  const state = () => { const a = post(); return { liked: !!find('[data-testid="unlike"]', a), reposted: !!find('[data-testid="unretweet"]', a), saved: !!find('[data-testid="removeBookmark"]', a), following: !!find('[data-testid$="-unfollow"]') }; };
  try {
    if (!(await until(() => post() && (find('[data-testid="like"]', post()) || find('[data-testid="unlike"]', post())), 8000))) return JSON.stringify({ error: 'X didn’t show the post.' });
    const a = post();
    const press = async (sel, confirm) => { const b = find(sel, a) || (sel.includes('follow') ? find(sel) : null); if (!b) return; b.click(); if (confirm) { const c = await until(() => find(confirm), 3000); if (c) c.click(); } await sleep(600); };
    if (what === 'like') await press('[data-testid="like"]');
    if (what === 'unlike') await press('[data-testid="unlike"]');
    if (what === 'repost') await press('[data-testid="retweet"]', '[data-testid="retweetConfirm"]');
    if (what === 'unrepost') await press('[data-testid="unretweet"]', '[data-testid="unretweetConfirm"]');
    if (what === 'save') await press('[data-testid="bookmark"]');
    if (what === 'unsave') await press('[data-testid="removeBookmark"]');
    if (what === 'follow') await press('[data-testid$="-follow"]');
    if (what === 'unfollow') await press('[data-testid$="-unfollow"]', '[data-testid="confirmationSheetConfirm"]');
    return JSON.stringify(state());
  } catch (e) { return JSON.stringify({ error: 'X didn’t take that.' }); }
})()`;
