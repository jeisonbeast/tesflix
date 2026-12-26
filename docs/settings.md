# Settings for the container

Set these on the container (Unraid: Docker → TesFlix → Edit). Only the port and `/config` are required.

## A good setup

For a home server with Plex and an Intel or AMD integrated GPU:

| Setting | Value | Why |
|---|---|---|
| Port `8080` | any free port, such as `8770` | what your reverse proxy points at |
| Path `/config` | `/mnt/user/appdata/tesflix` | sign-ins, sources and backups |
| `ALLOWED_USERS` | your Plex username | who gets full access |
| Device `/dev/dri` | `/dev/dri` | gives TesFlix the GPU |
| `VIDEO_ENCODER` | `h264_vaapi` | converts on the GPU |
| `PUBLIC_URL` | your address, such as `https://tesflix.example.com` | QR codes and links use it |

Then open Settings → Diagnostics: the Converting video row should be green.

No GPU? Skip `/dev/dri` and `VIDEO_ENCODER`. TesFlix converts on the CPU.

## Who converts video

Video the vehicle can play is passed straight through: H.264, and HEVC (H.265) when the vehicle's decoder supports it. Passed-through HEVC is SDR, 8- or 10-bit, up to 1080p and within the quality's bitrate. A server with a weak CPU and an HEVC library then converts nothing. Settings → Diagnostics → Plays HEVC says whether a screen decodes it.

- **Plex** converts its own titles the vehicle can't play (HDR, 4K, high bitrate, HEVC on a vehicle without the decoder). It uses your GPU if hardware transcoding is on in Plex (Settings → Transcoder; needs Plex Pass). `VIDEO_ENCODER` doesn't affect it.
- **TesFlix** converts some IPTV channels (interlaced, or not H.264), Jellyfin titles, some YouTube videos, and anything Plex refuses. `VIDEO_ENCODER` chooses how.

Plex and TesFlix can share an integrated GPU.

## Every setting

### Who can sign in

| Setting | Default | What it does |
|---|---|---|
| `SERVER_OWNERS` | empty | The same setting under its newer name (`ALLOWED_USERS` goes on working; with both set, both lists count). The people named here are the server's owners. They alone can open the admin page at `/admin` (who is here now and what plays, problems by number, speed, people, sessions, the server). With nobody named, that is the account that first claimed the server. |
| `ALLOWED_USERS` | empty | Plex usernames or emails, comma separated, who are owners: they use your sources, services, gaming PCs and consoles, and decide who else may sign in. Empty: the first Plex sign-in from your home internet becomes the owner. |
| `ACCESS_CODE` | off | A code a vehicle can type instead of signing in with a phone. Anyone with it gets full access. |

