// What's new, and the welcome. After an update that adds something worth knowing about, the info (i) button in the top
// bar says so (public/info.js): its tip names it, until the person opens it or dismisses it, then never again for them
// (kept on the server, so not in another vehicle either). It opens slides, one per new thing: a picture, a few words, and
// a button for its next step. A NEW person gets the welcome on Home in its place, a tour of what is here (TOUR), and none
// of the releases from before them. Both stay in Settings → About.
//
// A release is a new source or a new kind of thing to do; one of `kind: 'improve'` is a handful of
// improvements to what is already there, and its button says so. Never a fix. An item that is a new service says
// so (`service: true`): the tip then reads "New service: Crunchyroll", where another one thing reads "New: …".
// Add a release at the TOP, with an id later than every other (its date, YYYY-MM-DD).
import { $, esc, goTo, routeNow } from './util.js';
import { api, homeCache, reloadSession, session, sized, sources, toast } from './core.js';
import { SERVICES } from './services.js';
import { svcTile } from './settings.js'; // (each imports the other: neither uses the other's until a page is drawn)
import { ICONS } from './icons.js';
import { closeSheet } from './phones.js';
import { gearWants } from './signedout.js';

const NOTE = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18V5l12-2v13"></path><circle cx="6" cy="18" r="3"></circle><circle cx="18" cy="16" r="3"></circle></svg>';
const has = (kind) => sources().find(s => s.kind === kind);
const friend = () => session.role === 'friend';

