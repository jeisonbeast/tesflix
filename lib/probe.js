// ffprobe and subtitle helpers shared by the sources.
import { spawn } from 'node:child_process';
import { settings } from './config.js';
import { NET_PROTOCOLS, hlsPicky } from './ffmpeg-args.js';

const ffprobePath = () => settings.ffprobe;

function run(cmd, args, { timeoutMs = 20000, maxBytes = 8 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const out = []; let size = 0; let err = '';
    const timer = setTimeout(() => { p.kill('SIGKILL'); reject(Object.assign(new Error(`${cmd} timed out`), { status: 504 })); }, timeoutMs);
    p.stdout.on('data', d => { size += d.length; if (size <= maxBytes) out.push(d); else p.kill('SIGKILL'); });
    p.stderr.on('data', d => { err = (err + d).slice(-2000); });
    p.on('error', e => { clearTimeout(timer); reject(e); });
    p.on('close', code => {
      clearTimeout(timer);
      if (code === 0) resolve(Buffer.concat(out));
      else reject(Object.assign(new Error(err.trim().split('\n').pop() || `${cmd} exited ${code}`), { status: 502 }));
    });
  });
}

const probeCache = new Map(); // url -> {at, info}

// Codec, size and tracks of a URL or file. Live inputs get a short analysis
// window so a channel starts quickly; results are cached for an hour.
export async function probe(url, { headers, live = false, hls = false } = {}) {
  const hit = probeCache.get(url);
  if (hit && Date.now() - hit.at < 3600e3) return hit.info;
  const args = ['-v', 'error', '-of', 'json', '-show_streams', '-show_format'];
  if (live) args.push('-analyzeduration', '3000000', '-probesize', '3000000');
  if (headers) args.push('-headers', headers);
  if (hls && hlsPicky()) args.push('-extension_picky', '0'); // (a list whose pieces' addresses have no file ending, as ffmpeg's own reading is told: lib/ffmpeg-args.js)
  if (/^https?:\/\//i.test(url)) args.push('-protocol_whitelist', NET_PROTOCOLS);
  args.push('-i', url);
  const j = JSON.parse((await run(ffprobePath(), args, { timeoutMs: live ? 12000 : 20000 })).toString('utf8'));
  const streams = j.streams || [];
  const v = streams.find(s => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
  const info = {
    duration: Number(j.format && j.format.duration) || 0,
    videoCodec: v && v.codec_name,
    height: v && v.height,
    bitrateKbps: j.format && j.format.bit_rate ? Math.round(j.format.bit_rate / 1000) : undefined,
    interlaced: !!(v && v.field_order && !['progressive', 'unknown'].includes(v.field_order)),
    // (For HEVC sent as it is, lib/ffmpeg-args.js canCopyVideo: the car's decoder must take its bit depth, and HDR is converted.)
    profile: v && v.profile,
    bitDepth: v ? Number(v.bits_per_raw_sample) || Number((/p(9|10|12|16)(le|be)?$/.exec(v.pix_fmt || '') || [])[1]) || 8 : undefined,
    hdr: !!(v && (['smpte2084', 'arib-std-b67'].includes(v.color_transfer) || /^dv/.test(v.codec_tag_string || '') || (v.side_data_list || []).some(d => /DOVI/i.test(d.side_data_type || '')))),
    audio: streams.filter(s => s.codec_type === 'audio').map(s => ({
      index: s.index, label: trackLabel(s.tags && s.tags.language, s.tags && s.tags.title, `${s.codec_name} ${s.channels || ''}ch`.trim()),
    })),
    subs: streams.filter(s => s.codec_type === 'subtitle' && TEXT_SUBS.has(s.codec_name)).map(s => ({
      index: s.index, label: trackLabel(s.tags && s.tags.language, s.tags && s.tags.title, s.codec_name),
    })),
  };
  probeCache.set(url, { at: Date.now(), info });
  if (probeCache.size > 500) probeCache.delete(probeCache.keys().next().value);
  return info;
}

// Subtitle formats ffmpeg can turn into WebVTT (bitmap ones like PGS can't).
export const TEXT_SUBS = new Set(['subrip', 'srt', 'ass', 'ssa', 'webvtt', 'mov_text', 'text', 'microdvd', 'subviewer']);

const LANGS = { eng: 'English', en: 'English', spa: 'Spanish', es: 'Spanish', fre: 'French', fra: 'French', fr: 'French', ger: 'German', deu: 'German', de: 'German', ita: 'Italian', it: 'Italian', por: 'Portuguese', pt: 'Portuguese', jpn: 'Japanese', ja: 'Japanese', kor: 'Korean', ko: 'Korean', chi: 'Chinese', zho: 'Chinese', zh: 'Chinese', rus: 'Russian', ru: 'Russian', dut: 'Dutch', nld: 'Dutch', swe: 'Swedish', nor: 'Norwegian', dan: 'Danish', fin: 'Finnish', pol: 'Polish', ara: 'Arabic', hin: 'Hindi', tur: 'Turkish' };
// Any other code (ces, ell, hun…): the name Node knows for it, else the code as it came.
const NAMES = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' });
const langName = (c) => { try { return NAMES.of(c); } catch { return undefined; } };
export function trackLabel(lang, title, fallback) {
  const code = String(lang || '').toLowerCase();
  const l = lang && lang !== 'und' && code !== 'zxx' ? (LANGS[code] || langName(code) || lang) : '';
  return [l, title && title !== l ? title : ''].filter(Boolean).join(' · ') || fallback || 'Track';
}

const vttCache = new Map(); // key -> {at, text}
const vttPending = new Map();

// Extracts one subtitle stream (or a sidecar file) as WebVTT. Embedded
// subtitles mean ffmpeg reads the whole file once; the result is cached.
// Subtitles inside a video file can only be pulled out by reading the whole
// file, which can take minutes. The job runs once per track; the stream route
// answers "not yet" meanwhile. A failure is remembered for a while so a bad
// file isn't read again and again.
const vttFailed = new Map(); // key -> {at, message}
// With `from` (seconds), only that stretch of the file is read (`len` seconds of it): a second or two
// instead of the whole file. Its cue times stay the file's own (-copyts), and its first line says "windowed".
export async function subtitlesToVtt(key, { input, headers, streamIndex, from, len = 900 }) {
  const windowed = Number.isFinite(from) && from >= 0;
  if (windowed) key = `${key}@${from}+${len}`;
  const hit = vttCache.get(key);
  if (hit) return hit.text;
  if (vttPending.has(key)) return vttPending.get(key);
  const failed = vttFailed.get(key);
  if (failed && Date.now() - failed.at < 5 * 60e3) throw Object.assign(new Error(failed.message), { status: 502 });
  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin'];
  if (headers) args.push('-headers', headers);
  if (/^https?:\/\//i.test(input)) args.push('-protocol_whitelist', NET_PROTOCOLS, '-reconnect', '1', '-reconnect_on_network_error', '1', '-reconnect_delay_max', '4'); // (the whole file is read over the network: a dropped connection carries on)
  if (windowed) args.push('-ss', String(from), '-copyts');
  args.push('-i', input, '-map', Number.isInteger(streamIndex) ? `0:${streamIndex}` : '0:s:0', ...(windowed ? ['-to', String(from + len)] : []), '-c:s', 'webvtt', '-f', 'webvtt', 'pipe:1'); // (-to after the input: with -copyts it is a time in the file)
  const job = run(settings.ffmpeg, args, { timeoutMs: 180000, maxBytes: 16 * 1024 * 1024 })
    .then(buf => {
      const text = windowed ? buf.toString('utf8').replace(/^WEBVTT[^\n]*/, 'WEBVTT windowed') : buf.toString('utf8');
      vttCache.set(key, { at: Date.now(), text });
      if (vttCache.size > 200) vttCache.delete(vttCache.keys().next().value);
      return text;
    })
    .catch(err => {
      // (ffmpeg's own words, with any address in them cut to where it is: the rest can hold a token)
      const message = `Couldn’t read these subtitles (${String(err.message).split('\n')[0].replace(/(https?:\/\/[^\/\s'"|]+)\/[^\s'"|]*/g, '$1/…').slice(0, 120)})`;
      vttFailed.set(key, { at: Date.now(), message });
      throw Object.assign(new Error(message), { status: 502 });
    })
    .finally(() => vttPending.delete(key));
  vttPending.set(key, job);
  return job;
}

let versionCache = null;
export async function ffmpegVersion() {
  if (versionCache) return versionCache;
  try { versionCache = (await run(settings.ffmpeg, ['-hide_banner', '-version'], { timeoutMs: 5000 })).toString().split('\n')[0]; }
  catch (e) { versionCache = `unavailable (${e.message})`; }
  return versionCache;
}
