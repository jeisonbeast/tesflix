// Browser's page (lib/devbrowse.js; the Browser tab in the dock, /browse). A Chrome on the server
// is drawn on the canvas and steered by touch. The picture never goes through a <video> (the vehicle blanks those while
// it moves):
//   WebRTC, track   the connection's picture track read frame by frame (MediaStreamTrackProcessor) onto the canvas;
//   WebRTC, frames  where that is missing, the connection's compressed frames taken as they arrive and decoded here
//                   (WebCodecs), as the game player does;
//   socket          the server's frames over this page's WebSocket, decoded the same way (the spike's carrying).
// Sound is always Opus decoded here and played by the game player's own audio worklet (public/game-audio.js): Web Audio
// is how the app plays every sound in the vehicle, and its WebRTC audio output has been heard broken there before.
// With ?sound=video the arrangement from the first proof of concept is used instead: a hidden <video> given
// both the picture and the sound tracks, which plays the sound.
// Other addresses: ?via=socket starts on the socket, ?input=socket sends touch over the socket even with WebRTC, ?picture=frames forces the decoder path, ?start=<address or words>
// opens there, ?mobile=1 lays pages out as on a phone, ?playout=normal lets Chrome's jitter buffer hold frames as usual
// (the server otherwise asks for none).
const $ = (id) => document.getElementById(id);
const q = new URLSearchParams(location.search);
const canvas = $('view'), stage = $('stage'), addr = $('addr'), typeBox = $('type');
const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });
// UDP where it reaches the server; where it didn't (its port not open), the socket, remembered on this screen for a day.
const KEPT = 'tf-browse-socket', socketKept = () => { try { return Date.now() - Number(localStorage.getItem(KEPT) || 0) < 864e5; } catch { return false; } };
let via = q.get('via') === 'socket' || (!q.get('via') && socketKept()) ? 'ws' : 'webrtc';
let ws = null, pc = null, dc = null, view = { w: 0, h: 0 }, udpPort = 0, path = '', soundPath = '', ice = '', switching = false, gone = false, udpTimer = null, worker = null;
const st = { frames: 0, framesAll: 0, bytes: 0, dropped: 0, audioPkts: 0, audioAll: 0, taps: [], missed: 0, pings: [], srv: null, prev: null, firstAt: 0 };
const send = (m) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); };
// Touch and typing go over the WebRTC data channel once it is open (the same road as the picture), else the socket
// (always the socket with ?input=socket, to tell the two roads' delays apart).
const inputBySocket = q.get('input') === 'socket';
const input = (m) => { if (!inputBySocket && dc && dc.readyState === 'open') { try { dc.send(JSON.stringify(m)); return; } catch {} } send(m); };

// ---- Saying what is happening ------------------------------------------------------------------------------------------
function note(text, socketButton = false) {
  $('note').querySelectorAll('.note-row').forEach(r => r.remove()); // (a question asked here goes with what it said)
  $('note').hidden = !text;
  $('note-text').textContent = text || '';
  $('note-socket').hidden = !socketButton || via === 'ws';
}
$('note-socket').addEventListener('click', () => switchTo('ws'));

