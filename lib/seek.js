// Moving a film about in a service's own player on the server, and reading where it is in it. Shared by the services
// played in the hidden browser: Disney+, HBO Max, … (lib/webvideo.js), Prime Video (lib/primeplay.js) and Apple TV
// (lib/appletv.js). Each says which of its page's videos is its player's; the rest is the same for all.
import { airOf, inputOf } from './netflix.js';

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const evalIn = async (it, expression) => { try { return (await it.cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.value; } catch { return null; } };

// Page scripts, made to see inside web components too (a page within the page: HBO Max's sign-in form, Disney+'s player).
export const DEEP = String.raw`const __all = (q) => { const out = []; const walk = (r) => { out.push(...r.querySelectorAll(q)); for (const e of r.querySelectorAll('*')) if (e.shadowRoot) walk(e.shadowRoot); }; walk(document); return out; };
  const __at = (x, y) => { let t = document.elementFromPoint(x, y); while (t && t.shadowRoot) { const n = t.shadowRoot.elementFromPoint(x, y); if (!n || n === t) break; t = n; } return t; };`;
export const deep = (js) => `(() => { ${DEEP} return ${js.split('document.querySelectorAll(').join('__all(').split('document.elementFromPoint(').join('__at(')
  .split("document.querySelector('label[for=").join("e.getRootNode().querySelector('label[for=").split("document.querySelector('h1, h2')").join("__all('h1, h2')[0]")}; })()`;

// Where the video `v` is in its film and how long the film is, in seconds: declares `t` and `dur` (dur 0: not known, as for a live channel),
// `end`, where the video itself ends by its own clock (0: it doesn't say), which grows while it is live (grown),
// and `from`, where the length was read: 'video', 'range', 'bar', 'labels' or ''. With `__ad` declared before it and true (an
// advert is showing: the video's own clock and length are then the advert's, Disney+'s 2026-12-12), only the player's own
// seek bar is believed, and where the film is isn't known from the video.
export const LENGTH = String.raw`const __isAd = typeof __ad !== 'undefined' && !!__ad;
  let t = v && !__isAd ? v.currentTime : 0, dur = v && !__isAd && isFinite(v.duration) && v.duration < 86400 ? v.duration : 0, from = dur ? 'video' : '', end = dur;
  // Streamed in pieces, a video may give its length only as the range it can be moved about in. Not where that range is
  // only what has loaded so far, growing as the film plays (Disney+'s video has no length; its range ended where its buffer did).
  if (!dur && !__isAd && v && v.seekable && v.seekable.length) { const s0 = v.seekable.start(0), s1 = v.seekable.end(v.seekable.length - 1), b1 = v.buffered && v.buffered.length ? v.buffered.end(v.buffered.length - 1) : 0; if (isFinite(s1) && s1 - s0 > 60 && s1 - s0 < 86400 && !(b1 >= s1 - 3)) { dur = s1 - s0; t = Math.max(0, t - s0); from = 'range'; end = s1; } }
  // The player's own seek bar, when the video doesn't know the film's length (streamed in pieces): its position and length in seconds, as it tells screen readers.
  if (!dur) { const s = [...document.querySelectorAll('[role=slider], [role=progressbar], input[type=range]')].map(e => ({ max: Number(e.getAttribute('aria-valuemax') || e.max), now: Number(e.getAttribute('aria-valuenow') || e.value) })).find(x => x.max > 100 && x.max < 86400 && x.now >= 0 && x.now <= x.max); if (s) { dur = s.max; t = s.now; from = 'bar'; } }
  // Its controls' time labels (shown while the mouse is over the player): the time left ("-1:58:21") or the whole length beside the time in.
  if (!dur && !__isAd) {
    const secs = (x) => { const p = x.replace('-', '').split(':').map(Number); return p.reduce((a, b) => a * 60 + b, 0); };
    const labels = [...document.querySelectorAll('span, div, time, p')].filter(e => !e.children.length && /^-?\d{1,2}:\d{2}(:\d{2})?$/.test((e.textContent || '').trim())).map(e => e.textContent.trim());
    const left = labels.find(x => x.startsWith('-')), nums = labels.filter(x => !x.startsWith('-')).map(secs);
    if (left && secs(left) > 0) dur = t + secs(left);
    else if (nums.length >= 2 && Math.max(...nums) > 60) dur = Math.max(...nums);
    if (dur) from = 'labels';
  }`;

// (A player's components are never swept for methods named "seek" and called blind: one may be a handler of something else
//  in the player. Only a command known by name for that service's player would be used, and none is known yet.)
// The player's own component, given the keyboard (its arrow keys move the film): the largest one on screen named for a player or its controls.
const FOCUS_PLAYER = deep(String.raw`(() => {
  const c = [...document.querySelectorAll('*')].filter(e => e.tagName.includes('-') && /player|controls/i.test(e.tagName)).map(e => ({ e, r: e.getBoundingClientRect() })).filter(x => x.r.width > 0).sort((a, b) => b.r.width * b.r.height - a.r.width * a.r.height)[0];
  if (!c) return null;
  if (!c.e.hasAttribute('tabindex')) c.e.setAttribute('tabindex', '-1');
  c.e.focus();
  return c.e.tagName.toLowerCase();
})()`);
// What is under the mouse at a few heights along the bottom of the player, where a seek bar sits (for the log when a move didn't take): each layer's name, and the two around it.
const UNDER_JS = deep(String.raw`(() => {
  const name = (e) => e ? e.tagName.toLowerCase() + (e.getAttribute('class') ? '.' + String(e.getAttribute('class')).split(/\s+/)[0].slice(0, 30) : '') + (e.getAttribute('aria-label') ? '[' + e.getAttribute('aria-label').slice(0, 25) + ']' : '') : null;
  const up = (e) => e.parentElement || (e.getRootNode() && e.getRootNode().host) || null;
  return JSON.stringify([0.8, 0.86, 0.92, 0.96].map(f => { const e = __at(innerWidth / 2, Math.round(innerHeight * f)); const p = e && up(e), g = p && up(p); return [f, name(e), name(p), name(g)]; }));
})()`);
// What a player shows that could move the film (for the log when a move didn't take): the bar SEEK_BAR chose, and every seek-like control on screen.
const SEEK_PROBE = deep(String.raw`(() => {
  const d = (e) => { const r = e.getBoundingClientRect(); return { tag: e.tagName.toLowerCase(), role: e.getAttribute('role'), cls: String(e.className && e.className.baseVal !== undefined ? e.className.baseVal : e.className || '').slice(0, 50), label: (e.getAttribute('aria-label') || '').slice(0, 30), now: e.getAttribute('aria-valuenow'), max: e.getAttribute('aria-valuemax'), r: [r.left, r.top, r.width, r.height].map(Math.round) }; };
  const seen = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const all = [...document.querySelectorAll('[role=slider], [role=progressbar], input[type=range], [aria-valuenow], [class*=progress i], [class*=seek i], [class*=scrub i], [class*=timeline i], [class*=slider i]')].filter(seen).slice(0, 12).map(d);
  const times = [...document.querySelectorAll('span, div, time, p')].filter(e => !e.children.length && seen(e) && /^-?\d{1,2}:\d{2}(:\d{2})?$/.test((e.textContent || '').trim())).slice(0, 4).map(e => ({ ...d(e), text: e.textContent.trim() }));
  const tags = [...new Set([...document.querySelectorAll('*')].map(e => e.tagName.toLowerCase()).filter(n => n.includes('-')))].slice(0, 25);
  return JSON.stringify({ size: [innerWidth, innerHeight], controls: all, times, customTags: tags, focus: document.activeElement ? document.activeElement.tagName.toLowerCase() : null });
})()`);
// The player's own seek bar (shown while the mouse is over it): the widest slider or progress bar across the screen; failing that, the gap between its two time labels on one row, which is where a seek bar always is.
// `root`: a page expression for the player itself, when the page has more than the player (only what is inside it counts; none without it).
const SEEK_BAR = (root = '') => deep(String.raw`(() => {
  const R = ${root || 'null'}; if (${root ? 'true' : 'false'} && !R) return null;
  const inR = (e) => !R || R.contains(e);
  // (A slider itself first: the box around Hulu's is wider than it, and a press along that box landed 22 s off, 2026-12-08.)
  const bars = [...document.querySelectorAll('[role=slider], [role=progressbar], input[type=range], [class*=progress i], [class*=seek i], [class*=scrub i], [class*=timeline i]')].filter(inR)
    .map(e => ({ r: e.getBoundingClientRect(), s: e.getAttribute('role') === 'slider' || e.type === 'range' })).filter(({ r }) => r.width > innerWidth * 0.4 && r.height > 2 && r.height < 60 && r.top > innerHeight * 0.5);
  bars.sort((a, b) => (b.s - a.s) || (b.r.width - a.r.width));
  if (bars[0]) { const r = bars[0].r; return JSON.stringify({ x: r.left, y: r.top, w: r.width, h: r.height, by: bars[0].s ? 'slider' : 'bar' }); }
  const labels = [...document.querySelectorAll('span, div, time, p')].filter(e => inR(e) && !e.children.length && /^-?\d{1,2}:\d{2}(:\d{2})?$/.test((e.textContent || '').trim())).map(e => e.getBoundingClientRect()).filter(r => r.width > 0);
  for (const a of labels) for (const b of labels) if (b.left - a.right > innerWidth * 0.3 && Math.abs((a.top + a.height / 2) - (b.top + b.height / 2)) < 20)
    return JSON.stringify({ x: a.right + 10, y: a.top, w: b.left - a.right - 20, h: a.height, by: 'labels' });
  return null;
})()`);
// Everything a player page offers about where the film is (for the log when its length can't be found): the video's own figures, seek bars, and time labels.
export const PLAYER_PROBE = deep(String.raw`(() => {
  const v = [...document.querySelectorAll('video')].filter(x => x.videoWidth)[0] || document.querySelectorAll('video')[0];
  const ranges = (r) => { const out = []; try { for (let i = 0; i < r.length; i++) out.push([Math.round(r.start(i)), Math.round(r.end(i))]); } catch {} return out; };
  const sliders = [...document.querySelectorAll('[role=slider], [role=progressbar], input[type=range], [aria-valuemax]')].slice(0, 8).map(e => ({ tag: e.tagName.toLowerCase(), label: (e.getAttribute('aria-label') || '').slice(0, 30), max: e.getAttribute('aria-valuemax'), now: e.getAttribute('aria-valuenow'), text: (e.getAttribute('aria-valuetext') || '').slice(0, 30) }));
  const times = [...document.querySelectorAll('span, div, time, p')].filter(e => !e.children.length && /^-?\d{1,2}:\d{2}(:\d{2})?$/.test((e.textContent || '').trim())).slice(0, 6).map(e => ({ tag: e.tagName.toLowerCase(), cls: String(e.className || '').slice(0, 40), text: e.textContent.trim() }));
  return JSON.stringify({ video: v ? { dur: v.duration, t: v.currentTime, seekable: ranges(v.seekable), buffered: ranges(v.buffered) } : null, sliders, times });
})()`);

/** The recorded picture held still (the page's last frame laid over it) while the player under it is worked on; `pointer-events: none` lets the mouse reach its controls. */
export async function holdStill(it) {
  try {
    const shot = await it.cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 80 });
    await evalIn(it, `(async () => { const i = document.createElement('img'); i.id = 'tc-still'; i.src = 'data:image/jpeg;base64,${shot.data}'; i.style.cssText = 'position:fixed;left:0;top:0;width:100vw;height:100vh;object-fit:fill;z-index:2147483647;pointer-events:none;background:#000'; await i.decode().catch(() => {}); document.documentElement.appendChild(i); await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); })()`);
  } catch {}
}
export const STILL_OFF = `document.getElementById('tc-still')?.remove()`;
/** The mouse put back in the middle of the picture: left over a control, Chrome draws that control's tooltip, and it is recorded. */
export const mouseAway = (it, size) => it.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(size.w / 2), y: Math.round(size.h / 2) }).catch(() => {});
// The page's tooltips taken away, and kept away as it adds more: Chrome draws one over whatever the mouse rests on, and the screen is
// recorded (HBO Max's video itself is titled with the show's name, which was seen mid-picture, 2026-12-07).
export const NO_TIPS = `(() => {
  // (Scrollbars kept out of the picture even while the staging is lifted for the player's menus.)
  if (!document.getElementById('tc-noscroll')) { const s = document.createElement('style'); s.id = 'tc-noscroll'; s.textContent = 'html, html * { scrollbar-width: none !important; } ::-webkit-scrollbar { display: none !important; }'; (document.head || document.documentElement).appendChild(s); }
  if (window.__tcNoTips) return true; window.__tcNoTips = true;
  const strip = (r) => { if (r.nodeType !== 1 && r !== document) return; if (r.removeAttribute && r.hasAttribute('title')) r.removeAttribute('title'); for (const e of r.querySelectorAll('[title]')) e.removeAttribute('title'); for (const t of r.querySelectorAll('svg title')) t.remove(); };
  strip(document);
  new MutationObserver((ms) => { for (const m of ms) { if (m.type === 'attributes') { if (m.target.hasAttribute && m.target.hasAttribute('title')) m.target.removeAttribute('title'); } else for (const n of m.addedNodes) strip(n); } })
    .observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['title'] });
  return true; })()`;

