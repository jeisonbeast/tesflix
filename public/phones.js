// Phones as remotes: pairing, what the car tells them, their commands, and Up Next.
import { $, esc, enc, LEVEL_NAME, LEVEL_SAY, PHONE_SAY, levelChip, levelSaid, levelSays, levelSeg, rowSay, showSay, CHOOSE } from './util.js';
import { pickNow } from './guest.js';
import { goTo, routeNow } from './util.js';
import { audioUnlocked, soundHeard } from './player.js';
import { NAMED } from './pcinput.js';
import { leavePlayer, settingsChangedElsewhere } from './app.js';
import { api, myBuild, pref, session, sized, toast, undoable } from './core.js';
import { ICONS } from './icons.js';
import { PHONE_SVG, noCamera, waitLine } from './setup.js';
import { curTrack, music, musicFrom, musicPlaying, nextTrack, playMusic, prevTrack, queueTrack, renderMusic, setShuffle, startTrack, stopMusic, toggleMusic } from './music.js';
import { holdButton } from './settings.js';
import { channelStep, current, hasChannels, listOn, openHanded, pickOn, ytPick, openQueued, player, qualities, renderRepeat, setAudio, setFav, setQuality, setSub, shortsMore, shortsNext, showControls } from './playback.js';
import { closeGame, game, gameInfo, inPip, openGame } from './games.js';
import { askEnded, askRearSignin, chosenBy as followChosen, follow,followAsk, followAsked, followConn, offerFront, pointed, resumeFollow, serverNow, setLevel, setMyName, syncClock, update as followUpdate } from './follow.js';
import { joinMains } from './join.js';
import { chosenBy, closePlayer, musicChosen, setRear, setWatchNotice } from './playback.js';
import { multiCommand, multiMoved, multiNow } from './multiview.js';
import { adding } from './mvadd.js';
import { isOne, mayPlay, movedNotice } from './takeover.js';
import { handPlaylist, inList, listAside, listNext, listUnparked, parkList } from './playlist.js';
import { devicesChanged, setMyScreenName } from './settings.js';
import { buttonTip, comeGo } from './tip.js';

// ---- Phones as remotes ---------------------------------------------------------------
// The car's screen keeps an event stream open to the server: commands from
// paired phones arrive on it, and the car posts what it's playing back.

export let carId = pref.get('carId', null);
if (!carId) { carId = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now()); pref.set('carId', carId); }
/** Where a change to Up Next goes: this screen's own, or, from a guest's pages (public/guest.js), the main screen's. */
export const QUEUE_AT = CHOOSE ? '/api/remote/queue' : '/api/car/queue';
/** The main screen's Up Next, as a guest's pages hear of it. */
export function guestQueue(list) { carQueue = list; renderNext(); }
export let carEvents = null, lastPublish = 0, publishTimer = null, remoteCount = 0, carQueue = [];
// This tab's own id (another screen of the same browser shares the car's id: see 'busy').
const screenId = (() => { try { let v = sessionStorage.getItem('tesflix.screen'); if (!v) { v = crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now(); sessionStorage.setItem('tesflix.screen', v); } return v; } catch { return ''; } })();
// Which screen this is: a main screen ('front': plays for everyone) or a following screen ('rear': follows a main
// screen, or plays its own to headphones; only a following screen follows). Asked once when another screen of the account
// is on (follow.js), changed in Settings → Display, or set by the rear link (/?rear=1). Kept in this browser, and in a
// cookie too, should the vehicle keep cookies but clear storage between drives.
const cookieRole = () => { try { return (/(?:^|;\s*)tc_screen=(front|rear)\b/.exec(document.cookie) || [])[1] || null; } catch { return null; } };
export function setScreenRole(role) {
  const was = pref.get('screenRole', null) || cookieRole();
  pref.set('screenRole', role);
  try { document.cookie = `tc_screen=${role}; max-age=31536000; path=/; samesite=lax${location.protocol === 'https:' ? '; secure' : ''}`; } catch {}
  // Just made a following screen: it asks its main screen to allow it, by itself, once it hears of one (follow.js offerFront).
  if (role === 'rear' && was !== 'rear') { try { sessionStorage.setItem('tesflix.askFollow', '1'); } catch {} }
}
export const screenRole = (() => {
  try { if (new URLSearchParams(location.search).get('rear') === '1') setScreenRole('rear'); } catch {}
  let r = pref.get('screenRole', null);
  if (r !== 'front' && r !== 'rear') { r = cookieRole(); if (r) pref.set('screenRole', r); }
  if (!r) { try { if (sessionStorage.getItem('tesflix.rear') === '1') { r = 'rear'; setScreenRole(r); } } catch {} } // (opened with the rear link before this was kept)
  return r || null; // (null: not said yet)
})();
export const isRear = screenRole === 'rear';

// This screen's id is in use by another account (it was kept from an earlier sign-in on
// this browser, or the server forgot it and someone else took it): start with a new one.
function newCarId() {
  carId = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now());
  pref.set('carId', carId);
  if (carEvents) { carEvents.close(); carEvents = null; }
  connectCar();
}

