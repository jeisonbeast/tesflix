// Phone remote: browse the car's library, control what the car plays, and
// share an Up Next queue with everyone else in the car.
import { ICONS } from './icons.js';
import { logoAttrs, tileClass } from './pics.js'; // (pictures that fail, and Live TV logos' tiles, as on the vehicle)
import { $, esc, enc, clean, continueOrder, LEVEL_NAME, levelChip, pretty, pulseChip, skipTally, sleep } from './util.js';
const fmt = (s) => {
  s = Math.max(0, Math.floor(s || 0));
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`;
};
const left = (s) => { const m = Math.round(s / 60); return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m left` : `${m}m left`; };
const sized = (url, w, h) => url ? `${url}${String(url).includes('?') ? '&' : '?'}w=${w}&h=${h}` : ''; // (an address with no query of its own gets one)

const PLAY = '<svg width="28" height="28" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"></path></svg>';
const PAUSE = '<svg width="28" height="28" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1.2"></rect><rect x="14" y="5" width="4" height="14" rx="1.2"></rect></svg>';
const PLUS = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"></path></svg>';
const TICK = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"></path></svg>';
const CHEV_UP = '<svg class="chev" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 15l6-6 6 6"></path></svg>';
const QUEUE_ICO = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#F5F5F7" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M4 7h11M4 12h11M4 17h7M18 14v6M15 17h6"></path></svg>';
const GRIP = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M5 9h14M5 15h14"></path></svg>';
const SHUFFLE = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 3h5v5M4 20L21 3M21 16v5h-5M15 15l6 6M4 4l5 5"></path></svg>';
const CROSS = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"></path></svg>';

let sources = [];
let state = { view: 'offline' };
let stateAt = 0;
let events = null;
let queue = [];
let phones = [];
let me = null;
let area = 'home'; // the bar: home, watch, music or search
// A phone at Queue (lib/remote.js PHONE_LEVELS, set on the vehicle): what plays is shown, not controlled; a card's tap adds it
// to Up Next instead of playing it. The server refuses the rest whatever this page does.
const limited = () => !!me && me.level === 'queue';

let toastTimer = null;
function toast(text) {
  const t = $('toast');
  t.textContent = text; t.hidden = false;
  t.style.animation = 'none'; void t.offsetWidth; t.style.animation = '';
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 4000);
}

async function api(path, opts = {}) {
  const init = { credentials: 'same-origin', headers: {} };
  if (opts.body) { init.method = 'POST'; init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(opts.body); }
  if (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) init.signal = AbortSignal.timeout(30000); // never wait for ever on a dead connection
  const r = await fetch(path, init);
  if (r.status === 204) return null;
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) { showJoin(j.error); throw new Error('not paired'); }
  // The vehicle's own access ended (a friend switched off, or whose Plex sign-in ended): said plainly, and not asked again.
  if (r.status === 403 && /^FRIEND_/.test(j.code || '') && j.code !== 'FRIEND_DENIED') { showJoin('This vehicle isn’t signed in to TesFlix any more. Once it is, scan its code again.'); throw new Error('not paired'); }
  if (!r.ok) { if (!j.error) console.warn('TesFlix answered', r.status, path); const said = j.error || 'TesFlix didn’t answer. Try again.'; throw Object.assign(new Error(j.ref ? `${said} (ref ${j.ref})` : said), { code: j.code, ref: j.ref, inUse: j.inUse }); }
  return j;
}

async function cmd(type, extra = {}) {
  try {
    await api('/api/remote/cmd', { body: { type, ...extra } });
    return true;
  }
  catch (err) { if (err.code === 'IN_USE' && err.inUse) takeAsk(type, extra, err.inUse); else if (err.message !== 'not paired') toast(err.message); return false; }
}
// One player a person (lib/players.js): this phone acts for its vehicle's screen. Playing Netflix (or another service played
// in the person's hidden Chrome) while another of their screens plays one is asked here, naming that screen; "Play on
// Tesla" sends it again, naming what it was asked about (`over`), and only then is it taken.
function takeAsk(type, extra, u) {
  const said = u.signin ? `${u.screen} is signing in to ${u.svc}` : `${u.svc} is playing on ${u.screen}`; // (as public/takeover.js says it)
  if (u.locked) return toast(`${said}. ${u.screen} has the controls.`);
  openSheet(`<div class="sh-head"><h2>${esc(said)}</h2><button class="rm-chip" data-close>Cancel</button></div>${u.title ? `<p class="sh-note">${esc(u.title)}</p>` : ''}
    <button class="pick-item press plain" data-take="1">${esc(`Play on ${u.here || 'the vehicle'}`)}</button>`, (e) => {
    if (!e.target.closest('[data-take]')) return;
    closeSheet();
    cmd(type, { ...extra, over: u.n });
  });
}

// ---- Keyboard for a PC game ---------------------------------------------------------
// Whatever is typed goes to the PC as it's typed: added letters as text, removed ones as
// Backspace (so autocorrect's swaps work too). Sent in order, one at a time.
let kbPrev = '', kbChain = Promise.resolve();
const kbSend = (type, extra) => { kbChain = kbChain.then(() => cmd(type, extra)); };
$('kb-in').addEventListener('input', () => {
  const cur = [...$('kb-in').value], prev = [...kbPrev];
  let p = 0;
  while (p < cur.length && p < prev.length && cur[p] === prev[p]) p++;
  for (let n = prev.length - p; n > 0; n -= 50) kbSend('kbkey', { key: 'backspace', n: Math.min(50, n) });
  const add = cur.slice(p).join('');
  if (add) for (const part of add.match(/[\s\S]{1,200}/gu)) kbSend('kbtext', { text: part });
  kbPrev = cur.join('');
  if (cur.length > 80) { $('kb-in').value = ''; kbPrev = ''; } // keep the box short; the PC has the text
});
$('kb-in').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); kbSend('kbkey', { key: 'enter' }); $('kb-in').value = ''; kbPrev = ''; }
  else if (e.key === 'Backspace' && !$('kb-in').value) kbSend('kbkey', { key: 'backspace' }); // nothing left here to delete: delete on the PC
});
$('kb').addEventListener('click', (e) => {
  const b = e.target.closest('[data-k]');
  if (!b) return;
  kbSend('kbkey', { key: b.dataset.k });
  if (b.dataset.k === 'enter') { $('kb-in').value = ''; kbPrev = ''; }
});

// ---- Joining -----------------------------------------------------------------------

function showJoin(msg) {
  if (events) { events.close(); events = null; }
  $('app').hidden = true; $('offline').hidden = true; $('join').hidden = false;
  $('join-err').textContent = msg && !/Scan the QR/.test(msg) ? msg : '';
}

$('join-code').addEventListener('input', () => { $('join-code').value = pretty(clean($('join-code').value)); });
$('join-form').onsubmit = async (e) => {
  e.preventDefault();
  $('join-err').textContent = '';
  try { await join(clean($('join-code').value)); start(); } catch (err) { $('join-err').textContent = err.message; }
};

async function join(code) {
  if (code.length !== 8) throw new Error('Enter the 8-character code from the vehicle’s screen.');
  // (touch: an iPad says it is a Mac; the vehicle's list names the phone from its browser)
  const r = await fetch(`/api/remote/join/${code}`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ touch: navigator.maxTouchPoints > 0 }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'That code didn’t work. Scan the code on the vehicle again.');
}


// ---- Backdrop: the artwork of what's playing, blurred ---------------------------------

let bgUrl = '';
function setBackdrop(url) {
  if (url === bgUrl) return;
  bgUrl = url;
  const img = $('rm-bg');
  if (!url) { img.classList.remove('on'); return; }
  const next = new Image();
  next.decoding = 'async';
  next.onload = () => { if (bgUrl !== url) return; img.src = next.src; img.hidden = false; requestAnimationFrame(() => img.classList.add('on')); };
  next.src = url;
}

// ---- Now playing -------------------------------------------------------------------

const playing = () => state.view === 'player' || state.view === 'music';
const gameOn = () => state.view === 'game' && (!state.kind || state.kind === 'pc'); // (the keyboard: a PC's game or desktop)
const musicOn = () => state.view === 'music';
const nowTime = () => playing() && state.state === 'playing' ? Math.min(state.duration || Infinity, state.time + (Date.now() - stateAt) / 1000) : (state.time || 0);
let seeking = false;
let npThumb = null;

function renderState() {
  const s = state;
  const label = s.view === 'offline' ? '' : !playing() ? '' : s.error ? 'Didn’t play' : ({ paused: 'Paused', buffering: 'Loading', ended: 'Finished', error: 'Didn’t play' }[s.state] || '');
  $('np-status').textContent = label;
  $('np-title').textContent = gameOn() ? s.title || 'PC game' : playing() ? s.title || '' : s.view === 'offline' ? 'The vehicle’s screen is off' : 'Nothing playing';
  $('np-sub').textContent = gameOn() ? (s.sub ? `On ${s.sub}` : '') : playing() ? (s.error || (musicOn() ? [s.artist, s.album].filter(Boolean).join(' · ') : s.sub) || '') : s.view === 'offline' ? 'Open TesFlix in the vehicle.' : 'Pick something below';
  $('kb').hidden = !gameOn() || limited();
  document.body.classList.toggle('rm-queue', limited());
  // Nothing playing: a slim strip, Up Next at its end. Playing: Up Next is the card's footer.
  const idle = !playing() && !gameOn();
  $('np').classList.toggle('idle', idle);
  $('np').classList.toggle('music', musicOn());
  const unHome = idle ? $('np-row') : $('np');
  if ($('upnext').parentElement !== unHome) unHome.appendChild($('upnext'));
  const pic = musicOn() ? (s.cover || s.hero) : s.thumb;
  const thumb = playing() && pic ? sized(pic, musicOn() ? 300 : 400, musicOn() ? 300 : 225) : null;
  if (thumb !== npThumb) {
    npThumb = thumb;
    const img = $('np-img');
    if (thumb) { img.src = thumb; img.hidden = false; img.style.animation = 'none'; void img.offsetWidth; img.style.animation = ''; } else img.hidden = true;
    if (thumb) $('mini-img').src = thumb;
    $('mini-img').hidden = !thumb; // (no picture: no empty frame)
    setBackdrop(thumb || firstArt || '');
  }
  renderMini();
  if (!playing() && !gameOn() && !$('np-wrap').hidden) closeNp(); // (it ended or stopped: nothing to show)
  renderNav();
  $('car-dot').classList.toggle('on', s.view !== 'offline');
  $('ctl').hidden = !playing() || limited();
  if (playing() && !limited()) {
    const on = s.state === 'playing' || s.state === 'buffering';
    $('r-play').innerHTML = on ? PAUSE : PLAY;
    $('r-play').setAttribute('aria-label', on ? 'Pause' : 'Play');
    $('seekrow').hidden = !!s.live;
    const ch = !!s.live && !!s.chan; // (a live channel opened from a list: previous and next channel in place of -10 s and Up Next)
    $('r-rew').hidden = !!s.live && !ch;
    $('r-fwd').hidden = !!s.live || musicOn(); // (music has next and previous instead)
    $('r-fav').hidden = !s.live || !!s.relay || typeof s.fav !== 'boolean'; // (a title played live from the server is not a channel: no star and no LIVE; fav null: nothing keeps a favorite)
    $('live-pill').hidden = !s.live || (!!s.relay && !s.onAir); // (a relayed channel or event is on the air: LIVE, as on the vehicle)
    $('r-fav').classList.toggle('on', !!s.fav);
    $('r-fav').setAttribute('aria-pressed', String(!!s.fav));
    // Music: previous / next song and the queue in place of -10 s, Up Next and subtitles.
    const m = musicOn();
    const mode = m ? 'music' : ch ? 'chan' : '';
    if ($('r-rew').dataset.mode !== mode) {
      $('r-rew').dataset.mode = mode;
      $('r-rew').innerHTML = m || ch ? PREV : REW_HTML;
      $('r-rew').setAttribute('aria-label', m ? 'Previous song' : ch ? 'Previous channel' : 'Back 10 seconds');
      $('r-next').setAttribute('aria-label', m ? 'Next song' : ch ? 'Next channel' : 'Play next in Up Next');
      $('r-cc').innerHTML = m ? LIST : CC_HTML;
      $('r-cc').setAttribute('aria-label', m ? 'Queue' : 'Subtitles, audio and quality');
    }
    $('r-next').disabled = m || ch ? false : !queue.length && !s.more;
    $('r-cc').style.visibility = m && (s.queue || []).length < 2 ? 'hidden' : ''; // (one song: nothing to pick from, shuffle or repeat; its place kept so Play stays centred)
  }
  renderTime();
  const asked = document.querySelector('#sheet-card [data-playing]'); // (the question open while something else starts: it names what plays now)
  if (asked && playing()) asked.textContent = `${s.title || 'Something'} is playing in the vehicle.`;
  document.querySelectorAll('.c[data-sk]').forEach(el => el.classList.toggle('playing', playing() && el.dataset.sk === s.sk && el.dataset.id === s.id));
  document.querySelectorAll('.trk[data-tid]').forEach(el => el.classList.toggle('on', musicOn() && el.dataset.tid === `${s.sk}/${s.id}`));
}

