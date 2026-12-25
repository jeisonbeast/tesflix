package main

import (
	"fmt"
	"path/filepath"
	"strings"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// Ending the stream when the game is closed ON THE PC. Steam and Epic games (and Steam's Big
// Picture) start through their launchers, so Sunshine has nothing of its own to wait for: the
// game could be closed and the stream went on, showing the desktop at the stream's size until
// someone ended it from the car. So each of our apps in Sunshine, and Sunshine's own "Steam
// Big Picture", gets a command Sunshine DOES wait for: `TesFlixPC.exe watch-game <folder>` or
// `watch-bigpicture`. It waits for the game (or Big Picture's window) to appear, then for it
// to be gone for a while, and exits; Sunshine then ends the stream.
// If the game never appears it waits for ever, which is how it was before: nothing is ended
// on a guess. Sunshine ends the watcher itself when the stream is ended from the car.

const (
	watchGameArg = "watch-game"
	watchBigArg  = "watch-bigpicture"
	watchEvery   = 2 * time.Second
	watchGone    = 10 * time.Second // gone this long, it has closed (a launcher handing over to the game is a gap of a second or two)
)

// The command Sunshine waits on for a game installed in dir ("" if we don't know where).
func watchGameCmd(dir string) string {
	if !safeGameDir(dir) {
		return ""
	}
	return fmt.Sprintf(`"%s" %s "%s"`, installedExe(), watchGameArg, filepath.Clean(dir))
}
func watchBigCmd() string { return fmt.Sprintf(`"%s" %s`, installedExe(), watchBigArg) }

// Whether one of Sunshine's apps is ours to give a watcher to and doesn't have it yet:
// never one whose command someone has set to something else.
func needsWatch(a sunApp, want string) bool {
	if want == "" {
		return false
	}
	cmd := strings.TrimSpace(fmt.Sprint(a["cmd"]))
	if a["cmd"] == nil {
		cmd = ""
	}
	return cmd == "" || (mentionsUs(cmd) && cmd != want)
}

// Sunshine's own "Steam Big Picture": ours to change only as Sunshine made it (its command the
// plain launch, or none) or as we left it; anything else is someone's own and is left alone.
const bigPictureLaunch = "steam://open/bigpicture"

func isBigPictureLaunch(v any) bool {
	s, _ := v.(string)
	return strings.EqualFold(strings.TrimSpace(s), bigPictureLaunch)
}
func bigPictureNeedsWatch(a sunApp) bool {
	return isBigPictureLaunch(a["cmd"]) || needsWatch(a, watchBigCmd())
}

// Whether a command in Sunshine is one of our watchers (so uninstalling can take it out).
func isWatchCmd(v any) bool {
	s, _ := v.(string)
	return mentionsUs(s) && (strings.Contains(s, watchGameArg) || strings.Contains(s, watchBigArg))
}

// Returns once `there` has been true and then false for watchGone.
func watchUntilGone(there func() bool, sleep func(time.Duration)) {
	seen := false
	var goneFor time.Duration
	for {
		if there() {
			seen, goneFor = true, 0
		} else if seen {
			goneFor += watchEvery
			if goneFor >= watchGone {
				return
			}
		}
		sleep(watchEvery)
	}
}

func runWatchGame(dir string) {
	if !safeGameDir(dir) {
		logf("watch-game: refusing %q", dir)
		return
	}
	watchUntilGone(func() bool {
		procs := gameProcesses(dir)
		for _, h := range procs {
			windows.CloseHandle(h)
		}
		return len(procs) > 0
	}, time.Sleep)
	logf("watch-game: %s has closed; the stream ends", dir)
}

func runWatchBigPicture() {
	watchUntilGone(bigPictureOpen, time.Sleep)
	logf("watch-bigpicture: Big Picture has closed; the stream ends")
}

var (
	getWindowText   = windows.NewLazySystemDLL("user32.dll").NewProc("GetWindowTextW")
	isWindowVisible = windows.NewLazySystemDLL("user32.dll").NewProc("IsWindowVisible")
)

// Is Steam's Big Picture on screen? It is a visible top-level window of Steam's whose title says so.
func bigPictureOpen() bool {
	found := false
	cb := windows.NewCallback(func(h windows.HWND, _ uintptr) uintptr {
		if v, _, _ := isWindowVisible.Call(uintptr(h)); v == 0 {
			return 1
		}
		buf := make([]uint16, 256)
		n, _, _ := getWindowText.Call(uintptr(h), uintptr(unsafe.Pointer(&buf[0])), uintptr(len(buf)))
		if n > 0 && isBigPictureTitle(windows.UTF16ToString(buf[:n])) {
			found = true
			return 0
		}
		return 1
	})
	_ = windows.EnumWindows(cb, unsafe.Pointer(nil))
	return found
}
func isBigPictureTitle(t string) bool {
	t = strings.ToLower(t)
	return strings.Contains(t, "steam") && strings.Contains(t, "big picture")
}
