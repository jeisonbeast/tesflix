// First run and signing in: the setup pages' frame, the sign-in screen, adding a source
// and choosing which libraries show.
import { applyBrand } from './brand.js';
import { $, esc, enc } from './util.js';
import { isRear } from './phones.js';
import { goTo, routeNow } from './util.js';
import { HELD, backdrop, boot, chrome, retryBtn, route } from './app.js';
import { allSections, api, forgetHome, pref, reloadSession, session, signedOutBy, sourceName, sources, toast, view } from './core.js';
import { BRAND, ICONS } from './icons.js';
import { showHome } from './home.js';
import { MUSIC_ICON } from './music.js';
import { closePlayer } from './playback.js';

// ---- Setup screens ----------------------------------------------------------
// One look for every setup step: a glass card over the color glow, a QR code
// on the left, a few words on the right. First run shows a three-step bar.

const STEP_NAMES = ['Sign in', 'Add media', 'Libraries'];
const TICK_SVG = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"></path></svg>';
const CROWN_SVG = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8l4.5 4L12 5l4.5 7L21 8l-2 11H5z"></path></svg>';
export const CLOSE_SVG = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"></path></svg>';
export const BACK_SVG = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"></path></svg>';
const LOGO_SVG = '<svg width="56" height="56" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="9" fill="#F5F5F7"></rect><path d="M12.5 9.5l10 6.5-10 6.5z" fill="#050506"></path></svg>';
export const PHONE_SVG = '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#2A1A00" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.5h8a1.5 1.5 0 0 1 1.5 1.5v16a1.5 1.5 0 0 1-1.5 1.5H8A1.5 1.5 0 0 1 6.5 20V4A1.5 1.5 0 0 1 8 2.5zM11 18h2"></path></svg>';

const stepBar = (cur) => `<ol class="step-bar" aria-label="Setup steps">${STEP_NAMES.map((l, i) => `${i ? `<li class="sb-line${i <= cur ? ' on' : ''}" aria-hidden="true"></li>` : ''}<li class="sb-step${i < cur ? ' done' : i === cur ? ' cur' : ''}"${i === cur ? ' aria-current="step"' : ''}><span class="sb-dot">${i < cur ? TICK_SVG : i + 1}</span>${l}</li>`).join('')}</ol>`;
export const waitLine = (text, id = '') => `<p class="waiting"${id ? ` id="${id}"` : ''}>${esc(text)}</p>`;
// A service the server is still getting ready, just after an update or a restart: it is waited for, and its page carries on by itself.
export const comingUp = (err) => !!err && err.code === 'NOT_READY' && /getting ready/.test(err.message || '');
export const readyLine = () => waitLine('Recently updated. Please wait while it loads.'); // (under the service's own name, so it isn't said again)
/** Ask the server; while a service is still getting ready, say so once (`say`) and ask again every 3 s (for up to 5 minutes, and only while `on()` holds). */
/** The same for a catalogue the server couldn't read just now (its answer says `wait`): asked again every 5 s, a minute at most, while `on()` holds. The last answer is given. */
export async function askUntilRead(ask, on) {
  let r = await ask();
  for (let i = 0; i < 12 && r && r.wait && r.signedIn !== false && on(); i++) { await new Promise(t => setTimeout(t, 5000)); if (!on()) break; r = await ask(); }
  return r;
}
export async function askWhenReady(ask, on, say) {
  for (let i = 0; ; i++) {
    try { return await ask(); }
    catch (err) {
      if (!comingUp(err) || i >= 100 || !on()) throw err;
      if (!i) say();
      await new Promise(r => setTimeout(r, 3000));
      if (!on()) throw err;
    }
  }
}
const providers = () => `<ul class="sc-provs" aria-label="You can add">
  <li><span class="ob-ico plex">${BRAND.plex}</span>Plex</li><li><span class="ob-ico jf">${BRAND.jellyfin}</span>Jellyfin</li><li><span class="ob-ico iptv">${BRAND.iptv}</span>Live TV</li></ul>`;

