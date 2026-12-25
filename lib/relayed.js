// The services played in the person's hidden Chrome (Netflix, Prime Video, Apple TV), as a phone remote sees them.
//
// A phone browses a source by its Home's `browse` rows and plays a card by its id (the vehicle works out how:
// public/playback.js). These turn each service's own pages, as its server file reads them for the vehicle, into those
// rows, in the phone's card shapes: a film or show is a `movie` (a tap plays it, as on the vehicle's own page), a live
// channel or event is a live `video`. Only titles the person's membership includes are there already; the service's own
// tokens and addresses never are, only its title ids and its pictures.
//
// Pictures go through our own address (`/api/src/<id>/img?u=`), so a card can go in Up Next, which draws only pictures of
// ours; that address fetches only from the service's own picture servers.

const PIC_HOSTS = {
  netflix: /(^|\.)(nflxso\.net|nflximg\.net|nflximg\.com|nflxext\.com)$/i,
  prime: /^(images-na\.ssl-images-amazon\.com|images-[a-z0-9-]+\.ssl-images-amazon\.com|m\.media-amazon\.com|[a-z0-9-]+\.media-amazon\.com)$/i,
  appletv: /(^|\.)mzstatic\.com$/i,
  // (Disney+, HBO Max, Paramount+, Hulu, Crunchyroll: each one picture server, as their readers draw from: lib/*-home.js pic)
  disney: /^disney\.images\.edge\.bamgrid\.com$/i,
  hbomax: /^images\.cdn\.prd\.api\.discomax\.com$/i,
  paramount: /^wwwimage-[a-z]{2}\.pplusstatic\.com$/i,
  hulu: /^img\d?\.hulu\.com$/i,
  crunchyroll: /^imgsrv\.crunchyroll\.com$/i,
  xcom: /^pbs\.twimg\.com$/i,
};
/** Is this one of the services whose pictures our address passes on? */
export const hasPics = (sk) => Object.prototype.hasOwnProperty.call(PIC_HOSTS, String(sk));
/** The service's own picture address, checked (https, its own picture servers, nothing odd in it); '' for anything else. */
export function picAt(sk, u) {
  if (!hasPics(sk) || typeof u !== 'string' || u.length > 600) return '';
  try { const x = new URL(u); return x.protocol === 'https:' && !x.port && !x.username && !x.password && PIC_HOSTS[sk].test(x.hostname) ? x.href : ''; } catch { return ''; }
}
/** Our address for one of the service's pictures; '' when it isn't one (or the address would be too long for Up Next). */
export function picUrl(sk, u) {
  const p = picAt(sk, u);
  const out = p ? `/api/src/${sk}/img?u=${encodeURIComponent(p).replace(/'/g, '%27')}` : '';
  return out.length <= 590 ? out : '';
}

const clean = (v, max = 200) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
// A bar at the foot of the picture where the service gives one: its share watched, as a place out of 100 (it gives no times).
const bar = (pct) => (pct > 0 && pct < 100 ? { viewOffset: Math.round(pct * 10) / 10, duration: 100 } : {});

// ---- Prime Video ------------------------------------------------------------------------------
/** Prime Video's pages, in the order its own page has them. */
export const PRIME_TABS = [['home', 'Home'], ['movie', 'Movies'], ['tv', 'TV shows'], ['sports', 'Sports'], ['news', 'News'], ['live', 'Live TV']];
const onNow = (s, now) => (Array.isArray(s.airs) ? s.airs : []).find(a => a && a.b <= now && a.e > now) || null;
/** One of Prime Video's cards (lib/prime-home.js itemOf, lib/prime-live.js stationOf / eventOf, a featured title) as a
 *  phone's card; null for one that can't be played (an event that hasn't begun). `shape`: its row's. */
export function primeCard(x, shape = 'wide', now = Date.now()) {
  if (!x || typeof x !== 'object' || typeof x.id !== 'string' || !x.id) return null;
  if (Array.isArray(x.airs) || x.kind === 'Station') { // (a free channel: what is on now, the channel under it, live)
    const a = onNow(x, now), pic = picUrl('prime', (a && a.pic) || x.small || x.art || '');
    return { sk: 'prime', id: x.id, type: 'video', live: true, title: clean(a ? a.t : x.name) || clean(x.name), channel: clean(x.name, 80), thumb: pic, art: pic };
  }
  if (x.kind === 'Event') {
    if (x.state !== 'live') return null; // (it hasn't begun: nothing to play yet)
    const pic = picUrl('prime', x.pic || x.small || '');
    return { sk: 'prime', id: x.id, type: 'video', live: true, title: clean(x.name), channel: '', thumb: pic, art: pic };
  }
  const pic = picUrl('prime', x.pic || x.small || '');
  const line = x.left ? `${x.left} min left` : clean(x.part, 60) || clean(x.badge, 40);
  return { sk: 'prime', id: x.id, type: 'movie', title: clean(x.name), line, art: pic, thumb: pic, ...(shape === 'poster' ? { poster: pic } : {}), ...bar(Number(x.pct)) };
}
/** A Prime Video page's answer (lib/primeplay.js browse) as a phone's Home: {continue, sections, browse, tabs, tab, wait}.
 *  Its featured titles are its first row; Live TV's guide is a row of its channels, each with what is on now. */
