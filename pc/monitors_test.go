package main

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func dev(id, display, name string, x, y, w, h int) map[string]any {
	return map[string]any{"device_id": id, "display_name": display, "friendly_name": name, "info": map[string]any{
		"origin_point": map[string]int{"x": x, "y": y}, "primary": x == 0 && y == 0, "resolution": map[string]int{"width": w, "height": h}}}
}

func sunLog(blocks ...[]map[string]any) string {
	s := "[2026-12-11 01:30:04.476]: Info: Sunshine version\n"
	for _, b := range blocks {
		j, _ := json.MarshalIndent(b, "", "  ")
		s += "[2026-12-11 01:30:04.478]: Info: " + devicesLine + "\n" + string(j) + "\n[2026-12-11 01:30:05.001]: Info: [more] {lines}\n"
	}
	return s
}

func TestParseDevices(t *testing.T) {
	a, b := dev("{a}", `\\.\DISPLAY1`, "Dell", 0, 0, 2560, 1440), dev("{b}", `\\.\DISPLAY2`, "LG", 2560, 0, 1920, 1080)
	off := map[string]any{"device_id": "{c}", "display_name": "", "friendly_name": "TV", "info": nil}
	got, err := parseDevices(sunLog([]map[string]any{a}, []map[string]any{b, off}))
	if err != nil || len(got) != 2 || got[0].ID != "{b}" || got[0].Display != `\\.\DISPLAY2` || got[0].Info.Resolution.W != 1920 || got[1].Info != nil {
		t.Fatalf("the last list wins, a null info is allowed: %+v %v", got, err)
	}
	crlf, err := parseDevices(strings.ReplaceAll(sunLog([]map[string]any{a, b}), "\n", "\r\n"))
	if err != nil || len(crlf) != 2 {
		t.Fatalf("CRLF: %+v %v", crlf, err)
	}
	if none, err := parseDevices(sunLog([]map[string]any{})); err != nil || len(none) != 0 {
		t.Fatalf("an empty list: %+v %v", none, err)
	}
	for name, log := range map[string]string{
		"no list": "[x]: Info: nothing here [1,2]\n", "empty log": "", "cut short": devicesLine + "\n[\n  {\"device_id\": \"{a}\",",
		"not JSON": devicesLine + "\n[oops]\n", "list missing": devicesLine + "\n[2026-12-11]: Info: next line\n", "nothing after": devicesLine,
	} {
		if got, err := parseDevices(log); !errors.Is(err, errNoMonitors) {
			t.Fatalf("%s: %+v %v", name, got, err)
		}
	}
}

func devs(t *testing.T, list ...map[string]any) []sunDevice {
	d, err := parseDevices(sunLog(list))
	if err != nil {
		t.Fatal(err)
	}
	return d
}

func labels(list []Monitor) (out []string) {
	for _, m := range list {
		out = append(out, m.ID+" "+m.label())
	}
	return
}

