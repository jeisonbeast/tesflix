// Watch along, on a tablet or phone (lib/watch.js on the server).
//
// Joining: the vehicle's code, in the address when its QR was scanned (/watch#c=…) or typed. The server gives this
// browser its own cookie, good only for what is below. Then the vehicle's picture, silent, in step with it, the way a
// following screen has it (public/follow.js): the same player in its following mode, the main screen's own stream from
// the server's splitter, the same clock. Its brightness and subtitles are its own. What it may do on the vehicle is its level, set with the
// code and changed on the vehicle (lib/watch.js): at Watch nothing (each play button wears a lock, and a tap says who has
// the controls); at Control play or pause, skip, seek and stop, for a film or music (a game stays the vehicle's); at
// Choose also Browse: the vehicle's own pages over the picture, to pick what plays for everyone (public/choose.js).
// Its sound, for headphones: one button, off on every fresh page until the person taps it (stage 3).
// A multi-view on the vehicle (`multi`): its tiles, as the vehicle has them, the tile heard heard (public/mvmirror.js), from
// its state as a device is told it (tiles' titles and times only); at Control a tap on another tile hears it for everyone.
// (follow.js itself is part of the vehicle's whole app, which this page doesn't load: its view is drawn here with the
// same markup and classes.)
import { FrameMeter, Player, aacPlayable, audioContext, filmShift, followPlace, movedOnFrom, setMasterVolume, soundCapable, soundLines, unlockAudio } from './player.js';
import { CaptionLayer, SubLoader } from './captions.js';
import { there, wireDoubleTap } from './dtap.js';
import { $, esc, enc, clean, pretty, drawFsBtn, fsCan, fsToggle, onFsChange, queueRows, queueTo, LEVEL_NAME, closeLockCard, levelChip, lockCard, pulseChip, ringedInitial, skipTally } from './util.js';
import { PAUSE_SVG, PLAY_SVG, fmt, pref, prefs, toast } from './core.js';
import { closeBrowse, openBrowse } from './choose.js';
import { openMirror } from './mvmirror.js';

const get = (path) => fetch(path, { credentials: 'same-origin', cache: 'no-store' });
const post = (path, body) => fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
const show = (which) => { for (const id of ['join', 'idle', 'wv']) $(id).hidden = id !== which; };
// The vehicle's picture of what plays, blurred behind the cards (as on the phone remote).
function backdrop(url) {
  const bg = $('rm-bg');
  if (!url) { bg.classList.remove('on'); return; }
  if (bg.dataset.src === url) return;
  bg.dataset.src = url;
  bg.onload = () => bg.classList.add('on');
  bg.onerror = () => bg.classList.remove('on');
  bg.src = url;
}

// ---- Joining -----------------------------------------------------------------------------------
let code = '';
async function showJoin(err) {
  closeEvents(); closePlayer(); closeMusicSound(); musicView(false); closeBrowse();
  soundOn = false; drawSound(); // (removed, or it left: joined again, its sound is off until tapped again)
  show('join');
  $('join-err').textContent = err || '';
  $('join-now').hidden = true; $('join-field').hidden = false; $('join-from').hidden = true; $('join-me').hidden = true;
  backdrop('');
  if (!code) return;
  // From the QR: what the vehicle is playing, and one button.
  const r = await get(`/api/watch/join/${enc(code)}?touch=${navigator.maxTouchPoints > 0 ? 1 : 0}`).catch(() => null);
  const j = r ? await r.json().catch(() => ({})) : {};
  if (!r || !r.ok) { code = ''; $('join-err').textContent = j.error || 'Can’t reach TesFlix. Try again.'; return; }
  $('join-field').hidden = true;
  $('join-now').hidden = false;
  $('join-title').textContent = j.title || 'Nothing playing';
  $('join-from').hidden = !j.name;
  if (j.name) $('join-from').innerHTML = `<span>From ${esc(j.name)}</span>${levelChip(j.level)}`;
  drawMe($('join-me'), j.as, j.level); // (the name it will have there: the vehicle's list shows it so)
  const art = j.art ? `/api/watch/join/${enc(code)}/art?k=${enc(j.key)}&w=480&h=270` : '';
  $('join-art').hidden = !art;
  $('join-art').onerror = () => { $('join-art').hidden = true; backdrop(''); }; // (a picture that doesn't come: none, never a broken one)
  if (art) { $('join-art').src = art; backdrop(art); }
}
$('join-code').addEventListener('input', () => { $('join-code').value = pretty(clean($('join-code').value)); });
$('join-form').onsubmit = async (e) => {
  e.preventDefault();
  const c = code || clean($('join-code').value);
  if (c.length < 8) { $('join-err').textContent = 'Enter the code shown on the vehicle.'; return; }
  // Full screen from this tap, where the browser allows it (not an iPhone, not the vehicle: util.js fsCan). Asked here, before
  // anything is awaited: some browsers allow it only in the tap itself. A refusal is quiet: the button in the tools remains.
  if (fsCan() && !(document.fullscreenElement || document.webkitFullscreenElement)) fsToggle();
  $('join-go').disabled = true;
  try {
    const r = await post(`/api/watch/join/${enc(c)}`, { touch: navigator.maxTouchPoints > 0 });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { code = ''; $('join-now').hidden = true; $('join-field').hidden = false; $('join-err').textContent = j.error || 'That didn’t work. Try again.'; return; }
    code = '';
    history.replaceState(null, '', location.pathname + location.search); // (the code is used: it leaves the address)
    start();
  } catch { $('join-err').textContent = 'Can’t reach TesFlix. Try again.'; }
  finally { $('join-go').disabled = false; }
};

