// GeForce NOW's stream, held by THIS screen: the car connects to NVIDIA's rig itself (WebRTC)
// and plays the compressed frames the browser hands over with the game player TesFlix already
// has (game.js: WebCodecs to the canvas, Opus through Web Audio), so nothing of the picture
// passes through the TesFlix server and no <video> is needed while driving. The server only
// passes the handshake on (/api/gfn/signal: the rig's own socket wants NVIDIA's Origin, which
// a page can't send).
// gfnSocket() looks like the WebSocket game.js plays from: it gives [1][access unit] for a
// picture and [2][Opus packet] for sound, text JSON for events, and takes the 17-byte
// controller state and the text commands ({"cmd":"idr"|"stop"|…}).

// The car's controller state (PlayStation-layout bits, as game.js sends it) as one of the
// rig's gamepad packets (XInput style, little-endian; 38 bytes, with a 16-byte wrapper from
// version 3 of the input protocol on).
const PS = { cross: 1 << 0, circle: 1 << 1, square: 1 << 2, triangle: 1 << 3, left: 1 << 4, right: 1 << 5, up: 1 << 6, down: 1 << 7, l1: 1 << 8, r1: 1 << 9, l3: 1 << 10, r3: 1 << 11, options: 1 << 12, create: 1 << 13, touchpad: 1 << 14, ps: 1 << 15 };
const XI = { up: 0x0001, down: 0x0002, left: 0x0004, right: 0x0008, start: 0x0010, back: 0x0020, ls: 0x0040, rs: 0x0080, lb: 0x0100, rb: 0x0200, guide: 0x0400, a: 0x1000, b: 0x2000, x: 0x4000, y: 0x8000 };
const MAP = [[PS.cross, XI.a], [PS.circle, XI.b], [PS.square, XI.x], [PS.triangle, XI.y], [PS.up, XI.up], [PS.down, XI.down], [PS.left, XI.left], [PS.right, XI.right],
  [PS.l1, XI.lb], [PS.r1, XI.rb], [PS.l3, XI.ls], [PS.r3, XI.rs], [PS.options, XI.start], [PS.create, XI.back], [PS.touchpad, XI.back], [PS.ps, XI.guide]];
const flip = (v) => Math.max(-32767, Math.min(32767, -v)); // (up is positive for the rig, down for us)
export function gamepadPacket(pad, version, seq, extra = 0, micros = Date.now() * 1000) {
  const v = new DataView(pad.buffer, pad.byteOffset, pad.byteLength);
  const bits = v.getUint32(0, true);
  let buttons = extra; for (const [from, to] of MAP) if (bits & from) buttons |= to;
  const off = version >= 3 ? 16 : 0, out = new DataView(new ArrayBuffer(off + 38));
  const ts = BigInt(Math.round(micros));
  if (off) { out.setUint8(0, 0x23); out.setBigUint64(1, ts, false); out.setUint8(9, 0x26); out.setUint8(10, 0); out.setUint16(11, seq & 0xffff, false); out.setUint8(13, 0x21); out.setUint16(14, 38, false); }
  out.setUint32(off, 12, true); out.setUint16(off + 4, 26, true); out.setUint16(off + 6, 0, true); out.setUint16(off + 8, 0x0101, true); // (controller 0 is there, and is an XInput one)
  out.setUint16(off + 10, 20, true); out.setUint16(off + 12, buttons, true);
  out.setUint8(off + 14, v.getUint8(4)); out.setUint8(off + 15, v.getUint8(5));
  out.setInt16(off + 16, v.getInt16(6, true), true); out.setInt16(off + 18, flip(v.getInt16(8, true)), true);
  out.setInt16(off + 20, v.getInt16(10, true), true); out.setInt16(off + 22, flip(v.getInt16(12, true)), true);
  out.setUint8(off + 26, 0x55); out.setBigUint64(off + 30, ts, true);
  return out.buffer;
}

