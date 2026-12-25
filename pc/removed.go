package main

import (
	"errors"
	"time"
)

// A linked PC that is removed in TesFlix: the server answers 410 from then on. The window says so at
// once, and changes nothing by itself: this PC's id is only given up when Link again is pressed. A server
// that says it only for a while (gone back to an older version, restored from a backup) puts the window
// back to "In your vehicle" with its next good answer.

var lookEvery = 20 * time.Second

// The screen to go back to from the chooser and the monitor picker. (Called with mu held.)
func (a *app) home() string {
	if a.gone {
		return "removed"
	}
	return "linked"
}

// removed notes what the server said of the PC with this id. The chooser and the picker are left open: closing them shows it.
func (a *app) removed(id string, gone bool) {
	a.set(func(v *View) {
		if a.st.PCID != id { // (linked again meanwhile)
			return
		}
		a.gone = gone
		if v.Screen == "linked" || v.Screen == "removed" {
			v.Error = ""
			v.Screen = a.home()
		}
	})
}

// look asks the server whether it still has this PC. False: it was removed. (Out of reach says nothing either way.)
func (a *app) look() bool {
	a.mu.Lock()
	st := a.st
	a.mu.Unlock()
	_, err := status(st)
	return a.heard(st, err)
}

// heard takes in the server's answer about this PC. False: it was removed.
func (a *app) heard(st State, err error) bool {
	if errors.Is(err, errForgotten) {
		a.removed(st.PCID, true)
		return false
	}
	if err == nil {
		a.known()
		a.removed(st.PCID, false)
	}
	return true
}

// watch looks every lookEvery while the window is open, until this PC's id is given up.
func (a *app) watch() {
	a.mu.Lock()
	id := a.st.PCID
	a.mu.Unlock()
	for {
		time.Sleep(lookEvery)
		a.mu.Lock()
		same := a.st.PCID == id
		a.mu.Unlock()
		if !same {
			return
		}
		a.look()
	}
}

// Link again: a new code straight away. The hidden games and the chosen monitor stay (forget keeps them).
func (a *app) linkAgain() {
	a.set(func(v *View) { v.Busy, v.Error = true, "" })
	a.mu.Lock()
	st := a.st
	a.mu.Unlock()
	_, err := status(st) // (it may know this PC again by now)
	a.heard(st, err)
	a.set(func(v *View) {
		v.Busy = false
		if err != nil && !errors.Is(err, errForgotten) {
			v.Error = "Couldn’t reach your TesFlix server. Check this PC’s connection, then try again."
		}
	})
	if errors.Is(err, errForgotten) {
		a.forget()
	}
}