// ---- What the vehicle plays ----------------------------------------------------------------------
let events = null, st = null;
function closeEvents() { if (events) { events.close(); events = null; } }
async function start() {
  const r = await get('/api/watch/session').catch(() => null);
  if (!r) { toast('Can’t reach TesFlix. Trying again…'); setTimeout(start, 5000); return; }
  if (!r.ok) return showJoin();
  syncClock(true); // (only now: before joining, the server's clock isn't this page's to ask)
  closeEvents();
  events = new EventSource('/api/watch/events');
  events.addEventListener('state', (e) => { try { setState(JSON.parse(e.data)); } catch {} });
  events.addEventListener('level', (e) => { try { setWatchLevel(JSON.parse(e.data)); } catch {} });
  events.addEventListener('point', (e) => { try { pointed(JSON.parse(e.data)); } catch {} });
  events.addEventListener('chosen', (e) => { try { chosen = { by: String(JSON.parse(e.data).by || ''), at: Date.now() }; } catch {} }); // (a follower picked what plays: said as it starts)
  events.addEventListener('kicked', () => { closeEvents(); showJoin('Removed on the vehicle. Scan a new code to watch again.'); });
  events.addEventListener('open', () => setOffline(false));
  // The browser tries again by itself after a drop ("Reconnecting" meanwhile, the chip kept); refused (removed, or the
  // server was away): look again.
  events.onerror = () => { setOffline(true); if (events && events.readyState === EventSource.CLOSED) { closeEvents(); setTimeout(start, 3000); } };
}

// ---- Its level on the vehicle ---------------------------------------------------------------------------------------
// From the server ('level': the level and the main screen's own name), at once and as the vehicle changes it: the chip
// first in the tools (and on the idle card), the play buttons and the bars open or locked. A change is said once.
let level = 'watch', mainName = 'Vehicle', myName = '', levelKnown = false, offline = false;
const may = () => level !== 'watch' && !offline;
const RANK = { watch: 0, control: 1, choose: 2 };
function setWatchLevel(d) {
  const was = level;
  level = d && LEVEL_NAME[d.level] ? d.level : 'watch';
  if (d && d.name) mainName = String(d.name);
  if (d && d.me) myName = String(d.me);
  if (level !== 'choose') closeBrowse(); // (Choose taken back while browsing: straight back to the picture, which says so)
  drawLevel();
  if (levelKnown && was !== level && !$('wv').hidden) {
    closeLockCard();
    pulseChip($('wv-lvl').querySelector('.lvl'));
    toast(level === 'watch' ? `${mainName} has the controls` : RANK[level] > RANK[was] ? `${mainName} gave you ${LEVEL_NAME[level]}` : `${mainName} set you to ${LEVEL_NAME[level]}`);
    showControls();
  }
  levelKnown = true;
}
function setOffline(on) { if (offline === on) return; offline = on; drawLevel(); if (on) showControls(true); }
function drawLevel() {
  $('wv').classList.toggle('locked', !may());
  $('wv-main').textContent = mainName;
  if ($('wv-lvl').dataset.l !== level) { $('wv-lvl').dataset.l = level; $('wv-lvl').innerHTML = levelChip(level); }
  $('idle-from').hidden = false;
  $('idle-from').innerHTML = `<span>${esc(mainName)}</span>${levelChip(level)}`;
  drawMe($('idle-me'), myName, level);
  $('wv-seek').disabled = !may();
  $('wm-seek').disabled = !may() || !(st && Number(st.duration) > 0);
  $('wv-browse').hidden = level !== 'choose'; $('idle-browse').hidden = level !== 'choose'; // (Browse: at Choose only)
  $('wv-reconn').hidden = !offline || $('wv').hidden;
}
// The name the vehicle knows this device by, with its badge as the vehicle's list shows it ("iPad 2", "I2"): on the join
// card and the idle card, so people in the vehicle can tell which tablet is which row. (Not in the tools while watching.)
function drawMe(el, name, l) {
  el.hidden = !name;
  if (!name) return;
  const html = `${ringedInitial(name, l)}<span>Shown there as <b>${esc(name)}</b></span>`;
  if (el.innerHTML !== html) el.innerHTML = html;
}
// The vehicle pointed at this device in its list ("which one is that?"): the chip pulses for about 3 s, and its name shows.
let pointTimer = null;
function pointed(d) {
  if (d && d.name) { myName = String(d.name); drawLevel(); }
  const watching = !$('wv').hidden;
  if (watching) { showControls(true); clearTimeout(pointTimer); pointTimer = setTimeout(() => showControls(), 3200); }
  pulseChip((watching ? $('wv-lvl') : $('idle-from')).querySelector('.lvl'), 'lvl-point');
  toast(`This is ${myName || 'this device'}`);
}
/** A command to the vehicle (the server checks the level again: lib/watch.js command). Refused: why, once. */
async function cmd(body) {
  try {
    const r = await post('/api/watch/cmd', body);
    if (r.ok) return true;
    const j = await r.json().catch(() => ({}));
    toast(j.error || 'That didn’t work. Try again.');
  } catch { toast('Can’t reach TesFlix. Try again.'); }
  return false;
}
const skipBy = (d) => cmd({ type: 'skip', d: Math.max(-600, Math.min(600, d)) });
const skip = skipTally(skipBy);
// A multi-view: a tap on a tile not heard, at Control, hears it for everyone (the vehicle does, and this device follows).
function hearTap(e) {
  const slot = mv.tileAt(e.clientX, e.clientY);
  if (slot == null || slot === mv.p.heard || !may()) return false;
  cmd({ type: 'hear', slot });
  showControls();
  return true;
}