// The page around a setup card. opts: step (0-2), close (href), back (href), foot (html), wide (card has a QR)
export function setupPage(inner, opts = {}) {
  backdrop(HELD);
  const top = opts.close ? `<a class="glass-btn sc-close" href="${opts.close}" aria-label="Close">${CLOSE_SVG}</a>` : opts.back ? `<a class="glass-btn sc-back" href="${opts.back}" aria-label="Back">${BACK_SVG}</a>` : '';
  view.innerHTML = `<div class="setup">
    <div class="ob-glow" aria-hidden="true"></div>
    ${opts.step != null ? stepBar(opts.step) : ''}
    <section class="setup-card glass fade-in${opts.narrow ? ' narrow' : ''}">${top}${inner}</section>
    <div class="setup-foot" id="setup-foot">${opts.foot || ''}</div>
  </div>`;
}
export const noCamera = (path, code) => `No camera? Open <b>${esc(path)}</b>${code ? ` · <b class="mono">${esc(code)}</b>` : ''}`;

// ---- Sign in -----------------------------------------------------------------
// The car shows a QR code; you sign in on your phone with Plex. An
// access code (if the server has ACCESS_CODE) is the fallback.

export let signinTimer = null;
export async function showLogin(note) {
  forgetHome(); // (whoever signs in next starts with nothing of the last person's Home)
  closePlayer();
  chrome(false);
  clearTimeout(signinTimer);
  let flags = session && session.authed === false ? session : null;
  if (!flags) { try { flags = await (await fetch('/api/session', { credentials: 'same-origin' })).json(); } catch { flags = {}; } }
  setupPage(`<div class="sc-qr" id="signin-qr"><div class="qr qr-wait"></div></div>
    <div class="sc-body">
      <span class="sc-mark">${LOGO_SVG}</span>
      <h1>Sign in</h1>
      <p class="sc-lede">${isRear ? 'Allow it on the main screen,<br>or scan with your phone.' : 'Scan with your phone.<br>Sign in with Plex.'}</p>
      ${isRear ? '<p class="rear-code mono" id="rear-code"></p>' : ''}
      ${flags.claimable ? '' : '<p class="muted sc-guest">A guest? Use the Plex account this server is shared with. Its owner lets you in.</p>'}
      ${waitLine('Waiting for your phone…', 'signin-wait')}
      <p class="err" id="signin-err">${esc(note || '')}</p>
      ${flags.claimable ? `<p class="sc-badge">${CROWN_SVG}First sign-in becomes the owner</p>` : ''}
      ${flags.accessCode ? '<button class="btn ghost" id="use-code">Use the access code</button>' : ''}
    </div>`, { step: flags.claimable ? 0 : null });
  if ($('use-code')) $('use-code').onclick = showCodeLogin;
  applyBrand(view); // (the server's own logo, where its owner set one: public/brand.js)
  signinWall();
  let d;
  try {
    const r = await fetch(`/api/auth/device${isRear ? '?rear=1' : ''}`, { method: 'POST', credentials: 'same-origin' }); // (the rear screen: the front is asked to sign it in)
    d = await r.json();
    if (!r.ok) throw new Error(d.error || 'Couldn’t get a sign-in code');
  } catch (err) { $('signin-err').textContent = err.message; $('signin-wait').hidden = true; $('signin-qr').innerHTML = retryBtn(); return; }
  $('signin-qr').innerHTML = `<div class="qr">${d.qr}</div>`;
  if ($('rear-code')) $('rear-code').textContent = d.pretty; // (the front's prompt shows the same code)
  // Signing in on this same device (a phone, or the car's own browser): a new tab signs in
  // with Plex while this page keeps waiting.
  $('setup-foot').innerHTML = `${noCamera(`${d.host}/signin.html#c=${d.code}`)} · <a class="foot-link" href="/signin.html#c=${enc(d.code)}&here=1" target="_blank" rel="noopener">Sign in on this device</a>`;
  const started = Date.now();
  const poll = async () => {
    if (!document.body.contains($('signin-qr'))) return;
    try {
      const r = await (await fetch(`/api/auth/device/${d.code}?s=${enc(d.secret)}`, { credentials: 'same-origin' })).json();
      if (r.state === 'approved') { toast(`Signed in as ${r.user}`); return boot(); }
      if (r.state === 'denied') return showLogin(r.message);
      if (r.state === 'expired' || Date.now() - started > 9.5 * 60e3) return showLogin();
    } catch {}
    signinTimer = setTimeout(poll, 2000);
  };
  signinTimer = setTimeout(poll, 2000);
}

