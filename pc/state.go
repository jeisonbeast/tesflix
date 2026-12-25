package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

var (
	installDir = filepath.Join(os.Getenv("ProgramFiles"), "TesFlix")
	newDataDir = filepath.Join(os.Getenv("ProgramData"), "TesFlix")
	dataDir    = newDataDir // where this run keeps its state: ProgramData\TesCast until that is moved (rename.go)
	exeName    = "TesFlixPC.exe"

	// Where TesFlix for PC lived when it was TesCast for PC (rename.go).
	oldInstallDir = filepath.Join(os.Getenv("ProgramFiles"), "TesCast")
	oldDataDir    = filepath.Join(os.Getenv("ProgramData"), "TesCast")
	oldExeName    = "TesCastPC.exe"
)

// Whether a command Sunshine runs is ours: this .exe, or the one from before the rename.
func mentionsUs(cmd string) bool {
	return strings.Contains(cmd, exeName) || strings.Contains(cmd, oldExeName)
}

// Saved in C:\ProgramData\TesFlix\pc.json, readable by administrators only.
type State struct {
	Server  string            `json:"server"`  // https://tesflix.example.com
	PCID    string            `json:"pcId"`    // given by the server when this PC registered
	Secret  string            `json:"secret"`  // proves to the server that we are that PC
	SunUser string            `json:"sunUser"` // Sunshine's web login, to add games and approve pairing
	SunPass string            `json:"sunPass"`
	Paired  bool              `json:"paired"` // the server and Sunshine trust each other
	Linked  bool              `json:"linked"` // a car typed this PC's code
	Hidden  []string          `json:"hidden"`
	Art     map[string]string `json:"art"` // Steam app id -> cover address ("" = none) // games you chose not to show in the car (Game.Key)
	// "Stream from" (monitors.go): the chosen monitor's id and name ("" = Default), and what Sunshine's settings held
	// before the first choice (null = it wasn't there).
	Monitor     string             `json:"monitor,omitempty"`
	MonitorName string             `json:"monitorName,omitempty"`
	MonitorSize [2]int             `json:"monitorSize"`
	MonitorWas  map[string]*string `json:"monitorWas,omitempty"`
	Gone        int64              `json:"gone,omitempty"` // ms since epoch: when the server first said it doesn't know this PC (stillGone)
}

func statePath() string { return filepath.Join(dataDir, "pc.json") }

// What pc.json says of the monitors, kept in a file of its own as well: a version from before they could be chosen
// writes pc.json without them, and how Sunshine was set before the first choice would be lost.
type monitorState struct {
	Monitor     string             `json:"monitor"`
	MonitorName string             `json:"monitorName"`
	MonitorSize [2]int             `json:"monitorSize"`
	MonitorWas  map[string]*string `json:"monitorWas"`
}

func monitorsPath() string { return filepath.Join(dataDir, "monitors.json") }

func loadState() State {
	var s State
	if b, err := os.ReadFile(statePath()); err == nil {
		_ = json.Unmarshal(b, &s)
	}
	var m monitorState
	if b, err := os.ReadFile(monitorsPath()); err == nil && json.Unmarshal(b, &m) == nil {
		s.Monitor, s.MonitorName, s.MonitorSize, s.MonitorWas = m.Monitor, m.MonitorName, m.MonitorSize, m.MonitorWas
	}
	return s
}

func saveState(s State) error {
	if err := ensureDataDir(); err != nil {
		return err
	}
	if err := writeJSON(monitorsPath(), monitorState{s.Monitor, s.MonitorName, s.MonitorSize, s.MonitorWas}); err != nil {
		return err
	}
	return writeJSON(statePath(), s)
}

func writeJSON(path string, v any) error {
	b, _ := json.MarshalIndent(v, "", "  ")
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

// The data folder holds Sunshine's login: only SYSTEM and administrators may read it.
func ensureDataDir() error {
	if _, err := os.Stat(dataDir); err == nil {
		return nil
	}
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return err
	}
	return lockDown(dataDir)
}

var lockDown = func(dir string) error { // (a variable: the tests use folders of their own)
	_, err := run("icacls", dir, "/inheritance:r", "/grant:r", "*S-1-5-18:(OI)(CI)F", "*S-1-5-32-544:(OI)(CI)F")
	return err
}

// The server address travels inside the .exe: the TesFlix server appends
// "#TESFLIX#{json}#END#" to the file when you download it from /pc
// (#TESCAST# from servers before the rename).
func embeddedServer() string {
	exe, err := os.Executable()
	if err != nil {
		return ""
	}
	return serverFromFile(exe)
}

func serverFromFile(path string) string {
	f, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil || st.Size() < 64 {
		return ""
	}
	n := int64(4096)
	if st.Size() < n {
		n = st.Size()
	}
	buf := make([]byte, n)
	if _, err := f.ReadAt(buf, st.Size()-n); err != nil {
		return ""
	}
	i := bytes.LastIndex(buf, []byte("#TESFLIX#"))
	if i < 0 {
		i = bytes.LastIndex(buf, []byte("#TESCAST#")) // (the same length)
	}
	j := bytes.LastIndex(buf, []byte("#END#"))
	if i < 0 || j < i {
		return ""
	}
	var cfg struct {
		Server string `json:"server"`
	}
	if json.Unmarshal(buf[i+9:j], &cfg) != nil {
		return ""
	}
	return cleanServer(cfg.Server)
}

func cleanServer(s string) string {
	s = strings.TrimSpace(s)
	if s == "" {
		return ""
	}
	if !strings.Contains(s, "://") {
		s = "https://" + s
	}
	return strings.TrimRight(s, "/")
}

func logf(format string, a ...any) {
	_ = ensureDataDir()
	f, err := os.OpenFile(filepath.Join(dataDir, "log.txt"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return
	}
	defer f.Close()
	if st, _ := f.Stat(); st != nil && st.Size() > 512*1024 {
		_ = f.Truncate(0)
	}
	fmt.Fprintf(f, "%s %s\n", time.Now().Format("2006-01-02 15:04:05"), fmt.Sprintf(format, a...))
}