let chosen = null;
function setState(s) {
  const was = st;
  st = s || { view: 'off' }; stAt = Date.now();
  // A follower's pick starting: who chose it, once (not this device's own: it is back on the picture of it).
  const c = chosen && Date.now() - chosen.at < 20e3 ? chosen : null;
  if (c && st.key && (!was || was.key !== st.key) && (st.view === 'player' || st.view === 'music')) { chosen = null; if (c.by !== myName) toast(`${c.by} chose ${st.title || 'something'}`); }
  setTimeout(drawLevel, 0); // (once the view below is shown)
  musicView(st.view === 'music' && !!st.title);
  if (st.view === 'music' && st.title) {
    closePlayer();
    show('wv');
    backdrop('');
    if (!was || was.view !== 'music') { blank(); showControls(true); }
    drawMusic();
    syncClock();
    musicSound(); drawSound(); // (its sound, while it is on: the song the vehicle plays now)
    return;
  }
  closeMusicSound();
  drawSound();
  if (st.view === 'player') {
    show('wv');
    backdrop('');
    render();
    if (!was || was.view !== 'player' || was.key !== st.key) { closePlayer(); blank(); subPick = undefined; subShown = null; subs.want(null); showControls(); }
    if (!fp && (st.state === 'playing' || st.state === 'paused' || st.multi)) open(); else if (fp && !mv) loadSubs(); // (once its picture plays: the server has its stream then, as on a following screen)
    syncClock();
    return;
  }
  closePlayer();
  show('idle');
  const has = (st.view === 'music' || st.view === 'game') && st.title;
  $('idle-h').hidden = !!has;
  $('idle-now').hidden = !has;
  $('idle-title').textContent = st.title || '';
  $('idle-sub').textContent = st.sub || '';
  const art = has && st.art ? `/api/watch/art?k=${enc(st.key)}&w=320&h=320` : '';
  $('idle-art').hidden = !art;
  if (art) $('idle-art').src = art;
  backdrop(art);
  // Nothing playing: what the vehicle plays next, its Up Next's titles (lib/watch.js viewOf: no ids, no pictures).
  const next = st.view === 'idle' && Array.isArray(st.upNext) ? st.upNext : [];
  $('idle-next').hidden = !next.length;
  $('idle-next-h').textContent = next.length > 1 ? `Up Next · ${next.length}` : 'Up Next';
  const list = $('idle-next-l'), shown = JSON.stringify(next); // (drawn again only when it changes: a list scrolled here stays put)
  if (list.dataset.k !== shown) { list.dataset.k = shown; list.innerHTML = next.map(q => `<li><b>${esc(q.title)}</b><span>${esc(q.sub || '')}</span></li>`).join(''); }
}

// ---- The server's clock (as public/follow.js: the quickest of five round trips) -----------------
let off = 0, offAt = 0, syncing = null, rtt = 0;
const serverNow = () => Date.now() + off;
function syncClock(force) {
  if (syncing || (!force && Date.now() - offAt < 60e3)) return syncing || Promise.resolve();
  offAt = Date.now();
  return (syncing = (async () => {
    let best = Infinity, o = off;
    for (let i = 0; i < 5; i++) {
      const t0 = Date.now();
      try { const r = await get('/api/watch/clock').then(x => x.json()); const t1 = Date.now(); if (Number.isFinite(r.now) && t1 - t0 < best) { best = t1 - t0; o = r.now - (t0 + t1) / 2; } } catch {}
    }
    if (best < Infinity) { off = o; rtt = best; }
  })().finally(() => { syncing = null; }));
}
// Where the front is now, on its stream's own clock (player.js followPlace).
const frontAt = () => followPlace(st && st.sync, serverNow());

