// Browser's picture and sound (lib/devbrowse.js), in a process of its own: its screen (x11grab) and its sound
// card (PulseAudio) are encoded by ffmpeg for low delay (x264 zerolatency, Opus), and sent to the vehicle one of two ways:
//
//   webrtc  RTP through werift, sending: H.264 and Opus, with NACK for lost packets (resent as they were), transport-wide feedback
//           and Google's congestion control (werift's port of it) estimating what the link carries, and a pacer that
//           sends no faster than that. ffmpeg's command line can't change x264's bitrate as it runs, so the encoder
//           follows the estimate by rungs (RUNGS): a new ffmpeg is started at the new rung and takes over at its first
//           frame, the old one running until then (no gap). A new ffmpeg is also how a fresh whole picture is made when
//           the vehicle asks for one (a picture it couldn't repair). What the link can't take now is dropped here,
//           before it is queued, so no backlog grows; intra refresh repairs the picture after a drop.
//   ws      the same frames over the page's WebSocket, as the measured spike sent them: one fixed rate, nothing dropped
//           (TCP resends what is lost, and a backlog grows behind it). Kept to compare the two on the same road.
//
// Spoken to by its parent over the IPC channel (advanced serialization: Buffers pass as they are). Run in its own process
// so the pacer's timers aren't held up by whatever else the server is doing, and so everything stops with it.
import { spawn } from 'node:child_process';
import dns from 'node:dns/promises';
import net from 'node:net';

const send = (m) => { try { if (process.connected) process.send(m); } catch {} };
const log = (...a) => send({ t: 'log', s: a.join(' ').slice(0, 400) });

// What the encoder runs at, by what the link carries. The lowest rungs give up size before frames: text read at
// 0.75 of its size beats a picture that comes four times a second.
export const RUNGS = [
  { kbps: 600, fps: 30, scale: 0.5 },
  { kbps: 1200, fps: 30, scale: 0.75 },
  { kbps: 2000, fps: 60, scale: 1 },
  { kbps: 3500, fps: 60, scale: 1 },
  { kbps: 6000, fps: 60, scale: 1 },
];
const START_RUNG = 2, AUDIO_BPS = 64e3, MTU = 1180;
const PLAYOUT_DELAY = 'http://www.webrtc.org/experiments/rtp-hdrext/playout-delay';
const even = (n) => Math.max(2, Math.round(n / 2) * 2);

// ---- ffmpeg's output, read as it comes ----------------------------------------------------------------------------------
const START = Buffer.from([0, 0, 0, 1]);
/** FLV in, Annex B access units out (the parameter sets put before each keyframe). */
export function flvReader(onFrame) {
  let buf = Buffer.alloc(0), head = false, params = Buffer.alloc(0);
  return (chunk) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    if (!head) { if (buf.length < 13) return; buf = buf.subarray(buf.readUInt32BE(5) + 4); head = true; }
    while (buf.length >= 11) {
      const size = buf.readUIntBE(1, 3);
      if (buf.length < 11 + size + 4) break;
      const type = buf[0] & 0x1f, d = buf.subarray(11, 11 + size);
      buf = buf.subarray(11 + size + 4);
      if (type !== 9 || d.length < 5 || (d[0] & 0x0f) !== 7) continue;
      if (d[1] === 0) { params = avccParams(d.subarray(5)); continue; }
      if (d[1] !== 1) continue;
      const parts = [];
      for (let i = 5; i + 4 <= d.length;) { const n = d.readUInt32BE(i); if (n <= 0 || i + 4 + n > d.length) break; parts.push(START, d.subarray(i + 4, i + 4 + n)); i += 4 + n; }
      if (!parts.length) continue;
      const key = d[0] >> 4 === 1;
      onFrame(Buffer.concat(key ? [params, ...parts] : parts), key);
    }
  };
}
function avccParams(r) {
  const out = [];
  try { let i = 5, n = r[i++] & 0x1f; for (let pass = 0; pass < 2; pass++) { for (; n > 0; n--) { const len = r.readUInt16BE(i); out.push(START, r.subarray(i + 2, i + 2 + len)); i += 2 + len; } n = r[i++]; } } catch {}
  return Buffer.concat(out);
}
/** Ogg in, Opus packets out (its two header packets left out). */
export function oggReader(onPacket) {
  let buf = Buffer.alloc(0), partial = [], count = 0;
  return (chunk) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    for (;;) {
      if (buf.length < 27) return;
      if (buf.toString('latin1', 0, 4) !== 'OggS') { const i = buf.indexOf('OggS', 1, 'latin1'); if (i < 0) { buf = Buffer.alloc(0); return; } buf = buf.subarray(i); continue; }
      const nseg = buf[26]; if (buf.length < 27 + nseg) return;
      let body = 0; for (let i = 0; i < nseg; i++) body += buf[27 + i];
      if (buf.length < 27 + nseg + body) return;
      let off = 27 + nseg;
      for (let i = 0; i < nseg; i++) {
        const l = buf[27 + i]; partial.push(buf.subarray(off, off + l)); off += l;
        if (l < 255) { const p = Buffer.concat(partial); partial = []; if (count++ >= 2) onPacket(p); }
      }
      buf = buf.subarray(off);
    }
  };
}

