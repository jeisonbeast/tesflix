// Builds the ffmpeg command that turns any source into the stream the car's
// player reads: fragmented MP4 with H.264 video (HEVC, passed through, for a car
// whose decoder takes it) and stereo AAC audio.
//
// Timestamps stay absolute (-copyts, negative-ts shifting off, frag_discont),
// so after a seek to 17 s the first frames are stamped ~17 s and the player
// can show the real position without guessing. Tested in test/demux-test.mjs.

export const ENCODERS = ['libx264', 'h264_nvenc', 'h264_qsv', 'h264_vaapi'];

// opts:
//   input        URL or file path ('lavfi' sources use inputFormat)
//   inputFormat  e.g. 'lavfi' (optional)
//   extraInputs  [{input, inputFormat}] (test source audio)
//   headers      HTTP headers for the input, e.g. 'X-Plex-Token: ...\r\n'
//   start        seconds to seek to
//   copyVideo    true (or 'h264') to pass H.264 through untouched; 'hevc' for HEVC (tagged hvc1)
//   maxHeight    cap for transcoded video (default 1080)
//   maxKbps      video bitrate cap when transcoding (default 6000)
//   encoder      one of ENCODERS (default libx264)
//   audioStream  absolute stream index of the audio to use (default: first audio)
//   duration     stop after this many seconds (optional)
//   live         live channel: no seeking, timestamps restart at `start`
//                (-output_ts_offset) so a reconnect continues the clock
//   deinterlace  add a deinterlacer when transcoding (broadcast TV)
//   restamp      the input already starts at `start` (a Plex transcode asked
//                for that offset): don't seek, stamp the output from `start`
// Set at startup when this ffmpeg's HLS reader has -extension_picky (7.x does, 5.x doesn't need it).
let hlsPickyOption = false;
export function setHlsPickyOption(on) { hlsPickyOption = !!on; }
export const hlsPicky = () => hlsPickyOption;

// What ffmpeg may open while reading an input (crypto: encrypted HLS; data: inline keys).
export const NET_PROTOCOLS = 'http,https,tcp,tls,crypto,data,httpproxy';

// Surround sound mixed down to stereo, as loud as it was mixed. A bare -ac 2 into whole-number samples (a multi-view tile's
// sound) scales the mix so that every channel at full scale at once can't clip: 5.1 came out 7.6 dB quieter than the same
// film in stereo. Into AAC (a stream) it wasn't scaled, but nothing stopped a loud moment going past full scale. Here the mix
// is left unscaled (rematrix_maxval) and a limiter holds the rare peak that would pass full scale (to −0.9 dB, its look-ahead
// given back by latency=1 so the sound stays with its picture); stereo and mono pass at their own level. Measured with
// test tones in the app's image: NOTES.md.
export const MIX_DOWN = 'aresample=rematrix_maxval=10,aformat=channel_layouts=stereo,alimiter=limit=0.9:attack=5:release=80:level=disabled:latency=1';

export function buildArgs(opts) {
  const {
    start = 0, copyVideo = false,
    maxHeight = 1080, maxKbps = 6000, encoder = 'libx264', audioStream, extraInputs = [],
    live = false, deinterlace = false, restamp = false, audioOnly = false, speed = 1,
  } = opts;
  const fromStart = live || restamp; // timestamps restart at `start` instead of the file's own
  if (!ENCODERS.includes(encoder)) throw new Error(`Unknown encoder ${encoder}`);

  const a = ['-hide_banner', '-loglevel', 'error', '-nostdin'];
  if (encoder === 'h264_vaapi' && !copyVideo) a.push('-vaapi_device', process.env.VAAPI_DEVICE || '/dev/dri/renderD128');
  a.push(...inputArgs(opts));
  return outputArgs(a, { start, copyVideo, maxHeight, maxKbps, encoder, audioStream, extraInputs, fromStart, live, deinterlace, audioOnly, speed });
}

/** The inputs of an ffmpeg command, as buildArgs() reads them (the same opts): each with its seek and duration, its
 * headers and reconnects. Shared with a multi-view's feeds (feedArgs), which read a source just as a stream does. */