// ---- The picture ---------------------------------------------------------------------------------
let fp = null, mv = null, retryTimer = null, hideTimer = null, subPick, subShown = null; // (mv: a multi-view's mirror, whose player is fp)
const captions = new CaptionLayer($('wv-captions')), subs = new SubLoader(captions);
function closePlayer() { clearTimeout(retryTimer); if (mv) { mv.close(); mv = null; fp = null; } if (fp) { fp.destroy(); fp = null; } meter.watch(null); }
function blank() { const c = $('wv-screen'); try { const x = c.getContext('2d', { alpha: false, desynchronized: true }); x.fillStyle = '#000'; x.fillRect(0, 0, c.width, c.height); } catch {} } // (the players' own settings: public/player.js)
function open() {
  closePlayer();
  const at = frontAt();
  if (!at) return; // (once the vehicle says where it is)
  const urlFor = (t) => `/api/watch/mirror?t=${Math.max(0, t).toFixed(3)}`, movedOn = movedOnFrom(st.key, () => (st && st.view === 'player' ? st.key : ''));
  // A multi-view: its tiles from its sheet, laid out as the vehicle has them (its small ones clear of this page's buttons).
  if (st.multi) {
    mv = openMirror({ canvas: $('wv-screen'), box: $('wv'), urlFor, stateUrl: '/api/watch/view', follow: frontAt, movedOn, keepOf: () => [...$('wv').querySelectorAll('.p-close, .p-tools, .transport, .vbright, .wa-sound')] });
    mv.onChange = () => { if (mv && st) render(); };
  }
  const me = fp = mv ? mv.p : new Player($('wv-screen'), urlFor, { silent: true, follow: frontAt, movedOn });
  // (Its sound is in this same stream, kept undecoded until the sound is on; on from an earlier title, this one starts with it.)
  if (soundOn) me.sound(true);
  me.addEventListener('info', () => { if (fp === me) drawSound(); });
  // (The vehicle moved to a stream this one can't carry on from, or this device fell behind what the server keeps: start again where the vehicle is.)
  me.addEventListener('state', (e) => {
    if (fp !== me) return;
    if (e.detail.state === 'error' || e.detail.state === 'ended') retryTimer = setTimeout(() => { if (fp === me && st && st.view === 'player') open(); }, 1500);
    if (e.detail.state === 'playing') showControls(); else if (e.detail.state === 'paused') showControls(true);
  });
  me.addEventListener('stall', () => { if (fp === me) post('/api/watch/cmd', { type: 'dry' }).catch(() => {}); }); // (the main screen sees to it that there is more in hand: player.js holdBack)
  me.open(at.t);
  if (!mv) loadSubs();
}

// ---- Music on the vehicle --------------------------------------------------------------------------
// Its Now Playing, drawn as a following screen draws it (public/follow.js drawMusic, the same markup and classes): the cover,
// the song, artist and album, its place (moved on from the vehicle's last report on the server's clock), and Up next with
// the song playing on its top row. Its controls are the vehicle's (dimmed at Watch); its sound, the sound button's (below).
// The vehicle's Now Playing rules in style.css are for the vehicle's own pages (`body:not(.rm)`): while it shows, this page
// leaves the phone remote's look (`rm`) it has for its cards.
let stAt = 0, queueShown = '';
function musicView(on) {
  document.body.classList.toggle('rm', !on);
  $('wv').classList.toggle('f-music', on);
  $('wm').hidden = !on;
  if (!on) queueShown = '';
}
function drawMusic() {
  const art = st.art ? `/api/watch/art?k=${enc(st.key)}&w=720&h=720` : '';
  if ($('wm-cover').getAttribute('src') !== art) {
    $('wm-cover').hidden = !art; $('wm-bg').hidden = !art;
    if (art) { $('wm-cover').src = art; $('wm-bg').src = `/api/watch/art?k=${enc(st.key)}&w=300&h=300`; } else { $('wm-cover').removeAttribute('src'); $('wm-bg').removeAttribute('src'); }
  }
  $('wm-title').textContent = st.title || '';
  $('wm-sub').textContent = [st.sub, st.album && st.album !== st.sub ? st.album : ''].filter(Boolean).join(' · ');
  const playing = st.state === 'playing';
  $('wm-play').innerHTML = playing ? M_PAUSE : M_PLAY;
  $('wm-play').setAttribute('aria-label', playing ? 'Pause' : 'Play');
  const queue = Array.isArray(st.queue) ? st.queue : [], i = Number.isInteger(st.i) ? st.i : -1;
  const key = JSON.stringify([i, queue.map(x => [x.title, x.duration])]);
  $('wm-q').hidden = queue.length < 2;
  if (key !== queueShown) { queueShown = key; $('wm-ql').innerHTML = queueRows(queue, i); queueTo($('wm-ql'), i); }
  tickMusic();
}
function tickMusic() {
  const d = Number(st.duration) || 0, since = st.state !== 'playing' ? 0 : st.at ? (serverNow() - st.at) / 1000 : (Date.now() - stAt) / 1000;
  const t = Math.max(0, Math.min(d || Infinity, (Number(st.time) || 0) + Math.max(0, since)));
  const pct = d ? Math.max(0, Math.min(100, t / d * 100)) : 0;
  if (mseeking) return;
  $('wm-seek').value = String(Math.round(pct * 10)); $('wm-seek').style.setProperty('--pct', `${pct}%`);
  $('wm-time').textContent = fmt(t); $('wm-dur').textContent = d ? `−${fmt(Math.max(0, d - t))}` : '';
}
const M_PLAY = '<svg width="34" height="34" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4.5v15l12.5-7.5z"></path></svg>';
const M_PAUSE = '<svg width="34" height="34" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6 4.5h4.2v15H6zM13.8 4.5H18v15h-4.2z"></path></svg>';

