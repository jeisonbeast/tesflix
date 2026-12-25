package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestServerFromFile(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "x.exe")
	for _, mark := range []string{"#TESFLIX#", "#TESCAST#"} { // (#TESCAST#: servers from before the rename)
		body := append(make([]byte, 10000), []byte(mark+`{"server":"https://tesflix.example.com/"}#END#`)...)
		if err := os.WriteFile(p, body, 0o644); err != nil {
			t.Fatal(err)
		}
		if got := serverFromFile(p); got != "https://tesflix.example.com" {
			t.Fatalf("%s: got %q", mark, got)
		}
	}
	_ = os.WriteFile(p, make([]byte, 5000), 0o644)
	if got := serverFromFile(p); got != "" {
		t.Fatalf("plain file gave %q", got)
	}
	if f := os.Getenv("TESFLIX_DL"); f != "" {
		t.Logf("downloaded exe says: %q", serverFromFile(f))
	}
}

func TestCleanServer(t *testing.T) {
	for in, want := range map[string]string{"tesflix.example.com": "https://tesflix.example.com", " http://192.168.1.20:8770/ ": "http://192.168.1.20:8770", "": ""} {
		if got := cleanServer(in); got != want {
			t.Errorf("%q -> %q, want %q", in, got, want)
		}
	}
}

func TestVdf(t *testing.T) {
	txt := "\"libraryfolders\"\n{\n\t\"0\"\n\t{\n\t\t\"path\"\t\t\"C:\\Program Files (x86)\\Steam\"\n\t}\n\t\"1\"\n\t{\n\t\t\"path\"\t\t\"D:\\SteamLibrary\"\n\t}\n}"
	got := vdfValues(txt, "path")
	if len(got) != 2 || got[1] != `D:\SteamLibrary` {
		t.Fatalf("got %v", got)
	}
}

// A version from before monitors could be chosen writes pc.json without them: they are still known afterwards.
func TestMonitorsKept(t *testing.T) {
	dataDir = t.TempDir()
	defer func() { dataDir = newDataDir }()
	was := "old"
	if err := saveState(State{PCID: "p", Monitor: "m1", MonitorName: "TV", MonitorSize: [2]int{1920, 1080}, MonitorWas: map[string]*string{"output_name": &was, "dd_mode": nil}}); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(statePath(), []byte(`{"pcId":"p","server":"https://tesflix.example.com"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	s := loadState()
	if s.Monitor != "m1" || s.MonitorName != "TV" || s.MonitorSize != [2]int{1920, 1080} || len(s.MonitorWas) != 2 || *s.MonitorWas["output_name"] != "old" || s.MonitorWas["dd_mode"] != nil {
		t.Fatalf("lost: %+v", s)
	}
	s.Monitor, s.MonitorName, s.MonitorSize, s.MonitorWas = "", "", [2]int{}, nil // (back to Default)
	if err := saveState(s); err != nil {
		t.Fatal(err)
	}
	if s = loadState(); s.Monitor != "" || s.MonitorWas != nil {
		t.Fatalf("still there: %+v", s)
	}
	_ = os.Remove(monitorsPath())
	_ = os.WriteFile(statePath(), []byte(`{"monitor":"m2"}`), 0o600) // (kept by a version with only the one file)
	if s = loadState(); s.Monitor != "m2" {
		t.Fatalf("the one file isn't read: %+v", s)
	}
}
