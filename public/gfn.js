// GeForce NOW: signing in and how the account stands (Settings → Sources → Games), and the
// wait for a rig once a game is asked for on the Games page (the queue and, on the free
// membership, its advertisements). The games themselves are on the Games page (games.js).
import { $, autoGameLevel, esc, goTo, routeNow } from './util.js';
import { HELD, backdrop, chrome, codeTiles, pageBefore } from './app.js';
import { nameCard, endCard, onQuiet, quietNow, setQuiet, soundBtn } from './gamesound.js';
import { GAME_QUALITY, allSections, api, pref, reloadSession, toast, view } from './core.js';
import { PAD_SVG, glAccount, glRows, openGame } from './games.js';
import { setupPage, waitLine } from './setup.js';
import { attach } from './netflix-view.js';

let timer = null;
export async function showGfn() {
  await allSections();
  chrome(false);
  backdrop(HELD);
  clearTimeout(timer);
  const opts = { close: '#/settings/sources' };
  setupPage(`<div class="sc-body sc-center">${waitLine('Checking GeForce NOW…')}</div>`, { ...opts, narrow: true });
  let st;
  try { st = await api('/api/gfn/status'); } catch (err) { st = { signedIn: false, error: err.message }; }
  if (routeNow() !== '#/games/gfn') return;
  if (st.signedIn) {
    // The membership's facts at the left; the play time left at the right, as a figure and a bar where the membership has a limit.
    const facts = st.ok
      ? [['Membership', st.tier || '—'], ['Region', st.region || st.zone || '—'], ['Games you own here', String(st.titles)]]
      : [['Stopped at', st.step || '—'], ['It said', st.error || '—']];
    const free = /free/i.test(st.tier || ''), left = st.minutesLeft;
    setupPage(glAccount({
      tile: `<span class="ob-ico iptv">${PAD_SVG}</span>`, title: 'GeForce NOW', who: st.account, outId: 'gfn-out', open: !!st.ok,
      left: `<h2>Membership</h2>${glRows(facts)}`,
      right: left != null ? `<h2>Play time</h2><div class="gl-meter"><b>${Math.floor(left / 60)} h ${left % 60} min left</b>${st.minutesAll ? `<div class="gl-bar"><i id="gfn-bar"></i></div><span class="muted">of ${Math.round(st.minutesAll / 60)} h</span>` : ''}</div>`
        : st.ok ? '<h2>Your games</h2><p class="gl-how">Your games are on the Games page.</p>' : '',
      note: st.ok ? (free ? 'The free membership shows advertisements while you wait for a rig.' : '') : 'Signed in, but the service didn’t let this account in.',
    }), opts);
    if ($('gfn-bar')) $('gfn-bar').style.width = `${Math.max(0, Math.min(100, Math.round(100 * left / st.minutesAll)))}%`; // (set here: the page's rules allow no style written in the markup)
    $('gfn-out').onclick = async () => { await api('/api/gfn/signout', { body: {} }).catch(err => toast(err.message)); await reloadSession(); showGfn(); };
    return;
  }
  let r;
  try { r = await api('/api/gfn/signin', { body: {} }); }
  catch (err) { setupPage(`<div class="sc-body sc-center"><h1>Couldn’t start the sign-in</h1><p class="err">${esc(err.message)}</p><a class="btn" href="#/settings/sources">Back</a></div>`, { ...opts, narrow: true }); return; }
  setupPage(`<div class="sc-qr"><div class="qr">${r.qr}</div></div>
    <div class="sc-body">
      <div class="sc-title"><span class="ob-ico iptv">${PAD_SVG}</span><h1>Sign in to GeForce NOW</h1></div>
      <ol class="sc-steps">
        <li><span>1</span>Scan the code with your phone</li>
        <li><span>2</span>Check it shows ${codeTiles(r.code)}</li>
        <li><span>3</span>Sign in with your NVIDIA account</li>
      </ol>
      ${waitLine('Waiting for NVIDIA…', 'gfn-state')}
    </div>`, opts);
  const poll = async () => {
    if (routeNow() !== '#/games/gfn') return;
    try {
      const s = await api('/api/gfn/signin');
      if (s.state === 'done') { toast('Signed in to GeForce NOW'); await reloadSession(); return showGfn(); } // (the Games tab appears for a friend)
      if (s.state === 'error') { $('gfn-state').className = 'err'; $('gfn-state').textContent = s.message || 'NVIDIA didn’t accept the sign-in.'; return; }
      if (s.state === 'none') return showGfn();
    } catch {}
    timer = setTimeout(poll, 3000);
  };
  timer = setTimeout(poll, 3000);
}