function renderTime() {
  if (!playing() || state.live) return;
  const t = nowTime(), d = state.duration || 0;
  if (!seeking) {
    $('t-cur').textContent = fmt(t);
    if (d) { $('t-seek').value = String(Math.round(t / d * 1000)); $('t-seek').style.setProperty('--pct', `${t / d * 100}%`); }
  }
  $('t-dur').textContent = d ? `−${fmt(d - t)}` : '';
  $('mini-s').textContent = d ? `${fmt(t)} · ${fmt(d - t)} left` : (state.sub || '');
  $('mini-prog').style.transform = `scaleX(${d ? Math.min(1, t / d) : 0})`;
}
setInterval(renderTime, 500);

// ---- The mini player and Now playing --------------------------------------------------------
// The mini player sits above the bar: what's playing, play/pause and +30 (next song, for music).
// A tap opens Now playing over everything, all the controls and Up Next. Nothing playing: the bar
// says so only when there's something in Up Next (or the vehicle's screen is off).
const FWD_ICO = '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M19.5 12a7.5 7.5 0 1 1-2.4-5.5"></path><path d="M19.5 3.8v3.6h-3.6"></path><text x="11.8" y="15" text-anchor="middle" font-size="6.6" font-family="Inter, sans-serif" font-weight="700" fill="currentColor" stroke="none">30</text></svg>';
const NEXT_ICO = '<svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M5 5.5v13l9.5-6.5zM16.5 5.5h2.5v13h-2.5z"></path></svg>';
function renderMini() {
  const act = playing() || gameOn(), off = state.view === 'offline';
  const on = act || off || queue.length > 0;
  if ($('mini').hidden === on) { $('mini').hidden = !on; document.body.classList.toggle('mini-on', on); }
  if (!on) return;
  const m = musicOn(), s = state;
  $('mini').classList.toggle('music', m);
  $('mini').classList.toggle('idle', !act);
  $('mini-play').hidden = !playing() || limited();
  $('mini-fwd').hidden = !playing() || (!!s.live && !m) || limited();
  $('mini-q').hidden = act || !queue.length;
  $('mini-q').innerHTML = `Up Next<b>${queue.length}</b>`;
  if (!act) {
    $('mini-t').textContent = off ? 'The vehicle’s screen is off' : 'Nothing playing';
    $('mini-s').textContent = off ? 'Open TesFlix in the vehicle.' : '';
    $('mini-img').hidden = true;
    $('mini-open').setAttribute('aria-label', off ? 'The vehicle’s screen is off' : 'Up Next');
    return;
  }
  $('mini-img').hidden = !npThumb;
  $('mini-t').textContent = gameOn() ? s.title || 'PC game' : s.title || '';
  if (gameOn()) $('mini-s').textContent = limited() ? (s.sub ? `On ${s.sub}` : '') : 'Tap to type on the PC';
  else if (s.live || !s.duration) $('mini-s').textContent = s.sub || (s.live ? 'Live' : ''); // (a live stream has no time left: its channel instead)
  const go = s.state === 'playing' || s.state === 'buffering';
  $('mini-play').innerHTML = go ? PAUSE : PLAY;
  $('mini-play').setAttribute('aria-label', go ? 'Pause' : 'Play');
  if ($('mini-fwd').dataset.m !== String(m)) { $('mini-fwd').dataset.m = String(m); $('mini-fwd').innerHTML = m ? NEXT_ICO : FWD_ICO; } // (not rewritten each time: it would take a running skip total off it)
  $('mini-fwd').setAttribute('aria-label', m ? 'Next song' : 'Forward 30 seconds');
  $('mini-open').setAttribute('aria-label', limited() ? `${s.title || 'Now playing'}: open` : `${s.title || 'Now playing'}: open the controls`);
}
$('mini-play').onclick = () => cmd(musicOn() ? 'mtoggle' : 'toggle');
$('mini-fwd').onclick = (e) => musicOn() ? cmd('mnext') : skip(e.currentTarget, 30);
$('mini-open').onclick = () => { if (playing() || gameOn()) openNp(); else if (queue.length) $('upnext').click(); };
$('mini-q').onclick = () => $('upnext').click();
function openNp() {
  const p = $('np-panel'); p.style.transform = ''; p.style.transition = ''; p.style.animation = '';
  $('np-wrap').hidden = false;
  document.body.classList.add('np-open');
}
function closeNp() { $('np-wrap').hidden = true; document.body.classList.remove('np-open'); }
$('np-close').onclick = closeNp;
// Down by its top row (a finger or a mouse) closes it, as a sheet does.
(() => {
  const p = $('np-panel');
  let d = null;
  p.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !e.target.closest('#np-top') || e.target.closest('button')) return;
    d = { y: e.clientY, t: performance.now(), dy: 0, id: e.pointerId };
    try { p.setPointerCapture(e.pointerId); } catch {}
    p.style.animation = 'none'; p.style.transition = 'none';
  });
  p.addEventListener('pointermove', (e) => { if (!d || e.pointerId !== d.id) return; d.dy = Math.max(0, e.clientY - d.y); p.style.transform = `translateY(${d.dy}px)`; });
  const end = (e) => {
    if (!d || (e && e.pointerId !== d.id)) return;
    const { dy, t } = d; d = null;
    const fast = dy > 30 && dy / Math.max(1, performance.now() - t) > 0.6;
    p.style.transition = 'transform .22s cubic-bezier(.2,.8,.2,1)';
    if (dy > 140 || fast) { p.style.transform = 'translateY(100%)'; setTimeout(closeNp, 200); }
    else { p.style.transform = ''; setTimeout(() => { p.style.transition = ''; }, 230); }
  };
  p.addEventListener('pointerup', end);
  p.addEventListener('pointercancel', end);
})();

const PREV = '<svg width="30" height="30" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6 5h2.4v14H6zM20 5v14L9.5 12z"></path></svg>';
const LIST = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M4 6h12M4 12h12M4 18h8M19 15v6M16 18h6"></path></svg>';
const REW_HTML = $('r-rew').innerHTML, CC_HTML = $('r-cc').innerHTML;
$('r-play').onclick = () => cmd(musicOn() ? 'mtoggle' : 'toggle');
// Skips add up (util.js): taps in a row go to the vehicle as one skip by their total.
const skip = skipTally((d) => cmd('skip', { d: Math.max(-600, Math.min(600, d)) }));
$('r-rew').onclick = (e) => musicOn() ? cmd('mprev') : state.live && state.chan ? cmd('chan', { d: -1 }) : skip(e.currentTarget, -10);
$('r-fwd').onclick = (e) => skip(e.currentTarget, 30);
$('r-next').onclick = () => { if (musicOn()) cmd('mnext'); else if (state.live && state.chan) cmd('chan', { d: 1 }); else if (queue.length || state.more) cmd('next'); };
$('r-fav').onclick = () => cmd('fav', { on: !state.fav });
$('t-seek').oninput = () => {
  seeking = true;
  $('t-seek').style.setProperty('--pct', `${$('t-seek').value / 10}%`);
  if (state.duration) $('t-cur').textContent = fmt($('t-seek').value / 1000 * state.duration);
};
$('t-seek').onchange = () => { seeking = false; if (state.duration) cmd(musicOn() ? 'mseek' : 'seek', { t: $('t-seek').value / 1000 * state.duration }); };

// ---- Sheets ----------------------------------------------------------------------------

let sheetClose = null;
function openSheet(html, onClick, onClose) {
  const card = $('sheet-card'); card.style.animation = ''; card.style.transform = ''; card.style.transition = ''; // (as new, after one dragged down)
  $('sheet-card').innerHTML = `<span class="grab" aria-hidden="true"></span>${html}`;
  $('sheet').hidden = false;
  $('sheet-card').onclick = (e) => onClick && onClick(e);
  sheetClose = onClose || null;
}
function closeSheet() {
  $('sheet').hidden = true;
  $('sheet-card').innerHTML = '';
  if (sheetClose) { const f = sheetClose; sheetClose = null; f(); }
}
$('sheet').addEventListener('click', (e) => { if (e.target.closest('[data-close]')) closeSheet(); });
const opt = (on, label, data) => `<button class="pick-item press${on ? ' on' : ''}" ${data}>${esc(label)}</button>`;

// Subtitles, audio, quality and +30 s in one sheet; Stop has its own button.
$('r-cc').onclick = () => {
  if (musicOn()) return musicQueue();
  const tr = state.tracks || { audio: [], subs: [] };
  const qs = [['auto', 'Auto'], ...(Array.isArray(state.levels) && state.levels.length ? state.levels : [1080, 720, 480, 360]).map(l => [String(l), `${l}p`])]; // (only what this title comes in)
  openSheet(`<div class="sh-head"><h2>Playback</h2><button class="rm-chip" data-close>Done</button></div>
    <div class="pick-h">Subtitles</div>${opt(state.subId == null, 'Off', 'data-sub=""')}${tr.subs.map(x => opt(String(state.subId) === String(x.id), x.label, `data-sub="${esc(x.id)}"`)).join('')}
    ${tr.audio.length > 1 ? `<div class="pick-h">Audio</div>${tr.audio.map(a => opt(state.audio === a.id, a.label, `data-audio="${esc(a.id)}"`)).join('')}` : ''}
    <div class="pick-h">Quality</div>${qs.map(([v, l]) => opt(String(state.quality) === v, v === 'auto' && state.quality === 'auto' && state.level ? `Auto (now ${state.height || state.level}p)` : l, `data-q="${v}"`)).join('')}`,
  (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.sub !== undefined) cmd('sub', { subId: b.dataset.sub === '' ? null : b.dataset.sub });
    else if (b.dataset.audio !== undefined) cmd('audio', { audio: Number(b.dataset.audio) });
    else if (b.dataset.q) cmd('quality', { q: b.dataset.q });
    else return;
    closeSheet();
  });
};
$('r-stop').onclick = () => { cmd(musicOn() ? 'mstop' : 'stop'); };
// The car's music queue: tap a song to play it; shuffle and repeat.
const NOW_BARS = '<span class="q-now" aria-hidden="true"><i></i><i></i><i></i></span>';
function musicQueue() {
  const s = state, q = s.queue || [];
  openSheet(`<div class="sh-head"><h2>Queue</h2><button class="rm-chip" data-close>Done</button></div>
    <div class="chips-row sh-chips"><button class="${s.shuffled ? 'on' : ''}" data-shuf>Shuffle</button><button class="${s.repeat ? 'on' : ''}" data-rep>Repeat</button></div>
    ${q.map((t, k) => `<button class="pick-item press plain q-item${k === s.i ? ' on' : ''}" data-qi="${k}"${k === s.i ? ' aria-current="true"' : ''}><span class="q-t">${esc(t.title)}</span><span class="q-s">${esc(t.artist)}${t.duration ? ` · ${fmt(t.duration)}` : ''}</span>${k === s.i ? NOW_BARS : ''}</button>`).join('')}`, (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.qi !== undefined) { cmd('mjump', { i: Number(b.dataset.qi) }); closeSheet(); }
    else if (b.dataset.shuf !== undefined) { cmd('mshuffle', { on: !state.shuffled }); b.classList.toggle('on'); }
    else if (b.dataset.rep !== undefined) { cmd('mrepeat', { on: !state.repeat }); b.classList.toggle('on'); }
  });
  const on = $('sheet-card').querySelector('.q-item.on'); if (on) on.scrollIntoView({ block: 'center' });
}
// ---- Who's here ---------------------------------------------------------------------------

