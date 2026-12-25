package main

import (
	"errors"
	"time"
)

var (
	pairPoll = 500 * time.Millisecond
	pairWait = 45 * time.Second
)

var errPairSlow = errors.New("the TesFlix server didn't finish pairing")

// pairUp registers this PC and pairs it with the server: Sunshine takes the PIN (approve), then the server
// finishes. Only then is there a code worth showing. Tried twice: Sunshine can still hold a request from an
// earlier try, which takes the PIN in place of this one.
func (a *app) pairUp(approve func(pin string) error) (regReply, error) {
	for try := 1; ; try++ {
		r, err := register(a.st)
		if err != nil {
			return r, err
		}
		a.mu.Lock()
		a.st.PCID, a.st.Secret, a.st.Paired, a.st.Linked = r.ID, r.Secret, false, false
		st := a.st
		a.mu.Unlock()
		_ = saveState(st)
		if err = approve(r.Pin); err == nil {
			err = waitPaired(st)
		}
		if err == nil {
			a.mu.Lock()
			a.st.Paired = true
			st = a.st
			a.mu.Unlock()
			_ = saveState(st)
			return r, nil
		}
		logf("pairing, try %d: %v", try, err)
		if try == 2 || errors.Is(err, errNoPairing) {
			return r, err
		}
	}
}

// waitPaired waits for the server to say the pairing is done, or why it isn't.
func waitPaired(s State) error {
	for end := time.Now().Add(pairWait); ; time.Sleep(pairPoll) {
		st, err := status(s)
		switch {
		case errors.Is(err, errForgotten):
			return err
		case err == nil && st.Paired:
			return nil
		case err == nil && st.Error != "":
			return errors.New(st.Error)
		case time.Now().After(end):
			return errPairSlow
		}
	}
}