let saidVehicle = false;
// Another screen of this vehicle plays a game: the controller is its own, not this page's (app.js initNav).
let gaming = false;
export const gameNear = () => gaming;
export function connectCar() {
  if (carEvents) return;
  resumeFollow();
  // Once a page load: what this screen is, for the server's own record of each vehicle (POST /api/vehicle).
  if (!saidVehicle) { saidVehicle = true; api('/api/vehicle', { body: { car: carId, screen: `${innerWidth}x${innerHeight} at ${Math.round(devicePixelRatio * 100) / 100}x (screen ${screen.width}x${screen.height})`, build: myBuild(), rear: isRear, lang: navigator.language || '' } }).catch(() => {}); }
  carEvents = new EventSource(`/api/car/events?car=${enc(carId)}&screen=${enc(screenId)}${isRear ? '&rear=1' : ''}${navigator.maxTouchPoints > 0 ? '&touch=1' : ''}`); // (touch: an iPad says it is a Mac; its name comes from this)
  // Another screen of this browser has the car's id: this one is a vehicle of its own to the server.
  carEvents.addEventListener('busy', () => {
    if (carEvents) carEvents.close();
    carEvents = null;
    let alt = pref.get('carId2', null);
    if (!alt || alt === carId) { alt = crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now(); pref.set('carId2', alt); }
    carId = alt;
    connectCar();
  });
  // A following screen following its main screen (public/follow.js), asking one to allow it and hearing back;
  // on a main screen, which screens follow it, which ask to, and who chose what plays.
  carEvents.addEventListener('follow', (e) => { const d = JSON.parse(e.data); follow(d.lead, d.state, d.level, d); });
  carEvents.addEventListener('level', (e) => setLevel(JSON.parse(e.data)));
  carEvents.addEventListener('me', (e) => { const n = JSON.parse(e.data).name; setMyName(n); setMyScreenName(n); }); // (this screen's name: Settings → Display)
  carEvents.addEventListener('point', (e) => pointed(JSON.parse(e.data))); // (its main screen asked "which one is that?")
  carEvents.addEventListener('askanswer', (e) => askEnded(JSON.parse(e.data)));
  carEvents.addEventListener('followask', (e) => { followAsk(JSON.parse(e.data)); devicesChanged(); });
  carEvents.addEventListener('followasked', (e) => { followAsked(JSON.parse(e.data)); devicesChanged(); });
  carEvents.addEventListener('dry', () => { if (player && player.holdBack) player.holdBack(); }); // (a follower's picture ran dry)
  carEvents.addEventListener('chosen', (e) => chosenBy(JSON.parse(e.data).by));
  carEvents.addEventListener('chosenby', (e) => followChosen(JSON.parse(e.data))); // (following: another follower picked what the main screen plays)
  carEvents.addEventListener('moved', (e) => lostPlayer(JSON.parse(e.data)));
  carEvents.addEventListener('lead', (e) => followUpdate(JSON.parse(e.data)));
  carEvents.addEventListener('front', (e) => offerFront(JSON.parse(e.data)));
  carEvents.addEventListener('mains', (e) => joinMains(JSON.parse(e.data)));
  carEvents.addEventListener('rearsignin', (e) => askRearSignin(JSON.parse(e.data)));
  carEvents.addEventListener('gaming', (e) => { gaming = !!JSON.parse(e.data).on; });
  carEvents.addEventListener('followers', (e) => { const d = JSON.parse(e.data); followerCount = d.count || 0; setRear(d); devicesChanged(); if (d.count) syncClock(true).then(() => publishState(true)); });
  carEvents.addEventListener('cmd', (e) => { try { handleCmd(JSON.parse(e.data)); } catch (err) { console.warn('remote command failed', err); } });
  carEvents.addEventListener('queue', (e) => { carQueue = JSON.parse(e.data) || []; renderNext(); });
  // A phone added to Up Next while nothing played here (lib/remote.js startIfIdle): Up Next goes on as it does when a
  // title ends. Checked here again, as this screen is now: never over something playing, paused or loading.
  carEvents.addEventListener('upnext', () => { const s = carState(); if (s.view === 'browse' || ((s.view === 'player' || s.view === 'music') && s.state === 'ended')) playNext(true); });
  carEvents.addEventListener('remotes', (e) => { remoteCount = JSON.parse(e.data).count || 0; renderRemoteCount(); renderPhones(); phoneTipRemotes(); });
  carEvents.addEventListener('settings', () => settingsChangedElsewhere());
  watchersHeard = false; // (the first list after connecting is what was already so: no line for it)
  carEvents.addEventListener('watchers', (e) => { setWatchers(JSON.parse(e.data) || []); devicesChanged(); });
  carEvents.addEventListener('open', () => { followConn(true); resendAll(); publishState(true); });
  carEvents.addEventListener('resend', () => { resendAll(); publishState(true); }); // (the server hasn't the queue a report named: lib/remote.js setState)
  // The browser retries by itself after a dropped connection, but gives up for good when a
  // reconnect is refused (a 502 while the server updates). Start again, so phones keep working.
  carEvents.onerror = () => {
    followConn(false); // (a following screen says "Reconnecting" meanwhile: public/follow.js)
    if (!carEvents || carEvents.readyState !== EventSource.CLOSED) return;
    carEvents = null;
    setTimeout(() => { connectCar(); publishState(true); }, 3000); // (publishing also finds out if the id isn't ours)
  };
}

let countWas = 0;
export function renderRemoteCount() {
  // (a phone joined while the sheet is open: its mark nods once and a ring leaves the tile)
  if (remoteCount > countWas) for (const t of document.querySelectorAll('.sc-dev:not(.watch)')) { t.classList.remove('joined'); void t.offsetWidth; t.classList.add('joined'); }
  countWas = remoteCount;
  if (remoteCount) $('remote-count').textContent = String(remoteCount);
  comeGo($('remote-count'), !!remoteCount, 260); // (scale and fade, as the (i))
  const text = remoteCount ? `${remoteCount} phone${remoteCount > 1 ? 's' : ''} connected` : 'No phones connected';
  document.querySelectorAll('.live-count').forEach(el => { el.textContent = text; });
  const on = $('rm-on'); if (on) on.hidden = !remoteCount; // (Settings → Devices: nobody to disconnect, no row)
  // Green only when a phone is actually connected.
  document.querySelectorAll('.sc-count .dot').forEach(el => { el.className = 'dot ' + (remoteCount ? 'ok' : 'na'); });
}

function carState() {
  if ((!current || !player) && music.player && curTrack()) {
    // Music: what's playing and the queue, for the phones.
    const t = curTrack(), p = music.player;
    return {
      view: 'music', hash: routeNow(), sk: t.sk, id: t.id, title: t.title, artist: t.artist || '', album: t.album || '',
      cover: t.cover || t.thumb || null, hero: t.hero || null, state: p.state === 'error' ? 'error' : musicPlaying() ? 'playing' : p.state === 'ended' ? 'ended' : 'paused',
      time: Math.round(p.currentTime * 10) / 10, duration: p.duration || t.duration || 0,
      // Exactly where it is, on its stream's own clock, at this moment of the server's: a following screen with its sound on hears it in step (public/follow.js).
      // A live recording (Spotify: X-Realtime; liveSeek before its first sound) on its stream's own clock instead, which runs at the listener's
      // pace, playing only while its sound is heard (not while it waits for the first sound or for a move, nor the moment before the audio
      // clock runs: music.js tells it again then), which of its streams (`n`: player.js streamTime, soundHeard, followSongKey), and when the song
      // before stopped being heard (`cut`, the server's time: at once for a skip, its last sample for an album's next song).
      sync: p.realtime || p.liveSeek ? { t: Math.round(p.streamTime * 1000) / 1000, playing: soundHeard(p) && musicPlaying(), rate: 1, at: serverNow(), n: p.streamNo, cut: Math.round(music.cutAt || 0) }
        : { t: Math.round(p.currentTime * 1000) / 1000, playing: musicPlaying(), rate: p.rate || 1, at: serverNow() },
      i: music.i, shuffled: music.shuffled, repeat: music.repeat,
      queue: music.queue.slice(0, 250).map(q => ({ title: String(q.title || '').slice(0, 120), artist: String(q.artist || '').slice(0, 80), duration: q.duration || 0 })),
    };
  }
  // A PC game on screen: the phones offer their keyboard.
  if (game && gameInfo && !inPip()) return { view: 'game', kind: gameInfo.kind, hash: routeNow(), title: gameInfo.name, sub: gameInfo.where }; // (a following screen watches it; the phones' keyboard is for a PC's)
  if (!current || !player) return { view: 'browse', hash: routeNow() };
  // A multi-view: the tile heard, as if it alone played (its title, live or not, playing or paused, its own time).
  const mv = current.sk === 'multi' ? multiNow() : null;
  if (mv) return { ...playerState(), title: mv.title, sub: '', thumb: mv.thumb, art: null, live: mv.live, relay: false, onAir: false, fav: null, chan: false, state: mv.state, time: mv.time, duration: mv.duration, levels: [] };
  return playerState();
}
function playerState() {
  return {
    view: 'player', hash: routeNow(), sk: current.sk, id: current.id,
    title: current.title || $('p-title').textContent, sub: current.subtitle || $('p-sub').textContent, thumb: current.thumb || null, art: current.art || null,
    live: !!(current.live || player.live), relay: !!current.relay, onAir: !!current.onAir, fav: current.canFav ? !!current.fav : null, state: player.state, // (fav null: nothing to keep a favorite in, no star)
    chan: hasChannels(), // (a live channel opened from a list: the phone's previous and next go along it)
    more: !!(shortsMore() || listNext() || ytPick()) && !adding(), // (a YouTube playlist with a video after this one, or YouTube's own pick: the phone's next goes to it)
    time: Math.round(player.currentTime * 10) / 10, duration: player.duration || 0,
    quality: current.quality, level: current.level, height: player.height || 0, levels: qualities(),
    subId: current.sub, audio: current.audio, tracks: current.tracks,
    error: $('perror').hidden || !$('perror-text') ? '' : $('perror-text').textContent,
    // Exactly where it is, on its stream's own clock, at this moment of the server's: a following screen follows it (public/follow.js).
    // A film moved on the server (player.js _rebase: Netflix, Crunchyroll, …) keeps its stream, whose clock is then that far from
    // the film's (`shift`): a follower shows the film's time and subtitles by it. While the move is under way the stream's last
    // second is told, not the film's new place on the old reckoning (a follower jumped there, a second the stream never had).
    sync: { t: Math.round((player.rebasing && Number.isFinite(player.rawHeld) ? player.rawHeld : player.currentTime - (player.tShift || 0)) * 1000) / 1000, playing: player.state === 'playing', rate: player.rate || 1, at: serverNow(),
      ...(player.tShift ? { shift: Math.round(player.tShift * 1000) / 1000 } : {}) },
  };
}