func TestMatchMonitors(t *testing.T) {
	d1, d2, d3 := `\\.\DISPLAY1`, `\\.\DISPLAY2`, `\\.\DISPLAY3`
	list, fresh := matchMonitors(devs(t, dev("{a}", d1, "Dell", 0, 0, 2560, 1440), dev("{l}", d2, "LG", -1920, 0, 1920, 1080), dev("{r}", d3, "LG", 2560, -300, 1920, 1080)),
		[]winMonitor{{Display: d1, Friendly: "Dell", W: 2560, H: 1440, Main: true}, {Display: d3, Friendly: "LG", X: 2560, Y: -300, W: 1080, H: 1920}, {Display: d2, Friendly: "LG", X: -1920, W: 1920, H: 1080}})
	if want := []string{"{a} Dell", "{r} LG (right)", "{l} LG (left)"}; !fresh || !reflect.DeepEqual(labels(list), want) {
		t.Fatalf("two alike: %v %v", labels(list), fresh)
	}
	if !list[0].Main || list[1].W != 1080 || list[1].H != 1920 {
		t.Fatalf("a portrait one is drawn as Windows has it: %+v", list)
	}
	// Alone with its name: known wherever it stands and whatever Windows numbers it.
	list, fresh = matchMonitors(devs(t, dev("{a}", d1, "Dell", 0, 0, 2560, 1440), dev("{b}", d2, "LG", 2560, 0, 1920, 1080)),
		[]winMonitor{{Display: d1, Friendly: "LG", W: 1920, H: 1080, Main: true}})
	if !fresh || !reflect.DeepEqual(labels(list), []string{"{b} LG"}) {
		t.Fatalf("one unplugged, renumbered: %v %v", labels(list), fresh)
	}
	// One Sunshine never saw, and two alike that changed places: it has to list them again.
	if list, fresh = matchMonitors(devs(t, dev("{a}", d1, "Dell", 0, 0, 2560, 1440)), []winMonitor{{Display: d1, Friendly: "Dell", W: 2560, H: 1440}, {Display: d2, Friendly: "New", X: 2560, W: 1920, H: 1080}}); fresh || len(list) != 1 {
		t.Fatalf("a new one: %v %v", labels(list), fresh)
	}
	if _, fresh = matchMonitors(devs(t, dev("{l}", d1, "LG", 0, 0, 1920, 1080), dev("{r}", d2, "LG", 1920, 0, 1920, 1080)), []winMonitor{{Display: d1, Friendly: "LG", X: 1920, W: 1920, H: 1080}, {Display: d2, Friendly: "LG", W: 1920, H: 1080}}); fresh {
		t.Fatal("two alike that changed places can't be told apart from an old list")
	}
	// Two alike, one unplugged: the one left takes its place and number, and isn't taken for it.
	if list, fresh = matchMonitors(devs(t, dev("{a}", d1, "LG", 0, 0, 1920, 1080), dev("{b}", d2, "LG", 1920, 0, 1920, 1080)), []winMonitor{{Display: d1, Friendly: "LG", W: 1920, H: 1080, Main: true}}); fresh || len(list) != 0 {
		t.Fatalf("two alike, one gone: %v %v", labels(list), fresh)
	}
	// Switched off in Windows, and a built-in screen without a name.
	list, fresh = matchMonitors(devs(t, dev("{a}", d1, "", 0, 0, 1920, 1200), map[string]any{"device_id": "{t}", "display_name": "", "friendly_name": "TV", "info": nil}),
		[]winMonitor{{Display: d1, BuiltIn: true, W: 1920, H: 1200, Main: true}})
	if !fresh || !reflect.DeepEqual(labels(list), []string{"{a} Built-in screen", "{t} TV"}) || !list[1].Off || list[1].X != 1920 {
		t.Fatalf("built in, and off: %+v", list)
	}
	nums := []Monitor{{ID: "3", Name: "LG", X: 200}, {ID: "1", Name: "LG", X: 0}, {ID: "2", Name: "LG", X: 100}}
	if nameSides(nums); !reflect.DeepEqual(labels(nums), []string{"3 LG (3)", "1 LG (1)", "2 LG (2)"}) {
		t.Fatalf("three alike: %v", labels(nums))
	}
	stack := []Monitor{{ID: "b", Name: "LG", X: 0, Y: 1080, W: 1920}, {ID: "t", Name: "LG", X: 100, Y: 0, W: 1920}}
	if nameSides(stack); !reflect.DeepEqual(labels(stack), []string{"b LG (bottom)", "t LG (top)"}) {
		t.Fatalf("one above the other: %v", labels(stack))
	}
}

// A stand-in for Sunshine: its settings file through its own API, as v2026.914.233613 answers.
type fakeSun struct {
	file     map[string]any
	saves    int
	restarts int
	busy     []bool // each question's answer; the last one stays
	badSave  int    // refuse this save (1 = the first)
	badStart int
	down     bool // once a start fails, its API is gone
	noFile   bool // and its file can't be written either
	kept     []State
	posted   []map[string]any
}

func (f *fakeSun) serve(t *testing.T) monitorSetup {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/config" {
			http.NotFound(w, r)
			return
		}
		if r.Method == "GET" {
			out := map[string]any{"status": true, "platform": "windows", "version": "2026.914.233613"}
			for k, v := range f.file {
				out[k] = v
			}
			_ = json.NewEncoder(w).Encode(out)
			return
		}
		var in map[string]any
		_ = json.NewDecoder(r.Body).Decode(&in)
		f.saves++
		if f.saves == f.badSave || (f.down && f.badStart > 0 && f.restarts >= f.badStart) {
			http.Error(w, "no", 400)
			return
		}
		f.posted = append(f.posted, in)
		f.file = map[string]any{}
		for k, v := range in {
			if v != nil && v != "" {
				f.file[k] = v
			}
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"status": true})
	}))
	t.Cleanup(srv.Close)
	c := sunClient{base: srv.URL}
	return monitorSetup{config: c.config, save: c.saveConfig,
		busy: func() (bool, error) {
			if len(f.busy) == 0 {
				return false, nil
			}
			b := f.busy[0]
			if len(f.busy) > 1 {
				f.busy = f.busy[1:]
			}
			return b, nil
		},
		restart: func() error {
			f.restarts++
			if f.restarts == f.badStart {
				return errors.New("didn't start")
			}
			return nil
		},
		keep: func(s State) error { f.kept = append(f.kept, s); return nil },
		file: func(was map[string]*string) error {
			if f.noFile {
				return errors.New("locked")
			}
			f.file, _ = withMonitor(f.file, "", was)
			return nil
		},
	}
}

