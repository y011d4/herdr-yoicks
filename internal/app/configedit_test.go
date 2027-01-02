package app

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/y011d4/herdr-yoicks/internal/desk"
	"github.com/y011d4/herdr-yoicks/internal/model"
)

func (b *testBridge) patchConfig(t *testing.T, body string) (int, string) {
	t.Helper()
	status, out, _ := b.do(t, "PATCH", "/api/config", b.token, []byte(body))
	return status, out
}

// PATCH /api/config: only the form's keys decode (internal/desk saves them, its refusals answered as they are), a save
// is logged and told at the PC by its keys and names (the connect QR's address in full, the restart it waits for), and
// a save of nothing answers the files' rev, writing, logging and telling nothing.
func TestConfigPatch(t *testing.T) {
	logs := captureLog(t)
	b, file := configBridge(t, `{"port": 8399}`, `personal|{}|`, `work|{}|{"GH_TOKEN": "ghp_old"}`)
	before, _ := os.ReadFile(file)
	rev := func() string { v, _ := b.configOf(t); return v.Rev }
	for body, want := range map[string]struct {
		status int
		has    string
	}{
		`{}`:                                  {400, "baseRev"},
		`{"baseRev": "x", "host": "0.0.0.0"}`: {400, "no other key"},
		`{"baseRev": "x", "notifyUrl": "https://evil.example"}`: {400, "no other key"},
		`{"baseRev": "x", "canary": "yes"}`:                     {400, "baseRev"},
		`{"baseRev": "x", "publicUrl": 5}`:                      {400, "baseRev"},
		`{"baseRev": "x", "schedules": {"desk": "personal", "list": [{"id": "x", "at": "09:00", "prompt": "x", "argv": ["sh"]}]}}`: {400, "baseRev"},
		`{"baseRev": "x", "orchestrators": [{"name": "a", "env": {"FOO": 5}}]}`:                                                    {400, "baseRev"},
		// how a Desk runs is written by hand in its desk.json, never from the app
		`{"baseRev": "x", "orchestrators": [{"name": "a", "billing": "any"}]}`:      {400, "no other key"},
		`{"baseRev": "x", "orchestrators": [{"name": "a", "command": ["sh"]}]}`:     {400, "no other key"},
		`{"baseRev": "x", "orchestrators": [{"name": "a", "tools": ["WebFetch"]}]}`: {400, "no other key"},
		`{"baseRev": "x", "canary": false}`:                                         {409, `"conflict"`},
	} {
		if status, out := b.patchConfig(t, body); status != want.status || !strings.Contains(out, want.has) {
			t.Errorf("%s: %d %s", body, status, out)
		}
	}
	if after, _ := os.ReadFile(file); string(after) != string(before) {
		t.Fatal("a refused edit wrote the file")
	}
	if b.srv.bg.Wait(); len(b.world.Notifications()) != 0 || strings.Contains(logs.String(), "saved from the web UI") {
		t.Fatalf("a refused save told: %v %s", b.world.Notifications(), logs)
	}

	status, out := b.patchConfig(t, `{"baseRev": "`+rev()+`", "publicUrl": " https://pc.example.ts.net:8443/yoicks/ "}`)
	var saved configSaved
	json.Unmarshal([]byte(out), &saved)
	if status != 200 || saved.Rev != rev() || len(saved.RestartNeeded) != 0 || !strings.HasPrefix(out, `{"ok":true,`) {
		t.Fatalf("the public URL: %d %s", status, out)
	}
	b.srv.bg.Wait() // each save's word at the PC goes on its own: in order only one by one
	b.patchConfig(t, `{"baseRev": "`+rev()+`", "publicUrl": ""}`)
	b.srv.bg.Wait()
	b.patchConfig(t, `{"baseRev": "`+rev()+`", "orchestrators": [{"name": "personal"}, {"name": "work", "env": {"GH_TOKEN": "ghp_new"}}]}`)
	b.srv.bg.Wait()
	var told []string
	for _, n := range b.world.Notifications() {
		if n["title"] == "yoicks: settings changed from the app" {
			told = append(told, n["body"].(string))
		}
	}
	if strings.Join(told, "\n") != "public_url. The connect QR now points at https://pc.example.ts.net:8443/yoicks\npublic_url. The connect QR no longer has a public URL\n"+
		"orchestrators (work's env: GH_TOKEN set) (takes effect when the bridge restarts)" {
		t.Errorf("told at the PC: %q", told)
	}
	if log := logs.String(); !strings.Contains(log, "[config] saved from the web UI: public_url\n") ||
		!strings.Contains(log, "[config] saved from the web UI: orchestrators (work's env: GH_TOKEN set)\n") || strings.Contains(log+out, "ghp_") {
		t.Errorf("the log:\n%s", log)
	}
	if got := b.stale(t); len(got) != 1 || got[0] != "orchestrators" {
		t.Errorf("the State's: %v", got)
	}

	// the same again: the files' rev, nothing written, logged or told
	before, _ = os.ReadFile(file)
	n, lines := len(b.world.Notifications()), strings.Count(logs.String(), "\n")
	status, out = b.patchConfig(t, `{"baseRev": "`+rev()+`", "orchestrators": [{"name": "personal"}, {"name": "work", "env": {"GH_TOKEN": "ghp_new"}}]}`)
	b.srv.bg.Wait()
	if after, _ := os.ReadFile(file); status != 200 || out != `{"ok":true,"rev":"`+rev()+`","restartNeeded":["orchestrators"]}` || string(after) != string(before) ||
		len(b.world.Notifications()) != n || strings.Count(logs.String(), "\n") != lines {
		t.Errorf("a save of nothing: %d %s", status, out)
	}
}

