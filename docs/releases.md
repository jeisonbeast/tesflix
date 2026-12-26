# Releases of this copy

This copy is [jeisonbeast/tesflix](https://github.com/jeisonbeast/tesflix), built on [TesFlix/tesflix](https://github.com/TesFlix/tesflix).
Each release is named for the TesFlix version it is built on, then its own number: `v1.5.2-jeison.6` is this copy's
release 6, built on TesFlix 1.5.2. The number only goes up. Settings → About and the foot of the admin page say which
release is running.

Every release has an image of its own, so a server can stay on one or go back to it:

```
ghcr.io/jeisonbeast/tesflix:1.5.2-jeison.6
```

`ghcr.io/jeisonbeast/tesflix:latest` is always the newest build of `main`.

To publish a release: write it at the top of the list below, raise `RELEASE` in `lib/admin.js` to its number, push,
then run **Actions → release → Run workflow** on GitHub. It makes the tag, the release page and the image for every
release here that GitHub doesn't have yet (`node tools/publish-releases.mjs` shows what it would do).

## Release 6 · v1.5.2-jeison.6

Built on TesFlix 1.5.2.

New
- Everything in TesFlix 1.5.1 and 1.5.2 (16 changes from the original), with all of this copy's features kept.
- Player: Auto quality goes up without stopping the video, and three minutes are loaded ahead.
- Streaming services: the player closes when a title ends, and live games play as live.
- Games: the menu is a bar along the bottom that works with a controller, and game quality can be set by hand.
- Sessions in the admin page says why a video stopped.

Fixed (from TesFlix)
- Live titles recover after a reconnect.
- A still scene no longer pauses a recorded service.
- Fewer stalls on a weak connection.

## Release 5 · v1.5.0-jeison.5

Built on TesFlix 1.5.0.

New
- Everything in TesFlix 1.3.0 to 1.5.0 (113 changes from the original), with all of this copy's features kept.
- Limits: a person's best picture can now be 2160p or 1440p as well as 1080p, 720p, 480p and 360p.
- Settings → About and the admin page say which release of this copy is running, with a link to these notes.

Changed
- Best picture left unset now means no limit, as it does in TesFlix 1.5.0 (1.2.0 held everyone to 1080p). To keep
  guests at 1080p, set Best picture under Access → Limits → Everyone.

## Release 4 · v1.2.0-jeison.4

Built on TesFlix 1.2.0.

New
- Requests: a guest who searches for something the server doesn't have can ask for it. The owner approves or declines
  in Access → Requests; with Overseerr connected, an approved request goes straight to it.
- Backup and restore: one file holds the settings, people, invites, limits, branding and everyone's watch history. It
  can be locked with a password, and is checked before anything is restored.
- Staying current: each day the changes TesFlix itself has released are merged in, tested and published. A change that
  doesn't fit is left out and reported instead.

## Release 3 · v1.2.0-jeison.3

Built on TesFlix 1.2.0.

New
- Plex for guests: the owner signs a Plex account in once, picks the libraries, and everyone invited who isn't on that
  Plex server can watch through it.
- Each guest has a watch history of their own: what they finished, where they left off and their Continue Watching.
  Nothing is shared between guests or with the owner.
- People who already have the Plex server shared with them see their own Plex, as before.

Fixed
- A guest's Continue Watching could come out in the wrong order when two things were watched within the same second,
  which also stopped the image from building.

## Release 2 · v1.2.0-jeison.2

Built on TesFlix 1.2.0.

New
- Limits for everyone or for one person: videos at once, best picture, data a month.
- Live TV for chosen people, and for chosen channel groups only.
- Branding from the admin page: the server's own name, colour and logo, on the sign-in screen, the app and the invite
  emails.
- Settings → About says "Custom Version By Jeison" and links to this repository.

## Release 1 · v1.2.0-jeison.1

Built on TesFlix 1.2.0.

New
- Who may sign in: anyone on the Plex server, invited people only (private), or anyone with a Plex account.
- Auto-approve: new people can be let in without waiting for the owner.
- Invites by email: a mail server (SMTP) set in the admin page, a test message, and invite links that last 14 days and
  work once.
- Live TV for everyone: the owner's Live TV lists shared with all people from the admin page.
- Images are published to `ghcr.io/jeisonbeast/tesflix`, and the app's update check looks there.
