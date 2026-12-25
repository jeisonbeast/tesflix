package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

// "Stream from": which of this PC's monitors Sunshine streams. A choice sets Sunshine's output_name
// (the monitor's own id) and has it make that monitor the main one during a stream, so games open
// there; Sunshine puts the layout back once the game is quit. What those settings held before the first choice
// is kept in pc.json, and Default (or uninstalling) puts exactly that back.
//
// The ids come from Sunshine's log: it lists the monitors once, as it starts. Which are connected
// now, and where they stand, comes from Windows (winmonitors.go). When Windows has one the log
// doesn't, Sunshine is restarted to list them again, never while a game is streaming.

// A monitor in Sunshine's list.
type sunDevice struct {
	ID       string `json:"device_id"`
	Display  string `json:"display_name"` // \\.\DISPLAY1; empty while Windows has it switched off
	Friendly string `json:"friendly_name"`
	Info     *struct {
		Origin struct {
			X int `json:"x"`
			Y int `json:"y"`
		} `json:"origin_point"`
		Primary    bool `json:"primary"`
		Resolution struct {
			W int `json:"width"`
			H int `json:"height"`
		} `json:"resolution"`
	} `json:"info"` // null while Windows has it switched off
}

// A monitor Windows shows a desktop on now.
type winMonitor struct {
	Display    string
	Friendly   string // empty for some built-in screens
	BuiltIn    bool
	X, Y, W, H int // turned as the monitor is: a portrait one is taller than wide
	Main       bool
}

// A monitor in the picker.
type Monitor struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Side string `json:"side,omitempty"` // tells two with the same name apart: left, right, top, bottom, or a number
	X    int    `json:"x"`
	Y    int    `json:"y"`
	W    int    `json:"w"`
	H    int    `json:"h"`
	Main bool   `json:"main,omitempty"`
	Off  bool   `json:"off,omitempty"` // connected, but switched off in Windows (Sunshine turns it on for a stream)
}

func (m Monitor) label() string {
	if m.Side == "" {
		return m.Name
	}
	return m.Name + " (" + m.Side + ")"
}

// ---- Sunshine's list ----

const devicesLine = "Currently available display devices:"

var errNoMonitors = errors.New("Sunshine isn’t listing this PC’s monitors. In Sunshine’s settings, set the log level to Info, then try again.")

// The last list of monitors in Sunshine's log (each start writes one).
func parseDevices(log string) ([]sunDevice, error) {
	i := strings.LastIndex(log, devicesLine)
	if i < 0 {
		return nil, errNoMonitors
	}
	rest := log[i+len(devicesLine):]
	j := strings.IndexByte(rest, '[')
	if j < 0 || strings.TrimSpace(rest[:j]) != "" {
		return nil, errNoMonitors
	}
	var all []sunDevice
	if err := json.NewDecoder(strings.NewReader(rest[j:])).Decode(&all); err != nil { // (reads the one array, whatever follows it)
		return nil, fmt.Errorf("%w (%v)", errNoMonitors, err)
	}
	out := all[:0]
	for _, d := range all {
		if d.ID != "" {
			out = append(out, d)
		}
	}
	return out, nil
}

// Sunshine's monitors with where Windows has them now. fresh is false when Windows has a monitor the
// list doesn't: Sunshine has to start again to know it.
func matchMonitors(devs []sunDevice, live []winMonitor) (list []Monitor, fresh bool) {
	fresh = true
	used := map[string]bool{}
	names := func(n string) (inLive, inDevs, on int) { // (on: of the listed ones, those Windows had on)
		for _, m := range live {
			if m.Friendly == n {
				inLive++
			}
		}
		for _, d := range devs {
			if d.Friendly == n {
				inDevs++
				if d.Info != nil {
					on++
				}
			}
		}
		return
	}
	for i, m := range live {
		nl, nd, on := names(m.Friendly)
		found := -1
		for k, d := range devs {
			if used[d.ID] || d.Friendly != m.Friendly {
				continue
			}
			// Alone with its name, it is that one wherever it stands. Of several alike, only one whose place is as listed:
			// Windows hands the DISPLAY numbers out again as monitors come and go, and one left alone takes the other's place,
			// so as many must be on as were listed on.
			if (nl == 1 && nd == 1) || (nl == on && d.Display == m.Display && samePlace(d, m)) {
				found = k
				break
			}
		}
		if found < 0 {
			fresh = false
			continue
		}
		used[devs[found].ID] = true
		name := m.Friendly
		if name == "" && m.BuiltIn {
			name = "Built-in screen"
		} else if name == "" {
			name = fmt.Sprintf("Monitor %d", i+1)
		}
		list = append(list, Monitor{ID: devs[found].ID, Name: name, X: m.X, Y: m.Y, W: m.W, H: m.H, Main: m.Main})
	}
	right := 0
	for _, m := range list {
		right = max(right, m.X+m.W)
	}
	for _, d := range devs { // the ones switched off in Windows stand to the right of the rest
		if d.Info != nil || used[d.ID] {
			continue
		}
		name := d.Friendly
		if name == "" {
			name = "Monitor"
		}
		list = append(list, Monitor{ID: d.ID, Name: name, X: right, W: 1920, H: 1080, Off: true})
		right += 1920
	}
	nameSides(list)
	return list, fresh
}