function render() {
  const h = mv && mv.heardTile(); // (a multi-view: its tile heard, as this device has it already)
  $('wv-title').textContent = (h ? h.title : st.title) || '';
  $('wv-sub').textContent = h ? '' : st.sub || '';
  $('wv').classList.toggle('f-multi', !!mv);
  $('wv').classList.toggle('f-live', h ? !!h.live : !!st.live);
  const playing = st.state === 'playing';
  $('wv-play').innerHTML = playing ? PAUSE_SVG : PLAY_SVG;
  $('wv-play').setAttribute('aria-label', playing ? 'Pause' : 'Play');
}
const SHOW_STATS = /[?&]stats=1(&|$)/.test(location.search) || !!prefs().details, meter = new FrameMeter();
// The time, the bar and the subtitles, as the picture goes.
setInterval(() => {
  if ($('wv').hidden || !st) return;
  if (st.view === 'music') return tickMusic();
  // (The film's time: the stream's, moved by the vehicle's seeks, player.js filmShift. A multi-view: the tile heard's own.)
  const h = mv && mv.heardTile(), live = h ? !!h.live : !!st.live;
  const t = h ? mv.heardTime() || 0 : fp && !mv ? fp.currentTime + filmShift(st) : 0, d = h ? h.duration || 0 : !mv && st.duration || 0;
  if (!seeking) {
    $('wv-time').textContent = live ? 'Live' : fmt(t);
    $('wv-dur').textContent = d && !live ? `−${fmt(Math.max(0, d - t))}` : '';
    const pct = d ? Math.max(0, Math.min(100, t / d * 100)) : 0;
    $('wv-seek').value = String(Math.round(pct * 10)); $('wv-seek').style.setProperty('--pct', `${pct}%`);
  }
  $('wv-spinner').hidden = !(fp && fp.state === 'buffering');
  subs.tick(fp && !mv ? t : -1);
  // Playback details: /watch?stats=1 (or this browser's own "details" setting). How far from the vehicle, how evenly the
  // pictures come (player.js FrameMeter): what to read off when the picture seems behind or uneven.
  const el = $('wv-stats'), on = SHOW_STATS && fp && fp.state === 'playing' && frontAt();
  el.hidden = !on;
  meter.watch(SHOW_STATS ? fp : null);
  if (on) el.textContent = meter.text(Math.round((fp.currentTime - frontAt().t) * 1000), rtt).replace('the main screen', 'the vehicle') + `\n${soundLines(fp)}`;
}, 250);

function showControls(stay) {
  $('wv-controls').classList.remove('hide');
  $('wv').classList.remove('osd-hidden');
  clearTimeout(hideTimer);
  if (!stay && fp && fp.state === 'playing' && $('wv-menu').hidden && $('wv-hint').hidden) hideTimer = setTimeout(hideControls, 3500);
}
function hideControls() { $('wv-controls').classList.add('hide'); $('wv').classList.add('osd-hidden'); $('wv-menu').hidden = true; }