// The mouse and the keyboard, as the rig's input channel takes them (the layouts are those of NVIDIA's
// web client, read from the open-source OpenNOW client's encoder, MIT: github.com/OpenCloudGaming/OpenNOW).
// Each is a little-endian type, its fields big-endian, then the time in microseconds.
//   key 3 down / 4 up (18 bytes): virtual key, modifiers (Shift 1, Ctrl 2, Alt 4, Win 8)
//   mouse to a place 5 (26): x, y, 0, the picture's width and height     mouse moved 7 (22): dx, dy
//   button 8 down / 9 up (18): 1 left, 2 middle, 3 right                wheel 10 (22): across, up (120 a notch)
export function hidPacket(type, f, micros) {
  const size = type === 5 ? 26 : type === 7 || type === 10 ? 22 : 18, v = new DataView(new ArrayBuffer(size));
  v.setUint32(0, type, true);
  if (type === 3 || type === 4) { v.setUint16(4, f.vk & 0xffff, false); v.setUint16(6, f.mods & 0xffff, false); }
  else if (type === 5) { v.setUint16(4, f.x, false); v.setUint16(6, f.y, false); v.setUint16(10, f.w, false); v.setUint16(12, f.h, false); }
  else if (type === 7) { v.setInt16(4, f.dx, false); v.setInt16(6, f.dy, false); }
  else if (type === 8 || type === 9) v.setUint8(4, f.button);
  else if (type === 10) { v.setInt16(4, f.h || 0, false); v.setInt16(6, f.v || 0, false); }
  v.setBigUint64(size - 8, BigInt(Math.max(0, Math.round(micros))), false);
  return v.buffer;
}
/** From version 3 of the channel each event travels in a wrapper: 0x23, the time, then 0x21 and its length (the mouse's moves) or 0x22 (the rest). */
export function hidWrap(packet, version, micros) {
  if (version <= 2) return packet;
  const type = new DataView(packet).getUint32(0, true), sized = type === 5 || type === 7;
  const out = new Uint8Array(10 + (sized ? 2 : 0) + packet.byteLength), v = new DataView(out.buffer);
  out[0] = 0x23; v.setBigUint64(1, BigInt(Math.max(0, Math.round(micros))), false);
  if (sized) { out[9] = 0x21; v.setUint16(10, packet.byteLength, false); } else out[9] = 0x22;
  out.set(new Uint8Array(packet), sized ? 12 : 10);
  return out.buffer;
}
// Vibration. The rig sends it once asked: type 13 with 1 (on), sent when it has said its version and again when a
// controller that can vibrate connects. It comes back on the same channel: an optional 0x23 and the time, then 0x22 and
// the u32 267 (or a bare u16 267), then a kind, a length, and records of controller, left (the strong motor) and right
// motor, 0-65535, held until the next; kind 2 adds how long in ms. Zeros stop it.
export function hapticsPacket(version, micros) {
  const v = new DataView(new ArrayBuffer(6));
  v.setUint32(0, 13, true); v.setUint16(4, 1, true);
  return hidWrap(v.buffer, version, micros);
}
/** One input-channel message as vibration for the first controller: {l, r, ms} (0-255; ms: how long it holds unless a
 *  newer one comes), false for vibration that isn't for it, null for anything not understood. */
export function hapticsReport(data) {
  let b = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (b.length >= 9 && b[0] === 0x23) b = b.subarray(9);
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let o = 0;
  if (b.length >= 5 && b[0] === 0x22 && v.getUint32(1, true) === 267) o = 5;
  else if (b.length >= 2 && v.getUint16(0, true) === 267) o = 2;
  else return null;
  if (b.length < o + 4) return null;
  const kind = v.getUint16(o, true), len = v.getUint16(o + 2, true), size = kind === 1 ? 6 : kind === 2 ? 8 : 0;
  if (!size || len < size || b.length < o + 4 + size) return null;
  let out = false;
  for (let i = o + 4, end = Math.min(b.length, o + 4 + len); i + size <= end; i += size) {
    if (v.getUint16(i, true) !== 0) continue;
    const ms = kind === 2 ? v.getUint16(i + 6, true) : 0;
    out = { l: Math.round(v.getUint16(i + 2, true) / 257), r: Math.round(v.getUint16(i + 4, true) / 257), ms: ms || 1000 };
  }
  return out;
}
/** How the rig sends vibration, for the session's log: add(h, at) for each message hapticsReport read as the first
 *  controller's (at: ms); take() answers the period's {n: how many, gapMaxMs: the longest wait from one that was vibrating
 *  to the next one} and starts the next period (a wait that spans two periods counts in the second). */
