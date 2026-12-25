# Adding a service

For a new video service, music service, or place games come from. The general process is in [`CONTRIBUTING.md`](../CONTRIBUTING.md); the rules are in [`principles.md`](principles.md).

## Steps

1. Add an entry to [`public/services.js`](../public/services.js).
2. Add one server file.
3. Add its routes.
4. Add its page.
5. Add tests.

Settings → Sources needs no code: its tab, row and chooser tile come from the entry and its logo.

## A new service ships listed

A service that reaches the main branch is offered to everyone and expected to work. It has one setting, named after it (`PRIMEVIDEO`), read with `stage()` from `lib/stage.js`:

| Setting | Stage | What it means |
|---|---|---|
| unset or `1` | listed | Offered to everyone on the server. |
| `0` | off | Its addresses answer 404, and nothing lists it. |

- The server file exports `on()` (not off). Routes refuse when `on()` is false.
- `/api/session` carries `<id>Ok`: on this server, where it can run (Linux, for a service played in the server’s browser).
- The page’s route, the entry’s `needs` and the What’s new item check `<id>Ok`; the entry also has `fixed: true`.
- A feature still being tried, not a service, can be off until its setting is `1`: `stage('NAME', 'off')`. Nothing uses this now.

## 1. The entry

| Field | What it is |
|---|---|
| `id` | Lowercase letters and digits. |
| `name`, `what` | The name, and one line for the chooser, short enough for its tile (about 30 characters). |
| `type` | `watch`, `music` or `games`. Exactly one. |
| `shelf` | Its group on the Watch and Music shelves: `libraries` for a server of the person's own media (Plex, Jellyfin), `services` for everything else. Say which, and why, in the pull request. Games entries say `services`. |
| `also` | A second type it truly serves (Plex: music). Usually left out. |
| `tile` | A class from `style.css` and an icon key from `icons.js`: its small icon, in Settings only where it has no logo (below). |
| `add` | `{go: '#/…'}` opens a page; `{post: '/api/…'}` switches it on. |
| `kinds`, `flag` or `device` | How TesFlix knows it is connected. Exactly one. |
| `manage`, `signout` | For a `flag` service: its own page, and the address that signs out of it (POST). Settings → Sources then gives it the same page every sign-in service has: whose account, Open, and Hold to sign out. |
| `many`, `more` | Set both if a second one can be added. |
| `owner` | Set if only the owner can add it. |
| `billboard` | Set if what it leaves partway suits Home's billboard: each item has a wide picture with no lettering in it (`bg`) and, for most, the title's logo (`logo`). |

There are three types. Something that fits none is not a source: open an issue first.

`npm test` checks the list and says what is wrong with an entry.

## 2. The server file

`lib/<id>.js`, or `lib/games/<id>.js` for games. Copy the nearest neighbour:

| Your service | Read first |
|---|---|
| Video or music with a sign-in | `lib/twitch.js`, `lib/spotify.js` |
| A service that only plays on its own site | `lib/netflix.js`, with `lib/browser.js` (a hidden browser for each person and service) and `lib/netflix-home.js` (its pages read as data for TesFlix's own) |
| A media server the owner runs | `lib/jellyfin.js` |
| A cloud game service | `lib/games/xbox.js`, `lib/games/gfn.js` |

Every one of them:

- **Signs in per person.** Key each sign-in by `who.ctx().key`, in `config.<id>.accounts[key]`.
- **Takes no password.** A code or QR on the person's phone; keep only the renewing token.
- **Logs nothing secret**, and no account names.
- **Reads answers in small pure functions**, which the tests cover.
- **Checks addresses** from the service against expected hosts before using them.
- **Fetches an address a person typed through `lib/netguard.js`**, and plays one through `lib/guardrelay.js`: a friend's must be on the internet, the owner's may be at home.
- **Fails in sentences** a person in the vehicle can read.

A video or music service also joins `lib/sources.js` where the other kinds are listed.

What it gives as `continue` (what was left partway) is latest first, and each item says when it was last watched (`at`, in milliseconds). Home weaves every source's list into one Continue Watching row by that time, and the billboard takes the first of it from services with `billboard` set.

If it keeps where a title was left, it also answers `setWatched` in `lib/sources.js`: the long-press menu's "Mark as watched" and "Mark as unwatched" take a title off Continue Watching through it (`keepsWatched` in `public/cards.js` says which of its items have the menu).

Video that has to play on the service's own page plays in a browser on the server and is shown as its live picture (`lib/browser.js`; `attach()` in `public/netflix-view.js` is the vehicle's side, with sound and touches). The vehicle stops a `<video>` in Drive, so its page has none.

