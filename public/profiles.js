// Select User: Plex Home profiles, a friend waiting to be let in, and the owner's
// requests from friends.
import { $, esc } from './util.js';
import { goTo, routeNow } from './util.js';
import { HELD, backdrop, chrome, gamesIndex, route, searchHint, start } from './app.js';
import { api, dropHome, reloadSession, session, toast, view } from './core.js';
import { showLogin, waitLine } from './setup.js';
import { avColor } from './settings.js';
import { closePlayer } from './playback.js';
import { gearSync } from './signedout.js';
import { connectCar } from './phones.js';
import { joinScreen } from './follow.js';
import { whoJoin } from './join.js';

// ---- Friends and Plex Home profiles -------------------------------------------------
// A friend of the owner (someone he shares his Plex server with) uses their own
// Plex and YouTube: no games, sources or owner settings (the server enforces it).
export function isFriend() { return !!session && session.role === 'friend'; }

// A Plex profile picture that won't load becomes the person's initial, in the same circle.
document.addEventListener('error', (e) => {
  const img = e.target;
  if (!(img instanceof HTMLImageElement) || !img.dataset.name) return;
  const span = document.createElement('span');
  span.className = img.className;
  span.style.background = avColor(img.dataset.name);
  span.textContent = (img.dataset.name.trim()[0] || '?').toUpperCase();
  span.setAttribute('aria-hidden', 'true');
  img.replaceWith(span);
}, true);

let friendTimer = null;
export function showFriendWait() {
  closePlayer();
  chrome(false);
  clearTimeout(friendTimer);
  const f = session.friend || {};
  const ended = f.state === 'ended' || f.state === 'declined', expired = f.state === 'expired';
  const pic = (src, name, cls) => src ? `<img class="fw-av ${cls}" src="${esc(src)}" alt="" data-name="${esc(name || '?')}">`
    : `<span class="fw-av ${cls}" data-bg="${avColor(name || '?')}">${esc((String(name || '?').trim()[0] || '?').toUpperCase())}</span>`;
  view.innerHTML = `<div class="center"><div class="panel glass fw fade-in" role="status" aria-live="polite">
    <div class="fw-pics" aria-hidden="true">${pic(f.thumb, f.name, '')}</div>
    <h1>${expired ? 'Plex signed you out' : ended ? 'You don’t have access to this TesFlix' : 'Waiting to be let in'}</h1>
    ${expired ? '<p class="muted">Sign in with Plex again to carry on. Your other sign-ins are kept.</p>' : ended ? '<p class="muted">Ask the server’s owner to invite you or share their Plex server with you, then sign in.</p>' : `<p class="muted">Ask the server’s owner to switch you on in TesFlix: Settings → Friends.</p>${waitLine('This screen carries on by itself.')}`}
    <button class="btn ${expired ? '' : 'ghost'}" id="fw-out">${expired ? 'Sign in again' : 'Sign out'}</button></div></div>`;
  $('fw-out').onclick = async () => { clearTimeout(friendTimer); await api('/api/logout', { body: {} }).catch(() => {}); showLogin(); };
  // Check every 5 s; redraw only when something changes (no flicker, nothing read out again).
  const check = async () => {
    const was = f.state;
    try { await reloadSession(); } catch { friendTimer = setTimeout(check, 5000); return; }
    if (!session.authed) return showLogin();
    if (session.friend && session.friend.state === 'on') { toast('You’re in'); return start(); }
    if (!session.friend || session.friend.state !== was) return showFriendWait();
    friendTimer = setTimeout(check, 5000);
  };
  if (!ended) friendTimer = setTimeout(check, 5000);
}

// The owner hears about a friend asking to be let in (checked every minute).
let requestsTimer = null;
export function watchRequests() {
  clearInterval(requestsTimer);
  if (isFriend()) return;
  requestsTimer = setInterval(async () => {
    if (document.hidden) return;
    try {
      const s = await (await fetch('/api/session', { credentials: 'same-origin' })).json();
      if (!s.authed) return;
      const was = session.friendRequests || 0;
      session.friendRequests = s.friendRequests || 0;
      session.friendAsking = s.friendAsking || [];
      if (session.friendRequests > was) toast('Someone asked to join', { label: 'Open', run: () => { goTo('#/settings/people'); } });
      gearSync(); // (the settings button names who: public/signedout.js)
    } catch {}
  }, 60e3);
}