// ---- H.264 into RTP (RFC 6184, packetization mode 1) -------------------------------------------------------------------
/** The NAL units of an Annex B access unit, without their start codes. */
export function nalsOf(au) {
  const out = [];
  let i = 0, start = -1;
  while (i + 2 < au.length) {
    if (au[i] === 0 && au[i + 1] === 0 && (au[i + 2] === 1 || (au[i + 2] === 0 && i + 3 < au.length && au[i + 3] === 1))) {
      const sc = au[i + 2] === 1 ? 3 : 4;
      if (start >= 0) out.push(au.subarray(start, i));
      i += sc; start = i;
    } else i++;
  }
  if (start >= 0 && start < au.length) out.push(au.subarray(start));
  return out.map(n => { let e = n.length; while (e > 1 && n[e - 1] === 0) e--; return n.subarray(0, e); }).filter(n => n.length);
}
/** RTP payloads for one access unit: each NAL whole when it fits, else in FU-A pieces. [{payload, last}] */
export function payloadsOf(au, mtu = MTU) {
  const nals = nalsOf(au).filter(n => { const t = n[0] & 0x1f; return t !== 9 && t !== 12; }); // (no delimiters or filler)
  const out = [];
  nals.forEach((n, k) => {
    const lastNal = k === nals.length - 1;
    if (n.length <= mtu) { out.push({ payload: n, last: lastNal }); return; }
    const ind = (n[0] & 0xe0) | 28, type = n[0] & 0x1f;
    for (let off = 1; off < n.length; off += mtu - 2) {
      const end = Math.min(n.length, off + mtu - 2);
      const head = Buffer.from([ind, (off === 1 ? 0x80 : 0) | (end === n.length ? 0x40 : 0) | type]);
      out.push({ payload: Buffer.concat([head, n.subarray(off, end)]), last: lastNal && end === n.length });
    }
  });
  return out;
}

