// Small helpers every page uses (the car app, the phone remote, sign-in, add-a-source).
export const $ = (id) => document.getElementById(id);
// Text into HTML, safely.
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const enc = encodeURIComponent;
// Pairing codes: 8 letters and numbers, shown as XXXX-XXXX.
export const clean = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
export const pretty = (c) => (c.length > 4 ? `${c.slice(0, 4)}-${c.slice(4)}` : c);
/** A phone page opened by typing its address, with no code in it: a field for the code on the vehicle's screen,
 *  placed before `el`. With all eight characters in, the page opens again as the QR code would have opened it. */
export function askCode(el) {
  const box = document.createElement('div');
  box.className = 'ph-group';
  box.style.cssText = 'align-self: stretch; max-width: 100%; margin: 8px 0;'; // (in a centred column it would take its field's own width)
  box.innerHTML = '<label class="ph-row"><span>Code on the vehicle</span><input class="code" id="code" placeholder="XXXX-XXXX" maxlength="9" autocomplete="off" autocapitalize="characters" spellcheck="false"></label>';
  el.before(box);
  const inp = box.querySelector('input');
  inp.addEventListener('input', () => { const c = clean(inp.value); inp.value = pretty(c); if (c.length === 8) { location.hash = `c=${c}`; location.reload(); } });
  inp.focus();
}
export const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// Skips add up: taps in a row (+30, −10, each button its own step) are counted, and the jump is made
// once, by their total, a moment after the last tap. The running total shows on the button last
// tapped (+90 s). `go(total)` makes the jump. Returns tap(button, step).
export function skipTally(go, wait = 600) {
  let total = 0, timer = null, shown = null;
  return (btn, d) => {
    total += d;
    clearTimeout(timer);
    if (btn) {
      let t = btn.querySelector(':scope > .skip-tally');
      if (!t) { t = document.createElement('span'); t.className = 'skip-tally'; t.setAttribute('aria-hidden', 'true'); btn.appendChild(t); }
      if (shown && shown !== t) shown.remove();
      shown = t;
      t.textContent = `${total > 0 ? '+' : total < 0 ? '−' : '±'}${Math.abs(total)} s`;
      t.classList.remove('pop'); void t.offsetWidth; t.classList.add('pop');
    }
    timer = setTimeout(() => {
      const n = total;
      total = 0;
      if (shown) { shown.remove(); shown = null; }
      if (n) go(n);
    }, wait);
  };
}

// Is this a PlayStation controller, by the name the browser gives it (054c is Sony's maker id)?
// (Sony's own pads are often just "Wireless Controller"; an Xbox one says Xbox first.)
export const isPsPad = (id) => /dualsense|dualshock|playstation|054c|^wireless controller/i.test(String(id || '').trim());

// Game quality on Auto (the choice when none of the three steps is forced) starts where the last game settled,
// drops a step when the connection can't keep up, and tries one step better next time
// after a game that ran 5 minutes without dropping. `was` is what the last game left:
// {level, dropped, good}.
export const GAME_STEPS = ['high', 'balanced', 'data'];
export function autoGameLevel(was) {
  const i = was ? GAME_STEPS.indexOf(was.level) : 0;
  if (i < 0) return GAME_STEPS[0];
  return GAME_STEPS[was && was.good && !was.dropped ? Math.max(0, i - 1) : i];
}

// The page policy allows no inline styles, so a size or color that comes from data
// (a progress bar's width, a person's color) is written as a data- attribute and
// applied here as the element arrives: data-w (width, %), data-bg, data-tint, data-dip.
const DYN = '[data-w],[data-bg],[data-tint],[data-dip]';
function paint(el) {
  const d = el.dataset;
  if (d.w != null) el.style.width = `${d.w}%`;
  if (d.bg) el.style.background = d.bg;
  if (d.tint) el.style.setProperty('--tint', d.tint);
  if (d.dip) el.style.setProperty('--dip', d.dip);
}
if (typeof document !== 'undefined' && typeof MutationObserver !== 'undefined') {
  new MutationObserver((list) => {
    for (const m of list) for (const n of m.addedNodes) {
      if (n.nodeType !== 1) continue;
      if (n.matches(DYN)) paint(n);
      for (const el of n.querySelectorAll(DYN)) paint(el);
    }
  }).observe(document.documentElement, { childList: true, subtree: true });
}

