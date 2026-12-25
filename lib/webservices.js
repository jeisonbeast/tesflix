// The streaming services played in each person's own Chrome on the server (lib/webvideo.js), as Netflix is.
// Each spec says where the service's pages are; the patterns are matched against host + path
// ("www.disneyplus.com/en-us/home"). Each is switched off with its `env` set to 0.
//
//   hosts       the hosts its tab may show as the page itself (its sign-in's too)
//   origin      where its titles' paths are opened from
//   start       its front page
//   signin      its sign-in page (signed out, its front page is often its sign-up); without one, its own "Sign in" link is followed
//   signinLast  its sign-in page, used only when its pages carry no "Sign in" link to follow
//   authCookie  {urls, name}: a cookie only someone signed in has, for a site that shows its pages to anyone
//   signedOut   a page only someone signed out sees (its sign-in, its welcome page)
//   signedIn    a page only someone signed in sees
//   signButton  signed out is told by a "Sign in" button on the page (a site that looks the same either way)
//   watch       its player's page (a player opened over a title's page is known by its picture filling the screen)
//   link        the path of one of its titles (a link to it on its pages), as a RegExp source
//   pages       its pages that TesFlix's page has as tabs: [key, label, path]; the first is Home
//   pagesDirect its pages are opened at their own address (rather than looked for in its menu, whose addresses change)
//   search      the address of its search for some words (already encoded)
//   subs        where its subtitles are drawn over the picture (kept showing while the film is recorded)
//   subsFill    a layer its player places subtitles in by itself (kept showing over the whole picture while recorded)
//   subsKeep    a caption box its player places over the picture itself (kept showing where it is, above the picture)
//   titleSel    where its player writes the title being watched
//   hide        what its pages keep hidden: a notice over its page and its film that could only be agreed to (never pressed)
//   letGo       its player holds one of the person's streams until its own site has left it: left by its own link first
//   refused     its player's own notice that it won't play (a stream limit): a title opening stops there, and the vehicle is told its words
//   sites       the sites whose sign-in is taken out of the person's Chrome when they sign out
//   live        its pages that can be a live broadcast (watched for one: LIVE, and gone back in)
//   titleCut    what its page's title has beside the video's own, where the service's name can't be looked for
//   phone       false: its sign-in can't be typed from a phone (it is in a frame from another site), only on the live picture
//   reader      its catalogue read as data: all at once ({READ_JS, homeOf}, as lib/paramount-home.js; with TAP_JS noting how its
//               app asks, lib/disney-home.js), or as its app receives it ({TAP_JS, HOME_JS, FILL_JS, homeOf}, as lib/hbomax-home.js);
//               without one, what its pages draw is read. With {searchJs, foundOf} (lib/crunchyroll-home.js), its search too.
//               With readAt(path) (lib/crunchyroll-home.js), any of its pages is read from any other: while a film is open in
//               its tab, its pages and search are read beside it, in the film's own page, never moved. Without, its own page
//               is shown then (Paramount+'s READ_JS reads the rows of the page it is on, so it has none)
//   top         the tallest picture it sends Chrome on Linux (its DRM's limit there), so it is recorded no larger
//   profilePage its "who is watching" page, for TesFlix's own profile sheet (lib/webvideo.js profiles); without one, it is
//               looked for where its own pages lead, and its own page is offered when none is found
//   chooser     for one whose "who is watching" has no address, drawn over whichever page is open (Crunchyroll): {open: the
//               button that brings it up, up: what is there while it shows} (CSS selectors)
//   profileSel  what its profiles' tiles are on that page (a CSS selector), where the generic reading (anything pressable
//               with a short name on it) takes the wrong things; pinSel the same for its PIN step's boxes
//
// Found from the services' public pages, 2026-12-07; not yet tried against each one signed in. A page whose rows
// can't be read shows the service's own page instead.
import { makeService } from './webvideo.js';
import * as disneyHome from './disney-home.js';
import * as hbomaxHome from './hbomax-home.js';
import * as paramountHome from './paramount-home.js';
import * as huluHome from './hulu-home.js';
import * as crunchyrollHome from './crunchyroll-home.js';
import * as xHome from './x-home.js';