// Said again every 5 s when nothing else has been (a report lost in a drop, or the server restarted
// while a video sat paused): a screen following this one, and the phones, are never left behind.
// While anything follows or watches along, this screen's clock is measured against the server's again each minute
// (follow.js syncClock): the time in each report is the server's, and two machines' clocks drift apart.
let followerCount = 0;
setInterval(() => {
  if (followerCount || watchers.length) syncClock();
  if (carEvents && carEvents.readyState === 1 && Date.now() - lastPublish > 5000) publishState(true);
}, 5000);

// Music's queue (up to 250 songs, ~24 kB) goes only when it changed: each report names it (`qkey`) and the server puts back
// the one it kept (lib/remote.js setState). Sent whole again after a reconnect, or when the server asks ('resend').
let sentQKey = '';
const qkeyOf = (queue) => { const s = JSON.stringify(queue); let h = 5381; for (let i = 0; i < s.length; i++) h = (h * 33 + s.charCodeAt(i)) | 0; return `${queue.length}.${(h >>> 0).toString(36)}`; };
export function resendAll() { sentQKey = ''; }
export function publishState(now) {
  if (!session.authed || !carEvents) return;
  clearTimeout(publishTimer);
  const go = () => {
    lastPublish = Date.now();
    const state = carState();
    if (state.view === 'music' && Array.isArray(state.queue)) { state.qkey = qkeyOf(state.queue); if (state.qkey === sentQKey) delete state.queue; }
    const qkey = state.qkey || '';
    fetch('/api/car/state', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ car: carId, state }) })
      .then(r => { sentQKey = r.ok ? qkey : ''; return r.status === 403 ? r.json().then(j => { if (j.code === 'NOT_YOUR_CAR') newCarId(); }) : null; }).catch(() => { sentQKey = ''; });
  };
  if (now || Date.now() - lastPublish > 1000) go(); else publishTimer = setTimeout(go, 250);
}

// Another of the person's screens took the one-player service this screen was playing (lib/players.js): its player closes
// quietly (no error, no retry: the server answers what it says as it closes, leave or pause, without acting on it), and
// it says where the title went.
function lostPlayer(d) {
  if (!d || !d.sk) return;
  if (current && current.sk === 'multi') multiMoved(d); // (a multi-view: the tile of that service alone, the rest play on)
  else if (current && current.sk === d.sk) { if (current.mini) closePlayer(); else leavePlayer(); }
  else if (curTrack() && curTrack().sk === d.sk) stopMusic();
  movedNotice(d);
}