func samePlace(d sunDevice, m winMonitor) bool {
	if d.Info == nil {
		return false
	}
	w, h := d.Info.Resolution.W, d.Info.Resolution.H
	return d.Info.Origin.X == m.X && d.Info.Origin.Y == m.Y && ((w == m.W && h == m.H) || (w == m.H && h == m.W))
}

// Two alike are told apart by where they stand; three or more by number, from the left.
func nameSides(list []Monitor) {
	same := map[string][]int{}
	for i, m := range list {
		same[m.Name] = append(same[m.Name], i)
	}
	for _, at := range same {
		if len(at) < 2 {
			continue
		}
		sort.SliceStable(at, func(a, b int) bool {
			p, q := list[at[a]], list[at[b]]
			if p.X != q.X {
				return p.X < q.X
			}
			return p.Y < q.Y
		})
		if len(at) > 2 {
			for n, i := range at {
				list[i].Side = strconv.Itoa(n + 1)
			}
			continue
		}
		p, q := &list[at[0]], &list[at[1]]
		if p.X+p.W <= q.X || p.Y == q.Y {
			p.Side, q.Side = "left", "right"
		} else if p.Y < q.Y {
			p.Side, q.Side = "top", "bottom"
		} else {
			p.Side, q.Side = "bottom", "top"
		}
	}
}

// ---- Sunshine's settings ----

const (
	keyOutput  = "output_name"
	keyDisplay = "dd_configuration_option"
)

// Turning on keyDisplay would also turn these on (they start as "auto"): a stream would change the monitor's
// resolution, refresh rate and HDR. They stay off unless the owner set them.
var keysKeptOff = []string{"dd_resolution_option", "dd_refresh_rate_option", "dd_hdr_option"}

func displayKeys() []string { return append([]string{keyOutput, keyDisplay}, keysKeptOff...) }

type sunConfig map[string]any

// What the settings we change held, nil for one that wasn't there.
func displayWas(cfg sunConfig) map[string]*string {
	was := map[string]*string{}
	for _, k := range displayKeys() {
		if v, ok := cfg[k]; ok {
			s := fmt.Sprint(v)
			was[k] = &s
		} else {
			was[k] = nil
		}
	}
	return was
}

// The settings with this monitor chosen, or with id "" as they were before any choice (was). The rest are untouched.
func withMonitor(cfg sunConfig, id string, was map[string]*string) (out sunConfig, changed bool) {
	out = sunConfig{}
	for k, v := range cfg {
		out[k] = v
	}
	put := func(k string, v *string) {
		old, had := out[k]
		switch {
		case v == nil && had:
			delete(out, k)
			changed = true
		case v != nil && (!had || fmt.Sprint(old) != *v):
			out[k] = *v
			changed = true
		}
	}
	if id == "" {
		for k, v := range was {
			put(k, v)
		}
		return out, changed
	}
	primary, off := "ensure_primary", "disabled"
	put(keyOutput, &id)
	put(keyDisplay, &primary)
	for _, k := range keysKeptOff {
		if _, had := out[k]; !had {
			put(k, &off)
		}
	}
	return out, changed
}

// Sunshine's settings as they are in its file (the API adds three of its own, never to be written back).
func (c sunClient) config() (sunConfig, error) {
	cfg := sunConfig{}
	if err := c.do("GET", "/api/config", nil, &cfg); err != nil {
		return nil, err
	}
	for _, k := range []string{"status", "platform", "version"} {
		delete(cfg, k)
	}
	return cfg, nil
}

// Replaces the whole file: always give everything config() gave.
func (c sunClient) saveConfig(cfg sunConfig) error {
	var out struct {
		Status bool `json:"status"`
	}
	if err := c.do("POST", "/api/config", cfg, &out); err != nil {
		return err
	}
	if !out.Status {
		return errors.New("Sunshine didn’t save its settings")
	}
	return nil
}

// Sunshine's log, as text.
func (c sunClient) log() (string, error) { return c.text("/api/logs", 64<<20) }

// ---- Is a game streaming? ----

// Sunshine's public status, on this PC only. Its port is one below the web page's.
var sunshineStatus = "http://localhost:47989/serverinfo"

var (
	statusHTTP  = &http.Client{Timeout: 5 * time.Second}
	currentGame = regexp.MustCompile(`<currentgame>\s*(\d+)\s*</currentgame>`)
	errBusy     = errors.New("A game is still open. Quit it, then try again.")
	errHalf     = errors.New("Sunshine stopped partway. Choose again.") // (its settings could not be put back)
)