// ---- Where the app is ------------------------------------------------------------------------
// The address bar always shows the site alone. Which page is open ("#/play/plex/1": still
// written like the part of an address after #) is kept here and in the browser's history
// entry, so Back, Forward and a reload work as before. Pages hear a move as a "hashchange"
// event, the one they listened for when the page was in the address.
let where = '#/';
export const routeNow = () => where;
/** `take(hash)`: asked before every move; true, and it dealt with it itself (public/guest.js: a pick for everyone, not a player here). */
export const nav = { take: null };
const atPage = () => location.pathname + (CHOOSE ? location.search : ''); // (a guest's pages keep whom they are for, so a reload does too)
const moved = () => window.dispatchEvent(new Event('hashchange'));
/** Open a page (`replace`: in place of this one, so Back skips it). */
export function goTo(hash, replace = false) {
  const to = String(hash || '#/').startsWith('#') ? String(hash || '#/') : `#${hash}`;
  if (nav.take && nav.take(to)) return;
  if (to === where) return;
  where = to;
  try { history[replace ? 'replaceState' : 'pushState']({ r: where }, '', atPage()); } catch {}
  setTimeout(moved, 0); // (after whatever asked for the move has finished, as a real address change would be)
}
/** Called once by the car app as it starts. */
export function startRoutes() {
  // An address with a page in it (an old bookmark, a link opened in a new tab, the way back
  // from the full-screen hop) is opened, then tidied away; a reload carries on where it was.
  where = location.hash.startsWith('#/') ? location.hash : (history.state && history.state.r) || '#/';
  try { history.replaceState({ r: where }, '', location.pathname + location.search); } catch {}
  window.addEventListener('popstate', (e) => { const to = (e.state && e.state.r) || '#/'; if (to !== where) { where = to; moved(); } });
  // Someone typed or pasted a page into the address bar.
  window.addEventListener('hashchange', (e) => { if (!e.isTrusted || !location.hash) return; e.stopImmediatePropagation(); where = location.hash; try { history.replaceState({ r: where }, '', atPage()); } catch {} moved(); }, true);
  // Links are still written href="#/…"; a tap is taken here so the address doesn't change.
  document.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = e.target.closest && e.target.closest('a[href^="#"]');
    if (!a || a.target === '_blank') return;
    e.preventDefault();
    goTo(a.getAttribute('href'));
  });
}

// ---- The car's media buttons (steering wheel, the media card) -------------------------------
// A car can send "pause" for every press of its play/pause button, whatever is happening, so
// a pause that arrives while paused means play. Skipping a song can be followed by a stray
// pause, which is ignored for a second.
// ---- Counted as playing media, and the steering wheel ----
// TesFlix's sound goes through Web Audio, which browsers don't count as media playing, so the page
// never reached the system's media controls: a Tesla's own Now Playing card (Linux's MPRIS, from
// Chrome) and the steering wheel that drives it, or a computer's media keys. While video or music
// is up, a hidden audio element loops ten seconds of silence (Chrome ignores media shorter than
// about five), with TesFlix's title, picture and position (keepPosition, cardArt), and the
// presses come as media-session actions (mediaButtons).
// The element keeps playing while TesFlix is paused: the vehicle's card offers a web page only a
// stop button, and a page that has stopped or paused stops being the vehicle's source (the wheel's
// next press went to its own Spotify, 2026-12-03). So a stop or a pause toggles TesFlix, and the
// page stays the source. Chrome ends the session on a stop and pauses the element: it starts again.
// (A stream fed a very quiet tone, as another in-car app does, counts only while the page is
// audibly playing: on Windows' Chrome a paused page let go of it. A file doesn't.)
const keepers = new Set();
let keep = null, buttons = null, lastAction = 0, silence = '';
function silentWav() {
  if (silence) return silence;
  const rate = 8000, n = rate * 10, buf = new ArrayBuffer(44 + n * 2), d = new DataView(buf), w = (o, t) => [...t].forEach((c, i) => d.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF'); d.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt '); d.setUint32(16, 16, true); d.setUint16(20, 1, true); d.setUint16(22, 1, true);
  d.setUint32(24, rate, true); d.setUint32(28, rate * 2, true); d.setUint16(32, 2, true); d.setUint16(34, 16, true); w(36, 'data'); d.setUint32(40, n * 2, true);
  return (silence = URL.createObjectURL(new Blob([buf], { type: 'audio/wav' })));
}
let cardKey = '', cardGiven = false;
export function keepMedia(who, on) {
  if (on) keepers.add(who); else keepers.delete(who);
  if (keepers.size && !keep) { posAt = 0; keep = startKeep(); }
  else if (!keepers.size && keep) { keep.stop(); keep = null; cardKey = ''; try { navigator.mediaSession.metadata = null; navigator.mediaSession.playbackState = 'none'; } catch {} } // (nothing plays: nothing to show as playing)
}
/** Where the video or song is, for the vehicle's own Now Playing card (its progress bar), as a music site shows it. At most every few seconds. */
let posAt = 0;
export function keepPosition(duration, position) {
  if (!keepers.size || !(duration > 0) || Date.now() - posAt < 4000) return;
  posAt = Date.now();
  try { navigator.mediaSession.setPositionState({ duration, position: Math.max(0, Math.min(duration, position || 0)), playbackRate: 1 }); } catch {}
}
/** Nothing named on the card (a multi-view's, after a game had it). */
export function clearCard() { cardKey = ''; try { navigator.mediaSession.metadata = null; } catch {} }
/** Nothing with a length is on: the bar of what was before goes. */
export function noPosition() { posAt = 0; try { navigator.mediaSession.setPositionState(); } catch {} }
/** What the wheel's next and previous do just now, for a controller's bumpers (nav.js). */
export const pressMedia = (name) => { if (buttons && buttons[name]) buttons[name](); };
/** What's playing, for the system's media controls: `m` is { title, artist, album }, `pic` its picture
 * (TesFlix's own address or another site's). The vehicle's card fetches the picture itself, without
 * the sign-in, so TesFlix's own pictures go there as a copy the server keeps (lib/cardart.js). */