// The song a list just started with (shuffled: the one playing, if it is the list's).
const songOf = (list, i) => { const t = curTrack(); return t && (list || []).some(x => x && x.sk === t.sk && String(x.id) === String(t.id)) ? t.title : ((list || [])[i || 0] || {}).title || ''; };
// A video of a YouTube playlist, from a phone or a following screen: the playlist is read here, and played through from that
// video (shuffled: all of it). One that can't be read, or no longer holds it: the video alone.
let choice = 0; // (counts what phones and following screens pick: a long playlist still being read gives way to a later pick)
async function playFromList(c) {
  const mine = choice, was = current;
  let v = null;
  try {
    const r = await api(`/api/src/youtube/children/${enc(c.list)}`), items = (r.items || []).filter(x => !x.live), i = items.findIndex(x => String(x.id) === String(c.id));
    if (mine !== choice || (current && current !== was && !(current.byList >= 0))) return;
    if (c.shuffle || i >= 0) v = handPlaylist({ id: c.list, title: r.title, items, i, shuffle: !!c.shuffle });
  } catch { if (mine !== choice) return; }
  openHanded(v ? v.id : String(c.id));
}
function handleCmd(c) {
  const p = player;
  if (['play', 'music', 'mlist', 'game', 'stop', 'next', 'chan', 'nav'].includes(c.type)) choice++;
  // A multi-view: play, pause and skips are the tile heard's; `hear` another tile (public/multiview.js).
  if (current && current.sk === 'multi' && ['toggle', 'pause', 'resume', 'skip', 'seek', 'hear'].includes(c.type) && multiCommand(c)) { if (c.type !== 'hear') showControls(); return; }
  switch (c.type === 'play' && c.list && c.sk === 'youtube' ? 'list' : c.type) {
    case 'list': playFromList(c); break;
    case 'play': {
      const hash = `#/play/${c.sk}/${enc(c.id)}`;
      if (routeNow() === hash && p) p.play(); else goTo(hash);
      break;
    }
    // The phone's keyboard, during a PC game.
    case 'kbtext': if (game && gameInfo && gameInfo.kind === 'pc') game.text(c.text); break;
    case 'kbkey': if (game && gameInfo && gameInfo.kind === 'pc' && NAMED[c.key]) for (let n = 0; n < (c.n || 1); n++) { game.key(NAMED[c.key], true); game.key(NAMED[c.key], false); } break;
    case 'toggle': if (p) { p.state === 'playing' ? p.pause() : p.play(); } break;
    case 'pause': if (p) p.pause(); break;
    case 'resume': if (p) p.play(); break;
    // Stop: what this screen reports as playing (carState), as a following screen shows it: the film, the music or the game
    // (a following screen may stop each, at "control"). A film in the small player is closed outright: leaving would only go
    // back a page and let it play on, so "Stop for everyone" did nothing while the main screen browsed (2026-12-08).
    case 'stop': { const v = carState().view; if (v === 'music') stopMusic(); else if (v === 'game') closeGame(); else if (p) { if (current && current.mini) closePlayer(); else leavePlayer(); } else if (game) closeGame(); break; }
    case 'seek': if (p) p.seek(c.t); break;
    case 'skip': if (p) p.seek(p.currentTime + c.d); break;
    case 'quality': setQuality(c.q); break;
    case 'audio': setAudio(c.audio); break;
    case 'sub': setSub(c.subId); break;
    case 'fav': setFav(c.on); break;
    case 'nav': goTo(c.hash); break;
    case 'next': if (carQueue.length || !shortsNext()) playNext(false); break; // (Shorts and X's videos: the next of them)
    case 'chan': channelStep(c.d); break; // (channel up or down)
    case 'music': musicFrom(c).then(list => {
      if (!$('player').hidden) goTo('#/'); // a video gives way to the music
      playMusic(list, c.i || 0, !!c.shuffle, true);
      musicChosen(songOf(list, c.i)); // ("iPad chose …", when a follower chose it: playback.js)
    }).catch(err => toast(err.message)); break;
    // From a following screen, at "choose": songs as its list had them, and a game (its controller plays it).
    case 'mlist': if (!$('player').hidden) goTo('#/'); playMusic(c.list, c.i || 0, !!c.shuffle, true); musicChosen(songOf(c.list, c.i)); break;
    // (From a follower at Choose. GeForce NOW's is asked for on its own page: its queue comes first, gfn.js.)
    case 'game':
      if (c.kind === 'gfn') { closeGame(); goTo(`#/games/gfn/play/${enc(c.id)}/${enc(c.name || '')}`); }
      else { if (!$('player').hidden) leavePlayer(); openGame(c.kind, c.id, c.name, c.where, true); }
      musicChosen(c.name || 'a game'); // ("iPad chose …", as for songs)
      break;
    case 'mqueue': api(`/api/src/${c.sk}/item/${enc(c.id)}`).then(t => queueTrack(t, c.at)).catch(err => toast(err.message)); break;
    case 'mtoggle': toggleMusic(); break;
    case 'mnext': nextTrack(false); break;
    case 'mprev': prevTrack(); break;
    case 'mstop': stopMusic(); break;
    case 'mseek': if (music.player) music.player.seek(c.t); break;
    case 'mjump': if (music.queue[c.i]) { music.i = c.i; startTrack(); } break;
    case 'mshuffle': if (curTrack()) { setShuffle(c.on); renderMusic(); } break;
    case 'mrepeat': music.repeat = c.on; renderMusic(); break;
  }
  if (p || c.type === 'play') showControls();
  // A browser only starts sound after someone has touched the page.
  if (['play', 'resume', 'toggle', 'music', 'mqueue', 'mtoggle'].includes(c.type) && !audioUnlocked()) $('tapgate').hidden = false;
}

// Up Next: the one queue everyone in the car shares, videos and music alike. The player shows
// what's next, Home lists it all; when something ends (a video, or the last song of what the
// music player was given) or someone presses Next, the car plays the first item.
export function renderNext() {
  const b = $('p-next');
  const n = carQueue[0] || (current ? listNext() : null); // (Up Next first, then the playlist being played. YouTube's Autoplay has its card at the end instead)
  if (b) {
    b.hidden = !n || !current;
    if (n) b.innerHTML = `<span class="pn-h">Up next</span><span class="pn-t">${esc(n.title)}</span>${n.qid ? `<span class="pn-dot" data-bg="${esc(n.byColor)}" title="${esc(n.byName)}"></span>` : ''}${ICONS.next}`;
  }
  renderRepeat();
  renderHomeNext();
}
let nextBusy = false;
export async function playNext(auto) {
  if (nextBusy) return false;
  nextBusy = true;
  try {
    // Going on by itself to one of the person's one-player services that another of their screens plays: it waits, first in
    // Up Next, with a quiet line; it never takes it (public/takeover.js).
    const q0 = carQueue[0];
    if (!q0 && inList() && !adding()) { if (listOn()) return true; if (!auto) toast('That was the last video'); return false; } // (a YouTube playlist: its next video, public/playback.js)
    if (auto && q0 && isOne(q0.sk) && !(await mayPlay(q0.sk, q0.title, true))) return listOn();
    const r = await api('/api/car/queue/next', { body: { car: carId } });
    if (!r.next) { if (listOn() || (!auto && pickOn())) return true; if (!auto) toast('Up Next is empty'); return false; }
    toast(`Up Next: ${r.next.title}${r.next.byName && r.next.by ? ` · from ${r.next.byName}` : ''}`);
    await playQueued(r.next);
    return true;
  } catch (err) { toast(err.message); return false; }
  finally { nextBusy = false; }
}
// An item from Up Next: a video opens in the player; music (a song, or an album, artist or
// playlist played through) goes to the music player, and a video on screen gives way.
async function playQueued(q) {
  if (!q.music) { listAside(); openQueued(q.sk, q.id); return; } // (a playlist being played waits for it)
  const list = await musicFrom({ from: q.music, sk: q.sk, id: q.id });
  if (!list.length) throw new Error('That has no songs to play');
  parkList(); // (a playlist being played carries on once the music has ended)
  if (current) leavePlayer();
  playMusic(list, 0, false, true);
}
// The music player ran out: Up Next carries on.
music.afterLast = () => { if (!carQueue.length) return listUnparked() && listOn(); playNext(true); return true; }; // (true: it went on to Up Next)