func copyOf(m map[string]any) map[string]any {
	out := map[string]any{}
	for k, v := range m {
		out[k] = v
	}
	return out
}

var monA, monB = Monitor{ID: "{a}", Name: "Dell"}, Monitor{ID: "{b}", Name: "LG", Side: "right"}

func TestChooseMonitor(t *testing.T) {
	first := map[string]any{"nvenc_preset": "4", "dd_hdr_option": "auto", "global_prep_cmd": `[{"do":"x.exe"}]`, "sunshine_name": "Mine"}
	f := &fakeSun{file: copyOf(first)}
	s, st := f.serve(t), State{Server: "https://x"}
	if err := chooseMonitor(s, &st, monA); err != nil {
		t.Fatal(err)
	}
	want := copyOf(first)
	want["output_name"], want["dd_configuration_option"], want["dd_resolution_option"], want["dd_refresh_rate_option"] = "{a}", "ensure_primary", "disabled", "disabled"
	if !reflect.DeepEqual(f.file, want) { // (the owner's dd_hdr_option stays)
		t.Fatalf("chosen: %v", f.file)
	}
	if st.Monitor != "{a}" || st.MonitorName != "Dell" || st.Server != "https://x" || f.restarts != 1 {
		t.Fatalf("kept: %+v, %d restarts", st, f.restarts)
	}
	// The same again: nothing is written, nothing restarts.
	if err := chooseMonitor(s, &st, monA); err != nil || f.saves != 1 || f.restarts != 1 {
		t.Fatalf("the same again: %v, %d saves, %d restarts", err, f.saves, f.restarts)
	}
	if err := chooseMonitor(s, &st, monB); err != nil || f.file["output_name"] != "{b}" || st.MonitorName != "LG (right)" {
		t.Fatalf("another: %v %v", err, f.file)
	}
	if err := chooseMonitor(s, &st, Monitor{}); err != nil || !reflect.DeepEqual(f.file, first) {
		t.Fatalf("Default puts back exactly what was there: %v %v", err, f.file)
	}
	if st.Monitor != "" || st.MonitorWas != nil || f.restarts != 3 {
		t.Fatalf("Default: %+v, %d restarts", st, f.restarts)
	}
	for _, p := range f.posted {
		for _, k := range []string{"status", "platform", "version"} {
			if _, ok := p[k]; ok {
				t.Fatalf("%s was written back", k)
			}
		}
	}
	if err := chooseMonitor(s, &st, Monitor{}); err != nil || f.saves != 3 {
		t.Fatal("Default with nothing chosen touches nothing")
	}
}

func TestChooseMonitorKeepsOwnersSettings(t *testing.T) {
	first := map[string]any{"output_name": "{mine}", "dd_configuration_option": "verify_only", "dd_resolution_option": "manual", "dd_manual_resolution": "1920x1080", "dd_refresh_rate_option": "auto", "dd_hdr_option": "auto"}
	f := &fakeSun{file: copyOf(first)}
	s, st := f.serve(t), State{}
	if err := chooseMonitor(s, &st, monA); err != nil || f.file["dd_resolution_option"] != "manual" || f.file["dd_refresh_rate_option"] != "auto" || f.file["dd_manual_resolution"] != "1920x1080" {
		t.Fatalf("%v %v", err, f.file)
	}
	b, _ := json.Marshal(st) // (through pc.json and back, as when the app is opened again)
	var again State
	_ = json.Unmarshal(b, &again)
	if err := chooseMonitor(s, &again, Monitor{}); err != nil || !reflect.DeepEqual(f.file, first) {
		t.Fatalf("restored: %v %v", err, f.file)
	}
}