export let profiles = [];
export async function loadProfiles() {
  try { profiles = (await api('/api/profiles')).profiles || []; } catch { profiles = []; }
  renderWhoBtn();
}
const currentProfile = () => {
  const id = session.profile && session.profile.id;
  return profiles.find(p => id ? p.uuid === id : p.admin) || null;
};
/** A profile's round picture ({thumb, title}), or its initial on its colour. (A service's own profiles too: svcwho.js.) */
export const whoPic = (p, cls) => p && p.thumb ? `<img class="${cls}" src="${esc(p.thumb)}" alt="" data-name="${esc(p.title || '?')}">`
  : `<span class="${cls}" data-bg="${avColor((p && p.title) || '?')}">${esc(((p && p.title) || '?').trim()[0].toUpperCase())}</span>`;
export function renderWhoBtn() {
  const b = $('who-btn');
  if (!b) return;
  const p = currentProfile();
  // Only on Home (and the picker itself): it's who is watching, not something to change from a video page. Settings has it too.
  b.hidden = profiles.length < 2 || b.dataset.home !== '1';
  if (!b.hidden) { b.innerHTML = whoPic(p, 'who-btn-av'); b.setAttribute('aria-label', `${p ? p.title : 'Profile'}: switch profile`); }
}
/** Settings' first row: who is watching, and the way to switch (empty with one profile). */
export const whoRow = () => {
  const p = currentProfile();
  return profiles.length < 2 ? '' : `<a href="#/who" class="set-who"><span class="set-ico set-who-av">${whoPic(p, 'who-btn-av')}</span><span class="set-who-t"><b>${esc(p ? p.title : 'Select User')}</b><small>Switch profile</small></span></a>`;
};
export const LOCK_SVG = '<span class="who-lock" aria-hidden="true"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="11" width="14" height="9.5" rx="2"></rect><path d="M8.5 11V8a3.5 3.5 0 0 1 7 0v3"></path></svg></span>';

// Until a user is picked no page of the account opens (app.js route). `joinAfter`: the screen to join once one is.
let picking = false, wanted = '', joinAfter = '';
const PICKED = 'tesflix.picked';
export const mustPick = () => picking;
export const pickFirst = () => { picking = true; };
export const joinAfterPick = (id) => { joinAfter = id; };
/** Picked just now, before the reload that joining does: not asked again after it. */
export function justPicked() {
  try { const at = Number(sessionStorage.getItem(PICKED)) || 0; sessionStorage.removeItem(PICKED); return Date.now() - at < 30e3; } catch { return false; }
}