/** What WHERE said, checked: {has, playing, t, dur}. */
export function whereOf(raw) {
  let j = {}; try { j = JSON.parse(raw) || {}; } catch {}
  const n = (x) => (Number.isFinite(Number(x)) && Number(x) >= 0 ? Number(x) : 0);
  return { has: !!j.has, playing: !!j.playing, t: n(j.t), dur: n(j.dur), end: n(j.end), vt: n(j.vt), ended: !!j.ended };
}
/** Whether what plays is live though its player gives it a length: that length grows with the clock (lib/netflix.js airOf).
 *  Taken for a film, it had a bar that was always full, and a pause ended it (2026-12-25). `s`: a look with `end` and `vt`;
 *  `id`: the title's. Answers how far behind its live end it is, or null for a film. */
export function grown(it, id, s, at = Date.now()) {
  if (s.end > 0) it.grows = airOf(it.grows, { id, dur: s.end, at, edge: s.end - s.vt < 30 });
  return it.grows && it.grows.live && it.grows.id === id ? Math.max(0, (s.end || 0) - s.vt) : null;
}
/** Has the title that was on finished? A service's page says nothing of it: it stands at its end, closes its player, or
 *  plays a clip of something else, and all of that was recorded on as if it were the title (2026-12-25). `was`: what this
 *  answered last; `now`: a look, {id, t, dur, up (its player is up), ended (its video says so), live, ad (one is showing),
 *  ads (an advert is always told of, so a short video is not one), film (known to have no next episode), at (ms)}. `over`
 *  once it has lasted: OVER_MS, for a next episode to be counted down to and to load. Where adverts aren't told of, a short
 *  video may be a break in the title: it is waited out far longer, and only in the title's last tenth. */
