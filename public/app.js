// TesFlix car UI: sign-in and first-run setup, sources (Plex, Jellyfin, IPTV),
// library, search, Live TV, the player, settings, and phones as remotes.
import { initNav } from './nav.js';
import { CHOOSE, goTo, routeNow, startRoutes } from './util.js';
import { chooseEnded, guestMay, guestService, showGuestGames, showGuestService, startGuest } from './guest.js';
import { SERVICES, isLibraryKind, isWeb, serviceOf, signInAt } from './services.js';
import { placeNews } from './news.js';
import { infoSync, infoTipAway, infoTipVisit } from './info.js';
import { askFirst, joinSync } from './join.js';
import { showGfn, showGfnPlay } from './gfn.js';
import { closeNetflix, prefetchNetflix, showNetflix, searchNetflix } from './netflix.js';
import { closeWeb, searchWeb, showWeb } from './web.js';
import { closeYtv, showYtv } from './youtubetv.js';
import { closePrime, searchPrime, showPrime } from './prime.js';
import { closeAppleTv, searchAppleTv, showAppleTv } from './appletv.js';
import { $, esc, enc, drawFsBtn, fsCan, fsToggle, isTesla, onFsChange, onPhone, onPhoneChange, pressMedia } from './util.js';
import { allSections, api, forgetHome, hooks, liveSources, pref, prefs, refreshing, reloadSession, sectionCache, session, sized, smooth, sourceName, sources, toast, view } from './core.js';
import { BRAND, ICONS, isMark, logo } from './icons.js';
import { itemHref, playHref } from './cards.js';
import { logoAttrs, tileClass } from './pics.js';
import { linkTimer, pairTimer, showAdd, showLibraries, showLogin, showPlexLink, signinTimer, showSpotifyAdd } from './setup.js';
import { showHome } from './home.js';
import { showCollection, showMovie, showSearch, showSection, showShow, stopWatchingEnd } from './library.js';
import { MUSIC_ICON, closeNowPlaying, showAlbum, showArtist, showMpl, showPod } from './music.js';
import { showYouTube, showYtChannel, showYtSignin, ytTimer } from './youtube.js';
import { showTwitch, showTwitchSignin } from './twitch.js';
import { showStremio, showStremioSignin } from './stremio.js';
import { showXbox } from './xbox.js';
import { showPsn } from './playstation.js';
import { showTv, tvTimer } from './livetv.js';
import { showGroups, showSettings } from './settings.js';
import { isFriend, loadProfiles, mustPick, profiles, renderWhoBtn, justPicked, pickFirst, showFriendWait, showWho, watchRequests } from './profiles.js';
import { carId, closeSheet, connectCar, gameNear, isRear, phoneTipAway, phoneTipVisit, publishState } from './phones.js';
import { stepAside as followStepAside } from './follow.js';
import { gearSync, gearTipAway, gearTipVisit } from './signedout.js';
import { closePlayer, current, minimizePlayer, nudgeVolume, openPlayer, player, report, scrubBy, scrubEnd, wirePlayer } from './playback.js';
import { multiCommand, showMulti } from './multiview.js';
import { initPull, pullRefresh } from './pullrefresh.js';
import { innerPage, samePage } from './wayback.js';
import { closeGame, game, gameMenuBack, inPip, openGame, showGameLib, showGames, showPcAdd, showPsAdd, warmGameArt } from './games.js';
// What the shared core asks of the other parts (it loads first, so it can't import them).
Object.assign(hooks, { carId: () => carId, signedOut: showLogin, friendWaiting: showFriendWait, homeChanged: () => showHome(true), chooseEnded });

// ---- Dock: at most four tabs, by kind ----------------------------------------------
// Home, Watch, Music, Games. Every app (a library, YouTube, Live TV, Spotify) belongs to a
// kind and sits on that kind's shelf, so the dock stays the same size however many there are.
// A kind with one app is a plain tab; with more, the tab raises its shelf (nothing loads until
// you pick): a second row the size of the dock, each app's icon and name. Up to three apps can be pinned after the
// tabs: hold a shelf tile to pin it, hold a pin to remove it (or Settings → Display). Pins are
// kept on the server for each person; the last app used is kept on this car.
// On a phone (the owner's choice from the phone mockups, 2026-12-12) the dock is a bar of one style, icon over name; a
// kind's shelf is a sheet from the bottom, its apps two to a row; and the pins take one more place in the bar: none
// without pins, the pin itself with one, "Pinned" with two or three, which raises them as a short column (the fan).
const KIND_NAME = { watch: 'Watch', music: 'Music' };
const kindIcon = (t) => t === 'show' ? ICONS.show : t === 'music' ? MUSIC_ICON : ICONS.movie;
const WATCH_ICON = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="3"></rect><path d="M10.5 9.5v5l4.2-2.5z" fill="currentColor"></path></svg>';
const UP_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 15l6-6 6 6"></path></svg>';
const PINNED_ICON = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><rect x="8" y="3" width="12" height="12" rx="3"></rect><path d="M5 7.5v9A3.5 3.5 0 0 0 8.5 20h9"></path></svg>';
// The word for the dock where it is said (a toast): on a phone it is the bar at the foot of the screen.
const dockWord = () => (onPhone() ? 'bar' : 'dock');
// A shelf has two groups: "Your libraries", the libraries of a source whose service says shelf: 'libraries' (services.js:
// a Plex or Jellyfin server), in their own order; then everything else, A to Z, each as its own logo (icons.js LOGOS).
// Places never move between visits.
const isLibrary = (a) => !!a.sk && isLibraryKind((sources().find(x => x.id === a.sk) || {}).kind);
// A library on a Plex server a friend shares (lib/sources.js: `shared`) sits in a group of its own, under the person's own.
const isShared = (a) => !!a.sk && !!(sources().find(x => x.id === a.sk) || {}).shared;
// A library wears its source's mark (Plex's, Jellyfin's), else the plain icon of its kind.
const sourceMark = (kind) => (kind === 'plex' || kind === 'jellyfin' ? BRAND[kind] : kind === 'plexlive' ? BRAND.plex : ''); // (Plex Channels: Plex's mark)
export const MAX_PINS = 3;
/** Every app this person has: [{id, sk, kind, name, small, href, icon}] (sk: the source of a library). The id is what chrome() is told is current. */
export function dockApps() {
  const out = [], titles = {}, kindOf = {}, shared = new Set();
  for (const x of sources()) { kindOf[x.id] = x.kind; if (x.shared) shared.add(x.id); }
  // (Two libraries of one name are told apart by their source's mark; its name is written under only where the mark can't: two of one kind of source, or a source with no mark.)
  const same = (s) => `${s.title}|${isLibraryKind(kindOf[s.sk]) && sourceMark(kindOf[s.sk]) ? kindOf[s.sk] : ''}`;
  for (const s of sectionCache || []) titles[same(s)] = (titles[same(s)] || 0) + 1;
  for (const s of sectionCache || []) {
    const k = kindOf[s.sk];
    out.push({ id: `${s.sk}/${s.key}`, sk: s.sk, kind: s.type === 'music' ? 'music' : 'watch', name: s.title, small: shared.has(s.sk) || titles[same(s)] > 1 ? s.source : '', // (a friend's library: whose server it is, always)
      href: `#/lib/${s.sk}/${enc(s.key)}`, icon: (isLibraryKind(k) ? sourceMark(k) : logo(k)) || kindIcon(s.type) });
  }
  const svc = (id, name, href, key) => out.push({ id, kind: 'watch', name, small: '', href, icon: logo(key || id) || ICONS[key || id] || ICONS.tv });
  if (sources().some(x => x.kind === 'youtube')) svc('yt', 'YouTube', '#/yt', 'youtube');
  if (sources().some(x => x.kind === 'twitch')) svc('twitch', 'Twitch', '#/twitch');
  if (sources().some(x => x.kind === 'stremio')) svc('stremio', 'Stremio', '#/stremio');
  if (session.ytv) svc('ytv', 'YouTube TV', '#/ytv');
  if (session.netflix) svc('netflix', 'Netflix', '#/netflix');
  if (session.prime) svc('prime', 'Prime Video', '#/prime');
  if (session.appletv) svc('appletv', 'Apple TV', '#/appletv');
  for (const v of SERVICES) if (v.web && session[v.id]) svc(v.id, v.name, `#/w/${v.id}`);
  // Live TV (a service: it has no logo of its own, so its icon and name): its source's mark when all of it comes from
  // Plex or all from Jellyfin, else the plain icon (a provider's).
  const live = new Set(liveSources().map(x => x.kind));
  if (live.size) out.push({ id: 'tv', kind: 'watch', name: 'Live TV', small: '', href: '#/tv', icon: (live.size === 1 && sourceMark([...live][0])) || ICONS.liveTv });
  // A service that ended this person's sign-in (lib/notices.js on the server) keeps its place: they find out where they
  // go to use it, the tile says Sign in (in amber), and opens its sign-in, which says why.
  for (const n of session.notices || []) {
    const v = serviceOf(n.id);
    if (!v || v.type === 'games' || !v.add.go || out.some(a => a.id === v.id || a.id.startsWith(`${v.id}/`))) continue;
    out.push({ id: v.id, kind: v.type === 'music' ? 'music' : 'watch', name: v.name, small: 'Sign in', out: true, href: signInAt(v.id), icon: logo(v.id) || sourceMark(v.id) || ICONS[v.id] || kindIcon(v.type === 'music' ? 'music' : 'movie') });
  }
  return out;
}
// A logo's two numbers (icons.js LOGOS) become CSS variables here: the page's security policy allows no inline styles in
// markup. Only writes, so drawing a shelf or the dock costs no extra layout.
function sizeMarks(root) {
  for (const s of root.querySelectorAll('svg.mark[data-f]')) {
    const vb = s.viewBox.baseVal;
    s.style.setProperty('--f', s.dataset.f);
    s.style.setProperty('--mid', s.dataset.mid);
    if (vb && vb.height) s.style.setProperty('--ar', String(vb.width / vb.height));
  }
}
export const pins = () => (Array.isArray(session.pins) ? session.pins : []);
const lastApp = () => pref.get('lastApp', {}) || {};
// The app a kind's tab stands for: the one last used there, else the first.
const leadApp = (list, kind) => list.find(a => a.id === lastApp()[kind]) || list[0];

