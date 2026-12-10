package bridge

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/y011d4/herdr-yoicks/internal/desk"
	"github.com/y011d4/herdr-yoicks/internal/model"
)

// configBridge runs a bridge whose config.json is `text` ("" = none), in a config dir of its own
// (HERDR_PLUGIN_CONFIG_DIR), with a fresh HOME, as Serve starts one: its Desks each name|desk.json|env.json ("" = none).
func configBridge(t *testing.T, text string, desks ...string) (b *testBridge, file string) {
	t.Helper()
	dir, home, state := t.TempDir(), t.TempDir(), t.TempDir()
	t.Setenv("HERDR_PLUGIN_CONFIG_DIR", dir)
	t.Setenv("HOME", home)
	t.Setenv("XDG_DATA_HOME", "")
	t.Setenv("HERDR_YOICKS_HOST", "")
	t.Setenv("HERDR_YOICKS_PORT", "")
	file = filepath.Join(dir, "config.json")
	if text != "" {
		os.WriteFile(file, []byte(text), 0o644)
	}
	for _, d := range desks {
		parts := strings.SplitN(d, "|", 3)
		at := filepath.Join(desk.DataDir(home), "desks", parts[0])
		os.MkdirAll(at, 0o700)
		for f, text := range map[string]string{"desk.json": parts[1], "env.json": parts[2]} {
			if text != "" {
				os.WriteFile(filepath.Join(at, f), []byte(text), 0o600)
			}
		}
	}
	if err := desk.Prepare(desk.DataDir(home)); err != nil {
		t.Fatal(err)
	}
	cfg := desk.Load()
	cfg.StateDir = state
	return startBridge(t, cfg, nil, nil), file
}

// deskFile is one of a configBridge's Desk's files, as it is now ("" = none).
func (b *testBridge) deskFile(t *testing.T, name, file string) string {
	t.Helper()
	got, _ := os.ReadFile(filepath.Join(b.srv.cfg.DataDir, "desks", name, file))
	return string(got)
}

func (b *testBridge) configOf(t *testing.T) (desk.ConfigView, string) {
	t.Helper()
	status, body, _ := b.do(t, "GET", "/api/config", b.token, nil)
	var v desk.ConfigView
	if err := json.Unmarshal([]byte(body), &v); status != 200 || err != nil {
		t.Fatalf("config: %d %s %v", status, body, err)
	}
	return v, body
}

func (b *testBridge) stale(t *testing.T) []string {
	t.Helper()
	_, body, _ := b.do(t, "GET", "/api/state", b.token, nil)
	var st struct{ ConfigStale []string }
	if err := json.Unmarshal([]byte(body), &st); err != nil || st.ConfigStale == nil {
		t.Fatalf("state: %s %v", body, err)
	}
	return st.ConfigStale
}

// GET /api/config is the files beside the running bridge (internal/desk's view), and the keys it hasn't taken up go to
// the State too, after that look.
func TestConfigView(t *testing.T) {
	b, file := configBridge(t, `{"port": 8399, "desk_order": ["work", "personal"]}`, `personal|{"label": "Personal"}|`, `work|{}|{"GH_TOKEN": "ghp_neverShown"}`)
	v, body := b.configOf(t)
	if v.Problem != "" || v.Rev == "" || len(v.RestartNeeded) != 0 || v.Listen != (desk.ConfigListen{Host: "127.0.0.1", Port: 8399, HostFrom: "default", PortFrom: "config"}) ||
		len(v.Orchestrators) != 2 || v.Orchestrators[0].Name != "work" || strings.Contains(body, "ghp_neverShown") {
		t.Errorf("%+v", v)
	}
	if status, _, _ := b.do(t, "GET", "/api/config", "", nil); status != 401 {
		t.Errorf("without the token: %d", status)
	}
	if got := b.stale(t); len(got) != 0 {
		t.Fatalf("stale before an edit: %v", got)
	}
	os.WriteFile(file, []byte(`{"port": 8399, "notify_url": "https://n.example/t", "desk_order": ["work", "personal"]}`), 0o644)
	os.WriteFile(filepath.Join(b.srv.cfg.DataDir, "desks", "personal", "desk.json"), []byte(`{"label": "Me"}`), 0o600)
	if v, _ = b.configOf(t); !slices.Equal(v.RestartNeeded, []string{"notify_url", "orchestrators"}) {
		t.Errorf("after an edit: %+v", v)
	}
	if got := b.stale(t); !slices.Equal(got, v.RestartNeeded) {
		t.Errorf("the State's: %v", got)
	}
	// a file that isn't JSON: said, nothing to take up (the bridge would start on its defaults)
	os.WriteFile(file, []byte(`{"port": 8399,`), 0o644)
	if v, _ = b.configOf(t); !strings.Contains(v.Problem, "isn't a JSON object") || len(v.RestartNeeded) != 0 || len(b.srv.checkConfig()) != 0 {
		t.Errorf("a broken file: %+v", v)
	}
}