export function primeHome(d, tab = 'home', now = Date.now()) {
  d = d && typeof d === 'object' ? d : {};
  const row = (title, items, shape = 'wide') => ({ title: clean(title, 120), items: (Array.isArray(items) ? items : []).map(x => primeCard(x, shape, now)).filter(Boolean) });
  const rows = [];
  if (Array.isArray(d.featured) && d.featured.length) rows.push(row('Featured', d.featured));
  for (const r of Array.isArray(d.rows) ? d.rows : []) if (r && r.title) rows.push(row(r.title, r.items, r.kind === 'poster' ? 'poster' : 'wide'));
  if (d.guide && Array.isArray(d.guide.stations)) rows.push(row('Your stations', d.guide.stations));
  return { continue: [], sections: [], browse: rows.filter(r => r.title && r.items.length), tabs: PRIME_TABS, tab: PRIME_TABS.some(t => t[0] === tab) ? tab : 'home', ...(d.wait ? { wait: true } : {}) };
}
/** What Prime Video found for some words (lib/primeplay.js search) as a phone's search answer: {items, channels, wait, busy}. */
export function primeFound(d) {
  d = d && typeof d === 'object' ? d : {};
  const items = [], seen = new Set();
  for (const r of Array.isArray(d.rows) ? d.rows : []) for (const x of (r && Array.isArray(r.items) ? r.items : [])) {
    const c = primeCard(x, r.kind === 'poster' ? 'poster' : 'wide');
    if (c && !seen.has(c.id) && items.length < 40) { seen.add(c.id); items.push(c); }
  }
  return { items, channels: [], ...(d.busy ? { wait: true, busy: true } : {}) };
}
/** What a phone, or Up Next, needs said of a Prime Video id when it is opened by its id alone: {t (its name, or a channel's
 *  programme), st (a channel's name), air (an event on the air), pic}. From one of its cards as read. */
export function primeName(x, now = Date.now()) {
  if (!x || typeof x !== 'object' || typeof x.id !== 'string') return null;
  if (Array.isArray(x.airs) || x.kind === 'Station') { const a = onNow(x, now); return { t: clean(a ? a.t : x.name), st: clean(x.name, 120), air: false, pic: (a && a.pic) || x.small || x.art || '' }; }
  if (x.kind === 'Event') return { t: clean(x.name), st: '', air: x.state === 'live', pic: x.pic || x.small || '' };
  return { t: clean(x.name), st: '', air: false, pic: x.pic || x.small || '' };
}

// ---- Apple TV ---------------------------------------------------------------------------------
// Its rows' kinds whose pictures are upright (lib/appletv-home.js cardOf).
const UPRIGHT = ['showcase', 'chart', 'brick', 'lockup'];
/** One of Apple TV's cards (lib/appletv-home.js cardOf, featuredOf, or upNextOf for Continue Watching) as a phone's card. A
 *  show plays as Apple's own Play on its page does (the next episode, or where it was left). */
export function appleCard(x, shape = 'lockup') {
  if (!x || typeof x !== 'object' || typeof x.id !== 'string' || !x.id) return null;
  if (shape === 'cw') { // (an episode left partway: the show, then the episode's number and what is left)
    const pic = picUrl('appletv', x.pic);
    return { sk: 'appletv', id: x.id, type: 'movie', title: clean(x.show) || clean(x.title), line: [clean(x.code, 20), clean(x.left, 40)].filter(Boolean).join(' · ') || clean(x.title), art: pic, thumb: pic, ...bar(x.frac != null ? Number(x.frac) * 100 : 0) };
  }
  const pic = picUrl('appletv', shape === 'featured' ? x.bgSmall || x.bg : x.pic);
  if (!pic) return null;
  return { sk: 'appletv', id: x.id, type: 'movie', title: clean(x.title), line: clean(x.genre || (Array.isArray(x.genres) ? x.genres[0] : '') || x.type, 40), art: pic, thumb: pic, ...(UPRIGHT.includes(shape) ? { poster: pic } : {}) };
}
/** Apple TV's page (lib/appletv.js browse) as a phone's Home: its featured titles first, Continue Watching where Apple's page
 *  has it, then its rows. Its collections ("rooms") are left out: they open as pages of their own on the vehicle. */
export function appleHome(d) {
  d = d && typeof d === 'object' ? d : {};
  const row = (title, items, shape) => ({ title: clean(title, 120), items: (Array.isArray(items) ? items : []).map(x => appleCard(x, shape)).filter(Boolean) });
  const rows = [];
  if (Array.isArray(d.featured) && d.featured.length) rows.push(row('Featured', d.featured, 'featured'));
  const rs = Array.isArray(d.rows) ? d.rows : [];
  if (!rs.some(r => r && r.kind === 'upnext')) rows.push(row('Continue Watching', d.upNext, 'cw'));
  for (const r of rs) {
    if (!r || r.kind === 'rooms') continue;
    rows.push(r.kind === 'upnext' ? row('Continue Watching', d.upNext, 'cw') : row(r.title, r.items, r.kind));
  }
  return { continue: [], sections: [], browse: rows.filter(r => r.title && r.items.length), ...(d.wait ? { wait: true } : {}) };
}
/** What Apple TV found for some words (lib/appletv.js search) as a phone's search answer: {items, channels, wait, busy}. */
export function appleFound(d) {
  d = d && typeof d === 'object' ? d : {};
  const items = [], seen = new Set();
  for (const r of Array.isArray(d.rows) ? d.rows : []) for (const x of (r && Array.isArray(r.items) ? r.items : [])) {
    const c = appleCard(x, r.kind);
    if (c && !seen.has(c.id) && items.length < 40) { seen.add(c.id); items.push(c); }
  }
  return { items, channels: [], ...(d.busy ? { wait: true, busy: true } : {}) };
}