Such a service whose sign-in asks for a password signs in on TesFlix's own form (`public/signin-form.js`). The server reads the step its sign-in page is on as `{head, notes, fields, buttons}` (a note says whether it is one of the page's errors, and by which box: `NOTE_JS` in `lib/netflix.js`), enters what was typed as real keys, and presses its button (`signIn()` and `signInDo()`, as in `lib/netflix.js`, `lib/webvideo.js` and `lib/appletv.js`). The routes are `GET`/`POST …/signin/:code`, with a code from `POST …/pair`. The vehicle shows that code as a QR code for a phone; a screen with a keyboard of its own (anything `isTesla` in `public/util.js` says isn't the vehicle) shows the form in the card. The live picture is the fallback for a step the form can't show.

A service played as Disney+ is needs only a spec in `lib/webservices.js`; its fields are listed at the top of that file. Some to know about:

- `profilePage`: the address of its "who is watching" page, for TesFlix's own profile sheet. `chooser`: for one that has no address and opens over the page (Crunchyroll), the button that brings it up and what shows while it is up.
- `refused`: the selector of its player's own notice that it won't play (Crunchyroll's "Stream Limit Reached"). Opening a title stops there, and the vehicle shows the notice's own words.
- `letGo`: its player holds a stream until its own site leaves it. Its own link to its front page is pressed before its page is put away.

When the server stops, every web service's open film is left first, as a person leaves it (`letGo`, then its page put away), all at once and for 2 s at most; then the browsers stop.

While a film is open in its tab, the person's other screens can still browse it if its `reader` has `readAt(path)`: a script that reads the rows of the page at `path` from any of its pages, asking only its own site with its app's sign-in (`lib/crunchyroll-home.js`). Its pages and search are then read in the film's own page, which is never moved. A reader that reads the page it is on (Paramount+'s) has none, and its own page is shown instead.

A film started by its id (a phone, Up Next, Play here) is left when the vehicle's player closes, wherever the screen is (`leaveOnClose` in `public/util.js`, as `public/web.js` uses it).

## 3. The routes

In `server.js`, beside the nearest service:

- Wrap handlers in `wrap()`; cut request strings with `str()`.
- Sign-out and switch-off routes go in `SETTINGS_POST`.
- A per-person sign-in adds a true/false field to `/api/session`. That is your entry's `flag`.
- It also adds `<flag>As` beside it: whose account it is (the account's email, else the name the service shows for it). Settings → Sources then shows it on the service's row, as every other service's does. An internal username nobody would recognise isn't one.
- Friends may use it? Add each route to `lib/friends.js` and to the friends test.
- Keep a person's sign-in under their account: `who.acct()` (`owner` or `f:<uid>`). A Plex Home profile is part of the account, so picking one signs nothing out.
- When the service ends a saved sign-in (a refused token, its sign-in page where the app should be), call `notices.ended(person, '<id>')` once, and add the service's "is this person signed in?" to `signedInTo` in `server.js`. The person is then told on their vehicle (a tip out of the settings button names the service and opens its sign-in), its tile says Sign in, and its row under Sources says to sign in again until they have (`lib/notices.js`). Where its sign-in page isn't `add.go`, give the entry a `signin` page (`signInAt` in `public/services.js`).
- Only the service's own explicit refusal is an ending: for a renewal, `invalid_grant` (`refusedGrant` in `lib/signins.js`); never no answer, a 5xx, or a refusal of our client id. A service whose sign-in is a token kept here exports `proveSignin()` and adds it to `SIGNIN_CHECKS` in `server.js`, which asks it about once a day. One whose sign-in lives in the person's Chrome adds a `cookieRule` (a cookie only a signed-in profile has) or a `pageRule` (asked from its own tab when that is already up and quiet) beside Apple TV's and Netflix's.
- A service whose Home is read in the person's hidden Chrome is warmed as they arrive (`lib/warm.js`): add it to `warm.setup` in `server.js` (its "signed in?" and its Home read) and its Home and open routes to `usedNow`. A spec in `lib/webservices.js` has both already.
- What it sends a friend is counted in their data use where it leaves the server. Nothing to add.
- A page needing another site's scripts gets its own narrow content policy.

## Diagnostics: “is it working?”

Settings → Diagnostics lists every service a person has. A service that makes a source (`kinds`) or is a device is listed without doing anything. One that is a sign-in only (`flag`) needs an entry in `lib/servicecheck.js`: `on()` says whether this person has it, `check()` answers a few words when it works and throws what is wrong. The tests fail while a `flag` service has none.

## Logs: what every service leaves behind

When something fails, the person is shown a short reference (`ref K7Q-3FM`) and the server keeps a record under it: what was asked, for whom (`owner` or `friend:<id>`, never a name or an address), which service, what the other side answered. The owner looks it up under Settings → Diagnostics; `GET /api/diag/log?ref=` gives the record. A week is kept, in `<config>/logs`. `lib/log.js` is all of it.

- **A route that throws gets this for nothing.** `wrap()` gives every failure of 500 and up a reference, records it, and sends it with the answer; the page shows it after the message. So throw an error with a `status` and a `code`, and say what the service answered in the message (`fail('Spotify answered 503 to the play command', 502)` beats `fail('Try again')`).
- **An answer the service sends itself** (a stream that ends before its first byte, a socket's `quit`) has to ask for one: `res.status(502).json({ error, ref: log.fail({ svc, op, item, error }) })`, or `log.withRef(message, { svc, op })` for a socket's reason.
- **Anything slow is timed step by step:** `const t = log.timer('<id>', 'first picture'); … t.step('signed in'); … t.end()` (or `t.fail(err)`). One record says how long each step took, and Diagnostics lists the latest. Time what a person waits for: the first open, the first picture or sound, a sign-in.
- **A sign-in the service ended** is `notices.ended()` (above), which records it too.
- **Never in a record or a `console` line:** a token, a cookie, a password or PIN, a person's name or email, a link's path or query (it is cut to the host for you, but don't rely on it for a secret put anywhere else).
- A page's script error reports itself (`public/core.js`). A page that plays something should also say how it went: the player's report (`/api/health`) and a game's two-second report are the examples.

## 4. The page

| Type | Where it shows |
|---|---|
| `watch`, `music` | An app in `dockApps()` (`public/app.js`), a page of its own, a route in `route()`. |
| `games` | A panel and row in `public/games.js`; plays through `openGame()`. |

The sign-in page is `#/games/<id>` or `#/add/<id>`, built with `setupPage()` (see `public/xbox.js`).

- It joins the shelf for its type, in the group its `shelf` says, with its logo (below).
- Whatever a finger can do, a controller and the phone remote can too.
- No inline styles: use a class, or `data-w` / `data-bg`.
- Text from the service goes through `esc()`.
- Add an item to `RELEASES` in `public/news.js`, with `service: true`: its title is the service’s name alone, and the info (i) tip in the top bar reads “New service: <name>”.

## A service's logo

A streaming service appears on its shelf as its own logo, in its own colours, as its owner draws it. TesFlix only scales and places a logo; it never redraws or recolours one, or changes its weight. A logo whose colour is too dark for the shelf's glass is used in the service's own on-dark version (usually white).

The service supplies, in `LOGOS` in `public/icons.js`:

- **The SVG**, from the service's brand page or a recognised free logo source, its source and terms added to `THIRD-PARTY.md`. Plain shapes only (paths, polygons, rects, circles; gradients if the logo has them): no script, styles, links, images or metadata. Class `mark`, `aria-hidden="true"`, and the viewBox cropped to the ink.
- **`f`**, its size: the logo is drawn C × f tall.
- **`mid`**, where its lettering's centre line sits, from the top, as a fraction of its height.

The same logo stands before the title in the player, on each multi-view tile, and for the service's name in Settings → Sources (`public/mark.js`). A service without one shows its `tile` there.

### Measuring f and mid

Logos look the same size when two things are balanced: their lettering, and the space they take. Sizing by lettering alone lets a small x-height or a flourish balloon (Prime Video's smile, Paramount+'s script, Disney+'s arc); sizing by area alone shrinks those to thin lettering and blows up short, compact ones (Apple TV, Hulu). `f` is the geometric mean of the two, and the shelf caps the result at 1.6 × C tall.

All as fractions of the logo's ink height, with `aspect` its width ÷ height and `coverage` its inked area ÷ its viewBox's area:

1. **Lettering:** measure the cap height; for a lowercase mark the x-height ÷ 0.72; for script lettering the main capital. Call it `cap`. Weight allowance `w` = √(0.49 ÷ (coverage ÷ cap)), held between 0.88 and 1.12. `a` = `w` ÷ `cap` (the logo's height with its lettering as tall as everyone's).
2. **Area:** `b` = √(5 ÷ aspect) × `t`, with `t` = (0.448 ÷ coverage)^0.3 held between 0.85 and 1.15 (the logo's height with its outline as big as everyone's, 5 × C² in area; a heavy mark a little smaller).
3. `f` = √(`a` × `b`), to two places. `mid` = baseline − `cap` ÷ 2.

0.49 and 0.448 are fixed, so a new logo never changes the others.

Worked example, Netflix: cap 0.875 (capitals), coverage 0.448, aspect 3.70. `w` = √(0.49 ÷ 0.512) = 0.978, `a` = 0.978 ÷ 0.875 = 1.118. `b` = √(5 ÷ 3.70) × 1.00 = 1.162. `f` = √(1.118 × 1.162) = **1.14**; on the vehicle it is drawn 22.8 × 84 px. Its baseline is 0.875 of its height, so `mid` = 0.875 − 0.4375 = **0.44**.

### How the shelf uses them

| | Vehicle (1100 px wide and up, 600 px tall and up) | Narrow |
|---|---|---|
| Cell (`--cellH` × `--cellW`) | 64 × 176 px | 60 × 172 px |
| Padding each side, so the slot | 16 px, 144 px | 20 px, 132 px |
| Ink limit from the top and bottom edge (`--edge`) | 8 px | 6 px |
| Lettering height `--C` | 20 px | 16 px |
| Library label and icon | 18 px semibold, 22 px | 16 px, 20 px |

With L = cell height ÷ 2 − edge, a logo is drawn

```
height = min(C × f, 1.6 × C, slot ÷ aspect, 2 × L)
shift  = clamp(height ÷ 2 − L,  height × (0.5 − mid),  L − height ÷ 2)
```

so every logo looks the same size and its lettering sits on the cell's centre line; a part that hangs below or rises above uses the padding, and a logo wider than the slot is scaled to fit it. In the dock, a pinned logo uses C = 13 px. On a phone (640 px wide or less) the shelf is a sheet from the bottom, two cells to a row, 60 px tall with 16 px padding, so the slot is half the sheet less 32 px, and C = 16 px; a pinned logo uses C = 14 px within 84 px in the bar, and C = 16 px within 168 px in the pins' column. The sizes are in one place in `style.css` (`.shelf`); `app.js` `sizeMarks()` sets each logo's `--f`, `--mid` and `--ar` (the page's security policy allows no inline styles in markup).

A library is its source’s mark (22 px; 20 narrow) and its name (18 px, the dock’s own size; 16 narrow), centred on the same line. A service without a logo of its own (Live TV) is its icon and its name the same way.

The groups stand in a fixed order: the libraries as their server lists them, then the services A to Z, four to a row; a group past three rows scrolls. On a narrow screen each group is one row that scrolls sideways; on a phone each group is two to a row in the sheet, which scrolls.

## 5. Tests

In `test/parsers-test.mjs`:

- one check per function that reads the service's answers, with personal details removed;
- a refusal and an empty answer;
- the friends' routes, if any.
