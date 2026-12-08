package bridge

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// configBridge runs a bridge whose config.json is `text` ("" = none), in a config dir of its own
// (HERDR_PLUGIN_CONFIG_DIR), with a fresh HOME, as Serve starts one: text's orchestrators, for brevity, are written as
// the Desks they stand for (writeDesks).
func configBridge(t *testing.T, text string) (b *testBridge, file string) {
	t.Helper()
	dir, home, state := t.TempDir(), t.TempDir(), t.TempDir()
	t.Setenv("HERDR_PLUGIN_CONFIG_DIR", dir)
	t.Setenv("HOME", home)
	t.Setenv("XDG_DATA_HOME", "")
	t.Setenv("HERDR_YOICKS_HOST", "")
	t.Setenv("HERDR_YOICKS_PORT", "")
	file = filepath.Join(dir, "config.json")
	if text != "" {
		writeDesks(t, file, text, dataDir(home))
	}
	if err := prepareDesks(dataDir(home)); err != nil {
		t.Fatal(err)
	}
	cfg := loadConfig()
	cfg.StateDir = state
	return startBridge(t, cfg, nil, nil), file
}

// writeDesks writes text as config.json, but its orchestrators: each entry with a usable name (the first of each) is a
// Desk in data, its keys but name and env its desk.json, its env its env.json, and config.json gets desk_order for them.
func writeDesks(t *testing.T, file, text, data string) {
	t.Helper()
	top, err := parseObject([]byte(text))
	raw, ok := top.get("orchestrators")
	if err != nil || !ok {
		if err := os.WriteFile(file, []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	var raws []json.RawMessage
	json.Unmarshal(raw, &raws)
	names := []string{}
	for _, r := range raws {
		obj, err := parseObject(r)
		var name string
		if n, ok := obj.get("name"); err == nil && ok {
			json.Unmarshal(n, &name)
		}
		if err != nil || !orchestratorNameRE.MatchString(name) || slices.Contains(names, name) {
			continue
		}
		dir := filepath.Join(data, "desks", name)
		os.MkdirAll(dir, 0o700)
		if r, ok := obj.get("env"); ok {
			if env, err := parseObject(r); err == nil && len(env) > 0 {
				os.WriteFile(filepath.Join(dir, "env.json"), indented(env), 0o600)
			}
		}
		obj.del("name")
		obj.del("env")
		os.WriteFile(filepath.Join(dir, "desk.json"), indented(obj), 0o600)
		names = append(names, name)
	}
	top.del("orchestrators")
	top.set("desk_order", names)
	if err := os.WriteFile(file, indented(top), 0o644); err != nil {
		t.Fatal(err)
	}
}

// deskFile is one of a configBridge's Desk's files, as it is now ("" = none).
func (b *testBridge) deskFile(t *testing.T, name, file string) string {
	t.Helper()
	got, _ := os.ReadFile(filepath.Join(b.srv.cfg.DataDir, "desks", name, file))
	return string(got)
}

func (b *testBridge) configOf(t *testing.T) (ConfigView, string) {
	t.Helper()
	status, body, _ := b.do(t, "GET", "/api/config", b.token, nil)
	var v ConfigView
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

func TestRestartKeys(t *testing.T) {
	base := func() Config {
		return Config{Host: "127.0.0.1", Port: 8390, LaunchProfiles: parseLaunchProfiles(nil),
			Orchestrators: []OrchestratorDef{{Name: "a", Label: "A", Env: map[string]string{"CLAUDE_CONFIG_DIR": "/c"}}, {Name: "b", Env: map[string]string{}}}}
	}
	for name, c := range map[string]struct {
		edit func(*Config)
		want []string
	}{
		"nothing":            {func(*Config) {}, []string{}},
		"what the CLI reads": {func(c *Config) { c.PublicURL = new("https://x.example") }, []string{}},
		"the port":           {func(c *Config) { c.Port = 8391 }, []string{"port"}},
		"the host":           {func(c *Config) { c.Host = "0.0.0.0" }, []string{"host"}},
		"ntfy":               {func(c *Config) { c.NotifyURL = new("https://ntfy.example/t") }, []string{"notify_url"}},
		"a label":            {func(c *Config) { c.Orchestrators[0].Label = "Other" }, []string{"orchestrators"}},
		"an env":             {func(c *Config) { c.Orchestrators[0].Env = map[string]string{"CLAUDE_CONFIG_DIR": "/d"} }, []string{"orchestrators"}},
		"the order":          {func(c *Config) { slices.Reverse(c.Orchestrators) }, []string{"orchestrators"}},
		"one more":           {func(c *Config) { c.Orchestrators = append(c.Orchestrators, OrchestratorDef{Name: "c"}) }, []string{"orchestrators"}},
		"a profile":          {func(c *Config) { c.LaunchProfiles["x"] = LaunchProfile{Argv: []string{"claude", "-x"}} }, []string{"launch_profiles"}},
		"several, in order":  {func(c *Config) { c.Port, c.Orchestrators[1].Label = 1, "B" }, []string{"port", "orchestrators"}},
	} {
		disk := base()
		c.edit(&disk)
		if got := restartKeys(base(), disk); !slices.Equal(got, c.want) {
			t.Errorf("%s: %v, want %v", name, got, c.want)
		}
	}
}

func TestConfigView(t *testing.T) {
	const secret = "s3cret-topic-9f2"
	b, file := configBridge(t, `{
  "port": 8399,
  "public_url": "https://pc.example.ts.net/",
  "notify_url": "https://user:hunter2@ntfy.example.net:8443/`+secret+`?auth=tok123",
  "pr_watch": true,
  "orchestrators": [
    {"name": "personal", "label": "Personal"},
    {"name": "work", "env": {"CLAUDE_CONFIG_DIR": "~/.config/claude/work", "CODEX_HOME": "~/.config/codex/work", "GH_TOKEN": "ghp_neverShown"}},
    {"name": "bad name"},
    {"name": "billed", "env": {"ANTHROPIC_API_KEY": "sk-neverShown"}}
  ],
  "launch_profiles": {"claude-sonnet": {"argv": ["claude", "--model", "sonnet"]}, "codex": {"argv": ["codex", "--full-auto"]}}
}`)
	v, body := b.configOf(t)
	if v.Problem != "" || v.Rev == "" || len(v.RestartNeeded) != 0 {
		t.Errorf("a file the bridge started on: %+v", v)
	}
	// what it listens on is the running bridge's, and where each came from
	if v.Listen != (ConfigListen{Host: "127.0.0.1", Port: 8399, HostFrom: "default", PortFrom: "config"}) {
		t.Errorf("listen: %+v", v.Listen)
	}
	if v.HomeDir != os.Getenv("HOME") || v.HomeDir == "" { // the picker shows a path under it from ~
		t.Errorf("home: %q", v.HomeDir)
	}
	// the obsolete pr_watch: no key of the view, nothing to restart for
	if v.PublicURL != "https://pc.example.ts.net" || !v.Canary || strings.Contains(body, "rWatch") {
		t.Errorf("%+v", v)
	}
	// never the ntfy URL, nor a value of an env name the form doesn't know: in no field of the answer
	if v.NotifyURL == nil || v.NotifyURL.Origin != "https://ntfy.example.net:8443" {
		t.Errorf("notify_url: %+v", v.NotifyURL)
	}
	for _, never := range []string{secret, "hunter2", "tok123", "ghp_neverShown", "sk-neverShown", "user:"} {
		if strings.Contains(body, never) {
			t.Errorf("the answer has %q: %s", never, body)
		}
	}
	want := []ConfigDesk{
		{Name: "personal", Label: "Personal", OtherEnv: []string{}},
		{Name: "work", Label: "work", ClaudeConfigDir: "~/.config/claude/work", CodexHome: "~/.config/codex/work", OtherEnv: []string{"GH_TOKEN"},
			Problem: "its CLAUDE_CONFIG_DIR isn't a directory (yet)"},
		{Name: "billed", Label: "billed", OtherEnv: []string{"ANTHROPIC_API_KEY"},
			Problem: "its env sets ANTHROPIC_API_KEY: a headless orchestrator never runs with billing or auth variables"},
	}
	for i := range want {
		want[i].Schedules, want[i].Repos = []ConfigSchedule{}, []string{}
		want[i].Templates = scheduleTemplates(want[i].Name, nil)
	}
	if got, _ := json.Marshal(v.Orchestrators); string(got) != string(mustJSON(t, want)) {
		t.Errorf("orchestrators:\n%s\nwant\n%s", got, mustJSON(t, want))
	}
	profiles := []ConfigProfile{{"claude", []string{"claude"}, true}, {"codex", []string{"codex", "--full-auto"}, false},
		{"opencode", []string{"opencode"}, true}, {"claude-sonnet", []string{"claude", "--model", "sonnet"}, false}}
	if got, _ := json.Marshal(v.LaunchProfiles); string(got) != string(mustJSON(t, profiles)) {
		t.Errorf("profiles: %s", got)
	}
	if status, _, _ := b.do(t, "GET", "/api/config", "", nil); status != 401 {
		t.Errorf("without the token: %d", status)
	}

	// edited by hand: the keys the bridge hasn't taken up, in the answer and (after that look) the State
	if got := b.stale(t); len(got) != 0 {
		t.Fatalf("stale before an edit: %v", got)
	}
	os.WriteFile(file, []byte(`{"port": 8399, "pr_watch": false, "canary": false, "desk_order": ["personal", "work", "billed"]}`), 0o644)
	os.WriteFile(filepath.Join(b.srv.cfg.DataDir, "desks", "personal", "desk.json"), []byte(`{"label": "Me"}`), 0o600)
	v, _ = b.configOf(t)
	if !slices.Equal(v.RestartNeeded, []string{"notify_url", "orchestrators", "launch_profiles"}) || v.Canary || v.NotifyURL != nil || v.PublicURL != "" {
		t.Errorf("after an edit: %+v", v)
	}
	if got := b.stale(t); !slices.Equal(got, v.RestartNeeded) {
		t.Errorf("the State's: %v", got)
	}

	// a file that isn't JSON: said, nothing to take up (the bridge would start on its defaults)
	os.WriteFile(file, []byte(`{"port": 8399,`), 0o644)
	if v, _ = b.configOf(t); !strings.Contains(v.Problem, "isn't a JSON object") || len(v.RestartNeeded) != 0 {
		t.Errorf("a broken file: %+v", v)
	}
	// a symlink: read, as the bridge reads it, but not for the app to replace
	os.Remove(file)
	target := filepath.Join(t.TempDir(), "dotfiles.json")
	os.WriteFile(target, []byte(`{"port": 8399, "canary": false}`), 0o644)
	os.Symlink(target, file)
	if v, _ = b.configOf(t); !strings.Contains(v.Problem, "isn't a regular file") || v.Canary {
		t.Errorf("a symlink: %+v", v)
	}
	// …and one to nothing reads as no file, which still isn't the app's to make
	os.Remove(target)
	if v, _ = b.configOf(t); !strings.Contains(v.Problem, "isn't a regular file") || !v.Canary {
		t.Errorf("a link to nothing: %+v", v)
	}
}

func mustJSON(t *testing.T, v any) []byte {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestConfigViewWithoutAFile(t *testing.T) {
	b, _ := configBridge(t, "")
	v, _ := b.configOf(t)
	if v.Problem != "" || len(v.RestartNeeded) != 0 || !v.Canary || v.NotifyURL != nil {
		t.Errorf("%+v", v)
	}
	if len(v.Orchestrators) != 1 || v.Orchestrators[0].Name != "default" || len(v.LaunchProfiles) != 3 {
		t.Errorf("the defaults: %+v %+v", v.Orchestrators, v.LaunchProfiles)
	}
	// without a config dir there is nothing to edit
	t.Setenv("HERDR_PLUGIN_CONFIG_DIR", "")
	cfg := loadConfig()
	cfg.StateDir = t.TempDir()
	if v, _ = startBridge(t, cfg, nil, nil).configOf(t); !strings.Contains(v.Problem, "without a config dir") {
		t.Errorf("no config dir: %+v", v)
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

// The app's screens count on there always being a Desk: with none configured (no file, no "orchestrators", an
// empty list, or only entries the bridge can't use) the bridge runs one, named default, on the default account. A
// first open of the app is that Desk, stopped, with its Start; the web's screen for no Desk at all (routes.ts's
// `none`) is for a bridge that sends none, which this one never does.
func TestNoDeskConfiguredIsTheDefaultOne(t *testing.T) {
	for _, text := range []string{"", `{}`, `{"orchestrators": []}`, `{"orchestrators": [{"name": "not a name"}, "nor this"]}`} {
		b, _ := configBridge(t, text)
		status, body, _ := b.do(t, "GET", "/api/state", b.token, nil)
		var state ClientState
		if err := json.Unmarshal([]byte(body), &state); status != 200 || err != nil {
			t.Fatalf("%q: state: %d %s %v", text, status, body, err)
		}
		if len(state.Orchestrators) != 1 || state.Orchestrators[0].Name != "default" || state.Orchestrators[0].PaneID != nil || state.Orchestrators[0].Headless.Status != "stopped" {
			t.Errorf("%q: the State's Desks: %+v", text, state.Orchestrators)
		}
		if v, _ := b.configOf(t); len(v.Orchestrators) != 1 || v.Orchestrators[0].Name != "default" || v.Orchestrators[0].ClaudeConfigDir != "" {
			t.Errorf("%q: the config's Desks: %+v", text, v.Orchestrators)
		}
	}
}
