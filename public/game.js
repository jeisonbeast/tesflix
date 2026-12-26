// The game player: the console's or PC's video straight into WebCodecs and onto a
// canvas (plays in Drive), Opus audio through Web Audio, and the controller
// paired to the car read with the Gamepad API and sent back ~120 times a
// second. Video is built for delay: no buffer; if decoding falls behind,
// frames are dropped and a fresh keyframe is asked for. Audio plays from a
// small self-adjusting buffer on the audio thread (game-audio.js).
//
// Wire format (WebSocket /api/games/play): binary [1][flags][access unit] video,
// [2][Opus packet] audio; text JSON events. We send binary [1][16-byte pad],
// and every 2 s text {"cmd":"stats"} for the server's session log (telemetry.js),
// and twice a second {"cmd":"ping","n":…}, answered {"t":"pong","n":…} (the round trip to the server).
import { isPsPad } from './util.js';
import { delayMeter } from './game-delay.js';

const HOLD_MENU_MS = 800; // hold Create + Options to open TesFlix's menu

// Standard Gamepad mapping → PlayStation buttons (chiaki's bits).
const MAP = [
  [0, 1 << 0], [1, 1 << 1], [2, 1 << 2], [3, 1 << 3], // cross circle square triangle
  [4, 1 << 8], [5, 1 << 9],                         // L1 R1
  [8, 1 << 13], [9, 1 << 12],                       // Create (share), Options
  [10, 1 << 10], [11, 1 << 11],                     // L3 R3
  [12, 1 << 6], [13, 1 << 7], [14, 1 << 4], [15, 1 << 5], // d-pad up down left right
  [16, 1 << 15], [17, 1 << 14],                     // PS, touchpad click
];

export async function hevcSupported() {
  if (typeof VideoDecoder !== 'function') return false;
  try { return !!(await VideoDecoder.isConfigSupported({ codec: 'hvc1.1.6.L153.B0', hardwareAcceleration: 'prefer-hardware', optimizeForLatency: true })).supported; } catch { return false; }
}

// avc1.PPCCLL from the SPS in an Annex B access unit.
function avcCodec(au) {
  for (let i = 0; i + 8 < au.length; i++) {
    if (au[i] === 0 && au[i + 1] === 0 && au[i + 2] === 1 && (au[i + 3] & 0x1f) === 7) {
      const h = (x) => x.toString(16).padStart(2, '0');
      return `avc1.${h(au[i + 4])}${h(au[i + 5])}${h(au[i + 6])}`;
    }
  }
  return 'avc1.640033';
}
// NAL unit types in an Annex B access unit.
function nals(au, hevc) {
  const out = [];
  for (let i = 0; i + 3 < au.length; i++) {
    if (au[i] === 0 && au[i + 1] === 0 && au[i + 2] === 1) {
      out.push(hevc ? (au[i + 3] >> 1) & 0x3f : au[i + 3] & 0x1f);
      i += 2;
      if (out.length > 64) break;
    }
  }
  return out;
}
// The console sends its parameter sets (SPS/PPS, plus VPS for HEVC) as their own
// little message before the first picture, and not again with later keyframes.
// The browser's decoder needs them in the same chunk as a keyframe.
const isParam = (t, hevc) => hevc ? t >= 32 && t <= 34 : t === 7 || t === 8;
const isPicture = (t, hevc) => hevc ? t < 32 : t >= 1 && t <= 5;
const isIdr = (t, hevc) => hevc ? t >= 16 && t <= 21 : t === 5;

/** The controller that plays: the first connected one with the standard layout, else the first connected one. */
export function pickPad(list) {
  return list.find(p => p && p.connected && p.mapping === 'standard') || list.find(p => p && p.connected) || null;
}
/**
 * What a controller is doing, as the on-screen controller shows it (public/touchpad.js), into `out`: the buttons it
 * holds as the bits it sends (MAP), each trigger 0…1, each stick -1…1 (y down). No controller: all at rest, and false.
 */
