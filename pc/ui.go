package main

import (
	_ "embed"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	webview2 "github.com/jchv/go-webview2"
	"golang.org/x/sys/windows"
)

//go:embed ui/index.html
var pageHTML string

// What the window shows. The page polls tcView() and redraws.
type Step struct {
	Label string `json:"label"`
	State string `json:"state"` // todo | now | done | fail
}

// One game in the chooser.
type Item struct {
	Key    string `json:"key"`
	Name   string `json:"name"`
	Art    string `json:"art"`
	Source string `json:"source"`
	Shown  bool   `json:"shown"`
}

type View struct {
	Screen  string   `json:"screen"`         // server | setup | login | code | linked | removed | error | choose | monitors
	Art     []string `json:"art"`            // cover art of your games, for the wall behind the page
	Shown   int      `json:"shown"`          // games shown in the car
	Total   int      `json:"total"`          // games found
	List    []Item   `json:"list,omitempty"` // the chooser (only while it's open)
	Steps   []Step   `json:"steps"`
	Code    string   `json:"code"`
	Expires int64    `json:"expires"`
	Server  string   `json:"server"`
	Games   int      `json:"games"`
	Error   string   `json:"error"`
	Busy    bool     `json:"busy"`
	From    FromLine `json:"from"`           // "Stream from" on the linked screen (pickmonitor.go)
	Pick    *Picker  `json:"pick,omitempty"` // its picker, while it is open
}

type app struct {
	mu    sync.Mutex
	view  View
	st    State
	games []Game         // last scan, hidden ones flagged
	login chan [2]string // Sunshine username/password typed in the window
	gone  bool           // the server says this PC was removed (removed.go)
	sun   sync.Mutex     // held while Sunshine is being changed: a monitor is never chosen (a restart) in the middle of a games sync
}

func (a *app) set(f func(v *View)) {
	a.mu.Lock()
	f(&a.view)
	a.mu.Unlock()
}

// Real cover addresses for the games (asks Steam about new ones, then remembers).
func (a *app) withArt(games []Game) []Game {
	a.mu.Lock()
	if a.st.Art == nil {
		a.st.Art = map[string]string{}
	}
	cache := map[string]string{}
	for k, v := range a.st.Art {
		cache[k] = v
	}
	a.mu.Unlock()
	if resolveArt(games, cache) {
		a.mu.Lock()
		a.st.Art = cache
		st := a.st
		a.mu.Unlock()
		_ = saveState(st)
	}
	return games
}

// Remember the latest games and update the counts and the wall's art.
func (a *app) setGames(all []Game) {
	var art []string
	shown, total := 0, 0
	for _, g := range all {
		if g.Source == "steam" || g.Source == "epic" {
			total++
			if !g.Hidden {
				shown++
			}
		}
		if g.Art != "" && !g.Hidden && len(art) < 40 {
			art = append(art, g.Art)
		}
	}
	a.mu.Lock()
	a.games = all
	a.view.Art, a.view.Shown, a.view.Total, a.view.Games = art, shown, total, shown
	a.mu.Unlock()
}

func (a *app) step(i int, state string) { a.set(func(v *View) { v.Steps[i].State = state }) }

func (a *app) fail(err error) {
	logf("error: %v", err)
	a.set(func(v *View) {
		v.Screen, v.Error, v.Busy = "error", friendly(err), false
		for i := range v.Steps {
			if v.Steps[i].State == "now" {
				v.Steps[i].State = "fail"
			}
		}
	})
}

func friendly(err error) string {
	switch {
	case errors.Is(err, errNoPairing):
		return "Your TesFlix server couldn’t reach this PC. Check they’re on the same home network."
	case errors.Is(err, errPairSlow):
		return "Your TesFlix server didn’t finish pairing with this PC. Try again."
	case errors.Is(err, errLogin):
		return "Sunshine didn’t accept that username and password."
	}
	return err.Error()
}