const initial = (name) => (String(name || '?').replace(/^Phone\s+/i, '').trim()[0] || '?').toUpperCase();
const avatar = (p) => `<span class="av" data-bg="${esc(p.color)}">${esc(initial(p.name))}</span>`;
function renderPhones() {
  // (This phone's level first, as a follower's chip shows its own: Queue grey, Control cyan.)
  if (me && $('lvl').dataset.l !== me.level) { $('lvl').dataset.l = me.level; $('lvl').innerHTML = levelChip(me.level); }
  $('avs').innerHTML = phones.slice(0, 4).map(avatar).join('');
  $('who').setAttribute('aria-label', `${phones.length} phone${phones.length === 1 ? '' : 's'} connected${me ? `, ${LEVEL_NAME[me.level] || ''}` : ''}`);
}
$('who').onclick = () => {
  openSheet(`<div class="sh-head"><h2>In the vehicle</h2><button class="rm-chip" data-close>Done</button></div>
    ${phones.map(p => `<div class="who-row">${avatar(p)}<b>${esc(p.name)}</b>${me && p.pid === me.pid ? '<span>You</span>' : ''}</div>`).join('')}
    <form class="name-form" id="name-form"><input id="my-name" maxlength="20" placeholder="Your name" value="${esc(me && !/^Phone \d+$/.test(me.name) ? me.name : '')}" aria-label="Your name" autocomplete="nickname"><button type="submit">Save</button></form>
    <button class="pick-item press danger who-leave" type="button" id="who-leave">Disconnect this phone</button>`);
  $('who-leave').onclick = async () => { closeSheet(); await fetch('/api/remote/leave', { method: 'POST', credentials: 'same-origin' }).catch(() => {}); showJoin(); };
  $('name-form').onsubmit = async (e) => {
    e.preventDefault();
    try { me = await api('/api/remote/name', { body: { name: $('my-name').value } }); closeSheet(); toast(`You’re ${me.name}`); }
    catch (err) { if (err.message !== 'not paired') toast(err.message); }
  };
};

// ---- Up Next ---------------------------------------------------------------------------

function renderQueue() {
  const first = queue[0];
  $('upnext').setAttribute('aria-label', first ? `Up Next, ${queue.length} item${queue.length > 1 ? 's' : ''}. Next: ${first.title}` : 'Up Next is empty');
  $('upnext').innerHTML = first
    ? `${first.thumb ? `<img class="un-art" src="${esc(sized(first.thumb, 160, 90))}" alt="">` : `<span class="un-art">${QUEUE_ICO}</span>`}
       <span class="un-txt"><span class="un-h">Up Next · ${queue.length}</span><span class="un-t">${esc(first.title)}</span></span>
       <span class="av flat" data-bg="${esc(first.byColor)}">${esc(initial(first.byName))}</span>${CHEV_UP}<span class="un-pill">${QUEUE_ICO}Up Next<b>${queue.length}</b></span>`
    : `<span class="un-art">${QUEUE_ICO}</span><span class="un-txt un-empty">Up Next is empty</span>${CHEV_UP}<span class="un-pill">${QUEUE_ICO}Up Next</span>`;
  if (playing() && !(state.live && state.chan)) $('r-next').disabled = !queue.length && !state.more;
  document.querySelectorAll('.c-add').forEach(b => {
    const on = queue.some(q => q.sk === b.dataset.sk && q.id === b.dataset.id);
    b.classList.toggle('on', on);
    b.innerHTML = on ? TICK : PLUS;
  });
  if (!$('sheet').hidden && $('q-list')) renderQueueList();
  renderMini();
}

function renderQueueList() {
  $('q-list').innerHTML = queue.length
    ? queue.map((q, i) => `<div class="q-row" data-qid="${esc(q.qid)}" data-i="${i}">
        <button class="q-grab" aria-label="Drag to reorder ${esc(q.title)}">${GRIP}</button>
        <button class="q-play" ${limited() ? `aria-label="${esc(q.title)}"` : `data-play="${esc(q.qid)}" aria-label="Play ${esc(q.title)} now"`}>${q.thumb ? `<img class="q-art${q.music ? ' sq' : ''}" src="${esc(sized(q.thumb, q.music ? 120 : 180, q.music ? 120 : 100))}" alt="">` : '<span class="q-art"></span>'}
        <span class="q-txt"><span class="q-t">${esc(q.title)}</span><span class="q-by"><i data-bg="${esc(q.byColor)}"></i>${esc(me && q.by === me.pid ? 'You' : q.byName)}</span></span></button>
        <button class="q-x press" data-remove="${esc(q.qid)}" aria-label="Remove ${esc(q.title)}">${CROSS}</button></div>`).join('')
    : '<p class="q-empty">Tap + on anything to add it.</p>';
  if (queue.length && !limited()) $('q-list').insertAdjacentHTML('beforeend', '<p class="q-hint">Tap to play now · swipe left to remove</p>');
}

$('upnext').onclick = () => {
  openSheet(`<div class="sh-head"><h2>Up Next</h2><button class="rm-chip" data-close>Done</button></div><div id="q-list"></div>`, async (e) => {
    if (swiped) { swiped = false; return; } // (the end of a swipe isn't a tap)
    const x = e.target.closest('[data-remove]');
    if (x) return removeQueued(x.dataset.remove);
    const p = e.target.closest('[data-play]');
    if (p && !limited()) return playQueuedNow(p.dataset.play);
  });
  renderQueueList();
  wireDrag();
  wireSwipe();
};
async function removeQueued(qid) {
  queue = queue.filter(q => q.qid !== qid);
  renderQueue();
  await queueOp({ op: 'remove', qid });
}
// A tap on an Up Next row plays it now: it moves to the front and the vehicle plays the front one.
async function playQueuedNow(qid) {
  const q = queue.find(x => x.qid === qid); if (!q) return;
  closeSheet();
  if (queue[0] !== q && !(await queueOp({ op: 'move', qid, to: 0 }))) return;
  if (await cmd('next')) toast(`Playing ${q.title}`);
}
// Swipe a row left to remove it: it follows the finger over a red Remove; past a third of its width,
// or a quick flick, it slides away; short of that it springs back.
let swiped = false;
function wireSwipe() {
  const list = $('q-list');
  let d = null;
  list.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('.q-grab, .q-x')) return;
    const row = e.target.closest('.q-row'); if (!row) return;
    d = { row, x: e.clientX, y: e.clientY, dx: 0, t: performance.now(), id: e.pointerId, on: false };
  });
  list.addEventListener('pointermove', (e) => {
    if (!d || e.pointerId !== d.id) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    if (!d.on) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { d = null; return; } // (scrolling the list)
      if (dx > -10) return;
      d.on = true; swiped = true;
      try { d.row.setPointerCapture(e.pointerId); } catch {}
      d.row.classList.add('swipe');
    }
    d.dx = Math.min(0, dx);
    d.row.style.transform = `translateX(${d.dx}px)`;
  });
  const end = (e) => {
    if (!d || (e && e.pointerId !== d.id)) return;
    const { row, dx, t, on } = d; d = null;
    if (!on) return;
    const w = row.offsetWidth, fast = dx < -40 && -dx / Math.max(1, performance.now() - t) > 0.6;
    row.style.transition = 'transform .22s cubic-bezier(.2,.8,.2,1), opacity .22s';
    if (-dx > w / 3 || fast) {
      row.style.transform = `translateX(${-w}px)`; row.style.opacity = '0';
      setTimeout(() => removeQueued(row.dataset.qid), 200);
    } else {
      row.style.transform = '';
      setTimeout(() => { row.style.transition = ''; row.classList.remove('swipe'); }, 230);
    }
    setTimeout(() => { swiped = false; }, 50);
  };
  list.addEventListener('pointerup', end);
  list.addEventListener('pointercancel', end);
}

async function queueOp(body) {
  try { const r = await api('/api/remote/queue', { body }); queue = r.queue; renderQueue(); return true; }
  catch (err) { if (err.message !== 'not paired') toast(err.message); return false; }
}

// Drag to reorder: the row follows the finger, the others slide out of its way.
function wireDrag() {
  const list = $('q-list');
  let drag = null;
  list.addEventListener('pointerdown', (e) => {
    const grip = e.target.closest('.q-grab'); if (!grip) return;
    const row = grip.closest('.q-row');
    const rows = [...list.querySelectorAll('.q-row')];
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    drag = { row, rows, from: rows.indexOf(row), to: rows.indexOf(row), y0: e.clientY, h: row.getBoundingClientRect().height };
    row.classList.add('drag');
  });
  list.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dy = e.clientY - drag.y0;
    drag.row.style.transform = `translateY(${dy}px)`;
    drag.to = Math.max(0, Math.min(drag.rows.length - 1, drag.from + Math.round(dy / drag.h)));
    drag.rows.forEach((r, i) => {
      if (r === drag.row) return;
      const shift = drag.from < drag.to && i > drag.from && i <= drag.to ? -drag.h : drag.from > drag.to && i < drag.from && i >= drag.to ? drag.h : 0;
      r.style.transform = shift ? `translateY(${shift}px)` : '';
    });
  });
  const end = async () => {
    if (!drag) return;
    const { row, from, to } = drag;
    drag = null;
    row.classList.remove('drag');
    if (from === to) { row.style.transform = ''; return; }
    const [it] = queue.splice(from, 1);
    queue.splice(to, 0, it);
    renderQueueList();
    renderQueue();
    await queueOp({ op: 'move', qid: it.qid, to });
  };
  list.addEventListener('pointerup', end);
  list.addEventListener('pointercancel', end);
}

// ---- Cards ------------------------------------------------------------------------------

let cards = []; // the items behind the cards on screen, by data-i
let firstArt = '';