export function padShown(gp, out) {
  let buttons = 0;
  if (gp) for (let k = 0; k < MAP.length; k++) { const b = gp.buttons[MAP[k][0]]; if (b && b.pressed) buttons |= MAP[k][1]; }
  const B = gp ? gp.buttons : [], A = gp ? gp.axes : [];
  out.buttons = buttons;
  out.l2 = (B[6] && B[6].value) || 0;
  out.r2 = (B[7] && B[7].value) || 0;
  out.lx = A[0] || 0; out.ly = A[1] || 0; out.rx = A[2] || 0; out.ry = A[3] || 0;
  return !!gp;
}
/** The controller that plays (pickPad), read for the on-screen controller: once a frame, apart from the 8 ms sending. */
export function readShownPad(out) {
  const list = navigator.getGamepads ? navigator.getGamepads() : [];
  return padShown(pickPad(Array.isArray(list) ? list : [...list]), out);
}
const canBuzz = (p) => !!(p && p.connected && p.vibrationActuator && typeof p.vibrationActuator.playEffect === 'function');

/**
 * Rumble on the controller. Games send it as changes (on, off), some many times a second; an effect only lasts as
 * long as asked, so a held one is renewed until it's turned off. `pads()`: the controllers there are.
 *   set(l, r, lt, rt, now)  what the game asks for, 0-255 (the triggers' motors: undefined when it has none);
 *                           played only when it differs from what is held
 *   tick(now)               renews a held one (call it often)
 *   stop()                  ends it (the stream ended)
 * The controller that plays, if it can vibrate; otherwise the first that can. Its trigger motors where it has them
 * and the game sends them. A controller or browser that can't vibrate: nothing happens.
 */
export function rumbler(pads, { lastsMs = 150, renewMs = 100 } = {}) {
  let held = [0, 0, null, null], at = -Infinity, padIndex = -1;
  const level = (v) => Math.max(0, Math.min(255, Math.round(Number(v) || 0)));
  const on = () => held.some(v => v > 0);
  const choose = () => { const list = pads(), p = pickPad(list); return canBuzz(p) ? p : list.find(canBuzz) || null; };
  const quiet = (p) => { try { const a = p.vibrationActuator, r = a.reset ? a.reset() : a.playEffect('dual-rumble', { duration: 0, strongMagnitude: 0, weakMagnitude: 0 }); if (r && r.catch) r.catch(() => {}); } catch {} };
  function play(now) {
    at = now;
    const p = choose();
    if (padIndex >= 0 && (!p || p.index !== padIndex)) { const old = pads().find(x => x && x.index === padIndex); if (canBuzz(old)) quiet(old); } // (another controller took over)
    padIndex = p ? p.index : -1;
    if (!p) return;
    if (!on()) return quiet(p);
    const [l, r, lt, rt] = held, act = p.vibrationActuator;
    const triggers = lt !== null && act.effects && [...act.effects].includes('trigger-rumble');
    const o = { duration: lastsMs, startDelay: 0, strongMagnitude: l / 255, weakMagnitude: r / 255 };
    if (triggers) { o.leftTrigger = lt / 255; o.rightTrigger = rt / 255; }
    try { const x = act.playEffect(triggers ? 'trigger-rumble' : 'dual-rumble', o); if (x && x.catch) x.catch(() => {}); } catch {}
  }
  return {
    set(l, r, lt, rt, now) {
      const t = lt != null || rt != null;
      const next = [level(l), level(r), t ? level(lt) : null, t ? level(rt) : null];
      if (next.every((v, i) => v === held[i])) return false;
      held = next;
      play(now);
      return true;
    },
    tick(now) { if (on() && now - at > renewMs) play(now); },
    stop() { if (on()) { held = [0, 0, null, null]; play(at); } padIndex = -1; },
  };
}

/**
 * Start a game stream into `canvas`.
 * opts: {kind, id, height, fps, kbps, hevc, auto (the server fits the picture to the connection as it goes), car, onState(text|null), onEnd(reason, error), onMenu(),
 *        silent (picture only: a rear screen watching, public/follow.js),
 *        openText, startingText (what to say while connecting, and once the game has started)}
 */