// ---- The connection to the server -----------------------------------------------------------------------------------------
function connect() {
  switching = false;
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/browse/ws`);
  ws.binaryType = 'arraybuffer';
  ws.onopen = () => {
    const r = stage.getBoundingClientRect();
    send({ t: 'hello', w: Math.round(r.width), h: Math.round(r.height), mode: via, start: q.get('start') || '', mobile: q.get('mobile') === '1', playout: q.get('playout') || '', frames: via === 'webrtc' && wantFrames });
    note('Starting the browser on the server…');
  };
  ws.onmessage = (e) => { if (typeof e.data === 'string') onText(e.data); else onBinary(new Uint8Array(e.data)); };
  ws.onclose = () => {
    closeRtc(); playIn(false);
    if (switching || gone) return;
    note('The connection to the server was lost. Connecting again…');
    setTimeout(connect, 2000);
  };
  $('via').textContent = via === 'ws' ? 'Use WebRTC' : 'Use socket';
}
function switchTo(v) {
  via = v;
  const u = new URL(location.href); if (v === 'ws') u.searchParams.set('via', 'socket'); else u.searchParams.delete('via'); history.replaceState(null, '', u);
  switching = true;
  try { ws.close(); } catch {}
  closeRtc();
  resetDecoders();
  setTimeout(connect, 150);
}
$('via').addEventListener('click', () => switchTo(via === 'ws' ? 'webrtc' : 'ws'));
// The figures and the way it is carried, for testing (?debug=1); ✕ back to TesFlix, where it was opened from.
if (q.get('debug') === '1') { $('stats').hidden = false; $('via').hidden = false; }
// Home: the person's start page. More: make the page showing their start page, or clear cookies.
$('home').addEventListener('click', () => { closeMenu(); send({ t: 'home' }); });
let pageUrl = '';
const menu = $('menu');
function closeMenu() { menu.hidden = true; $('more').setAttribute('aria-expanded', 'false'); }
$('more').addEventListener('click', (e) => {
  e.stopPropagation();
  if (!menu.hidden) return closeMenu();
  closeFavs();
  let host = ''; try { host = new URL(pageUrl).hostname.replace(/^www\./, ''); } catch {}
  $('make-start').disabled = !host; $('make-start-at').textContent = host || 'Open a page first';
  menu.hidden = false; $('more').setAttribute('aria-expanded', 'true');
});
document.addEventListener('pointerdown', (e) => { if (!menu.hidden && !menu.contains(e.target) && !$('more').contains(e.target)) closeMenu(); }, true);
$('make-start').addEventListener('click', () => { closeMenu(); send({ t: 'make-start' }); });
// Play in TesFlix: there while the page plays a video our player can take (lib/pagevideo.js).
function playIn(on) { const b = $('play-in'); b.classList.toggle('on', !!on); b.tabIndex = on ? 0 : -1; b.setAttribute('aria-hidden', String(!on)); }
$('play-in').addEventListener('click', () => send({ t: 'play-in' }));
// Clear cookies: asked first (every site here signs out), then done on the server, and said.
$('clear').addEventListener('click', () => {
  closeMenu();
  const n = $('note'); n.hidden = false; $('note-socket').hidden = true;
  $('note-text').textContent = 'Clear cookies? Every site you’re signed in to here signs you out.';
  const row = document.createElement('div'); row.className = 'note-row';
  row.innerHTML = '<button type="button" data-c="1">Clear cookies</button><button type="button" class="ghost" data-c="0">Cancel</button>';
  n.querySelectorAll('.note-row').forEach(r => r.remove()); n.appendChild(row);
  row.onclick = (e) => { const b = e.target.closest('[data-c]'); if (!b) return; row.remove(); if (b.dataset.c === '1') { send({ t: 'clear' }); note('Clearing…'); } else note(''); };
});
$('close').addEventListener('click', () => { try { if (sessionStorage.getItem('tf-played-in')) { sessionStorage.removeItem('tf-played-in'); location.href = '/'; return; } } catch {} let ours = false; try { ours = !!document.referrer && new URL(document.referrer).origin === location.origin; } catch {} if (ours && history.length > 1) history.back(); else location.href = '/'; });

function onText(data) {
  let m; try { m = JSON.parse(data); } catch { return; }
  if (m.t === 'starting') note('Starting the browser on the server…');
  else if (m.t === 'soon') note('Recently updated. Please wait while it loads.'); // (the server waits for its Chrome and carries on by itself: lib/devbrowse.js hello)
  else if (m.t === 'ready') {
    view = { w: m.w, h: m.h }; udpPort = m.udpPort;
    if (canvas.width !== m.w || canvas.height !== m.h) { canvas.width = m.w; canvas.height = m.h; }
    path = via === 'ws' ? 'socket' : ''; soundPath = via === 'ws' ? 'socket' : '';
    note(via === 'ws' ? 'Waiting for the picture…' : 'Connecting over UDP…');
    st.firstAt = 0;
  } else if (m.t === 'offer') rtcOffer(m.sdp).catch((err) => note(`WebRTC couldn’t start here (${err.message}).`, true));
  else if (m.t === 'rtc-failed') note(m.reason, true);
  else if (m.t === 'busy') { note(m.reason); via = 'ws'; $('via').textContent = 'Use WebRTC'; }
  else if (m.t === 'url') { pageUrl = m.url || ''; starNow(); if (document.activeElement !== addr) addr.value = m.url || ''; $('back').disabled = !m.back; $('fwd').disabled = !m.fwd; }
  else if (m.t === 'video') playIn(m.on);
  // (The page's video, opened by the player at the same second: `tc-resume`, public/playback.js. Its ✕ comes back here.)
  else if (m.t === 'play-in') { try { sessionStorage.setItem('tc-resume', JSON.stringify({ sk: m.sk, id: m.id, t: m.at, at: Date.now() })); sessionStorage.setItem('tf-played-in', `${m.sk}/${m.id}`); } catch {} gone = true; location.href = `/#/play/${m.sk}/${encodeURIComponent(m.id)}`; }
  else if (m.t === 'favs') { setFavs(m.favs, m.added); if (typed) ask(typed); }
  else if (m.t === 'suggest') suggested(m);
  else if (m.t === 'site-forgot') { if (typed) ask(typed); }
  else if (m.t === 'start-set') { let host = m.url; try { host = new URL(m.url).hostname.replace(/^www\./, ''); } catch {} note(`${host} is your start page`); setTimeout(() => note(''), 2500); }
  else if (m.t === 'focus') { if (m.on) showType(m); else hideType(); }
  else if (m.t === 'srv') st.srv = m;
  else if (m.t === 'pong') { st.pings.push(performance.now() - m.c); if (st.pings.length > 5) st.pings.shift(); }
  else if (m.t === 'refused') { note(m.reason); setTimeout(() => note(''), 4000); }
  else if (m.t === 'cleared') { note('Cookies cleared'); setTimeout(() => note(''), 2500); }
  else if (m.t === 'error') note(m.reason);
  else if (m.t === 'gone') { gone = true; note(m.reason); }
}

// ---- Drawing, and the tap-to-picture marker -------------------------------------------------------------------------------
// A touch asks the server to flash a magenta square over the top left corner of its page; the time from the touch to the
// first frame drawn here with the square in it is the tap delay, all on this page's own clock.
let tap = null, lastMark = 0;
const timing = q.get('debug') === '1'; // (each tap timed by a square drawn in the page's corner: for testing only)
const mk = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(4, 4) : Object.assign(document.createElement('canvas'), { width: 4, height: 4 });
const mctx = mk.getContext('2d', { willReadFrequently: true });
function draw(src, sw, sh) {
  ctx.drawImage(src, 0, 0, canvas.width, canvas.height);
  st.frames++; st.framesAll++;
  if (!st.firstAt) { st.firstAt = performance.now(); note(''); }
  if (tap) {
    const k = sw / (view.w || sw);
    mctx.drawImage(src, Math.max(0, 6 * k), Math.max(0, 6 * k), 4 * k, 4 * k, 0, 0, 4, 4);
    const d = mctx.getImageData(0, 0, 4, 4).data;
    let r = 0, g = 0, b = 0;
    for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; }
    r /= 16; g /= 16; b /= 16;
    const now = performance.now();
    if (r > 170 && b > 170 && g < 110) { st.taps.push(now - tap.t0); if (st.taps.length > 50) st.taps.shift(); tap = null; lastMark = now; }
    else if (now - tap.t0 > 8000) { st.missed++; tap = null; }
  }
}

