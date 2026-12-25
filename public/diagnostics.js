// Settings → Diagnostics, “Is everything working?”: the server, whether each service and device answers, and what
// this screen can do (play video, how fast its connection is, where the vehicle is). The detail is on /admin.
// The car app gives it its own api() and toast() (they know about sign-in and the page).
import { $, esc } from './util.js';
import { hevcAsk } from './player.js';

let api = null, toast = null;
export function setup(deps) { api = deps.api; toast = deps.toast; }

// Time a download from the server: how much video this connection can carry right now.
export async function checkSpeed() {
  const out = $('speed-out'), btn = $('speed-check');
  btn.disabled = true;
  out.textContent = 'Testing…';
  try {
    const pings = [];
    for (let i = 0; i < 3; i++) { const t = performance.now(); await fetch('/healthz', { cache: 'no-store' }); pings.push(performance.now() - t); }
    const r = await fetch('/api/diag/speed', { credentials: 'same-origin', cache: 'no-store' });
    if (!r.ok) throw new Error('The server didn’t start the test.');
    const reader = r.body.getReader();
    const t0 = performance.now();
    let bytes = 0, t1 = t0, skipped = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      // Leave the first half second out: the connection is still getting up to speed.
      if (performance.now() - t0 < 500) { skipped += value.length; t1 = performance.now(); continue; }
      bytes += value.length;
      if ($('speed-out')) $('speed-out').textContent = `Testing… ${(bytes * 8 / 1e6 / Math.max(0.05, (performance.now() - t1) / 1000)).toFixed(1)} Mb/s`;
    }
    let secs = (performance.now() - t1) / 1000;
    // A very fast link (home Wi-Fi, the same machine) finishes all 60 MB early: count the whole run.
    if (secs < 0.5) { bytes += skipped; secs = (performance.now() - t0) / 1000; }
    if (!bytes || secs <= 0) throw new Error('The test ended too soon to measure.');
    const mbps = bytes * 8 / 1e6 / secs, ping = Math.round(Math.min(...pings));
    const d = await api('/api/diag').catch(() => null);
    const need = d ? d.maxKbps / 1000 : 6;
    const verdict = mbps >= need * 1.5 ? `Plenty for ${d ? d.maxHeight : 1080}p (${need} Mb/s).` : mbps >= need ? `Just enough for ${d ? d.maxHeight : 1080}p (${need} Mb/s): Auto quality may step down.`
      : mbps >= 3.5 ? 'Enough for 720p.' : mbps >= 1.8 ? 'Enough for 480p.' : 'Too slow for smooth video right now.';
    if ($('speed-out')) $('speed-out').textContent = `${mbps >= 200 ? 'Over 200' : mbps.toFixed(1)} Mb/s · answers in ${ping} ms · ${verdict}${mbps < 15 ? ' Games at Best need about 15.' : ''}`;
  } catch (err) { if ($('speed-out')) $('speed-out').textContent = err.message; }
  if ($('speed-check')) $('speed-check').disabled = false;
}

const ENCODER_NAMES = { libx264: 'CPU (libx264)', h264_qsv: 'Intel GPU, QSV route (h264_qsv)', h264_vaapi: 'Intel Quick Sync or AMD GPU (h264_vaapi)', h264_nvenc: 'Nvidia GPU (h264_nvenc)' };

