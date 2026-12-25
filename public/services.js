// Every service TesFlix can play from, in one list. Settings → Sources is drawn from it (a tab
// per type, the rows you have, and the "Add" chooser), and the server reads it too
// (lib/sources.js gives each source its type). Plain data only: this file is loaded by the
// car's page AND by the server, so it imports nothing.
//
// Adding a service starts with an entry here: docs/adding-a-service.md has the whole path.
//
//   id       its name in code and addresses: lowercase letters and digits
//   name     as the person reads it
//   type     'watch' | 'music' | 'games': the tab it is listed under (the same three as the dock)
//   shelf    'libraries' | 'services': its group on the Watch and Music shelves. 'libraries' is media the person hosts
//            (a Plex or Jellyfin server's libraries); everything else is 'services', listed A to Z by its logo. (Games has
//            no such groups: its entries say 'services'.)
//   also     other types it also serves (Plex holds music as well as video)
//   what     one short line for the chooser: what it is, or what you sign in with
//   tile     how its square is drawn: `cls` is a class in style.css, `icon` a key of BRAND or
//            ICONS in icons.js (or 'pc' / 'pad'). Without one, the name's first letter is shown.
//            A service's own mark comes from an open icon set and is named in THIRD-PARTY.md.
//   add      what choosing it does: {go: '#/…'} opens a page, {post: '/api/…', body} switches it on
//   manage   the page for one that is connected, when it isn't a source with a page of its own
//   signin   the page that signs in again after the service ended the sign-in, where that isn't add.go (YouTube and Twitch
//            stay, signed out: their own sign-in page). signInAt() below says where for any notice (lib/notices.js).
//   signout  where signing out of it is asked (POST). With it, the service's row in Settings → Sources opens a page of its
//            own there, the same for every such service: whose account, a way in, and signing out. (Every `flag` service has
//            one: the test checks.)
//   How it is known to be connected, one of:
//     kinds    the `kind` of the sources it makes (lib/sources.js)
//     flag     a true/false field of /api/session (a sign-in kept per person)
//     device   'pc' | 'ps': a device listed by /api/games
//   billboard  what it leaves partway may be shown on Home's billboard: set it only if each item carries a wide
//            picture with no lettering in it (`bg`) and, for most, the title's own logo (`logo`). Without it
//            the items are in Continue Watching all the same. (YouTube's only picture is a thumbnail with
//            words baked in, which the billboard's own title then lies across: tried 2026-12-04.)
//   many     more than one can be added (`more` is the chooser's wording for the next one)
//   owner    only the owner can add it (it is the server's, not each person's own)
//   needs    a field of /api/session that must be true for it to be offered at all
//   fixed    that field is a server setting (lib/stage.js): it doesn't change while the server runs, so it isn't asked for again
//   after    the id of a service that must be connected first
//   web      played in the person's Chrome on the server as Netflix is (lib/webservices.js); its page is #/w/<id>
//   sd       it plays in standard definition only here (the service sends a browser on Linux no more: docs/settings.md).
//            Said once, by a line on its sign-in (signin-form.js SD_LINE), not on its pages.
export const TYPES = { watch: 'Watch', music: 'Music', games: 'Games' };
/** The two groups of the Watch and Music shelves, in the order they stand. */
export const SHELVES = ['libraries', 'services'];

// (`<id>Ok`: on this server, Linux with its setting not 0, as Netflix's and Prime Video's: offered only where it can run.)
const web = (id, name, what, sd = false) => ({ id, name, type: 'watch', shelf: 'services', what, tile: { cls: 'kind-web', icon: id }, flag: id, add: { go: `#/w/${id}` }, manage: `#/w/${id}`, signout: `/api/web/${id}/signout`, web: true, needs: `${id}Ok`, fixed: true, ...(sd ? { sd } : {}) });