// Behind the sign-in card: Plex's trending posters drifting in tilted columns. They
// come from Plex Discover, not your library; with none, the plain glow stays.
async function signinWall() {
  let posters = [];
  try { posters = (await (await fetch('/api/signin-art', { credentials: 'same-origin' })).json()).posters || []; } catch {}
  const setup = view.querySelector('.setup');
  if (posters.length < 8 || !setup || setup.querySelector('.sw-box')) return;
  const cols = 10, per = Math.max(4, Math.ceil(posters.length / cols));
  let html = '';
  for (let c = 0; c < cols; c++) {
    const items = Array.from({ length: per }, (_, r) => posters[(c * per + r) % posters.length]);
    html += `<div class="sw-col${c % 2 ? ' up' : ''}">${[...items, ...items].map(s => `<img src="${esc(s)}" alt="" decoding="async">`).join('')}</div>`;
  }
  setup.classList.add('has-wall');
  setup.insertAdjacentHTML('afterbegin', `<div class="sw-box" aria-hidden="true"><div class="sw">${html}</div><div class="sw-shade"></div></div>`);
  setup.querySelectorAll('.sw img').forEach(i => {
    const on = () => { if (i.naturalWidth > i.naturalHeight) i.remove(); else i.classList.add('on'); };
    if (i.complete && i.naturalWidth) on(); else { i.onload = on; i.onerror = () => i.remove(); }
  });
}

function showCodeLogin() {
  clearTimeout(signinTimer);
  setupPage(`<form class="sc-body sc-center" id="login">
      <h1>Access code</h1>
      <input class="field" id="code" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="60" aria-label="Access code">
      <p class="err" id="login-err"></p>
      <button class="btn block" type="submit">Sign in</button>
      <button class="btn ghost block" type="button" id="back-qr">Use your phone instead</button>
    </form>`, { narrow: true });
  $('code').focus();
  $('back-qr').onclick = () => showLogin();
  $('login').onsubmit = async (e) => {
    e.preventDefault();
    $('login-err').textContent = '';
    try {
      const r = await fetch('/api/login', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: $('code').value }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'That code didn’t match.');
      boot();
    } catch (err) { $('login-err').textContent = err.message; }
  };
}

// ---- Adding media ---------------------------------------------------------------

async function carChecks() {
  const out = [];
  out.push({ ok: window.isSecureContext, label: 'Secure connection', fix: 'Open TesFlix with https://.' });
  const wc = typeof VideoDecoder !== 'undefined' && typeof AudioDecoder !== 'undefined';
  out.push({ ok: wc, label: 'Video decoding', fix: 'This browser can’t decode video. Update the vehicle’s software.' });
  return out;
}