export function cardMeta(m, pic, spare) { // (`spare`: the picture to show where `pic` can't be had)
  if (!('mediaSession' in navigator) || typeof MediaMetadata === 'undefined') return;
  // `pics`: one address, or a list of {src, sizes, type} (several sizes of the same picture, each with its type).
  const set = (pics, sizes = '512x512', more = '') => { const artwork = !pics ? [] : typeof pics === 'string' ? [{ src: pics, sizes }] : pics; try { navigator.mediaSession.metadata = new MediaMetadata({ title: (m.title || '') + more, artist: m.artist || '', album: m.album || '', artwork }); } catch {} };
  // The picture is given ONCE for a title. It used to be given twice within a moment (the signed-in
  // address, then the public copy), and the vehicle's card showed a picture for an instant and then none,
  // for every source (2026-12-04; Windows' media controls took the same two in their stride). So the title
  // goes first with no picture, and the picture follows once, when its public address is known.
  // A YouTube video's picture is sent from YouTube's own address, as the sites whose cards do show send
  // theirs: if only these show in the vehicle, it is our address the card won't take, not the timing.
  const yt = pic && /^\/api\/src\/youtube\/img\?id=([\w-]{6,20})(?:&|$)/.exec(pic);
  // (YouTube's own page gives one picture, 320x180, cut to the video's shape. `mqdefault` is that shape; `default` and `hqdefault` are 4:3 with black bands above and below.)
  // The picture is fetched by the page BEFORE the card is told of it, so the card finds it ready. Chrome's own
  // sample page showed no picture in the vehicle on its first play after a reload and showed it on the next press
  // of its Play, the same picture then being in the browser's cache: the card takes what
  // is there when it is told, and does not come back for one that arrives late. Ours was never there in time,
  // each title's picture being new.
  // ONE naming for a title, with its picture in it. The vehicle's record (2026-12-05) showed each title named
  // four times: bare, with its picture, and both again a few seconds on when the player learnt more of it. The
  // card test's F, whose picture the card shows, names its title once, picture and all. So nothing is named
  // until the picture is in hand, and a second call for what is already named does nothing.
  const key = [m.title || '', m.artist || '', m.album || ''].join(String.fromCharCode(1));
  if (key === cardKey) return;
  cardKey = key;
  const same = () => cardKey === key;
  const bare = () => { if (same()) set(''); };
  const fetched = (list) => Promise.race([Promise.all(list.map(p => new Promise(r => { const i = new Image(); i.onload = i.onerror = r; i.src = p.src; }))), new Promise(r => setTimeout(r, 4000))]);
  const give = async (list) => {
    await fetched(list);
    if (!same()) return;
    set(list); cardGiven = true;
    // …and named AGAIN a second and a half on, with a title that reads the same and is not the same (a space of no
    // width at its end). The vehicle's card takes a title's picture when the title changes, and only one the browser
    // already has; at the first naming the browser has only begun to fetch it, and the card does not come back.
    // By the second it is there. Tried in the vehicle (docs/now-playing-card.md): this showed the
    // picture and paused nothing. A pause and a play showed it too, and sent the vehicle to another source when a
    // title followed another; naming the very same title twice, a second silence, a jump back to the start, and
    // the state or the silence paused alone showed nothing.
    setTimeout(() => { if (same()) set(list, '512x512', String.fromCharCode(8203)); }, 1500);
  };
  if (!pic) return bare();
  setTimeout(() => { if (same() && !cardGiven) bare(); }, 6000); // (no picture came: the title alone)
  cardGiven = false;
  if (yt) { give([{ src: `https://i.ytimg.com/vi/${yt[1]}/mqdefault.jpg`, sizes: '320x180', type: 'image/jpeg' }]); return; }
  const own = pic && (m.copy || /^\/api\/src\/[\w-]+\/img\?/.test(pic)); // (`copy`: a game's cover from its service, cut as a poster is)
  if (!own) { give([{ src: `${pic}${pic.includes('?') ? '&' : '?'}w=512&h=512`, sizes: '512x512' }]); return; }
  const made = (src) => fetch('/api/card-art', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ src, build: (new RegExp('/v/([^/]+)/').exec(import.meta.url) || [])[1] || '' }) }).then(r => r.ok ? r.json() : null);
  made(pic).then(j => (j && j.url) || !spare || spare === pic || !same() ? j : made(spare))
    .then(j => { if (!j || !j.url) return bare(); if (same()) return give(j.pics && j.pics.length ? j.pics.map(p => ({ src: location.origin + p.url, sizes: `${p.w}x${p.h}`, type: p.type })) : [{ src: location.origin + j.url, sizes: '512x512' }]); })
    .catch(() => bare());
}
/** Continue Watching across every source, most recent first: [{it, kind}] (kind: the source's).
 *  Each source's own order is kept (it is already latest first); the sources are woven together by when
 *  each item was last watched (`at`). One without a time (an episode that is next, not yet started) goes
 *  by the one before it; a source that gives no times at all comes last, in its own order. */