const LOCALE = '([a-z]{2}-[a-z]{2}/)?';
export const SPECS = [
  {
    id: 'disney', name: 'Disney+', env: 'DISNEYPLUS',
    hosts: /(^|\.)(disneyplus\.com|disney\.com|go\.com)$/i,
    origin: 'https://www.disneyplus.com', start: 'https://www.disneyplus.com/home',
    signedOut: new RegExp(`disneyplus\\.com/${LOCALE}(identity|login|sign-up|signup|welcome|commerce)|^(www\\.)?disneyplus\\.com/?(${LOCALE})?$|registerdisney\\.go\\.com`, 'i'), signButton: true,
    signedIn: new RegExp(`disneyplus\\.com/${LOCALE}(home|browse|movies|series|video|play|search|watchlist|select-profile|profiles|edit-profiles|brand|entity|originals|account)`, 'i'),
    watch: new RegExp(`disneyplus\\.com/${LOCALE}(video|play)/`, 'i'),
    link: `^/${LOCALE}(video/|play/|movies/[^/]+/|series/[^/]+/|browse/entity-)`,
    pages: [['home', 'Home', '/home'], ['movies', 'Movies', '/movies'], ['series', 'Series', '/series'], ['watchlist', 'Watchlist', '/watchlist']],
    search: (q) => `https://www.disneyplus.com/browse/search?q=${q}`,
    subs: 'timed-text-override-region, .dss-subtitle-renderer-wrapper, .hive-subtitle-renderer-wrapper',
    subsFill: 'timed-text-override-region, .dss-subtitle-renderer-wrapper, .hive-subtitle-renderer-wrapper', // (it places its lines inside these itself: the first alone, pinned to the bottom, showed none, 2026-12-07)
    titleSel: '.title-field',
    top: 480, // (854×480 seen, 2026-12-07)
    reader: disneyHome,
    ad: 'ad-badge-overlay', // (its badge while an advert plays: "Ad 1:28 Learn More"; the video's length and clock are then the advert's, 2026-12-12)
    profilePage: '/profiles/select', // ("Who's Watching?": round tiles with names under, a lock under a locked one; its PIN step /profiles/select/enter-pin/<id>, four boxes; a pick goes to /home, seen 2026-12-15)
    sites: ['disneyplus.com', 'bamgrid.com'],
  },
  {
    id: 'hbomax', name: 'HBO Max', aka: ['Max'], env: 'HBOMAX',
    hosts: /(^|\.)(hbomax\.com|max\.com)$/i,
    origin: 'https://www.hbomax.com', start: 'https://www.hbomax.com/home', signin: 'https://auth.hbomax.com/login',
    signedOut: /^auth\.|(hbomax|max)\.com\/(auth\/|signin|sign-in|login|welcome)|^(www\.)?(hbomax|max)\.com\/?$/i, signButton: true,
    signedIn: /^(play|www)\.(hbomax|max)\.com\/(home|page|show|movie|video|search|profile|my-stuff|feature|mini-series|channel)|^play\.(hbomax|max)\.com\/$/i,
    watch: /^(play|www)\.(hbomax|max)\.com\/video\/watch\//i,
    link: '^/(show|movie|feature|mini-series|standalone|topical|video/watch)/',
    pages: [['home', 'Home', '/home'], ['series', 'Series', '/series'], ['movies', 'Movies', '/movies'], ['mine', 'My Stuff', '/my-stuff']],
    search: (q) => `https://www.hbomax.com/search?q=${q}`,
    subs: '[data-testid="CueBoxContainer"], [class*="CaptionWindow"]',
    subsFill: '[data-testid="caption_renderer_overlay"]', // (its captions now, placed by the player inside a layer over the picture, 2026-12-07)
    reader: hbomaxHome, // (its catalogue, as its own app receives it)
    top: 480, // (416×224 seen, 2026-12-07)
    sites: ['hbomax.com', 'max.com'],
  },
  {
    id: 'paramount', name: 'Paramount+', env: 'PARAMOUNTPLUS',
    hosts: /(^|\.)paramountplus\.com$/i,
    origin: 'https://www.paramountplus.com', start: 'https://www.paramountplus.com/home/', signin: 'https://www.paramountplus.com/account/signin/',
    signedOut: /paramountplus\.com\/(account\/signin|signin|signup|account\/signup)|^(www\.)?paramountplus\.com\/?$/i, signButton: true,
    signedIn: /paramountplus\.com\/(home|shows|movies|live-tv|search|browse|brands|user-profile|profile|account\/(?!sign))/i,
    watch: /paramountplus\.com\/(shows|movies)\/video\//i,
    link: '^/(shows|movies)/[^/]+',
    pages: [['home', 'Home', '/home/'], ['shows', 'Shows', '/shows/'], ['movies', 'Movies', '/movies/']],
    search: (q) => `https://www.paramountplus.com/search/?q=${q}`,
    subs: '.gwt-subtitles, [class*="subtitles-container"]',
    subsKeep: '.timed-text-css-box-container-mask', // (its player's own caption box, placed over the picture by it: kept showing where it is, 2026-12-07)
    reader: paramountHome,
    sites: ['paramountplus.com'],
  },
  {
    id: 'hulu', name: 'Hulu', env: 'HULU',
    hosts: /(^|\.)(hulu\.com|disneyplus\.com|disney\.com|go\.com)$/i, // (Hulu signs in with a Disney account)
    origin: 'https://www.hulu.com', start: 'https://www.hulu.com/hub/home', signin: 'https://auth.hulu.com/web/login',
    signedOut: /hulu\.com\/(welcome|login|signup|start)|^auth\.hulu\.com|registerdisney\.go\.com|^(www\.)?hulu\.com\/?$/i, signButton: true,
    signedIn: /hulu\.com\/(hub|series|movie|watch|search|my-stuff|profiles|account|network)/i,
    watch: /hulu\.com\/watch\//i,
    link: '^/(series|movie|watch)/',
    pages: [['home', 'Home', '/hub/home'], ['tv', 'TV', '/hub/tv'], ['movies', 'Movies', '/hub/movies'], ['mine', 'My Stuff', '/my-stuff']],
    search: (q) => `https://www.hulu.com/search?q=${q}`,
    subs: '.ClosedCaption',
    subsFill: '.ClosedCaption', // (the layer holding its two caption renderers, stretched over the picture: it places its lines 30px above that layer's foot; the renderers stretched themselves put them at the top, 2026-12-07)
    noEscape: true, // (Escape closes its player: its menus are shut with their own control only, 2026-12-07)
    player: '.hulu-player-app', // (its player lies over its site, kept under it with a playing preview, its links and menus: only what is in the player counts, 2026-12-07)
    seekByPlayer: true, // (its video's time and its player's commands are both ignored: straight to its own bar, 2026-12-08)
    reader: huluHome,
    sites: ['hulu.com'],
  },
  {
    // (seen signed in on Linux: its catalogue and search read as data, its player 1920×1080, no `top`; it plays in
    // its own page, not a frame, and a series page's "Continue Watching E…" or "Start Watching E1" is its Play)
    id: 'crunchyroll', name: 'Crunchyroll', env: 'CRUNCHYROLL',
    hosts: /(^|\.)crunchyroll\.com$/i,
    origin: 'https://www.crunchyroll.com', start: 'https://www.crunchyroll.com/discover', signin: 'https://sso.crunchyroll.com/login',
    authCookie: { urls: ['https://www.crunchyroll.com/'], name: /^etp_rt$/ }, // (its pages show to anyone: only someone signed in has its session cookie)
    signedOut: /^sso\.crunchyroll\.com\/|crunchyroll\.com\/(login|register|welcome)/i,
    signedIn: /^www\.crunchyroll\.com\/([a-z]{2}(-[a-z0-9]{2,3})?\/)?(discover|videos|series|watch|search|watchlist|history|simulcasts|account)/i,
    watch: /^www\.crunchyroll\.com\/([a-z]{2}(-[a-z0-9]{2,3})?\/)?watch\//i,
    link: '^/([a-z]{2}(-[a-z0-9]{2,3})?/)?(series|watch)/',
    pages: [['home', 'Home', '/discover'], ['new', 'New', '/videos/new'], ['popular', 'Popular', '/videos/popular'], ['simulcast', 'Simulcast', '/simulcast'], ['watchlist', 'Watchlist', '/watchlist']],
    search: (q) => `https://www.crunchyroll.com/search?q=${q}`,
    subs: '#player-container .bitmovinplayer-container > div:not(.bitmovinplayer-poster)',
    subsFill: '#player-container .bitmovinplayer-container > div:not(.bitmovinplayer-poster)', // (its player's own unnamed layer over the picture, its lines placed inside it)
    titleSel: '.erc-current-media-info .show-title-link', // (the series' name; its heading is the episode's, "E1 - …")
    hide: '#onetrust-consent-sdk', // (its cookie notice over the foot of every page and its film offers only OK: kept hidden, not agreed to)
    seekByPlayer: true, // (its video's time set back past what it had fetched left it seeking for good, 420 s to 10 s, still stuck after a minute: its own bar, "Video timeline")
    letGo: true, // (its page ends its stream only when its own app leaves the player: put away or navigated over, it stayed counted and the next play met "Stream Limit Reached")
    refused: '[data-testid="error-overlay"]', // (its player's error over the picture, a dialog titled and described by its own words: "Stream Limit Reached" with a Try Again button, its play request answered 420)
    // ("Who's going on an adventure?" lies over the page, its address unchanged; a pick takes it away in place. "Switch
    //  Profile" is a button in its menu and, always there, in its footer. Seen 2026-12-16; no profile with a PIN was.)
    chooser: { open: '[data-t="switch-profile-link"]', up: '.erc-multiple-profiles-layout, [data-t="profile-button"]' },
    profileSel: '[data-t="profile-button"]', // (beside them "Add New", a link)
    reader: crunchyrollHome,
    sites: ['crunchyroll.com'],
  },
  {
    // (2026-12-20: video first, as X's own TV app is: lib/x-home.js reads the videos and live broadcasts of the tab showing,
    // its chips X's own tabs; a post's video page and a live broadcast are its player's pages, handed to the vehicle's player)
    id: 'xcom', name: 'X', env: 'XCOM',
    hosts: /(^|\.)(x\.com|twitter\.com)$/i,
    origin: 'https://x.com', start: 'https://x.com/home', signin: 'https://x.com/i/flow/login',
    authCookie: { urls: ['https://x.com/'], name: /^auth_token$/ }, // (its posts show to anyone: only someone signed in has its session cookie)
    signedOut: /^(www\.)?x\.com\/(i\/flow\/(login|signup)|login|logout|signup)|^(www\.)?x\.com\/?$/i,
    signedIn: /^(www\.)?x\.com\/(home|explore|notifications|messages|search|settings|i\/(bookmarks|broadcasts|lists|spaces))/i,
    watch: /^(www\.)?x\.com\/(i\/broadcasts\/|[A-Za-z0-9_]{1,15}\/status\/[0-9]+\/video\/)/i,
    live: /^(www\.)?x\.com\/i\/broadcasts\//i, // (live, or the replay of one: lib/webvideo.js watchJs tells which)
    titleCut: /^(\(\d+\+?\)\s*)?(.{1,60}? on X:\s*)?|\s*\/ X$/g, // ("(3) Name on X: “…” / X")
    link: '^/(i/broadcasts/[A-Za-z0-9]+|[A-Za-z0-9_]{1,15}/status/[0-9]+/video/1)$',
    pages: [['home', 'Home', '/home'], ['trending', 'Trending videos', '/search?q=filter%3Anative_video%20min_faves%3A2000&src=typed_query']],
    pagesDirect: true, // (Trending videos is a search of ours: opened at its address, not looked for in X's menu)
    search: (q) => `https://x.com/search?q=${q}%20filter%3Anative_video&src=typed_query`,
    reader: xHome,
    whoJs: xHome.WHO_JS,
    sites: ['x.com', 'twitter.com'],
  },
];

/** id -> the service (lib/webvideo.js makeService). */
export const WEB = new Map(SPECS.map(s => [s.id, makeService(s)]));