func runWindow() {
	if !isAdmin() { // setting up Sunshine and the driver needs admin: ask Windows, then carry on in that copy
		if err := relaunchAsAdmin(); err != nil {
			messageBox("TesFlix for PC needs administrator rights to set up this PC.", "TesFlix for PC", windows.MB_OK|windows.MB_ICONWARNING)
		}
		return
	}
	moveFromTesCast()
	a := &app{login: make(chan [2]string, 1)}
	a.st = loadState()
	if s := embeddedServer(); s != "" && a.st.Server == "" {
		a.st.Server = s
	}
	a.view = View{Server: strings.TrimPrefix(a.st.Server, "https://"), Steps: []Step{
		{"Controller driver", "todo"}, {"Streaming engine", "todo"}, {"Your games", "todo"}, {"Linking this PC", "todo"},
	}}
	go func() { // art for the wall straight away (a quick, read-only scan)
		g := a.withArt(scanGames())
		h := hiddenSet(a.st.Hidden)
		for i := range g {
			g[i].Hidden = h[g[i].Key]
		}
		a.mu.Lock()
		empty := a.games == nil
		a.mu.Unlock()
		if empty {
			a.setGames(g)
		}
	}()
	switch {
	case a.st.Server == "":
		a.view.Screen = "server"
	case a.st.PCID != "" && a.st.Paired:
		a.view.Screen = "linked"
		go func() {
			// Opened from a newer download: update the copy in Program Files (and the Start menu entry)
			// first, so the games sync after it finds it in place (retireTesCast).
			if err := installSelf(); err != nil {
				logf("update: %v", err)
			}
			a.resume()
		}()
	default:
		a.view.Screen = "setup"
		go a.setup()
	}

	winW, winH := windowSize()
	w := webview2.NewWithOptions(webview2.WebViewOptions{
		AutoFocus: true,
		DataPath:  filepath.Join(os.TempDir(), "TesFlixPC-webview"),
		WindowOptions: webview2.WindowOptions{
			Title: "TesFlix for PC", Width: uint(winW), Height: uint(winH), IconId: 1, Center: true,
		},
	})
	if w == nil {
		messageBox("This PC is missing Microsoft Edge WebView2, which this window needs.\nInstall it from microsoft.com/edge/webview2, then open TesFlix for PC again.", "TesFlix for PC", windows.MB_OK|windows.MB_ICONWARNING)
		return
	}
	defer w.Destroy()
	w.SetSize(winW, winH, webview2.HintFixed)
	darkTitleBar(uintptr(w.Window()))

	_ = w.Bind("tcView", func() View { a.mu.Lock(); defer a.mu.Unlock(); return a.view })
	_ = w.Bind("tcSetServer", func(addr string) {
		a.st.Server = cleanServer(addr)
		a.set(func(v *View) { v.Screen, v.Server = "setup", strings.TrimPrefix(a.st.Server, "https://") })
		go a.setup()
	})
	_ = w.Bind("tcLogin", func(user, pass string) {
		select {
		case a.login <- [2]string{user, pass}:
		default:
		}
	})
	_ = w.Bind("tcRetry", func() {
		a.set(func(v *View) {
			v.Error = ""
			for i := range v.Steps {
				if v.Steps[i].State == "fail" {
					v.Steps[i].State = "todo"
				}
			}
			v.Screen = "setup"
		})
		go a.setup()
	})
	_ = w.Bind("tcNewCode", func() { go a.newCode() })
	_ = w.Bind("tcCopy", func(s string) bool { return copyText(s) == nil })
	_ = w.Bind("tcRefresh", func() {
		go func() {
			if a.look() {
				a.refresh()
			}
		}()
	})
	_ = w.Bind("tcLinkAgain", func() { go a.linkAgain() })
	_ = w.Bind("tcChoose", func() { a.openChooser() })
	_ = w.Bind("tcSaveChoice", func(hidden []string) {
		a.st.Hidden = hidden
		_ = saveState(a.st)
		a.set(func(v *View) { v.Screen, v.List = a.home(), nil })
		go a.refresh()
	})
	_ = w.Bind("tcCancelChoice", func() { a.set(func(v *View) { v.Screen, v.List = a.home(), nil }) })
	_ = w.Bind("tcMonitors", func() { a.openMonitors() })
	_ = w.Bind("tcSaveMonitor", func(id string) { a.saveMonitor(id) })
	_ = w.Bind("tcCancelMonitors", func() { a.closeMonitors() })
	_ = w.Bind("tcOpenServer", func() { openURL(a.st.Server) })
	_ = w.Bind("tcClose", func() { w.Dispatch(func() { w.Terminate() }) })
	w.SetHtml(pageHTML)
	w.Run()
}