// The pictures on a slide: drawn here, in the app's own shapes (a <video> would be stopped by the
// vehicle out of Park, and the page's rules allow no styles written on an element: style.css, .ta-).
// What they show is REAL: the services' own tiles (as Settings → Sources draws them), and this person's own
// films, shows and songs from what Home already holds (a song is asked for once, when its slide opens).
// Where a person has nothing yet, the same pictures are drawn with plain shapes.
const realItems = () => { const out = []; for (const x of homeCache || []) for (const it of (x.h && x.h.continue) || []) if (it && it.title && (it.art || it.thumb)) out.push(it); return out; };
const subOf = (it) => it.grandparent || it.parent || it.artist || it.channel || (it.year ? String(it.year) : '');
// (Only what this server offers this person: a service switched off, or the owner's alone, has no tile.)
const svcGrid = (type, cls = '') => `<div class="ta-svcs ${cls}">${SERVICES.filter(v => (v.type === type || (v.also || []).includes(type)) && (!v.needs || session[v.needs]) && !(friend() && v.owner)).map(v => `<span class="ta-svc">${svcTile(v)}<b>${esc(v.name)}</b></span>`).join('')}</div>`;
const CARD = (cover, title, sub, bar) => `<div class="ta-card"><div class="ta-card-top">${cover}<span><b>${esc(title)}</b><i>${esc(sub)}</i></span></div><div class="ta-bar"><i class="${bar}"></i></div><small>The vehicle’s own Now Playing card</small></div>`;
const PIC = (url, w, h, cls) => `<img class="${cls}" src="${esc(sized(url, w, h))}" alt="">`;
let song = null;
const findSong = () => song || (song = (async () => {
  for (const { s, h } of homeCache || []) for (const sec of (h && h.sections) || []) {
    if (sec.type !== 'music') continue;
    try {
      const m = await api(`/api/src/${s.id}/music/${encodeURIComponent(sec.key)}`);
      // (an album or a song, with who it is by: an artist's own card has no second line)
      const all = (m.rows || []).flatMap(row => row.items || []).filter(it => it && it.title && (it.cover || it.thumb));
      const by = (it) => it.artist || it.grandparent || it.parent || '';
      const it = all.find(x => (x.type === 'album' || x.type === 'track') && by(x) && by(x) !== x.title) || all.find(x => x.type !== 'artist') || all[0];
      if (it) return { title: it.title, sub: by(it) || s.name, pic: it.cover || it.thumb };
    } catch {}
  }
  return null;
})());
const ART = {
  sources: () => svcGrid('watch'),
  music: () => ({ now: CARD(`<span class="ta-cover c1">${NOTE}</span>`, 'Your song', 'The artist', 'w38') + svcGrid('music', 'row'),
    later: findSong().then(t => t && CARD(PIC(t.pic, 240, 240, 'ta-cover'), t.title, t.sub, 'w38') + svcGrid('music', 'row')) }),
  games: () => svcGrid('games', 'big'),
  phones: () => {
    const its = realItems().slice(0, 4), rear = its[3] || its[0];
    const rows = its.length ? its.slice(0, 3).map(it => `<span class="ta-prow">${PIC(it.art || it.thumb, 160, 90, '')}<b>${esc(it.title)}</b></span>`).join('') : '<i class="p1"></i><i class="p2"></i><i class="p3"></i>';
    return `<div class="ta-phones"><div class="ta-phone"><b>Remote</b>${rows}<span class="ta-tabs">${ICONS.home || ''}${ICONS.tv || ''}${NOTE}${ICONS.search || ''}</span></div><div class="ta-rear">${rear ? PIC(rear.art || rear.thumb, 400, 240, '') : '<i></i>'}<small>Rear screen or tablet</small></div></div>`;
  },
  card: () => { const it = realItems()[0]; return it ? CARD(PIC(it.poster || it.thumb || it.art, 240, 240, 'ta-cover'), it.title, subOf(it) || 'TesFlix', 'w52') : CARD('<span class="ta-cover c2">Cover art</span>', 'Your film', 'TesFlix', 'w52'); },
  skip: () => { const it = realItems().find(x => x.type === 'episode') || realItems()[0];
    return `<div class="ta-skip">${it ? PIC(it.art || it.thumb, 800, 450, '') : ''}<span class="ta-skip-btn"><svg width="46" height="46" viewBox="0 0 46 46" aria-hidden="true"><circle cx="23" cy="23" r="19" fill="none" stroke="#C9C9CF" stroke-width="4"></circle><circle class="ta-ring" cx="23" cy="23" r="19" fill="none" stroke="#050506" stroke-width="4" stroke-linecap="round" transform="rotate(-90 23 23)"></circle><text x="23" y="29" text-anchor="middle" font-size="17" font-weight="700" fill="#050506">3</text></svg>Skip Intro</span></div>`; },
  // A multi-view as the player draws it: four of this person's own pictures in the grid, the sound going from one to the
  // next (the speaker on each tile, as in the player), and the layout pill.
  multi: () => { const its = realItems().slice(0, 4), spk = `<span class="ta-mv-spk"><i>${ICONS.speakerOff}</i><i>${ICONS.speaker}</i></span>`;
    const tile = (k) => { const it = its[k]; return `<span class="ta-mv-tile m${k + 1}">${it ? PIC(it.art || it.thumb, 400, 225, '') + `<b>${esc(it.title)}</b>` : ''}${spk}</span>`; };
    return `<div class="ta-mv"><div class="ta-mv-screen">${[0, 1, 2, 3].map(tile).join('')}</div><span class="ta-mv-pill"><i class="on">${ICONS.mvGrid}</i><i>${ICONS.mvSide}</i><i>${ICONS.mvOver}</i></span></div>`; },
  // Scores: the player with its strip under the picture (plain shapes for the logos), the scoreboard button pressed.
  scores: () => { const g = (a, b, x, y, st, k) => `<span class="ta-sc-g"><i class="c${k}"></i>${a}<b>${x}</b><i class="c${k + 1}"></i>${b}<b>${y}</b><small${st === 'Q3 4:12' ? ' class="live"' : ''}>${st}</small></span>`;
    const frame = (tab, run) => `<div class="ta-sc"><div class="ta-sc-pic"><span class="ta-sc-btn">${ICONS.scores}</span></div><div class="ta-sc-strip"><span class="ta-sc-tab">${tab}</span><span class="ta-sc-run">${run}</span></div></div>`;
    // (Real games and logos where the server has some to give, through its own picture route: the plain drawing until then, and where it has none.)
    const logo = (u) => (u ? `<img src="${esc(sized(u, 48, 48))}" alt="">` : '');
    const real = (r) => r && r.league && Array.isArray(r.games) && r.games.length ? frame(`${logo(r.league.logo)}${esc(r.league.name)}`, r.games.map(x => `<span class="ta-sc-g">${x.teams.map(t => `${logo(t.logo)}${esc(t.abbr)}${x.state === 'pre' ? '' : `<b>${esc(t.score)}</b>`}`).join('')}<small${x.state === 'in' ? ' class="live"' : ''}>${esc(x.detail)}</small></span>`).join('')) : null;
    return { now: frame('<i class="c0"></i>NFL', `${g('MIN', 'NE', 10, 9, 'Final', 1)}${g('KC', 'CIN', 20, 24, 'Q3 4:12', 3)}${g('ATL', 'CLE', 13, 27, 'Final', 5)}`),
      later: session.scoresOk ? api('/api/scores/sample').then(real, () => null) : Promise.resolve(null) }; },
  watched: () => { const it = realItems()[1] || realItems()[0]; return `<div class="ta-held">${it ? `<span class="ta-heldcard">${PIC(it.art || it.thumb, 400, 225, '')}<b>${esc(it.title)}</b></span>` : '<i></i>'}<div><span class="on">Mark as watched</span><span>Mark as unwatched</span></div></div>`; },
};