export let pairTimer = null;
// Fills #pair-qr with a pairing QR, #setup-foot with the no-camera line, and
// waits for the phone; calls done(sourceName).
export async function pairInto(done, kind) {
  clearTimeout(pairTimer);
  // 'psnme': a person's own PlayStation sign-in (a friend can make this code); 'psn': the owner's, before linking a console at home.
  const p = await api(kind === 'spotify' ? '/api/spotify/pair' : kind === 'psnme' ? '/api/ps/pair' : '/api/pair', { body: kind ? { for: kind } : {} });
  if (!$('pair-qr')) return;
  $('pair-qr').innerHTML = `<div class="qr">${p.qr}</div>`;
  $('setup-foot').innerHTML = noCamera(`${p.host}/${kind === 'psn' || kind === 'psnme' ? 'psn.html' : kind === 'spotify' ? 'spotify.html' : kind === 'tv' || kind === 'stremio' ? kind : 'connect.html'}`, p.pretty);
  const started = Date.now();
  const poll = async () => {
    if (!$('pair-qr')) return;
    try {
      const s = await api(`/api/pair/${p.code}/status`);
      if (s.state === 'working' && $('pair-state')) $('pair-state').textContent = s.message || 'Connecting…';
      if (s.state === 'done') return done(s.sourceName, s.where);
      if (s.state === 'expired' || Date.now() - started > 9.5 * 60e3) return pairInto(done, kind);
    } catch {}
    pairTimer = setTimeout(poll, 2000);
  };
  pairTimer = setTimeout(poll, 2000);
}

async function sourceAdded(name, where) {
  forgetHome();
  toast(`${name || 'Source'} added`);
  await reloadSession();
  if (where === 'tv') return goTo('#/tv/My%20streams'); // (a stream link is a channel: straight to it, in its group)
  if (where === 'stremio') return goTo('#/stremio');
  if (routeNow() === '#/' || routeNow() === '') route(); else goTo('#/');
}

const pairBody = (title, extra = '') => `<div class="sc-qr" id="pair-qr"><div class="qr qr-wait"></div></div>
  <div class="sc-body">
    <h1>${title}</h1>
    <p class="sc-lede">Scan with your phone.</p>
    ${providers()}
    ${waitLine('Waiting for your phone…', 'pair-state')}
    ${extra}
  </div>`;

// Shown when the server has no sources yet (signing in with Plex links Plex on
// its own, so this is mostly for Jellyfin or IPTV first).
export async function showWelcome() {
  chrome(false);
  setupPage(pairBody('Add your media', '<div id="car-warn"></div>'), {
    step: 1,
    foot: '',
  });
  $('setup-foot').insertAdjacentHTML('beforebegin', `<nav class="setup-links" aria-label="Other options"><a class="btn ghost" href="#/add/plex">Link Plex on this screen</a><button class="btn ghost" id="skip-setup">Skip for now</button></nav>`);
  $('skip-setup').onclick = skipSetup;
  pairInto(sourceAdded).catch(err => { if ($('pair-qr')) $('pair-qr').innerHTML = `<p class="err">${esc(err.message)}</p>`; });
  // Only speak up if this browser can't play.
  const bad = (await carChecks()).filter(c => !c.ok);
  if (bad.length && $('car-warn')) $('car-warn').innerHTML = `<p class="sc-badge warn">${bad.map(c => `${esc(c.label)}: ${esc(c.fix)}`).join('<br>')}</p>`;
}

// No library yet: start with YouTube (search works without signing in).
const hasMedia = () => sources().some(x => x.kind !== 'youtube');
export const ytSignedIn = () => sources().some(x => x.kind === 'youtube' && x.signedIn);
async function skipSetup() {
  try {
    if (!sources().some(x => x.kind === 'youtube')) { await api('/api/yt/enable', { body: {} }); await reloadSession(); }
    pref.set('skipWelcome', true);
    goTo('#/yt');
  } catch (err) { toast(err.message); }
}

