package main

import (
	"errors"
	"fmt"
	"time"
)

// The "Stream from" line and its picker in the window (the choosing itself: monitors.go).

// The line on the linked screen: shown with more than one monitor, or once one was chosen.
type FromLine struct {
	Show    bool   `json:"show"`
	Name    string `json:"name"` // "" = Default
	Missing bool   `json:"missing"`
	Before  bool   `json:"before,omitempty"` // as in Picker
}

type Picker struct {
	Phase   string    `json:"phase"` // load | pick | saving | saved
	List    []Monitor `json:"list"`
	Saved   string    `json:"saved"`             // the choice Sunshine has now
	Missing string    `json:"missing,omitempty"` // the chosen one's name, when it isn't connected
	GoneW   int       `json:"goneW,omitempty"`   // …and its size
	GoneH   int       `json:"goneH,omitempty"`
	Before  bool      `json:"before,omitempty"` // Default goes back to a monitor set in Sunshine before TesFlix, not the main one
	Name    string    `json:"name,omitempty"`   // what was just saved
	Msg     string    `json:"msg,omitempty"`
	Kind    string    `json:"kind,omitempty"` // warn | bad
	Try     string    `json:"try,omitempty"`  // the choice that didn't go through
}

// Sunshine's monitors as they stand now. With `refresh`, Sunshine is restarted once if it doesn't know one of them and
// nothing is streaming. fresh is false when it still doesn't: one that isn't listed may be connected all the same.
func readMonitors(c sunClient, refresh bool) (list []Monitor, fresh bool, err error) {
	read := func() ([]Monitor, bool, error) {
		log, err := c.log()
		if err != nil {
			return nil, false, err
		}
		devs, err := parseDevices(log)
		if err != nil {
			return nil, false, err
		}
		live, err := liveMonitors()
		if err != nil {
			return nil, false, err
		}
		list, fresh := matchMonitors(devs, live)
		return list, fresh, nil
	}
	list, fresh, err = read()
	if err != nil || fresh || !refresh {
		return list, fresh, err
	}
	s := liveSetup(c)
	if err := s.idle(); err != nil {
		logf("monitors: Sunshine doesn't know one of them yet (%v)", err)
		return list, false, nil
	}
	logf("monitors: restarting Sunshine to list one it doesn't know yet")
	if err := s.restart(); err != nil {
		return list, false, err
	}
	return read()
}

// A choice that was cut short (the PC lost power): nothing is marked as chosen, so Default can be saved too.
const halfway = "?"

func find(list []Monitor, id string) (Monitor, bool) {
	for _, m := range list {
		if m.ID == id {
			return m, true
		}
	}
	return Monitor{}, false
}

func fromLine(st State, list []Monitor, fresh bool) FromLine {
	f := FromLine{Show: len(list) > 1 || st.Monitor != "", Name: st.MonitorName}
	if st.Monitor != "" {
		if m, ok := find(list, st.Monitor); ok {
			f.Name = m.label()
		} else {
			f.Missing = fresh
		}
	}
	return f
}

func (a *app) state() State { a.mu.Lock(); defer a.mu.Unlock(); return a.st }

// The line, from what Sunshine and Windows say now. Nothing is changed or restarted for it.
func (a *app) lookAtMonitors(c sunClient) {
	list, fresh, err := readMonitors(c, false)
	st := a.state()
	if err != nil {
		logf("monitors: %v", err)
		live, _ := liveMonitors()
		a.set(func(v *View) { v.From = FromLine{Show: len(live) > 1 || st.Monitor != "", Name: st.MonitorName} })
		return
	}
	f := fromLine(st, list, fresh)
	f.Before = setBefore(c, st)
	a.set(func(v *View) { v.From = f })
}

// Whether the owner had Sunshine on a monitor of their own before any choice here: what Default goes back to.
func setBefore(c sunClient, st State) bool {
	was := st.MonitorWas
	if was == nil {
		cfg, err := c.config()
		if err != nil {
			return false
		}
		was = displayWas(cfg)
	}
	return was[keyOutput] != nil && *was[keyOutput] != ""
}

func (a *app) openMonitors() {
	st := a.state()
	a.set(func(v *View) { v.Screen, v.Pick = "monitors", &Picker{Phase: "load", Saved: st.Monitor} })
	go a.loadMonitors()
}