// ---- WebRTC ----------------------------------------------------------------------------------------------------------
const hasScript = typeof RTCRtpScriptTransform === 'function';
const hasLegacy = typeof RTCRtpReceiver !== 'undefined' && 'createEncodedStreams' in RTCRtpReceiver.prototype;
const hasTrack = typeof MediaStreamTrackProcessor === 'function';
const wantFrames = q.get('picture') === 'frames' || !hasTrack;
const soundByVideo = q.get('sound') === 'video' || (!hasScript && !hasLegacy);
let vTrack = null, aTrack = null, soundEl = null;
const takers = { video: null, audio: null };
function workerFor() {
  if (!worker) { worker = new Worker('/browse-worker.js'); worker.onmessage = (e) => { const f = e.data; const fn = takers[f.kind]; if (fn) fn(f); }; }
  return worker;
}
/** The receiver's compressed frames, to `fn` ({data, type}), as they arrive. */
function framesOf(receiver, kind, legacy, fn) {
  takers[kind] = fn;
  if (!legacy) { receiver.transform = new RTCRtpScriptTransform(workerFor(), { kind }); return; }
  const rd = receiver.createEncodedStreams().readable.getReader();
  (async () => { for (;;) { const { value, done } = await rd.read(); if (done) return; fn({ data: value.data, type: value.type || '' }); } })().catch(() => {});
}
const passOn = (receiver) => { const s = receiver.createEncodedStreams(); s.readable.pipeTo(s.writable).catch(() => {}); };
async function rtcOffer(sdp) {
  closeRtc();
  const legacy = !hasScript && hasLegacy && (wantFrames || !soundByVideo);
  pc = new RTCPeerConnection({ bundlePolicy: 'max-bundle', ...(legacy ? { encodedInsertableStreams: true } : {}) });
  pc.ontrack = (e) => {
    const r = e.receiver;
    if (e.track.kind === 'video') {
      vTrack = e.track;
      try { r.jitterBufferTarget = 0; } catch {}
      try { r.playoutDelayHint = 0; } catch {}
      if (!wantFrames) { path = 'track'; if (legacy) passOn(r); pump(e.track); }
      else if (hasScript || hasLegacy) { path = 'frames'; framesOf(r, 'video', legacy, (f) => decodeVideo(f.data, f.type === 'key')); }
      else note('This browser can’t draw the picture.', true);
    } else {
      aTrack = e.track;
      try { r.playoutDelayHint = 0; } catch {}
      if (!soundByVideo) { soundPath = 'frames'; framesOf(r, 'audio', legacy, (f) => decodeAudio(f.data)); }
      else { soundPath = 'video'; if (legacy) passOn(r); }
    }
    if (soundPath === 'video' && vTrack && aTrack && !soundEl) {
      soundEl = document.createElement('video');
      soundEl.className = 'probe'; soundEl.playsInline = true; soundEl.autoplay = true;
      soundEl.srcObject = new MediaStream([vTrack, aTrack]);
      document.body.append(soundEl);
      soundEl.play().catch(() => {});
    }
  };
  pc.ondatachannel = (e) => { dc = e.channel; };
  pc.onicecandidate = (e) => { if (e.candidate && e.candidate.candidate) send({ t: 'cand', c: e.candidate.toJSON() }); };
  pc.onconnectionstatechange = () => {
    ice = pc ? pc.connectionState : '';
    if (ice === 'connected') { clearTimeout(udpTimer); if (!st.firstAt) note('Waiting for the picture…'); }
    if (ice === 'failed') noUdp();
  };
  await pc.setRemoteDescription({ type: 'offer', sdp });
  await pc.setLocalDescription(await pc.createAnswer());
  send({ t: 'answer', sdp: pc.localDescription.sdp });
  clearTimeout(udpTimer);
  udpTimer = setTimeout(() => { if (pc && pc.connectionState !== 'connected') noUdp(); }, 6000);
}
// No UDP to the server (its port not open to here): on over the page's own connection, at once, and from the start next time.
function noUdp() {
  if (via !== 'webrtc') return;
  try { localStorage.setItem(KEPT, String(Date.now())); } catch {}
  note('Connecting another way…');
  switchTo('ws');
}
function closeRtc() {
  clearTimeout(udpTimer);
  try { pc && pc.close(); } catch {}
  pc = null; dc = null; vTrack = null; aTrack = null; ice = '';
  if (soundEl) { soundEl.srcObject = null; soundEl.remove(); soundEl = null; }
  takers.video = takers.audio = null;
}
async function pump(track) {
  const reader = new MediaStreamTrackProcessor({ track, maxBufferSize: 1 }).readable.getReader();
  for (;;) {
    const { value: f, done } = await reader.read();
    if (done) return;
    try { draw(f, f.displayWidth, f.displayHeight); } finally { f.close(); }
  }
}