// what: 'tv' when asked for from Live TV (the phone then opens on its form: a login, a playlist or a stream link), 'stremio'
// for a Stremio add-on by its link.
export async function showAdd(what) {
  await allSections().catch(() => {});
  chrome(false);
  const one = { tv: ['iptv', BRAND.iptv, 'Add Live TV', 'Scan with your phone.'], stremio: ['kind-stremio', BRAND.stremio, 'Add a Stremio add‑on', 'Scan with your phone and paste its manifest link.'] }[what];
  setupPage(one ? `<div class="sc-qr" id="pair-qr"><div class="qr qr-wait"></div></div>
    <div class="sc-body">
      <span class="ob-ico ${one[0]} big">${one[1]}</span>
      <h1>${one[2]}</h1>
      <p class="sc-lede">${one[3]}</p>
      ${waitLine('Waiting for your phone…', 'pair-state')}
    </div>` : pairBody('Add a source', '<a class="btn ghost" href="#/add/plex">Link Plex on this screen</a>'), { close: what === 'stremio' && sources().some(x => x.kind === 'stremio') ? '#/settings/source/stremio' : hasMedia() || what === 'stremio' ? '#/settings/sources' : '#/' });
  await pairInto(sourceAdded, one ? what : undefined);
}

// Spotify: each person signs in to their own account, on their phone.
export async function showSpotifyAdd() {
  await allSections().catch(() => {});
  chrome(false);
  setupPage(`<div class="sc-qr" id="pair-qr"><div class="qr qr-wait"></div></div>
    <div class="sc-body">
      <span class="ob-ico spotify big">${BRAND.spotify}</span>
      <h1>${signedOutBy('spotify') ? 'Spotify signed you out' : 'Add Spotify'}</h1>
      <p class="sc-lede">${signedOutBy('spotify') ? 'Scan with your phone to sign in again.' : 'Scan with your phone and sign in. Needs Spotify Premium.'}</p>
      ${waitLine('Waiting for your phone…', 'pair-state')}
    </div>`, { close: '#/settings/sources' });
  // Just after an update or restart Spotify is still being put in on the server: said, waited for, and the code shows by itself.
  for (let i = 0; ; i++) {
    try { await pairInto(sourceAdded, 'spotify'); if (i && $('pair-state')) $('pair-state').textContent = 'Waiting for your phone…'; return; }
    catch (err) {
      if (err.code !== 'NOT_READY' || i >= 100 || !$('pair-state')) throw err;
      $('pair-state').textContent = 'Recently updated. Please wait while Spotify loads.';
      await new Promise(r => setTimeout(r, 3000));
      if (!$('pair-state')) return;
    }
  }
}

export let linkTimer = null;
export async function showPlexLink() {
  chrome(false);
  clearTimeout(linkTimer);
  const opts = { back: hasMedia() ? '#/add' : '#/', step: hasMedia() ? null : 1, narrow: true };
  setupPage(`<div class="sc-body sc-center"><span class="ob-ico plex big">${BRAND.plex}</span><h1>Link Plex</h1>${waitLine('Getting a code…')}</div>`, opts);
  let pin;
  try { pin = await api('/api/plex/link', { body: {} }); } catch (err) { setupPage(`<div class="sc-body sc-center"><h1>Couldn’t reach Plex</h1><p class="err">${esc(err.message)}</p>${retryBtn()}</div>`, opts); return; }
  setupPage(`<div class="sc-body sc-center">
      <span class="ob-ico plex big">${BRAND.plex}</span>
      <h1>Link Plex</h1>
      <p class="sc-lede">Go to <b>plex.tv/link</b> and enter</p>
      <div class="big-tiles" role="img" aria-label="Code ${esc(pin.code)}">${[...String(pin.code)].map(c => `<span>${esc(c)}</span>`).join('')}</div>
      ${waitLine('Waiting for Plex…')}
    </div>`, opts);
  const started = Date.now();
  const poll = async () => {
    if (routeNow() !== '#/add/plex') return;
    try {
      const r = await api(`/api/plex/link/${pin.id}`);
      if (r.linked) return sourceAdded('Plex');
    } catch {}
    if (Date.now() - started > 14 * 60 * 1000) { showPlexLink(); return; }
    linkTimer = setTimeout(poll, 2500);
  };
  linkTimer = setTimeout(poll, 2500);
}

// ---- Choosing libraries -----------------------------------------------------------
// Nothing from a source shows until you tick its libraries. Unticked by default.