function describe(it) {
  if (it.kind === 'chan') return { title: it.name, sub: it.now ? it.now.title : (it.num ? `Channel ${it.num}` : 'Live') };
  if (it.type === 'episode') {
    const code = it.parentIndex != null && it.index != null ? `S${it.parentIndex}, E${it.index}` : '';
    return { title: it.grandparent || it.title, sub: [code, it.viewOffset && it.duration ? left(it.duration - it.viewOffset) : it.grandparent ? it.title : ''].filter(Boolean).join(' · ') };
  }
  if (it.type === 'season') return { title: it.title, sub: it.leafCount ? `${it.leafCount} episodes` : (it.parent || '') };
  if (it.type === 'video') return { title: it.title, sub: [it.channel, it.live ? (it.watching ? `${it.watching} watching` : 'Live') : it.duration ? fmt(it.duration) : ''].filter(Boolean).join(' · ') };
  if (it.type === 'playlist') return { title: it.title, sub: 'Playlist' };
  if (it.type === 'album') return { title: it.title, sub: [it.artist, it.year].filter(Boolean).join(' · ') };
  if (it.type === 'artist') return { title: it.title, sub: 'Artist' };
  if (it.type === 'mplaylist') return { title: it.title, sub: `${it.count || 0} songs` };
  if (it.type === 'track') return { title: it.title, sub: [it.artist, it.album].filter(Boolean).join(' · ') };
  if (it.type === 'show') return { title: it.title, sub: it.year ? `${it.year} · Series` : 'Series' };
  if (it.line != null) return { title: it.title, sub: it.line }; // (the service's own words for it: "Season 2", "40 min left")
  return { title: it.title, sub: [it.year, it.viewOffset && it.duration ? left(it.duration - it.viewOffset) : ''].filter(Boolean).join(' · ') };
}

const MUSIC_TYPES = ['album', 'artist', 'mplaylist', 'track'];
// Up Next is one queue for everything: music says what it is (a song, or an album, artist or playlist to play through).
const musicFrom = (it) => it.type === 'mplaylist' ? 'mpl' : it.type;
function upNextBody(it) {
  const { title, sub } = describe(it);
  const thumb = isMusic(it) ? (it.cover || it.thumb) : it.kind === 'chan' ? it.logo : (it.type === 'episode' || it.type === 'video' ? (it.thumb || it.art) : (it.art || it.thumb || it.poster));
  return { op: 'add', sk: it.sk, id: it.id, title, sub, thumb: thumb || '', live: it.kind === 'chan', ...(isMusic(it) ? { music: musicFrom(it) } : {}) };
}
// Play it now, for everyone: a video in the player, music in the music player.
const playNow = (it) => isMusic(it) ? cmd('music', { from: musicFrom(it), sk: it.sk, id: it.id }) : cmd('play', { sk: it.sk, id: it.id, ...(it.from && it.sk === 'youtube' ? { list: it.from } : {}) }); // (`from`: the YouTube playlist it was shown in, played through from it)
const isMusic = (it) => it && MUSIC_TYPES.includes(it.type);
const drillable = (it) => it.type === 'show' || it.type === 'season' || it.type === 'playlist' || isMusic(it);

function card(it, shape) {
  const i = cards.push(it) - 1;
  const { title, sub } = describe(it);
  if (isMusic(it)) shape = 'square';
  const url = isMusic(it) ? (it.cover || it.thumb) : shape === 'chan' ? it.logo : shape === 'poster' || shape === 'short' ? (it.poster || it.thumb) : (it.type === 'episode' || it.type === 'video' ? (it.thumb || it.art) : (it.art || it.thumb));
  const [w, h] = shape === 'short' ? [240, 427] : shape === 'poster' ? [240, 360] : shape === 'chan' || shape === 'square' ? [240, 240] : [400, 225];
  // Part watched: a bar inset at the foot of the picture over a soft shade, as on the vehicle's cards. (Its own class: the vehicle's stylesheet, loaded here too, has a `.bar` of its own, the header.)
  const prog = it.viewOffset && it.duration ? `<span class="c-shade" aria-hidden="true"></span><span class="c-prog" aria-hidden="true"><i data-w="${Math.min(100, it.viewOffset / it.duration * 100)}"></i></span>` : '';
  const sk = it.sk, id = it.id;
  const queued = queue.some(q => q.sk === sk && q.id === id);
  const add = drillable(it) && !isMusic(it) ? '' : `<button class="c-add press${queued ? ' on' : ''}" data-i="${i}" data-sk="${esc(sk)}" data-id="${esc(id)}" aria-label="Add ${esc(title)} to Up Next">${queued ? TICK : PLUS}</button>`;
  return `<div class="c ${shape}${it.type === 'artist' ? ' round' : ''}" data-sk="${esc(sk)}" data-id="${esc(id)}">
    <button class="c-hit press" data-i="${i}"><span class="c-art${shape === 'chan' ? `${tileClass(it)}" data-tile="` : ''}">${url ? `<img src="${esc(sized(url, w, h))}" alt="" loading="lazy" decoding="async"${shape === 'chan' ? logoAttrs(it) : ''}>` : `<span class="noimg">${esc(title)}</span>`}${prog}</span>
      <span class="c-t">${esc(title)}</span><span class="c-s">${esc(sub)}</span></button>${add}</div>`;
}
const rail = (title, items, shape = 'wide') => items.length ? `<section class="fade-in"><h2>${esc(title)}</h2><div class="rm-rail">${items.map(it => card(it, shape)).join('')}</div></section>` : '';
const grid = (items, shape = 'wide') => `<div class="cgrid ${shape === 'poster' ? 'posters' : shape === 'chan' ? 'chans' : ''} fade-in">${items.map(it => card(it, shape)).join('')}</div>`;

let stack = []; // drill-down history: [{label, show}]
let moreObserver = null;
$('browse').addEventListener('click', async (e) => {
  const wl = e.target.closest('[data-lib]');
  if (wl) { wallScroll = window.scrollY; tab = wl.dataset.lib; stack = []; renderNav(); window.scrollTo(0, 0); return showTab(); }
  if (e.target.closest('#back')) return goBack();
  if (e.target.closest('[data-mnext]') && mctx && mctx.item) {
    if (queue.some(q => q.sk === mctx.sk && q.id === mctx.id)) return toast('Already in Up Next');
    if (await queueOp(upNextBody(mctx.item))) toast('Added to Up Next');
    return;
  }
  const pt = e.target.closest('[data-pl]');
  if (pt) { const it = cards[Number(pt.dataset.pl)]; if (it) showChildren(it, it.title); return; }
  // A YouTube playlist: Play (from its first video) and Shuffle, for all of it.
  const pb = e.target.closest('[data-plplay]');
  if (pb) { const v = cards[Number(pb.dataset.i)]; if (v && !limited()) cmd('play', { sk: v.sk, id: v.id, list: v.from, ...(pb.dataset.plplay === 'shuffle' ? { shuffle: true } : {}) }); return; }
  const mb = e.target.closest('[data-mplay], [data-ti], [data-tm]');
  if (mb && mctx) {
    if (mb.dataset.tm !== undefined) return addSong(mctx.tracks[Number(mb.dataset.tm)], mb);
    // A song: that song now, then Up Next carries on (at Queue: into Up Next). Play and Shuffle: the whole album or playlist.
    if (mb.dataset.ti !== undefined) return limited() ? addSong(mctx.tracks[Number(mb.dataset.ti)], mb.parentElement.querySelector('[data-tm]')) : playSong(mctx.tracks[Number(mb.dataset.ti)]);
    if (limited()) return;
    cmd('music', { from: mctx.from, sk: mctx.sk, id: mctx.id, i: 0, ...(mb.dataset.mplay === 'shuffle' ? { shuffle: true } : {}) });
    return;
  }
  const add = e.target.closest('.c-add');
  if (add) return addCard(cards[Number(add.dataset.i)], add);
  const hit = e.target.closest('.c-hit');
  if (hit) {
    const it = cards[Number(hit.dataset.i)];
    if (it.type === 'track') return limited() ? addSong(it) : playSong(it);
    if (isMusic(it)) return showMusicItem(it);
    if (drillable(it)) return showChildren(it, describe(it).title);
    if (limited()) return addCard(it, hit.parentElement.querySelector('.c-add'));
    playOrAsk(it);
  }
});
// + on a card (and, at Queue, a tap on it): to the end of Up Next.
async function addCard(it, btn) {
  if (!it) return;
  if (queue.some(q => q.sk === it.sk && q.id === it.id)) { toast('Already in Up Next'); return; }
  if (btn) { btn.classList.add('on'); btn.innerHTML = TICK; }
  if (await queueOp(upNextBody(it))) toast('Added to Up Next');
  else renderQueue();
}

// Something is already playing in the car (a video or music): ask before replacing it for everyone.
function playOrAsk(it) {
  if (!playing() || (state.sk === it.sk && state.id === it.id)) return playNow(it);
  const { title } = describe(it);
  const queued = queue.find(q => q.sk === it.sk && q.id === it.id);
  openSheet(`<div class="sh-head"><h2>${esc(title)}</h2><button class="rm-chip" data-close>Cancel</button></div>
    <p class="sh-note" data-playing>${esc(state.title || 'Something')} is playing in the vehicle.</p>
    ${opt(false, 'Play now', 'data-how="now"')}${opt(false, 'Play next', 'data-how="next"')}${queued ? '' : opt(false, 'Add to Up Next', 'data-how="end"')}`,
  async (e) => {
    const b = e.target.closest('button[data-how]'); if (!b) return;
    const how = b.dataset.how;
    closeSheet();
    if (how === 'now') return playNow(it);
    if (!queued && !(await queueOp(upNextBody(it)))) return;
    if (how === 'next') { const mine = queue.find(x => x.sk === it.sk && x.id === it.id); if (mine && !(await queueOp({ op: 'move', qid: mine.qid, to: 0 }))) return; }
    toast(how === 'next' ? 'Plays next' : 'Added to Up Next');
  });
}

// Long-press a card (½ s, held still): Add to Up Next, Mark watched / unwatched, Remove
// from Continue Watching. Saved on Plex/Jellyfin, like the car's menu.
let press = null, pressFired = false;
const watchable = (it) => it && it.kind !== 'chan' && it.sk !== 'youtube' && !(sources.find(s => s.id === it.sk) || {}).noWatched && ['movie', 'episode', 'show', 'season'].includes(it.type); // (noWatched: the service keeps its own place)
$('browse').addEventListener('pointerdown', (e) => {
  const hit = e.target.closest('.c-hit'); if (!hit) return;
  pressFired = false;
  press = { x: e.clientX, y: e.clientY, timer: setTimeout(() => { pressFired = true; itemMenu(cards[Number(hit.dataset.i)], !!hit.closest('[data-cw]')); }, 500) };
});
const endPress = () => { if (press) clearTimeout(press.timer); press = null; };
$('browse').addEventListener('pointermove', (e) => { if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 10) endPress(); });
$('browse').addEventListener('pointerup', endPress);
$('browse').addEventListener('pointercancel', endPress);
$('browse').addEventListener('contextmenu', (e) => { if (e.target.closest('.c-hit')) e.preventDefault(); });
// The tap that ends a long press doesn't open the item.
$('browse').addEventListener('click', (e) => { if (pressFired && e.target.closest('.c-hit')) { e.stopImmediatePropagation(); e.preventDefault(); pressFired = false; } }, true);
function itemMenu(it, inContinue) {
  if (!it) return;
  if (it.type === 'track') return addSong(it);
  if (isMusic(it)) return;
  if (navigator.vibrate) try { navigator.vibrate(15); } catch {}
  const { title, sub } = describe(it);
  const acts = [];
  if (!drillable(it)) acts.push(['queue', queue.some(q => q.sk === it.sk && q.id === it.id) ? 'Already in Up Next' : 'Add to Up Next']);
  if (watchable(it) && !limited()) acts.push(it.type === 'show' || it.type === 'season' ? ['watched', `Mark ${it.type} watched`] : it.watched ? ['unwatched', 'Mark as unwatched'] : ['watched', 'Mark as watched']);
  if (watchable(it) && !limited() && (it.type === 'show' || it.type === 'season')) acts.push(['unwatched', `Mark ${it.type} unwatched`]);
  if (!acts.length) return;
  openSheet(`<div class="sh-head"><h2>${esc(title)}</h2><button class="rm-chip" data-close>Cancel</button></div>${sub ? `<p class="muted sh-sub">${esc(sub)}</p>` : ''}
    ${acts.map(([a, l]) => `<button class="pick-item press plain" data-act="${a}">${esc(l)}</button>`).join('')}`, async (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    closeSheet();
    try {
      if (b.dataset.act === 'queue') {
        if (queue.some(q => q.sk === it.sk && q.id === it.id)) return toast('Already in Up Next');
        const thumb = it.type === 'episode' || it.type === 'video' ? (it.thumb || it.art) : (it.art || it.thumb || it.poster);
        if (await queueOp({ op: 'add', sk: it.sk, id: it.id, title, sub, thumb: thumb || '' })) toast('Added to Up Next');
      } else {
        await api(`/api/src/${it.sk}/watched`, { body: { id: it.id, watched: b.dataset.act === 'watched' } });
        it.watched = b.dataset.act === 'watched'; it.viewOffset = 0;
        document.querySelectorAll(`.c[data-sk="${CSS.escape(it.sk)}"][data-id="${CSS.escape(it.id)}"] :is(.c-prog, .c-shade)`).forEach(x => x.remove());
        toast(it.watched ? 'Marked as watched' : 'Marked as unwatched');
      }
    } catch (err) { toast(err.message); }
  });
}