// ---- The encoders -----------------------------------------------------------------------------------------------------
let cfg = null;
const procs = new Set();
function ff(args, onData, name) {
  const p = spawn(cfg.ffmpeg || 'ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'], env: process.env });
  procs.add(p);
  let err = '';
  p.stderr.on('data', d => { err = (err + d).slice(-500); });
  p.stdout.on('data', onData);
  p.on('error', e => log(`${name} didn’t start: ${e.message}`));
  p.on('exit', (code) => { procs.delete(p); if (code && !p.stopping) log(`${name} stopped (${code}): ${err.trim().split('\n').pop()}`); });
  p.stop = () => { p.stopping = true; try { p.kill('SIGKILL'); } catch {} };
  return p;
}
function videoArgs(r) {
  const w = even(cfg.w * r.scale), h = even(cfg.h * r.scale);
  const vf = [...(r.scale < 1 ? [`scale=${w}:${h}`] : []), 'format=yuv420p'].join(',');
  const src = cfg.source === 'test'
    ? ['-re', '-f', 'lavfi', '-i', `testsrc2=size=${cfg.w}x${cfg.h}:rate=${r.fps}`]
    : ['-f', 'x11grab', '-framerate', String(r.fps), '-video_size', `${cfg.w}x${cfg.h}`, '-draw_mouse', '0', '-i', `${cfg.display}+0,0`];
  // Constrained baseline (what every WebRTC H.264 decoder takes), no B-frames, a rate cap with a quarter second of
  // buffer, and intra refresh in place of keyframes after the first (a whole picture's worth sent at once is a bump).
  return ['-hide_banner', '-loglevel', 'error', '-nostdin', '-fflags', 'nobuffer', '-probesize', '32', '-analyzeduration', '0', ...src, '-an', '-vf', vf,
    '-c:v', 'libx264', '-preset', 'superfast', '-tune', 'zerolatency', '-profile:v', 'baseline', '-crf', '23', '-maxrate', `${r.kbps}k`, '-bufsize', `${Math.round(r.kbps / 4)}k`,
    '-g', String(r.fps), '-bf', '0', '-x264-params', 'intra-refresh=1', '-flush_packets', '1', '-flvflags', 'no_duration_filesize', '-f', 'flv', 'pipe:1'];
}
function audioArgs() {
  const src = cfg.source === 'test' ? ['-re', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000'] : ['-f', 'pulse', '-fragment_size', '1920', '-i', `${cfg.sink}.monitor`];
  return ['-hide_banner', '-loglevel', 'error', '-nostdin', '-fflags', 'nobuffer', ...src, '-c:a', 'libopus', '-b:a', `${AUDIO_BPS / 1000}k`, '-application', 'lowdelay',
    '-frame_duration', '20', '-ac', '2', '-ar', '48000', '-flush_packets', '1', '-page_duration', '20000', '-f', 'ogg', 'pipe:1'];
}

let mode = 'webrtc', rung = START_RUNG, cur = null, next = null, lastAu = 0, audio = null;
const st = { aus: 0, drops: 0, restarts: 0, nacks: 0, switches: 0, oldResent: 0 };
/** A video encoder at rung `r`; it takes over from the one running at its first frame. */
function startVideo(r, why) {
  if (next) next.proc.stop();
  const enc = { r, started: Date.now(), first: false };
  enc.proc = ff(videoArgs(RUNGS[r]), flvReader((au, key) => {
    if (enc === next) {
      if (!key) return;
      if (cur) cur.proc.stop();
      cur = enc; next = null; rung = r;
    }
    if (enc !== cur) return;
    lastAu = Date.now();
    video(au, key);
  }), 'The video encoder');
  if (!cur) { cur = enc; rung = r; } else next = enc;
  st.restarts++;
  if (why) log(`video ${why}: ${RUNGS[r].kbps} kb/s, ${RUNGS[r].fps} fps, ${RUNGS[r].scale}×`);
}
function startAudio() {
  audio = ff(audioArgs(), oggReader((p) => sound(p)), 'The sound encoder');
}

// ---- Carrying it: the WebSocket --------------------------------------------------------------------------------------
function wsFrame(type, key, body) {
  const h = Buffer.alloc(10); h[0] = type; h[1] = key ? 1 : 0; h.writeDoubleLE(Date.now(), 2);
  return Buffer.concat([h, body]);
}

// ---- Carrying it: WebRTC ---------------------------------------------------------------------------------------------
let W = null, pc = null, vSender = null, aSender = null, dc = null, connected = false;
let noDelay = [], est = 0, inflight = 0, vSeq = (Math.random() * 65535) | 0, aSeq = (Math.random() * 65535) | 0, aTs = (Math.random() * 2 ** 31) >>> 0;
const t0 = performance.now(), vBase = (Math.random() * 2 ** 31) >>> 0;
let downFor = 0, upFor = 0, lastSwitch = 0, dropsAt = [], lastKeyAsk = 0, sentAt = [];

/** The addresses the vehicle is told to send to: BROWSER_PUBLIC_IP's (numbers or names), else what STUN saw. */
async function advertised(stunSeen) {
  const out = [];
  for (const a of cfg.advertise || []) {
    if (net.isIP(a)) out.push(a);
    else { try { out.push(...(await dns.lookup(a, { all: true, family: 4 })).map(x => x.address)); } catch {} }
  }
  if (!out.length && stunSeen) out.push(stunSeen);
  return [...new Set(out)];
}
/** The offer with werift's own candidates replaced by ours: each advertised address at the one UDP port. */
export function withCandidates(sdp, addrs, port) {
  const lines = sdp.split(/\r\n/).filter(l => !/^a=(candidate:|end-of-candidates)/.test(l));
  const out = [];
  for (const l of lines) {
    out.push(l);
    if (/^a=ice-pwd:/.test(l)) {
      addrs.forEach((a, i) => out.push(`a=candidate:${i + 1} 1 udp ${2130706431 - i * 256} ${a} ${port} typ host`));
      out.push('a=end-of-candidates');
    }
  }
  return out.join('\r\n');
}

async function startRtc() {
  W = W || await import('werift');
  const h264 = new W.RTCRtpCodecParameters({ mimeType: 'video/H264', clockRate: 90000, payloadType: 96,
    rtcpFeedback: [W.useNACK(), W.usePLI(), W.useFIR(), W.useTWCC()], parameters: 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f' });
  const opus = new W.RTCRtpCodecParameters({ mimeType: 'audio/opus', clockRate: 48000, channels: 2, payloadType: 111, parameters: 'minptime=10;useinbandfec=1;stereo=1;sprop-stereo=1' });
  let tries = 0;
  for (;;) {
    try {
      pc = new W.RTCPeerConnection({
        // No RTX: werift's resends wrapped as RTX were sent but never repaired a picture in Chrome (its lost count stayed
        // with the NACKs, and the picture stalled under 1% loss); sent again as they were, on the picture's own stream,
        // they are (2026-12-12). Without RTX werift sends no probe padding: its estimate probes with the picture alone.
        codecs: { video: [h264], audio: [opus] },
        // Transport-wide feedback on the picture only: its estimator is the one that steers the encoder.
        // and playout delay, sent as none at all (min 0, max 0): Chrome then decodes and shows each frame as it is complete,
        // where it otherwise holds frames a little in its jitter buffer (16 to 18 ms seen on this machine, 2026-12-12).
        headerExtensions: { video: [W.useSdesMid(), W.useAbsSendTime(), W.useTransportWideCC(), new W.RTCRtpHeaderExtensionParameters({ uri: PLAYOUT_DELAY })], audio: [W.useSdesMid()] },
        iceServers: cfg.stun && !(cfg.advertise || []).length ? [{ urls: 'stun:stun.l.google.com:19302' }] : [],
        // (werift takes a range of two at least, and binds the first port of it that is free: checked below that it was this one)
        icePortRange: [cfg.udpPort, cfg.udpPort + 1], iceUseIpv6: false,
      });
      const vt = pc.addTransceiver('video', { direction: 'sendonly' });
      const at = pc.addTransceiver('audio', { direction: 'sendonly' });
      vSender = vt.sender; aSender = at.sender;
      // Probing while the picture uses less than the link carries (a still page sends little): without it the estimate
      // stays near what is sent, and the picture never climbs a rung (seen on this machine, 2026-12-12).
      const gcc = new W.GccBandwidthEstimator(RUNGS[START_RUNG].kbps * 1000, { periodicAlrProbing: true });
      gcc.setBitrates(300e3, RUNGS[START_RUNG].kbps * 1000, RUNGS[RUNGS.length - 1].kbps * 1000 * 1.5);
      vSender.setBandwidthEstimator(gcc);
      dc = pc.createDataChannel('input', { ordered: true });
      dc.onMessage.subscribe((m) => send({ t: 'input', m: String(m) }));
      await pc.setLocalDescription(await pc.createOffer());
      break;
    } catch (err) {
      try { pc && pc.close(); } catch {}
      // (the port may still be held a moment by this person's last connection, which is closing)
      if (++tries > 15) { send({ t: 'rtc-failed', reason: `The UDP port ${cfg.udpPort} couldn’t be used (${err.message}).` }); return; }
      await new Promise(r => setTimeout(r, 200));
    }
  }
  for (let i = 0; i < 40 && pc.iceGatheringState !== 'complete'; i++) await new Promise(r => setTimeout(r, 100));
  const bound = [...pc.localDescription.sdp.matchAll(/a=candidate:\S+ 1 udp \d+ \S+ (\d+) typ host/g)].map(m => Number(m[1]));
  if (!bound.length || bound.some(p => p !== cfg.udpPort)) { send({ t: 'rtc-failed', reason: `The UDP port ${cfg.udpPort} is busy on the server (another connection still has it). Try again in a moment.` }); try { pc.close(); } catch {} return; }
  const seen = (pc.localDescription.sdp.match(/a=candidate:\S+ 1 udp \d+ (\d+\.\d+\.\d+\.\d+) \d+ typ srflx/) || [])[1] || '';
  const addrs = await advertised(seen);
  if (!addrs.length) { send({ t: 'rtc-failed', reason: 'The server doesn’t know its public address: set BROWSER_PUBLIC_IP.' }); return; }
  vSender.onAvailableBitrate.subscribe((bps) => { est = bps; });
  pc.connectionStateChange.subscribe((s) => { if (s === 'connected') { const e = cfg.playout === 'normal' ? null : (vSender.headerExtensions || []).find(x => x.uri === PLAYOUT_DELAY); noDelay = e ? [{ id: e.id, payload: Buffer.from([0, 0, 0]) }] : []; } });
  // (A page that takes the frames and decodes them itself leaves Chrome's own decoder with nothing, and Chrome then asks
  // for a fresh picture every few hundred ms: there only the page's own asks count, over its socket.)
  vSender.onKeyFrameRequest.subscribe(() => { if (!cfg.frames && Date.now() - lastKeyAsk > 1000) { lastKeyAsk = Date.now(); startVideo(rung, 'a fresh picture, asked for by the vehicle'); } });
  vSender.onGenericNack.subscribe((f) => { st.nacks += (f.lost || []).length; resendOld(f.lost || []); });
  pc.connectionStateChange.subscribe((s) => {
    send({ t: 'ice', state: s });
    if (s === 'connected' && !connected) { connected = true; startVideo(rung, 'connected'); }
    if (s === 'failed' || s === 'closed') connected = false;
  });
  send({ t: 'offer', sdp: withCandidates(pc.localDescription.sdp, addrs, cfg.udpPort), addrs });
}

// werift's paced queue holds 48 picture packets at most and drops what comes past that, one packet here and there: a
// whole picture's worth sent at once (a keyframe is a hundred packets) left gaps no resend could fill, and the picture
// stopped (2026-12-12). So packets wait here, numbered, and go to werift while it holds less than a quarter second's
// worth; nothing is ever taken out of this queue. A frame is dropped whole before it is numbered, when what waits here
// and there together is more than the link carries in a quarter second, beyond what is left of the last keyframe (a
// keyframe always goes; without that allowance the frames after the first keyframe were dropped, and the picture was
// stepped down to its lowest rung as it started, 2026-12-12).
const waiting = [];
let inWerift = 0, keyLeft = 0;
// werift answers a NACK from the last 128 packets it sent (a third of a second at 3.5 Mb/s): a resend that is lost too
// can then never be resent, and the picture waits for a whole new one (at 3% loss it froze again and again, 2026-12-12).
// So the last 4096 are kept here as sent (numbered as werift numbered them), and what werift no longer has is resent
// from here, the way werift resends (its own send path, marked as a resend: paced, counted, not renumbered).
const SENT = 4096, sent = new Array(SENT);
function resendOld(lost) {
  for (const seq of lost) {
    const theirs = vSender.rtpCache && vSender.rtpCache[seq % 128];
    if (theirs && theirs.header.sequenceNumber === seq) continue;
    const pkt = sent[seq & (SENT - 1)];
    if (!pkt || pkt.header.sequenceNumber !== seq) continue;
    st.oldResent++;
    vSender.dispatchOutgoing(() => vSender.sendRtpInternal(pkt, { injectProbePadding: false, isRetransmission: true }), { kind: 'rtx', bytes: pkt.payload.length + 40 }).catch(() => {});
  }
}
function feed() {
  const most = Math.max(4, Math.min(32, Math.floor(Math.max(est || 0, 300e3) / 8 * 0.25 / 1200)));
  while (waiting.length && inWerift < most) {
    const { pkt, n } = waiting.shift();
    inWerift++;
    vSender.sendRtp(pkt).catch(() => {}).finally(() => { inWerift--; inflight -= n; sent[pkt.header.sequenceNumber & (SENT - 1)] = pkt; feed(); });
  }
}
function rtcVideo(au, key) {
  if (!connected || !vSender) return;
  keyLeft = Math.min(keyLeft, inflight);
  const budget = Math.max(est || 0, 300e3) / 8 * 0.25 + keyLeft;
  if (!key && inflight > budget) { st.drops++; dropsAt.push(Date.now()); return; }
  if (key) keyLeft = inflight + au.length + 40 * Math.ceil(au.length / MTU);
  const ts = (vBase + Math.round((performance.now() - t0) * 90)) >>> 0;
  for (const { payload, last } of payloadsOf(au)) {
    const pkt = new W.RtpPacket(new W.RtpHeader({ payloadType: 96, sequenceNumber: vSeq, timestamp: ts, marker: last, ssrc: 0, extension: noDelay.length > 0, extensions: noDelay.map(x => ({ ...x })) }), payload);
    vSeq = (vSeq + 1) & 0xffff;
    const n = payload.length + 40;
    inflight += n;
    waiting.push({ pkt, n });
    sentAt.push([Date.now(), n]);
  }
  feed();
}
function rtcSound(p) {
  if (!connected || !aSender) return;
  const pkt = new W.RtpPacket(new W.RtpHeader({ payloadType: 111, sequenceNumber: aSeq, timestamp: aTs, marker: false, ssrc: 0 }), p);
  aSeq = (aSeq + 1) & 0xffff; aTs = (aTs + 960) >>> 0; // (20 ms at 48 kHz)
  aSender.sendRtp(pkt).catch(() => {});
}
// Every quarter second: the rung the estimate allows. Down after half a second (at once when frames are being dropped),
// up one rung at a time after four seconds of room, at least six seconds after the last change. An estimate below the
// rung is believed only while the picture uses most of it: a still page sends little, and the estimate then sinks
// towards what is sent (Google's congestion control won't raise it far past that), which is no reason to blur the page.
function steer() {
  if (mode !== 'webrtc' || !connected || !est) return;
  const now = Date.now();
  dropsAt = dropsAt.filter(t => now - t < 1000);
  sentAt = sentAt.filter(([t]) => now - t < 1000);
  const sent = sentAt.reduce((a, [, n]) => a + n, 0) * 8;
  const room = est * 0.9 - AUDIO_BPS;
  let want = 0;
  RUNGS.forEach((r, i) => { if (r.kbps * 1000 <= room) want = i; });
  const dropping = dropsAt.length > RUNGS[rung].fps / 4;
  if (dropping && want >= rung && rung > 0) want = rung - 1;
  if (want < rung && !dropping && sent < est * 0.6) want = rung;
  if (want < rung) { downFor += 250; upFor = 0; if (downFor >= 500 || dropping) { downFor = 0; lastSwitch = now; st.switches++; dropsAt = []; startVideo(want, 'down'); } }
  else if (want > rung) { upFor += 250; downFor = 0; if (upFor >= 4000 && now - lastSwitch > 6000) { upFor = 0; lastSwitch = now; st.switches++; startVideo(rung + 1, 'up'); } }
  else { upFor = 0; downFor = 0; }
}

// ---- Either way ------------------------------------------------------------------------------------------------------
function video(au, key) {
  st.aus++;
  if (mode === 'ws') send({ t: 'w', b: wsFrame(1, key, au) });
  else rtcVideo(au, key);
}
function sound(p) {
  if (mode === 'ws') send({ t: 'w', b: wsFrame(2, false, p) });
  else rtcSound(p);
}

let ticks = null;
function quit() {
  clearInterval(ticks);
  for (const p of procs) p.stop();
  try { pc && pc.close(); } catch {}
  setTimeout(() => process.exit(0), 100);
}
process.on('disconnect', quit);
process.on('message', async (m) => {
  if (!m || typeof m !== 'object') return;
  try {
    if (m.t === 'start') {
      cfg = m; mode = m.mode === 'ws' ? 'ws' : 'webrtc';
      if (mode === 'ws') {
        RUNGS.push({ kbps: m.wsKbps || 4000, fps: 60, scale: 1 }); // (the WebSocket's one rate, as the spike sent it)
        startVideo(RUNGS.length - 1, 'socket');
      } else await startRtc();
      startAudio();
      let n = 0;
      ticks = setInterval(() => {
        steer();
        if (++n % 4 === 0) {
          const r = RUNGS[rung];
          send({ t: 'srv', resent: vSender && vSender.stats ? vSender.stats.retransmittedPacketsSent : null, oldResent: st.oldResent, queued: waiting.length, est: Math.round(est / 1000), rung: r.kbps, fps: r.fps, scale: r.scale, aus: st.aus, drops: st.drops, restarts: st.restarts, nacks: st.nacks, switches: st.switches,
            inflightMs: est ? Math.round(inflight * 8 / est * 1000) : 0 });
          st.aus = 0;
        }
        // A screen whose clock was stepped stops being read by x11grab: a picture that stops for two seconds is started again.
        if (cur && lastAu && Date.now() - lastAu > 2000 && Date.now() - cur.started > 3000 && (mode === 'ws' || connected)) { lastAu = Date.now(); startVideo(rung, 'started again: no frames for 2 s'); }
      }, 250);
    } else if (m.t === 'answer' && pc) await pc.setRemoteDescription({ type: 'answer', sdp: String(m.sdp) });
    else if (m.t === 'cand' && pc && m.c && m.c.candidate) await pc.addIceCandidate(m.c).catch(() => {});
    else if (m.t === 'key') { if (Date.now() - lastKeyAsk > 500) { lastKeyAsk = Date.now(); startVideo(rung, 'a fresh picture, asked for by the page'); } }
    else if (m.t === 'size') { cfg.w = m.w; cfg.h = m.h; startVideo(rung, 'new size'); }
    else if (m.t === 'stop') quit();
  } catch (err) { log(`media: ${err.message}`); }
});
