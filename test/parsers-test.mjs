// Unit checks for the IPTV playlist and guide parsers, captions, pairing
// codes and the live/quality ffmpeg options. Usage: node test/parsers-test.mjs
import fs from 'node:fs';
import { parseM3u, xmltvParser, setResume, isStreamList, linkKind, streamName } from '../lib/iptv.js';
import { parseVtt } from '../public/captions.js';
import { buildArgs, feedArgs, limitsFor, MIX_DOWN } from '../lib/ffmpeg-args.js';
import * as pairing from '../lib/pairing.js';
import * as remote from '../lib/remote.js';
import { friendAllowed } from '../lib/friends.js';
import { publicUrl } from '../lib/config.js';
import { expired, IDLE_MS } from '../lib/auth.js';

let failed = 0;
const check = (cond, msg) => { console.log((cond ? 'ok   ' : 'FAIL ') + msg); if (!cond) failed++; };

// M3U
{
  const m = parseM3u(`﻿#EXTM3U x-tvg-url="http://g.test/epg.xml.gz"
#EXTINF:-1 tvg-id="a.us" tvg-logo="http://l.test/a.png" group-title="News",Channel A, HD
http://p.test/live/u/p/1.ts
#EXTINF:-1 tvg-id="" group-title="Kids",Channel B
#EXTGRP:Cartoons
http://p.test/live/u/p/2.m3u8
#EXTINF:-1 group-title="Films",Some Film (2020)
http://p.test/movie/u/p/77.mkv
http://p.test/bare/stream
`);
  check(m.guide === 'http://g.test/epg.xml.gz', 'm3u: guide link from the header');
  check(m.live.length === 3 && m.vod.length === 1, `m3u: 3 channels + 1 film (${m.live.length} + ${m.vod.length})`);
  check(m.live[0].name === 'Channel A, HD' && m.live[0].epg === 'a.us' && m.live[0].group === 'News', 'm3u: name after the last comma, tvg-id, group');
  check(m.live[1].group === 'Cartoons', 'm3u: #EXTGRP overrides group-title');
  check(m.vod[0].ext === 'mkv', 'm3u: film keeps its extension');
  check(m.live[0].id !== m.live[1].id && /^[\w-]+$/.test(m.live[0].id), 'm3u: stable url-safe ids');
  const pub = parseM3u('#EXTM3U\n#EXTINF:-1 group-title="News;Business",2GB (1080p)\nhttp://x.test/a.m3u8\n#EXTINF:-1 group-title="News",Foo [Not 24/7]\nhttp://x.test/b.m3u8\n#EXTINF:-1 group-title="Kids",Bar (576p) [Geo-blocked]\nhttp://x.test/c.m3u8\n');
  check(pub.live.length === 1 && pub.live[0].name === '2GB' && pub.live[0].groups.join() === 'News,Business', 'm3u: public lists: a channel shows under each of its categories, part-time and geo-blocked ones are left out, "(1080p)" is dropped');
  const odd = parseM3u('#EXTM3U\n#EXTINF:-1,Local\n/config/tesflix.json\n#EXTINF:-1,File\nfile:///etc/passwd\n#EXTINF:-1,Good\nhttps://x.test/a.m3u8\n');
  check(odd.live.length === 1 && odd.live[0].name === 'Good', 'm3u: only http and https links become channels');
  let threw = false; try { parseM3u('<html>nope'); } catch { threw = true; }
  check(threw, 'm3u: rejects something that isn’t a playlist');
  {
    // A channel may ask to be fetched with a Referer or as a named browser, on its own line or the one after.
    const { headerObj } = await import('../lib/iptv.js');
    const h = parseM3u('#EXTM3U\n#EXTINF:-1 tvg-id="a" http-referrer="https://site.test" http-user-agent="Mozilla/5.0 (X11)",One\n#EXTVLCOPT:http-referrer=https://other.test\nhttps://x.test/1.m3u8\n'
      + '#EXTINF:-1,Two\n#EXTVLCOPT:http-user-agent=Player/1.0\n#EXTVLCOPT:network-caching=1000\nhttps://x.test/2.m3u8\n#EXTINF:-1 http-referrer="bad\rvalue",Three\nhttps://x.test/3.m3u8\n');
    check(h.live[0].name === 'One' && h.live[0].headers === 'Referer: https://site.test\r\nUser-Agent: Mozilla/5.0 (X11)\r\n' && h.live[1].headers === 'User-Agent: Player/1.0\r\n' && !h.live[2].headers,
      'm3u: a channel’s Referer and browser name are kept (its own line wins over the line after), other options and a value with a line break in it are not');
    check(headerObj(h.live[0].headers).Referer === 'https://site.test' && headerObj(h.live[0].headers)['User-Agent'] === 'Mozilla/5.0 (X11)' && Object.keys(headerObj('')).length === 0, 'm3u: those headers as our own fetch takes them');
  }
  {
    // Live TV is one list for every provider a person has: joined here.
    const { joinChannels } = await import('../lib/sources.js');
    const A = { from: 'Home line', channels: [{ sk: 'a', id: 'live.1', name: 'News 24', at: 100 }, { sk: 'a', id: 'live.2', name: 'Sports One', at: 300 }] };
    const Bb = { from: 'Free list', channels: [{ sk: 'b', id: 'live.9', name: 'news 24', at: 200 }, { sk: 'b', id: 'live.8', name: 'Kids', at: 0 }] };
    const all = joinChannels([A, Bb], 'News');
    check(all.length === 4 && all[0].from === 'Home line' && all[2].from === 'Free list' && !('from' in all[1]) && !('from' in all[3]) && !('at' in all[0]),
      'live tv: every provider’s channels in one list, and a channel names its provider only where two share a name');
    check(joinChannels([A, Bb], ':recent').map(c => c.id).join() === 'live.2,live.9,live.1,live.8', 'live tv: Recent across providers is latest first');
    check(joinChannels([{ from: 'One', channels: [{ sk: 'a', id: 'live.1', name: 'Twice' }, { sk: 'a', id: 'live.2', name: 'Twice' }] }], 'x').every(c => !('from' in c)) && joinChannels([A, Bb], 'News', 3).length === 3,
      'live tv: two of one provider’s own channels with one name don’t name it, and the list has an end');
  }
  // One stream's own link is not a playlist of channels (pasted as one, it used to become channels called "index.m3u8").
  const sizes = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720\nhttps://cdn.test/720/index.m3u8\n';
  const pieces = '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nseg1.ts\n#EXTINF:6.0,\nhttps://cdn.test/seg2.ts\n';
  const chans = '#EXTM3U\n#EXTINF:-1 group-title="News",One\nhttps://x.test/a.m3u8\n';
  check(isStreamList(sizes) && isStreamList(pieces) && !isStreamList(chans), 'stream link: a list of picture sizes or of pieces is one stream, a list of channels is not');
  let code = ''; try { parseM3u(pieces); } catch (e) { code = e.code; }
  check(code === 'IS_STREAM', 'stream link: the playlist reader hands it back as a stream');
  const kind = (text, type = '') => linkKind({ type, bytes: Buffer.from(text) });
  check(kind(sizes) === 'stream' && kind(pieces) === 'stream' && kind(chans) === 'list', 'stream link: what a link gives decides, whichever box it was pasted in');
  check(kind('<!doctype html><title>Sign in</title>', 'text/html') === null && kind('', 'text/plain') === null && kind('#EXTM3U\n') === null, 'stream link: a web page, nothing, and an empty list are refused');
  const ts = Buffer.alloc(376); ts[0] = 0x47; ts[188] = 0x47;
  check(linkKind({ type: 'application/octet-stream', bytes: ts }) === 'stream' && linkKind({ type: '', bytes: Buffer.from([0x1f, 0x8b, 8]) }) === 'list', 'stream link: a channel sent as MPEG-TS is a stream, a zipped file is a playlist');
  check(streamName('https://www.cam.test/live/index.m3u8?token=abc', '') === 'cam.test' && streamName('https://cam.test/x', '  Harbor  ') === 'Harbor', 'stream link: named as given, else by where it comes from (never by its link, which can carry a password)');
}

// XMLTV, fed in awkward chunks like a download
{
  const now = Date.UTC(2026, 10, 27, 12, 0, 0);
  const xml = `<?xml version="1.0"?><tv>
<programme start="20261127113000 +0000" stop="20261127123000 +0000" channel="a.us"><title lang="en">News &amp; Views</title></programme>
<programme start="20261127073000 -0500" stop="20261127080000 -0500" channel="a.us"><title><![CDATA[Weather]]></title></programme>
<programme start="20261126080000 +0000" stop="20261126090000 +0000" channel="a.us"><title>Yesterday</title></programme>
<programme start="20261127113000 +0000" stop="20261127123000 +0000" channel="zz"><title>Not ours</title></programme></tv>`;
  const p = xmltvParser(new Set(['a.us']), { now });
  for (let i = 0; i < xml.length; i += 37) p.take(xml.slice(i, i + 37));
  const list = p.done().get('a.us') || [];
  check(list.length === 2, `xmltv: keeps the 2 programmes in the window for wanted channels (${list.length})`);
  check(list[0] && list[0].title === 'News & Views' && list[0].start === Date.UTC(2026, 10, 27, 11, 30), 'xmltv: entities decoded, UTC time');
  check(list[1] && list[1].title === 'Weather' && list[1].start === Date.UTC(2026, 10, 27, 12, 30), 'xmltv: CDATA and -0500 offset');
  // What the guide says under a name, where the file has it: season and episode (xmltv_ns counts from 0; or on-screen
  // S05E12), and a first airing.
  const p2 = xmltvParser(new Set(['b.us']), { now });
  p2.take(`<tv><programme start="20261127113000 +0000" stop="20261127120000 +0000" channel="b.us"><title>A</title><episode-num system="dd_progid">EP1</episode-num><episode-num system="xmltv_ns">4.11.0/1</episode-num><new /></programme>
<programme start="20261127120000 +0000" stop="20261127123000 +0000" channel="b.us"><title>B</title><episode-num system="onscreen">S02E03</episode-num></programme>
<programme start="20261127123000 +0000" stop="20261127130000 +0000" channel="b.us"><title>C</title><episode-num system="xmltv_ns">.7.</episode-num></programme>
<programme start="20261127130000 +0000" stop="20261127133000 +0000" channel="b.us"><title>D</title></programme></tv>`);
  const said2 = (p2.done().get('b.us') || []).map(q => [q.title, q.season, q.episode, q.premiere].filter(v => v !== undefined).join(' ')).join(' | ');
  check(said2 === 'A 5 12 true | B 2 3 | C 8 | D', `xmltv: season and episode, a first airing, where the guide has them (${said2})`);
  // A playing channel's programme, from that same guide list (lib/iptv.js guideAt), and from Xtream's short guide.
  const { guideAt } = await import('../lib/iptv.js');
  const on = guideAt(list, now), last = guideAt(list, Date.UTC(2026, 10, 27, 12, 45));
  check(on && on.title === 'News & Views' && on.prog.b === Date.UTC(2026, 10, 27, 11, 30) && on.prog.e === Date.UTC(2026, 10, 27, 12, 30)
    && on.next && on.next.t === 'Weather' && on.next.b === Date.UTC(2026, 10, 27, 12, 30) && on.next.e === Date.UTC(2026, 10, 27, 13, 0)
    && last && last.title === 'Weather' && last.next === null && guideAt(list, Date.UTC(2026, 10, 27, 14, 0)) === null && guideAt(null, now) === null && guideAt([], now) === null,
    'iptv guide: what is on at a moment, its times and what follows; nothing outside the guide');
  const S = 1796600000000, xt = [{ start: S, stop: S + 1800e3, title: 'Early' }, { start: S + 1800e3, stop: NaN, title: 'Late' }];
  const x = guideAt(xt, S + 60e3);
  check(x && x.title === 'Early' && x.next.t === 'Late' && x.next.b === S + 1800e3 && !('e' in x.next) && guideAt([{ start: S, stop: S, title: 'Zero' }], S) === null,
    'iptv guide: a next programme with no end has none, and a programme with no length is nothing');
}
{
  // A channel with no guide (a person's own stream links) answers nothing, and the player isn't told to ask again.
  const os = await import('node:os'), path = await import('node:path'), { settings } = await import('../lib/config.js');
  const iptv = await import('../lib/iptv.js'), was = settings.configDir;
  settings.configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tesflix-guide-'));
  const src = { id: 'guidetest', kind: 'streams', streams: [{ id: 's1', name: 'Cam', url: 'https://x.test/a.m3u8' }] };
  check(await iptv.programmeAt(src, 's1', Date.now()) === null && await iptv.programmeAt(src, 'nope', Date.now()) === null, 'iptv guide: a channel without a guide, or not in the lineup, has no programme');
  iptv.forget(src); fs.rmSync(settings.configDir, { recursive: true, force: true }); settings.configDir = was;
}

// WebVTT
{
  const cues = parseVtt(`WEBVTT

1
00:00:01.000 --> 00:00:02.500 align:center
<i>Hello</i> <c.yellow>there</c>

00:01:05.250 --> 00:01:07.000
Two
lines
`);
  check(cues.length === 2 && cues[0].start === 1 && cues[0].end === 2.5, 'vtt: cue times and settings ignored');
  check(cues[0].text.includes('\u0001i\u0002Hello') && !cues[0].text.includes('<c'), 'vtt: keeps italics, drops class tags');
  check(cues[1].start === 65.25 && cues[1].text === 'Two\nlines', 'vtt: minutes and multi-line cues');
  // (YouTube writes character references into its cues: "expectancy&nbsp;" was drawn as written, 2026-12-15)
  const ent = parseVtt('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nlife expectancy&nbsp;crashes &amp; Tom&#39;s &quot;x&quot; &#x2014; &amp;lt; &bogus; AT&T &#0;\n')[0].text;
  check(ent === 'life expectancy crashes & Tom\'s "x" — &lt; &bogus; AT&T', 'vtt: character references become their characters, once; an unknown one and a bare & stay; a void one goes');
}

// Quality and live ffmpeg options
{
  const l = limitsFor(720, { maxHeight: 1080, maxKbps: 6000 });
  check(l.maxHeight === 720 && l.maxKbps === 3500, 'quality 720: 720p at 3.5 Mb/s');
  const l2 = limitsFor(1080, { maxHeight: 720, maxKbps: 3000 });
  check(l2.maxHeight === 720 && l2.maxKbps === 3000, 'quality never exceeds the server’s own limits');
  check(limitsFor(0, { maxHeight: 1080, maxKbps: 6000 }).maxHeight === 1080, 'no quality asked: server default');
  const a = buildArgs({ input: 'http://p.test/live/1.ts', live: true, start: 120, deinterlace: true });
  const s = a.join(' ');
  check(!s.includes('-ss ') && s.includes('-output_ts_offset 120.000') && s.includes('-avoid_negative_ts disabled') && !s.includes('-copyts'), 'live: no seek, clock offset to the requested time');
  check(s.includes('-reconnect_streamed 1') && s.includes('yadif'), 'live: reconnects and deinterlaces');
  // Speed: the sound is stretched and re-timed; never for a live channel, and only the speeds on offer.
  const af = (o) => { const x = buildArgs({ input: 'http://p.test/a.mp4', copyVideo: true, ...o }); const i = x.indexOf('-af'); return i < 0 ? '' : x[i + 1]; };
  const st = 'atempo=1.5,asetpts=STARTPTS+(PTS-STARTPTS)*1.5';
  check(af({ speed: 1.5 }) === `${MIX_DOWN},${st}` && af({}) === MIX_DOWN && af({ speed: 1 }) === MIX_DOWN && af({ speed: 7 }) === MIX_DOWN && af({ speed: '1.5;x' }) === MIX_DOWN && af({ speed: 1.5, live: true }) === MIX_DOWN, 'a speed stretches the sound after its mix-down (never live, never a speed not on offer)');
  // Surround mixed down to stereo at its own level (lib/ffmpeg-args.js MIX_DOWN): in place of the bare -ac 2 that scaled it down,
  // for a film, a channel, music and a multi-view tile's feed; -ar 48000 kept.
  const mixed = (x) => { const i = x.indexOf('-af'); return i >= 0 && x[i + 1].includes(MIX_DOWN.replace(/^aresample=/, '')) && !x.includes('-ac') && x[x.indexOf('-ar') + 1] === '48000' && i < x.indexOf('-ar'); };
  const film = buildArgs({ input: 'http://p.test/a.mkv', start: 30 }), chan = buildArgs({ input: 'http://p.test/live.ts', live: true, deinterlace: true }), song = buildArgs({ input: 'http://p.test/song.flac', audioOnly: true });
  const feed = feedArgs({ input: 'http://p.test/a.mkv', w: 960, h: 540 }), faf = feed[feed.indexOf('-af') + 1];
  check(/^aresample=rematrix_maxval=10,aformat=channel_layouts=stereo,alimiter=limit=0\.9:.*latency=1/.test(MIX_DOWN) && mixed(film) && mixed(chan) && mixed(song) && mixed(feed),
    'mix-down: a film, a live channel, music and a tile’s feed each mix down unscaled, with the limiter, and no bare -ac 2');
  check(faf === `aresample=async=1000:first_pts=0:${MIX_DOWN.replace(/^aresample=/, '')}` && feed.indexOf('-af') > feed.indexOf('pipe:1') && !feedArgs({ input: 'http://p.test/a.mkv', w: 960, h: 540, sound: false }).includes('-af'),
    `mix-down: a tile's sound keeps its resampler's job (gaps filled by their times, from 0) in the same one (${faf.slice(0, 60)}…)`);
  // A live stream from further back: so many of its pieces before ffmpeg's own start (three from the end).
  const lb = (o) => { const x = buildArgs({ input: 'http://p.test/live.m3u8', inputHls: true, live: true, ...o }); const i = x.indexOf('-live_start_index'); return i < 0 ? '' : x[i + 1]; };
  check(lb({ liveBack: 120 }) === '-123' && lb({}) === '' && lb({ liveBack: 120, live: false }) === '', 'live: a stream can be started so many pieces behind live');
  let refused = false; try { buildArgs({ input: '/config/tesflix.json' }); } catch (e) { refused = e.status === 400; }
  check(refused && s.includes('-protocol_whitelist http,https,tcp,tls,crypto,data,httpproxy'), 'ffmpeg: only web links, and only web protocols while reading them');
  const v = buildArgs({ input: 'http://p.test/movie.mkv', start: 30, copyVideo: true }).join(' ');
  check(v.includes('-ss 30.000') && v.includes('-copyts') && !v.includes('-reconnect_streamed'), 'film: seeks and keeps absolute timestamps');
}

// Pairing codes
{
  const p = pairing.create();
  check(/^[A-HJ-NP-Z2-9]{8}$/.test(p.code) && p.pretty === `${p.code.slice(0, 4)}-${p.code.slice(4)}`, `pairing: 8 unambiguous characters (${p.pretty})`);
  check(pairing.get(p.pretty.toLowerCase()) !== null, 'pairing: code accepted with dash and in lower case');
  check(pairing.get('AAAA-AAAA') === null, 'pairing: unknown code rejected');
  for (let i = 0; i < 10; i++) pairing.miss('1.2.3.4');
  check(pairing.tooManyMisses('1.2.3.4') && !pairing.tooManyMisses('5.6.7.8'), 'pairing: 10 wrong codes lock that address out');
  pairing.resetMisses();
  for (let i = 0; i < 10; i++) pairing.miss(`2001:db8:1:2::${i + 1}`);
  check(pairing.tooManyMisses('2001:db8:1:2:aaaa::9') && !pairing.tooManyMisses('2001:db8:1:3::1') && pairing.networkOf('::ffff:1.2.3.4') === '1.2.3.4', 'pairing: an IPv6 home network counts as one address');
  pairing.resetMisses();
  for (let i = 0; i < 30; i++) pairing.miss(`10.9.${i}.1`);
  check(pairing.tooManyMisses('172.16.0.1'), 'pairing: wrong codes from many addresses slow everyone’s codes down');
  pairing.resetMisses();
  check(!pairing.tooManyMisses('172.16.0.1'), 'pairing: and that passes');
}

// IPTV keeps where a title was left and how long it is, so a part-watched card can show its bar.
{
  const src = {};
  setResume(src, 'vod.7', 600, 5400);
  check(src.resume['vod.7'] === 600 && src.lengths['vod.7'] === 5400, 'iptv: a part-watched title keeps its place and its length');
  setResume(src, 'vod.7', 5380, 5400);
  check(!('vod.7' in src.resume) && !('vod.7' in src.lengths), 'iptv: finished, both are let go');
  setResume(src, 'vod.8', 900, 0);
  check(src.resume['vod.8'] === 900 && !('vod.8' in src.lengths), 'iptv: no length known, only the place');
}

// Finished (public/finished.js): under a tenth of a video left, but never under 30 s nor over 5 minutes; the length not known,
// never. The same rule for YouTube's and a Live TV provider's kept places, and for the player's own "go back to where it was?".
{
  const { finishedLeft, isFinished } = await import('../public/finished.js');
  check(finishedLeft(240) === 30 && finishedLeft(1200) === 120 && finishedLeft(2700) === 270 && finishedLeft(10800) === 300 && finishedLeft(300) === 30 && finishedLeft(3000) === 300,
    'finished: what may be left of 4 minutes is 30 s, of 20 minutes 2, of 45 minutes 4½, of 3 hours 5 (a tenth, within 30 s and 5 minutes)');
  check(isFinished(211, 240) && !isFinished(210, 240) && isFinished(1081, 1200) && !isFinished(1079, 1200) && isFinished(2431, 2700) && !isFinished(2429, 2700) && isFinished(10501, 10800) && !isFinished(10499, 10800),
    'finished: just inside what may be left is finished, just outside it is not (4 min, 20 min, 45 min, 3 h)');
  check(!isFinished(5000, 0) && !isFinished(5000, undefined) && !isFinished(5000, NaN) && isFinished(20, 20) && isFinished(0, 20) && isFinished(9999, 600),
    'finished: a length not known never is (as before); a video shorter than 30 s always is (nothing of it is gone back to); past the end is');
  const src = {}, { resumeOf } = await import('../lib/iptv.js');
  setResume(src, 'vod.1', 2400, 2700);
  setResume(src, 'vod.2', 2500, 2700);
  setResume(src, 'vod.3', 10200, 10800);
  check(src.resume['vod.1'] === 2400 && !('vod.2' in src.resume) && src.resume['vod.3'] === 10200, 'iptv: 5 minutes left of 45 is kept, 3⅓ is finished and let go; 10 minutes left of 3 hours is kept');
  src.resume['vod.4'] = 2500; src.lengths['vod.4'] = 2700; // (kept before the rule: 200 s from the end of 45 minutes)
  check(resumeOf(src, 'vod.4') === 0 && resumeOf(src, 'vod.1') === 2400 && resumeOf(src, 'vod.4', 6000) === 2500 && resumeOf(src, 'nope') === 0, 'iptv: a place kept before the rule that is inside it now counts as finished (by the kept length, or the one given)');
}
// YouTube's own history (lib/youtube.js): finished by the same rule, it leaves Continue watching and plays from the start.
{
  const os = await import('node:os'), path = await import('node:path'), { settings } = await import('../lib/config.js'), config = await import('../lib/config.js');
  const yt = await import('../lib/youtube.js'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tesflix-ytfin-'));
  // (Settings read from a folder made for this, which stays the settings folder: what is saved later in this file goes there
  // too, and it goes when the checks end.)
  settings.configDir = dir; config.load();
  process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });
  {
    config.get().youtube = { history: [] };
    const v = (id, duration) => ({ id, title: id, channel: 'c', duration });
    yt.recordProgress(v('a', 2700), 'stopped', 2400);  // 5 minutes left of 45: kept
    yt.recordProgress(v('b', 2700), 'stopped', 2500);  // 200 s left: finished
    yt.recordProgress(v('c', 240), 'stopped', 200);    // 40 s left of 4 minutes: kept
    yt.recordProgress(v('d', 240), 'stopped', 215);    // 25 s left: finished
    yt.recordProgress(v('e', 0), 'stopped', 5000);     // length not known: kept
    const ids = yt.continueList().map(x => x.id);
    check(ids.join() === 'e,c,a' && yt.resumeOf('a') === 2400 && yt.resumeOf('b') === 0 && yt.resumeOf('d') === 0 && yt.resumeOf('e') === 5000,
      `youtube: finished videos leave Continue watching and play from the start (${ids.join(',')})`);
    config.get().youtube.history.push({ id: 'old', title: 'old', channel: 'c', duration: 10800, t: 10600, at: 1 }); // (kept before the rule: 200 s from the end of 3 hours)
    check(!yt.continueList().some(x => x.id === 'old') && yt.resumeOf('old') === 0, 'youtube: a place kept before the rule that is inside it now is finished too');
  }
}

// Remote permissions and commands
{
  check(remote.remoteAllowed('GET', '/api/src/abc/section/1') && remote.remoteAllowed('GET', '/api/src/abc/section/1/rows') && remote.remoteAllowed('POST', '/api/src/abc/watched') && remote.remoteAllowed('GET', '/api/src/tv/live/channels'), 'remote: may browse and mark watched');
  check(!['/api/src/x/imgX', '/api/src/x/homeanything', '/api/src/x/searchXYZ', '/api/src/x/live/groupsZ', '/api/src/x/section/1/2/3', '/api/src/x/children/1/2', '/api/remote/anything', '/api/yt/feed/history', '/api/yt/status', '/api/sources', '/api/src/x/item/1', '/api/src/x/home/', '/API/src/x/home'].some(p => remote.remoteAllowed('GET', p))
    && !remote.remoteAllowed('POST', '/api/src/abc/live/fav') && !remote.remoteAllowed('HEAD', '/api/src/abc/home') && !remote.remoteAllowed('POST', '/api/src/abc/home'), 'remote: whole paths only (a look-alike, a deeper path, another method, a title’s item, starring from the phone: refused)');
  check(!remote.remoteAllowed('GET', '/api/stream/abc/1') && !remote.remoteAllowed('POST', '/api/sources/abc/remove') && !remote.remoteAllowed('GET', '/api/diag') && !remote.remoteAllowed('GET', '/api/src/abc/subs/1/2'), 'remote: no streams, settings or source changes');
  const bad = (b) => { try { remote.command('nobody-here-123', b); return false; } catch (e) { return e.status === 400; } };
  check(bad({ type: 'bright', pct: 20 }) && bad({ type: 'nav', hash: '#/settings' }) && bad({ type: 'seek', t: -5 }) && bad({ type: 'rm -rf' }), 'remote: brightness, settings and junk commands refused');
  let offline = false;
  try { remote.command('nobody-here-123', { type: 'toggle' }); } catch (e) { offline = e.code === 'CAR_OFFLINE'; }
  check(offline, 'remote: a valid command to a car that isn’t open says so');
  let chanOk = false; try { remote.command('nobody-here-123', { type: 'chan', d: -1 }); } catch (e) { chanOk = e.code === 'CAR_OFFLINE'; }
  check(chanOk && bad({ type: 'chan', d: 5 }) && bad({ type: 'chan' }), 'remote: channel up and down is one step either way, nothing else');

  // Up Next: add, refuse duplicates and foreign artwork, reorder, take the next one.
  const car = 'queue-test-car-1';
  const add = (id, extra = {}) => remote.queueOp(car, null, { op: 'add', sk: 'plex', id, title: `T${id}`, thumb: `/api/src/plex/img?p=%2F${id}`, ...extra });
  add('1'); add('2'); add('3');
  let dup = false; try { add('2'); } catch (e) { dup = e.code === 'QUEUED'; }
  let foreign = false; try { add('9', { thumb: 'https://evil.example/x.png' }); } catch (e) { foreign = e.status === 400; }
  check(remote.queueOf(car).map(q => q.id).join() === '1,2,3' && dup && foreign, 'queue: adds in order, refuses duplicates and outside artwork');
  const q3 = remote.queueOf(car)[2].qid;
  remote.queueOp(car, null, { op: 'move', qid: q3, to: 0 });
  const first = remote.queueNext(car);
  check(first && first.id === '3' && remote.queueOf(car).map(q => q.id).join() === '1,2', 'queue: reorders and plays the first item next');
  remote.queueOp(car, null, { op: 'clear' });
  check(remote.queueNext(car) === null, 'queue: empty means nothing next');

  // A car's id belongs to the account that first used it.
  const mine = 'claim-test-car-1';
  const owner = { role: 'owner', uid: 'owner', profile: null }, friend = { role: 'friend', uid: '42', profile: null };
  remote.claimCar(mine, owner);
  let refused = false; try { remote.claimCar(mine, friend); } catch (e) { refused = e.status === 403 && e.code === 'NOT_YOUR_CAR'; }
  let again = true; try { remote.claimCar(mine, { ...owner, profile: 'kid' }); } catch { again = false; }
  check(refused && again && remote.carWhoOf(mine).profile === 'kid', 'car id: another account is refused; the same account (any profile) is not');
}

// Sign-ins end after 90 days without use, or a year in any case
{
  const day = 24 * 3600e3, now = Date.UTC(2027, 0, 1);
  check(IDLE_MS === 90 * day && !expired({ id: 'a', created: now - 200 * day, seen: now - 89 * day }, now) && expired({ id: 'b', created: now - 200 * day, seen: now - 91 * day }, now), 'sign-in: used within 90 days stays, unused for 91 ends');
  check(expired({ id: 'c', created: now - 366 * day, seen: now - day }, now) && !expired({ id: 'd', created: now - day }, now), 'sign-in: a year old ends even if used; a new one never used yet stays');
}

// PUBLIC_URL, however it's typed
{
  const same = ['https://tesflix.example.com', 'tesflix.example.com', ' tesflix.example.com/ ', 'https://tesflix.example.com/', 'HTTPS://TesFlix.Example.com/#/settings', 'tesflix.example.com/remote.html?x=1'];
  check(same.every(v => publicUrl(v) === 'https://tesflix.example.com'), `PUBLIC_URL: https:// is added, and a slash or page after it is dropped (${same.map(publicUrl).filter(v => v !== 'https://tesflix.example.com').join(', ') || 'all the same'})`);
  check(publicUrl('http://192.168.1.20:8770') === 'http://192.168.1.20:8770' && publicUrl('tesflix.example.com:8443') === 'https://tesflix.example.com:8443', 'PUBLIC_URL: http:// and a port are kept as typed');
  check(publicUrl('ftp://x.example.com') === '' && publicUrl('not an address') === '' && publicUrl('') === '', 'PUBLIC_URL: anything else is ignored');
}

// What a friend may call
{
  const yes = [['GET', '/api/session'], ['POST', '/api/logout'], ['GET', '/api/sources'], ['GET', '/api/src/plex/home'], ['POST', '/api/src/plex/watched'], ['GET', '/api/stream/plex/101'],
    ['POST', '/api/yt/signin'], ['GET', '/api/yt/feed/home'], ['POST', '/api/car/state'], ['GET', '/api/remote/session'], ['POST', '/api/profiles/switch'], ['GET', '/api/avatar']];
  const no = [['GET', '/api/access'], ['POST', '/api/access/allow'], ['GET', '/api/friends'], ['POST', '/api/friends/1'], ['GET', '/api/diag'], ['GET', '/api/diag/encoders'],
    ['GET', '/api/games'], ['POST', '/api/games/link'], ['POST', '/api/games/pc/window'], ['POST', '/api/sources/plex/remove'], ['POST', '/api/sources/x/libraries'], ['POST', '/api/pair/ABCD2345/xtream'], ['GET', '/api/sources/youtube/libraries'], ['POST', '/api/sources/plex-abc/remove'], ['POST', '/api/sources/spotify/remove'],
    ['GET', '/api/stream/test'], ['POST', '/api/plex/link'], ['POST', '/api/sources/youtube/remove'], ['DELETE', '/api/src/plex/home'], ['GET', '/api/sessionx'], ['GET', '/api/telemetry']];
  {
    const { cutList, pickVariant } = await import('../lib/twitch.js');
    const list = '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-MAP:URI="init-0.mp4"\n#EXTINF:10.000,\n0.mp4\n#EXTINF:10.000,\n1.mp4\n#EXTINF:10.000,\n2.mp4\n#EXT-X-ENDLIST\n';
    const cut = cutList(list, 'https://x.test/a/list.m3u8', 15);
    check(cut.start === 10 && cut.text.includes('URI="https://x.test/a/init-0.mp4"') && cut.text.includes('https://x.test/a/1.mp4') && !cut.text.includes('/0.mp4') && cut.text.trim().endsWith('#EXT-X-ENDLIST'), 'twitch: a past broadcast’s list is cut to start at the piece holding the time asked');
    const vers = '#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,CODECS="avc1.64002A,mp4a.40.2"\nhttps://a/1080\n#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720,CODECS="avc1.4D401F,mp4a.40.2"\nhttps://a/720\n#EXT-X-STREAM-INF:BANDWIDTH=160000,CODECS="mp4a.40.2"\nhttps://a/audio\n';
    check(pickVariant(vers, 1080).url === 'https://a/1080' && pickVariant(vers, 720).url === 'https://a/720' && pickVariant(vers, 360).url === 'https://a/720', 'twitch: the tallest version that fits is picked, never the sound-only one');
  }
  {
    const { depacketizer, padReport, rumbleReport } = await import('../lib/games/tc-xcloud.mjs');
    // H.264 over RTP back into frames: a small unit, a unit split over two packets, and a frame with a packet missing.
    const got = [];
    const d = depacketizer((au, lost, stamp) => got.push({ hex: au.toString('hex'), lost, stamp }));
    d(1, 100, false, Buffer.from([0x67, 1, 2]));
    d(2, 100, false, Buffer.from([0x7c, 0x85, 9, 9]));      // FU-A start of an IDR slice (type 5)
    d(3, 100, true, Buffer.from([0x7c, 0x45, 8]));           // …and its end
    d(4, 200, true, Buffer.from([0x41, 7]));                 // a whole frame in one packet
    d(6, 300, true, Buffer.from([0x41, 6]));                 // (packet 5 never came)
    check(got.length === 3 && got[0].hex === '00000001670102' + '0000000165' + '0909' + '08' && !got[0].lost && got[1].hex === '000000014107' && got[2].lost === true, `xbox: H.264 packets become whole frames, and a gap is flagged (${JSON.stringify(got)})`);
    // The car's pad (PlayStation layout) as the service's report: Cross is A, Options is Menu, sticks' up is positive, triggers 16-bit.
    const p = Buffer.alloc(16); p.writeUInt32LE(1 | 1 << 12, 0); p[4] = 255; p.writeInt16LE(32767, 6); p.writeInt16LE(-32767, 8);
    check(padReport(p).toString('hex') === '001400ff7fff7f00000000ffff00000000000001000000' && padReport(p, 2).readUInt16LE(1) === 0x16, 'xbox: the controller report (buttons, sticks, triggers, and the mark that it is a controller)');
    // A console (Remote Play) is sent the controller as Microsoft's own page sends it: one press of A, byte for byte.
    const a = Buffer.alloc(16); a.writeUInt32LE(1, 0);
    check(padReport(a, 0, true).toString('hex') === '0010000000000000000000000000000010000000000000', 'xbox: the controller report a console takes');
    // Vibration, as a console sent it (a stop), and one with both motors on for 0.3 s twice over.
    const stop = rumbleReport(Buffer.from('8000000000000000f6090000eb', 'hex')), on = rumbleReport(Buffer.from('8000000064320000' + '2c01' + '0000' + '01', 'hex'));
    check(stop && stop.l === 0 && stop.r === 0 && on && on.l === 255 && on.r === 128 && on.ms === 600 && rumbleReport(Buffer.from('10003804000080070000', 'hex')) === null && rumbleReport(Buffer.alloc(3)) === null, `xbox: a vibration report is read (${JSON.stringify([stop, on])})`);
    // The triggers' motors (the next two bytes, in percent) come through too.
    const trig = rumbleReport(Buffer.from('8000000000001464' + 'c800' + '0000' + '00', 'hex'));
    check(trig && trig.l === 0 && trig.r === 0 && trig.lt === 51 && trig.rt === 255 && trig.ms === 200 && stop.lt === 0 && stop.rt === 0 && on.lt === 0, `xbox: the triggers' vibration is read (${JSON.stringify(trig)})`);
    // GeForce NOW's vibration (public/gfn-stream.js): asked for with type 13 and 1, and read back from the input channel.
    const { hapticsPacket, hapticsReport } = await import('../public/gfn-stream.js');
    const hx = (ab) => Buffer.from(ab).toString('hex');
    const v2 = hapticsPacket(2, 0), v3 = hapticsPacket(3, 258);
    check(hx(v2) === '0d0000000100' && hx(v3) === '23' + '0000000000000102' + '22' + '0d0000000100', `gfn: the ask for vibration, bare (version 2) and in its wrapper (3): ${hx(v2)} ${hx(v3)}`);
    const u16 = (...v) => Buffer.concat(v.map(n => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; }));
    const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
    const bare = Buffer.concat([u16(267), u16(1, 6), u16(0, 65535, 32896)]);
    const r1 = hapticsReport(bare);
    check(r1 && r1.l === 255 && r1.r === 128 && r1.ms === 1000, `gfn: a bare vibration message (left the strong motor; no length given: 1 s, renewed by the next) ${JSON.stringify(r1)}`);
    const timed = Buffer.concat([Buffer.from([0x23]), Buffer.alloc(8, 7), Buffer.from([0x22]), u32(267), u16(2, 8), u16(0, 257, 514, 250)]);
    const r2 = hapticsReport(timed);
    check(r2 && r2.l === 1 && r2.r === 2 && r2.ms === 250, `gfn: one in the time wrapper, with how long it lasts ${JSON.stringify(r2)}`);
    const two = Buffer.concat([u16(267), u16(1, 12), u16(0, 100 * 257, 0), u16(1, 65535, 65535)]);
    const r3 = hapticsReport(two), other = hapticsReport(Buffer.concat([u16(267), u16(1, 6), u16(1, 65535, 65535)]));
    check(r3 && r3.l === 100 && r3.r === 0 && other === false, 'gfn: only the first controller’s vibration is played; another’s is understood and left');
    const zero = hapticsReport(Buffer.concat([u16(267), u16(1, 6), u16(0, 0, 0)]));
    check(zero && zero.l === 0 && zero.r === 0, 'gfn: zeros stop it');
    const notOurs = [Buffer.from([2, 0, 0, 0]), Buffer.from([0x0e, 0x02, 3, 0]), Buffer.concat([u16(267), u16(3, 6), u16(0, 1, 1)]), Buffer.concat([u16(267), u16(1, 6), u16(0)]), Buffer.from([0x22, 1, 2, 3, 4, 5]), Buffer.from([0x23, 1, 2]), Buffer.alloc(0)];
    check(notOurs.every(b => hapticsReport(b) === null) && hapticsReport(new Uint8Array(bare).buffer).l === 255, 'gfn: anything else is not understood (and goes to the session’s log); an ArrayBuffer reads as bytes do');
    const { frameTimesBody, gamepadState, sameGamepad, unreliableReport, readInputReport, messageReply, screenSize } = await import('../lib/games/tc-xcloud.mjs');
    // Each frame's times go to the cloud in tenths of a millisecond: key, first packet, whole, decoded, shown, sent, now.
    const times = frameTimesBody([{ key: 2 ** 32 + 5, first: 100.04, whole: 101.5, decoded: 101.5, shown: 101.5 }], 102, 102.36);
    check(times.toString('hex') === '01' + '05000000' + 'e8030000' + 'f7030000' + 'f7030000' + 'f7030000' + 'fc030000' + '00040000', `xbox: a frame's times, in tenths of a millisecond (${times.toString('hex')})`);
    // The newer input: a button's presses and releases are counted, and the report is the size Microsoft's player makes.
    const down = Buffer.alloc(16); down.writeUInt32LE(1, 0); down[4] = 255; down.writeInt16LE(-2000, 8);
    const g1 = gamepadState(null, down), g2 = gamepadState(g1, Buffer.alloc(16)), g3 = gamepadState(g2, Buffer.alloc(16));
    check(g1.counts[12] === 1 && g2.counts[12] === 2 && g1.ly === 2000 && g1.lt === 65535 && !sameGamepad(g1, g2) && sameGamepad(g2, g3), 'xbox: the newer input counts each press and release of a button');
    const r10 = unreliableReport(10, 7, 3, g1, 1.5);
    check(r10.length === 61 && unreliableReport(9, 7, 3, g1, 1.5).length === 60 && unreliableReport(10, 7, 3, null, 1.5).length === 24 && r10.readUInt16LE(0) === 512 && r10.readUInt32LE(2) === 7 && r10.readUInt32LE(14) === 3 && r10[18] === 1 && r10[20 + 12] === 1 && r10.readUInt16LE(36) === 65535 && r10.readUInt32LE(52) === 1, `xbox: a report of the newer input (${r10.toString('hex')})`);
    const size = readInputReport(Buffer.from('10003804000080070000', 'hex')), ack = readInputReport(Buffer.from('000409000000', 'hex'));
    check(size && size.height === 1080 && size.width === 1920 && ack && ack.frameId === 9 && readInputReport(Buffer.from('1000', 'hex')) === null && readInputReport(null) === null, 'xbox: the cloud saying its screen size, and which input frame it has');
    // The message channel is answered as Microsoft's player answers it.
    const ans = (type, target) => messageReply({ type, id: 'x', target });
    check(ans('Message', '/streaming/properties/titleinfo') === null && ans('Message', '/streaming/systemUi/messages/ShowAdditionalContextForGame') === null && ans('Message', '/streaming/elsewhere').type === 'Unhandled' && ans('TransactionStart', '/streaming/elsewhere').type === 'Unhandled'
      && ans('TransactionStart', '/streaming/systemUi/messages/ShowMessageDialog').type === 'ReceiverCancel' && ans('TransactionStart', '/streaming/sessionLifetimeManagement/serverInitiatedDisconnect').type === 'TransactionComplete' && messageReply({ type: 'HandshakeAck', id: 'x' }) === null && messageReply(null) === null, 'xbox: the message channel’s answers');
    const dims = screenSize(1920, 1080);
    check(dims.horizontal === 508 && dims.vertical === 285 && dims.preferredWidth === 1920 && dims.safeAreaBottom === 1080, `xbox: the picture's size in millimetres and pixels (${JSON.stringify(dims)})`);
    const { readConsoles, readLogin, consoleState, wakeTaken, readPresence, readConsoleNow } = await import('../lib/games/xbox.js');
    const there = readPresence({ state: 'Online', devices: [{ type: 'Scarlett', titles: [{ name: 'Home', placement: 'Background', state: 'Active' }, { name: 'A Game', placement: 'Full', state: 'Active' }] }, { type: 'WindowsOneCore', titles: [{ name: 'A PC Game', placement: 'Full', state: 'Active' }] }, { type: 'XboxOne', titles: [{ name: 'Home', placement: 'Full', state: 'Active' }] }] });
    const nowIs = (power, type) => readConsoleNow({ powerState: power, focusAppAumid: '' }, type, there);
    check(there.Scarlett === 'A Game' && !there.XboxOne && Object.keys(there).length === 1 && nowIs('On', 'Xbox Series X').state === 'playing' && nowIs('On', 'Xbox Series X').app === 'A Game' && nowIs('On', 'Xbox One').state === 'ready' && nowIs('ConnectedStandby', 'Xbox Series X').state === 'resting' && nowIs('ConnectedStandby', 'Xbox Series X').app === '' && readConsoleNow(null, 'Xbox').state === 'off' && Object.keys(readPresence(null)).length === 0, 'xbox: a console with a game of its own in front is Playing, and says which');
    check(wakeTaken({ status: { errorCode: 'OK' } }) && !wakeTaken({ errorCode: 'ErrorCallingWNS', errorMessage: 'Send command failed' }) && !wakeTaken(null) && !wakeTaken({}), 'xbox: a wake that reached the console, and one Xbox couldn’t deliver');
    const { readHistory, pickGame } = await import('../lib/games/xbox.js');
    const played = readHistory({ titles: [{ name: 'Old One', type: 'Game', devices: ['XboxOne'], titleHistory: { lastTimePlayed: '2026-01-01T00:00:00Z' }, images: [{ type: 'TitledHeroArt', url: 'http://img.test/old-titled' }] }, { name: 'PC Only', type: 'Game', devices: ['PC'], titleHistory: { lastTimePlayed: '2026-03-01T00:00:00Z' }, images: [{ type: 'SuperHeroArt', url: 'http://img.test/pc' }] }, { name: 'New One for Xbox Series X|S', type: 'Game', devices: ['PC', 'XboxSeries'], titleHistory: { lastTimePlayed: '2026-02-01T00:00:00Z' }, images: [{ type: 'Logo', url: 'http://img.test/new-logo' }, { type: 'SuperHeroArt', url: 'http://img.test/new' }] }, { name: 'An App', type: 'Application', devices: ['XboxSeries'], titleHistory: { lastTimePlayed: '2026-04-01T00:00:00Z' }, images: [{ type: 'SuperHeroArt', url: 'http://img.test/app' }] }, { name: 'Bad', type: 'Game', devices: ['XboxSeries'], titleHistory: { lastTimePlayed: '2026-05-01T00:00:00Z' }, images: [{ type: 'SuperHeroArt', url: 'javascript:alert(1)' }] }, null] });
    const onSeries = pickGame(played, 'Xbox Series X'), onOne = pickGame(played, 'Xbox One'), inFront = pickGame(played, 'Xbox Series X', 'Old One');
    check(played.length === 4 && played[0].name === 'Bad' && played[0].art === '' && onSeries && onSeries.name === 'New One' && onSeries.art === 'https://img.test/new?w=1280' && onSeries.logo === 'https://img.test/new-logo?w=480' && onOne && onOne.name === 'Old One' && onOne.art === 'https://img.test/old-titled?w=1280' && onOne.logo === '' && inFront && inFront.name === 'Old One' && pickGame(played, 'Xbox Series X', 'Not Listed') === null && pickGame(readHistory(null), 'Xbox One') === null, `xbox: a console’s panel takes the last game played on its kind, or the one in front (${JSON.stringify([onSeries && onSeries.name, onOne && onOne.name])})`);
    check(consoleState('On') === 'ready' && consoleState('ConnectedStandby') === 'resting' && consoleState('Off') === 'off' && consoleState('') === 'off' && consoleState(undefined) === 'off', 'xbox: a console’s power as Ready, Resting or Off');
    const list = readConsoles({ status: { errorCode: 'OK' }, result: [{ id: 'F400000000000001', name: 'Living room', consoleType: 'XboxSeriesX', powerState: 'On', consoleStreamingEnabled: true }, { id: 'F400000000000002', name: 'Den', consoleType: 'XboxOne', powerState: 'Off', consoleStreamingEnabled: false }, { id: '../x', name: 'bad' }, null] });
    check(list.length === 2 && list[0].name === 'Living room' && list[0].type === 'Xbox Series X' && list[0].remote === true && list[1].remote === false && list[1].type === 'Xbox One', `xbox: the account’s consoles, and which have remote features on (${JSON.stringify(list)})`);
    check(readConsoles({ result: [] }).length === 0 && readConsoles(null).length === 0 && readConsoles({ status: { errorCode: 'Unauthorized' } }).length === 0, 'xbox: no console and a refusal are an empty list');
    const login = readLogin({ gsToken: 't', durationInSeconds: 3600, offeringSettings: { regions: [{ name: 'A', baseUri: 'https://a.core.gssv-play-prodxhome.xboxlive.com', isDefault: true }, { name: 'B', baseUri: 'https://xboxlive.com.evil.test' }] } }, { id: 'xhome' });
    check(login && login.regions.length === 1 && login.regions[0].main && readLogin({}, { id: 'xhome' }) === null, 'xbox: a session is asked for only at an address of Xbox’s own');
  }
  {
    const { readPsnGames, readStoreArt, homeNetsIn } = await import('../lib/games/ps.js');
    const nets = homeNetsIn('{"url":"http://192.168.4.20:32400","b":"https://10-0-7-9.0a1b2c3d.plex.direct:32400","c":"http://8.8.8.8/x","d":"http://192.168.4.99","e":"version 172.16.5.1"}');
    check(nets.join() === '192.168.4.0/24,10.0.7.0/24' && homeNetsIn('').length === 0 && homeNetsIn(null).length === 0, `playstation: the home networks of the sources the server reaches, for the search for a console (${nets.join(' ')})`);
    const onIt = readPsnGames({ systemData: { installedTitles: { titles: [{ comment: 'Earlier', conceptId: '10000229', lastAccessDateTime: '2026-11-11T23:44:46.326Z' }, { comment: 'Latest', conceptId: '10000730', lastAccessDateTime: '2026-12-05T17:28:53.894Z' }, { comment: 'No id', conceptId: '../x', lastAccessDateTime: '2026-12-06T00:00:00Z' }, null] } } });
    const img = (role, n) => `{"role":"${role}","type":"IMAGE","url":"https://image.api.playstation.com/vulcan/${n}.png"}`;
    const full = readStoreArt(`x${img('BACKGROUND', 'bg')},${img('LOGO', 'logo')},${img('BACKGROUND', 'other')},${img('SIXTEEN_BY_NINE_BANNER', 'wide')}y`), wide = readStoreArt(`${img('LOGO', 'logo')},${img('SIXTEEN_BY_NINE_BANNER', 'wide')}`);
    check(onIt.length === 2 && onIt[0].name === 'Latest' && onIt[0].concept === '10000730' && readPsnGames(null).length === 0 && full.art.endsWith('/bg.png') && full.logo.endsWith('/logo.png') && wide.art.endsWith('/wide.png') && wide.logo === '' && readStoreArt('{"role":"BACKGROUND","type":"IMAGE","url":"https://elsewhere.test/a.png"}').art === '' && readStoreArt(null).art === '', `playstation: the game last opened on a console, and its pictures from the Store’s page (${JSON.stringify([onIt.map(g => g.name), full])})`);
    {
      const psMod = await import('../lib/games/ps.js'), whoMod = await import('../lib/who.js');
      const asFriend = (fn) => whoMod.run(whoMod.make('friend', '7', null), fn);
      let refused = false; try { asFriend(() => psMod.mustBeAllowed()); } catch (e) { refused = e.status === 403; }
      check(typeof psMod.PSN_FRIENDS === 'boolean' && psMod.allowed() === true && asFriend(() => psMod.allowed()) === psMod.PSN_FRIENDS && refused === !psMod.PSN_FRIENDS, `playstation: friends have PlayStation Network as the flag in the code says (PSN_FRIENDS is ${psMod.PSN_FRIENDS}); the owner always`);
    }
    const { readPsnConsoles } = await import('../lib/games/ps.js');
    const got = readPsnConsoles({ clients: [{ duid: '00000007004100AB' + 'cd'.repeat(24), device: { name: 'PS5 Pro', enabledFeatures: ['remotePlay', 'x'] } }, { duid: 'aa'.repeat(32), device: { name: 'Den' } }, { duid: '../x' }, null] });
    check(got.length === 2 && got[0].name === 'PS5 Pro' && got[0].remotePlay === true && got[0].id === got[0].id.toLowerCase() && got[1].remotePlay === false && readPsnConsoles(null).length === 0 && readPsnConsoles({ clients: [] }).length === 0, `playstation: the account’s consoles as Sony lists them (${JSON.stringify(got.map(x => [x.name, x.remotePlay]))})`);
  }
  check(friendAllowed('POST', '/api/twitch/signin') && friendAllowed('GET', '/api/twitch/signin') && friendAllowed('POST', '/api/twitch/signout'), 'friends: they sign in to their own Twitch');
  check(friendAllowed('GET', '/api/twitch/top') && friendAllowed('GET', '/api/twitch/channel/somebody') && friendAllowed('POST', '/api/twitch/enable') && !friendAllowed('POST', '/api/sources/twitch/remove'), 'friends: they watch Twitch and turn it on or off for themselves, through their own switch only');
  check(friendAllowed('POST', '/api/pins') && !friendAllowed('POST', '/api/pins/x'), 'friends: they keep their own dock pins');
  check(yes.every(([m, p]) => friendAllowed(m, p)), `friends: their Plex, YouTube, car remote and profiles (${yes.filter(([m, p]) => !friendAllowed(m, p)).map(x => x.join(' ')).join(', ') || 'all allowed'})`);
  check(no.every(([m, p]) => !friendAllowed(m, p)), `friends: no settings, sources, games, Access, Friends or Diagnostics (${no.filter(([m, p]) => friendAllowed(m, p)).map(x => x.join(' ')).join(', ') || 'all refused'})`);
  check(friendAllowed('GET', '/api/session', true) && friendAllowed('POST', '/api/logout', true) && !friendAllowed('GET', '/api/sources', true) && !friendAllowed('GET', '/api/src/plex/home', true), 'friends: someone waiting can only see their session and sign out');
}


// Notifications: a Discord webhook gets a card, ntfy plain text, anything else JSON.
{
  const notify = await import('../lib/notify.js');
  const n = { kind: 'friend', title: 'Someone wants to use TesFlix', message: 'Line one\nline two', link: 'https://t.example/#/settings/friends', fields: [['Who', '@everyone'], false, ['Empty', '']], icon: 'https://t.example/icon-192.png' };
  const d = JSON.parse(notify.build(new URL('https://discord.com/api/webhooks/1/abc?thread_id=9'), n).body);
  const e = d.embeds[0];
  check(d.username === 'TesFlix' && d.avatar_url === n.icon && e.title === n.title && e.description === 'Line one line two' && e.url === n.link && e.color === notify.KINDS.friend.color && e.fields.length === 1 && e.fields[0].value === '@everyone' && !('content' in d), 'notify: Discord gets a card with a title, text, link, color and fields');
  check(Array.isArray(d.allowed_mentions.parse) && d.allowed_mentions.parse.length === 0, 'notify: a name can’t ping anyone on Discord');
  check(notify.isDiscord(new URL('https://discordapp.com/api/v10/webhooks/1/abc')) && !notify.isDiscord(new URL('https://discord.com.evil.example/api/webhooks/1/abc')) && !notify.isDiscord(new URL('https://example.com/api/webhooks/1/abc')), 'notify: only Discord’s own address counts as Discord');
  const t = notify.build(new URL('https://ntfy.sh/topic'), { ...n, kind: 'codes' });
  check(t.headers.Title === n.title && t.headers.Click === n.link && t.headers.Priority === '4' && t.body === 'Line one line two (Who: @everyone)', 'notify: ntfy gets plain text with a title and link');
  const j = JSON.parse(notify.build(new URL('https://ha.example/api/webhook/x'), n).body);
  check(j.title === n.title && j.message.startsWith('Line one') && j.content.endsWith(n.link) && j.text.startsWith(n.title), 'notify: other services get JSON with text, content and message');
  process.env.NOTIFY_EVENTS = 'friend, Update, nonsense';
  check(notify.events().join() === 'friend,update' && notify.unknownEvents().join() === 'nonsense', 'notify: NOTIFY_EVENTS picks kinds and unknown ones are named');
  delete process.env.NOTIFY_EVENTS;
  check(notify.events().length === 5 && !notify.enabled() && notify.event({ kind: 'car', title: 'x' }) === false, 'notify: every kind by default, nothing sent without NOTIFY_URL');
  let hit = '';
  pairing.setOnLimit((w) => { hit += w; });
  for (let i = 0; i < 12; i++) pairing.miss('9.9.9.9');
  check(hit === 'network', 'notify: the tenth wrong code from a network is reported once');
  pairing.setOnLimit(() => {}); pairing.resetMisses();
  const { signInRefused } = await import('../lib/youtube.js');
  check(signInRefused('Failed to refresh access token: 400') && signInRefused('Authorization server returned an error') && !signInRefused('fetch failed') && !signInRefused('Failed to refresh access token: 503') && !signInRefused('Failed to get client ID: 500'), 'youtube: only Google refusing the sign-in ends it, not a failure to reach Google');
}
// Qualities (lib/ffmpeg-args.js): each its own height and rate, 1080p at the 8 Mb/s Plex needs to send 1080p; the owner's
// MAX_HEIGHT and MAX_VIDEO_KBPS cap only when set; H.264 level 5.1 above 1080p.
{
  const { limitsFor, kbpsFor, h264Level } = await import('../lib/ffmpeg-args.js');
  const none = { maxHeight: 0, maxKbps: 0 };
  const a = limitsFor(2160, none), b = limitsFor(1080, none), c = limitsFor(1440, { maxHeight: 1080, maxKbps: 0 }), d = limitsFor(2160, { maxHeight: 0, maxKbps: 10000 }), e = limitsFor(undefined, none);
  check(a.maxHeight === 2160 && a.maxKbps === 25000 && b.maxKbps === 8000 && c.maxHeight === 1080 && c.maxKbps === 8000 && d.maxKbps === 10000 && e.maxHeight === 1080,
    `qualities: 4K at 25 Mb/s, 1080p at 8 with no caps set; the owner's caps hold when set; nothing asked is 1080p (${JSON.stringify({ a, b, c, d, e })})`);
  check(kbpsFor(1080, {}) === 8000 && kbpsFor(800, {}) === 8000 && kbpsFor(1080, { maxKbps: 6000 }) === 6000 && h264Level(1080) === '4.1' && h264Level(2160) === '5.1', 'qualities: a picture between two takes the rate above; H.264 5.1 only above 1080p');
}
// Pull to refresh (lib/who.js fresh): set for a request that carries X-TC-Fresh, and for what it starts; not otherwise.
{
  const who = await import('../lib/who.js');
  const inside = await who.run(who.OWNER, async () => { await new Promise(r => setTimeout(r, 1)); return who.withValues({ x: 1 }, () => who.fresh()); }, { fresh: true });
  check(inside === true && who.run(who.OWNER, () => who.fresh()) === false && who.fresh() === false, 'pull to refresh: a refresh request passes over what services keep, through its awaits; others don\'t');
}
// YouTube: a Short goes on to a Short (pickShort), and a refreshed Home leads with what wasn't shown (unseenFirst).
{
  const { pickShort, unseenFirst } = await import('../lib/youtube.js');
  const s = pickShort(['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc'], 'aaaaaaaaaaa', ['bbbbbbbbbbb']);
  check(s && s.id === 'ccccccccccc' && s.short === true && pickShort(['aaaaaaaaaaa'], 'aaaaaaaaaaa') === null, 'youtube shorts: the next Short is one YouTube\'s Shorts would play, not this one or one just played; none, nothing');
  const v = (id) => ({ id }), r = unseenFirst({ items: ['a', 'b', 'c', 'd'].map(v), shorts: ['x', 'y'].map(v), next: 'n' }, ['a', 'c', 'x']);
  check(r.items.map(i => i.id).join('') === 'bdac' && r.shorts.map(i => i.id).join('') === 'yx' && r.next === 'n', 'youtube refresh: videos not shown lately come first, in YouTube\'s order; the rest after');
}
// YouTube's Autoplay (lib/youtube.js pickNext): YouTube's own pick, else the first it suggests; never a short, a live one,
// the video itself or one just played.
{
  const { pickNext } = await import('../lib/youtube.js');
  const lock = (id, extra = {}) => ({ lockupViewModel: { contentId: id, contentType: 'LOCKUP_CONTENT_TYPE_VIDEO', metadata: { lockupMetadataViewModel: { title: { content: 'T ' + id } } }, ...extra } });
  const ids = ['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc', 'ddddddddddd'];
  const raw = (auto) => ({ playerOverlays: auto ? { autoplay: { autoplayVideo: { clickTrackingParams: 'x', watchEndpoint: { videoId: auto } } } } : {},
    contents: { results: [lock('sssssssssss', { contentType: 'LOCKUP_CONTENT_TYPE_SHORT' }), lock('lllllllllll', { badge: 'BADGE_STYLE_TYPE_LIVE' }), ...ids.map(i => lock(i))] } });
  const pick = (r, skip) => (pickNext(r, 'aaaaaaaaaaa', skip) || {}).id;
  check(pick(raw('ccccccccccc')) === 'ccccccccccc', 'youtube autoplay: YouTube\'s own pick when it suggests one');
  check(pick(raw('')) === 'bbbbbbbbbbb', 'youtube autoplay: else the first suggestion, not a short, a live one or the video itself');
  check(pick(raw('ccccccccccc'), ['ccccccccccc', 'bbbbbbbbbbb']) === 'ddddddddddd', 'youtube autoplay: never one just played');
  check(pickNext({}, 'aaaaaaaaaaa') === null, 'youtube autoplay: nothing suggested, nothing offered');
}
// More like this (lib/youtube.js relatedOf): the videos beside one, from the first answer and from a further page; no Shorts, not
// the video itself, and the token for the page after.
{
  const { relatedOf } = await import('../lib/youtube.js');
  const lock = (id, type = 'VIDEO') => ({ lockupViewModel: { contentId: id, contentType: `LOCKUP_CONTENT_TYPE_${type}`, metadata: { lockupMetadataViewModel: { title: { content: 'T ' + id } } } } });
  const more = (t) => ({ continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token: t } } } });
  const first = { contents: { twoColumnWatchNextResults: { results: { results: { contents: [more('comments')] } }, secondaryResults: { secondaryResults: { results: [lock('aaaaaaaaaaa'), lock('bbbbbbbbbbb'), lock('sssssssssss', 'SHORT'), lock('ccccccccccc'), more('page2')] } } } } };
  const a = relatedOf(first, 'aaaaaaaaaaa', false);
  check(a.items.map(v => v.id).join(',') === 'bbbbbbbbbbb,ccccccccccc' && a.token === 'page2', 'youtube more like this: its suggestions, not Shorts or the video itself, and the next page (not the comments\' page)');
  const b = relatedOf({ onResponseReceivedEndpoints: [{ appendContinuationItemsAction: { continuationItems: [lock('ddddddddddd'), more('page3')] } }] }, 'aaaaaaaaaaa', true);
  check(b.items.map(v => v.id).join() === 'ddddddddddd' && b.token === 'page3', 'youtube more like this: a further page, and the one after it');
  check(relatedOf({}, 'aaaaaaaaaaa', false).items.length === 0 && relatedOf({}, 'aaaaaaaaaaa', true).token === '', 'youtube more like this: nothing suggested, nothing listed and no next page');
}
// The car app's shared core loads before every other part, so it may import only helpers.
{
  const fs = await import('node:fs');
  const imports = (f) => [...fs.readFileSync(new URL(`../public/${f}`, import.meta.url), 'utf8').matchAll(/^import .* from '\.\/([\w.-]+)';/gm)].map(m => m[1]);
  check(imports('core.js').every(f => f === 'util.js' || f === 'rename.js') && imports('icons.js').length === 0 && imports('rename.js').length === 0, 'car app: core.js, icons.js and rename.js import nothing from the rest of the app');
  const parts = imports('app.js').filter(f => fs.existsSync(new URL(`../public/${f}`, import.meta.url)));
  check(parts.length === imports('app.js').length && parts.length > 15, 'car app: every file app.js imports exists');
}

{
  const { smartPath } = await import('../lib/plex.js');
  const want = '/library/sections/11/all?type=10&track.userRating%3E%3E=7';
  check(smartPath('server://abc/com.plexapp.plugins.library/library/sections/11/all?type=10&track.userRating%3E%3E=7') === want
    && smartPath('library://abc/directory/%2Flibrary%2Fsections%2F11%2Fall%3Ftype%3D10%26track.userRating%253E%253E%3D7') === want
    && smartPath('server://abc/com.plexapp.plugins.library/playlists/1') === '' && smartPath('') === '', 'plex: a smart playlist’s library query is read from its content (either way of writing it), and nothing else is');
}
{
  // The page policy allows no inline styles, so none may be written into a page or its scripts.
  const pub = new URL('../public/', import.meta.url);
  const inline = fs.readdirSync(pub).filter(f => /\.(js|html)$/.test(f)).filter(f => /style="|<style[\s>]/.test(fs.readFileSync(new URL(f, pub), 'utf8')));
  check(inline.length === 0, `pages: no inline styles (${inline.join(', ') || 'none'})`);
  // The tip out of the phone button (public/tip.js, phones.js): its icon is the phone/tablet cue, still until a tip is
  // alive; the old card at the foot of Home is gone.
  const read = (f) => fs.readFileSync(new URL(f, pub), 'utf8');
  const btn = (/<button[^>]*id="remote-btn"[\s\S]*?<\/button>/.exec(read('index.html')) || [''])[0];
  check(/^<button class="[^"]*\bbt-paused\b/.test(btn) && btn.includes('<span class="bt-ico ico" aria-hidden="true"><span class="bt-o"><i class="bt-cam"></i><i class="bt-home"></i></span></span>') && /\.bt-paused \.bt-o\b/.test(read('style.css')),
    'tip: the phone button carries the phone/tablet cue, at rest (.bt-paused) until a tip is alive');
  check(!/remote-tip/.test(read('home.js') + read('phones.js') + read('style.css')) && /buttonTip\(\$\('remote-btn'\)/.test(read('phones.js')), 'tip: the phone button\'s tip replaces the card at the foot of Home');
  // The info (i) button (public/info.js) in place of the NEW pill, and the tip motion every top-bar button shares (tip.js).
  check(/<button class="glass-btn ii-btn" id="info-btn" type="button"[^>]* hidden>/.test(read('index.html')) && !/news-pill/.test(read('index.html') + read('news.js') + read('phones.js') + read('style.css')),
    'info: the (i) is in the bar, hidden until it has something to say; the NEW pill is gone');
  check(/const g = gearTipVisit\(\); if \(!infoTipVisit\(!g\) && !g\) phoneTipVisit\(\);/.test(read('app.js')),
    'info: one tip per visit to Home, the settings button\'s first, then the (i)\'s (only white while the gear speaks), then the phone button\'s');
  const tipJs = read('tip.js');
  check(/const BLOOM = 200, GROW = 380,/.test(tipJs) && /const ICON_FROM = \.1, ICON_TO = 1\.3, WORDS_FROM = \.6, WORDS_AFTER = 120;/.test(tipJs) && !/\b(d|r):\s*[`'"]|path\(/.test(tipJs) && !/D = 600, EASE/.test(tipJs),
    'tip: the approved motion and values; no CSS d or r animated (WebKit does not), and the old fold is gone');
  check(/export function comeGo\(/.test(tipJs) && /comeGo\(btn, true\)/.test(read('info.js')) && /comeGo\(\$\('remote-count'\)/.test(read('phones.js')) && !/ii-arrive|ii-leave/.test(read('style.css')),
    'tip: the (i) and the phone button\'s count come and go by one animation that turns round where it is');
  check(/new MutationObserver\(placeSoon\)\.observe\(\$\('bar'\)/.test(read('info.js')) && /new ResizeObserver\(placeSoon\)\.observe\(\$\('bar'\)\)/.test(read('info.js')) && /if \(btn\.style\.left !== left\)/.test(read('info.js')),
    'info: the (i) keeps beside the next button when the bar changes (a button comes or goes, the scroll bar), and writes only a change');
  { // About's Version: the version opens the code's page, the hash its commit; a build with no hash is plain text.
    const src = /function versionLinks\(v, repo\) \{[\s\S]*?\n\}/.exec(read('settings.js'));
    const fn = src && new Function('esc', `${src[0]}; return versionLinks;`)(x => String(x).replace(/[&<>"]/g, ''));
    const linked = fn ? fn('0.5.0 (abc1234)', 'https://example.org/code') : '', dev = fn ? fn('0.5.0 (dev)', 'https://example.org/code') : '';
    check(/href="https:\/\/example\.org\/code"[^>]*>TesFlix 0\.5\.0<\/a> \(<a[^>]*href="https:\/\/example\.org\/code\/commit\/abc1234"[^>]*>abc1234<\/a>\)/.test(linked) && /\(dev\)$/.test(dev) && fn('0.5.0 (abc1234)', '') === 'TesFlix 0.5.0 (abc1234)'
      && /repo: admin\.REPO/.test(fs.readFileSync(new URL('../server.js', import.meta.url), 'utf8')),
    'settings: About links the version to the code and the build to its commit (where the server says), and stays text without one');
  }
  check(/pill\.hidden = false; stayBy\(true\)/.test(tipJs) && /pill\.hidden = true; stayBy\(false\)/.test(tipJs) && /if \(pill\.style\.left !== l\) pill\.style\.left = l;/.test(tipJs),
    'tip: an open tip\'s pill keeps to its button when the bar changes, writes only a change, and keeps no watch once in');
  const policy = /Content-Security-Policy', `([^`]+)`/.exec(fs.readFileSync(new URL('../server.js', import.meta.url), 'utf8'));
  check(policy && /style-src 'self';/.test(policy[1]) && !/unsafe-inline/.test(policy[1]), 'pages: the policy allows only our own stylesheets');
}
{
  const { slowWatch } = await import('../lib/games/relay.js');
  const { autoGameLevel } = await import('../public/util.js');
  const run = (skips) => { const w = slowWatch(0); let t = 0; return skips.map(s => (w(s, t += 2000) ? 'S' : '.')).join(''); };
  check(run([1, 1, 1, 1, 1, 1, 1, 1]) === '....S...' && run([0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0]) === '............' && run([0, 0, 0, 0, 0, 1, 1, 0, 1, 0]) === '........S.',
    'games: the car is told the connection is slow after 3 of 5 windows drop frames, not while a stream settles, and not for one blip');
  check(autoGameLevel(null) === 'high' && autoGameLevel({ level: 'balanced', dropped: true }) === 'balanced' && autoGameLevel({ level: 'balanced', good: true }) === 'high' && autoGameLevel({ level: 'data', good: true, dropped: true }) === 'data' && autoGameLevel({ level: 'x' }) === 'high',
    'games: Auto quality starts where the last game settled and tries a step better after a good one');
}
{
  const { psButtonsToMoonlight, ML, ML_TOUCHPAD } = await import('../lib/games/pcpad.js');
  const { isPsPad } = await import('../public/util.js');
  const TOUCHPAD = 1 << 14; // chiaki's touchpad bit, as the car sends it
  const xbox = psButtonsToMoonlight(TOUCHPAD), ps = psButtonsToMoonlight(TOUCHPAD, true);
  check(xbox === ML.back && ps === ML_TOUCHPAD, 'games: a touchpad click is View on an Xbox-style pad and its own button on a PlayStation one');
  check(psButtonsToMoonlight(1, true) === ML.a && psButtonsToMoonlight(1) === ML.a, 'games: the other buttons are the same either way');
  check(isPsPad('DualSense Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 0ce6)') && isPsPad('Wireless Controller') && !isPsPad('Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 0b13)') && !isPsPad(''), 'games: a PlayStation controller is recognised by its name');
}
{
  const { pinch } = await import('../public/pcinput.js');
  const near = (a, b) => Math.abs(a - b) < 0.01;
  const twice = pinch({ z: 1, x: 0, y: 0 }, 500, 300, 2, 500, 300, 1000, 600);
  check(near(twice.z, 2) && near(twice.x, -500) && near(twice.y, -300), 'touch mouse: pinching to twice the size keeps what is under the fingers under them');
  const back = pinch(twice, 500, 300, 0.25, 500, 300, 1000, 600), far = pinch({ z: 1, x: 0, y: 0 }, 0, 0, 9, 900, 500, 1000, 600);
  check(back.z === 1 && back.x === 0 && back.y === 0 && far.z === 4 && far.x === 0 && far.y === 0, 'touch mouse: zoom stays between 1× and 4× and the picture never leaves a gap at an edge');
}
// Jellyfin music, shaped like the Plex side's (what the car's music pages read)
{
  const { item } = await import('../lib/jellyfin.js');
  const by = [{ Name: 'Band', Id: 'ar' }];
  const t = item('jf1', { Id: 't', Type: 'Audio', Name: 'Song', IndexNumber: 2, RunTimeTicks: 1830000000, Album: 'LP', AlbumId: 'al', AlbumPrimaryImageTag: 'x', AlbumArtist: 'Band', AlbumArtists: by, Artists: ['Band', 'Guest'], ParentBackdropItemId: 'ar' });
  check(t.type === 'track' && t.duration === 183 && t.index === 2 && t.artist === 'Band, Guest' && t.album === 'LP' && t.artistId === 'ar' && t.albumId === 'al', 'jellyfin music: a song has its artists, album, their ids and its length in seconds');
  check(t.cover === '/api/src/jf1/img?id=al&t=Primary' && t.thumb === t.cover && t.hero === '/api/src/jf1/img?id=ar&t=Backdrop', 'jellyfin music: a song wears its album’s cover and its artist’s background');
  const al = item('jf1', { Id: 'al', Type: 'MusicAlbum', Name: 'LP', ProductionYear: 1999, AlbumArtist: 'Band', AlbumArtists: by, ImageTags: { Primary: 'x' } });
  check(al.type === 'album' && al.artist === 'Band' && al.artistId === 'ar' && al.year === 1999 && al.cover === '/api/src/jf1/img?id=al&t=Primary' && al.hero === null && al.album === undefined, 'jellyfin music: an album has its artist, year and cover');
  const ar = item('jf1', { Id: 'ar', Type: 'MusicArtist', Name: 'Band', ImageTags: {}, BackdropImageTags: ['y'] });
  check(ar.type === 'artist' && ar.artist === 'Band' && ar.artistId === 'ar' && ar.cover === null && ar.hero === '/api/src/jf1/img?id=ar&t=Backdrop', 'jellyfin music: an artist with no picture still has a background');
  const pl = item('jf1', { Id: 'pl', Type: 'Playlist', Name: 'Mix', MediaType: 'Audio', ChildCount: 12 });
  check(pl.type === 'mplaylist' && pl.count === 12 && pl.cover === null && pl.artist === undefined, 'jellyfin music: a playlist says how many songs it holds');
  check(item('jf1', { Id: 'm', Type: 'Movie', Name: 'Film' }).cover === undefined, 'jellyfin music: a film gets no music fields');
}
{
  const { newest } = await import('../lib/iptv.js');
  const got = newest([{ id: 'a', added: 5 }, { id: 'b', added: 0 }, { id: 'c', added: 9 }, { id: 'd', added: 7 }], 2).map(x => x.id).join('');
  check(got === 'cd' && newest([{ id: 'x', added: 0 }]).length === 0, 'iptv: Recently Added is the newest titles first, and nothing when the provider gives no dates');
}
{
  const sp = await import('../lib/spotify.js');
  const id = '5Z01UMMf7V1o0MzF86s6WJ';
  check(sp.uriOf(`tr.${id}`) === `spotify:track:${id}` && sp.uriOf(`al.${id}`) === `spotify:album:${id}` && sp.uriOf('liked', 'someone') === 'spotify:user:someone:collection'
    && sp.uriOf('tr.short') === '' && sp.uriOf(`xx.${id}`) === '' && sp.uriOf(`tr.${id}/../x`) === '', 'spotify: an id becomes a Spotify address, and anything else becomes nothing');
  // Podcasts: an episode off Spotify's page, and the small protobuf reader for the followed shows.
  const ep = sp.episodeOf({ entity: { _uri: `spotify:episode:${id}`, data: { name: 'An Episode', duration: { totalMilliseconds: 3600000 }, playedState: { playPositionMilliseconds: 600000, state: 'IN_PROGRESS' }, mediaTypes: ['AUDIO', 'VIDEO'], releaseDate: { isoString: '2026-11-27T08:00:00Z' } } } }, { id: `sh.${id}`, title: 'A Show' });
  const seen = sp.episodeOf({ entity: { _uri: `spotify:episode:${id}`, data: { name: 'Heard', duration: { totalMilliseconds: 60000 }, playedState: { playPositionMilliseconds: 59000, state: 'COMPLETED' } } } });
  check(ep.id === `ep.${id}` && ep.type === 'track' && ep.episode && ep.duration === 3600 && ep.resume === 600 && !ep.played && ep.video && ep.date === '2026-11-27' && ep.artist === 'A Show' && ep.albumId === `sh.${id}`
    && seen.played && seen.resume === 0 && !seen.video && sp.episodeOf({ entity: { _uri: 'spotify:track:x', data: { name: 'x' } } }) === null && sp.uriOf(`ep.${id}`) === `spotify:episode:${id}` && sp.uriOf(`sh.${id}`) === `spotify:show:${id}`,
    'spotify: an episode carries where it was left, whether it was finished and whether it has video');
  const pb = sp.pbFields(Buffer.from([0x0a, 0x05, 0x0a, 0x03, 0x61, 0x62, 0x63, 0x12, 0x01, 0x7a, 0x20, 0xac, 0x02]));
  check(pb.length === 3 && pb[0][0] === 1 && String(sp.pbFields(pb[0][1])[0][1]) === 'abc' && String(pb[1][1]) === 'z' && pb[2][0] === 4 && pb[2][1] === 300 && sp.pbFields(Buffer.from([0x0a, 0x7f])).length === 1,
    'spotify: the collection reader takes strings, numbers and nested messages, and a cut-off message without failing');
  const song = sp.shape('track', { uri: `spotify:track:${id}`, name: 'A Song', artist_names: ['One', 'Two'], artist_uris: [`spotify:artist:${id}`], album_name: 'An Album', album_uri: `spotify:album:${id}`, album_cover_url: 'https://i.scdn.co/image/abc', duration: 201500, track_number: 3 });
  check(song.type === 'track' && song.sk === 'spotify' && song.id === `tr.${id}` && song.artist === 'One, Two' && song.albumId === `al.${id}` && song.artistId === `ar.${id}` && song.duration === 202 && /^\/api\/src\/spotify\/img\?u=https%3A/.test(song.cover),
    'spotify: a song is shaped like every other music source’s');
  const quiet = Buffer.alloc(400), loud = Buffer.alloc(400);
  loud.writeInt16LE(900, 202);
  check(sp.soundAt(quiet) === -1 && sp.soundAt(loud) === 200, 'spotify: the recording starts at the first frame with sound in it');
  let refused = 0;
  for (const u of ['http://i.scdn.co/x', 'https://example.com/x', 'https://scdn.co.example.com/x', 'file:///etc/passwd', '']) { try { sp.image({ u }); } catch { refused++; } }
  check(refused === 5, 'spotify: covers are fetched from Spotify’s picture servers only');
  check(friendAllowed('POST', '/api/spotify/pair') && friendAllowed('POST', '/api/spotify/signout') , 'friends: may sign in to their own Spotify');
  // Live TV is each person's own: a friend may ask for a pairing code (server.js gives a friend one for Live TV only) and manage
  // the Live TV they added (an id of eight hex digits; lib/sources.js checks whose it is). Never the owner's sources.
  check(friendAllowed('POST', '/api/pair') && friendAllowed('POST', '/api/sources/0a1b2c3d') && friendAllowed('POST', '/api/sources/0a1b2c3d/refresh') && friendAllowed('POST', '/api/sources/0a1b2c3d/remove')
    && friendAllowed('POST', '/api/sources/0a1b2c3d/streams/remove') && friendAllowed('GET', '/api/sources/0a1b2c3d/libraries')
    && !friendAllowed('POST', '/api/sources/plex') && !friendAllowed('POST', '/api/sources/youtube/remove') && !friendAllowed('POST', '/api/sources/0a1b2c3d/anything'),
    'friends: they add and manage their own Live TV, and no other source');
  check(friendAllowed('GET', '/api/sources/plex/libraries') && friendAllowed('POST', '/api/sources/plex/libraries') && friendAllowed('POST', '/api/sources/plex-abc123/libraries') && friendAllowed('POST', '/api/sources/plex-abc123')
    && !friendAllowed('POST', '/api/sources/plex') && !friendAllowed('POST', '/api/sources/plex/remove') && !friendAllowed('POST', '/api/sources/plex-abc123/remove') && !friendAllowed('POST', '/api/sources/plex-abc123/refresh'),
    'friends: which libraries of their Plex servers show, and a name for their own; never removing one, never the owner’s name');
  {
    const ng = await import('../lib/netguard.js');
    const gr = await import('../lib/guardrelay.js');
    const { lanOk } = await import('../lib/iptv.js');
    check(lanOk({}) && lanOk({ uid: 'owner' }) && !lanOk({ uid: '12345' }) && !lanOk(null), 'live tv: the owner’s addresses may be at home, a friend’s may not, and no source at all is treated as a friend’s');
    check(['127.0.0.1', '10.1.2.3', '192.168.0.1', '172.20.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '[::1]', 'fd00::1', 'fe80::1', 'febf::1', '::ffff:10.0.0.1', '64:ff9b::a00:1', 'router', 'nas.lan', 'localhost'].every(h => ng.isLocalHost(h))
      && ['8.8.8.8', '172.32.0.1', '100.128.0.1', 'tv.example.com', '2606:4700::1111'].every(h => !ng.isLocalHost(h)), 'addresses: home-network numbers and names are told from the internet’s');
    check(ng.webUrl('http://2130706433/x') === null && ng.webUrl('http://0x7f.1/x') === null && ng.webUrl('http://[::ffff:7f00:1]/x') === null && ng.webUrl('file:///config/tesflix.json') === null
      && ng.webUrl('http://u:p@tv.example.com/get.php') === null && ng.webUrl('http://u:p@tv.example.com/get.php', { login: true }) === 'http://u:p@tv.example.com/get.php',
      'addresses: a home address written as one number is still one, a file is refused, and a provider’s link may carry its login');
    const look = (list) => (h, o, cb) => cb(null, list);
    const asked = (list, opts = {}) => new Promise(done => ng.publicLookup('tv.example.com', opts, (err, a, f) => done(err ? err.code : (Array.isArray(a) ? a.map(x => x.address).join() : a + '/' + f)), look(list)));
    check(await asked([{ address: '93.184.216.34', family: 4 }]) === '93.184.216.34/4' && await asked([{ address: '93.184.216.34', family: 4 }], { all: true }) === '93.184.216.34'
      && await asked([{ address: '192.168.1.1', family: 4 }]) === 'LOCAL_ADDRESS' && await asked([{ address: '93.184.216.34', family: 4 }, { address: '::1', family: 6 }]) === 'LOCAL_ADDRESS' && await asked([]) === 'LOCAL_ADDRESS',
      'addresses: a name that stands for a home-network number is refused when connecting, even beside a real one');
    let code = ''; try { await ng.guardedFetch('http://192.168.1.1/admin'); } catch (e) { code = e.code; }
    let code2 = ''; try { await ng.guardedFetch('file:///etc/passwd'); } catch (e) { code2 = e.code; }
    check(code === 'LOCAL_ADDRESS' && code2 === 'LOCAL_ADDRESS', 'addresses: a friend’s fetch of a home address or a file is refused before anything is sent');
    gr.setPort(8080);
    const list = '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\n#EXT-X-MAP:URI="https://cdn.test/init.mp4"\n#EXTINF:6,\nseg1.ts\n#EXTINF:6,\nhttp://192.168.1.1/cam.ts\n#EXTINF:6,\nfile:///config/tesflix.json\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhttps://other.test/v/index.m3u8?t=1\n';
    const out = gr.rewriteList(list, 'https://cdn.test/live/master.m3u8').split('\n');
    const mine = /^http:\/\/127\.0\.0\.1:8080\/_guard\/[\w-]{28}/;
    check(mine.test(out[4]) && out[4].endsWith('.ts') && out[6].endsWith('/_guard/none') && out[8].endsWith('/_guard/none') && mine.test(out[10]) && out[10].endsWith('.m3u8')
      && /URI="http:\/\/127\.0\.0\.1:8080\/_guard\/[\w-]{28}\.bin"/.test(out[1]) && /URI="http:\/\/127[^"]+\.mp4"/.test(out[2]) && !out.join('').includes('cdn.test') && !out.join('').includes('192.168'),
      'guard relay: every address in a stream’s list comes back through the relay, and a home address or a file goes nowhere');
    check(gr.rewriteList('seg1.ts', 'https://cdn.test/a/') === gr.rewriteList('seg1.ts', 'https://cdn.test/a/') && gr.rewriteList('seg1.ts', 'https://cdn.test/a/') !== gr.rewriteList('seg2.ts', 'https://cdn.test/a/'), 'guard relay: the same address always gets the same stand-in');
    // Found by the review of 2026-12-05: ways an address could get past the list rewriting, and address forms the test let through.
    const hidden = gr.rewriteList([
      '#EXTM3U',
      '#EXT-X-KEY:METHOD=AES-128,URI=http://192.168.1.1/key',                 // no quotes: ffmpeg takes it all the same
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",URI=https://cdn.test/a.m3u8',
      '#EXTINF:4,\rhttp://192.168.1.1/cr.ts',                                   // a lone carriage return ends a line for ffmpeg
      '#EXTINF:4,\0http://192.168.1.1/nul.ts',                                  // and it stops reading a line at a zero byte
      '#EXT-X-SOMETHING:OTHER=http://192.168.1.1/x,KEEP=1',                     // an address in a tag this code doesn't know
    ].join('\n'), 'https://cdn.test/live/master.m3u8');
    check(!hidden.includes('192.168') && !hidden.includes('cdn.test') && (hidden.match(/\/_guard\/none/g) || []).length === 2 && !hidden.includes('\0') && !hidden.includes('\r') && /URI="http:\/\/127\.0\.0\.1:8080\/_guard\/[\w-]{28}\.m3u8"/.test(hidden) && hidden.includes('KEEP=1'),
      'guard relay: an address without quotes, after a lone carriage return or a zero byte, or in an unknown tag never reaches ffmpeg as it was');
    check(['[::7f00:1]', '::127.0.0.1', '2002:c0a8:101::1', 'fec0::1', 'ff02::1', '2001:0:1::1', '198.18.0.1', '192.0.0.1', '255.255.255.255', 'localhost.', 'router.lan.', 'x.home.arpa', 'x.localdomain'].every(h => ng.isLocalHost(h))
      && ['2002:808:808::1', '64:ff9b::808:808', '::ffff:8.8.8.8', 'tv.example.com.', '198.20.0.1'].every(h => !ng.isLocalHost(h)),
      'addresses: an IPv4 home address inside an IPv6 one, old and special ranges, and a name with a dot after it are all told from the internet’s');
    let big = ''; try { await ng.readCapped(new Response('x'.repeat(5000)), 1000); } catch (e) { big = e.code; }
    check(big === 'TOO_LARGE' && (await ng.readCapped(new Response('abc'), 1000)).toString() === 'abc', 'addresses: an answer is read up to a limit and refused past it');
    // A friend's own Plex server: only its address on the internet is tried, never one on a home network.
    const { candidatesOf } = await import('../lib/plex.js');
    const srv = { connections: [{ uri: 'https://192-168-1-10.abc.plex.direct:32400', local: true, address: '192.168.1.10', port: 32400 }, { uri: 'https://203-0-113-7.abc.plex.direct:32400', local: false }, { uri: 'http://10.0.0.9:32400', local: false }, { uri: 'https://relay.plex.direct:8443', relay: true }] };
    check(candidatesOf(srv).join() === 'https://192-168-1-10.abc.plex.direct:32400,http://192.168.1.10:32400,https://203-0-113-7.abc.plex.direct:32400,http://10.0.0.9:32400',
      'plex: the owner’s own server is tried at home first, as before');
    check(candidatesOf(srv, true).join() === 'https://192-168-1-10.abc.plex.direct:32400,https://203-0-113-7.abc.plex.direct:32400' && candidatesOf({ connections: [{ uri: 'http://192.168.1.10:32400', local: true, address: '192.168.1.10', port: 32400 }] }, true).length === 0,
      'plex: a friend’s own server is tried only at addresses that are written as on the internet (a name that stands for a home number is refused when connecting)');
    // The advertisement tab (a Chrome on the server) is kept to the player's own page.
    const { mayShow } = await import('../lib/games/gfn-adview.js');
    const adPage = 'https://tv.example.com/gfn-ads';
    check(mayShow(adPage, adPage, true) && mayShow(adPage + '?x=1', adPage, true) && mayShow('about:blank', adPage, true)
      && !mayShow('https://evil.test/gfn-ads', adPage, true) && !mayShow('https://tv.example.com/other', adPage, true) && !mayShow('http://192.168.1.1/', adPage, true) && !mayShow('file:///config/tesflix.json', adPage, true),
      'advertisement tab: as the page itself it shows only the player’s own page');
    check(mayShow('https://imasdk.googleapis.com/js/core/bridge.html', adPage, false) && mayShow('https://ad.doubleclick.net/x', adPage, false) && mayShow('data:text/html,x', adPage, false)
      && !mayShow('http://192.168.1.1/', adPage, false) && !mayShow('http://localhost:8080/', adPage, false) && !mayShow('http://[::1]/', adPage, false) && !mayShow('file:///etc/passwd', adPage, false)
      && mayShow('http://127.0.0.1:8080/gfn-ads.js', 'http://127.0.0.1:8080/gfn-ads', false),
      'advertisement tab: a frame inside it may come from the internet, never from a home network (the player’s own address excepted)');
    // The second review's smaller ones.
    const fr = await import('../lib/friends.js');
    check(!friendAllowed('GET', '/api/stream/test') && !friendAllowed('GET', '/api/stream/Test') && !friendAllowed('GET', '/api/stream/TEST/x') && friendAllowed('GET', '/api/stream/plex/101') && friendAllowed('GET', '/api/stream/testing123/1'),
      'friends: the test stream is kept from them however its name is written');
    check(friendAllowed('GET', '/api/profiles') && friendAllowed('POST', '/api/profiles/switch') && friendAllowed('POST', '/api/profiles/ask') && !friendAllowed('GET', '/api/profilesX') && !friendAllowed('POST', '/api/profiles/other'),
      'friends: their profiles, and nothing that only starts the same');
    // (everybody together: 4; one friend: 2)
    check(fr.roomFor(0, 0, true, 4, 2) && fr.roomFor(1, 1, true, 4, 2) && !fr.roomFor(2, 2, true, 4, 2) && fr.roomFor(3, 1, true, 4, 2) && !fr.roomFor(4, 0, true, 4, 2)
      && fr.roomFor(3, 3, false, 4, 2) && !fr.roomFor(4, 4, false, 4, 2) && !fr.roomFor(1, 1, true, 1, 2),
      'streams: a friend has their share of them (a front and a rear screen), the owner all that are free, and nobody more than there are');
    check(fr.roomFor(500, 500, false, Infinity, 2) && fr.roomFor(500, 1, true, Infinity, 2) && !fr.roomFor(500, 2, true, Infinity, 2) && fr.roomFor(500, 60, true, Infinity, Infinity),
      'streams: with no number set there is no limit for everybody together, and a friend still has theirs unless that is lifted too');
    {
      const pc = pairing.create();
      const before = pairing.get(pc.code).created;
      pairing.set(pc.code, { created: before + 1000 });
      const topped = pairing.get(pc.code).created === before + 1000;
      pairing.get(pc.code).first = Date.now() - 31 * 60e3; // (as if made half an hour ago and kept alive since)
      pairing.set(pc.code, { created: Date.now() + 5000, state: 'working' });
      check(topped && pairing.get(pc.code).created === before + 1000 && pairing.get(pc.code).state === 'working', 'pairing: a sign-in keeps its code alive while it goes on, but not past half an hour');
    }
    {
      const okQ = (b) => { try { remote.queueOp('test-car-zz', null, b); return true; } catch { return false; } };
      const item = { op: 'add', sk: 'plex', id: '101', title: 'A film' };
      const good = okQ({ ...item, thumb: '/api/src/plex/img?p=%2Flibrary%2Fmetadata%2F101%2Fthumb%2F1&w=300' });
      check(good && !okQ({ ...item, thumb: '/api/src/x/img?"><meta http-equiv=refresh content=0;url=//evil.test>' }) && !okQ({ ...item, thumb: '/api/src/x/img?a=<b>' }) && !okQ({ ...item, thumb: 'https://evil.test/a.png' })
        && !okQ({ ...item, sk: 'x"><i' }) && !okQ({ ...item, sk: '../x' }),
        'up next: a queued item’s picture is one of our own picture addresses, whole, and its source an id; nothing that could be markup');
    }
    // A friend switched off: which keys are theirs.
    const theirs = (await import('../lib/who.js')).keyOf('77');
    check(theirs('f:77') && theirs('f:77:profile-1') && theirs('f:77|search|x') && !theirs('f:771') && !theirs('f:7') && !theirs('owner') && !theirs('f:770:p'), 'friends: a friend’s keys are told from another’s whose number starts the same');
    // Stremio: what ffmpeg is given for a friend goes through the relay; the owner's is the add-on's own address.
    const stm = await import('../lib/stremio.js');
    const whoM = await import('../lib/who.js');
    const web = { how: 'url', url: 'https://cdn.test/film.mkv', headers: 'Referer: https://site.test/\r\n' };
    const asOwner = stm.addressOf(web, '');
    const asFriend = whoM.run(whoM.make('friend', '77', null), () => stm.addressOf(web, ''));
    check(asOwner.url === 'https://cdn.test/film.mkv' && asOwner.headers === web.headers && mine.test(asFriend.url) && asFriend.url.endsWith('.mkv') && asFriend.headers === '',
      'stremio: a friend’s stream is handed to ffmpeg through the relay, with its headers kept there; the owner’s is as the add-on gave it');
    // A torrent plays from the owner's streaming server, so the owner's home connection joins it: the owner's own do,
    // a friend's only if the owner has switched that on (off here).
    const torrent = { how: 'torrent', infoHash: 'ab'.repeat(20), fileIdx: 0, trackers: [] };
    let torRefused = ''; try { whoM.run(whoM.make('friend', '77', null), () => stm.addressOf(torrent, 'http://192.168.1.5:11470')); } catch (e) { torRefused = e.message; }
    check(stm.addressOf(torrent, 'http://192.168.1.5:11470').url.startsWith('http://192.168.1.5:11470/') && (stm.friendTorrents() || /friends/.test(torRefused)), 'stremio: the owner’s torrents play from the streaming server; a friend’s only when the owner has switched that on');
    const onServer = { how: 'url', url: 'http://127.0.0.1:11470/proxy/anything', headers: '' };
    let refused = ''; try { whoM.run(whoM.make('friend', '77', null), () => stm.addressOf(onServer, 'http://192.168.1.5:11470')); } catch (e) { refused = e.message; }
    check(stm.addressOf(onServer, 'http://192.168.1.5:11470').url === 'http://192.168.1.5:11470/proxy/anything' && /can’t be used/.test(refused), 'stremio: only the owner’s add-ons may name a path on the owner’s streaming server');
    check(gr.rewriteList('seg1.ts', 'https://cdn.test/a/', 'Referer: https://site.test/\r\n') !== gr.rewriteList('seg1.ts', 'https://cdn.test/a/'), 'guard relay: the same address with other headers is another stand-in');
    const subUrl = whoM.run(whoM.make('friend', '77', null), () => stm.forFfmpeg('https://subs.test/a.srt').url);
    check(mine.test(subUrl) && stm.forFfmpeg('https://subs.test/a.srt').url === 'https://subs.test/a.srt', 'stremio: a friend’s add-on subtitles go through the relay too');
  }
}
{
  const ym = await import('../lib/ytmusic.js');
  {
    const realFetch = globalThis.fetch; const asked = [];
    globalThis.fetch = async (u) => { asked.push(String(u)); return new Response(''); };
    const refused = (u) => { try { ym.image({ u }, 300); return false; } catch { return true; } };
    await ym.image({ u: 'https://www.gstatic.com/youtube/media/ytm/images/pbg/liked-songs-delhi-576.png' }, 300);
    check(asked[0] === 'https://www.gstatic.com/youtube/media/ytm/images/pbg/liked-songs-delhi-576.png', 'youtube music: Liked Music’s cover (YouTube Music’s own picture on www.gstatic.com) is fetched');
    check(refused('https://www.gstatic.com/recaptcha/x.png') && refused('https://evil.gstatic.com/youtube/media/ytm/x.png') && refused('https://example.com/youtube/media/ytm/x.png') && refused('http://www.gstatic.com/youtube/media/ytm/x.png'), 'youtube music: other gstatic paths, other hosts and plain http are still refused');
    globalThis.fetch = realFetch;
  }
  const col = (runs) => ({ musicResponsiveListItemFlexColumnRenderer: { text: { runs } } });
  const to = (browseId, type) => ({ navigationEndpoint: { browseEndpoint: { browseId, browseEndpointContextSupportedConfigs: { browseEndpointContextMusicConfig: { pageType: `MUSIC_PAGE_TYPE_${type}` } } } } });
  const pic = { musicThumbnailRenderer: { thumbnail: { thumbnails: [{ url: 'https://lh3.googleusercontent.com/a=w60-h60-l90-rj', width: 60 }, { url: 'https://lh3.googleusercontent.com/a=w120-h120-l90-rj', width: 120 }] } } };
  const song = ym.fromListItem({ thumbnail: pic, playlistItemData: { videoId: 'khnokW3Mw24' }, flexColumns: [
    col([{ text: 'Instant Crush', navigationEndpoint: { watchEndpoint: { videoId: 'khnokW3Mw24' } } }]),
    col([{ text: 'Daft Punk', ...to('UCRr1xG_2WIDs18a6cIiCxeA', 'ARTIST') }, { text: ' & ' }, { text: 'Julian Casablancas' }, { text: ' • ' }, { text: 'Random Access Memories', ...to('MPREb_K8qWMWVqXGi', 'ALBUM') }, { text: ' • ' }, { text: '5:38' }]),
    col([{ text: '1.2B plays' }])] });
  check(song.sk === 'ytmusic' && song.id === 'tr.khnokW3Mw24' && song.type === 'track' && song.artist === 'Daft Punk & Julian Casablancas' && song.artistId === 'ar.UCRr1xG_2WIDs18a6cIiCxeA'
    && song.album === 'Random Access Memories' && song.albumId === 'al.MPREb_K8qWMWVqXGi' && song.duration === 338 && /w120-h120/.test(decodeURIComponent(song.cover)), 'youtube music: a song is shaped like every other music source’s (who by, the album, how long, the biggest cover)');
  const inAlbum = ym.fromListItem({ index: { runs: [{ text: '3' }] }, playlistItemData: { videoId: 'zhl-Cs1-sG4' }, flexColumns: [col([{ text: 'Giorgio by Moroder' }]), col([]), col([{ text: '9M plays' }])],
    fixedColumns: [{ musicResponsiveListItemFixedColumnRenderer: { text: { runs: [{ text: '9:05' }] } } }] }, { artist: 'Daft Punk', album: 'RAM', albumId: 'al.MPREb_x' });
  check(inAlbum.index === 3 && inAlbum.duration === 545 && inAlbum.artist === 'Daft Punk' && inAlbum.albumId === 'al.MPREb_x', 'youtube music: a song on an album page takes the album’s artist, and its length from the side column');
  const alb = ym.fromListItem({ thumbnail: pic, ...to('MPREb_7ltM34kr0mH', 'ALBUM'), flexColumns: [col([{ text: 'Discovery' }]), col([{ text: 'Album' }, { text: ' • ' }, { text: 'Daft Punk', ...to('UCRr1xG_2WIDs18a6cIiCxeA', 'ARTIST') }, { text: ' • ' }, { text: '2001' }])] });
  const pl = ym.fromTwoRow({ title: { runs: [{ text: 'Road trip', ...to('VLPLabc_123', 'PLAYLIST') }] }, subtitle: { runs: [{ text: 'Playlist' }, { text: ' • ' }, { text: 'Someone' }, { text: ' • ' }, { text: '35 songs' }] }, thumbnailRenderer: pic });
  check(alb.type === 'album' && alb.id === 'al.MPREb_7ltM34kr0mH' && alb.artist === 'Daft Punk' && alb.year === 2001 && pl.type === 'mplaylist' && pl.id === 'pl.PLabc_123' && pl.count === 35
    && ym.fromListItem({ flexColumns: [col([{ text: 'An episode', ...to('MPEDx', 'NON_MUSIC_AUDIO_TRACK_PAGE') }])], playlistItemData: { videoId: 'xVLqjsnaLqY' } }) === null
    && ym.fromTwoRow({ title: { runs: [{ text: 'A video' }] }, navigationEndpoint: { watchEndpoint: { videoId: 'a5uQMwRMHcs' } } }) === null, 'youtube music: albums and playlists are read off search results and rows; podcast episodes and videos are left out');
  // The person's library comes as the TV app's tiles.
  const line = (...texts) => ({ lineRenderer: { items: texts.map(x => ({ lineItemRenderer: { text: { simpleText: x } } })) } });
  const head = { tileHeaderRenderer: { thumbnail: { thumbnails: [{ url: 'https://i.ytimg.com/vi/pO09PJJUAyE/a.jpg', width: 400 }, { url: 'https://i.ytimg.com/vi/pO09PJJUAyE/b.jpg', width: 800 }] }, thumbnailOverlays: [{ thumbnailOverlayTimeStatusRenderer: { text: { simpleText: '3:39' } } }] } };
  const tLiked = ym.fromTile({ header: head, metadata: { tileMetadataRenderer: { title: { runs: [{ text: 'Liked Music', ...to('VLLM', 'PLAYLIST') }] }, lines: [line('Auto playlist • Someone • 410 songs')] } } });
  const tList = ym.fromTile({ header: head, metadata: { tileMetadataRenderer: { title: { runs: [{ text: 'Road songs', ...to('VLPLabc_123', 'PLAYLIST') }] }, lines: [line('Playlist • 56 views • 7 tracks')] } } });
  const tAlbum = ym.fromTile({ header: head, onSelectCommand: { browseEndpoint: { browseId: 'VLOLAK5uy_x' } }, metadata: { tileMetadataRenderer: { title: { runs: [{ text: 'Therapy Session', ...to('MPREb_2NANQP0emaF', 'ALBUM') }] }, lines: [line('NF'), line('Album • 2016')] } } });
  const tSong = ym.fromTile({ header: head, onSelectCommand: { watchEndpoint: { videoId: 'pO09PJJUAyE', playlistId: 'LM' } }, metadata: { tileMetadataRenderer: { title: { runs: [{ text: 'Bangarang' }] }, lines: [line('Skrillex - Topic'), line('179K views', '•', '1mo ago')] } } });
  check(tLiked.id === 'pl.LM' && tLiked.count === 410 && tList.id === 'pl.PLabc_123' && tList.count === 7 && tAlbum.type === 'album' && tAlbum.id === 'al.MPREb_2NANQP0emaF' && tAlbum.artist === 'NF' && tAlbum.year === 2016
    && tSong.id === 'tr.pO09PJJUAyE' && tSong.artist === 'Skrillex' && tSong.duration === 219 && /b\.jpg/.test(decodeURIComponent(tSong.cover)) && ym.fromTile({ metadata: { tileMetadataRenderer: { title: { simpleText: 'A shelf of nothing' } } } }) === null,
    'youtube music: a person’s playlists, albums and songs are read off the TV app’s tiles');
  // Who a song is by: the artist alone, never its view count or age (2026-12-10: "Artist • 1.2M views • 3 years ago").
  const tOneLine = ym.fromTile({ header: head, onSelectCommand: { watchEndpoint: { videoId: 'pO09PJJUAyE' } }, metadata: { tileMetadataRenderer: { title: { runs: [{ text: 'Bangarang' }] }, lines: [line('Skrillex - Topic', '•', '179K views', '•', '1mo ago')] } } });
  const tNoArtist = ym.fromTile({ header: head, onSelectCommand: { watchEndpoint: { videoId: 'pO09PJJUAyE' } }, metadata: { tileMetadataRenderer: { title: { runs: [{ text: 'Bangarang' }] }, lines: [line('1.2M views • 3 years ago')] } } });
  const oneRun = ym.fromListItem({ playlistItemData: { videoId: 'khnokW3Mw24' }, flexColumns: [col([{ text: 'Instant Crush' }]), col([{ text: 'Daft Punk • 1.2M views • 3 years ago' }])] });
  const video = ym.fromListItem({ playlistItemData: { videoId: 'khnokW3Mw24' }, flexColumns: [col([{ text: 'Instant Crush' }]),
    col([{ text: 'Video' }, { text: ' • ' }, { text: 'Daft Punk', ...to('UCRr1xG_2WIDs18a6cIiCxeA', 'ARTIST') }, { text: ' • ' }, { text: '12M views' }, { text: ' • ' }, { text: '5:38' }]), col([{ text: 'Premiered 3 years ago' }])] });
  const withAlbum = ym.fromListItem({ playlistItemData: { videoId: 'khnokW3Mw24' }, flexColumns: [col([{ text: 'Instant Crush' }]), col([{ text: '1.2M plays' }, { text: ' • ' }, { text: 'Daft Punk', ...to('UCRr1xG_2WIDs18a6cIiCxeA', 'ARTIST') }, { text: ' • ' }, { text: 'Random Access Memories', ...to('MPREb_K8qWMWVqXGi', 'ALBUM') }])] });
  check(tOneLine.artist === 'Skrillex' && tNoArtist.artist === '' && oneRun.artist === 'Daft Punk' && video.artist === 'Daft Punk' && video.artistId === 'ar.UCRr1xG_2WIDs18a6cIiCxeA' && video.duration === 338
    && withAlbum.artist === 'Daft Punk' && withAlbum.album === 'Random Access Memories',
    `youtube music: a song’s artist line is its artist (and album), never its views or age (${[tOneLine.artist, tNoArtist.artist, oneRun.artist, video.artist, withAlbum.artist].join(' | ')})`);
  const tvSong = (id, name) => ({ tileRenderer: { header: head, onSelectCommand: { watchEndpoint: { videoId: id } }, metadata: { tileMetadataRenderer: { title: { simpleText: name }, lines: [line('Someone')] } } } });
  const shelves = ym.tvShelves({ contents: [
    { shelfRenderer: { headerRenderer: { shelfHeaderRenderer: { title: { runs: [{ text: 'Mixed for you' }] } } }, content: { horizontalListRenderer: { items: [tvSong('aaaaaaaaaaa', 'One'), tvSong('bbbbbbbbbbb', 'Two'), tvSong('ccccccccccc', 'Three')] } } } },
    { shelfRenderer: { headerRenderer: { shelfHeaderRenderer: { avatarLockup: { avatarLockupRenderer: { title: { simpleText: 'More from Someone' } } } } }, content: { horizontalListRenderer: { items: [tvSong('ddddddddddd', 'Four'), tvSong('eeeeeeeeeee', 'Five'), tvSong('fffffffffff', 'Six')] } } } },
    { shelfRenderer: { headerRenderer: { shelfHeaderRenderer: { title: { simpleText: 'Too short' } } }, content: { horizontalListRenderer: { items: [tvSong('ggggggggggg', 'Seven')] } } } }] });
  check(shelves.length === 2 && shelves[0].title === 'Mixed for you' && shelves[0].items.length === 3 && shelves[0].items[0].id === 'tr.aaaaaaaaaaa' && shelves[0].items[0].duration === 219 && shelves[1].title === 'More from Someone',
    'youtube music: the shelves picked for a person are read with their titles, and a shelf of one or two is left out');
  let refused = 0;
  for (const q of [{ u: 'http://lh3.googleusercontent.com/x' }, { u: 'https://example.com/x' }, { u: 'https://googleusercontent.com.example.com/x' }, { u: 'file:///etc/passwd' }, { u: '' }, { v: '../../etc' }]) { try { ym.image(q); } catch { refused++; } }
  check(refused === 6, 'youtube music: covers are fetched from Google’s picture servers only');
  check(friendAllowed('GET', '/api/netflix/home') && friendAllowed('GET', '/api/netflix/more') && !friendAllowed('POST', '/api/netflix/more') && friendAllowed('POST', '/api/netflix/open') && friendAllowed('POST', '/api/netflix/profile') && friendAllowed('GET', '/api/netflix/title/81758875') && friendAllowed('GET', '/api/stream/netflix/film')
    && !friendAllowed('GET', '/api/netflix/title/x') && !friendAllowed('POST', '/api/netflix/anything-else'),
    'friends: a friend may use Netflix with their own account, and nothing else under its name');
  check(friendAllowed('POST', '/api/news/seen') && friendAllowed('POST', '/api/tips/seen') && friendAllowed('GET', '/api/xbox/status') && friendAllowed('POST', '/api/xbox/signin') && friendAllowed('GET', '/api/xbox/games') && friendAllowed('GET', '/api/xbox/consoles') && friendAllowed('POST', '/api/xbox/consoles/F400000000000001/wake') && friendAllowed('GET', '/api/xbox/consoles/F400000000000001/status') && friendAllowed('POST', '/api/xbox/signout') && friendAllowed('POST', '/api/twitch/enable')
    && !friendAllowed('GET', '/api/games') && !friendAllowed('POST', '/api/games/link'), 'friends: may dismiss their own "what’s new" and sign in to their own Xbox (its consoles too), and still can’t reach the owner’s PCs and consoles');
  check(friendAllowed('POST', '/api/yt/music') && friendAllowed('POST', '/api/yt/music-warm') && friendAllowed('POST', '/api/yt/enable') && friendAllowed('POST', '/api/yt/autoplay') && friendAllowed('GET', '/api/yt/next/aqz-KE-bpKQ') && !friendAllowed('POST', '/api/sources/youtube/remove'), 'friends: may turn their own YouTube and YouTube Music on and off, through their own switches only');
}
{
  const svc = await import('../public/services.js');
  check(svc.problems().length === 0, `services: every entry of public/services.js is whole (${svc.problems().join('; ') || 'ok'})`);
  { const unsaid = svc.SERVICES.filter(v => !svc.SHELVES.includes(v.shelf)).map(v => v.id), libs = svc.SERVICES.filter(v => v.shelf === 'libraries').map(v => v.id).sort().join(',');
    check(!unsaid.length && libs === 'jellyfin,plex' && svc.isLibraryKind('plex') && svc.isLibraryKind('jellyfin') && !svc.isLibraryKind('xtream') && !svc.isLibraryKind('spotify'), `services: each says which shelf group it is in (Your libraries: a Plex or Jellyfin server's; everything else Streaming services)${unsaid.length ? ': missing ' + unsaid.join(', ') : ''}`); }
  { const { LOGOS } = await import('../public/icons.js'); const bad = Object.entries(LOGOS).filter(([, l]) => !(l.f > 0 && l.mid >= 0 && l.mid <= 1 && /^<svg class="mark" [^>]*viewBox="[-\d. ]+"/.test(l.svg)) || /<script|\son[a-z]+=|href=|<image|foreignObject/i.test(l.svg)).map(([k]) => k);
    const none = svc.SERVICES.filter(v => v.type !== 'games' && v.shelf === 'services' && v.id !== 'iptv' && !v.plain && !LOGOS[v.id]).map(v => v.id);
    check(!bad.length && !none.length, `services: every streaming service has its logo in icons.js LOGOS, plain shapes with its f and mid${bad.length || none.length ? ': ' + [...bad, ...none].join(', ') : ''}`); }
  check(['plex', 'jellyfin', 'xtream', 'm3u', 'streams', 'youtube', 'ytmusic', 'spotify', 'twitch', 'stremio'].every(k => svc.serviceOfKind(k)) && svc.serviceOfKind('ytmusic').type === 'music' && svc.inType(svc.serviceOf('plex'), 'music') && !svc.inType(svc.serviceOf('gfn'), 'watch'), 'services: every kind of source belongs to a service, and each has its type');
  { const { CHECKS } = await import('../lib/servicecheck.js'); const none = svc.SERVICES.filter(v => v.flag && !(CHECKS[v.id] && CHECKS[v.id].on && CHECKS[v.id].check)).map(v => v.id), loose = svc.SERVICES.filter(v => !v.flag && !v.kinds && !v.device).map(v => v.id);
    check(!none.length && !loose.length, `services: every one is asked “is it working?” in Diagnostics (a source, a device, or a check in lib/servicecheck.js)${none.length || loose.length ? `: missing ${[...none, ...loose].join(', ')}` : ''}`); }
    { const bare = (await import('../public/services.js')).SERVICES.filter(v => v.flag && !v.plain && !(v.manage && /^[/]api[/][a-z/]+[/]signout$/.test(v.signout || ''))).map(v => v.id); check(!bare.length, 'services: every one that is a sign-in has the same page in Settings, to open it or sign out' + (bare.length ? ' (missing: ' + bare.join(', ') + ')' : '')); }
  check(svc.problems([{ id: 'New1', name: 'N', what: 'w', type: 'video', kinds: ['x'], flag: 'y', add: {} }]).length >= 4, 'services: a bad entry is told what is wrong with it');
  { // (a serial number that starts with a zero byte it doesn't need: one in 256 of the random ones)
    const crypto = (await import('node:crypto')).default, x509 = await import('../lib/games/x509.js'), was = crypto.randomBytes;
    crypto.randomBytes = (n) => (n === 8 ? Buffer.from([0x80, 1, 2, 3, 4, 5, 6, 7]) : was(n));
    let ok = false;
    try { const made = x509.makeClientCert(); new crypto.X509Certificate(Object.values(made).find(v => String(v).includes('CERTIFICATE'))); ok = true; } catch {} finally { crypto.randomBytes = was; }
    check(ok, 'pc: the certificate made for pairing is one a strict reader takes, whatever its random serial number');
  }
  const nf = await import('../lib/netflix.js');
  check(nf.rowsFit('home', { cat: '' }) && nf.rowsFit('shows', { cat: 'genre-83' }) && nf.rowsFit('movies', { cat: 'genre-34399' }) && !nf.rowsFit('shows', { cat: '' }) && !nf.rowsFit('movies', { cat: 'genre-83' }) && !nf.rowsFit('new', { cat: '' }) && !nf.rowsFit('mine', { cat: '' }) && !nf.rowsFit('home', null) && !nf.rowsFit('home', { cat: 'genre-83' }), 'netflix: Home’s rows sent with another page are not taken for that page (Shows, Movies, New and My Netflix each read their own)');
  {
    const look = (list) => list.reduce((was, [secs, dur, edge, id = '1']) => nf.airOf(was, { id, dur, edge, at: secs * 1000 }), null);
    check(!look([[0, 3693]]).live && look([[0, 3693, true], [0.6, 3693.6, true]]).live && !look([[0, 3693], [0.6, 3693.6]]).live && look([[0, 3693], [0.6, 3693.6], [1.2, 3694.2]]).live,
      'netflix: a length that grows with the clock is a live broadcast, at its end after one look, behind it after two');
    check(!look([[0, 6300], [2.4, 6300], [4.8, 6300]]).live && !look([[0, 6300, true], [0.6, 6300, true]]).live && !look([[0, 60], [2.4, 6300], [4.8, 6300]]).live && !look([[0, 6300], [2.4, 6303], [4.8, 6303]]).live,
      'netflix: a film is not, in its credits, once its length is known, or after one correction of it');
    const on = look([[0, 100, true], [1, 101, true], [2, 0], [3, 103]]);
    check(on.live && look([[0, 100, true], [1, 101, true], [2, 101, true]]).live && !nf.airOf(on, { id: '2', dur: 6300, at: 9e3 }).live && nf.airOf(on, { id: '1', dur: 103.1, at: 3100 }) === on,
      'netflix: live stays live when its length stands still or isn’t known a moment, and another title is judged afresh');
  }
  const at = (p, h = 'www.netflix.com', m = '') => nf.signedInAt({ p, h, m });
  check(at('/browse') === true && at('/watch/80100172') === true && at('/login') === false && at('/gb/login') === false && at('/somewhere-new') === null && at('/browse', 'example.com') === null && nf.pageOf({ p: '/x', h: 'evilnetflix.com' }) === '',
    'netflix: signed in or not is read from which of Netflix’s own pages is showing (not known anywhere else)');
  check(at('/') === null && at('/gb/') === null && at('/', 'www.netflix.com', 'CURRENT_MEMBER') === null && at('/', 'www.netflix.com', 'ANONYMOUS') === false && at('/gb/', 'www.netflix.com', 'ANONYMOUS') === false,
    'netflix: its front page is signed out only when Netflix’s own page data says the visitor is anonymous (a member passes through it to /browse)');
  const fm = nf.formOf({ head: 'Enter your info to sign in', notes: ['a', 'b', 'c', 'd'], fields: [{ i: 1, label: 'Email or mobile number', kind: 'email', max: 0 }, { i: 'x', label: 'bad' }, { i: 2, label: 'L'.repeat(90), kind: 'weird', max: 6 }], buttons: [{ i: 3, text: 'Continue', main: 1 }, { i: 4 }, { i: 0, text: 'no' }] });
  check(fm.head === 'Enter your info to sign in' && fm.notes.length === 3 && fm.fields.length === 2 && fm.fields[0].kind === 'email' && fm.fields[1].kind === 'text' && fm.fields[1].label.length === 60 && fm.fields[1].max === 6 && fm.buttons.length === 1 && fm.buttons[0].main === true && nf.formOf({}).fields.length === 0,
    'netflix: what its sign-in page asks for is checked and cut to size before a phone is shown it');
  { // An error the page shows is told apart, and which box it is about (2026-12-12).
    const fe = nf.formOf({ head: 'x', notes: [{ t: 'Incorrect password.', e: true, f: 2 }, { t: 'About your account', e: false, f: 2 }, { t: 'Something went wrong.', e: 1, f: 9 }, 'Plain words'],
      fields: [{ i: 1, kind: 'email' }, { i: 2, kind: 'password' }, { i: 3, kind: 'code', max: 6 }, { i: 4, kind: 'code', num: false }], buttons: [] });
    check(fe.notes.length === 3 && fe.notes[0].error === true && fe.notes[0].near === 2 && fe.notes[1].error === false && fe.notes[1].near === 0 && fe.notes[2].error === true && fe.notes[2].near === 0
      && nf.formOf({ notes: ['Plain words'] }).notes[0].error === false && nf.formOf({ notes: [{ t: '' }, null, 5] }).notes.length === 0 && nf.formOf({ notes: [{ t: 'Not flagged' }] }).notes[0].error === false,
      'sign-in form: a line is an error only when the page marked it so (plain words, or no flag, are not), and is put by a box of the form or none');
    check(fe.fields[2].num === true && fe.fields[3].num === false && !('num' in fe.fields[0]),
      'sign-in form: a code box takes digits alone unless the page’s box said it takes letters');
    let parses = true; try { new Function('return ' + nf.SCRIPTS.READ_FORM); } catch { parses = false; }
    check(parses, 'netflix: its sign-in reader, with the error lines, is sound JavaScript');
  }
  { // TesFlix's own sign-in form (public/signin-form.js), and which screens show it in the card (util.js teslaBrowser).
    const sf = await import('../public/signin-form.js'), ut = await import('../public/util.js');
    check(/type="password"/.test(sf.kindAttrs('password')) && /autocomplete="current-password"/.test(sf.kindAttrs('password')) && /autocomplete="username"/.test(sf.kindAttrs('email')) && /inputmode="email"/.test(sf.kindAttrs('email'))
      && /inputmode="numeric"/.test(sf.kindAttrs('code')) && /autocomplete="one-time-code"/.test(sf.kindAttrs('code')) && sf.kindAttrs('weird') === sf.kindAttrs('text') && /autocomplete="off"/.test(sf.kindAttrs('text')),
      'sign-in form: each kind of box gets its own keyboard and fills (a saved address and password, a code from a message)');
    const bx = (k) => Object.values(sf.boxOf(k)).join(' ');
    check(bx('password') === 'password text current-password' && bx('email') === 'email email username' && bx('number') === 'text numeric one-time-code' && bx('search') === 'search search off' && bx('text') === 'text text off' && bx('<b>') === 'text text off' && bx(undefined) === 'text text off',
      'sign-in form: the live picture’s see-through box takes the type, keyboard and fill of the box touched (email, password, number, search, text)');
    check(sf.signinUrl('netflix', 'AB CD') === '/api/netflix/signin/AB%20CD' && sf.signinUrl('appletv', 'ABCD2345') === '/api/appletv/signin/ABCD2345' && sf.signinUrl('disney', 'ABCD2345') === '/api/web/disney/signin/ABCD2345',
      'sign-in form: each service’s code goes to its own route');
    const T = ut.teslaBrowser;
    check(T('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36 Tesla/2025.20') && T('Mozilla/5.0 (X11; GNU/Linux) AppleWebKit/537.36 (KHTML, like Gecko) Chromium/79.0.3945.130 Chrome/79.0.3945.130 Safari/537.36 Tesla/2020.16.2.1-e99c70fff409') && T('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/140 Safari/537.36')
      && !T('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1') && !T('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/140 Mobile Safari/537.36') && !T('Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)')
      && !T('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15') && !T('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140 Safari/537.36') && !T(''),
      'sign-in form: the vehicle (and desktop Linux, which it can look like) gets the QR code; a phone, a tablet and a computer get the form in the card');
    // The form's improvements (2026-12-12): codes cleaned, Next and Go, the step line, the QR code renewed.
    check(sf.cleanCode('123 456', true, 6) === '123456' && sf.cleanCode('123-456', true, 6) === '123456' && sf.cleanCode(' 12 34 56 78', true, 6) === '123456' && sf.cleanCode('G-12345', true, 0) === '12345'
      && sf.cleanCode('ab 12-cd', false, 6) === 'ab12cd' && sf.cleanCode('AB12.CD', false, 0) === 'AB12CD' && sf.cleanCode('', true, 6) === '' && sf.cleanCode(null, true, 6) === '' && sf.cleanCode('9876543210', true, 0) === '9876543210'
      && /inputmode="text"/.test(sf.kindAttrs('code', false)) && /autocomplete="one-time-code"/.test(sf.kindAttrs('code', false)),
      'sign-in form: a code typed, pasted or filled as “123 456” becomes 123456 before its length is applied; a box that takes letters keeps them, with a keyboard that has them');
    check(sf.enterKey(0, 1) === 'go' && sf.enterKey(0, 2) === 'next' && sf.enterKey(1, 2) === 'go' && sf.enterKey(1, 3) === 'next' && sf.enterKey(2, 3) === 'go',
      'sign-in form: Enter is Next in every box but the last, and Go in the last');
    check(sf.stepLine('Sign in', 'Sign in to Netflix') === '' && sf.stepLine('Sign In', 'Sign in to Disney+') === '' && sf.stepLine('Log in', 'Sign in to Hulu') === '' && sf.stepLine('Sign in to Netflix', 'Sign in to Netflix') === ''
      && sf.stepLine('', 'Sign in to Netflix') === '' && sf.stepLine('Enter your password', 'Sign in to Disney+') === 'Enter your password' && sf.stepLine('Continue with\u00a0Email', 'Sign in to Apple TV') === 'Continue with\u00a0Email'
      && sf.stepLine('Check your email', '') === 'Check your email',
      'sign-in form: the line under the heading is left out when it only says the heading again');
    check(sf.renewIn(600) === 540000 && sf.renewIn(60) === 30000 && sf.renewIn(0) === 540000 && sf.renewIn('x') === 540000 && sf.renewIn(undefined) === 540000,
      'sign-in form: the vehicle’s QR code is made again a minute before its ten minutes run out (half a minute at least)');
    check(sf.newDevice('Hulu') === 'Hulu may ask if it’s you.', 'sign-in form: one line under the form');
  }
  check(JSON.stringify(nf.boxesOf([{ x: 10.4, y: 20, w: 300, h: 50, k: 'email' }, { x: 1, y: 1, w: 2, h: 2, k: 'text' }, null, { x: 5, y: 5, w: 99999, h: 40, k: '<b>' }])) === JSON.stringify([{ x: 10, y: 20, w: 300, h: 50, k: 'email' }, { x: 5, y: 5, w: 1280, h: 40, k: 'text' }]) && nf.boxesOf('x').length === 0,
    'netflix: where its text boxes are is checked and kept inside the screen before a viewer is told');
  check(nf.mayOpen('https://www.netflix.com/browse', true) && nf.mayOpen('https://help.netflix.com/en', true) && nf.mayOpen('about:blank', true)
    && !nf.mayOpen('https://example.com/', true) && !nf.mayOpen('http://www.netflix.com/', true) && !nf.mayOpen('https://netflix.com.evil.example/', true) && !nf.mayOpen('http://192.168.1.1/', true) && !nf.mayOpen('file:///etc/passwd', true)
    && nf.mayOpen('https://www.google.com/recaptcha/x', false) && !nf.mayOpen('http://192.168.1.1/', false) && !nf.mayOpen('http://localhost:8080/', false) && !nf.mayOpen('http://tower/', false) && !nf.mayOpen('http://[::1]/', false) && !nf.mayOpen('http://10.0.0.5/x', false) && !nf.mayOpen('file:///etc/passwd', false),
    'netflix: its tab may show only Netflix’s own pages, and nothing inside them from the server’s own network');
  check(nf.labelOf(' someone@example.com ') === 'someone@example.com' && nf.labelOf('<b>x</b>') === 'bx/b' && nf.labelOf('a') === '' && nf.labelOf('x'.repeat(81)) === '' && nf.labelOf(5) === '',
    'netflix: the account name shown in Settings is plain text of a sensible length, or nothing');
  check(JSON.stringify(nf.fitOf({ w: 1600, h: 800, px: 1820 })) === JSON.stringify({ w: 1600, h: 800, scale: 1.14 }) && nf.fitOf({ w: 99999, h: 800 }) === null && nf.fitOf({ w: 1200, h: 100 }) === null && nf.fitOf({ w: 'x' }) === null && nf.fitOf(null) === null
    && nf.inputOf({ t: 'down', x: 1590, y: 790 }, { w: 1600, h: 800 })[0][1].x === 1590,
    'netflix: the page takes the shape a viewer asks for only when it is a sensible one, and taps are counted in it');
  {
    const nh = await import('../lib/netflix-home.js');
    let parses = true; try { new Function('return ' + nh.HOME_JS); } catch { parses = false; }
    const h = nh.homeOf({ profile: 'Sam', hero: { id: 5, title: 'Hero', kind: 'show', play: 6, art: 'https://occ-0-1.1.nflxso.net/a.webp', logo: 'https://evil.example/x.png', text: 'x'.repeat(900), notes: ['one', 2, 'two', 'three'] },
      rows: [{ title: 'Whatever Netflix calls it this week', cw: true, items: [{ id: 81758875, title: 'Tires', kind: 'show', play: 82096764, at: 1025, len: 1642, art: 'https://occ-0-1.1.nflxso.net/t.jpg' }, { id: 'x', title: 'bad' }, { id: 7, title: '' }] }, { title: 'Empty', items: [] }, null], more: 1 });
    check(parses && h.rows.length === 1 && h.rows[0].cw === true && h.rows[0].items.length === 1 && h.rows[0].items[0].play === '82096764' && h.rows[0].items[0].at === 1025
      && h.hero.logo === '' && h.hero.art.startsWith('https://occ-0-1.1.nflxso.net/') && h.hero.text.length === 400 && h.hero.notes.length === 2 && h.more === true && nh.homeOf({}) === null && nh.homeOf(null) === null,
      'netflix: its front page, as read off its own page, is checked before a page of ours is told it (rows as they come, pictures only from Netflix’s own servers)');
  }
  {
    const nh = await import('../lib/netflix-home.js');
    let ok = true; for (const js of [nh.DOM_JS, nh.TITLE_JS(81758875), nh.TITLE_JS('x; alert(1)')]) { try { new Function('return ' + js); } catch { ok = false; } }
    const t = nh.titlePageOf({ id: 81758875, title: 'Tires', kind: 'show', text: 'About', rating: 'TV-MA', art: 'https://occ-0-1.1.nflxso.net/s.jpg', current: 82096764,
      seasons: [{ n: 1, title: 'Season 1', episodes: [{ id: 81760299, n: 1, title: 'The Initiative', len: 1438, at: 1268, art: 'https://evil.example/a.jpg' }, { id: 'bad', title: 'x' }] }, { n: 2, episodes: [] }] });
    check(ok && !nh.TITLE_JS('x; alert(1)').includes('alert') && t.current === '82096764' && t.seasons.length === 1 && t.seasons[0].episodes.length === 1 && t.seasons[0].episodes[0].art === '' && t.seasons[0].episodes[0].at === 1268 && nh.titlePageOf({ id: 1 }) === null,
      'netflix: a title’s own page (seasons and episodes) is checked the same way, and only a number is ever put in what Netflix is asked');
  }
  {
    const nh = await import('../lib/netflix-home.js');
    const row = (title, id) => ({ title, items: [{ id, title: `T${id}`, kind: 'show', play: id }] });
    const seen = new Set(['Continue Watching for Sam', 'Trending Now']);
    const got = nh.newRows([row('Trending Now', 1), row('New on Netflix', 2), row('New on Netflix', 3), { title: 'Bad', items: [{ id: 'x', title: 'x' }] }, row('Comedies', 4), row('Dramas', 5)], seen, 2);
    check(got.length === 2 && got[0].title === 'New on Netflix' && got[0].items[0].id === '2' && got[1].title === 'Comedies' && seen.has('Comedies') && !seen.has('Dramas')
      && nh.newRows('x', new Set(), 5).length === 0 && nh.newRows([row('A', 1)], new Set(), 0).length === 0,
      'netflix: a further part of a page gives only rows not given already (Netflix repeats some), checked, and no more than the cap leaves room for');
    const kept = (parts, next, count) => ({ parts: Array.from({ length: parts }, () => []), next, count });
    check(nh.further(kept(0, true, 8), 1) && !nh.further(kept(0, false, 8), 1) && nh.further(kept(2, false, 24), 2) && !nh.further(kept(2, false, 24), 3)
      && !nh.further(kept(2, true, nh.MAX_ROWS), 3) && !nh.further(kept(nh.MAX_PARTS - 1, true, 50), nh.MAX_PARTS) && nh.MAX_ROWS === 200
      && nh.rowsOf(Array.from({ length: 250 }, (_, i) => row(`R${i}`, i + 1))).length === nh.MAX_ROWS,
      'netflix: a page grows a part at a time while Netflix has more, parts read already are given again, and it stops at 200 rows (or 30 parts) whatever Netflix says');
  }
  const bad = Object.entries(nf.SCRIPTS).filter(([, src]) => { try { new Function(src); return false; } catch { return true; } }).map(([n]) => n);
  check(bad.length === 0, `netflix: everything it runs inside Netflix's page is sound JavaScript${bad.length ? ' (not: ' + bad.join(', ') + ')' : ''}`);
  {
    // Amazon Prime Video reads its catalogue from each page's embedded data and its own next parts (lib/prime-home.js).
    const ph = await import('../lib/prime-home.js'), pp = await import('../lib/primeplay.js');
    const AMZ = 'https://images-na.ssl-images-amazon.com/images/S/pv-target-images/abc', SON = 'https://m.media-amazon.com/images/S/sonata-images-prod/X/def';
    const pe = (over = {}) => ({ title: 'A Title', displayTitle: 'A Title', titleID: 'B0GJ2T2CJL', entityType: 'Movie', releaseYear: 2026, runtime: '1 h 47 min', maturityRatingBadge: { displayText: 'PG' },
      images: { cover: { url: `${AMZ}._UR1920,1080_CLs%7C1920,1080%7C/G/bundle/BottomRightCardGradient16x9.png,/G/01/logos/channels-logo-white.png%7C0,0,1920,1080+1578,847,263,156_kvf21_.jpg` }, poster2x3: { url: `${AMZ}._UR1000,1500_.jpg` } },
      playbackAction: {}, entitlementCues: { entitlementType: 'Entitled', titleMetadataBadge: { message: 'NEW SEASON' }, highValueMessage: { message: '#4 in the US' } }, ...over });
    check(ph.picOf(pe().images.cover.url, 640) === `${AMZ}._SX640_.jpg` && ph.picOf(`${SON}._UR3840,1440_.jpeg`, 2400) === `${SON}._SX2400_.jpeg` && ph.picOf(`${AMZ}.png`, 480) === `${AMZ}._SX480_.png`
      && ph.logoOf(`${SON}.png`) === `${SON}._SX900_FMpng_.png` && ph.picOf('https://evil.example/x._UR1_.jpg', 640) === '' && ph.picOf('http://m.media-amazon.com/x.jpg', 640) === '' && ph.logoOf('') === '',
      'prime video: a picture is Amazon’s own, cut at its first "._" (Prime Video’s logo and corner shade go) and asked for at the size shown; a logo as a PNG');
    check(ph.sentence('NEW SEASON') === 'New season' && ph.sentence('TOP 10') === 'Top 10' && ph.sentence('') === '' && ph.minutes('1 h 47 min') === 107 && ph.minutes('58 min') === 58 && ph.minutes('2 h') === 120 && ph.minutes('') === 0
      && ph.partOf('The Lord of the Rings: The Rings of Power - Season 3', 'The Lord of the Rings: The Rings of Power') === 'Season 3' && ph.partOf('Shelter', 'Shelter') === '',
      'prime video: badges in sentence case, running times in minutes, a season out of the full name');
    const rental = pe({ titleID: 'B0RENTAL01', entitlementCues: { entitlementType: 'Unentitled', titleMetadataBadge: { message: 'RENT OR BUY' } }, playbackAction: undefined });
    const noPlay = pe({ titleID: 'B0NOPLAY01', playbackAction: undefined }), live = pe({ titleID: 'B0EVENT001', entityType: 'EVENT', images: { hero: { url: `${SON}._UR3840,1440_.jpeg` } } });
    const show = pe({ titleID: 'B0SHOW0001', entityType: 'TV Show', title: 'Rings - Season 3', displayTitle: 'Rings', runtime: undefined, categorizedGenres: { primaryGenre: 'Fantasy', secondaryGenres: ['Adventure', 'Drama'] } });
    const hero = (e) => ({ ...e, images: { hero: { url: `${SON}._UR3840,1440_.jpeg` }, titleLogo: { url: `${SON}.png` } } });
    const cwShow = pe({ titleID: 'B0SHOW0001', entityType: 'TV Show', title: 'Rings - Season 3', displayTitle: 'Rings', progress: { percentage: 0 } }), cwFilm = pe({ titleID: 'B0FILM0001', progress: { percentage: 3.3188 } });
    const raw = { next: '/storefront?serviceToken=v0_Cl0K%3D&startIndex=7&targetId=V2=4AE-_x==', containers: [
      { containerType: 'StandardHero', text: 'Carousel Title', entities: [hero(show), hero(rental), hero(live), hero(pe())] },
      { containerType: 'StandardCarousel', title: '', text: 'Featured Originals and Exclusives', seeMore: { link: { url: '/browse?serviceToken=v0_abc&jic=48%7CCg' } }, entities: [pe(), rental, noPlay, pe()] },
      { containerType: 'StandardCarousel', title: 'Rentals', entities: [rental] },
      { containerType: 'Charts', title: 'Top 10 in the US', entities: [rental, show, pe()] },
      { containerType: 'SuperCarousel', title: 'New since your last visit', entities: [show] },
      { containerType: 'BeardSupportedCarousel', title: 'On now', entities: [pe()] },
      { containerType: 'StandardCarousel', title: 'Continue watching', isContinueWatching: true, entities: [cwShow, cwFilm] },
      { containerType: 'StandardCarousel', title: 'Featured Originals and Exclusives', entities: [show] },
      { containerType: 'LinkWidget', title: 'Links', entities: [] }] };
    const pg = ph.pageOf(JSON.stringify(raw));
    const kinds = pg.rows.map(r => `${r.kind}:${r.title}`).join(' | ');
    check(pg.featured.length === 2 && pg.featured[0].id === 'B0SHOW0001' && pg.featured[0].name === 'Rings' && pg.featured[0].genres.join('/') === 'Fantasy/Adventure' && pg.featured[0].runtime === '' && pg.featured[0].badge === 'New season' && pg.featured[0].line === '#4 in the US'
      && pg.featured[0].hero === `${SON}._SX2400_.jpeg` && pg.featured[0].logo === `${SON}._SX900_FMpng_.png` && pg.featured[1].runtime === '1 h 47 min' && pg.featured[1].rating === 'PG' && pg.featured[1].year === 2026,
      'prime video: the billboard is the included films and shows only (no rental, no live event), its genres found in the other rows by title id');
    { // (a featured season whose row carries another season of the show, with an id of its own; a film is never matched by name)
      const s4 = hero(pe({ titleID: 'B0SHOW0004', entityType: 'TV Show', title: 'Rings - Season 4', displayTitle: 'Rings', runtime: undefined })), film = hero(pe({ titleID: 'B0FILM0009', displayTitle: 'Rings' }));
      const f = ph.featuredOf([{ containerType: 'StandardHero', entities: [s4, film] }, { containerType: 'SuperCarousel', entities: [show] }]);
      check(f[0].genres.join('/') === 'Fantasy/Adventure' && f[1].genres.length === 0 && ph.genresFor(ph.genresOf([{ entities: [show] }]), { id: 'B0OTHER001', name: 'rings', kind: 'TV Show' }).join() === 'Fantasy,Adventure',
        'prime video: a featured season takes the genres of another season of the show when its own aren’t given; a film with the same name doesn’t');
    }
    check(kinds === 'cw:Continue watching | wide:Featured Originals and Exclusives | chart:Top 10 in the US | poster:New since your last visit' && pg.next === raw.next,
      `prime video: rows by kind (Continue watching first, wide, Top 10, posters), a row named only in "text" kept, live channels, links, rentals-only and repeated rows left out (${kinds})`);
    const feat = pg.rows[1], chart = pg.rows[2], cw = pg.rows[0], poster = pg.rows[3];
    check(feat.items.length === 1 && feat.items[0].pic === `${AMZ}._SX640_.jpg` && feat.items[0].badge === 'New season' && feat.more === '/browse?serviceToken=v0_abc&jic=48%7CCg' && !JSON.stringify(pg).includes('RENTAL') && !/rent|buy|\$/i.test(JSON.stringify(pg.rows))
      && chart.items.map(i => i.rank).join(',') === '2,3' && poster.items[0].pic === `${AMZ}._SX480_.jpg` && !chart.more && !cw.more,
      'prime video: only titles included with the membership, never an offer; wide pictures at 640, posters at 480; Top 10 keeps Prime Video’s own places; See more kept where a row has it');
    check(cw.items[0].part === 'Season 3' && !cw.items[0].left && !cw.items[0].pct && cw.items[1].pct === 3.3 && cw.items[1].left === 103,
      'prime video: Continue watching says a show’s season, and a film’s minutes left from its running time and how far along it is');
    check(ph.pageOf('nope') === null && ph.pageOf({}) === null && ph.pageOf({ containers: [] }).rows.length === 0 && ph.pathOf('//evil.example/x') === '' && ph.pathOf('https://evil.example/') === '' && ph.pathOf('/x?a="b') === '' && ph.pathOf('/storefront?a=1') === '/storefront?a=1',
      'prime video: only Prime Video’s own relative addresses are kept for its next parts');
    const g = ph.gridOf({ title: 'Featured', entities: [pe(), rental, pe({ titleID: 'B0OTHER001' })], next: { pageType: 'browse', pageId: 'default', target: 'V2=4AE-_x=', token: 'v0_abc/+=', start: 54, dynamicFeatures: ['A_B', '<x>'], jic: '48|Cg', variant: 'desktopLinux' } });
    const gm = ph.gridMoreOf({ entities: [pe(), pe({ titleID: 'B0NEW00001' })], next: null }, new Set(g.items.map(i => i.id)));
    check(g.kind === 'wide' && g.items.length === 2 && g.next && g.next.start === 54 && g.next.dynamicFeatures.join() === 'A_B' && gm.items.length === 1 && gm.items[0].id === 'B0NEW00001' && gm.next === null
      && ph.gridNextOf({ pageType: 'browse', pageId: 'default', target: 'x', token: 'y', start: -1 }) === null && ph.gridNextOf({ pageType: 'a b', pageId: 'default', target: 'x', token: 'y', start: 1 }) === null,
      'prime video: a row’s own page as a grid of included titles, its next parts without repeats, its paging values checked');
    check(friendAllowed('GET', '/api/prime/home') && friendAllowed('GET', '/api/prime/more') && friendAllowed('GET', '/api/prime/row') && friendAllowed('GET', '/api/prime/search') && friendAllowed('POST', '/api/prime/open') && !friendAllowed('POST', '/api/prime/more'),
      'friends: a friend may browse their own Prime Video page, its further rows and a row’s own page');
    const pbad = [['HOME_JS', ph.HOME_JS], ['moreJs', ph.moreJs('/storefront?a=1')], ['gridJs', ph.gridJs('/browse?a=1')], ['gridMoreJs', ph.gridMoreJs(g.next)], ...Object.entries(pp.SCRIPTS)].filter(([, src]) => { try { new Function('return ' + src); return false; } catch { return true; } }).map(([n]) => n);
    check(!pbad.length, `prime video: everything run inside Prime Video’s page is sound JavaScript${pbad.length ? ' (not: ' + pbad.join(', ') + ')' : ''}`);
    // Its live pages (lib/prime-live.js): Sports, News and Live TV with its guide; only free channels and included events.
    const pl = await import('../lib/prime-live.js');
    const NOW = Date.UTC(2026, 11, 8, 1, 20), H = 3600e3, GTI = 'amzn1.dv.gti.a79a7d84-1390-4331-88be-33622326de60';
    const LOGO = 'https://m.media-amazon.com/images/G/01/LCXO_Station_Logos/abc._SL500_FMpng_.png', ST_ART = 'https://m.media-amazon.com/images/X/lsmP/M/alsm._UX3840_CR0,0,3840,1440_.png';
    const st = (over = {}, sOver = {}) => ({ widgetType: 'LinearStationCard', title: 'ABC News Live', playbackAction: { videoMaterialType: 'Live' }, entitlementCues: { entitlementType: 'Entitled' },
      station: { id: GTI, name: 'ABC News Live', logo: LOGO, heroImage: ST_ART, schedule: [
        { start: NOW - 3 * H, end: NOW - H, title: 'Over', image: { url: `${SON}.jpg` } },
        { start: NOW + H, end: NOW + 2 * H, title: 'Later', image: { url: `${SON}._UR1920,1080_FMpng_.jpg` } },
        { start: NOW - 0.5 * H, end: NOW + H, title: 'On now', image: { url: `${SON}._UR1920,1080_FMpng_.jpg` } }, { start: 'x', end: NOW, title: 'Bad' }], ...sOver }, ...over });
    const paid = st({ entitlementCues: { entitlementType: 'Unentitled' }, playbackAction: undefined }, { id: 'amzn1.dv.gti.00000000-1111-2222-3333-444444444444', name: 'Paid' });
    const ev = (status, badge, over = {}) => ({ entityType: 'EVENT', title: 'Celtics vs. Hawks', displayTitle: 'Celtics vs. Hawks', titleID: 'B0HTGWLL8X', linkId: '0NUPL9LSYVAU4GT93BS4PVNDLO', liveInfo: { status, timeBadge: badge },
      playbackAction: { videoMaterialType: status === 'LIVE' ? 'Live' : 'Feature' }, entitlementCues: { entitlementType: 'Entitled', focusMessage: { message: 'Included with Prime' } },
      images: { cover: { url: `${AMZ}._UR1920,1080_.jpg` }, hero: { url: `${SON}._UR3840,1440_.jpeg` }, titleLogo: { url: `${SON}.png` } }, ...over });
    check(pl.whenOf('Live at 11:30 PM UTC', NOW) === Date.UTC(2026, 11, 8, 23, 30) && pl.whenOf('Tomorrow 2:30 AM UTC', NOW) === Date.UTC(2026, 11, 9, 2, 30) && pl.whenOf('Thu, Dec 10 12:00 AM UTC', NOW) === Date.UTC(2026, 11, 10, 0, 0)
      && pl.whenOf('12:00 AM UTC', NOW) === Date.UTC(2026, 11, 8, 0, 0) && pl.whenOf('Live at 8 PM UTC', NOW) === Date.UTC(2026, 11, 8, 20, 0) && pl.whenOf('Sat, Jan 2 1 PM UTC', NOW) === Date.UTC(2027, 0, 2, 13, 0)
      && pl.whenOf('Live at 8 PM EST', NOW) === 0 && pl.whenOf('', NOW) === 0 && pl.whenOf('13:00 PM UTC', NOW) === 0,
      'prime video live: when an event starts, from its words (UTC, as the hidden browser reads them): today, tomorrow, a date (next year’s in January), anything else unknown');
    const s1 = pl.stationOf(st(), NOW);
    check(s1 && s1.id === 'st-a79a7d84-1390-4331-88be-33622326de60' && pl.stationGti(s1.id) === GTI && pl.stationUrl(s1.id) === `https://www.primevideo.com/station/${GTI}` && s1.airs.map(a => a.t).join() === 'On now,Later'
      && s1.airs[0].pic === `${SON}._SX640_.jpg` && s1.logo === 'https://m.media-amazon.com/images/G/01/LCXO_Station_Logos/abc._SX240_FMpng_.png' && s1.art === 'https://m.media-amazon.com/images/X/lsmP/M/alsm._SX2400_.png'
      && pl.stationOf(paid, NOW) === null && pl.stationOf(st({}, { id: 'amzn1.dv.gti.nope' }), NOW) === null && pl.stationUrl('B0HTGWLL8X') === '' && pl.stationUrl('st-../../x') === '' && pl.stationGti('st-A79A7D84-1390-4331-88be-33622326de60') === '',
      'prime video live: a free channel with its programmes still to end, in order (pictures at 640, its logo a PNG); a paid add-on’s channel left out; only a real channel id becomes a /station/ address');
    const e1 = pl.eventOf(ev('LIVE', '12:00 AM UTC'), NOW), e2 = pl.eventOf(ev('UPCOMING', 'Live at 11:30 PM UTC'), NOW), e3 = pl.eventOf(ev('ENDED', ''), NOW);
    check(e1.state === 'live' && e1.id === '0NUPL9LSYVAU4GT93BS4PVNDLO' && e1.at === Date.UTC(2026, 11, 8) && e1.pic === `${AMZ}._SX640_.jpg` && e1.hero === `${SON}._SX2400_.jpeg` && e1.logo === `${SON}._SX900_FMpng_.png` && e1.line === 'Included with Prime'
      && e2.state === 'soon' && e2.at === Date.UTC(2026, 11, 8, 23, 30) && e3 === null
      && pl.eventOf(ev('LIVE', '1 AM UTC', { entitlementCues: { entitlementType: 'Unentitled', focusMessage: { message: 'Free trial' } }, playbackAction: undefined }), NOW) === null
      && pl.eventOf(ev('LIVE', '1 AM UTC', { entitlementCues: { focusMessage: { message: '' } } }), NOW) === null && pl.eventOf(ev('LIVE', '', { linkId: '../x' }), NOW) === null && pl.eventOf(ev('LIVE', '', { entityType: 'Movie' }), NOW) === null,
      'prime video live: an included event, live or upcoming (with when), by its own page’s id; one that has ended, one behind an add-on, one with no entitlement said, or with an odd id, left out');
    const lraw = { next: '/livetv?startIndex=11&serviceToken=v0_abc', chips: [{ id: 'amzn1-pv-linear-live_tab-filter-all', text: 'All', href: '/livetv?serviceToken=v0_a', on: true }, { id: 'amzn1-pv-linear-live_tab-filter-news', text: 'News', href: '/livetv?serviceToken=v0_n' },
      { id: 'amzn1-pv-linear-live_tab-filter-subscribe', text: 'Subscribe', href: '/livetv?serviceToken=v0_s' }, { id: 'amzn1-pv-linear-live_tab-filter-x', text: 'Evil', href: 'https://evil.example/' }], containers: [
      { containerType: 'StandardHero', entities: [st(), hero(pe()), ev('UPCOMING', 'Tomorrow 2:30 AM UTC', { images: { hero: { url: `${SON}._UR3840,1440_.jpeg` } } }), hero(rental), paid] },
      { containerType: 'BeardSupportedCarousel', title: 'Your live and upcoming events', entities: [ev('LIVE', '12:00 AM UTC'), ev('UPCOMING', 'Live at 11:30 PM UTC', { linkId: '0SECONDEVENT0001' }), ev('LIVE', '1 AM UTC', { linkId: '0PAIDEVENT000001', entitlementCues: { entitlementType: 'Unentitled' }, playbackAction: undefined })] },
      { containerType: 'EpgGroup', title: 'Your stations', entitled: 'Entitled', paging: { pageType: 'home', pageId: 'live', target: 'V2=4AE-_x=', token: 'v0_abc/+=', start: 20, jic: '28|CgVQ' }, entities: [st(), st({}, { id: 'amzn1.dv.gti.11111111-2222-3333-4444-555555555555', name: 'Family Feud' })] },
      { containerType: 'EpgGroup', title: 'AMC+', entitled: 'NotEntitled', paging: { pageType: 'home', pageId: 'live', target: 'other', token: 'other', start: 6 }, entities: [paid, st()] },
      { containerType: 'BeardSupportedCarousel', title: 'National news', entities: [st(), paid, st()] },
      { containerType: 'BeardSupportedCarousel', title: 'More live news with subscription', entities: [paid] },
      { containerType: 'BeardSupportedCarousel', title: 'Game recaps', entities: [{ entityType: 'Short', title: 'Highlights', entitlementCues: {} }] },
      { containerType: 'SuperCarousel', title: 'Sports documentaries', entities: [show, rental] }] };
    const lp = pl.liveOf(JSON.stringify(lraw), NOW);
    const lkinds = lp.rows.map(r => `${r.kind}:${r.title}:${r.items.length}`).join(' | ');
    check(lp.featured.map(f => f.kind).join() === 'Station,Movie,Event' && lp.featured[0].hero === s1.art && lp.featured[2].state === 'soon' && lkinds === 'event:Your live and upcoming events:2 | station:National news:1 | poster:Sports documentaries:1'
      && lp.stations.map(s => s.name).join() === 'ABC News Live,Family Feud' && lp.paging && lp.paging.target === 'V2=4AE-_x=' && lp.paging.start === 20 && lp.next === lraw.next
      && lp.chips.map(c => c.id + (c.on ? '*' : '')).join() === 'all*,news' && lp.chips[1].href === '/livetv?serviceToken=v0_n' && !/Paid|PAID|RENTAL|Subscribe|Free trial/.test(JSON.stringify(lp)),
      `prime video live: the billboard (free channel, included title, included event), rows of events, channels and titles, the guide’s free channels once each with the free group’s paging values, the chips without the paid one; nothing paid (${lkinds})`);
    const sm = pl.stationsMoreOf({ entities: [st(), paid, st({}, { id: 'amzn1.dv.gti.99999999-2222-3333-4444-555555555555', name: 'New one' })], next: { pageType: 'home', pageId: 'live', target: 't', token: 'k', start: 30 } }, new Set([s1.id]), NOW);
    check(sm.stations.map(s => s.name).join() === 'New one' && sm.next.start === 30 && pl.stationsMoreOf('nope').stations.length === 0 && pl.liveOf('nope') === null && pl.liveOf({ containers: [] }).rows.length === 0,
      'prime video live: the guide’s next channels without repeats or paid ones, its paging values checked');
    check(friendAllowed('GET', '/api/prime/guide') && !friendAllowed('POST', '/api/prime/guide'), 'friends: a friend may read their own Prime Video guide');
    // What is on a channel at a moment, from its programmes as read (a channel seen twice gives its programmes twice).
    const airs = [...s1.airs, { b: NOW + 2 * H, e: NOW + 3 * H, t: 'Last' }, ...s1.airs, { b: NaN, e: NOW, t: 'Bad' }];
    const on1 = pl.programmeAt(airs, NOW), on2 = pl.programmeAt(airs, NOW + 1.5 * H), on3 = pl.programmeAt(airs, NOW + 2.5 * H);
    check(on1.title === 'On now' && on1.prog.b === NOW - 0.5 * H && on1.prog.e === NOW + H && on1.next.t === 'Later' && on1.next.b === NOW + H
      && on2.title === 'Later' && on2.next.t === 'Last' && on3.title === 'Last' && on3.next === null
      && pl.programmeAt(airs, NOW + 5 * H) === null && pl.programmeAt(null, NOW) === null && pl.programmeAt([{ b: NOW, e: NOW - 1, t: 'x' }], NOW) === null,
      'prime video live: what is on a channel at a moment, and what follows it, from its programmes in any order; nothing when none is on');
    // Prime Video's own bar in its player (lib/primeplay.js BAR), as read on a real channel (2026-12-08).
    const bar = (o) => JSON.stringify({ title: 'LiveNOW from FOX', next: 'LiveNOW from FOX', val: 42.53, max: 100, spans: [[17.74, 24.79]], times: ['1:42:05', '2:17:55'], mark: null, x: 89.6, y: 632, w: 1100.8, back: 'on', fwd: 'off', live: '', ...o });
    const atLive = pp.barOf(bar()), behindB = pp.barOf(bar({ val: 38.83, spans: [[18.43, 20.4]], times: ['1:33:12', '2:26:48'], mark: 43.22, fwd: 'on', live: 'on' })), noBack = pp.barOf(bar({ spans: [], mark: 42.53, back: 'off' }));
    const near = (a, b) => Math.abs(a - b) < 1;
    check(atLive.bar && atLive.len === 14400 && atLive.into === 6125 && atLive.behind === 0 && near(atLive.back, 3569.8) && atLive.can.back && !atLive.can.live
      && near(behindB.behind, 632.2) && near(behindB.back, 3569.8) && behindB.can.live && noBack.bar && noBack.back === 0 && noBack.behind === 0 && !noBack.can.back
      && pp.barOf(bar({ times: ['LIVE'] })).bar === false && pp.barOf(bar({ times: ['0:00', '0:10'] })).bar === false && pp.barOf(bar({ spans: [[90, 50]] })).back === 0 && pp.barOf('') === null && pp.barOf('[1]').bar === false,
      'prime video live: its own bar read for the programme’s length, how far into it and behind live the picture is, and how far back it allows (nothing drawn: none)');
    const lbad = [['LIVE_JS', pl.LIVE_JS], ['liveMoreJs', pl.liveMoreJs('/livetv?a=1')], ['stationsMoreJs', pl.stationsMoreJs(lp.paging)]].filter(([, src]) => { try { new Function('return ' + src); return false; } catch { return true; } }).map(([n]) => n);
    check(!lbad.length && pl.liveMoreJs('//evil.example/') === 'null' && pl.stationsMoreJs({}) === 'null', `prime video live: what it runs inside Prime Video’s page is sound JavaScript, and only for its own addresses${lbad.length ? ' (not: ' + lbad.join(', ') + ')' : ''}`);
  }
  {
    // Apple TV, a proof (lib/appletv.js): its tab is kept to Apple's own pages, and what it runs in the page is sound.
    const atv = await import('../lib/appletv.js');
    check(atv.mayOpen('https://tv.apple.com/', true) && atv.mayOpen('https://idmsa.apple.com/appleauth/auth/signin', true) && atv.mayOpen('https://appleid.apple.com/', true) && atv.mayOpen('about:blank', true)
      && !atv.mayOpen('https://example.com/', true) && !atv.mayOpen('http://tv.apple.com/', true) && !atv.mayOpen('https://apple.com.evil.example/', true) && !atv.mayOpen('https://notapple.com/', true) && !atv.mayOpen('http://192.168.1.1/', true) && !atv.mayOpen('file:///etc/passwd', true)
      && atv.mayOpen('https://is1-ssl.mzstatic.com/x.jpg', false) && !atv.mayOpen('http://192.168.1.10/admin', false) && !atv.mayOpen('http://localhost:8080/', false) && !atv.mayOpen('http://10.0.0.5/x', false) && !atv.mayOpen('http://[::1]/', false),
      'apple tv: its tab may show only Apple’s own pages over https, and nothing inside them from the server’s own network');
    check(atv.titleUrl('https://tv.apple.com/us/show/severance/umc.cmc.1srk2goyh2q2zdxcx605w8vtx?ctx=1') === 'https://tv.apple.com/us/show/severance/umc.cmc.1srk2goyh2q2zdxcx605w8vtx'
      && atv.titleUrl('/us/movie/a-film/umc.cmc.abc123') === 'https://tv.apple.com/us/movie/a-film/umc.cmc.abc123' && atv.titleUrl('movie/umc.cmc.abc123') === 'https://tv.apple.com/movie/umc.cmc.abc123'
      && atv.titleUrl('https://evil.example/us/show/x/umc.cmc.abc123') === '' && atv.titleUrl('http://tv.apple.com/us/show/x/umc.cmc.abc123') === '' && atv.titleUrl('https://idmsa.apple.com/us/show/x/umc.cmc.abc123') === ''
      && atv.titleUrl('https://tv.apple.com/us/channel/tvs.sbd.4000') === '' && atv.titleUrl('javascript:alert(1)') === '' && atv.titleUrl('') === ''
      && atv.umcOf('https://tv.apple.com/us/show/severance/umc.cmc.1srk2goyh2q2zdxcx605w8vtx') === 'umc.cmc.1srk2goyh2q2zdxcx605w8vtx' && atv.umcOf('https://tv.apple.com/') === '',
      'apple tv: a title is opened only by its own tv.apple.com address or path, and is known by Apple’s id for it');
    const sg = atv.signedOf(JSON.stringify({ h: 'tv.apple.com', p: '/us', s: false, hint: 'sign-in button shown' }));
    check(sg.signedIn === false && sg.page === '/us' && sg.hint === 'sign-in button shown' && atv.signedOf(JSON.stringify({ h: 'tv.apple.com', s: true, hint: 'Signed in as Jamie' })).hint === 'page didn’t answer'
      && atv.signedOf(JSON.stringify({ h: 'evil.example', p: '/x', s: 'yes' })).page === '' && atv.signedOf(JSON.stringify({ h: 'evil.example', s: 'yes' })).signedIn === null && atv.signedOf('').signedIn === null,
      'apple tv: signed in or not is said in fixed words only, never anything the page shows');
    const aw = atv.watchOf(JSON.stringify({ has: true, playing: true, t: '3.5', w: 1920, h: 1080 }));
    check(aw.has && aw.playing && aw.t === 3.5 && aw.w === 1920 && aw.h === 1080 && atv.watchOf('').has === false && atv.watchOf(JSON.stringify({ w: -5 })).w === 0, 'apple tv: what its player says, checked');
    const abad = Object.entries(atv.SCRIPTS).filter(([, src]) => { try { new Function('return ' + src); return false; } catch { return true; } }).map(([n]) => n);
    const atvInfo = atv.infoOf(JSON.stringify({ ep: 'S1, E1 · The Floating-Human-Body-Parts Capital of America', show: 'Bad Monkey', art: 'https://is1-ssl.mzstatic.com/a.jpg' }), 'Bad');
    check(atvInfo.type === 'episode' && atvInfo.title === 'The Floating-Human-Body-Parts Capital of America' && atvInfo.grandparent === 'Bad Monkey' && atvInfo.parentIndex === 1 && atvInfo.index === 1 && atvInfo.thumb === 'https://is1-ssl.mzstatic.com/a.jpg'
      && atv.infoOf('', 'Severance').title === 'Severance' && !atv.infoOf('', '').title && !atv.infoOf(JSON.stringify({ art: 'http://192.168.1.1/x' }), 'X').thumb && atv.infoOf(JSON.stringify({ mt: 'F1' }), 'Card').title === 'F1',
      'apple tv: what is playing is read as Apple’s player shows it (episode, show, season and number), else as the card named it; only Apple’s own pictures');
    check(!abad.length && Object.keys(atv.SCRIPTS).length === 15, `apple tv: everything run inside tv.apple.com’s page is sound JavaScript${abad.length ? ' (not: ' + abad.join(', ') + ')' : ''}`);
    // Its sign-in on TesFlix's own form (2026-12-12): Apple's dialog read across its frames, as FORM read it there.
    const outer = { h: 'tv.apple.com', head: 'Continue with Email', notes: ['Enter your email to sign in with an existing account or create a new one.'], fields: [{ i: 1, label: 'Email', kind: 'email', max: 0, filled: false }], buttons: [{ i: 2, text: 'See how your data is managed...' }, { i: 3, text: 'Continue' }, { i: 4, text: 'Close' }], n: 4 };
    const f1 = atv.appleFormOf([outer]);
    check(f1.head === 'Continue with Email' && f1.fields.length === 1 && f1.fields[0].kind === 'email' && f1.fields[0].i === 1 && f1.buttons.length === 1 && f1.buttons[0].text === 'Continue' && f1.buttons[0].main === true && f1.notes.length === 1,
      'apple tv: its email step, as seen in its dialog, is one Email box and Continue (Close and the data link left out)');
    const f2 = atv.appleFormOf([{ ...outer, fields: [{ ...outer.fields[0], filled: true }] }, { h: 'idmsa.apple.com', head: '', notes: ['Your Apple Account or password was incorrect.'], fields: [{ i: 21, label: 'Email', kind: 'email', filled: true }, { i: 22, label: '', kind: 'password' }], buttons: [{ i: 23, text: 'Continue' }, { i: 24, text: 'Forgot password?' }, { i: 25, text: 'Close' }] }]);
    check(f2.fields.length === 1 && f2.fields[0].i === 22 && f2.fields[0].label === 'Password' && f2.buttons.length === 1 && f2.buttons[0].i === 23 && f2.buttons[0].main && f2.head === 'Continue with Email' && f2.notes.some(n => n.text === 'Your Apple Account or password was incorrect.'),
      'apple tv: a password step in Apple’s inner frame asks for the password alone (the address typed already isn’t asked again), its Continue the inner frame’s, Apple’s error said');
    const f3 = atv.appleFormOf([{ h: 'idmsa.apple.com', head: 'Two-Factor Authentication', notes: [], fields: [{ i: 41, label: '', kind: 'code', max: 6 }], buttons: [{ i: 42, text: 'Didn’t get a verification code?' }, { i: 43, text: 'Use passkey' }] }, null, 'x']);
    check(f3.fields.length === 1 && f3.fields[0].kind === 'code' && f3.fields[0].max === 6 && f3.fields[0].label === 'Code' && f3.buttons.length === 1 && !f3.buttons[0].main && atv.appleFormOf(null).fields.length === 0 && atv.appleFormOf([{ fields: [{ i: 200, kind: 'text' }] }]).fields.length === 0,
      'apple tv: a code in one-digit boxes is one Code box (sent as its last digit is typed, with no main button of Apple’s), and what isn’t a form reads as none');
    const f4 = atv.appleFormOf([{ ...outer, notes: [{ t: 'Check the address.', e: false }] }, { h: 'idmsa.apple.com', head: '', notes: [{ t: 'Check the address.', e: true, f: 21 }, 'Plain'], fields: [{ i: 21, label: 'Email', kind: 'email' }], buttons: [] }]);
    check(f4.notes.filter(n => n.text === 'Check the address.').length === 1 && f4.notes.find(n => n.text === 'Check the address.').error === true && f4.notes.find(n => n.text === 'Check the address.').near === 21 && f4.notes.find(n => n.text === 'Plain').error === false,
      'apple tv: a line said in two frames is said once, an error if either frame marked it, by its box');
    // Two Email boxes (seen on a phone 2026-12-12): Apple's own page and its sign-in frame each have one.
    const inner = (filled) => ({ h: 'idmsa.apple.com', head: '', notes: [], fields: [{ i: 21, label: 'Email', kind: 'email', filled }], buttons: [{ i: 22, text: 'Continue' }, { i: 23, text: 'Close' }] });
    const outerF = (filled) => ({ ...outer, fields: [{ ...outer.fields[0], filled }] });
    const e1 = atv.appleFormOf([outerF(false), inner(false)]), e2 = atv.appleFormOf([outerF(true), inner(false)]), e3 = atv.appleFormOf([outerF(true), inner(true)]);
    check(e1.fields.length === 1 && e1.fields[0].i === 1 && e1.buttons[0].text === 'Continue' && e1.buttons[0].i === outer.buttons.find(b => b.text === 'Continue').i && e1.buttons.filter(b => b.text === 'Continue').length === 1,
      'apple tv: two empty Email boxes are asked for as one, the outer frame’s, with that frame’s Continue');
    check(e2.fields.length === 1 && e2.fields[0].i === 21 && e2.buttons[0].i === 22 && e2.buttons[0].main,
      'apple tv: an address already in the outer box leaves the inner frame’s Email, with its Continue');
    check(e3.fields.length === 0 && e3.buttons.length === 1 && e3.buttons[0].i === 22,
      'apple tv: an address already in both boxes isn’t asked again: the inner frame’s Continue alone');
    // The code step (seen on a phone 2026-12-12): the outer frame's email line and a "Loading" were said under it.
    const c1 = atv.appleFormOf([{ ...outer, fields: [] }, { h: 'idmsa.apple.com', head: 'Two-Factor Authentication', notes: ['Loading', { t: 'Incorrect verification code.', e: true, f: 21 }], fields: [{ i: 21, label: '', kind: 'code', max: 6 }], buttons: [{ i: 22, text: 'Didn’t get a verification code?' }] }]);
    check(c1.head === 'Two-Factor Authentication' && c1.fields.length === 1 && c1.fields[0].max === 6 && c1.notes.length === 1 && c1.notes[0].error && c1.notes[0].near === 21,
      'apple tv: under its code step only that frame’s lines are said (not the outer frame’s email line, not “Loading”)');
    check(/data-tc-d/.test(atv.SCRIPTS.FORM) && /digit/.test(atv.SCRIPTS.FORM), 'apple tv: a row of boxes named “Digit 1” to 6 is read as one code, whatever length each says it takes');
    // After a real address (seen 2026-12-12): Apple's choice of how to sign in, then its password box with no button of its own.
    const outer2 = { h: 'tv.apple.com', head: 'Enter Your Password', notes: [{ t: 'You have an Apple Account associated with this email.', e: false, f: 0 }], fields: [], buttons: [{ i: 1, text: 'Forgot Password?' }, { i: 2, text: 'Close' }] };
    const p1 = atv.appleFormOf([outer2, { h: 'idmsa.apple.com', head: '', notes: [], fields: [{ i: 21, label: 'Sign In to your Apple Account', kind: 'email', filled: true }], buttons: [{ i: 22, text: 'Continue with Password' }, { i: 23, text: 'Sign in with iPhone' }] }]);
    check(p1.head === 'Enter Your Password' && p1.fields.length === 0 && p1.buttons.length === 1 && p1.buttons[0].i === 22 && p1.buttons[0].main,
      'apple tv: its choice after the address is Continue with Password alone (the address isn’t asked again, an iPhone can’t be used from here)');
    const p2 = atv.appleFormOf([outer2, { h: 'idmsa.apple.com', head: '', notes: [], fields: [{ i: 21, label: 'Email', kind: 'email', filled: true }, { i: 22, label: 'Password', kind: 'password', filled: false }], buttons: [] }]);
    check(p2.head === 'Enter Your Password' && p2.fields.length === 1 && p2.fields[0].kind === 'password' && p2.fields[0].i === 22 && p2.buttons.length === 0,
      'apple tv: its password step, as seen, is one Password box under “Enter Your Password”');
    // Opening a title (2026-12-12): its size once it stops growing, Play only on the title's own page, an offer only once it stays.
    check(atv.settled([432, 432, 432]) && atv.settled([240, 360, 432, 432, 432]) && !atv.settled([432, 432]) && !atv.settled([240, 360, 432]) && !atv.settled([432, 432, 0])
      && !atv.settled([0, 0, 0]) && !atv.settled([432, 480, 432]) && !atv.settled(null),
      'apple tv: a picture’s size is taken once its height is the same on three looks, not when it reaches 1080 lines (Chrome on Linux never gets them)');
    const T = 'https://tv.apple.com/us/show/severance/umc.cmc.1srk2goyh2q2zdxcx605w8vtx', at = (href, left = false) => JSON.stringify({ href, left });
    check(atv.onTitle(at(`${T}?ctx=1`), T, 600) && !atv.onTitle(at(T, true), T, 9000) && !atv.onTitle(at('https://tv.apple.com/us/show/x/umc.cmc.other123'), T, 600)
      && atv.onTitle(at('https://tv.apple.com/us/show/x/umc.cmc.other123'), 'https://tv.apple.com/us/episode/y/umc.cmc.ep123456', 4500)
      && !atv.onTitle(at('https://tv.apple.com/robots.txt'), T, 9000) && !atv.onTitle(at('https://tv.apple.com/'), T, 9000) && !atv.onTitle(at(T.replace('https://tv.', 'https://idmsa.')), T, 9000)
      && !atv.onTitle('', T, 9000) && !atv.onTitle(JSON.stringify({ href: T }), T, 9000) && !atv.onTitle(at(T), '', 600)
      && atv.newPage(at(T)) && !atv.newPage(at(T, true)) && !atv.newPage('nope'),
      'apple tv: Play is looked for only on a page loaded since the title was asked for, at the title’s own address (another title’s page only after 4 s, as Apple may show an episode on its show’s)');
    check(!atv.heldFor(0, 10000, 3000) && !atv.heldFor(8000, 10000, 3000) && atv.heldFor(7000, 10000, 3000) && atv.heldFor(1000, 10000, 3000),
      'apple tv: an offer where Play would be says “no subscription” only once it has been seen on every look for 3 s');
    check(atv.on() === (process.platform === 'linux' && process.env.APPLETV !== '0') && atv.listed() === atv.on() && atv.quality() === 'SD',
      'apple tv: on and offered to everyone unless the server switches it off, and said to play in SD');
    {
      // A service's stage from its setting (lib/stage.js): listed unless 0; a feature still being tried (its own `unset`, 'off') is on only with 1.
      const { stage } = await import('../lib/stage.js'), pv = await import('../lib/prime.js');
      const put = (k, v) => { if (v === undefined) delete process.env[k]; else process.env[k] = v; };
      const was = { T: process.env.TC_STAGE_TEST, P: process.env.PRIMEVIDEO, A: process.env.APPLETV };
      const seen = [undefined, '', '1', '0', 'yes'].map(v => { put('TC_STAGE_TEST', v); return `${stage('TC_STAGE_TEST')}/${stage('TC_STAGE_TEST', 'off')}`; });
      check(seen.join(' ') === 'listed/off listed/off listed/listed off/off listed/off',
        `stage: a service is listed unless its setting is 0; a feature that is off by default is on only with 1 (${seen.join(' ')})`);
      const linux = process.platform === 'linux', svc = [undefined, '1', '0'].map(v => { put('PRIMEVIDEO', v); put('APPLETV', v);
        return pv.on() === (linux && v !== '0') && pv.listed() === pv.on() && atv.on() === (linux && v !== '0') && atv.listed() === atv.on(); });
      put('TC_STAGE_TEST', was.T); put('PRIMEVIDEO', was.P); put('APPLETV', was.A);
      check(svc.every(Boolean), `prime video and apple tv: listed when their setting is unset or 1, off with 0 (${svc.join(' ')})`);
    }
    check(friendAllowed('GET', '/api/appletv/status') && friendAllowed('GET', '/api/appletv/check') && friendAllowed('GET', '/api/appletv/home') && friendAllowed('GET', '/api/appletv/row') && friendAllowed('GET', '/api/appletv/room') && friendAllowed('GET', '/api/appletv/search') && friendAllowed('POST', '/api/appletv/signin') && friendAllowed('POST', '/api/appletv/signout') && friendAllowed('POST', '/api/appletv/open') && friendAllowed('POST', '/api/appletv/leave') && friendAllowed('GET', '/api/stream/appletv/umc.cmc.abc123')
      && !friendAllowed('GET', '/api/appletv/first') && !friendAllowed('POST', '/api/appletv/home') && !friendAllowed('POST', '/api/appletv/anything-else'),
      'friends: a friend may use Apple TV with their own Apple Account, and nothing else under its name');
    // Apple TV's catalogue, as its page's own service answers it (lib/appletv-home.js).
    const ah = await import('../lib/appletv-home.js');
    const MZ = 'https://is1-ssl.mzstatic.com/image/thumb';
    const im = (w, h, host = 'is1-ssl.mzstatic.com', c = '') => ({ url: `https://${host}/image/thumb/Abc/{w}x{h}${c}.{f}`, width: w, height: h });
    const ai = (type, title, url, images, more = {}) => ({ type, title, id: 'umc.cmc.x', url, images, ...more });
    const show = (n, images, more) => ai('Show', `Show ${n}`, `https://tv.apple.com/us/show/show-${n}/umc.cmc.abc${n}def?ctx_brand=tvs.sbd.4000`, images, more);
    const araw = { data: { canvas: { nextToken: '20', shelves: [
      { displayType: 'epicStageWithUpsell', header: { title: 'Featured' }, items: [ai('Brand', 'Get a bundle', 'https://tv.apple.com/us/channel/x/tvs.sbd.1000608', { shelfImageBackground: im(3840, 2160) }),
        show(1, { contentLogo: im(4566, 684), shelfImageBackground: im(4320, 3240, undefined, '{c}'), shelfItemOverlayImage: im(1210, 880), shelfImageBackgroundTall: im(1680, 3636) },
          { badge: 'New Season', localizedType: 'TV Show', explainabilityLine: '#1 Show on Apple TV', rating: { displayName: 'TV-MA' }, genres: [{ name: 'Comedy' }, { name: 'Drama' }, { name: 'Crime' }] })] },
      { displayType: 'upNextLockup', header: { title: 'Continue Watching' }, items: [] },
      { displayType: 'epicShowcase', header: { title: 'Award Nominees' }, items: [show(7, { shelfItemImage: im(1680, 3636, undefined, 'EST.TVAESD01'), contentLogo: im(900, 300) }, { longNote: 'Spies, back.', localizedType: 'TV Show', genres: [{ name: 'Thriller' }] })] },
      { displayType: 'chart', header: { title: 'Top 10 TV Shows' }, items: [show(2, { posterArt: im(2000, 3000, undefined, 'CA.TVA23C01'), shelfItemImage: im(1680, 3636, undefined, 'nr'), transitionImage: im(4320, 3240, undefined, 'sr'), contentLogo: im(900, 300) }, { genres: [{ name: 'Comedy' }] }),
        ai('Movie', 'A Film', 'https://tv.apple.com/us/movie/a-film/umc.cmc.film1234', { posterArt: im(2000, 3000) }),
        ai('Movie', 'Elsewhere', 'https://evil.example/us/movie/a-film/umc.cmc.film1234', { posterArt: im(2000, 3000) }),
        ai('Show', 'Foreign picture', 'https://tv.apple.com/us/show/x/umc.cmc.foreign1', { posterArt: im(2000, 3000, 'evil.example') }),
        ai('Episode', 'An Episode', 'https://tv.apple.com/us/episode/x/umc.cmc.ep123456', { posterArt: im(2000, 3000) })] },
      { displayType: 'channelUpsell', header: { title: 'Subscribe' }, items: [show(3, { posterArt: im(2000, 3000) })] },
      { displayType: 'brick', title: 'Great Movies', items: [ai('Movie', 'Wide\u0007One', 'https://tv.apple.com/us/movie/wide-one/umc.cmc.wide1234', { shelfImageBackground: im(8640, 4860), shelfItemImage: im(1680, 3636, undefined, 'BDT.TVA23D01'), contentLogo: im(4000, 300, undefined, 'bb') }, { genres: [{ name: 'Sci-Fi' }] })] },
      { displayType: 'lockup', id: 'uts.col.tv-plus-newest-releases', nextToken: '1:0:20', header: { title: 'New Releases' }, items: [show(4, { shelfImageBackground: im(3840, 2160), shelfItemImage: im(2000, 3000, undefined, 'CA.TVA23C01') })] },
      { displayType: 'lockup', id: 'uts.col.bad id', nextToken: '1:0:20', header: { title: 'Odd id' }, items: [show(5, { shelfItemImage: im(2000, 3000) })] },
      { displayType: 'lockup', header: { title: 'Only brands' }, items: [ai('Brand', 'MLS', 'https://tv.apple.com/us/channel/mls/tvs.sbd.7000', {})] }] } } };
    const ahm = ah.homeOf(JSON.stringify(araw));
    const kinds = ahm && ahm.rows.map(r => `${r.kind}:${r.title}:${(r.items || []).length}`).join('|');
    check(ahm && ahm.featured.length === 1 && ahm.featured[0].id === '/us/show/show-1/umc.cmc.abc1def' && ahm.featured[0].bg === `${MZ}/Abc/2400x1350sr.jpg` && ahm.featured[0].bgSmall === `${MZ}/Abc/640x360sr.jpg`
      && ahm.featured[0].logo === `${MZ}/Abc/1100x165.png` && ahm.featured[0].over === `${MZ}/Abc/726x528.png` && ahm.featured[0].badge === 'New Season' && ahm.featured[0].type === 'TV Show'
      && ahm.featured[0].genres.join() === 'Comedy,Drama' && ahm.featured[0].rating === 'TV-MA' && ahm.featured[0].line === '#1 Show on Apple TV' && ahm.next === '20'
      && kinds === 'upnext:Continue Watching:0|showcase:Award Nominees:1|chart:Top 10 TV Shows:2|brick:Great Movies:1|lockup:New Releases:1|lockup:Odd id:1',
      `apple tv: its page reads as the billboard's titles (the offer dropped) and rows in Apple's own kinds, Continue Watching's place kept (brands, offers, episodes and empty shelves dropped) (${kinds})`);
    const [, sc, ch, br, nr, odd] = ahm.rows;
    check(sc.items[0].pic === `${MZ}/Abc/680x850EST.TVAESD01.webp` && sc.items[0].note === 'Spies, back.' && sc.items[0].type === 'TV Show' && sc.items[0].genre === 'Thriller'
      && ch.items[0].pic === `${MZ}/Abc/366x549CA.TVA23C01.webp` && ch.items[0].genre === 'Comedy' && ch.items[1].kind === 'movie' && ch.items[1].id === '/us/movie/a-film/umc.cmc.film1234'
      && br.items[0].title === 'Wide One' && br.items[0].pic === `${MZ}/Abc/366x549BDT.TVA23D01.webp` && br.items[0].logo === `${MZ}/Abc/300x23bb.png` && br.items[0].genre === 'Sci-Fi'
      && nr.items[0].pic === `${MZ}/Abc/366x549CA.TVA23C01.webp` && nr.shelf === 'uts.col.tv-plus-newest-releases' && nr.next === '1:0:20' && !odd.shelf && !odd.next,
      'apple tv: each row kind takes the picture Apple made for its shape (showcase 4:5, chart and brick and lockup posters, a brick’s logo), each template’s own crop code kept; a row says how to ask for more of it only by Apple’s own id and token');
    // (The pictures Apple's answer carries, one of each template seen 2026-12-07: every card's address is whole, with the template's own crop code.)
    const tpl = ['CA.TVA23C01', 'EST.TVAESD01', 'BDT.TVA23D01', 'BDT.TVAES01', 'nr', 'sr', ''];
    const filled = tpl.map(c => ah.picOf({ url: `${MZ}/Xyz/{w}x{h}${c}.{f}?color=170231`, width: 1680, height: 3636 }, 366, 549, 'webp'));
    check(filled.every((u, i) => u === `${MZ}/Xyz/366x549${tpl[i]}.webp?color=170231`) && ah.picOf(im(4320, 3240, undefined, '{c}'), 2400, 1350, 'jpg', 'sr') === `${MZ}/Abc/2400x1350sr.jpg` && ah.picOf(im(4320, 3240, undefined, '{c}'), 640) === `${MZ}/Abc/640x480.jpg`
      && ah.picOf(im(2000, 3000), 400) === `${MZ}/Abc/400x600.jpg` && ah.picOf(im(100, 100), 50, 50, 'gif') === '' && ah.picOf(im(100, 100, undefined, '{c}'), 50, 50, 'jpg', 'a/b') === '' && ah.picOf(im(100, 100), 99999) === ''
      && ah.logoOf(im(1000, 1000), 300, 120) === `${MZ}/Abc/120x120.png` && ah.logoOf({}, 300, 120) === '',
      'apple tv: a picture is asked for at the size its card draws, keeping the crop code its template carries (or the one asked for where the template leaves it open)');
    check(!JSON.stringify(ahm).includes('evil.example') && ah.picOf(im(100, 100, 'mzstatic.com.evil.example'), 50) === '' && ah.picOf({ url: 'http://is1-ssl.mzstatic.com/a/{w}x{h}.{f}', width: 1, height: 1 }, 50) === '' && ah.picOf({ url: 'https://is1-ssl.mzstatic.com/a/{w}x{h}.{x}', width: 1, height: 1 }, 50) === ''
      && ah.linkOf('https://tv.apple.com/us/show/x/umc.cmc.abc123', 'show') === '/us/show/x/umc.cmc.abc123' && ah.linkOf('https://tv.apple.com/us/show/x/umc.cmc.abc123', 'movie') === '' && ah.linkOf('https://tv.apple.com.evil.example/us/show/x/umc.cmc.abc123') === '' && ah.linkOf('http://tv.apple.com/us/show/x/umc.cmc.abc123') === '' && ah.linkOf('https://tv.apple.com/us/channel/x/tvs.sbd.4000') === ''
      && atv.titleUrl(ch.items[0].id) === 'https://tv.apple.com/us/show/show-2/umc.cmc.abc2def' && ah.homeOf({}) === null && ah.homeOf('not json') === null && ah.homeOf(null) === null && ah.homeOf({ data: { canvas: { shelves: [] } } }).rows.length === 0,
      'apple tv: pictures only from Apple’s own picture servers over https, and a title only by its own tv.apple.com address (what opens it)');
    // The rest of Apple's page, and of its rows: the channel's next part joined on, a row's further titles, Apple's collections.
    const part2 = ah.homeOf({ data: { canvas: { shelves: [
      { displayType: 'brick', title: 'Browse All Apple Originals', items: [ai('Room', 'C﻿o﻿ming to Apple TV', 'https://tv.apple.com/us/room/coming-to-appletv/edt.item.62e4314e-8707', { shelfItemImage: im(2000, 3000, undefined, 'sr') }, { id: 'edt.item.62e4314e-8707' }),
        ai('Room', 'Kids & Family', 'https://tv.apple.com/us/room/kids--family/uts.room.kids-tv-plus', { shelfItemImage: im(2000, 3000, undefined, 'sr') }, { id: 'uts.room.kids-tv-plus' }),
        ai('Room', 'Elsewhere', 'https://tv.apple.com/us/room/x/uts.room.other', { shelfItemImage: im(2000, 3000) }, { id: 'uts.room.kids-tv-plus' })] },
      { displayType: 'lockup', id: 'uts.col.tv-plus-must-see-hits', nextToken: '1:0:20', header: { title: 'Must-See Hits' }, items: [show(6, { shelfItemImage: im(2000, 3000, undefined, 'CA.TVA23C01') })] }] } } });
    const both = ah.joinHome(ahm, part2), rooms = both.rows.find(r => r.kind === 'rooms');
    check(both.rows.length === 8 && both.next === '' && rooms.title === 'Browse All Apple Originals' && rooms.items.length === 2 && rooms.items[0].title === 'Coming to Apple TV' && rooms.items[0].room === 'edt.item.62e4314e-8707' && rooms.items[1].room === 'uts.room.kids-tv-plus'
      && rooms.items[0].pic === `${MZ}/Abc/366x549sr.webp` && !rooms.next && both.rows[7].shelf === 'uts.col.tv-plus-must-see-hits'
      && ah.roomIdOf('uts.room.kids-tv-plus') && !ah.roomIdOf('../x') && !ah.roomIdOf('edt.item.a/b') && ah.shelfIdOf('uts.col.a-b') && !ah.shelfIdOf('uts.col.a b') && ah.tokenOf('1:0:20') === '1:0:20' && ah.tokenOf('a&b') === '' && ah.tokenOf(10) === '10',
      'apple tv: the page’s second part joins on after the first, its collections drawn as tiles (by Apple’s own id for each, invisible joiners taken out of names)');
    const more = ah.shelfOf({ data: { shelf: { displayType: 'lockup', id: 'uts.col.tv-plus-newest-releases', items: [show(8, { shelfItemImage: im(2000, 3000, undefined, 'CA.TVA23C01') }), ai('Brand', 'x', 'https://tv.apple.com/us/channel/x/tvs.sbd.1', {})] } } });
    const room = ah.roomOf({ data: { canvas: { title: 'Sci-Fi on Apple TV', shelves: [{ displayType: 'epicStage', items: [show(9, { shelfImageBackground: im(4320, 3240, undefined, '{c}') })] },
      { displayType: 'lockup', items: [show(9, { shelfItemImage: im(2000, 3000) }), show(10, { shelfItemImage: im(2000, 3000) })] }, { displayType: 'trailerLockup', items: [ai('Extra', 'Trailer', 'https://tv.apple.com/us/clip/x/umc.cmc.clip1234', {})] }, { displayType: 'lockup', items: [show(10, { shelfItemImage: im(2000, 3000) })] }] } } });
    check(more && more.kind === 'lockup' && more.items.length === 1 && more.items[0].title === 'Show 8' && more.next === '' && ah.shelfOf({}) === null
      && room && room.title === 'Sci-Fi' && room.items.map(i => i.title).join() === 'Show 9,Show 10' && ah.roomOf('x') === null,
      'apple tv: a row’s further titles read as its first ones; a collection reads as one grid, each title once and nothing but titles');
    // Continue Watching, as Apple's front page draws it (UPNEXT_JS).
    const cwRaw = { drawn: true, cards: [
      { href: 'https://tv.apple.com/us/episode/the-floating-human-body-parts-capital-of-america/umc.cmc.6x8cru5l4mqdm2bif6k2ewa7r?showId=umc.cmc.2qoep59s6qukjonprttysfs8x', label: 'Bad Monkey, The Floating-Human-Body-Parts Capital of America, S1, E1, 59 min left', pic: `${MZ}/eq7/580x386KF.TVALC03.webp?color=810E15&style=s`, frac: null },
      { href: 'https://tv.apple.com/us/episode/a-quiet-life/umc.cmc.7ejiafs0ka6559me3pe42nxzo', label: 'Dark Matter, A Quiet Life, S2, E1, 53 min left', pic: `${MZ}/x/580x386.webp`, frac: 0.25 },
      { href: 'https://tv.apple.com/us/show/x/umc.cmc.abc123', label: 'A show, not an episode', pic: `${MZ}/x/1.webp` },
      { href: 'https://evil.example/us/episode/x/umc.cmc.abc123', label: 'Elsewhere, x, S1, E1', pic: `${MZ}/x/1.webp` },
      { href: 'https://tv.apple.com/us/episode/y/umc.cmc.yyy123', label: 'Foreign picture, y, S1, E2', pic: 'https://evil.example/x.webp' },
      { href: 'https://tv.apple.com/us/episode/z/umc.cmc.zzz123', label: 'No numbers here', pic: `${MZ}/z/1.webp`, frac: 7 },
      ...Array.from({ length: 14 }, (_, i) => ({ href: `https://tv.apple.com/us/episode/e/umc.cmc.many${i}00`, label: `Show, Ep, S1, E${i + 1}`, pic: `${MZ}/m/1.webp` }))] };
    const cw = ah.upNextOf(JSON.stringify(cwRaw));
    check(cw && cw.drawn && cw.items.length === 12 && cw.items[0].id === '/us/episode/the-floating-human-body-parts-capital-of-america/umc.cmc.6x8cru5l4mqdm2bif6k2ewa7r' && cw.items[0].show === 'Bad Monkey' && cw.items[0].title === 'The Floating-Human-Body-Parts Capital of America'
      && cw.items[0].code === 'S1, E1' && cw.items[0].left === '59 min left' && cw.items[0].frac === null && cw.items[0].pic.endsWith('580x386KF.TVALC03.webp?color=810E15&style=s') && cw.items[1].frac === 0.25
      && cw.items[2].title === 'No numbers here' && cw.items[2].frac === null && !JSON.stringify(cw).includes('evil.example') && !cw.items.some(i => i.id.includes('/show/'))
      && atv.titleUrl(cw.items[0].id) === 'https://tv.apple.com/us/episode/the-floating-human-body-parts-capital-of-america/umc.cmc.6x8cru5l4mqdm2bif6k2ewa7r' && ah.upNextOf('x') === null && ah.upNextOf({ drawn: false, cards: [] }).items.length === 0,
      'apple tv: Continue Watching is episodes of tv.apple.com only (what opens them), with Apple’s own pictures, its words cut to the show, the episode, its number and the time left, at most 12');
    const ahbad = [['CANVAS_JS', ah.CANVAS_JS], ['canvasJs next', ah.canvasJs('10')], ['SEARCH_JS', ah.SEARCH_JS('severance')], ['SEARCH_JS quoted', ah.SEARCH_JS('a"); alert(1); ("')], ['SHELF_JS', ah.SHELF_JS('uts.col.tv-plus-newest-releases', '1:0:20')], ['ROOM_JS', ah.ROOM_JS('uts.room.kids-tv-plus')], ['UPNEXT_JS', ah.UPNEXT_JS]]
      .filter(([, src]) => { try { new Function('return ' + src); return false; } catch { return true; } }).map(([n]) => n);
    check(!ahbad.length && !/\balert\(1\); \(/.test(ah.SEARCH_JS('a"); alert(1); ("').replace(/"(?:[^"\\]|\\.)*"/g, '""')) && ah.SHELF_JS('uts.col.x"); alert(1); ("', '1') === 'null' && ah.SHELF_JS('uts.col.x', 'a"b') === 'null' && ah.ROOM_JS('edt.item.x"); alert(1)') === 'null' && ah.canvasJs('a"b') === ah.CANVAS_JS,
      `apple tv: what it runs in tv.apple.com’s page to read its catalogue is sound JavaScript, and words, ids and tokens stay what they are${ahbad.length ? ' (not: ' + ahbad.join(', ') + ')' : ''}`);
    // The parameters Apple's page asks its service with, kept for a page that is behind another service's and asks nothing (2026-12-08).
    const asked = '?caller=web&locale=en-US&pfm=web&sf=143441&utscf=OjAAAAEAAAAAAAIAEAAAACMAKwAtAA~~&utsk=6e3013c6d6fae3c2::::::9318c17fb39d6b01&v=90&nextToken=10&searchTerm=x';
    const kept = ah.paramsOf(asked), keptP = new URLSearchParams(kept);
    let withOk = true; try { new Function('return ' + ah.withAsk(ah.CANVAS_JS, kept)); new Function('return ' + ah.withAsk(ah.SEARCH_JS('x'), kept)); } catch { withOk = false; }
    check([...keptP.keys()].join() === 'caller,locale,pfm,sf,utscf,utsk,v' && keptP.get('utsk') === '6e3013c6d6fae3c2::::::9318c17fb39d6b01' && keptP.get('utscf').endsWith('~~') && ah.paramsOf(kept) === kept
      && ah.paramsOf('?caller=web&v=90') === '' && ah.paramsOf('?utsk=a"b') === '' && ah.paramsOf('?utsk=a&caller=we b') === 'utsk=a' && ah.paramsOf(null) === '' && ah.paramsOf('x'.repeat(3000)) === ''
      && ah.withAsk('js', '') === 'js' && ah.withAsk('js', '?caller=web') === 'js' && withOk && !ah.withAsk('js', '?utsk=a";alert(1);"').includes('alert'),
      'apple tv: the parameters its page asked its service with are kept as Apple’s own short words only, a key among them, and handed to the page’s scripts as data');
    const why = ah.whyOf(JSON.stringify({ why: 'asked nothing', n: 49, own: 0, hid: true, extra: 'x' })), why2 = ah.whyOf({ why: 'answered', s: 401, own: 2, os: 200, n: -4 });
    check(why && why.why === 'asked nothing' && why.n === 49 && why.hid === true && !('extra' in why) && why2.s === 401 && why2.os === 200 && why2.n === 0 && why2.hid === false
      && ah.whyOf({ why: 'your name here' }) === null && ah.whyOf('nope') === null && ah.homeOf(JSON.stringify({ why: 'asked nothing' })) === null && ah.shelfOf({ why: 'no key' }) === null,
      'apple tv: a read that gave nothing says why in fixed words and numbers, and is never taken for a catalogue');
    const facts = atv.factsOf({ b: { at: Date.now() - 14000 }, parked: false, lastRead: { why: 'asked nothing', n: 49, hid: true, kept: false, ms: 11200 } }, { page: '/us/search', hint: 'player says signed in' });
    const facts2 = atv.factsOf({ b: { at: Date.now() - 900000 }, parked: false, lastRead: { why: 'answered', s: 403, own: 0, kept: true, ms: 800 } }, { page: '/', hint: 'account menu shown' });
    check(facts === 'browser up 14 s; tab on /us/search, behind another service’s; Apple’s page asked its service: no (49 requests in all); parameters kept: no; tried for 11 s; sign-in: player says signed in'
      && facts2.includes('asked with the kept parameters: 403') && facts2.includes('parameters kept: yes') && atv.factsOf({ parked: true }, { hint: 'tab put away' }).includes('; tab put away;') && !/\n|https?:/.test(facts + facts2),
      'apple tv: the Admin page’s line for a catalogue that came back empty: how new the browser was, where the tab was, whether Apple’s page asked its service, and the sign-in');
    const prp = await import('../lib/primeplay.js');
    const pf = prp.factsOf({ b: { at: Date.now() - 31000 } }, 'home', { h: 'www.primevideo.com', p: '/region/na/storefront', data: false, signIn: false, shown: false });
    check(pf === 'browser up 31 s; page home; tab on /region/na/storefront, behind another service’s; its rows’ data: not there; sign-in: no Sign In shown'
      && prp.factsOf({}, 'live', { h: 'www.amazon.com', p: '/ap/signin', data: false, signIn: true, shown: true }).includes('tab on not Prime Video’s;') && prp.factsOf({}, 'tv', {}).includes('browser up not known'),
      'prime video: the Admin page’s line for a catalogue that came back empty, in the same words as Apple TV’s');
    const bw = await import('../lib/browser.js');
    bw.onUsing('test-busy', () => true); bw.onUsing('test-idle', () => false);
    check(bw.mayTake({ front: '' }, 'appletv') && bw.mayTake({ front: 'appletv' }, 'appletv') && bw.mayTake({ front: 'test-idle' }, 'appletv') && !bw.mayTake({ front: 'test-busy' }, 'appletv')
      && !bw.mayTake({ front: 'spotify' }, 'prime') && !bw.mayTake(null, 'prime') && bw.mayTake({ front: 'appletv', uid: 'nobody' }, 'prime'),
      'browser: a service’s read brings its tab up only over one that is idle; never over one being seen or heard, or one that hasn’t said (Spotify’s music)');
  }
  {
    // Disney+'s pages, asked for at once as its own app asks for them (lib/disney-home.js).
    const dh = await import('../lib/disney-home.js');
    const vm = await import('node:vm');
    const id = (n) => `0000000${n}-aaaa-bbbb-cccc-dddddddddddd`.slice(-36);
    const im = (n, k) => `${k}0000000-0000-0000-0000-00000000000${n}`;
    const item = (n, title, page = `entity-${id(n)}`) => ({ visuals: { title, description: { medium: `About ${title}.` }, artwork: { standard: {
      tile: { '1.78': { imageId: im(n, 'a') }, '0.71': { imageId: im(n, 'b') } }, background: { '1.78': { imageId: im(n, 'c') } }, title_treatment: { '3.32': { imageId: im(n, 'd') } } } } },
      actions: [{ pageId: page }] });
    const page = { data: { page: { containers: [
      { type: 'set', visuals: { name: 'Home' }, style: { name: 'hero_immersive' }, items: [item(1, 'A Series')] },
      { type: 'set', id: 'set-1', visuals: { name: 'Recommended ' }, style: { name: 'poster_vertical' }, pagination: { totalCount: 4 }, items: [item(2, 'A Film'), item(2, 'A Film'), item(3, 'A Collection', 'page-xyz')] },
      { type: 'set', visuals: { name: 'Continue Watching' }, style: { name: 'continue_watching' }, items: [item(1, 'A Series')] },
      { type: 'nestingGroup', visuals: { name: 'Brands' }, items: [] }] } } };
    const run = async (pathname, headers = { authorization: 'Bearer x', 'x-bamsdk-version': '1' }, cat = '', ref = '', src = '') => {
      const asked = [];
      const fetch = async (u, o) => { asked.push([u, o && o.headers && o.headers.authorization]); const j = /deeplink\?refId=home&/.test(u) ? { data: { deeplink: { actions: [{ pageId: 'page-abc' }] } } } : /\/page\/page-abc\?/.test(u) ? JSON.parse(JSON.stringify(page)) : /\/set\/set-1\?limit=100&offset=3$/.test(u) ? { data: { set: { items: [item(4, 'Later Film')] } } }
        : /\/search\?query=a%20film$/.test(u) ? { data: { page: { containers: [{ type: 'set', items: [item(2, 'A Film'), item(3, 'A Collection', 'page-xyz'), item(2, 'A Film')] }] } } } : /\/search\?query=nothing$/.test(u) ? { data: { page: { containers: [] } } } : null; return { ok: !!j, json: async () => j }; };
      const raw = await vm.runInNewContext(src || (ref ? dh.readJs(cat, ref) : cat ? dh.readJs(cat) : dh.READ_JS), { fetch, location: { pathname }, window: { __tcDis: headers ? { headers, version: 'v1.21' } : null }, setTimeout, encodeURIComponent, JSON, Promise, String, Number, Math });
      return { raw, asked };
    };
    const { raw, asked } = await run('/en-gb/home');
    const h = dh.homeOf(raw);
    check(asked.length === 2 && asked.every(([u, a]) => u.startsWith('https://disney.api.edge.bamgrid.com/explore/v1.21/') && a === 'Bearer x') && /enhancedContainersLimit=60/.test(asked[1][0])
      && (await run('/browse/search')).raw === null && (await run('/browse/entity-x')).raw === null,
      'disney+: a page is asked for once (its id, then its rows all filled), of its own catalogue service with the app’s own sign-in; search and a title’s page read as nothing');
    check(h && h.hero.length === 1 && h.hero[0].id === `/browse/entity-${id(1)}` && h.hero[0].art.includes(im(1, 'c')) && h.hero[0].logo.includes(im(1, 'd')) && h.hero[0].about === 'About A Series.'
      && h.rows.map(r => `${r.title}:${r.shape}:${r.items.length}`).join('|') === 'Recommended:poster:1|Continue Watching:wide:1'
      && h.rows[0].items[0].art === `https://disney.images.edge.bamgrid.com/ripcut-delivery/v2/variant/disney/${im(2, 'b')}/compose?format=webp&width=400` && h.rows[1].items[0].art.includes(im(1, 'a')),
      'disney+: its banner row as the hero, its rows of titles (collections and repeats dropped) as posters or tiles as it draws them');
    const c = await run('/home', undefined, 'recommended'), ch = dh.homeOf(c.raw);
    check(ch && ch.rows.length === 1 && ch.rows[0].title === 'Recommended' && ch.rows[0].items.map(t => t.title).join('|') === 'A Film|Later Film' && c.asked.length === 3
      && (await run('/home', undefined, 'No Such Category')).raw === null,
      'disney+: one of a page\u2019s categories (its chips don\u2019t change its address) reads as that row alone, all its titles at once; a category it hasn\u2019t reads as nothing');
    check(dh.linkOf(`entity-${id(9)}`) === `/browse/entity-${id(9)}` && dh.linkOf('page-abc') === '' && dh.linkOf('entity-../x') === '' && dh.pic('../evil', 400) === '' && dh.pic('https://evil.example/x', 400) === ''
      && (await run('/home', null).catch(() => ({ raw: 'threw' }))).raw === null && dh.homeOf('not json') === null && dh.homeOf({ rows: [] }).rows.length === 0,
      'disney+: a title only by its own page’s id, a picture only by its id on its own picture server; before the app has asked anything, nothing is asked');
    // Asked for by name from another of its pages (where its tab rests), and its search asked of the service itself.
    const far = await run('/browse/search', undefined, '', 'home'), t0 = Date.now(), cold = await run('/browse/search', null, '', 'home');
    check(dh.homeOf(far.raw).rows.length === 2 && far.asked.length === 2 && cold.raw === null && !cold.asked.length && Date.now() - t0 < 1000 && dh.readJs('', 'bad ref"').includes('REF = ""') && dh.refs.home === 'home' && dh.refs.watchlist === 'watchlist' && dh.homeOf(far.raw).empty === false
      && dh.homeOf({ rows: [], tabs: [], empty: true }).empty === true && dh.homeOf({ rows: [], tabs: [] }).empty === false,
      'disney+: a page is asked for by its name from any other page of its own; where the app hasn’t asked yet, nothing is asked and nothing waited for');
    page.data.page.style = { name: 'standard_emphasis_with_navigation' };
    const tabbed = dh.homeOf((await run('/browse/search', undefined, 'recommended', 'home')).raw); delete page.data.page.style;
    check(tabbed.tabs.join('|') === 'Home|Recommended|Continue Watching' && tabbed.rows.length === 1 && dh.homeOf(far.raw).tabs.length === 0, 'disney+: a page drawn with its rows as tabs says their names (its categories), a category chosen or not; another page has none');
    const found = dh.foundOf((await run('/browse/search', undefined, '', '', dh.searchJs('a film'))).raw), none = dh.foundOf((await run('/home', undefined, '', '', dh.searchJs('nothing'))).raw);
    check(found.length === 1 && found[0].id === `/browse/entity-${id(2)}` && found[0].title === 'A Film' && found[0].art.includes(im(2, 'a')) && Array.isArray(none) && !none.length
      && dh.foundOf((await run('/home', null, '', '', dh.searchJs('a film'))).raw) === null && dh.foundOf((await run('/home', undefined, '', '', dh.searchJs('refused'))).raw) === null,
      'disney+: a search is asked of its service: its titles once each, none found is none, and one that can’t be asked says so (the page is searched instead)');
    // A film's length and place, read in the service's player page (lib/seek.js LENGTH), as Disney+'s was seen 2026-12-12.
    const { LENGTH } = await import('../lib/seek.js');
    const len = (v, bars = [], ad = null) => new Function('v', 'document', '__ad', LENGTH + '; return { t, dur, from };')(v, { querySelectorAll: (q) => (/slider/.test(q) ? bars.map(([now, max]) => ({ getAttribute: (k) => (k === 'aria-valuemax' ? String(max) : k === 'aria-valuenow' ? String(now) : null) })) : []) }, ad);
    const range = (a, b) => ({ length: 1, start: () => a, end: () => b });
    const endless = { currentTime: 101, duration: Infinity, seekable: range(0, 116), buffered: range(0, 116) }, advert = { currentTime: 26.5, duration: 27.06, seekable: range(0, 27), buffered: range(0, 27) };
    const l1 = len(endless), l2 = len(endless, [[70, 100], [95, 333]]), l3 = len(advert, [], { left: '0:09' }), l4 = len(advert, [[0, 5383]], { left: '0:09' }), l5 = len({ currentTime: 500, duration: Infinity, seekable: range(0, 5400), buffered: range(480, 530) }), l6 = len({ currentTime: 12, duration: 5400 });
    check(l1.dur === 0 && l1.from === '' && l2.dur === 333 && l2.t === 95 && l2.from === 'bar' && l3.dur === 0 && l3.t === 0 && l4.dur === 5383 && l4.t === 0 && l4.from === 'bar' && l5.dur === 5400 && l5.from === 'range' && l6.dur === 5400 && l6.t === 12 && l6.from === 'video',
      'a film’s length: a video with none whose range is only what has loaded gives none, its player’s bar gives it (not its volume’s); an advert’s own length and clock are never the film’s; a real range and a real length are kept');
    const dbad = [['TAP_JS', dh.TAP_JS], ['READ_JS', dh.READ_JS], ['readJs(cat)', dh.readJs('Action/Adventure "x"')], ['readJs(cat, ref)', dh.readJs('A "b"', 'movies')], ['searchJs', dh.searchJs('a "b" \\ c')], ['READY_JS', dh.READY_JS]].filter(([, src]) => { try { new Function('return ' + src); return false; } catch { return true; } }).map(([n]) => n);
    check(!dbad.length, `disney+: what it runs inside Disney+’s page is sound JavaScript${dbad.length ? ' (not: ' + dbad.join(', ') + ')' : ''}`);
  }
  {
    // HBO Max's catalogue, as its own app receives it (lib/hbomax-home.js).
    const hh = await import('../lib/hbomax-home.js');
    const vm = await import('node:vm');
    const run = (answers, href) => { const u = new URL(href); return vm.runInNewContext(hh.HOME_JS, { window: { __tcCms: answers.map(j => ({ u: 'x', j })) }, location: { pathname: u.pathname, search: u.search }, URLSearchParams, JSON, Map, Set }); };
    const id = (n) => `0000000${n}-aaaa-bbbb-cccc-dddddddddddd`.slice(-36);
    const img = (n, kind) => ({ type: 'image', id: `img${n}${kind}`, attributes: { kind, src: `https://images.cdn.prd.api.discomax.com/ab/${n}${kind}.jpeg` } });
    const show = (n, name, showType = 'MOVIE', from = '2024-01-01T00:00:00Z') => ({ type: 'show', id: id(n), attributes: { name, showType, description: `About ${name}.`, firstAvailableDate: from }, relationships: { images: { data: ['poster-with-logo', 'cover-artwork-horizontal', 'default', 'logo-left'].map(k => ({ type: 'image', id: `img${n}${k}` })) } } });
    const imgs = (n) => ['poster-with-logo', 'cover-artwork-horizontal', 'default', 'logo-left'].map(k => img(n, k));
    const entry = (cid, n) => ({ type: 'collectionItem', id: cid, relationships: { show: { data: { type: 'show', id: id(n) } } } });
    const col = (cid, title, comp, items, extra = {}) => ({ type: 'collection', id: cid, attributes: { title, component: { id: comp }, ...extra }, relationships: { items: { data: items.map(i => ({ type: i.type, id: i.id })) } } });
    // The page's own answer: its hero and two rows; the second row's titles, Continue Watching's (episodes, pointing at their series), a page of tabs, and the rest of a long row come in answers of their own.
    const home = { data: { type: 'route', id: 'r1', attributes: { url: '/home' }, relationships: { target: { data: { type: 'page', id: 'p1' } } } }, included: [
      { type: 'page', id: 'p1', relationships: { items: { data: ['hero', 'picks', 'cw', 'live', 'later'].map(k => ({ type: 'pageItem', id: `pi-${k}` })) } } },
      ...['hero', 'picks', 'cw', 'live', 'later'].map(k => ({ type: 'pageItem', id: `pi-${k}`, relationships: { collection: { data: { type: 'collection', id: `col-${k}` } } } })),
      col('col-hero', 'Hero', 'hero', [entry('c:0', 1), entry('c:1', 2)]), col('col-picks', "Today's Picks", '2-3', [entry('c:2', 1), entry('c:3', 3), entry('c:4', 9)]),
      entry('c:0', 1), entry('c:1', 2), entry('c:2', 1), entry('c:3', 3), entry('c:4', 9),
      // (a route of the same short id as a title's, for another page: never a title's address)
      { type: 'route', id: 'c:2', attributes: { url: '/editorial/elsewhere' } },
      show(1, 'A Film'), show(2, 'A Series', 'SERIES'), show(3, 'Soon', 'MOVIE', '2099-01-01T00:00:00Z'), ...imgs(1), ...imgs(2), ...imgs(3),
      { type: 'show', id: 'not-a-uuid', attributes: { name: 'Bad', showType: 'MOVIE' } }] };
    home.included.push({ type: 'collectionItem', id: 'c:9', relationships: { show: { data: { type: 'show', id: 'not-a-uuid' } } } });
    home.included.find(x => x.id === 'col-picks').relationships.items.data.push({ type: 'collectionItem', id: 'c:9' });
    const cw = { data: col('col-cw', 'Continue Watching', '16-9', [{ type: 'collectionItem', id: 'c:0' }]), included: [
      { type: 'collectionItem', id: 'c:0', relationships: { video: { data: { type: 'video', id: 'v1' } } } }, { type: 'video', id: 'v1', relationships: { show: { data: { type: 'show', id: id(2) } } } }] };
    const live = { data: col('col-live', 'Live & Upcoming', '16-9', [{ type: 'collectionItem', id: 'c:0' }]), included: [{ type: 'collectionItem', id: 'c:0', relationships: { video: { data: { type: 'video', id: 'v9' } } } }, { type: 'video', id: 'v9', relationships: {} }] };
    const later1 = { data: col('col-later', 'A-Z', '2-3', [entry('c:0', 4)]), included: [show(4, 'Aardvark'), ...imgs(4), entry('c:0', 4)] };
    const later2 = { data: col('col-later', 'A-Z', '2-3', [entry('c:0', 5)]), included: [show(5, 'Zebra', 'MINISERIES'), ...imgs(5), entry('c:0', 5)] };
    const raw = run([home, cw, live, later1, later2], 'https://www.hbomax.com/home');
    const v = JSON.parse(raw), h = hh.homeOf(raw, Date.parse('2026-12-07T00:00:00Z'));
    check(v.rows.map(r => r.title).join('|') === "Today's Picks|Continue Watching|A-Z" && v.rows[0].items.every(t => t.link !== '/editorial/elsewhere'),
      'hbo max: a page reads as its own rows in its order, each answer read on its own (a short id another answer reuses is never a title’s address)');
    check(h && h.hero.length === 2 && h.hero[0].id === `/movie/${id(1)}` && h.hero[1].id === `/show/${id(2)}` && h.hero[0].art === `https://images.cdn.prd.api.discomax.com/ab/1default.jpeg?w=1920&f=webp` && h.hero[0].logo.endsWith('1logo-left.jpeg?w=800&f=webp') && h.hero[0].about === 'About A Film.'
      && h.rows.length === 3 && h.rows[0].shape === 'poster' && h.rows[0].items.map(t => t.title).join('|') === 'A Film' && h.rows[0].items[0].art.endsWith('1poster-with-logo.jpeg?w=400&f=webp')
      && h.rows[1].title === 'Continue Watching' && h.rows[1].shape === 'wide' && h.rows[1].items[0].title === 'A Series' && h.rows[1].items[0].art.endsWith('2cover-artwork-horizontal.jpeg?w=800&f=webp')
      && h.rows[2].items.map(t => t.id).join('|') === `/movie/${id(4)}|/mini-series/${id(5)}`,
      'hbo max: its hero and rows of series and films (not yet available, live events and malformed titles dropped; Continue Watching’s episodes as their series; a long row’s pages together), each picture of its row’s shape at a size HBO Max makes');
    // A page of tabs: the tab named in the address, else the first.
    const tabs = { data: { type: 'route', id: 'r2', attributes: { url: '/movies' }, relationships: { target: { data: { type: 'page', id: 'p2' } } } }, included: [
      { type: 'page', id: 'p2', relationships: { items: { data: [{ type: 'pageItem', id: 'pi-t' }] } } }, { type: 'pageItem', id: 'pi-t', relationships: { collection: { data: { type: 'collection', id: 'tg' } } } },
      col('tg', '', 'tab-group', [{ type: 'collectionItem', id: 'c:0' }, { type: 'collectionItem', id: 'c:1' }]),
      { type: 'collectionItem', id: 'c:0', relationships: { collection: { data: { type: 'collection', id: 'tab-a' } } } }, { type: 'collectionItem', id: 'c:1', relationships: { collection: { data: { type: 'collection', id: 'tab-b' } } } },
      col('tab-a', 'Featured', 'tab', [{ type: 'collectionItem', id: 'c:2' }], { name: 'movies-page-tab-featured-us' }), col('tab-b', 'Action', 'tab', [{ type: 'collectionItem', id: 'c:3' }], { name: 'movies-page-tab-action-us' }),
      { type: 'collectionItem', id: 'c:2', relationships: { collection: { data: { type: 'collection', id: 'row-a' } } } }, { type: 'collectionItem', id: 'c:3', relationships: { collection: { data: { type: 'collection', id: 'row-b' } } } },
      col('row-a', 'Featured Movies', '2-3', [entry('c:4', 1)]), col('row-b', 'Action Movies', '2-3', [entry('c:5', 4)]), entry('c:4', 1), entry('c:5', 4), show(1, 'A Film'), show(4, 'Aardvark'), ...imgs(1), ...imgs(4)] };
    const ta = hh.homeOf(run([tabs], 'https://www.hbomax.com/movies?tab=movies-page-tab-action-us')), tf = hh.homeOf(run([tabs], 'https://www.hbomax.com/movies'));
    check(ta.rows.length === 1 && ta.rows[0].title === 'Action Movies' && tf.rows[0].title === 'Featured Movies' && run([tabs], 'https://www.hbomax.com/series') === null,
      'hbo max: on a page of tabs, the tab its address names is read (else its first); a page whose answer isn’t there yet reads as nothing');
    check(hh.pic('https://images.cdn.prd.api.discomax.com/ab/x.png', 640) === 'https://images.cdn.prd.api.discomax.com/ab/x.png?w=800&f=webp' && hh.pic('https://images.cdn.prd.api.discomax.com.evil.example/x.png', 400) === '' && hh.pic('http://images.cdn.prd.api.discomax.com/x.png', 400) === '' && hh.pic('https://images.cdn.prd.api.discomax.com/x.svg', 400) === ''
      && hh.linkOf(`/movie/${id(1)}`) === `/movie/${id(1)}` && hh.linkOf('/editorial/x') === '' && hh.linkOf(`https://evil.example/movie/${id(1)}`) === '' && hh.homeOf('not json') === null && hh.homeOf(null) === null && hh.homeOf({ rows: [] }).rows.length === 0,
      'hbo max: pictures only from its own picture server over https, at a width it makes; a title only by its own page’s address');
    const hbad = [['TAP_JS', hh.TAP_JS], ['HOME_JS', hh.HOME_JS], ['FILL_JS', hh.FILL_JS]].filter(([, src]) => { try { new Function('return ' + src); return false; } catch { return true; } }).map(([n]) => n);
    check(!hbad.length, `hbo max: what it runs inside HBO Max’s page is sound JavaScript${hbad.length ? ' (not: ' + hbad.join(', ') + ')' : ''}`);
  }
  {
    // Paramount+'s rows, asked for at once as its own app asks for them (lib/paramount-home.js).
    const ph = await import('../lib/paramount-home.js');
    const vm = await import('node:vm');
    const P = 'https://wwwimage-us.pplusstatic.com/thumbnails/photos/w370-q80/pplcrn/2026/01/';
    const answers = {
      '/carousels/homepage/configurator/rg/': { result: [{ token: 'a/b+c', title: 'Your Picks', orientation: 'portrait', model: 'showMovieHybrid' },
        { token: 't2', title: 'Keep Watching', orientation: 'landscape', model: 'keepWatching' }, { token: 't3', title: 'Merry', model: 'promotion' }, { token: 't4', title: 'On Now', model: 'onnow' }] },
      '/carousels/homepage/configItems/rg/a%2Fb%2Bc/offset/0/limit/50/': { result: { total: 60, data: [
        { title: 'A Film', href: '/movies/video/ABC123def/', thumb: P + 'film.jpg?format=webp' }, { title: 'A Show', href: '/shows/a-show/', thumb: P + 'show.jpg' },
        { title: 'A Collection', href: '/collections/x/', thumb: P + 'c.jpg' }, { title: 'Elsewhere', href: 'https://evil.example/shows/x/', thumb: P + 'e.jpg' },
        { title: 'No Picture', href: '/shows/no-pic/', thumb: 'https://evil.example/x.jpg' }] } },
      '/carousels/homepage/configItems/rg/a%2Fb%2Bc/offset/50/limit/50/': { result: { data: [{ title: 'Later Film', href: '/movies/video/XYZ789abc/', thumb: P + 'later.jpg' }] } },
      '/carousels/homepage/configItems/rg/t2/offset/0/limit/50/': { result: { total: 1, data: [{ title: 'Ep 3', showSeriesTitle: 'A Show', href: '/shows/video/EP3abcdef/', thumb: 'https://wwwimage-us.pplusstatic.com/thumbnails/photos/w400-q80/x/ep.jpg' }] } },
      '/carousels/collections/configItems/rg/m1/offset/0/limit/50/': { result: { total: 1, data: [{ title: 'Another Film', href: '/movies/video/QQQ111aaa/', thumb: P + 'm.jpg' }] } },
    };
    const run = async (pathname, extra = {}) => {
      const asked = [];
      const fetch = async (u) => { asked.push(u); const j = answers[u]; return { ok: !!j, json: async () => j }; };
      const raw = await vm.runInNewContext(ph.READ_JS, { fetch, location: { pathname }, document: { scripts: [] }, encodeURIComponent, decodeURIComponent, JSON, Promise, Math, Number, String, Array, ...extra });
      return { raw, asked };
    };
    const { raw, asked } = await run('/home/');
    const h = ph.homeOf(raw);
    check(h && h.rows.length === 2 && h.rows[0].title === 'Your Picks' && h.rows[0].shape === 'poster' && h.rows[0].items.map(t => t.id).join('|') === '/movies/video/ABC123def/|/shows/a-show/|/movies/video/XYZ789abc/'
      && h.rows[0].items[0].kind === 'movie' && h.rows[0].items[1].kind === 'show' && h.rows[0].items[0].art === P.replace('w370', 'w400') + 'film.jpg?format=webp'
      && h.rows[1].shape === 'wide' && h.rows[1].items[0].title === 'A Show' && h.rows[1].items[0].art.includes('/w800-q80/') && !asked.some(u => /t3|t4/.test(u)),
      'paramount+: home reads as its rows at once (a long row’s later titles too), posters or wide as it draws them; promotions, live channels, collections and other sites’ links and pictures dropped');
    const script = { textContent: "\n    var collectionConfig = [{\"token\":\"m1\",\"title\":\"Action+%26+Adventure\",\"orientation\":\"portrait\",\"model\":\"showMovieHybrid\"}];\n    var x = 1;" };
    const m = ph.homeOf((await run('/movies/', { document: { scripts: [script] } })).raw);
    check(m && m.rows.length === 1 && m.rows[0].title === 'Action & Adventure' && m.rows[0].items[0].id === '/movies/video/QQQ111aaa/' && (await run('/account/')).raw === null,
      'paramount+: another page reads its rows from where the page writes them; a page with none reads as nothing');
    check(ph.pic(P + 'x.png', 1920) === P.replace('w370', 'w1920') + 'x.png?format=webp' && ph.pic('https://wwwimage-us.pplusstatic.com.evil.example/thumbnails/photos/w1-q80/x.jpg', 400) === '' && ph.pic('http://wwwimage-us.pplusstatic.com/thumbnails/photos/w1-q80/x.jpg', 400) === ''
      && ph.linkOf('/shows/x/') === '/shows/x/' && ph.linkOf('/shows/video/') === '' && ph.linkOf('/brands/cbs/') === '' && ph.homeOf('not json') === null && ph.homeOf({ rows: [] }).rows.length === 0,
      'paramount+: pictures only from its own picture server over https; a title only by its own page’s address');
    let sound = true; try { new Function('return ' + ph.READ_JS); } catch { sound = false; }
    check(sound, 'paramount+: what it runs inside Paramount+’s page is sound JavaScript');
  }
  {
    // Hulu's hub pages, asked for with every row filled at once (lib/hulu-home.js).
    const hu = await import('../lib/hulu-home.js');
    const vm = await import('node:vm');
    const id = (n) => `0000000${n}-aaaa-bbbb-cccc-dddddddddddd`.slice(-36);
    const art = (n, k) => ({ image: { path: `https://img${n % 5 || ''}.hulu.com/user/v3/artwork/${id(n)}?base_image_bucket_name=image_manager&base_image=${k}-${n}` } });
    const view = (n, name, kind = 'series') => ({ _type: 'view', metrics_info: { target_type: kind, target_id: kind === 'network' ? 'net-1' : id(n), target_name: name },
      visuals: { headline: name, body: `About ${name}.`, artwork: { horizontal: art(n, 'h'), horizontal_tile: art(n, 'ht'), vertical_tile: art(n, 'vt'), horizontal_title: art(n, 'logo') } } });
    const hub = { components: [
      { _type: 'collection', name: 'Spotlight', theme: 'high_responsive_video', items: [view(1, 'A Film', 'movie')] },
      { _type: 'collection', name: 'TV for You', theme: 'standard_horizontal_promptless', items: [view(2, 'A Series'), view(3, 'A Network', 'network'), view(2, 'A Series'), view(4, 'Another Film', 'movie')] },
      { _type: 'collection', name: 'Networks for You', theme: 'circle_logos', items: [view(5, 'Logo', 'network')] },
      { _type: 'collection', name: 'Top Searches', theme: 'medium_vertical', items: [view(6, 'Tall One')] },
      { _type: 'collection', name: 'Empty', theme: 'standard_horizontal', items: [] }] };
    const run = (pathname) => { const asked = []; const fetch = async (u, o) => { asked.push([u, o && o.credentials]); return { ok: true, json: async () => hub }; }; return vm.runInNewContext(hu.READ_JS, { fetch, location: { pathname }, JSON }).then(raw => ({ raw, asked })); };
    const { raw, asked } = await run('/hub/home');
    const h = hu.homeOf(raw);
    check(asked.length === 1 && asked[0][0].startsWith('https://discover.hulu.com/content/v5/view_hubs/home?') && asked[0][1] === 'include' && (await run('/my-stuff')).raw === null,
      'hulu: a hub page is asked for once, of its own catalogue service; a page that isn’t a hub (My Stuff) reads as nothing');
    check(h && h.hero.length === 1 && h.hero[0].id === `/movie/${id(1)}` && h.hero[0].about === 'About A Film.' && h.hero[0].art.includes('base_image=h-1') && h.hero[0].logo.includes('base_image=logo-1')
      && decodeURIComponent(h.hero[0].art.split('operations=')[1]) === '[{"resize":"1920x1920|max"},{"format":"webp"}]' && decodeURIComponent(h.hero[0].logo.split('operations=')[1]).includes('"trim"')
      && h.rows.map(r => `${r.title}:${r.shape}:${r.items.length}`).join('|') === 'TV for You:wide:2|Top Searches:wide:1'
      && h.rows[0].items.map(t => t.id).join('|') === `/series/${id(2)}|/movie/${id(4)}` && h.rows[0].items[1].kind === 'movie' && h.rows[0].items[0].art.includes('base_image=ht-2') && h.rows[1].items[0].art.includes('base_image=ht-6'),
      'hulu: its banner rows as the hero, its rows of series and films (networks and repeats dropped) as tiles, in the sizes its picture servers make in time');
    const p = hu.pic(`https://img2.hulu.com/user/v3/editorial/${id(9)}?base_image_bucket_name=vogue&base_image=slide_1_program.tile&x=1`, 480);
    check(p.startsWith(`https://img2.hulu.com/user/v3/editorial/${id(9)}?base_image_bucket_name=vogue&base_image=slide_1_program.tile&operations=`) && decodeURIComponent(p.split('operations=')[1]) === '[{"resize":"600x600|max"},{"format":"webp"}]'
      && hu.pic(`https://img.hulu.com.evil.example/user/v3/artwork/${id(1)}?base_image_bucket_name=a&base_image=b`, 400) === '' && hu.pic(`http://img.hulu.com/user/v3/artwork/${id(1)}?base_image_bucket_name=a&base_image=b`, 400) === ''
      && hu.linkOf('series', id(1)) === `/series/${id(1)}` && hu.linkOf('network', id(1)) === '' && hu.linkOf('movie', '../x') === '' && hu.homeOf('not json') === null && hu.homeOf({ rows: [] }).rows.length === 0,
      'hulu: pictures only from its own picture servers over https, sized as its pages ask; a title only by its own page’s address');
    let sound = true; try { new Function('return ' + hu.READ_JS); } catch { sound = false; }
    check(sound, 'hulu: what it runs inside Hulu’s page is sound JavaScript');
  }
  {
    // X's videos and live broadcasts, read off the page showing (lib/x-home.js).
    const xh = await import('../lib/x-home.js');
    { // whose account it is: the @name in X's side bar, and nothing off X or where it isn't shown
      const who = (host, href, foot) => new Function('location', 'document', `return ${xh.WHO_JS}`)({ hostname: host }, { querySelector: (q) => (/Profile/.test(q) ? (href ? { getAttribute: () => href } : null) : foot ? { textContent: foot } : null) });
      check(who('x.com', '/some_one', '') === '@some_one' && who('x.com', '', 'Some One@some_one') === '@some_one' && who('x.com', '/i/flow/login', '') === '' && who('x.com', '', '') === '' && who('example.com', '/some_one', '') === '', 'x: the account’s @name is read off its side bar');
    }
    const now = Date.parse('2026-12-20T12:00:00Z');
    const art = 'https://pbs.twimg.com/ext_tw_video_thumb/1/pu/img/a.jpg';
    const r = xh.homeOf(JSON.stringify({
      live: [{ href: '/i/broadcasts/1AbCdEfGhIj', name: 'Launch channel', text: 'Live from the pad', art }],
      videos: [
        { href: '/someone/status/1234567890/video/1', name: 'Some One', text: 'A clip', art, dur: '1:06', when: '2026-12-20T09:00:00Z' },
        { href: '/someone/status/1234567890/video/1', name: 'Some One', text: 'The same again', art },
        { href: 'https://evil.test/x', name: 'Bad', text: 'elsewhere', art },
        { href: '/other/status/9876543210/video/1', name: 'Other', text: '', art: 'https://evil.test/a.jpg', dur: 'soon', when: 'never' },
      ] }), now);
    check(r && r.rows.map(x => x.title).join() === 'Live,Videos' && r.rows[1].items.length === 2, 'x: a Live row and a Videos row; the same post once, a link elsewhere dropped');
    check(r.rows[1].items[0].sub === '1:06 · Some One · 3h' && r.rows[0].items[0].sub === 'Launch channel' && r.rows[0].items[0].live === true && r.rows[0].items[0].by === 'Launch channel' && !r.rows[1].items[0].live, 'x: a video says its length, who posted it and how long ago; a broadcast that it is live');
    check(r.rows[1].items[1].art === '' && r.rows[1].items[1].title === 'Other’s video' && r.rows[1].items[1].sub === 'Other', 'x: a picture from elsewhere, a length and a time that aren’t ones, left out; a post with no words named by who posted it');
    check(r.hero.length === 2 && r.hero[0].id === '/i/broadcasts/1AbCdEfGhIj' && r.hero[1].id === '/someone/status/1234567890/video/1', 'x: the billboard is its live broadcasts with a picture, then its videos with one');
    const v = (n, w, h) => ({ href: `/p${n}/status/${1000000 + n}/video/1`, name: `P${n}`, text: `Clip ${n}`, art, w, h });
    const shaped = xh.homeOf({ videos: [v(1, 720, 1280), v(2, 1920, 1080), v(3, 800, 450), v(4, 1080, 1080)] });
    const tallOnly = xh.homeOf({ videos: [v(5, 720, 1280), v(6, 1080, 1350)] });
    check(shaped.hero.map(h => h.title).join() === 'P2' && !shaped.hero[0].tall && tallOnly.hero.length === 1 && tallOnly.hero[0].title === 'P5' && tallOnly.hero[0].tall === true,
      'x: only a wide picture big enough leads the billboard; with none, the first video’s, said to be tall (drawn whole, not stretched)');
    check(xh.homeOf('not json') === null && xh.homeOf({}).rows.length === 0, 'x: an answer that isn’t one gives nothing');
    let sound = true; for (const js of [xh.READ_JS, xh.TAP_JS, xh.ARRIVED_JS, xh.MORE_JS, ...xh.ACTS.map(xh.actJs)]) { try { new Function('return ' + js); } catch { sound = false; } }
    check(sound, 'x: what it runs inside X’s page is sound JavaScript');
    // X's own answers, as its page receives them (TAP_JS): the posts with a video kept, a repost as the post itself, an advertisement left out.
    const vm = await import('node:vm');
    const user = (sn, name) => ({ user_results: { result: { core: { screen_name: sn, name } } } });
    const vid = (id, sn, name, text, w, h, ms) => ({ __typename: 'Tweet', rest_id: id, core: user(sn, name), legacy: { full_text: `${text} https://t.co/abc123`, created_at: 'Sun Dec 20 19:24:58 +0000 2026',
      extended_entities: { media: [{ type: 'video', media_url_https: `https://pbs.twimg.com/amplify_video_thumb/${id}/img/a.jpg`, original_info: { width: w, height: h }, video_info: { duration_millis: ms, variants: [
      { content_type: 'application/x-mpegURL', url: `https://video.twimg.com/amplify_video/${id}/pl/a.m3u8` },
      { content_type: 'video/mp4', bitrate: 14000000, url: `https://video.twimg.com/amplify_video/${id}/vid/avc1/3840x2160/k.mp4` },
      { content_type: 'video/mp4', bitrate: 2176000, url: `https://video.twimg.com/amplify_video/${id}/vid/avc1/1280x720/m.mp4` },
      { content_type: 'video/mp4', bitrate: 10368000, url: `https://video.twimg.com/amplify_video/${id}/vid/avc1/1920x1080/h.mp4?tag=16` }] } }] } } });
    const entry = (eid, result) => ({ entryId: eid, content: { itemContent: { tweet_results: { result } } } });
    const answer = (entries) => ({ data: { home: { home_timeline_urt: { instructions: [{ entries }] } } } });
    const first = answer([
      entry('tweet-1', vid('111111', 'alpha', 'Alpha', 'First clip', 1920, 1080, 65000)),
      entry('promoted-tweet-2-abc', vid('222222', 'brand', 'Brand', 'Buy this', 1280, 720, 15000)),
      entry('tweet-3', { __typename: 'Tweet', rest_id: '333333', core: user('gamma', 'Gamma'), legacy: { full_text: 'Words only' } }),
      entry('tweet-4', { __typename: 'TweetWithVisibilityResults', tweet: { __typename: 'Tweet', rest_id: '444444', core: user('delta', 'Delta'), legacy: { full_text: 'RT', retweeted_status_result: { result: vid('555555', 'echo', 'Echo', 'Reposted clip', 720, 1280, 9000) } } } }),
    ]);
    const next = answer([entry('tweet-6', vid('666666', 'fox', 'Fox', 'Later clip', 1280, 720, 30000)), entry('tweet-7', vid('111111', 'alpha', 'Alpha', 'First clip', 1920, 1080, 65000))]);
    const queue = [first, next];
    const ctx = { location: { pathname: '/home', search: '' }, document: { addEventListener() {} }, setTimeout, Promise, JSON, Date, Math, String, Set, Array, Object, decodeURIComponent,
      fetch: async () => { const j = queue.shift(); return { clone: () => ({ json: async () => j }) }; } };
    ctx.window = ctx;
    ctx.XMLHttpRequest = function () {}; ctx.XMLHttpRequest.prototype = { open() {}, send() {}, addEventListener() {} };
    vm.createContext(ctx);
    vm.runInContext(xh.TAP_JS, ctx);
    await ctx.window.fetch('https://x.com/i/api/graphql/AbC123/HomeTimeline', { body: '{"variables":{"count":20}}' });
    await new Promise(r => setTimeout(r, 0));
    const run1 = JSON.parse(JSON.stringify(ctx.__tfX.runs['home:0'] || null)); // (as it was: the next page adds to the same list)
    await ctx.window.fetch('https://x.com/i/api/graphql/AbC123/HomeTimeline', { body: '{"variables":{"count":20,"cursor":"DAABCgAB"}}' });
    await new Promise(r => setTimeout(r, 0));
    const run2 = ctx.__tfX.runs['home:0'];
    check(run1 && run1.posts.map(x => x.href).join() === '/alpha/status/111111/video/1,/echo/status/555555/video/1' && run1.posts[0].text === 'First clip' && run1.posts[0].secs === 65 && run1.posts[0].w === 1920 && run1.posts[1].name === 'Echo',
      'x: from X’s own answer, the posts with a video in order, a repost as the post itself, its link at the end and advertisements and words-only posts left out');
    check(run2 && run2.posts.length === 3 && run2.posts[2].href === '/fox/status/666666/video/1', 'x: its next page (asked with a cursor) adds to the tab’s, the same post not twice');
    check(run1 && run1.posts[0].f === 'https://video.twimg.com/amplify_video/111111/vid/avc1/1920x1080/h.mp4?tag=16', 'x: each video’s own file kept from X’s answer, the sharpest of 1080 lines at most (not 4K, not its playlist)');
    {
      const xf = await import('../lib/xfiles.js');
      const got = xh.homeOf({ live: [], videos: [{ href: '/alpha/status/111111/video/1', name: 'Alpha', text: 'First clip', art: 'https://pbs.twimg.com/a.jpg', f: run1.posts[0].f, secs: 65, w: 1920, h: 1080 },
        { href: '/beta/status/222333/video/1', name: 'Beta', text: 'Read off the page', art: '', f: 'https://evil.example/x.mp4' }] });
      const items = got.rows.flatMap(r => r.items);
      xh.homeOf({ live: [], videos: [{ href: '/gamma/status/333444/video/1', name: 'Gamma', text: 'Counted', art: '', f: 'https://video.twimg.com/amplify_video/333444/vid/avc1/720x1280/c.mp4', secs: 9, w: 720, h: 1280, sn: 'gamma', lk: 2600, rp: 55, re: 5, liked: true, rted: false, saved: true, fol: false, av: 'https://evil.example/a.png' }] });
      const gx = (xf.get('333444') || {}).x || {};
      check(gx.sn === 'gamma' && gx.likes === 2600 && gx.reposts === 55 && gx.replies === 5 && gx.liked === true && gx.saved === true && gx.following === false && gx.avatar === '', 'x: a video’s counts, what the person has done with it and whom they follow kept for the player; a picture not X’s left out');
      const wv = await import('../lib/webvideo.js');
      const asPage = wv.rowsRead(got).flatMap(r => r.items), heroes = wv.heroesRead({ hero: [{ id: '/alpha/status/111111/video/1', title: 'Alpha', art: '', about: '', file: true }] });
      check(asPage[0].file === true && !asPage[1].file && heroes[0].file === true, 'x: the page’s rows and billboard keep which videos play from their own file (left out before, every one was recorded)');
      check(items[0].file === true && !items[1].file && xf.get('111111') && xf.get('111111').secs === 65 && !xf.get('222333'), 'x: a video with its own X file is marked to play from it and kept for the player; an address not X’s is not');
    }
    // A live broadcast whose post names it only in its card, with no link in its words.
    queue.push(answer([entry('tweet-8', { __typename: 'Tweet', rest_id: '888888', core: user('launches', 'Launches'), legacy: { full_text: 'Watch the launch https://t.co/zzz', entities: { urls: [] } },
      card: { legacy: { binding_values: [{ key: 'broadcast_id', value: { string_value: '1LyxBqKnmZXJN', type: 'STRING' } }, { key: 'thumbnail_image_original', value: { image_value: { url: 'https://pbs.twimg.com/card_img/1/a.jpg' } } }] } } })]));
    ctx.location.pathname = '/launches';
    await ctx.window.fetch('https://x.com/i/api/graphql/AbC123/UserTweets', { body: '{}' });
    await new Promise(r => setTimeout(r, 0));
    const sx = ((ctx.__tfX.runs['p:/launches'] || {}).posts || [])[0];
    // The "Live on X" box beside the page: broadcasts on now; ended and locked ones, and a Space, left out; on Home alone.
    const lv = (id, more = {}) => ({ live_content: { livevideo: { id, state: 'RUNNING', is_locked: false, status: `Show ${id}`, user_display_name: 'Host', image_url: 'https://prod-fastly-a.video.pscp.tv/Transcoding/v1/live_thumbnail/x.jpg?a=b', ...more } } });
    queue.push({ threads: [lv('AAAAAA1'), lv('BBBBBB2', { state: 'ENDED' }), lv('CCCCCC3', { is_locked: true }), { live_content: { audiospace: { broadcast_id: 'DDDDDD4' } } }, lv('1LyxBqKnmZXJN')] });
    ctx.location.pathname = '/home';
    await ctx.window.fetch('https://x.com/i/api/fleets/v1/fleetline?only_spaces=true');
    await new Promise(r => setTimeout(r, 0));
    const lb = ctx.__tfX.live, readAs = async (p) => { ctx.location.pathname = p; ctx.scrollTo = () => {}; ctx.document.documentElement = { scrollHeight: 1 }; ctx.document.querySelectorAll = () => []; const st = ctx.setTimeout; ctx.setTimeout = (f) => st(f, 0); const r = xh.homeOf(await vm.runInContext(xh.READ_JS, ctx)); ctx.setTimeout = st; return ((r.rows.find(x => x.title === 'Live') || {}).items || []).map(x => x.id); };
    const homeLive = await readAs('/home'), launchLive = await readAs('/launches');
    check(lb.map(x => x.href).join() === '/i/broadcasts/AAAAAA1,/i/broadcasts/1LyxBqKnmZXJN' && lb[0].name === 'Host' && lb[0].text === 'Show AAAAAA1' && homeLive.join() === lb.map(x => x.href).join() && launchLive.join() === '/i/broadcasts/1LyxBqKnmZXJN',
      `x: the "Live on X" box’s broadcasts join Home’s Live row, each once; ended, locked and sound-only ones left out; a topic’s page keeps its own (${homeLive}; ${launchLive})`);
    check(xh.pic(lb[0].art) === lb[0].art && xh.pic('https://prod-x.video.pscp.tv.evil.example/a.jpg') === '' && xh.pic('http://prod-fastly-a.video.pscp.tv/a.jpg') === '', 'x: a live broadcast’s own picture is shown, and only from X’s servers');
    queue.push(answer([entry('tweet-9', vid('999999', 'codes', 'Codes', 'a &gt; b &amp; c &lt; d', 1280, 720, 9000))]));
    ctx.location.pathname = '/codes';
    await ctx.window.fetch('https://x.com/i/api/graphql/AbC123/UserMedia', { body: '{}' });
    await new Promise(r => setTimeout(r, 0));
    check((((ctx.__tfX.runs['p:/codes'] || {}).posts || [])[0] || {}).text === 'a > b & c < d', 'x: its words as written, not as X sends them (&gt; was shown)');
    check(sx && sx.k === 'l' && sx.href === '/i/broadcasts/1LyxBqKnmZXJN' && sx.name === 'Launches' && sx.art === 'https://pbs.twimg.com/card_img/1/a.jpg', 'x: a live broadcast named only in its post\u2019s card is a live one too, its card\u2019s picture its art');
  }
  {
    // Crunchyroll's pages, asked for from inside its page as its own app asks (lib/crunchyroll-home.js).
    const cr = await import('../lib/crunchyroll-home.js');
    const vm = await import('node:vm');
    const pic = (h, kind = 'thumbnail', w = 1920, hh = 1080) => [[{ source: `https://www.crunchyroll.com/imgsrv/display/thumbnail/${w}x${hh}/catalog/crunchyroll/${h}.png`, type: kind, width: w, height: hh }]];
    const series = (id, title, type = 'series') => ({ id, type, title, slug_title: title.toLowerCase().replace(/\W+/g, '-'), images: { poster_tall: pic(`${id.toLowerCase()}t`, 'poster_tall', 480, 720), poster_wide: pic(`${id.toLowerCase()}w`, 'poster_wide') } });
    const episode = (id, series, title, extra = {}) => ({ id, type: 'episode', title, slug_title: title.toLowerCase().replace(/\W+/g, '-'), images: { thumbnail: pic(`${id.toLowerCase()}e`) },
      episode_metadata: { series_id: series.id, series_title: series.title, duration_ms: 1440000, ...extra } });
    const A = series('GAAAAAAA1', 'A Series'), B = series('GBBBBBBB2', 'B Series'), F = series('GFFFFFFF3', 'A Film', 'movie_listing'), C = series('GCCCCCCC4', 'C Series');
    const feed = { type: 'HomeFeed', children: [
      { type: 'HeroMediaCard', props: { contentId: A.id, title: 'A Series S2', description: 'About A.', wideImage: '/CurationAssets/A%20Series/KV-LTR.png', logoImage: '/CurationAssets/A%20Series/KV-Logo.png' } },
      { type: 'HeroCollection', props: {}, children: [
        { type: 'HeroMediaCard', props: { contentId: A.id, title: 'A Series S2', wideImage: '/CurationAssets/A%20Series/KV-LTR.png' } },
        { type: 'HeroEventCard', props: { title: 'A sale', wideImage: '/CurationAssets/Sale/x.png' } },
        { type: 'HeroMediaCard', props: { contentId: B.id, title: 'B Series', wideImage: 'https://evil.example/CurationAssets/b.png' } }] },
      { type: 'PersonalizedCollection', props: { title: 'Picks', link: '/v1/personalization?vendor=thinkanalytics&collectionId=Curation_Collections%2FPicks' } },
      { type: 'HistoryCollection', props: { title: 'Continue Watching' } },
      { type: 'MangaCollection', props: { title: 'Manga' }, children: [{ type: 'MangaCard', props: { title: 'A Manga' } }] },
      { type: 'GamesCollection', props: { title: 'Games' }, children: [{ type: 'GameCard', props: { title: 'A Game' } }] },
      { type: 'GamePromoCard', props: { title: 'Promo', link: 'https://games.example/x' } },
      { type: 'Banner', props: { title: 'Sale', link: 'https://www.crunchyroll.com/store' } },
      { type: 'WatchlistCollection', props: { title: 'Your Watchlist' } },
      { type: 'MusicVideoCollection', props: { title: 'Music' }, children: [{ type: 'MusicVideoCard', props: { title: 'A Song' } }] },
      { type: 'NewsCollection', props: { title: 'News' } },
      { type: 'RecentEpisodesCollection', props: { title: 'New Episodes', link: '/content/v2/discover/browse?n=100&sort_by=newly_added&type=episode' } }] };
    const versions = [{ guid: 'GEP00010JAJP', audio_locale: 'ja-JP', original: true }, { guid: 'GEP00010ENUS', audio_locale: 'en-US', original: false }];
    const answers = {
      '/accounts/v1/me': { account_id: 'acct-not-shown', email: 'someone@example.com' },
      [`/content/v2/cms/objects/${A.id},${B.id}?locale=en-US`]: { data: [A, B] },
      '/content/v2/discover/acct-not-shown/history?n=50&locale=en-US': { total: 5, data: [
        { panel: episode('GEP0000B3', B, 'B Three', { season_number: 2, episode: '3' }), playhead: 600, fully_watched: false },
        { panel: episode('GEP0000A2', A, 'A Two'), playhead: 1430, fully_watched: false }, // (watched to its credits)
        { panel: episode('GEP0000B2', B, 'B Two'), playhead: 300, fully_watched: false }, // (the same series, earlier: B Three is its latest)
        { panel: episode('GEP0000C1', C, 'C One'), playhead: 30, fully_watched: false },
        { panel: episode('GEP0000A1', A, 'A One'), playhead: 0, fully_watched: true }] },
      '/content/v2/discover/acct-not-shown/watchlist?n=50&locale=en-US': { data: [{ panel: episode('GEP0000F1', A, 'A Next'), playhead: 0 }] },
      '/content/v2/discover/acct-not-shown/watchlist?n=100&locale=en-US': { data: [{ panel: episode('GEP0000F1', A, 'A Next'), playhead: 0 }] },
      '/personalization/v2/personalization?vendor=thinkanalytics&collectionId=Curation_Collections%2FPicks&locale=en-US': { recommendations: [C, F, C, { id: 'GMMMMMMM9', type: 'game', title: 'Not a Title' }, { ...series('bad-id', 'Bad') }] },
      '/content/v2/discover/browse?n=100&sort_by=newly_added&type=episode&locale=en-US': { data: [episode('GEP00010PTBR', A, 'Ten', { versions }), episode('GEP00010ENUS', A, 'Ten', { versions }), episode('GEP00020ENUS', B, 'Twenty')] },
      '/content/v2/discover/browse?n=100&type=series,movie_listing&sort_by=popularity&locale=en-US': { total: 2, data: [B, F] },
      '/content/v2/discover/seasonal_tags?locale=en-US': { data: [{ id: 'winter-2027', localization: { title: 'Winter 2027' } }, { id: 'fall-2026', localization: { title: 'Fall 2026' } }, { id: 'summer-2026' }] },
      '/content/v2/discover/browse?n=100&type=series,movie_listing&sort_by=popularity&seasonal_tag=winter-2027&locale=en-US': { data: [C] },
      '/content/v2/discover/browse?n=100&type=series,movie_listing&sort_by=popularity&seasonal_tag=fall-2026&locale=en-US': { data: [A, B] },
      '/content/v2/discover/search?q=a%20%22b%22&n=30&type=series,movie_listing&locale=en-US': { data: [{ type: 'series', items: [A, B] }, { type: 'movie_listing', items: [F] }, { type: 'episode', items: [episode('GEP0000A1', A, 'A One')] }] },
    };
    const run = async (pathname, { how = { auth: 'Bearer x', locale: 'en-US' }, refuse = false, empty = false, src = cr.READ_JS, renew = false } = {}) => {
      const asked = [];
      const fetch = async (u, o) => { asked.push([u, o && o.headers && o.headers.authorization]); if (renew && o.headers.authorization === 'Bearer x') { how.auth = 'Bearer y'; return { ok: false, status: 401, json: async () => null }; } const j = refuse ? null : u === '/f/v1/home?locale=en-US' ? (empty ? { type: 'HomeFeed', children: [] } : feed) : empty && /history|watchlist/.test(u) ? { data: [] } : answers[u]; return { ok: !!j, status: j ? 200 : 401, json: async () => JSON.parse(JSON.stringify(j)) }; };
      const raw = await vm.runInNewContext(src, { fetch, location: { pathname }, window: { __tcCr: how }, setTimeout: (f) => f(), URLSearchParams, encodeURIComponent });
      return { raw, asked };
    };
    const { raw, asked } = await run('/discover');
    const h = cr.homeOf(raw);
    check(asked.length && asked.every(([u, a]) => u.startsWith('/') && !u.startsWith('//') && a === 'Bearer x') && asked.filter(([u]) => u !== '/accounts/v1/me').every(([u]) => u.endsWith('locale=en-US'))
      && !String(raw).includes('acct-not-shown') && !String(raw).includes('someone@') && !String(raw).includes('Bearer'),
      'crunchyroll: its pages are asked of its own site, with the app’s own sign-in and language; the account’s id and the sign-in never leave the page');
    check(h && h.rows.map(r => `${r.title}:${r.shape}:${r.items.length}`).join('|') === 'Continue Watching:wide:2|Watchlist:wide:1|Picks:poster:2|New Episodes:wide:2',
      'crunchyroll: Continue Watching is Home’s first row, then the watchlist, then its own rows; manga, games, music videos, news and banners dropped');
    check(h.rows[0].items.map(t => t.id).join('|') === '/watch/GEP0000B3/b-three|/watch/GEP0000C1/c-one' && h.rows[0].items[0].title === 'B Series' && h.rows[0].items[0].art.includes('/catalog/crunchyroll/gep0000b3e.png')
      && h.rows[1].items[0].id === '/watch/GEP0000F1/a-next'
      && h.rows[0].items[0].sub === 'S2 E3 · B Three' && h.rows[0].items[0].at === 600 && h.rows[0].items[0].len === 1440 && h.rows[0].items[1].sub === 'C One' && h.rows[2].items.every(t => !('sub' in t) && !('at' in t)),
      'crunchyroll: Continue Watching is the episodes left partway, latest first, one a series, each opening its own episode (finished ones, and ones watched to their credits, left out)');
    check(h.rows[2].items.map(t => `${t.id}:${t.kind}`).join('|') === '/series/GCCCCCCC4/c-series:show|/series/GFFFFFFF3/a-film:movie' && h.rows[2].items[0].art === 'https://imgsrv.crunchyroll.com/cdn-cgi/image/fit=contain%2Cformat=auto%2Cquality=85%2Cwidth=400/catalog/crunchyroll/gccccccc4t.png'
      && h.rows[3].items.map(t => t.id).join('|') === '/watch/GEP00010JAJP/ten|/watch/GEP00020ENUS/twenty'
      && cr.homeOf((await run('/discover', { how: { auth: 'Bearer x', locale: 'en-US', audio: 'en-US' } })).raw).rows[3].items[0].id === '/watch/GEP00010ENUS/ten'
      && cr.homeOf((await run('/discover', { how: { auth: 'Bearer x', locale: 'en-US', audio: 'fr-FR' } })).raw).rows[3].items[0].id === '/watch/GEP00010JAJP/ten',
      'crunchyroll: a row of series and films (repeats, other kinds and malformed ids dropped) as posters; new episodes one a series, each in the dub its app says the person prefers, else its original');
    check(h.hero.length === 1 && h.hero[0].id === '/series/GAAAAAAA1/a-series' && h.hero[0].title === 'A Series S2' && h.hero[0].about === 'About A.'
      && h.hero[0].art === 'https://imgsrv.crunchyroll.com/cdn-cgi/image/fit=contain%2Cformat=auto%2Cquality=85%2Cwidth=1920/CurationAssets/A%20Series/KV-LTR.png' && h.hero[0].logo.endsWith('width=600/CurationAssets/A%20Series/KV-Logo.png'),
      'crunchyroll: its hero is its banner’s series (each once; an event, and a picture from elsewhere, dropped), with its logo');
    const e = await run('/discover', { empty: true }), eh = cr.homeOf(e.raw);
    check(eh && eh.rows.length === 0 && eh.hero.length === 0 && (await run('/discover', { refuse: true })).raw === null && (await run('/discover', { how: null })).raw === null && (await run('/discover', { how: null })).asked.length === 0,
      'crunchyroll: an empty answer reads as no rows (no Continue Watching without history); a refusal reads as nothing, and before the app has asked anything, nothing is asked');
    const pop = cr.homeOf((await run('/videos/popular')).raw), wl = cr.homeOf((await run('/watchlist')).raw), sim = cr.homeOf((await run('/simulcasts/seasons/winter-2027')).raw);
    check(pop.rows.length === 1 && pop.rows[0].title === 'Popular' && pop.rows[0].items.length === 2 && wl.rows[0].title === 'Watchlist' && wl.rows[0].items.length === 1
      && sim.rows.map(r => `${r.title}:${r.items.length}`).join('|') === 'Winter 2027:1|Fall 2026:2' && (await run('/series/GAAAAAAA1/a-series')).raw === null && (await run('/search')).raw === null,
      'crunchyroll: Popular, the watchlist and a simulcast season (with the season before it) read as their rows; a title’s own page and search read as nothing');
    const s = await run('/search', { src: cr.searchJs('a "b"') }), found = cr.foundOf(s.raw);
    check(s.asked.length === 1 && found.map(t => `${t.title}:${t.tall}`).join('|') === 'A Series:true|B Series:true|A Film:true' && cr.foundOf(null).length === 0 && cr.foundOf('not json').length === 0,
      'crunchyroll: search reads its series and films from its own search, with names and posters; nothing found reads as nothing');
    // Read beside a film (reader.readAt, 2026-12-10): any of its pages from its player's own page, as on that page itself.
    const watchAt = '/watch/GAAAA1111/the-first-one';
    const same = async (p) => (await run(p)).raw === (await run(watchAt, { src: cr.readAt(p) })).raw;
    const beside = await run(watchAt, { src: cr.readAt('/discover') });
    check(await same('/discover') && await same('/videos/new') && await same('/videos/popular') && await same('/watchlist') && await same('/simulcast')
      && cr.READ_JS === cr.readAt() && cr.homeOf(beside.raw).rows.length === 4 && beside.asked.every(([u, a]) => u.startsWith('/') && !u.startsWith('//') && a === 'Bearer x')
      && (await run(watchAt)).raw === null && (await run(watchAt, { src: cr.readAt('/series/GAAAAAAA1/a-series') })).raw === null && (await run(watchAt, { src: cr.readAt('/discover'), how: null })).raw === null
      && !/scroll|\.click\(|\.focus\(|dispatchEvent|history\.|location\.(assign|replace|reload|href\s*=)|innerWidth|requestFullscreen/.test(cr.readAt('/discover')),
      'crunchyroll: beside a film, each of its pages reads from its player’s own page as it does on that page (its player’s page alone, a title’s page, or no sign-in noted read as nothing); nothing in the page is scrolled, pressed, moved or navigated');
    const rn = await run(watchAt, { src: cr.readAt('/discover'), renew: true }), rs = await run(watchAt, { src: cr.searchJs('a "b"'), renew: true });
    check(rn.raw === beside.raw && rs.raw === s.raw && rn.asked.some(([, a]) => a === 'Bearer x') && rn.asked.slice(-1)[0][1] === 'Bearer y' && rs.asked.map(([, a]) => a).join() === 'Bearer x,Bearer y'
      && (await run(watchAt, { src: cr.readAt('/discover'), refuse: true })).raw === null,
      'crunchyroll: a page asked just as its app’s sign-in ran out is asked again with the one its app renews it with (refused with no new one: nothing)');
    const { rowsRead, heroesRead } = await import('../lib/webvideo.js');
    const rr = rowsRead(h), hr = heroesRead(h);
    check(rr[0].cw && rr[0].items[0].sub === 'S2 E3 · B Three' && rr[0].items[0].at === 600 && rr[0].items[0].len === 1440 && rr[0].items[0].tall === false && rr[2].items[0].tall === true && !('sub' in rr[2].items[0])
      && hr[0].id === '/series/GAAAAAAA1/a-series' && hr[0].text === 'About A.',
      'web services: rows read beside a film are the same as those read on the page (Continue Watching, which episode and how far, posters, its hero)');
    const P ='https://www.crunchyroll.com/imgsrv/display/thumbnail/1920x1080/catalog/crunchyroll/abc123.png';
    check(cr.pic(P, 800) === 'https://imgsrv.crunchyroll.com/cdn-cgi/image/fit=contain%2Cformat=auto%2Cquality=85%2Cwidth=800/catalog/crunchyroll/abc123.png'
      && cr.pic('https://imgsrv.crunchyroll.com/cdn-cgi/image/width=480,blur=50/display/keyart/T001-base_asset_2x3-en-US', 400).endsWith('width=400/display/keyart/T001-base_asset_2x3-en-US')
      && cr.pic(P.replace('www.crunchyroll.com', 'www.crunchyroll.com.evil.example'), 400) === '' && cr.pic(P.replace('https:', 'http:'), 400) === '' && cr.pic('//evil.example/CurationAssets/x.png', 400) === ''
      && cr.pic('/CurationAssets/../admin/x.png', 400) === '' && cr.pic('/elsewhere/x.png', 400) === '' && cr.pic('https://imgsrv.crunchyroll.com:8443/catalog/crunchyroll/a.png', 400) === ''
      && cr.linkOf('series', 'GAAAAAAA1', 'a-series') === '/series/GAAAAAAA1/a-series' && cr.linkOf('movie_listing', 'GFFFFFFF3', 'a-film--x-') === '/series/GFFFFFFF3/a-film--x-' && cr.linkOf('episode', 'GEP0000A1', '../x') === '/watch/GEP0000A1'
      && cr.linkOf('game', 'GAAAAAAA1', 'x') === '' && cr.linkOf('series', '../GAAAAAAA1', 'x') === '' && cr.homeOf('not json') === null && cr.homeOf({ rows: [] }).rows.length === 0,
      'crunchyroll: pictures only from its own picture server over https, at a width it makes; a title only by its own page’s address');
    // Its player let go of by its own link before its page is put away (spec.letGo), and its cookie notice kept hidden (spec.hide).
    const { WEB } = await import('../lib/webservices.js'), { hideJs } = await import('../lib/webvideo.js'), crs = WEB.get('crunchyroll');
    const link = (href) => ({ href, clicked: 0, getAttribute: () => href, click() { this.clicked++; } });
    const links = [link('/videos/new'), link('https://www.crunchyroll.com/discover'), link('/discover')];
    const went = vm.runInNewContext(crs.SCRIPTS.LET_GO, { document: { querySelectorAll: () => links }, location: { href: 'https://www.crunchyroll.com/watch/GAAAAAAA1/x', origin: 'https://www.crunchyroll.com' }, URL });
    const none = vm.runInNewContext(crs.SCRIPTS.LET_GO, { document: { querySelectorAll: () => [link('https://evil.example/discover')] }, location: { href: 'https://www.crunchyroll.com/watch/GAAAAAAA1/x', origin: 'https://www.crunchyroll.com' }, URL });
    const added = []; const doc = { documentElement: { appendChild: (e) => added.push(e) }, head: null, getElementById: () => null, createElement: () => ({}), addEventListener: () => {} };
    vm.runInNewContext(hideJs(crs.spec.hide), { document: doc, addEventListener: () => {} });
    check(crs.spec.letGo === true && went === true && links[1].clicked === 1 && links[0].clicked + links[2].clicked === 0 && none === false
      && added.length === 1 && added[0].id === 'tc-hide' && added[0].textContent === '#onetrust-consent-sdk { display: none !important; }' && !['disney', 'hbomax', 'paramount', 'hulu'].some(k => WEB.get(k).spec.letGo || WEB.get(k).spec.hide),
      'crunchyroll: its player is left by its own link to its front page (no other) before its page is put away; its cookie notice is kept hidden, never agreed to; no other service does either');
    const cbad = [['TAP_JS', cr.TAP_JS], ['READ_JS', cr.READ_JS], ['searchJs', cr.searchJs('a "b" \\ `c` ${d}')], ['hideJs', hideJs('#a, .b[x="y"]')], ...Object.entries(crs.SCRIPTS)].filter(([, src]) => { try { new Function('return ' + src); return false; } catch { return true; } }).map(([n]) => n);
    check(!cbad.length, `crunchyroll: what it runs inside Crunchyroll’s page is sound JavaScript${cbad.length ? ' (not: ' + cbad.join(', ') + ')' : ''}`);
    // Its player's own refusal (spec.refused): its dialog's title and description, as the page words them (seen 2026-12-10).
    const { refusalJs, refusalOf, leaveFilms } = await import('../lib/webvideo.js');
    const words = { t: { textContent: ' Stream Limit  Reached ' }, m: { textContent: 'Continue watching on this device by stopping an existing stream or upgrading your subscription.' } };
    const overlay = (width) => ({ getBoundingClientRect: () => ({ width }), getAttribute: (a) => ({ 'aria-labelledby': 't', 'aria-describedby': 'm' })[a] || null, querySelector: () => null, querySelectorAll: () => [], textContent: 'Stream Limit Reached Continue… Try Again' });
    const pageWith = (els) => ({ document: { querySelectorAll: (q) => (q === crs.spec.refused ? els : []), getElementById: (id) => words[id] || null } });
    const said = refusalOf(vm.runInNewContext(refusalJs(crs.spec.refused), pageWith([overlay(0), overlay(960)])));
    const plain = refusalOf(vm.runInNewContext(refusalJs('.x'), { document: { querySelectorAll: () => [{ getBoundingClientRect: () => ({ width: 9 }), getAttribute: () => null, querySelector: () => ({ textContent: 'Video unavailable' }), querySelectorAll: () => [{ textContent: 'Not in your region.' }] }], getElementById: () => null } }));
    check(said === 'Stream Limit Reached. Continue watching on this device by stopping an existing stream or upgrading your subscription.' && plain === 'Video unavailable. Not in your region.'
      && vm.runInNewContext(refusalJs(crs.spec.refused), pageWith([overlay(0)])) === null && refusalOf(null) === '' && refusalOf('not json') === '' && refusalOf({ head: 'x'.repeat(500) }).length === 120
      && crs.SCRIPTS.WATCH.includes('error-overlay') && !['disney', 'hbomax', 'paramount', 'hulu'].some(k => WEB.get(k).spec.refused || WEB.get(k).SCRIPTS.WATCH.includes('aria-describedby')),
      'crunchyroll: its player’s own refusal (“Stream Limit Reached”) is read in its own words, its heading and message; one not shown, or none, is nothing; only a service whose refusal has been seen looks for one');
    // The server stopping: every service's films left at once, never waited for past the cap, never throwing.
    const lcalled = [];
    const lt0 = Date.now(), llate = await leaveFilms([{ leaveAll: () => { lcalled.push('a'); return new Promise(() => {}); } }, { leaveAll() { lcalled.push('b'); throw new Error('gone'); } }, { leaveAll: async () => { lcalled.push('c'); } }], 150);
    const lt1 = Date.now() - lt0, lall = await leaveFilms([{ leaveAll: async () => {} }, { leaveAll: async () => {} }], 1000), lnone = await leaveFilms([], 1000);
    check(llate === false && lt1 >= 140 && lt1 < 1000 && lcalled.join('') === 'abc' && lall === true && lnone === true && [...WEB.values()].every(s => typeof s.leaveAll === 'function'),
      'web services: a server stopping leaves every one’s film at once, waits no longer than its cap (2 s on the server) whatever one does, and never throws');
    // Play on a film's own page (PLAY_HERE): a link to another address there is its next episode, not this one's Play (2026-12-10).
    const box = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height });
    const el = (text, r, href) => { const e = { href, innerText: text, getAttribute: () => null, getBoundingClientRect: () => r }; e.closest = () => (href ? e : null); return e; };
    const nextEp = el('Play Episode 2', box(1400, 700, 420, 240), 'https://www.crunchyroll.com/watch/GBBBBBBB2/next-one');
    const ownBtn = el('Play', box(900, 500, 80, 80)), ownLink = el('Play', box(900, 500, 80, 80), 'https://www.crunchyroll.com/watch/GAAAAAAA1/x?t=0');
    const pressAt = (src, els) => JSON.parse(vm.runInNewContext(src, { document: { querySelectorAll: () => els }, location: { href: 'https://www.crunchyroll.com/watch/GAAAAAAA1/x', pathname: '/watch/GAAAAAAA1/x' }, innerHeight: 1080, URL, JSON }) || 'null');
    const at = (p) => (p ? `${p.x},${p.y}` : 'none');
    const { PLAY_JS: crPlay, PLAY_HERE: crHere } = crs.SCRIPTS;
    check(at(pressAt(crPlay, [ownBtn, nextEp])) === '1610,820' && at(pressAt(crHere, [ownBtn, nextEp])) === '940,540' && at(pressAt(crHere, [nextEp])) === 'none'
      && at(pressAt(crPlay, [ownBtn])) === '940,540' && at(pressAt(crHere, [ownBtn])) === '940,540' && at(pressAt(crHere, [ownLink, nextEp])) === '940,540',
      'web services: on a film’s own page a “Play Episode 2” link to another address is not taken for its Play (a title’s page still takes it); a Play button on the page itself is taken either way');
    // The phone's sign-in form: a password box's own SHOW/HIDE (Crunchyroll's, read off its page with the box in focus, 2026-12-10) is no step, nor part of its label.
    const { stepsOf } = await import('../lib/webvideo.js');
    const crForm = stepsOf({ head: 'Log In', notes: [], fields: [{ i: 1, label: 'Email Address', kind: 'email', max: 0 }, { i: 2, label: 'Password SHOW', kind: 'password', max: 0 }],
      buttons: [{ i: 3, text: 'SHOW', main: false }, { i: 4, text: 'LOG IN', main: true }, { i: 5, text: 'Hide', main: false }, { i: 6, text: 'Show more options', main: false }] });
    check(crForm.fields.map(f => f.label).join('|') === 'Email Address|Password' && crForm.buttons.map(b => `${b.text}${b.main ? '*' : ''}`).join('|') === 'LOG IN*|Show more options',
      'web services: a password box’s own SHOW or HIDE is not offered to the phone, and its word is not in the box’s label');
    // Who is watching, read off a service's page for TesFlix's sheet (2026-12-15): profiles alone, the lock rule, outside data checked.
    const { profilesOf, lockedBy, pinSayOf, profilesJs, profileAtJs } = await import('../lib/webvideo.js');
    const tileOf = (n, o = {}) => ({ n, h: '', p: `https://disney.images.edge.bamgrid.com/a/${encodeURIComponent(n)}.png`, i: 1, x: 100, y: 200, ...o });
    const dp = profilesOf(JSON.stringify([tileOf('Profile'), tileOf('Locked user', { h: 'avatar-image lock-icon' }), tileOf('User 2'), tileOf('Link Profile'), tileOf('Add Profile', { p: '', i: 0 }), tileOf('Edit Profiles', { p: '', i: 0 })]));
    check(dp.map(p => `${p.name}${p.locked ? '*' : ''}`).join('|') === 'Profile|Locked user*|User 2' && dp.every(p => p.pic.startsWith('https://disney.images.edge.bamgrid.com/') && p.x === 100 && p.y === 200),
      'who is watching: Disney+’s tiles read as its three profiles, the locked one marked; “Link Profile”, “Add Profile” and “Edit Profiles” left out');
    const odd = profilesOf([tileOf('Help', { p: '', i: 0 }), tileOf('Ann'), tileOf('Bo', { p: 'javascript:alert(1)' }), tileOf('Cy', { p: 'data:image/png;base64,AAAA', i: 1 }), tileOf('x'.repeat(41)), tileOf('Ann'), tileOf('Kids'), tileOf('Kids Mode'), tileOf('Manage profiles'), tileOf('Pin', { h: 'Pin avatar' }), tileOf('Dee​'), tileOf(''), null, 'x']);
    const bare = profilesOf([tileOf('Al', { p: '', i: 0 }), tileOf('Bea', { p: '', i: 0, h: 'isLocked' })]), many = profilesOf(Array.from({ length: 20 }, (_, k) => tileOf(`P${k}`)));
    check(odd.map(p => `${p.name}:${p.pic ? 'pic' : '-'}${p.locked ? '*' : ''}`).join('|') === 'Ann:pic|Bo:-|Cy:-|Kids:pic|Pin:pic|Dee:pic' && bare.map(p => `${p.name}${p.locked ? '*' : ''}`).join('|') === 'Al|Bea*' && many.length === 12
      && profilesOf('not json').length === 0 && profilesOf({ n: 'a' }).length === 0,
      'who is watching: names of 40 characters at most, each once; pictures by http(s) only; at most 12; a link with no picture among pictured tiles isn’t a profile, though tiles with none (initials) are; “Kids” is a profile, “Kids Mode” isn’t; a profile named “Pin” isn’t taken for locked');
    check(['isLocked', 'lock-icon', 'profile_lock', 'Padlock', 'PIN protected', 'pin-required', 'Locked'].every(lockedBy) && !['clock', 'unlocked', 'isUnlocked', 'spinner', 'pinned', 'blocked', '', null].some(lockedBy),
      'who is watching: a lock is told by a lock mark’s name or class, “Locked” or “PIN” beside it; not by words that only hold those letters (clock, unlocked, spinner, pinned)');
    check(pinSayOf(['Enter your Profile PIN', 'Forgot your PIN?', 'Incorrect PIN. Please try again.']) === 'Incorrect PIN. Please try again.' && pinSayOf(['Enter your Profile PIN', 'Cancel']) === '' && pinSayOf('not json') === ''
      && pinSayOf([`That PIN is wrong ${'x'.repeat(150)}`]).length === 80,
      'who is watching: a wrong PIN is said in the page’s own words of refusal, clipped; its other words (its heading, “Forgot your PIN?”) are not');
    // Real names that start like a button's (2026-12-15 review): only whole entries that plainly aren't profiles are left out.
    const named = profilesOf(['New York', 'Link', 'Newton', 'Adder', 'Switch Profiles', 'Add', 'Edit', 'Add a profile', 'Create Profile', 'New Profile', 'Manage Profiles', 'Editor'].map(n => tileOf(n)));
    check(named.map(p => p.name).join('|') === 'New York|Link|Newton|Adder|Editor',
      `who is watching: “New York”, “Link”, “Newton”, “Adder” and “Editor” are profiles; “Add”, “Edit”, “Switch Profiles”, “Add a profile”, “Create Profile”, “New Profile” and “Manage Profiles” aren’t (${named.map(p => p.name).join(', ')})`);
    // Wrong PINs are counted for each person, service and profile: five, then none for five minutes; a right one or the wait starts again.
    const { pinTries, PIN_TRIES, PIN_WAIT } = await import('../lib/netflix.js');
    let clockNow = 1e6;
    const tries = pinTries(() => clockNow), fourWrong = [1, 2, 3, 4].map(() => tries.wrong('a|kid'));
    const fifth = tries.wrong('a|kid'), shutNow = tries.shut('a|kid'), otherOpen = !tries.shut('a|mum') && !tries.shut('b|kid');
    clockNow += PIN_WAIT - 1; const stillShut = tries.shut('a|kid');
    clockNow += 2; const openAgain = !tries.shut('a|kid'), firstAgain = tries.wrong('a|kid');
    [1, 2, 3].forEach(() => tries.wrong('a|mum')); tries.right('a|mum');
    const rightResets = [1, 2, 3, 4].every(() => !tries.wrong('a|mum')) && !tries.shut('a|mum');
    const pinSrc = fs.readFileSync(new URL('../lib/webvideo.js', import.meta.url), 'utf8'), counted = pinSrc.split('\n').filter(l => l.includes('pinCount.wrong('));
    check(counted.length === 1 && /^\s*if \(r\.wrong\) \{ if \(pinCount\.wrong\(key\)\)/.test(counted[0]) && /\{ stuck: true \}/.test(pinSrc),
      'who is watching: a PIN counts as wrong only where the page said so in its own words (pinOn’s `wrong`); one it says nothing of is stuck, not counted');
    check(PIN_TRIES === 5 && fourWrong.every(x => x === false) && fifth === true && shutNow && otherOpen && stillShut && openAgain && firstAgain === false && rightResets,
      'who is watching: four wrong PINs are said wrong; the fifth shuts that person’s profile (no other’s) for five minutes; the wait, or a right PIN, starts the count again');
    const { pinTook, PROFILE_PAGES: PP, PIN_PAGES: PN } = await import('../lib/webvideo.js'), dg = { profiles: PP, pin: PN }, dHosts = WEB.get('disney').spec.hosts, dOut = WEB.get('disney').spec.signedOut;
    check(pinTook('www.disneyplus.com/home', dg, dHosts, dOut) && !pinTook('www.disneyplus.com/profiles/select', dg, dHosts, dOut) && !pinTook('www.disneyplus.com/profiles/select/enter-pin/2', dg, dHosts, dOut)
      && !pinTook('', dg, dHosts, dOut) && !pinTook('www.example.com/home', dg, dHosts, dOut) && !pinTook('www.disneyplus.com/identity/login', dg, dHosts, dOut) && !pinTook('www.disneyplus.com/', dg, dHosts, dOut),
      'who is watching: a PIN that finds the PIN step gone counts as taken only on a page of the service’s own past “who is watching”, its PIN step and its sign-in (a slow first try that took)');
    const wsrc = fs.readFileSync(new URL('../lib/webvideo.js', import.meta.url), 'utf8'), fnOf = (s, a, b) => s.slice(s.indexOf(a), s.indexOf(b, s.indexOf(a)));
    const pinPath = [fnOf(wsrc, 'export async function pinOn(', '/** The server is stopping'), fnOf(wsrc, '  async function profilePin(', '  const profilePic ='), fnOf(wsrc, '  const keyIn =', '  const tabOf =')].join('\n');
    const srvSrc = fs.readFileSync(new URL('../server.js', import.meta.url), 'utf8'), pinRoute = srvSrc.split('\n').find(l => l.startsWith("app.post('/api/web/:svc/profiles/pin',")) || '';
    const wbad = [['profilesJs', profilesJs()], ['profilesJs(sel)', profilesJs('.a[b="c"]')], ['profileAtJs', profileAtJs('', 'A "b" \\ `c` ${d}')]].filter(([, s]) => { try { new Function('return ' + s); return false; } catch { return true; } }).map(([n]) => n);
    check(!wbad.length && pinPath.length > 600 && !/console\.|log\.|writeFile|\.pinFor = pin|it\.pin\b/.test(pinPath) && /req\.body\.pin/.test(pinRoute) && !/query/.test(pinRoute) && WEB.get('disney').spec.profilePage === '/profiles/select'
      && ['hbomax', 'paramount', 'hulu', 'crunchyroll'].every(k => !WEB.get(k).spec.profilePage) && ['profiles', 'chooseProfile', 'profilePin', 'profilePic'].every(k => typeof WEB.get('hulu')[k] === 'function'),
      `who is watching: what it runs in a service’s page is sound JavaScript; a PIN comes in a request’s body alone and is typed into the page, never logged, written or kept; Disney+’s page is known, the others’ looked for${wbad.length ? ' (not: ' + wbad.join(', ') + ')' : ''}`);
    check(crs.spec.seekByPlayer === true && WEB.get('hulu').spec.seekByPlayer === true && !['disney', 'hbomax', 'paramount'].some(k => WEB.get(k).spec.seekByPlayer),
      'crunchyroll: its film is moved with its own player’s bar, never by its video’s time (set back past what it had fetched, it stalled for good)');
    // Browsing while a film plays: only a reader that reads any page from any other (readAt) is read beside the film.
    // Paramount+'s READ_JS reads the page it is on (its address, and the row list its page writes): its own page is shown then.
    const pp = WEB.get('paramount').spec.reader.READ_JS;
    check(typeof crs.spec.reader.readAt === 'function' && typeof crs.spec.reader.searchJs === 'function' && ['disney', 'hbomax', 'paramount', 'hulu'].every(k => !(WEB.get(k).spec.reader || {}).readAt) // (Disney+ has a search of its own, asked only with no film open)
      && /location\.pathname/.test(pp) && /collectionConfig/.test(pp),
      'web services: Crunchyroll’s pages and search are read beside a film open in its tab; no other’s are (Paramount+’s reader reads the page it is on)');
    // A film started by its id is left when its player closes, wherever the screen is (public/web.js leaveOnClose).
    const { filmLeft } = await import('../public/util.js');
    const fl = (o) => filmLeft({ sk: 'crunchyroll', hidden: false, showing: 'crunchyroll', starting: false, pageOwns: false, ...o });
    const src = (f) => fs.readFileSync(new URL(`../public/${f}`, import.meta.url), 'utf8');
    const webSrc = src('web.js'), nfSrc = src('netflix.js'), atvSrc = src('appletv.js'), utilSrc = src('util.js');
    check(fl({ hidden: true }) && !fl({ hidden: true, pageOwns: true }) && fl({ showing: 'plex' }) && fl({ showing: 'plex', pageOwns: true }) && !fl({}) && !fl({ pageOwns: true })
      && !fl({ hidden: true, starting: true }) && !fl({ showing: 'plex', starting: true })
      && /openPlayer\(svc, 'film'\);\s*leaveOnClose\(id\);/.test(webSrc) && /export function leaveOnClose[\s\S]{0,400}filmLeft\(\{/.test(utilSrc),
      'web services: a film is left when its player closes with no page of the service’s up to do it, or goes on to another source; never while one starts, and every start watches for it');
    // Netflix and Apple TV started by id (a phone, Up Next, Play here) were left only from their own page: the same watch now (2026-12-14).
    check(/openPlayer\('netflix', 'film'\);[\s\S]{0,400}leaveOnClose\('netflix', \{[\s\S]{0,300}\/api\/netflix\/leave/.test(nfSrc)
      && /openPlayer\('appletv', r\.id, false, true\);[\s\S]{0,400}leaveOnClose\('appletv', \{[^}]*pageOwns: \(\) => false[\s\S]{0,200}\/api\/appletv\/leave/.test(atvSrc) && !/function watchLoop/.test(atvSrc),
      'netflix, apple tv: a title started by id is left when its player closes or goes on to another source, wherever the screen is (not only from their own page)');
    // A recording asked for again after the service's page went on to its next episode by itself: not moved to the old place (2026-12-14).
    const { goesTo } = await import('../lib/webvideo.js');
    const tab = { lenFor: 'www.crunchyroll.com/watch/E1' };
    const g1 = goesTo(tab, 300, { t: 10, dur: 1430 }), g2 = goesTo(tab, 600, { t: 300, dur: 1430 });
    tab.lenFor = 'www.crunchyroll.com/watch/E2';
    const g3 = goesTo(tab, 1426, { t: 0.3, dur: 1430 }), g4 = goesTo(tab, 900, { t: 5, dur: 1430 });
    check(g1 && g2 && !g3 && g4 && !goesTo({}, 1429.5, { t: 0.3, dur: 1430 }) && !goesTo({}, 300, { t: 10, dur: 1430, ad: { left: '0:30' } }) && !goesTo({}, 300, { t: 10, dur: 0 }),
      'web services: a recording goes to the place asked, but not once the page went on to its next episode by itself since the last (it jumped to that one’s end), nor past the end, through an advert or with no length');
    // A title opening: Play is pressed on its own address or a page it led to, never on a catalogue page of the service's (2026-12-14).
    const { ownAt, catalogueAt } = await import('../lib/webvideo.js'), { SPECS } = await import('../lib/webservices.js'), crSpec = SPECS.find(x => x.id === 'crunchyroll');
    check(ownAt('www.crunchyroll.com/watch/GAAAA1111/the-first-one', '/watch/GAAAA1111') && ownAt('www.crunchyroll.com/de/watch/GAAAA1111', '/watch/GAAAA1111') && ownAt('www.paramountplus.com/shows/home/', '/shows/home/')
      && !ownAt('www.crunchyroll.com/discover', '/watch/GAAAA1111') && !ownAt('www.crunchyroll.com/watch/GBBBB2222/another-one', '/watch/GAAAA1111') && !ownAt('www.crunchyroll.com/watch/GAAAA111199', '/watch/GAAAA1111') && !ownAt('www.crunchyroll.com/', '/'),
      'web services: a title’s own address is the one asked, with a language before it or a name after it; no other title’s, and not the front page');
    check(SPECS.every(sp => { const host = new URL(sp.origin).host; return catalogueAt(sp, host + new URL(sp.start).pathname) && catalogueAt(sp, host + '/') && catalogueAt(sp, host) && sp.pages.every(pg => catalogueAt(sp, host + pg[2]) && catalogueAt(sp, host + '/en-us' + pg[2])) && catalogueAt(sp, host + new URL(sp.search('x')).pathname); })
      && catalogueAt(crSpec, 'www.crunchyroll.com/de/discover') && catalogueAt(crSpec, 'www.crunchyroll.com/pt-br/videos/new/')
      && !catalogueAt(crSpec, 'www.crunchyroll.com/watch/GAAAA1111/the-first-one') && !catalogueAt(crSpec, 'www.crunchyroll.com/series/GCCCC3333/some-series') && !catalogueAt(crSpec, 'www.crunchyroll.com/de/series/GCCCC3333')
      && !catalogueAt(SPECS.find(x => x.id === 'paramount'), 'www.paramountplus.com/shows/home/') && !catalogueAt(SPECS.find(x => x.id === 'hulu'), 'www.hulu.com/series/home-abc') && !catalogueAt(SPECS.find(x => x.id === 'disney'), 'www.disneyplus.com/en-us/browse/entity-123'),
      'web services: each service’s front page, tabs and search are catalogue pages, in any language; a title’s or a series’ page is not');
    const nfSrcLib = fs.readFileSync(new URL('../lib/netflix.js', import.meta.url), 'utf8');
    const wvSrc = fs.readFileSync(new URL('../lib/webvideo.js', import.meta.url), 'utf8'), openSrc = wvSrc.slice(wvSrc.indexOf('async function open(item)'), wvSrc.indexOf('async function leave()'));
    check(/return alone\(it, \(\) => opening\(it, item, url\)\)/.test(openSrc) && !/while \(it\.reading\)/.test(openSrc)
      && /const own = ownAt\(at, url\.pathname\), stray = !own && catalogueAt\(spec, at\)/.test(openSrc) && /if \(s\.watch && s\.has && !stray\)/.test(openSrc) && /\(own \|\| \(i >= 5 && !stray\)\)/.test(openSrc) && /s\.watch \|\| spec\.watch\.test\(at\) \? PLAY_HERE : PLAY_JS/.test(openSrc)
      && /stray && i >= 5 && !again[\s\S]{0,300}Page\.navigate[\s\S]{0,200}stray && again && i >= 10[\s\S]{0,300}return \{ ok: true, own: true \}/.test(openSrc)
      && /if \(it\.filming \|\| justOpened\(it\)\) \{[^\n]*return \{ own: true \}/.test(wvSrc) && /it\.viewers\.size \|\| it\.filming \|\| justOpened\(it\)\) throw/.test(wvSrc)
      && (nfSrcLib.match(/it\.filming \|\| justOpened\(it\)/g) || []).length === 4 && /it\.native = true; it\.openedAt = Date\.now\(\)/.test(nfSrcLib),
      'web services: a title opens with its tab held from catalogue reads, which wait and then leave its film alone; Play is never pressed on a catalogue page, nor a link to another episode on its player’s page: the title is asked for once more, then its own page is shown. Netflix’s reads leave a title just opened alone too');
  }
  const down = nf.inputOf({ t: 'down', x: 99999, y: -5 }), key = nf.inputOf({ t: 'key', k: 'Enter' });
  check(down[0][0] === 'Input.dispatchMouseEvent' && down[0][1].x === 1279 && down[0][1].y === 0 && key.length === 3 && key[0][1].windowsVirtualKeyCode === 13 && nf.inputOf({ t: 'text', s: 'a' })[0][1].text === 'a'
    && nf.inputOf({ t: 'text', s: 'x'.repeat(201) }).length === 0 && nf.inputOf({ t: 'key', k: 'F12' }).length === 0 && nf.inputOf({ t: 'run', js: 'alert(1)' }).length === 0 && nf.inputOf(null).length === 0,
    'netflix: a viewer can tap, type and press a few keys, kept inside the screen; nothing else it sends does anything');
  const lic = await import('../tools/licence-check.mjs');
  const lockOf = (license, dev) => ({ packages: { '': {}, 'node_modules/a': { license, dev } } });
  check(lic.refused(lockOf('MIT')).length === 0 && lic.refused(lockOf('(Apache-2.0 AND BSD-3-Clause)')).length === 0 && lic.refused(lockOf('GPL-3.0'))[0].name === 'a' && lic.refused(lockOf('(MIT OR GPL-3.0)')).length === 1 && lic.refused(lockOf(undefined))[0].licence === 'none stated' && lic.refused(lockOf('GPL-3.0', true)).length === 0,
    'licences: a dependency is accepted only when every licence it names is on the list (a tool used only in development is not looked at)');
  const gfn = await import('../lib/games/gfn.js');
  const z = gfn.zoneOf({ requestStatus: { serverId: 'NP-CHI-04' }, metaData: [{ key: 'local-region', value: 'Illinois (USA)' }, { key: 'gfn-regions', value: 'Illinois (USA),Texas (USA),Elsewhere' },
    { key: 'Illinois (USA)', value: 'https://us-central.cloudmatchbeta.nvidiagrid.net' }, { key: 'Texas (USA)', value: 'https://us-south.cloudmatchbeta.nvidiagrid.net' }, { key: 'Elsewhere', value: 'https://evil.example.com' }] });
  check(z.id === 'NP-CHI-04' && z.region === 'Illinois (USA)' && z.regions.length === 2 && z.regions[1].url === 'https://us-south.cloudmatchbeta.nvidiagrid.net' && gfn.zoneOf({}).regions.length === 0,
    'geforce now: the nearest zone and each region’s address are read, and only NVIDIA’s own addresses are kept');
  const item = { id: 'app-1', title: 'A Game', images: { TV_BANNER: 'https://img.nvidiagrid.net/apps/x/TV.jpg', GAME_BOX_ART: 'https://example.com/steal.jpg' }, gfn: { minimumMembershipTierLabel: 'Free', playabilityState: 'PLAYABLE' },
    variants: [{ id: '111', appStore: 'EPIC', gfn: { status: 'AVAILABLE', library: { status: 'NOT_OWNED' } } }, { id: '222', appStore: 'STEAM', gfn: { status: 'AVAILABLE', library: { status: 'MANUAL', selected: true } } }] };
  const g = gfn.gameOf(item), none = gfn.gameOf({ ...item, variants: item.variants.slice(0, 1) });
  {
    const was = gfn.gameOf({ ...item, images: { ...item.images, HERO_IMAGE: 'https://img.nvidiagrid.net/apps/x/HERO.jpg', GAME_LOGO: 'https://img.nvidiagrid.net/apps/x/LOGO.png' },
      variants: [{ id: '111', appStore: 'EPIC', gfn: { status: 'AVAILABLE', library: { status: 'NOT_OWNED', lastPlayedDate: '2030-01-01T00:00:00.000' } } }, { id: '222', appStore: 'STEAM', gfn: { status: 'AVAILABLE', library: { status: 'MANUAL', selected: true, lastPlayedDate: '2026-12-05T00:25:36.000' } } }] });
    check(was.played === Date.UTC(2026, 11, 5, 0, 25, 36) && was.hero.endsWith('/HERO.jpg') && was.logo.endsWith('/LOGO.png') && g.played === 0 && g.hero === '' && g.logo === '',
      `geforce now: when the account last played its own copy, and the game’s plain picture and logo (${new Date(was.played).toISOString()})`);
  }
  check(g.id === '222' && g.store === 'Steam' && g.owned && g.available && g.art.endsWith('/TV.jpg') && g.poster === '' && none.id === '111' && !none.owned && gfn.gameOf({ title: 'No copies', variants: [] }) === null,
    'geforce now: a game is started as the copy the account owns, and its pictures come from NVIDIA’s picture server only');
  const m = gfn.membershipOf({ membershipTier: 'Free', remainingTimeInMinutes: 5400, totalTimeInMinutes: 6000 });
  check(m.tier === 'Free' && m.minutesLeft === 5400 && m.minutesAll === 6000 && gfn.membershipOf({}).minutesLeft === null && gfn.claims('a.' + Buffer.from('{"sub":"u1","exp":5}').toString('base64url') + '.c').sub === 'u1' && !gfn.claims('junk').sub,
    'geforce now: the membership and the time left are read, and a token’s owner');
  check(friendAllowed('POST', '/api/health') && !friendAllowed('GET', '/api/diag'), 'friends: their car may say how a playback went, and they still can’t read Diagnostics');
  // A session's answer, as the service gave it for a real one in the queue (2026-12-01).
  const queued = gfn.sessionOf({ requestStatus: { statusCode: 1, statusDescription: 'SUCCESS_STATUS' }, session: { sessionId: 'cc09f5d4-97fa', status: 1, gpuType: '', sessionAds: null, sessionAdsRequired: false,
    seatSetupInfo: { queuePosition: 45, seatSetupStep: 1, seatSetupEta: 30000 }, sessionControlInfo: { ip: 'np-nwk-03.cloudmatchbeta.nvidiagrid.net', port: 443, usage: 10 },
    connectionInfo: [{ ip: null, resourcePath: null, usage: 14, port: 322 }, { ip: null, resourcePath: null, usage: 14, port: 48322 }] } });
  check(queued.id === 'cc09f5d4-97fa' && queued.status === 1 && queued.queue === 45 && queued.etaMs === 30000 && queued.control === 'np-nwk-03.cloudmatchbeta.nvidiagrid.net' && queued.host === '' && queued.media === null && !queued.adsRequired && queued.error === '', 'gfn: a queued session is read (place, wait, its zone)');
  const rig = gfn.sessionOf({ requestStatus: { statusCode: 1 }, session: { sessionId: 'd9ce', status: 2, gpuType: '3050b / L40G-6', sessionControlInfo: { ip: 'np-chi-04.cloudmatchbeta.nvidiagrid.net' },
    connectionInfo: [{ ip: null, resourcePath: 'rtsps://66-22-135-140.cloudmatchbeta.nvidiagrid.net:322', usage: 14, port: 322 }, { ip: null, resourcePath: 'rtsps://66-22-135-140.cloudmatchbeta.nvidiagrid.net:48322', usage: 14, port: 48322 }] } });
  check(rig.control === 'np-chi-04.cloudmatchbeta.nvidiagrid.net' && rig.signalling === 'wss://66-22-135-140.cloudmatchbeta.nvidiagrid.net:443/nvst/' && rig.media.ip === '66.22.135.140' && rig.media.port === 48322, 'gfn: a session with a rig: where to ask, where to connect, where the picture comes from');
  check(gfn.addressOf(1345682432) === '80.53.124.0' && gfn.addressOf({ value: ['10.0.0.1'] }) === '10.0.0.1' && gfn.addressOf(null) === '' && gfn.sessionOf({ requestStatus: { statusCode: 11, statusDescription: 'NO' } }).error === 'NO', 'gfn: addresses in every form they come in, and a refusal');
  const ask = gfn.sessionRequest('102343911', 'dev1', { width: 1280, height: 720, fps: 60 }).sessionRequestData;
  check(ask.appId === 102343911 && ask.clientPlatformName === 'browser' && ask.clientRequestMonitorSettings[0].widthInPixels === 1280 && ask.metaData.some(m => m.key === 'GSStreamerType' && m.value === 'WebRTC') && ask.metaData.some(m => m.key === 'wssignaling' && m.value === '1'), 'gfn: what a session is asked for');
  check(JSON.stringify(gfn.sizeFor({ height: 1080, fps: 60 })) === '{"width":1920,"height":1080,"fps":60}' && gfn.sizeFor({ height: 720, fps: 30 }).width === 1280 && gfn.sizeFor({ height: 720, fps: 30 }).fps === 30 && gfn.sizeFor({}).height === 1080 && gfn.sizeFor({ height: 999, fps: 240 }).height === 1080 && gfn.sizeFor({ height: 999, fps: 240 }).fps === 60 && gfn.sizeFor({ height: 2160 }).width === 3840, 'gfn: the picture asked for is one of the known sizes (1080p60 unless told)');
  check(friendAllowed('DELETE', '/api/gfn/session') && friendAllowed('POST', '/api/gfn/session'), 'friends: may start and end their own GeForce NOW game');
  check(friendAllowed('POST', '/api/gfn/signin') && friendAllowed('GET', '/api/gfn/games') && friendAllowed('POST', '/api/gfn/signout'), 'friends: may sign in to their own GeForce NOW');
}
{
  const { trackLabel } = await import('../lib/probe.js');
  check(trackLabel('ces', 'Čeština') === 'Czech · Čeština' && trackLabel('ell', 'Ελληνικά') === 'Greek · Ελληνικά' && trackLabel('eng', 'English') === 'English' && trackLabel('dan', 'Dansk') === 'Danish · Dansk',
    'tracks: a language is named, the ones in the table and any other Node knows (ces, ell), never a bare code');
  check(trackLabel('xyz', 'Mystery') === 'xyz · Mystery' && trackLabel('und', 'Commentary') === 'Commentary' && trackLabel('', '', 'aac') === 'aac', 'tracks: an unknown code stays as it came; no language, the title or the codec');
}
{
  // Stremio: add-on answers as the protocol gives them (github.com/Stremio/stremio-addon-sdk), personal details left out.
  const st = await import('../lib/stremio.js');
  const cinemeta = { id: 'com.linvo.cinemeta', name: 'Cinemeta', resources: ['catalog', 'meta', 'addon_catalog'], types: ['movie', 'series'], idPrefixes: ['tt'],
    catalogs: [{ type: 'movie', id: 'top', name: 'Popular', extra: [{ name: 'search' }, { name: 'skip' }] }, { type: 'series', id: 'top', name: 'Popular', extra: [{ name: 'genre' }, { name: 'skip' }] },
      { type: 'movie', id: 'search-only', name: 'Search', extra: [{ name: 'search', isRequired: true }] }] };
  const torrents = { id: 'x.t', name: 'Some add-on', resources: [{ name: 'stream', types: ['movie', 'series'], idPrefixes: ['tt', 'kitsu'] }], types: [], catalogs: [] };
  const list = st.addonsOf({ addons: [{ transportUrl: 'https://v3-cinemeta.strem.io/manifest.json', manifest: cinemeta }, { transportUrl: 'https://a.test/conf/manifest.json', manifest: torrents }, { transportUrl: 'not an add-on', manifest: {} }, { manifest: cinemeta }] });
  check(list.length === 2 && list[0].base === 'https://v3-cinemeta.strem.io' && list[1].base === 'https://a.test/conf' && st.addonsOf(null).length === 0 && st.addonsOf({ addons: 'x' }).length === 0, 'stremio: the add-ons in the person’s order, their addresses without manifest.json; an empty or odd answer is no add-ons');
  check(st.serves(cinemeta, 'meta', 'series', 'tt0903747') && !st.serves(cinemeta, 'meta', 'series', 'kitsu:1') && !st.serves(cinemeta, 'stream', 'movie', 'tt1') && st.serves(torrents, 'stream', 'series', 'kitsu:1:2') && !st.serves(torrents, 'stream', 'tv', 'tt1'), 'stremio: which add-on answers what (resources, types and id prefixes, its own or each resource’s)');
  const cats = st.catalogsOf(list);
  check(cats.length === 3 && cats[0].title === 'Popular Movies' && cats[1].title === 'Popular Series' && cats[0].browse && !cats[2].browse && cats[0].searchable && !cats[1].searchable && cats[2].searchable && cats[0].skip && /^[0-9a-f]{12}$/.test(cats[0].key) && cats[0].key !== cats[1].key, 'stremio: catalogs become rows; one that needs a search only answers searches');
  const bb = { id: 'tt0903747', type: 'series', name: 'Breaking Bad', releaseInfo: '2008–2013', description: 'A teacher.', genres: ['Drama', 'Crime'], poster: 'https://images.test/p.jpg', background: 'https://images.test/b.jpg', logo: 'https://images.test/l.png', runtime: '49 min',
    videos: [{ id: 'tt0903747:1:2', season: 1, episode: 2, title: 'Cat’s in the Bag…', released: '2008-01-27T00:00:00.000Z', thumbnail: 'https://images.test/e2.jpg' }, { id: 'tt0903747:1:1', season: 1, episode: 1, title: 'Pilot', released: '2008-01-20T00:00:00.000Z' },
      { id: 'tt0903747:0:1', season: 0, episode: 1, title: 'Extra', released: '2009-01-01T00:00:00.000Z' }, { id: 'tt0903747:2:1', season: 2, episode: 1, name: 'Seven Thirty-Seven', released: '2009-03-08T00:00:00.000Z' }, { id: 'tt0903747:9:1', season: 9, episode: 1, title: 'Not out yet', released: '2099-01-01T00:00:00.000Z' }] };
  const show = st.itemOf(bb), pic = (u) => st.unseal(new URL(u, 'http://x').searchParams.get('u'));
  check(st.itemOf(bb).poster === show.poster && st.unseal(`${new URL(show.poster, 'http://x').searchParams.get('u')}A`) === '' && st.unseal('') === '' && st.unseal(Buffer.from('https://x.test/a.jpg').toString('base64url')) === '', 'stremio: a picture’s address is the same each time, and one that isn’t ours or was changed opens to nothing');
  check(show.id === 'series|tt0903747' && show.type === 'show' && show.year === 2008 && show.duration === 49 * 60 && show.genres.join() === 'Drama,Crime' && /^\/api\/src\/stremio\/img\?u=[\w-]+$/.test(show.poster) && pic(show.poster) === 'https://images.test/p.jpg' && pic(show.bg) === 'https://images.test/b.jpg' && show.logo, 'stremio: a title (its id keeps its type, the year, the length, pictures through the server)');
  const seasons = st.seasonsOf(bb);
  check(seasons.map(x => x.title).join() === 'Specials,Season 1,Season 2' && seasons[1].id === 'series|tt0903747|#1', 'stremio: seasons from the episodes’ numbers, ones not out yet left out');
  const eps = st.episodesOf(bb, 1);
  check(eps.map(e => e.index).join() === '1,2' && eps[0].id === 'series|tt0903747|tt0903747:1:1' && eps[0].showId === 'series|tt0903747' && eps[0].grandparent === 'Breaking Bad' && pic(eps[1].thumb) === 'https://images.test/e2.jpg' && st.episodesOf(bb, 2)[0].title === 'Seven Thirty-Seven', 'stremio: a season’s episodes in order, each knowing its show');
  check(st.seasonsOf({ id: 'c', type: 'channel', name: 'C', videos: [{ id: 'v1', title: 'One' }] }) === null && st.episodesOf({ id: 'c', type: 'channel', name: 'C', videos: [{ id: 'v1', title: 'One' }] }, null).length === 1, 'stremio: videos without seasons are listed as they are');
  const p = st.parseId('series|tt0903747|tt0903747:1:2'), ps = st.parseId('series|tt0903747|#2'), pm = st.parseId('movie|tt1254207');
  let refused = 0; for (const bad of ['', 'movie', 'Movie|tt1', '../x|y', `movie|${'x'.repeat(400)}`]) { try { st.parseId(bad); } catch { refused++; } }
  check(p.videoId === 'tt0903747:1:2' && p.season === null && ps.season === 2 && ps.videoId === null && pm.metaId === 'tt1254207' && !pm.videoId && refused === 5, 'stremio: item ids (title, season, episode) are read, and odd ones refused');
  const tor = st.streamOf({ name: 'Add-on\n1080p', title: 'Name.1080p\n💾 2 GB', infoHash: 'DD8255ECDC7CA55FB0BBF81323D87062DB1F6D1C', fileIdx: 2, sources: ['tracker:udp://t.test:1337/announce', 'dht:dd8255ecdc7ca55fb0bbf81323d87062db1f6d1c', 'file:///etc/passwd'], behaviorHints: { bingeGroup: 'x-1080p', filename: 'a.mkv' } }, 'Some add-on');
  check(tor.how === 'torrent' && tor.infoHash === 'dd8255ecdc7ca55fb0bbf81323d87062db1f6d1c' && tor.fileIdx === 2 && tor.trackers.length === 2 && tor.name === 'Add-on 1080p' && tor.lines.join('|') === 'Name.1080p|💾 2 GB' && tor.group === 'x-1080p', 'stremio: a torrent stream (its hash, file, trackers as Stremio passes them, nothing else)');
  const web = st.streamOf({ url: 'https://cdn.test/a.mp4', behaviorHints: { proxyHeaders: { request: { 'User-Agent': 'x', 'Bad\r\nHeader': 'y', Referer: 'a\r\nb' } } } }, 'A');
  const mag = st.streamOf({ url: 'magnet:?xt=urn:btih:dd8255ecdc7ca55fb0bbf81323d87062db1f6d1c&dn=x' }, 'A');
  check(web.how === 'url' && web.headers === 'User-Agent: x\r\n' && st.streamOf({ ytId: 'aqz-KE-bpKQ' }, 'A').how === 'youtube' && mag.how === 'torrent' && mag.fileIdx === -1 && st.streamOf({ externalUrl: 'https://x.test' }, 'A').how === null && st.streamOf({ url: 'file:///etc/passwd' }, 'A').how === null && st.streamOf(null, 'A') === null, 'stremio: web, YouTube and magnet streams; headers without line breaks; files and other apps can’t play');
  const pl = [{ key: 'a', playable: false, group: 'g' }, { key: 'b', playable: true, group: 'h' }, { key: 'c', playable: true, group: 'g' }];
  check(st.pick(pl).key === 'b' && st.pick(pl, { group: 'g' }).key === 'c' && st.pick(pl, { chosen: 'b', group: 'g' }).key === 'b' && st.pick(pl, { chosen: 'a' }).key === 'b' && st.pick([]) === null, 'stremio: which stream plays: the chosen one, else the add-on and group played last, else the first that can');
  const relink = [{ key: 'u:new1', playable: true, addon: 'L', name: 'L', lines: ['720p'], group: 'g' }, { key: 'u:new2', playable: true, addon: 'L', name: 'L', lines: ['1080p'] }];
  check(st.pick(relink, { chosen: 'u:old', like: { addon: 'L', name: 'L', lines: '1080p' }, group: 'g' }).key === 'u:new2' && st.pick(relink, { chosen: 'u:new1', like: { addon: 'L', name: 'L', lines: '1080p' } }).key === 'u:new1'
    && st.pick(relink, { like: { addon: 'L', name: 'L', lines: '4K' }, group: 'g' }).key === 'u:new1',
    'stremio: a stream whose link was refused is found again by its add-on, name and lines when its new link has a new key; a choice still there comes first, and one not found falls back as before');
  const at = st.addressOf(tor, 'http://192.168.1.5:11470');
  check(at.url === 'http://192.168.1.5:11470/dd8255ecdc7ca55fb0bbf81323d87062db1f6d1c/2?tr=tracker%3Audp%3A%2F%2Ft.test%3A1337%2Fannounce&tr=dht%3Add8255ecdc7ca55fb0bbf81323d87062db1f6d1c'
    && st.addressOf({ how: 'url', url: 'http://127.0.0.1:11470/abc/0', headers: '' }, 'http://192.168.1.5:11470').url === 'http://192.168.1.5:11470/abc/0' && st.addressOf(web, '').url === 'https://cdn.test/a.mp4', 'stremio: a torrent plays from the owner’s streaming server; the server’s own local address points there too');
  let noServer = ''; try { st.addressOf(tor, ''); } catch (e) { noServer = e.code; }
  check(noServer === 'NO_STREAM_SERVER', 'stremio: a torrent with no streaming server says where to add one');
  check(st.isLocalHost('localhost') && st.isLocalHost('192.168.1.5') && st.isLocalHost('10.0.0.1') && st.isLocalHost('nas.local') && st.isLocalHost('[::1]') && st.isLocalHost('stremio') && !st.isLocalHost('v3-cinemeta.strem.io') && !st.isLocalHost('8.8.8.8')
    && st.webUrl('http://192.168.1.5/x') === null && st.webUrl('http://192.168.1.5/x', { lan: true }) === 'http://192.168.1.5/x' && st.webUrl('ftp://a.test/x') === null && st.webUrl('https://u:p@a.test/') === null, 'stremio: add-on addresses: the internet only, the home network for the owner, web addresses only');
  const lib = [{ _id: 'tt1', type: 'movie', removed: false, temp: false, state: { timeOffset: 100, lastWatched: '2026-12-01T00:00:00Z' } }, { _id: 'tt2', type: 'series', removed: true, temp: true, state: { timeOffset: 5, lastWatched: '2026-12-02T00:00:00Z' } },
    { _id: 'tt3', type: 'movie', removed: true, temp: false, state: { timeOffset: 50 } }, { _id: 'tt4', type: 'movie', removed: false, temp: false, state: { timeOffset: 0 } }, { _id: 'x', type: 'other', removed: false, state: { timeOffset: 9 } }];
  check(st.continueOf(lib).map(x => x._id).join() === 'tt2,tt1' && st.continueOf([]).length === 0, 'stremio: Continue is what was left partway and not taken out of the library, latest first (Stremio’s own rule)');
  const now = new Date('2026-12-03T10:00:00Z');
  const fresh = st.progressed(null, { meta: { id: 'tt0903747', type: 'series', name: 'Breaking Bad', poster: 'https://p.test/x.jpg' }, videoId: 'tt0903747:1:2', timeSec: 125.4, durationSec: 2900, now });
  const kept = st.progressed({ ...fresh, removed: false, temp: false, name: 'Mine', state: { ...fresh.state, timesWatched: 1 } }, { meta: { id: 'tt0903747', type: 'series' }, videoId: 'tt0903747:1:3', timeSec: 2800, durationSec: 2900, now, finished: true });
  check(fresh._id === 'tt0903747' && fresh.removed && fresh.temp && fresh.state.timeOffset === 125400 && fresh.state.duration === 2900000 && fresh.state.video_id === 'tt0903747:1:2' && fresh._mtime === now.toISOString()
    && kept.name === 'Mine' && !kept.removed && kept.state.timeOffset === 0 && kept.state.timesWatched === 2 && kept.state.flaggedWatched === 0 && kept.state.video_id === 'tt0903747:1:3', 'stremio: progress as Stremio’s apps write it; an item already there keeps everything else, a finished one starts over next time');
  check(friendAllowed('POST', '/api/stremio/signin') && friendAllowed('GET', '/api/stremio/signin') && friendAllowed('POST', '/api/stremio/signout') && friendAllowed('GET', '/api/stremio/streams/movie%7Ctt1') && friendAllowed('POST', '/api/stremio/stream')
    && !friendAllowed('POST', '/api/stremio/server') && !friendAllowed('GET', '/api/stremio/server'), 'friends: they sign in to their own Stremio and choose streams; the streaming server is the owner’s');
}
// YouTube TV (lib/youtubetv.js): its answers read as TesFlix's. The answers here are made up in the shape YouTube TV sends.
{
  const tv = await import('../lib/youtubetv.js');
  const page = '<script src="/s/_/ytvlr/_/js/k=x/m=base"></script>{"INNERTUBE_CLIENT_NAME":"TVHTML5_UNPLUGGED","INNERTUBE_CLIENT_VERSION":"7.20261202.14.00","INNERTUBE_CONTEXT_CLIENT_NAME":65}';
  const id = tv.identityOf(page, 'x={clientId:"123-abc.apps.googleusercontent.com",yb:"s3cr3t-value"}');
  check(id && id.id === '123-abc.apps.googleusercontent.com' && id.secret === 's3cr3t-value' && id.name === 'TVHTML5_UNPLUGGED' && id.num === '65' && tv.scriptOf(page) === 'https://www.youtube.com/s/_/ytvlr/_/js/k=x/m=base'
    && tv.identityOf('<html>', 'nothing') === null && tv.scriptOf('<script src="https://elsewhere.test/m=base">') === '', 'youtube tv: the app’s identity is read from its own page and script, and only from YouTube’s address');
  const air = (t, b, e, more = {}) => ({ epgAiringRenderer: { beginTimeMs: String(b), endTimeMs: String(e), primaryText: { simpleText: t }, infoPanel: { epgInfoPanelRenderer: { thumbnail: { thumbnails: [{ url: '//yt3.ggpht.com/pic=x' }] }, tertiaryContainer: { unpluggedBadgedTextRenderer: { items: [{ unpluggedTextRenderer: { text: { simpleText: 'Football • Sports' } } }] } } } }, ...more } });
  const row = (name, sid, airings, vid) => ({ epgRowRenderer: { stationId: sid, station: { epgStationRenderer: { name: { simpleText: name }, stationId: sid, icon: { thumbnails: [{ url: '//yt3.ggpht.com/logo=x' }] }, secondaryIcon: { thumbnails: [{ url: 'https://evil.test/x.png' }] } } }, navigationEndpoint: { watchEndpoint: { videoId: vid } }, airings } });
  const T = 1796600000000, H = 3600e3;
  const answer = (later) => ({ contents: { epgRenderer: { headerRenderer: { epgPaginationRenderer: { contents: [] } }, paginationRenderer: { epgPaginationRenderer: { beginTimeMs: String(T), endTimeMs: String(T + 24 * H), contents: [
    row('One', 'UCone', [air('The Game', T - H, T + H, { navigationEndpoint: { watchEndpoint: { videoId: 'abcDEF12345' } } }), air('After', T + H, T + 2 * H, later), air('Next week', T + 30 * H, T + 31 * H, later)], 'abcDEF12345'),
    row('', 'UCtwo', [air('Untitled channel', T, T + H)], 'bad id!'), { epgRowRenderer: { stationId: 'UCnone', airings: [] } }] } } } } });
  const g = tv.guideOf(answer({ navigationEndpoint: { browseEndpoint: { browseId: 'UCshow' } } }));
  check(g.rows.length === 2 && g.begin === T && g.rows[0].id === 'UCone' && g.rows[0].name === 'One' && g.rows[0].logo === 'https://yt3.ggpht.com/logo=x' && g.rows[0].mark === '' && g.rows[0].play === 'abcDEF12345'
    && g.rows[0].airs.length === 3 && g.rows[0].airs[0].kind === 'Football • Sports' && g.rows[0].airs[0].play === 'abcDEF12345' && g.rows[0].airs[1].play === '' && g.rows[0].airs[0].pic === 'https://yt3.ggpht.com/pic=x' && g.rows[1].play === '', 'youtube tv: the guide’s channels and programmes, a picture only from Google’s own hosts, nothing odd taken as a video');
  const d = tv.dayOf(g, T);
  check(d.rows[0].airs.length === 2 && d.end === T + 24 * H && tv.dayOf(g, T + 48 * H).rows.length === 0, '…and a day’s answer is cut to that day');
  {
    // Next up in the player: the airing after the one on, from the channel's own airings in any order.
    const airs = g.rows[0].airs, n1 = tv.nextAiring(airs, airs[0]), n2 = tv.nextAiring([...airs].reverse(), airs[1]);
    check(n1 && n1.t === 'After' && n1.b === T + H && n1.e === T + 2 * H && n2 && n2.t === 'Next week' && tv.nextAiring(airs, airs[2]) === null
      && tv.nextAiring([airs[0], { t: 'Broken', b: T + H, e: T + H }], airs[0]) === null && tv.nextAiring(null, airs[0]) === null, 'youtube tv: Next up is the channel’s following airing, {t, b, e}, and nothing after the last or from a broken one');
  }
  const offer = { navigationEndpoint: { unpluggedInitiateInlinePurchaseCommand: {} } }, plays = { navigationEndpoint: { watchEndpoint: { videoId: 'abcDEF12345' } } };
  const lineup = (n, locked) => ({ contents: { epgRenderer: { paginationRenderer: { epgPaginationRenderer: { beginTimeMs: String(T), endTimeMs: String(T + H), contents: Array.from({ length: n }, (_, i) => row('Ch' + i, 'UC' + i, [air('On now', T, T + H, i < locked ? offer : plays)], 'abcDEF12345')) } } } } });
  check(tv.hasPlan(lineup(10, 1)) === true && tv.hasPlan(lineup(10, 4)) === false && tv.hasPlan({}) === false && tv.guideOf({}).rows.length === 0 && tv.guideOf(lineup(2, 1)).rows[0].airs[0].locked === true && !tv.guideOf(lineup(2, 1)).rows[1].airs[0].locked, '…a channel the membership doesn’t include is locked, and an account with many of them has no plan');
  const home = tv.homeOf({ contents: { sectionListRenderer: { contents: [{ unpluggedHomeShelfRenderer: { primaryText: { runs: [{ text: 'Top picks for you' }] }, content: { horizontalListRenderer: { items: [
    { unpluggedGridVideoRenderer: { primaryText: { simpleText: 'Home Team' }, primaryTextSecondLine: { simpleText: 'Away Team' }, secondaryText: { simpleText: 'One • 7:20 PM' }, startTimeSeconds: '1796600000', endTimeSeconds: '1796607200', badge: { unpluggedTextBadgeRenderer: { type: 'LIVE' } }, navigationEndpoint: { watchEndpoint: { videoId: 'abcDEF12345' } }, thumbnail: { thumbnails: [{ url: '//yt3.ggpht.com/a' }] } } }, { unpluggedGridVideoRenderer: {} }] } } } }, { unpluggedHomeShelfRenderer: { primaryText: { simpleText: 'Empty' }, content: {} } }] } } });
  check(home.length === 1 && home[0].title === 'Top picks for you' && home[0].items.length === 1 && home[0].items[0].t === 'Home Team · Away Team' && home[0].items[0].live && home[0].items[0].b === 1796600000000 && home[0].items[0].play === 'abcDEF12345' && tv.homeOf({}).length === 0, 'youtube tv: Home’s shelves, an empty one left out');
  const lib = tv.libraryOf({ contents: { x: [{ unpluggedBrowseItemRenderer: { primaryText: { simpleText: 'A Film' }, secondaryText: { simpleText: '2000 • PG-13' }, contentType: 'MOVIE', navigationEndpoint: { browseEndpoint: { browseId: 'UCfilm0001' } } } }] } });
  const none = tv.libraryOf({ contents: { sectionListRenderer: { contents: [{ unpluggedEmptyStateRenderer: { primaryText: { runs: [{ text: 'Record as much as you want' }] } } }] } } });
  check(lib.items.length === 1 && lib.items[0].t === 'A Film' && lib.items[0].kind === 'MOVIE' && lib.items[0].id === 'UCfilm0001' && none.items.length === 0 && none.empty === 'Record as much as you want', 'youtube tv: the library, and its own words when there is nothing in it');
  check(tv.nameOf({ a: [{ accountName: { simpleText: 'Jamie R.' } }] }) === 'Jamie R.' && tv.nameOf({ x: 'jamie@example.com' }) === 'jamie@example.com' && tv.nameOf({}) === '', 'youtube tv: whose account it is');
  const chip = (title, p, id = 'FEunplugged_chips') => ({ unpluggedChipRenderer: { chipId: p, title: { simpleText: title }, navigationEndpoint: { browseEndpoint: { browseId: id, params: p } } } });
  const chips = tv.chipsOf({ a: { items: [chip('Sports', 'abc123%3D'), chip('Sports', 'abc123%3D'), chip('News', 'def-456'), chip('Elsewhere', 'zzz', 'FEsomething_else'), chip('Odd', 'has spaces')] } });
  check(chips.length === 2 && chips[0].title === 'Sports' && chips[0].p === 'abc123%3D' && chips[1].title === 'News' && tv.chipsOf({}).length === 0 && friendAllowed('GET', '/api/ytv/category'), 'youtube tv: its own categories, each once, and only ones that lead to a category page');
  const play = await import('../lib/ytvplay.js');
  check(play.mayOpen('https://www.youtube.com/tv/upg', true) && play.mayOpen('https://accounts.google.com/x', true) && !play.mayOpen('https://example.com/', true) && !play.mayOpen('http://tv.youtube.com/', true) && !play.mayOpen('https://google.com.evil.test/', true)
    && play.mayOpen('https://cdn.example.com/x.js', false) && !play.mayOpen('http://192.168.1.10/admin', false) && !play.mayOpen('http://localhost:8080/', false), 'youtube tv: its tab may show only Google’s and YouTube’s own pages, and nothing inside them from the server’s own network');
  const idf = play.identityFor({ refresh: 'r'.repeat(40), gaia: '123456789012345678901' });
  check(idf && idf.used.data.identityType === 'CORE_ID' && idf.used.data.identityCredentials.refreshToken.length === 40 && idf.all.data['123456789012345678901'].effectiveObfuscatedGaiaId === '123456789012345678901'
    && play.identityFor({ refresh: 'short', gaia: '123456789012345678901' }) === null && play.identityFor({ refresh: 'r'.repeat(40), gaia: 'abc' }) === null && play.identityFor(null) === null
    && tv.gaiaOf({ a: [{ obfuscatedGaiaId: '111111111111111111111' }, { isSelected: true, obfuscatedGaiaId: '222222222222222222222' }] }) === '222222222222222222222' && tv.gaiaOf({ x: { obfuscatedGaiaId: '333333333333333333333' } }) === '333333333333333333333' && tv.gaiaOf({}) === '', 'youtube tv: the sign-in its own app is handed, made from the code sign-in, and only from a whole one');
  const w = play.watchOf(JSON.stringify({ watch: true, has: true, playing: true, t: '12.5', w: 1920, h: 1080, shown: { n: 100, d: 2 } }));
  check(w.has && w.playing && w.t === 12.5 && w.h === 1080 && w.shown.d === 2 && !w.out && play.watchOf(JSON.stringify({ out: true })).out && play.watchOf('').has === false, 'youtube tv: what its player says, checked');
  { const r = play.reachOf(JSON.stringify({ cur: 7857014, start: 7857008, end: 7857113 })); check(r.behind === 99 && r.back === 105 && play.reachOf('') === null && play.reachOf('{"end":0}') === null && play.reachOf(JSON.stringify({ cur: 120, start: 0, end: 100 })).behind === 0, 'youtube tv: how far behind live a channel is and how far back it goes, from its own player; nothing when the player can’t be asked'); }
  let sound = true; for (const [k, src] of Object.entries(play.SCRIPTS)) { try { new Function(`return ${src}`); } catch (e) { sound = false; console.log('     ', k, e.message); } }
  check(sound && friendAllowed('POST', '/api/ytv/open') && friendAllowed('GET', '/api/ytv/play') && friendAllowed('POST', '/api/ytv/leave') && friendAllowed('GET', '/api/stream/ytv/abcDEF12345'), 'youtube tv: what runs in its page is sound JavaScript, and a friend plays their own');
  const sell = { unpluggedGridVideoRenderer: { primaryText: { simpleText: 'An add-on' }, navigationEndpoint: { unpluggedGetSidesheetCommand: {} } } };
  check(tv.homeOf({ contents: { sectionListRenderer: { contents: [{ unpluggedHomeShelfRenderer: { primaryText: { simpleText: 'Add to membership' }, content: { horizontalListRenderer: { items: [sell, sell] } } } }] } } }).length === 0, 'youtube tv: a shelf of things to buy is left out of Home');
  check(friendAllowed('POST', '/api/ytv/signin') && friendAllowed('GET', '/api/ytv/guide') && friendAllowed('POST', '/api/ytv/signout') && !friendAllowed('POST', '/api/ytv/guide'), 'friends: they sign in to their own YouTube TV');
}

// Netflix, Prime Video and Apple TV for a phone remote (lib/relayed.js): their pages as rows, their pictures through our address
{
  const rl = await import('../lib/relayed.js');
  const amz = 'https://m.media-amazon.com/images/S/pv-target-images/abc._SX640_.jpg', mz = 'https://is1-ssl.mzstatic.com/image/thumb/x/600x338sr.webp';
  check(rl.picAt('prime', amz) === amz && rl.picAt('appletv', mz) === mz && rl.picAt('netflix', 'https://occ-0-1.nflxso.net/a.jpg') !== ''
    && rl.picAt('prime', mz) === '' && rl.picAt('prime', 'http://m.media-amazon.com/a.jpg') === '' && rl.picAt('prime', 'https://m.media-amazon.com:8443/a.jpg') === '' && rl.picAt('prime', 'https://evil.example/m.media-amazon.com') === ''
    && rl.picAt('appletv', 'https://user:pw@is1-ssl.mzstatic.com/a.jpg') === '' && rl.picAt('plex', amz) === '' && rl.picAt('prime', 'https://10.0.0.1/a.jpg') === '', 'relayed: pictures only from each service’s own picture servers, over https');
  const web = { disney: 'https://disney.images.edge.bamgrid.com/ripcut-delivery/v2/variant/disney/0f1e/compose?width=800', hbomax: 'https://images.cdn.prd.api.discomax.com/a.jpeg?w=800', paramount: 'https://wwwimage-us.pplusstatic.com/thumbnails/photos/w800-q80/a.jpg', hulu: 'https://img.hulu.com/user/v3/artwork/abc', crunchyroll: 'https://imgsrv.crunchyroll.com/cdn-cgi/image/fit=contain%2Cwidth=800/catalog/crunchyroll/a.png' };
  check(Object.entries(web).every(([k, u]) => rl.picUrl(k, u).startsWith(`/api/src/${k}/img?u=`) && rl.picAt(k, u.replace(/^https:\/\/[^/]+/, 'https://evil.example')) === '' && rl.picAt(k, amz) === ''),
    'relayed: Disney+, HBO Max, Paramount+, Hulu and Crunchyroll pictures go through our address too (Up Next and phones draw only ours), from their own picture servers only');
  const pu = rl.picUrl('prime', amz);
  check(pu.startsWith('/api/src/prime/img?u=https%3A%2F%2Fm.media-amazon.com') && /^\/api\/src\/[A-Za-z0-9_-]{1,40}\/img\?[A-Za-z0-9%._~&=+:,;@!*()/-]{0,560}$/.test(pu) && rl.picUrl('prime', 'https://x.example/a.jpg') === '' && rl.picUrl('prime', `${amz}?${'a'.repeat(560)}`) === '',
    'relayed: our address for a picture is one Up Next takes (lib/remote.js okThumb), and none for anything else or too long');
  const now = Date.UTC(2026, 11, 8, 20);
  const page = { featured: [{ id: 'B0FEATURE1', name: 'A Show', kind: 'TV Show', small: amz, badge: 'New season' }, { id: 'B0EVENT001', name: 'Later Game', kind: 'Event', state: 'soon', pic: amz }],
    rows: [{ title: 'Continue watching', kind: 'cw', items: [{ id: 'B0FILM0001', name: 'A Film', kind: 'Movie', pic: amz, pct: 40, left: 66 }, { id: 'B0SHOW0001', name: 'A Show', kind: 'TV Show', pic: amz, part: 'Season 2', pct: 10 }] },
      { title: 'Posters', kind: 'poster', items: [{ id: 'B0POSTER01', name: 'Tall', kind: 'Movie', pic: amz }] }, { title: 'Now on', kind: 'event', items: [{ id: 'B0LIVEGAME', name: 'A Game', kind: 'Event', state: 'live', pic: amz }] }, { title: 'Empty', kind: 'wide', items: [] }],
    guide: { stations: [{ id: 'st-64039d4c-c753-44fc-8f3f-6af8113e4685', name: 'News Now', small: amz, airs: [{ b: now - 600e3, e: now + 600e3, t: 'The Evening', pic: amz }] }] } };
  const h = rl.primeHome(page, 'live', now), rows = Object.fromEntries(h.browse.map(r => [r.title, r]));
  const cw = rows['Continue watching'].items, st = rows['Your stations'].items[0], ev = rows['Now on'].items[0];
  check(h.tabs.length === 6 && h.tab === 'live' && !h.wait && rows.Featured.items.length === 1 && !rows.Empty && cw[0].line === '66 min left' && cw[0].viewOffset === 40 && cw[0].duration === 100 && cw[1].line === 'Season 2'
    && rows.Posters.items[0].poster && !cw[0].poster && cw[0].type === 'movie' && cw[0].sk === 'prime' && cw[0].thumb.startsWith('/api/src/prime/img?u=')
    && st.type === 'video' && st.live && st.title === 'The Evening' && st.channel === 'News Now' && ev.live && ev.title === 'A Game' && JSON.stringify(h).indexOf('media-amazon.com/') < 0,
  'relayed: Prime Video’s page as a phone’s rows: Featured first, an event not yet begun left out, a channel with what is on, Continue watching with its bar and words, pictures through our address');
  check(rl.primeHome({ wait: true, featured: [], rows: [] }).wait === true && rl.primeHome({ signedIn: false }).wait === undefined && rl.primeHome(null, 'nope').tab === 'home', 'relayed: Prime Video not read just now says wait (the phone asks again); signed out it is only empty');
  const f = rl.primeFound({ rows: [{ kind: 'wide', items: [{ id: 'B0A', name: 'One', kind: 'Movie', pic: amz }, { id: 'B0A', name: 'One', kind: 'Movie', pic: amz }] }] });
  check(f.items.length === 1 && f.channels.length === 0 && !f.wait && rl.primeFound({ rows: [], busy: true }).wait === true && rl.primeFound({ rows: [], busy: true }).busy === true, 'relayed: Prime Video’s search as one list, each title once; busy says wait');
  const n1 = rl.primeName(page.guide.stations[0], now), n2 = rl.primeName(page.rows[2].items[0]), n3 = rl.primeName(page.rows[0].items[1]);
  check(n1.t === 'The Evening' && n1.st === 'News Now' && !n1.air && n2.air && n2.t === 'A Game' && n3.t === 'A Show' && !n3.air && rl.primeName(null) === null, 'relayed: what is kept of a Prime Video id for opening it by its id alone: a channel’s programme and name, an event on the air');
  const ad = { featured: [{ id: '/us/show/a/umc.cmc.aaaa1111', title: 'A', kind: 'show', bg: mz, bgSmall: mz, genres: ['Drama'] }],
    rows: [{ title: 'Charts', kind: 'chart', items: [{ id: '/us/movie/b/umc.cmc.bbbb2222', title: 'B', kind: 'movie', genre: 'Comedy', pic: mz }] }, { kind: 'upnext', title: 'Continue Watching' },
      { title: 'Rooms', kind: 'rooms', items: [{ room: 'edt.item.1', title: 'Sci-Fi', pic: mz }] }, { title: 'Wide', kind: 'wide', items: [{ id: '/us/show/c/umc.cmc.cccc3333', title: 'C', kind: 'show', pic: mz }, { id: '/us/show/d/umc.cmc.dddd4444', title: 'D', kind: 'show', pic: '' }] }],
    upNext: [{ id: '/us/episode/e/umc.cmc.eeee5555', show: 'A', title: 'Pilot', code: 'S1, E1', left: '20m left', pic: mz, frac: 0.25 }] };
  const ah = rl.appleHome(ad), at = ah.browse.map(r => r.title);
  check(at.join('|') === 'Featured|Charts|Continue Watching|Wide' && ah.browse[1].items[0].poster && !ah.browse[3].items[0].poster && ah.browse[3].items.length === 1
    && ah.browse[2].items[0].title === 'A' && ah.browse[2].items[0].line === 'S1, E1 · 20m left' && ah.browse[2].items[0].viewOffset === 25 && ah.browse[0].items[0].line === 'Drama' && !ah.tabs,
  'relayed: Apple TV’s page as a phone’s rows: Continue Watching where Apple has it, its collections left out, a title with no picture left out');
  check(rl.appleHome({ rows: [], upNext: [ad.upNext[0]] }).browse[0].title === 'Continue Watching' && rl.appleHome({ wait: true }).wait && rl.appleFound({ rows: [], busy: true }).busy && rl.appleFound({ rows: [{ kind: 'lockup', items: ad.rows[0].items }] }).items.length === 1,
    'relayed: Apple TV’s Continue Watching first when its page says nowhere, wait when not read, its search as one list');
  // What a phone may reach of them: their Homes, searches and pictures, as any source's; never their items (the vehicle's, as it plays), sign-in, sign-out, player or live picture.
  check(['/api/src/prime/home', '/api/src/prime/search', '/api/src/prime/img', '/api/src/appletv/home', '/api/src/appletv/search', '/api/src/appletv/img', '/api/src/netflix/home', '/api/src/netflix/img'].every(p => remote.remoteAllowed('GET', p))
    && !['/api/src/prime/item/B0FILM0001', '/api/src/appletv/item/umc.cmc.abc', '/api/src/netflix/item/1', '/api/prime/signin', '/api/prime/status', '/api/prime/home', '/api/appletv/signin', '/api/appletv/status', '/api/appletv/check', '/api/appletv/view', '/api/appletv/first', '/api/stream/prime/B0FILM0001', '/api/stream/appletv/umc.cmc.abc'].some(p => remote.remoteAllowed('GET', p))
    && !['/api/prime/signin', '/api/prime/signout', '/api/prime/open', '/api/appletv/signin', '/api/appletv/signout', '/api/appletv/open', '/api/appletv/leave', '/api/src/prime/home'].some(p => remote.remoteAllowed('POST', p)),
  'remote: a phone browses and searches Prime Video and Apple TV and sees their pictures, and can’t reach their sign-in, sign-out, player or live picture');
  check(['/api/src/prime/home', '/api/src/prime/search', '/api/src/appletv/home', '/api/src/appletv/search', '/api/src/prime/img', '/api/src/appletv/img'].every(p => friendAllowed('GET', p)), 'friends: their phones browse their own Prime Video and Apple TV');
}

// Moving a title about in a player on the server (lib/seek.js): where it is and how long it is, read off a page made up here, and a move made in it.
{
  const vm = await import('node:vm');
  const { seeker, whereOf, grown, unsure } = await import('../lib/seek.js');
  // Live though its player gives it a length, on any service: that length grows. A film's doesn't, and isn't held up to tell.
  { const it = {}, look = (secs, end, vt, id = 'a') => grown(it, id, { end, vt }, secs * 1000);
    const first = look(0, 100, 90), ask = unsure(it, { dur: 100, end: 100, vt: 90 }), second = look(1, 101, 91), film = {};
    grown(film, 'f', { end: 6000, vt: 60 }, 0); const quick = !unsure(film, { dur: 6000, end: 6000, vt: 60 });
    // (What a service's page answers, before it is known to be live, says enough to look again.)
    const src = fs.readFileSync(new URL('../lib/webvideo.js', import.meta.url), 'utf8'), made = /const out = \{ watch:[^\n]*/.exec(src);
    check(!!made && /end: s\.end, vt: s\.vt/.test(made[0]) && unsure({ grows: { looks: 1, grew: 0 } }, { dur: 100 }) === false, 'a service’s look carries what telling live needs');
    check(first === null && ask && second === 10 && look(2, 0, 0) === 0 && look(3, 6000, 5, 'b') === null && quick && grown(film, 'f', { end: 6000, vt: 61 }, 1000) === null, 'live told by a length that grows', { first, ask, second, quick }); }
  // A title that has finished, told from its player: it stands at its end, its player closes, or a clip plays in its place.
  // Not in the credits, while the next episode is waited for, paused partway, or in an advert.
  { const { endingOf } = await import('../lib/seek.js');
    const run = (looks) => { let was = null; for (const [secs, t, dur, more = {}] of looks) was = endingOf(was, { id: 'a', t, dur, up: true, ads: true, at: secs * 1000, ...more }); return !!(was && was.over); };
    const up = { up: false }, no = { ads: false }, stood = (more) => [[0, 2530, 2534, more], [2, 2533, 2534, more], [4, 2533, 2534, more], [20, 2533, 2534, more]];
    const over = { stands: run([...stood(), [32, 2533, 2534]]), film: run(stood({ film: true })), gone: run([[0, 2500, 2534], [2, 0, 0, up], [30, 0, 0, up]]),
      clip: run([[0, 2400, 2534], [2, 1, 81], [7, 6, 81]]), clipStood: run([[0, 2400, 2534], [2, 80, 81], [4, 81, 81], [7, 81, 81]]), afterAd: run([[0, 2530, 2534], [2, 0, 0, { ad: true }], [4, 0, 0, up], [32, 0, 0, up]]),
      clipUntold: run([[0, 2500, 2534, no], [2, 1, 200, no], [100, 99, 200, no], [250, 199, 200, no]]) };
    const on = { waits: run(stood()), next: run([...stood(), [24, 3, 1400, { id: 'b' }], [60, 23, 1400, { id: 'b' }]]), sameAddress: run([...stood(), [24, 3, 2400], [60, 39, 2400]]),
      advert: run([[0, 2200, 2534, no], [2, 1, 30, no], [20, 19, 30, no], [32, 30, 30, no], [34, 1, 60, no], [90, 57, 60, no], [94, 2200, 2534, no]]), advertLate: run([[0, 2400, 2534, no], [2, 1, 30, no], [34, 1, 60, no], [90, 57, 60, no], [150, 2400, 2534, no]]), advertGap: run([[0, 1200, 2534, no], [2, 1, 30, no], [30, 29, 30, no], [32, 0, 0, up], [70, 0, 0, up]]), credits: run([[0, 2400, 2534], [20, 2420, 2534]]),
      paused: run([[0, 900, 2534], [60, 900, 2534]]), early: run([[0, 900, 2534], [2, 0, 0, up], [60, 0, 0, up]]), back: run([...stood(), [22, 2533, 2534], [24, 40, 2534], [60, 76, 2534]]), live: run([[0, 100, 101, { live: true }], [60, 160, 161, { live: true }]]) };
    check(Object.values(over).every(Boolean) && !Object.values(on).some(Boolean), 'a title that has finished is told, and nothing else is', { over, on });
    // (Every service that records a title looks for its end while it does.)
    const files = ['netflix', 'webvideo', 'appletv', 'primeplay'].filter(f => !/unwatch = endWatch\(/.test(fs.readFileSync(new URL(`../lib/${f}.js`, import.meta.url), 'utf8')));
    check(!files.length, 'every recorded service watches for a title’s end', files); }
  const page = (v, labels = []) => {
    const label = (s) => ({ textContent: s, children: [] });
    const all = (q) => q === '*' ? [v] : /video/.test(q) ? [v] : q === 'span, div, time, p' ? labels.map(label) : [];
    return { document: { querySelectorAll: all, elementFromPoint: () => null, documentElement: { appendChild() {} } }, getComputedStyle: () => ({ visibility: 'visible', display: 'block', opacity: '1' }), JSON, Math, Number, String, Date, isFinite, Promise, setTimeout };
  };
  const video = (t, duration, more = {}) => ({ videoWidth: 960, paused: false, readyState: 4, duration, seekable: { length: 0 }, matches: (s) => s === 'video', parentElement: null, tagName: 'VIDEO', className: '',
    _t: t, _at: Date.now(), get currentTime() { return this.paused ? this._t : this._t + (Date.now() - this._at) / 1000; }, set currentTime(x) { this._t = x; this._at = Date.now(); }, play() { this.paused = false; }, pause() { this._t = this.currentTime; this.paused = true; }, ...more });
  const prime = seeker({ name: 'Prime', video: "[...document.querySelectorAll('#dv-web-player video')].filter(x => x.videoWidth)[0]", byPlayer: true, size: () => ({ w: 1280, h: 720 }) });
  const read = (s, v, labels) => whereOf(vm.runInNewContext(s.WHERE, page(v, labels)));
  const a = read(prime, video(120, 3600)), b = read(prime, video(110, Infinity, { seekable: { length: 1, start: () => 10, end: () => 2710 } })), c = read(prime, video(300, NaN), ['5:00', '-1:00:00']);
  check(a.has && a.playing && Math.round(a.t) === 120 && a.dur === 3600 && b.dur === 2700 && Math.round(b.t) === 100 && c.dur > 3899 && c.dur < 3901 && whereOf('').has === false && whereOf('{"t":-4,"dur":"x"}').t === 0,
    'seek: a title’s place and length come from its video, else the range it can be moved in, else its controls’ time labels');
  const own = { prime: (await import('../lib/primeplay.js')).SCRIPTS.WHERE, apple: (await import('../lib/appletv.js')).SCRIPTS.WHERE };
  const pw = whereOf(vm.runInNewContext(own.prime, page(video(42, 1800)))), aw = whereOf(vm.runInNewContext(own.apple, page(video(42, 1800))));
  check(pw.dur === 1800 && Math.round(pw.t) === 42 && aw.dur === 1800 && Math.round(aw.t) === 42, 'seek: Prime Video’s and Apple TV’s own players are found and read');
  const appleV = video(100, 3000);
  const ctx = vm.createContext(page(appleV));
  const it = { now: 'umc.x', filming: false, cdp: { send: async (method, params) => (method === 'Runtime.evaluate' ? { result: { value: await vm.runInContext(params.expression, ctx) } } : {}) } };
  const apple = seeker({ name: 'Apple TV', video: "[...document.querySelectorAll('video')][0]", size: () => ({ w: 1280, h: 720 }) });
  const went = await apple.seek(it, 600);
  await apple.play(it, false);
  const paused = (await apple.where(it)).playing === false && appleV.paused;
  check(Math.abs(went.t - 600) < 8 && paused && (await apple.where(it)).dur === 3000 && !it.seeking, 'seek: a title is moved where it was asked to go, and paused, in its own player');
  check(friendAllowed('POST', '/api/prime/seek') && friendAllowed('POST', '/api/prime/control') && friendAllowed('POST', '/api/appletv/seek') && friendAllowed('POST', '/api/appletv/control') && !friendAllowed('GET', '/api/prime/seek'),
    'friends: they move and pause their own Prime Video and Apple TV titles');
}

// A service's own subtitles and audio languages, read off its player and chosen there (lib/subtitles.js).
{
  const vm = await import('node:vm');
  const { menuOf, choicesOf, subtitler, languageOf } = await import('../lib/subtitles.js');
  check(languageOf('en') === 'English' && /Spanish/.test(languageOf('es-419')) && languageOf('English [CC]') === 'English [CC]' && languageOf('English [CC] CC') === 'English [CC]' && languageOf('Off') === 'Off' && languageOf('') === '',
    'subtitles: a language code a player shows (Hulu\u2019s \u201cen\u201d, \u201ces-419\u201d) is offered by its name');
  const m1 = menuOf(JSON.stringify([{ i: 0, label: 'English', on: true, part: 'audio' }, { i: 1, label: 'Spanish', on: false, part: 'audio' }, { i: 2, label: 'Off', on: false, part: 'subs' }, { i: 3, label: 'English [CC]', on: true, part: 'subs' }, { i: 4, label: '', part: 'subs' }]));
  const m2 = menuOf(JSON.stringify([{ i: 0, label: 'Off', on: true }, { i: 1, label: 'English' }])), m3 = menuOf(JSON.stringify([{ i: 0, label: 'Settings' }, { i: 1, label: 'Episodes' }]));
  check(m1.subs.length === 2 && m1.audio.length === 2 && m1.subs[1].label === 'English [CC]' && m2.subs.length === 2 && m3.subs.length === 0 && menuOf('nonsense').subs.length === 0,
    'subtitles: a player’s menu is sorted into subtitles and audio; one that doesn’t say is subtitles only when it offers Off');
  const c = choicesOf({ subs: [{ id: 'm:Off', label: 'Off', off: true, on: true }, { id: 'm:English', label: 'English', on: false }, { id: 'm:English', label: 'English' }], audio: [{ id: 'm:English', label: 'English', on: true }] }, 'menu');
  check(c.subs.length === 1 && c.off === true && c.audio[0].on && c.how === 'menu', 'subtitles: what the vehicle is offered: Off apart, each once, with what is on');
  // A made-up player with two text tracks and no subtitles control: its tracks are used.
  const tracks = [{ kind: 'subtitles', label: 'English', mode: 'disabled' }, { kind: 'captions', label: 'Français', mode: 'disabled' }, { kind: 'metadata', label: 'x', mode: 'hidden' }];
  const v = { videoWidth: 960, textTracks: tracks };
  const ctx = vm.createContext({ document: { querySelectorAll: (q) => (/video/.test(q) ? [v] : []), elementFromPoint: () => null }, window: {}, JSON, Math, Number, String });
  const it = { cdp: { send: async (method, params) => (method === 'Runtime.evaluate' ? { result: { value: await vm.runInContext(params.expression, ctx) } } : {}) } };
  const cc = subtitler({ name: 'Test', video: "[...document.querySelectorAll('video')][0]", size: () => ({ w: 1280, h: 720 }) });
  const got = await cc.list(it, 'a');
  const after = await cc.choose(it, 'a', 'subs', got.subs[1] && got.subs[1].id);
  let refused = false; try { await cc.choose(it, 'a', 'subs', 't:9'); } catch (e) { refused = e.status === 400; }
  check(got.how === 'tracks' && got.subs.length === 2 && got.off && tracks[1].mode === 'showing' && tracks[0].mode === 'disabled' && after.subs[1].on && !after.off && refused,
    'subtitles: a player with only text tracks has them listed and one chosen; a choice it doesn’t offer is refused');
  await cc.choose(it, 'a', 'subs', 'off');
  check(tracks[1].mode === 'disabled' && tracks[0].mode === 'disabled', 'subtitles: Off turns its text tracks off');
  // Its own commands, when it has them (Netflix's): listed and chosen by those.
  let set = null;
  const api = { read: JSON.stringify(JSON.stringify({ subs: [{ id: 'T0', label: 'Off', off: true, on: false }, { id: 'T1', label: 'English (CC)', on: true }], audio: [{ id: 'A1', label: 'English', on: true }, { id: 'A2', label: 'Español' }] })), set: (kind, id) => { set = [kind, id]; return 'true'; } };
  const nf = subtitler({ name: 'Netflix', api });
  const it2 = { cdp: { send: async (method, params) => ({ result: { value: vm.runInNewContext(params.expression, {}) } }) } };
  const n = await nf.list(it2, 'w');
  const n2 = await nf.choose(it2, 'w', 'audio', 'n:A2');
  const offAsked = await nf.choose(it2, 'w', 'subs', 'off').then(() => set);
  check(n.how === 'player' && n.subs.length === 1 && n.subs[0].id === 'n:T1' && !n.off && n.audio.length === 2 && n2.audio[1].on && offAsked[0] === 'subs' && offAsked[1] === 'T0',
    'subtitles: a player’s own commands are used when it has them, Off being its own “none” track');
  // Text shown over the recorded picture that isn't captions (lib/webvideo.js STRAY_JS), on a made-up page.
  {
    const { STRAY_JS } = await import('../lib/webvideo.js');
    const el = (tag, cls, text, parent, shown = true) => { const e = { tagName: tag.toUpperCase(), className: cls, textContent: text, children: [], parentElement: parent, shown, getBoundingClientRect: () => ({ width: 100, height: 20, top: 10, bottom: 30 }), closest: (q) => { for (let p = e; p; p = p.parentElement) if (/tc-sub/.test(p.className) && /tc-sub/.test(q)) return p; return null; } }; if (parent) parent.children.push(e); return e; };
    const body = el('body', '', '', null), layer = el('div', 'ClosedCaption tc-subf', '', body), cue = el('span', 'CaptionBox', 'You work here?', layer);
    const info = el('div', 'PauseOverlay', '', body), desc = el('p', 'PauseOverlay__description', 'A former soldier and his partner', info), hidden = el('p', 'Other', 'Hidden words', body, false);
    const all = [body, layer, cue, info, desc, hidden];
    const out = JSON.parse(vm.runInNewContext(STRAY_JS, { document: { querySelectorAll: () => all.slice(1), documentElement: { className: 'player-modal', classList: { contains: () => false } }, getElementById: () => null }, getComputedStyle: (e) => ({ visibility: e.shown ? 'visible' : 'hidden', display: 'block', opacity: '1' }), innerHeight: 1080, JSON, Number, String }, {}));
    check(out.length === 2 && /former soldier/.test(out[0].text) && !out[0].inCaption && out[1].staged === false && out[1].style === false && out[1].root === 'player-modal',
      'picture: text over it that isn\u2019t its captions is found for the log, with whether the page is still laid out for the recording; the captions themselves and hidden text aren\u2019t');
  }
  check(friendAllowed('GET', '/api/netflix/subs') && friendAllowed('POST', '/api/netflix/subs') && friendAllowed('GET', '/api/prime/subs') && friendAllowed('POST', '/api/prime/subs') && friendAllowed('GET', '/api/appletv/subs') && friendAllowed('POST', '/api/appletv/subs'),
    'friends: they choose subtitles on their own Netflix, Prime Video and Apple TV');
  check(friendAllowed('GET', '/api/web/disney/home') && friendAllowed('POST', '/api/web/hulu/open') && friendAllowed('POST', '/api/web/hbomax/seek') && friendAllowed('GET', '/api/web/paramount/subs') && friendAllowed('POST', '/api/web/disney/signout') && friendAllowed('GET', '/api/web/crunchyroll/search') && friendAllowed('POST', '/api/web/crunchyroll/open')
    && !friendAllowed('POST', '/api/web/disney/anything') && !friendAllowed('GET', '/api/web/../admin/home') && !friendAllowed('GET', '/api/web/disney/home/extra'),
    'friends: they use their own Disney+, HBO Max, Paramount+, Hulu and Crunchyroll, and nothing else under those addresses');
}
// YouTube subtitles (lib/youtube.js subtitle()): the server alone decides when YouTube is asked, however many screens ask.
// YouTube's answers in the shapes it gives: a VTT, an empty 200, a 403, and the "Sorry" page with 429 (2026-12-08).
{
  const yt = await import('../lib/youtube.js'), T = yt.subsForTest;
  let now = 1e12, asks = 0, answer = null, logged = 0;
  const warn = console.warn, log = console.log;
  console.warn = () => { logged++; }; console.log = (...a) => { if (!/^YouTube:/.test(String(a[0]))) log(...a); };
  T.clock(() => now);
  T.ask(async () => { asks++; await new Promise(r => setTimeout(r, 5)); return answer; });
  const VTT = 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello\n', SORRY = '<html><head><title>Sorry...</title></head></html>';
  // (a refusal forgets the video's lookup, for new links next time: the test's tracks are put back before every ask)
  const ask = (id, lang = 'en', o) => { T.tracks(id, [{ id: 'en', label: 'English', url: `https://www.youtube.com/api/timedtext?v=${id}&lang=en&fmt=vtt` }]); return yt.subtitle(id, lang, o).then(v => ({ v }), e => ({ e })); };
  T.reset();
  answer = { status: 200, text: VTT };
  const three = await Promise.all([ask('aaaaaaaaaaa'), ask('aaaaaaaaaaa'), ask('aaaaaaaaaaa')]);
  check(asks === 1 && three.every(x => x.v === VTT), 'youtube subtitles: three screens asking at once share one ask of YouTube');
  now += 5 * 3600e3;
  const later = await ask('aaaaaaaaaaa');
  const none = await ask('aaaaaaaaaaa', 'xx');
  check(asks === 1 && later.v === VTT && none.e.status === 404 && none.e.code === 'NO_SUBS', 'youtube subtitles: a track that came is answered from memory hours later; one the video doesn’t have is none (404), nothing asked');

  answer = { status: 403, text: '' };
  const t0 = now, first = await ask('bbbbbbbbbbb');
  let polls = [];
  for (let i = 0; i < 12; i++) { now += 4000; polls.push(...await Promise.all([ask('bbbbbbbbbbb'), ask('bbbbbbbbbbb'), ask('bbbbbbbbbbb')])); } // (three screens every 4 s)
  check(asks === 2 && first.e.status === 503 && first.e.wait === 60 && !first.e.quiet && logged === 1 && polls.every(p => p.e && p.e.quiet && p.e.code === 'SUBS_WAIT' && p.e.wait > 0 && p.e.wait <= 60),
    'youtube subtitles: a refusal (403) waits a minute; three screens asking every 4 s meanwhile are answered from memory, quietly, with the seconds left');
  const waits = [];
  for (let i = 0, at = t0 + 60e3; i < 6; i++) { now = at; const r = await ask('bbbbbbbbbbb'); waits.push(r.e.wait); at = now + r.e.wait * 1000; }
  check(asks === 8 && waits.join() === '120,240,480,960,1800,1800' && logged === 1, `youtube subtitles: asked again after 2, 4, 8, 16, 30, 30 minutes, logged only the first time (${waits})`);
  const early = await ask('bbbbbbbbbbb', 'en', { pick: true });
  now += 60e3;
  answer = { status: 200, text: '' }; // (YouTube's empty answer, e.g. a link that wants a token: a refusal, not "no subtitles")
  const picked = await ask('bbbbbbbbbbb', 'en', { pick: true });
  check(asks === 9 && early.e.quiet && early.e.wait <= 60 && picked.e.status === 503 && picked.e.wait === 60, 'youtube subtitles: choosing the track again asks once the last ask is a minute old, and starts the waits over; an empty answer is a refusal');
  now += 60e3; answer = { status: 200, text: VTT };
  const back = await ask('bbbbbbbbbbb');
  check(asks === 10 && back.v === VTT, 'youtube subtitles: they come once YouTube sends them');

  T.reset(); asks = 0; logged = 0;
  answer = { status: 429, text: SORRY };
  const refused = await ask('ccccccccccc'), other = await ask('ddddddddddd');
  now += 61e3;
  const after = await ask('ddddddddddd');
  check(asks === 2 && refused.e.wait === 60 && other.e.quiet && other.e.code === 'SUBS_WAIT' && logged === 1 && after.e.wait === 60 && after.e.quiet,
    'youtube subtitles: a 429 ("Sorry", the whole address refused) makes every video wait, logged once');

  T.reset(); asks = 0;
  answer = { status: 200, text: VTT };
  const burst = [];
  for (let i = 0; i < 8; i++) burst.push(await ask(`burst${String(i).padStart(6, '0')}`));
  now += 60e3;
  const next = await ask('burst000007');
  check(asks === 7 && burst.slice(0, 6).every(x => x.v === VTT) && burst.slice(6).every(x => x.e && x.e.code === 'SUBS_BUSY' && x.e.quiet && x.e.wait > 0) && next.v === VTT,
    'youtube subtitles: at most 6 asks of YouTube a minute across every video, the rest told to wait');
  console.warn = warn; console.log = log; T.clock(() => Date.now()); T.reset();
}
// What ffmpeg's last lines say the source answered (lib/ffmpeg-args.js upstreamOf): a refused link (looked up again by the
// stream route) as against a source that is down; the status and host go in the problem's record.
{
  const { upstreamOf } = await import('../lib/ffmpeg-args.js');
  const hls = upstreamOf('[hls @ 0x55] Opening x | https://manifest.googlevideo.com/api/manifest/hls_playlist/expire/1765330000/ei/x/index.m3u8: Server returned 404 Not Found');
  check(hls.refused && hls.said === '404 from manifest.googlevideo.com', `stream: the reported 404 on YouTube's HLS list is a refused link (${hls.said})`);
  const rel = upstreamOf('http://127.0.0.1:8080/_relay/AbC: Server returned 403 Forbidden (access denied)');
  check(rel.refused && rel.said === '403 from the relay', 'stream: a 403 the relay passed on is a refused link');
  check(upstreamOf('x: Server returned 4XX Client Error, but not one of 40{0,1,3,4}').refused, 'stream: ffmpeg’s 4XX (a 410) is a refused link');
  const down = upstreamOf('https://r3.googlevideo.com/videoplayback?a=1: Server returned 5XX Server Error reply');
  check(!down.refused && down.said === '5XX from r3.googlevideo.com' && !upstreamOf('Invalid data found when processing input').said, 'stream: a source that is down is not a refused link, and nothing is made up when ffmpeg names none');
  const guarded = upstreamOf('http://127.0.0.1:8080/_guard/AbCdEf.mkv: Server returned 404 Not Found');
  check(guarded.refused && guarded.said === '404 from the relay', 'stream: a 404 a friend’s add-on link answered through the guard relay is a refused link');
}
// A Stremio add-on's link refused (lib/stremio.js dropStreams, the stream route's `stale`): this person's kept answers for
// the video go, the add-ons are asked again, and the same stream plays with its new link. Made-up add-on, no network.
{
  const os = await import('node:os'), path = await import('node:path'), config = await import('../lib/config.js');
  const st = await import('../lib/stremio.js'), whoM = await import('../lib/who.js');
  const was = config.settings.configDir, realFetch = globalThis.fetch;
  config.settings.configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tesflix-stremio-stale-'));
  config.load();
  config.update({ stremio: { accounts: { owner: { authKey: 'key-0123456789', email: 'a@b.c' }, 'f:88': { authKey: 'key-friend-88', email: 'f@b.c' } } } });
  const manifest = { id: 'x.links', name: 'Links', resources: ['stream'], types: ['movie'], idPrefixes: ['tt'], catalogs: [] };
  let collections = 0, asks = 0;
  const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  globalThis.fetch = async (u) => {
    u = String(u);
    if (u.startsWith('https://api.strem.io/api/addonCollectionGet')) { collections++; return json({ result: { addons: [{ transportUrl: 'https://addon.test/manifest.json', manifest }] } }); }
    if (u === 'https://addon.test/stream/movie/tt7.json') { asks++; return json({ streams: [{ name: 'Links', title: 'Film 720p', url: `https://cdn.test/a.mkv?sig=${asks}` }, { name: 'Links', title: 'Film 1080p', url: `https://cdn.test/b.mkv?sig=${asks}` }] }); }
    throw new Error(`no network in this test: ${u}`);
  };
  const id = 'movie|tt7';
  const first = await st.streamChoices(id);
  st.choose(id, first.streams[1].key); // (the 1080p one, chosen on the player's sheet)
  const a = await st.chosenStream(id), b = await st.chosenStream(id);
  check(asks === 1 && a.url === 'https://cdn.test/b.mkv?sig=1' && b.url === a.url, 'stremio stale: an add-on’s answer is kept, and the chosen stream plays from it');
  whoM.run(whoM.make('friend', '88', null), () => st.dropStreams(id, a));
  const c = await st.chosenStream(id);
  check(asks === 1 && c.url === a.url, 'stremio stale: a friend’s refused link drops only the friend’s kept answers');
  st.dropStreams(id, a);
  const d = await st.chosenStream(id), sheet = await st.streamChoices(id);
  check(asks === 2 && d.url === 'https://cdn.test/b.mkv?sig=2' && d.key !== a.key && sheet.chosen === d.key && collections === 1,
    'stremio stale: the owner’s refused link: the add-on asked again once, the same stream (1080p, not the first) plays with its new link and the sheet shows it chosen; the list of add-ons is not asked again');
  st.choose(id, sheet.streams[0].key); // (the 720p one, chosen on the sheet after the refusal)
  st.dropStreams(id);
  const e = await st.chosenStream(id);
  check(asks === 3 && e.url === 'https://cdn.test/a.mkv?sig=3', 'stremio stale: a stream chosen on the sheet after a refusal wins over the one remembered from it');
  globalThis.fetch = realFetch;
  fs.rmSync(config.settings.configDir, { recursive: true, force: true }); config.settings.configDir = was;
}
// Add-ons added by their manifest link (lib/stremio.js addAddon): with no Stremio account, and beside one. Made-up add-ons, no network.
{
  const os = await import('node:os'), path = await import('node:path'), config = await import('../lib/config.js');
  const st = await import('../lib/stremio.js'), src = await import('../lib/sources.js'), whoM = await import('../lib/who.js');
  const was = config.settings.configDir, realFetch = globalThis.fetch;
  config.settings.configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tesflix-stremio-own-'));
  config.load();
  const refusal = async (fn) => { try { await fn(); return ''; } catch (e) { return `${e.status} ${e.message}`; } };
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const seen = []; let down = false, apiDown = false, put = null, manifests = 0;
  globalThis.fetch = async () => json({}); await st.signOut(); // (what the test before kept in memory goes)
  const LINK = 'http://192.168.1.9:3000/stremio/uuid-1/s3cret/manifest.json';
  const own = { id: 'own', name: 'Mine', resources: ['stream', { name: 'meta', types: ['movie'], idPrefixes: ['own'] }], types: ['movie'] };
  const account = { id: 'acc', name: 'Account', resources: ['stream', 'meta'], types: ['movie'], idPrefixes: ['tt'], catalogs: [] };
  globalThis.fetch = async (u, o) => {
    u = String(u); seen.push(u);
    if (u.startsWith('https://v3-cinemeta.strem.io/manifest.json')) return json({ id: 'cinemeta', name: 'Cinemeta', resources: ['catalog', 'meta'], types: ['movie'], catalogs: [{ id: 'top', type: 'movie', name: 'Popular' }] });
    if (u.startsWith('https://v3-cinemeta.strem.io/catalog/')) return json({ metas: [{ id: 'tt7', type: 'movie', name: 'Film' }] });
    if (u.startsWith('https://v3-cinemeta.strem.io/meta/')) return json({ meta: { id: 'tt7', type: 'movie', name: 'Film', poster: 'https://images.test/p.jpg' } });
    if (u === LINK) { manifests++; if (down) throw new Error('down'); return json(own); }
    if (u.startsWith(LINK.replace('manifest.json', 'stream/'))) return json({ streams: [{ name: 'Mine', url: 'http://192.168.1.9:3000/a.mkv' }] });
    if (u.startsWith(LINK.replace('manifest.json', 'meta/'))) return json({ meta: { id: 'own1', type: 'movie', name: 'Own film', poster: LINK.replace('manifest.json', 'poster.jpg') } });
    if (u === 'https://setup.test/manifest.json') return json({ ...own, behaviorHints: { configurationRequired: true } });
    if (u === 'https://page.test/manifest.json') return new Response('<html>', { status: 200 });
    if (u === 'https://gone.test/manifest.json') return json({}, 404);
    if (u === 'https://acc.test/stream/movie/tt7.json') return json({ streams: [{ name: 'Account', url: 'https://cdn.test/b.mkv' }] });
    if (u.startsWith('https://api.strem.io/')) {
      if (apiDown) throw new Error('down');
      if (u.endsWith('addonCollectionGet')) return json({ result: { addons: [{ transportUrl: 'https://acc.test/manifest.json', manifest: account }] } });
      if (u.endsWith('datastorePut')) put = JSON.parse(o.body);
      return json({ result: [] });
    }
    throw new Error(`no network in this test: ${u}`);
  };
  check(st.baseOf(' stremio://a.test/x/manifest.json ') === 'https://a.test/x' && st.baseOf('http://192.168.1.9:3000/manifest.json') === 'http://192.168.1.9:3000', 'stremio link: Stremio’s own stremio:// is https, and an address at home is read as it is');
  const said = [];
  for (const u of ['', 'a.test/manifest.json', 'file:///etc/manifest.json', 'https://a.test/stremio/configure', 'https://a.test/x', 'https://u:p@a.test/manifest.json', 'https://setup.test/manifest.json', 'https://page.test/manifest.json', 'https://gone.test/manifest.json']) said.push(await refusal(() => st.addAddon(u)));
  check(said.every(x => x.startsWith('400 ')) && /setup page/.test(said[3]) && /isn’t set up yet/.test(said[6]) && !st.inUse(), 'stremio link: what isn’t a manifest link, an add-on not set up, a page and a 404 are refused, and nothing is kept');
  const added = await st.addAddon(LINK);
  const info = src.publicInfo(src.get('stremio'));
  check(added.name === 'Mine' && st.inUse() && !st.signedIn() && src.all().some(x => x.id === 'stremio') && info.signedIn === false && info.noWatched && info.addons[0].host === '192.168.1.9:3000' && !JSON.stringify([added, info]).includes('s3cret'), 'stremio link: Stremio is a source without an account; pages get the add-on’s name and host, never its link');
  const h = await st.home();
  const s1 = await st.chosenStream('movie|tt7');
  check(h.browse[0].items[0].title === 'Film' && !h.continue.length && s1.url === 'http://192.168.1.9:3000/a.mkv' && !seen.some(u => u.startsWith('https://api.strem.io/')), 'stremio link: without an account, titles come from Cinemeta, the add-on’s stream plays, and Stremio is never asked');
  check(await refusal(() => st.progress('movie|tt7', 'stopped', 100, 1000)) === '' && /^400 Sign in/.test(await refusal(() => st.setWatched('movie|tt7', true))) && !seen.some(u => u.startsWith('https://api.strem.io/')), 'stremio link: without an account, what is watched is kept nowhere');
  const before = manifests;
  await whoM.withValues({ fresh: true }, () => Promise.all(Array.from({ length: 12 }, () => st.home())));
  check(manifests === before, 'stremio link: a page of many reads doesn’t ask for the manifest again and again');
  const friend = whoM.make('friend', '88', null);
  check(/^400 .*home network/.test(await whoM.run(friend, () => refusal(() => st.addAddon(LINK)))) && !whoM.run(friend, () => st.inUse()), 'stremio link: a friend’s can’t be on the home network, and the owner’s aren’t a friend’s');
  config.update({ stremio: { ...config.get().stremio, accounts: { owner: { authKey: 'key-0123456789', email: 'a@b.c' } } } });
  const both = await st.streams('movie|tt7');
  check(both.map(s => s.addon).join() === 'Mine,Account', 'stremio link: beside an account, streams of the add-ons added here come first');
  await st.progress('movie|own1', 'stopped', 100, 1000);
  check(put && put.changes[0].name === 'Own film' && !JSON.stringify(put).includes('s3cret'), 'stremio link: progress saved to Stremio doesn’t carry the add-on’s link in a picture’s address');
  await st.signOut();
  check(!st.signedIn() && st.inUse() && config.get().stremio.own.owner.length === 1, 'stremio link: signing out of Stremio leaves the add-ons added here');
  config.update({ stremio: { ...config.get().stremio, accounts: { owner: { authKey: 'key-0123456789', email: 'a@b.c' } } } });
  apiDown = true;
  check((await st.chosenStream('movie|tt7')).addon === 'Mine', 'stremio link: with Stremio not answering, the add-ons added here still play');
  apiDown = false;
  for (let i = 0; i < 9; i++) config.update({ stremio: { ...config.get().stremio, own: { owner: [...config.get().stremio.own.owner, { id: `x${i}`, base: `https://x${i}.test`, name: 'X' }] } } });
  const full = await refusal(() => st.addAddon('https://acc2.test/manifest.json'));
  check(full.startsWith('400') && (await st.addAddon(LINK)).id === added.id && config.get().stremio.own.owner.length === 10, 'stremio link: added again, it is the same one');
  st.removeAddon(added.id);
  check(!config.get().stremio.own.owner.some(a => a.id === added.id), 'stremio link: one is removed');
  st.forget('nobody');
  globalThis.fetch = realFetch;
  fs.rmSync(config.settings.configDir, { recursive: true, force: true }); config.settings.configDir = was;
}
// The guides' scrolling sums (public/glide.js): a mouse drag's speed as it is let go, its glide, flicks adding up, the
// middle button's speed, and when the button back to the top shows.
{
  const gl = await import('../public/glide.js');
  const drag = Array.from({ length: 11 }, (_, i) => ({ t: 1000 + i * 10, x: i * 5, y: -i * 30 }));
  const v = gl.flingVelocity(drag, 1100);
  check(Math.abs(v.y + 3) < 1e-9 && Math.abs(v.x - 0.5) < 1e-9 && gl.flingVelocity(drag, 1200).y === 0 && gl.flingVelocity(drag.slice(0, 1), 1000).y === 0
    && gl.flingVelocity([{ t: 0, x: 0, y: 0 }, ...drag.slice(5)], 1100).y === -3, 'guide glide: a drag’s speed from its last 100 ms; none once it was held still, or with one point');
  let went = 0, speed = { x: 0, y: 3 }, ms = 0;
  while (!gl.glideDone(speed) && ms < 20000) { const s = gl.glideStep(speed, 1000 / 60); went += s.dy; speed = s.v; ms += 1000 / 60; }
  const two = gl.glideStep({ x: 0, y: 3 }, 2000 / 60), halves = gl.glideStep(gl.glideStep({ x: 0, y: 3 }, 1000 / 60).v, 1000 / 60).dy + gl.glideStep({ x: 0, y: 3 }, 1000 / 60).dy;
  check(Math.abs(went - gl.glideReach({ x: 0, y: 3 }).y) < 25 && ms > 1000 && ms < 4000 && Math.abs(two.dy - halves) < 1e-6, `guide glide: it slows the same however its frames fall, and stops (${Math.round(went)} px in ${Math.round(ms)} ms from 3 px/ms)`);
  const b = gl.boost({ x: 0, y: 4 }, { x: 0, y: 2 }), back = gl.boost({ x: 0, y: 4 }, { x: 0, y: -2 }), top = gl.boost({ x: 0, y: 25 }, { x: 0, y: 25 });
  check(b.y === 6 && back.y === 4 && top.y === gl.MAX_SPEED && gl.boost({ x: 1, y: 0 }, null).x === 1, 'guide glide: a flick adds what is left of a glide going its way, not one going back, within a top speed');
  check(gl.autoSpeed(10) === 0 && gl.autoSpeed(-12) === 0 && gl.autoSpeed(112) > 0 && gl.autoSpeed(-112) === -gl.autoSpeed(112) && gl.autoSpeed(5000) === 6, 'guide middle button: still near where it was pressed, faster further away, either way, within a top speed');
  check(!gl.topShown(0, 800) && !gl.topShown(2400, 800) && gl.topShown(2401, 800) && !gl.topShown(5000, 0), 'guide: the button back to the top shows once the guide is three screens down');
}

// Plex Channels (lib/plexlive.js): the lineup and its categories, what is left out, the guide, and each person's own token.
// A made-up channel service: no network.
{
  const os = await import('node:os'), path = await import('node:path'), config = await import('../lib/config.js');
  const pl = await import('../lib/plexlive.js'), whoM = await import('../lib/who.js');
  const feature = { MediaProvider: { Feature: [{ type: 'search' }, { type: 'grid', PromotedGridChannelFilter: [{ identifier: 'featured', key: '/lineups/plex/channels/featured', title: 'Featured' }],
    GridChannelFilter: [{ genreRatingKey: 'genre_movies', title: 'Movies' }, { genreRatingKey: 'genre_news', title: 'News' }, { genreRatingKey: 'genre_none', title: 'Empty' }] }] } };
  const ch = (n, extra = {}) => ({ id: `c${n}-66635fc0ca7b22f4c3a2d7${String(n).padStart(2, '0')}`, gridKey: `g${n}`, title: `Channel ${n}`, vcn: '000', hidden: false, thumb: `https://provider-static.plex.tv/epg/${n}.png`,
    genreRatingKeys: ['genre_news'], Media: [{ drm: false, protocol: 'hls', Part: [{ key: `/library/parts/p${n}.m3u8` }] }], ...extra });
  const lineupOf = () => ({ MediaContainer: { Channel: [
    ch(1, { genreRatingKeys: ['genre_movies', 'genre_news'], vcn: '012' }), ch(2, { Media: [{ drm: true, protocol: 'hls', Part: [{ key: '/library/parts/p2.m3u8' }] }] }), ch(3, { hidden: true }),
    ch(4, { genreRatingKeys: [] }), ch(5, { Media: [{ drm: false, protocol: 'hls', Part: [{ key: 'https://elsewhere.test/x.m3u8' }] }] }), ch(1), ...Array.from({ length: 12 }, (_, i) => ch(10 + i)),
  ] } });
  const featured = { MediaContainer: { Channel: [ch(4)] } };
  // The parser alone.
  const l = pl.parseLineup(lineupOf(), feature, featured);
  check(l.live.map(c => c.name).slice(0, 2).join() === 'Channel 1,Channel 4' && l.live.length === 14, `plex channels: a channel with DRM, a hidden one, one whose list is elsewhere and one listed twice are left out (${l.live.length})`);
  check(l.live[0].groups.join() === 'Movies,News' && l.live[0].num === 12 && l.live[1].groups.join() === 'Featured' && l.order.join() === 'Featured,Movies,News,Empty', 'plex channels: categories by genre in Plex’s order, Featured first from its own lineup, the channel number kept');
  check(pl.parseLineup(lineupOf(), null, null).live.find(c => c.name === 'Channel 4').groups.join() === 'Other' && pl.parseLineup({}, feature, null).live.length === 0, 'plex channels: without categories a channel is under Other; an empty answer is no channels');
  const T = 1765700000;
  const grid = pl.parseGrid({ MediaContainer: { Metadata: [
    { type: 'movie', title: 'Late Film', Media: [{ beginsAt: T + 3600, endsAt: T + 7200 }] },
    { type: 'episode', title: 'Pilot', grandparentTitle: 'The Show', Media: [{ beginsAt: T, endsAt: T + 1800 }, { beginsAt: T + 1800, endsAt: T + 3600 }] },
    { type: 'movie', title: 'Broken', Media: [{ beginsAt: T + 100, endsAt: T + 100 }] }, { type: 'movie', title: '', Media: [{ beginsAt: T, endsAt: T + 60 }] },
  ] } });
  check(grid.map(p => `${p.title}@${(p.start / 1000) - T}`).join() === 'The Show@0,The Show@1800,Late Film@3600' && grid[0].stop === (T + 1800) * 1000, 'plex channels: a guide in order, an episode by its show’s name, each airing once, none without a title or a length');
  // What Plex's guide says under a name: an episode's season and number, a film's year, a first airing (per airing).
  const more = pl.parseGrid({ MediaContainer: { Metadata: [
    { type: 'episode', title: 'Pilot', grandparentTitle: 'The Show', parentIndex: 5, index: 12, year: 2020, Media: [{ beginsAt: T, endsAt: T + 1800, premiere: true }, { beginsAt: T + 7200, endsAt: T + 9000 }] },
    { type: 'movie', title: 'Late Film', year: 1999, parentIndex: 3, Media: [{ beginsAt: T + 1800, endsAt: T + 7200 }] },
    { type: 'episode', title: 'Odd', grandparentTitle: 'Odd Show', parentIndex: '', index: null, Media: [null, { beginsAt: T + 9000, endsAt: T + 9600 }] },
    { type: 'show', title: 'News at Ten', year: 2024, Media: [{ beginsAt: T + 9600, endsAt: T + 12000 }] },
  ] } });
  const said = (p) => [p.title, p.season, p.episode, p.year, p.premiere].filter(v => v !== undefined).join(' ');
  check(more.map(said).join(' | ') === 'The Show 5 12 true | Late Film 1999 | The Show 5 12 | Odd Show | News at Ten', `plex channels: season and episode of an episode, a film’s year, a first airing marked on that airing alone (${more.map(said).join(' | ')})`);
  const iptvM = await import('../lib/iptv.js');
  check(JSON.stringify(iptvM.airsOf(more, (T + 1800) * 1000, (T + 9000) * 1000)) === JSON.stringify([{ b: (T + 1800) * 1000, e: (T + 7200) * 1000, t: 'Late Film', y: 1999 }, { b: (T + 7200) * 1000, e: (T + 9000) * 1000, t: 'The Show', se: 5, ep: 12 }]),
    'live tv: the grid’s programmes for a stretch, those overlapping it, with what is said under each name');
  // Each person's own: their token, their favorites; nothing of the token in what the page is sent; failures said by side and step.
  const was = config.settings.configDir, realFetch = globalThis.fetch;
  config.settings.configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tesflix-plexlive-'));
  config.load();
  config.update({ plex: { token: 'tok-owner-0123', user: 'owner' }, friends: { 88: { token: 'tok-friend-0088', username: 'f88' }, 99: { token: 'tok-ended-0099', username: 'f99' }, 77: { token: 'tok-gridless-0077', username: 'f77' } },
    plexLive: { people: { owner: { on: true }, 'f:88': { on: true }, 'f:99': { on: true }, 'f:77': { on: true } } } });
  const asks = [];
  let inFlight = 0, most = 0;
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  globalThis.fetch = async (u, init = {}) => {
    const url = new URL(String(u)), token = (init.headers || {})['X-Plex-Token'] || '';
    asks.push({ path: url.pathname, token, q: url.search });
    if (url.origin !== 'https://epg.provider.plex.tv') throw new Error(`no network in this test: ${u}`);
    if (url.pathname !== '/' && token === 'tok-ended-0099') return json({ Error: { message: 'You must provide a token!' } }, 401);
    if (url.pathname === '/') return json(feature);
    if (url.pathname === '/lineups/plex/channels') return json(lineupOf());
    if (url.pathname === '/lineups/plex/channels/featured') return json(featured);
    if (url.pathname === '/grid' && token === 'tok-gridless-0077') { await new Promise(r => setTimeout(r, 30)); return json({ Error: { message: 'You must provide a token!' } }, 401); } // (a person whose sign-in Plex refuses for guides)
    if (url.pathname === '/grid') {
      inFlight++; most = Math.max(most, inFlight);
      await new Promise(r => setTimeout(r, 20));
      inFlight--;
      const now = Math.floor(Date.now() / 1000);
      return json(url.searchParams.get('date') !== new Date().toISOString().slice(0, 10) ? { MediaContainer: {} } : { MediaContainer: { Metadata: [
        { type: 'episode', title: 'E1', grandparentTitle: `Show ${url.searchParams.get('channelGridKey')}`, Media: [{ beginsAt: now - 600, endsAt: now + 600 }] },
        { type: 'movie', title: 'After', Media: [{ beginsAt: now + 600, endsAt: now + 4200 }] }] } });
    }
    return json({}, 404);
  };
  const owner = whoM.OWNER, friend = whoM.make('friend', '88', null), ended = whoM.make('friend', '99', null), gridless = whoM.make('friend', '77', null);
  const og = await whoM.run(owner, () => pl.liveGroups());
  const fg = await whoM.run(friend, () => pl.liveGroups());
  const lineupAsks = asks.filter(a => a.path === '/lineups/plex/channels');
  check(lineupAsks.map(a => a.token).join() === 'tok-owner-0123,tok-friend-0088' && asks.filter(a => a.path === '/').every(a => !a.token), 'plex channels: each person’s lineup is asked with their own Plex token (the categories with none)');
  check(og.groups.map(g => `${g.name} ${g.count}`).join() === 'Featured 1,Movies 1,News 13' && fg.groups.length === 3, `plex channels: groups with their counts, an empty category left out (${og.groups.map(g => `${g.name} ${g.count}`).join()})`);
  const list = await whoM.run(owner, () => pl.liveChannels(pl.source(), 'News'));
  check(list.channels.length === 13 && list.channels.every(c => c.later === true && c.now === null && c.sk === 'plexlive' && /^live\.c\d+-/.test(c.id) && /^\/api\/src\/plexlive\/img\?u=/.test(c.logo)), 'plex channels: a group’s channels come at once, each guide to come (none asked for yet)');
  check(asks.filter(a => a.path === '/grid').length === 0, 'plex channels: drawing a list asks for no guide');
  const ids = list.channels.map(c => c.id);
  const gd = await whoM.run(owner, () => pl.guide([...ids, 'live.nothing']));
  const grids = asks.filter(a => a.path === '/grid');
  check(gd.channels.length === 13 && gd.channels.every(c => c.now && c.now.title.startsWith('Show g') && c.next && c.next.title === 'After'), 'plex channels: the guide for the channels in view: now and next of each');
  check(grids.length === 13 && most > 4 && most <= 16 && grids.every(a => new URLSearchParams(a.q).getAll('channelGridKey').length === 1 && a.token === 'tok-owner-0123'), `plex channels: one channel an ask, at most sixteen at a time (${most}), with the person’s token`);
  const again = await whoM.run(friend, () => pl.liveChannels(pl.source(), 'News'));
  check(again.channels.every(c => c.later === false && c.now && c.now.title.startsWith('Show')) && asks.filter(a => a.path === '/grid').length === 13, 'plex channels: a guide is kept and given to the next list, a friend’s too, without asking again');
  check((await whoM.run(owner, () => pl.guide(Array.from({ length: 60 }, () => ids[0])))).channels.length === 1 && (await whoM.run(owner, () => pl.guide([...ids, ...ids.map(x => `${x}0`), ...Array.from({ length: 40 }, (_, k) => `live.c${k}`)]))).channels.length === 13,
    'plex channels: one ask names a channel once, and only channels of the lineup');
  // The Live TV page's grid: a list with each channel's programmes (as kept), and a stretch asked for as the page moves on.
  const gl = await whoM.run(owner, () => pl.liveChannels(pl.source(), 'News', { grid: true }));
  check(gl.channels.length === 13 && gl.channels.every(c => Array.isArray(c.airs) && c.airs.length === 2 && c.airs[0].t.startsWith('Show g') && c.airs[1].t === 'After' && c.airs[0].e === c.airs[1].b) && !('airs' in again.channels[0]),
    'plex channels: the grid’s list carries each channel’s programmes as kept (and only the grid’s)');
  const n0 = Date.now(), before2 = asks.length;
  const sp = await whoM.run(owner, () => pl.guide(ids.slice(0, 2), { from: n0 + 26 * 3600e3, to: n0 + 30 * 3600e3 }));
  const spAsks = asks.slice(before2).filter(a => a.path === '/grid');
  check(sp.channels.length === 2 && sp.channels.every(c => Array.isArray(c.airs) && c.airs.length === 0) && spAsks.length >= 2 && spAsks.every(a => new URLSearchParams(a.q).get('date') !== new Date(n0).toISOString().slice(0, 10)),
    `plex channels: a later stretch asks for the days it falls on, one channel an ask (${spAsks.map(a => new URLSearchParams(a.q).get('date')).join(' ')})`);
  const far = await whoM.run(owner, () => pl.guide(ids.slice(0, 1), { from: n0 - 9 * 86400e3, to: n0 + 9 * 86400e3 }));
  check(far.channels.length === 1 && asks.slice(before2).filter(a => a.path === '/grid').length <= spAsks.length + 4, 'plex channels: a stretch is two days at most an ask, from a day back at most');
  whoM.run(owner, () => pl.toggleFavorite(ids[0], true));
  const favs = [await whoM.run(owner, () => pl.liveGroups(pl.source())), await whoM.run(friend, () => pl.liveGroups(pl.source()))];
  check(favs[0].favorites === 1 && favs[1].favorites === 0, 'plex channels: favorites are each person’s own');
  const sent = JSON.stringify([og, fg, list, gd, again, favs, await whoM.run(owner, () => pl.search('channel 1'))]);
  check(!/tok-(owner|friend)/.test(sent) && !sent.includes('X-Plex-Token'), 'plex channels: nothing the page is sent carries a token');
  // Only within the guide's window: a moment far off asks Plex for nothing (and keeps nothing).
  const bare = ids[0].replace(/^live\./, ''), askedBefore = asks.filter(a => a.path === '/grid').length;
  const far1 = await whoM.run(owner, () => pl.programmeAt(bare, 1e15)), far2 = await whoM.run(owner, () => pl.programmeAt(bare, Date.now() - 10 * 86400e3)), near = await whoM.run(owner, () => pl.programmeAt(bare, Date.now()));
  check(far1 === null && far2 === null && asks.filter(a => a.path === '/grid').length === askedBefore && near && /^Show g/.test(near.title), 'plex channels: what was on at a moment outside the guide’s window is not asked of Plex');
  // A refused sign-in is that person's: the next person's ask (and one waiting on it) goes with their own token.
  const c4 = (await whoM.run(owner, () => pl.liveChannels(pl.source(), 'Featured'))).channels[0].id, gridAsks = () => asks.filter(a => a.path === '/grid' && new URLSearchParams(a.q).get('channelGridKey') === 'g4');
  await whoM.run(gridless, () => pl.liveGroups()); // (their lineup read first, so their ask is the first out)
  const [mine, theirs] = await Promise.all([whoM.run(gridless, () => pl.guide([c4])), whoM.run(owner, () => pl.guide([c4]))]);
  const thenFriend = await whoM.run(friend, () => pl.guide([c4]));
  const g4 = gridAsks().map(a => a.token.split('-')[1]);
  check((mine.channels[0] || {}).now === null && (theirs.channels[0] || {}).now && (thenFriend.channels[0] || {}).now && g4[0] === 'gridless' && g4.filter(x => x === 'owner').length === 1 && !g4.includes('friend'),
    `plex channels: one person’s refused sign-in leaves a channel’s guide to the next, who asks with their own (${g4.join(' then ')})`);
  // Live TV's All: a provider of 200 channels (one listed twice, every tenth in a group the owner hides, one sharing a name
  // with a Plex channel), then Plex Channels, handed out a part at a time.
  {
    const srcM = await import('../lib/sources.js');
    const big = Array.from({ length: 200 }, (_, k) => ({ id: `b${k}`, name: k === 7 ? 'Channel 10' : `Big ${k}`, logo: null, group: k % 2 ? 'A' : 'B', groups: [k % 2 ? 'A' : 'B', ...(k % 10 === 3 ? ['Secret'] : [])], epg: null, num: k + 1, url: `http://tv.test/${k}.ts` }));
    big.splice(50, 0, { ...big[40], group: 'B', groups: ['B'] }); // (a channel listed twice, in two groups)
    fs.mkdirSync(path.join(config.settings.configDir, 'iptv'), { recursive: true });
    fs.writeFileSync(path.join(config.settings.configDir, 'iptv', 'big01.json'), JSON.stringify({ loadedAt: Date.now(), live: big, vod: [], series: [], guide: null }));
    config.update({ sources: [{ id: 'big01', kind: 'm3u', name: 'Big list', url: 'http://tv.test/list.m3u', hiddenGroups: ['Secret'], librariesChosen: true, shownSections: [] }] });
    const got = [], firsts = [];
    let at = 0, parts = 0, total = -1;
    while (at !== null && parts < 20) {
      const r = await whoM.run(owner, () => srcM.liveAllPart(at, { grid: true }));
      got.push(...r.channels); firsts.push(r.channels.length); total = r.total; at = r.next; parts++;
    }
    const want = [...big.filter((c, k, a) => a.findIndex(q => q.id === c.id) === k && !c.groups.includes('Secret')).map(c => `big01|live.${c.id}`), ...pl.parseLineup(lineupOf(), feature, featured).live.map(c => `plexlive|live.${c.id}`)];
    const keys = got.map(c => `${c.sk}|${c.id}`);
    check(keys.join() === want.join() && new Set(keys).size === keys.length && total === want.length, `live tv all: the provider’s channels in its order then Plex’s in its lineup’s, each once, none of a hidden group (${keys.length} of ${want.length})`);
    check(parts === Math.ceil(want.length / srcM.ALL_PART) && firsts.slice(0, -1).every(n => n === srcM.ALL_PART) && got.every(c => Array.isArray(c.airs)), `live tv all: handed out ${srcM.ALL_PART} at a time, the parts joining up (${firsts.join(' + ')})`);
    check(got.filter(c => c.name === 'Channel 10').map(c => c.from).join() === 'Big list,Plex Channels' && !got.some(c => c.name === 'Big 1' && c.from), 'live tv all: a channel names its provider where another in the whole list shares its name');
    const gAll = await whoM.run(owner, () => srcM.liveGroupsAll());
    check(gAll.all === want.length, `live tv all: its count beside the groups (${gAll.all})`);
    config.update({ sources: [] });
  }
  const loc = await whoM.run(friend, () => pl.locate(ids[0]));
  check(loc.url.startsWith('https://epg.provider.plex.tv/library/parts/') && loc.url.includes('tok-friend-0088') && loc.live, 'plex channels: a channel’s list is asked for with the person’s own token (handed only to the relay: lib/sources.js)');
  const err = await whoM.run(ended, () => pl.liveGroups()).then(() => null, e => e);
  check(err && err.status === 401 && /^Plex didn’t take your sign-in/.test(err.message) && /\(listing Plex’s channels\)$/.test(err.raw) && !/tok-|https?:/.test(`${err.message} ${err.raw}`), `plex channels: a refusal says which side and which step, never a token or an address (${err && err.raw})`);
  pl.forget('88');
  check(Object.keys(config.get().plexLive.people).sort().join() === 'f:77,f:99,owner', 'plex channels: a friend who is gone takes what was kept for them');
  check(friendAllowed('POST', '/api/plexlive/enable') && friendAllowed('GET', '/api/src/plexlive/live/guide') && friendAllowed('POST', '/api/sources/plexlive') && !friendAllowed('POST', '/api/sources/plexlive/remove'), 'friends: may switch their own Plex Channels, read its guide and hide its groups');
  globalThis.fetch = realFetch;
  fs.rmSync(config.settings.configDir, { recursive: true, force: true }); config.settings.configDir = was;
}
// Scores (lib/scores.js, public/scoresview.js): ESPN's scoreboard read and checked, each person's settings, what the strip
// works out, and the server's asking (a stand-in on this machine for ESPN: SCORES_URL; nothing here asks ESPN).
{
  const sc = await import('../lib/scores.js');
  const sv = await import('../public/scoresview.js');
  const NFL = sc.LEAGUES.find(l => l.id === 'nfl');
  const team = (id, abbr, name, extra = {}) => ({ id, abbreviation: abbr, displayName: name, logo: `https://a.espncdn.com/i/teamlogos/nfl/500/scoreboard/${abbr.toLowerCase()}.png`, ...extra });
  const ev = (id, state, detail, home, away, more = {}) => ({ id, date: '2026-12-14T18:00Z', competitions: [{ status: { type: { state, shortDetail: detail } }, competitors: [{ homeAway: 'home', score: home[2], team: team(home[0], home[1], `${home[1]} Home`) }, { homeAway: 'away', score: away[2], team: team(away[0], away[1], `${away[1]} Away`) }], ...more }] });
  const board = { leagues: [{ abbreviation: 'NFL', logos: [{ href: 'https://a.espncdn.com/i/teamlogos/leagues/500/nfl.png', rel: ['full', 'default'] }, { href: 'https://a.espncdn.com/i/teamlogos/leagues/500-dark/nfl.png', rel: ['full', 'dark'] }] }], events: [
    ev('401', 'post', 'Final', ['17', 'NE', '9'], ['16', 'MIN', '10']),
    ev('402', 'in', 'Q3 4:12', ['4', 'CIN', '24'], ['12', 'KC', '20']),
    ev('403', 'pre', '12/15 - 8:15 PM EST', ['5', 'CLE', '0'], ['1', 'ATL', '0']),
    ev('402', 'in', 'again', ['4', 'CIN', '1'], ['12', 'KC', '2']), // (the same game twice)
    ev('404', 'halftime', 'odd state', ['4', 'CIN', '1'], ['12', 'KC', '2']),
    { id: '405', competitions: [{ status: { type: { state: 'post' } }, competitors: [{ homeAway: 'home', team: team('9', 'GB', 'Green Bay') }] }] }, // (one team)
    { id: '406', competitions: [{ status: { type: { state: 'post', shortDetail: 'Final\u0007\n/OT' } }, competitors: [
      { homeAway: 'away', score: { displayValue: '31' }, team: { id: '20', abbreviation: 'DET', displayName: 'Detroit\u0000 Lions', logo: 'https://evil.test/x.png' } },
      { homeAway: 'home', score: '<b>', team: { id: '21', abbreviation: '', displayName: 'Tennessee Titans', logo: 'http://a.espncdn.com/i/x.png' } }] }] },
    null, 'nope', { id: '../x', competitions: [] },
  ] };
  const b = sc.parseBoard(board, NFL);
  {
    // Pinned teams (two shown at a time), a team's colour, who has the ball and the down; a pinned team's game; its moments.
    const one = sc.parseBoard({ events: [{ id: '700', date: '2026-12-20T18:00Z', competitions: [{ status: { type: { state: 'in', shortDetail: 'Q3 4:12' } }, situation: { possession: '3', shortDownDistanceText: '2nd & 7 at CHI 34', lastPlay: { text: 'Pass for 12 yards' } },
      competitors: [{ homeAway: 'away', score: '17', team: team('3', 'CHI', 'Chicago Bears', { color: 'C83803' }) }, { homeAway: 'home', score: '14', team: team('9', 'GB', 'Green Bay', { color: 'nothex' }) }] }] }] }, NFL).games[0];
    check(one.teams[0].color === 'c83803' && one.teams[1].color === '' && one.poss === '3' && one.down === '2nd & 7 at CHI 34' && one.last === 'Pass for 12 yards', 'scores: a team’s colour (only one that is a colour), who has the ball, the down and the last play');
    const kept = sc.clean({ teams: ['1', '2', '3'].map(id => ({ league: 'nfl', id, abbr: 'T' + id, name: 'Team ' + id, pin: true })) });
    check(kept.teams.map(t => t.pin).join() === 'true,true,true', 'scores: any favorite may be pinned');
    const pin = (id, state, start = 0) => ({ league: 'nfl', id, game: { state, start } });
    const four = [pin('1', 'post'), pin('2', 'pre', 300), pin('3', 'in'), pin('4', 'pre', 100)];
    const shownAt = (turn, held, n) => sv.pinsShown(four, turn, held, n).map(p => p.id).join();
    check([0, 1, 2, 3, 4].map(t => shownAt(t)).join() === '3,4,2,1,3' && shownAt(0, ['nfl|1']) === '1' && shownAt(0, [], 2) === '3,4' && shownAt(1, [], 2) === '2,1' && shownAt(0, ['nfl|1'], 2) === '1,3',
      'scores: pinned cards take turns, one at a time (two with the strip to themselves), in play first, then the soonest to start, then finished; one with a moment first, whatever the turn');
    const same = { id: 'g', state: 'in' };
    check(sv.pinsShown([{ league: 'nfl', id: '1', game: same }, { league: 'nfl', id: '2', game: { ...same } }], 0, [], 2).length === 1, 'scores: two pinned teams playing each other are one card');
    const day = new Date('2026-12-20T15:00:00');
    check(sv.playsToday({ state: 'in', start: 0 }, day) && sv.playsToday({ state: 'pre', start: new Date('2026-12-20T19:00:00').getTime() }, day) && sv.playsToday({ state: 'post', start: new Date('2026-12-20T09:00:00').getTime() }, day)
      && !sv.playsToday({ state: 'pre', start: new Date('2026-12-21T19:00:00').getTime() }, day) && !sv.playsToday({ state: 'post', start: new Date('2026-12-19T19:00:00').getTime() }, day) && !sv.playsToday(null, day),
      'scores: a pinned team’s card only on a day it plays: being played, or starting or ended today; not for tomorrow’s game or yesterday’s, nor with none');
    check(sc.LEAGUES.some(l => l.id === 'wnba' && l.path === 'basketball/wnba') && sc.LEAGUES.every(l => sv.sportOf(l.id)) && sv.sportOf('wnba') === 'basketball',
      'scores: the WNBA is offered, and plays as basketball; every league offered has its sport');
    const gg = (id, state) => ({ id, state, teams: [{ id: 'a' + id }, { id: 'b' + id }] });
    check(sv.scored([gg('1', 'post'), gg('2', 'pre'), gg('3', 'in'), gg('4', 'post'), gg('5', 'in')], 'nfl', [], false).map(x => x.id).join() === '3,5,1,4', 'scores: the moving strip has scores only: games being played, then those ended; none not yet started');
    const mk = [{ left: 0, w: 100, id: 'nfl' }, { left: 500, w: 100, id: 'nhl' }, { left: 900, w: 100, id: 'nba' }];
    const tt = (x) => { const r = sv.tabAt(mk, x, 1200); return `${r.id}${r.next ? `>${r.next}:${r.p.toFixed(2)}` : ''}`; };
    check([tt(-150), tt(-490), tt(-500), tt(-550), tt(-600), tt(-650), tt(-50), tt(-1150)].join() === 'nfl,nfl,nfl,nfl>nhl:0.50,nhl,nhl,nba>nfl:0.50,nba',
      'scores: the league box keeps its name until the next league’s marker reaches it, is pushed while the marker goes in behind it, and names it once it is wholly behind; coming round to the first');
    const opts = sc.clean({ gameDays: true, pinsOnly: 'yes', pages: 'playing' }), bad = sc.clean({ pages: 'sometimes' }, opts);
    check(sc.clean({}).gameDays === false && sc.clean({}).pinsOnly === false && sc.clean({}).pages === 'off' && opts.gameDays === true && opts.pinsOnly === false && opts.pages === 'playing' && bad.pages === 'playing',
      'scores: only on game days, pinned teams only and on pages too: off to start with; a value that isn’t one keeps what was there');
    const g = (id, state, start, a = '1') => ({ id, state, start, teams: [{ id: a }, { id: '99' }] });
    check(sc.pinGame([g('p', 'post', 1), g('n', 'pre', 9), g('l', 'in', 5)], '1').id === 'l' && sc.pinGame([g('p', 'post', 1), g('n2', 'pre', 9), g('n1', 'pre', 7)], '1').id === 'n1'
      && sc.pinGame([g('a', 'post', 1), g('b', 'post', 3)], '1').id === 'b' && sc.pinGame([g('x', 'in', 1, '5')], '1') === null, 'scores: a pinned team’s game is the one being played, else the next, else the last; none when it has none');
    const at = (state, a, b2, last = '', x = {}) => ({ id: 'G', state, last, x, teams: [{ id: '3', abbr: 'CHI', score: String(a) }, { id: '9', abbr: 'GB', score: String(b2) }] });
    const m = (lg, b1, a1, o = {}) => { const r = sv.momentOf(lg, b1, a1, o); return r ? (r.soft ? `soft${r.t}` : `${r.text}@${r.t}${r.big ? '!' : ''}`) : '-'; };
    const td = { t: 0, at: Date.now() - 60e3 };
    check([m('nfl', at('in', 17, 14), at('in', 23, 14)), m('nfl', at('in', 23, 14), at('in', 24, 14)), m('nfl', at('in', 23, 14), at('in', 23, 17)), m('nfl', at('in', 24, 14), at('in', 26, 14), { td }), m('nfl', at('in', 24, 14), at('in', 24, 16), { td })].join() === 'TOUCHDOWN@0!,EXTRA POINT@0,FIELD GOAL@1,TWO-POINT@0,SAFETY@1',
      'scores: football’s moments, either team’s: a touchdown, an extra point, a field goal, a two-point conversion soon after its own touchdown, a safety');
    check([m('nhl', at('in', 1, 1), at('in', 2, 1)), m('epl', at('in', 0, 0), at('in', 0, 1)), m('mlb', at('in', 1, 1), at('in', 2, 1, 'Smith homers to left')), m('mlb', at('in', 1, 1), at('in', 3, 1)), m('cvb', at('in', 1, 1), at('in', 1, 2))].join() === 'GOAL@0!,GOAL@1!,HOME RUN@0!,2 RUNS@0,SET WON@1!',
      'scores: a goal, a home run, runs and a set won');
    check([m('nba', at('in', 88, 90), at('in', 91, 90, 'makes 26-foot three point jumper')), m('nba', at('in', 88, 90), at('in', 88, 92)), m('nba', at('in', 88, 90), at('in', 91, 90, 'makes free throw 1 of 1')), m('nba', at('in', 88, 90), at('in', 93, 90))].join() === 'THREE@0,soft1,soft0,soft0',
      'scores: a three-pointer; another basket, a basket with its free throw and more than one at once only a bounce');
    const missed = { pid: '2', play: 'Field Goal Missed', by: 0 }, red = (n) => ({ ev: Array.from({ length: n }, () => ({ m: 55, t: 1, red: true })) });
    check([m('nfl', { ...at('in', 7, 7, '', { pid: '1' }), poss: '3' }, at('in', 7, 7, '', missed)), m('nfl', at('in', 7, 7, '', missed), at('in', 7, 7, '', missed)), m('epl', at('in', 1, 1, '', red(0)), at('in', 1, 1, '', red(1))), m('cvb', at('in', 1, 1, '', { q: 3, pt: [4, 4] }), at('in', 1, 1, '', { q: 3, pt: [4, 5] }))].join() === 'NO GOOD@0,-,RED CARD@1,soft1',
      'scores: a missed field goal once, a red card, a volleyball point');
    check([m('nfl', at('in', 24, 14), at('post', 24, 14)), m('nfl', at('in', 10, 14), at('post', 10, 14)), m('epl', at('in', 1, 1), at('post', 1, 1)), m('nfl', at('pre', 0, 0), at('in', 7, 0)), m('nfl', at('in', 7, 0), at('in', 0, 0))].join() === 'CHI WINS@0!,GB WINS@1!,FINAL@0,-,-',
      'scores: who won at the end; nothing for a game just starting or a score taken back');
    const hid = sv.momentOf('nhl', at('in', 1, 1), at('in', 2, 1), { hide: true });
    check(hid.text === 'SCORE' && hid.s === 'plain' && hid.quiet && m('nfl', at('in', 7, 7, '', { pid: '1' }), at('in', 7, 7, '', missed), { hide: true }) === '-' && m('nba', at('in', 88, 90), at('in', 91, 90), { hide: true }) === '-',
      'scores: with spoilers kept out of sight every score looks the same and says not whose; a miss and a basket nothing');
    const hf = (d, a = 7) => ({ ...at('in', a, 7), detail: d });
    check(m('nfl', hf('0:04 - 2nd'), hf('Halftime')) === 'HALFTIME@0' && m('nba', hf('0:04 - 2nd'), hf('Halftime', 9), { hide: true }) === 'HALFTIME@0' && m('epl', hf("45'+2'"), hf('HT')) === 'HALFTIME@0' && m('nfl', hf('Halftime'), hf('Halftime')) === '-' && m('nhl', hf('0:01 - 1st'), hf('Halftime')) === '-'
      && m('nfl', hf('0:04 - 2nd'), hf('Halftime', 14)) === 'TOUCHDOWN@0!', 'scores: halftime once, as it begins, with spoilers hidden too; a score at the gun is shown instead');
    // The ball: who has it, and its going over.
    const ball = (poss, play = '') => ({ ...at('in', 7, 7, '', { play }), poss });
    check(sv.ballSide(ball('9')) === 1 && sv.ballSide(ball('')) === null && JSON.stringify(sv.turnOf('nfl', ball('3'), ball('9', 'Punt'))) === '{"from":0,"to":1,"kick":true,"word":""}' && sv.turnOf('nfl', ball('3'), ball('9', 'Pass Interception Return')).word === 'INTERCEPTION'
      && sv.turnOf('nfl', ball('3'), ball('3')) === null && sv.turnOf('nfl', ball(''), ball('9', 'Kickoff'), 0).from === 0 && sv.turnOf('nfl', ball(''), ball('9')) === null, 'scores: the ball goes over with a kick or a turnover, from the side that last had it');
    // The card's middle and its line, from answers in the source's shape.
    const L = (id) => sc.LEAGUES.find(l => l.id === id);
    const live = (lg, sit, status, a, h, more = {}) => { const bd = sc.parseBoard({ events: [{ id: '900', date: '2026-12-20T18:00Z', competitions: [{ status: { type: { state: 'in', shortDetail: status.d }, displayClock: status.c || '', period: status.q }, situation: sit, ...more, competitors: [{ homeAway: 'away', score: a.s, linescores: a.l, team: team('3', 'CHI', 'Chicago', { color: '0b1c3a', alternateColor: 'e64100' }) }, { homeAway: 'home', score: h.s, linescores: h.l, team: team('9', 'GB', 'Green Bay', { color: '204e32' }) }] }] }] }, L(lg)); sc.remember(L(lg), bd, status.now); return bd.games[0]; };
    const nflAt = (poss, words, yl, down, play, a = 7) => live('nfl', { possession: poss, possessionText: words, yardLine: yl, distance: 7, downDistanceText: down, isRedZone: false, awayTimeouts: 2, homeTimeouts: 3, lastPlay: { id: '77', type: { text: play }, team: { id: poss } } }, { d: '9:40 - 4th', c: '9:40', q: 4 }, { s: String(a) }, { s: '3' });
    const f1 = nflAt('3', 'CHI 40', 60, '2nd & 7 at CHI 40', 'Rush'), f2 = nflAt('3', 'GB 18', 18, '1st & 10 at GB 18', 'Pass Reception'), l1 = sv.lineOf('nfl', f1), l2 = sv.lineOf('nfl', f2);
    check(f1.x.spot === 40 && f1.x.start === 40 && f2.x.spot === 82 && f2.x.start === 40 && f1.x.to.join() === '2,3' && l1.dot === 40 && l1.fd === 47 && l1.fills.length === 0 && l2.fills[0].x === 40 && l2.fills[0].w === 42 && l2.fills[0].c === 0 && l2.red === 1 && l2.fd === 89,
      `scores: football’s line: the away team’s goal at the left, the drive from where it began, the first-down mark, the red zone (${JSON.stringify([f1.x, l2])})`);
    const f3 = nflAt('9', 'GB 25', 25, '1st & 10 at GB 25', 'Kickoff', 14), l3 = sv.lineOf('nfl', f3), goal = nflAt('9', 'CHI 5', 95, '1st & Goal at CHI 5', 'Pass Reception', 14);
    check(f3.x.start === 75 && l3.fd === 68 && l3.red === null && sv.lineOf('nfl', goal).fd === null && sv.lineOf('nfl', goal).red === 0, 'scores: the home team plays to the left; its drive starts anew; no first-down mark with goal to go');
    check(sv.midOf('nfl', f1).clk === '4th 9:40' && sv.midOf('nfl', f1).sub === '2nd & 7 at CHI 40', 'scores: the clock with its quarter first, and the down');
    // (As the source answered after a real kickoff, 2026-12-21: the down and the place, but not who has the ball; and at a coin toss.)
    const ko = live('nfl', { down: 1, yardLine: 31, distance: 10, downDistanceText: '1st & 10 at GB 31', possessionText: 'GB 31', lastPlay: { id: '80', type: { text: 'Kickoff' }, team: { id: '9' }, end: { yardLine: 31, team: { id: '9' } } } }, { d: '9:49 - 1st', c: '9:49', q: 1 }, { s: '14' }, { s: '3' });
    const toss = live('nfl', { down: 0, yardLine: 0, distance: 0, lastPlay: { type: { text: 'Coin Toss' }, end: { team: { id: '9' } } } }, { d: '15:00 - 1st', q: 1 }, { s: '0' }, { s: '0' });
    check(ko.poss === '9' && ko.x.spot === 69 && ko.x.start === 69 && toss.poss === '' && toss.x.spot === null, 'scores: after a kickoff, who has the ball from the play itself; at a coin toss, no ball on the field');
    const cfb = live('cfb', { possession: '3', yardLine: 30, homeTimeouts: 0, awayTimeouts: 0 }, { d: 'x', q: 1 }, { s: '0' }, { s: '0' });
    check(cfb.x.to === null && cfb.x.spot === 70, 'scores: timeouts only where the source counts them; the yard line alone also places the ball');
    const mlb = live('mlb', { balls: 1, strikes: 2, outs: 1, onFirst: true }, { d: 'Bot 3rd', q: 3 }, { s: '2', l: [{ value: 0 }, { value: 2 }, { value: 0 }] }, { s: '1', l: [{ value: 1 }, { value: 0 }, { value: 0 }] }), lm = sv.lineOf('mlb', mlb), mm = sv.midOf('mlb', mlb);
    check(mlb.poss === '9' && mm.sub === '1-2' && mm.count.outs === 1 && mm.count.on.join() === 'true,false,false' && lm.marks.map(e => `${e.c}:${e.x.toFixed(1)}`).join() === '0:13.9,1:8.3' && lm.dot.toFixed(1) === '30.6' && sv.lineOf('mlb', mlb, true).marks.length === 0,
      `scores: baseball’s team at bat, count, outs and runners; a block for each half inning with a run, none with spoilers hidden (${JSON.stringify(lm.marks)})`);
    const nhl = (clock, q, a, h) => live('nhl', {}, { d: `${clock} - ${q}`, c: clock, q }, { s: String(a) }, { s: String(h) });
    nhl('12:00', 1, 0, 0); nhl('10:00', 1, 0, 1); nhl('8:00', 2, 1, 1); const h4 = nhl('7:00', 2, 1, 0);
    check(h4.x.goals.map(e => `${e.t}@${e.m}`).join() === '0@32' && h4.x.at === 33 && sv.lineOf('nhl', h4).marks.length === 1 && sv.lineOf('nhl', h4, true).marks.length === 0, `scores: hockey’s goals remembered with when they came, one taken back gone (${JSON.stringify(h4.x)})`);
    check(JSON.stringify(sc.goalsOf({ plays: [{ scoringPlay: true, team: { id: '3' }, period: { number: 2 }, clock: { displayValue: '9:30' } }, { scoringPlay: false }, { scoringPlay: true, team: { id: '9' }, period: { number: 4 }, clock: { displayValue: '2:00' } }, null] }, '3', 20, 3)) === '[{"m":30.5,"t":0},{"m":63,"t":1}]' && sc.goalsOf(null, '3', 20, 3).length === 0, 'scores: the goals from before anyone watched, from the game’s own plays');
    const nba = live('nba', { lastPlay: { id: '5', type: { text: 'Jump Shot' }, scoreValue: 2, team: { id: '9' }, probability: { homeWinPercentage: 1, awayWinPercentage: 0 } } }, { d: '5:21 - 4th', q: 4 }, { s: '90' }, { s: '95' });
    check(sv.midOf('nba', nba).sub === 'GB by 5 · GB 99% to win' && sv.midOf('nba', nba, true).sub === '' && sv.lineOf('nba', nba).dot === 62 && sv.lineOf('nba', nba, true).dot === null, 'scores: basketball’s lead, its chance to win and the pull towards the leader; none of it with spoilers hidden');
    const epl = live('epl', {}, { d: "61'", c: "61'", q: 2 }, { s: '1' }, { s: '0' }, { details: [{ clock: { displayValue: "45'+2'" }, team: { id: '3' }, scoringPlay: true }, { clock: { displayValue: "55'" }, team: { id: '9' }, redCard: true }, { clock: {}, team: { id: '3' }, scoringPlay: true }, 'x'] });
    check(epl.x.ev.length === 2 && sv.lineOf('epl', epl).marks.map(e => `${e.c}@${e.x}`).join().startsWith('0@50,red@61') && sv.midOf('epl', epl).sub === 'GB down to 10', 'scores: soccer’s goals and red cards on the match’s line; one without a time left out');
    check([null, 'x', 7, []].every(j => { const g2 = sc.parseBoard({ events: [{ id: '1', competitions: [{ status: { type: { state: 'in' } }, situation: j, details: j, competitors: [{ homeAway: 'away', linescores: j, team: team('3', 'A', 'A') }, { homeAway: 'home', team: team('9', 'B', 'B') }] }] }] }, L('mlb')).games[0]; return g2 && sv.lineOf('mlb', g2) && sv.midOf('mlb', g2); }), 'scores: an answer without these, or with something else there, still draws');
    const cs = sv.colorsOf([{ color: '0b1c3a', alt: 'e64100' }, { color: '002a5c', alt: 'c60c30' }]), near = sv.colorsOf([{ color: 'c8102e', alt: '1d428a' }, { color: 'ce1141', alt: '000000' }]), none = sv.colorsOf([{}, {}]);
    check(cs[0] === '#e64100' && near[0] !== near[1] && none[0] !== none[1] && [...cs, ...near, ...none].every(c => /^#[0-9a-f]{6}$/.test(c)), `scores: each team in a color that can be seen, the two told apart (${[cs, near, none]})`);
    const art = await import('../public/scoreballs.js'), odd2 = /NaN|undefined|Infinity/;
    check(sc.LEAGUES.every(l => art.ballSvg(art.KIND[sv.sportOf(l.id)]).startsWith('<svg')) && Object.keys(art.KIND).every(k => [0, .13, .5, .87].every(t => !odd2.test(art.ballArt(k, t)))) && Object.values(art.SCENES).every(q => [0, .3, .62, 1].every(t => !odd2.test(q.draw(t, 'soccer')))),
      'scores: every league has its ball, and every ball and scene draws at any moment');
    const fw = (s, t) => art.fireworks(s, t, ['#111111', '#222222', '#ffffff']);
    check(['half', 'win'].every(s => [0, 300, 700, 1500, 2600].every(t => !odd2.test(fw(s, t))) && /<path/.test(fw(s, 900)) && fw(s, 5000) === '') && art.waveAt(0, 3).land === 0 && art.waveAt(3300, 8).land === 1 && art.waveAt(3300, 8).up === 0 && art.waveAt(810, 0).up > .99,
      'scores: the fireworks burst and burn out; a celebrated word lands, waves and stands still at the end');
  }
  check(b.id === 'nfl' && b.name === 'NFL' && b.logo === 'https://a.espncdn.com/i/teamlogos/leagues/500-dark/nfl.png', 'scores: a league is our own id and name, with the logo drawn for dark backgrounds');
  check(b.games.map(g => `${g.id}:${g.state}`).join() === '401:post,402:in,403:pre,406:post', `scores: final, in-progress and upcoming games kept; the same game twice, an unknown state, one team and nonsense left out (${b.games.map(g => g.id).join()})`);
  check(b.games[0].teams.map(t => `${t.abbr} ${t.score}`).join(' @ ') === 'MIN 10 @ NE 9' && b.games[0].detail === 'Final' && b.games[0].start === Date.parse('2026-12-14T18:00Z'), 'scores: the away team first, each with its score; the status line and start time');
  const odd = b.games[3];
  check(odd.detail === 'Final /OT' && odd.teams[0].name === 'Detroit Lions' && odd.teams[0].score === '31' && odd.teams[0].logo === null && odd.teams[1].abbr === 'TENN' && odd.teams[1].score === '' && odd.teams[1].logo === null,
    'scores: outside text is cleaned (no control characters), a score that isn’t one is dropped, a logo off ESPN’s picture host (or not https) isn’t kept, a team without a short name gets one');
  check(b.games[0].teams[0].logo === 'https://a.espncdn.com/i/teamlogos/nfl/500/scoreboard/min.png', 'scores: a team’s logo on ESPN’s picture host is kept');
  check([null, undefined, 'x', 7, {}, { events: 'no' }, { leagues: 'x', events: [{}] }, []].every(j => sc.parseBoard(j, NFL).games.length === 0), 'scores: an empty or wrong answer gives no games');
  const big = sc.parseBoard({ events: Array.from({ length: 200 }, (_, i) => ev(String(1000 + i), 'post', 'Final', ['1', 'A', '1'], ['2', 'B', '2'])) }, NFL);
  check(big.games.length === 80, `scores: a league’s games have an end (${big.games.length})`);
  const ts = sc.parseTeams({ sports: [{ leagues: [{ teams: [{ team: { id: '16', abbreviation: 'MIN', displayName: 'Minnesota Vikings', logos: [{ href: 'https://a.espncdn.com/i/teamlogos/nfl/500/min.png', rel: ['full', 'default'] }] } }, { team: { id: '17', abbreviation: 'NE', displayName: 'New England Patriots' } }, { team: { id: '16', displayName: 'Again' } }, { team: { displayName: 'No id' } }, null] }] }] });
  check(ts.map(t => `${t.id}:${t.abbr}`).join() === '16:MIN,17:NE' && ts[0].logo === 'https://a.espncdn.com/i/teamlogos/nfl/500/min.png' && ts[1].logo === null && sc.parseTeams({}).length === 0, 'scores: a league’s teams for the search, each once, by name; a wrong answer gives none');
  // Each person's settings, checked on the way in.
  const d = sc.clean({});
  check(d.on === false && d.leagues.join() === 'nfl,nba,nhl' && d.move === 'scroll' && d.spoilers === true && d.favFirst === true && d.teams.length === 0, 'scores settings: off until turned on; three leagues to start with, scrolling, spoilers shown');
  const c = sc.clean({ on: 'yes', leagues: ['mls', 'xfl', 'nfl', 'nfl', 7], move: 'sideways', spoilers: false, teams: [{ league: 'nfl', id: '16', abbr: 'MIN', name: 'Minnesota Vikings', extra: 1 }, { league: 'nfl', id: '16', abbr: 'MIN' }, { league: 'xfl', id: '1' }, { league: 'nba', id: '../1' }, 'x'] }, { ...sc.DEFAULTS, on: true });
  check(c.on === true && c.leagues.join() === 'nfl,mls' && c.move === 'scroll' && c.spoilers === false && JSON.stringify(c.teams) === '[{"league":"nfl","id":"16","abbr":"MIN","name":"Minnesota Vikings","pin":false}]',
    `scores settings: only known leagues (in the strip’s order) and well-formed teams, each once; a field that isn’t right keeps what was there (${JSON.stringify(c)})`);
  check(sc.clean({ teams: Array.from({ length: 50 }, (_, i) => ({ league: 'nba', id: String(i), abbr: 'X' })) }).teams.length === 30 && sc.clean({ move: 'page' }).move === 'page', 'scores settings: thirty favorite teams at most; the page movement');
  // What the strip works out.
  const favs = [{ league: 'nfl', id: '12' }, { league: 'nba', id: '16' }];
  check(sv.ordered(b.games, 'nfl', favs, true).map(g => g.id).join() === '402,401,403,406' && sv.ordered(b.games, 'nfl', favs, false).map(g => g.id).join() === '401,402,403,406' && sv.ordered(b.games, 'nba', favs, true).map(g => g.id).join() === '401,402,403,406',
    'scores strip: with Favorites first a favorite’s games lead its own league (a team of that id in another league doesn’t count); off, as they came');
  check(sv.isFav(favs, 'nfl', { id: '12' }) && !sv.isFav(favs, 'nba', { id: '12' }) && !sv.isFav([], 'nfl', { id: '12' }), 'scores strip: a favorite is a team of that league');
  check(sv.blurred({ state: 'in' }, false) && !sv.blurred({ state: 'post' }, false) && !sv.blurred({ state: 'pre' }, false) && !sv.blurred({ state: 'in' }, true), 'scores strip: spoilers off blurs only games still being played');
  check(sv.loser(b.games[0]) === 1 && sv.loser(b.games[1]) === -1 && sv.loser({ state: 'post', teams: [{ score: '2' }, { score: '2' }] }) === -1 && sv.loser({ state: 'post', teams: [{ score: '' }, { score: '3' }] }) === -1, 'scores strip: the team that lost a game that is over (none for a draw, a game on, a missing score)');
  const marks = [{ left: 0, id: 'nfl' }, { left: 900, id: 'nba' }, { left: 1500, id: 'nhl' }];
  check(sv.leagueAt(marks, 0, 2000) === 'nfl' && sv.leagueAt(marks, -899, 2000) === 'nba' && sv.leagueAt(marks, -1499, 2000) === 'nhl' && sv.leagueAt(marks, -2100, 2000) === 'nfl' && sv.leagueAt(marks, -1000, 2000) === 'nba' && sv.leagueAt([], 0, 10) === null,
    'scores strip: the tab names the league whose games are at the left edge, coming round with the run');
  check(JSON.stringify(sv.pagesOf([300, 300, 300, 500], 1000)) === '[[0,1,2],[3]]' && JSON.stringify(sv.pagesOf([500, 500], 1000)) === '[[0,1]]' && JSON.stringify(sv.pagesOf([400, 1200, 300], 1000)) === '[[0],[1],[2]]' && JSON.stringify(sv.pagesOf([], 1000)) === '[]',
    'scores strip: a page holds only whole games that fit (one that fits exactly stays; one wider than the strip has a page to itself)');
  check(JSON.stringify(sv.pagesOf([300, 300, 300, 300, 300], 1280)) === '[[0,1,2,3],[4]]' && JSON.stringify(sv.pagesOf([300, 300, 300, 300, 300], 1830)) === '[[0,1,2,3,4]]', 'scores strip: a narrower strip, more pages');
  const steps = sv.pageSteps([{ id: 'nfl', pages: 2 }, { id: 'nba', pages: 1 }]);
  check(steps.map(s => `${s.league}${s.page + 1}/${s.of}`).join() === 'nfl1/2,nfl2/2,nba1/1' && sv.stepOn(2, 1, 3) === 0 && sv.stepOn(0, -1, 3) === 2 && sv.stepOn(0, 1, 0) === 0, 'scores strip: every league’s pages in turn, coming round at either end');
  check(Math.abs(sv.speedFor(1920) - 0.06) < 1e-9 && Math.abs(sv.speedFor(1280) - 0.04) < 1e-9, 'scores strip: about 60 px a second at 1920 wide, in step with the width');
  // The server's asking, against a stand-in.
  const http = await import('node:http'), os = await import('node:os'), path = await import('node:path'), config = await import('../lib/config.js'), whoM = await import('../lib/who.js');
  const asked = [];
  let failing = false;
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAA=', 'base64');
  const srv = http.createServer((req, res) => {
    asked.push({ url: req.url, ua: req.headers['user-agent'], cookie: req.headers.cookie, referer: req.headers.referer });
    if (req.url.startsWith('/pic/')) { res.writeHead(200, { 'Content-Type': 'image/png' }); return res.end(req.url === '/pic/NE.png' ? Buffer.alloc(300 * 1024, 1) : PNG); } // (NE's: too big to be a logo)
    if (failing) { res.writeHead(500); return res.end(); }
    const j = req.url === '/football/nfl/scoreboard' ? { ...board, events: board.events.slice(0, 3).map(e => ({ ...e, competitions: [{ ...e.competitions[0], competitors: e.competitions[0].competitors.map(x => ({ ...x, team: { ...x.team, logo: `http://127.0.0.1:${srv.address().port}/pic/${x.team.abbreviation}.png` } })) }] })) }
      : req.url === '/football/nfl/teams?limit=1000' ? { sports: [{ leagues: [{ teams: [{ team: { id: '16', abbreviation: 'MIN', displayName: 'Minnesota Vikings' } }] }] }] }
      : req.url === '/basketball/nba/scoreboard' ? { leagues: [{}], events: [] } : null;
    if (!j) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(j));
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  process.env.SCORES_URL = `http://127.0.0.1:${srv.address().port}`;
  const was = config.settings.configDir, realNow = Date.now;
  config.settings.configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tesflix-scores-'));
  config.load();
  let ahead = 0;
  Date.now = () => realNow() + ahead;
  const owner = whoM.OWNER, friend = whoM.make('friend', '55', null), friendKid = whoM.make('friend', '55', 'kid');
  try {
    check((await whoM.run(owner, () => sc.now())).on === false && asked.length === 0, 'scores server: a person who hasn’t turned it on asks nothing of the source');
    whoM.run(owner, () => sc.setMine({ on: true, leagues: ['nba', 'nfl'] }));
    whoM.run(friendKid, () => sc.setMine({ on: true, leagues: ['nhl'] }));
    const n1 = await whoM.run(owner, () => sc.now()), n2 = await whoM.run(owner, () => sc.now());
    const boards = () => asked.filter(a => a.url.endsWith('/scoreboard')).map(a => a.url);
    check(boards().join() === '/football/nfl/scoreboard,/basketball/nba/scoreboard' && JSON.stringify(n1) === JSON.stringify(n2), `scores server: each league asked once, the answer shared while it is under 20 s old (${boards().join()})`);
    check(n1.on && n1.leagues.map(l => l.id).join() === 'nfl' && n1.leagues[0].games.length === 3 && n1.settings.leagues.join() === 'nfl,nba', 'scores server: only leagues with games, in the strip’s order, with the person’s settings');
    const logo = n1.leagues[0].games[0].teams[0].logo;
    check(/^\/api\/scores\/img\?u=http%3A%2F%2F127\.0\.0\.1%3A\d+%2Fpic%2FMIN\.png$/.test(logo) && n1.leagues[0].logo.startsWith('/api/scores/img?u=https%3A%2F%2Fa.espncdn.com'), `scores server: logos go through our own picture route (${logo})`);
    check(asked.every(a => a.ua === 'Mozilla/5.0 (compatible)' && !a.cookie && !a.referer) && boards().every(u => !u.includes('?')), 'scores server: a plain browser’s name and the league, nothing else');
    const u = decodeURIComponent(logo.split('u=')[1]);
    const pic = await sc.image({ u, w: '96', h: '96' });
    check(pic && pic.type === 'image/png' && pic.body.equals(PNG), 'scores server: a logo the answer named is served');
    check(await sc.image({ u: `${process.env.SCORES_URL}/pic/OTHER.png` }) === null && await sc.image({ u: 'https://example.com/x.png' }) === null && await sc.image({}) === null, 'scores server: an address no answer named, or off the picture host, isn’t fetched');
    const picsAsked = asked.filter(a => a.url.startsWith('/pic/')).length;
    await sc.image({ u, w: '80', h: '80' });
    check(asked.filter(a => a.url.startsWith('/pic/')).length === picsAsked, 'scores server: a logo is kept, not asked for again at the same size');
    const both = await Promise.all([sc.image({ u, w: '160' }), sc.image({ u, w: '150' }), sc.image({ u, w: '140' })]);
    check(asked.filter(a => a.url.startsWith('/pic/')).length === picsAsked + 1 && both.every(x => x && x.body.equals(PNG)), 'scores server: strips asking for the same logo at once share one fetch of it');
    check(await sc.image({ u: u.replace('/MIN.png', '/NE.png') }) === null, 'scores server: a logo over 200 kB isn’t kept or served');
    ahead = 25e3;
    await whoM.run(owner, () => sc.now());
    check(boards().length === 4, `scores server: asked again once 20 s old and someone asks (${boards().length})`);
    failing = true; ahead = 50e3;
    const stale = await whoM.run(owner, () => sc.now());
    check(stale.leagues.map(l => l.id).join() === 'nfl' && stale.leagues[0].games.length === 3, 'scores server: a failed read answers with the last copy');
    const askedFailing = boards().length;
    ahead = 75e3; // (25 s after the failed read: past the 20 s a copy is kept, within the 30 s a refusal is let be)
    const backedOff = await whoM.run(owner, () => sc.now());
    check(boards().length === askedFailing && backedOff.leagues.map(l => l.id).join() === 'nfl', `scores server: a source that refused isn't asked again for 30 s; the last copy answers meanwhile (${boards().length - askedFailing} asked)`);
    ahead = 81e3;
    await whoM.run(owner, () => sc.now());
    check(boards().length > askedFailing, 'scores server: …and is asked again after that');
    ahead = 7 * 60e3;
    const gone = await whoM.run(owner, () => sc.now());
    check(gone.on && gone.leagues.length === 0, 'scores server: after five minutes of failures, nothing (never an error)');
    failing = false;
    const tl = await sc.teamsOf('nfl');
    check(tl.length === 1 && tl[0].abbr === 'MIN', 'scores server: a league’s teams for the search');
    check(await sc.teamsOf('xfl').then(() => false, e => e.status === 404), 'scores server: no teams for a league it doesn’t offer');
    process.env.SCORES_URL = 'http://127.0.0.1:9'; // (pointed at nothing)
    ahead = 20 * 60e3;
    const none = await whoM.run(owner, () => sc.now());
    check(none.on && none.leagues.length === 0, 'scores server: a source that can’t be reached gives nothing, not an error');
    check(whoM.run(friendKid, () => sc.mine()).leagues.join() === 'nhl' && whoM.run(friend, () => sc.mine()).on === false, 'scores settings: each person their own (a friend’s Plex Home profile its own)');
    whoM.run(friend, () => sc.setMine({ on: true }));
    sc.forget('55');
    check(Object.keys(config.get().scores.people).join() === 'owner', 'scores settings: a friend who is gone takes theirs, every profile');
    check(friendAllowed('GET', '/api/scores') && friendAllowed('POST', '/api/scores/settings') && friendAllowed('GET', '/api/scores/teams') && friendAllowed('GET', '/api/scores/img') && !friendAllowed('DELETE', '/api/scores/settings'), 'friends: may read and set their own Scores');
    process.env.SCORES = '0';
    check(!sc.on(), 'scores: SCORES=0 turns it off for the server');
    delete process.env.SCORES;
  } finally {
    Date.now = realNow; delete process.env.SCORES_URL;
    srv.close();
    fs.rmSync(config.settings.configDir, { recursive: true, force: true }); config.settings.configDir = was;
  }
}
// The vehicle's Now Playing card's picture (lib/cardart.js): a poster is cut to a square from a little above its middle, a wide
// picture keeps its shape. (Needs ffmpeg, as the server does: passed over where there is none.)
{
  const { spawnSync } = await import('node:child_process'), { fit } = await import('../lib/cardart.js');
  const draw = (filter) => spawnSync(process.env.FFMPEG || 'ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', filter, '-frames:v', '1', '-f', 'image2', '-c:v', 'mjpeg', '-'], { maxBuffer: 1e8 }).stdout;
  // (a poster of three bands, 100 high each: black, white, black)
  const tall = draw('color=black:s=200x300,drawbox=y=100:h=100:w=200:color=white:t=fill');
  if (tall && tall.length) {
    const sq = await fit(tall, 512), wide = await fit(draw('color=gray:s=640x360'), 512), small = await fit(tall, 128);
    const px = spawnSync(process.env.FFMPEG || 'ffmpeg', ['-v', 'error', '-i', 'pipe:0', '-vf', 'format=gray,crop=1:ih:100:0', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { input: sq.body }).stdout;
    const from = [...px].findIndex(v => v > 128);
    check(sq.w === 200 && sq.h === 200 && small.w === 128 && small.h === 128 && wide.w === 512 && wide.h === 288 && from > 74 && from < 82, `card picture: a poster becomes a square, cut from a little above its middle (its white band begins at ${from} of 200, 100 of 300 before), and a wide one keeps its shape`);
  }
}
{
  // A YouTube channel's page (lib/ytchannel.js), in the shape seen 2026-12-22.
  const { headOf, linesOf, ID } = await import('../lib/ytchannel.js');
  const pic = 'https://yt3.googleusercontent.com/abc=s900-c-k-c0x00ffffff-no-rj', tab = (title) => ({ tabRenderer: { title } });
  const page = (over = {}) => ({ contents: { tabs: ['Home', 'Videos', 'Live', 'Playlists'].map(tab) }, metadata: { channelMetadataRenderer: { title: 'A  Channel', description: 'About it', avatar: { thumbnails: [{ url: pic }] }, ...over } },
    header: { pageHeaderRenderer: { content: { pageHeaderViewModel: { banner: { imageBannerViewModel: { image: { sources: [{ url: 'https://yt3.googleusercontent.com/small', width: 1060 }, { url: 'https://yt3.googleusercontent.com/wide', width: 1707 }] } } },
      metadata: { contentMetadataViewModel: { metadataRows: [{ metadataParts: [{ text: { content: '@AChannel' } }, { text: { content: '15.2M6.2K', attachmentRuns: [{ startIndex: 5, length: 0 }] } }] }] } } } } } } });
  const h = headOf(page());
  check(h.title === 'A Channel' && h.avatar === pic && h.banner.endsWith('/wide') && h.handle === '@AChannel' && h.subs === '15.2M' && h.tabs.join() === 'videos,live', 'YouTube channel: its name, pictures, handle, subscribers (not run into the number of videos) and only the lists it has');
  check(headOf(page({ avatar: { thumbnails: [{ url: 'https://elsewhere.example/a.png' }] } })).avatar === '' && headOf({}).title === '' && ID.test('UCabcdefghijklmnopqrstuv') && !ID.test('UC../../x'), 'YouTube channel: a picture from anywhere else is left out, an empty answer has no name, and only a channel’s id is one');
  const row = (id, parts, more = {}) => ({ lockupViewModel: { contentId: id, metadata: { lockupMetadataViewModel: { metadata: { contentMetadataViewModel: { metadataRows: [{ metadataParts: parts }] } } } }, ...more } });
  const l = linesOf([row('a', [{ text: { content: '32K' }, leadingIcon: { name: 'PLAY_ARROW_OUTLINED' } }, { text: { content: '12h ago' } }]), row('b', [{ text: { content: '70 watching' } }]), row('c', [{ text: { content: 'Scheduled' } }], { contentImage: { badge: { text: 'UPCOMING' } } })]);
  check(l.get('a') === '32K views · 12h ago' && l.get('b') === '70 watching' && l.get('c') === null, 'YouTube channel: a video’s line says its views and age, or how many watch; one not on yet is left out');
}
{ // Is a newer build out? A server on the dev image is measured against the newest dev build, any other against latest.
  const { spawnSync } = await import('node:child_process');
  const asks = (channel) => spawnSync(process.execPath, ['--input-type=module', '-e', `
    const seen = [];
    globalThis.fetch = async (u) => { seen.push(String(u)); return { ok: true, json: async () => /token/.test(u) ? { token: 't' } : /manifests/.test(u) ? { config: { digest: 'd' } } : { config: { Env: ['TESFLIX_BUILD=abcdef0123'] } } }; };
    const u = await import('./lib/update.js'), b = await u.latestBuild();
    console.log(b, seen.find(x => /manifests/.test(x)).split('/').pop());`], { env: { ...process.env, TESFLIX_CHANNEL: channel }, encoding: 'utf8' }).stdout.trim();
  const got = [asks('dev'), asks('release'), asks('')];
  check(got.join() === 'abcdef0 dev,abcdef0 latest,abcdef0 latest', `the update check asks about the image this server is on (${got.join(', ')})`);
}
{ // The covers behind a PC's panel (public/wall.js spread): each once before any is up again, and no two copies side by side.
  const { spread } = await import('../public/wall.js');
  const wall = (n) => spread(Array.from({ length: n }, (_, i) => `c${i}`), 10, 7);
  const near = (w) => Math.min(...w.flatMap((u, i) => w.map((v, j) => (j > i && u === v ? Math.hypot(i % 10 - j % 10, Math.floor(i / 10) - Math.floor(j / 10)) : 99))));
  check([12, 30, 60, 90].every(n => new Set(wall(n)).size === Math.min(n, 70) && wall(n).every(Boolean)) && near(wall(12)) >= 2 && near(wall(60)) > 3, `every cover is up, its copies apart (12 games: ${near(wall(12)).toFixed(1)}, 60: ${near(wall(60)).toFixed(1)})`);
  check(spread([], 2, 2).join() === ',,,', 'no covers: nothing up');
}
{ // Which pages have a way back in the brand's place (public/wayback.js), and where it goes with nothing before them.
  const { innerPage, samePage } = await import('../public/wayback.js');
  const home = (h) => { const p = innerPage(h); return p ? p.home.hash : ''; };
  const inner = { '#/games/lib/abc123abc123': '#/games', '#/games/lib/xbox': '#/games', '#/yt/ch/UC1': '#/yt', '#/yt/pl/PL1': '#/yt', '#/twitch/ch/one': '#/twitch', '#/twitch/cat/Chess': '#/twitch',
    '#/lib/stremio/movie%2Ftop': '#/stremio', '#/lib/plex/2/genre/31/Comedy': '#/lib/plex/2/genres' };
  const wrong = Object.entries(inner).filter(([h, to]) => home(h) !== to).map(([h]) => h);
  check(!wrong.length, `an inner page has a way back to its own app${wrong.length ? `: not ${wrong.join(', ')}` : ''}`);
  const none = ['', '#/', '#/games', '#/games/pc', '#/games/gfn/play/1/One', '#/yt', '#/yt/live/news', '#/twitch/live', '#/lib/plex/2', '#/lib/plex/2/genres', '#/movie/plex/5'].filter(home);
  check(!none.length, `an app's own pages and tabs have none${none.length ? `: ${none.join(', ')}` : ''}`);
  check(samePage('#/yt/ch/UC1/videos', '#/yt/ch/UC1/shorts') && !samePage('#/yt/ch/UC1', '#/yt/ch/UC12') && !samePage('#/games', '#/games'), 'a channel’s tabs are one page, another channel is not');
}
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