// Up Next on Home: what's coming, who added it; a tap offers Play now, Move to top, Remove.
const UN_MUSIC = '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M9 17.5V6.2l10-2.2v11.3a3 3 0 1 1-2-2.8V7.3l-6 1.3v8.9a3 3 0 1 1-2-2.8z"></path></svg>';
// carQueue is always what the server holds. Removed or cleared with Undo still possible, an item is
// only hidden here; Undo, or the server's own update once it's gone, shows the truth either way.
const goneQ = new Set();
let clearingQ = false;
function renderHomeNext() {
  const box = document.querySelector('[data-upnext]');
  if (!box) return;
  const shown = clearingQ ? [] : carQueue.filter(q => !goneQ.has(q.qid));
  box.hidden = !shown.length;
  const row = box.querySelector('.row');
  // A card opens its sheet (play now, move to top, remove); its ✕ takes it out at once, with Undo.
  row.innerHTML = shown.map((q, k) => `<div class="card wide un-card${q.music ? ' music' : ''}" data-qid="${esc(q.qid)}"><button type="button" class="un-hit" data-open aria-label="${esc(q.title)}">
      <div class="art">${q.thumb ? `${q.music ? `<img class="un-bg" src="${sized(q.thumb, 300, 300)}" alt="">` : ''}<img src="${sized(q.thumb, q.music ? 300 : 600, q.music ? 300 : 338)}" alt="" loading="lazy">` : `<span class="noart">${esc(q.title)}</span>`}
        <span class="un-n">${k + 1}</span>${q.music ? `<span class="un-kind">${UN_MUSIC}</span>` : ''}</div>
      <div class="t">${esc(q.title)}</div><div class="s"><span class="pn-dot" data-bg="${esc(q.byColor)}"></span>${q.byName ? `<span class="un-by">${esc(q.byName)}</span>` : ''}${q.sub ? `<span class="un-sub">${esc(q.sub)}</span>` : ''}</div></button>
      <button type="button" class="un-x" data-un-x aria-label="Remove ${esc(q.title)} from Up Next"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"></path></svg></button></div>`).join('');
  const clear = box.querySelector('[data-un-clear]');
  clear.onclick = () => {
    clearingQ = true; renderHomeNext();
    undoable('Up Next cleared', () => api(QUEUE_AT, { body: { car: carId, op: 'clear' } }), () => { clearingQ = false; renderHomeNext(); });
  };
  row.onclick = (e) => {
    const c = e.target.closest('[data-qid]'); if (!c) return;
    const q = carQueue.find(x => x.qid === c.dataset.qid); if (!q) return;
    if (e.target.closest('[data-un-x]')) return removeOne(q);
    upNextSheet(q);
  };
}
function removeOne(q) {
  goneQ.add(q.qid); renderHomeNext();
  undoable(`Removed ${q.title}`, () => api(QUEUE_AT, { body: { car: carId, op: 'remove', qid: q.qid } }), () => { goneQ.delete(q.qid); renderHomeNext(); });
}
function upNextSheet(q) {
  const card = $('sheet-card');
  const first = carQueue[0] && carQueue[0].qid === q.qid;
  card.classList.add('compact');
  card.innerHTML = `<div class="item-sheet">
    <div class="is-head">${q.thumb ? `<img src="${sized(q.thumb, q.music ? 200 : 320, q.music ? 200 : 180)}" alt="" class="${q.music ? '' : 'wide'}">` : ''}<div><b>${esc(q.title)}</b><span>${esc([q.sub, `Added by ${q.byName}`].filter(Boolean).join(' · '))}</span></div></div>
    <button class="btn block" type="button" data-un="play">Play now</button>
    ${first ? '' : '<button class="btn ghost block" type="button" data-un="top">Move to top</button>'}
    <button class="btn ghost block" type="button" data-un="remove">Remove</button>
    <button class="btn ghost block is-cancel" type="button" data-un="cancel">Cancel</button>
  </div>`;
  card.onclick = async (e) => {
    const b = e.target.closest('[data-un]'); if (!b) return;
    closeSheet();
    const op = (body) => api(QUEUE_AT, { body: { car: carId, ...body } });
    try {
      if (CHOOSE && b.dataset.un === 'play') { if (await pickNow(q)) await op({ op: 'remove', qid: q.qid }); }
      else if (b.dataset.un === 'play') { await op({ op: 'remove', qid: q.qid }); await playQueued(q); }
      else if (b.dataset.un === 'top') await op({ op: 'move', qid: q.qid, to: 0 });
      else if (b.dataset.un === 'remove') await op({ op: 'remove', qid: q.qid });
    } catch (err) { toast(err.message); }
  };
  $('sheet').hidden = false;
}