// (A mouse moving over the picture brings the controls back, as a tap does; its pointer leaves with them: .osd-hidden.)
{ let mouseAt = 0; $('wv').addEventListener('pointermove', (e) => { if (e.pointerType !== 'mouse' || (!e.movementX && !e.movementY) || performance.now() - mouseAt < 250) return; mouseAt = performance.now(); showControls(); }); }
$('wv').addEventListener('click', (e) => {
  const b = e.target.closest('[data-f]');
  if (!b && mv && $('wv-menu').hidden && hearTap(e)) return;
  if (!b) { if (!$('wv-menu').hidden) return closeMenu(); return $('wv-controls').classList.contains('hide') ? showControls() : hideControls(); }
  e.stopPropagation();
  const f = b.dataset.f;
  if (f === 'close') return openMenu('close');
  if (f === 'cc') return $('wv-menu').hidden || $('wv-menu').dataset.kind !== 'cc' ? openMenu('cc') : closeMenu();
  if (f === 'fs') return fullScreen();
  if (f === 'browse') return browse();
  if (f === 'bright') return; // (the slider: its own touches, below)
  if (f === 'sound') { setSound(!soundOn); return showControls(); } // (this device's own, at any level)
  if (f === 'seekbar' || f === 'mseekbar') return; // (the bar: dragged, it seeks; locked, its card comes as it is touched, below)
  if (!may()) { lockCard(b, `${mainName} has the controls`); return showControls(true); } // (a card by the button: nothing is sent)
  if (f === 'play') cmd({ type: 'toggle' });
  else if (f === 'rew' || f === 'fwd') skip(b, f === 'rew' ? -10 : 30); // (skips add up: util.js)
  else if (f === 'mprev' || f === 'mtoggle' || f === 'mnext') cmd({ type: f });
  showControls();
});
// A double tap on the picture's left or right third skips 10 s a tap, as the vehicle's player does (dtap.js); at Watch,
// the card that says who has the controls, by the skip button of that side.
wireDoubleTap($('wv'), {
  pic: () => $('wv-screen'),
  can: () => may() && !!fp && !mv && there($('wv').querySelector('[data-f="rew"]')) && $('wv-menu').hidden,
  shown: () => !$('wv-controls').classList.contains('hide'),
  show: (on) => { if (on) showControls(); else hideControls(); },
  go: skipBy,
  at: () => fp && !mv && st && st.duration ? { t: fp.currentTime + filmShift(st), d: st.duration } : null,
  refuse: (s) => { if (fp && !mv && !may()) { lockCard($('wv').querySelector(`[data-f="${s < 0 ? 'rew' : 'fwd'}"]`), `${mainName} has the controls`); showControls(true); } },
});
// Browse (at Choose): the vehicle's library over the picture, which plays on underneath; Picture, or a pick played now,
// comes back here (public/choose.js).
function browse() {
  if (level !== 'choose') return;
  closeMenu(); closeLockCard();
  openBrowse('watch', () => { if (!$('wv').hidden) showControls(); });
}
$('idle-browse').onclick = browse;
// A bar touched while locked (a tap or the start of a drag): who has the controls, over the bar, not on it.
$('wv').addEventListener('pointerdown', (e) => {
  const b = e.target.closest('[data-f="seekbar"], [data-f="mseekbar"]');
  if (b && !may()) { lockCard(b, `${mainName} has the controls`, { above: true }); showControls(true); }
});
// The bars, at Control: the vehicle moves there.
let seeking = false, mseeking = false;
$('wv-seek').addEventListener('input', () => { seeking = true; showControls(true); const v = $('wv-seek').value; $('wv-seek').style.setProperty('--pct', `${v / 10}%`); $('wv-time').textContent = fmt(v / 1000 * (st && st.duration || 0)); });
$('wv-seek').addEventListener('change', () => { seeking = false; if (may() && st && st.duration) cmd({ type: 'seek', t: $('wv-seek').value / 1000 * st.duration }); showControls(); });
$('wm-seek').addEventListener('input', () => { mseeking = true; const v = $('wm-seek').value; $('wm-seek').style.setProperty('--pct', `${v / 10}%`); $('wm-time').textContent = fmt(v / 1000 * (Number(st && st.duration) || 0)); });
$('wm-seek').addEventListener('change', () => { mseeking = false; const d = st && st.view === 'music' ? Number(st.duration) || 0 : 0; if (may() && d) cmd({ type: 'mseek', t: $('wm-seek').value / 1000 * d }); });
// ✕: this device stops watching (it needs a new code to watch again). Subtitles: the vehicle's, or this device's own pick.
function openMenu(kind) {
  const m = $('wv-menu');
  m.dataset.kind = kind;
  if (kind === 'close') {
    m.classList.add('f-left');
    m.innerHTML = `<div class="mh">${esc(st && st.title || 'Watch along')}</div>${may() ? '<button class="mi" data-stop="1"><span>Stop for everyone</span></button>' : ''}<button class="mi" data-leave="1"><span>Stop watching</span></button>`;
  } else {
    const on = subPick === undefined ? st.subId : subPick;
    const item = (yes, label, attrs) => `<button role="menuitemradio" aria-checked="${yes}" class="mi${yes ? ' on' : ''}" ${attrs}><span>${esc(label)}</span></button>`;
    m.classList.remove('f-left');
    if (st.inPicture) m.innerHTML = `<div class="mh">Subtitles</div><div class="mi-note">${esc(mainName)} chooses the subtitles for this title</div>`; // (a friend's shared Plex draws them into the picture)
    else m.innerHTML = `<div class="mh">Subtitles</div>${item(on == null, 'Off', 'data-sub=""')}${(st.subs || []).map(s => item(String(on) === s.id, s.label, `data-sub="${esc(s.id)}"`)).join('')}${(st.subs || []).length ? '' : '<div class="mi-note">No subtitles for this title</div>'}`;
  }
  m.hidden = false;
  showControls(true);
}
function closeMenu() { $('wv-menu').hidden = true; showControls(); }
$('wv-menu').addEventListener('click', async (e) => {
  e.stopPropagation();
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.sub !== undefined) { subPick = b.dataset.sub === '' ? null : b.dataset.sub; loadSubs(); }
  else if (b.dataset.leave) { await post('/api/watch/leave').catch(() => {}); closeMenu(); return showJoin(); }
  else if (b.dataset.stop) cmd({ type: 'stop', key: st && st.key }); // (it names what this device shows: only that is stopped)
  closeMenu();
});
// Subtitles: the vehicle's, unless this device picked its own (for this title). A stretch at a time, asked again until
// they come (captions.js SubLoader).
function loadSubs() {
  const id = subPick === undefined || st.inPicture ? st.subId : subPick;
  const key = id == null || st.inPicture ? null : `${st.key}/${id}`; // (inPicture: already in the picture, nothing to fetch)
  const sub = (st.subs || []).find(s => s.id === String(id));
  $('wv-cc-l').textContent = sub ? String(sub.label).split(' · ')[0] : 'Subtitles';
  if (key === subShown) return;
  subShown = key;
  $('wv-captions').className = `captions cap-${prefs().capSize || 'm'}`;
  subs.want(key, (from) => `/api/watch/subs/${enc(id)}?from=${from}`);
}