// A save of nothing pushes the State too: its look at the files may have found keys to take up (an edit by hand at the
// PC), which every device's banner shows.
func TestConfigPatchNothingPushesTheState(t *testing.T) {
	b, file := configBridge(t, "{\n  \"port\": 8399\n}\n", "personal|{}\n|")
	c, _, err := b.dial(t, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer c.CloseNow()
	readUntil(t, c, "state") // registered: Dial returns before the server adds the client
	os.WriteFile(file, []byte("{\n  \"port\": 8400\n}\n"), 0o600)
	_, rev, _, _ := desk.DiskConfig(file, b.srv.cfg.DataDir) // not GET /api/config, which pushes the State itself
	if status, out := b.patchConfig(t, `{"baseRev": "`+rev+`", "orchestrators": [{"name": "personal"}]}`); status != 200 || !strings.Contains(out, `"restartNeeded":["port"]`) {
		t.Fatalf("a save of nothing: %d %s", status, out)
	}
	for { // none: readMsg fails the test
		if st, _ := readUntil(t, c, "state")["state"].(map[string]any); fmt.Sprint(st["configStale"]) == "[port]" {
			break
		}
	}
}

// The bridge's runners decide what a save may take out: never a Desk that runs, and one taken out is added again only
// after a restart (its runner still holds its session and to-dos); once out, a save of its rules and its start are gone.
func TestConfigPatchKeepsARunningDesk(t *testing.T) {
	state := t.TempDir()
	b := startHeadless(t, state, nil, nil)
	b.srv.cfg.File = filepath.Join(t.TempDir(), "config.json")
	for _, name := range []string{"h1", "h2"} { // h1 (the bridge's) and h2, each a Desk of its desk.json
		os.MkdirAll(filepath.Join(state, "desks", name), 0o700)
		os.WriteFile(filepath.Join(state, "desks", name, "desk.json"), []byte("{}\n"), 0o600)
	}
	rev := func() string { v, _ := b.configOf(t); return v.Rev }
	b.start(t)
	b.waitStatus(t, "idle")
	if status, out := b.patchConfig(t, `{"baseRev": "`+rev()+`", "orchestrators": [{"name": "h2"}]}`); status != 409 || !strings.Contains(out, `"running"`) {
		t.Fatalf("taking out a running Desk: %d %s", status, out)
	}
	if status, out := b.post(t, "stop", ""); status != 200 {
		t.Fatalf("stop: %d %s", status, out)
	}
	b.waitStatus(t, "stopped")
	desk := b.srv.headless["h1"].def.Desk
	if status, out := b.patchConfig(t, `{"baseRev": "`+rev()+`", "orchestrators": [{"name": "h2", "label": "H2"}]}`); status != 200 {
		t.Fatalf("once stopped: %d %s", status, out)
	}
	if status, out := b.saveRules(t, "its rules\n", ""); status != 409 || !strings.Contains(out, `"gone"`) {
		t.Errorf("a save of its rules: %d %s", status, out)
	}
	if status, out := b.post(t, "start", ""); status != 409 || !strings.Contains(out, `"gone"`) {
		t.Errorf("a start of it: %d %s", status, out)
	}
	if status, out := b.patchConfig(t, `{"baseRev": "`+rev()+`", "orchestrators": [{"name": "h2", "label": "H2"}, {"name": "h1"}]}`); status != 409 || !strings.Contains(out, `"restart_first"`) {
		t.Errorf("added again: %d %s", status, out)
	}
	if _, err := os.Stat(desk); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("made again: %v", err)
	}
}