// ---- Decoding here (the socket, and WebRTC's frames path) -----------------------------------------------------------------
let dec = null, codec = '', needKey = true, vts = 0, lastKeyAsk = 0;
let actx = null, adec = null, node = null, nodeReady = false, held = [], ats = 0;
function avc(au) {
  for (let i = 0; i + 8 < au.length; i++) if (au[i] === 0 && au[i + 1] === 0 && au[i + 2] === 1 && (au[i + 3] & 0x1f) === 7) {
    const h = (x) => x.toString(16).padStart(2, '0'); return `avc1.${h(au[i + 4])}${h(au[i + 5])}${h(au[i + 6])}`;
  }
  return 'avc1.42e01f';
}
const askKey = () => { needKey = true; if (performance.now() - lastKeyAsk > 500) { lastKeyAsk = performance.now(); send({ t: 'key-frame' }); } };
function resetDecoders() {
  try { dec && dec.state !== 'closed' && dec.close(); } catch {}
  dec = null; codec = ''; needKey = true;
}
function decodeVideo(data, key) {
  const au = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (needKey && !key) return askKey();
  if (!key && dec && dec.decodeQueueSize > 3) { st.dropped++; return askKey(); }
  try {
    if (key && (!dec || dec.state !== 'configured' || avc(au) !== codec)) {
      try { dec && dec.close(); } catch {}
      codec = avc(au);
      dec = new VideoDecoder({ output: (f) => { try { draw(f, f.displayWidth, f.displayHeight); } finally { f.close(); } }, error: () => { dec = null; askKey(); } });
      dec.configure({ codec, optimizeForLatency: true });
    }
    dec.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp: (vts += 16667), data: au }));
    needKey = false;
  } catch { dec = null; askKey(); }
}
function setupAudio() {
  if (adec || typeof AudioDecoder !== 'function') return;
  actx = actx || new AudioContext({ latencyHint: 'interactive', sampleRate: 48000 });
  if (!node && actx.audioWorklet) {
    node = 'loading';
    actx.audioWorklet.addModule('/game-audio.js').then(() => {
      node = new AudioWorkletNode(actx, 'tc-game-audio', { numberOfInputs: 0, outputChannelCount: [2] });
      node.connect(actx.destination);
      nodeReady = true;
      for (const m of held) node.port.postMessage(m, m.pcm.map(a => a.buffer));
      held = [];
    }).catch(() => { node = null; });
  }
  adec = new AudioDecoder({
    output: (d) => {
      try {
        const n = d.numberOfFrames, pcm = [];
        for (let c = 0; c < Math.min(2, d.numberOfChannels); c++) { const a = new Float32Array(n); d.copyTo(a, { planeIndex: c, format: 'f32-planar' }); pcm.push(a); }
        const m = { pcm, rate: d.sampleRate };
        if (nodeReady) node.port.postMessage(m, pcm.map(a => a.buffer)); else if (held.push(m) > 50) held.shift();
      } finally { d.close(); }
    },
    error: () => { adec = null; },
  });
  adec.configure({ codec: 'opus', sampleRate: 48000, numberOfChannels: 2 });
}
function decodeAudio(data) {
  st.audioPkts++; st.audioAll++;
  if (!adec) setupAudio();
  if (!adec || adec.state !== 'configured') return;
  try { adec.decode(new EncodedAudioChunk({ type: 'key', timestamp: (ats += 20000), data: data instanceof Uint8Array ? data : new Uint8Array(data) })); } catch {}
}
const unlockAudio = () => { try { if (actx && actx.state !== 'running') actx.resume(); } catch {} try { if (soundEl && soundEl.paused) soundEl.play().catch(() => {}); } catch {} };
function onBinary(b) {
  st.bytes += b.length;
  if (b[0] === 1) decodeVideo(b.subarray(10), b[1] === 1);
  else if (b[0] === 2) decodeAudio(b.subarray(10));
}

// ---- Touch ------------------------------------------------------------------------------------------------------------
const fingers = new Map(); // id -> [x, y] on the server's page
function at(t) {
  const r = canvas.getBoundingClientRect();
  return [Math.round((t.clientX - r.left) * view.w / r.width), Math.round((t.clientY - r.top) * view.h / r.height)];
}
const pts = () => [...fingers].map(([id, [x, y]]) => [id, x, y]);
// Each carries the time it happened here (`at`): the messages arrive unevenly, and the page there works out a flick's speed
// from the times (lib/devbrowse.js touchTimes).
function touch(type, e, first) {
  if (!view.w) return;
  const m = { t: 'touch', type, pts: pts(), at: Math.round((performance.timeOrigin + e.timeStamp) * 10) / 10 };
  // A fresh touch is timed, unless the last square may still be showing or one is being timed. Only for testing (?debug=1):
  // the square is drawn on the page itself, in its corner, where anyone sees it (2026-12-21).
  if (timing && first && !tap && performance.now() - lastMark > 500) { m.mark = 1; tap = { t0: performance.now() }; }
  input(m);
}
canvas.addEventListener('touchstart', (e) => {
  e.preventDefault(); unlockAudio(); typeAgain();
  const first = fingers.size === 0;
  for (const t of e.changedTouches) fingers.set(t.identifier % 1000, at(t));
  touch('start', e, first);
}, { passive: false });
canvas.addEventListener('touchmove', (e) => { e.preventDefault(); for (const t of e.changedTouches) fingers.set(t.identifier % 1000, at(t)); touch('move', e); }, { passive: false });
const lift = (type) => (e) => { e.preventDefault(); for (const t of e.changedTouches) fingers.delete(t.identifier % 1000); touch(type, e); };
canvas.addEventListener('touchend', lift('end'), { passive: false });
canvas.addEventListener('touchcancel', lift('cancel'), { passive: false });
// A mouse (a computer, for trying it out) steers as one finger.
let mouseDown = false;
canvas.addEventListener('mousedown', (e) => { e.preventDefault(); unlockAudio(); typeAgain(); mouseDown = true; fingers.set(0, at(e)); touch('start', e, true); });
window.addEventListener('mousemove', (e) => { if (!mouseDown) return; fingers.set(0, at(e)); touch('move', e); });
window.addEventListener('mouseup', (e) => { if (!mouseDown) return; mouseDown = false; fingers.delete(0); touch('end', e); });
// A mouse's wheel (or a trackpad's two fingers): the page scrolled where the pointer is, gathered to one message a frame.
let wheel = null;
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  if (!view.w) return;
  const k = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? view.h : 1, [x, y] = at(e);
  if (!wheel) { wheel = { x, y, dx: 0, dy: 0 }; requestAnimationFrame(() => { const w = wheel; wheel = null; input({ t: 'wheel', x: w.x, y: w.y, dx: Math.round(w.dx), dy: Math.round(w.dy) }); }); }
  wheel.x = x; wheel.y = y; wheel.dx += e.deltaX * k; wheel.dy += e.deltaY * k;
}, { passive: false });