// The pairing sheet. With watch along on (lib/watch.js), a two-way switch at its top: Phone remote | Watch along, each
// side with its own code. The Phone remote side is as it always was.
// The pairing sheet's own mark: the phone button's drawing (style.css, "bt- morph cue"), larger, turning from a phone into a
// tablet and back for as long as the sheet is open. The Watch along side begins on the tablet (.watch).
const DEVICE = '<span class="bt-ico" aria-hidden="true"><span class="bt-o"><i class="bt-cam"></i><i class="bt-home"></i></span></span>';
const WATCH_SVG = '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="2.5" width="17" height="19" rx="2.5"></rect><path d="M10.2 9v6l5-3z" fill="currentColor"></path></svg>';
let pairShown = 0, watchCodeTimer = null; // (which showing of the sheet this is: an answer for an earlier one is dropped)
const pairTabs = (side) => !session.watchAlong ? '' : `<div class="seg pair-tabs" role="radiogroup" aria-label="Join as">${[['remote', 'Phone remote'], ['watch', 'Watch along']].map(([v, l]) => `<button type="button" role="radio" aria-checked="${v === side}" class="${v === side ? 'on' : ''}" data-pair="${v}">${l}</button>`).join('')}</div>`;
export async function showRemotePair(side = 'remote') {
  if (!session.watchAlong) side = 'remote';
  if (phoneTip) phoneTip.end('open'); else if (!tipDone()) pref.set('phoneTipDone', true); // (the sheet found: no tip for it again)
  const card = $('sheet-card'), me = ++pairShown;
  clearTimeout(watchCodeTimer);
  // The same side already drawn (a level chosen, its code run out or used): only the code changes, in place (swapCode).
  if (!$('sheet').hidden && card.dataset.pair === side && card.querySelector('.pair-sheet .qr')) return swapCode(side, me);
  if ($('sheet').hidden || !card.dataset.pair) phoneJoin = 'queue'; // (opened afresh, whatever closed it last: Queue)
  card.innerHTML = `${pairTabs(side)}<div class="pair-sheet">${waitLine('Getting a code…')}</div>`;
  card.dataset.pair = side;
  $('sheet').hidden = false;
  card.onclick = (e) => {
    const j = e.target.closest('[data-joins]'); // ("Allow": shown chosen at once, then a new code for that level)
    if (j) { if (j.dataset.joins !== joinLevel) { joinLevel = j.dataset.joins; allowShown(j, joinLevel); showRemotePair('watch'); } return; }
    const pj = e.target.closest('[data-pjoins]'); // (the phone's "Allow": the same, Queue or Control)
    if (pj) { if (pj.dataset.pjoins !== phoneJoin) { phoneJoin = pj.dataset.pjoins; allowShown(pj, phoneJoin); showRemotePair('remote'); } return; }
    const b = e.target.closest('[data-pair]'); if (b && b.dataset.pair !== card.dataset.pair) showRemotePair(b.dataset.pair);
  };
  if (side === 'watch') return showWatchCode(me);
  let r;
  try { r = await codeFor('remote'); }
  catch (err) { if (me === pairShown) pairFailed(side, err); return; }
  if (me !== pairShown || $('sheet').hidden) return;
  card.innerHTML = `${pairTabs(side)}<div class="pair-sheet fade-in">
      <div class="sc-qr"><div class="qr">${r.qr}</div></div>
      <div class="sc-body">
        <span class="sc-tile sc-dev orange">${DEVICE}</span>
        <h1>Phone remote</h1>
        <p class="sc-lede">Scan on a phone in the vehicle.</p>
        ${allowRow(PHONE_LEVELS, phoneJoin, 'pjoins', PHONE_SAY)}
        <p class="sc-count"><span class="dot ${remoteCount ? 'ok' : 'na'}"></span><span class="live-count"></span></p>
        <div class="group pair-phones" id="rm-phones" hidden></div>
        <div class="row-btns"><button class="btn" id="sheet-close">Done</button><button class="btn ghost hold" id="remote-kick"><span class="fill"></span><span class="lbl">Hold to disconnect all</span></button></div>
      </div>
    </div>
    <p class="sheet-foot">${footOf('remote', r)}</p>`;
  renderRemoteCount();
  renderPhones();
  $('sheet-close').onclick = closeSheet;
  holdButton($('remote-kick'), async () => { await disconnectRemotes(); closeSheet(); });
}
// A side's code, at its level now; and the line under the sheet for it.
const codeFor = (side) => side === 'watch' ? api('/api/car/watch-code', { body: { car: carId, level: joinLevel } }) : api('/api/car/remote-code', { body: { car: carId, level: phoneJoin } });
const footOf = (side, r) => noCamera(`${r.host}/${side === 'watch' ? 'watch' : 'remote.html'}`, r.pretty);
function pairFailed(side, err) {
  const card = $('sheet-card');
  card.innerHTML = `${pairTabs(side)}<p class="err">${esc(err.message)}</p><button class="btn ghost" id="sheet-close">Close</button>`;
  $('sheet-close').onclick = closeSheet;
}
// A new code for the side shown: the QR and the line under the sheet dim while it comes and fade back in with it (style.css
// .swapping); the rest of the sheet stays as it is. An answer for an earlier showing is dropped (pairShown), as before.
async function swapCode(side, me) {
  const card = $('sheet-card'), qr = card.querySelector('.pair-sheet .qr'), foot = card.querySelector('.sheet-foot');
  qr.classList.add('swapping'); if (foot) foot.classList.add('swapping');
  let r;
  try { r = await codeFor(side); }
  catch (err) { if (me === pairShown && !$('sheet').hidden) pairFailed(side, err); return; }
  if (me !== pairShown || $('sheet').hidden || !qr.isConnected) return;
  qr.innerHTML = r.qr; qr.classList.remove('swapping');
  if (foot) { foot.innerHTML = footOf(side, r); foot.classList.remove('swapping'); }
  if (side === 'watch') refreshWatchCode(me, r);
}
// "Allow": what a phone or device pairing with this code may do, and under it what the level chosen allows (util.js LEVEL_SAY).
const allowRow = (levels, on, data, say) => `<div class="joins-at"><span>Allow</span><div class="seg sm" role="radiogroup" aria-label="Allow" aria-describedby="say-${data}">${levels.map(v => `<button type="button" role="radio" aria-checked="${v === on}" class="${v === on ? 'on ' : ''}lv-${v}" data-${data}="${v}">${LEVEL_NAME[v]}</button>`).join('')}</div>${levelSays(say, on, ` id="say-${data}"`)}</div>`;
/** A level chosen on the sheet, shown at once: its button, and its line (a short fade). */
function allowShown(btn, v) {
  btn.parentElement.querySelectorAll('button').forEach(x => { const on = x === btn; x.classList.toggle('on', on); x.setAttribute('aria-checked', String(on)); });
  const say = btn.closest('.joins-at').querySelector('.lv-say'); if (say) showSay(say, v);
}
// The phones paired (lib/remote.js), each with its level and Remove: this vehicle's on its sheet (#rm-phones), all of this
// person's in Settings → Devices (#rm-list). Drawn again as a phone pairs, comes, goes, is removed or its level changes (the
// 'remotes' event). A phone's level is set on the screen it paired with (server.js myScreen): another screen's phone shows
// its level as a chip, as a watch-along device from another screen does.
const PHONE_LEVELS = ['queue', 'control'];
const phoneRow = (p) => `<div class="set-row who"><span class="av wa" data-bg="${esc(p.color)}">${esc(p.name.slice(0, 1))}</span><span class="grow"><span class="set-label">${esc(p.name)}</span><span class="hint">${p.online ? 'Connected' : `Last used ${esc(new Date(p.seen).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))}`}</span></span>${p.car === carId ? levelSeg(p.name, p.level, `data-pl="${esc(p.id)}"`, PHONE_LEVELS) : levelChip(p.level)}<button class="btn-s" data-rm-remove="${esc(p.id)}">Remove</button></div>${p.car === carId ? rowSay(`p:${p.id}`, PHONE_SAY, p.level, 'who-say') : ''}`;
// The phone sheet's "Allow": what a phone pairing with its code may do. Queue each time the sheet opens (closeSheet).
let phoneJoin = 'queue';
let phonesAsk = 0;
export async function renderPhones() {
  const sheet = $('rm-phones'), list = $('rm-list');
  if (!sheet && !list) return;
  const me = ++phonesAsk;
  let mine = null, all = null;
  try {
    if (sheet) mine = (await api(`/api/car/remotes?car=${enc(carId)}`)).phones || [];
    if (list) all = (await api('/api/car/remotes')).phones || [];
  } catch { return; }
  if (me !== phonesAsk) return; // (a newer drawing is on its way)
  if (sheet && sheet.isConnected) { sheet.innerHTML = mine.map(phoneRow).join(''); sheet.hidden = !mine.length; sheet.onclick = removePhone; }
  if (list && list.isConnected) { list.querySelectorAll('.set-row.who, .row-say').forEach(el => el.remove()); list.insertAdjacentHTML('beforeend', all.map(phoneRow).join('')); list.onclick = removePhone; }
}
async function removePhone(e) {
  const l = e.target.closest('[data-pl]');
  if (l) { // (its level: shown chosen at once, with its line under the row, then drawn again from the server's answer)
    levelSaid(`p:${l.dataset.pl}`, l.dataset.level);
    if (l.classList.contains('on')) return;
    l.parentElement.querySelectorAll('button').forEach(x => { const on = x === l; x.classList.toggle('on', on); x.setAttribute('aria-checked', String(on)); });
    try { await api('/api/car/remotes/level', { body: { car: carId, id: l.dataset.pl, level: l.dataset.level } }); } catch (err) { toast(err.message); renderPhones(); }
    return;
  }
  const b = e.target.closest('[data-rm-remove]'); if (!b) return;
  b.disabled = true;
  try { await api('/api/car/remotes/remove', { body: { car: carId, id: b.dataset.rmRemove } }); toast('Removed. It needs the code to connect again.'); } catch (err) { toast(err.message); }
  renderPhones();
}
// The Watch along side: a code good once, for two minutes. A new one as it runs out, and once it has been used (each swapped
// in place: swapCode). "Allow": what a device joining with it may do here (Watch, unless Control or Choose is chosen: a new
// code for it; Watch again each time the sheet opens). Changed later in the player's list of followers and Settings → Devices.
let joinLevel = 'watch';
async function showWatchCode(me) {
  const card = $('sheet-card');
  let r;
  try { r = await codeFor('watch'); }
  catch (err) { if (me === pairShown) pairFailed('watch', err); return; }
  if (me !== pairShown || $('sheet').hidden) return;
  card.innerHTML = `${pairTabs('watch')}<div class="pair-sheet fade-in">
      <div class="sc-qr"><div class="qr">${r.qr}</div></div>
      <div class="sc-body">
        <span class="sc-tile sc-dev watch blue">${DEVICE}</span>
        <h1>Watch along</h1>
        <p class="sc-lede">Scan on a tablet or phone in the vehicle.</p>
        ${allowRow(['watch', 'control', 'choose'], joinLevel, 'joins', LEVEL_SAY)}
        <p class="sc-count"><span class="dot na wa-dot"></span><span class="wa-live"></span></p>
        <div class="row-btns"><button class="btn" id="sheet-close">Done</button><button class="btn ghost hold" id="watch-kick"><span class="fill"></span><span class="lbl">Hold to remove all</span></button></div>
      </div>
    </div>
    <p class="sheet-foot">${footOf('watch', r)}</p>`;
  renderWatchers();
  $('sheet-close').onclick = closeSheet;
  holdButton($('watch-kick'), async () => { try { const x = await api('/api/car/watchers/remove', { body: { car: carId, all: true } }); toast(x.removed ? 'Removed. They’ll need a new code.' : 'Nobody to remove'); } catch (err) { toast(err.message); } closeSheet(); });
  refreshWatchCode(me, r);
}
// A new code a little before this one runs out (swapped in place).
function refreshWatchCode(me, r) {
  clearTimeout(watchCodeTimer);
  watchCodeTimer = setTimeout(() => { if (me === pairShown && !$('sheet').hidden) showRemotePair('watch'); }, Math.max(10, (r.expiresIn || 120) - 3) * 1000);
}