export async function showLibraries(sk, onboarding) {
  chrome(!onboarding, 'settings');
  backdrop(HELD);
  view.innerHTML = `<div class="settings"><div class="set-main"><div class="group">${'<div class="set-row who"><span class="grow"><span class="sk sk-line"></span></span></div>'.repeat(4)}</div></div></div>`;
  const r = await api(`/api/sources/${sk}/libraries`);
  if (onboarding && !r.libraries.length) {
    // Nothing to choose (e.g. an IPTV service with only live channels).
    await api(`/api/sources/${sk}/libraries`, { body: { shown: [] } });
    await reloadSession();
    return showHome();
  }
  const src = sources().find(x => x.id === sk) || {};
  const tile = src.kind === 'plex' ? ['plex', BRAND.plex] : src.kind === 'jellyfin' ? ['jf', BRAND.jellyfin] : ['iptv', BRAND.iptv];
  const icon = (t) => t === 'show' ? ICONS.show : t === 'music' ? MUSIC_ICON : ICONS.movie;
  view.innerHTML = `<div class="${onboarding ? 'setup libs-setup' : 'libs-page'}">
    ${onboarding ? `<div class="ob-glow" aria-hidden="true"></div>${stepBar(2)}` : `<a class="set-back" href="#/settings/sources">${BACK_SVG}Sources</a>`}
    <div class="libs-head fade-in"><h1>Choose what to show</h1><p class="libs-src"><span class="ob-ico ${tile[0]} sm">${tile[1]}</span>${esc(sourceName(sk))}</p></div>
    <form class="lib-card glass fade-in" id="libs">
      ${r.libraries.map(l => `<label class="lib-row"><span class="lib-ico">${icon(l.type)}</span>
        <span class="lib-name"><b>${esc(l.title)}</b><span>${l.type === 'show' ? 'TV shows' : l.type === 'music' ? 'Music' : 'Movies'}</span></span>
        <input type="checkbox" class="switch" value="${esc(l.key)}" ${onboarding || l.hidden ? '' : 'checked'}></label>`).join('')}
      ${onboarding ? '<button class="btn block" id="libs-save" type="submit" disabled>Pick at least one</button>' : ''}
    </form>
    <p class="libs-cap">${src.shared ? `${src.from ? `Shared by ${esc(src.from)}. ` : ''}Only libraries turned on show, under Shared with you. New ones start hidden.` : 'Only ticked libraries show. New ones start hidden.'}</p>
  </div>`;
  const boxes = [...view.querySelectorAll('#libs input[type=checkbox]')];
  const shown = () => boxes.filter(b => b.checked).map(b => b.value);
  // From Settings each switch is saved as it is turned (setting up, the button moves on). The last library can't be turned
  // off: something has to show (a friend's shared server may show none).
  if (!onboarding) {
    let saving = Promise.resolve();
    boxes.forEach(b => {
      b.onchange = () => {
        if (!shown().length && !src.shared) { b.checked = true; toast('Keep at least one library'); return; }
        const want = shown();
        saving = saving.then(async () => {
          try { forgetHome(); await api(`/api/sources/${sk}/libraries`, { body: { shown: want } }); await reloadSession(); }
          catch (err) { toast(err.message); }
        });
      };
    });
    return;
  }
  const update = () => {
    const n = boxes.filter(b => b.checked).length;
    $('libs-save').disabled = !n && !src.shared; // (a friend's server may have none shown)
    $('libs-save').textContent = n ? `Show ${n} ${n === 1 ? 'library' : 'libraries'}` : src.shared ? 'Show none' : 'Pick at least one';
  };
  boxes.forEach(b => { b.onchange = update; });
  update();
  $('libs').onsubmit = async (e) => {
    e.preventDefault();
    try {
      forgetHome(); await api(`/api/sources/${sk}/libraries`, { body: { shown: shown() } });
      await reloadSession();
      goTo('#/'); route();
    } catch (err) { toast(err.message); }
  };
}