// The welcome tour: what a new person should know is here, each with where it takes them. As with a
// release's items, `next` returns null where the slide isn't for this person.
// The words hold for everyone who sees them, friends included: a title of five words at most and one short sentence.
// Services are not named in the words: the pictures show the ones this server offers this person (svcGrid), so a
// name can't be untrue. (Continue Watching is left out: Plex, Jellyfin, YouTube, Stremio and Live TV films feed it,
// the services with pages of their own don't, and no one line says that truly for everyone. 2026-12-11.)
export const TOUR = [
  { title: 'Your own accounts', art: ART.sources, text: 'Add the services you already use, then open each one from Watch.',
    next: () => ({ label: 'Add a source', go: '#/settings/sources' }) }, // (a friend adds their own too: Settings → Sources is theirs as well)
  { title: 'Music on the vehicle’s controls', art: ART.music, text: 'Pause and skip from the steering wheel; the Now Playing card shows the cover.',
    next: () => ({}) },
  { title: 'Games, with a controller', art: ART.games, get text() { return friend() ? 'Pair a controller and play with your own Xbox, GeForce NOW or PlayStation account.' : 'Pair a controller and play from the cloud, your console or your PC.'; },
    next: () => friend() && !session.xbox && !session.gfn && !session.psn ? { label: 'Add a game service', go: '#/settings/sources' } : { label: 'Open Games', go: '#/games' } }, // (a friend with none yet is shown where to add one)
  { title: 'Phones and other screens', art: ART.phones, text: 'A phone becomes a remote with one scan; other screens can join what plays here.',
    next: () => ({ label: 'Pair a phone', go: '#/settings/devices' }) },
];

