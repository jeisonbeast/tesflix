package main

import (
	"bytes"
	"cmp"
	"crypto/rand"
	"crypto/tls"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

// Sunshine, the open-source streaming engine TesFlix talks to.
// Pinned release; the installer is checked against its SHA-256 before it runs.
const (
	sunshineMSI    = "https://github.com/SunshineStream/Sunshine/releases/download/v2026.914.233613/Sunshine-Windows-AMD64-installer.msi"
	sunshineSHA    = "1d7fed8beecd5889dc7ff14cf9f42d6d38f37c3066c13c6c2a5f4e91847e0ccf"
	sunshineSvc    = "SunshineService"
	vigemInstaller = "https://github.com/nefarius/ViGEmBus/releases/download/v1.22.0/ViGEmBus_1.22.0_x64_x86_arm64.exe"
	vigemSHA       = "89220a7865076b342892f98865f3499fb7c4cfd673159e89d352c360fd014c6a"
	sunshineAPI    = "https://localhost:47990"
	pairName       = "TesFlix" // the device name the TesFlix server pairs with
	oldPairName    = "TesCast" // (before the rename)
)

var sunshineDir = filepath.Join(os.Getenv("ProgramFiles"), "Sunshine")

func sunshineInstalled() bool {
	_, err := os.Stat(filepath.Join(sunshineDir, "sunshine.exe"))
	return err == nil
}

// Whether Sunshine already has a web login (someone set it up before us).
func sunshineHasLogin() bool {
	b, err := os.ReadFile(filepath.Join(sunshineDir, "config", "sunshine_state.json"))
	if err != nil {
		return false
	}
	var st struct {
		Username string `json:"username"`
	}
	_ = json.Unmarshal(b, &st)
	return st.Username != ""
}

func installSunshine() error {
	path, err := download(sunshineMSI, sunshineSHA)
	if err != nil {
		return err
	}
	defer os.RemoveAll(filepath.Dir(path))
	if out, err := run("msiexec", "/i", path, "/qn", "/norestart"); err != nil {
		return fmt.Errorf("Sunshine setup failed: %v %s", err, out)
	}
	if !sunshineInstalled() {
		return errors.New("Sunshine didn't install")
	}
	return nil
}

func installDriver() error {
	if serviceExists("ViGEmBus") {
		return nil
	}
	path, err := download(vigemInstaller, vigemSHA)
	if err != nil {
		return err
	}
	defer os.RemoveAll(filepath.Dir(path))
	if out, err := run(path, "/exenoui", "/qn", "/norestart"); err != nil && !serviceExists("ViGEmBus") {
		return fmt.Errorf("controller driver setup failed: %v %s", err, out)
	}
	return nil
}

// Give a fresh Sunshine a random login that only this app knows.
func setSunshineLogin(s *State) error {
	user := "tesflix"
	b := make([]byte, 18)
	_, _ = rand.Read(b)
	pass := hex.EncodeToString(b)
	c := command(filepath.Join(sunshineDir, "sunshine.exe"), "--creds", user, pass)
	c.Dir = sunshineDir
	if out, err := c.CombinedOutput(); err != nil {
		return fmt.Errorf("couldn't set Sunshine's login: %v %s", err, out)
	}
	s.SunUser, s.SunPass = user, pass
	return nil
}

// Leftovers from other apps can stop TesFlix reaching Sunshine. Fix only what
// gets in the way: Sunshine listening to this PC alone (bind_address), and prep
// commands or apps that run a program no longer on this PC (left behind when
// another streaming app was uninstalled; Sunshine fails the stream on them).
// Returns true if anything changed (Sunshine needs a restart).
func fixSunshineConfig() bool {
	changed := false
	confPath := filepath.Join(sunshineDir, "config", "sunshine.conf")
	if b, err := os.ReadFile(confPath); err == nil {
		var keep []string
		dirty := false
		for _, line := range strings.Split(strings.ReplaceAll(string(b), "\r\n", "\n"), "\n") {
			k := strings.TrimSpace(strings.SplitN(line, "=", 2)[0])
			v := ""
			if p := strings.SplitN(line, "=", 2); len(p) == 2 {
				v = strings.TrimSpace(p[1])
			}
			switch {
			case k == "bind_address" && (strings.HasPrefix(v, "127.") || v == "::1" || v == "localhost"):
				dirty = true
				continue
			case k == "global_prep_cmd":
				var cmds []any
				if json.Unmarshal([]byte(v), &cmds) != nil {
					// Not valid JSON (unescaped backslashes): drop the line if it runs a missing program.
					if runsMissingProgram(strings.ReplaceAll(v, `\\`, `\`)) {
						dirty = true
						continue
					}
					break
				}
				var ok []any
				for _, c := range cmds {
					if !runsMissingProgram(c) {
						ok = append(ok, c)
					}
				}
				if len(ok) == len(cmds) {
					break
				}
				dirty = true
				if len(ok) == 0 {
					continue
				}
				out, _ := json.Marshal(ok)
				line = "global_prep_cmd = " + string(out)
			}
			keep = append(keep, line)
		}
		if dirty {
			_ = os.WriteFile(confPath, []byte(strings.Join(keep, "\r\n")), 0o644)
			changed = true
		}
	}
	appsPath := filepath.Join(sunshineDir, "config", "apps.json")
	if b, err := os.ReadFile(appsPath); err == nil {
		var file map[string]any
		if json.Unmarshal(b, &file) == nil {
			if apps, ok := file["apps"].([]any); ok {
				var keep []any
				for _, a := range apps {
					if !runsMissingProgram(a) {
						keep = append(keep, a)
					}
				}
				if len(keep) != len(apps) {
					file["apps"] = keep
					if out, err := json.MarshalIndent(file, "", "    "); err == nil && os.WriteFile(appsPath, out, 0o644) == nil {
						changed = true
					}
				}
			}
		}
	}
	return changed
}

// Does this Sunshine app or command (decoded JSON) run a program by its full path
// that isn't on this PC? Commands without a full path (notepad.exe, steam://) count as fine.
var exePath = regexp.MustCompile(`(?i)[a-z]:\\[^"*?<>|\r\n]*?\.exe\b`)

func runsMissingProgram(v any) bool {
	switch x := v.(type) {
	case string:
		for _, p := range exePath.FindAllString(x, -1) {
			if _, err := os.Stat(p); err != nil {
				return true
			}
		}
	case []any:
		for _, y := range x {
			if runsMissingProgram(y) {
				return true
			}
		}
	case map[string]any:
		for _, y := range x {
			if runsMissingProgram(y) {
				return true
			}
		}
	}
	return false
}

const (
	firewallRule    = "TesFlix: Sunshine"
	oldFirewallRule = "TesCast: Sunshine" // (before the rename)
)

// Allow the TesFlix server (on this network) to reach Sunshine.
func allowFirewall() {
	exe := filepath.Join(sunshineDir, "sunshine.exe")
	_, _ = run("netsh", "advfirewall", "firewall", "delete", "rule", "name="+oldFirewallRule)
	_, _ = run("netsh", "advfirewall", "firewall", "delete", "rule", "name="+firewallRule)
	_, _ = run("netsh", "advfirewall", "firewall", "add", "rule", "name="+firewallRule, "dir=in", "action=allow",
		"program="+exe, "enable=yes", "remoteip=localsubnet", "profile=any")
}

// ---- Sunshine's web API (on this PC only) ----

type sunClient struct {
	user, pass string
	base       string // its address (the tests' own; empty = sunshineAPI)
}

var sunHTTP = &http.Client{
	Timeout: 90 * time.Second, // POST /api/pin waits for the pairing handshake
	Transport: &http.Transport{
		// Sunshine's web UI uses its own self-signed certificate; we only ever talk to localhost.
		TLSClientConfig: &tls.Config{InsecureSkipVerify: true},
	},
}

func (c sunClient) do(method, path string, body any, out any) error {
	data, err := c.send(method, path, body, 8<<20)
	if err == nil && out != nil {
		return json.Unmarshal(data, out)
	}
	return err
}

// An answer that is plain text (its log).
func (c sunClient) text(path string, most int64) (string, error) {
	b, err := c.send("GET", path, nil, most)
	return string(b), err
}

func (c sunClient) send(method, path string, body any, most int64) ([]byte, error) {
	var rd io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = bytes.NewReader(b)
	}
	req, err := http.NewRequest(method, cmp.Or(c.base, sunshineAPI)+path, rd)
	if err != nil {
		return nil, err
	}
	req.SetBasicAuth(c.user, c.pass)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := sunHTTP.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(resp.Body, most))
	if resp.StatusCode == 401 {
		return nil, errLogin
	}
	if resp.StatusCode != 200 {
		return nil, fmt.Errorf("Sunshine said %d: %s", resp.StatusCode, strings.TrimSpace(string(data)))
	}
	return data, nil
}

var errLogin = errors.New("Sunshine didn't accept the login")

// Wait until Sunshine's web API answers (after install or a restart).
func (c sunClient) waitReady(d time.Duration) error {
	end := time.Now().Add(d)
	for {
		err := c.do("GET", "/api/apps", nil, nil)
		if err == nil || err == errLogin || time.Now().After(end) {
			return err
		}
		time.Sleep(time.Second)
	}
}

type sunApp = map[string]any

func (c sunClient) apps() ([]sunApp, error) {
	var out struct {
		Apps []sunApp `json:"apps"`
	}
	err := c.do("GET", "/api/apps", nil, &out)
	return out.Apps, err
}

func (c sunClient) addApp(a sunApp) error {
	a["index"] = -1
	var out struct {
		Status bool `json:"status"`
	}
	if err := c.do("POST", "/api/apps", a, &out); err != nil {
		return err
	}
	if !out.Status {
		return errors.New("Sunshine didn't add " + fmt.Sprint(a["name"]))
	}
	return nil
}

// Replace the app at index i (Sunshine's own editor does the same).
func (c sunClient) saveApp(i int, a sunApp) error {
	a["index"] = i
	var out struct {
		Status bool `json:"status"`
	}
	if err := c.do("POST", "/api/apps", a, &out); err != nil {
		return err
	}
	if !out.Status {
		return errors.New("Sunshine didn't update " + fmt.Sprint(a["name"]))
	}
	return nil
}

func (c sunClient) deleteApp(i int) error {
	return c.do("DELETE", fmt.Sprintf("/api/apps/%d", i), nil, nil)
}

// Approve the TesFlix server's pairing request with the PIN it gave us.
// The server starts pairing as soon as this PC registers; we wait for the
// request to show up in Sunshine (up to `wait`), then answer it.
func (c sunClient) approvePairing(pin string, wait time.Duration) error {
	end := time.Now().Add(wait)
	for {
		var pend struct {
			Pairings []struct {
				ID      string `json:"id"`
				Name    string `json:"name"`
				Address string `json:"address"`
			} `json:"pairings"`
		}
		if err := c.do("GET", "/api/pin", nil, &pend); err != nil {
			return err
		}
		for _, p := range pend.Pairings {
			if p.Name != pairName {
				continue
			}
			var out struct {
				Status bool `json:"status"`
			}
			if err := c.do("POST", "/api/pin", map[string]string{"pairing_id": p.ID, "pin": pin, "name": pairName}, &out); err != nil {
				return err
			}
			if !out.Status {
				return errors.New("pairing with the TesFlix server failed")
			}
			return nil
		}
		if time.Now().After(end) {
			return errNoPairing
		}
		time.Sleep(time.Second)
	}
}

// dropOldPairings takes TesFlix's earlier pairings out of Sunshine. It adds one each time without looking, and
// refuses a client it has twice ("Client certificate identity is not enabled"): linking again would never work.
// Other devices stay.
func (c sunClient) dropOldPairings() error {
	var got struct {
		Clients []struct {
			Name string `json:"name"`
			UUID string `json:"uuid"`
		} `json:"named_certs"`
	}
	if err := c.do("GET", "/api/clients/list", nil, &got); err != nil {
		return err
	}
	for _, d := range got.Clients {
		if d.Name != pairName && d.Name != oldPairName {
			continue
		}
		if err := c.do("POST", "/api/clients/unpair", map[string]string{"uuid": d.UUID}, nil); err != nil {
			return err
		}
		logf("sunshine: took out an earlier TesFlix pairing")
	}
	return nil
}

var errNoPairing = errors.New("the TesFlix server didn't reach this PC")
