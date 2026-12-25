package main

import (
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

// A PC removed in TesFlix: said at once, nothing given up until Link again, and taken back if the server knows it after all.
func TestRemoved(t *testing.T) {
	dataDir = t.TempDir()
	defer func() { dataDir = newDataDir }()
	lockDown = func(string) error { return nil }
	lookEvery = 20 * time.Millisecond
	defer func() { lookEvery = 20 * time.Second }()

	var answer atomic.Int32
	answer.Store(410)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(int(answer.Load()))
		_, _ = w.Write([]byte(`{"paired":true,"linked":true}`))
	}))
	defer srv.Close()

	a := &app{st: State{Server: srv.URL, PCID: "pc1", Secret: "s1", Paired: true, Linked: true, Hidden: []string{"steam:1"}, Monitor: "m1", MonitorName: "TV"}}
	a.view.Screen, a.view.Steps = "linked", make([]Step, 4)
	screen := func() string { a.mu.Lock(); defer a.mu.Unlock(); return a.view.Screen }
	soon := func(want string) {
		t.Helper()
		for end := time.Now().Add(3 * time.Second); screen() != want; time.Sleep(5 * time.Millisecond) {
			if time.Now().After(end) {
				t.Fatalf("the window shows %q, not %q", screen(), want)
			}
		}
	}

	if a.look() || screen() != "removed" || a.st.PCID != "pc1" {
		t.Fatalf("one 410: %q, id %q", screen(), a.st.PCID)
	}
	answer.Store(502) // (out of reach says nothing either way)
	if !a.look() || screen() != "removed" {
		t.Fatal("an answer that isn't one changed the window")
	}

	// By itself, while the window is open: back once the server knows the PC, and removed again.
	answer.Store(200)
	ended := make(chan bool)
	go func() { a.watch(); close(ended) }()
	soon("linked")
	answer.Store(410)
	soon("removed")

	// The chooser stays open, and closing it shows what is so.
	a.set(func(v *View) { v.Screen = "choose" })
	a.look()
	if screen() != "choose" || a.home() != "removed" {
		t.Fatalf("the chooser was closed (%q), or it goes back to %q", screen(), a.home())
	}

	// Link again, when the server knows this PC after all: nothing is given up.
	a.set(func(v *View) { v.Screen = "removed" })
	answer.Store(200)
	a.linkAgain()
	if a.st.PCID != "pc1" || screen() != "linked" {
		t.Fatalf("linked again though the server knew it: id %q, %q", a.st.PCID, screen())
	}

	// Link again with the server out of reach: said, and nothing is given up.
	a.set(func(v *View) { v.Screen = "removed" })
	answer.Store(502)
	a.linkAgain()
	a.mu.Lock()
	said, busy := a.view.Error, a.view.Busy
	a.mu.Unlock()
	if said == "" || busy || a.st.PCID != "pc1" || screen() != "removed" {
		t.Fatalf("out of reach: said %q, busy %v, id %q, %q", said, busy, a.st.PCID, screen())
	}
	answer.Store(410)
	a.look()

	// Given up: only the link goes, and the watch of that PC ends.
	if !a.drop() || a.drop() {
		t.Fatal("given up not once")
	}
	if s := loadState(); s.PCID != "" || s.Secret != "" || s.Linked || s.Server != srv.URL || len(s.Hidden) != 1 || s.Monitor != "m1" || s.MonitorName != "TV" || a.gone {
		t.Fatalf("what is kept: %+v", s)
	}
	select {
	case <-ended:
	case <-time.After(3 * time.Second):
		t.Fatal("the watch goes on")
	}
}