// ---- Typing: a real field here while one has focus there, so the vehicle's own keyboard comes up ----------------------------
let composing = false;
function showType(f) {
  typeBox.hidden = false;
  typeBox.type = f.type === 'password' ? 'password' : f.type === 'email' ? 'email' : f.type === 'search' ? 'search' : f.type === 'url' ? 'url' : f.type === 'tel' ? 'tel' : f.type === 'number' ? 'number' : 'text';
  typeBox.inputMode = f.mode || ''; typeBox.enterKeyHint = f.hint || '';
  typeBox.value = '';
  placeType(f.at);
  try { typeBox.focus({ preventScroll: true }); } catch {}
}
// The box here is never seen: it lies over the page's field being typed into, so the screen's own keyboard comes up for
// it, and what is typed shows in the page's field itself. (Where the page didn't say, over the top of the page.)
function placeType(at) {
  const s = typeBox.style, W = stage.clientWidth, H = stage.clientHeight;
  const [x, y, w, h] = Array.isArray(at) && at.length === 4 ? at : [0, 0, 1, 0.06];
  s.left = `${Math.round(x * W)}px`; s.top = `${Math.round(y * H)}px`; s.width = `${Math.max(40, Math.round(w * W))}px`; s.height = `${Math.max(30, Math.round(h * H))}px`;
}
// A tap while a field there has focus raises the keyboard again (from the tap itself, which a phone needs to show it).
const typeAgain = () => { if (!typeBox.hidden && document.activeElement !== typeBox) { try { typeBox.focus({ preventScroll: true }); } catch {} } };
function hideType() { if (document.activeElement === typeBox) typeBox.blur(); typeBox.hidden = true; }
typeBox.addEventListener('compositionstart', () => { composing = true; });
typeBox.addEventListener('compositionend', (e) => { composing = false; if (e.data) input({ t: 'text', s: e.data }); typeBox.value = ''; });
typeBox.addEventListener('input', (e) => {
  if (composing || e.isComposing) return;
  const it = e.inputType || '';
  if (/^insert(Text|ReplacementText|FromPaste|FromDrop)$/.test(it)) { const s = e.data != null ? e.data : typeBox.value; if (s) input({ t: 'text', s }); }
  else if (it === 'deleteContentBackward') input({ t: 'key', key: 'Backspace' });
  else if (it === 'deleteContentForward') input({ t: 'key', key: 'Delete' });
  else if (it === 'insertLineBreak' || it === 'insertParagraph') input({ t: 'key', key: 'Enter' });
  typeBox.value = '';
});
typeBox.addEventListener('keydown', (e) => {
  if (['Enter', 'Tab', 'Escape', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key) || (e.key === 'Backspace' && !typeBox.value)) { e.preventDefault(); input({ t: 'key', key: e.key }); }
});