// ---- Waiting for a rig (the queue, and on a free account its advertisements) -----------------
// The advertisements are played by Google's own ad player on a page of its own (gfn-ads.js), in a
// Chrome on the server, and shown here as a live picture with its sound; touches go back to it
// (lib/games/gfn-adview.js: the vehicle's browser stops a <video> in Drive, and the player plays in
// nothing else). A server with no Chrome plays them in a frame on this page, as it always did.
// The frame is on TesFlix's own address: boxed off with
// `sandbox` it has no storage, Google then takes every request for a stranger's and soon gives
// no advertisements at all (six clips, then none, while the same request outside the box was
// filled). So Google's player runs here as it does on any site that shows advertisements;
// what it says really happened is passed to the session, which is how the free queue moves.
const AD_SAID = ['LOADED', 'IMPRESSION', 'STARTED', 'FIRST_QUARTILE', 'MIDPOINT', 'THIRD_QUARTILE', 'COMPLETE'];
let onAdMessage = null;
addEventListener('message', (e) => { if (onAdMessage && e.data && e.data.tcAds === 1) onAdMessage(e); });
/** The wait for a rig, at #/games/gfn/play/<game id>/<name>. A game already being waited for
 *  (the page was left, or loaded again) is carried on with, whatever the address names. */
export async function showGfnPlay(id, name) {
  await allSections();
  chrome(false);
  backdrop(HELD);
  clearTimeout(timer);
  const from = /^#\/games\/lib\/gfn\b/.test(pageBefore()) ? pageBefore() : '#/games'; // (picked from the full list: back to it)
  const at = routeNow(), opts = { close: from };
  const leave = () => { if (routeNow() === at) goTo(from, true); };
  let game = { id: /^\d{1,12}$/.test(id || '') ? id : '', name: name || 'Your game' }, waiting = null;
  setupPage(`<div class="sc-body sc-center">${waitLine('Asking GeForce NOW…')}</div>`, { ...opts, narrow: true });
  try { waiting = (await api('/api/gfn/session')).session; } catch {}
  if (routeNow() !== at) return;
  if (waiting) { const was = pref.get('gfnWaiting', null); if (was && was.name) game = was; }
  else if (!game.id) return leave();
  else { pref.set('gfnWaiting', game); pref.set('lastGfnGame', game.id); pref.set('lastGfnGameAt', Date.now()); }
  // The picture's size is asked for with the rig, so it is chosen now: the Settings choice, or Auto's present step.
  const forced = pref.get('gameQuality', 'auto');
  const quality = GAME_QUALITY[forced] || GAME_QUALITY[autoGameLevel(pref.get('gameAuto', null))] || GAME_QUALITY.high;
  clearTimeout(timer);
  if (!$('game')) setQuiet(false); // (another game goes on in the small window: its sound is left as it is)
  setupPage(`<div class="gfn-q"><div class="gfn-ad" id="gfn-ad" hidden><canvas id="gfn-pic" width="1280" height="720" aria-label="Advertisement"></canvas>${soundBtn()}</div>
    <div class="sc-body sc-center"><h1>${esc(game.name)}</h1>${waitLine('Asking GeForce NOW…', 'gfn-q-state')}<p class="muted" id="gfn-q-ad"></p><button class="btn" id="gfn-play" hidden>Play</button></div></div>`, opts);
  view.querySelector('.setup').classList.add('gfn-wait'); // (the whole screen, as a game's is: the advertisement fills it and the wait's lines sit along the bottom)
  // The game's own picture stands behind the wait whenever no advertisement is on (the rest of a queue, a tier without them).
  api('/api/gfn/games').then((r) => { const g = ((r && r.games) || []).find(x => String(x.id) === String(game.id)), pic = g && (g.art || g.poster); const q = view.querySelector('.gfn-q'); if (pic && q && pic.startsWith('https://') && !['"', "'", '(', ')', ' '].some(c => pic.includes(c))) q.style.setProperty('--art', `url("${pic}")`); }).catch(() => {});
  const stage = $('gfn-ad'), here = () => routeNow() === at && !!$('gfn-ad') && $('gfn-ad') === stage;
  let live = null, frame = null; // the player's picture from the server, or (with no Chrome there) the player in a frame here
  const tell = (m) => { try { if (live) live.send({ t: 'ad', ...m }); else if (frame) frame.contentWindow.postMessage({ tcAds: 1, ...m }, '*'); } catch {} };
  // (`watched`: what has really played to its end here, in ms. NVIDIA asks for so many seconds
  // of advertisements; when that much has played, the session is told they are over.)
  const ad = { ready: false, playing: false, begun: false, finished: false, id: '', last: { watchedMs: 0, durationMs: 0 }, enough: false, clips: 0, done: 0, startedAt: 0, ranMs: 0, none: 0, retryAt: 0, watched: 0, wanted: 0, stalls: 0 };
  let session = null, over = false;
  const state = (text, cls) => { const el = $('gfn-q-state'); if (el) { el.textContent = text; if (cls) el.className = cls; } };
  const show = () => {
    if (!session || !here()) return;
    const s = session;
    if (s.status === 2 || s.status === 3) { state('Ready to play', 'muted'); if ($('gfn-play')) $('gfn-play').hidden = false; }
    else state(s.queue ? `In the queue: ${s.queue} ahead of you` : s.step >= 2 ? 'Setting up your rig…' : 'Waiting for GeForce NOW…');
    $('gfn-q-ad').textContent = s.adsRequired && !ad.finished ? (ad.playing && ad.clips ? (ad.wanted && ad.watched + onNow() >= ad.wanted ? `Advertisement ${ad.clips} · the last one` : `Advertisement ${ad.clips}${` · ${clock(ad.watched + onNow())} watched${ad.wanted ? ` of ${clock(ad.wanted)}` : ''}`}`) : ad.stalls ? `The advertisement stopped playing${ad.watched ? ` (${clock(ad.watched)} watched${ad.wanted ? ` of ${clock(ad.wanted)}` : ''})` : ''}. Asking for another…${frame ? ' While driving, the vehicle plays no advertisements: they carry on in Park.' : ''}` : ad.none >= 2 && !ad.clips ? 'No advertisement is available right now. The free tier gives a rig only after some have played. Still asking…' : 'The free tier shows advertisements while you wait.') : '';
    $('gfn-ad').hidden = !(ad.playing || (s.adsRequired && !ad.finished));
  };
  // What the player really did is told one thing at a time, in the order it happened (two at
  // once were refused, seen 2026-12-01), and a report NVIDIA didn't take is sent again: it is
  // the same true report, and without the last one the queue never moves on.
  const clock = (ms) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;
  // (How long the clip now playing has really been on: the clock runs only while it plays.)
  const onNow = () => ad.ranMs + (ad.startedAt ? Date.now() - ad.startedAt : 0);
  const tick = setInterval(() => { if (over || !here()) { if (!$('game')) endCard(); return clearInterval(tick); } if (!$('game')) nameCard('gfn', game.id, game.name); // (named once: a game in the small window has ended)
    if (ad.playing && ad.startedAt) show(); }, 1000);
  let telling = Promise.resolve();
  const report = (event, m = ad.last) => {
    const body = { id: ad.id, event, watchedMs: m.watchedMs || 0, durationMs: m.durationMs || 0, playedMs: m.playedMs || 0, clips: ad.done, totalMs: ad.watched };
    return (telling = telling.then(async () => {
      for (let tries = 0; tries < 3 && !over; tries++) {
        try { const r = await api('/api/gfn/ad', { body }); if (r.session) { session = r.session; show(); } return; }
        catch (err) { console.warn('ad report:', event, err.message); await new Promise(res => setTimeout(res, 1500)); }
      }
    }));
  };
  const maybePlay = () => {
    if (over || !here() || !ad.ready || ad.playing || ad.finished || ad.enough || !session || !session.adsRequired || Date.now() < ad.retryAt) return;
    const a = (session.ads || [])[0];
    if (!a || !a.url) return;
    ad.id = a.id; ad.playing = true; ad.wanted = (a.seconds || 0) * 1000;
    tell({ cmd: 'play', tag: a.url });
    show();
  };
  const finish = async () => { if (ad.finished || !ad.begun) return; ad.finished = true; tell({ cmd: 'stop' }); ad.playing = false; endLive(); await report('FINISH'); show(); }; // (the advertisements are over: the Chrome that played them is let go) // (and no further clip is played once they are finished)
  const onAd = async (m) => {
    if (!m || !here()) return;
    if (m.event === 'READY') { ad.ready = true; ad.playing = false; tell({ cmd: 'sound', on: !quietNow() }); return maybePlay(); } // (also when the frame has loaded afresh)
    // A clip that loaded and then stood still (gfn-ads.js): it counts for nothing, and another is asked for.
    if (m.event === 'STALLED') {
      ad.playing = false; ad.startedAt = 0; ad.ranMs = 0; ad.stalls++; ad.retryAt = Date.now() + Math.min(60, 5 * 2 ** (ad.stalls - 1)) * 1000; // (5 s, then 10, 20, 40, 60: a vehicle being driven would ask for one after another)
      api('/api/gfn/ad', { body: { id: ad.id, event: 'NONE', clips: ad.done, totalMs: ad.watched, note: 'stalled' } }).catch(() => {}); // (for the log only)
      return show();
    }
    if (m.event === 'PAUSED') { if (ad.startedAt) { ad.ranMs += Date.now() - ad.startedAt; ad.startedAt = 0; } return; }
    if (m.event === 'RESUMED') { if (!ad.startedAt && ad.playing) ad.startedAt = Date.now(); return; }
    if (AD_SAID.includes(m.event)) {
      if (m.event === 'LOADED') ad.clips++;
      if (m.event === 'STARTED') { ad.startedAt = Date.now(); ad.ranMs = 0; ad.stalls = 0; }
      // (`played`: how long this clip was really on, by the clock here, whatever it says of itself.)
      const played = m.event === 'COMPLETE' ? onNow() : 0;
      ad.last = { watchedMs: m.watchedMs, durationMs: m.durationMs };
      await report(m.event, { ...m, playedMs: played });
      if (m.event === 'LOADED' && !ad.begun) { ad.begun = true; await report('START', m); }
      // (Some advertisements don't say how long they are: then the time it really took is counted.
      // Before, such a clip counted for nothing, the session was never told they were over, and
      // the page asked for more until Google had none: seen 2026-12-01, the wait ran out.)
      if (m.event === 'COMPLETE') { ad.done++; ad.watched += m.durationMs || played; ad.startedAt = 0; ad.ranMs = 0; if (ad.wanted && ad.watched >= ad.wanted) { ad.enough = true; tell({ cmd: 'stop' }); ad.playing = false; } show(); if (ad.enough) await finish(); }
      return;
    }
    if (m.event === 'ALL_ADS_COMPLETED' || m.event === 'ERROR') {
      ad.playing = false;
      if (m.event === 'ERROR') {
        console.warn('advertisement:', m.code, m.message);
        if (!ad.clips) ad.none++;
        api('/api/gfn/ad', { body: { id: ad.id, event: 'NONE', clips: ad.done, totalMs: ad.watched, note: `${m.code || ''} ${m.message || ''}`.slice(0, 120) } }).catch(() => {}); // (for the log only: nothing is told to NVIDIA)
        ad.retryAt = Date.now() + 15000;
        // As NVIDIA's own web client does (watched 2026-12-01: three clips, then Google had no
        // more, then one "finished" and a rig half a minute later): when clips have played and
        // Google has no more to give, the session is told they are finished. If none has played
        // at all, nothing is said and it is asked for again.
        if (ad.done > 0) await finish();
      }
      // More are wanted until the session says otherwise; then it is told they are over.
      if (session && !session.adsRequired) await finish();
      show(); maybePlay();
    }
  };
  onAdMessage = (e) => { if (frame && e.source === frame.contentWindow) onAd(e.data); };
  const inFrame = () => {
    if (frame || over || !here()) return;
    if (live) { const l = live; live = null; l.close(); }
    ad.ready = false; ad.playing = false; ad.startedAt = 0;
    $('gfn-pic').hidden = true;
    frame = document.createElement('iframe');
    frame.id = 'gfn-frame'; frame.title = 'Advertisement'; frame.allow = 'autoplay; encrypted-media'; frame.src = '/gfn-ads';
    stage.prepend(frame);
  };
  const endLive = () => { if (live) { const l = live; live = null; try { l.close(); } catch {} } };
  live = attach({ pic: $('gfn-pic'), type: null, sound: true, url: `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/gfn/adview`,
    onMessage: (x) => { if (x.t === 'ad') onAd(x.m); else if (x.t === 'error') inFrame(); },
    onClose: () => { if (live && !over) inFrame(); } });
  $('gfn-play').onclick = () => {
    over = true; onAdMessage = null; endLive(); clearTimeout(timer);
    openGame('gfn', game.id || 'game', game.name, 'GeForce NOW');
    // When the game screen closes, back to Games: the rig this page speaks of is gone by then.
    const back = setInterval(() => { if ($('game')) return; clearInterval(back); leave(); }, 500);
  };
  // The advertisement's sound: the one mute of every game (gamesound.js), which the game then starts with. The vehicle's card names the game from here on.
  const heard = onQuiet((q) => { if (over || !here()) return heard(); tell({ cmd: 'sound', on: !q }); });
  if (!$('game')) nameCard('gfn', game.id, game.name);
  // The X ends the wait (there was an End button as well: two ways out, one of which left the wait running unseen).
  const x = view.querySelector('.sc-close');
  x.setAttribute('aria-label', 'End the wait');
  // It leaves at once and the session is ended behind it: ending it means asking NVIDIA, which can take
  // many seconds, and the X did nothing to see for all of them (the owner, in the vehicle, 2026-12-04).
  x.onclick = (e) => { e.preventDefault(); if (over && !$('gfn-ad')) return; over = true; tell({ cmd: 'stop' }); onAdMessage = null; endLive(); clearTimeout(timer); fetch('/api/gfn/session', { method: 'DELETE', credentials: 'same-origin', keepalive: true }).catch(() => {}); leave(); };
  try { session = waiting || await api('/api/gfn/session', { body: { id: game.id, height: quality.height, fps: quality.fps } }); }
  catch (err) { state(err.message, 'err'); over = true; return; }
  show(); maybePlay();
  const poll = async () => {
    if (over || !here()) { onAdMessage = null; endLive(); return; }
    try {
      const r = await api('/api/gfn/session');
      if (!r.session) {
        over = true; tell({ cmd: 'stop' }); endLive(); ad.playing = false; ad.finished = true;
        if ($('gfn-ad')) $('gfn-ad').hidden = true;
        if ($('gfn-q-ad')) $('gfn-q-ad').textContent = '';
        state(r.ended === 'ads' ? 'No advertisement played in time, so GeForce NOW ended the wait. Try again later.' : 'GeForce NOW ended the wait. Try again.', 'err');
        return;
      }
      session = r.session;
      if (!session.adsRequired && !ad.playing) await finish();
      show(); maybePlay();
    } catch {}
    timer = setTimeout(poll, 3000);
  };
  timer = setTimeout(poll, 3000);
}