// Who is watching along from this screen (lib/watch.js: the devices whose page is open now), for the sheet, the player's
// notice and a line when one joins.
export let watchers = [];
let watchersHeard = false;
const names = (list) => { const n = list.map(w => `<b>${esc(w.name)}</b>`); return n.length < 3 ? n.join(' and ') : `${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}`; };
export const watchingLine = (list) => !list.length ? 'Nobody is watching along' : `${names(list)} ${list.length === 1 ? 'is' : 'are'} watching along`;
function setWatchers(list) {
  const was = new Set(watchers.map(w => w.id));
  watchers = Array.isArray(list) ? list : [];
  const added = watchersHeard ? watchers.filter(w => !was.has(w.id)) : [];
  watchersHeard = true;
  // (Its reports carry the server's time: measured now, as for a following screen. Unmeasured, a PC clock 175 ms ahead of
  // the server's froze the device's picture for 175 ms after each report, once a second.)
  if (watchers.length && !was.size) syncClock(true).then(() => publishState(true));
  renderWatchers();
  setWatchNotice(watchers);
  const card = $('sheet-card');
  if (!$('sheet').hidden && card.dataset.pair === 'watch') { if (added.length) showRemotePair('watch'); } // (its code was used: a fresh one)
  else if (added.length === 1 && $('player').hidden) toast(`${added[0].name} is watching along`, { label: 'Remove', run: () => removeWatcher(added[0].id) });
}
function renderWatchers() {
  document.querySelectorAll('.wa-live').forEach(el => { el.innerHTML = watchingLine(watchers); });
  document.querySelectorAll('.wa-dot').forEach(el => { el.className = `dot wa-dot ${watchers.length ? 'ok' : 'na'}`; });
}
/** What one of this person's watch-along devices may do (Watch or Control: lib/watch.js). */
export async function setWatcherLevel(id, level) { return (await api('/api/car/watchers/level', { body: { car: carId, id, level } })).level; }
/** Which one is that: a follower in a list (its following screen `fid`, its watch-along device `wid`, or both, one browser)
 * shows its name for a moment; its badge here (`badge`) rings as it does. */
export async function pointFollower(fid, wid, badge) {
  if (badge) { badge.classList.remove('ping'); void badge.offsetWidth; badge.classList.add('ping'); }
  const asks = [fid && api('/api/car/followers/point', { body: { car: carId, id: fid } }), wid && api('/api/car/watchers/point', { body: { car: carId, id: wid } })].filter(Boolean);
  const r = await Promise.allSettled(asks);
  if (r.length && r.every(x => x.status === 'rejected')) { if (badge) badge.classList.remove('ping'); toast(r[0].reason.message); }
}
/** Rename a follower (a row with a following screen renames the screen; a device of the same browser takes its name). */
export async function renameFollower(fid, wid, name) {
  return fid ? (await api('/api/car/followers/name', { body: { car: carId, id: fid, name } })).name : (await api('/api/car/watchers/name', { body: { car: carId, id: wid, name } })).name;
}
export async function removeWatcher(id) {
  try { await api('/api/car/watchers/remove', { body: { car: carId, id } }); toast('Removed. It needs a new code to watch again.'); return true; }
  catch (err) { toast(err.message); return false; }
}
export async function disconnectRemotes(quiet = false) {
  try { await api('/api/car/remotes/disconnect', { body: { car: carId } }); if (!quiet) toast('Phones disconnected. They’ll need to scan again.'); return true; }
  catch (err) { toast(err.message); return false; }
}
// The phone button in the top bar. A press opens the pairing sheet. Held, a ring draws round it and a label says what
// holding will do and to how many phones; let go before the ring closes and nothing happens; held for all of it
// (1.4 s), every phone is disconnected and the label says so. The driver's quick way to take the queue back from
// passengers who have left. (The look is in style.css, under "Hold the phone button".)
const HOLD_MS = 1400, TAP_MS = 300, OPEN_MS = 650;
export function wirePhoneButton() {
  const btn = $('remote-btn'), text = $('hold-text');
  let timer = null, downAt = 0, busy = false, sayTimer = null;
  const phones = (n) => `${n} phone${n === 1 ? '' : 's'}`;
  const clear = () => btn.classList.remove('holding', 'done', 'note');
  const say = (cls, t, ms) => { clearTimeout(sayTimer); text.textContent = t; btn.classList.add(cls); if (ms) sayTimer = setTimeout(clear, ms); };
  const down = () => {
    if (timer || busy) return;
    clear(); downAt = Date.now();
    // The label waits a moment, so a plain press shows nothing.
    timer = setTimeout(() => {
      if (!remoteCount) return; // (nobody to disconnect: however long the press, letting go opens the sheet)
      say('holding', `Hold to disconnect ${phones(remoteCount)}`);
      timer = setTimeout(finish, HOLD_MS);
    }, TAP_MS);
  };
  const finish = async () => {
    timer = null; downAt = 0; busy = true;
    const n = remoteCount;
    const ok = await disconnectRemotes(true);
    btn.classList.remove('holding');
    if (ok) say('done', `${phones(n)} disconnected`, 2200);
    setTimeout(() => { busy = false; }, ok ? 2200 : 0);
  };
  const up = (cancelled) => {
    if (busy) return;
    // A press opens the sheet unless it was held on into the ring (a finger on a vehicle's screen is often down longer than
    // a mouse click: at 220 ms a slow press opened nothing, 2026-12-08). Let go once the ring is well under way: it winds back.
    const pressed = !!downAt, quick = Date.now() - downAt < OPEN_MS, ringing = btn.classList.contains('holding');
    clearTimeout(timer); timer = null; downAt = 0;
    if (ringing) clear();
    if (pressed && !cancelled && (!ringing || quick)) showRemotePair();
  };
  btn.addEventListener('pointerdown', (e) => { try { btn.setPointerCapture(e.pointerId); } catch {} down(); });
  btn.addEventListener('pointerup', () => up(false));
  btn.addEventListener('pointercancel', () => up(true));
  btn.addEventListener('contextmenu', (e) => e.preventDefault()); // (a long touch isn't a right-click here)
  btn.addEventListener('keydown', (e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); down(); } });
  btn.addEventListener('keyup', (e) => { if (e.key === ' ' || e.key === 'Enter') up(false); });
}

