# TesFlix

Plex, YouTube and your games on a Tesla's screen. It keeps playing out of Park, so passengers can keep watching.

One Docker container on your home server. The vehicle opens its address in the Tesla browser, phones become remotes, and friends you share Plex with can use it in their own vehicles.

> **TesFlix is for people who want to host it themselves.** It needs a home server, Docker and a web address of your own. If that is more than you want to set up, we recommend [Gigaplay](https://gigaplay.app): a hosted service with nothing to run, and worth supporting.

![Home: the billboard changes title and is swiped, Continue Watching scrolls, and the Watch and Music menus open](docs/screenshots/home.webp)

<table>
<tr>
<td width="50%"><img src="docs/screenshots/live.webp" alt="The YouTube TV guide: ahead in time, back to live, down the channels"></td>
<td width="50%"><img src="docs/screenshots/music.webp" alt="Music: an album, a song, and the mini player that stays"></td>
</tr>
<tr>
<td><img src="docs/screenshots/games.webp" alt="Games: the PC, consoles and cloud services, with rows of games"></td>
<td><img src="docs/screenshots/player.webp" alt="The player on Tears of Steel: the controls come up, a scrub along the timeline, the subtitles and quality menus, then the controls fade"></td>
</tr>
<tr>
<td><img src="docs/screenshots/show.jpg" alt="A show's page: Resume, its seasons and a row of episodes over the show's own picture"></td>
<td><img src="docs/screenshots/youtube.jpg" alt="YouTube signed in: the Home feed, with Live, Subscriptions, Library and History beside it"></td>
</tr>
</table>

> This copy is [jeisonbeast/tesflix](https://github.com/jeisonbeast/tesflix), built on [TesFlix/tesflix](https://github.com/TesFlix/tesflix). It adds invites by email, a private or open server, Plex for guests, requests with Overseerr, per-person limits, Live TV sharing, your own branding and backup, and keeps itself current with TesFlix: see [Access](docs/settings.md#access-invites-and-live-tv-for-everyone). What each release added is in [Releases](docs/releases.md).

## Features

- **Watch:** Plex, Jellyfin, Netflix, Prime Video, Apple TV, Disney+, HBO Max, Paramount+, Hulu, Crunchyroll, YouTube, YouTube TV, Twitch, X, Stremio and Live TV.
- **Music:** Plex, Jellyfin, YouTube Music and Spotify. The steering wheel buttons and the vehicle's Now Playing card work.
- **Games:** your PC through Sunshine, PS5 and PS4 Remote Play, Xbox Cloud Gaming and your own Xbox, and GeForce NOW. Gamepad or on-screen touch controller.
- **Multi-view:** up to four films, channels or services on screen at once, with the sound of the one you choose.
- **Scores:** live scores for the leagues and teams you pick, in a strip under the picture. Each person turns it on in Settings.
- **Browser:** any website, for each person who adds it.
- **Live TV:** a week's guide with categories and favorites, from your provider's login, a playlist, a stream link or Plex's free channels.
- **Player:** one player for everything, with skip intro, next episode, subtitles, audio tracks, quality and speed.
- **People:** each person signs in to their own services. Friends you share Plex with get their own TesFlix.
- **Access:** on the admin page, choose who may sign in (the people you share Plex with, only the people you invite, or anyone with a Plex account), let them in without waiting, invite people by email through your own mail server, take requests for titles and hand them to Overseerr, back the whole server up to one file and restore it, let the people you haven’t shared Plex with watch it through one account with a watch history of their own, set how many videos, how good a picture and how much data each person gets, share a Live TV source with everyone or the people and channel groups you choose, and give the server your own name, colour and logo.

Prime Video, Apple TV, Disney+ and HBO Max play in standard definition: those services send only SD to a browser on Linux.

## Phones and a second screen

Anyone in the vehicle scans the code on the screen and their phone becomes a remote: browse, play, and add to one Up Next for everyone.

A rear screen, tablet or laptop signed in as the same person can join the main screen, in step. The main screen decides what each one may do.

Details: [Phones and screens](docs/phones-and-screens.md).

The rear screen has no address bar: see [Opening TesFlix on the rear screen](docs/phones-and-screens.md#opening-tesflix-on-the-rear-screen).

## How it works

The Tesla browser pauses `<video>` outside Park. TesFlix draws to a canvas: the server sends H.264/AAC in fragmented MP4, and the vehicle decodes it with WebCodecs.

## Install (Unraid)

1. Add the container `ghcr.io/jeisonbeast/tesflix:latest`:
   - port `8080` → any free host port, such as `8770`
   - `/config` → `/mnt/user/appdata/tesflix`
   - set `ALLOWED_USERS` to your Plex username

   Or use the template `unraid/tesflix.xml`. Every setting: [Settings](docs/settings.md).
2. Put it behind HTTPS with a reverse proxy or Cloudflare Tunnel. Websockets must be on and response buffering off.
3. Open the address in the vehicle, scan the QR code and sign in with Plex.

To update: Docker → Check for Updates → Apply Update.

## More

- [Developer guide, options and proxy settings](docs/development.md)
- [Settings for the container](docs/settings.md)
- [Access: who may sign in, invites and Live TV for everyone](docs/settings.md#access-invites-and-live-tv-for-everyone)
- Game setup: [PlayStation](docs/playstation.md), [Xbox](docs/xbox.md), [Gaming PC](docs/pc-gaming.md)
- [Contributing](CONTRIBUTING.md)

TesFlix is its own project. The services it plays from don’t make, endorse or support it, and their names and marks belong to their owners.

Built with [Sunshine](https://github.com/LizardByte/Sunshine), [moonlight-common-c](https://github.com/moonlight-stream/moonlight-common-c), [chiaki-ng](https://github.com/streetpea/chiaki-ng), [yt-dlp](https://github.com/yt-dlp/yt-dlp), [YouTube.js](https://github.com/LuanRT/YouTube.js) and [FFmpeg](https://ffmpeg.org).

The touch controller's drawings are based on ["Playstation 5 Dualsense"](https://sketchfab.com/3d-models/playstation-5-dualsense-878c1f882808477ab81c2fe86d5a3936) by [AHarmlessPotato](https://sketchfab.com/AHarmlessPotato) and ["Xbox Inalambric Controller (Black)"](https://sketchfab.com/3d-models/xbox-inalambric-controller-black-29cc9624894a4f2cae7d2a675044db45) by [Chistodrako._.](https://sketchfab.com/oscar.lopez.riviello), both [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

## Licence

TesFlix is free software under the [GNU Affero General Public License, version 3 or later](LICENSE). The programs it ships with keep their own licences: see [THIRD-PARTY.md](THIRD-PARTY.md).
