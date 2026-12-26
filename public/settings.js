// Settings: every section's page.
import { $, esc, enc } from './util.js';
import { openNews, openTour, releasesFor, tourFor } from './news.js';
import { LEVEL_SAY, followerRows, goTo, levelChip, levelSaid, levelSeg, ringedInitial, rowLevel, rowSay } from './util.js';
import { runDiagnostics, checkSpeed, checkLocation, setup as diagSetup } from './diagnostics.js';
import { HELD, MAX_PINS, backdrop, chrome, dockApps, goFullscreen, isTesla, pins, renderFs, togglePin } from './app.js';
import { ADVANCED_SAY, FIT_SAY, SUB_LANGS, allSections, api, forgetHome, gameLevel, gameOptions, gameSay, isStale, lastCustom, myBuild, pref, prefs, reloadSession, session, setCustom, signedOutBy, sized, sourceName, sources, toast, undoable, view } from './core.js';
import { BRAND, ICONS } from './icons.js';
import { nameLogo } from './mark.js'; // (each imports the other: neither uses the other's until a page is drawn)
import { BACK_SVG, showLogin } from './setup.js';
import { isFriend, whoRow } from './profiles.js';
import { carId, closeSheet, disconnectRemotes, pointFollower, remoteCount, renameFollower, renderPhones, renderRemoteCount, screenRole, setScreenRole, setWatcherLevel, showRemotePair } from './phones.js';
import { SERVICES, TYPES, inType, serviceOf, serviceOfKind } from './services.js';
import { answerFollow, asksWaiting, setFollowerLevel, showPicker } from './follow.js';
import { PAD_SVG, PC_SVG, pcStatus, psStatus, setStatus } from './games.js';
import { requestsSeen } from './signedout.js'; // (each imports the other: neither uses the other's until a page is drawn)
import { scoresChanged } from './scores.js';

// ---- Settings -----------------------------------------------------------------------------

const SET_SECTIONS = [
  ['sources', 'Sources', '#30D158', '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><ellipse cx="12" cy="6" rx="8" ry="3"></ellipse><path d="M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"></path></svg>'],
  ['playback', 'Playback', '#0A84FF', '<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.2c0-.8.9-1.3 1.6-.9l10 6.4c.6.4.6 1.3 0 1.7l-10 6.4c-.7.4-1.6-.1-1.6-.9z"></path></svg>'],
  ['scores', 'Scores', '#FF453A', '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="3"></rect><path d="M12 5v14M7 10v4M17 10v4"></path></svg>'],
  ['browser', 'Browser', '#64D2FF', '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"></circle><path d="M3 12h18"></path><path d="M12 3c2.6 2.6 3.8 5.6 3.8 9s-1.2 6.4-3.8 9c-2.6-2.6-3.8-5.6-3.8-9S9.4 5.6 12 3z"></path></svg>'],
  ['people', 'People', '#BF5AF2', '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20c1-3 3.6-4.6 6.5-4.6s5.5 1.6 6.5 4.6M16 4.3a3.5 3.5 0 0 1 0 6.4M18 15.6c1.7.6 2.9 2 3.5 4.4"></path></svg>'],
  ['devices', 'Devices', '#FF9F0A', '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="14" height="10" rx="2"></rect><path d="M6 18h6"></path><rect x="15.5" y="9" width="6.5" height="11.5" rx="1.8"></rect></svg>'],
  ['display', 'Display', '#BF5AF2', '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="12" cy="12" r="4"></circle><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"></path></svg>'],
  ['diagnostics', 'Diagnostics', '#8E8E93', '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M3 12h4l3-8 4 16 3-8h4"></path></svg>'],
  ['about', 'About', '#636366', '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="12" cy="12" r="9"></circle><path d="M12 11v6M12 7.5v.5"></path></svg>'],
];
// A friend's car has their own sources (YouTube sign-in), playback, phones, display and about.
const FRIEND_SECTIONS = ['sources', 'playback', 'scores', 'browser', 'devices', 'display', 'about'];
// (Scores: a section of its own where the server offers it, SCORES.)
const setSections = () => SET_SECTIONS.filter(s => (!isFriend() || FRIEND_SECTIONS.includes(s[0])) && (s[0] !== 'scores' || session.scoresOk) && (s[0] !== 'browser' || session.browser));
const setNav = (active) => whoRow() + setSections().map(([k, label, color, icon]) => `<a href="#/settings/${k}" class="${k === active ? 'on' : ''}"><span class="set-ico" data-bg="${color}">${icon}</span>${label}${k === 'people' && session.friendRequests ? `<span class="nav-badge" aria-label="${session.friendRequests} waiting">${session.friendRequests}</span>` : ''}</a>`).join('');

function seg(name, value, options) {
  return `<div class="seg" role="radiogroup" data-pref="${name}">${options.map(([v, label]) =>
    `<button type="button" role="radio" aria-checked="${v === value}" class="${v === value ? 'on' : ''}" data-v="${esc(JSON.stringify(v))}">${esc(label)}</button>`).join('')}</div>`;
}
// A language by its code: its English name, and its own where that differs ("German · Deutsch").
function langSay(c) {
  const of = (inn) => { try { return new Intl.DisplayNames([inn], { type: 'language' }).of(c) || ''; } catch { return ''; } };
  const en = of('en') || c, own = of(c);
  return own && own.toLowerCase() !== en.toLowerCase() ? `${en} · ${own}` : en;
}
const CHECK = '<svg class="chk" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"></path></svg>';
// What the picked game quality is: only the one that is on is told.
// Playback's Game quality: the choice, and Advanced options under it (closed each time the page opens). Changing one of
// those makes the choice Custom.
const gameRows = (open = false) => {
  const o = gameOptions();
  return `<div class="set-row col">${seg('gameQuality', gameLevel(), [['auto', 'Auto'], ['high', 'Best'], ['balanced', 'Balanced'], ['data', 'Data saver'], ['custom', 'Custom']]).replace('data-pref="gameQuality"', 'data-gq-seg')}
      <span class="hint">${gameSay()}</span></div>
    <button type="button" class="set-row gq-open" id="gq-open" aria-expanded="${open}" aria-controls="gq-adv"><span class="set-label grow">Advanced options</span>${CHEVRON}</button>
    <div id="gq-adv"${open ? '' : ' hidden'}><div class="set-row gq-say"><span class="hint">${ADVANCED_SAY}</span></div>
      <div class="set-row"><span class="set-label">Resolution</span>${optSeg('height', o.height, [[1080, '1080p'], [720, '720p']])}</div>
      <div class="set-row"><span class="set-label">Frames a second</span>${optSeg('fps', o.fps, [[60, '60'], [30, '30']])}</div>
      <label class="set-row gq-fit"><span><span class="set-label">Adjust to my connection</span><span class="hint">${FIT_SAY(o)}</span></span><input type="checkbox" class="switch" id="gq-fit" ${o.fit ? 'checked' : ''}></label></div>`;
};
const optSeg = (k, now, list) => `<div class="seg sm" role="radiogroup" data-gq-opt="${k}">${list.map(([v, l]) => `<button type="button" role="radio" aria-checked="${v === now}" class="${v === now ? 'on' : ''}" data-v="${v}">${l}</button>`).join('')}</div>`;
function wireGameRows() {
  const box = $('gq'); if (!box) return;
  const draw = (open, focus) => { box.innerHTML = gameRows(open); const f = focus && box.querySelector(focus); if (f) f.focus({ preventScroll: true }); };
  const isOpen = () => !$('gq-adv').hidden;
  box.onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.id === 'gq-open') return draw(!isOpen(), '#gq-open');
    const o = b.closest('[data-gq-opt]');
    if (o) { setCustom({ ...gameOptions(), [o.dataset.gqOpt]: Number(b.dataset.v) }); return draw(true, `[data-gq-opt="${o.dataset.gqOpt}"] .on`); }
    const v = JSON.parse(b.dataset.v);
    if (v === 'custom') setCustom(lastCustom()); else pref.set('gameQuality', v);
    draw(v === 'custom' || isOpen(), '[data-gq-seg] .on');
  };
  box.onchange = (e) => { if (e.target.id !== 'gq-fit') return; setCustom({ ...gameOptions(), fit: e.target.checked }); draw(true, '#gq-fit'); };
}
function toggle(name, on, label, hint = '') {
  return `<label class="set-row"><span><span class="set-label">${esc(label)}</span>${hint ? `<span class="hint">${esc(hint)}</span>` : ''}</span>
    <input type="checkbox" class="switch" data-pref="${name}" ${on ? 'checked' : ''}></label>`;
}

// About's Version: the version opens the code's own page, the build's hash its commit (as the admin page's; the server
// says where: REPO_URL). A build with no hash ("dev") is plain text.
function versionLinks(v, repo) {
  const m = /^(\S+) \(([^)]+)\)$/.exec(String(v)), out = (href, text) => `<a class="link" href="${esc(href)}" target="_blank" rel="noopener">${esc(text)}</a>`;
  if (!m || !/^https:\/\//.test(String(repo || ''))) return `TesFlix ${esc(v)}`;
  return `${out(repo, `TesFlix ${m[1]}`)} (${/^[0-9a-f]{7,40}$/.test(m[2]) ? out(`${repo}/commit/${m[2]}`, m[2]) : esc(m[2])})`;
}
const CHEVRON = '<svg class="chev" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 5l7 7-7 7"></path></svg>';
// A service's square (services.js says how it is drawn); a service with none shows its first letter.
const GLYPH = { pc: PC_SVG, pad: PAD_SVG };
export const svcTile = (svc) => { const t = svc.tile || {}; return `<span class="kind ${esc(t.cls || 'kind-plain')}">${BRAND[t.icon] || ICONS[t.icon] || GLYPH[t.icon] || esc(svc.name[0])}</span>`; };
// The head of a source's or service's own page: its full logo, with a server's own name beside it; else its tile and name.
const srcHead = (id, tile, name, label) => { const l = nameLogo(id, 27), v = SERVICES.find(x => x.id === id); return !l ? `${tile}<h1>${esc(name)}</h1>` : name === label || (v && name === v.name) ? `<h1>${l}</h1>` : `${l}<h1>${esc(name)}</h1>`; };
// The start of a service's row in Sources: its full logo, or its tile and name where it has none.
const svcName = (v) => { const l = nameLogo(v.id, 19); return `${l ? '' : svcTile(v)}<span class="grow">${l || `<span class="set-label">${esc(v.name)}</span>`}`; };
let srcTab = 'watch'; // (the tab of Sources last looked at, for as long as the page is open)
export const kindTile = (s) => {
  const [cls, logo] = s.kind === 'youtube' ? ['kind-youtube', BRAND.youtube] : s.kind === 'ytmusic' ? ['kind-youtube', BRAND.ytmusic] : s.kind === 'spotify' ? ['kind-spotify', BRAND.spotify] : s.kind === 'plex' || s.kind === 'plexlive' ? ['kind-plex', BRAND.plex] : s.kind === 'jellyfin' ? ['kind-jellyfin', BRAND.jellyfin] : s.kind === 'twitch' ? ['kind-twitch', BRAND.twitch] : s.kind === 'stremio' ? ['kind-stremio', BRAND.stremio] : ['kind-xtream', BRAND.iptv];
  return `<span class="kind ${cls}">${logo}</span>`;
};
// What a friend's streams have sent: "4.2 GB this month in 6 sessions" (all time once there's an earlier month).
const sizeOf = (b) => b >= 1e9 ? `${(b / 1e9).toFixed(b >= 1e11 ? 0 : 1)} GB` : `${Math.max(1, Math.round(b / 1e6))} MB`;
const useLine = (u) => !u || !u.total ? '' : ` · ${sizeOf(u.month)} this month${u.sessions ? ` in ${u.sessions} session${u.sessions === 1 ? '' : 's'}` : ''}${u.total > u.month ? `, ${sizeOf(u.total)} in all` : ''}`;
const AV_COLORS = ['#5E5CE6', '#FF375F', '#FF9F0A', '#30D158', '#64D2FF', '#BF5AF2'];
export const avColor = (s) => AV_COLORS[[...String(s)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7) % AV_COLORS.length];
const avatar = (who) => `<span class="av" data-bg="${avColor(who)}" aria-hidden="true">${esc((String(who).trim()[0] || '?').toUpperCase())}</span>`;
const CAR_ICO = '<span class="kind car-ico" aria-hidden="true"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 16l1.5-5h11L19 16M4 16h16v3H4zM7 19v1M17 19v1"></path></svg></span>';