// Each item's `next(ctx)` says what its button does for this person: {label, go} opens a
// page, {label, run} does something first; null means the item isn't for them at all.
// (Ids are compared only as later or not: a release taken out leaves no gap that matters. The rename's entry,
// 2026-12-08d, and the rear screen's of 2026-12-03 were taken out on 2026-12-11: the first meant nothing to someone
// new, the second was said again, with allowing, by 2026-12-08c.)
export const RELEASES = [
  { id: '2026-12-23', when: 'December 23', items: [
    { title: 'X', service: true, svc: 'xcom', icon: ICONS.xcom, text: 'Videos and live broadcasts from your own X account. Swipe up for the next one.',
      next: () => !session.xcomOk ? null : session.xcom ? { label: 'Open', go: '#/w/xcom', on: true } : { label: 'Add X', go: '#/w/xcom' } }, // (each person's own, friends too; hidden when the server has it off)
    { title: 'Browser', svc: 'browser', icon: ICONS.globe, text: 'Any website on this screen, with your own favorites and start page.',
      next: () => !session.browserOk ? null : session.browser ? { label: 'Settings', go: '#/settings/browser', on: true } : { label: 'Add Browser', go: '#/settings/sources' } }, // (offered where the server's Chrome has its sandbox: lib/devbrowse.js)
    { title: 'Shorts, one after another', icon: ICONS.shorts, text: 'Swipe up for the next Short, with Like and Dislike beside it.',
      next: () => has('youtube') ? { label: 'Open', go: '#/yt/shorts' } : null },
    { title: 'Guests can pick from a tablet', icon: ICONS.tv, text: 'Set a tablet to Choose, and it browses these pages and starts films, music and games here.',
      next: () => friend() ? null : { label: 'Devices', go: '#/settings/devices' } },
  ] },
  { id: '2026-12-15b', when: 'December 15', items: [
    { title: 'Scores', art: ART.scores, text: 'Live scores for the leagues and teams you pick, in a strip under the picture.',
      next: () => (!session.scoresOk ? null : { label: 'Open Settings', go: '#/settings/scores' }) }, // (each person's own, friends too; hidden when the server has it off: SCORES)
  ] },
  { id: '2026-12-15', when: 'December 15', items: [
    { title: 'Multi-view', art: ART.multi, text: 'Watch up to four things at once and choose which one you hear. Press the grid button in the player.', next: () => ({}) },
  ] },
  { id: '2026-12-14b', when: 'December 14', items: [
    { title: 'Plex Channels', service: true, svc: 'plexlive', icon: ICONS.liveTv, text: 'Plex’s free live channels, in Live TV, with your Plex sign-in.',
      next: () => !has('plex') ? null : has('plexlive') ? { label: 'Open', go: '#/tv', on: true }
        : { label: 'Turn on', run: async () => { await api('/api/plexlive/enable', { body: { on: true } }); await reloadSession(); return '#/tv'; } } }, // (each person's own, with their own Plex sign-in, friends too)
  ] },
  { id: '2026-12-14', when: 'December 14', items: [
    { title: 'Crunchyroll', service: true, svc: 'crunchyroll', icon: ICONS.crunchyroll, text: 'Anime from your own Crunchyroll account, in HD.',
      next: () => !session.crunchyrollOk ? null : session.crunchyroll ? { label: 'Open', go: '#/w/crunchyroll', on: true } : { label: 'Add Crunchyroll', go: '#/w/crunchyroll' } }, // (each person's own, friends too; hidden when the server has it off)
  ] },
  { id: '2026-12-08c', when: 'December 8', items: [
    { title: 'Main and joined screens', icon: ICONS.tv, text: 'Your other screens can join what plays here, and you choose what each may do.',
      next: () => ({ label: 'Devices', go: '#/settings/devices' }) },
  ] },
  { id: '2026-12-08b', when: 'December 8', items: [
    { title: 'Apple TV', service: true, svc: 'appletv', icon: ICONS.appletv, text: 'Shows and films from your Apple TV subscription, in standard definition.',
      next: () => !session.appletvOk ? null : session.appletv ? { label: 'Open', go: '#/appletv', on: true } : { label: 'Add Apple TV', go: '#/appletv' } }, // (each person's own, friends too; hidden when the server has it off. Dated the day it was listed: before that it was unlisted, so nobody was shown it)
  ] },
  { id: '2026-12-08', when: 'December 8', items: [
    { title: 'Amazon Prime Video', service: true, svc: 'prime', icon: ICONS.prime, text: 'Films and shows included with your Prime membership, in standard definition.',
      next: () => !session.primeOk ? null : session.prime ? { label: 'Open', go: '#/prime', on: true } : { label: 'Add Prime Video', go: '#/prime' } }, // (each person's own, friends too; hidden when the server has it off. Dated the day it was listed, as Apple TV's)
  ] },
  { id: '2026-12-07', when: 'December 7', items: [
    { title: 'YouTube TV', service: true, svc: 'ytv', icon: ICONS.tv, text: 'Live channels from your own YouTube TV plan, with a guide a week ahead.',
      next: () => !session.ytvOk ? null : session.ytv ? { label: 'Open', go: '#/ytv', on: true } : { label: 'Add YouTube TV', go: '#/ytv' } }, // (each person's own, friends too; hidden when the server has it off)
  ] },
  { id: '2026-12-05c', when: 'December 5', items: [
    { title: 'Live TV, three ways in', svc: 'iptv', icon: ICONS.tv, text: 'Add your provider’s login, a playlist link or one stream; they share one channel list.',
      next: () => sources().some(s => s.live) ? { label: 'Open', go: '#/tv', on: true } : { label: 'Add Live TV', go: '#/add/tv' } }, // (each person's own, friends too)
  ] },
  { id: '2026-12-05b', when: 'December 5', items: [
    { title: 'Xbox Remote Play', svc: 'xbox', icon: ICONS.games, text: 'Play your own Xbox console from Games, with a gamepad or the touch controller.',
      next: () => session.xhome ? { label: 'Open', go: '#/games', on: true } : null }, // (only for someone whose Xbox account lists a console with remote features on)
  ] },
  { id: '2026-12-05', when: 'December 5', kind: 'improve', items: [
    { title: 'Cover art on Now Playing', art: ART.card, text: 'The vehicle’s Now Playing card shows the picture of what plays.', next: () => ({}) },
    { title: 'Intros and credits skip themselves', art: ART.skip, text: 'A ring counts three seconds, then skips; tap elsewhere to keep watching.',
      next: () => ({ label: 'Open Settings', go: '#/settings/playback' }) },
    { title: 'Tidy up Continue Watching', art: ART.watched, text: 'Hold a card to mark it watched and take it out of the row.',
      next: () => ({ label: 'Go to Home', go: '#/' }) },
  ] },
  { id: '2026-12-03b', when: 'December 3', items: [
    { title: 'Stremio', service: true, svc: 'stremio', icon: ICONS.stremio, text: 'Your Stremio add-ons and search, with your place shared with your other Stremio apps.',
      next: () => has('stremio') ? { label: 'Open', go: '#/stremio', on: true } : { label: 'Sign in', go: '#/stremio-signin' } }, // (each person's own account, friends too)
  ] },
  { id: '2026-12-03', when: 'December 3', items: [
    { title: 'Up Next', icon: ICONS.next, text: 'One queue for the whole vehicle: any phone can add films, shows, videos and songs.',
      next: () => ({ label: 'Phones', go: '#/settings/devices' }) },
  ] },
  { id: '2026-12-01', when: 'December 1', items: [
    { title: 'GeForce NOW', service: true, svc: 'gfn', icon: ICONS.games, text: 'Play the games in your GeForce NOW library with a gamepad.',
      next: () => session.gfn ? { label: 'Open', go: '#/games', on: true } : { label: 'Set up', go: '#/games/gfn' } }, // (each person's own NVIDIA account, friends too)
  ] },
  { id: '2026-11-30', when: 'November 30', items: [
    { title: 'YouTube Music', service: true, svc: 'ytmusic', icon: NOTE, text: 'Your playlists, saved albums and Liked music, with your YouTube sign-in.',
      next: () => !has('youtube') ? null : has('ytmusic') ? { label: 'Open', go: '#/lib/ytmusic/library', on: true }
        : !has('youtube').signedIn ? { label: 'Sign in', go: '#/yt-signin' }
        : { label: 'Turn on', run: async () => { await api('/api/yt/music', { body: { on: true } }); await reloadSession(); return '#/lib/ytmusic/library'; } } },
    { title: 'Twitch', service: true, svc: 'twitch', icon: ICONS.twitch, text: 'Live streams and past broadcasts; sign in to see the channels you follow.',
      next: () => has('twitch') ? { label: 'Open', go: '#/twitch', on: true }
        : { label: 'Turn on', run: async () => { await api('/api/twitch/enable', { body: {} }); await reloadSession(); return '#/twitch'; } } },
    { title: 'Xbox Cloud Gaming', service: true, svc: 'xbox', icon: ICONS.games, text: 'Play your Xbox account’s cloud games with a gamepad.',
      next: (ctx) => ctx.xbox || session.xbox ? { label: 'Open', go: '#/games', on: true } : { label: 'Set up', go: '#/games/xbox' } }, // (each person's own Xbox account, friends too)
  ] },
  { id: '2026-11-29', when: 'November 29', items: [
    { title: 'Spotify', service: true, svc: 'spotify', icon: NOTE, text: 'Your playlists, albums and podcasts, with your own Spotify Premium account.',
      next: () => has('spotify') ? { label: 'Open', go: '#/lib/spotify/library', on: true } : session.spotify ? { label: 'Sign in', go: '#/add/spotify' } : null },
  ] },
];