export function playGame(canvas, opts) {
  // A PlayStation controller in hand when the game starts: a PC is told so (it shows PlayStation buttons).
  const pads = navigator.getGamepads ? [...navigator.getGamepads()].filter(p => p && p.connected) : [];
  const q = new URLSearchParams({ kind: opts.kind, id: opts.id, h: String(opts.height || 1080), fps: String(opts.fps || 60), kbps: String(opts.kbps || 15000), hevc: opts.hevc ? '1' : '0', auto: opts.auto ? '1' : '0', pad: pads.length && isPsPad((pads.find(p => p.mapping === 'standard') || pads[0]).id) ? 'ps' : '', car: opts.car || '' }); // (car: a rear screen following this one watches the game)
  // (opts.socket: something that looks like that WebSocket, for a stream this screen holds itself: gfn-stream.js)
  const ws = opts.socket ? opts.socket() : new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/games/play?${q}`);
  ws.binaryType = 'arraybuffer';
  const ctx2d = canvas.getContext('2d', { alpha: false, desynchronized: true });
  let decoder = null, codec = '', hevc = false, needKey = true, ts = 0, lastIdr = 0, ended = false, params = null;
  let audio = null, audioDec = null, nextAt = 0, audioCfg = { channels: 2, rate: 48000 };
  const stats = { frames: 0, dropped: 0, bytes: 0 };
  const meter = delayMeter(); // (the delay figures of each 2 s report: game-delay.js)
  let quality = null; // the picture the server is sending on Auto: {level, height, fps, kbps} (level 0: as it comes)

  const state = (t) => opts.onState && opts.onState(t);
  const end = (reason, error) => {
    if (ended) return;
    ended = true;
    clearInterval(padTimer);
    clearInterval(telTimer);
    clearInterval(pingTimer);
    buzz.stop();
    try { ws.close(); } catch {}
    try { decoder && decoder.state !== 'closed' && decoder.close(); } catch {}
    try { audioDec && audioDec.state !== 'closed' && audioDec.close(); } catch {}
    try { audio && audio.close(); } catch {}
    opts.onEnd && opts.onEnd(reason, error);
  };
  const askKey = () => {
    const now = performance.now();
    needKey = true;
    if (now - lastIdr > 300 && ws.readyState === 1) { lastIdr = now; tel.video.keyAsks++; ws.send(JSON.stringify({ cmd: 'idr' })); }
  };

  function setupDecoder(first) {
    const c = hevc ? 'hvc1.1.6.L153.B0' : avcCodec(first);
    if (decoder && decoder.state === 'configured' && c === codec) return;
    try { decoder && decoder.close(); } catch {}
    codec = c;
    decoder = new VideoDecoder({
      output: (frame) => {
        // Padding past the right and bottom edges can be green, and the last row and column take
        // some of it: leave the last two pixels of a padded edge out (see _draw in player.js).
        const v = frame.visibleRect;
        const w = frame.displayWidth - (v && frame.codedWidth > v.x + v.width ? 2 : 0);
        const h = frame.displayHeight - (v && frame.codedHeight > v.y + v.height ? 2 : 0);
        if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
        ctx2d.drawImage(frame, 0, 0, w, h, 0, 0, w, h);
        meter.drawn(frame.timestamp, performance.now(), w, h); // (drawn: handed to the canvas; the screen shows it at its next refresh)
        frame.close();
        stats.frames++;
        tel.video.decoded++;
        if (stats.frames === 1) state(null);
      },
      error: () => { decoder = null; askKey(); },
    });
    decoder.configure({ codec, optimizeForLatency: true, hardwareAcceleration: 'prefer-hardware' });
  }

  function onVideo(bytes, at) {
    let au = bytes.subarray(1);
    stats.bytes += au.length;
    tel.video.kbytes += au.length / 1024;
    if (decoder && decoder.decodeQueueSize > tel.video.queueMax) tel.video.queueMax = decoder.decodeQueueSize;
    const types = nals(au, hevc);
    if (types.some(t => isParam(t, hevc))) {
      if (!types.some(t => isPicture(t, hevc))) { params = au.slice(); return; } // just the parameter sets: keep for the next keyframe
      params = au.slice(0, au.length); // (a keyframe that carries its own)
    }
    // A picture is here: timed from now to drawn under the timestamp its chunk will have (one not decoded leaves its
    // place to the next picture, which takes that timestamp).
    meter.arrived(ts, at);
    const key = types.some(t => isIdr(t, hevc));
    if (key && params && !types.some(t => isParam(t, hevc))) {
      const joined = new Uint8Array(params.length + au.length);
      joined.set(params, 0);
      joined.set(au, params.length);
      au = joined;
    }
    if (needKey && !key) return askKey();
    if (!key && decoder && decoder.decodeQueueSize > 3) { stats.dropped++; tel.video.dropped++; return askKey(); }
    try {
      if (key || !decoder || decoder.state !== 'configured') setupDecoder(au);
      decoder.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp: ts, data: au }));
      ts += 16667;
      needKey = false;
    } catch { decoder = null; askKey(); }
  }

  // Audio: Opus decoded here, played by an AudioWorklet (game-audio.js) from its
  // own small buffer on the audio thread, so late packets and busy moments on the
  // page don't break it up. Browsers without AudioWorklet schedule buffers instead.
  let worklet = null, workletReady = false, pendingPcm = [];
  let vol = null, quiet = !!opts.quiet; // (the mute: public/gamesound.js. The sound goes on arriving, so it is back at once)
  const out = () => { if (!vol) { vol = audio.createGain(); vol.gain.value = quiet ? 0 : 1; vol.connect(audio.destination); } return vol; };
  function setupAudio() {
    if (audioDec || typeof AudioDecoder !== 'function') return;
    audio = audio || new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive', sampleRate: audioCfg.rate });
    if (!worklet && audio.audioWorklet && typeof AudioWorkletNode === 'function') {
      worklet = 'loading';
      audio.audioWorklet.addModule(new URL('./game-audio.js', import.meta.url)).then(() => {
        if (ended) return;
        worklet = new AudioWorkletNode(audio, 'tc-game-audio', { numberOfInputs: 0, outputChannelCount: [2] });
        worklet.connect(out());
        worklet.port.onmessage = (e) => { if (e.data && e.data.stats) addAudioStats(e.data.stats); };
        workletReady = true;
        for (const m of pendingPcm) worklet.port.postMessage(m, m.pcm.map(a => a.buffer));
        pendingPcm = [];
      }).catch(() => { worklet = null; tel.audioMode = 'scheduled (worklet failed)'; });
    }
    audioDec = new AudioDecoder({
      output: (data) => {
        try {
          const n = data.numberOfFrames, ch = Math.min(2, data.numberOfChannels);
          if (worklet) {
            const pcm = [];
            for (let c = 0; c < ch; c++) { const a = new Float32Array(n); data.copyTo(a, { planeIndex: c, format: 'f32-planar' }); pcm.push(a); }
            const m = { pcm, rate: data.sampleRate };
            if (workletReady) worklet.port.postMessage(m, pcm.map(a => a.buffer));
            else if (pendingPcm.push(m) > 50) pendingPcm.shift();
            return;
          }
          const buf = audio.createBuffer(ch, n, data.sampleRate);
          for (let c = 0; c < ch; c++) data.copyTo(buf.getChannelData(c), { planeIndex: c, format: 'f32-planar' });
          const now = audio.currentTime;
          if (nextAt < now || nextAt > now + 0.3) { if (nextAt) tel.audioResets++; nextAt = now + 0.06; }
          const src = audio.createBufferSource();
          src.buffer = buf;
          src.connect(out());
          src.start(nextAt);
          nextAt += buf.duration;
        } catch {} finally { data.close(); }
      },
      error: () => { audioDec = null; tel.audioDecodeErrors++; },
    });
    audioDec.configure({ codec: 'opus', sampleRate: audioCfg.rate, numberOfChannels: audioCfg.channels });
  }
  let audioTs = 0, lastAudioAt = 0;
  function onAudio(bytes) {
    const now = performance.now();
    if (lastAudioAt) { const gap = now - lastAudioAt; if (gap > tel.net.audioGapMax) tel.net.audioGapMax = gap; if (gap > 40) tel.net.audioGaps40++; }
    lastAudioAt = now;
    tel.net.audioPkts++;
    if (!audioDec) setupAudio();
    if (!audioDec || audioDec.state !== 'configured') return;
    try { audioDec.decode(new EncodedAudioChunk({ type: 'key', timestamp: audioTs, data: bytes.subarray(1) })); audioTs += 10000; } catch {}
  }

  // ---- telemetry: every 2 s the car's view goes to the server's session log ----
  const freshTel = () => ({ video: { decoded: 0, dropped: 0, keyAsks: 0, kbytes: 0, queueMax: 0 }, net: { audioPkts: 0, audioGapMax: 0, audioGaps40: 0 }, stallMax: 0, audioResets: 0, audioDecodeErrors: 0, audioMode: tel ? tel.audioMode : '', aw: null });
  let tel = null;
  tel = freshTel();
  function addAudioStats(s) {
    const a = tel.aw || (tel.aw = { underruns: 0, trimmedMs: 0, silentBlocks: 0, levelMinMs: Infinity, levelMaxMs: 0, levelMs: 0, targetMs: 0, speedPpm: 0 });
    a.underruns += s.underruns; a.trimmedMs += s.trimmedMs; a.silentBlocks += s.silentBlocks;
    a.levelMinMs = Math.min(a.levelMinMs, s.levelMinMs); a.levelMaxMs = Math.max(a.levelMaxMs, s.levelMaxMs);
    a.levelMs = s.levelMs; a.targetMs = s.targetMs; a.speedPpm = s.speedPpm;
  }
  let helloSent = false, periodAt = performance.now();
  const telTimer = setInterval(() => {
    if (ws.readyState !== 1) return;
    const t = tel, now = performance.now(), secs = Math.max(0.5, (now - periodAt) / 1000);
    periodAt = now;
    // The same figures for every service (game-delay.js): the page's wait from a picture's arrival to drawn, the round trip
    // to this server, and pictures a second drawn, kilobits a second arrived and the size drawn. The server adds its own
    // leg and the route delay; GeForce NOW's socket adds the round trip to the rig (gfn-stream.js).
    const delay = { ...meter.take(now), fps: Math.round((t.video.decoded / secs) * 10) / 10, kbps: Math.round((t.video.kbytes * 1024 * 8) / 1000 / secs) };
    const s = {
      delay,
      video: { ...t.video, kbytes: Math.round(t.video.kbytes) }, net: { ...t.net, audioGapMax: Math.round(t.net.audioGapMax) }, stallMax: Math.round(t.stallMax),
      audio: t.aw ? { mode: 'worklet', ...t.aw, levelMinMs: t.aw.levelMinMs === Infinity ? 0 : t.aw.levelMinMs } : { mode: t.audioMode || (worklet ? 'worklet (starting)' : 'scheduled'), underruns: t.audioResets, trimmedMs: 0 },
      audioDecodeErrors: t.audioDecodeErrors, ctx: audio ? { state: audio.state, rate: audio.sampleRate, baseLatencyMs: Math.round((audio.baseLatency || 0) * 1000), outputLatencyMs: Math.round((audio.outputLatency || 0) * 1000) } : null,
    };
    if (!helloSent) { helloSent = true; s.hello = { ua: navigator.userAgent, screen: `${screen.width}x${screen.height}@${Math.round(devicePixelRatio * 100) / 100}`, hevc }; }
    try { ws.send(JSON.stringify({ cmd: 'stats', s })); } catch {}
    tel = freshTel();
  }, 2000);
  // The round trip to this server, twice a second, on the game's own socket: its answer waits behind any pictures
  // already queued for this screen, so it is the way a picture goes, backlog and all. (Not for a stream this screen
  // holds itself, which has no leg through the server, nor for a rear screen watching, whose socket doesn't answer.)
  const pingTimer = opts.socket || opts.silent ? null : setInterval(() => {
    if (ws.readyState === 1) { try { ws.send(JSON.stringify({ cmd: 'ping', n: meter.ping(performance.now()) })); } catch {} }
  }, 500);

  ws.onopen = () => state(opts.openText || 'Connecting to your PlayStation…');
  ws.onmessage = (e) => {
    const at = performance.now();
    if (typeof e.data === 'string') {
      let m = {};
      try { m = JSON.parse(e.data); } catch { return; }
      if (m.t === 'pong') meter.pong(Number(m.n), at);
      else if (m.t === 'starting') { hevc = m.codec === 'h265'; if (opts.startingText) state(opts.startingText); }
      else if (m.t === 'video') { if (hevc !== (m.codec === 'h265')) params = null; hevc = m.codec === 'h265'; } // the codec the PC chose, or a smaller picture made by the server (always H.264)
      else if (m.t === 'quality') { quality = m; }
      else if (m.t === 'connected') state('Starting…');
      else if (m.t === 'audio') { audioCfg = { channels: m.channels || 2, rate: m.rate || 48000 }; }
      else if (m.t === 'rumble') buzz.set(m.l, m.r, m.lt, m.rt, at);
      else if (m.t === 'slow') { if (opts.onSlow) opts.onSlow(); }
      else if (m.t === 'psn') state('Reaching your PlayStation through PlayStation Network…'); // (a console away from the server: up to a minute)
      else if (m.t === 'waiting') state('Waiting for the PlayStation to finish the last session…');
      else if (m.t === 'pin') end('This PS5 asks for a Remote Play PIN. Turn it off in the PS5’s Remote Play settings for now.', true);
      else if (m.t === 'quit') end(m.error ? m.text || (opts.kind === 'pc' ? pcQuit(m.reason) : opts.kind === 'xbox' || opts.kind === 'xhome' ? (m.reason || 'Xbox ended the game.') : opts.kind === 'gfn' ? (m.reason || 'GeForce NOW ended the game.') : friendlyQuit(m.reason)) : 'The game stream ended.', !!m.error);
      return;
    }
    const b = new Uint8Array(e.data);
    if (b[0] === 1) onVideo(b, at);
    else if (b[0] === 2 && !opts.silent) onAudio(b);
  };
  ws.onclose = (e) => end(e.code === 4001 ? 'The stream was opened on another screen.' : 'The game stream ended.', e.code !== 1000 && e.code !== 4001);
  ws.onerror = () => {};

  // ---- controller ----
  let lastSent = '', lastAt = 0, comboSince = 0, menuOpen = false, letGo = false;
  const pad = new DataView(new ArrayBuffer(17));
  pad.setUint8(0, 1);
  const allPads = () => navigator.getGamepads ? [...navigator.getGamepads()].filter(Boolean) : [];
  const buzz = rumbler(allPads);
  function activePad() { return pickPad(allPads()); }
  const axis = (v) => Math.max(-32767, Math.min(32767, Math.round((v || 0) * 32767)));
  // The on-screen touch controller (see setTouch), combined with a paired one.
  const touch = { buttons: 0, l2: 0, r2: 0, lx: 0, ly: 0, rx: 0, ry: 0 };
  // The menu takes the controller: what was held is let go in the game, or it would go on (walking, accelerating) behind the menu.
  function toMenu() {
    menuOpen = true;
    if (ws.readyState === 1) { const none = new Uint8Array(17); none[0] = 1; ws.send(none.buffer); }
  }
  function readPad() {
    const gp = activePad();
    const b = (i) => !!(gp && gp.buttons[i] && gp.buttons[i].pressed);
    // Hold Create + Options: TesFlix's menu (not sent to the console).
    if (b(8) && b(9)) {
      if (!comboSince) comboSince = performance.now();
      else if (!menuOpen && performance.now() - comboSince > HOLD_MENU_MS) { toMenu(); opts.onMenu && opts.onMenu(); }
      return;
    }
    comboSince = 0;
    if (menuOpen) return; // the menu has the controller
    if (letGo) { if (gp && gp.buttons.some(x => x && x.pressed)) return; letGo = false; } // (the press that closed it isn't one in the game)
    let buttons = touch.buttons;
    for (const [i, bit] of MAP) if (b(i)) buttons |= bit;
    const val = (i) => (gp && gp.buttons[i] && gp.buttons[i].value) || 0;
    const l2 = Math.max(Math.round(val(6) * 255), touch.l2);
    const r2 = Math.max(Math.round(val(7) * 255), touch.r2);
    if (l2 > 8) buttons |= 1 << 16;
    if (r2 > 8) buttons |= 1 << 17;
    // A stick on the real controller wins once it's moved; otherwise the touch one.
    const ax = (i, t) => { const v = gp ? gp.axes[i] || 0 : 0; return Math.abs(v) > 0.12 ? v : t; };
    pad.setUint32(1, buttons >>> 0, true);
    pad.setUint8(5, l2);
    pad.setUint8(6, r2);
    pad.setInt16(7, axis(ax(0, touch.lx)), true);
    pad.setInt16(9, axis(ax(1, touch.ly)), true);
    pad.setInt16(11, axis(ax(2, touch.rx)), true);
    pad.setInt16(13, axis(ax(3, touch.ry)), true);
    const sig = `${buttons},${l2},${r2},${pad.getInt16(7, true) >> 8},${pad.getInt16(9, true) >> 8},${pad.getInt16(11, true) >> 8},${pad.getInt16(13, true) >> 8}`;
    const now = performance.now();
    if (ws.readyState === 1 && (sig !== lastSent || now - lastAt > 100) && ws.bufferedAmount < 64 * 1024) {
      ws.send(pad.buffer);
      lastSent = sig;
      lastAt = now;
    }
  }
  const i16s = (...v) => { const b = new DataView(new ArrayBuffer(v.length * 2)); v.forEach((x, i) => b.setInt16(i * 2, Math.max(-32768, Math.min(32767, Math.round(x))), true)); return new Uint8Array(b.buffer); };
  function pcInput(type, bytes) {
    if ((opts.kind !== 'pc' && opts.kind !== 'gfn') || ws.readyState !== 1 || ws.bufferedAmount > 256 * 1024) return;
    const b = new Uint8Array(1 + bytes.length);
    b[0] = type;
    b.set(bytes, 1);
    ws.send(b.buffer);
  }
  // The pad is read every 8 ms; how late a tick runs shows how busy the page's main thread is.
  let lastTick = performance.now();
  const padTimer = setInterval(() => {
    const now = performance.now(), late = now - lastTick - 8;
    lastTick = now;
    if (late > tel.stallMax) tel.stallMax = late;
    readPad();
    buzz.tick(now);
  }, 8);

  return {
    stats,
    /** A stream this screen holds itself can say how its connection is doing ({rttMs, lostPct}); the others can't (null). */
    net() { return ws.net ? ws.net() : Promise.resolve(null); },
    quality: () => quality,
    setQuiet(on) { quiet = !!on; if (vol) vol.gain.setTargetAtTime(quiet ? 0 : 1, audio.currentTime, 0.015); },
    /** Xbox: the data limit chosen during the game, {kbps, auto} (lib/games/xbox.js). */
    rate(r) { if (ws.readyState === 1) ws.send(JSON.stringify({ cmd: 'rate', ...r })); },
    menuOpened() { toMenu(); },
    menuClosed() { menuOpen = false; letGo = true; comboSince = 0; lastSent = ''; },
    /** The touch controller's state: {buttons, l2, r2, lx, ly, rx, ry} (sticks -1…1). */
    setTouch(t) { Object.assign(touch, t); readPad(); },
    send(cmd) { if (ws.readyState === 1) ws.send(JSON.stringify({ cmd })); },
    stop() { if (ws.readyState === 1) ws.send(JSON.stringify({ cmd: 'stop' })); end('', false); },
    /** PC: end the stream and close the game on the PC (stop leaves it running to pick up later). */
    quit() { if (ws.readyState === 1) ws.send(JSON.stringify({ cmd: 'quit' })); end('', false); },
    unlockAudio() { try { setupAudio(); audio && audio.resume(); } catch {} },
    // PC and GeForce NOW (a PC in a data centre): keyboard, typed text and the mouse, as frames the PC helper (or gfn-stream.js) passes on.
    /** A key by its Windows virtual-key code, pressed or released, with Limelight's modifier bits. */
    key(vk, down, mods = 0) { pcInput(3, [vk & 255, (vk >> 8) & 255, down ? 1 : 0, mods & 255]); },
    /** Text to type, as is (the phone's keyboard). */
    text(s) { for (const part of String(s).match(/[\s\S]{1,100}/gu) || []) pcInput(4, new TextEncoder().encode(part)); },
    /** Put the pointer at x, y of a w × h picture (the stream's own size). */
    mouseAt(x, y, w, h) { pcInput(5, i16s(x, y, w, h)); },
    mouseMove(dx, dy) { pcInput(6, i16s(dx, dy)); },
    /** button: 1 left, 2 middle, 3 right. */
    mouseButton(button, down) { pcInput(7, [down ? 1 : 0, button]); },
    /** 120 = one wheel notch; up and right are positive. */
    scroll(v, h = 0) { pcInput(8, i16s(v, h)); },
  };
}

function pcQuit(reason) {
  const r = String(reason || '');
  if (/UDP|no video/i.test(r)) return 'No picture arrived from the PC. Check its firewall lets Sunshine through (TesFlix for PC sets this up), then try again.';
  if (/RTSP|handshake|connect/i.test(r)) return 'Couldn’t connect to the stream on your PC. Check it’s awake and Sunshine is running.';
  if (/no picture/i.test(r)) return 'The PC sent no picture. It needs a display connected (or a virtual display) to stream.';
  if (r) console.warn('Game ended:', r);
  return 'The game stopped.';
}

function friendlyQuit(reason) {
  const r = String(reason || '');
  if (/in use/i.test(r)) return 'Remote Play is already in use on this PS5. Close it on the other screen.';
  if (/refused|connection/i.test(r)) return 'The PS5 refused the connection. Check it’s on and Remote Play is enabled.';
  if (/version/i.test(r)) return 'The PS5 needs a system update for Remote Play.';
  if (r) console.warn('Game ended:', r);
  return 'The game stopped.';
}