// The tip for someone who has not found the phone button (public/tip.js): on each visit to Home, "Connect a phone or
// tablet" comes out of the button for 10 s and goes back into it, leaving it white with its icon's cue, until the phone sheet
// is opened (from the tip, the button, or Settings) or the tip is dismissed. Then never again on this screen
// (`phoneTipDone`: a new name, so everyone sees the tip once more, whatever they did with the old card). Only while no phone is connected, where the button shows (not phone widths), and not on a following
// screen or over the player. It gives way to anything else that asks for attention, and to the settings button's tip
// (public/signedout.js: app.js route() offers a visit to that first).
let phoneTip = null, remotesHeard = false, tipWanted = false, inputAt = -1e9, tipY = 0;
const tipDone = () => pref.get('phoneTipDone', false);
const shownNow = (id) => { const el = $(id); return !!el && !el.hidden; };
export const tipBusy = () => document.body.classList.contains('following')
  || ['toast', 'sheet', 'news', 'player', 'np', 'shelf', 'search-drop', 'fs-hop'].some(shownNow)
  || ($('game') && !inPip()) || !!document.querySelector('body > .f-ask, body > .f-sheet, body > .rear-ask, .menu:not([hidden])')
  || document.activeElement === $('search');
const tipMayShow = () => !tipDone() && !remoteCount && !document.body.classList.contains('following') && $('player').hidden && $('remote-btn').offsetParent !== null;
function makePhoneTip() {
  phoneTip = buttonTip($('remote-btn'), {
    text: 'Connect a phone or tablet',
    onOpen: () => showRemotePair(),
    onEnd: () => pref.set('phoneTipDone', true),
  });
  tipGivesWay(phoneTip);
  return phoneTip;
}
// Every tip out of a top-bar button (this one, the settings button's, the info button's) gives way the same: something else
// up (a toast, the ask to follow, the welcome, a sheet or menu, the player, the search field in use) sends it back in and
// holds the cues; a scroll by hand sends it back in; so does a phone-width window.
const giving = new Set();
/** A tip that gives way (public/tip.js). */
export function tipGivesWay(tip) {
  const first = !giving.size;
  giving.add(tip);
  if (!first) return;
  let busy = false;
  const check = () => { const b = !!tipBusy(); if (b !== busy) { busy = b; buttonTip.hush(b); } };
  const watch = new MutationObserver(check);
  for (const id of ['toast', 'sheet', 'news', 'player', 'np', 'shelf', 'search-drop', 'fs-hop', 'p-menu']) if ($(id)) watch.observe($(id), { attributes: true, attributeFilter: ['hidden'] });
  watch.observe(document.body, { childList: true, attributes: true, attributeFilter: ['class'] });
  $('search').addEventListener('focus', check); $('search').addEventListener('blur', check);
  // Scrolled by hand (a wheel, a finger, a key, the scroll bar; not the page putting itself back where it was): the tip goes back in.
  const byHand = () => { inputAt = performance.now(); };
  addEventListener('wheel', byHand, { passive: true, capture: true });
  addEventListener('touchmove', byHand, { passive: true, capture: true });
  addEventListener('keydown', (e) => { if (/^(Arrow(Up|Down)|Page(Up|Down)|Home|End| )$/.test(e.key)) byHand(); }, { capture: true });
  addEventListener('pointerdown', (e) => { if (e.target === document.documentElement) byHand(); }, { passive: true, capture: true }); // (the scroll bar)
  const outNow = () => [...giving].filter(t => t.state === 'out');
  addEventListener('scroll', () => { if (performance.now() - inputAt < 1000 && Math.abs(scrollY - tipY) > 4) outNow().forEach(t => t.retract()); }, { passive: true });
  // At phone width the phone button is gone, and the bar has no room for words: the tip goes back in.
  matchMedia('(max-width: 640px)').addEventListener('change', (e) => { if (e.matches) outNow().forEach(t => t.retract()); });
  check();
}
/** A tip is about to come out on a visit: a scroll by hand from here sends it back in. */
export function tipVisitAt() { tipY = scrollY; }
/** A visit to Home (opened, or come back to from another page; not a redraw, nor the player closing over it). */
export function phoneTipVisit() {
  tipWanted = true;
  if (!remotesHeard) return; // (shown once the server has said whether a phone is connected: the 'remotes' event)
  tipWanted = false;
  if (!tipMayShow()) return;
  tipVisitAt();
  (phoneTip || makePhoneTip()).show();
}
/** Home left for another page: the tip goes back into the button (which stays white). */
export function phoneTipAway() {
  tipWanted = false;
  if (phoneTip && phoneTip.state === 'out') phoneTip.retract();
}
function phoneTipRemotes() {
  remotesHeard = true;
  if (remoteCount) { tipWanted = false; if (phoneTip) phoneTip.stop(); return; } // (a phone connected: as it was before the tip)
  if (tipWanted && /^#?\/?$/.test(routeNow())) phoneTipVisit();
}
// A sheet takes the focus while it's open and gives it back to what opened it; Escape closes it.
let sheetFrom = null, sheetAt = -1e9;
new MutationObserver(() => {
  if (!$('sheet').hidden) { sheetAt = performance.now(); sheetFrom = document.activeElement; $('sheet-card').focus({ preventScroll: true }); }
  else if (sheetFrom) { try { if (document.contains(sheetFrom)) sheetFrom.focus({ preventScroll: true }); } catch {} sheetFrom = null; }
}).observe($('sheet'), { attributes: true, attributeFilter: ['hidden'] });
// A sheet opened as a finger lifts (the phone button) is under that finger: the tap's own click lands on the sheet's
// background, which closes it. That click is dropped; a tap on the background from half a second on closes it as before.
document.addEventListener('click', (e) => { if (e.target === $('sheet') && performance.now() - sheetAt < 500) e.stopPropagation(); }, true);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('sheet').hidden) closeSheet(); });
export function closeSheet() { joinLevel = 'watch'; phoneJoin = 'queue'; $('sheet').hidden = true; $('sheet-card').innerHTML = ''; $('sheet-card').classList.remove('compact', 'tour'); delete $('sheet-card').dataset.pair; clearTimeout(watchCodeTimer); }