/** A release's items that apply to this person, each with what its button does. */
export const itemsFor = (rel, ctx = {}) => rel.items.map(it => ({ ...it, step: it.next(ctx) })).filter(it => it.step);
const andList = (names) => names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
/** The releases listed for this person (Settings → About): the three newest that apply to them. An older one is not
 *  listed: what it brought is in the welcome tour, which is the standing account of what TesFlix does. So when a
 *  release is added here, see that the one about to leave the list is covered by a slide of TOUR. */
const LISTED = 3;
export const releasesFor = () => RELEASES.map(r => ({ ...r, names: itemsFor(r).map(i => i.title) })).filter(r => r.names.length).slice(0, LISTED);

/** Everything so far is seen (the (i)'s news opened or dismissed: public/info.js). */
export const markNewsSeen = () => markSeen(RELEASES[0].id);
function markSeen(id) {
  if ((session.newsSeen || '') >= id) return;
  session.newsSeen = id;
  api('/api/news/seen', { body: { id } }).catch(() => {});
}

/** The welcome, for someone NEW (nothing dealt with yet): a strip on Home, and none of the releases before them. It waits
 *  while the settings button has something to say (a service signed out, someone asking to join: public/signedout.js),
 *  and comes on the first page drawn after it has been dealt with. Anyone else hears of what is new from the info (i)
 *  button (public/info.js: newsNow). */