/** Pin or unpin an app for this person (the server keeps it, and tells their other cars). */
export async function togglePin(id) {
  if (CHOOSE) return false; // (a guest's dock is the vehicle's, to use as it is)
  const app = dockApps().find(a => a.id === id), had = pins().includes(id);
  if (!had && pins().length >= MAX_PINS) { toast(`Three pinned. Hold one in the ${dockWord()} to remove it.`); return false; }
  try {
    const r = await api('/api/pins', { body: { pins: had ? pins().filter(x => x !== id) : [...pins(), id] } });
    session.pins = r.pins;
  } catch (err) { toast(err.message); return false; }
  toast(had ? `Removed ${app ? app.name : 'it'} from the ${dockWord()}` : `Pinned ${app ? app.name : 'it'}`);
  closeShelf();
  closeFan();
  chrome(!$('bar').hidden, chromeActive);
  return true;
}

let shelfKind = null, shelfAt = 0;
// (On a phone the shelf is a sheet over a dimmed page: the dim takes the tap that closes it, so nothing under it is pressed.)
const scrim = (on) => { $('shelf-scrim').hidden = !on; $('shelf-scrim').classList.toggle('open', on); };
function openShelf(kind, tab) {
  closeFan();
  const el = $('shelf'), list = dockApps().filter(a => a.kind === kind), phone = onPhone();
  shelfKind = kind; shelfAt = Date.now();
  // The person's own libraries in their order, then those friends share, then the services A to Z (Watch and Music alike).
  const libs = list.filter(a => isLibrary(a) && !isShared(a)), sharedLibs = list.filter(a => isLibrary(a) && isShared(a)), stream = list.filter(a => !isLibrary(a)).sort((a, b) => String(a.name || a.id).localeCompare(String(b.name || b.id), undefined, { sensitivity: 'base' }));
  const groups = [['Your libraries', libs], ['Shared with you', sharedLibs], ['Streaming services', stream]].filter(([, arr]) => arr.length);
  // A logo says the service's name itself: its name is there for screen readers only. A library is its mark and its name.
  // (The app whose page this is is marked: on a phone's sheet it is lit.)
  const tileOf = (a) => {
    const mark = isMark(a.icon), small = a.small ? `<small>${esc(a.small)}</small>` : '', on = a.id === chromeActive;
    return `<a class="shelf-tile${mark ? ' has-mark' : ''}${a.out ? ' out' : ''}${pins().includes(a.id) ? ' pinned' : ''}${on ? ' on' : ''}" href="${a.href}" data-app="${esc(a.id)}" draggable="false" aria-label="${esc(a.name)}"${on ? ' aria-current="page"' : ''}>${a.icon}${mark ? `<b class="sr-only">${esc(a.name)}</b>${small}` : `<span class="lbl"><b>${esc(a.name)}</b>${small}</span>`}</a>`;
  };
  const tiles = (arr) => `<div class="shelf-tiles">${arr.map(tileOf).join('')}</div>`;
  // A second row of the dock: four to a row (a dot marks a pinned one); past three rows a group scrolls. A phone's sheet
  // has a handle and the kind's name over it (style.css shows them only there).
  el.innerHTML = `<div class="shelf-head"><div class="shelf-grab" aria-hidden="true"></div><h2>${KIND_NAME[kind]}</h2></div>${groups.length > 1 ? groups.map(([name, arr]) => `<div class="shelf-sec">${name}</div>${tiles(arr)}`).join('') : tiles([...libs, ...sharedLibs, ...stream])}`;
  sizeMarks(el);
  el.hidden = false;
  el.style.transform = '';
  if (phone) { el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', KIND_NAME[kind]); el.style.left = ''; el.scrollTop = 0; scrim(true); }
  else {
    el.removeAttribute('role'); el.removeAttribute('aria-label');
    // Four in a row; fewer columns if that is wider than the screen (a narrow screen has one sideways row a group: style.css).
    let cols = Math.min(4, Math.max(libs.length, sharedLibs.length, stream.length));
    el.style.setProperty('--cols', String(cols));
    while (cols > 1 && el.offsetWidth > innerWidth - 32) el.style.setProperty('--cols', String(--cols));
    const r = tab.getBoundingClientRect(), w = el.offsetWidth;
    el.style.left = `${Math.min(innerWidth - w / 2 - 16, Math.max(w / 2 + 16, r.left + r.width / 2))}px`;
  }
  requestAnimationFrame(() => el.classList.add('open'));
  $('dock').querySelectorAll('[data-kind]').forEach(a => { a.classList.toggle('shelf-open', a.dataset.kind === kind); a.setAttribute('aria-expanded', String(a.dataset.kind === kind)); });
}
function closeShelf() {
  if (!shelfKind) return;
  shelfKind = null;
  $('shelf').classList.remove('open');
  $('shelf').style.transform = '';
  $('dock').querySelectorAll('[data-kind]').forEach(a => { a.classList.remove('shelf-open'); a.setAttribute('aria-expanded', 'false'); });
  if (!fanOpen) scrim(false);
  setTimeout(() => { if (!shelfKind) $('shelf').hidden = true; }, 250);
}
// A phone's sheet goes down with the finger from its handle, and closes past 80 px (as the mockup's: back up if less).
{
  let y0 = null;
  const head = (e) => onPhone() && shelfKind && e.target.closest && e.target.closest('#shelf .shelf-head');
  $('shelf').addEventListener('pointerdown', (e) => { if (!head(e)) return; y0 = e.clientY; $('shelf').classList.add('dragging'); try { $('shelf').setPointerCapture(e.pointerId); } catch {} });
  $('shelf').addEventListener('pointermove', (e) => { if (y0 !== null) $('shelf').style.transform = `translateY(${Math.max(0, e.clientY - y0)}px)`; });
  const end = (e) => { if (y0 === null) return; const dy = e.clientY - y0; y0 = null; $('shelf').classList.remove('dragging'); if (dy > 80) closeShelf(); else $('shelf').style.transform = ''; };
  $('shelf').addEventListener('pointerup', end); $('shelf').addEventListener('pointercancel', end);
}

// The pins' fan (a phone with two or three pins): the "Pinned" place in the bar raises them as a short column of pills,
// each the service's own mark (sized as the dock's: sizeMarks) or its icon and name.
let fanOpen = false;
function openFan(btn) {
  closeShelf();
  const apps = dockApps(), list = pins().map(id => apps.find(a => a.id === id)).filter(Boolean);
  const el = $('fan');
  el.innerHTML = list.map(a => `<a class="fan-pill${a.id === chromeActive ? ' on' : ''}" role="menuitem" href="${a.href}" data-app="${esc(a.id)}" draggable="false" aria-label="${esc(a.name)}, pinned"${a.id === chromeActive ? ' aria-current="page"' : ''}>${a.icon}<span class="${isMark(a.icon) ? 'sr-only' : 'fan-name'}">${esc(a.name)}</span></a>`).join('');
  sizeMarks(el);
  el.hidden = false;
  fanOpen = true;
  scrim(true);
  btn.setAttribute('aria-expanded', 'true');
  requestAnimationFrame(() => el.classList.add('open'));
}
function closeFan() {
  if (!fanOpen) return;
  fanOpen = false;
  $('fan').classList.remove('open');
  const b = $('dock').querySelector('.dock-fan');
  if (b) b.setAttribute('aria-expanded', 'false');
  if (!shelfKind) scrim(false);
  setTimeout(() => { if (!fanOpen) $('fan').hidden = true; }, 250);
}
// Holding a shelf tile pins it, holding a pin removes it (in the dock, or in the fan); the tap that ends the hold does nothing.
const HOLDS = '#shelf .shelf-tile, #dock .dock-pin, #fan .fan-pill';
let holdTimer = 0, held = false, holdAt = null;
document.addEventListener('pointerdown', (e) => {
  clearTimeout(holdTimer); held = false;
  const t = e.target.closest && e.target.closest(HOLDS);
  if (!t) return;
  holdAt = { x: e.clientX, y: e.clientY };
  holdTimer = setTimeout(() => { held = true; togglePin(t.dataset.app); }, 550);
}, true);
document.addEventListener('pointermove', (e) => { if (holdAt && Math.hypot(e.clientX - holdAt.x, e.clientY - holdAt.y) > 12) { clearTimeout(holdTimer); holdAt = null; } }, true);
for (const ev of ['pointerup', 'pointercancel']) document.addEventListener(ev, () => { clearTimeout(holdTimer); holdAt = null; }, true);
// (Wherever that tap lands: the sheet or the fan has closed under the finger by then, and what was under it isn't pressed.)
document.addEventListener('click', (e) => { if (held) { held = false; e.preventDefault(); e.stopPropagation(); } }, true);
document.addEventListener('contextmenu', (e) => { if (e.target.closest && e.target.closest(HOLDS)) e.preventDefault(); });

$('dock').addEventListener('click', (e) => {
  const fan = e.target.closest('.dock-fan');
  if (fan) { e.preventDefault(); if (fanOpen) closeFan(); else openFan(fan); return; }
  const tab = e.target.closest('a[data-kind]');
  if (!tab) return;
  e.preventDefault();
  if (shelfKind === tab.dataset.kind) return closeShelf();
  openShelf(tab.dataset.kind, tab);
});
// A press anywhere else closes them (on a phone the dim area is pressed, and closes them itself: the press goes no further).
document.addEventListener('pointerdown', (e) => { if (e.target.closest('#shelf, #dock, #fan, #shelf-scrim')) return; closeShelf(); closeFan(); }, true);
$('shelf-scrim').addEventListener('click', (e) => { e.preventDefault(); closeShelf(); closeFan(); });
$('shelf').addEventListener('click', (e) => { if (e.target.closest('.shelf-tile')) closeShelf(); });
$('fan').addEventListener('click', (e) => { if (e.target.closest('.fan-pill')) closeFan(); });
addEventListener('keydown', (e) => { if (e.key === 'Escape' && (shelfKind || fanOpen)) { closeShelf(); closeFan(); } });
window.addEventListener('scroll', () => { if (shelfKind && !onPhone() && Date.now() - shelfAt > 700) closeShelf(); }, { passive: true });
// (Turned from a phone's width to a wider one, or back: what is open was drawn for the other, so it closes.)
onPhoneChange(() => { closeShelf(); closeFan(); });

// Header + floating tab bar.
let chromeActive = 'home'; // the dock tab last shown as current, to redraw the dock in place
let dockWaiting = null;
// Tabs and pins too wide for the screen: each icon goes over its name (style.css .dock.snug), so none is cut off.
function fitDock() {
  const d = $('dock');
  d.classList.remove('snug');
  if (!d.hidden && !onPhone() && d.scrollWidth > d.clientWidth + 1) d.classList.add('snug');
}
addEventListener('resize', fitDock);
if (document.fonts) document.fonts.ready.then(fitDock);
export function chrome(show, active) {
  if (show && active === '' && titleBack) active = titleBack.app; // (a title: its app stays the current one in the dock)
  if (show && active !== undefined) chromeActive = active;
  $('bar').classList.toggle('titled', !!titleBack);
  $('back-btn').hidden = !titleBack;
  if (titleBack) { $('back-btn').setAttribute('href', titleBack.hash); $('back-name').textContent = titleBack.name; $('back-btn').setAttribute('aria-label', `Back to ${titleBack.name}`); }
  $('bar').hidden = !show;
  $('dock').hidden = !show || !sources().length;
  if (!show) return;
  // A page that doesn't wait for the libraries (Games, opened directly): the dock is drawn again once they're known, or Music and the library tiles would be missing.
  if (!sectionCache && sources().length && !dockWaiting) dockWaiting = allSections().catch(() => {}).then(() => { dockWaiting = null; if (sectionCache && !$('dock').hidden) chrome(!$('bar').hidden, chromeActive); });
  const apps = dockApps(), now = apps.find(a => a.id === active), pinned = pins().map(id => apps.find(a => a.id === id)).filter(Boolean); // (a pin for an app that's gone waits unseen)
  if (now && lastApp()[now.kind] !== now.id) pref.set('lastApp', { ...lastApp(), [now.kind]: now.id });
  const nowPinned = !!now && pinned.includes(now);
  const cur = (on) => on ? ' aria-current="page"' : '';
  // (Each name in a span of its own: a phone's bar puts it under the icon, and ends one too long for its place in "…".)
  const tabs = [`<a href="#/" class="${active === 'home' ? 'on' : ''}"${cur(active === 'home')}>${ICONS.home}<span class="dl">Home</span></a>`];
  for (const kind of ['watch', 'music']) {
    const list = apps.filter(a => a.kind === kind);
    if (!list.length) continue;
    const on = !!now && now.kind === kind && !nowPinned, icon = kind === 'watch' ? WATCH_ICON : MUSIC_ICON;
    if (list.length === 1) tabs.push(`<a href="${list[0].href}" class="${on ? 'on' : ''}"${cur(on)}>${icon}<span class="dl">${KIND_NAME[kind]}</span></a>`);
    else tabs.push(`<a href="${leadApp(list, kind).href}" data-kind="${kind}" class="${on ? 'on' : ''}${shelfKind === kind ? ' shelf-open' : ''}"${cur(on)} aria-haspopup="true" aria-expanded="${shelfKind === kind}">${icon}<span class="dl">${KIND_NAME[kind]}</span><span class="dock-up">${UP_SVG}</span></a>`);
  }
  if (CHOOSE ? session.games : !isFriend() || session.xbox || session.gfn || session.psn) tabs.push(`<a href="#/games" class="${active === 'games' ? 'on' : ''}"${cur(active === 'games')}>${ICONS.games}<span class="dl">Games</span></a>`); // a friend has Games once they've signed in to
  if (session.browser) tabs.push(`<a href="/browse">${ICONS.globe}<span class="dl">Browser</span></a>`); // (the browser on the server: a page of its own, its ✕ back here) a cloud game service of their own
  if (pinned.length) tabs.push('<span class="dock-sep"></span>', ...pinned.map(a => `<a href="${a.href}" class="dock-pin${a === now ? ' on' : ''}" data-app="${esc(a.id)}" draggable="false" aria-label="${esc(a.name)}, pinned"${cur(a === now)}>${a.icon}<span class="pin-name${isMark(a.icon) ? ' sr-only' : ''}">${esc(a.name)}</span></a>`));
  // Two or three pins: a phone's bar has "Pinned" in their place, which raises them (the fan); wider screens never show it.
  if (pinned.length > 1) tabs.push(`<button class="dock-fan${nowPinned ? ' on' : ''}" type="button" aria-haspopup="menu" aria-controls="fan" aria-expanded="${fanOpen}">${PINNED_ICON}<span class="dl">Pinned</span></button>`);
  if (fanOpen && pinned.length < 2) closeFan();
  $('dock').innerHTML = tabs.join('');
  $('dock').classList.toggle('fanned', pinned.length > 1);
  sizeMarks($('dock'));
  fitDock();
  // The page's name, in the header's row on a phone (style.css shows it only there): the app's, else the tab's.
  $('bar-name').textContent = now ? now.name : ({ home: 'Home', games: 'Games', settings: 'Settings', music: 'Music' })[active] || '';
  $('settings-btn').classList.toggle('on', active === 'settings');
  gearSync(); // (what waits in Settings: a tip out of the gear names it, public/signedout.js)
  infoSync(); // (what is new, a screen following: the info (i) button, public/info.js)
  joinSync(!!show && chromeActive === 'home'); // (another screen is on: the Join button, public/join.js)
  $('who-btn').dataset.home = active === 'home' || active === 'who' ? '1' : '';
  renderWhoBtn();
}

export let lastArt = pref.get('lastArt', null); // (kept on the car, so a page opened directly has it too)
// The last picture Home's billboard showed: the glow of a page with no picture of its own, opened with no page before it.
export function rememberArt(url) { if (url !== lastArt) pref.set('lastArt', url); lastArt = url; }
/** backdrop(HELD): the page has no picture of its own, so the glow stays as the page before left it (Settings opened
 *  from a film keeps the film's, 2026-12-21). It used to go back to Home's first title, which tinted every such page. */
export const HELD = Symbol('held');
// The glow behind the page: a big blurred copy of a picture (style.css .backdrop); none for a falsy url. A new picture
// fades in over the one showing once it has come, never a blank between them.
export function backdrop(url) {
  const b = $('backdrop'), [x, y] = b.children;
  if (url === HELD) { if (!b.hidden && b.dataset.src) return; url = lastArt; }
  if (!url) { b.hidden = true; b.dataset.src = ''; x.classList.remove('on'); y.classList.remove('on'); return; }
  const src = url.startsWith('/') ? sized(url, 480, 270) : url; // our image proxy, or art straight from its store (Steam)
  if (b.dataset.src === src && !b.hidden) return;
  b.dataset.src = src;
  b.hidden = false;
  const old = x.classList.contains('on') ? x : y.classList.contains('on') ? y : null, img = old === x ? y : x;
  const show = () => { if (b.dataset.src !== src) return; img.classList.add('on'); if (old && old.getAttribute('src') !== src) old.classList.remove('on'); };
  if (old && old.getAttribute('src') === src) { img.classList.remove('on'); return; } // (back to the one still showing)
  img.onload = show;
  if (img.getAttribute('src') === src && img.complete) show(); else img.src = src;
}

export function message(title, text, buttons = '') {
  view.innerHTML = `<div class="center"><div class="panel glass"><h1>${esc(title)}</h1><p class="muted">${esc(text)}</p>${buttons}</div></div>`;
}
export const retryBtn = () => `<button class="btn block" data-reload>Try again</button>`;
export const codeTiles = (pretty) => `<span class="code-tiles" aria-label="${esc(pretty)}">${[...pretty].map(c => c === '-' ? '<span class="gap"></span>' : `<span>${esc(c)}</span>`).join('')}</span>`;

// ---- Routing ----------------------------------------------------------------------

// Settings changed somewhere (this screen, another car, a phone): reload what TesFlix knows,
// redraw the dock, and redraw the page if it shows settings or lists. Never while something
// plays, a game is open or someone is typing.
let settingsRefresh = null;
export function settingsChangedElsewhere() {
  if (settingsRefresh) return;
  settingsRefresh = (async () => {
    try {
      forgetHome();
      await reloadSession();
      if (!session.authed) return;
      await allSections().catch(() => {});
      const h = routeNow() || '#/';
      const busy = $('game') || !$('player').hidden || /^#\/play\//.test(h) || (document.activeElement && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName));
      // A page for a source that's gone: back to Home.
      const m = /^#\/(?:lib|tv|settings\/(?:source|libraries|groups))\/([^/]+)/.exec(h);
      if (m && !busy && !sources().some(x => x.id === decodeURIComponent(m[1]))) { goTo(h.startsWith('#/settings') ? '#/settings/sources' : '#/'); return; }
      if (!$('dock').hidden || !sources().length) chrome(!$('bar').hidden, chromeActive);
      if (!busy && /^#\/($|settings|games)/.test(h.replace(/^#\/?$/, '#/'))) await route();
    } finally { settingsRefresh = null; }
  })();
}


// Where you've been (not the player): closing a video returns to the page it was opened
// from, and going back to a page puts you where you were on it.
const trail = []; // [{hash, y, name}], newest last
let trailNow = null, cameFromPlayer = false;

// A title's page (a film, a show, a collection, an album, an artist, a playlist, a podcast) has a
// way back in the brand's place, named after the page it was opened from ("Stremio", a catalog,
// "Search", "Home"); opened with nothing before it, it goes to the title's app. Netflix opens its
// titles over its own page, so it needs none. The pages in public/wayback.js have the same.
const TITLE_PAGES = /^#\/(movie|show|coll|album|artist|mpl|pod)\/([^/]+)\//;
let titleBack = null; // {hash, name, app}
// The name of the page being left: its heading, else what it is.
function pageName(hash) {
  if (!hash || hash === '#/') return 'Home';
  if (hash.startsWith('#/search')) return 'Search';
  if (hash === '#/games') return 'Games';
  const own = view.querySelector('.yt-pl h2, .tw-head h2, #tw-body > .tw-cat'); // (a playlist, a Twitch channel or category: its name, under the app's heading)
  if (own && innerPage(hash)) return own.textContent.trim() || 'Back';
  const h1 = view.querySelector('h1');
  if (h1) { const c = h1.cloneNode(true); c.querySelectorAll('.count').forEach(x => x.remove()); const t = c.textContent.trim(); if (t) return t.length > 40 ? `${t.slice(0, 38)}…` : t; }
  const img = view.querySelector('.title-logo');
  if (img && img.alt) return img.alt;
  const app = dockApps().find(a => a.href === hash);
  return app ? app.name : 'Back';
}
// The app a title belongs to: Stremio's, YouTube's, or the source's library of that kind (the one last used).
function titleApp(kind, sk) {
  const apps = dockApps(), music = /^(album|artist|mpl|pod)$/.test(kind);
  const byId = { stremio: 'stremio', youtube: 'yt', twitch: 'twitch' }[(sources().find(x => x.id === sk) || {}).kind];
  if (byId) return apps.find(a => a.id === byId) || null;
  const mine = apps.filter(a => a.id.startsWith(`${sk}/`) && a.kind === (music ? 'music' : 'watch'));
  return mine.find(a => a.id === lastApp()[music ? 'music' : 'watch']) || mine[0] || null;
}
/** The page the player was opened over (where leaving it goes back to). */
export const pageBehind = () => (trail.length && trail[trail.length - 1].hash) || '#/';
/** The page this one was opened from ('' for none). */
export const pageBefore = () => (trail.length > 1 ? trail[trail.length - 2].hash : '');
/** A page that hands over to the player at once (YouTube's Shorts tab) taken off the trail, so the player's ✕ goes to the one before it. */
export function forgetPage(hash) { const i = trail.map(t => t.hash).lastIndexOf(hash); if (i < 0) return; trail.splice(i, 1); if (trailNow === hash) trailNow = null; }
export function leavePlayer() {
  // (A player opened over its own page, as Netflix's film, YouTube TV's channel and Prime Video's and Apple TV's titles are, has that page still there underneath: it is closed, and there is no page to go back to.
  // One put into the small player carries on there instead.)
  if (current && (current.sk === 'netflix' || current.sk === 'ytv' || isWeb(current.sk))) return closePlayer();
  if (current && !current.mini && !/^#\/(play|multi)\//.test(routeNow())) return closePlayer();
  // (A video handed over by Browser, public/browse.js: closed, back to its page there. In the small player it carries on here.)
  try { const from = sessionStorage.getItem('tf-played-in'); if (from && current) { if (!current.mini && from === `${current.sk}/${current.id}`) { closePlayer(true); location.href = '/browse'; return; } sessionStorage.removeItem('tf-played-in'); } } catch {}
  goTo((trail.length && trail[trail.length - 1].hash) || '#/');
}
function restoreScroll(y) {
  if (!y) return;
  let tries = 0;
  const go = () => { window.scrollTo(0, y); if (Math.abs(scrollY - y) > 4 && ++tries < 12) setTimeout(go, 150); }; // rows and art are still arriving
  go();
}

export async function route() {
  if (session.netflix && !CHOOSE) prefetchNetflix(); // (its front page is fetched ahead, so Netflix opens at once)
  const parts = routeNow().replace(/^#\/?/, '').split('/').map(decodeURIComponent);
  if (mustPick()) { showWho(true); return; } // (no page of the account's before a user is picked: only joining, below)
  if (CHOOSE && !guestMay(routeNow())) { goTo('#/', true); return; } // (Settings, a sign-in, a player: none of a guest's)
  const playing = parts[0] === 'play' || parts[0] === 'multi'; // (the player's own pages: a video, a multi-view)
  // Remember this page's place before leaving it; coming back to the page before it restores that.
  const here = routeNow() || '#/';
  let backTo = null;
  if (!playing && here === trailNow && cameFromPlayer && trail.length) backTo = trail[trail.length - 1].y;
  const arrived = !playing && here !== trailNow; // (a page opened or come back to: not a redraw, nor the player closing over it)
  if (arrived) { phoneTipAway(); gearTipAway(); infoTipAway(); }
  if (arrived && parts[0] === 'settings') followStepAside(); // (a following screen: Settings is seen, not left under the picture it follows)
  cameFromPlayer = playing;
  if (!playing && here !== trailNow) {
    const i = trail.map(t => t.hash).lastIndexOf(here);
    if (i >= 0 && i >= trail.length - 2) { backTo = trail[i].y; trail.length = i + 1; }
    else if (trail.length && samePage(trail[trail.length - 1].hash, here)) trail[trail.length - 1] = { hash: here, y: 0 };
    else { trail.push({ hash: here, y: 0 }); if (trail.length > 30) trail.shift(); }
    trailNow = here;
  }
  if (!playing) {
    const t = TITLE_PAGES.exec(here), prev = trail.length > 1 ? trail[trail.length - 2] : null;
    const app = t ? titleApp(t[1], decodeURIComponent(t[2])) : null, inner = t ? null : innerPage(here);
    titleBack = inner ? { ...(prev ? { hash: prev.hash, name: prev.name || 'Back' } : inner.home), app: '' } : !t ? null : prev ? { hash: prev.hash, name: prev.name || 'Back', app: app ? app.id : '' } : app ? { hash: app.href, name: app.name, app: app.id } : { hash: '#/', name: 'Home', app: '' };
  }
  stopWatchingEnd();
  clearTimeout(linkTimer); clearTimeout(pairTimer); clearTimeout(tvTimer); clearTimeout(signinTimer); clearTimeout(ytTimer);
  try {
    if (parts[0] === 'play') {
      if (parts[1] === 'test') return await openPlayer('test');
      if (parts[1] && parts[2]) return await openPlayer(parts[1], parts.slice(2).join('/'));
    }
    if (parts[0] === 'multi' && parts[1]) return await showMulti(parts[1]); // (a multi-view: public/multiview.js)
    if (!minimizePlayer()) closePlayer(); // (a Spotify episode's video carries on in the mini bar)
    if (!inPip()) closeGame();
    closeNowPlaying();
    closeShelf();
    closeAppleTv(); // (its live picture belongs to its own page, whichever page comes next)
    window.scrollTo(0, 0);
    if (backTo) setTimeout(() => restoreScroll(backTo), 0); // (after this page has drawn)
    // A search belongs to its results page: anywhere else the box starts empty again.
    searchHint();
    if (parts[0] !== 'search') { closeDrop(); if (document.activeElement !== $('search')) { $('search').value = ''; searchField(false); } }
    else searchField(true); // (a phone's results page keeps its field open, with what was searched in it)
    if (CHOOSE) { const svc = guestService(parts); if (svc) return await showGuestService(svc, parts[1]); }
    if (parts[0] === 'add' && parts[1] === 'plex') return await showPlexLink();
    if (parts[0] === 'add' && parts[1] === 'spotify') return await showSpotifyAdd();
    if (parts[0] === 'add') return await showAdd(parts[1]);
    if (parts[0] === 'settings' && parts[1] === 'groups' && parts[2]) return await showGroups(parts[2]);
    if (parts[0] === 'settings' && parts[1] === 'libraries' && parts[2]) { await allSections().catch(() => {}); return await showLibraries(parts[2], false); }
    if (parts[0] === 'settings' && parts[1] === 'source' && parts[2]) return await showSettings('source', parts[2]);
    if (parts[0] === 'settings' && parts[1] === 'service' && parts[2]) return await showSettings('service', parts[2]);
    if (parts[0] === 'settings' && parts[1] === 'device' && parts[3]) return await showSettings('device', `${parts[2]}/${parts[3]}`);
    if (parts[0] === 'settings') return await showSettings(parts[1]);
    if (parts[0] === 'search' && parts[1] === '@twitch' && parts[2]) return await showTwitch('search', parts.slice(2).join('/'));
    if (parts[0] === 'search' && /^@(spotify|youtube|ytmusic)$/.test(parts[1] || '') && parts[2]) return await showSearch(parts.slice(2).join('/'), parts[1].slice(1));
    if (parts[0] === 'yt' && parts[1] === 'search' && parts[2]) { goTo(`#/search/@youtube/${parts.slice(2).map(enc).join('/')}`, true); return; } // (the old address of a YouTube search)
    if (parts[0] === 'search' && parts[1]) return await showSearch(parts.slice(1).join('/'));
    if (parts[0] === 'tv') return await showTv(parts[1], parts[2]);
    closeYtv(); // (its guide's clock stops with its page)
    if (parts[0] === 'ytv') { if (!session.ytvOk) { goTo('#/'); return; } return await showYtv(parts[1], parts[2]); } // (invisible unless the server has it on)
    closeNetflix(); // (its live picture belongs to its own page)
    if (parts[0] === 'netflix') { if (!session.netflixOk) { goTo('#/'); return; } return await showNetflix(); } // (stage 1: reached by its address only; invisible unless the server has it on)
    closePrime(); // (its page belongs to its own route)
    if (parts[0] === 'prime') { if (!session.primeOk) { goTo('#/'); return; } return await showPrime(parts[1], parts[2]); } // (invisible unless the server has it on)
    if (parts[0] === 'appletv') { if (!session.appletvOk) { goTo('#/'); return; } return await showAppleTv(parts[1], parts[2]); } // (invisible unless the server has it on; offered in the app only once it is listed)
    closeWeb(); // (Disney+, HBO Max, …: the same)
    if (parts[0] === 'w' && parts[1]) { if (!session[`${parts[1]}Ok`]) { goTo('#/'); return; } return await showWeb(parts[1]); } // (invisible unless the server has it on)
    if (parts[0] === 'games' && parts[1] === 'xbox') return await showXbox();
    if (parts[0] === 'games' && parts[1] === 'gfn' && parts[2] === 'play') return await showGfnPlay(parts[3], parts.slice(4).join('/'));
    if (parts[0] === 'games' && parts[1] === 'gfn') return await showGfn();
    if (parts[0] === 'games' && parts[1] === 'pc') return showPcAdd();
    if (parts[0] === 'games' && parts[1] === 'psn') return await showPsn();
    if (parts[0] === 'games' && parts[1] === 'ps') return await showPsAdd();
    if (parts[0] === 'games' && parts[1] === 'at') return await showGames({ kind: parts[2], key: parts.slice(3).join('/') });
    if (parts[0] === 'games' && parts[1] === 'lib') return await showGameLib(parts[2], parts.slice(3).join('/'));
    if (parts[0] === 'games') return await (CHOOSE ? showGuestGames() : showGames());
    if (parts[0] === 'who') return await showWho();
    if (parts[0] === 'yt-signin') return await showYtSignin();
    if (parts[0] === 'twitch-signin') return await showTwitchSignin();
    if (parts[0] === 'stremio-signin') return await showStremioSignin();
    if (parts[0] === 'stremio') return await showStremio();
    if (parts[0] === 'twitch') return await showTwitch(parts[1] || '', parts.slice(2).join('/'));
    if (parts[0] === 'yt' && parts[1] === 'ch' && parts[2]) return await showYtChannel(parts[2], ['shorts', 'live'].includes(parts[3]) ? parts[3] : 'videos');
    if (parts[0] === 'yt') return await showYouTube(parts[1] || 'home', parts.slice(2).join('/'));
    if (parts[0] === 'lib' && parts[1] && parts[2]) return await showSection(parts[1], parts[2], parts[3], parts[4], parts[5]);
    if (parts[0] === 'coll' && parts[1] && parts[2]) return await showCollection(parts[1], parts.slice(2).join('/'));
    if (parts[0] === 'show' && parts[1] && parts[2]) return await showShow(parts[1], parts[2], parts[3]);
    if (parts[0] === 'movie' && parts[1] && parts[2]) return await showMovie(parts[1], parts.slice(2).join('/'));
    if (parts[0] === 'album' && parts[1] && parts[2]) return await showAlbum(parts[1], parts[2]);
    if (parts[0] === 'artist' && parts[1] && parts[2]) return await showArtist(parts[1], parts[2]);
    if (parts[0] === 'mpl' && parts[1] && parts[2]) return await showMpl(parts[1], parts[2]);
    if (parts[0] === 'pod' && parts[1] && parts[2]) return await showPod(parts[1], parts[2]);
    await showHome();
    // A visit to Home: one tip, the first that has something to say: the settings button's (public/signedout.js), then the
    // info button's (public/info.js: while the gear speaks it only turns white), then the phone button's (public/phones.js).
    // The others wait for a later visit.
    if (!CHOOSE && arrived && chromeActive === 'home' && !$('bar').hidden) { const g = gearTipVisit(); if (!infoTipVisit(!g) && !g) phoneTipVisit(); }
    return;
  } catch (err) {
    if (err.message === 'signed out') return;
    if (err.code === 'NO_SOURCE' || err.code === 'PLEX_UNLINKED' || err.code === 'SOURCE_AUTH') {
      await reloadSession().catch(() => {});
      message('Connect your media again', err.message, '<a class="btn block" href="#/settings/sources">Open settings</a>');
      return;
    }
    message('That didn’t load', err.message, retryBtn());
  }
}

export async function boot() {
  try { await reloadSession(); }
  catch {
    // Keeps trying by itself (the driver shouldn't have to): every 5 s while this card is up.
    message('Can’t reach TesFlix', 'Check your home server is on. Trying again…', retryBtn());
    const card = view.firstElementChild;
    setTimeout(() => { if (card && card.isConnected) boot(); }, 5000);
    return;
  }
  if (CHOOSE) return startGuest(route, settingsChangedElsewhere);
  if (!session.authed) return showLogin();
  start();
}
// Signed in: a friend may still be waiting to be let in; an account with Plex
// Home profiles asks which user it is, the first time on this car (or each time: its own switch). Joining what another
// screen plays comes before that question and needs no user (public/join.js askFirst); but with a PIN on any of them, what
// plays is not named and joining asks for the user first, so a joined screen connects only then.
export async function start() {
  if (isFriend() && session.friend.state !== 'on') return showFriendWait();
  if (toPc()) return location.replace('/pc');
  const asks = !justPicked() && (!session.profile || !session.profile.chosen || !!session.profile.ask);
  if (!(asks && isRear)) connectCar();
  await loadProfiles();
  if (asks && profiles.length > 1) {
    const pin = profiles.some(p => p.protected);
    pickFirst();
    if (!(isRear && pin)) { connectCar(); await askFirst(pin); }
    return showWho(true);
  }
  connectCar();
  searchHint();
  gamesIndex();
  warmGameArt(); // (the console panels' pictures, fetched now so the Games page opens with them)
  route();
  placeNews();
  watchRequests();
}

// ---- Full screen ---------------------------------------------------------------
// Phones and computers: the Fullscreen API. The Tesla browser doesn't offer
// it, but it shows youtube.com full screen, and YouTube's /redirect page
// ("Are you sure you want to leave YouTube?" → Go To Site) brings you back
// here still full screen. The trip reloads the page, so we take the current
// screen (and the playback position) along and pick up where you were.
// Phones, tablets, Windows and Mac use the Fullscreen API (util.js: with Safari's older names, which an iPad may have).
export { isTesla };
const fsApi = fsCan; // (never in the vehicle: util.js isTesla)
// Sent here from /pc to sign in first (server.js): back to it once, after signing in.
function toPc() {
  try { if (sessionStorage.getItem('tc-to') !== 'pc') return false; sessionStorage.removeItem('tc-to'); } catch { return false; }
  return !isFriend();
}
function fsArrived() {
  if (new URLSearchParams(location.search).get('to') === 'pc') { try { sessionStorage.setItem('tc-to', 'pc'); } catch {} }
  // Back from YouTube's redirect (or our ?fs=1 marker): we're full screen in the car.
  const viaYt = (() => { try { return /(^|\.)youtube\.com$/.test(new URL(document.referrer).hostname); } catch { return false; } })();
  if (viaYt || /[?&]fs=1/.test(location.search)) { try { sessionStorage.setItem('tc-fs', '1'); } catch {} }
  if (location.search) history.replaceState(history.state, '', location.pathname);
}
if (!CHOOSE) fsArrived();
const fsDone = () => { try { return sessionStorage.getItem('tc-fs') === '1'; } catch { return false; } };
export function renderFs() {
  // Hidden in the car once the YouTube hop has made it full screen (Settings → Display can still do it again).
  const show = fsApi() || (isTesla && !fsDone());
  for (const b of document.querySelectorAll('.fs-btn')) drawFsBtn(b, show);
  if ($('fs-row')) $('fs-row').hidden = !fsApi() && !isTesla;
}
export async function goFullscreen() {
  if (fsApi()) return fsToggle(() => toast('This browser didn’t allow full screen'));
  teslaHop();
}
function teslaHop() {
  // Keep what's playing: remember the position so the player resumes there.
  if (current && player && !current.live) {
    try { sessionStorage.setItem('tc-resume', JSON.stringify({ sk: current.sk, id: current.id, t: player.currentTime, at: Date.now() })); } catch {}
    report('paused');
  }
  const back = `${location.origin}/?fs=1${routeNow()}`;
  const go = () => { location.href = `https://www.youtube.com/redirect?q=${encodeURIComponent(back)}`; };
  if (pref.get('fsHopSeen', false)) return go();
  $('fs-hop').hidden = false;
  $('fs-hop-skip').onchange = () => pref.set('fsHopSeen', $('fs-hop-skip').checked);
  setTimeout(go, 2200);
}
onFsChange(renderFs);

// Sideways rows show when there's more: a round arrow (our glass button) on
// that edge moves one screenful. Every
// .row and episode strip gets this as it appears, whichever page drew it.
// A line of chips (a service's categories, a page's tabs: `chips`) gets the same with its edge faded out, sized for a chip: a smaller arrow
// inside the line's own ends (a line beside a heading has no margin to put it in), a press moving most of the line's
// width; the mouse wheel moves it along while there is more that way (at either end the page scrolls as usual), and
// the chip that is on is brought into view as the line is drawn. A line that wraps, or fits, shows none of it.
const ROW_ARROW = (d) => `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d === 'r' ? 'M9 5l7 7-7 7' : 'M15 5l-7 7 7 7'}"></path></svg>`;
const CHIP_ROWS = '.chips:not([data-nav]):not(.sk-row), .pv-tabs:not([data-nav])';
const rowNavs = new Set();
function rowNav(row, chips = false) {
  row.dataset.nav = '1';
  const box = document.createElement('div');
  box.className = chips ? 'rw rw-chips' : 'rw';
  row.before(box);
  box.append(row);
  const skip = chips ? ' tabindex="-1"' : ''; // (Tab and the steering wheel walk the chips themselves, each brought into view)
  box.insertAdjacentHTML('beforeend', `<button class="glass-btn rw-btn l" type="button" aria-label="Scroll left"${skip}>${ROW_ARROW('l')}</button><button class="glass-btn rw-btn r" type="button" aria-label="Scroll right"${skip}>${ROW_ARROW('r')}</button>`);
  const page = (dir) => {
    const card = chips ? null : row.firstElementChild;
    const step = Math.max(160, row.clientWidth - (chips ? 120 : card ? card.offsetWidth : 0));
    row.scrollBy({ left: dir * step, behavior: smooth() });
  };
  box.querySelector('.rw-btn.l').onclick = () => page(-1);
  box.querySelector('.rw-btn.r').onclick = () => page(1);
  // (Scrolling reads three numbers and flips two classes; the sizes are measured only when the page changes.)
  const edges = () => {
    box.classList.toggle('more-l', row.scrollLeft > 4);
    box.classList.toggle('more-r', row.scrollLeft + row.clientWidth < row.scrollWidth - 4);
  };
  const update = () => {
    edges();
    const art = chips ? row.firstElementChild : row.querySelector('.art, img');
    if (art && chips) box.style.setProperty('--mid', `${art.offsetTop + art.offsetHeight / 2}px`); // (the arrows on the chips' middle line)
    else if (art) box.style.setProperty('--art-h', `${art.offsetHeight}px`);
  };
  row.addEventListener('scroll', edges, { passive: true });
  if (chips) {
    row.addEventListener('wheel', (e) => {
      if (e.ctrlKey || e.shiftKey || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return; // (sideways, shift or a trackpad already move it; ctrl zooms)
      const d = e.deltaY * (e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? row.clientWidth : 1);
      const max = row.scrollWidth - row.clientWidth;
      if (max < 2 || (d > 0 ? row.scrollLeft >= max - 1 : row.scrollLeft <= 0)) return; // (fits, or at that end: the page's)
      e.preventDefault();
      row.scrollBy({ left: d, behavior: Math.abs(d) >= 50 ? smooth() : 'auto' }); // (a wheel's click glides; a trackpad's small steps follow the fingers)
    }, { passive: false });
    const on = row.querySelector('.chip.on, .on');
    if (on) {
      const a = on.getBoundingClientRect(), b = row.getBoundingClientRect();
      if (a.left < b.left + 96 || a.right > b.right - 96) row.scrollLeft += a.left - b.left - (b.width - a.width) / 2;
    }
  }
  rowNavs.add({ row, update });
  update();
}
let rowNavQueued = false;
new MutationObserver(() => {
  if (rowNavQueued) return;
  rowNavQueued = true;
  requestAnimationFrame(() => {
    rowNavQueued = false;
    for (const r of view.querySelectorAll('.row:not([data-nav]), .eps:not([data-nav])')) rowNav(r);
    for (const r of view.querySelectorAll(CHIP_ROWS)) rowNav(r, true);
    for (const n of rowNavs) { if (!n.row.isConnected) rowNavs.delete(n); else n.update(); } // cards that arrived later
    // (A page's own heading that only says the header's name again: a phone shows the name once, in the header: style.css.)
    const named = $('bar-name').textContent;
    for (const h of view.querySelectorAll('.lib-head > h1')) h.classList.toggle('bar-named', !!named && h.textContent.trim() === named);
  });
}).observe(view, { childList: true, subtree: true });
addEventListener('resize', () => { for (const n of rowNavs) n.update(); });

// Mouse drag scrolls rows sideways (touch already does). A drag isn't a click.
function dragScroll() {
  let drag = null;
  document.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    const el = e.target.closest('.row, .eps, .chips, .pv-tabs, .vgrid-row');
    if (!el || el.scrollWidth <= el.clientWidth) return;
    drag = { el, x: e.clientX, left: el.scrollLeft, moved: false };
  });
  // (Chips and cards are links: a pressed mouse that moves would start the browser's own drag of the link, which
  // cancels ours before it has moved anything. In a row that scrolls, the row is what is dragged.)
  document.addEventListener('dragstart', (e) => { if (drag) e.preventDefault(); });
  document.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x;
    if (!drag.moved && Math.abs(dx) < 6) return;
    if (!drag.moved) { drag.moved = true; drag.el.classList.add('dragging'); }
    drag.el.scrollLeft = drag.left - dx;
  });
  const end = () => {
    if (!drag) return;
    const d = drag; drag = null;
    if (d.moved) {
      d.el.classList.remove('dragging');
      // Swallow the click that ends a drag.
      const swallow = (ev) => { ev.preventDefault(); ev.stopPropagation(); };
      window.addEventListener('click', swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 80); // if no click came, don't eat the next real one
    }
  };
  document.addEventListener('pointerup', end);
  document.addEventListener('pointercancel', end);
  // A vertical wheel over a row of cards scrolls the page as usual (over a line of chips it moves the line: rowNav);
  // shift+wheel or a trackpad swipe scrolls the row natively.
}
dragScroll();
document.body.classList.toggle('flat', prefs().flat);
// Search: a dropdown of top results while you type (like Plex); Enter or
// "View more results" opens the full results page.
$('search-form').onsubmit = (e) => {
  e.preventDefault();
  clearTimeout(typeTimer);
  const q = $('search').value.trim();
  if (q.length >= 2 && searchScope() === 'netflix') { closeDrop(); searchNetflix(q); } // (Netflix's own search, drawn on its page of ours)
  else if (q.length >= 2 && searchScope() === 'appletv') { closeDrop(); searchAppleTv(q); } // (Apple TV's own search, drawn on its page of ours)
  else if (q.length >= 2 && searchScope() === 'prime') { closeDrop(); searchPrime(q); } // (Prime Video's own search, drawn on its page of ours)
  else if (q.length >= 2 && isWeb(searchScope())) { closeDrop(); searchWeb(q); }
  else if (q.length >= 2) { closeDrop(); goTo(`#/search/${searchScope() ? `@${searchScope()}/` : ''}${enc(q)}`); }
  $('search').blur();
};
// One search box, which follows where you are: on Spotify's pages it searches Spotify, on
// YouTube's it searches YouTube, anywhere else everything. ('netflix', 'appletv', 'prime', a web service's id, 'spotify', 'ytmusic', 'youtube', 'twitch' or '').
const webScope = () => { const m = /^#\/w\/([a-z0-9]+)$/.exec(routeNow()); return m && isWeb(m[1]) ? m[1] : ''; };
export const searchScope = () => CHOOSE && guestService(routeNow().replace(/^#\/?/, '').split('/')) ? '' : routeNow() === '#/netflix' ? 'netflix' : /^#\/appletv(\/|$)/.test(routeNow()) ? 'appletv' : /^#\/prime(\/|$)/.test(routeNow()) ? 'prime' : webScope() ? webScope() : /^#\/((lib|pod|album|artist|mpl)\/spotify(\/|$)|search\/@spotify\/)/.test(routeNow()) ? 'spotify'
  : /^#\/((lib|album|artist|mpl)\/ytmusic(\/|$)|search\/@ytmusic\/)/.test(routeNow()) ? 'ytmusic'
  : /^#\/(yt(\/|$)|search\/@youtube\/)/.test(routeNow()) ? 'youtube' : /^#\/(twitch(\/|$)|search\/@twitch\/)/.test(routeNow()) ? 'twitch' : '';
const SCOPE_NAME = { netflix: 'Netflix', appletv: 'Apple TV', prime: 'Prime Video', spotify: 'Spotify', ytmusic: 'YouTube Music', youtube: 'YouTube', twitch: 'Twitch' };
const scopeName = (s) => SCOPE_NAME[s] || (serviceOf(s) || {}).name || s;
let typeTimer = null, dropSeq = 0;

// ---- Games in Search ----
// Only real matches: every word typed must start a word of the game's name
// ("bord" finds Borderlands 3 and 4). A short word or a filler word ("the",
// "of") on its own only matches the start of a name, so "the" doesn't list
// BattleBlock Theater.
// A game never starts from Search: it opens on the Games tab, highlighted.
let gamesCache = null, gamesAt = 0;
export async function gamesIndex() {
  if (CHOOSE || isFriend()) return [];
  if (gamesCache && !refreshing() && Date.now() - gamesAt < 60e3) return gamesCache;
  try {
    const { pcs, ps } = await api('/api/games');
    const list = [];
    for (const pc of pcs) for (const g of pc.games) list.push({ kind: 'pc', key: `${pc.id}:${g.key}`, name: g.name, source: g.source, art: g.art, where: pc.name });
    for (const c of (ps && ps.consoles) || []) {
      const name = !/^PS[45]-\d+$/i.test(c.name || '') && c.name ? c.name : (c.ps5 ? 'PS5' : 'PS4');
      list.push({ kind: 'ps', key: c.id, name, source: 'ps', where: c.ps5 ? 'PlayStation 5' : 'PlayStation 4', also: [c.ps5 ? 'ps5' : 'ps4', 'playstation'] });
    }
    gamesCache = list; gamesAt = Date.now();
    searchHint();
  } catch { gamesCache = gamesCache || []; }
  return gamesCache;
}
// The search box names only what you have: channels with live TV, games once linked.
export function searchHint() {
  $('search-open').setAttribute('aria-label', searchScope() ? `Search ${scopeName(searchScope())}` : 'Search');
  if (searchScope()) { $('search').placeholder = `Search ${scopeName(searchScope())}`; return; }
  const parts = ['Movies', 'shows'];
  if (liveSources().length) parts.push('channels');
  if (gamesCache && gamesCache.length) parts.push('games');
  $('search').placeholder = parts.join(', ');
}
// On a phone the search box is a round button in the header until it is pressed: the field then opens in the header's
// place, with Cancel, which empties it and closes it (a service's own search gives its page back, as an emptied box does).
function searchField(open) {
  $('bar').classList.toggle('searching', open);
  $('search-open').setAttribute('aria-expanded', String(open));
}
$('search-open').addEventListener('click', () => { searchField(true); $('search').focus(); });
$('search-cancel').addEventListener('click', () => {
  const had = $('search').value;
  $('search').value = '';
  closeDrop();
  searchField(false);
  if (had) $('search').dispatchEvent(new Event('input'));
  if (routeNow().startsWith('#/search/')) history.back();
});
const words = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').filter(Boolean);
const FILLER = new Set(['the', 'of', 'and', 'for', 'a', 'an', 'to', 'in', 'on']);
export function matchGames(list, q) {
  const qs = words(q);
  if (!qs.length) return [];
  const one = qs.join(' ');
  const out = [];
  for (const g of list) {
    const ws = words(g.name);
    const all = [ws.join(' '), ...(g.also || [])];
    const exact = all.includes(one);
    const starts = ws.join(' ').startsWith(one);
    const each = qs.every(t => ws.some(w => w.startsWith(t)) || (g.also || []).some(a => a.startsWith(t)));
    const loose = qs.length > 1 || (qs[0].length >= 3 && !FILLER.has(qs[0]));
    if (exact || starts || (each && loose)) out.push({ g, score: exact ? 0 : starts ? 1 : 2 });
  }
  return out.sort((a, b) => a.score - b.score || a.g.name.localeCompare(b.g.name)).map(x => ({ ...x.g, exact: x.score === 0 }));
}
const gameHref = (g) => `#/games/at/${enc(g.kind)}/${enc(g.key)}`;
export const gameSub = (g) => g.kind === 'ps' ? g.where : `${{ steam: 'Steam', epic: 'Epic', desktop: 'Whole screen', bigpicture: 'Steam' }[g.source] || 'PC'} · ${g.where}`;
// Tapping a game in Search plays it (the PS5 wakes if it's resting).
export const gameAttrs = (g) => `href="${gameHref(g)}" data-gkind="${esc(g.kind)}" data-gkey="${esc(g.key)}" data-gname="${esc(g.name)}" data-gwhere="${esc(g.where)}"`;
function launchGame(kind, key, name, where) {
  return openGame(kind === 'pc' ? 'pc' : 'ps', key, name, kind === 'pc' ? where : undefined);
}
document.addEventListener('click', (e) => {
  const a = e.target.closest('[data-gkind]');
  if (!a) return;
  e.preventDefault();
  closeDrop();
  $('search').blur();
  launchGame(a.dataset.gkind, a.dataset.gkey, a.dataset.gname, a.dataset.gwhere);
});
function gameDropRow(g) {
  const art = g.art ? `<img src="${esc(g.art)}" alt="" loading="lazy">` : '';
  return `<div class="sd-row" role="option"><a class="sd-main" ${gameAttrs(g)}><span class="sd-thumb wide sd-game ${esc(g.source)}">${art}</span>
    <span class="sd-txt"><b>${esc(g.name)}</b><span>${esc(gameSub(g))}</span></span></a></div>`;
}
const PLAY_RING = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><path d="M10 8.5v7l5.5-3.5z" fill="currentColor" stroke="none"></path></svg>';
function closeDrop() {
  dropSeq++;
  $('search-drop').hidden = true;
  $('search-drop').innerHTML = '';
  $('search').setAttribute('aria-expanded', 'false');
}
function dropRow(it, many) {
  const isChan = it.kind === 'chan';
  const thumb = isChan ? it.logo : (it.type === 'video' ? it.thumb : (it.poster || it.thumb));
  const title = isChan ? it.name : it.title;
  const type = isChan ? 'Live channel' : it.type === 'podcast' ? 'Podcast' : it.type === 'track' ? `${it.episode ? 'Episode' : 'Song'}${it.artist ? ` · ${it.artist}` : ''}` : it.type === 'album' ? `Album${it.artist ? ` · ${it.artist}` : ''}` : it.type === 'artist' ? 'Artist' : it.type === 'mplaylist' ? 'Playlist' : it.type === 'episode' ? `${it.grandparent || ''}${it.parentIndex != null ? ` · S${it.parentIndex} · E${it.index}` : ''}`
    : it.type === 'show' ? 'Show' : it.type === 'season' ? `${it.parent || it.grandparent || ''} · Season` : it.type === 'video' ? (it.channel || 'YouTube') : `Movie${it.year ? ` · ${it.year}` : ''}`;
  const where = many && !isChan && it.sk !== 'youtube' ? sourceName(it.sk) : it.sk === 'youtube' ? 'YouTube' : '';
  const open = isChan ? playHref(it) : itemHref(it);
  const playable = isChan || !['show', 'season', 'playlist', 'collection', 'track', 'album', 'artist', 'mplaylist', 'podcast'].includes(it.type); // (music opens its page)
  return `<div class="sd-row" role="option">
    <a class="sd-main" href="${open}"><span class="sd-thumb${it.type === 'video' ? ' wide' : ''}${isChan ? ` chan${tileClass(it)}" data-tile="` : ''}">${thumb ? `<img src="${sized(thumb, it.type === 'video' ? 160 : 96, it.type === 'video' ? 90 : 144)}" alt="" loading="lazy"${isChan ? logoAttrs(it) : ''}>` : ''}</span>
      <span class="sd-txt"><b>${esc(title)}</b><span>${esc(type)}</span>${where ? `<em>${esc(where)}</em>` : ''}</span></a>
    ${playable ? `<a class="sd-play" href="${playHref(it)}" aria-label="Play ${esc(title)}">${PLAY_RING}</a>` : ''}</div>`;
}
async function showDrop(q) {
  const seq = ++dropSeq;
  const drop = $('search-drop');
  const only = searchScope();
  if (only === 'netflix' || only === 'appletv' || only === 'prime' || isWeb(only)) { closeDrop(); return; } // (Netflix, Apple TV, Prime Video and the web services are searched on their own pages: each search is a read of the service's on the server)
  const srcs = only ? sources().filter(x => x.kind === only) : sources();
  const many = srcs.filter(x => x.kind !== 'youtube').length > 1;
  const lib = [], chans = [], vids = [], spot = [], ytm = [], mus = [];
  let left = srcs.length;
  let games = [];
  if (!only) gamesIndex().then(list => { if (seq !== dropSeq) return; games = matchGames(list, q); draw(); });
  const draw = () => {
    if (seq !== dropSeq) return;
    // Shows first, then movies, then episodes, like Plex's top results.
    const order = { show: 0, movie: 1, season: 2, episode: 3 };
    const top = lib.slice().sort((x, y) => (order[x.type] ?? 4) - (order[y.type] ?? 4)).slice(0, 8);
    const rows = [...top.map(i => dropRow(i, many)), ...chans.slice(0, 3).map(c => dropRow({ ...c, kind: 'chan' }, many))];
    const yt = vids.slice(0, only === 'youtube' ? 8 : 4).map(i => dropRow(i, many));
    // Spotify alone: a few of each kind in turn (songs, artists, podcasts, albums, episodes,
    // playlists), not nine songs.
    const kinds = ['song', 'artist', 'podcast', 'album', 'episode', 'mplaylist'].map(k => spot.filter(i => (i.type === 'track' ? (i.episode ? 'episode' : 'song') : i.type) === k));
    const mixed = []; for (let n = 0; n < 9 && mixed.length < 9; n++) for (const k of kinds) if (k[n] && mixed.length < 9) mixed.push(k[n]);
    const sp = (only ? mixed : spot.slice(0, 4)).map(i => dropRow(i, false));
    // YouTube Music alone: the artist, four songs, two albums and two playlists (not nine songs); among everything, the artist and three songs.
    const yk = ['artist', 'track', 'album', 'mplaylist'].map(k => ytm.filter(i => i.type === k));
    const ymix = [...yk[0].slice(0, 1), ...yk[1].slice(0, 4), ...yk[2].slice(0, 2), ...yk[3].slice(0, 2)];
    const ym = (only ? ymix : [...yk[0].slice(0, 1), ...yk[1].slice(0, 3)]).map(i => dropRow(i, false));
    // Music from your own library (Plex or Jellyfin): artists, then albums, then songs.
    const mo = { artist: 0, album: 1, track: 2 };
    const mz = mus.slice().sort((x, y) => (mo[x.type] ?? 3) - (mo[y.type] ?? 3)).slice(0, 4).map(i => dropRow(i, many));
    const gm = games.slice(0, 3).map(gameDropRow);
    const gameGroup = gm.length ? `<div class="sd-sub">Games</div>${gm.join('')}` : '';
    const gameFirst = games.length && games[0].exact; // typed a game's exact name
    drop.innerHTML = `<div class="sd-head">${only ? `On ${scopeName(only)}` : 'Top results'} for “${esc(q)}”</div>
      ${gameFirst ? gameGroup : ''}${rows.join('')}${gameFirst ? '' : gameGroup}${mz.length ? `<div class="sd-sub">Music</div>${mz.join('')}` : ''}${sp.length ? `${only ? '' : '<div class="sd-sub">Spotify</div>'}${sp.join('')}` : ''}${ym.length ? `${only ? '' : '<div class="sd-sub">YouTube Music</div>'}${ym.join('')}` : ''}${yt.length ? `${only ? '' : '<div class="sd-sub">YouTube</div>'}${yt.join('')}` : ''}
      ${!rows.length && !yt.length && !sp.length && !ym.length && !gm.length && !mz.length && !left ? '<p class="sd-empty">No matches.</p>' : ''}
      ${left ? '<p class="waiting sd-wait">Searching…</p>' : ''}
      ${rows.length || yt.length || sp.length || ym.length || gm.length || mz.length ? `<div class="sd-foot"><a class="btn sd-more" href="#/search/${only ? `@${only}/` : ''}${enc(q)}">View more results</a></div>` : ''}`;
    drop.hidden = false;
    $('search').setAttribute('aria-expanded', 'true');
  };
  draw();
  await Promise.all(srcs.map(src => api(`/api/src/${src.id}/search?q=${enc(q)}`).catch(() => ({ items: [], channels: [] })).then(r => {
    if (seq !== dropSeq) return;
    for (const i of r.items || []) (i.type === 'video' ? vids : i.sk === 'spotify' ? spot : i.sk === 'ytmusic' ? ytm : ['track', 'album', 'artist', 'mplaylist'].includes(i.type) ? mus : lib).push(i);
    chans.push(...(r.channels || []));
    left--;
    draw();
  })));
}
$('search').addEventListener('input', () => {
  clearTimeout(typeTimer);
  const q = $('search').value.trim();
  // On Netflix's page what is typed is searched as it is typed, as Netflix's own does (a little after the last key: each search is a page of Netflix's loaded on the server); an emptied box brings its rows back.
  if (searchScope() === 'netflix') { closeDrop(); if (q.length < 2) searchNetflix('', true); else typeTimer = setTimeout(() => searchNetflix(q, true), 450); return; }
  if (searchScope() === 'appletv') { closeDrop(); if (q.length < 2) searchAppleTv('', true); else typeTimer = setTimeout(() => searchAppleTv(q, true), 450); return; } // (as Netflix's: searched as it is typed)
  if (searchScope() === 'prime') { closeDrop(); if (q.length < 2) searchPrime('', true); else typeTimer = setTimeout(() => searchPrime(q, true), 450); return; } // (as Netflix's: searched as it is typed)
  if (isWeb(searchScope())) { closeDrop(); if (q.length < 2) searchWeb('', true); else typeTimer = setTimeout(() => searchWeb(q, true), 600); return; }
  if (q.length < 2) { closeDrop(); return; }
  typeTimer = setTimeout(() => showDrop(q), 250);
});
$('search').addEventListener('focus', () => { const q = $('search').value.trim(); if (q.length >= 2 && $('search-drop').hidden) showDrop(q); });
$('search').addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeDrop(); $('search').blur(); } });
document.addEventListener('pointerdown', (e) => { if (!$('search-drop').hidden && !e.target.closest('.s-wrap')) closeDrop(); });
$('search-drop').addEventListener('click', (e) => {
  const a = e.target.closest('a');
  if (!a) return;
  const q = $('search').value.trim(), only = searchScope(), href = a.getAttribute('href') || '';
  closeDrop(); $('search').blur();
  // What is opened from the list under the box has the search's results page behind it: closing it, or Back, comes to
  // those results (kept as they were: library.js showSearch) rather than to the page the search was typed over.
  if (q.length < 2 || !href.startsWith('#/') || href.startsWith('#/search/') || routeNow().startsWith('#/search/') || only === 'netflix' || only === 'appletv' || a.closest('[data-gkind]')) return; // (a game starts where it is: nothing navigates under it)
  e.preventDefault();
  goTo(`#/search/${only ? `@${only}/` : ''}${enc(q)}`);
  setTimeout(() => goTo(href), 0); // (after the results page has been arrived at: it is the page behind)
});
window.addEventListener('hashchange', () => closeDrop());
$('sheet').addEventListener('click', (e) => { if (e.target === $('sheet')) closeSheet(); });
wirePlayer();
// (Capture: before anything redraws, note how far down the page being left is.)
window.addEventListener('hashchange', () => { if ($('player').hidden && trail.length && trail[trail.length - 1].hash === trailNow) { trail[trail.length - 1].y = scrollY; trail[trail.length - 1].name = pageName(trailNow); } }, true);
window.addEventListener('hashchange', () => { if (!CHOOSE) placeNews(); if (session.authed) route().then(() => publishState()); });
startRoutes();
boot();

// Arrow keys and a controller move between cards and buttons (public/nav.js). During a
// game the controller and keyboard belong to the game.
let padAsked = false;
initNav({
  mode: () => (document.querySelector('#game.menu-open') ? 'menu' : game && !inPip() ? 'off' : !$('player').hidden ? 'player' : 'page'),
  back: () => history.back(),
  menuBack: () => gameMenuBack(),
  player: {
    // (A multi-view: the tile heard, as a phone's commands are; its ordinary transport is hidden and plays nothing.)
    toggle: () => (current && current.sk === 'multi' ? multiCommand({ type: 'toggle' }) : $('p-play').click()),
    skip: (d) => (current && current.sk === 'multi' ? multiCommand({ type: 'skip', d }) : (d < 0 ? $('p-rew') : $('p-fwd')).click()),
    close: () => leavePlayer(),
    step: (d) => pressMedia(d < 0 ? 'prev' : 'next'), // (as the steering wheel's)
    volume: (d) => nudgeVolume(d), scrub: (part) => scrubBy(part), scrubbed: () => scrubEnd(),
  },
  page: {
    gaming: () => !!game && inPip(),
    tab: dockStep, sub: chipStep, step: (d) => pressMedia(d < 0 ? 'prev' : 'next'),
    menu: (at) => { const el = at.closest('[data-item]'), r = el && el.getBoundingClientRect(); if (el) el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 20, clientY: r.top + 20 })); }, // (what holding it opens: watched.js)
    search: () => { const b = $('search-open'); if ($('bar').hidden) return; if (b.offsetWidth) b.click(); else $('search').focus(); },
    refresh: () => pullRefresh(),
  },
  // The controller (Settings → Display → Controller, `pad`, this screen's own): 'pages' (not in a video, until someone says
  // so), 'all' or 'off'. A game always has it, and one on another screen of the same vehicle has it from this one.
  pad: {
    may: (m) => m === 'menu' || !gameNear() && (prefs().pad === 'all' || (prefs().pad === 'pages' && m === 'page')),
    pressed: (m) => {
      if (m !== 'player' || padAsked || prefs().pad !== 'pages' || gameNear()) return;
      padAsked = true; // (once a visit; answered by a finger only: the controller can't reach it)
      const set = (v) => { pref.set('pad', v); toast('Settings → Display changes this'); };
      toast('Use the controller for this video?', [{ label: 'Ignore', quiet: true, run: () => set('off') }, { label: 'Use it', run: () => set('all') }]);
    },
  },
});
// Pull to refresh: the page drawn again, each service asked again (public/pullrefresh.js).
initPull(() => (session.authed ? route() : Promise.resolve()));
// A controller's LB and RB: the tab before or after, round the ends, pins too. Watch and Music raise their shelf, the ring on
// the app last used there. LT and RT: the page's own tabs (its .lib-tabs, else its first line of chips with one lit).
function dockStep(d) {
  const list = [...$('dock').querySelectorAll('a')].filter(a => a.offsetWidth);
  if ($('dock').hidden || !list.length) return;
  let i = list.findIndex(a => a.classList.contains('shelf-open'));
  if (i < 0) i = list.findIndex(a => a.classList.contains('on'));
  const a = list[i < 0 ? (d > 0 ? 0 : list.length - 1) : (i + d + list.length) % list.length], kind = a.dataset.kind;
  if (!kind) closeShelf();
  a.click();
  if (kind) setTimeout(() => { const el = $('shelf'), lead = el.hidden ? null : el.querySelector(`[data-app="${CSS.escape(String(lastApp()[kind] || ''))}"]`) || el.querySelector('.shelf-tile'); if (lead) lead.focus({ preventScroll: true }); }, 60);
}
function chipStep(d) {
  const line = [...view.querySelectorAll('.lib-tabs'), ...view.querySelectorAll('.chips:not(.lib-tabs):not(.sc-chips)')].find(n => n.offsetWidth && (n.matches('.lib-tabs') || n.querySelector('.chip.on')));
  const list = line ? [...line.querySelectorAll('.chip')].filter(c => c.offsetWidth) : [], i = list.findIndex(c => c.classList.contains('on'));
  if (list.length < 2) return;
  const c = list[i < 0 ? (d > 0 ? 0 : list.length - 1) : (i + d + list.length) % list.length]; // (a page under none of them, a playlist: from the ends)
  c.scrollIntoView({ block: 'nearest', inline: 'center' });
  c.click();
}

// The top bar darkens once the page has scrolled (on Home it starts light, over the big picture: style.css).
addEventListener('scroll', () => document.body.classList.toggle('scrolled', window.scrollY > 24), { passive: true });
