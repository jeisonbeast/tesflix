// TesFlix for PC: sets up a Windows gaming PC for TesFlix.
//
// Run it once (Windows asks to allow changes) and it:
//   - installs the controller driver (ViGEmBus) and Sunshine, the open-source
//     streaming engine, unless they're already there;
//   - adds your Steam and Epic games to Sunshine;
//   - registers this PC with your TesFlix server, which pairs with Sunshine,
//     and shows a code to type in the car.
//
// After that it stays out of the way: no service, nothing at sign-in. Opening
// it again refreshes the games list. It runs as a normal user and asks Windows
// for administrator rights only for setup and uninstall.
//
//	TesFlixPC.exe            the window (set up, or show this PC's status)
//	TesFlixPC.exe sync       refresh the games list (no window)
//	TesFlixPC.exe uninstall  remove TesFlix for PC (Sunshine stays)
package main

import (
	"os"
	"runtime"
)

const version = "0.1.2"

// The window (WebView2) must stay on the thread that created it: the webview
// posts its replies to that thread, and Go would otherwise move us between
// threads, losing replies and freezing the window.
func init() { runtime.LockOSThread() }

func main() {
	dataDir = pickDataDir(oldDataDir, newDataDir) // (the window moves it across: moveFromTesCast)
	if len(os.Args) > 1 {
		switch os.Args[1] {
		case "sync":
			if err := runSync(); err != nil {
				logf("sync: %v", err)
				os.Exit(1)
			}
			return
		case "uninstall":
			runUninstall()
			return
		case closeGameArg: // Sunshine runs this when a game is quit (closegame.go)
			if len(os.Args) > 2 {
				runCloseGame(os.Args[2])
			}
			return
		case watchGameArg: // Sunshine waits on this while a game is streamed (watchgame.go)
			if len(os.Args) > 2 {
				runWatchGame(os.Args[2])
			}
			return
		case watchBigArg:
			runWatchBigPicture()
			return
		}
	}
	runWindow()
}