export function placeNews() {
  const strip = $('news');
  if (!strip) return;
  const rel = RELEASES[0], seen = session.newsSeen || '';
  const fresh = !!session.authed && !seen, waits = !!session.authed && gearWants();
  const welcome = fresh && !waits && /^#?\/?$/.test(routeNow()) && tourFor().length > 0;
  document.body.classList.toggle('has-news', welcome);
  strip.hidden = !welcome;
  if (!welcome) strip.innerHTML = '';
  else if (!strip.firstChild) {
    strip.innerHTML = `<span class="news-msg">Welcome to TesFlix <span>See what’s here.</span></span>
      <button class="btn news-go" type="button" data-n="open">Take the tour</button><button class="btn ghost news-go" type="button" data-n="x">Not now</button>`;
    strip.onclick = (e) => {
      const b = e.target.closest('[data-n]');
      if (!b) return;
      markSeen(rel.id); // (the tour stands for every release so far)
      if (b.dataset.n === 'open') openTour();
      placeNews();
    };
  }
}
/** What is new for this person, for the (i): everything since they last looked, newest first (not the newest release
 *  alone: someone away a while would miss what has since left the list in Settings), eight slides at most. Null when there
 *  is nothing, or for someone NEW (they have the welcome). {key, items, text, title, when} */