// Brightness: this device's own, as on a following screen.
(function wireBright(el) {
  const set = (pct, save) => {
    pct = Math.max(15, Math.min(100, Math.round(Number(pct) || 100)));
    const fill = (pct - 15) / 85 * 100;
    el.querySelector('.vfill').style.height = `${fill}%`;
    el.classList.toggle('low', fill < 14);
    el.setAttribute('aria-valuenow', String(pct));
    $('wv-dim').style.opacity = String(1 - pct / 100);
    if (save) pref.set('brightness', pct);
  };
  set(pref.get('brightness', 100), false);
  const fromY = (e) => { const r = el.getBoundingClientRect(); return 15 + (1 - Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))) * 85; };
  let drag = false;
  el.addEventListener('pointerdown', (e) => { e.stopPropagation(); drag = true; try { el.setPointerCapture(e.pointerId); } catch {} set(fromY(e), true); showControls(true); });
  el.addEventListener('pointermove', (e) => { if (drag) set(fromY(e), true); });
  const end = () => { if (drag) { drag = false; showControls(); } };
  el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
  el.addEventListener('keydown', (e) => { const v = Number(el.getAttribute('aria-valuenow')); if (e.key === 'ArrowUp') set(v + 5, true); if (e.key === 'ArrowDown') set(v - 5, true); });
})($('wv-bright'));

// ---- Its sound, for headphones -----------------------------------------------------------------------------------------
// One button on the left: on or off, never a level (a laptop or tablet has its own volume keys). Off on every fresh page
// (browsers start sound only from a touch, and nothing here starts it by itself). A tap turns it on at full level, another
// off. Once on, it stays on from one title to the next until the page is closed or the device leaves.
// A film's sound is in the picture's own stream (kept undecoded while off: no extra data); a song's is read from the
// server's copy of the vehicle's own stream while the sound is on, the song named by the key this page was told
// (/api/watch/mirror?kind=audio). Either keeps to the vehicle's place by the player's following clock. Where this browser
// can't decode the sound (no AudioDecoder or Web Audio, or no AAC: an older iPad), the button is hidden and it stays a picture.
// The device's volume and its headphones are its own. An iPhone or iPad's silent switch doesn't mute it once the button is
// tapped: the page says it plays media (player.js unlockAudio), as a video app does.
const canHear = soundCapable();
let soundOn = false, soundOk = false, aacOk = canHear ? null : false, hintTimer = null;
if (canHear) aacPlayable().then((v) => { aacOk = v; drawSound(); musicSound(); });
function setSound(on) {
  const was = soundOn;
  soundOn = !!on && canHear;
  if (soundOn) { setMasterVolume(1); startSound(); } // (in the tap itself)
  if (fp) fp.sound(soundOn);
  musicSound();
  if (soundOn && !was) soundHint();
  drawSound();
}
// In the touch itself (the only moment a browser lets sound start): the shared audio context is started, or started again
// after the browser stopped it (a call, the page in the background: Safari's "interrupted").
function startSound() {
  if (!canHear) return;
  try {
    unlockAudio(); // (the first time: a silent sound in the touch, as the vehicle's own player does)
    const ctx = audioContext(), p = fp || mp;
    if (ctx.state !== 'running' && !(p && p.state === 'paused')) ctx.resume().catch(() => {});
  } catch {}
}
function drawSound() {
  const el = $('wv-sound');
  if (!el) return;
  const can = fp ? fp.soundable : null;
  if (can !== null) soundOk = can; // (between titles: as it was)
  const v = st && st.view;
  el.hidden = !canHear || (v === 'music' ? aacOk !== true : v !== 'player' || !soundOk);
  el.setAttribute('aria-pressed', String(soundOn));
}
// The first time sound is turned on on this device: one line beside the button for a few seconds.
function soundHint() {
  if (pref.get('soundHint', false)) return;
  pref.set('soundHint', true);
  $('wv-hint').hidden = false;
  showControls(true);
  clearTimeout(hintTimer);
  hintTimer = setTimeout(() => { $('wv-hint').hidden = true; showControls(); }, 4000);
}
// (The button's tap: the picture's click handler, above.)
// Any touch on the picture while the sound is on: started again if the browser stopped it meanwhile (never from off).
$('wv').addEventListener('pointerdown', () => { if (soundOn) startSound(); });