// The chooser: what can be added to the tab in front, one tile each. Choosing one opens its
// page, or switches it on there and then (services.js: `add`).
let addChoices = [];
function addSheet() {
  const card = $('sheet-card');
  card.innerHTML = `<div class="news-sheet"><div class="news-h"><div><h2>Add to ${esc(TYPES[srcTab])}</h2></div><button class="news-x" type="button" id="svc-x" aria-label="Close">✕</button></div>
    <div class="svc-choices">${addChoices.map(({ v, more }, i) => { const l = nameLogo(v.id, 23); return `<button class="svc-choice mid" type="button" data-svc="${i}">${l || `<span class="svc-lg">${svcTile(v)}<b>${esc(more ? v.more : v.name)}</b></span>`}<span class="hint">${esc(more && l ? v.more : v.what)}</span></button>`; }).join('')}</div>
    <p class="sheet-foot">TesFlix is its own project. These services don’t make, endorse or support it.</p></div>`;
  $('sheet').hidden = false;
  $('svc-x').onclick = closeSheet;
  card.querySelectorAll('[data-svc]').forEach(b => { b.onclick = async () => {
    const { v } = addChoices[Number(b.dataset.svc)];
    closeSheet();
    if (v.add.go) return goTo(v.add.go);
    await api(v.add.post, { body: v.add.body || {} }).catch(err => toast(err.message));
    forgetHome(); await reloadSession(); showSettings('sources');
  }; });
}

// A service signed in to whose account name the server hasn't read yet (Netflix, Apple TV and X read it off their own page,
// only while its tab is up; Xbox and YouTube TV ask again): the server is asked (once a visit: not again for two minutes)
// and the row filled in where it stands. A quiet placeholder holds the name's place only where the server said a read can
// be made now (session.nameNow); elsewhere the answer comes at once, and the row says nothing unless it brings a name.
const NAMED = new Set(['netflix', 'appletv', 'xbox', 'ytv', 'xcom']);
const NAME_SK = '<span class="sk sk-line sk-name" aria-hidden="true"></span>';
const naming = new Map(); // service id -> {p: the ask under way, at: when it was last answered}
const nameDue = (v) => { const n = naming.get(v.id); return NAMED.has(v.id) && !!session[v.flag] && !session[`${v.flag}As`] && (!n || !!n.p || Date.now() - n.at > 120e3); };
// (Sources: a row says whose account it is. That it is signed in goes without saying: only a row that isn't says so.)
const told = (detail) => String(detail || '').replace(/^Signed in( as )?|^Linked$/, '');
const nameSoon = (v) => (session.nameNow || []).includes(v.id);
function fillNames() {
  view.querySelectorAll('[data-name-of]').forEach(el => {
    const v = serviceOf(el.dataset.nameOf), key = `${v.flag}As`;
    let n = naming.get(v.id);
    if (!n || !n.p) {
      const p = api('/api/accounts/name', { body: { id: v.id } }).then(r => String((r && r.as) || ''), () => '');
      n = { p, at: 0 };
      naming.set(v.id, n);
      p.then(as => { if (as) session[key] = as; naming.set(v.id, { at: Date.now() }); });
    }
    n.p.then(as => {
      if (!el.isConnected) return; // (left, or drawn again: the new row asks the same question)
      if (as) el.textContent = as; else el.remove();
    });
  });
}

// A row with one thing to do does it wherever it is pressed (the button in it stays the one a keyboard reaches).
// Not a row whose button forgets or resets something: that takes the button itself.
view.addEventListener('click', (e) => {
  const row = e.target.closest('.set-row.tap');
  if (row && !e.target.closest('button, a, input')) row.querySelector('.btn-s').click();
});