// ---- Browsing ----------------------------------------------------------------------

let tab = 'home';
let sections = []; // [{sk, key, title, source, type}]
let homes = [];

// The bar: Home, Watch, Music and Search. Watch and Music open on a wall of tiles, one per library
// or service, each made of its own artwork; a tile opens that library. Which side a library goes on
// comes from what the server says it is (a music library, or rows of music), so nothing here names a
// service and one added later finds its place.
let wallScroll = 0;
function libs() {
  const out = [];
  sections.forEach((s) => out.push({ key: `sec:${s.sk}/${s.key}`, label: s.title, via: s.title === s.source ? 'Your library' : s.source, group: s.type === 'music' ? 'music' : 'watch', kind: s.type === 'music' ? 'square' : s.type === 'live' ? 'chan' : 'poster', sec: s }));
  if (sources.some(x => x.kind === 'youtube')) out.push({ key: 'yt', label: 'YouTube', via: 'Recommended, subscriptions', group: 'watch', kind: 'wide' });
  const live = sources.filter(s => s.live);
  if (live.length) out.push({ key: 'tv', label: 'Live TV', via: live.map(s => s.name).join(', '), group: 'watch', kind: 'chan' });
  for (const { s, h } of homes) {
    const rows = h && h.browse ? h.browse.filter(r => r.items && r.items.length) : [];
    if (!h || !((h.browse && h.browse.length) || h.tabs || h.wait)) continue; // (a service with pages of its own, or one still being read, has its tile too)
    const items = rows.flatMap(r => r.items);
    const shape = shapeOf(items);
    out.push({ key: `src:${s.id}`, label: s.name, via: rows.length ? rows[0].title : '', group: shape === 'square' ? 'music' : 'watch', kind: shape === 'square' ? 'square' : 'wide', live: items.some(it => it.live) });
  }
  return out;
}
const libOf = (key) => libs().find(L => L.key === key);
const AREAS = { home: 'Home', watch: 'Watch', music: 'Music', search: 'Search' };
function renderNav() {
  $('rm-bar').querySelectorAll('[data-area]').forEach(b => { const on = b.dataset.area === area; b.classList.toggle('on', on); if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  const inLib = (area === 'watch' || area === 'music') && tab;
  const L = inLib ? libOf(tab) : null;
  const title = L ? L.label : AREAS[area];
  if ($('rm-h1').textContent !== title) $('rm-h1').textContent = title;
  $('rm-back').hidden = !(stack.length || inLib);
  $('rm-back').setAttribute('aria-label', stack.length ? 'Back' : `Back to ${AREAS[area]}`);
}
$('rm-bar').onclick = (e) => {
  const b = e.target.closest('[data-area]'); if (!b) return;
  const same = b.dataset.area === area;
  area = b.dataset.area;
  stack = [];
  if (same && area !== 'home' && area !== 'search' && !tab) { window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
  tab = area === 'home' ? 'home' : area === 'search' ? 'search' : null; // (Watch and Music open on their walls; a second tap goes back to them)
  showArea();
  window.scrollTo(0, 0);
};
$('rm-back').onclick = () => {
  if (stack.length) return goBack();
  if ((area === 'watch' || area === 'music') && tab) { tab = null; showArea(); window.scrollTo(0, wallScroll); }
};
function showArea() {
  renderNav();
  if ((area === 'watch' || area === 'music') && !tab) return showWalls(area);
  showTab();
}

// ---- Art walls ----
// A tile's wall: rows of the library's own artwork on a slant, posters for films and shows, covers for
// music, stills for videos and streams, logos for channels. Art already loaded is used at once; a
// library that has little shows what it has and fills in when its first page comes.
const WALL = { poster: [84, 126, 2], wide: [120, 68, 3], square: [86, 86, 2], chan: [86, 86, 2] };
const wallArt = {}, wallLoading = new Set();
const CHEV_R = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 5l7 7-7 7"></path></svg>';
const artOf = (it, kind) => kind === 'square' ? (it.cover || it.thumb) : kind === 'poster' ? (it.poster || it.thumb) : kind === 'chan' ? it.logo : (it.thumb || it.art);
const uniq = (a) => [...new Set(a.filter(Boolean))];
function artFor(L) {
  if (wallArt[L.key]) return wallArt[L.key];
  let items = [];
  if (L.sec && L.sec.type !== 'music') {
    const h = (homes.find(x => x.s.id === L.sec.sk) || {}).h;
    if (h) items = [...(h.continue || []), ...(h.rows || []).flatMap(r => r.items || [])].filter(it => it.section != null && String(it.section) === String(L.sec.key));
  }
  if (L.key.startsWith('src:')) { const h = (homes.find(x => x.s.id === L.key.slice(4)) || {}).h; if (h) items = (h.browse || []).flatMap(r => r.items || []); }
  const urls = uniq(items.map(it => artOf(it, L.kind)));
  if (urls.length >= 6) return (wallArt[L.key] = urls);
  loadArt(L);
  return urls;
}
async function loadArt(L) {
  if (wallLoading.has(L.key)) return;
  wallLoading.add(L.key);
  let items = [];
  try {
    if (L.sec && L.sec.type === 'music') { const h = await api(`/api/src/${L.sec.sk}/music/${enc(L.sec.key)}`); items = [...(h.rows || []).flatMap(r => r.items || []), ...(h.artists || []), ...(h.playlists || [])]; }
    else if (L.sec) items = (await api(`/api/src/${L.sec.sk}/section/${enc(L.sec.key)}?start=0`)).items || [];
    else if (L.key === 'yt') items = (await api('/api/yt/feed/home')).items || [];
    else if (L.key.startsWith('src:')) { // (a service still being read when the tiles were drawn: asked again once)
      const id = L.key.slice(4), at = homes.find(x => x.s.id === id);
      await new Promise(r => setTimeout(r, 4000));
      const h = await api(`/api/src/${enc(id)}/home`);
      if (at && !h.wait) at.h = h;
      items = (h.browse || []).flatMap(r => r.items || []);
    }
    else if (L.key === 'tv') {
      const sk = 'tv'; // (every provider together)
      items = (await api(`/api/src/${sk}/live/channels?group=${enc(':fav')}`)).channels || [];
      if (items.length < 6) { const g = await api(`/api/src/${sk}/live/groups`); const first = (g.groups || [])[0]; if (first) items = items.concat((await api(`/api/src/${sk}/live/channels?group=${enc(first.name)}`)).channels || []); }
    }
  } catch {}
  wallArt[L.key] = uniq([...(wallArt[L.key] || []), ...items.map(it => artOf(it, L.kind))]).slice(0, 24);
  const el = browse().querySelector(`[data-lib="${CSS.escape(L.key)}"]`);
  if (el && wallArt[L.key].length) el.outerHTML = wall(L);
}
function wall(L) {
  const urls = artFor(L);
  const [w, h, rowsN] = WALL[L.kind] || WALL.wide;
  const per = Math.ceil(660 / (w + 6)) + 1;
  let rows = '';
  if (urls.length) for (let r = 0; r < rowsN; r++) {
    let row = '';
    for (let i = 0; i < per; i++) row += `<i><img src="${esc(sized(urls[(i + r * 3) % urls.length], w * 2, h * 2))}" alt="" loading="lazy" decoding="async">${L.live && (i + r) % 3 === 0 ? '<b>LIVE</b>' : ''}</i>`;
    rows += `<span class="wall-row">${row}</span>`;
  }
  return `<button class="wall press k-${L.kind}${urls.length ? '' : ' empty'}" type="button" data-lib="${esc(L.key)}"><span class="wall-art" aria-hidden="true">${rows}</span><span class="wall-shade" aria-hidden="true"></span><span class="wall-txt"><b>${esc(L.label)}</b><span>${esc(L.via)}</span></span><span class="wall-go" aria-hidden="true">${CHEV_R}</span></button>`;
}
// A picture that won't load leaves no grey gap in a wall: its slot goes and the row closes up.
document.addEventListener('error', (e) => { const t = e.target; if (t && t.tagName === 'IMG' && t.closest('.wall-art')) t.parentElement.remove(); }, true);
function showWalls(g) {
  cards = [];
  const ls = libs().filter(L => L.group === g);
  browse().innerHTML = ls.length ? `<div class="walls fade-in">${ls.map(wall).join('')}</div>`
    : `<p class="muted">No ${g === 'music' ? 'music' : 'films, shows or videos'} yet. Add some from the vehicle’s Settings.</p>`;
  renderState();
}

// Each source's Home, asked all at once. The page is drawn once the libraries have answered (at most LIBS_MS), not
// after the slowest: a service read through the server's Chrome (`slow`: Prime Video, X, Apple TV…) can take 3 to 10 s.
// Each Home that comes later fills in where it belongs (homeLanded), a loading row standing in for it meanwhile.
const LIBS_MS = 4000;
let homesLeft = 0, drawn = false, landTimer = 0, homesAsk = 0;
async function loadSources() {
  const ask = ++homesAsk, list = sources.map(s => ({ s, h: null }));
  homes = list; homesLeft = sources.length; drawn = false;
  const asks = sources.map((s, i) => api(`/api/src/${s.id}/home`).catch(() => null).then(h => { if (ask !== homesAsk) return; list[i] = { s, h }; homesLeft--; if (drawn) homeLanded(); })); // (asked again meanwhile: the older answers let go)
  await Promise.race([Promise.all(asks.filter((_, i) => !sources[i].slow)), sleep(LIBS_MS)]);
  readHomes();
  drawn = true;
}
function readHomes() {
  sections = [];
  for (const { s, h } of homes) if (h && h.sections) for (const sec of h.sections) sections.push({ sk: s.id, key: sec.key, title: sec.title, source: s.name, type: sec.type });
  const cont = continueOrder(homes).map(x => x.it);
  const art = cont.find(it => it.art || it.thumb);
  firstArt = art ? sized(art.art || art.thumb, 720, 405) : '';
  if (!playing()) setBackdrop(firstArt);
}
// A Home that came late: the libraries read again and what shows drawn again if it is made from them (Home, the walls),
// several close together drawn once. A page opened from a card is left as it is.
function homeLanded() {
  clearTimeout(landTimer);
  landTimer = setTimeout(() => {
    readHomes();
    if (stack.length) return;
    if (area === 'home' && tab === 'home') showHome().catch(() => {});
    else if ((area === 'watch' || area === 'music') && !tab) showWalls(area);
    else renderNav();
  }, 250);
}

const browse = () => $('browse');
function setBrowse(html) { cards = []; browse().innerHTML = html; renderState(); }

async function showTab() {
  browse().innerHTML = '<div class="rm-wait" aria-label="Loading"><span class="sk"></span><span class="sk"></span><span class="sk"></span></div>';
  try {
    if (tab === 'home') return await showHome();
    if (tab === 'tv') return await showTv();
    if (tab === 'search') return showSearch();
    if (tab === 'yt') return await showYt();
    if (tab.startsWith('src:')) return await showBrowse(tab.slice(4));
    const sec = sections.find(s => tab === `sec:${s.sk}/${s.key}`); // (by name, not place: a library whose Home came late is put among the others)
    if (sec) return await showSection(sec);
  } catch (err) { if (err.message !== 'not paired') browse().innerHTML = `<p class="err">${esc(err.message)}</p>`; }
}

// A source's own rows (`browse` in its Home): Twitch's Following and Live now, Netflix's, Prime Video's and Apple TV's
// rows, and any service added later. Read again each time the tab opens, as what's live or new changes.
// A Home with `tabs` has pages of its own (Prime Video's Home, Movies, Live TV…), as chips over its rows. One that says
// `wait` couldn't be read just now (the service is opening or playing a title): its placeholders stay and it is asked again.
const browseTab = {}; // per source: the page of its own shown
const WAIT_HTML = '<div class="rm-wait" aria-label="Loading"><span class="sk"></span><span class="sk"></span><span class="sk"></span></div>';
async function showBrowse(id, tries = 0) {
  const s = sources.find(x => x.id === id), page = browseTab[id] || '';
  const h = await api(`/api/src/${enc(id)}/home${page ? `?tab=${enc(page)}` : ''}`);
  const at = homes.find(x => x.s.id === id); if (at && !page && !h.wait) at.h = h;
  if (tab !== `src:${id}` || (browseTab[id] || '') !== page) return;
  cards = [];
  const on = h.tab || page;
  const chips = Array.isArray(h.tabs) && h.tabs.length > 1 ? `<div class="chips-row">${h.tabs.map(([k, l]) => `<button class="${k === on ? 'on' : ''}" data-btab="${esc(k)}">${esc(l)}</button>`).join('')}</div>` : '';
  const rows = (h.browse || []).filter(r => r.items && r.items.length);
  if (h.wait && !rows.length) {
    // (Asked again every few seconds for a minute; then said, with a way to ask again.)
    browse().innerHTML = chips + (tries < 12 ? WAIT_HTML : `<p class="muted">${esc(s ? s.name : 'This')} isn’t ready yet.</p><button class="rm-chip" data-again>Try again</button>`);
    wireTabs(id);
    const again = browse().querySelector('[data-again]'); if (again) again.onclick = () => { browse().innerHTML = chips + WAIT_HTML; wireTabs(id); showBrowse(id).catch(() => {}); };
    if (tries < 12) setTimeout(() => { if (tab === `src:${id}` && (browseTab[id] || '') === page) showBrowse(id, tries + 1).catch(() => {}); }, 5000);
    renderState();
    return;
  }
  // One row alone (Twitch with nobody you follow live) fills the page as a grid instead of one long strip.
  browse().innerHTML = chips + (rows.length === 1 ? `<h2>${esc(rows[0].title)}</h2>${grid(rows[0].items, shapeOf(rows[0].items))}`
    : rows.map(r => rail(r.title, r.items, shapeOf(r.items))).join('') || `<p class="muted">Nothing on ${esc(s ? s.name : 'this')} right now.</p>`);
  wireTabs(id);
  renderState();
}
function wireTabs(id) {
  const on = browse().querySelector('[data-btab].on'), strip = on && on.parentElement;
  if (on) { const a = on.getBoundingClientRect(), s = strip.getBoundingClientRect(); if (a.right > s.right) strip.scrollLeft += a.right - s.right + 16; } // (the page shown is in view in its strip)
  browse().querySelectorAll('[data-btab]').forEach(b => { b.onclick = () => {
    if (b.classList.contains('on')) return;
    browseTab[id] = b.dataset.btab;
    browse().querySelectorAll('[data-btab]').forEach(x => x.classList.toggle('on', x === b));
    const chips = browse().querySelector('.chips-row');
    browse().innerHTML = ''; if (chips) browse().appendChild(chips); browse().insertAdjacentHTML('beforeend', WAIT_HTML);
    showBrowse(id).catch(err => { if (err.message !== 'not paired') browse().insertAdjacentHTML('beforeend', `<p class="err">${esc(err.message)}</p>`); });
  }; });
}
// The shape a row of cards takes from what's in it: covers square, films and shows as posters, videos wide.
function shapeOf(items) {
  if (items.length && items.every(isMusic)) return 'square';
  if (items.some(it => ['movie', 'show', 'season'].includes(it.type) && (it.poster || !it.art))) return 'poster';
  return 'wide';
}

async function showHome() {
  if (!sources.length) { setBrowse('<p class="muted">No media yet. Add some from the vehicle’s Settings.</p>'); return; }
  cards = [];
  const cont = continueOrder(homes).map(x => x.it);
  const rows = homes.flatMap(({ h }) => h ? h.rows || [] : []);
  const live = sources.filter(s => s.live);
  let favs = [];
  if (live.length) favs = (await api(`/api/src/tv/live/channels?group=${enc(':fav')}`).catch(() => ({ channels: [] }))).channels;
  const html = rail('Continue Watching', cont).replace('<section class="fade-in">', '<section class="fade-in" data-cw>')
    + rows.map(r => rail(r.title, r.items, 'wide')).join('')
    + rail('Your Channels', favs.map(c => ({ ...c, kind: 'chan' })), 'chan')
    + (homesLeft > 0 ? WAIT_HTML : ''); // (a service still being read: its rows come in its place)
  browse().innerHTML = html || '<p class="muted">Pick a library above.</p>';
  renderState();
}

// Plex and Jellyfin libraries: Recommended, the whole Library (sort, Unwatched, A–Z) and
// Genres, like the car. IPTV keeps its plain grid with category chips.
const LIB_SORTS = [['title', 'A–Z'], ['added', 'Recently added'], ['year', 'Year'], ['rating', 'Rating']];
const libOpts = {}; // per library: {view, sort, unwatched, genre}
async function showLibrary(sec) {
  const k = `${sec.sk}/${sec.key}`;
  const o = libOpts[k] || (libOpts[k] = { view: 'rec', sort: 'title', unwatched: false, genre: null });
  const x = (what, qs = '') => api(`/api/src/${sec.sk}/section/${enc(sec.key)}/${what}${qs}`);
  const views = [['rec', 'Recommended'], ['all', 'Library'], ['genres', 'Genres']];
  const head = `<div class="chips-row">${views.map(([v, l]) => `<button class="${o.view === v ? 'on' : ''}" data-view="${v}">${l}</button>`).join('')}</div>`;
  const wire = () => browse().querySelectorAll('[data-view]').forEach(b => { b.onclick = () => { o.view = b.dataset.view; if (o.view !== 'all') o.genre = null; showLibrary(sec); }; });
  cards = [];
  if (o.view === 'rec') {
    const r = await x('rows');
    if (!r.rows.length) { o.view = 'all'; return showLibrary(sec); }
    browse().innerHTML = head + r.rows.map(row => rail(row.title, row.items, 'poster')).join('');
    wire(); renderState(); return;
  }
  if (o.view === 'genres') {
    const r = await x('genres');
    browse().innerHTML = `${head}<div class="genre-list fade-in">${r.genres.map(g => `<button class="press" data-genre="${esc(g.id)}" data-name="${esc(g.title)}">${esc(g.title)}</button>`).join('') || '<p class="muted">No genres here.</p>'}</div>`;
    wire();
    browse().querySelectorAll('[data-genre]').forEach(b => { b.onclick = () => { o.view = 'all'; o.genre = { id: b.dataset.genre, title: b.dataset.name }; showLibrary(sec); }; });
    renderState(); return;
  }
  const qs = () => `sort=${o.sort}${o.unwatched ? '&unwatched=1' : ''}${o.genre ? `&genre=${enc(o.genre.id)}` : ''}`;
  const q = (s) => `/api/src/${sec.sk}/section/${enc(sec.key)}?start=${s}&${qs()}`;
  const first = await api(q(0));
  browse().innerHTML = `${head}<div class="chips-row">${o.genre ? `<button class="on" data-clear-genre>${esc(o.genre.title)} ✕</button>` : ''}${LIB_SORTS.map(([v, l]) => `<button class="${o.sort === v ? 'on' : ''}" data-sort="${v}">${l}</button>`).join('')}<button class="${o.unwatched ? 'on' : ''}" data-unw>Unwatched</button></div>
    <div class="az-row" id="az" hidden></div><div id="sec-items"></div><div id="sec-end"></div>`;
  wire();
  browse().querySelectorAll('[data-sort]').forEach(b => { b.onclick = () => { o.sort = b.dataset.sort; showLibrary(sec); }; });
  browse().querySelector('[data-unw]').onclick = () => { o.unwatched = !o.unwatched; showLibrary(sec); };
  const cg = browse().querySelector('[data-clear-genre]'); if (cg) cg.onclick = () => { o.genre = null; showLibrary(sec); };
  let start = 0, total = first.total, loading = false;
  const add = (r) => { $('sec-items').insertAdjacentHTML('beforeend', grid(r.items, 'poster')); start = r.start + r.items.length; total = r.items.length ? r.total : start; renderState(); };
  add(first);
  if (!first.items.length) $('sec-items').innerHTML = `<p class="muted">${o.unwatched ? 'Everything here has been watched.' : 'Nothing here.'}</p>`;
  if (moreObserver) moreObserver.disconnect();
  moreObserver = new IntersectionObserver(async (es) => {
    if (!es[0].isIntersecting || loading || start >= total || !$('sec-end')) return;
    loading = true;
    try { add(await api(q(start))); } catch {}
    loading = false;
  }, { rootMargin: '1200px 0px' });
  moreObserver.observe($('sec-end'));
  // A–Z: a strip of the letters that exist; tap one to jump there.
  if (o.sort === 'title' && total > 40) {
    x('letters', `?${qs()}`).then(r => {
      const az = $('az'); if (!az || !r.letters.length) return;
      az.innerHTML = r.letters.map(l => `<button data-off="${l.offset}">${esc(l.letter)}</button>`).join('');
      az.hidden = false;
      az.onclick = async (e) => {
        const b = e.target.closest('[data-off]'); if (!b || loading) return;
        loading = true;
        az.querySelectorAll('button').forEach(z => z.classList.toggle('on', z === b));
        try { const r2 = await api(q(Number(b.dataset.off))); cards = []; $('sec-items').innerHTML = ''; add(r2); window.scrollTo({ top: Math.max(0, $('sec-items').offsetTop - 120), behavior: 'smooth' }); } catch {}
        loading = false;
      };
    }).catch(() => {});
  }
}

async function showSection(sec, group) {
  if (sec.type === 'music') return showMusicLib(sec);
  const src = sources.find(s => s.id === sec.sk);
  if (!group && src && (src.kind === 'plex' || src.kind === 'jellyfin') && sec.type !== 'live') return showLibrary(sec);
  let start = 0;
  const shape = sec.type === 'live' ? 'chan' : 'poster';
  const q = (s) => `/api/src/${sec.sk}/section/${enc(sec.key)}?start=${s}${group ? `&group=${enc(group)}` : ''}`;
  const first = await api(q(0));
  cards = [];
  const groups = first.groups && first.groups.length > 1
    ? `<div class="chips-row"><button class="${group ? '' : 'on'}" data-group="">All</button>${first.groups.map(g => `<button class="${g === group ? 'on' : ''}" data-group="${esc(g)}">${esc(g)}</button>`).join('')}</div>` : '';
  browse().innerHTML = `${groups}<div id="sec-items"></div><div id="sec-end"></div>`;
  let total = first.total, loading = false;
  const add = (r) => {
    $('sec-items').insertAdjacentHTML('beforeend', grid(r.items, shape));
    start = r.start + r.items.length;
    total = r.items.length ? r.total : start;
    renderState();
  };
  add(first);
  if (moreObserver) moreObserver.disconnect();
  moreObserver = new IntersectionObserver(async (es) => {
    if (!es[0].isIntersecting || loading || start >= total || !$('sec-end')) return;
    loading = true;
    try { add(await api(q(start))); } catch {}
    loading = false;
  }, { rootMargin: '800px 0px' });
  moreObserver.observe($('sec-end'));
  browse().querySelectorAll('[data-group]').forEach(b => { b.onclick = () => showSection(sec, b.dataset.group || undefined); });
}

// ---- Music (Plex, Jellyfin) ----------------------------------------------------------------------
// A music library: For you (its rows, artists, playlists), Albums, Artists, Playlists.
// Album, artist and playlist pages play on the car (Play, Shuffle, a song); + on a song
// puts it next or at the end of the car's queue.
let mctx = null; // the music page on screen: {from, sk, id, tracks}
const mOpts = {};
async function showMusicLib(sec) {
  const k = `${sec.sk}/${sec.key}`;
  const o = mOpts[k] || (mOpts[k] = { view: 'foryou' });
  mctx = null;
  const views = [['foryou', 'For you'], ['albums', 'Albums'], ['artists', 'Artists'], ['playlists', 'Playlists']];
  const head = `<div class="chips-row">${views.map(([v, l]) => `<button class="${o.view === v ? 'on' : ''}" data-mview="${v}">${l}</button>`).join('')}</div>`;
  const wire = () => browse().querySelectorAll('[data-mview]').forEach(b => { b.onclick = () => { o.view = b.dataset.mview; showMusicLib(sec); }; });
  if (o.view === 'foryou' || o.view === 'playlists') {
    const h = await api(`/api/src/${sec.sk}/music/${enc(sec.key)}`);
    cards = [];
    browse().innerHTML = head + (o.view === 'playlists'
      ? (h.playlists.length ? grid(h.playlists, 'square') : `<p class="muted">No playlists yet. Make them in ${{ jellyfin: 'Jellyfin', ytmusic: 'YouTube Music', spotify: 'Spotify' }[(sources.find(s => s.id === sec.sk) || {}).kind] || 'Plex'}.</p>`)
      : h.rows.map(r => rail(r.title, r.items, 'square')).join('') + rail('Artists', h.artists, 'square') + rail('Playlists', h.playlists, 'square'));
    wire(); renderState();
    return;
  }
  let start = 0, total = Infinity, loading = false;
  cards = [];
  browse().innerHTML = `${head}<div id="sec-items"></div><div id="sec-end"></div>`;
  wire();
  const more = async () => {
    if (loading || start >= total || !$('sec-items')) return;
    loading = true;
    try {
      const r = await api(`/api/src/${sec.sk}/music/${enc(sec.key)}/${o.view}?start=${start}`);
      if (!$('sec-items')) return;
      $('sec-items').insertAdjacentHTML('beforeend', `<div class="cgrid squares">${r.items.map(it => card(it, 'square')).join('')}</div>`);
      start = r.start + r.items.length; total = r.items.length ? r.total : start;
      renderState();
    } catch {} finally { loading = false; }
  };
  await more();
  if (moreObserver) moreObserver.disconnect();
  moreObserver = new IntersectionObserver((es) => { if (es[0].isIntersecting) more(); }, { rootMargin: '800px 0px' });
  moreObserver.observe($('sec-end'));
}
const mlen = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
function trackRows(tracks, covers) {
  return `<ol class="trk-list">${tracks.map((t, i) => `<li class="trk" data-tid="${esc(`${t.sk}/${t.id}`)}"><button class="trk-hit press" data-ti="${i}">
    ${covers && (t.cover || t.thumb) ? `<img src="${esc(sized(t.cover || t.thumb, 96, 96))}" alt="" loading="lazy">` : `<span class="trk-n">${t.index || i + 1}</span>`}
    <span class="trk-t"><b>${esc(t.title)}</b>${covers ? `<span>${esc([t.artist, t.album].filter(Boolean).join(' · '))}</span>` : ''}</span>
    <span class="trk-d">${t.duration ? mlen(t.duration) : ''}</span></button>
    <button class="trk-more press" data-tm="${i}" aria-label="Add ${esc(t.title)} to Up Next">${queue.some(q => q.sk === t.sk && q.id === t.id) ? TICK : PLUS}</button></li>`).join('')}</ol>`;
}
async function showMusicItem(it) {
  const prev = browse().innerHTML, prevCards = cards, prevScroll = window.scrollY;
  browse().innerHTML = '<div class="rm-wait" aria-label="Loading"><span class="sk"></span><span class="sk"></span><span class="sk"></span></div>';
  try {
    const from = it.type === 'mplaylist' ? 'mpl' : it.type;
    const r = from === 'mpl' ? await api(`/api/src/${it.sk}/mpl/${enc(it.id)}`) : await api(`/api/src/${it.sk}/children/${enc(it.id)}`);
    stack.push({ html: prev, cards: prevCards, scroll: prevScroll, mctx });
    cards = [];
    const items = r.items || [];
    const tracks = items.filter(t => t.type === 'track');
    mctx = { from, sk: it.sk, id: it.id, tracks, item: it };
    const art = it.cover || it.thumb;
    const sub = from === 'album' ? [it.artist, it.year, `${tracks.length} songs`].filter(Boolean).join(' · ') : from === 'artist' ? `${items.length} album${items.length === 1 ? '' : 's'}` : `${tracks.length} songs`;
    browse().innerHTML = `<div class="crumbs"><button class="press" id="back"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"></path></svg>Back</button></div>
      <div class="m-head${from === 'artist' ? ' round' : ''}">${art ? `<img src="${esc(sized(art, 300, 300))}" alt="">` : ''}<div><h2>${esc(it.title)}</h2><p class="muted">${esc(sub)}</p></div></div>
      <div class="m-btns"><button class="btn press" data-mplay="play">${PLAY}Play</button><button class="btn ghost press" data-mplay="shuffle">${SHUFFLE}Shuffle</button><button class="btn ghost press" data-mnext>${PLUS}Up Next</button></div>
      ${from === 'artist' ? `<div class="cgrid squares">${items.filter(x => x.type === 'album').map(a => card(a, 'square')).join('')}</div>` : trackRows(tracks, from === 'mpl')}`;
    renderState();
    window.scrollTo({ top: Math.max(0, browse().offsetTop - 80), behavior: 'smooth' });
  } catch (err) { browse().innerHTML = `<p class="err">${esc(err.message)}</p>`; }
}
// A song plays at a tap, on its own; when it ends the vehicle goes on to Up Next.
function playSong(t) {
  if (!t) return;
  playNow(t);
  toast(`Playing ${t.title}`);
}
// + on a song puts it at the end of Up Next (a tap on its row there plays it sooner).
async function addSong(t, btn) {
  if (!t) return;
  if (queue.some(q => q.sk === t.sk && q.id === t.id)) return toast('Already in Up Next');
  if (btn) btn.innerHTML = TICK;
  if (await queueOp(upNextBody(t))) toast('Added to Up Next');
  else if (btn) btn.innerHTML = PLUS;
}

async function showChildren(it, label) {
  const prev = browse().innerHTML;
  const prevCards = cards;
  const prevScroll = window.scrollY;
  browse().innerHTML = '<div class="rm-wait" aria-label="Loading"><span class="sk"></span><span class="sk"></span><span class="sk"></span></div>';
  const r = await api(it.type === 'playlist' ? `/api/src/youtube/children/${enc(it.id)}` : `/api/src/${it.sk}/children/${enc(it.id)}`).catch(err => ({ error: err.message }));
  if (r.error) { browse().innerHTML = `<p class="err">${esc(r.error)}</p>`; return; }
  stack.push({ html: prev, cards: prevCards, scroll: prevScroll, mctx });
  cards = [];
  const kids = r.items || [], pl = it.type === 'playlist' ? it.id : '';
  if (pl) for (const k of kids) k.from = pl;
  const first = Math.max(0, kids.findIndex(k => !k.live)); // (a live one is no place to start a playlist: it never ends)
  const shape = kids.some(k => k.type === 'season') ? 'poster' : 'wide';
  browse().innerHTML = `<div class="crumbs"><button class="press" id="back"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"></path></svg>Back</button></div>
    <h2>${esc(r.title || label)}</h2>${pl && kids.length && !limited() ? `<div class="m-btns"><button class="btn press" data-plplay="play" data-i="${first}">${PLAY}Play</button><button class="btn ghost press" data-plplay="shuffle" data-i="${first}">${SHUFFLE}Shuffle</button></div>` : ''}${grid(kids, shape)}`;
  renderState();
  window.scrollTo({ top: Math.max(0, browse().offsetTop - 80), behavior: 'smooth' });
}

async function goBack() {
  const p = stack.pop();
  if (!p) return showTab();
  if (!stack.length) { await showTab(); window.scrollTo(0, p.scroll); return; } // the tab itself: reload it so its buttons work
  browse().innerHTML = p.html; cards = p.cards; mctx = p.mctx || null; renderQueue(); renderState();
  window.scrollTo(0, p.scroll);
}

// Search as you type: every library, plus YouTube.
let searchSeq = 0, searchQ = '';
function showSearch() {
  cards = [];
  browse().innerHTML = `<form class="rm-search" id="s-form"><input id="s-q" type="search" placeholder="Search everything" autocomplete="off" enterkeyhint="search" value="${esc(searchQ)}" aria-label="Search"></form><div id="s-body"><p class="muted">Type to search.</p></div>`;
  let t = 0;
  // (A service that couldn't be searched just now, as while it plays a title, says `wait`: its row waits in grey, or says
  //  why, and that service alone is asked again every few seconds for a couple of minutes while the words stand.)
  const waitRow = (s, r) => `<section class="fade-in" data-wait-sk="${esc(s.id)}"><h2>${esc(s.name)}</h2>${r.busy ? `<p class="muted">${esc(s.name)} can be searched once what’s playing on it stops.</p>` : WAIT_HTML}</section>`;
  const retry = (my, list, tries) => setTimeout(async () => {
    const still = [];
    for (const s of list) {
      if (my !== searchSeq || tab !== 'search' || !$('s-body')) return;
      const r = await api(`/api/src/${s.id}/search?q=${enc(searchQ)}`).catch(() => ({ wait: true }));
      const el = my === searchSeq && $('s-body') && $('s-body').querySelector(`[data-wait-sk="${CSS.escape(s.id)}"]`);
      if (!el) continue;
      const found = (r.items || []).filter(it => !isMusic(it));
      if (r.wait && !found.length) { still.push(s); el.outerHTML = waitRow(s, r); continue; }
      el.outerHTML = found.length ? rail(s.name, found, shapeOf(found)) : '';
      renderState();
    }
    if (still.length && tries < 24) retry(my, still, tries + 1);
  }, 5000);
  const run = async () => {
    const q = $('s-q').value.trim(); searchQ = q;
    const my = ++searchSeq;
    if (q.length < 2) { $('s-body').innerHTML = '<p class="muted">Type to search.</p>'; return; }
    const res = await Promise.all(sources.filter(s => !s.noSearch).map(s => api(`/api/src/${s.id}/search?q=${enc(q)}`).then(r => ({ s, r })).catch(() => ({ s, r: { items: [], channels: [] } }))));
    if (my !== searchSeq || !$('s-body')) return;
    cards = [];
    // A row per source, named after it, shaped by what it found; live channels from all of them together.
    const chans = res.flatMap(x => (x.r.channels || []).map(c => ({ ...c, kind: 'chan' })));
    // (A source with both, Plex: films and shows in one row, its music in another, so a row's cards match.)
    const rows = res.flatMap(x => { const all = x.r.items || [], tunes = all.filter(isMusic), rest = all.filter(it => !isMusic(it));
      return [[x.s.name, rest], [rest.length ? `${x.s.name} · Music` : x.s.name, tunes]].filter(([, a]) => a.length); });
    const waiting = res.filter(x => x.r.wait && !(x.r.items || []).length);
    const html = rows.map(([t, a]) => rail(t, a, shapeOf(a))).join('') + waiting.map(x => waitRow(x.s, x.r)).join('') + rail('Channels', chans, 'chan');
    $('s-body').innerHTML = html || '<p class="muted">No matches.</p>';
    renderState();
    if (waiting.length) retry(my, waiting.map(x => x.s), 0);
  };
  $('s-q').oninput = () => { clearTimeout(t); t = setTimeout(run, 300); };
  $('s-form').onsubmit = (e) => { e.preventDefault(); clearTimeout(t); $('s-q').blur(); run(); };
  if (searchQ) run(); else $('s-q').focus();
}

// YouTube: search, paste a link, or pick from the feed. Its playlists: a tap opens one (showChildren).
const ytLists = (list) => list.length ? `<section class="fade-in"><h2>Playlists</h2><div class="rm-rail">${list.map(p => `<button class="rm-pl press" data-pl="${cards.push(p) - 1}">${ICONS.yt}<b>${esc(p.title)}</b></button>`).join('')}</div></section>` : '';
const ytId = (s) => (String(s).match(/(?:v=|youtu\.be\/|shorts\/|live\/|embed\/)([\w-]{11})/) || String(s).match(/^([\w-]{11})$/) || [])[1];
async function showYt(q) {
  cards = [];
  browse().innerHTML = `<form class="rm-search" id="yt-form"><input id="yt-q" type="search" placeholder="Search YouTube or paste a link" autocomplete="off" enterkeyhint="search" value="${esc(q || '')}" aria-label="Search YouTube"></form>
    <div id="yt-body"><div class="rm-wait" aria-label="Loading"><span class="sk"></span><span class="sk"></span><span class="sk"></span></div></div>`;
  $('yt-form').onsubmit = (e) => {
    e.preventDefault();
    const v = $('yt-q').value.trim();
    const id = ytId(v);
    $('yt-q').blur();
    if (id && !limited()) { cmd('play', { sk: 'youtube', id }); return; } // (at Queue a link is searched for: its card adds it)
    if (v) showYt(v);
  };
  if (q) {
    const r = await api(`/api/src/youtube/search?q=${enc(q)}`);
    $('yt-body').innerHTML = r.items.length ? `<h2>Results</h2>${grid(r.items, 'wide')}` : '<p class="muted">No matches.</p>';
  } else {
    const [home, subs, lib] = await Promise.all([api('/api/yt/feed/home').catch(() => ({ items: [] })), api('/api/yt/feed/subs').catch(() => ({ items: [] })), api('/api/yt/feed/library').catch(() => ({}))]);
    const vids = home.items || [];
    const html = rail('Recommended', vids.slice(0, 12)) + ytLists(lib.playlists || []) + rail('Shorts', home.shorts || [], 'short') + rail('Subscriptions', subs.items || []) + (vids.length > 12 ? rail('More for you', vids.slice(12)) : '');
    $('yt-body').innerHTML = html || `<p class="muted">${home.signedOut ? 'Search above, or sign in to YouTube on the vehicle for recommendations.' : 'Nothing here.'}</p>`;
  }
  renderState();
}

async function showTv(group) {
  const sk = 'tv'; // (every provider together, as on the vehicle)
  const g = await api(`/api/src/${sk}/live/groups`);
  const shown = g.groups;
  if (!group) group = g.favorites ? ':fav' : g.recent ? ':recent' : (shown[0] || {}).name || '';
  const chip = (v, l) => `<button class="${v === group ? 'on' : ''}" data-tv="${esc(v)}">${esc(l)}</button>`;
  cards = [];
  browse().innerHTML = `<div class="chips-row">${g.favorites ? chip(':fav', '★ Favorites') : ''}${g.recent ? chip(':recent', 'Recent') : ''}${shown.map(x => chip(x.name, x.name)).join('')}</div><div id="chans"><div class="rm-wait" aria-label="Loading"><span class="sk"></span><span class="sk"></span><span class="sk"></span></div></div>`;
  browse().querySelectorAll('[data-tv]').forEach(b => { b.onclick = () => showTv(b.dataset.tv); });
  const r = await api(`/api/src/${sk}/live/channels?group=${enc(group)}`);
  $('chans').innerHTML = r.channels.length ? grid(r.channels.map(c => ({ ...c, kind: 'chan' })), 'chan') : '<p class="muted">Nothing here.</p>';
  renderState();
}

// ---- Start ----------------------------------------------------------------------------

function listen() {
  if (events) events.close();
  events = new EventSource('/api/remote/events');
  events.addEventListener('state', (e) => { state = JSON.parse(e.data); stateAt = Date.now(); renderState(); });
  events.addEventListener('queue', (e) => { queue = JSON.parse(e.data) || []; renderQueue(); });
  // Settings changed (a source or library added or removed…): refresh the tabs, and leave a tab that's gone.
  events.addEventListener('settings', async () => {
    try {
      const s = await api('/api/remote/session');
      sources = s.sources || [];
      await loadSources();
      for (const k in wallArt) delete wallArt[k];
      // A library that's gone: back to its side's wall.
      if ((area === 'watch' || area === 'music') && (!tab || !(libOf(tab) || (homesLeft > 0 && sources.some(x => tab.startsWith(`sec:${x.id}/`)))))) { tab = null; stack = []; showArea(); } // (a Home still on its way: its libraries aren't known gone)
      else renderNav();
    } catch {}
  });
  events.addEventListener('phones', (e) => { phones = JSON.parse(e.data) || []; renderPhones(); });
  // This phone's level, set on the vehicle (also sent as the stream opens): its controls come or go at once, the chip pulses.
  events.addEventListener('level', (e) => {
    let lv = ''; try { lv = JSON.parse(e.data).level; } catch {}
    if (!me || (lv !== 'queue' && lv !== 'control') || lv === me.level) return;
    me.level = lv;
    if (lv === 'queue' && $('sheet-card').querySelector('[data-how], [data-sub], [data-qi], [data-take]')) closeSheet(); // (a question or a picker that acts on what plays)
    renderState(); renderQueue(); renderPhones();
    pulseChip($('lvl').firstElementChild);
    toast(lv === 'control' ? 'The vehicle gave you Control' : 'The vehicle set you to Queue');
  });
  events.addEventListener('kicked', (e) => { let why = ''; try { why = (JSON.parse(e.data) || {}).why || ''; } catch {} showJoin(why === 'idle' ? 'This phone was idle for 30 minutes, so the vehicle let it go. Scan the code on the vehicle to reconnect.' : 'This phone was disconnected. Scan the code on the vehicle to reconnect.'); });
  events.onerror = () => {
    if (!events || events.readyState !== EventSource.CLOSED) return;
    setTimeout(listen, 3000);
  };
}
// The server didn't answer (no signal, or it's updating): say so, and keep trying.
let offlineTimer = null;
function showOffline() {
  $('join').hidden = true; $('app').hidden = true; $('offline').hidden = false;
  $('offline-retry').onclick = () => { clearTimeout(offlineTimer); start(); };
  clearTimeout(offlineTimer);
  offlineTimer = setTimeout(start, 5000);
}

async function start() {
  let s;
  try { s = await api('/api/remote/session'); }
  catch (err) { if (err.message !== 'not paired') showOffline(); return; }
  clearTimeout(offlineTimer);
  $('offline').hidden = true;
  $('join').hidden = true; $('app').hidden = false;
  sources = s.sources || [];
  me = s.me;
  queue = s.queue || [];
  phones = s.phones || [];
  state = s.state || { view: 'offline' }; stateAt = Date.now();
  renderState(); renderQueue(); renderPhones();
  listen();
  await loadSources();
  showArea();
}

(async () => {
  const hash = new URLSearchParams(location.hash.slice(1));
  const code = clean(hash.get('c'));
  history.replaceState(null, '', location.pathname + location.search); // keep the code out of history
  if (code.length === 8) {
    try { await join(code); } catch (err) { showJoin(err.message); $('join-code').value = pretty(code); return; }
  }
  start();
})();

// ---- A mouse on a computer ----------------------------------------------------------------------
// Sideways strips (tabs, rows of cards, chips, A–Z) scroll by dragging with the mouse, as a finger
// does; a drag isn't taken for a click, and a row still settles on whole cards when let go.
(() => {
  const STRIPS = '.rm-rail, .chips-row, .az-row';
  let d = null, moved = false;
  document.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'mouse') return;
    moved = false;
    if (e.button !== 0) return;
    const el = e.target.closest(STRIPS);
    if (!el || el.scrollWidth <= el.clientWidth) return;
    d = { el, x: e.clientX, left: el.scrollLeft };
  });
  document.addEventListener('pointermove', (e) => {
    if (!d) return;
    const dx = e.clientX - d.x;
    if (!moved && Math.abs(dx) < 6) return;
    if (!moved) { moved = true; d.el.style.scrollSnapType = 'none'; d.el.style.cursor = 'grabbing'; }
    d.el.scrollLeft = d.left - dx;
  });
  const end = () => {
    if (!d) return;
    const el = d.el;
    if (moved) { el.style.scrollSnapType = ''; el.style.cursor = ''; el.scrollBy({ left: 1 }); el.scrollBy({ left: -1 }); } // (snapping back on: it settles on a card)
    d = null;
  };
  document.addEventListener('pointerup', end);
  document.addEventListener('pointercancel', end);
  // The click that ends a drag isn't a tap on what's under the mouse.
  document.addEventListener('click', (e) => { if (moved) { moved = false; e.stopPropagation(); e.preventDefault(); } }, true);
  document.addEventListener('dragstart', (e) => { if (e.target.closest && e.target.closest(STRIPS)) e.preventDefault(); }); // (no image ghost)
})();