const CLIP = 300, OVER_MS = 25e3, SOON_MS = 4000, BREAK_MS = 4 * 60e3;
export function endingOf(was, now) {
  if (now.live) return null;
  if (now.ad) return was ? { ...was, since: 0, over: false } : null;
  const up = !!now.up && now.dur > 0, on = { id: now.id, t: now.t, dur: now.dur, film: !!now.film, since: 0, over: false };
  if (!was || (up && was.id !== now.id)) return up ? on : null;
  const clip = up && was.dur > CLIP && now.dur < CLIP && now.dur < was.dur / 2;
  const stands = up && !clip && now.dur - now.t <= 3 && (now.ended || Math.abs(now.t - was.t) < 0.2);
  const done = clip ? was.t >= was.dur * (now.ads ? 0.8 : 0.9) : stands || ((!up || now.ended) && was.t >= was.dur * 0.9);
  if (!done) return up && !clip ? on : { ...was, since: 0, over: false };
  const since = was.since || now.at;
  return { ...was, since, over: was.over || now.at - since >= (clip ? (now.ads ? SOON_MS : BREAK_MS) : was.film ? SOON_MS : OVER_MS) };
}
/** A look at `it`'s tab every 2 s while it is recorded (`look()`, which keeps it.ending): `cut('over')` once its title has
 *  finished. Answers what stops it. */
