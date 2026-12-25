package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// No code is shown until the server has finished pairing; a try that went wrong is made once more.
func TestPairUp(t *testing.T) {
	dataDir = t.TempDir()
	defer func() { dataDir = newDataDir }()
	lockDown = func(string) error { return nil }
	pairPoll, pairWait = 5*time.Millisecond, 200*time.Millisecond
	defer func() { pairPoll, pairWait = 500*time.Millisecond, 45*time.Second }()

	var regs, asked int
	var state func(reg, asked int) string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/register") {
			regs, asked = regs+1, 0
			fmt.Fprintf(w, `{"id":"pc%d","secret":"s","code":"C%d","pin":"000%d"}`, regs, regs, regs)
			return
		}
		asked++
		_, _ = w.Write([]byte(state(regs, asked)))
	}))
	defer srv.Close()

	pins := ""
	run := func(approve error, f func(reg, asked int) string) (*app, regReply, error) {
		regs, asked, pins, state = 0, 0, "", f
		a := &app{st: State{Server: srv.URL}}
		r, err := a.pairUp(func(pin string) error { pins += pin + " "; return approve })
		return a, r, err
	}

	a, r, err := run(nil, func(_, n int) string { return fmt.Sprintf(`{"paired":%v}`, n >= 4) })
	if err != nil || asked != 4 || regs != 1 || r.Code != "C1" || !loadState().Paired || a.st.PCID != "pc1" {
		t.Fatalf("a slow finish: %v, asked %d, registered %d, %+v", err, asked, regs, a.st)
	}
	a, r, err = run(nil, func(reg, _ int) string {
		if reg == 1 {
			return `{"paired":false,"error":"That PIN"}`
		}
		return `{"paired":true}`
	})
	if err != nil || r.Code != "C2" || a.st.PCID != "pc2" || pins != "0001 0002 " {
		t.Fatalf("a second try: %v, %+v, pins %s", err, r, pins)
	}
	if a, _, err = run(nil, func(int, int) string { return `{"paired":false,"error":"Why"}` }); err == nil || err.Error() != "Why" || regs != 2 || a.st.Paired {
		t.Fatalf("failed twice: %v, registered %d", err, regs)
	}
	if _, _, err = run(nil, func(int, int) string { return `{"paired":false}` }); !errors.Is(err, errPairSlow) {
		t.Fatalf("never finished: %v", err)
	}
	if _, _, err = run(errNoPairing, func(int, int) string { return `{"paired":false}` }); !errors.Is(err, errNoPairing) || regs != 1 {
		t.Fatalf("the server never reached this PC: %v, registered %d", err, regs)
	}
}

// Linking again takes TesFlix's earlier pairings out of Sunshine first, and leaves every other device.
func TestDropOldPairings(t *testing.T) {
	dataDir = t.TempDir()
	defer func() { dataDir = newDataDir }()
	lockDown = func(string) error { return nil }
	gone := ""
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "GET" && r.URL.Path == "/api/clients/list" {
			_, _ = w.Write([]byte(`{"status":true,"named_certs":[{"name":"TesFlix","uuid":"a","enabled":true},{"name":"Phone","uuid":"b","enabled":true},{"name":"TesCast","uuid":"c","enabled":true},{"name":"TesFlix","uuid":"d","enabled":false}]}`))
			return
		}
		var in struct {
			UUID string `json:"uuid"`
		}
		_ = json.NewDecoder(r.Body).Decode(&in)
		gone += r.Method + r.URL.Path + ":" + in.UUID + " "
		_, _ = w.Write([]byte(`{"status":true}`))
	}))
	defer srv.Close()
	if err := (sunClient{base: srv.URL}).dropOldPairings(); err != nil || gone != "POST/api/clients/unpair:a POST/api/clients/unpair:c POST/api/clients/unpair:d " {
		t.Fatalf("%v, %q", err, gone)
	}
}