// ---- Sheets go away by a drag down ------------------------------------------------------------
// By the handle or the title, with a finger or a mouse: past a third of its height, or a quick
// flick, it closes; short of that it springs back.
(() => {
  const sheet = $('sheet-card');
  let d = null;
  sheet.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !e.target.closest('.grab, .sh-head') || e.target.closest('button, input, a')) return;
    d = { y: e.clientY, t: performance.now(), dy: 0, id: e.pointerId };
    try { sheet.setPointerCapture(e.pointerId); } catch {}
    sheet.style.animation = 'none'; // (its slide-in would otherwise hold it in place)
    sheet.style.transition = 'none';
  });
  sheet.addEventListener('pointermove', (e) => {
    if (!d || e.pointerId !== d.id) return;
    d.dy = Math.max(0, e.clientY - d.y);
    sheet.style.transform = `translateY(${d.dy}px)`;
  });
  const end = (e) => {
    if (!d || (e && e.pointerId !== d.id)) return;
    const { dy, t } = d;
    d = null;
    const fast = dy > 30 && dy / Math.max(1, performance.now() - t) > 0.6;
    sheet.style.transition = 'transform .22s cubic-bezier(.2,.8,.2,1)';
    if (dy > sheet.offsetHeight / 3 || fast) {
      sheet.style.transform = 'translateY(100%)';
      setTimeout(() => { closeSheet(); sheet.style.transition = ''; sheet.style.transform = ''; }, 200);
    } else {
      sheet.style.transform = '';
      setTimeout(() => { sheet.style.transition = ''; }, 230);
    }
  };
  sheet.addEventListener('pointerup', end);
  sheet.addEventListener('pointercancel', end);
})();