export function continueOrder(homes) {
  const out = [];
  let n = 0;
  for (const { s, h } of homes || []) {
    const list = (h && h.continue) || [];
    let prev = (list.find(i => i && i.at) || {}).at || 0;
    for (const it of list) { prev = it.at ? Math.min(it.at, prev || it.at) : prev; out.push({ it, kind: s && s.kind, at: prev, n: n++ }); }
  }
  return out.sort((a, b) => (b.at - a.at) || (a.n - b.n));
}
/** TesFlix is playing (true) or paused (false), for the browser's own state. */
export function keepPlaying(on) {
  try { if (keepers.size) navigator.mediaSession.playbackState = on ? 'playing' : 'paused'; } catch {}
}
function startKeep() {
  if (typeof Audio === 'undefined' || typeof Blob === 'undefined') return { stop() {} };
  let el = null, retry = null, stopping = false;
  const go = () => {
    if (!el || stopping) return;
    el.play().catch(() => { // (started without a tap, from a phone say, the browser may refuse: the next touch starts it)
      if (retry) return;
      retry = () => { retry = null; go(); };
      addEventListener('pointerdown', retry, { once: true, capture: true });
    });
  };
  try {
    el = new Audio(silentWav());
    el.loop = true;
    // On the page, as the players of the sites whose cards show in full are (YouTube Music's is a <video> in its page; ours was made in script and left off it).
    el.setAttribute('aria-hidden', 'true'); try { document.body.appendChild(el); } catch {}
    // Paused, and not by TesFlix: a stop (Chrome pauses it then), or the system taking the sound
    // (a call). Without a press just before, TesFlix pauses too. It starts again either way.
    // (Looked at a moment later: Chrome may pause it just before the stop itself arrives.)
    el.addEventListener('pause', () => {
      if (stopping) return;
      const at = Date.now();
      setTimeout(() => {
        if (stopping) return;
        if (lastAction < at - 800 && buttons && !buttons.own && !buttons.isPaused()) buttons.pause();
        go();
      }, 300);
    });
    go();
  } catch {}
  return { stop() {
    stopping = true;
    if (retry) removeEventListener('pointerdown', retry, true);
    try { if (el) { el.pause(); el.removeAttribute('src'); el.load(); el.remove(); } } catch {}
    el = null;
  } };
}

/** `h`: isPaused(), play(), pause(), and next() / prev() where there is a queue. */
export function mediaButtons(h) {
  buttons = h; // (also for the steering wheel's pause: startKeep above)
  if (!('mediaSession' in navigator)) return h;
  let skipped = 0;
  const on = (name, fn) => { try { navigator.mediaSession.setActionHandler(name, fn ? (d) => { lastAction = Date.now(); fn(d || {}); } : null); } catch {} };
  on('play', () => h.play());
  on('pause', () => {
    if (Date.now() - skipped < 1000) return;
    if (h.isPaused()) h.play(); else h.pause();
  });
  // The vehicle's Now Playing card has a stop button for a web page, not a pause: a toggle, as pause is.
  on('stop', () => { if (h.isPaused()) h.play(); else h.pause(); });
  on('nexttrack', h.next ? () => { skipped = Date.now(); h.next(); } : null);
  on('previoustrack', h.prev ? () => { skipped = Date.now(); h.prev(); } : null);
  // Moving through it (the system's own back, forward and scrub: a card's bar, a keyboard's keys), where what plays can be moved through.
  const can = h.seekTo && h.now;
  on('seekbackward', can ? (d) => h.seekTo(Math.max(0, h.now() - (d.seekOffset || 10))) : null);
  on('seekforward', can ? (d) => h.seekTo(h.now() + (d.seekOffset || 10)) : null);
  on('seekto', can ? (d) => { if (typeof d.seekTime === 'number' && isFinite(d.seekTime)) h.seekTo(Math.max(0, d.seekTime)); } : null);
  return h;
}