func (a *app) loadMonitors() {
	a.sun.Lock()
	defer a.sun.Unlock()
	st := a.state()
	c := sunClient{user: st.SunUser, pass: st.SunPass}
	if st.Monitor == "" && st.MonitorWas != nil {
		st.Monitor = halfway
	} else if st.Monitor != "" {
		// (Changed in Sunshine itself, or Sunshine installed anew: the choice isn't what it streams, and can be saved again.)
		if cfg, err := c.config(); err == nil && fmt.Sprint(cfg[keyOutput]) != st.Monitor {
			st.Monitor = halfway
		}
	}
	p := Picker{Phase: "pick", Saved: st.Monitor, Before: setBefore(c, st)}
	list, fresh, err := readMonitors(c, true)
	p.List = list
	if err != nil {
		logf("monitors: %v", err)
		p.Msg, p.Kind = sentence(err), "bad"
	} else if _, ok := find(list, st.Monitor); fresh && st.Monitor != "" && st.Monitor != halfway && !ok {
		p.Missing, p.GoneW, p.GoneH = st.MonitorName, st.MonitorSize[0], st.MonitorSize[1]
	}
	a.set(func(v *View) {
		if err == nil {
			v.From = fromLine(a.st, list, fresh)
			v.From.Before = p.Before
		}
		if v.Screen == "monitors" { // (closed meanwhile: it stays closed)
			v.Pick = &p
		}
	})
}

func (a *app) saveMonitor(id string) {
	a.mu.Lock()
	if a.view.Screen != "monitors" || a.view.Pick == nil || a.view.Pick.Phase != "pick" {
		a.mu.Unlock()
		return
	}
	was := *a.view.Pick
	m, ok := find(was.List, id)
	if id != "" && !ok {
		a.mu.Unlock()
		return
	}
	saving := was
	saving.Phase, saving.Msg, saving.Kind = "saving", "", ""
	a.view.Pick = &saving
	a.mu.Unlock()

	go func() {
		a.sun.Lock() // (after a refresh of the games that is still going)
		st := a.state()
		s := liveSetup(sunClient{user: st.SunUser, pass: st.SunPass})
		s.keep = a.keepMonitor
		err := chooseMonitor(s, &st, m)
		a.sun.Unlock()
		if err != nil {
			logf("monitor: %v", err)
			p := was
			p.Try = id
			p.Msg, p.Kind = "Sunshine didn’t accept the change. Nothing was changed.", "bad"
			if errors.Is(err, errBusy) {
				p.Msg, p.Kind = sentence(err), "warn"
			} else if errors.Is(err, errHalf) {
				p.Saved, p.Msg = halfway, sentence(err)
			}
			a.set(func(v *View) { v.Pick = &p })
			return
		}
		logf("monitor: streaming from %s", orDefault(st.MonitorName))
		done := saving
		done.Phase, done.Saved, done.Name = "saved", id, st.MonitorName
		f := fromLine(st, was.List, true)
		f.Before = was.Before
		a.set(func(v *View) { v.Pick, v.From = &done, f })
		time.Sleep(1400 * time.Millisecond) // (the green check)
		a.set(func(v *View) {
			if v.Pick == &done {
				v.Screen, v.Pick = a.home(), nil
			}
		})
	}()
}

// Only the monitor's fields, into the state everything else here saves too: a save from elsewhere during the restart
// carries them along, and this one loses nothing of theirs.
func (a *app) keepMonitor(st State) error {
	a.mu.Lock()
	a.st.Monitor, a.st.MonitorName, a.st.MonitorSize, a.st.MonitorWas = st.Monitor, st.MonitorName, st.MonitorSize, st.MonitorWas
	now := a.st
	a.mu.Unlock()
	return saveState(now)
}

func (a *app) closeMonitors() {
	a.set(func(v *View) {
		if v.Pick != nil && (v.Pick.Phase == "saving" || v.Pick.Phase == "saved") {
			return
		}
		v.Screen, v.Pick = a.home(), nil
	})
}

func orDefault(name string) string {
	if name == "" {
		return "the default"
	}
	return name
}

// An error for the window: ours read as sentences already, any other gets a plain one (it is in the log).
func sentence(err error) string {
	for _, e := range []error{errNoMonitors, errBusy, errHalf} {
		if errors.Is(err, e) {
			return e.Error()
		}
	}
	if errors.Is(err, errLogin) {
		return friendly(err)
	}
	return "Sunshine didn’t answer. Try again in a moment."
}
