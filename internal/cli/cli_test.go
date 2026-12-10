package cli

// The CLI beyond what the wire recordings compare (tools/fakeherdr/cmd/record-wire): which process is a bridge, the
// port it reads, and its own herdr request.

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/tools/fakeherdr"
)

// Only a bridge gets a SIGTERM through a pidfile: yoicks serve|run wherever it is installed, never another yoicks
// command, such as an orchestrator's background `agent wait`. By its argv (/proc), or by its command line in one piece
// as ps prints it (a path with spaces too).
func TestIsBridge(t *testing.T) {
	for cmd, want := range map[string][2]bool{ // argv, command line
		"./bin/yoicks serve": {true, true},
		"/home/u/.config/herdr/plugins/x/checkout/bin/yoicks run": {true, true},
		"yoicks serve --extra":                            {true, false},
		"/Users/u/Library/herdr plugins/bin/yoicks serve": {false, true},
		"/usr/bin/node /home/u/repo/dist/server/main.js":  {false, false},
		"/x/yoicks agent wait p1 --status done":           {false, false},
		"/x/yoicks-old serve":                             {false, false},
		"":                                                {false, false},
	} {
		if got := [2]bool{isBridgeArgv(strings.Fields(cmd)), isBridgeCommandLine(cmd)}; got != want {
			t.Errorf("%q: %v, want %v", cmd, got, want)
		}
	}
}

// The CLI's herdr errors name the method that failed: they reach the orchestrator.
func TestCliRPCErrors(t *testing.T) {
	dir, _ := os.MkdirTemp("", "fh")
	defer os.RemoveAll(dir)
	srv, err := fakeherdr.Start(filepath.Join(dir, "h.sock"), func(method string, _ json.RawMessage) fakeherdr.Reply {
		switch method {
		case "pane.read":
			return fakeherdr.Reply{Close: true}
		case "agent.wait":
			return fakeherdr.Reply{Hang: true}
		case "agent.get":
			return fakeherdr.Reply{Code: "not_found"}
		}
		return fakeherdr.Reply{Result: map[string]any{"ok": true}}
	})
	if err != nil {
		t.Fatal(err)
	}
	defer srv.Close()
	t.Setenv("HERDR_SOCKET_PATH", srv.Path)
	for method, want := range map[string]string{
		"pane.read":  "pane.read: connection closed",
		"agent.wait": "agent.wait: timeout",
		"agent.get":  "agent.get failed",
	} {
		if _, err := cliRPC(method, nil, 300*time.Millisecond); err == nil || err.Error() != want {
			t.Errorf("%s: %v, want %q", method, err, want)
		}
	}
	if _, err := cliRPC("agent.get", nil, time.Second); model.HerdrCode(err) != "not_found" {
		t.Errorf("herdr's code is lost: %v", err)
	}
	if res, err := cliRPC("agent.list", nil, time.Second); err != nil || string(res) != `{"ok":true}` {
		t.Errorf("agent.list: %s %v", res, err)
	}
	if got := srv.Requests(); len(got) == 0 || string(got[0].Params) != "{}" {
		t.Errorf("params sent: %+v, want {}", got)
	}
}

// The port as `Number(env || config.port || 8390)` reads it.
func TestCLIPort(t *testing.T) {
	t.Setenv("HERDR_YOICKS_PORT", "")
	for cfg, want := range map[string]string{`{}`: "8390", `{"port":8391}`: "8391", `{"port":"8392"}`: "8392", `{"port":0}`: "8390", `{"port":"x"}`: "NaN"} {
		var m map[string]any
		json.Unmarshal([]byte(cfg), &m)
		if got := port(m); got != want {
			t.Errorf("config %s: %s, want %s", cfg, got, want)
		}
	}
	t.Setenv("HERDR_YOICKS_PORT", " 8393 ")
	if got := port(map[string]any{"port": 8391.0}); got != "8393" {
		t.Errorf("the environment wins: %s", got)
	}
}

// stateDir makes the state dir 0700, and makes one that was there looser 0700 too.
func TestStateDirPrivate(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "state")
	t.Setenv("HERDR_PLUGIN_STATE_DIR", dir)
	for _, before := range []os.FileMode{0, 0o755} {
		if before != 0 {
			os.Chmod(dir, before)
		}
		if got := stateDir(); got != dir {
			t.Fatalf("stateDir() = %s", got)
		}
		if info, _ := os.Stat(dir); info == nil || info.Mode().Perm() != 0o700 {
			t.Errorf("from %04o: %v", before, info)
		}
	}
}