// ---- Full screen ---------------------------------------------------------------------------------------------------------
// The whole page (so the controls stay over the picture), by the Fullscreen API, with Safari's older names where it has only
// those (an iPad on an older iPadOS). Its buttons (the top bar's and the player's: public/app.js; a following screen's:
// follow.js; the watch-along page's: watch.js) show only where the browser can do it: an iPhone can't make a page full screen
// at all, so it has none. The vehicle's own browser has no working Fullscreen API: there full screen goes by YouTube's
// redirect instead (app.js teslaHop), and only the top bar and the player offer that.
// (The Tesla browser can look like plain Chrome on Linux, with no "Tesla" in it: desktop Linux counts too.)
// It is also what tells the vehicle from a screen with a keyboard of its own (a phone, a tablet, a computer), which signs in
// to a service on TesFlix's own form in the card rather than by a QR code (signin-form.js).
export const teslaBrowser = (ua) => /Tesla|QtCarBrowser/i.test(ua) || (/X11/.test(ua) && /Linux/.test(ua) && !/Android/i.test(ua));
export const isTesla = typeof navigator !== 'undefined' && teslaBrowser(String(navigator.userAgent || ''));
// A phone's width: the one breakpoint style.css uses for phones. Where the markup itself differs (the dock's Watch and Music
// sheet, the pins' fan, the billboard's one line), it is chosen by this, never by the browser's name.
export const PHONE_MQ = '(max-width: 640px)';
const phoneMq = typeof matchMedia === 'function' ? matchMedia(PHONE_MQ) : null;
export const onPhone = () => !!(phoneMq && phoneMq.matches);
/** Call `fn` whenever the screen becomes or stops being a phone's width. */
export const onPhoneChange = (fn) => { if (phoneMq) phoneMq.addEventListener('change', fn); };
// A phone either way up: a phone's width, or on its side a phone's height with a finger for a pointer (style.css's player
// rules for a phone, upright and on its side; follow.js's sound button). For what a phone goes without either way up.
export const ANY_PHONE_MQ = `${PHONE_MQ}, (max-height: 520px) and (pointer: coarse)`;
const anyPhoneMq = typeof matchMedia === 'function' ? matchMedia(ANY_PHONE_MQ) : null;
export const anyPhone = () => !!(anyPhoneMq && anyPhoneMq.matches);
export const onAnyPhoneChange = (fn) => { if (anyPhoneMq) anyPhoneMq.addEventListener('change', fn); };
export const fsEl = () => document.fullscreenElement || document.webkitFullscreenElement || null;
export function fsCan() {
  if (isTesla) return false;
  const d = document.documentElement;
  return !!((d.requestFullscreen && document.fullscreenEnabled !== false) || (d.webkitRequestFullscreen && document.webkitFullscreenEnabled !== false));
}
/** Into full screen, or out of it. `refused`: what to do when the browser says no (it says so only after a touch or a click). */
export function fsToggle(refused) {
  const d = document.documentElement;
  try {
    if (fsEl()) return Promise.resolve((document.exitFullscreen || document.webkitExitFullscreen).call(document)).catch(() => {});
    const p = d.requestFullscreen ? d.requestFullscreen({ navigationUI: 'hide' }) : d.webkitRequestFullscreen();
    return Promise.resolve(p).catch(() => refused && refused());
  } catch { if (refused) refused(); return Promise.resolve(); }
}
/** `fn` each time the page goes into full screen or out of it, by its button, Escape or the browser's own gesture. */
export function onFsChange(fn) { document.addEventListener('fullscreenchange', fn); document.addEventListener('webkitfullscreenchange', fn); }
// Its icon: four corners out, to go full screen; four corners in, to leave it.
export const FS_SVG = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"></path></svg>';
export const FS_EXIT_SVG = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"></path></svg>';
/** A full screen button as things are now: shown where it can work (`show`, else fsCan), its icon and name in or out. */
export function drawFsBtn(b, show = fsCan()) {
  if (!b) return;
  const on = !!fsEl();
  b.hidden = !show;
  b.classList.toggle('on', on);
  b.setAttribute('aria-label', on ? 'Exit full screen' : 'Full screen');
  if (b.dataset.fs !== String(on)) { b.dataset.fs = String(on); b.innerHTML = on ? FS_EXIT_SVG : FS_SVG; }
}