export async function showWho(first = false) {
  if (picking) { first = true; if (/^#\/play\//.test(routeNow())) wanted = routeNow(); } // (kept watching on its own after joining: played once a user is picked)
  closePlayer();
  chrome(!first, 'who');
  backdrop(HELD);
  if (!profiles.length) await loadProfiles();
  const cur = currentProfile();
  view.innerHTML = `<div class="whos${first ? ' first' : ''} fade-in"><h1>Select User</h1>
    <ul class="who-list">${profiles.map(p => `<li><button class="who-p${cur && p.uuid === cur.uuid ? ' on' : ''}" data-id="${esc(p.uuid)}" data-pin="${p.protected ? '1' : ''}" aria-label="${esc(p.title)}${p.protected ? ', needs a PIN' : ''}">
      <span class="who-pic">${whoPic(p, 'who-av')}${p.protected ? LOCK_SVG : ''}</span><span class="who-name">${esc(p.title)}</span></button></li>`).join('')}</ul>
    ${first && !profiles.some(p => p.protected) ? '<button class="btn who-join" id="who-join" type="button" hidden></button>' : ''}
    <label class="who-ask">Ask each time TesFlix opens<input type="checkbox" class="switch" id="who-ask" ${session.profile && session.profile.ask ? 'checked' : ''}></label></div>`;
  $('who-ask').onchange = (e) => {
    const ask = e.target.checked;
    api('/api/profiles/ask', { body: { ask } }).then(() => { if (session.profile) session.profile.ask = ask; })
      .catch(err => { e.target.checked = !ask; toast(err.message); });
  };
  whoJoin();
  view.querySelectorAll('.who-p').forEach(b => { b.onclick = () => b.dataset.pin ? pinPad(b.dataset.id) : pickProfile(b.dataset.id).catch(err => toast(err.message)); });
}

async function pickProfile(id, pin) {
  await api('/api/profiles/switch', { body: { id, pin } });
  dropHome();
  await reloadSession();
  renderWhoBtn();
  picking = false;
  connectCar();
  const id_ = joinAfter; joinAfter = '';
  if (id_) { try { sessionStorage.setItem(PICKED, String(Date.now())); } catch {} if (await joinScreen(id_)) return; justPicked(); }
  const first = !requestsTimer && !isFriend();
  searchHint();
  gamesIndex();
  if (routeNow() === '#/' || routeNow() === '' || (wanted && wanted === routeNow())) route(); else goTo('#/');
  wanted = '';
  if (first) watchRequests();
}

/** The keypad's keys (a service's PIN uses it too: svcwho.js). */
export const PIN_KEYS = `<div class="pin-keys">${['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'del'].map(k => k === '' ? '<span></span>'
  : `<button type="button" class="pin-key${k === 'del' ? ' del' : ''}" data-k="${k}" aria-label="${k === 'del' ? 'Delete' : k}">${k === 'del' ? '⌫' : k}</button>`).join('')}</div>`;

// A profile's Plex PIN: four digits on a keypad (Plex checks it).
function pinPad(id) {
  const p = profiles.find(x => x.uuid === id);
  if (!p) return;
  let pin = '';
  const sheet = document.createElement('div');
  sheet.className = 'sheet pin-sheet';
  sheet.innerHTML = `<div class="sheet-card compact glass pin-card" role="dialog" aria-modal="true" aria-labelledby="pin-t">
    ${whoPic(p, 'pin-av')}<h2 id="pin-t">${esc(p.title)}’s PIN</h2>
    <div class="pin-dots">${'<span></span>'.repeat(4)}</div>
    <p class="pin-msg" id="pin-msg" role="alert"></p>
    ${PIN_KEYS}</div>`;
  document.body.appendChild(sheet);
  const dots = sheet.querySelectorAll('.pin-dots span');
  const draw = () => dots.forEach((d, i) => d.classList.toggle('on', i < pin.length));
  const close = () => { sheet.remove(); document.removeEventListener('keydown', onKey); };
  let checking = false;
  const press = async (k) => {
    if (checking) return; // (the four sent are being checked)
    if (k === 'del') { pin = pin.slice(0, -1); draw(); return; }
    if (pin.length >= 4) return;
    if (!pin) sheet.querySelector('.pin-msg').textContent = '';
    pin += k; draw();
    if (pin.length < 4) return;
    checking = true;
    try { await pickProfile(id, pin); close(); }
    catch (err) {
      pin = ''; draw(); // (emptied at once: a key pressed during the shake starts a new PIN, never one mixed with the wrong one)
      sheet.querySelector('.pin-dots').classList.add('shake', 'wrong');
      sheet.querySelector('.pin-msg').textContent = err.code === 'PIN' ? 'Wrong PIN' : '';
      setTimeout(() => sheet.querySelector('.pin-dots').classList.remove('shake', 'wrong'), 600);
      if (err.code !== 'PIN') toast(err.message);
    } finally { checking = false; }
  };
  const onKey = (e) => { if (e.key === 'Escape') close(); else if (/^\d$/.test(e.key)) press(e.key); else if (e.key === 'Backspace') press('del'); };
  document.addEventListener('keydown', onKey);
  sheet.addEventListener('click', (e) => { const b = e.target.closest('.pin-key'); if (b) press(b.dataset.k); else if (e.target === sheet) close(); });
}