export const SERVICES = [
  { id: 'plex', name: 'Plex', type: 'watch', shelf: 'libraries', also: ['music'], what: 'Your own server', tile: { cls: 'kind-plex', icon: 'plex' }, kinds: ['plex'], add: { go: '#/add/plex' }, owner: true, billboard: true },
  { id: 'jellyfin', name: 'Jellyfin', type: 'watch', shelf: 'libraries', also: ['music'], what: 'Your own server', tile: { cls: 'kind-jellyfin', icon: 'jellyfin' }, kinds: ['jellyfin'], add: { go: '#/add' }, owner: true, many: true, more: 'Another Jellyfin server', billboard: true },
  { id: 'iptv', name: 'Live TV', type: 'watch', shelf: 'services', what: 'Login, playlist or stream link', tile: { cls: 'kind-xtream', icon: 'iptv' }, kinds: ['xtream', 'm3u', 'streams'], add: { go: '#/add/tv' }, many: true, more: 'Another provider or stream' },
  { id: 'plexlive', name: 'Plex Channels', type: 'watch', shelf: 'services', what: 'Uses your Plex sign-in', tile: { cls: 'kind-plex', icon: 'plex' }, kinds: ['plexlive'], add: { post: '/api/plexlive/enable', body: { on: true } }, after: 'plex' }, // (Plex's free channels, on the Live TV page)
  { id: 'youtube', name: 'YouTube', type: 'watch', shelf: 'services', what: 'Your Google account', tile: { cls: 'kind-youtube', icon: 'youtube' }, kinds: ['youtube'], add: { post: '/api/yt/enable', body: {} }, signin: '#/yt-signin' },
  { id: 'twitch', name: 'Twitch', type: 'watch', shelf: 'services', what: 'Live streams and past broadcasts', tile: { cls: 'kind-twitch', icon: 'twitch' }, kinds: ['twitch'], add: { post: '/api/twitch/enable', body: {} }, signin: '#/twitch-signin' },
  { id: 'stremio', name: 'Stremio', type: 'watch', shelf: 'services', what: 'Your Stremio account, or add-ons by link', tile: { cls: 'kind-stremio', icon: 'stremio' }, kinds: ['stremio'], add: { go: '#/stremio-signin' }, billboard: true },
  { id: 'browser', name: 'Browser', type: 'watch', shelf: 'services', what: 'Any website', tile: { cls: 'kind-plain', icon: 'globe' }, flag: 'browser', plain: true, add: { post: '/api/browse/enable' }, manage: '#/settings/browser', needs: 'browserOk', fixed: true }, // (`plain`: nothing to sign in to)
  web('disney', 'Disney+', 'Sign in with your account', true), // (at most 480p seen, 2026-12)
  web('hbomax', 'HBO Max', 'Sign in with your account', true),
  web('paramount', 'Paramount+', 'Sign in with your account', true), // (540p, as Prime Video's)
  web('hulu', 'Hulu', 'Sign in with your account'),
  web('crunchyroll', 'Crunchyroll', 'Sign in with your account'),
  web('xcom', 'X', 'Live videos and posts'),
  { id: 'ytv', name: 'YouTube TV', type: 'watch', shelf: 'services', what: 'Live channels with your plan', tile: { cls: 'kind-youtube', icon: 'ytv' }, flag: 'ytv', add: { go: '#/ytv' }, manage: '#/ytv', signout: '/api/ytv/signout', needs: 'ytvOk', fixed: true },
  { id: 'netflix', name: 'Netflix', type: 'watch', shelf: 'services', what: 'Sign in with your account', tile: { cls: 'kind-netflix', icon: 'netflix' }, flag: 'netflix', add: { go: '#/netflix' }, manage: '#/netflix', signout: '/api/netflix/signout', needs: 'netflixOk', fixed: true },
  { id: 'prime', name: 'Amazon Prime Video', type: 'watch', shelf: 'services', what: 'With your Prime membership', tile: { cls: 'kind-prime', icon: 'prime' }, flag: 'prime', add: { go: '#/prime' }, manage: '#/prime', signout: '/api/prime/signout', needs: 'primeOk', fixed: true, sd: true },
  { id: 'appletv', name: 'Apple TV', type: 'watch', shelf: 'services', what: 'Sign in with your account', tile: { cls: 'kind-appletv', icon: 'appletv' }, flag: 'appletv', add: { go: '#/appletv' }, manage: '#/appletv', signout: '/api/appletv/signout', needs: 'appletvOk', fixed: true, sd: true },
  { id: 'ytmusic', name: 'YouTube Music', type: 'music', shelf: 'services', what: 'Uses your YouTube sign-in', tile: { cls: 'kind-youtube', icon: 'ytmusic' }, kinds: ['ytmusic'], add: { post: '/api/yt/music', body: { on: true } }, after: 'youtube', signin: '#/yt-signin' },
  { id: 'spotify', name: 'Spotify', type: 'music', shelf: 'services', what: 'Your Premium account', tile: { cls: 'kind-spotify', icon: 'spotify' }, kinds: ['spotify'], add: { go: '#/add/spotify' }, needs: 'spotify' },
  { id: 'pc', name: 'Gaming PC', type: 'games', shelf: 'services', what: 'Steam, Epic or desktop', tile: { cls: 'dev-pc', icon: 'pc' }, device: 'pc', add: { go: '#/games/pc' }, owner: true, many: true, more: 'Another PC' },
  { id: 'ps', name: 'PlayStation', type: 'games', shelf: 'services', what: 'PS5 or PS4 Remote Play', tile: { cls: 'dev-ps', icon: 'playstation' }, device: 'ps', add: { go: '#/games/ps' }, owner: true, many: true, more: 'Another PlayStation' },
  { id: 'psn', name: 'PlayStation Network', type: 'games', shelf: 'services', what: 'Your PS5 wherever it is, with your own account', tile: { cls: 'dev-ps', icon: 'playstation' }, flag: 'psn', add: { go: '#/games/psn' }, manage: '#/games/psn', signout: '/api/ps/signout', needs: 'psnOk' },
  { id: 'xbox', name: 'Xbox', type: 'games', shelf: 'services', what: 'Cloud Gaming and your own console', tile: { cls: 'kind-xbox', icon: 'xbox' }, flag: 'xbox', add: { go: '#/games/xbox' }, manage: '#/games/xbox', signout: '/api/xbox/signout' },
  { id: 'gfn', name: 'GeForce NOW', type: 'games', shelf: 'services', what: 'Your NVIDIA account', tile: { cls: 'kind-nvidia', icon: 'nvidia' }, flag: 'gfn', add: { go: '#/games/gfn' }, manage: '#/games/gfn', signout: '/api/gfn/signout' },
];