// Is a finger (or a mouse button) down on the page right now? Things that move by themselves
// (Home's billboard, the Games shelf) wait while one is, and only then: a tap doesn't hold them.
let fingerDown = false;
if (typeof addEventListener === 'function') { // (not when the tests load this file)
  addEventListener('pointerdown', () => { fingerDown = true; }, true);
  for (const up of ['pointerup', 'pointercancel', 'blur']) addEventListener(up, () => { fingerDown = false; }, true);
}
export const pressing = () => fingerDown;

// The music player's "Up next" list (music.js; a following screen's and a watch-along device's view of it: follow.js,
// watch.js): one row a song, its length after it, the one playing marked. Rows are one line each and all the same height
// (style.css .np-ql: five whole rows show), so the list rests on whole rows. `tag`: a row is a button where it can be tapped.
const songLen = (s) => { s = Math.max(0, Math.floor(s || 0)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = String(s % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`; };
export const queueRows = (queue, i, tag = 'div') => (queue || []).map((q, k) => `<${tag}${tag === 'button' ? ' type="button"' : ''} class="np-q${k === i ? ' on' : ''}" data-qi="${k}"><span>${esc(q.title)}</span><span class="d">${q.duration ? songLen(q.duration) : ''}</span></${tag}>`).join('');
/** The list moved so the song playing is on its top row (or as near as the end of the list lets it), a whole row at a time. */
export function queueTo(list, i) {
  const row = list && list.querySelector(`.np-q[data-qi="${Number(i)}"]`);
  if (!row) return;
  list.scrollTop = Math.min(row.offsetTop - list.firstElementChild.offsetTop, list.scrollHeight - list.clientHeight);
}

// ---- Levels: what a follower may do on its main screen (lib/remote.js REAR_LEVELS, lib/watch.js LEVELS) ----------------
// One colour each, the same on both screens: Watch grey, Control cyan, Choose green (style.css .lvl). A follower shows its
// own level as a chip first in its tools; the main screen shows each follower's initial ringed in its level's colour.
const LV_ICON = {
  watch: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z"></path><circle cx="12" cy="12" r="3"></circle></svg>',
  control: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 5v14l8-7z" fill="currentColor"></path><path d="M16 6v12M20 6v12"></path></svg>',
  choose: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h10M4 12h10M4 18h7"></path><path d="M18 14v6M15 17h6"></path></svg>',
  // (A phone remote's lower level, Up Next only: lib/remote.js PHONE_LEVELS. Grey, as the lowest of a scale is.)
  queue: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h10"></path></svg>',
};
export const LEVEL_NAME = { watch: 'Watch', control: 'Control', choose: 'Choose', queue: 'Queue' };
const lvOf = (l) => (LEVEL_NAME[l] ? l : 'watch');
/** A level's chip: its icon and name in its colour. */
export const levelChip = (l) => `<span class="lvl lvl-${lvOf(l)}">${LV_ICON[lvOf(l)]}${LEVEL_NAME[lvOf(l)]}</span>`;
/** One pulse of a chip, as its level changes (none with reduced motion: style.css). `cls` 'lvl-point': pulses for about
 * 3 s, as its main screen points at it ("which one is that?"). */
export function pulseChip(el, cls = 'lvl-pulse') { if (!el) return; el.classList.remove('lvl-pulse', 'lvl-point'); void el.offsetWidth; el.classList.add(cls); }
/** A follower's badge: its initial, and its number when its name has one ("iPad 2": "I2"), so two of a kind differ. */
export function badgeOf(name) {
  const n = String(name || '').trim(), m = /^(.*?\S)\s+(\d{1,2})$/.exec(n);
  return `${((m ? m[1] : n).slice(0, 1) || '?').toUpperCase()}${m ? m[2] : ''}`;
}
/** A follower's badge, ringed in its level's colour (greyed while its connection is away). */
export const ringedInitial = (name, l, off) => { const b = badgeOf(name); return `<span class="flw-i lvl-${lvOf(l)}${off ? ' off' : ''}${b.length > 1 ? ' n2' : ''}${b.length > 2 ? ' n3' : ''}" aria-hidden="true">${esc(b)}</span>`; };
/** A small segmented control of levels for a follower's row (every follower has all three, however it joined); `levels`:
 * another set (a phone remote's two: public/phones.js). */
export const levelSeg = (name, on, attrs, levels = ['watch', 'control', 'choose']) => `<div class="seg sm" role="radiogroup" aria-label="What ${esc(name)} may do">${levels.map(v =>`<button type="button" role="radio" aria-checked="${on === v}" class="${on === v ? 'on ' : ''}lv-${v}" data-level="${v}" ${attrs}>${LEVEL_NAME[v]}</button>`).join('')}</div>`;

// What each level allows, one line a level (checked against the server: lib/watch.js command, lib/remote.js AT and PHONE_QUEUE).
// The one place they are said: the pairing sheet, under its levels (public/phones.js), and a row's line as its level is set.
// "Also": each level has the one before it too.
export const LEVEL_SAY = { watch: 'Watches what plays here.', control: 'Also pauses, skips, seeks and stops.', choose: 'Also picks what plays.' };
/** A phone remote's two (lib/remote.js PHONE_LEVELS). */
export const PHONE_SAY = { queue: 'Adds to Up Next.', control: 'Also plays, pauses and skips.' };
/** The lines of `say`, in one place one over another (the longest sets its size, so nothing moves as it changes), `on`'s
 * shown (style.css .lv-say: the change a short fade). */
export const levelSays = (say, on, attrs = '') => `<span class="lv-say"${attrs}>${Object.entries(say).map(([v, t]) => `<span data-say="${v}"${v === on ? ' class="on"' : ' aria-hidden="true"'}>${esc(t)}</span>`).join('')}</span>`;
/** Another level's line, in `box`'s lines. */
export function showSay(box, v) {
  box.querySelectorAll('[data-say]').forEach(s => { const on = s.dataset.say === v; s.classList.toggle('on', on); if (on) s.removeAttribute('aria-hidden'); else s.setAttribute('aria-hidden', 'true'); });
}
// A row's level just set by a tap (the player's list of followers, Settings → Devices, the phones on the pairing sheet): its
// line opens under it (easing open), says what that level allows, and closes again after a few seconds, or as another row's
// level is set. Kept here, not in the row, so a list drawn again meanwhile (the server's answer) draws it as it is.
const SAID_MS = 6000;
let said = { key: '', level: '', at: 0, open: false, shows: '', was: '' }, saidTimer = null, saidFrame = 0;
const saidLive = (key) => !!key && said.key === key && Date.now() - said.at < SAID_MS;
// The next frame (the row drawn closed first, so it eases open): the row's lines open and say its level; any other closes.
function saidPass() {
  cancelAnimationFrame(saidFrame);
  saidFrame = requestAnimationFrame(() => { saidFrame = requestAnimationFrame(() => {
    const live = saidLive(said.key);
    document.querySelectorAll('.row-say').forEach(el => { const mine = live && el.dataset.said === said.key; el.classList.toggle('open', mine); if (mine) showSay(el, said.level); });
    Object.assign(said, { open: live, shows: said.level, was: '' });
  }); });
}
/** Row `key`'s level was set to `level` (a tap on it, the one chosen already too: it says what that one allows). */
export function levelSaid(key, level) {
  if (saidLive(key) && said.open) Object.assign(said, { level, at: Date.now() }); // (the same row again: its line stays, its words change)
  else said = { key, level, at: Date.now(), open: false, shows: level, was: said.open && saidLive(said.key) ? said.key : '' }; // (`was`: the row whose line closes)
  clearTimeout(saidTimer);
  saidTimer = setTimeout(() => { said.key = ''; document.querySelectorAll('.row-say.open').forEach(el => el.classList.remove('open')); }, SAID_MS);
  saidPass();
}
/** The line under row `key` (`say`: LEVEL_SAY or PHONE_SAY; `on`: the row's level; `cls`: where it sits). */
export const rowSay = (key, say, on, cls = '') => {
  const mine = saidLive(key) && said.open, closing = !!key && key === said.was;
  return `<div class="row-say${cls ? ` ${cls}` : ''}${mine || closing ? ' open' : ''}" data-said="${esc(key)}"><div>${levelSays(say, mine ? said.shows : on)}</div></div>`;
};

// A follower's main screen, its following screens and its watch-along devices, as one list (the player's menu, Settings →
// Devices). A device that is both (one browser, signed in and joined by code: lib/watch.js `screens`) is one row.
// screens: [{id, name, level, …}], devices: [{id, name, level, screens: [ids], …}]. Returns [{id, name, screen, device}].
export function followerRows(screens, devices) {
  const rows = (screens || []).map(s => ({ id: s.id, name: s.name, screen: s, device: null }));
  for (const d of devices || []) {
    const r = rows.find(x => x.screen && !x.device && (d.screens || []).includes(x.screen.id));
    if (r) r.device = d; else rows.push({ id: `w:${d.id}`, name: d.name, screen: null, device: d });
  }
  return rows;
}
/** A row's level: its screen's (the one with all three), else its device's. */
export const rowLevel = (r) => (r.screen ? r.screen.level : r.device ? r.device.level : 'watch');

// ---- A locked control explains itself ------------------------------------------------------------------------------
// A tap (or a drag) on a control the follower's level doesn't reach: a small card by it, "Tesla has the controls", which
// closes by itself or with the next tap. Under the control, or over it (`above`) where under would cover the bar.
let lockEl = null, lockTimer = null;
const LOCK_SVG = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2.5"></rect><path d="M8 11V8a4 4 0 0 1 8 0v3"></path></svg>';
export function lockCard(anchor, text, { above = false } = {}) {
  closeLockCard();
  if (!anchor || !anchor.getBoundingClientRect) return;
  const r = anchor.getBoundingClientRect();
  lockEl = document.createElement('div');
  lockEl.className = `lk-card glass${above ? ' up' : ''}`;
  lockEl.setAttribute('role', 'status');
  lockEl.innerHTML = `${LOCK_SVG}<span></span>`;
  lockEl.querySelector('span').textContent = text;
  document.body.appendChild(lockEl);
  const w = lockEl.offsetWidth, h = lockEl.offsetHeight;
  const x = Math.max(12, Math.min(innerWidth - w - 12, r.left + r.width / 2 - w / 2));
  const y = above ? Math.max(12, r.top - h - 16) : Math.min(innerHeight - h - 12, r.bottom + 16);
  lockEl.style.left = `${x}px`; lockEl.style.top = `${y}px`;
  lockEl.style.setProperty('--ax', `${Math.max(22, Math.min(w - 22, r.left + r.width / 2 - x))}px`); // (its point, at the control)
  clearTimeout(lockTimer);
  lockTimer = setTimeout(closeLockCard, 3500);
  setTimeout(() => addEventListener('pointerdown', closeOnTap, true), 0);
}
function closeOnTap(e) { if (lockEl && !lockEl.contains(e.target)) closeLockCard(); }
export function closeLockCard() { clearTimeout(lockTimer); removeEventListener('pointerdown', closeOnTap, true); if (lockEl) { lockEl.remove(); lockEl = null; } }
/** A film a service plays in the person's hidden Chrome (public/web.js): is it to be left on the server now? Its player
 *  closed (`hidden`) while no page of the service's is up to do it (`pageOwns`: its own loops leave it and draw the page
 *  again), or its player gone on to another source (`showing`: the source the player shows). Never while one is starting. */
export const filmLeft = ({ sk, hidden, showing, starting, pageOwns }) => !starting && (hidden ? !pageOwns : showing !== sk);
/** Watch service `sk`'s film from its start until it is left (filmLeft), wherever the screen is, and then `leave()` it. The
 *  service's page says the rest as functions: `watching()` (false once left, or another service's page took over), `starting()`,
 *  `pageOwns()` and `showing()` (the source the vehicle's player shows). Every one-player service started by id uses it
 *  (public/web.js, netflix.js, appletv.js): before, Netflix's and Apple TV's were left only from their own page. */
const closeWatch = new Map();
export function leaveOnClose(sk, { watching, starting, pageOwns, showing, leave }) {
  clearTimeout(closeWatch.get(sk));
  const poll = async () => {
    if (!watching()) return;
    if (filmLeft({ sk, hidden: !$('player') || $('player').hidden, showing: showing(), starting: starting(), pageOwns: pageOwns() })) { await leave(); return; }
    closeWatch.set(sk, setTimeout(poll, 300));
  };
  closeWatch.set(sk, setTimeout(poll, 300));
}

// A follower at Choose, browsing to choose for the main screen: a page opened with ?choose=watch (a device joined by code,
// public/watch.js) or ?choose=<its screen's id> (a signed-in following screen, public/follow.js). Every request it makes
// says so, and the server checks its level on each one (server.js, lib/remote.js CHOOSER).
export const CHOOSE = ((typeof location === 'undefined' ? null : new URLSearchParams(location.search).get('choose')) || '').slice(0, 64); // (a test loads this file with no page)
/** A request's address, saying who chooses (as it is, on any other page). */
export const chooseUrl = (p) => (CHOOSE ? `${p}${p.includes('?') ? '&' : '?'}choose=${encodeURIComponent(CHOOSE)}` : p);

/** The quality step a service's own picture of `w` by `h` is (a wide film by its width: 1280 by 534 is 720p). */
export const topStep = (w, h) => { const n = Math.max(Number(h) || 0, (Number(w) || 0) * 9 / 16); return n ? [480, 540, 720, 1080].find(s => s >= n * 0.95) || 1080 : 0; };
