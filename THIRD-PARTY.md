# What TesFlix is built from

Everything that isn't TesFlix's own code. Keep it in step with the `Dockerfile`, `package.json` and `pc/go.mod`.

## Programs in the image

Each is a separate program the server starts.

| Program | Built from | Licence | Source |
|---|---|---|---|
| `tc-chiaki` (PlayStation) | our `ps/tc-chiaki.c` + [chiaki-ng](https://github.com/streetpea/chiaki-ng) at `CHIAKI_NG_TAG` | AGPL-3.0 | ours at `/app/src/tc-chiaki`; chiaki-ng at that tag |
| `tc-moonlight` (PC games) | our `pc-stream/tc-moonlight.c` + [moonlight-common-c](https://github.com/moonlight-stream/moonlight-common-c) at `MLC_COMMIT` | GPL-3.0 | ours at `/app/src/tc-moonlight`; moonlight-common-c at that commit |
| `go-librespot` (Spotify) | [go-librespot](https://github.com/devgianlu/go-librespot) at the `Dockerfile`'s commit, with its changes | GPL-3.0 | all of it at `/app/src/go-librespot` |
| `yt-dlp` (YouTube) | its own release | Unlicense | [yt-dlp](https://github.com/yt-dlp/yt-dlp) |
| `ffmpeg`, system libraries | Debian packages | GPL, LGPL | Debian; terms at `/usr/share/doc/<package>/copyright` |
| Google Chrome (Spotify's player) | **not in the image.** Each container fetches it from Google as it starts and keeps the package in `/config/cache/chrome` | Google's terms | none |

## Server dependencies (`package.json`)

`express`, `qrcode`, `werift`, `ws`, `youtubei.js` and theirs: MIT, ISC, BSD, Apache-2.0, MPL-2.0. CI runs `npm run licences` on every build.

## TesFlix for PC (`pc/`)

| Part | Licence | Use |
|---|---|---|
| [go-webview2](https://github.com/jchv/go-webview2), [go-winloader](https://github.com/jchv/go-winloader) | MIT | compiled in |
| `golang.org/x/sys` | BSD-3-Clause | compiled in |
| [Sunshine](https://github.com/LizardByte/Sunshine) | GPL-3.0 | not shipped: downloaded and installed unchanged |
| [ViGEmBus](https://github.com/nefarius/ViGEmBus) | BSD-3-Clause | not shipped: downloaded and installed unchanged |

## In the pages

| Part | Licence | Where |
|---|---|---|
| Inter typeface | SIL OFL 1.1 | `public/fonts/` |
| Google's advertisement player (IMA) | Google's terms; loaded from Google, never shipped | `public/gfn-ads.js` |
| Touch controller drawing (PlayStation) | from "Playstation 5 Dualsense" by AHarmlessPotato, CC BY 4.0 | `tools/touchpad/` |
| Touch controller drawing (Xbox) | from "Xbox Inalambric Controller (Black)" by Chistodrako._., CC BY 4.0 | `tools/touchpad/` |
| Service marks (Plex, Jellyfin, YouTube, Spotify, PlayStation, NVIDIA, Xbox, Stremio) | trademarks of their owners. PlayStation's, NVIDIA's and Stremio's drawings are from [Simple Icons](https://simpleicons.org) (CC0); Xbox's is from [Dashboard Icons](https://github.com/homarr-labs/dashboard-icons) (Apache-2.0). Those licences cover the drawings, not the marks | `public/icons.js` |

Marks are shown only to mark their service, and come out if their owner asks.

### Service logos on the shelves (`LOGOS` in `public/icons.js`)

Each is the service's trademark, shown only to name its service. The drawings were reduced to plain shapes (no script, styles, links or metadata) with the viewBox cropped to the ink; nothing else in them was changed, except that a logo drawn dark for light pages is used in white, the service's own on-dark version. Fetched 2026-12-08. f and mid size them ([adding a service](docs/adding-a-service.md#a-services-logo)).

| Service | File | Source | Terms of the drawing | Colours used | f | mid |
|---|---|---|---|---|---|---|
| Netflix | "Netflix 2015 logo.svg" | [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Netflix_2015_logo.svg) | public domain (text logo) | #E50914 | 1.14 | 0.44 |
| YouTube | "YouTube Logo 2017.svg" | [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:YouTube_Logo_2017.svg) | public domain (text logo) | #FF0000, lettering white for dark | 0.99 | 0.51 |
| Prime Video | primevideo | [Simple Icons](https://simpleicons.org) | CC0 | #00A8E1 | 1.74 | 0.24 |
| Apple TV | appletv | [Simple Icons](https://simpleicons.org) | CC0 | white | 1.27 | 0.44 |
| Disney+ | source not recorded when it was added | | | white (its on-dark version) | 2.08 | 0.63 |
| Hulu | source not recorded when it was added | | | #1CE783 | 1.15 | 0.52 |
| HBO Max | "HBO Max May 2025 (Horizontal).svg" | [Wikimedia Commons](https://upload.wikimedia.org/wikipedia/commons/7/7e/HBO_Max_May_2025_%28Horizontal%29.svg) | public domain (text logo) | white (black in the file) | 0.87 | 0.51 |
| Paramount+ | "Paramount+ logo.svg" | [Wikimedia Commons](https://upload.wikimedia.org/wikipedia/commons/4/4e/Paramount%2B_logo.svg) | public domain (text logo) | white (#0064FF in the file) | 1.60 | 0.57 |
| Crunchyroll | "Crunchyroll 2024.svg", fetched 2026-12-10 | [Wikimedia Commons](https://upload.wikimedia.org/wikipedia/commons/d/d9/Crunchyroll_2024.svg) | public domain (text logo) | #FF5E00 | 1.21 | 0.49 |
| X | x | [Simple Icons](https://simpleicons.org) | CC0 | white | 1.25 | 0.50 |
| Twitch | "Twitch logo 2019.svg", from Twitch's brand assets | [Wikimedia Commons](https://upload.wikimedia.org/wikipedia/commons/c/ce/Twitch_logo_2019.svg) | public domain (text logo) | #9146FF, white | 1.13 | 0.35 |
| YouTube TV | "YouTube TV logo 2024.svg" | [Wikimedia Commons](https://upload.wikimedia.org/wikipedia/commons/f/fc/YouTube_TV_logo_2024.svg) | public domain (text logo) | #FF0000, lettering white for dark | 0.98 | 0.51 |
| Spotify | "Spotify logo with text.svg" | [Wikimedia Commons](https://upload.wikimedia.org/wikipedia/commons/2/26/Spotify_logo_with_text.svg) | public domain (text logo) | #1ED760 | 1.58 | 0.51 |
| YouTube Music | "YouTube Music short logo with white wordmark.svg" | [Wikimedia Commons](https://upload.wikimedia.org/wikipedia/commons/c/c3/YouTube_Music_short_logo_with_white_wordmark.svg) | public domain (text logo) | #FF0000, white | 1.03 | 0.50 |
| Plex | "Plex logo 2022 full-color-on-black.svg" | [Wikimedia Commons](https://upload.wikimedia.org/wikipedia/commons/4/44/Plex_logo_2022_full-color-on-black.svg) | public domain (text logo) | #EBAF00, #FFFBF8 | 1.37 | 0.38 |
| Stremio | logos/SVG/stremio-logo-horizontal-white.svg | [Stremio/stremio-brand](https://github.com/Stremio/stremio-brand) | Stremio's own brand assets; the repository names no licence | gradient #1155D9 to #7B5BF5, white | 2.09 | 0.50 |
| Jellyfin | branding/SVG/banner-dark.svg | [jellyfin/jellyfin-ux](https://github.com/jellyfin/jellyfin-ux) | CC BY-SA 4.0, © the Jellyfin contributors | gradient #AA5CC3 to #00A4DC, white | 1.81 | 0.50 |

Wikimedia Commons lists its files as public domain because they are too simple for copyright, and as trademarked. Live TV has no brand: it keeps its icon. Each owner's brand guide is the final word on use.

## Learned from, not copied

| For | Projects | Licence |
|---|---|---|
| GeForce NOW (`lib/games/gfn.js`) | CloudNow, OpenNOW | MIT |

## Open questions

- **`tc-chiaki` and `tc-moonlight` source.** The image holds our files and names the exact upstream version. Shipping the upstream sources too would remove doubt.
- **This list came from the build files (2026-12-01).** Before a public release, check `lib/games/xbox.js`, `lib/games/ps.js`, `lib/spotify.js` and `lib/ytmusic.js` for projects they were learned from.
