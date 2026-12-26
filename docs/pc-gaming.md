# Play your PC's games in the vehicle

TesFlix streams games from your Windows gaming PC to the vehicle's screen. Play with a gamepad or the on-screen touch controller. The TesFlix server and the PC must be on the same home network.

## Set up (about a minute)

1. **In the vehicle** (or on a phone signed in as the owner), open **Settings → Sources → Games → Add → Gaming PC** and leave it open. A PC can link while this page is open, or within 10 minutes of it.
2. **On the PC**, open `https://<your TesFlix address>/pc`, sign in, and click **Download for Windows**.
3. **Run `TesFlixSetup.exe`.** Choose **Yes** when Windows asks. If it says *"Windows protected your PC"*, choose **More info → Run anyway**.
4. **Wait** for its steps: Controller driver, Streaming engine, Your games, Linking this PC.
5. **Type the code it shows** into the Add a PC page. The code works for an hour.

Your Steam and Epic games then show in the vehicle. Tap one to play.

**More than one monitor?** TesFlix for PC → **Stream from**, choose the one games should open on, **Save**. It becomes the main monitor while you play in the vehicle, and your monitors go back when you quit the game. **Default** undoes the choice.

**Choose which games show:** TesFlix for PC (Start menu) → **Choose games**, tap the ones to hide, **Save**.

## Playing

| | |
|---|---|
| **Play** | Starts the game you played last. The row below has recent games; **See all** lists every game. |
| **Desktop** | Streams the whole screen. |
| **Steam Big Picture** | Opens Steam's TV mode. |
| **Touch mouse** (touch controller off) | Tap to click, hold or two-finger tap for a right click, drag to drag, two fingers moved together to scroll. Pull down from the top edge to shrink the game into a corner. |
| **Typing** | A phone paired as a remote shows a keyboard during a PC game. A keyboard the vehicle's browser receives works too. |
| **Controller** | Appears on the PC as an Xbox controller: Cross is A, Circle B, Square X, Triangle Y, Options is Menu, Create is View, PS opens Steam or the Game Bar. |
| **Menu** | Hold **Create + Options**, or tap **•••**: touch controller, stats, quality, picture in picture and **Leave**. Tap the game, or press Circle, to go back to it. |
| **Leave → Stop streaming** | Leaves the game running on the PC; tap it again to carry on. |
| **Leave → Quit game** | Closes it on the PC. Starting a different game also closes the running one. |
| Closing the game on the PC | Ends the stream. |
| Picture | Up to 1080p at 60 fps; Settings → Playback → Games sets it. HEVC when the vehicle and PC both support it, otherwise H.264. |

## Already use Sunshine?

TesFlix for PC keeps your Sunshine and its settings. It asks once for Sunshine's username and password (the ones for `https://localhost:47990`), then adds your games and links the PC. It only adds games: apps you added yourself, and games already in Sunshine under the same name, are left as they are.

## What it changes on the PC

