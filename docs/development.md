# TesFlix server: developer guide

For working on the code. What TesFlix is and how to install it: the [main README](../README.md).

## Configure

The owners' guide is [`docs/settings.md`](settings.md). Keep it in step with this table.

| Variable | Default | |
|---|---|---|
| `ALLOWED_USERS` | empty | who gets full access (Plex usernames or emails). Empty: the first sign-in from your home internet becomes the owner. |
| `ACCESS_CODE` | off | optional fallback code typed on the vehicle |
| `PUBLIC_URL` | from each request | the address people reach TesFlix at; QR codes and links use it |
| `UPDATE_CHECK` | `1` | `0` stops the daily look for a newer build (shown in About and Diagnostics) |
| `NOTIFY_URL` | off | a webhook (Discord, ntfy, Slack, Home Assistant…) that hears about a friend's request, a new vehicle, Plex needing linking, an update and wrong-code limits; `NOTIFY_EVENTS` picks which, `NOTIFY_NAMES=1` adds names |
| `TRUSTED_PROXIES` | this machine and private networks | addresses or ranges of your reverse proxy, comma separated. Only these are believed about who a visitor is. Set it if your proxy has a public address. |
| `PUID` / `PGID` | `99` / `100` | the user and group TesFlix runs as inside the container (it doesn't run as root). `/config` is handed to them at start. |
| `VIDEO_ENCODER` | `libx264` | for TesFlix's own conversions (Plex converts its own titles): `h264_vaapi` / `h264_qsv` (Intel/AMD, add `/dev/dri`), `h264_nvenc`. The admin page (`/admin` → Server) shows which of them work on your server. |
| `MAX_HEIGHT` | not set | cap for converted video (not set: each quality's own, up to 4K) |
| `MAX_VIDEO_KBPS` | not set | cap for one stream (not set: 1080p 8 Mb/s, 4K 25) |
| `MAX_STREAMS` | no limit | streams at once (`FRIEND_STREAMS`, default 2, for one friend) |
| `MAX_MULTIVIEWS` | `4` | multi-views at once, across everyone (each also counts as one stream); `0` turns multi-view off |
| `PLEX_URL` | auto | Plex's LAN address, if discovery fails |
| `PLEX_TRANSCODE` | `1` | `0`: convert with TesFlix's ffmpeg instead of Plex's transcoder |
| `YTDLP_AUTOUPDATE` | `1` | `0` stops the daily yt-dlp update |
| `SPOTIFY` | on | `0` removes Spotify (each person signs in to their own Premium account; see [docs/settings.md](settings.md#spotify)) |
| `NETFLIX` | on | `0` removes Netflix (each person signs in to their own account; see [docs/settings.md](settings.md#netflix)) |
| `YOUTUBETV` | on | `0` removes YouTube TV (each person signs in to their own account and plan; see [docs/settings.md](settings.md#youtube-tv)) |
| `PRIMEVIDEO` | on | `0` removes Amazon Prime Video (each person signs in to their own membership; plays in SD, about 540p; see [docs/settings.md](settings.md#amazon-prime-video)) |
| `APPLETV` | on | `0` removes Apple TV (each person signs in to their own Apple Account; needs an Apple TV subscription; plays in SD, about 480p; see [docs/settings.md](settings.md#apple-tv)) |
| `DISNEYPLUS` | on | `0` removes Disney+ (each person signs in to their own account; plays in SD; see [docs/settings.md](settings.md#disney-hbo-max-paramount-hulu-and-crunchyroll)) |
| `HBOMAX` | on | `0` removes HBO Max (each person signs in to their own account; plays in SD; see [docs/settings.md](settings.md#disney-hbo-max-paramount-hulu-and-crunchyroll)) |
| `PARAMOUNTPLUS` | on | `0` removes Paramount+ (each person signs in to their own account; see [docs/settings.md](settings.md#disney-hbo-max-paramount-hulu-and-crunchyroll)) |
| `HULU` | on | `0` removes Hulu (each person signs in to their own account; see [docs/settings.md](settings.md#disney-hbo-max-paramount-hulu-and-crunchyroll)) |
| `CRUNCHYROLL` | on | `0` removes Crunchyroll (each person signs in to their own account; see [docs/settings.md](settings.md#disney-hbo-max-paramount-hulu-and-crunchyroll)) |
| `XCOM` | on | `0` removes X (each person signs in to their own account) |
| `BROWSER` | on | `0` removes Browser (each person adds it for themselves; see [docs/settings.md](settings.md#browser)); `BROWSER_UDP_PORT` and `BROWSER_PUBLIC_IP` give its picture a port of its own |
| `SCORES` | on | `0` removes Scores (each person turns it on and picks leagues and teams; ESPN's public scoreboard, read by the server; see [docs/settings.md](settings.md#files-and-updates)). `SCORES_URL` points it at a stand-in, for tests only |
| `BROWSER_MEMORY_GB` | `8` | memory the hidden browsers may use at most: one for each person and each service of theirs that plays on its own web page, about 0.75 GB each while it runs |
| `BROWSERS_PER_PERSON` | `4` | how many of those services one person plays at once, across their screens |

`/config/tesflix.json` holds every sign-in and token, with a copy for each of the last 7 days it changed in `/config/backups`. Treat the folder as secret.

The reverse proxy serves HTTPS, passes `X-Forwarded-Proto`, leaves responses unbuffered and has no login wall of its own. For Nginx Proxy Manager: Websockets on, Cache Assets off, Force SSL on, and under Advanced:

```
proxy_buffering off;
proxy_request_buffering off;
proxy_read_timeout 1h;
proxy_send_timeout 1h;
```

## Layout

| Path | |
|---|---|
| `server.js` | Express app: sign-in, the auth gate, who a request is for, and every API route |
| `lib/` | Sources (`plex.js`, `jellyfin.js`, `iptv.js`, `youtube.js`, `ytmusic.js`, `twitch.js`, `spotify.js`, `netflix.js`, `prime.js`, `prime-home.js`, `primeplay.js`, `appletv.js`, `appletv-home.js`, `sources.js`), the hidden browsers Spotify, Netflix and the others play in, one a person and service (`browser.js`), and which of a person's screens has each (`players.js`), streaming (`ffmpeg-args.js`, `probe.js`, `rangeproxy.js`), multi-view (`multiview.js`: up to four tiles as one stream; `multiview/feed.js` reads each tile, `multiview/compose.js` packs them into one picture, laid out by `public/mvlayout.js`), checks on addresses a person gives (`netguard.js`, `guardrelay.js`), people (`auth.js`, `identity.js`, `friends.js`, `who.js`, `pairing.js`, `remote.js`), games (`games/`) |
| `lib/access.js`, `lib/invites.js`, `lib/smtp.js` | Who may sign in besides the owner (the mode, letting people in at once, invites), the admin page’s Access routes and the invite’s own page (`public/invite.*`), and the mail client that sends invites |
| `lib/limits.js`, `lib/brand.js` | What each person may use (videos at once, picture size, data a month), and the server’s own name, colour and logo (`public/brand.js` puts them on the pages) |
| `lib/watchstate.js` | Each guest’s own Plex watch history, for the people who watch through the account set for guests (`lib/plex.js`, “Plex for guests”) |
| `lib/requests.js`, `lib/backup.js` | Titles people ask for and Overseerr (`public/requests.js` is the search page’s part); the whole server as one file, and putting one back |
| `public/` | The vehicle app (`index.html`, `style.css`, and `app.js`, which loads one file per part: `core.js`, `home.js`, `library.js`, `cards.js`, `music.js`, `youtube.js`, `livetv.js`, `games.js`, `playback.js`, `playlist.js`, `morelike.js`, `dtap.js`, `pullrefresh.js`, `mark.js`, `gamesound.js`, `phones.js`, `watched.js`, `profiles.js`, `setup.js`, `settings.js`, `diagnostics.js`, `icons.js`; `nav.js` for arrow keys and controllers, `util.js` shared by every page, which also keeps which page is open: the address bar never shows it), `twitch.js`, `xbox.js`, the player (`player.js`, `fmp4.js`, `captions.js`), the game player (`game.js`, `game-audio.js`, `pcinput.js` for the PC's keyboard and touch mouse), phone pages (`signin.*`, `connect.*`, `remote.*`, `pc.html`, `psn.html`) |
| `test/` | Unit tests and stand-ins for Plex, plex.tv, Jellyfin, Xtream, M3U and a live stream |
| `pc/` | TesFlix for PC (Go, Windows) |
| `pc-stream/` | `tc-moonlight`, the PC game stream helper (C, moonlight-common-c) |
| `ps/` | `tc-chiaki`, the PlayStation Remote Play helper (C, chiaki-ng) |
| `tools/touchpad/` | Bakes the touch controller's drawing from a 3D model |
| `THIRD-PARTY.md` | Everything that is not TesFlix's own code, where it ends up and under what terms. Keep it in step with the `Dockerfile`, `package.json` and `pc/go.mod` |
| `docs/` | Guides for owners (`settings.md`, `playstation.md`, `xbox.md`, `pc-gaming.md`) and the rules the project follows (`principles.md`: read it before adding a source or a page; `adding-a-service.md`: the path for a new service, from its entry in `public/services.js` to the pull request; `design.md`: spacing, text sizes, touch areas and contrast; `now-playing-card.md`: what the vehicle's Now Playing card needs from a page) |
| `unraid/tesflix.xml` | Unraid template |
| `Dockerfile` | Builds the helpers, runs the tests (`test` target) and makes the app image (`app` target) |

## Run it

```
npm install
npm test                                     # parsers, ffmpeg args, demuxer, phone sign-out, Moonlight, game stream framing, friends
PORT=8099 ACCESS_CODE=DEV node server.js     # sign in on the vehicle page with the code DEV
```

WebCodecs needs a secure page, so open `http://localhost:8099` (localhost counts) or put it behind HTTPS.

### Against stand-ins

```
node test/mock-plex.mjs      # Plex on :32499, plus plex.tv under /tv (sign-in, friends, Plex Home, transcoder)
                             # MOCK_EPG_MANY=1: 64 more Plex Channels, a guide for any day, to look at Live TV (=700: that many)
                             # (a playlist with a guide for it: /iptv/many.m3u, /iptv/guide.xml)
node test/mock-media.mjs     # Jellyfin, Xtream, M3U and a live stream on :32500
node test/flaky-proxy.mjs    # a proxy on :8794 that answers 502 on request, to try restarts and lost connections
```

Run the server against the Plex stand-in with a config folder holding `tesflix.json`:

```json
{"plex":{"token":"mock-token","user":"mock"},"plexLibs":{"shown":["1"],"chosen":true},
 "owner":{"provider":"plex","id":"uuid-mockowner","label":"mockowner"}}
```

```
CONFIG_DIR=<that folder> PLEX_URL=http://127.0.0.1:32499 PLEX_TV_URL=http://127.0.0.1:32499/tv PLEX_DISCOVER_URL=http://127.0.0.1:32499/discover \
  PLEX_EPG_URL=http://127.0.0.1:32499/epg PORT=8097 ACCESS_CODE=DEV node server.js
node test/friends-test.mjs   # friends, Plex Home profiles and Plex's transcoder, end to end
```

`TEST_SOURCE=1` adds a built-in test pattern, the source `test`. As a multi-view tile its id picks what it plays: `1` to `20`, channels of colour bars, each with its own tone; `color-RRGGBB`, a channel of one flat colour; `film-N`, a film N seconds long whose picture shows its own frame number.

Other stand-in logins: Jellyfin `http://127.0.0.1:32500/jf`, Xtream `http://127.0.0.1:32500/xt` (both `demo` / `demo`), M3U `http://127.0.0.1:32500/m3u/playlist.m3u`, one live stream `http://127.0.0.1:32500/hls/master.m3u8`.

## Staying current with TesFlix

`.github/workflows/upstream.yml` runs each day (and by hand: Actions → upstream → Run workflow). It merges what TesFlix/tesflix has released into `main` with `tools/upstream-sync.sh`, runs the tests inside the image, and only if they pass pushes the merge and starts `image.yml`, which builds and publishes the image.

- This copy’s own `.github` folder is never changed by a merge.
- When both sides changed the same lines, or the tests fail with the merge, nothing is pushed. The run ends as failed (GitHub emails the owner) and its summary names the files; with Issues turned on for the repository (Settings → General → Features) it opens an issue too.
- To do such a merge by hand: `sh tools/upstream-sync.sh` in a clone says the same, and `git merge upstream/main` leaves the conflicts to settle.
- GitHub pauses scheduled workflows in a repository with no activity for 60 days; Actions → upstream → Enable brings it back.

## Ship it

Work goes to the `dev` branch first. Each push there builds the image, runs the tests inside it and publishes it as `:dev`. A pull request from `dev` to `main` publishes `ghcr.io/jeisonbeast/tesflix:latest`. A tag `v<x.y.z>` publishes that version, and every build also gets `:sha-<7>`.

A push that only changes documents builds nothing. A newer push cancels a running build. On Unraid: Docker → Check for Updates → Apply Update; `/healthz` shows the build.

## Gotchas

- Windows working copies have CRLF line endings. Normalise before string-matching in scripts.
- A browser can keep an old `/v/<build>/app.js` cached after a local restart. Force-refresh before believing a test.
- Stopping a background `node server.js` from Git Bash can leave the node process holding the port. Free it with `Get-NetTCPConnection -LocalPort <port> | Stop-Process` in PowerShell.
- `pc/rsrc_windows_amd64.syso` (manifest and icon) is generated in the image build and git-ignored. The Dockerfile's `pcapp` stage shows how it is made.