// First-time setup, one step at a time. Each step skips what's already done,
// so Try again picks up where it stopped.
func (a *app) setup() {
	a.set(func(v *View) { v.Busy = true })
	logf("setup: server %s", a.st.Server)

	a.step(0, "now")
	if err := installDriver(); err != nil {
		a.fail(err)
		return
	}
	a.step(0, "done")

	a.step(1, "now")
	fresh := false
	if !sunshineInstalled() {
		if err := installSunshine(); err != nil {
			a.fail(err)
			return
		}
		fresh = true
	}
	allowFirewall()
	restart := fresh
	if fixSunshineConfig() {
		logf("sunshine: removed leftovers from its config")
		restart = true
	}
	if a.st.SunUser == "" {
		if fresh || !sunshineHasLogin() {
			if err := setSunshineLogin(&a.st); err != nil {
				a.fail(err)
				return
			}
			restart = true
		} else if err := a.askLogin(); err != nil {
			a.fail(err)
			return
		}
		_ = saveState(a.st)
	}
	if restart { // pick up the config and the new login
		if err := restartService(sunshineSvc); err != nil {
			logf("restart sunshine: %v", err)
		}
	}
	c := sunClient{user: a.st.SunUser, pass: a.st.SunPass}
	if err := c.waitReady(90 * time.Second); err != nil {
		if errors.Is(err, errLogin) { // the saved login stopped working: ask again
			a.st.SunUser, a.st.SunPass = "", ""
			_ = saveState(a.st)
		}
		a.fail(err)
		return
	}
	a.step(1, "done")

	// Before the games: their commands in Sunshine run the copy in Program Files.
	if err := installSelf(); err != nil {
		logf("install: %v", err) // not fatal: the PC still works, it just won't refresh games by itself
	}

	a.step(2, "now")
	games, err := syncSunshineApps(c, hiddenSet(a.st.Hidden))
	if err != nil {
		a.fail(err)
		return
	}
	a.setGames(a.withArt(games))
	a.step(2, "done")

	a.step(3, "now")
	r, err := a.pairUp(func(pin string) error {
		if err := c.dropOldPairings(); err != nil {
			logf("sunshine: earlier pairings: %v", err)
		}
		return c.approvePairing(pin, 45*time.Second)
	})
	if err != nil {
		a.fail(err)
		return
	}
	_ = sendGames(a.st, shownGames(games))
	a.step(3, "done")
	a.set(func(v *View) { v.Screen, v.Code, v.Expires, v.Busy = "code", r.Code, r.Expires, false })
	a.waitForCar()
}

// Sunshine was already set up by someone: ask for its login once.
func (a *app) askLogin() error {
	a.set(func(v *View) { v.Screen, v.Busy = "login", false })
	for {
		creds := <-a.login
		a.set(func(v *View) { v.Busy = true })
		c := sunClient{user: creds[0], pass: creds[1]}
		err := c.waitReady(20 * time.Second)
		if err == nil {
			a.st.SunUser, a.st.SunPass = creds[0], creds[1]
			a.set(func(v *View) { v.Screen, v.Error = "setup", "" })
			return nil
		}
		if !errors.Is(err, errLogin) {
			return err
		}
		a.set(func(v *View) { v.Error, v.Busy = friendly(err), false })
	}
}

// Poll the server until a car types the code.
func (a *app) waitForCar() {
	for {
		time.Sleep(3 * time.Second)
		st, err := status(a.st)
		if errors.Is(err, errForgotten) {
			if a.stillForgotten() {
				a.forget()
				return
			}
			continue
		}
		if err != nil {
			continue
		}
		a.known()
		if st.Linked {
			a.st.Linked = true
			_ = saveState(a.st)
			a.set(func(v *View) { v.Screen = "linked" })
			go a.watch()
			a.lookAtMonitors(sunClient{user: a.st.SunUser, pass: a.st.SunPass})
			return
		}
		if st.Code != "" {
			a.set(func(v *View) { v.Code, v.Expires = st.Code, st.Expires })
		}
	}
}