| What | Details |
|---|---|
| **Sunshine** | [SunshineStream/Sunshine](https://github.com/SunshineStream/Sunshine) 2026.914, installed only if missing. Downloaded from GitHub and checked against its SHA-256. A fresh install gets a random login only TesFlix for PC knows. |
| **Controller driver** | ViGEmBus 1.22, installed only if missing, checked the same way. |
| **Stream from** | Only once you choose a monitor: Sunshine's `output_name` and `dd_configuration_option` (`ensure_primary`), and `dd_resolution_option`, `dd_refresh_rate_option` and `dd_hdr_option` set to `disabled` where you hadn't set them. Sunshine restarts to take them. **Default**, or uninstalling, puts back what was there. |
| **Sunshine apps** | One entry per installed Steam or Epic game you haven't hidden, marked as TesFlix's. Uninstalled or hidden games are removed. |
| **Firewall** | A rule named *TesFlix: Sunshine* that lets devices on your local network reach Sunshine. |
| **TesFlix for PC** | In `C:\Program Files\TesFlix`, the Start menu and *Settings → Apps*. Settings in `C:\ProgramData\TesFlix`, readable by administrators only. |
| **Games refresh** | Opening TesFlix for PC refreshes the list (or choose **Refresh**). |
| **Closing a game on the PC** | Each game, and Sunshine's Steam Big Picture, gets a command Sunshine waits on: `TesFlixPC.exe watch-game <install folder>` (or `watch-bigpicture`). It waits for the window to appear, then to be gone for ten seconds; Sunshine then ends the stream. |
| **Quitting games** | Each game gets an "undo" command, `TesFlixPC.exe close-game <install folder>`. On Quit it asks the game's windows to close, waits 8 seconds, then ends anything still running from that folder. |

Only Sunshine keeps running, as its own Windows service.

## How the stream travels

```
Game ─▶ Sunshine on the PC ─▶ your TesFlix server (home network) ─▶ the vehicle (WebSocket, through your usual address)
```

- The server is the Moonlight client. Its helper `tc-moonlight` (built on moonlight-common-c) starts the game through Sunshine and receives the video and audio.
- The PC's own H.264/HEVC and Opus go straight to the vehicle, without re-encoding.
- The server opens every connection to the PC: TCP 47984, 47989 and 48010, then UDP 47998–48000. This works through Docker's normal bridge network.
- Sunshine listens on the home network. TesFlix for PC sets that, and the firewall rule.

## How the linking works

1. TesFlix for PC tells your server the PC's home-network address.
2. The server pairs with Sunshine as the Moonlight app does. TesFlix for PC approves it, so there is no PIN to type.
3. The code you type in the vehicle adds the PC to your TesFlix.

## If something goes wrong

| You see | Try |
|---|---|
| "In TesFlix, open Settings → Sources → Games → Add → Gaming PC, then try again" | Open the Add a PC page (step 1) and try again on the PC. |
| "Not linked" | The PC was removed from TesFlix. Open the Add a PC page (step 1), then choose **Link again**. Your hidden games and **Stream from** are kept. |
| "Your TesFlix server couldn't reach this PC" | Put the server and PC on the same network. Check the *TesFlix: Sunshine* firewall rule exists and nothing else blocks TCP 47984 and 47989. |
| "Sunshine didn't accept that username and password" | Use the login from Sunshine's web page (`https://localhost:47990`). Reset it there, or reinstall Sunshine. |
| The vehicle shows the PC as **Off** | The PC must be on and awake, with Sunshine running (Services → *SunshineService*). |
| "doesn't list <game> any more", or a new game is missing | TesFlix for PC → **Refresh**. |
| "No picture arrived from the PC" | Something blocks UDP 47998–48000. Check the firewall rule, and any firewall between the server and the PC (a separate VLAN, for example). |
| The game never appears; the vehicle's console shows WebSocket errors | Turn on **Websockets Support** for TesFlix's host in your reverse proxy (Nginx Proxy Manager → Proxy Host → Details). |
| "The PC sent no picture" | Sunshine needs a display. A PC with no monitor needs a dummy HDMI plug or a virtual display. |
| The game opens on a different monitor | Choose it in TesFlix for PC → **Stream from**. A game that remembers its own monitor needs changing in that game's settings. |
| **Stream from** isn't shown | It appears with two or more monitors. Choose **Refresh** after plugging one in. |
| "Sunshine isn't listing this PC's monitors" | In Sunshine's web page, set *Configuration → General → Log Level* to *Info*, then try again. |
| A game stays open after **Quit**, or the stream stays up after closing a game on the PC | Run the newest `TesFlixSetup.exe`, or **Refresh**. Apps you added to Sunshine yourself close only if they have their own undo command. |
| "This code ran out" | Choose **New code** in TesFlix for PC. |

The log is `C:\ProgramData\TesFlix\log.txt`.

## Remove it

*Settings → Apps → TesFlix for PC → Uninstall*. This removes the app, the games it added to Sunshine, its **Stream from** settings, the firewall rule (and the older *TesFlix\Sync games* scheduled task), and the PC from your TesFlix.

Sunshine and ViGEmBus stay. Uninstall them in *Settings → Apps* if you don't use them elsewhere.