export function rumbleMeter() {
  let n = 0, gapMax = 0, lastAt = null, on = false;
  return {
    add(h, at) { n++; if (on && lastAt !== null) gapMax = Math.max(gapMax, at - lastAt); lastAt = at; on = !!(h.l || h.r); },
    take() { const o = { n, gapMaxMs: Math.round(gapMax) }; n = 0; gapMax = 0; return o; },
  };
}
const hexOf = (b) => Array.from(b, x => x.toString(16).padStart(2, '0')).join('');

// Typed text (the phone's keyboard) goes as key presses on a US layout: [virtual key, with Shift].
const SHIFTED = { '!': 0x31, '@': 0x32, '#': 0x33, '$': 0x34, '%': 0x35, '^': 0x36, '&': 0x37, '*': 0x38, '(': 0x39, ')': 0x30, '_': 0xbd, '+': 0xbb, '{': 0xdb, '}': 0xdd, '|': 0xdc, ':': 0xba, '"': 0xde, '<': 0xbc, '>': 0xbe, '?': 0xbf, '~': 0xc0 };
const PLAIN = { ' ': 0x20, '\t': 0x09, '\n': 0x0d, '\r': 0x0d, '-': 0xbd, '=': 0xbb, '[': 0xdb, ']': 0xdd, '\\': 0xdc, ';': 0xba, "'": 0xde, ',': 0xbc, '.': 0xbe, '/': 0xbf, '`': 0xc0 };
export function keyOf(ch) {
  if (/^[A-Z]$/.test(ch)) return [ch.charCodeAt(0), true];
  if (/^[a-z]$/.test(ch)) return [ch.toUpperCase().charCodeAt(0), false];
  if (/^[0-9]$/.test(ch)) return [ch.charCodeAt(0), false];
  if (PLAIN[ch]) return [PLAIN[ch], false];
  if (SHIFTED[ch]) return [SHIFTED[ch], true];
  return null;
}

/**
 * The connection's figures from a getStats() report (anything with forEach over RTCStats): the round trip to the rig on the
 * chosen pair (Chrome's own STUN checks), the picture's loss, jitter, resends asked for and whole pictures asked for, and
 * Chrome's own picture counts. `prev`: the jitter buffer's totals at the last report ({delay, emitted}; null: since the start),
 * for `jitterBufferMs`, its average wait over the period. That and fps / framesDropped are of Chrome's own decoding: this page
 * takes the frames before Chrome's jitter buffer (createEncodedStreams, and nothing written back), so they are expected to stay
 * empty or 0 here, and the page's own figures (the `delay` object) are the ones to compare. `jb` is the totals to pass next time.
 */
export function netFigures(report, prev = null) {
  let rttMs = null, lost = 0, got = 0, jitterMs = null, fps = null, framesDropped = null, nacks = null, plis = null, jb = null, anyRtt = null;
  report.forEach((r) => {
    if (r.type === 'candidate-pair' && r.currentRoundTripTime != null) { if (r.nominated) rttMs = Math.round(r.currentRoundTripTime * 1000); else if (r.state === 'succeeded') anyRtt = Math.round(r.currentRoundTripTime * 1000); }
    if (r.type === 'inbound-rtp' && r.kind === 'video') {
      lost = r.packetsLost || 0; got = r.packetsReceived || 0;
      if (r.jitter != null) jitterMs = Math.round(r.jitter * 1000);
      if (r.framesPerSecond != null) fps = r.framesPerSecond;
      if (r.framesDropped != null) framesDropped = r.framesDropped;
      if (r.nackCount != null) nacks = r.nackCount;
      if (r.pliCount != null) plis = r.pliCount;
      if (r.jitterBufferDelay != null && r.jitterBufferEmittedCount != null) jb = { delay: r.jitterBufferDelay, emitted: r.jitterBufferEmittedCount };
    }
  });
  const p = prev || { delay: 0, emitted: 0 }, emitted = jb ? jb.emitted - p.emitted : 0;
  return {
    rttMs: rttMs ?? anyRtt, lostPct: got + lost > 0 ? (Math.max(0, lost) / (got + lost)) * 100 : null, jitterMs, fps, framesDropped, nacks, plis, packets: got,
    jitterBufferMs: jb && emitted > 0 ? Math.round(((jb.delay - p.delay) / emitted) * 1000 * 10) / 10 : null, jb,
  };
}