export function inputArgs(opts) {
  const { input, inputFormat, inputHls = false, extraInputs = [], headers, start = 0, duration, live = false, restamp = false, liveBack = 0 } = opts;
  const fromStart = live || restamp;
  const a = [];
  // -t is an input option here: with -copyts the output clock starts at the
  // seek point, so an output -t would cut everything off.
  const inputOpts = [];
  if (start > 0 && !fromStart) inputOpts.push('-ss', start.toFixed(3));
  if (duration) inputOpts.push('-t', String(duration));
  // Every input gets the seek/duration options, its headers, and reconnects
  // for network inputs. extraInputs carry their own headers (YouTube's
  // separate audio track, the test source's tone).
  const addInput = (x) => {
    a.push(...inputOpts);
    // YouTube's HLS segments have odd extensions that newer ffmpeg refuses by default.
    if (x.hls && hlsPickyOption) a.push('-extension_picky', '0');
    // A live stream from this many of its pieces back (ffmpeg's own start is three from the end).
    if (x.hls && live && liveBack > 0) a.push('-live_start_index', String(-(3 + Math.round(liveBack))));
    if (x.headers) a.push('-headers', x.headers);
    // Inputs are web links (or our own test pattern), never files or other protocols: a
    // playlist can't point ffmpeg at the server's disk, and nor can an HLS list it loads.
    const local = x.inputFormat === 'lavfi' || opts.localFiles; // our own test pattern; files only in the unit tests
    if (!local && !/^https?:\/\//i.test(x.input)) throw Object.assign(new Error('That link can’t be played (only http and https links)'), { status: 400 });
    if (!local) a.push('-protocol_whitelist', NET_PROTOCOLS);
    if (/^https?:/i.test(x.input)) {
      a.push('-reconnect', '1', '-reconnect_on_network_error', '1', '-reconnect_delay_max', '4');
      if (live) a.push('-reconnect_streamed', '1');
    }
    // We probe channels first, so ffmpeg needn't analyse for its default 5 s.
    if (live) a.push('-fflags', '+genpts+discardcorrupt', '-analyzeduration', '2000000', '-probesize', '2000000');
    if (x.inputFormat) a.push('-f', x.inputFormat);
    a.push('-i', x.input);
  };
  addInput({ input, inputFormat, headers, hls: inputHls });
  for (const x of extraInputs) addInput(x);
  return a;
}

function outputArgs(a, { start, copyVideo, maxHeight, maxKbps, encoder, audioStream, extraInputs, fromStart, live, deinterlace, audioOnly, speed }) {
  if (fromStart) {
    // A broadcast clock means nothing to the car: start at the time the
    // player asked for, so reconnects carry on from where it was.
    if (start > 0) a.push('-output_ts_offset', start.toFixed(3));
    a.push('-avoid_negative_ts', 'disabled'); // or the mp4 muxer drops the offset again
  } else a.push('-copyts', '-avoid_negative_ts', 'disabled');
  // Music: just the sound (no cover art picture, no video).
  if (audioOnly) {
    a.push('-map', '0:a:0', '-vn', '-af', MIX_DOWN, '-c:a', 'aac', '-b:a', '256k', '-ar', '48000');
    a.push('-sn', '-dn', '-map_metadata', '-1', '-map_chapters', '-1');
    a.push('-f', 'mp4', '-movflags', '+empty_moov+default_base_moof+frag_discont', '-frag_duration', '1000000', 'pipe:1');
    return a;
  }
  // 0:V excludes attached pictures (cover art in MKV/MP4) that 0:v would pick.
  a.push('-map', '0:V:0');
  if (extraInputs.length) a.push('-map', '1:a:0');
  else if (Number.isInteger(audioStream)) a.push('-map', `0:${audioStream}`);
  else a.push('-map', '0:a:0?');

  if (copyVideo) {
    // HEVC as hvc1, its parameter sets in the stream's header (hvcC), the way the car's demuxer reads them (public/fmp4.js).
    a.push('-c:v', 'copy', ...(copyVideo === 'hevc' ? ['-tag:v', 'hvc1'] : []));
  } else {
    const scale = (deinterlace ? 'yadif=deint=interlaced,' : '') + `scale=-2:'min(ih,${maxHeight})'`;
    const rate = [`-maxrate`, `${maxKbps}k`, `-bufsize`, `${maxKbps * 2}k`];
    // Keyframe every 2 s: fragments (and therefore seek/start points) stay short.
    const gop = ['-force_key_frames', 'expr:gte(t,n_forced*2)'];
    if (encoder === 'libx264') {
      a.push('-vf', `${scale},format=yuv420p`, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21',
        '-profile:v', 'high', '-level:v', h264Level(maxHeight), ...rate, ...gop);
    } else if (encoder === 'h264_nvenc') {
      a.push('-vf', `${scale},format=yuv420p`, '-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'vbr', '-cq', '23',
        '-profile:v', 'high', ...rate, ...gop);
    } else if (encoder === 'h264_qsv') {
      a.push('-vf', `${scale},format=nv12`, '-c:v', 'h264_qsv', '-preset', 'veryfast', '-global_quality', '23',
        '-profile:v', 'high', ...rate, ...gop);
    } else {
      a.push('-vf', `${scale},format=nv12,hwupload`, '-c:v', 'h264_vaapi', '-qp', '23', '-profile:v', 'high',
        ...rate, ...gop);
    }
  }

  // Faster or slower: the sound is stretched at the same pitch and its times are put back on
  // the picture's clock (each piece of sound then covers `speed` times its own length). The
  // picture is untouched; the car's player runs its clock at that speed (public/player.js).
  // (Mixed down first, then stretched: the stretch has two channels to work on, not six or eight.)
  const tempo = speedOf(speed), stretch = tempo !== 1 && !live ? `atempo=${tempo},asetpts=STARTPTS+(PTS-STARTPTS)*${tempo}` : '';
  a.push('-af', [MIX_DOWN, stretch].filter(Boolean).join(','), '-c:a', 'aac', '-b:a', '192k', '-ar', '48000');
  a.push('-sn', '-dn', '-map_metadata', '-1', '-map_chapters', '-1');
  a.push('-f', 'mp4', '-movflags', '+frag_keyframe+empty_moov+default_base_moof+frag_discont',
    '-frag_duration', '1000000', 'pipe:1');
  return a;
}

// ---- Multi-view (lib/multiview.js) ------------------------------------------------------------------------------------
// One tile's feed: the source decoded, fitted into its cell (w×h, even), 30 pictures a second, as raw yuv420p on stdout,
// and its sound as 48 kHz stereo s16le on fd 3. No -re: the server takes a picture and 1600 samples (1/30 s) of the sound
// at a time and leaves the rest waiting in the pipes, so the source is read at the pace it is shown. Both start counting
// at the input's own start (fps start_time and aresample first_pts): picture n and samples 1600n..1600(n+1) are the same
// moment. `sound` false (a source with no sound): no second output, which ffmpeg would refuse with nothing to put in it.
// (Its sound mixed down as a stream's is, MIX_DOWN, by the same resampler that fills its gaps by their times.)
// A film from `start` is sought as buildArgs seeks it (-ss before the input, an exact seek), its first picture then that
// second; one already started there by its own means (`restamp`: Plex's conversion, a Twitch broadcast's cut list) isn't.
// (Sought a millisecond early: -ss is written to the millisecond, and a second rounded up past the picture it names, the
// last of a film above all, would skip it.)
export function feedArgs(opts) {
  const { w, h, deinterlace = false, sound = true, audioStream, extraInputs = [], live = false, start = 0 } = opts;
  if (!(w > 0 && h > 0 && w % 2 === 0 && h % 2 === 0)) throw new Error(`A feed's size must be even (${w}×${h})`);
  const vf = `${deinterlace ? 'yadif=deint=interlaced,' : ''}scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30:start_time=0,format=yuv420p`;
  const a = ['-hide_banner', '-loglevel', 'error', '-nostdin', ...inputArgs({ ...opts, start: live || !(start > 0) ? 0 : Math.max(0, start - 0.001), duration: undefined }),
    '-map', '0:V:0', '-vf', vf, '-an', '-sn', '-dn', '-f', 'rawvideo', 'pipe:1'];
  if (sound) a.push('-map', extraInputs.length ? '1:a:0' : Number.isInteger(audioStream) ? `0:${audioStream}` : '0:a:0',
    '-af', `aresample=async=1000:first_pts=0:${MIX_DOWN.replace(/^aresample=/, '')}`, '-ar', '48000', '-vn', '-sn', '-dn', '-f', 's16le', 'pipe:3');
  return a;
}

// A tile of a service played in a hidden Chrome (lib/multiview/screen.js): that Chrome's pretend screen (x11grab of
// `display`, `size` its pixels) and its sound card's recording side (pulse, `<sink>.monitor`), in feedArgs' shape: fitted
// into the cell, 30 pictures a second as raw yuv420p on stdout, 48 kHz stereo s16le on fd 3. Both are stamped by the wall
// clock as they are taken and counted from `wall0` (setpts and asetpts over -copyts, as each service's own recording is,
// lib/netflix.js), so picture n and samples 1600n.. are the same moment however late either began. No encoder: the
// sheet's is the only one.
export function screenArgs({ display, sink, w, h, wall0, size = { w: 1920, h: 1080 } }) {
  if (!(w > 0 && h > 0 && w % 2 === 0 && h % 2 === 0)) throw new Error(`A feed's size must be even (${w}×${h})`);
  if (!/^:\d{1,4}$/.test(String(display)) || !/^[\w.-]{1,64}$/.test(String(sink))) throw new Error('Which screen and sound card?');
  const t0 = Number(wall0).toFixed(3);
  const vf = `setpts=(T-${t0})/TB,scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30:start_time=0,format=yuv420p`;
  return ['-hide_banner', '-loglevel', 'error', '-nostdin', '-copyts',
    '-thread_queue_size', '512', '-f', 'x11grab', '-framerate', '30', '-video_size', `${size.w}x${size.h}`, '-draw_mouse', '0', '-i', String(display),
    '-thread_queue_size', '512', '-f', 'pulse', '-i', `${sink}.monitor`,
    '-map', '0:v:0', '-vf', vf, '-an', '-sn', '-dn', '-f', 'rawvideo', 'pipe:1',
    '-map', '1:a:0', '-af', `asetpts=(T-${t0})/TB,aresample=async=1000:first_pts=0`, '-ac', '2', '-ar', '48000', '-vn', '-sn', '-dn', '-f', 's16le', 'pipe:3'];
}

// The sheet's encoder: the packed pictures (raw yuv420p, w×h, 30 a second) on stdin, and the four tiles' sounds as one
// 8-channel s16le block on fd 3, split back into four stereo AAC tracks. Fragmented MP4 out, a fragment each quarter second
// and a keyframe every 2 s (where a screen can join or come back: lib/mirror.js find), no B-frames and little look-ahead,
// so a picture leaves the encoder soon after it went in. The probing is cut short: a raw input says all there is to know.
// (Not -fflags nobuffer: it lets go of the picture read while probing, the sheet's first, and every picture after it is
// then shown 1/30 s before its sound.)
// (frag_discont keeps each piece's own times: without it the AAC encoder's lead-in piece, timed just before 0, is moved
// to 0 and every tile's sound is heard 21 ms after its picture.)
export function sheetArgs({ w, h, encoder = 'libx264', maxKbps = 6000 }) {
  if (!ENCODERS.includes(encoder)) throw new Error(`Unknown encoder ${encoder}`);
  const quick = ['-probesize', '32', '-analyzeduration', '0'];
  const a = ['-hide_banner', '-loglevel', 'error', '-nostdin'];
  if (encoder === 'h264_vaapi') a.push('-vaapi_device', process.env.VAAPI_DEVICE || '/dev/dri/renderD128');
  a.push(...quick, '-f', 'rawvideo', '-pix_fmt', 'yuv420p', '-s', `${w}x${h}`, '-r', '30', '-i', 'pipe:0',
    ...quick, '-f', 's16le', '-ar', '48000', '-ac', '8', '-i', 'pipe:3');
  const split = '[1:a]asplit=4[x0][x1][x2][x3];' + [0, 1, 2, 3].map(i => `[x${i}]pan=stereo|c0=c${2 * i}|c1=c${2 * i + 1}[a${i}]`).join(';');
  const v = encoder === 'h264_qsv' ? '[0:v]format=nv12[v]' : encoder === 'h264_vaapi' ? '[0:v]format=nv12,hwupload[v]' : '[0:v]null[v]';
  a.push('-filter_complex', `${v};${split}`, '-map', '[v]', '-map', '[a0]', '-map', '[a1]', '-map', '[a2]', '-map', '[a3]');
  const rate = ['-maxrate', `${maxKbps}k`, '-bufsize', `${maxKbps * 2}k`], gop = ['-g', '60', '-bf', '0'];
  if (encoder === 'libx264') a.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', ...rate, ...gop, '-x264-params', 'rc-lookahead=6:sync-lookahead=0', '-profile:v', 'high', '-level:v', '4.1');
  else if (encoder === 'h264_nvenc') a.push('-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'vbr', '-cq', '23', '-profile:v', 'high', ...rate, ...gop);
  else if (encoder === 'h264_qsv') a.push('-c:v', 'h264_qsv', '-preset', 'veryfast', '-global_quality', '23', '-profile:v', 'high', ...rate, ...gop);
  else a.push('-c:v', 'h264_vaapi', '-qp', '23', '-profile:v', 'high', ...rate, ...gop);
  a.push('-c:a', 'aac', '-b:a', '128k', '-avoid_negative_ts', 'disabled', '-map_metadata', '-1',
    '-f', 'mp4', '-movflags', '+frag_keyframe+empty_moov+default_base_moof+frag_discont', '-frag_duration', '250000', '-flush_packets', '1', 'pipe:1');
  return a;
}

// The speeds the car may ask for (?speed=1.5); anything else is 1.
export const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
export const speedOf = (v) => SPEEDS.includes(Number(v)) ? Number(v) : 1;

// Decide whether the car can take the source video as-is. H.264 always; HEVC when the screen said its decoder takes it
// (`hevc`: 8 for Main, 10 for Main 10 too; public/player.js hevcAsk) and the picture is SDR. HDR (PQ, HLG, Dolby Vision)
// is converted: drawn as it is it would come out washed out. Returns 'h264', 'hevc' or false.
export const isHevc = (codec) => /^(hevc|h265|hvc1|hev1)$/i.test(String(codec || ''));
export function canCopyVideo({ videoCodec, height, bitrateKbps, interlaced, bitDepth, hdr, profile }, { maxHeight = 1080, maxKbps = 6000, hevc = 0 } = {}) {
  const codec = String(videoCodec || '').toLowerCase();
  // (HEVC's Main and Main 10 only, where the source names it: the range extensions, 4:2:2 and 4:4:4, are for editing, not cars.)
  const plain = !profile || /^main( ?10)?$/i.test(String(profile).trim());
  const deep = Number(bitDepth) > 8 || (!Number(bitDepth) && /10/.test(String(profile || ''))); // (Main 10 named with no bit depth given: 10 bits)
  const kind = codec === 'h264' ? 'h264' : isHevc(codec) && plain && hevc >= (deep ? 10 : 8) && !hdr ? 'hevc' : false;
  if (!kind) return false;
  if (interlaced) return false;
  if (height && height > maxHeight) return false;
  // Plex reports the overall file bitrate; leave room for the audio.
  if (bitrateKbps && bitrateKbps > maxKbps + 640) return false;
  return kind;
}
// Of a title's versions (each as canCopyVideo reads one), the one to play: the best the car takes as it is (tallest, then
// the higher bitrate), else the cheapest good one to convert: SDR before HDR, then the shortest at or above the height
// asked for (the tallest below it when none reaches it), then the lower bitrate. Its index.
export function pickVersion(list, lim = {}) {
  if (!list || list.length < 2) return 0;
  const maxHeight = lim.maxHeight || 1080, h = (v) => Number(v.height) || 0, kb = (v) => Number(v.bitrateKbps) || 0;
  const all = list.map((v, i) => ({ v, i }));
  const asIs = all.filter(x => canCopyVideo(x.v, lim));
  if (asIs.length) return asIs.sort((a, b) => h(b.v) - h(a.v) || kb(b.v) - kb(a.v) || a.i - b.i)[0].i;
  const reach = (v) => (h(v) >= maxHeight ? 0 : 1);
  return all.sort((a, b) => (a.v.hdr ? 1 : 0) - (b.v.hdr ? 1 : 0) || reach(a.v) - reach(b.v)
    || (reach(a.v) ? h(b.v) - h(a.v) : h(a.v) - h(b.v)) || kb(a.v) - kb(b.v) || a.i - b.i)[0].i;
}
// A version's choice as it was asked for (?v=2): its index when there is one, else null (picked: pickVersion).
export const versionOf = (v, n) => (/^\d{1,2}$/.test(String(v ?? '')) && Number(v) < n ? Number(v) : null);

// The HEVC a stream request says the screen decodes (?hevc=8 or 10), else 0.
export const hevcOf = (v) => [8, 10].includes(Number(v)) ? Number(v) : 0;

// Quality steps the car can ask for (?q=720). Each caps height and bitrate;
// the server's own MAX_HEIGHT / MAX_VIDEO_KBPS still apply on top.
// Each quality's height and rate. 1080p is 8 Mb/s: Plex's converter sends 720p below that (seen 2026-12-17: 1080p asked at
// 6 Mb/s came as 1280x720). The owner's MAX_HEIGHT and MAX_VIDEO_KBPS, when set, cap them; not set, nothing does.
export const QUALITIES = { 2160: 25000, 1440: 14000, 1080: 8000, 720: 3500, 480: 1800, 360: 1000 };
const HEIGHTS = Object.keys(QUALITIES).map(Number).sort((a, b) => b - a);
/** The rate for a picture `h` tall: its quality's (the next up for one between), within the owner's cap. */
export const kbpsFor = (h, { maxKbps } = {}) => { const q = [...HEIGHTS].reverse().find(x => x >= h) || HEIGHTS[0]; return maxKbps ? Math.min(QUALITIES[q], maxKbps) : QUALITIES[q]; };
export function limitsFor(q, { maxHeight, maxKbps }) {
  const asked = QUALITIES[q] ? Number(q) : 1080;
  const h = maxHeight ? Math.min(asked, maxHeight) : asked;
  return { maxHeight: h, maxKbps: kbpsFor(h, { maxKbps }) };
}
/** H.264's level for a picture this tall: 4.1 to 1080p, 5.1 above. */
export const h264Level = (h) => (Number(h) > 1080 ? '5.1' : '4.1');

// What ffmpeg's last lines say the source answered: {said: '404 from manifest.googlevideo.com', refused}. refused: a link the
// source no longer takes (403, 404, 410: an expired or withdrawn address), as against a source that is down. The relay (lib/
// rangeproxy.js) passes YouTube's own 403/404/410 on.
export function upstreamOf(why) {
  const m = /(https?:\/\/[^\s/'"|]+)[^\s'"|]*[^|]*?Server returned (\d{3}|[45]XX)[^|]*/i.exec(String(why || '')) || /()Server returned (\d{3}|[45]XX)/i.exec(String(why || ''));
  if (!m) return { said: '', refused: false };
  const host = m[1] ? m[1].replace(/^https?:\/\//, '') : '', status = /^\d{3}$/.test(m[2]) ? Number(m[2]) : /410|Gone/i.test(m[0]) ? 410 : 0;
  const where = /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host) ? 'the relay' : host;
  return { said: `${status || m[2]}${where ? ` from ${where}` : ''}`, refused: [403, 404, 410].includes(status) || m[2].toUpperCase() === '4XX' }; // (4XX: ffmpeg's word for a 410 and the like)
}