// A song's sound: its own audio-only player while the sound is on (follow.js musicSound, the same rules). A new song, or a
// new stream of a live recording (`sync.n`), is a new player joined where the vehicle is; the one before fades out in 15 ms,
// at once for a skip, at the vehicle's last sample for an album's next song (`sync.cut`). Off: none, and nothing is fetched.
let mp = null, mpItem = '', mpAfter = 0, mpTimer = null, mpBad = { key: '', n: 0 };
const songKey = () => (st && st.view === 'music' && st.key ? `${st.key}${st.sync && st.sync.n ? `#${st.sync.n}` : ''}` : '');
const musicAt = () => (st && st.view === 'music' ? followPlace(st.sync, serverNow()) : null);
function musicSound() {
  const want = soundOn && aacOk === true ? songKey() : '';
  if (want === mpItem && (mp || !want)) return;
  const wait = closeMusicSound(want && st.sync && st.sync.cut);
  if (wait) mpAfter = performance.now() + wait + 20;
  clearTimeout(mpTimer);
  if (want && mpAfter > performance.now()) { mpItem = want; mpTimer = setTimeout(() => { if (mpItem === want && !mp) { mpItem = ''; musicSound(); } }, mpAfter - performance.now()); return; } // (its sound is the one before's until then)
  const at = want && musicAt();
  if (!at) return;
  if (mpBad.key === want && mpBad.n >= 3) return; // (a song this browser won't play, three times over: not asked for again until the next)
  mpItem = want;
  const key = st.key;
  const me = mp = new Player(null, (t) => `/api/watch/mirror?kind=audio&key=${enc(key)}&t=${Math.max(0, t).toFixed(3)}`, { audioOnly: true, follow: musicAt, movedOn: movedOnFrom(want, songKey) });
  me.addEventListener('state', (e) => {
    if (mp !== me) return;
    if (e.detail.state === 'playing') mpBad = { key: '', n: 0 };
    if (e.detail.state === 'error') mpBad = { key: want, n: (mpBad.key === want ? mpBad.n : 0) + 1 };
    if (e.detail.state === 'error' || e.detail.state === 'ended') setTimeout(() => { if (mp === me) { closeMusicSound(); musicSound(); } }, 1500);
  });
  me.open(at.t);
}
// Let go with a 15 ms fade, not a click: at once, or at `cut` (the server's time the vehicle stops hearing it), up to 2 s on.
// Returns how long it plays on (ms): the next song's player waits that long (made sooner, it would stop the shared sound).
function closeMusicSound(cut) {
  const old = mp; mp = null; mpItem = '';
  if (!old) return 0;
  old.followFn = () => null;
  const g = old.clock && old.clock.reanchor && old.state === 'playing' ? old.clock.gain.gain : null;
  const wait = g && cut ? Math.max(0, Math.min(2000, cut - serverNow())) : 0;
  setTimeout(() => {
    const t = g ? old.clock.ctx.currentTime : 0;
    if (g) { g.cancelScheduledValues(t); g.setValueAtTime(g.value, t); g.linearRampToValueAtTime(0, t + 0.015); }
    setTimeout(() => { try { old.destroy(); } catch {} }, g ? 40 : 0);
  }, wait);
  return wait;
}

// What a test can see: this device's place and the vehicle's, now, and its sound (as a following screen's followStats).
// (`slider`: the sound button shows. The name is a following screen's, kept.)
window.watchStats = () => { const p = fp || mp; return p && { music: !fp && !!mp, multi: mv ? { heard: p.heard, tile: mv.heardTime(), title: (mv.heardTile() || {}).title, shown: p.shown.map(r => ({ ...r })), frozen: [...p.frozen.keys()], track: p.sTrack, slots: p.soundSlots.slice() } : null, t: p.currentTime, state: p.state, front: fp ? frontAt() : musicAt(), drawn: p.stats.drawn, dropped: p.stats.dropped, stalls: p.stats.stalls, ahead: p._ahead(), anchors: p.stats.anchors || 0, moves: p.stats.moves || 0, jumps: p.stats.jumps || 0, rtt, subs: subShown, cues: captions.cues.length,
  sound: p.hasAudio ? (p.volume ? 'on' : 'muted') : p.soundIn ? 'starting' : 'off', soundable: p.soundable, slider: !$('wv-sound').hidden, ctx: p.clock && p.clock.ctx ? p.clock.ctx.state : null, latency: p.clock && p.clock.latency, gaps: p.stats.gaps || 0 }; };

// ---- Start -------------------------------------------------------------------------------------------
code = clean((/[#&]c=([A-Za-z0-9-]+)/.exec(location.hash) || [])[1] || '');
if (code) showJoin(); else start();

// Full screen, from the tools beside Subtitles (util.js: the same button and rules as a following screen's).
const renderFs = () => drawFsBtn($('wv-fs'));
const fullScreen = () => fsToggle(() => toast('This browser didn’t allow full screen'));
onFsChange(renderFs);
renderFs();
