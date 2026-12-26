# Play your PlayStation in the vehicle

TesFlix streams your PS5 or PS4 to the vehicle with Remote Play. Play with a DualSense (or any controller) paired to the vehicle, or with the touch controller on screen. The TesFlix server and the console must be on the same home network.

## On the PlayStation, once

- **Settings → System → Remote Play → Enable Remote Play:** on.
- To start it while it's resting: **Settings → System → Power Saving → Features Available in Rest Mode**, then turn on **Stay Connected to the Internet** and **Enable Turning On PS5 from Network**.
- Turn off the Remote Play PIN, if you set one.

## Link it (about a minute)

1. In the vehicle: **Games → PlayStation** the first time, or later **Settings → Sources → Games → Add → PlayStation**.
2. **Sign in to PlayStation** on your phone: scan the QR code, then tap **Open PlayStation sign-in**. When Sony's page goes blank, copy its address and paste it back. TesFlix keeps the sign-in, to reach your PlayStation.
3. On the PS5: **Settings → System → Remote Play → Link Device**. In the vehicle, pick your console and type the 8-digit code.

The list on that page holds every console: one found at home is tagged **Needs a code**, and one on your PlayStation account is tagged **No code** and plays without linking. The page also offers the PlayStation Network sign-in.

Then **Games → PS Remote Play → Play**. A resting console wakes by itself.

## A PS5 away from the server (PlayStation Network)

**Settings → Sources → Games → PlayStation Network** signs a person in to their own PlayStation account. The PS5 consoles on that account with Remote Play on appear on **Games**, and are reached through PlayStation Network wherever they are, with no code. Starting takes up to a minute.

- Signing in here also gives the panel of a console linked at home the picture of the game last played.
- Friends sign in to their own account and play their own PS5.
- New, and not yet proven between two different networks.

## While playing

- **Menu:** hold **Create + Options**, or tap **•••**: the PS button, touch controller, stats, quality, picture in picture, and **Leave** (Stop streaming, Rest mode).
- **Picture:** up to 1080p at 60 fps; Settings → Playback → Games sets it. HEVC when the vehicle supports it, otherwise H.264.

## If something goes wrong

| You see | Try |
|---|---|
| "No PlayStation answered" or "couldn’t look for a PlayStation by itself" | Type the console’s address in the box and tap **Find** (PS5: Settings → Network → Connection Status → View Connection Status → IPv4 Address). Signed in already? A PS5 on your account is also offered through PlayStation Network, with no code. |
| A typed address finds nothing, with a reference | Whoever runs the server looks the reference up on the admin page (**Problems**): it says whether the server could reach that address. **Server → Network** there shows which home networks a search covers and how the container is connected; the same is in the container’s log. TesFlix looks on the networks of gaming PCs, of the device asking, of sources it reaches at home such as Plex, and its own. Set `PS_SCAN=192.168.1.0/24` on the container to add yours. |
| "isn't answering" | Turn on the two rest-mode settings above, or turn the console on. |
| "already in use" | Close Remote Play on the other device. |
| The game never appears; the vehicle's console shows WebSocket errors | Turn on **Websockets Support** for TesFlix's host in your reverse proxy (Nginx Proxy Manager → Proxy Host → Details). |