// ---- The strip ----------------------------------------------------------------------------------------------------------
$('back').addEventListener('click', () => send({ t: 'back' }));
$('fwd').addEventListener('click', () => send({ t: 'forward' }));
$('reload').addEventListener('click', () => send({ t: 'reload' }));
addr.addEventListener('focus', () => { addr.select(); openFavs(); });
// ---- Favorites ----------------------------------------------------------------------------------------------------------
// The star pins the page showing (or unpins it); tapping the address box opens the panel of them under it: a tile opens
// its site. Edit: a tile's ✕ removes it, its name is tapped to rename it (20 characters), and a tile held and moved
// changes the order. Kept on the server, in the person's own Browser profile (lib/devbrowse.js).
let favs = [], editing = false;
const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fvPanel = $('favs'), fvGrid = $('fv-grid');
const isFav = () => !!pageUrl && favs.some(f => f.url === pageUrl);
function starNow() {
  const s = $('star'), on = isFav();
  s.disabled = !pageUrl; s.classList.toggle('on', on); s.setAttribute('aria-pressed', String(on));
  s.setAttribute('aria-label', on ? 'Remove from favorites' : 'Add to favorites');
}
function setFavs(list, added) { favs = Array.isArray(list) ? list : []; if (!favs.length) editing = false; starNow(); drawFavs(added); }
const letter = (f) => esc((f.name || '?').trim()[0] || '?').toUpperCase();
function drawFavs(added) {
  if (fvPanel.hidden) return;
  fvPanel.classList.toggle('editing', editing);
  $('fv-edit').hidden = !favs.length; $('fv-edit').textContent = editing ? 'Done' : 'Edit';
  fvGrid.innerHTML = favs.length ? favs.map(f => `<button class="fv${f.url === added ? ' new' : ''}" type="button" data-fu="${esc(f.url)}">
    <span class="ic">${f.icon ? `<img src="${esc(f.icon)}" alt="">` : letter(f)}</span><span class="nm">${esc(f.name)}</span>
    <span class="x" data-fx="${esc(f.url)}" aria-label="Remove ${esc(f.name)}"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"></path></svg></span></button>`).join('')
    : '<p>No favorites yet. Tap the star in the address box to pin the page you’re on.</p>';
}
// ---- Filling in the address box ---------------------------------------------------------------------------------------
// As words are typed the server says what to fill in (an address they begin, from the person's own favorites and sites)
// and what to offer; the rest of the address is put after what was typed, selected, so typing on replaces it and Enter
// goes there. Never as something is rubbed out. The panel then lists the offers in place of its tiles; empty, the tiles.
let typed = '', sugId = 0, rubbing = false;
const ICONS = { fav: '<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"></path></svg>',
  site: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"></circle><path d="M12 7v5l3 2"></path></svg>',
  word: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"></circle><path d="M15.5 15.5L20 20"></path></svg>' };
const X_ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"></path></svg>';
const ask = (q) => send({ t: 'suggest', q, id: ++sugId });
addr.addEventListener('beforeinput', (e) => { rubbing = /^delete/.test(e.inputType || ''); });
addr.addEventListener('input', () => {
  const s = addr.selectionStart, v = addr.value;
  typed = s === v.length ? v : v.slice(0, s); // (with a filled-in part still selected and rubbed out: what was typed)
  $('star').classList.toggle('typing', !!typed.trim()); // (the star is the page's: away while an address is typed, as in Chrome)
  if (!typed.trim()) { typed = ''; showList(false); return; }
  openFavs(); ask(typed);
});
function suggested(m) {
  if (m.id !== sugId || m.q !== typed || document.activeElement !== addr) return;
  const bare = typed.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '');
  if (!rubbing && m.inline && m.inline.startsWith(bare) && m.inline.length > bare.length && addr.value === typed) {
    addr.value = typed + m.inline.slice(bare.length);
    addr.setSelectionRange(typed.length, addr.value.length);
  }
  const rows = [...(m.items || []).map(x => ({ ...x, own: true })), ...(m.words || []).map(w => ({ kind: 'word', text: w }))];
  $('fv-list').innerHTML = rows.map(x => `<div class="sg ${x.kind}" role="option" data-sk="${x.kind}" data-su="${esc(x.url || '')}" data-st="${esc(x.text)}" data-sh="${esc(x.sub || '')}">${ICONS[x.kind]}
    <span class="tx">${esc(x.text)}${x.sub && x.sub !== x.text ? `<small>${esc(x.sub)}</small>` : ''}</span>${x.own ? `<button type="button" data-sx aria-label="${x.kind === 'fav' ? 'Remove from favorites' : 'Remove from suggestions'}">${X_ICON}</button>` : ''}</div>`).join('');
  showList(rows.length > 0);
}
function showList(on) {
  $('fv-list').hidden = !on; fvGrid.hidden = on;
  fvPanel.querySelector('.fv-h').hidden = on;
  if (!on) $('fv-list').innerHTML = '';
}
$('fv-list').addEventListener('pointerdown', (e) => e.preventDefault()); // (the address box keeps the keyboard up)
$('fv-list').addEventListener('click', (e) => {
  const row = e.target.closest('.sg');
  if (!row) return;
  if (e.target.closest('[data-sx]')) { // (its ✕: a favorite removed, a site not offered again until it is gone to again)
    if (row.dataset.sk === 'fav') send({ t: 'fav-remove', url: row.dataset.su }); else send({ t: 'site-forget', host: row.dataset.sh });
    row.remove(); return;
  }
  send({ t: 'go', q: row.dataset.sk === 'word' ? row.dataset.st : row.dataset.su });
  typed = ''; addr.blur(); closeFavs();
});
function openFavs() { if (!fvPanel.hidden && !fvPanel.classList.contains('closing')) return; closeMenu(); fvPanel.classList.remove('closing'); fvPanel.hidden = false; drawFavs(); }
function closeFavs() {
  if (fvPanel.hidden || fvPanel.classList.contains('closing')) return;
  editing = false; typed = ''; showList(false); $('star').classList.remove('typing');
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) { fvPanel.hidden = true; return; }
  fvPanel.classList.add('closing');
  fvPanel.addEventListener('animationend', () => { if (fvPanel.classList.contains('closing')) { fvPanel.hidden = true; fvPanel.classList.remove('closing'); } }, { once: true });
}
$('star').addEventListener('pointerdown', (e) => e.preventDefault()); // (the address box keeps its place: the panel stays as it is)
$('star').addEventListener('click', (e) => {
  e.stopPropagation();
  const s = $('star');
  if (isFav()) { send({ t: 'fav-remove', url: pageUrl }); return; }
  s.classList.remove('pop'); void s.offsetWidth; s.classList.add('pop');
  s.classList.add('on'); send({ t: 'fav-add' });
});
$('fv-edit').addEventListener('click', () => { editing = !editing; drawFavs(); });
fvGrid.addEventListener('click', (e) => {
  if (dragged) return;
  const x = e.target.closest('[data-fx]');
  if (x) { send({ t: 'fav-remove', url: x.dataset.fx }); return; }
  const t = e.target.closest('[data-fu]');
  if (!t) return;
  if (editing) { if (e.target.closest('.nm')) rename(t); return; }
  if (Date.now() - heldAt < 800) return; // (the tap that ends a hold opens nothing: the hold renames)
  send({ t: 'fav-go', url: t.dataset.fu }); addr.blur(); closeFavs();
});
function rename(tile) {
  const f = favs.find(x => x.url === tile.dataset.fu), nm = tile.querySelector('.nm');
  if (!f || !nm) return;
  const box = document.createElement('input');
  box.maxLength = 20; box.value = f.name; box.enterKeyHint = 'done'; box.setAttribute('aria-label', 'Name');
  nm.replaceWith(box); box.focus(); box.select();
  let done = false;
  const save = () => { if (done) return; done = true; const v = box.value.trim(); if (v && v !== f.name) send({ t: 'fav-rename', url: f.url, name: v }); else drawFavs(); };
  box.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); save(); } if (e.key === 'Escape') { done = true; drawFavs(); } });
  box.addEventListener('blur', save);
  box.addEventListener('click', (e) => e.stopPropagation());
}
// Out of Edit, a tile held still (half a second) is renamed: Edit opens with its name in a box, as a phone's home screen
// does. Moved first, it is a scroll or a tap, not a hold.
let heldAt = 0, hold = null;
fvGrid.addEventListener('pointerdown', (e) => {
  if (editing || hold) return;
  const t = e.target.closest('[data-fu]');
  if (!t) return;
  const url = t.dataset.fu, x = e.clientX, y = e.clientY;
  const stop = () => { clearTimeout(hold && hold.timer); hold = null; removeEventListener('pointermove', moved); removeEventListener('pointerup', stop); removeEventListener('pointercancel', stop); };
  const moved = (m) => { if (Math.hypot(m.clientX - x, m.clientY - y) > 10) stop(); };
  hold = { timer: setTimeout(() => {
    stop(); heldAt = Date.now();
    editing = true; drawFavs();
    const now = [...fvGrid.querySelectorAll('[data-fu]')].find(n => n.dataset.fu === url);
    if (now) rename(now);
  }, 500) };
  addEventListener('pointermove', moved); addEventListener('pointerup', stop); addEventListener('pointercancel', stop);
});
fvGrid.addEventListener('contextmenu', (e) => { if (e.target.closest('[data-fu]')) e.preventDefault(); });
// In Edit, a tile held and moved goes where it is let go; the new order is kept.
let dragged = null, dragFrom = null;
fvGrid.addEventListener('pointerdown', (e) => {
  const t = editing && !e.target.closest('[data-fx], input, .nm') && e.target.closest('[data-fu]');
  if (!t) return;
  dragFrom = { t, x: e.clientX, y: e.clientY, id: e.pointerId };
});
window.addEventListener('pointermove', (e) => {
  if (!dragFrom || e.pointerId !== dragFrom.id) return;
  if (!dragged && Math.hypot(e.clientX - dragFrom.x, e.clientY - dragFrom.y) < 12) return;
  dragged = dragFrom.t; dragged.classList.add('drag');
  const over = document.elementFromPoint(e.clientX, e.clientY), to = over && over.closest('[data-fu]');
  if (to && to !== dragged && to.parentElement === fvGrid) { const r = to.getBoundingClientRect(); fvGrid.insertBefore(dragged, e.clientX > r.left + r.width / 2 ? to.nextSibling : to); }
});
window.addEventListener('pointerup', () => {
  if (dragged) { dragged.classList.remove('drag'); send({ t: 'fav-order', urls: [...fvGrid.querySelectorAll('[data-fu]')].map(t => t.dataset.fu) }); setTimeout(() => { dragged = null; }, 0); }
  dragFrom = null;
});
// Tapped anywhere else, or the address gone to: the panel goes.
document.addEventListener('pointerdown', (e) => { if (!fvPanel.hidden && !fvPanel.contains(e.target) && !$('go').contains(e.target)) closeFavs(); }, true);
$('go').addEventListener('submit', (e) => { e.preventDefault(); if (addr.value.trim()) send({ t: 'go', q: addr.value }); addr.blur(); closeFavs(); });