export const serviceOf = (id) => SERVICES.find(s => s.id === id) || null;
/** Where a person signs in again to what ended their sign-in (a notice's id, lib/notices.js): a service's own sign-in, or
 *  for a media source of theirs (a Jellyfin server, a Live TV login) its page in Settings. The same from the vehicle (the
 *  settings button's tip, the shelf's tile) and from the owner's notification. */
export const signInAt = (id) => { const v = serviceOf(id); return v ? v.signin || v.add.go || '#/settings/sources' : `#/settings/source/${encodeURIComponent(id)}`; };
/** Is it played in the person's Chrome on the server, as Netflix is (lib/webservices.js)? */
export const isWeb = (id) => SERVICES.some(s => s.web && s.id === id);
/** The service a source of this kind belongs to (lib/sources.js: 'plex', 'xtream', …). */
export const serviceOfKind = (kind) => SERVICES.find(s => (s.kinds || []).includes(kind)) || null;
/** Do this kind of source's libraries stand under "Your libraries" on the shelves (a Plex or Jellyfin server's)? */
export const isLibraryKind = (kind) => (serviceOfKind(kind) || {}).shelf === 'libraries';
/** Is it listed under this type's tab? */
export const inType = (svc, type) => !!svc && (svc.type === type || (svc.also || []).includes(type));

/** What is wrong with the list, as text (empty when nothing is): the test runs this. */
export function problems(list = SERVICES) {
  const out = [], seen = new Set(), kinds = new Set();
  for (const s of list) {
    const at = `service "${s.id}"`;
    if (!/^[a-z][a-z0-9]{1,15}$/.test(s.id || '')) out.push(`${at}: id must be lowercase letters and digits`);
    if (seen.has(s.id)) out.push(`${at}: listed twice`);
    seen.add(s.id);
    if (!s.name || !s.what) out.push(`${at}: needs a name and a "what" line`);
    if (!TYPES[s.type]) out.push(`${at}: type must be one of ${Object.keys(TYPES).join(', ')}`);
    if (!SHELVES.includes(s.shelf)) out.push(`${at}: shelf must be one of ${SHELVES.join(', ')} (the group it joins on the Watch and Music shelves)`);
    if (s.shelf === 'libraries' && (s.type === 'games' || !(s.kinds || []).length)) out.push(`${at}: 'libraries' is for a server of the person's own media (its sources' libraries are listed)`);
    for (const t of s.also || []) if (!TYPES[t] || t === s.type) out.push(`${at}: "also" holds other types only`);
    if ([s.kinds, s.flag, s.device].filter(Boolean).length !== 1) out.push(`${at}: needs exactly one of kinds, flag, device`);
    for (const k of s.kinds || []) { if (kinds.has(k)) out.push(`${at}: source kind "${k}" belongs to another service too`); kinds.add(k); }
    const a = s.add || {};
    if (!(/^#\//.test(a.go || '') ^ /^\/api\//.test(a.post || ''))) out.push(`${at}: add needs {go: '#/…'} or {post: '/api/…'}`);
    if (s.manage && !/^#\//.test(s.manage)) out.push(`${at}: manage is a page ('#/…')`);
    if (s.signin && !/^#\//.test(s.signin)) out.push(`${at}: signin is a page ('#/…')`);
    if ((s.flag || s.device) && !s.kinds && !s.manage && !s.device) out.push(`${at}: needs a manage page`);
    if (s.many && !s.more) out.push(`${at}: "many" needs "more" (the wording for the next one)`);
    if (s.after && !list.some(x => x.id === s.after)) out.push(`${at}: "after" names a service that isn't listed`);
  }
  return out;
}