// "Is everything working?": one line that says so, then only what someone in the vehicle can act on: the server,
// each service and device, and this screen. The detail (every start-up check, each way of converting, how each video
// and game went, what each vehicle is) is on the owner's admin page (/admin).
export async function runDiagnostics() {
  const row = (ok, label, detail) => `<div class="diag-row"><span class="dot ${ok === null ? 'na' : ok ? 'ok' : 'bad'}"></span><span class="set-label">${esc(label)}</span><span class="muted">${esc(detail || '')}</span></div>`;
  // This screen: can it play video at all?
  const wc = typeof VideoDecoder !== 'undefined' && typeof AudioDecoder !== 'undefined';
  const v = wc && await VideoDecoder.isConfigSupported({ codec: 'avc1.640028', codedWidth: 1920, codedHeight: 1080 }).then(r => r.supported).catch(() => false);
  const a = wc && await AudioDecoder.isConfigSupported({ codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2 }).then(r => r.supported).catch(() => false);
  const missing = [!window.isSecureContext && 'a secure connection (open TesFlix with https://)', !wc && 'WebCodecs, which TesFlix’s player is built on', wc && !v && 'H.264 video at 1080p', wc && !a && 'AAC sound'].filter(Boolean);
  // HEVC (H.265): a screen that decodes it gets an HEVC file as it is, so the server converts nothing (lib/ffmpeg-args.js canCopyVideo).
  const h = v ? await hevcAsk() : 0;
  const hevc = row(h ? true : null, 'Plays HEVC', h === 10 ? 'Yes, 8- and 10-bit. HEVC films without HDR are sent as they are.' : h ? 'Yes, 8-bit only. 10-bit HEVC films are converted first.' : 'No. HEVC films are converted first.');
  if ($('diag-screen')) $('diag-screen').innerHTML = row(!missing.length, 'Plays video', missing.length ? `No. This browser is missing ${missing.join(', and ')}.` : 'Yes') + (v ? hevc : '');
  if (!$('diag')) return;
  // How many things need attention: counted as each part answers.
  const wrong = { server: 0, enc: null, src: null };
  const overall = () => {
    const el = $('diag-all'); if (!el) return;
    const n = wrong.server + (wrong.enc || 0) + (wrong.src || 0), waiting = wrong.enc === null || wrong.src === null;
    el.outerHTML = `<div class="diag-row" id="diag-all"><span class="dot ${n ? 'bad' : waiting ? 'na' : 'ok'}"></span><span class="set-label">${n ? `${n} thing${n === 1 ? '' : 's'} need${n === 1 ? 's' : ''} attention` : waiting ? 'Checking…' : 'Everything is working'}</span><span class="muted">${n ? 'Marked red below.' : ''}</span></div>`;
  };
  let d;
  try { d = await api('/api/diag'); } catch (err) { if ($('diag')) $('diag').innerHTML = row(false, 'Server', err.message); return; }
  if (!$('diag')) return;
  const up = d.update || {}, bad = (d.checks || []).filter(c => !c.ok), u = d.ytdlpUpdate || {}, ytStuck = u.on && u.failAt > u.okAt;
  wrong.server = bad.length + (ytStuck ? 1 : 0);
  $('diag').innerHTML = '<div class="diag-row" id="diag-all"></div>'
    + row(null, 'Server', `TesFlix ${d.version}${up.available ? ` · build ${up.latest} is out: update when it suits you` : !up.on ? ' · update check is off' : up.error ? ` · couldn’t check for updates (${up.error})` : up.checkedAt ? ' · up to date' : ''}`)
    + bad.map(c => row(false, c.name, [c.fix, c.detail].filter(Boolean).join(' '))).join('')
    + (ytStuck ? row(false, 'The YouTube lookup tool', `couldn’t update itself: ${u.error}`) : '')
    + '<div id="diag-enc"></div>'
    + `<div class="diag-row"><span class="dot ${d.notify ? 'ok' : 'na'}"></span><span class="set-label">Notifications</span><span class="muted">${d.notify ? `To ${esc(d.notifyService || 'a webhook')}: ${esc((d.notifyEvents || []).join(', ').toLowerCase())}. <button class="btn-s" id="notify-test">Send a test</button>` : 'Off. Set NOTIFY_URL (a Discord webhook works well) to hear about a friend’s request, a new vehicle and problems on your phone.'}</span></div>`;
  overall();
  if ($('notify-test')) $('notify-test').onclick = async () => { $('notify-test').disabled = true; try { await api('/api/diag/notify-test', { body: {} }); toast('Sent. Check your phone.'); } catch (err) { toast(err.message); } if ($('notify-test')) $('notify-test').disabled = false; };
  if ($('diag-admin')) $('diag-admin').hidden = !d.admin; // (the row to the admin page: the owner's alone)
  // The way of converting video that is in use: does it work? (A one-second test, so it comes in after.)
  api('/api/diag/encoders').then((t) => {
    const x = t.list.find(e => e.name === t.inUse), others = t.list.filter(e => e.ok && e.name !== t.inUse).map(e => ENCODER_NAMES[e.name] || e.name);
    wrong.enc = x && !x.ok ? 1 : 0;
    if ($('diag-enc')) $('diag-enc').outerHTML = !x ? '' : x.ok ? row(true, 'Converting video', `${ENCODER_NAMES[x.name] || x.name} works`)
      : row(false, 'Converting video', `${ENCODER_NAMES[x.name] || x.name} isn’t working, so converted video won’t play. ${others.length ? `Working on this server: ${others.join(', ')}. ` : ''}Set VIDEO_ENCODER to one that works.`);
    overall();
  }).catch(() => { wrong.enc = 0; if ($('diag-enc')) $('diag-enc').outerHTML = ''; overall(); });
  // Does each service, PC and console answer? A PC or console that is off is not a fault.
  const KIND = { plex: 'Plex', jellyfin: 'Jellyfin', xtream: 'Live TV', m3u: 'Live TV', streams: 'Live TV', youtube: 'YouTube', ytmusic: 'YouTube Music', twitch: 'Twitch', spotify: 'Spotify', stremio: 'Stremio', pc: 'PC', ps: 'PlayStation' };
  api('/api/diag/sources', { timeout: 120000 }).then((r) => {
    const device = (x) => x.kind === 'pc' || x.kind === 'ps';
    wrong.src = r.list.filter(x => !x.ok && !device(x)).length;
    overall();
    if (!$('diag-src')) return;
    $('diag-src').innerHTML = r.list.length ? r.list.map(x => row(x.ok ? true : device(x) ? null : false, x.plain || x.name === KIND[x.kind] ? x.name : `${x.name} (${KIND[x.kind] || x.kind})`,
      !x.ok ? x.detail : device(x) ? x.detail.charAt(0).toUpperCase() + x.detail.slice(1) : `Working${/^(not signed in|slow|signed in as)/.test(x.detail) ? ` · ${x.detail}` : ''}`)).join('') : '<div class="set-row muted">Nothing added yet.</div>';
  }).catch((err) => { wrong.src = 1; overall(); if ($('diag-src')) $('diag-src').innerHTML = row(false, 'Check', err.message); });
}