// ---- Figures: on screen every second, to the server every 5 s ---------------------------------------------------------------
// Is the vehicle in Drive? A guess: a 2 px <video> of a still, quiet stream made here; the vehicle stops drawing <video>
// while it moves, so if this one stops having frames drawn while the canvas still gets them, it is likely moving.
let probeSeen = 0, probe = null;
if ('requestVideoFrameCallback' in HTMLVideoElement.prototype && HTMLCanvasElement.prototype.captureStream) {
  const c = document.createElement('canvas'); c.width = c.height = 2;
  const g = c.getContext('2d'); let n = 0;
  setInterval(() => { g.fillStyle = n++ % 2 ? '#010101' : '#020202'; g.fillRect(0, 0, 2, 2); }, 250);
  probe = document.createElement('video'); probe.muted = true; probe.playsInline = true; probe.className = 'probe';
  probe.srcObject = c.captureStream(4); document.body.append(probe); probe.play().catch(() => {});
  const cb = () => { probeSeen++; probe.requestVideoFrameCallback(cb); };
  probe.requestVideoFrameCallback(cb);
}
const quant = (a, p) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return Math.round(s[Math.min(s.length - 1, Math.floor(p * s.length))]); };
async function rtcNumbers() {
  if (!pc) return null;
  let bytes = 0, lost = 0, recv = 0, fd = 0, rtt = null, jit = null, pair = '';
  const r = await pc.getStats();
  r.forEach((x) => {
    if (x.type === 'inbound-rtp') { bytes += x.bytesReceived || 0; lost += Math.max(0, x.packetsLost || 0); recv += x.packetsReceived || 0; if (x.kind === 'video') { fd = x.framesDropped || 0; if (x.jitter != null) jit = x.jitter * 1000; } }
    if (x.type === 'transport' && x.selectedCandidatePairId) pair = x.selectedCandidatePairId;
  });
  const p = pair && r.get(pair);
  if (p && p.currentRoundTripTime != null) rtt = p.currentRoundTripTime * 1000;
  else r.forEach((x) => { if (x.type === 'candidate-pair' && x.nominated && x.currentRoundTripTime != null) rtt = x.currentRoundTripTime * 1000; });
  return { bytes, lost, recv, fd, rtt, jit };
}
let last = { at: performance.now(), frames: 0, bytes: 0, lost: 0, recv: 0, fd: 0, dropped: 0 }, sum = null;
const freshSum = () => ({ secs: 0, frames: 0, bytes: 0, lost: 0, recv: 0, fd: 0, dropped: 0, audio: 0, rtts: [], probe: 0 });
sum = freshSum();
let snap = {};
setInterval(async () => {
  if (ws && ws.readyState === 1 && via === 'ws') send({ t: 'ping', c: performance.now() });
  const now = performance.now(), dt = (now - last.at) / 1000;
  const n = via === 'webrtc' ? await rtcNumbers().catch(() => null) : null;
  const bytes = n ? n.bytes : st.bytes, lost = n ? n.lost : 0, recv = n ? n.recv : 0, fd = n ? n.fd : 0;
  const d = { frames: st.frames, bytes: Math.max(0, bytes - last.bytes), lost: Math.max(0, lost - last.lost), recv: Math.max(0, recv - last.recv), fd: Math.max(0, fd - last.fd), dropped: st.dropped - last.dropped };
  last = { at: now, frames: 0, bytes, lost, recv, fd, dropped: st.dropped };
  st.frames = 0;
  const rtt = n ? n.rtt : quant(st.pings, 0.5);
  const s = st.srv || {};
  const kbps = Math.round(d.bytes * 8 / dt / 1000);
  snap = {
    kind: via, path, sound: soundPath, ice, fps: Math.round(d.frames / dt), kbps, rttMs: rtt != null ? Math.round(rtt) : null,
    lostPct: d.lost + d.recv ? Math.round(d.lost / (d.lost + d.recv) * 1000) / 10 : (n ? 0 : null), dropped: d.fd + d.dropped,
    tapMed: quant(st.taps, 0.5), tapP95: quant(st.taps, 0.95), taps: st.taps.length, missed: st.missed,
    backlogKB: via === 'ws' && s.backlog != null ? Math.round(s.backlog / 1024) : null, backlogMs: via === 'ws' && s.backlog != null && kbps > 0 ? Math.round(s.backlog * 8 / kbps) : null,
    w: view.w, h: view.h, est: s.est, rung: s.rung, rungFps: s.fps, restarts: s.restarts, nacks: s.nacks, srvDrops: s.drops, switches: s.switches, inflightMs: s.inflightMs, jitterMs: n && n.jit != null ? Math.round(n.jit) : null,
  };
  sum.secs += dt; sum.frames += d.frames; sum.bytes += d.bytes; sum.lost += d.lost; sum.recv += d.recv; sum.fd += d.fd; sum.dropped += d.dropped; sum.audio += st.audioPkts; st.audioPkts = 0;
  if (rtt != null) sum.rtts.push(rtt);
  const label = via === 'ws' ? 'Socket' : path === 'frames' ? 'WebRTC frames' : 'WebRTC track';
  const parts = [label, `${snap.fps} fps`, `${(kbps / 1000).toFixed(1)} Mb/s`, snap.rttMs != null ? `${snap.rttMs} ms` : '– ms', snap.lostPct != null ? `lost ${snap.lostPct}%` : 'lost –', `dropped ${snap.dropped}`,
    snap.tapMed != null ? `tap ${snap.tapMed}/${snap.tapP95} ms` : 'tap –'];
  if (via === 'ws' && snap.backlogMs != null) parts.push(`backlog ${snap.backlogMs} ms`);
  $('stats').textContent = parts.join(' · ');
}, 1000);
setInterval(() => {
  if (!view.w || sum.secs < 1) return;
  const drive = probe ? (probeSeen === 0 && sum.frames > 0) : null;
  probeSeen = 0;
  const kbps = Math.round(sum.bytes * 8 / sum.secs / 1000);
  const body = { ...snap, fps: Math.round(sum.frames / sum.secs * 10) / 10, kbps, lost: sum.lost, lostPct: sum.lost + sum.recv ? Math.round(sum.lost / (sum.lost + sum.recv) * 1000) / 10 : snap.lostPct,
    dropped: sum.fd + sum.dropped, rttMs: quant(sum.rtts, 0.5), audioPkts: sum.audio, drive };
  sum = freshSum();
  fetch('/api/browse/stats', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => {});
}, 5000);

// For a test driving this page: what it has drawn and measured.
window.devBrowse = { rtc: async () => { if (!pc) return null; const o = []; (await pc.getStats()).forEach((x) => { if (x.type === 'inbound-rtp' && x.kind === 'video') o.push({ recv: x.packetsReceived, lost: x.packetsLost, nack: x.nackCount, pli: x.pliCount, fir: x.firCount, fRecv: x.framesReceived, fDec: x.framesDecoded, fDrop: x.framesDropped, freeze: x.freezeCount, kf: x.keyFramesDecoded, dec: x.decoderImplementation, jb: x.jitterBufferDelay && x.jitterBufferEmittedCount ? Math.round(x.jitterBufferDelay / x.jitterBufferEmittedCount * 1000) : null, w: x.frameWidth }); }); return o; }, snap: () => snap, taps: () => st.taps.slice(), state: () => ({ via, path, soundPath, ice, frames: st.framesAll, audio: st.audioAll, missed: st.missed, pending: !!tap, view }) };
connect();