// (The picture's size isn't chosen here: it was fixed when the rig was asked for, and the server says what it is.)
export function gfnSocket({ kbps = 12000, car = '', name = '' } = {}) {
  let width = 1280, height = 720, fps = 60;
  const t = { readyState: 0, bufferedAmount: 0, binaryType: 'arraybuffer', onopen: null, onmessage: null, onclose: null, onerror: null };
  const emit = (data) => { try { t.onmessage && t.onmessage({ data }); } catch {} };
  const ev = (o) => emit(JSON.stringify(o));
  const frame = (type, data) => { const b = new Uint8Array(1 + data.byteLength); b[0] = type; b.set(new Uint8Array(data), 1); emit(b.buffer); };
  let pc = null, input = null, closed = false, version = 2, since = performance.now(), seq = 0, toldVideo = false, toldAudio = false, beat = null, guideUntil = 0, lastPad = null;
  const sig = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/gfn/signal?${new URLSearchParams({ kbps: String(kbps), screen: car || '' })}`);
  const tell = (o) => { if (sig.readyState === 1) sig.send(JSON.stringify(o)); };
  // Vibration (see hapticsPacket): asked for once the rig has said its version. Messages on the input channel that are
  // neither that nor vibration go to the session's log, the first 20 (their first 64 bytes), so a session shows what came.
  // (Each kind-1 message is held 1 s unless a newer one comes: `rumbles` measures how often the rig renews one, for its log.)
  let versionSeen = false, rumbleOff = null, odd = 0;
  const rumbles = rumbleMeter();
  const hapticsOn = () => { if (versionSeen && input && input.readyState === 'open') { try { input.send(hapticsPacket(version, (performance.now() - since) * 1000)); } catch {} } };
  const padCame = (e) => { if (e.gamepad && e.gamepad.vibrationActuator) hapticsOn(); };
  if (typeof addEventListener === 'function') addEventListener('gamepadconnected', padCame);
  const fromInput = (b) => {
    if (b.length >= 4 && (b[0] | (b[1] << 8)) === 526) { version = b[2] | (b[3] << 8); since = performance.now(); versionSeen = true; hapticsOn(); return; }
    const h = hapticsReport(b);
    if (h) { rumbles.add(h, performance.now()); clearTimeout(rumbleOff); ev({ t: 'rumble', l: h.l, r: h.r }); if (h.l || h.r) rumbleOff = setTimeout(() => ev({ t: 'rumble', l: 0, r: 0 }), h.ms); }
    else if (h === null && odd < 20) { odd++; tell({ t: 'input', n: b.length, hex: hexOf(b.subarray(0, 64)) }); }
  };
  const close = (code = 1000) => {
    if (closed) return; closed = true; t.readyState = 3;
    clearInterval(beat); clearTimeout(rumbleOff);
    if (typeof removeEventListener === 'function') removeEventListener('gamepadconnected', padCame);
    try { sig.close(); } catch {} try { pc && pc.close(); } catch {}
    t.onclose && t.onclose({ code });
  };
  const lost = (reason) => { ev({ t: 'quit', error: true, reason }); close(1000); };
  sig.onopen = () => { t.readyState = 1; if (name) tell({ t: 'game', name }); /* (for the session's log) */ t.onopen && t.onopen(); };
  sig.onclose = () => { if (!closed) lost('The connection to GeForce NOW was lost'); };
  sig.onmessage = (e) => {
    let m; try { m = JSON.parse(e.data); } catch { return; }
    if (m.t === 'size') { width = Number(m.width) || width; height = Number(m.height) || height; fps = Number(m.fps) || fps; }
    else if (m.t === 'offer') offered(m.sdp).catch((err) => lost(`GeForce NOW’s stream couldn’t be set up (${err.message})`));
    else if (m.t === 'candidate' && pc) pc.addIceCandidate({ candidate: m.candidate, sdpMid: m.sdpMid ?? '0', sdpMLineIndex: m.sdpMLineIndex ?? 0 }).catch(() => {});
    else if (m.t === 'quit') { ev(m); close(1000); }
  };

  async function pump(kind, receiver) {
    const reader = receiver.createEncodedStreams().readable.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done || closed) return;
      if (kind === 'video') { if (!toldVideo) { toldVideo = true; ev({ t: 'video', codec: 'h264', width, height, fps }); } frame(1, value.data); }
      else { if (!toldAudio) { toldAudio = true; ev({ t: 'audio', channels: 2, rate: 48000 }); } if (value.data.byteLength) frame(2, value.data); }
    }
  }
  async function offered(sdp) {
    if (pc) return;
    if (!('createEncodedStreams' in RTCRtpReceiver.prototype)) throw new Error('this browser doesn’t hand over a stream’s frames');
    pc = new RTCPeerConnection({ encodedInsertableStreams: true, bundlePolicy: 'max-bundle' });
    input = pc.createDataChannel('input_channel_v1', { ordered: true });
    input.binaryType = 'arraybuffer';
    // The rig says which version of the input protocol it speaks (0x020e, then the version); it isn't answered. Then
    // vibration comes this way (fromInput).
    input.onmessage = (e) => { if (e.data instanceof ArrayBuffer) fromInput(new Uint8Array(e.data)); };
    input.onopen = () => { clearInterval(beat); beat = setInterval(() => { if (input.readyState === 'open') { try { input.send(new Uint8Array([2, 0, 0, 0]).buffer); } catch {} } }, 1000); };
    pc.createDataChannel('input_channel_partially_reliable', { ordered: false, maxPacketLifeTime: 300 });
    pc.createDataChannel('stats_channel', { ordered: false, maxRetransmits: 0 });
    pc.ontrack = (e) => { pump(e.track.kind, e.receiver).catch(() => {}); };
    pc.onicecandidate = (e) => { if (e.candidate && e.candidate.candidate && !/ tcp /i.test(e.candidate.candidate)) tell({ t: 'candidate', candidate: e.candidate.candidate, sdpMid: e.candidate.sdpMid, sdpMLineIndex: e.candidate.sdpMLineIndex }); };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') ev({ t: 'connected' });
      else if (pc.connectionState === 'failed' || pc.connectionState === 'closed') lost('The connection to GeForce NOW was lost');
    };
    await pc.setRemoteDescription({ type: 'offer', sdp });
    // H.264 for the picture (what the game player decodes) and plain Opus for the sound.
    for (const tr of pc.getTransceivers()) {
      if (!tr.setCodecPreferences || !tr.receiver || !tr.receiver.track) continue;
      const kind = tr.receiver.track.kind, caps = RTCRtpReceiver.getCapabilities(kind).codecs;
      const want = kind === 'video'
        ? caps.filter(c => /h264/i.test(c.mimeType) && /packetization-mode=1/.test(c.sdpFmtpLine || '') && /profile-level-id=42e0/i.test(c.sdpFmtpLine || ''))
        : caps.filter(c => /opus/i.test(c.mimeType));
      try { if (want.length) tr.setCodecPreferences(kind === 'video' ? [...want, ...caps.filter(c => /rtx/i.test(c.mimeType))] : want); } catch {}
    }
    await pc.setLocalDescription(await pc.createAnswer());
    tell({ t: 'answer', sdp: pc.localDescription.sdp });
  }

  t.send = (data) => {
    if (closed) return;
    if (typeof data === 'string') {
      let m = {}; try { m = JSON.parse(data); } catch {}
      if (m.cmd === 'idr') tell({ t: 'keyframe' });
      else if (m.cmd === 'home') { guideUntil = Date.now() + 250; if (lastPad) t.send(lastPad); setTimeout(() => { if (lastPad) t.send(lastPad); }, 300); }
      // The player's two-second report (game.js). The picture never passes through the server, so nothing there could count
      // it: the report goes over the signalling socket, with the connection's own figures added, into the session's log,
      // as every other game's does (so a game played this way can be compared with one played through the server).
      // The round trip to the rig is this route's one leg: it goes in the delay figures as `directRttMs` (the server works
      // the route delay out of it as it does every other service's). The period's vibration figures go with it (`rumble`).
      else if (m.cmd === 'stats' && m.s) { const s = { ...m.s, rumble: rumbles.take() }; t.net(true).then((net) => tell({ t: 'stats', s: { ...s, direct: net || {}, ...(s.delay ? { delay: { ...s.delay, directRttMs: net ? net.rttMs : null } } : {}) } })).catch(() => tell({ t: 'stats', s })); }
      else if (m.cmd === 'stop' || m.cmd === 'quit') { fetch('/api/gfn/session', { method: 'DELETE', credentials: 'same-origin' }).catch(() => {}); close(1000); }
      return;
    }
    const b = new Uint8Array(data);
    if (b[0] >= 3 && b[0] <= 8) return hid(b);
    if (b[0] !== 1 || b.length < 17 || !input || input.readyState !== 'open') return;
    lastPad = b.slice().buffer;
    try { input.send(gamepadPacket(b.subarray(1, 17), version, seq++, Date.now() < guideUntil ? XI.guide : 0)); } catch {}
  };
  // The touch mouse's and the keyboard's frames (game.js: key 3, text 4, mouse to 5, moved 6, button 7, wheel 8).
  function hid(b) {
    if (!input || input.readyState !== 'open') return;
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength), now = () => (performance.now() - since) * 1000;
    const put = (type, f) => { const at = now(); try { input.send(hidWrap(hidPacket(type, f, at), version, at)); } catch {} };
    const i = (n) => v.getInt16(1 + n * 2, true);
    if (b[0] === 3 && b.length >= 5) put(b[3] ? 3 : 4, { vk: b[1] | (b[2] << 8), mods: b[4] });
    else if (b[0] === 4) { for (const ch of new TextDecoder().decode(b.subarray(1))) { const k = keyOf(ch); if (!k) continue; put(3, { vk: k[0], mods: k[1] ? 1 : 0 }); put(4, { vk: k[0], mods: k[1] ? 1 : 0 }); } }
    else if (b[0] === 5 && b.length >= 9) put(5, { x: Math.max(0, i(0)), y: Math.max(0, i(1)), w: Math.max(1, i(2)), h: Math.max(1, i(3)) });
    else if (b[0] === 6 && b.length >= 5) put(7, { dx: i(0), dy: i(1) });
    else if (b[0] === 7 && b.length >= 3) put(b[1] ? 8 : 9, { button: b[2] });
    else if (b[0] === 8 && b.length >= 5) put(10, { v: i(0), h: i(1) });
  }
  /** How the connection is doing, from the browser's own count: {rttMs, lostPct, …} (null where it doesn't say).
   *  `period`: for the two-second report, which also gets the jitter buffer's average wait since the last one. */
  t.net = async (period = false) => {
    if (!pc) return null;
    let report;
    try { report = await pc.getStats(); } catch { return null; }
    const f = netFigures(report, period ? jbPrev : null);
    if (period && f.jb) jbPrev = f.jb;
    delete f.jb;
    return f;
  };
  let jbPrev = null; // (the jitter buffer's totals at the last report)
  t.close = () => close(1000);
  return t;
}