- **Friends** stay out of `ALLOWED_USERS`. Share your Plex server with them, switch them on in Settings → People, and send them your address. Or invite them by email, make the server private or open it: see [Access](#access-invites-and-live-tv-for-everyone). They sign in to their own services (Plex, YouTube, Netflix, Spotify, cloud games and the rest) and get nothing of yours but the Plex libraries you share. In Settings → Sources a friend chooses which Plex libraries show for them and names their own servers. Switching one off signs their vehicles out and deletes their saved sign-in.
- **Only an owner uses your services.** Nobody else can be added to them: everyone else signs in as a friend, and signs in to each service themselves. A request to join shows the Plex username, email and Plex ID it came from, with Approve and Decline.
- **Sign-ins end** after 90 days without use, and after a year in any case. Settings → People lists them under each person, each with Sign out. A screen is shown by its browser, main or joined screen, its size, and a short ID (such as `3FA9C1`); the admin page gives the same ID wherever it names a screen.

### Converting video

| Setting | Default | What it does |
|---|---|---|
| `VIDEO_ENCODER` | `libx264` | How TesFlix converts. See below. |
| `MAX_HEIGHT` | no limit | Set it to cap how tall video is sent, such as `1080`. Vehicles get up to 1080p either way; tablets and computers with bigger screens can choose 1440p or 4K. |
| `MAX_VIDEO_KBPS` | no limit | Set it to cap what one stream uses of your home upload. Each quality has its own rate: 1080p 8 Mb/s, 1440p 14, 4K 25, 720p 3.5. Below 8000, Plex sends 720p when 1080p is asked for. |
| `MAX_STREAMS` | no limit | Videos playing at once, across every vehicle and friend. Set a number on a small server: each video TesFlix converts itself uses the CPU or GPU. |
| `FRIEND_STREAMS` | `2` | How many one friend may have at once: a main screen and a joined one. `0` for no limit. |
| `MAX_MULTIVIEWS` | `4` | Multi-views at once, across every vehicle and friend. Each is the work of several videos, and counts as one of `MAX_STREAMS`. Lower it on a small server; `0` turns multi-view off. |
| `PLEX_TRANSCODE` | `1` | `0`: TesFlix converts Plex titles itself. For troubleshooting. Not for a server shared with you: its own Plex always converts what it won't let the vehicle play as it is. |

`VIDEO_ENCODER` values:

| Value | For |
|---|---|
| `libx264` | The CPU. Works everywhere. |
| `h264_vaapi` | Intel or AMD GPU. Add the device `/dev/dri`. On Intel this is Quick Sync. |
| `h264_qsv` | The same Intel encoder by another route. The image lacks the libraries it needs, so it shows as not available; use `h264_vaapi`. |
| `h264_nvenc` | Nvidia. Needs Unraid's Nvidia driver plugin and `--runtime=nvidia` in Extra Parameters. |

Diagnostics tests the one in use and, if it fails, names the ones that work; the admin page (`/admin` → Server) tests each for a second and lists them all. If the one you set stops working, converted video won't play: set it back to `libx264`.

### Network

| Setting | Default | What it does |
|---|---|---|
| `TRUSTED_PROXIES` | this machine and private networks | Your reverse proxy's addresses, comma separated. Only these are believed about who a visitor is. Set it if your proxy has a public address. |
| `PUBLIC_URL` | taken from each request | The address people reach TesFlix at. QR codes, phone links and TesFlix for PC use it. `https://` is added if left off; a trailing slash is dropped. |
| `NOTIFY_URL` | off | A webhook TesFlix posts to when something needs you. See [Notifications](#notifications). |
| `NOTIFY_EVENTS` | all | Which messages are sent, comma separated: `friend`, `car`, `source`, `update`, `codes`. |
| `NOTIFY_NAMES` | off | `1` puts people's Plex names in the messages. Off, a message says "someone". |
| `PLEX_URL` | found through your account | Plex's address on your network, such as `http://192.168.1.10:32400`. With it set, TesFlix goes straight there and never asks plex.tv where your server is. Without it, the address your server last answered at is tried first after a restart, and plex.tv only when that one doesn't answer. Servers other people share with your Plex account (Shared with you) are always found through your account, at their addresses on the internet: their owner needs Remote Access on in Plex. |
| `PS_SCAN` | off | A network to look for PlayStations on, such as `192.168.1.0/24`. |

### Files and updates

| Setting | Default | What it does |
|---|---|---|
| `PUID` / `PGID` | `99` / `100` | The user TesFlix runs as (Unraid's nobody:users). `/config` is handed to it at start. Diagnostics shows which. |
| `REPO_URL` | the project's page | Where the version and build hash link to, in Settings → About and on the admin page. |
| `UPDATE_CHECK` | `1` | Asks the image registry daily whether a newer build is out (of `latest`, or of `dev` on the dev image), and says so in About and Diagnostics. Nothing about your server is sent. `0` turns it off. Updating is always yours to do. |
| `SPOTIFY` | on | `0` removes Spotify from this server. |
| `NETFLIX` | on | `0` removes Netflix from this server. |
| `YOUTUBETV` | on | `0` removes YouTube TV from this server. |
| `PRIMEVIDEO` | on | `0` removes Amazon Prime Video from this server. It plays in standard definition. See [Amazon Prime Video](#amazon-prime-video). |
| `APPLETV` | on | `0` removes Apple TV from this server. It plays in standard definition. See [Apple TV](#apple-tv). |
| `DISNEYPLUS` | on | `0` removes Disney+ from this server. It plays in standard definition. See [Disney+, HBO Max, Paramount+, Hulu and Crunchyroll](#disney-hbo-max-paramount-hulu-and-crunchyroll). |
| `HBOMAX` | on | `0` removes HBO Max from this server. It plays in standard definition. See [Disney+, HBO Max, Paramount+, Hulu and Crunchyroll](#disney-hbo-max-paramount-hulu-and-crunchyroll). |
| `PARAMOUNTPLUS` | on | `0` removes Paramount+ from this server. See [Disney+, HBO Max, Paramount+, Hulu and Crunchyroll](#disney-hbo-max-paramount-hulu-and-crunchyroll). |
| `HULU` | on | `0` removes Hulu from this server. See [Disney+, HBO Max, Paramount+, Hulu and Crunchyroll](#disney-hbo-max-paramount-hulu-and-crunchyroll). |
| `CRUNCHYROLL` | on | `0` removes Crunchyroll from this server. See [Disney+, HBO Max, Paramount+, Hulu and Crunchyroll](#disney-hbo-max-paramount-hulu-and-crunchyroll). |
| `XCOM` | on | `0` removes X from this server. Its videos and live broadcasts play in the vehicle's player, with each person's own account. |
| `BROWSER` | on | `0` removes [Browser](#browser). |
| `BROWSER_UDP_PORT` | `8771` | The UDP port Browser's picture arrives on. Map it in Docker and forward it on the router. Without it Browser uses TesFlix's own address. |
| `BROWSER_PUBLIC_IP` | found | The address the vehicle sends to for that port, if the server doesn't find it. |
| `WATCHALONG` | on | A tablet or phone in the vehicle can show what the vehicle's screen is playing: the phone button's sheet has a Watch along side with its own code. See [Watch along](#watch-along). `0` turns it off: its page and its addresses answer 404. |
| `SCORES` | on | Live sports scores in a strip under the player's picture, for each person who turns them on in Settings → Playback → Scores. The server reads ESPN's public scoreboard (unofficial, no account) for the leagues people pick, one league at most every 20 seconds and only while someone's strip is showing; nothing about anyone is sent. `0` turns it off: no Settings page, no button, and its addresses answer 404. |
| `BROWSER_MEMORY_GB` | `8` | How much memory the server's hidden browsers may use at the most, in GB. Some services only play on their own web page, so TesFlix opens that page in a browser on the server and sends the picture and sound on: one browser for each person and each such service they use, about 0.75 GB each while it runs (8 GB: 10 browsers). It starts when they open the service (or as they arrive: see `WARM`) and stops an hour after it was last used, so the figure is for the busiest moment. Nobody using them costs nothing. At the limit, a browser nobody is playing or signing in on is closed for the new one: first one started as someone arrived that they haven't opened, then the one used least recently; with all of them playing, the person is asked about one of their own, or, when other people's fill it, asked to try again in a while. A person playing a film and music at once needs about 1.5 GB; four services at once, about 3 GB, so the default 8 GB holds two people with four each and room for two more browsers. Raise it, or `BROWSERS_MAX`, for more people at once. Each film recorded without a graphics card also takes about one processor core. The admin page's Server view shows what they really use. |
| `BROWSERS_MAX` | | The same limit as a count of browsers, if you would sooner say it that way. It wins when both are set. |
| `BROWSERS_PER_PERSON` | `4` | How many of these services one person may have running at once, across their screens (music on one, a film on each of the others). A fifth closes one of theirs that isn't playing; with all four playing, the screen asks about the one started first ("Netflix is playing on iPad", **Play here** or **Not now**). |
| `WARM` | on | When someone opens TesFlix, or comes back to it after ten minutes or more, the hidden browsers of the services they used most recently start behind and read each one's Home, so the service opens at once. Only services they are signed in to, one at a time, up to their `BROWSERS_PER_PERSON`. Two places are always left free; as the server fills, each person gets fewer, at most half of the other places left. It uses only room that is already free. Each closes an hour after it was last used, as any other, and one not opened yet is the first closed when room is needed. `0` turns it off: each starts when it is opened. |
| `YTDLP_AUTOUPDATE` | `1` | Updates yt-dlp daily, which keeps YouTube working. `0` stays on the image's version. |

## Settings inside TesFlix

| Where | What |
|---|---|
| Playback → Video quality | Auto, or a fixed size. Auto starts at the best size the connection carries, measured as the video opens. Two stalls within a minute lower it a step. After a few minutes without one, what the connection has to spare is measured again and it goes back up a step if there is room. |
| Playback → Game quality | Auto, Best (1080p at 60, about 15 Mb/s), Balanced (720p at 60, about 8), Data saver (720p at 30, about 4; Xbox stays at 60) or Custom: its size, frames a second and whether it adjusts to the connection are under **Advanced options** (Xbox is always 60, and GeForce NOW always adjusts). Custom changes the picture sent to TesFlix, not the PC's own resolution. Also in the menu during a game. Auto asks for the best and fits the picture to the connection as you play: smaller when the connection falls behind (down to 720p at 30, then a lower bitrate), back up when it has room, without a pause. GeForce NOW fits its own picture. Kept per vehicle. |
| Playback → Skip intros automatically | Where your server has found a show's intro, a ring counts three seconds and skips it. Tap anywhere else to keep watching. Off, the Skip Intro button still shows. |
| Playback → Skip credits automatically | The same for the credits. Off unless you turn it on: the credits then show a **Skip Credits** button to tap. When an episode has ended, the next one starts after a count of ten seconds; **Play now** goes at once and a tap elsewhere stops the count. |
| Playback → Subtitles | **Other languages** (the start): subtitles in your language for speech that isn't in it. A film in another language has them all the way through; a film in your language shows only its forced track, for the scenes in another language, when it has one. **Always**: your language in full. **Off**: none. **Language** chooses which. Kept per screen; a choice from CC applies to that video. Subtitles stored as pictures (a Blu-ray's) are drawn into the video by Plex while it plays, which has Plex convert that film; where a text copy of the same track exists, the text one is used. |
| Diagnostics | “Is everything working?” One line says so, or how many things need attention, and those are marked red: the server and its start-up checks, the way of converting video in use, and each service. A PC or console that is off is grey, not red. |
| Diagnostics → This screen | Whether this screen can play video, a 6-second speed test from the server to it, and whether its browser gives the vehicle's position. An owner also has a row at the foot that opens the admin page. |
| Admin page (`/admin`, owners only) → Server | The detail Diagnostics leaves out: every start-up check, each way of converting video, the hidden browsers' memory over 7 days (each service's usual and high, by what it was doing, measured each minute and kept 30 days in `<config>/stats`), and each build the server has run beside the one before it (failures a day, how much went smoothly, a video's first picture, over its first three days). |
| Admin page → Today | What needs you, then this week against the week before: watched, went smoothly, a video's first picture, times something failed, each with its last 14 days. |
| Admin page → Problems | Times something failed each day for 30 days, the picked problem's service in red, builds marked; each problem's own days. |
| Admin page → Speed | How long things take to start, each judged in words against this server's own 30 days and against what its kind should take; the requests that kept people waiting, by name and by how long they took. 7 or 30 days. The figures come from the log summed up a day at a time (`<config>/stats`, kept 62 days). |
| Admin page → Sessions | Watched each day by kind, when people watch in the week (everyone together), and how video went on each kind of vehicle; then each video, sitting of music and game, kept 30 days: who, what, on which screen, how long it played (not how long its player was open: a pause, the time after its end and a sleeping screen are left out), and how it went. A row opens to what happened along it (playing, a lower picture, stalled, paused), the counts, and for a game its delay, where the delay comes from, and its full record. “Rough” is more than 1% of pictures dropped, a stall over two seconds, a reconnect or an end by an error; for a game, a freeze over two seconds, more than five breaks in the sound, a usual delay over 100 ms, or more than 20% of its pictures lost on the way. |
| What's new | After an update that adds something, an **(i)** button comes into the top bar, white, and on Home it opens into a short message, "New: Apple TV". Tapping it opens a few slides, each with a picture and a button for where to go. It also says when a screen has joined this one. It stays white until you open or dismiss the message, and leaves when there is nothing left to say. Someone signing in for the first time gets a welcome tour on Home in its place. Settings → About keeps the tour and the three newest updates; the (i) shows everything since you last looked. |
| Display → This screen | Its **Name** (from its browser: “Tesla” for a vehicle's main screen, “Tesla rear” for its rear screen, “iPad”, “Mac”…; tap to change it), and whether it is the **Main** screen or a **Joined** one. A joined screen also has **Joined to**, which opens the list of your main screens to choose from. |
| Devices → Screens | This screen, then any screen asking to join it (**Hold to allow**, or **Not now**), then each screen allowed to join it: joined, on its own or off, on this network or another; what it may do (**Watch**, **Control**: play, pause, stop and games; **Choose**: also pick what plays); **Stop** while it is joined (on its own until this title ends) and **Remove** (it must ask again). The player's tools show the same: the follower's name, or how many, with each one's level. |
| Devices → Watch along, Phone remotes | Tablets and phones that show the picture with a code (not signed in), each with what it may do (**Watch**, **Control** or **Choose**), its name and Remove. Phones used as remotes, each with what it may do (**Queue**: add to Up Next and reorder or remove what is coming; **Control**: everything, pause, skip and stop included) and Remove. Keep phones: for the day, or until idle 30 minutes. |
| About → This screen is behind | Shows after an update on a screen still running the page from before, with a Reload button. A screen reloads by itself when nothing is playing. |

- **The phone remote**: the phone button, then scan the code. **Allow** on that sheet says what the phone may do, with a line under it for the one chosen: **Queue** (browse, add to Up Next, reorder and remove what is coming) or **Control** (also play, pause, skip and stop). A new phone starts at Queue. Change one on that sheet or in Settings → Devices; the row says what the level allows as it is set. With nothing playing, a phone's add to Up Next starts playing.
- **With a mouse**, moving it over a video shows the controls; they and the pointer go again after a few seconds.
- **The screen stays on** while a video plays, on a computer or tablet too (over https, in a browser that has the Screen Wake Lock: Chrome, Edge, Safari 16.4 or later, Firefox). Music lets it sleep.
- **Playback details**: the (i) button in a video's tools on a main screen shows the picture, bitrate, route and how it is drawing.
- **The address bar** shows your TesFlix address only. Back, Forward and reload work as usual. A bookmark opens Home.
- **The full-screen music player** returns to the bar above the dock when pulled down, or with ⌄.
- **On a phone** the header has the page's name, a search button that opens the search field in its place (**Cancel** closes it) and the settings button. The dock is a bar at the foot of the screen: Home, Watch, Music, Games. Watch and Music open a sheet from the bottom with every app of theirs, the one you are in lit; tap the tab again, the dimmed page or drag the sheet down to close it. Hold an app in the sheet to pin it: one pin takes a fifth place in the bar, two or three become **Pinned**, which opens them as a short column. Hold a pin to remove it.
- **A film or show on a phone** opens with its art across the top: Resume and ⋯ under its name, then Start over and **Up Next**. A show's season is one button that opens every season as a sheet; its episodes run down the page. In the player the picture stands at the top, with the controls and the season's episodes under it; turned on its side, the controls lie over the picture. Every player menu opens as a sheet. The phone's own brightness sets the picture's.
- **Pull down to refresh.** At the top of a service's page, draw a finger down and let go once the button turns white. The page is read again from the service. Up on a controller at the very top does the same.
- **Arrow keys or a controller** move a white ring between cards and buttons. Enter or A opens; Escape or B goes back. In a video, Space or A plays and pauses; left and right skip.
- **The controller's other buttons.** LB and RB change the tab at the foot of the screen, and Watch and Music raise their apps. LT and RT change a page's own tabs. The right stick scrolls the page and slides a row. X opens a card's menu, Y the search. In a video, the right stick is the volume (up, down) and moves through it (left, right); LB and RB go to the previous and next. In a game every button is the game's, in its small window too, and on the vehicle's other screen while a game plays on one.
- **A controller and videos.** A controller paired to the vehicle reaches every page that is open, so a passenger's game on the rear screen could pause or skip a video in the front. A video leaves the controller alone until someone says otherwise: the first press asks **Use the controller for this video?** Settings → Display → Controller changes it for this screen: **Everywhere**, **Not in videos** or **Only games**.
- **In a game,** the speaker at the top right mutes it, its advertisements too, as do the vehicle's Now Playing card and the steering wheel. **Quality** is in the game's menu: a PC or PlayStation changes at once, Xbox takes its data limit at once and its picture size with the next game, GeForce NOW both with the next game.
- **Hold a card** in Continue Watching to mark it watched, which takes it out of the row, or to mark a part-watched one unwatched.
- **The vehicle's own Now Playing card** shows what TesFlix is playing, with its picture (a film's poster, an episode's show's), and the steering wheel's buttons control it.

## Access, invites and Live TV for everyone

On the admin page (`/admin` → **Access**, owners only): who may sign in, invites and the mail server, Plex for guests, requests, limits, Live TV sharing, branding and backup. Nothing here needs a setting on the container.

### Who may sign in

| Mode | Who gets in |
|---|---|
| **Plex sharing** | The people you share your Plex server with. How TesFlix comes. |
| **Private** | Only the people you invite, and the people already switched on in Settings → People. Sharing your Plex server with someone new no longer lets them in by itself. |
| **Open** | Anyone with a Plex account who has your address. |

- **Let people in at once**: a person who may sign in is in straight away. Off, they wait until you approve them in Settings → People. An invited person never waits.
- **Everyone is a friend.** Whatever the mode, people sign in with their own Plex account and their own services, and get nothing of yours but the Plex libraries Plex shares with them and the Live TV you share below. Only an owner uses your services.
- **Someone with no share of your Plex server** (invited, or on an open server) sees their own Plex servers, their own services and the Live TV you share. Your Plex server isn’t listed for them, unless you set an account for guests: see [Plex for guests](#plex-for-guests).
- **Open is open.** Anyone who learns the address uses this server’s processor, memory and upload. Set `MAX_STREAMS` and `FRIEND_STREAMS`, and switch people off in Settings → People.
- **Going back to Plex sharing** ends the place of anyone who came in while the server was private or open and has neither a share nor an invite.

### Invites

Give a name (optional) and an email address, then **Send invite**, or **Make a link** to pass it on yourself.

- The person opens the link and accepts with their Plex account (a free one works). The invite then belongs to that account: nobody else can use the link.
- Then, in the vehicle: open your address, scan the code and sign in with the same Plex account.
- The link is what counts, not the address it was mailed to: a Plex account under another email accepts it just the same, and nobody gets in by having an account under the invited address.
- A link works for 14 days. **Send again** and **Copy link** make a new one; the old one stops working.
- **Revoke** takes the invite back: that person’s screens are signed out and their saved sign-ins deleted, as when you switch someone off in Settings → People.
- Only a hash of each link is kept in `/config/tesflix.json`. A link is shown once, when it is made.
- Links point to `PUBLIC_URL`. Without it they point to the address you opened the admin page at.

### Mail server

Invites are sent through an SMTP server you name: your mail provider’s, or a relay of your own.

| Field | What to give |
|---|---|
| Host, port | Your provider’s submission server: usually port `587` with STARTTLS, or `465` with TLS. |
| Security | **STARTTLS**, **TLS** or **None**. A password is never sent without one of the first two, and STARTTLS is refused if the server doesn’t offer it. None is for a relay on your own network that needs no sign-in. |
| User name, password | Your mail account, or an app password if your provider asks for one. Empty for a relay that needs none. |
| From address, from name | Who the invite comes from. Most providers only send from an address of your own. |
| Reply to | Optional: where a reply goes. |

**Send a test** sends one message and says what the mail server answered. The password is kept in `/config/tesflix.json` and is never shown again or sent to the page.

### Plex for guests

One Plex account that everyone who has a place here, but no share of your Plex server, watches it through. People you do share your server with are untouched: they keep their own Plex view, as before.

- **A second Plex account** (recommended): in Plex, share the libraries you choose with it, then **sign it in** here. Guests see those libraries and nothing else.
- **Your own Plex account**: nothing to set up. Choose here which of your libraries guests see.
- **Libraries guests see** narrows it further, for either kind. A title in a library left out isn’t there for a guest, asked for by its own id either.
- **Each guest’s history is their own.** Where they left a film or an episode, what they have finished, their Continue Watching (with the next episode of a show they are following) and a show’s count of what is left are kept by TesFlix for that person, in `/config/watch`. A Plex Home profile picked on a vehicle has its own too.
- **Plex is told nothing** of what guests watch, so nobody’s history mixes with anyone else’s, with the account’s own, or with yours.
- A guest who is switched off in Settings → People has their history here deleted with their sign-ins.
- The status says when the account can’t see your server (share libraries with it in Plex) or when Plex has signed it out (sign it in again).
- Plex’s **Unwatched** filter in a library goes by the account, not the guest.
- Plex’s terms are written for one person an account. Letting several people watch through one is at your own risk.

### Requests

Let people ask for a film or show that isn’t in your library. Under their search results they get **Not in the library? Ask for it**, and every request shows up here with who asked.

- **With Overseerr** (its address and its API key, from Overseerr: Settings → General): a person searches Overseerr’s catalogue and asks for a title with one press. What is already in your library, or already asked for, is marked. **Test** says whether Overseerr answered and took the key.
- **Send requests to Overseerr at once**: on, a request is handed over as it is made. Off, it waits here for you to **Send to Overseerr** or **Decline**.
- A show is asked for with every season. Overseerr takes a request made with its API key as its admin’s, so it is approved there at once.
- **Without Overseerr**, a person asks in their own words (a title and a note) and you see to it yourself: **Approve** marks it as on its way, **Mark as here** as in the library.
- A person sees their own requests and how they stand (waiting, on its way, in the library, declined), and can cancel one that still waits. Nobody sees anyone else’s.
- A request handed to Overseerr is checked there now and then, and becomes **In the library** by itself once Overseerr has it.
- One person can have 15 requests waiting at a time.
- The API key is kept in `/config/tesflix.json` and is never shown again or sent to a page.

### Limits

How much each person may use. One line for everyone, and a line of their own for anyone it should differ for (**Change** beside their name). A change holds from the next video on; nothing needs a restart.

| Limit | What it does |
|---|---|
| Whole server, at once | Videos playing at once for everybody together. Not set: `MAX_STREAMS`. |
| Each person, at once | Videos one person may have at once. Not set: `FRIEND_STREAMS`. |
| Best picture | The tallest picture a person is sent, from 2160p down to 360p. Not set: `MAX_HEIGHT`, which itself is no limit unless you set it. |
| Data a month | Everything this server sends a person in a calendar month. |

- Each person’s row shows what they have used this month beside their limit.
- **Out of data**, a person can still browse and what is playing goes on to its end, but nothing new plays until the 1st.
- **Best picture** holds for what the server sends through its own player: Plex, Jellyfin, Live TV and YouTube. A file the vehicle can play as it is, at or under that size, still goes as it is. A service played from its own web page (Netflix and the like) is recorded at the server’s size.
- You, the owner, have no limit but the whole server’s.

### Live TV sharing

Give people one of your own Live TV sources, beside the Live TV they add themselves.

- **Only me**, **Everyone**, or **Chosen people**: pick who gets it from the people who have a place here.
- **All of it**, or **some channel groups**: with groups chosen, a person gets the live channels in those groups and nothing else of the source, not its other channels and not its films or series. A channel outside them isn’t there for that person at all.
- It stays yours: nobody else can rename, refresh or remove it, and nobody is shown its address or login.
- Each person keeps their own favourites, their own Recent and where they left a film.
- Each person watching uses one of your provider’s streams. Most plans allow one or two at a time.
- Shared no more, it is gone from everyone else at once.

### Branding

Your own name, colour and logo for this server.

- **Where it shows:** the sign-in screen, the phone’s sign-in page, an invite’s page and its email, the bar at the top of the app, the browser tab’s title and the admin page.
- **Name:** up to 32 characters. Empty, it is TesFlix.
- **Colour:** one of the swatches or any `#rrggbb`. It tints the pages people meet before they are in, and is the button in an invite’s email.
- **Logo:** a PNG, JPEG or WebP picture; square works best. It is made 512 pixels across at most as it is uploaded. SVG isn’t taken.
- A logo shows in an email only when the server’s address is `https` (set `PUBLIC_URL`), since the reader’s mail program fetches it from there.
- The words inside the app (“Open TesFlix”, the tour) stay as they are.

### Backup

The whole server in one file: its settings (every source and sign-in, people, invites, limits, requests), its logo, and each guest’s watch history.

- **Download a backup** saves it from your browser. With a **passphrase** (8 characters or more) the file is sealed: it opens for nobody without the passphrase.
- **Restore from a file…** reads a backup and shows what it holds (when it was made, its owner, how many sources, people, invites and histories). **Replace this server with it** then puts it in place of everything here and starts the server again.
- The server starts again by stopping: its container brings it back (`restart: unless-stopped`, as in `docker-compose.yml`). Started without that, start it again yourself.
- What was here before a restore is kept beside it, as `tesflix.before-restore-<time>.json` in `/config`.
- After a restore you may have to sign in again, as the backup’s owner.
- A backup holds every sign-in on the server. Keep an unsealed one as private as `/config` itself.
- Not in it, since each is fetched again by itself: Live TV lineups, pictures, the hidden browsers’ profiles and Chrome.

Settings → About carries this copy’s own line, **Custom Version By Jeison**, with the address of its code; the version beside it opens the same repository.

## On Unraid

- **Extra Parameters:** `--restart=unless-stopped`.
- **Adding the GPU:** Add another Path, Port, Variable, Label or Device → Config Type: Device → Value `/dev/dri`.
- **Adding a variable:** Config Type: Variable → Key is the setting's name, Value is what you want. If the template already shows the setting (Advanced view), change it there.
- **Updating:** Docker → Check for Updates → Apply Update. Settings → About shows the running build.
- **Health:** the container reports unhealthy if ffmpeg is missing or `/config` can't be written. A setting with a typo falls back to its default and is recorded as a problem (the admin page lists them).

## `/config`

`tesflix.json` holds every sign-in and token. TesFlix keeps a copy for each of the last 7 days it changed in `/config/backups`, and restores the newest if the file is damaged. Treat the folder, and any backup of your appdata, as secret.

## Spotify

Each person signs in to their own Spotify Premium account: Settings → Sources → Music → Add, then scan the code with a phone. The phone opens Spotify's own page; sign in there and press **Add device**.

- **How it plays.** TesFlix runs Spotify's web player in a hidden browser on the server, records its sound, and sends that to the vehicle.
- **Chrome.** That browser is Google Chrome, which the image does not include. The container downloads it from Google when it starts (about a minute the first time, about 10 seconds after each update) and keeps it in `/config/cache/chrome`. Spotify appears once it is in. It needs the container to start as root (the default) and to reach `dl.google.com`.
- **A browser a service.** Each person has one for Spotify and one for each other service of this kind they use, so music and a film play at once on two screens. Their profiles are in `/config/browser/<person>/profiles`.
- **Memory.** About 0.75 GB for each browser while it runs. Spotify lets go of it 20 minutes after their last song; the first song after that takes about 15 seconds. `BROWSER_MEMORY_GB` sets how much all the browsers together may use.
- **Risk.** Spotify doesn't offer this way of playing and could end an account that uses it. Each person takes that risk with their own account.
- **In Spotify's apps** the account shows two extra devices, "TesFlix" and "Web Player". Pick songs in TesFlix.
- **Signing out** (Settings → Sources → Spotify) deletes that person's saved sign-in from `/config/spotify` and takes Spotify's sign-in out of their browser profile. Their Netflix sign-in stays.

## Netflix

Each person signs in to their own Netflix account: Settings → Sources → Watch → Add. On the vehicle, scan the code with a phone, or choose **Sign in on this screen**. On a phone, tablet or computer, the sign-in form is right there in the card. Netflix's sign-in code (emailed or texted) signs in without a password.

- **How it plays.** TesFlix runs Netflix's own site in the person's hidden browser on the server (see Spotify, above), records the film off its screen, and sends that to the vehicle's player. Netflix's own player decodes the film, as in any browser.
- **Browsing.** TesFlix's Netflix pages are drawn from what Netflix's site holds for that person: its rows in its order, search, a title's seasons and episodes, the account's profiles (a profile's PIN is asked for there and passed to Netflix, and is stored nowhere). **Netflix.com** on that page opens Netflix's own site as a live picture, for anything TesFlix's pages don't cover.
- **Kept to Netflix.** That browser tab opens only Netflix's own pages. A link that leads elsewhere does nothing.
- **What is typed at sign-in** goes to Netflix's page on the server and is stored nowhere. The signed-in browser profile is kept in `/config/browser`, so the server's owner holds each person's Netflix sign-in.
- **A new device at the server's home.** Netflix sees the server, not the person's own home, and may ask them to confirm it's them.
- **Picture.** Up to 1080p. A server with a graphics card TesFlix can use (`h264_vaapi` or `h264_nvenc`) records with it; otherwise the processor does, which wants a fast one for 1080p.
- **Adverts** on a plan with adverts are shown as Netflix shows them. The player says so and holds the skip buttons.
- **Risk.** Netflix doesn't offer this way of watching and could act against an account that uses it. Each person takes that risk with their own account.
- **When Netflix changes its site** some of TesFlix's Netflix pages can stop filling in until TesFlix is updated. Netflix.com on that page keeps working.
- **Signing out** (**Forget sign-in** on the Netflix.com view) takes Netflix's sign-in out of that person's browser profile.

## YouTube

Add it under Settings → Sources → Watch → Add. Sign in from its page for Home, Subscriptions, Library and History; search works without.

- **Playlists play through.** Tap a video and the playlist goes on from there, in the small player too. **Play** starts at the first and **Shuffle** mixes the order. **Repeat**, in the player, starts it again after the last.
- **Next and previous** on the steering wheel move through the playlist, as does Next in the player and on a phone.
- **Up Next plays first**, then the playlist carries on.
- **A video that can't be played** is skipped. After a few in a row it stops and says why.
- **Where a video starts.** When the playlist moves on, a video under 20 minutes plays from its start, and a longer one from where you left it.
- **Autoplay** goes on from a video on its own to the one YouTube suggests next. The Up Next card shows for the last ten seconds and counts to the end. A Short goes on to another Short. The switch is in the player and is each person's own, on to begin with. Up Next and a playlist come first.
- **Refreshing Home** (pull down) puts first the videos you haven't been shown lately.
- **More videos** under a video's bar (or a swipe up on the picture) raises YouTube's suggestions for it: a row, then a grid as you scroll, with more for as long as YouTube has them. Tap the picture above it to go back. On an upright phone the list is under the video.
- **Search results stay.** Closing a video opened from them comes back to the same results, at the same place, without searching again.

## YouTube TV

Each person adds their own YouTube TV: Settings → Sources → Watch → Add, then enter the code shown at `google.com/device`. It needs a YouTube TV plan; an account without one is told so and nothing is added.

- **Home, Live and Library.** Home has YouTube TV's own shelves and categories. Live is the guide: a row a channel, a week ahead, with a line at now. Drag it sideways or use the arrows; **LIVE** comes back to now. Library has recordings and purchases.
- **A lock on a channel** means the membership doesn't include it. Add it at `tv.youtube.com`.
- **How it plays.** YouTube TV's own app for TVs opens the channel in the person's hidden browser on the server (see Spotify, above); TesFlix records it off its screen and sends that to the vehicle's player, as it does Netflix.
- **One sign-in.** The code at `google.com/device` is all of it: the same sign-in reads the guide and plays the channels. Nothing is typed into TesFlix.
- **Kept to Google and YouTube.** That browser tab opens only their pages.
- **One stream of the membership** is used while a channel plays, and let go when the player closes.
- **Signing out** (Settings → Sources → YouTube TV) removes the saved sign-in, here and from the app in that person's browser profile.

## Amazon Prime Video

Each person adds their own: Settings → Sources → Watch → Add → Amazon Prime Video, then enter the code shown at `amazon.com/code` and approve it. `PRIMEVIDEO=0` takes it off the server.

- **Standard definition.** Prime Video plays in SD, about 540p (960×540; live channels 1024×576), because it sends only its SD picture to a browser on Linux, which is what the server runs. Its sign-in says so: **Plays in standard definition.**
- **Browsing.** Home, Movies and TV shows are drawn with the app's own cards, from what Prime Video holds for that person. A search looks across Prime Video. Everything shown is included with the membership; there are no rentals, purchases or prices.
- **How it plays.** A title opens in the person's hidden browser on the server (see Spotify, above); TesFlix sends the picture and sound to the vehicle's player, as it does Netflix and YouTube TV. A film or an episode has a time bar, and can be paused and moved; a live channel or event plays live.
- **One sign-in.** The code at `amazon.com/code` is all of it. Nothing is typed into TesFlix.
- **Signing out** (Settings → Sources → Amazon Prime Video) removes the saved sign-in here.

## Apple TV

Each person adds their own: Settings → Sources → Watch → Add → Apple TV. `APPLETV=0` takes it off the server.

- **An Apple TV subscription** on the person's Apple Account is needed to play.
- **Signing in.** As Netflix: on the vehicle, scan the code with a phone, or choose **Sign in on this screen** for Apple's own dialog, live from the person's hidden browser on the server. On a phone, tablet or computer, the sign-in form is right there in the card. The form shows the step Apple's dialog is on (the email, the password, the code Apple sends to the person's Apple devices). What is typed is entered into Apple's dialog on the server, a key at a time, and is stored nowhere.
- **Standard definition.** Apple TV plays in SD, about 480p (864×432 to 864×486), because it sends only its SD picture to a browser on Linux, which is what the server runs. Its sign-in says so: **Plays in standard definition.**
- **Browsing.** The featured title and Apple TV's rows are drawn with the app's own cards, from what Apple TV holds for that person, and a search looks across Apple TV. Shows and films only: no offers, purchases or prices.
- **How it plays.** A title opens in Apple's own web player in the person's hidden browser on the server (see Spotify, above); TesFlix sends the picture and sound to the vehicle's player, as it does Netflix and Prime Video. A film or an episode has a time bar, and can be paused and moved; a live channel or event plays live.
- **Signing out** (Settings → Sources → Apple TV) takes Apple's sign-in out of that person's browser profile.

## Disney+, HBO Max, Paramount+, Hulu and Crunchyroll

Each person adds their own: Settings → Sources → Watch → Add. On the vehicle, scan the code with a phone, or choose **Sign in on this screen**. On a phone, tablet or computer, the sign-in form is right there in the card. Each is offered on a server that can run it, unless its setting (`DISNEYPLUS`, `HBOMAX`, `PARAMOUNTPLUS`, `HULU`, `CRUNCHYROLL`) is `0`.

- **How it plays.** As Netflix: the service's own site runs in the person's hidden browser on the server (see Spotify, above), TesFlix records the film off its screen and sends that to the vehicle's player. The service's own player decodes the film, as in any browser.
- **Signing in.** The form shows the step the service's sign-in page is on. What is typed there is entered into that page on the server, a key at a time, and is stored nowhere. A terms or cookie prompt during the sign-in is accepted for the person. Hulu signs in with a Disney account.
- **Browsing.** TesFlix's pages are drawn from the service's own pages for that person: its rows, its tabs and its search. A page TesFlix can't read shows the service's own page as a live picture. Crunchyroll's Home starts with Continue Watching, then the watchlist.
- **Profiles.** The button at the top right of the service's page shows who is watching, and lists its profiles to switch. A profile's PIN is asked for there, passed to the service and stored nowhere. Where TesFlix can't read the list, the service's own page is offered.
- **Kept to the service.** That browser tab opens only the service's own pages.
- **Picture.** Disney+ and HBO Max play in standard definition, at most 480p (Disney+ 854×480 was seen, HBO Max as little as 416×224), because they send only that to a browser on Linux. Paramount+ was seen sending 540p, Crunchyroll 1920×1080. Hulu's has not been measured. The sign-ins of the first three say **Plays in standard definition.**
- **Crunchyroll's languages.** New episodes open in the dub the person's Crunchyroll prefers, where there is one. The player's audio and subtitle menus offer its other versions and languages; Crunchyroll saves a choice there to the person's profile, as its own app does. Its cookie notice is kept hidden, not agreed to.
- **Crunchyroll's streams.** Its plan allows a set number of streams at once. TesFlix leaves its player the way its own app does before putting the page away, so a stream ends when the film is left.
- **A new device at the server's home**, and **risk**: as for Netflix.
- **Signing out** (Settings → Sources → the service) takes its sign-in out of that person's browser profile.

## Browser

Any website, on the vehicle's screen, while driving too.

- **Adding it.** Each person adds it for themselves: Settings → Sources → Add to Watch → Browser. Its tab then stands in the dock. Settings → Browser has the start page, favorites and **Hold to remove**.
- **Its sandbox.** Browser opens any site, so its Chrome keeps each page away from the server's files, network and other programs. Where that can't work (a container started with `no-new-privileges`, or without Docker's usual capabilities), Browser isn't offered, and Admin → Server → Start-up checks says so.
- **What it can't reach.** Your home network, the server and your home's own internet address, for everyone, the owner too. It uses the web's ports only (80, 443, 8080, 8443). Downloads are refused.
- **Sign-ins.** It starts signed in nowhere, and keeps each person's cookies in their own profile in `/config/browser`. Settings → Browser → **Share my TesFlix sign-ins** opens Netflix, YouTube and the others signed in; off again takes them out.
- **Memory.** It counts as one of the person's hidden browsers (`BROWSER_MEMORY_GB`), and is kept ready while one of their screens has TesFlix open.

## Main and joined screens

Any screen signed in to your account can be a **joined screen** (Settings → Display): the vehicle's rear screen, a tablet, a laptop. It shows what a main screen plays, in step, silent until its own sound slider is touched (headphones; on a phone, one sound button), or plays something of its own.

- The first time you open TesFlix on a new screen while another of yours plays something, it shows what that one is playing (its artwork, how far in it is and the time left) and offers **Join** or **Not now** (it isn’t asked again; its ✕ leaves the choice for the next time). Settings → Display changes the choice later. This comes before **Select User**: joining needs no Plex user, and one is asked for when you leave. Once a screen has answered, Select User has its own **Join** button. If any user has a PIN, what plays is not named or shown, and joining asks for the user and PIN first.
- While another main screen of yours is on, a **Join button** stands in the top bar. When something starts playing there it opens out to say "Join Windows 4", then closes again (on a phone it turns white). Tapping it shows what plays there over the whole screen, with **Join**. Up to four screens show side by side; five or more are a list, those that play first. It is lit while this screen has joined one, and then has **Leave**.
- It asks first, on any network: the vehicle's own, a tablet's mobile data, a screen at home. The main screen shows a small notice over the top of the picture, saying whether the screen is on this network or another, and **Hold to allow** lets it join. It is remembered until removed in Settings → Devices. Allowed, it says what the screen may do, to change there and then. Choosing **Join** asks straight away. **Not now** makes it wait before asking again: a minute, then longer each time, up to an hour.
- With more than one main screen on, it asks which to join, with a picture of what each is playing (refreshed every few seconds).
- Each joined screen has its own level, set on the main screen: Watch, Control or Choose. At Choose, picking something offers **Play for everyone**, **Add to Up Next** or **Just here**.
- The main screen picking something else moves every joined screen to it. Its ✕ stops them too, and each is offered **Keep watching here** for 15 seconds, from the same place.
- Music on the main screen shows on a joined screen as its Now Playing, with the same sound slider as a film (off until touched). A Spotify song too: after a skip, its sound comes back on the joined screen as it does on the main screen.
- Netflix, Disney+, HBO Max, Paramount+, Hulu, Crunchyroll, Prime Video, Apple TV, YouTube TV and a Spotify episode's picture are followed like any video, when played on the main screen, and a joined screen at Choose may pick them **for everyone** too. GeForce NOW can't be followed (its picture never passes through the server).
- **Each of them on one screen at a time.** Netflix, Prime Video, Apple TV, YouTube TV, Disney+, HBO Max, Paramount+, Hulu, Crunchyroll and Spotify each play in a browser of yours on the server, so two different ones play at once on two screens (up to `BROWSERS_PER_PERSON`, 3), and each one on one screen at a time. Starting one while another of your screens plays it asks first, for example "Netflix is playing on iPad", with **Play here** or **Not now**. The other screen stops and says where it went ("Netflix moved to Tesla"). A joined screen at Watch or Control can't take one from its main screen; at Choose it is asked like any other screen. Up Next going on by itself never takes one: the title waits first in Up Next. A phone remote asks on the phone, for its vehicle. Signing in on a service's own page (Netflix, Apple TV, Disney+ and the others signed in on the screen, or on a phone with the screen's code) asks the same way, with **Sign in now**; the other screen says "Netflix stopped · Tesla is signing in to Netflix". A fourth service while three play asks about the one started first; that screen says "Netflix stopped · Tesla is playing Hulu". Prime Video, YouTube TV and Spotify sign in with a code and never ask. **Play for everyone** from a joined screen is asked on that screen when a third screen plays it. Friends have their own browser and are never asked about yours.
- The server sends the main screen's stream once more for each joined screen: count that against your upload.

## Watch along

A tablet or phone in the vehicle shows the picture the vehicle's screen is playing, in step with it. Its sound is for headphones: the button on the left turns it on or off, for films and music; the device's own volume sets the level.

- On the vehicle: the phone button, then Watch along, then scan the code with the tablet's camera (or open `<your address>/watch` and type the code). A code works once, for two minutes. **Start watching** opens it full screen where the browser allows.
- Sound starts with a tap on that button, each time the page opens. A game's sound stays on the vehicle. A browser that can't play it (an older iPad) shows the picture alone.
- With nothing playing, the tablet shows the vehicle's Up Next.
- **Allow** on that sheet says what it may do, with a line under it for the one chosen: **Watch** (the default), **Control** (also play, pause, skip, seek and stop) or **Choose** (also browse the vehicle's library and pick what plays). The vehicle changes it at any time, from the player's tools or Settings → Devices; the row says what the level allows as it is set.
- Two of a kind are numbered (“iPad”, “iPad 2”); rename one in Settings → Devices.
- The tablet can be on any connection: the vehicle's hotspot, its own mobile data or another Wi-Fi.
- It sees only what that vehicle's screen plays. Up to four a person at once. Settings → Devices lists them, with Remove; one unused for 30 days is removed by itself.
- It takes the vehicle's own stream from the server, so the server sends that stream once more for each one watching: count that against your upload. A film's sound is already in it; a song's is sent only while that tablet's sound is on.

## Xbox Cloud Gaming

Settings → Sources → Games → Add → Xbox, then scan the code with a phone (or open **microsoft.com/link**) and sign in. The account's cloud games appear on the Games page. Its panel shows the game you played last.

- **Without Game Pass Ultimate** you can play games you own that support the cloud, and free ones. Xbox shows advertisements before each game (about five minutes) and limits a session to 30 minutes.
- **How it plays.** The server connects to Xbox as a player and passes the picture and sound to the vehicle. Xbox doesn't offer this outside its own apps and site.
- **Controller.** The one paired to the vehicle, or the touch controller in the game's menu.
- **Friends** sign in to their own Xbox account the same way and get a Games tab with their own games. Their game runs through your server's internet and counts in their data use on the Friends page (around 5 GB an hour at full quality).

## YouTube Music

Uses your YouTube sign-in. Add it under Settings → Sources → Music; turn it off in Settings → Sources → YouTube Music. Without a YouTube sign-in it can still search and play.

- **For you:** Listen again, YouTube's picks, your saved albums, then general rows.
- **Albums and Playlists:** your saved albums and playlists, Liked music first. Find artists by searching.
- **Search:** the search box searches YouTube Music while you're on its pages.
- **Thumbs up and down** are in the full-screen player. Thumbs up adds the song to Liked music.
- **Playing:** sound only, so it keeps playing while you drive. A song takes a few seconds to start the first time.

If your library can't be read, the Playlists tab says so.

## Twitch

Add it under Settings → Sources → Watch. Each person turns it on for themselves. Without signing in you get what's live, categories, search and past broadcasts.

Sign in on the Twitch page with the code at **twitch.tv/activate**. **Following** then lists the channels you follow, and streams play as you, so subscriptions and Turbo apply. Follow and unfollow on Twitch itself.

## Live TV

Add it under Settings → Sources → Watch and scan the code with your phone. Each person adds their own, friends too.

- **Login:** the server address, username and password from your provider. Brings its channels, films and series.
- **Playlist:** your provider's playlist link, with an optional guide link.
- **Stream:** one stream's own link, which becomes a channel. Stream links are kept together as **My streams**.
- **One list:** everything you add shows together in Live TV. Groups with the same name are one group, and Favorites and Recent hold channels from all of them.
- **Channel groups** in a source's settings choose which of its groups show. **Refresh lineup** reads the provider's list again.
- **Friends:** a friend's provider has to be on the internet. Their channels play through your server's internet, as their other video does. Declining a friend removes the Live TV they added.
- **Plex Channels:** Plex's free channels, with your own Plex sign-in. Add it under Settings → Sources → Watch; its categories are groups in Live TV. Each person turns on their own, friends too.

## Stremio

Add it under Settings → Sources → Watch and sign in with the code at **link.stremio.com**, or add an add-on by its link. Each person uses their own account and add-ons, friends too.

- **The Stremio app** in the dock: Continue, then your add-ons' catalogs as rows. What you left partway also shows on Home.
- **Search** searches your add-ons that can search.
- **Add-ons by link:** in Settings → Sources → Stremio, choose **Add an add-on by link**, scan the code and paste the add-on's manifest link. TesFlix keeps the link in its own settings and doesn't send it to Stremio. Yours can be on your home network; a friend's has to be on the internet. If an add-on builds its stream links from an address you give it, use one TesFlix can reach.
- **Without a Stremio account:** titles come from Cinemeta, Stremio's public catalog. Continue and watched status need the account.
- **Playing:** the first stream that plays here, from add-ons you added by link, then your account's. What you watch is saved to your Stremio library, so your other Stremio apps carry on from the same place.
- **Captions** come from your subtitle add-ons and from the file itself.
- **Torrents** play through your Stremio streaming server, so your home connection joins them. Yours do; a friend's only if you switch on **Friends' torrents** in Settings → Sources → Stremio. With it off, friends still play their add-ons' other streams.

Torrent streams need Stremio's streaming server, which the owner runs:

```sh
docker run -d --name stremio-server -p 11470:11470 stremio/server
```

Then add its address under Settings → Sources → Stremio → Streaming server (for example `192.168.1.20:11470`). TesFlix checks that it answers before keeping it. The Stremio app on a computer runs one too, on the same port.

## Notifications

Set `NOTIFY_URL` and TesFlix tells you about these:

| Name in `NOTIFY_EVENTS` | When |
|---|---|
| `friend` | Someone you share Plex with signed in and is waiting to be let in. Once per request. |
| `car` | A vehicle newly signed in, yours or a friend's. |
| `source` | Plex or YouTube needs signing in again. At most once a day each. |
| `update` | A newer build is out. Once per build. |
| `codes` | Wrong sign-in codes hit a limit. At most once an hour. |

| Service | `NOTIFY_URL` | Notes |
|---|---|---|
| Discord | A channel's settings → Integrations → Webhooks → New Webhook → Copy Webhook URL | Cards with a title, a colour per kind and, with `PUBLIC_URL` set, a link into TesFlix. Add `?thread_id=<id>` to post into a thread. |
| ntfy | `https://ntfy.sh/<a topic only you know>` or your own server | Plain text with a title. On the public server anyone who guesses the topic can read it: leave `NOTIFY_NAMES` off. |
| Anything else | its webhook address | JSON with `title`, `message`, `text`, `content` and `url`. |

The webhook address is a secret. Diagnostics shows which service is in use and has **Send a test**.