// Does the car's browser give a position? Watch for 12 s and show the best fix: where,
// how accurate, speed and heading (the car's GPS gives speed and heading; a Wi-Fi guess doesn't).
// Shown on this screen only; nothing is sent anywhere.
export function checkLocation() {
  const out = $('loc-out'), btn = $('loc-check');
  if (!out) return;
  if (!navigator.geolocation) { out.textContent = 'This browser has no location at all.'; return; }
  btn.disabled = true;
  out.textContent = 'Asking for the position…';
  let best = null, fixes = 0, speedSeen = false, headingSeen = false;
  const show = () => {
    if (!best || !$('loc-out')) return;
    const c = best.coords;
    const mph = Number.isFinite(c.speed) && c.speed !== null ? `${Math.round(c.speed * 2.237)} mph` : 'no speed';
    const head = Number.isFinite(c.heading) && c.heading !== null ? `heading ${Math.round(c.heading)}°` : 'no heading';
    $('loc-out').textContent = `${c.latitude.toFixed(5)}, ${c.longitude.toFixed(5)} · ±${Math.round(c.accuracy)} m · ${mph} · ${head} · ${fixes} update${fixes === 1 ? '' : 's'}`;
  };
  const id = navigator.geolocation.watchPosition((p) => {
    fixes++;
    if (p.coords.speed !== null) speedSeen = true;
    if (p.coords.heading !== null) headingSeen = true;
    if (!best || p.coords.accuracy <= best.coords.accuracy) best = p;
    show();
  }, (err) => {
    if (!$('loc-out')) return;
    $('loc-out').textContent = err.code === 1 ? 'The browser blocked location for TesFlix.' : err.code === 3 ? 'No position arrived within 12 seconds.' : 'The browser has no position right now.';
  }, { enableHighAccuracy: true, maximumAge: 0, timeout: 12000 });
  setTimeout(() => {
    navigator.geolocation.clearWatch(id);
    if ($('loc-check')) $('loc-check').disabled = false;
    if (best && $('loc-out')) $('loc-out').textContent += speedSeen || headingSeen ? ' · GPS' : ' · likely a network guess (no speed or heading; try while moving)';
  }, 12000);
}