func TestRestartRoute(t *testing.T) {
	b, file := configBridge(t, `{"port": 8399}`)
	post := func() (int, string) {
		status, body, _ := b.do(t, "POST", "/api/bridge/restart", b.token, nil)
		return status, body
	}
	if status, _, _ := b.do(t, "POST", "/api/bridge/restart", "", nil); status != 401 {
		t.Errorf("without the token: %d", status)
	}
	if status, body := post(); status != 501 {
		t.Errorf("a bridge that can't restart itself: %d %s", status, body)
	}
	asked := 0
	b.srv.restart = func() { asked++ }
	// a file that doesn't parse: the bridge would come back on its defaults
	os.WriteFile(file, []byte(`{"port": 8399,`), 0o644)
	if status, body := post(); status != 409 || !strings.Contains(body, "config_unreadable") {
		t.Errorf("a broken file: %d %s", status, body)
	}
	// a port or host the phone's way in doesn't lead to
	os.WriteFile(file, []byte(`{"port": 8400}`), 0o644)
	if status, body := post(); status != 409 || !strings.Contains(body, "listen_changed") {
		t.Errorf("another port: %d %s", status, body)
	}
	os.WriteFile(file, []byte(`{"port": 8399, "host": "0.0.0.0"}`), 0o644)
	if status, body := post(); status != 409 || !strings.Contains(body, "listen_changed") {
		t.Errorf("another host: %d %s", status, body)
	}
	// a binary that is gone
	os.WriteFile(file, []byte(`{"port": 8399, "canary": false}`), 0o644)
	exe := selfExe
	selfExe = filepath.Join(t.TempDir(), "gone")
	if status, body := post(); status != 409 || !strings.Contains(body, "no_binary") {
		t.Errorf("no binary: %d %s", status, body)
	}
	selfExe = exe
	if asked != 0 {
		t.Fatalf("a refused restart was started %d times", asked)
	}
	if status, body := post(); status != 200 || body != `{"ok":true}` || asked != 1 {
		t.Errorf("restart: %d %s, asked %d", status, body, asked)
	}
	// no file at all restarts too (on the defaults it already runs on)
	os.Remove(file)
	if status, _ := post(); status != 409 { // …but for the port, which the file set
		t.Errorf("the file gone, its port with it: %d", status)
	}
}

// The app's screens count on there always being a Desk: with none (no Desk dir, or only dirs the bridge can't use) the
// bridge runs one, named default, on the default account. A first open of the app is that Desk, stopped, with its
// Start; the web's screen for no Desk at all (routes.ts's `none`) is for a bridge that sends none, which this one never
// does.
func TestNoDeskConfiguredIsTheDefaultOne(t *testing.T) {
	for _, desks := range [][]string{nil, {"not a name|{}|"}} {
		b, _ := configBridge(t, `{"orchestrators": [{"name": "ignored"}]}`, desks...)
		status, body, _ := b.do(t, "GET", "/api/state", b.token, nil)
		var state model.ClientState
		if err := json.Unmarshal([]byte(body), &state); status != 200 || err != nil {
			t.Fatalf("%q: state: %d %s %v", desks, status, body, err)
		}
		if len(state.Orchestrators) != 1 || state.Orchestrators[0].Name != "default" || state.Orchestrators[0].PaneID != nil || state.Orchestrators[0].Headless.Status != "stopped" {
			t.Errorf("%q: the State's Desks: %+v", desks, state.Orchestrators)
		}
		if v, _ := b.configOf(t); len(v.Orchestrators) != 1 || v.Orchestrators[0].Name != "default" || v.Orchestrators[0].ClaudeConfigDir != "" {
			t.Errorf("%q: the config's Desks: %+v", desks, v.Orchestrators)
		}
	}
}