let needsAt = 0; // when Sources last asked whether more can be added
export async function showSettings(section = 'sources', arg) {
  if (section === 'access' || section === 'friends') section = 'people'; // (their old addresses)
  if (section === 'phones') section = 'devices'; // (Settings → Phones became Devices, 2026-12-08)
  // What can be added may have changed since this page loaded (Chrome arrives a minute after the server starts,
  // and Spotify with it; the owner allows PlayStation Network): ask again while something is still held back.
  // Only the answer is looked at, and the session is taken again only if one of those has changed: taking it again
  // makes every source's Home be fetched before this page draws. At most every ten seconds (a tab tap redraws this page).
  if (section === 'sources' && Date.now() - needsAt > 10000 && SERVICES.some(v => v.needs && !v.fixed && !session[v.needs])) { // (`fixed`: held back by a server setting, which doesn't change while the server runs: nothing to ask again for)
    needsAt = Date.now();
    const now = await fetch('/api/session', { credentials: 'same-origin' }).then(r => r.json()).catch(() => null);
    if (now && SERVICES.some(v => v.needs && !v.fixed && !session[v.needs] && now[v.needs])) await reloadSession().catch(() => {});
  }
  await allSections().catch(() => {});
  chrome(true, 'settings');
  backdrop(HELD);
  if (section === 'car') section = 'about'; // old link
  if (section === 'source' && (!sources().some(x => x.id === arg) || sources().find(x => x.id === arg).shared || sources().find(x => x.id === arg).lent || (isFriend() && !['youtube', 'ytmusic', 'spotify', 'twitch', 'stremio'].includes(arg) && !sources().find(x => x.id === arg).live))) section = 'sources'; // (a friend opens what is their own: their sign-ins, and the Live TV they added)
  if (section === 'service' && !SERVICES.some(v => v.id === arg && ((v.signout && session[v.flag]) || (signedOutBy(v.id) && !(isFriend() && v.owner))))) section = 'sources'; // (a service signed in to, with a page here: Netflix, YouTube TV; or one that signed the person out, to sign in again or remove)
  if (section !== 'source' && section !== 'device' && section !== 'service' && !(section === 'scores' && session.scoresOk) && section !== 'sublang' && !setSections().some(s => s[0] === section)) section = 'sources'; // (Scores: a page of Playback's, only where the server has it, SCORES)
  // Your gaming PCs and PlayStations, listed with the sources (owner only).
  const games = !isFriend() && (section === 'sources' || section === 'device') ? await api('/api/games').catch(() => null) : null;
  const realGames = (pc) => pc.games.filter(g => g.source !== 'desktop' && g.source !== 'bigpicture').length;
  const consoles = (games && games.ps && games.ps.consoles) || [];
  const devs = games ? [
    ...games.pcs.map(pc => ({ kind: 'pc', id: pc.id, name: pc.name, hint: `Gaming PC · ${realGames(pc)} game${realGames(pc) === 1 ? '' : 's'}` })),
    ...consoles.map((c, i) => ({ kind: 'ps', id: c.id, hint: c.ps5 ? 'PlayStation 5' : 'PlayStation 4',
      name: !/^PS[45]-\d+$/i.test(c.name || '') && c.name ? c.name : (c.ps5 ? 'PS5' : 'PS4') + (consoles.filter(x => x.ps5 === c.ps5).length > 1 ? ` ${i + 1}` : '') })),
  ] : [];
  const dev = section === 'device' ? devs.find(d => `${d.kind}/${d.id}` === arg) : null;
  if (section === 'device' && !dev) section = 'sources';
  const devTile = (d) => svcTile(SERVICES.find(v => v.device === d.kind));
  const p = prefs();
  let body = '';
  if (section === 'sources') {
    // One tab per type (services.js), each listing what this person has; everything that can
    // still be added is behind the tab's one Add row (the chooser, addSheet()).
    const own = ['youtube', 'ytmusic', 'spotify', 'twitch', 'stremio'];
    const noticed = new Set((session.notices || []).map(n => n.id));
    const srcRow = (s) => {
      const out = noticed.has(s.id) || noticed.has((serviceOfKind(s.kind) || {}).id); // (the service ended this person's sign-in, or refused this source's own: lib/notices.js on the server)
      const l = nameLogo(s.kind, 19), plain = own.includes(s.kind) || s.name === s.kindLabel; // (plain: called what its service is, "Plex" once, not "Plex · Plex")
      const say = out ? 'Signed out. Sign in again.' : plain ? told(s.detail) : [l ? s.name : s.kindLabel, told(s.detail)].filter(Boolean).join(' · '); // (beside a logo, a server's own name is in the line under it)
      const inner = `${l ? '' : kindTile(s)}<span class="grow">${l || `<span class="set-label">${esc(s.name)}</span>`}${say ? `<span class="hint${out ? ' warn' : ''}">${esc(say)}</span>` : ''}</span>`;
      // A Plex server someone shares (a Plex friend's with the owner; for a friend, the owner's and any other shared with them)
      // opens its list of libraries, each turned on or off. A friend's own server and their Live TV open their page.
      if (s.lent) return `<div class="set-row src-row">${inner}</div>`; // (Live TV the owner shares with everyone: nothing of it is set here)
      if (s.shared || (isFriend() && s.id === 'plex')) return `<a class="set-row src-row" href="#/settings/libraries/${esc(s.id)}">${inner}${CHEVRON}</a>`;
      return isFriend() && !own.includes(s.kind) && !s.live && s.kind !== 'plex' ? `<div class="set-row src-row">${inner}</div>` : `<a class="set-row src-row" href="#/settings/source/${esc(s.id)}">${inner}${CHEVRON}</a>`;
    };
    const has = (svc) => svc.flag ? !!session[svc.flag] : svc.device ? devs.some(d => d.kind === svc.device) : sources().some(s => svc.kinds.includes(s.kind));
    const rowsOf = (type) => [
      ...sources().filter(s => inType(serviceOfKind(s.kind), type)).map(srcRow),
      ...(type === 'games' ? devs.map(d => `<a class="set-row src-row" href="#/settings/device/${d.kind}/${enc(d.id)}">${devTile(d)}<span class="grow"><span class="set-label">${esc(d.name)}</span><span class="hint">${esc(d.hint)}</span></span>${CHEVRON}</a>`) : []),
      ...SERVICES.filter(v => noticed.has(v.id) && inType(v, type) && !has(v) && !(isFriend() && v.owner)).map(v => `<a class="set-row src-row" href="#/settings/service/${esc(v.id)}">${svcName(v)}<span class="hint warn">Signed out</span></span>${CHEVRON}</a>`),
      ...SERVICES.filter(v => v.flag && inType(v, type) && has(v)).map(v => `<a class="set-row src-row" href="${v.signout ? `#/settings/service/${esc(v.id)}` : esc(v.manage)}">${svcName(v)}${nameDue(v) ? `<span class="hint" data-name-of="${esc(v.id)}">${nameSoon(v) ? NAME_SK : ''}</span>` : v.plain || session[`${v.flag}As`] ? `<span class="hint">${esc(v.plain ? v.what : session[`${v.flag}As`])}</span>` : ''}</span>${CHEVRON}</a>`),
    ];
    // What the chooser offers: not yet connected (or one more can be), this person's to add, and its conditions met.
    const addable = (type) => SERVICES.filter(v => inType(v, type) && !(isFriend() && v.owner) && (!v.needs || session[v.needs]) && (!v.after || has(SERVICES.find(x => x.id === v.after))) && (!has(v) || v.many));
    if (!TYPES[srcTab]) srcTab = 'watch';
    const rows = rowsOf(srcTab), adds = addable(srcTab);
    body = `<h1>Sources</h1>
      <div class="seg src-tabs" role="tablist">${Object.entries(TYPES).map(([t, n]) => `<button type="button" role="tab" data-src-tab="${t}" class="${t === srcTab ? 'on' : ''}" aria-selected="${t === srcTab}">${n}<span>${rowsOf(t).length}</span></button>`).join('')}</div>
      <div class="group">${rows.join('')}${adds.length ? `<button class="add-row" id="src-add" type="button">＋ Add to ${TYPES[srcTab]}…</button>` : rows.length ? '' : '<div class="set-row"><span class="hint">Nothing here yet.</span></div>'}</div>`;
    addChoices = adds.map(v => ({ v, more: has(v) }));
  } else if (section === 'source') {
    const s = sources().find(x => x.id === arg);
    const rows = s.kind === 'spotify'
      ? '<button class="set-row hold" data-act="sp-signout"><span class="fill"></span><span class="lbl">Hold to sign out of Spotify</span></button>'
      : s.kind === 'plexlive'
      ? `<a class="set-row" href="#/settings/groups/${esc(s.id)}"><span class="set-label grow">Channel groups</span>${s.hiddenGroups ? `<span class="hint">${s.hiddenGroups} hidden</span>` : ''}${CHEVRON}</a>
         <button class="set-row hold" data-act="plexlive-off"><span class="fill"></span><span class="lbl">Hold to turn off Plex Channels</span></button>`
      : s.kind === 'ytmusic'
      ? `${s.signedIn ? '' : '<a class="set-row act" href="#/yt-signin">Sign in to YouTube</a>'}
         <button class="set-row hold" data-act="ytm-off"><span class="fill"></span><span class="lbl">Hold to turn off YouTube Music</span></button>`
      : s.kind === 'stremio'
      ? `${(s.addons || []).map(a => `<div class="set-row"><span class="grow"><span class="set-label">${esc(a.name)}</span><span class="hint">${esc(a.host)}</span></span><button class="btn-s hold" data-addon="${esc(a.id)}" aria-label="Hold to remove ${esc(a.name)}"><span class="fill"></span><span class="lbl">Hold to remove</span></button></div>`).join('')}
         <a class="set-row act" href="#/add/stremio">Add an add-on by link</a>
         ${s.server !== undefined ? `<button class="set-row" data-act="st-server"><span class="set-label grow">Streaming server</span><span class="hint" id="st-server">${esc(s.server ? s.server.replace(/^https?:\/\//, '') : 'Not set')}</span>${CHEVRON}</button>
           <label class="set-row"><span class="grow"><span class="set-label">Friends’ torrents</span><span class="hint">Play through your streaming server</span></span><input type="checkbox" class="switch" id="st-friends" ${s.friendTorrents ? 'checked' : ''}></label>` : ''}
         ${s.signedIn ? '<button class="set-row hold" data-act="st-signout"><span class="fill"></span><span class="lbl">Hold to sign out of Stremio</span></button>' : '<a class="set-row act" href="#/stremio-signin">Sign in to Stremio</a>'}`
      : s.kind === 'twitch'
      ? `${s.signedIn ? '<button class="set-row act" data-act="tw-signout">Sign out of Twitch</button>' : '<a class="set-row act" href="#/twitch-signin">Sign in to Twitch</a>'}
         <button class="set-row hold" data-act="tw-remove"><span class="fill"></span><span class="lbl">Hold to turn off Twitch</span></button>`
      : s.kind === 'youtube'
      ? `${s.signedIn ? '<button class="set-row act" data-act="yt-signout">Sign out of YouTube</button>' : '<a class="set-row act" href="#/yt-signin">Sign in to YouTube</a>'}
         <button class="set-row hold" data-act="remove"><span class="fill"></span><span class="lbl">Hold to turn off YouTube</span></button>`
      : s.kind === 'streams'
      ? `${(s.streams || []).map(x => `<div class="set-row"><span class="grow"><span class="set-label">${esc(x.name)}</span><span class="hint">${esc(x.host)}</span></span><button class="btn-s hold" data-stream="${esc(x.id)}" aria-label="Hold to remove ${esc(x.name)}"><span class="fill"></span><span class="lbl">Hold to remove</span></button></div>`).join('')}
         <a class="set-row act" href="#/add/tv">Add a stream</a>
         <button class="set-row" data-act="rename"><span class="set-label grow">Name</span><span class="hint" id="src-name">${esc(s.name)}</span>${CHEVRON}</button>
         <button class="set-row hold" data-act="remove"><span class="fill"></span><span class="lbl">Hold to remove all</span></button>`
      : `<a class="set-row" href="#/settings/libraries/${esc(s.id)}"><span class="set-label grow">Libraries</span>${CHEVRON}</a>
         ${s.live ? `<button class="set-row act" data-act="refresh"><span class="grow">Refresh lineup</span></button>
           <a class="set-row" href="#/settings/groups/${esc(s.id)}"><span class="set-label grow">Channel groups</span>${s.hiddenGroups ? `<span class="hint">${s.hiddenGroups} hidden</span>` : ''}${CHEVRON}</a>` : ''}
         <button class="set-row" data-act="rename"><span class="set-label grow">Name</span><span class="hint" id="src-name">${esc(s.name)}</span>${CHEVRON}</button>
         ${isFriend() && s.kind === 'plex' ? '' : '<button class="set-row hold" data-act="remove"><span class="fill"></span><span class="lbl">Hold to remove source</span></button>'}`;
    body = `<a class="set-back" href="#/settings/sources">${BACK_SVG}Sources</a>
      <div class="src-title">${srcHead(s.kind, kindTile(s), s.name, s.kindLabel)}</div>
      <div class="group" data-sk="${esc(s.id)}">${rows}</div>`;
  } else if (section === 'service') {
    // A service that is a sign-in only (it has no source of its own): whose account, a way in, and signing out. One that
    // signed the person out: signing in again, or removing it (its notice goes, and the settings button's tip with it).
    const v = SERVICES.find(x => x.id === arg), as = session[`${v.flag}As`];
    body = !(v.flag && session[v.flag]) ? `<a class="set-back" href="#/settings/sources">${BACK_SVG}Sources</a>
      <div class="src-title">${srcHead(v.id, svcTile(v), v.name, v.name)}</div>
      <div class="group">
        <div class="set-row"><span class="set-label grow">Signed out</span></div>
        <button class="set-row act" type="button" data-renew="${esc(v.id)}">Sign in to ${esc(v.name)}</button>
        <button class="set-row hold" id="svc-remove"><span class="fill"></span><span class="lbl">Hold to remove ${esc(v.name)}</span></button>
      </div>` : `<a class="set-back" href="#/settings/sources">${BACK_SVG}Sources</a>
      <div class="src-title">${srcHead(v.id, svcTile(v), v.name, v.name)}</div>
      <div class="group">
        <div class="set-row"><span class="set-label grow">Signed in</span>${as ? `<span class="hint">${esc(as)}</span>` : nameDue(v) ? `<span class="hint" data-name-of="${esc(v.id)}">${nameSoon(v) ? NAME_SK : ''}</span>` : ''}</div>
        <a class="set-row act" href="${esc(v.manage)}">Open ${esc(v.name)}</a>
        <button class="set-row hold" id="svc-signout"><span class="fill"></span><span class="lbl">Hold to sign out of ${esc(v.name)}</span></button>
      </div>`;
  } else if (section === 'device') {
    const what = dev.kind === 'pc' ? 'PC' : 'PlayStation';
    body = `<a class="set-back" href="#/settings/sources">${BACK_SVG}Sources</a>
      <div class="src-title">${devTile(dev)}<h1>${esc(dev.name)}</h1></div>
      <div class="group">
        <div class="set-row"><span class="set-label grow">Status</span><span class="g-status" id="dev-status"><span class="dot"></span>Checking…</span></div>
        <div class="set-row"><span class="set-label grow">${dev.kind === 'pc' ? 'Games' : 'Console'}</span><span class="hint">${esc(dev.kind === 'pc' ? dev.hint.replace(/^Gaming PC · /, '') : dev.hint)}</span></div>
        <button class="set-row hold" data-act="dev-remove"><span class="fill"></span><span class="lbl">Hold to remove this ${what}</span></button>
      </div>
      <p class="muted">${dev.kind === 'pc' ? 'TesFlix for PC stays installed on the PC. To link it again, add it under Sources → Games.' : 'To link it again, add it under Sources → Games.'}</p>`;
  } else if (section === 'playback') {
    body = `<h1>Playback</h1>
      <p class="group-h">Video quality</p>
      <div class="group"><div class="set-row col">${seg('quality', p.quality, [['auto', 'Auto'], ['1080', '1080p'], ['720', '720p'], ['480', '480p'], ['360', '360p']])}
        <span class="hint">Auto follows your connection speed.</span></div></div>
      ${isFriend() && !session.xbox && !session.gfn && !session.psn ? '' : `<p class="group-h">Game quality</p>
      <div class="group" id="gq">${gameRows()}</div>`}
      <p class="group-h">Player</p>
      <div class="group">
        ${toggle('resume', p.resume, 'Resume where you left off')}
        ${toggle('autoNext', p.autoNext, 'Play the next episode')}
        ${toggle('skipIntro', p.skipIntro, 'Skip intros automatically', 'Where your server has found them')}
        ${toggle('skipCredits', p.skipCredits, 'Skip credits automatically')}
</div>
      <p class="group-h">Subtitles</p>
      <div class="group"><div class="set-row col"><span class="set-label">Show</span>${seg('subMode', p.subMode, [['off', 'Off'], ['other', 'Other languages'], ['always', 'Always']])}
        <span class="hint">Other languages: only for speech that isn’t in yours.</span></div>
        <a class="set-row" href="#/settings/sublang"><span class="set-label grow">Language</span><span class="hint">${esc(langSay(p.subLang))}</span>${CHEVRON}</a>
        <div class="set-row col"><span class="set-label">Size</span>${seg('capSize', p.capSize, [['s', 'Small'], ['m', 'Standard'], ['l', 'Large']])}
        <div class="cap-preview cap-${esc(p.capSize)}"><span>Subtitles look like this.</span></div></div></div>`;
  } else if (section === 'sublang') {
    // The subtitles' language (playback.js autoSub): each named in English, and in itself where that differs.
    const langs = SUB_LANGS.includes(p.subLang) ? SUB_LANGS : [p.subLang, ...SUB_LANGS];
    body = `<a class="set-back" href="#/settings/playback">${BACK_SVG}Playback</a>
      <h1>Subtitle language</h1><div class="group" role="radiogroup" aria-label="Subtitle language">${langs.map(c => `<button type="button" class="set-row lang-row" role="radio" aria-checked="${c === p.subLang}" data-lang="${esc(c)}"><span class="set-label grow">${esc(langSay(c))}</span>${c === p.subLang ? CHECK : ''}</button>`).join('')}</div>`;
  } else if (section === 'scores') {
    body = `<h1>Scores</h1><div id="sc-set"><div class="group">${'<div class="set-row"><span class="grow"><span class="sk sk-line"></span></span></div>'.repeat(3)}</div></div>`;
  } else if (section === 'browser') {
    body = `<h1>Browser</h1><div id="br-set"><div class="group">${'<div class="set-row"><span class="grow"><span class="sk sk-line"></span></span></div>'.repeat(2)}</div></div>`;
  } else if (section === 'people') {
    body = `<h1>People</h1><div id="people"><div class="group">${'<div class="set-row who"><span class="sk sk-av"></span><span class="grow"><span class="sk sk-line"></span></span></div>'.repeat(3)}</div></div>`;
  } else if (section === 'devices') {
    // The other devices: everyone following this screen, however it joined (signed in as a following screen, or a tablet
    // or phone watching along with a code), in one list with each one's level; then phone remotes.
    body = `<h1>Devices</h1>
      <p class="group-h">Joined to this screen</p>
      <div class="group" id="scr-list">${SCREEN_ROW_SK.repeat(2)}</div>
      <p class="group-h">Phone remotes</p>
      <div class="group" id="rm-list">
        <div class="set-row tap"><span class="grow"><span class="set-label">Phones</span><span class="hint">Queue or Control, with a code</span></span><button class="btn-s" id="pair-remote">Join</button></div>
        <div class="set-row" id="rm-on"${remoteCount ? '' : ' hidden'}><span class="grow"><span class="set-label">Connected</span><span class="hint live-count"></span></span><button class="btn-s hold" id="kick-remotes"><span class="fill"></span><span class="lbl">Hold to disconnect all</span></button></div>
      </div>
      <p class="group-h">Keep phones</p>
      <div class="group"><div class="set-row col"><div class="seg" role="radiogroup" data-keep>${[['day', 'For the day'], ['idle', 'Until idle 30 minutes']].map(([v, label]) => `<button type="button" role="radio" aria-checked="${v === (session.phoneKeep || 'day')}" class="${v === (session.phoneKeep || 'day') ? 'on' : ''}" data-v="${v}">${label}</button>`).join('')}</div>
        <span class="hint wrap">${(session.phoneKeep || 'day') === 'idle' ? 'A phone that does nothing for 30 minutes is disconnected. For passengers who come and go.' : 'Phones stay until the screen has been off for two hours. For family.'}</span></div></div>`;
  } else if (section === 'display') {
    const role = screenRole || 'front';
    body = `<h1>Display</h1>
      <p class="group-h">This screen</p>
      <div class="group" id="this-screen"><button class="set-row" type="button" id="scr-name"><span class="set-label grow">Name</span><span class="hint" id="scr-name-v">${esc(myScreen.name || '')}</span>${CHEVRON}</button>
        <div class="set-row col"><div class="seg" role="radiogroup" aria-label="This screen" data-screen>${[['front', 'Main'], ['rear', 'Joined']].map(([v, label]) => `<button type="button" role="radio" aria-checked="${v === role}" class="${v === role ? 'on' : ''}" data-v="${v}">${label}</button>`).join('')}</div>
        <span class="hint">${role === 'rear' ? 'Shows what a main screen plays, or plays its own with headphones.' : 'Other screens can join this one.'}</span></div>
        ${role === 'rear' ? `<button class="set-row" type="button" id="scr-follows"><span class="grow"><span class="set-label">Joined to</span><span class="hint" id="scr-follows-net"></span></span><span class="hint" id="scr-follows-v"></span>${CHEVRON}</button>` : ''}
        </div>
      <p class="group-h">Controller</p>
      <div class="group"><div class="set-row col">${seg('pad', p.pad, [['all', 'Everywhere'], ['pages', 'Not in videos'], ['off', 'Only games']])}
        <span class="hint wrap">What a paired controller moves on this screen. A game always gets it.</span></div></div>
      <div class="group">${toggle('flat', p.flat, 'Reduce glass effects', 'For older vehicles')}
      ${toggle('details', p.details, 'Show playback details')}
      <div class="set-row tap" id="fs-row"><span class="grow"><span class="set-label">Full screen</span>${isTesla ? '<span class="hint">Hides the vehicle’s browser bar.</span>' : ''}</span><button class="btn-s" id="fs-set">Go full screen</button></div></div>
      ${dockApps().length ? `<p class="group-h">Dock</p>
      <div class="group">${dockApps().map(x => `<label class="set-row pin-row"><span class="app-g">${x.icon}</span><span><span class="set-label">${esc(x.name)}</span>${x.small ? `<span class="hint">${esc(x.small)}</span>` : ''}</span><input type="checkbox" class="switch" data-pin="${esc(x.id)}" ${pins().includes(x.id) ? 'checked' : ''}></label>`).join('')}</div>
      <p class="hint diag-note">Pin up to ${MAX_PINS} to the dock. They follow you to any vehicle. In the dock, holding a tile does the same.</p>` : ''}`;
  } else if (section === 'diagnostics') {
    body = `<h1>Diagnostics</h1>
      ${isFriend() ? '' : `<div class="group" id="diag"><div class="set-row muted">Checking…</div></div>
      <p class="group-h">Your services and devices</p>
      <div class="group" id="diag-src"><div class="set-row muted">Asking each one…</div></div>`}
      <p class="group-h">This screen</p>
      <div class="group"><div id="diag-screen"></div><div class="set-row tap"><span class="grow"><span class="set-label">Speed from the server to this screen</span><span class="hint" id="speed-out">A 6-second test. It uses up to 60 MB of data.</span></span><button class="btn-s" id="speed-check">Check</button></div>
      <div class="set-row tap"><span class="grow"><span class="set-label">Vehicle’s position</span><span class="hint" id="loc-out">Checks for GPS position, speed and heading. Nothing leaves the screen.</span></span><button class="btn-s" id="loc-check">Check</button></div></div>
      <div class="group diag-admin" id="diag-admin" hidden><a class="set-row" href="/admin" target="_blank" rel="noopener"><span class="grow"><span class="set-label">Admin page</span><span class="hint">Problems, sessions, speed and people</span></span>${CHEVRON}</a></div>`; // (the owner's alone: Diagnostics shows it when the server says this sign-in may open it)
  } else {
    body = `<h1>About</h1>
      <div class="group">
        <div class="set-row"><span class="set-label grow">Version</span><span class="hint">${versionLinks(session.version || '', session.repo)}</span></div>
        ${session.custom ? `<div class="set-row"><span class="grow"><span class="set-label">${esc(session.custom)}</span><span class="hint">${Number(session.release) > 0 ? (/^https:\/\//.test(String(session.repo || '')) ? `<a class="link" href="${esc(session.repo)}/releases" target="_blank" rel="noopener">Release ${Number(session.release)}</a> · ` : `Release ${Number(session.release)} · `) : ''}${/^https:\/\//.test(String(session.repo || '')) ? `<a class="link" href="${esc(session.repo)}" target="_blank" rel="noopener">${esc(String(session.repo).replace(/^https:\/\//, ''))}</a>` : ''}${/^https:\/\//.test(String(session.upstream || '')) ? ` · built on <a class="link" href="${esc(session.upstream)}" target="_blank" rel="noopener">TesFlix</a>` : ''}</span></span></div>` : ''}
        ${isStale() ? `<div class="set-row tap"><span class="grow"><span class="set-label">This screen is behind</span><span class="hint">It is still running build ${esc(myBuild())}.</span></span><button class="btn-s" id="reload-now">Reload</button></div>` : ''}
        ${session.update && session.update.available ? `<div class="set-row"><span class="grow"><span class="set-label">Update available</span><span class="hint">Build ${esc(session.update.latest)} is out. On Unraid: Docker → Check for Updates → Apply Update.</span></span><span class="dot ok"></span></div>` : ''}
        <div class="set-row"><span class="grow"><span class="set-label">Sign out of this screen</span><span class="hint">Other vehicles stay signed in.</span></span><button class="btn-s hold" id="logout"><span class="fill"></span><span class="lbl">Hold to sign out</span></button></div>
      </div>
      ${releasesFor().length || tourFor().length ? `<p class="group-h">What’s new</p><div class="group">${tourFor().length ? `<button class="set-row" type="button" id="tour-row"><span class="grow"><span class="set-label">Welcome tour</span></span>${CHEVRON}</button>` : ''}${releasesFor().map(r => `<button class="set-row" type="button" data-news="${esc(r.id)}"><span class="grow"><span class="set-label">${esc(r.when)}</span><span class="hint">${esc(r.names.join(' · '))}</span></span>${CHEVRON}</button>`).join('')}</div>` : ''}`;
  }
  view.innerHTML = `<div class="settings"><nav class="set-nav glass" aria-label="Settings">${setNav(section === 'source' || section === 'device' || section === 'service' ? 'sources' : section === 'sublang' ? 'playback' : section)}</nav><div class="set-main fade-in">${body}</div></div>`;
  wireSettings();
  fillNames();
  if (section === 'diagnostics') { runDiagnostics(); $('loc-check').onclick = checkLocation; if ($('speed-check')) $('speed-check').onclick = checkSpeed; }
  if (section === 'service') {
    const v = SERVICES.find(x => x.id === arg);
    if ($('svc-signout')) holdButton($('svc-signout'), async () => {
      forgetHome();
      try { await api(v.signout, { body: {} }); toast(`Signed out of ${v.name}`); } catch (err) { toast(err.message); }
      await reloadSession().catch(() => {});
      goTo('#/settings/sources');
    });
    if ($('svc-remove')) holdButton($('svc-remove'), async () => {
      forgetHome();
      if (v.signout) await api(v.signout, { body: {} }).catch(() => {}); // (anything of it still kept on the server goes too)
      try { await api('/api/notices/clear', { body: { ids: [v.id] } }); toast(`${v.name} removed`); } catch (err) { toast(err.message); }
      await reloadSession().catch(() => {});
      goTo('#/settings/sources');
    });
    return;
  }
  if (section === 'device') {
    api(`/api/games/${dev.kind}/${enc(dev.id)}/status`).then(st => setStatus($('dev-status'), dev.kind === 'pc' ? pcStatus(st) : psStatus(st))).catch(() => setStatus($('dev-status'), 'off'));
    holdButton(view.querySelector('[data-act="dev-remove"]'), async () => {
      // Already gone (removed on another screen) counts as done.
      try { await api(`/api/games/${dev.kind}/${enc(dev.id)}/remove`, { body: {} }); } catch (err) { if (err.status !== 404) { toast(err.message); return; } }
      toast(dev.kind === 'pc' ? 'PC removed' : 'PlayStation removed');
      goTo('#/settings/sources');
    });
  }
  if (section === 'people') renderPeople();
  if (section === 'scores') renderScores();
  if (section === 'browser') renderBrowserSet();
  if (section === 'sublang') view.querySelectorAll('.lang-row').forEach(b => b.addEventListener('click', () => { pref.set('subLang', b.dataset.lang); if (history.length > 1) history.back(); else goTo('#/settings/playback', true); })); // (back to Playback, not a second Playback on top of it)
  if ($('fs-set')) { $('fs-set').onclick = goFullscreen; renderFs(); }
  if (section === 'display') wireThisScreen();
  if (section === 'devices') {
    renderScreens();
    renderRemoteCount();
    renderPhones(); // (each phone paired, with Remove)
    $('pair-remote').onclick = () => showRemotePair();
    holdButton($('kick-remotes'), disconnectRemotes);
    view.querySelector('.seg[data-keep]').addEventListener('click', async (e) => {
      const b = e.target.closest('button[data-v]');
      if (!b) return;
      try { await api('/api/phone-keep', { body: { keep: b.dataset.v } }); await reloadSession(); showSettings('devices'); } catch (err) { toast(err.message); }
    });
  }
}

// ---- Settings → Playback → Scores: each person's own (lib/scores.js), saved as each control changes ----------------------------
// The switch; the leagues as chips; favorite teams found by name in the chosen leagues' team lists (each asked for once,
// when the search is first used) and kept as chips, a tap on one taking it off; how the strip moves; spoilers.
let scSet = null, scLeagues = [];
const scTeams = new Map(); // league id -> its teams (a promise), for the search and the chosen teams' logos
const teamsOf = (id) => { if (!scTeams.has(id)) scTeams.set(id, api(`/api/scores/teams?league=${enc(id)}`).then(r => r.teams || [], () => { scTeams.delete(id); return []; })); return scTeams.get(id); };
const scLogo = (u) => (u ? `<img src="${esc(sized(u, 96, 96))}" alt="">` : '');
const scName = (id) => (scLeagues.find(l => l.id === id) || {}).name || '';
function scRow(key, on, label, hint) {
  return `<label class="set-row"><span><span class="set-label">${esc(label)}</span><span class="hint">${esc(hint)}</span></span><input type="checkbox" class="switch" data-sc="${key}" aria-label="${esc(label)}" ${on ? 'checked' : ''}></label>`;
}
// Browser's start page (lib/devbrowse.js): where it opens fresh and where its Home goes; Google until one is set.
async function renderBrowserSet() {
  const box = $('br-set');
  if (!box) return;
  let r; try { r = await api('/api/browse/start'); }
  catch (err) { if (box.isConnected) box.innerHTML = `<div class="group"><div class="set-row"><span class="hint">${esc(err.message)}</span></div></div>`; return; }
  if (!box.isConnected) return;
  const shown = (u) => String(u || '').replace(/^https:\/\//, '').replace(/\/$/, '');
  box.innerHTML = `<p class="group-h">Start page</p>
    <div class="group"><form class="set-row br-start" id="br-form"><input class="field-s grow" id="br-start" type="text" inputmode="url" enterkeyhint="done" autocapitalize="off" autocorrect="off" spellcheck="false" aria-label="Start page" value="${esc(shown(r.start))}"><button class="btn-s" type="submit">Save</button></form>
      <div class="set-row"><span class="hint wrap grow">Where Browser opens fresh, and where its Home goes. Words typed in its address box are searched on Google.</span>${r.set ? '<button class="btn-s" type="button" id="br-google">Use Google</button>' : ''}</div></div>
    <p class="group-h">Favorites</p>
    <div class="group" id="br-favs">${(r.favs || []).length ? r.favs.map(f => `<div class="set-row"><span class="grow"><span class="set-label">${esc(f.name)}</span><span class="hint">${esc(shown(f.url))}</span></span><button class="btn-s" type="button" data-br-mv="${esc(f.url)}">Rename</button><button class="btn-s" type="button" data-br-rm="${esc(f.url)}">Remove</button></div>`).join('')
      : '<div class="set-row"><span class="hint wrap">Pin a site with the star in Browser’s address box. Order them in Browser: hold one, or Edit.</span></div>'}</div>
    <p class="group-h">Suggestions</p>
    <div class="group"><div class="set-row"><span class="grow"><span class="set-label">Sites you’ve been to</span><span class="hint wrap">Browser fills in the address box from them. Clear cookies forgets them too.</span></span>${r.sites ? `<button class="btn-s" type="button" id="br-forget">Forget ${r.sites === 1 ? 'one site' : `${r.sites} sites`}</button>` : '<span class="hint">None yet</span>'}</div></div>
    <p class="group-h">Sign-ins</p>
    <div class="group"><label class="set-row"><span><span class="set-label">Share my TesFlix sign-ins</span><span class="hint">Your services open signed in.</span></span><input type="checkbox" class="switch" id="br-share" aria-label="Share my TesFlix sign-ins" ${r.share ? 'checked' : ''}></label></div>
    <p class="group-h">Remove</p>
    <div class="group"><button class="set-row hold" type="button" id="br-remove"><span class="fill"></span><span class="lbl">Hold to remove Browser</span></button>
      <button class="set-row hold" type="button" id="br-wipe"><span class="fill"></span><span class="lbl">Hold to remove it with its cookies and favorites</span></button></div>`;
  const remove = (clear) => async () => {
    try { await api('/api/browse/remove', { body: { clear } }); toast('Browser removed'); } catch (err) { toast(err.message); }
    await reloadSession().catch(() => {});
    goTo('#/settings/sources');
  };
  holdButton($('br-remove'), remove(false)); holdButton($('br-wipe'), remove(true));
  $('br-share').onchange = async (e) => { const on = e.target.checked; try { await api('/api/browse/share', { body: { on } }); } catch (err) { e.target.checked = !on; toast(err.message); } };
  const save = async (start) => {
    try { await api('/api/browse/start', { body: { start } }); toast(start ? 'Start page saved' : 'Start page is Google'); renderBrowserSet(); }
    catch (err) { toast(err.message); }
  };
  $('br-form').onsubmit = (e) => { e.preventDefault(); $('br-start').blur(); save($('br-start').value.trim()); };
  if ($('br-google')) $('br-google').onclick = () => save('');
  if ($('br-forget')) $('br-forget').onclick = async () => { try { await api('/api/browse/sites/forget', { body: {} }); toast('Sites forgotten'); renderBrowserSet(); } catch (err) { toast(err.message); } };
  $('br-favs').onclick = async (e) => {
    const mv = e.target.closest('[data-br-mv]');
    if (mv) { // (its name becomes a box in its place: Enter or leaving it saves, Escape doesn't)
      const row = mv.closest('.set-row'), label = row.querySelector('.set-label'), f = (r.favs || []).find(x => x.url === mv.dataset.brMv);
      if (!f || !label) return;
      const box = document.createElement('input');
      box.className = 'field-s'; box.maxLength = 20; box.value = f.name; box.enterKeyHint = 'done'; box.setAttribute('aria-label', `New name for ${f.name}`);
      label.replaceWith(box); mv.hidden = true; box.focus(); box.select();
      let done = false;
      const save = async () => {
        if (done) return; done = true;
        const name = box.value.trim();
        if (!name || name === f.name) { renderBrowserSet(); return; }
        try { await api('/api/browse/favs/rename', { body: { url: f.url, name } }); toast('Favorite renamed'); } catch (err) { toast(err.message); }
        renderBrowserSet();
      };
      box.addEventListener('keydown', (k) => { if (k.key === 'Enter') { k.preventDefault(); save(); } if (k.key === 'Escape') { done = true; renderBrowserSet(); } });
      box.addEventListener('blur', save);
      return;
    }
    const b = e.target.closest('[data-br-rm]');
    if (!b) return;
    try { await api('/api/browse/favs/remove', { body: { url: b.dataset.brRm } }); toast('Favorite removed'); renderBrowserSet(); } catch (err) { toast(err.message); }
  };
}
async function renderScores() {
  const box = $('sc-set');
  if (!box) return;
  try { const r = await api('/api/scores/settings'); scSet = r.settings; scLeagues = r.leagues || []; }
  catch (err) { if (box.isConnected) box.innerHTML = `<div class="group"><div class="set-row"><span class="hint">${esc(err.message)}</span></div></div>`; return; }
  if (!box.isConnected) return;
  const s = scSet;
  box.innerHTML = `<div class="group">${scRow('on', s.on, 'Scores', 'A strip of live scores under the player’s picture, and on pages if you choose below.')}</div>
    <div class="sc-needs${s.on ? '' : ' off'}" id="sc-needs"${s.on ? '' : ' inert'}>
    <p class="group-h">Leagues</p>
    <div class="group"><div class="set-row"><div class="chips sc-chips" role="group" aria-label="Leagues">${scLeagues.map(l => `<button type="button" class="chip${s.leagues.includes(l.id) ? ' on' : ''}" data-lg="${esc(l.id)}" aria-pressed="${s.leagues.includes(l.id)}">${scLogo(l.logo)}${esc(l.name)}</button>`).join('')}</div></div></div>
    <p class="group-h">Favorite teams</p>
    <div class="group"><div class="set-row col"><input class="field-s sc-find" id="sc-find" type="search" placeholder="Find a team" aria-label="Find a team" autocomplete="off" spellcheck="false" enterkeyhint="search">
      <div class="chips sc-chips" id="sc-found" role="group" aria-label="Teams found" hidden></div><div class="chips sc-chips" id="sc-favs" role="group" aria-label="Favorite teams"></div></div>
      <div class="set-row col" id="sc-pinrow" hidden><span><span class="set-label">Pinned in the strip</span><span class="hint">On a day they play, they stay at the strip’s left in their own colour, and a score shows the moment it lands. Two show at a time; more take turns.</span></span>
        <div class="chips sc-chips" id="sc-pinsel" role="group" aria-label="Pinned teams"></div></div>
      ${scRow('favFirst', s.favFirst, 'Favorites first', 'Their games lead each league.')}</div>
    <p class="group-h">The strip</p>
    <div class="group"><div class="set-row"><span><span class="set-label">Movement</span><span class="hint">Scrolling can be dragged; it waits a few seconds after you let go.</span></span>
      <div class="seg sc-seg" role="radiogroup" aria-label="Movement" data-sc="move">${[['scroll', 'Scrolling'], ['page', 'A page at a time']].map(([v, label]) => `<button type="button" role="radio" aria-checked="${v === s.move}" class="${v === s.move ? 'on' : ''}" data-v="${v}">${label}</button>`).join('')}</div></div>
      ${scRow('spoilers', s.spoilers, 'Show spoilers', 'Off blurs the scores of games still being played.')}
      ${scRow('gameDays', s.gameDays, 'Only on game days', 'Shows on a day one of your favorite teams plays.')}
      ${scRow('pinsOnly', s.pinsOnly, 'Pinned teams only', 'Hides the other games: your pinned teams fill the strip.')}
      <div class="set-row"><span><span class="set-label">On pages too</span><span class="hint">At the foot of every page, not only in the player.</span></span>
        <div class="seg sc-seg" role="radiogroup" aria-label="On pages too" data-sc="pages">${[['off', 'Off'], ['playing', 'While a favorite plays'], ['always', 'Always']].map(([v, label]) => `<button type="button" role="radio" aria-checked="${v === s.pages}" class="${v === s.pages ? 'on' : ''}" data-v="${v}">${label}</button>`).join('')}</div></div></div>
    </div>`;
  drawFavs();
  for (const id of new Set(s.teams.map(t => t.league))) teamsOf(id).then(() => drawFavs()); // (their logos)
  // Each change is made here first (so a second made quickly builds on it: two teams added at once are both kept) and
  // saved one after another. One not saved: the controls are drawn again as last saved.
  let saved = { ...scSet }, line = Promise.resolve(), queued = 0;
  const needs = () => { const n = $('sc-needs'); if (n) { n.classList.toggle('off', !scSet.on); n.inert = !scSet.on; } }; // (greyed out, and out of reach of keys too)
  const redraw = () => {
    box.querySelectorAll('input.switch[data-sc]').forEach(i => { i.checked = !!scSet[i.dataset.sc]; });
    box.querySelectorAll('[data-lg]').forEach(b => { const on = scSet.leagues.includes(b.dataset.lg); b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
    for (const k of ['move', 'pages']) box.querySelectorAll(`.seg[data-sc="${k}"] button`).forEach(x => { const on = x.dataset.v === scSet[k]; x.classList.toggle('on', on); x.setAttribute('aria-checked', String(on)); });
    needs(); drawFavs();
  };
  const save = (patch) => {
    scSet = { ...scSet, ...patch }; queued++;
    needs();
    line = line.then(async () => {
      try { saved = (await api('/api/scores/settings', { body: patch })).settings; scoresChanged(saved); if (queued === 1) { scSet = saved; drawFavs(); } }
      catch (err) { toast(err.message); scSet = { ...saved }; if (box.isConnected) redraw(); }
      finally { queued--; }
    });
    return line;
  };
  box.querySelectorAll('input.switch[data-sc]').forEach(i => { i.onchange = () => save({ [i.dataset.sc]: i.checked }); });
  for (const k of ['move', 'pages']) box.querySelector(`.seg[data-sc="${k}"]`).addEventListener('click', (e) => {
    const b = e.target.closest('button[data-v]'); if (!b) return;
    b.parentElement.querySelectorAll('button').forEach(x => { const on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-checked', String(on)); });
    save({ [k]: b.dataset.v });
  });
  box.querySelectorAll('[data-lg]').forEach(b => { b.onclick = () => {
    const on = !b.classList.contains('on');
    b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on));
    save({ leagues: [...box.querySelectorAll('[data-lg].on')].map(x => x.dataset.lg) });
  }; });
  // Find a team: by name or short name, in the chosen leagues (in all of them while none is chosen); a tap adds it.
  let found = [], seq = 0;
  const find = $('sc-find'), list = $('sc-found');
  const look = async () => {
    const q = find.value.trim().toLowerCase(), me = ++seq;
    if (q.length < 2) { list.hidden = true; list.innerHTML = ''; return; }
    const ids = scSet.leagues.length ? scSet.leagues : scLeagues.map(l => l.id);
    const all = (await Promise.all(ids.map(async id => (await teamsOf(id)).map(t => ({ ...t, league: id }))))).flat();
    if (me !== seq || !list.isConnected) return;
    const has = new Set(scSet.teams.map(t => `${t.league}|${t.id}`));
    found = all.filter(t => !has.has(`${t.league}|${t.id}`) && (t.name.toLowerCase().includes(q) || t.abbr.toLowerCase() === q)).slice(0, 8);
    list.innerHTML = found.length ? found.map((t, i) => `<button type="button" class="chip" data-add="${i}">${scLogo(t.logo)}${esc(t.name)} · ${esc(scName(t.league))}</button>`).join('') : '<span class="hint">No team by that name.</span>';
    list.hidden = false;
  };
  let typing = 0;
  find.addEventListener('input', () => { clearTimeout(typing); typing = setTimeout(look, 150); });
  list.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-add]'); if (!b) return;
    const t = found[Number(b.dataset.add)]; if (!t) return;
    find.value = ''; list.hidden = true; list.innerHTML = '';
    save({ teams: [...scSet.teams, { league: t.league, id: t.id, abbr: t.abbr, name: t.name }] });
    drawFavs();
  });
  $('sc-pinsel').addEventListener('click', (e) => {
    const b = e.target.closest('[data-pin]'); if (!b) return;
    const k = b.dataset.pin, t = scSet.teams.find(x => `${x.league}|${x.id}` === k); if (!t) return;
    save({ teams: scSet.teams.map(x => (`${x.league}|${x.id}` === k ? { ...x, pin: !x.pin } : x)) });
    drawFavs();
  });
  $('sc-favs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-rm]'); if (!b) return;
    save({ teams: scSet.teams.filter(t => `${t.league}|${t.id}` !== b.dataset.rm) });
    drawFavs();
  });
}
// The chosen teams, each a chip with its logo (once its league's list is here) and an × to take it off.
async function drawFavs() {
  const box = $('sc-favs');
  if (!box || !scSet) return;
  const lists = new Map(await Promise.all([...new Set(scSet.teams.map(t => t.league))].filter(id => scTeams.has(id)).map(async id => [id, await scTeams.get(id)])));
  if (!box.isConnected) return;
  box.innerHTML = scSet.teams.map(t => { const full = (lists.get(t.league) || []).find(x => x.id === t.id);
    return `<button type="button" class="chip on" data-rm="${esc(`${t.league}|${t.id}`)}" aria-label="Remove ${esc(t.name)}">${scLogo(full && full.logo)}${esc(t.abbr)} · ${esc(scName(t.league))}<span class="sc-x" aria-hidden="true">✕</span></button>`; }).join('');
  box.hidden = !scSet.teams.length;
  // Which of them are pinned in the strip: a chip each, on when pinned.
  const row = $('sc-pinrow'), sel = $('sc-pinsel');
  if (row && sel) {
    row.hidden = !scSet.teams.length;
    sel.innerHTML = scSet.teams.map(t => { const full = (lists.get(t.league) || []).find(x => x.id === t.id);
      return `<button type="button" class="chip${t.pin ? ' on' : ''}" data-pin="${esc(`${t.league}|${t.id}`)}" aria-pressed="${!!t.pin}">${scLogo(full && full.logo)}${esc(t.abbr)}</button>`; }).join('');
  }
}

// ---- Settings → Display: this screen's name, and which main screen it follows -------------------------------------
// The name is the server's (lib/remote.js screenName: "Tesla", "Tesla rear", "iPad"… until renamed here); a following
// screen's "Follows" row opens the picker (public/follow.js showPicker).
export const myScreen = { name: '' };
export function setMyScreenName(n) { myScreen.name = n || myScreen.name; const v = $('scr-name-v'); if (v) v.textContent = myScreen.name; }
async function wireThisScreen() {
  const row = $('scr-name');
  if (row) row.onclick = () => {
    const form = document.createElement('form');
    form.className = 'set-row rename';
    form.innerHTML = `<span class="set-label">Name</span><input class="field-s" maxlength="30" autocapitalize="words" spellcheck="false" aria-label="This screen’s name" value="${esc(myScreen.name)}"><button class="btn-s">Save</button>`;
    row.replaceWith(form);
    const inp = form.querySelector('input'); inp.focus(); inp.select();
    form.onsubmit = async (e) => {
      e.preventDefault();
      try { const r = await api('/api/car/name', { body: { car: carId, name: inp.value } }); myScreen.name = r.name; toast('Renamed'); showSettings('display'); }
      catch (err) { toast(err.message); }
    };
  };
  if (!$('scr-follows')) return;
  $('scr-follows').onclick = () => showPicker(true);
  try {
    const m = ((await api(`/api/car/mains?car=${enc(carId)}`)).mains || []).find(x => x.following || x.picked) || null;
    if ($('scr-follows-v')) { $('scr-follows-v').textContent = m ? m.name : 'Choose'; $('scr-follows-net').textContent = m ? (m.near ? 'This network' : 'Another network') : ''; }
  } catch {}
}

// ---- Settings → Devices: everyone following this screen ------------------------------------------------------------
// This screen first; then screens asking to follow it, from any network (Not now, Hold to allow); then each screen it
// allowed and each watch-along device (one row for a device that is both): its name, whether it is following now (or on
// its own, or off), how it joined and from which network, its level, Stop (a screen following now: on its own until this
// title ends) and Remove (a screen must ask again; a device needs a new code). While any is following, the others keep
// Stop's place empty, so the levels line up. One that followed before following needed allowing says "asks first".
const SCREEN_ROW_SK = '<div class="set-row scr"><span class="sk sk-av"></span><span class="grow"><span class="sk sk-line"></span></span></div>';
const PEN_ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z"></path><path d="M13.5 6.5l4 4"></path></svg>';
const SCR_ICON = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="12" rx="2.5"></rect><path d="M9 20h6"></path></svg>';
const dayOf = (t) => new Date(t).toLocaleDateString([], { day: 'numeric', month: 'short' });
let screensAsk = 0;
async function renderScreens() {
  const box = $('scr-list'); if (!box) return;
  const me = ++screensAsk;
  let r;
  try { r = await api(`/api/car/followers?car=${enc(carId)}`); } catch (err) { if (me === screensAsk && box.isConnected) box.innerHTML = `<div class="set-row"><span class="hint">${esc(err.message)}</span></div>`; return; }
  if (me !== screensAsk || !box.isConnected) return;
  if (r.name) myScreen.name = r.name;
  const asks = [...new Map([...asksWaiting(), ...(r.asks || [])].map(a => [a.id, a])).values()];
  const isMain = (screenRole || 'front') !== 'rear';
  // Its watch-along devices (all of this person's: one joined from another screen says which), each merged with the
  // following screen of the same browser, if it is one too (util.js followerRows): one row a device.
  let devs = [];
  if (session.watchAlong) try { devs = (await api('/api/car/watchers')).devices || []; } catch {}
  if (me !== screensAsk || !box.isConnected) return;
  const rows = followerRows(r.screens || [], devs);
  const anyFollowing = rows.some(x => x.screen && x.screen.following);
  const row = (x) => {
    const sc = x.screen, d = x.device, seen = Math.max((sc && sc.seen) || 0, (d && d.seen) || 0);
    const live = (sc && sc.following) || (d && d.online);
    const state = sc && sc.following ? 'Joined' : d && d.online ? (d.car === carId ? 'Joined' : `With ${esc(d.carName || 'another screen')}`) : sc && sc.on ? 'On its own' : `Off${seen ? ` · last on ${esc(dayOf(seen))}` : ''}`;
    const how = [sc ? 'signed in' : '', d ? 'watch along' : ''].filter(Boolean).join(' · ');
    const net = (sc && sc.on ? (sc.near ? ' · this network' : ' · another network') : '') + (sc && !sc.allowed ? ' · asks first' : '');
    // (A device's level is the screen it joined from's to set (server.js myDevice): one of another screen's shows its level
    // only; it may be removed from a main screen.)
    const here = !d || d.car === carId;
    const seg = sc || here ? levelSeg(x.name, rowLevel(x), `data-id="${esc(sc ? sc.id : '')}" data-wid="${esc(d && here ? d.id : '')}" data-row="${esc(x.id)}"`) : levelChip(rowLevel(x));
    const say = sc || here ? rowSay(x.id, LEVEL_SAY, rowLevel(x), 'scr-say') : ''; // (under the row, as its level is set: what that level allows)
    const rm = sc || here || isMain ? `<button class="btn-s" type="button" data-rm="${esc(sc ? sc.id : '')}" data-wrm="${esc(d ? d.id : '')}">Remove</button>` : '';
    const stop = sc && sc.following ? `<button class="btn-s" type="button" data-stop="${esc(sc.id)}">Stop</button>` : anyFollowing ? '<span class="scr-gap" aria-hidden="true"></span>' : '';
    // (Its badge, as the player's tools show it: a tap makes that device show its name for a moment. Its name: a tap renames it.)
    const ids = `data-pf="${esc(sc ? sc.id : '')}" data-pw="${esc(d ? d.id : '')}"`;
    return `<div class="set-row scr"><button type="button" class="scr-who" ${ids} aria-label="Show which one is ${esc(x.name)}">${ringedInitial(x.name, rowLevel(x), !live)}</button><span class="grow"><button type="button" class="set-label scr-name" ${ids} aria-label="Rename ${esc(x.name)}">${esc(x.name)}${PEN_ICON}</button><span class="hint"><span class="dot ${live ? 'ok' : 'na'}"></span>${state} · ${how}${net}</span></span>${seg}<div class="scr-acts">${stop}${rm}</div></div>${say}`;
  };
  box.innerHTML = `<div class="set-row scr"><span class="app-g">${SCR_ICON}</span><span class="grow"><span class="set-label">${esc(myScreen.name || 'This screen')}</span><span class="hint">${isMain ? 'Main screen' : 'Joined screen'}</span></span><span class="tag ok">This screen</span></div>
    ${asks.map(a => `<div class="set-row scr ask"><span class="app-g">${SCR_ICON}</span><span class="grow"><span class="set-label">${esc(a.name)} wants to join</span><span class="hint">${a.near ? 'This network' : 'Another network'}</span></span><div class="row-btns"><button class="btn-s" type="button" data-no="${esc(a.id)}">Not now</button><button class="btn-s hold allow" type="button" data-yes="${esc(a.id)}"><span class="fill"></span><span class="lbl">Hold to allow</span></button></div></div>`).join('')}
    ${rows.map(row).join('')}
    ${session.watchAlong ? '<div class="set-row tap"><span class="grow"><span class="set-label">Tablets and phones</span><span class="hint">Watch along, with a code</span></span><button class="btn-s" type="button" data-join="1">Join</button></div>' : ''}`;
  box.querySelectorAll('[data-yes]').forEach(b => holdButton(b, async () => { await answerFollow(b.dataset.yes, true); renderScreens(); }));
  box.onclick = async (e) => {
    const b = e.target.closest('button'); if (!b || b.disabled || b.closest('form.rename')) return;
    try {
      if (b.classList.contains('scr-who')) pointFollower(b.dataset.pf, b.dataset.pw, b.querySelector('.flw-i'));
      else if (b.classList.contains('scr-name')) renameRow(b);
      else if (b.dataset.level) { // (a row's level: its following screen's; its watch-along device's too)
        levelSaid(b.dataset.row, b.dataset.level);
        b.parentElement.querySelectorAll('button').forEach(x => { const on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-checked', String(on)); });
        if (b.dataset.id) await setFollowerLevel(b.dataset.id, b.dataset.level);
        if (b.dataset.wid) await setWatcherLevel(b.dataset.wid, b.dataset.level);
      } else if (b.dataset.no) { await answerFollow(b.dataset.no, false); renderScreens(); }
      else if (b.dataset.join) showRemotePair('watch');
      else if (b.dataset.stop) { b.disabled = true; await api('/api/car/followers/stop', { body: { car: carId, id: b.dataset.stop } }); renderScreens(); }
      else if (b.dataset.rm !== undefined) { // (a device that is both goes as both: it must ask again, and needs a new code)
        b.disabled = true;
        if (b.dataset.rm) await api('/api/car/followers/remove', { body: { car: carId, id: b.dataset.rm } });
        if (b.dataset.wrm) await api('/api/car/watchers/remove', { body: { car: carId, id: b.dataset.wrm } });
        toast(b.dataset.rm ? 'Removed. It must ask to join again.' : 'Removed. It needs a new code to watch again.'); renderScreens();
      }
    } catch (err) { toast(err.message); renderScreens(); }
  };
}
// A follower's name, edited in its row (as Settings → Display's): Save or Enter keeps it, Escape leaves it as it was.
function renameRow(b) {
  const form = document.createElement('form');
  form.className = 'rename';
  form.innerHTML = `<input class="field-s" maxlength="30" autocapitalize="words" spellcheck="false" aria-label="Name"><button class="btn-s">Save</button>`;
  const inp = form.querySelector('input');
  inp.value = b.textContent;
  b.replaceWith(form);
  inp.focus(); inp.select();
  inp.onkeydown = (e) => { if (e.key === 'Escape') { e.preventDefault(); form.remove(); renderScreens(); } };
  form.onsubmit = async (e) => {
    e.preventDefault();
    try { await renameFollower(b.dataset.pf, b.dataset.pw, inp.value); toast('Renamed'); } catch (err) { toast(err.message); return; }
    form.remove(); renderScreens();
  };
}
/** Something changed about this screen's followers (one follows, stops, asks): Settings → Devices is drawn again if open
 * (not while a name is being edited there: after it). */
let devicesTimer = null;
export function devicesChanged() { clearTimeout(devicesTimer); devicesTimer = setTimeout(() => { const box = $('scr-list'); if (box && box.querySelector('form.rename')) return devicesChanged(); if (box) renderScreens(); }, 200); }

function wireSettings() {
  wireGameRows();
  view.querySelectorAll('.seg[data-pref]').forEach(g => g.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    const v = JSON.parse(b.dataset.v);
    pref.set(g.dataset.pref, v);
    g.querySelectorAll('button').forEach(x => { const on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-checked', String(on)); });
    if (g.dataset.pref === 'capSize') view.querySelector('.cap-preview').className = `cap-preview cap-${v}`;
  }));
  // Main or following: the page starts again in its new part (a following screen connects as one and follows).
  view.querySelectorAll('.seg[data-screen]').forEach(g => g.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b || b.dataset.v === (screenRole || 'front')) return;
    setScreenRole(b.dataset.v);
    location.reload();
  }));
  view.querySelectorAll('input.switch[data-pref]').forEach(i => {
    i.onchange = () => { pref.set(i.dataset.pref, i.checked); if (i.dataset.pref === 'flat') document.body.classList.toggle('flat', i.checked); };
  });
  view.querySelectorAll('input.switch[data-pin]').forEach(i => { i.onchange = async () => { if (!await togglePin(i.dataset.pin)) i.checked = pins().includes(i.dataset.pin); }; });
  if ($('reload-now')) $('reload-now').onclick = () => location.reload();
  if ($('logout')) holdButton($('logout'), async () => { forgetHome(); await api('/api/logout', { body: {} }).catch(() => {}); showLogin(); });
  view.querySelectorAll('[data-src-tab]').forEach(b => { b.onclick = () => { srcTab = b.dataset.srcTab; showSettings('sources'); }; });
  if ($('src-add')) $('src-add').onclick = addSheet;
  view.querySelectorAll('[data-renew]').forEach(b => { b.onclick = async () => {
    const v = serviceOf(b.dataset.renew);
    if (v.add.go) return goTo(v.add.go);
    await api(v.add.post, { body: v.add.body || {} }).catch(err => toast(err.message));
    forgetHome(); await reloadSession(); goTo(v.signin || '#/settings/sources'); // (YouTube, Twitch: added again, then its own sign-in)
  }; });
  view.querySelectorAll('[data-news]').forEach(b => { b.onclick = () => openNews(b.dataset.news); });
  if ($('tour-row')) $('tour-row').onclick = () => openTour();
  const group = view.querySelector('.group[data-sk]');
  if (!group) return;
  const sk = group.dataset.sk;
  const act = (name) => group.querySelector(`[data-act="${name}"]`);
  // Removed, turned off or signed out here: a notice of the service's having signed the person out goes with it.
  const ids = [sk, (serviceOfKind((sources().find(x => x.id === sk) || {}).kind) || {}).id].filter(Boolean);
  const gone = (msg) => async () => { await api('/api/notices/clear', { body: { ids } }).catch(() => {}); toast(msg); await reloadSession(); goTo('#/settings/sources'); };
  if (sk === 'spotify') {
    holdButton(act('sp-signout'), async () => { forgetHome(); await api('/api/spotify/signout', { body: {} }).catch(err => toast(err.message)); await gone('Signed out of Spotify')(); });
    return;
  }
  if (sk === 'plexlive') {
    holdButton(act('plexlive-off'), async () => { forgetHome(); await api('/api/plexlive/enable', { body: { on: false } }).catch(err => toast(err.message)); await gone('Plex Channels turned off')(); });
    return;
  }
  if (sk === 'ytmusic') {
    holdButton(act('ytm-off'), async () => { forgetHome(); await api('/api/yt/music', { body: { on: false } }).catch(err => toast(err.message)); await gone('YouTube Music turned off')(); });
    return;
  }
  if (sk === 'stremio') {
    // The streaming server (the owner's): where torrents play from. Checked before it's kept.
    if (act('st-server')) act('st-server').onclick = () => {
      const row = act('st-server');
      const form = document.createElement('form');
      form.className = 'set-row rename';
      form.innerHTML = `<span class="set-label">Server</span><input class="field-s" maxlength="200" placeholder="192.168.1.20:11470" autocapitalize="off" spellcheck="false" value="${esc($('st-server').textContent === 'Not set' ? '' : $('st-server').textContent)}" aria-label="Streaming server address"><button class="btn-s">Save</button>`;
      row.replaceWith(form);
      const inp = form.querySelector('input'); inp.focus(); inp.select();
      form.onsubmit = async (e) => {
        e.preventDefault();
        const btn = form.querySelector('button'); btn.disabled = true; btn.textContent = 'Checking…';
        try { const r = await api('/api/stremio/server', { body: { server: inp.value } }); toast(r.server ? 'Streaming server saved' : 'Streaming server removed'); await reloadSession(); showSettings('source', 'stremio'); }
        catch (err) { toast(err.message); btn.disabled = false; btn.textContent = 'Save'; }
      };
    };
    if ($('st-friends')) $('st-friends').onchange = async (e) => {
      try { await api('/api/stremio/friend-torrents', { body: { on: e.target.checked } }); await reloadSession(); } catch (err) { e.target.checked = !e.target.checked; toast(err.message); }
    };
    group.querySelectorAll('[data-addon]').forEach(b => holdButton(b, async () => {
      forgetHome();
      try { await api('/api/stremio/addons/remove', { body: { id: b.dataset.addon } }); toast('Add-on removed'); } catch (err) { toast(err.message); }
      await reloadSession();
      if (sources().some(x => x.id === 'stremio')) showSettings('source', 'stremio'); else goTo('#/settings/sources');
    }));
    if (act('st-signout')) holdButton(act('st-signout'), async () => { forgetHome(); await api('/api/stremio/signout', { body: {} }).catch(err => toast(err.message)); await gone('Signed out of Stremio')(); });
    return;
  }
  if (sk === 'twitch') {
    if (act('tw-signout')) act('tw-signout').onclick = async () => {
      try { await api('/api/twitch/signout', { body: {} }); toast('Signed out of Twitch'); } catch (err) { toast(err.message); }
      await reloadSession(); showSettings('source', 'twitch');
    };
    if (act('tw-remove')) holdButton(act('tw-remove'), async () => { forgetHome(); await api('/api/twitch/enable', { body: { on: false } }).catch(err => toast(err.message)); await gone('Twitch turned off')(); });
    return;
  }
  if (sk === 'youtube') {
    if (act('yt-signout')) act('yt-signout').onclick = async () => {
      try { await api('/api/yt/signout', { body: {} }); toast('Signed out of YouTube'); } catch (err) { toast(err.message); }
      await reloadSession(); showSettings('source', 'youtube');
    };
    if (act('remove')) holdButton(act('remove'), async () => { forgetHome(); await api('/api/yt/enable', { body: { on: false } }).catch(err => toast(err.message)); await gone('YouTube turned off')(); });
    return;
  }
  // Stream links: each has its own hold-to-remove; the last one takes the source with it.
  group.querySelectorAll('[data-stream]').forEach(b => holdButton(b, async () => {
    try {
      const r = await api(`/api/sources/${sk}/streams/remove`, { body: { id: b.dataset.stream } });
      forgetHome();
      if (r.gone) return await gone('Stream removed')();
      toast('Stream removed'); await reloadSession(); showSettings('source', sk);
    } catch (err) { toast(err.message); }
  }));
  act('rename').onclick = () => {
    const row = act('rename');
    const old = $('src-name').textContent;
    const form = document.createElement('form');
    form.className = 'set-row rename';
    form.innerHTML = `<span class="set-label">Name</span><input class="field-s" maxlength="40" value="${esc(old)}" aria-label="Name"><button class="btn-s">Save</button>`;
    row.replaceWith(form);
    const inp = form.querySelector('input'); inp.focus(); inp.select();
    form.onsubmit = async (e) => {
      e.preventDefault();
      try { await api(`/api/sources/${sk}`, { body: { name: inp.value } }); await reloadSession(); showSettings('source', sk); } catch (err) { toast(err.message); }
    };
  };
  const refresh = act('refresh');
  if (refresh) refresh.onclick = async () => {
    refresh.disabled = true; refresh.firstElementChild.textContent = 'Refreshing…';
    try { const r = await api(`/api/sources/${sk}/refresh`, { body: {} }); toast(`${r.channels} channels, ${r.movies} movies, ${r.series} series`); }
    catch (err) { toast(err.message); }
    refresh.disabled = false; refresh.firstElementChild.textContent = 'Refresh lineup';
  };
  holdButton(act('remove'), async () => {
    try { await api(`/api/sources/${sk}/remove`, { body: {} }); forgetHome(); await gone('Source removed')(); }
    catch (err) {
      // Already removed (from another screen or phone): the job's done, so go back to Sources.
      if (err.status === 404 || err.code === 'NO_SOURCE') { forgetHome(); await gone('Source removed')(); } else toast(err.message);
    }
  });
}

// Destructive actions need a 1.2 s press, so a bump in the road can't trigger them.
export function holdButton(btn, action) {
  let t = null;
  const fill = btn.querySelector('.fill');
  const cancel = () => { clearTimeout(t); t = null; fill.style.transition = 'width .15s'; fill.style.width = '0'; };
  const begin = () => {
    if (t) return;
    fill.style.transition = 'width 1.2s linear'; fill.style.width = '100%';
    t = setTimeout(() => { t = null; action(); }, 1200);
  };
  btn.addEventListener('pointerdown', (e) => { e.preventDefault(); begin(); });
  for (const ev of ['pointerup', 'pointerleave', 'pointercancel', 'blur']) btn.addEventListener(ev, () => { if (t) cancel(); });
  // A keyboard holds too: Enter or Space kept down for the same 1.2 s.
  btn.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (!e.repeat) begin(); } });
  btn.addEventListener('keyup', (e) => { if ((e.key === 'Enter' || e.key === ' ') && t) cancel(); });
}

export async function showGroups(sk) {
  await allSections().catch(() => {});
  chrome(true, 'settings');
  backdrop(HELD);
  const g = await api(`/api/src/${sk}/live/groups`);
  view.innerHTML = `<div class="settings"><nav class="set-nav glass" aria-label="Settings">${setNav('sources')}</nav>
    <div class="set-main fade-in"><a class="set-back" href="#/settings/source/${esc(sk)}">${BACK_SVG}${esc(sourceName(sk))}</a><h1>Channel groups</h1>
    <div class="row-btns"><button class="btn-s" id="g-all">Show all</button><button class="btn-s" id="g-none">Hide all</button></div>
    <div class="group">${g.groups.map(x => `<label class="set-row"><span class="grow"><span class="set-label">${esc(x.name)}</span><span class="hint">${x.count} channels</span></span>
      <input type="checkbox" class="switch" data-g="${esc(x.name)}" ${x.hidden ? '' : 'checked'}></label>`).join('')}</div></div></div>`;
  const save = async () => {
    const hidden = [...view.querySelectorAll('[data-g]')].filter(i => !i.checked).map(i => i.dataset.g);
    await api(`/api/sources/${sk}`, { body: { hiddenGroups: hidden } }).catch(err => toast(err.message));
  };
  view.querySelectorAll('[data-g]').forEach(i => { i.onchange = save; });
  $('g-all').onclick = () => { view.querySelectorAll('[data-g]').forEach(i => { i.checked = true; }); save(); };
  $('g-none').onclick = () => { view.querySelectorAll('[data-g]').forEach(i => { i.checked = false; }); save(); };
}

const when = (ms) => ms ? new Date(ms).toLocaleDateString([], { month: 'short', day: 'numeric' }) : '';

// Settings → People: who may use this TesFlix, and the screens each is signed in on. The owner first; then friends,
// who are the people the Plex server is shared with, each switched on or off (on, they sign in with their own Plex
// account and sign in to each service themselves). A request to join waits at the top with the account it came from.
// A person is one row; their screens and account open beneath it. What is known of a screen is what its browser says
// (a Tesla doesn't say which model), main or following screen and its size once its page has reported, and when it was used.
const openPeople = new Set(); // who is opened, kept while the list is drawn again
const OLD_SCREEN = 30 * 864e5;
async function renderPeople() {
  const el = $('people'); if (!el) return;
  let a, r;
  try { [a, r] = await Promise.all([api('/api/access'), api('/api/friends')]); }
  catch (err) {
    if ($('people')) { $('people').innerHTML = `<p class="err">${esc(err.message)}</p><button class="btn-s" id="people-retry">Retry</button>`; $('people-retry').onclick = renderPeople; }
    return;
  }
  if (!$('people')) return;
  const pic = (f) => f.thumb ? `<img class="av" src="/api/avatar?u=${encodeURIComponent(f.thumb)}" alt="" data-name="${esc(f.name)}">` : avatar(f.name);
  const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
  const screenRow = (c, out) => `<div class="set-row car-row"><span class="grow"><span class="set-label">${esc(c.device)}${c.role ? ` · ${c.role === 'rear' ? 'following' : 'main'} screen` : ''}${c.sid ? ` <span class="sid">${esc(c.sid)}</span>` : ''}</span><span class="hint">${esc([c.online ? 'In use now' : `Last used ${when(c.seen)}`, c.size, `signed in ${when(c.created)}`].filter(Boolean).join(' · '))}</span></span>
    ${c.current ? '<span class="tag ok">This screen</span>' : `<button class="btn-s danger-txt" ${out(c.id)}>Sign out</button>`}</div>`;
  // Screens not used for 30 days fold into one row (two or more of them), signed out together.
  const screens = (list, out, many) => {
    const old = list.filter(c => !c.current && !c.online && Date.now() - c.seen > OLD_SCREEN), fold = old.length > 1 ? old : [];
    return list.filter(c => !fold.includes(c)).map(c => screenRow(c, out)).join('') + (fold.length ? `<div class="set-row car-row old"><span class="grow"><span class="set-label">${fold.length} more, not used for 30 days</span><span class="hint">${esc(fold.map(c => `${c.device}, ${when(c.seen)}`).join(' · '))}</span></span>
      <button class="btn-s danger-txt" ${many(fold.map(c => c.id).join(','))}>Sign out all</button></div>` : '');
  };
  const inUse = (list) => { const n = list.filter(c => c.online).length; return n ? `${n} in use now` : list.length ? `last used ${when(Math.max(...list.map(c => c.seen)))}` : ''; };
  const account = (f) => { const rows = [['Plex username', f.username], ['Email', f.email], ['Plex ID', f.plexId], ['Shared with them', f.libraries ? `${f.libraries} ${f.libraries === 1 ? 'library' : 'libraries'}` : '']].filter(x => x[1]);
    return rows.length ? `<dl class="kv">${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>` : ''; };
  const person = (key, head, body, split = '') => { const open = openPeople.has(key) && body;
    return `<div class="person" data-key="${esc(key)}" ${open ? 'data-open' : ''}>${split
      ? `<div class="set-row who p-split">${body ? `<button class="p-head" type="button" aria-expanded="${!!open}">${head}<span class="p-chev"></span></button>` : `<span class="p-head none">${head}</span>`}${split}</div>`
      : body ? `<button class="set-row who p-head" type="button" aria-expanded="${!!open}">${head}<span class="p-chev"></span></button>` : `<div class="set-row who">${head}</div>`}${body ? `<div class="p-body">${body}</div>` : ''}</div>`; };
  const asking = r.friends.filter(f => f.request), rest = r.friends.filter(f => !f.request);
  session.friendRequests = asking.length;
  requestsSeen(asking.map(f => ({ id: String(f.id), name: f.name, at: f.requestedAt }))); // (the settings button's request tip has done its work)
  const nav = view.querySelector('.set-nav a[href="#/settings/people"]');
  if (nav) nav.outerHTML = setNav('people').match(/<a href="#\/settings\/people"[\s\S]*?<\/a>/)[0];
  const use = a.usage && a.usage.month ? `${sizeOf(a.usage.month)} this month` : '';
  const friendLine = (f) => [f.username, f.invited ? 'invited' : '', !f.on ? (f.notShared ? 'not shared on Plex any more' : 'off') : f.cars ? `${plural(f.carList.length, 'screen')} · ${inUse(f.carList)}${useLine(f.usage)}` : 'hasn’t signed in yet'].filter(Boolean).join(' · ');
  el.innerHTML = `${asking.length ? `<p class="group-h">Pending requests</p><div class="group">${asking.map(f => `<div class="person" data-open><div class="set-row who p-split"><span class="p-head none">${pic(f)}<span class="grow"><span class="set-label">${esc(f.name)}</span><span class="hint">${esc(when(f.requestedAt))}</span></span></span>
      <button class="btn-s danger-txt" data-decline="${esc(f.id)}">Decline</button><button class="btn-s primary" data-letin="${esc(f.id)}" data-name="${esc(f.name)}">Approve</button></div>${account(f) ? `<div class="p-body">${account(f)}</div>` : ''}</div>`).join('')}</div>` : ''}
    <p class="group-h">Owner</p>
    <div class="group">${a.owners.map((o, i) => person(`o:${o.name}`, `${avatar(o.name)}<span class="grow"><span class="set-label">${esc(o.name)}</span><span class="hint">${esc([plural(o.screens.length, 'screen'), inUse(o.screens), a.owners.length === 1 || i === 0 ? use : ''].filter(Boolean).join(' · '))}</span></span>`,
      screens(o.screens, id => `data-revoke="${esc(id)}"`, ids => `data-revoke="${esc(ids)}"`))).join('') || '<div class="set-row muted">Nobody yet. The first sign-in from home becomes the owner.</div>'}</div>
    <p class="group-h">Friends</p>
    <div class="group">${rest.map(f => person(`f:${f.id}`, `${pic(f)}<span class="grow"><span class="set-label">${esc(f.name)}</span><span class="hint">${esc(friendLine(f))}</span></span>`,
      screens(f.carList || [], id => `data-carout="${esc(id)}" data-of="${esc(f.id)}"`, ids => `data-carout="${esc(ids)}" data-of="${esc(f.id)}"`) + account(f),
      `<input type="checkbox" class="switch" data-friend="${esc(f.id)}" data-name="${esc(f.name)}" ${f.on ? 'checked' : ''} aria-label="Let ${esc(f.name)} use TesFlix">`)).join('')
      || '<div class="set-row muted">Nobody yet. Share your Plex server with someone in Plex, or invite them by email from the admin page.</div>'}</div>
    <p class="hint diag-note">Who may sign in to TesFlix. Once in, they sign in to each service themselves. Invites, a private or open server and Live TV for everyone are set on the <a class="link" href="/admin#access">admin page</a>.</p>
    ${r.error ? `<p class="muted small">${esc(r.error)}</p>` : ''}`;
  el.querySelectorAll('[data-bg]').forEach(e => { e.style.background = e.dataset.bg; });
  el.querySelectorAll('button.p-head').forEach(b => { b.onclick = () => { const p = b.closest('.person'), open = !p.hasAttribute('data-open'); p.toggleAttribute('data-open', open); b.setAttribute('aria-expanded', String(open)); if (open) openPeople.add(p.dataset.key); else openPeople.delete(p.dataset.key); }; });
  const act = async (path, body, msg) => { try { await api(path, { body }); if (msg) toast(msg); } catch (err) { toast(err.message); } renderPeople(); };
  const each = async (ids, fn) => { for (const id of ids.split(',')) await fn(id); };
  el.querySelectorAll('[data-revoke]').forEach(b => { b.onclick = () => { b.closest('.set-row').hidden = true; undoable(b.dataset.revoke.includes(',') ? 'Those screens are signed out' : 'That screen is signed out', () => each(b.dataset.revoke, id => api('/api/access/revoke', { body: { id } })), renderPeople); }; });
  el.querySelectorAll('[data-carout]').forEach(b => { b.onclick = () => { b.closest('.set-row').hidden = true; undoable(b.dataset.carout.includes(',') ? 'Those screens are signed out' : 'That screen is signed out', () => each(b.dataset.carout, id => api(`/api/friends/${encodeURIComponent(b.dataset.of)}/cars/${encodeURIComponent(id)}/signout`, { body: {} })), renderPeople); }; });
  el.querySelectorAll('[data-letin]').forEach(b => { b.onclick = () => act(`/api/friends/${encodeURIComponent(b.dataset.letin)}`, { on: true }, `${b.dataset.name || 'They'} can use TesFlix now`); });
  el.querySelectorAll('[data-decline]').forEach(b => { b.onclick = () => { b.closest('.person').hidden = true; undoable('Declined', () => api(`/api/friends/${encodeURIComponent(b.dataset.decline)}/decline`, { body: {} }), renderPeople); }; });
  el.querySelectorAll('[data-friend]').forEach(i => { i.onchange = () => act(`/api/friends/${encodeURIComponent(i.dataset.friend)}`, { on: i.checked }, i.checked ? '' : `${i.dataset.name || 'They'} is off. Their screens are signed out and their sign-ins removed.`); });
}

// Diagnostics live in their own file (public/diagnostics.js).
diagSetup({ api, toast });