// Opened again later: show where things stand and refresh the games.
func (a *app) resume() {
	st, err := status(a.st)
	if errors.Is(err, errForgotten) {
		a.removed(a.st.PCID, true)
		a.watch()
		return
	}
	if err == nil {
		a.known()
	}
	if err == nil && !st.Linked && !st.Paired { // (its pairing never finished: a code for it can't work)
		logf("this PC was never paired: %s", st.Error)
		a.forget()
		return
	}
	if err != nil || st.Linked {
		go a.watch()
	} else {
		a.set(func(v *View) { v.Screen, v.Code, v.Expires = "code", st.Code, st.Expires })
		if st.Code == "" {
			a.newCode()
		}
		go a.waitForCar()
	}
	a.refresh()
}

func (a *app) refresh() {
	a.set(func(v *View) { v.Busy = true })
	defer a.set(func(v *View) { v.Busy = false })
	a.sun.Lock()
	defer a.sun.Unlock()
	c := sunClient{user: a.st.SunUser, pass: a.st.SunPass}
	if err := c.waitReady(30 * time.Second); err != nil {
		logf("refresh: %v", err)
		return
	}
	a.lookAtMonitors(c)
	games, err := syncSunshineApps(c, hiddenSet(a.st.Hidden))
	if err != nil {
		logf("refresh: %v", err)
		return
	}
	a.setGames(a.withArt(games))
	_ = sendGames(a.st, shownGames(games))
}

func (a *app) newCode() {
	st, err := newCode(a.st)
	if errors.Is(err, errForgotten) {
		if a.stillForgotten() {
			a.forget()
		} else {
			a.newCode()
		}
		return
	}
	if err != nil {
		a.fail(err)
		return
	}
	a.known()
	a.set(func(v *View) { v.Screen, v.Code, v.Expires = "code", st.Code, st.Expires })
}

// The server said it doesn't know this PC (410). Believed only once it has said so for goneAfter
// with no good answer between (stillGone, kept in pc.json across runs); until then it is asked
// again every goneCheck. True: forget this PC. False: the server knows it after all.
func (a *app) stillForgotten() bool {
	for {
		a.mu.Lock()
		gone := stillGone(&a.st, time.Now())
		st := a.st
		a.mu.Unlock()
		_ = saveState(st)
		if gone {
			logf("the server hasn't known this PC since %s: starting over", time.UnixMilli(st.Gone).Format("2006-01-02 15:04:05"))
			return true
		}
		for { // (an answer that isn't one, the server out of reach, counts for neither)
			time.Sleep(goneCheck)
			_, err := status(st)
			if err == nil {
				a.known()
				return false
			}
			if errors.Is(err, errForgotten) {
				break
			}
		}
	}
}

// A good answer from the server: it knows this PC (a 410 before it counts for nothing now).
func (a *app) known() {
	a.mu.Lock()
	was := a.st.Gone
	a.st.Gone = 0
	st := a.st
	a.mu.Unlock()
	if was != 0 {
		_ = saveState(st)
	}
}

// The server forgot this PC (removed in the car): register again from scratch.
func (a *app) forget() {
	if a.drop() {
		go a.setup()
	}
}

// drop gives up this PC's id, and nothing else it keeps. False: it was given up already (another check got there first).
func (a *app) drop() bool {
	a.mu.Lock()
	if a.st.PCID == "" {
		a.mu.Unlock()
		return false
	}
	a.st.PCID, a.st.Secret, a.st.Paired, a.st.Linked, a.st.Gone = "", "", false, false, 0
	a.gone = false
	st := a.st
	a.mu.Unlock()
	_ = saveState(st)
	a.set(func(v *View) {
		v.Screen = "setup"
		for i := range v.Steps {
			v.Steps[i].State = "todo"
		}
	})
	return true
}

// The chooser: every game, tap to show or hide it in the car.
func (a *app) openChooser() {
	a.mu.Lock()
	defer a.mu.Unlock()
	var list []Item
	for _, g := range a.games {
		list = append(list, Item{Key: g.Key, Name: g.Name, Art: g.Art, Source: g.Source, Shown: !g.Hidden})
	}
	a.view.List = list
	a.view.Screen = "choose"
}
