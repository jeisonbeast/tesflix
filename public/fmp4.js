// Streaming fragmented-MP4 demuxer.
//
// Feed it bytes as they arrive (push). It returns the track list once the
// init segment (ftyp + moov) is complete, then batches of samples as each
// moof + mdat pair completes. Handles what ffmpeg writes with
// `-movflags frag_keyframe+empty_moov+default_base_moof`, plus the general
// base-offset rules, so it also copes with other fragmented-MP4 muxers.
//
// Supported sample entries: avc1/avc3 (H.264), hvc1/hev1 (HEVC, passed through to
// a vehicle whose decoder takes it) and mp4a (AAC). That is what the server emits;
// anything else is reported as unsupported.

const u32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const i32 = (b, o) => (b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3];
const u16 = (b, o) => (b[o] << 8) | b[o + 1];
const u64 = (b, o) => u32(b, o) * 4294967296 + u32(b, o + 4);
const str4 = (b, o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
const hex2 = (n) => n.toString(16).padStart(2, '0');

// Iterate child boxes in b[start, end). Yields {type, start, size, header}.
function* boxes(b, start, end) {
  let o = start;
  while (o + 8 <= end) {
    let size = u32(b, o);
    const type = str4(b, o + 4);
    let header = 8;
    if (size === 1) { size = u64(b, o + 8); header = 16; } else if (size === 0) size = end - o;
    if (size < header || o + size > end) return;
    yield { type, start: o, size, header };
    o += size;
  }
}

function child(b, box, type) {
  for (const c of boxes(b, box.start + box.header, box.start + box.size)) if (c.type === type) return c;
  return null;
}

function children(b, box, type) {
  const out = [];
  for (const c of boxes(b, box.start + box.header, box.start + box.size)) if (c.type === type) out.push(c);
  return out;
}

// MPEG-4 descriptor length: up to 4 bytes, 7 bits each.
function descLen(b, o) {
  let len = 0, n = 0;
  for (; n < 4; n++) {
    const v = b[o + n];
    len = (len << 7) | (v & 0x7f);
    if (!(v & 0x80)) { n++; break; }
  }
  return { len, n };
}

// Pull the AudioSpecificConfig out of an esds box.
function parseEsds(b, box) {
  let o = box.start + box.header + 4; // skip fullbox version/flags
  const end = box.start + box.size;
  if (b[o] !== 0x03) return null;
  let d = descLen(b, o + 1); o += 1 + d.n;
  const flags = b[o + 2]; o += 3; // ES_ID(2) + flags(1)
  if (flags & 0x80) o += 2;
  if (flags & 0x40) o += 1 + b[o];
  if (flags & 0x20) o += 2;
  if (b[o] !== 0x04) return null;
  d = descLen(b, o + 1); o += 1 + d.n;
  const objectType = b[o]; o += 13;
  if (o >= end || b[o] !== 0x05) return { objectType, asc: null };
  d = descLen(b, o + 1); o += 1 + d.n;
  return { objectType, asc: b.slice(o, o + d.len) };
}

// An HEVC track's codec string (ISO/IEC 14496-15 annex E), from its hvcC at p: 'hvc1.2.4.L120.B0' for Main 10, level 4.
// The profile space as a letter (none for 0) and the profile; the compatibility flags bit-reversed, in hex; the tier
// (L or H) and the level; then the six constraint bytes, trailing zero bytes left off.
export function hevcCodec(entry, b, p) {
  const space = ['', 'A', 'B', 'C'][b[p + 1] >> 6], tier = (b[p + 1] >> 5) & 1 ? 'H' : 'L', profile = b[p + 1] & 0x1f;
  let flags = u32(b, p + 2), rev = 0;
  for (let i = 0; i < 32; i++) { rev = (rev << 1) | (flags & 1); flags >>>= 1; }
  const cons = Array.from(b.subarray(p + 6, p + 12));
  while (cons.length > 1 && cons[cons.length - 1] === 0) cons.pop();
  return `${entry}.${space}${profile}.${(rev >>> 0).toString(16)}.${tier}${b[p + 12]}.${cons.map(x => x.toString(16).toUpperCase()).join('.')}`;
}

function parseStsd(b, stsd) {
  const entryStart = stsd.start + stsd.header + 8; // fullbox(4) + entry_count(4)
  const it = boxes(b, entryStart, stsd.start + stsd.size).next();
  if (it.done) return { supported: false, entry: '?' };
  const e = it.value;
  const t = e.type;
  if (t === 'avc1' || t === 'avc3') {
    const width = u16(b, e.start + 32), height = u16(b, e.start + 34);
    let avcC = null;
    for (const c of boxes(b, e.start + 86, e.start + e.size)) if (c.type === 'avcC') avcC = c;
    if (!avcC) return { supported: false, entry: t };
    const p = avcC.start + avcC.header;
    const codec = 'avc1.' + hex2(b[p + 1]) + hex2(b[p + 2]) + hex2(b[p + 3]);
    return { supported: true, kind: 'video', entry: t, codec, width, height, description: b.slice(p, avcC.start + avcC.size) };
  }
  if (t === 'hvc1' || t === 'hev1') {
    const width = u16(b, e.start + 32), height = u16(b, e.start + 34);
    let hvcC = null;
    for (const c of boxes(b, e.start + 86, e.start + e.size)) if (c.type === 'hvcC') hvcC = c;
    if (!hvcC || hvcC.size - hvcC.header < 23) return { supported: false, entry: t };
    const p = hvcC.start + hvcC.header;
    return { supported: true, kind: 'video', entry: t, codec: hevcCodec(t, b, p), width, height, description: b.slice(p, hvcC.start + hvcC.size) };
  }
  if (t === 'mp4a') {
    const channels = u16(b, e.start + 24);
    const sampleRate = u32(b, e.start + 32) >>> 16;
    let esds = null;
    for (const c of boxes(b, e.start + 36, e.start + e.size)) if (c.type === 'esds') esds = c;
    const info = esds ? parseEsds(b, esds) : null;
    if (!info || !info.asc || info.objectType !== 0x40) return { supported: false, entry: t };
    const aot = info.asc[0] >> 3;
    return { supported: true, kind: 'audio', entry: t, codec: 'mp4a.40.' + aot, channels, sampleRate, description: info.asc };
  }
  return { supported: false, entry: t };
}

function parseMoov(b, moov) {
  const tracks = new Map();
  for (const trak of children(b, moov, 'trak')) {
    const tkhd = child(b, trak, 'tkhd');
    const mdia = child(b, trak, 'mdia');
    if (!tkhd || !mdia) continue;
    const tv = b[tkhd.start + tkhd.header];
    const id = u32(b, tkhd.start + tkhd.header + (tv === 1 ? 20 : 12));
    const mdhd = child(b, mdia, 'mdhd');
    const mv = b[mdhd.start + mdhd.header];
    const timescale = u32(b, mdhd.start + mdhd.header + (mv === 1 ? 20 : 12));
    const hdlr = child(b, mdia, 'hdlr');
    const handler = str4(b, hdlr.start + hdlr.header + 8);
    const minf = child(b, mdia, 'minf');
    const stbl = minf && child(b, minf, 'stbl');
    const stsd = stbl && child(b, stbl, 'stsd');
    if (!stsd || (handler !== 'vide' && handler !== 'soun')) continue;
    const entry = parseStsd(b, stsd);
    tracks.set(id, { id, timescale, handler, ...entry, defaults: { duration: 0, size: 0, flags: 0 } });
  }
  const mvex = child(b, moov, 'mvex');
  if (mvex) {
    for (const trex of children(b, mvex, 'trex')) {
      const p = trex.start + trex.header + 4;
      const t = tracks.get(u32(b, p));
      if (t) t.defaults = { duration: u32(b, p + 8), size: u32(b, p + 12), flags: u32(b, p + 16) };
    }
  }
  return tracks;
}

// Returns [{trackId, offset (absolute), size, dts, cts, duration, flags}] in ticks.
function parseMoof(b, moof, moofAbs, tracks) {
  const runs = [];
  let prevEnd = null;
  for (const traf of children(b, moof, 'traf')) {
    const tfhd = child(b, traf, 'tfhd');
    if (!tfhd) continue;
    let p = tfhd.start + tfhd.header;
    const tf = u32(b, p) & 0xffffff; p += 4;
    const trackId = u32(b, p); p += 4;
    const track = tracks.get(trackId);
    const def = track ? { ...track.defaults } : { duration: 0, size: 0, flags: 0 };
    let base = null;
    if (tf & 0x1) { base = u64(b, p); p += 8; }
    if (tf & 0x2) p += 4;
    if (tf & 0x8) { def.duration = u32(b, p); p += 4; }
    if (tf & 0x10) { def.size = u32(b, p); p += 4; }
    if (tf & 0x20) { def.flags = u32(b, p); p += 4; }
    if (base === null) base = (tf & 0x20000) ? moofAbs : (prevEnd ?? moofAbs);

    let dts = 0;
    const tfdt = child(b, traf, 'tfdt');
    if (tfdt) {
      const v = b[tfdt.start + tfdt.header];
      // Read as signed: ffmpeg writes small negative start times (AAC encoder
      // delay) as a wrapped 64-bit value when negative-timestamp shifting is off.
      const q = tfdt.start + tfdt.header + 4;
      dts = v === 1 ? i32(b, q) * 4294967296 + u32(b, q + 4) : u32(b, q);
    }

    let cursor = base;
    for (const trun of children(b, traf, 'trun')) {
      let q = trun.start + trun.header;
      const version = b[q];
      const rf = u32(b, q) & 0xffffff; q += 4;
      const count = u32(b, q); q += 4;
      if (rf & 0x1) { cursor = base + i32(b, q); q += 4; }
      let firstFlags = null;
      if (rf & 0x4) { firstFlags = u32(b, q); q += 4; }
      for (let i = 0; i < count; i++) {
        const duration = (rf & 0x100) ? u32(b, (q += 4) - 4) : def.duration;
        const size = (rf & 0x200) ? u32(b, (q += 4) - 4) : def.size;
        let flags = (rf & 0x400) ? u32(b, (q += 4) - 4) : def.flags;
        if (i === 0 && firstFlags !== null) flags = firstFlags;
        let cto = 0;
        if (rf & 0x800) { cto = version === 0 ? u32(b, q) : i32(b, q); q += 4; }
        runs.push({ trackId, offset: cursor, size, dts, cts: dts + cto, duration, flags });
        cursor += size;
        dts += duration;
      }
    }
    prevEnd = cursor;
  }
  return runs;
}

export class Fmp4Demuxer {
  constructor() {
    this.buf = new Uint8Array(0);
    this.pos = 0;          // absolute stream offset of buf[0]
    this.tracks = null;
    this.pending = null;   // runs from the last moof, waiting for its mdat
  }

  // Returns { tracks?: Map, samples: [] }. Each sample:
  // { trackId, kind, time, dts, duration (seconds), key, data: Uint8Array }
  push(chunk) {
    if (chunk && chunk.length) {
      if (!this.buf.length) this.buf = chunk;
      else {
        const n = new Uint8Array(this.buf.length + chunk.length);
        n.set(this.buf, 0); n.set(chunk, this.buf.length);
        this.buf = n;
      }
    }
    const out = { samples: [] };
    for (;;) {
      const b = this.buf;
      if (b.length < 8) break;
      let size = u32(b, 0), header = 8;
      if (size === 1) { if (b.length < 16) break; size = u64(b, 8); header = 16; }
      if (size === 0 || size < header) throw new Error('Unsupported or corrupt MP4 box');
      if (b.length < size) break;
      const type = str4(b, 4);
      const box = { type, start: 0, size, header };
      if (type === 'moov') {
        this.tracks = parseMoov(b, box);
        out.tracks = this.tracks;
      } else if (type === 'moof') {
        if (!this.tracks) throw new Error('Fragment arrived before the stream header');
        this.pending = parseMoof(b, box, this.pos, this.tracks);
      } else if (type === 'mdat' && this.pending) {
        const payloadAbs = this.pos + header;
        for (const r of this.pending) {
          const t = this.tracks.get(r.trackId);
          if (!t || !t.supported) continue;
          const at = r.offset - payloadAbs;
          if (at < 0 || at + r.size > size - header) continue;
          const key = t.kind === 'audio' ? true : !((r.flags >>> 16) & 1);
          out.samples.push({
            trackId: r.trackId,
            kind: t.kind,
            time: r.cts / t.timescale,
            dts: r.dts / t.timescale,
            duration: r.duration / t.timescale,
            key,
            data: b.subarray(header + at, header + at + r.size),
          });
        }
        this.pending = null;
      }
      this.buf = b.subarray(size);
      this.pos += size;
    }
    return out;
  }
}
