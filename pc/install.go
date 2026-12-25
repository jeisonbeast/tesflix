package main

import (
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

const (
	uninstallKey    = `SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\TesFlixPC`
	oldUninstallKey = `SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\TesCastPC`
	taskName        = `TesCast\Sync games` // (only taken off: see installSelf)
)

func installedExe() string { return filepath.Join(installDir, exeName) }

func startMenuLink() string { return startMenuEntry("TesFlix for PC.lnk") }

func startMenuEntry(name string) string {
	return filepath.Join(os.Getenv("ProgramData"), `Microsoft\Windows\Start Menu\Programs`, name)
}

// TesFlix for PC was TesCast for PC: its saved state moves across first (settleDataDir: it is
// never lost on the way). Nothing is logged before this, so no new folder is made beside the old.
func moveFromTesCast() {
	dir, note := settleDataDir(oldDataDir, newDataDir)
	dataDir = dir
	if note != "" {
		logf("%s", note)
	}
}

// TesCast for PC's .exe, Start menu entry, Settings → Apps entry and firewall rule, taken away once
// this .exe is in Program Files, whole, and nothing in Sunshine runs the old one (after a sync,
// with Sunshine's apps as they now are). Until then the old one stays: Sunshine's commands work.
func retireTesCast(apps []sunApp) {
	if _, err := os.Stat(oldInstallDir); err != nil {
		return // gone already (or never there)
	}
	self, _ := os.Executable()
	if !exeInPlace(installedExe(), self) || usesOldExe(apps) {
		return
	}
	_ = os.Remove(startMenuEntry("TesCast for PC.lnk"))
	_ = registry.DeleteKey(registry.LOCAL_MACHINE, oldUninstallKey)
	if loadState().SunUser != "" { // set up: the same firewall rule under the new name
		allowFirewall()
	}
	removeOldExe()
	logf("rename: removed TesCast for PC (Sunshine runs %s)", installedExe())
}

// The TesCast for PC copy in Program Files.
func removeOldExe() {
	if _, err := os.Stat(oldInstallDir); err != nil {
		return
	}
	if err := os.RemoveAll(oldInstallDir); err != nil {
		exe, _ := windows.UTF16PtrFromString(filepath.Join(oldInstallDir, oldExeName))
		dir, _ := windows.UTF16PtrFromString(oldInstallDir)
		_ = windows.MoveFileEx(exe, nil, windows.MOVEFILE_DELAY_UNTIL_REBOOT)
		_ = windows.MoveFileEx(dir, nil, windows.MOVEFILE_DELAY_UNTIL_REBOOT)
	}
}

// Copy this .exe to Program Files and register it with Windows: a Start menu
// entry and Settings → Apps (to uninstall). Nothing runs in the background or
// at sign-in: the games list refreshes whenever TesFlix for PC is opened.
func installSelf() error {
	self, err := os.Executable()
	if err != nil {
		return err
	}
	target := installedExe()
	if !strings.EqualFold(filepath.Clean(self), filepath.Clean(target)) {
		if err := os.MkdirAll(installDir, 0o755); err != nil {
			return err
		}
		if err := copyFile(self, target); err != nil {
			return err
		}
	}
	if err := createShortcut(startMenuLink(), target); err != nil {
		logf("start menu shortcut: %v", err)
	}

	k, _, err := registry.CreateKey(registry.LOCAL_MACHINE, uninstallKey, registry.ALL_ACCESS)
	if err == nil {
		_ = k.SetStringValue("DisplayName", "TesFlix for PC")
		_ = k.SetStringValue("DisplayVersion", version)
		_ = k.SetStringValue("Publisher", "TesFlix")
		_ = k.SetStringValue("DisplayIcon", target)
		_ = k.SetStringValue("InstallLocation", installDir)
		_ = k.SetStringValue("UninstallString", fmt.Sprintf(`"%s" uninstall`, target))
		_ = k.SetDWordValue("NoModify", 1)
		_ = k.SetDWordValue("NoRepair", 1)
		_ = k.SetDWordValue("EstimatedSize", 20*1024)
		k.Close()
	}
	// Earlier versions refreshed the games from a scheduled task at sign-in, as
	// SYSTEM. Antivirus software reads that as a program making itself persistent,
	// so it's gone: take it off PCs that still have it.
	_, _ = run("schtasks", "/Delete", "/F", "/TN", taskName)
	return nil
}

func copyFile(from, to string) error {
	in, err := os.Open(from)
	if err != nil {
		return err
	}
	defer in.Close()
	tmp := to + ".new"
	out, err := os.Create(tmp)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	out.Close()
	_ = os.Remove(to)
	return os.Rename(tmp, to)
}

// `TesFlixPC.exe sync`: refresh the games in Sunshine and tell the server.
func runSync() error {
	s := loadState()
	if s.SunUser == "" {
		return nil // not set up yet
	}
	c := sunClient{user: s.SunUser, pass: s.SunPass}
	if err := c.waitReady(2 * time.Minute); err != nil {
		return err
	}
	games, err := syncSunshineApps(c, hiddenSet(s.Hidden))
	if err != nil {
		return err
	}
	if s.Art == nil {
		s.Art = map[string]string{}
	}
	if resolveArt(games, s.Art) {
		_ = saveState(s)
	}
	if s.PCID != "" && s.Server != "" {
		return sendGames(s, shownGames(games))
	}
	return nil
}

// `TesFlixPC.exe uninstall` (Settings → Apps): remove our pieces. Sunshine and
// the controller driver stay; they have their own entries in Settings → Apps.
func runUninstall() {
	if !isAdmin() { // Settings → Apps starts us as you; removing needs admin
		if err := relaunchAsAdmin(); err != nil {
			messageBox("Removing TesFlix for PC needs administrator rights.", "TesFlix for PC", windows.MB_OK|windows.MB_ICONWARNING)
		}
		return
	}
	if messageBox("Remove TesFlix for PC?\n\nSunshine and the controller driver stay installed. Remove them in Settings → Apps if you don't need them.",
		"TesFlix for PC", windows.MB_OKCANCEL|windows.MB_ICONQUESTION) != 1 {
		return
	}
	s := loadState()
	if s.SunUser != "" { // take our games back out of Sunshine
		c := sunClient{user: s.SunUser, pass: s.SunPass}
		if s.MonitorWas != nil { // and its display settings as they were (monitors.go)
			was := s.MonitorWas
			err := chooseMonitor(liveSetup(c), &s, Monitor{})
			if errors.Is(err, errBusy) {
				messageBox(errBusy.Error(), "TesFlix for PC", windows.MB_OK|windows.MB_ICONWARNING)
				return
			}
			if err != nil { // it isn't answering, or is gone: in its file, for when it next starts
				logf("uninstall: %v", err)
				if err := restoreConfFile(was); err != nil {
					logf("uninstall: %v", err)
				}
			}
		}
		if apps, err := c.apps(); err == nil {
			for i := len(apps) - 1; i >= 0; i-- {
				if keyOf(apps[i]) != "" {
					_ = c.deleteApp(i)
				} else if isWatchCmd(apps[i]["cmd"]) { // (Sunshine's own Big Picture: put back as Sunshine made it)
					apps[i]["cmd"] = bigPictureLaunch
					delete(apps[i], "detached")
					_ = c.saveApp(i, apps[i])
				}
			}
		}
	}
	if s.PCID != "" && s.Server != "" {
		_ = srvCall(s, "POST", "/api/pc/remove", map[string]any{}, nil)
	}
	_, _ = run("schtasks", "/Delete", "/F", "/TN", taskName)
	_, _ = run("netsh", "advfirewall", "firewall", "delete", "rule", "name="+firewallRule)
	_, _ = run("netsh", "advfirewall", "firewall", "delete", "rule", "name="+oldFirewallRule)
	_ = os.Remove(startMenuLink())
	_ = os.Remove(startMenuEntry("TesCast for PC.lnk"))
	_ = registry.DeleteKey(registry.LOCAL_MACHINE, uninstallKey)
	_ = registry.DeleteKey(registry.LOCAL_MACHINE, oldUninstallKey)
	_ = os.RemoveAll(newDataDir)
	_ = os.RemoveAll(oldDataDir)
	removeOldExe()
	// The running .exe can't delete itself: Windows removes it, then the folder,
	// at the next restart (the standard way for an uninstaller).
	exe, _ := windows.UTF16PtrFromString(installedExe())
	dir, _ := windows.UTF16PtrFromString(installDir)
	_ = windows.MoveFileEx(exe, nil, windows.MOVEFILE_DELAY_UNTIL_REBOOT)
	_ = windows.MoveFileEx(dir, nil, windows.MOVEFILE_DELAY_UNTIL_REBOOT)
	messageBox("TesFlix for PC is removed. Its last file goes at the next restart.", "TesFlix for PC", windows.MB_OK|windows.MB_ICONINFORMATION)
}