func TestChooseMonitorGoesWrong(t *testing.T) {
	first := map[string]any{"nvenc_preset": "4"}
	for name, f := range map[string]*fakeSun{
		"streaming":                {busy: []bool{true}},
		"a game starts meanwhile":  {busy: []bool{false, true}},
		"the settings are refused": {badSave: 1},
		"it doesn't start again":   {badStart: 1},
	} {
		f.file = copyOf(first)
		st := State{}
		err := chooseMonitor(f.serve(t), &st, monA)
		if err == nil || st.Monitor != "" || st.MonitorWas != nil || !reflect.DeepEqual(f.file, first) {
			t.Fatalf("%s: %v %+v %v", name, err, st, f.file)
		}
		if len(f.busy) > 0 && (!errors.Is(err, errBusy) || f.restarts != 0) {
			t.Fatalf("%s: %v, %d restarts", name, err, f.restarts)
		}
		if n := len(f.kept); n > 0 && (f.kept[n-1].MonitorWas != nil || f.kept[n-1].Monitor != "") {
			t.Fatalf("%s: left in pc.json: %+v", name, f.kept[n-1])
		}
	}
	// Changing from one to another that fails: the first choice and the true originals stay.
	f := &fakeSun{file: copyOf(first)}
	s, st := f.serve(t), State{}
	_ = chooseMonitor(s, &st, monA)
	f.badStart = 2
	if err := chooseMonitor(s, &st, monB); err == nil || st.Monitor != "{a}" || f.file["output_name"] != "{a}" {
		t.Fatalf("the old choice stays: %v %+v %v", err, st, f.file)
	}
	if err := chooseMonitor(s, &st, Monitor{}); err != nil || !reflect.DeepEqual(f.file, first) {
		t.Fatalf("…and Default still knows what was there: %v %v", err, f.file)
	}
	// Sunshine never comes back: the first choice goes into its file, or, when that fails too, nothing is said to be chosen.
	for _, noFile := range []bool{false, true} {
		f = &fakeSun{file: copyOf(first), down: true, noFile: noFile}
		s, st = f.serve(t), State{}
		_ = chooseMonitor(s, &st, monA)
		f.badStart = 2
		err := chooseMonitor(s, &st, monB)
		last := f.kept[len(f.kept)-1]
		if !noFile && (err == nil || errors.Is(err, errHalf) || st.Monitor != "{a}" || last.Monitor != "{a}" || f.file["output_name"] != "{a}") {
			t.Fatalf("put back in its file: %v %+v %v", err, st, f.file)
		}
		if noFile && (!errors.Is(err, errHalf) || st.Monitor != "" || last.Monitor != "" || last.MonitorWas == nil) {
			t.Fatalf("cut short: %v %+v", err, last)
		}
	}
	// The power went after the settings were written: what was there is on disk, and is not taken anew.
	f = &fakeSun{file: copyOf(first)}
	s, st = f.serve(t), State{}
	_ = chooseMonitor(s, &st, monA)
	cut := f.kept[0]
	if cut.Monitor != "" || cut.MonitorWas == nil {
		t.Fatalf("on disk before the change: %+v", cut)
	}
	if err := chooseMonitor(s, &cut, Monitor{}); err != nil || !reflect.DeepEqual(f.file, first) {
		t.Fatalf("cut short, then Default: %v %v", err, f.file)
	}
}

func TestSunshineBusy(t *testing.T) {
	old := sunshineStatus
	defer func() { sunshineStatus = old }()
	body := ""
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write([]byte(body)) }))
	sunshineStatus = srv.URL
	for in, want := range map[string]bool{
		`<root status_code="200"><currentgame>0</currentgame><state>SUNSHINE_SERVER_FREE</state></root>`:         false,
		`<root status_code="200"><currentgame>881448767</currentgame><state>SUNSHINE_SERVER_BUSY</state></root>`: true,
	} {
		if body = in; true {
			if got, err := sunshineBusy(); err != nil || got != want {
				t.Fatalf("%s: %v %v", in, got, err)
			}
		}
	}
	if body = "<html>"; true {
		if _, err := sunshineBusy(); err == nil {
			t.Fatal("an answer without a game must be an error, not “no”")
		}
	}
	srv.Close()
	if _, err := sunshineBusy(); err == nil {
		t.Fatal("no answer must be an error, not “no”")
	}
}

func TestRestoreConfFile(t *testing.T) {
	old := sunshineDir
	sunshineDir = t.TempDir()
	defer func() { sunshineDir = old }()
	path := filepath.Join(sunshineDir, "config", "sunshine.conf")
	_ = os.MkdirAll(filepath.Dir(path), 0o755)
	_ = os.WriteFile(path, []byte("nvenc_preset = 4\r\noutput_name = {a}\r\ndd_configuration_option = ensure_primary\r\ndd_hdr_option = disabled\r\n"), 0o644)
	mine := "{mine}"
	_ = restoreConfFile(map[string]*string{"output_name": &mine, "dd_configuration_option": nil, "dd_resolution_option": nil, "dd_refresh_rate_option": nil, "dd_hdr_option": nil})
	if b, _ := os.ReadFile(path); string(b) != "nvenc_preset = 4\r\noutput_name = {mine}\r\n" {
		t.Fatalf("%q", b)
	}
}