// Whether Sunshine is running a game or the desktop for someone: also while the stream itself is paused, when a
// restart would close the game. An answer that can't be read is an error, never "no".
func sunshineBusy() (bool, error) {
	resp, err := statusHTTP.Get(sunshineStatus)
	if err != nil {
		return false, fmt.Errorf("can’t tell whether a game is streaming: %w", err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	m := currentGame.FindSubmatch(b)
	if resp.StatusCode != 200 || m == nil {
		return false, errors.New("can’t tell whether a game is streaming")
	}
	return string(m[1]) != "0", nil
}

// ---- Choosing ----

// What choosing needs from Sunshine and Windows (the tests stand in for it).
type monitorSetup struct {
	config  func() (sunConfig, error)
	save    func(sunConfig) error
	busy    func() (bool, error)
	restart func() error // and wait until it answers
	keep    func(State) error
	file    func(map[string]*string) error // straight into Sunshine's file, for when it isn't answering
}

func (s monitorSetup) idle() error {
	if b, err := s.busy(); err != nil {
		return err
	} else if b {
		return errBusy
	}
	return nil
}

func liveSetup(c sunClient) monitorSetup {
	return monitorSetup{
		config: c.config, save: c.saveConfig, busy: sunshineBusy, keep: saveState, file: restoreConfFile,
		restart: func() error {
			if err := restartService(sunshineSvc); err != nil {
				return err
			}
			return c.waitReady(60 * time.Second)
		},
	}
}

// Have Sunshine stream this monitor ("" for as it was before any choice), and keep the choice in st. st changes only
// when Sunshine took it; the settings go back to what they were if it didn't.
func chooseMonitor(s monitorSetup, st *State, m Monitor) error {
	cfg, err := s.config()
	if err != nil {
		return err
	}
	was := st.MonitorWas
	if was == nil {
		if m.ID == "" {
			return nil // nothing was ever chosen
		}
		was = displayWas(cfg)
	}
	next, changed := withMonitor(cfg, m.ID, was)
	done := *st
	done.Monitor, done.MonitorName, done.MonitorSize, done.MonitorWas = m.ID, m.label(), [2]int{m.W, m.H}, was
	if m.ID == "" {
		done.Monitor, done.MonitorName, done.MonitorSize, done.MonitorWas = "", "", [2]int{}, nil
	}
	if !changed {
		if err := s.keep(done); err != nil {
			return err
		}
		*st = done
		return nil
	}
	if err := s.idle(); err != nil {
		return err
	}
	// What was there goes on disk first: stopped halfway, Default can still put it back.
	kept := *st
	kept.MonitorWas = was
	if err := s.keep(kept); err != nil {
		return err
	}
	undo := func(err error) error {
		if e := s.save(cfg); e != nil {
			if e2 := s.file(displayWas(cfg)); e2 != nil {
				logf("monitor: couldn't put Sunshine's settings back: %v; %v", e, e2)
				st.Monitor, st.MonitorName, st.MonitorSize, st.MonitorWas = "", "", [2]int{}, was // (cut short: halfway)
				if e := s.keep(*st); e != nil {
					logf("monitor: %v", e)
				}
				return fmt.Errorf("%w (%v)", errHalf, err)
			}
		}
		if e := s.keep(*st); e != nil {
			logf("monitor: %v", e)
		}
		return err
	}
	if err := s.save(next); err != nil {
		return undo(err)
	}
	if err := s.idle(); err != nil { // (a game started meanwhile: Sunshine hasn't read the new settings yet)
		return undo(err)
	}
	if err := s.restart(); err != nil {
		err = undo(err)
		if e := s.restart(); e != nil {
			logf("monitor: restart after putting the settings back: %v", e)
		}
		return err
	}
	if err := s.keep(done); err != nil {
		return err
	}
	*st = done
	return nil
}

// These settings, written straight into Sunshine's file while Sunshine isn't answering; it reads them when it next starts.
func restoreConfFile(was map[string]*string) error {
	path := filepath.Join(sunshineDir, "config", "sunshine.conf")
	b, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	var keep []string
	for _, line := range strings.Split(strings.ReplaceAll(string(b), "\r\n", "\n"), "\n") {
		if _, ours := was[strings.TrimSpace(strings.SplitN(line, "=", 2)[0])]; !ours {
			keep = append(keep, line)
		}
	}
	for len(keep) > 0 && strings.TrimSpace(keep[len(keep)-1]) == "" {
		keep = keep[:len(keep)-1]
	}
	for _, k := range displayKeys() {
		if v := was[k]; v != nil {
			keep = append(keep, k+" = "+*v)
		}
	}
	return os.WriteFile(path, []byte(strings.Join(keep, "\r\n")+"\r\n"), 0o644)
}