// A Desk's dir deleted by hand takes the Desk out: the minute's look stops its child, and nothing makes the dir again.
func TestDeskDeletedByHand(t *testing.T) {
	b := startHeadless(t, t.TempDir(), nil, nil)
	desk := b.srv.headless["h1"].def.Desk
	b.start(t)
	b.waitStatus(t, "idle")
	os.RemoveAll(desk)
	logs := captureLog(t)
	b.srv.stopGoneDesks()
	b.waitStatus(t, "stopped")
	b.srv.bg.Wait()
	if _, err := os.Stat(desk); !errors.Is(err, fs.ErrNotExist) || !strings.Contains(logs.String(), "its directory "+desk+" is gone: its orchestrator stops") {
		t.Errorf("its dir: %v; log %s", err, logs)
	}
}

// A Desk's color saved from the app is in the State as the save answers, for every device: no restart, no wait for the
// minute's look; one set by hand shows at that look.
func TestDeskColorSave(t *testing.T) {
	b, _ := configBridge(t, `{"port": 8399}`, `personal|{"color": "red"}|`)
	color := func() string {
		t.Helper()
		_, body, _ := b.do(t, "GET", "/api/state", b.token, nil)
		var st model.ClientState
		if err := json.Unmarshal([]byte(body), &st); err != nil || len(st.Orchestrators) != 1 {
			t.Fatalf("state: %s %v", body, err)
		}
		return st.Orchestrators[0].Color
	}
	if color() != "red" {
		t.Fatalf("at the start: %q", color())
	}
	v, _ := b.configOf(t)
	status, out := b.patchConfig(t, fmt.Sprintf(`{"baseRev": %q, "orchestrators": [{"name": "personal", "label": "", "claudeConfigDir": "", "codexHome": "", "color": "blue"}]}`, v.Rev))
	if status != 200 || color() != "blue" || !strings.Contains(out, `"restartNeeded":[]`) {
		t.Fatalf("after the save: %d %s, %q", status, out, color())
	}
	if err := os.WriteFile(filepath.Join(b.srv.cfg.DataDir, "desks", "personal", "desk.json"), []byte(`{}`), 0o600); err != nil {
		t.Fatal(err)
	}
	b.srv.lookSchedules(b.srv.sched.Now())
	if color() != "" {
		t.Errorf("taken out by hand: %q", color())
	}
}

// A Desk's auto_compact saved from the app is its runner's as the save answers: no restart, no wait for the minute's look.
func TestAutoCompactSave(t *testing.T) {
	b, _ := configBridge(t, `{"port": 8399}`, `personal|{}|`)
	at := func() int {
		h := b.srv.headless["personal"]
		h.mu.Lock()
		defer h.mu.Unlock()
		return h.autoCompactAt
	}
	if at() != desk.DefaultAutoCompact {
		t.Fatalf("at the start: %d", at())
	}
	save := func(n int) {
		t.Helper()
		v, _ := b.configOf(t)
		status, out := b.patchConfig(t, fmt.Sprintf(`{"baseRev": %q, "orchestrators": [{"name": "personal", "label": "", "claudeConfigDir": "", "codexHome": "", "autoCompact": %d}]}`, v.Rev, n))
		if status != 200 || at() != n {
			t.Fatalf("after a save of %d: %d %s, %d", n, status, out, at())
		}
	}
	save(0)
	// a hand edit, then a save that changes nothing: the file as it is
	deskJSON, hand := filepath.Join(b.srv.cfg.DataDir, "desks", "personal", "desk.json"), []byte(`{"auto_compact": 80000}`)
	if err := os.WriteFile(deskJSON, hand, 0o600); err != nil {
		t.Fatal(err)
	}
	save(80000)
	if got, _ := os.ReadFile(deskJSON); string(got) != string(hand) {
		t.Errorf("rewritten: %s", got)
	}
}