export function endWatch(it, look, cut) {
  let busy = false;
  const t = setInterval(async () => {
    if (busy || !it.cdp || it.seeking) return;
    busy = true;
    try { await look(); if (it.ending && it.ending.over) { clearInterval(t); cut('over'); } } catch {} finally { busy = false; }
  }, 2000);
  t.unref();
  return () => clearInterval(t);
}
/** Is another look needed to tell (a live one is watched near its end; a film seldom is, so it isn't held up)? */
export const unsure = (it, s) => !!(it.grows && !s.live && s.dur > 0 && (it.grows.grew || (it.grows.looks < 2 && s.end - s.vt < 60)));

/** Seeking for one service's player. `video`: a page expression for its player's video (`prelude`: page code it needs first);
 *  `byPlayer`: moved only with its own controls (a jump by its time alone stalls it); `stageOn`/`stageOff`: what lays its
 *  picture over its controls while recorded, and puts them back; `size(it)`: the tab's screen; `where(it)`: its own
 *  reading of {has, playing, t, dur}, when it has one (else WHERE's, with the film's length kept once found). */
export function seeker({ name, video, prelude = '', byPlayer = false, stageOn = '', stageOff = '', size, where, root = '' }) {
  const onVideo = (js) => deep(`(() => { ${prelude} const v = (${video}) || null; if (!v) return false; ${js}; return true; })()`);
  const WHERE = deep(String.raw`(() => { ${prelude} const v = (${video}) || null;
  ${LENGTH}
  return JSON.stringify({ has: !!v && v.videoWidth > 0, playing: !!v && !v.paused && v.readyState >= 2, t, dur, end, vt: v ? v.currentTime : 0, ended: !!v && v.ended });
})()`);
  // A length read off the player's controls comes and goes with them: the first one found for this film is kept, so it never seems to change.
  const at = where || (async (it) => {
    const out = whereOf(await evalIn(it, WHERE));
    if (it.lenFor !== it.now) { it.lenFor = it.now; it.len = 0; }
    const behind = grown(it, it.now, out);
    if (!it.seeking) it.ending = endingOf(it.ending, { id: it.now, t: out.t, dur: out.dur || it.len, up: out.has, ended: out.ended, live: behind != null, at: Date.now() });
    if (behind != null) { it.len = 0; return { ...out, live: true, behind, dur: 0 }; }
    if (out.dur > 0 && !it.len) it.len = out.dur;
    if (it.len) out.dur = it.len;
    return out;
  });
  const keys = async (it, k) => { for (const [method, params] of inputOf({ t: 'key', k })) await it.cdp.send(method, params).catch(() => {}); };

  /** Where the film is, waiting a little for its length: a player says it a moment after its picture starts (a live channel never does).
   *  Waited for once a title: the mouse moved to find it brings the player's controls up on the recorded picture. */
  async function whereSoon(it) {
    let s = await at(it);
    if (it.lenTried === it.now && it.now) return s;
    it.lenTried = it.now;
    for (let i = 0; i < 15 && s.has && !s.live && !(s.dur > 0); i++) {
      await sleep(400);
      // A player shows its controls (its time labels among them) while the mouse moves over it: moved a little each look.
      if (i >= 3) await it.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(size(it).w / 2) + (i % 2 ? 12 : -12), y: Math.round(size(it).h / 2) }).catch(() => {});
      s = await at(it);
    }
    for (let i = 0; i < 3 && unsure(it, s); i++) { await sleep(600); s = await at(it); }
    if (s.has && !s.live && !(s.dur > 0)) console.warn(`${name} player: no film length found; the page offers ${String(await evalIn(it, PLAYER_PROBE)).slice(0, 1500)}`);
    return s;
  }

  /** Play or pause the film. Pausing ends the recording: Play asks for it again from there. Not a multi-view's tile's
   *  (`it.tile`): it goes on recording, and the paused picture is what the tile holds. */
  async function play(it, on) {
    if (!on && it.endFilm && !it.tile) it.endFilm();
    const now = await at(it);
    if (now.playing === on) return;
    if (!(await evalIn(it, onVideo(on ? 'v.play()' : 'v.pause()')))) await keys(it, ' ');
  }

  /** Move the film to `t` seconds: {t} where it went. */
  async function seek(it, t) {
    t = Math.max(0, Number(t) || 0);
    const t0 = Date.now();
    it.seeking = true;
    await evalIn(it, NO_TIPS);
    setTimeout(() => { it.seeking = false; }, 30000).unref(); // (cleared at its end; this only if it never got there)
    const how = [];
    // (landed: at the place, and, when it should be playing, moving on from there: a player moved under its feet can stand still at the right time, Prime Video's)
    const landed = async (moving) => {
      await sleep(700);
      const now = await at(it);
      if (!(Math.abs(now.t - t) < 8)) return { now, ok: false };
      if (!moving || !now.playing) return { now, ok: true };
      await sleep(1200);
      const later = await at(it), on = later.t > now.t + 0.3;
      if (!on) how.push(`stood still at ${Math.round(later.t)} s`);
      return { now: later, ok: on };
    };
    const start = await at(it);
    const back = t < start.t - 8;
    // The car keeps seeing the last frame meanwhile; pointer-events: none lets the mouse reach the player's controls beneath it.
    let frozen = false;
    const freeze = async () => { if (frozen || !it.filming) return; frozen = true; await holdStill(it); };
    // A failed move back leaves the film playing on from where it was until the seek bar takes over: stopped and frozen from the start.
    if (back) { if (start.playing) await evalIn(it, onVideo('v.pause()')); await freeze(); }
    let r = { now: start, ok: false };
    if (!(back && it.backByBar) && !byPlayer) {
      await evalIn(it, onVideo(`v.currentTime = ${t}`));
      r = await landed(!back);
      if (back && !r.ok) it.backByBar = true;
    }
    // While recorded, the picture may be drawn over the whole page (stageOn) and so lie over the player's own controls too: put back while they are used.
    const staged = !r.ok && it.filming && !!stageOff;
    if (!r.ok && it.filming) await freeze();
    if (staged) { await evalIn(it, stageOff); await sleep(300); }
    // A player that streams in pieces only takes a position it has already fetched (Disney+): moved with its own seek bar instead, as a person would.
    // (Not with a length short of the place: that length is another video's, and the bar's end ends the film, Hulu's, 2026-12-07.)
    if (!r.ok && r.now.dur > t) {
      const w = size(it).w, h = size(it).h;
      for (const x of [w / 2 - 12, w / 2 + 12]) await it.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(x), y: Math.round(h / 2) }).catch(() => {});
      await sleep(400);
      const shown = String(await evalIn(it, SEEK_PROBE)).slice(0, 1500); // (what the controls look like while they show, for the log)
      how.push(`under the mouse: ${await evalIn(it, UNDER_JS)}`);
      let bar = null; try { bar = JSON.parse(await evalIn(it, SEEK_BAR(root))); } catch {}
      how.push(`bar: ${bar ? JSON.stringify(bar) : 'none'}; with the controls up: ${shown}`);
      if (bar) {
        const x = Math.round(bar.x + bar.w * Math.min(0.999, t / r.now.dur)), y = Math.round(bar.y + bar.h / 2);
        for (const [method, params] of [...inputOf({ t: 'down', x, y }, size(it)), ...inputOf({ t: 'up', x, y }, size(it))]) await it.cdp.send(method, params).catch(() => {});
        r = await landed();
      }
    }
    if (!r.ok) { // (no seek bar to be had: its arrow keys, ten seconds each, as most players have, with the player given the keyboard first)
      how.push(`keys to: ${await evalIn(it, FOCUS_PLAYER)}`);
      const n = Math.max(-60, Math.min(60, Math.round((t - r.now.t) / 10)));
      for (let i = 0; i < Math.abs(n); i++) { await keys(it, n > 0 ? 'ArrowRight' : 'ArrowLeft'); await sleep(120); }
      if (n) r = await landed();
    }
    if (staged && it.cdp && it.filming) { await evalIn(it, stageOn); await sleep(250); }
    if (it.cdp) await mouseAway(it, size(it));
    if (back && start.playing && it.cdp) await evalIn(it, onVideo('v.play()'));
    if (frozen && it.cdp) await evalIn(it, STILL_OFF);
    if (!r.ok) console.warn(`${name} player: moving to ${Math.round(t)} s didn't take (it is at ${Math.round(r.now.t)} s of ${Math.round(r.now.dur)} s); tried ${how.join('; ')}`.slice(0, 3000));
    else if (Date.now() - t0 > 3000) console.warn(`${name} player: moving to ${Math.round(t)} s took ${Date.now() - t0} ms; ${how.length ? `tried ${how.join('; ')}` : 'by its time'}`.slice(0, 3000));
    it.seeking = false;
    return { t: r.now.t };
  }
  /** A live title asked for again after a pause: on from where it is now, as far behind its live end as it was at first
   *  (one begun from its start stays there). Not in a player that a jump by its time alone stalls: that one goes on from the pause. */
  async function backToLive(it, id, now) {
    if (!now.live) return;
    if (it.lateFor !== id) { it.lateFor = id; it.late = now.behind; return; }
    if (!byPlayer && now.behind > it.late + 15 && Math.abs(now.t - now.vt) < 2) await seek(it, now.vt + now.behind - it.late).catch(() => {});
  }
  return { where: at, whereSoon, play, seek, backToLive, WHERE };
}