export function newsNow() {
  const seen = session.newsSeen || '';
  if (!session.authed || !seen) return null;
  const unseen = RELEASES.filter(r => r.id > seen);
  const items = unseen.flatMap(r => itemsFor(r)).slice(0, 8);
  if (!items.length) return null;
  const n = items.length, improve = unseen.every(r => r.kind === 'improve');
  const title = improve ? `${n} improvement${n === 1 ? '' : 's'}` : n === 1 ? items[0].title : `${n} new things`;
  return { key: RELEASES[0].id, items, n, title, text: !improve && n === 1 ? `${items[0].service ? 'New service' : 'New'}: ${items[0].title}` : title, when: unseen[0].when };
}
/** A release's items as slides (the (i)). */
export const openNewsItems = (items) => openSlides(items, 'What’s new');

/** The tour's slides that apply to this person. */
export const tourFor = () => TOUR.map(s => ({ ...s, step: s.next() })).filter(s => s.step);

/** Slides in the sheet: a picture, a title, a few words, and where it takes you. One at a time. */
function openSlides(slides, name) {
  if (!slides.length) return;
  const card = $('sheet-card');
  let i = 0;
  const draw = () => {
    const s = slides[i], last = i === slides.length - 1;
    const a = typeof s.art === 'function' ? s.art() : s.art, now = a && a.now !== undefined ? a.now : a, at = i;
    const brand = s.svc ? SERVICES.find(v => v.id === s.svc) : null; // (a service's own slide wears its mark, as its tile does in Settings)
    card.innerHTML = `<div class="tour-art">${now || (brand ? `<span class="tour-ico brand">${svcTile(brand)}</span>` : `<span class="tour-ico">${s.icon || ''}</span>`)}</div>
      <div class="tour-body"><div class="tour-top"><span>${esc(name)}${slides.length > 1 ? ` · ${i + 1} of ${slides.length}` : ''}</span><button class="news-x" type="button" data-t="x" aria-label="Close">✕</button></div>
        <h2>${esc(s.title)}</h2><p>${esc(s.text)}</p>
        <div class="tour-dots" aria-hidden="true">${slides.length > 1 ? slides.map((_, k) => `<i${k === i ? ' class="on"' : ''}></i>`).join('') : ''}</div>
        <div class="tour-btns"><button class="btn" type="button" data-t="next">${last ? 'Done' : 'Next'}</button>${s.step.label ? `<button class="btn ghost" type="button" data-t="go">${esc(s.step.label)}</button>` : ''}${i ? '<button class="tour-back" type="button" data-t="back">Back</button>' : ''}</div></div>`;
    // (a picture that had to be asked for, a real song: put in when it comes, if this slide is still up)
    if (a && a.later) a.later.then(h => { const el = card.querySelector('.tour-art'); if (h && at === i && el && card.classList.contains('tour')) el.innerHTML = h; }).catch(() => {});
  };
  const shut = () => { card.onclick = null; closeSheet(); };
  card.classList.add('tour');
  draw();
  $('sheet').hidden = false;
  card.onclick = async (e) => {
    const b = e.target.closest('[data-t]');
    if (!b || b.disabled) return;
    const t = b.dataset.t;
    if (t === 'x') return shut();
    if (t === 'back') { i = Math.max(0, i - 1); return draw(); }
    if (t === 'next') { if (i === slides.length - 1) return shut(); i++; return draw(); }
    const step = slides[i].step;
    b.disabled = true;
    try { const to = step.run ? await step.run() : step.go; shut(); goTo(to); }
    catch (err) { b.disabled = false; toast(err.message); }
  };
}

/** A release, as slides (the button in the top bar, and Settings → About). */
export function openNews(id) {
  const rel = RELEASES.find(r => r.id === id) || RELEASES[0];
  openSlides(itemsFor(rel), 'What’s new');
}
/** The welcome tour (the welcome on Home, and Settings → About). */
export function openTour() { openSlides(tourFor(), 'Welcome'); }
