package desk

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/y011d4/herdr-yoicks/internal/schedule"
)

func TestRestartKeys(t *testing.T) {
	base := func() Config {
		return Config{Host: "127.0.0.1", Port: 8390, LaunchProfiles: ParseProfiles(nil),
			Orchestrators: []OrchestratorDef{{Name: "a", Label: "A", Env: map[string]string{"CLAUDE_CONFIG_DIR": "/c"}}, {Name: "b", Env: map[string]string{}}}}
	}
	for name, c := range map[string]struct {
		edit func(*Config)
		want []string
	}{
		"nothing":             {func(*Config) {}, []string{}},
		"what the CLI reads":  {func(c *Config) { c.PublicURL = new("https://x.example") }, []string{}},
		"the port":            {func(c *Config) { c.Port = 8391 }, []string{"port"}},
		"the host":            {func(c *Config) { c.Host = "0.0.0.0" }, []string{"host"}},
		"ntfy":                {func(c *Config) { c.NotifyURL = new("https://ntfy.example/t") }, []string{"notify_url"}},
		"a label":             {func(c *Config) { c.Orchestrators[0].Label = "Other" }, []string{"orchestrators"}},
		"a label as its name": {func(c *Config) { c.Orchestrators[1].Label = "b" }, []string{}},
		"its repos":           {func(c *Config) { c.Orchestrators[0].Repos = []string{"/r"} }, []string{}},
		"an env":              {func(c *Config) { c.Orchestrators[0].Env = map[string]string{"CLAUDE_CONFIG_DIR": "/d"} }, []string{"orchestrators"}},
		"its billing":         {func(c *Config) { c.Orchestrators[0].AnyBilling = true }, []string{"orchestrators"}},
		"its command":         {func(c *Config) { c.Orchestrators[0].Command = []string{"/bin/wrap"} }, []string{"orchestrators"}},
		"its tools":           {func(c *Config) { c.Orchestrators[0].Tools = []string{"WebFetch"} }, []string{"orchestrators"}},
		"the order":           {func(c *Config) { slices.Reverse(c.Orchestrators) }, []string{"orchestrators"}},
		"one more":            {func(c *Config) { c.Orchestrators = append(c.Orchestrators, OrchestratorDef{Name: "c"}) }, []string{"orchestrators"}},
		"a profile":           {func(c *Config) { c.LaunchProfiles["x"] = LaunchProfile{Argv: []string{"claude", "-x"}} }, []string{"launch_profiles"}},
		"several, in order":   {func(c *Config) { c.Port, c.Orchestrators[1].Label = 1, "B" }, []string{"port", "orchestrators"}},
	} {
		disk := base()
		c.edit(&disk)
		if got := RestartKeys(base(), disk); !slices.Equal(got, c.want) {
			t.Errorf("%s: %v, want %v", name, got, c.want)
		}
	}
}

// files is a config dir and a data dir for a test, with HOME, the environment's overrides and the time zone fixed.
func files(t *testing.T, config string) (file, data string) {
	t.Helper()
	home := t.TempDir()
	for k, v := range map[string]string{"HOME": home, "XDG_DATA_HOME": "", "HERDR_YOICKS_HOST": "", "HERDR_YOICKS_PORT": "", "TZ": "Asia/Tokyo"} {
		t.Setenv(k, v)
	}
	file = filepath.Join(t.TempDir(), "config.json")
	if config != "" {
		os.WriteFile(file, []byte(config), 0o600)
	}
	return file, DataDir(home)
}

// The view is the files' values (never the ntfy URL, nor a value of an env variable: their names), each Desk's problem,
// the profiles (the built-in ones first) and where the running bridge's address came from.
func TestView(t *testing.T) {
	const secret = "s3cret-topic-9f2"
	file, data := files(t, `{"port": 8399, "public_url": "https://pc.example.ts.net/", "notify_url": "https://user:hunter2@ntfy.example.net:8443/`+secret+`?auth=tok123",
	  "launch_profiles": {"claude-sonnet": {"argv": ["claude", "--model", "sonnet"]}, "codex": {"argv": ["codex", "--full-auto"]}}}`)
	writeDesk(t, data, "personal", `{"label": "Personal", "color": "violet", "repos": ["~/src/app"], "auto_compact": 0, "schedules": [{"id": "digest", "at": "18:00", "prompt": "x"}]}`, "")
	writeDesk(t, data, "work", `{}`, `{"CLAUDE_CONFIG_DIR": "~/.config/claude/work", "CODEX_HOME": "~/.config/codex/work", "GH_TOKEN": "ghp_neverShown"}`)
	writeDesk(t, data, "billed", `{}`, `{"ANTHROPIC_API_KEY": "sk-neverShown"}`)
	cfg := Config{Host: "127.0.0.1", Port: 8399}
	read, rev, problem, _ := DiskConfig(file, data)
	v := View(cfg, read, rev, problem, []string{"port"})
	body, _ := json.Marshal(v)
	home := os.Getenv("HOME")
	if v.Problem != "" || v.Rev == "" || !slices.Equal(v.RestartNeeded, []string{"port"}) || v.PublicURL != "https://pc.example.ts.net" || !v.Canary ||
		v.HomeDir != home || v.Timezone != "Asia/Tokyo" || v.Listen != (ConfigListen{Host: "127.0.0.1", Port: 8399, HostFrom: "default", PortFrom: "config"}) {
		t.Errorf("%+v", v)
	}
	if v.NotifyURL == nil || v.NotifyURL.Origin != "https://ntfy.example.net:8443" {
		t.Errorf("notify_url: %+v", v.NotifyURL)
	}
	for _, never := range []string{secret, "hunter2", "tok123", "ghp_neverShown", "sk-neverShown", "user:"} {
		if strings.Contains(string(body), never) {
			t.Errorf("the view has %q: %s", never, body)
		}
	}
	want := []ConfigDesk{
		{Name: "billed", Label: "billed", OtherEnv: []string{"ANTHROPIC_API_KEY"},
			Problem: "its env sets ANTHROPIC_API_KEY: a headless orchestrator never runs with billing or auth variables"},
		{Name: "personal", Label: "Personal", Color: "violet", OtherEnv: []string{}, Repos: []string{home + "/src/app"},
			Schedules: []schedule.Config{{Fields: schedule.Fields{ID: "digest", At: "18:00", Prompt: "x", Enabled: true, Days: []string{}}}}},
		{Name: "work", Label: "work", ClaudeConfigDir: "~/.config/claude/work", CodexHome: "~/.config/codex/work", OtherEnv: []string{"GH_TOKEN"},
			Problem: "its CLAUDE_CONFIG_DIR isn't a directory (yet)"},
	}
	for i := range want {
		if want[i].Schedules == nil {
			want[i].Schedules = []schedule.Config{}
		}
		if want[i].Repos == nil {
			want[i].Repos = []string{}
		}
		if want[i].Name != "personal" { // (its auto_compact 0: off)
			want[i].AutoCompact = DefaultAutoCompact
		}
		want[i].Templates = schedule.Templates(want[i].Name, want[i].Schedules)
	}
	if got, _ := json.Marshal(v.Orchestrators); string(got) != string(mustJSON(t, want)) {
		t.Errorf("orchestrators:\n%s\nwant\n%s", got, mustJSON(t, want))
	}
	profiles := []ConfigProfile{{"claude", []string{"claude"}, true}, {"codex", []string{"codex", "--full-auto"}, false},
		{"opencode", []string{"opencode"}, true}, {"claude-sonnet", []string{"claude", "--model", "sonnet"}, false}}
	if got, _ := json.Marshal(v.LaunchProfiles); string(got) != string(mustJSON(t, profiles)) {
		t.Errorf("profiles: %s", got)
	}
	// the environment's address, a host from the file, canary off, a notify_url that doesn't parse
	t.Setenv("HERDR_YOICKS_PORT", "8400")
	os.WriteFile(file, []byte(`{"host": "0.0.0.0", "canary": false, "notify_url": "::"}`), 0o600)
	read, rev, problem, _ = DiskConfig(file, data)
	if v = View(cfg, read, rev, problem, nil); v.Listen.HostFrom != "config" || v.Listen.PortFrom != "env" || v.Canary || v.NotifyURL == nil || v.NotifyURL.Origin != "" {
		t.Errorf("%+v", v)
	}
	t.Setenv("HERDR_YOICKS_HOST", "::1")
	if v = View(cfg, read, rev, problem, nil); v.Listen.HostFrom != "env" {
		t.Errorf("%+v", v.Listen)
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

// What the app can't edit, and what the bridge couldn't start on: a file that isn't JSON, one that can't be read, a
// symlink (read as the bridge reads it, not the app's to replace), a link to nothing, a Desk's broken env.json (its Desk
// refused), no config dir. The rev covers each Desk's files: an edit by hand, a Desk added, changes it.
func TestDiskConfig(t *testing.T) {
	file, data := files(t, "")
	file1, rev, problem, readable := DiskConfig(file, data)
	if rev != "" || problem != "" || !readable || len(file1["orchestrators"].([]any)) != 0 {
		t.Errorf("no file: %v %q %q %v", file1, rev, problem, readable)
	}
	os.WriteFile(file, []byte(`{"desk_order": ["b", "a"]}`), 0o600)
	writeDesk(t, data, "a", `{}`, "")
	_, rev1, _, _ := DiskConfig(file, data)
	writeDesk(t, data, "b", `{}`, "")
	read, rev2, _, _ := DiskConfig(file, data)
	writeDesk(t, data, "b", `{}`, `{"X": "1"}`)
	_, rev3, _, _ := DiskConfig(file, data)
	if rev1 == rev2 || rev2 == rev3 || rev1 == "" || read["orchestrators"].([]any)[0].(map[string]any)["name"] != "b" {
		t.Errorf("revs %s %s %s; %v", rev1, rev2, rev3, read)
	}
	for name, c := range map[string]struct {
		set      func()
		problem  string
		readable bool
	}{
		"a broken file": {func() { os.WriteFile(file, []byte(`{"port": 8399,`), 0o600) }, "config.json isn't a JSON object: the bridge would start on its defaults", false},
		"a symlink": {func() {
			target := filepath.Join(t.TempDir(), "dotfiles.json")
			os.WriteFile(target, []byte(`{"canary": false}`), 0o600)
			os.Remove(file)
			os.Symlink(target, file)
		}, "config.json isn't a regular file", true},
		"a link to nothing": {func() { os.Remove(file); os.Symlink(filepath.Join(t.TempDir(), "none"), file) }, "config.json isn't a regular file", true},
		"a dir":             {func() { os.Remove(file); os.Mkdir(file, 0o700) }, "config.json can't be read", false},
		"a broken env.json": {func() { os.Remove(file); writeDesk(t, data, "b", `{}`, `{`) }, "b's env.json isn't a JSON object: it won't start", true},
	} {
		c.set()
		if _, _, problem, readable := DiskConfig(file, data); !strings.HasPrefix(problem, c.problem) || readable != c.readable {
			t.Errorf("%s: %q %v", name, problem, readable)
		}
		os.RemoveAll(file)
		writeDesk(t, data, "b", `{}`, `{"X": "1"}`)
	}
	// a link is read through, as the bridge reads it; one to nothing reads as no file; a broken env.json's Desk is refused
	target := filepath.Join(t.TempDir(), "dotfiles.json")
	os.WriteFile(target, []byte(`{"canary": false}`), 0o600)
	os.Symlink(target, file)
	if read, _, _, _ := DiskConfig(file, data); read["canary"] != false {
		t.Errorf("through a link: %v", read)
	}
	os.Remove(target)
	writeDesk(t, data, "b", `{}`, `{`)
	read, _, problem, _ = DiskConfig(file, data)
	if v := View(Config{}, read, "", problem, nil); read["canary"] != nil || !strings.HasSuffix(v.Orchestrators[1].Problem, "it won't start. Fix it at the PC") {
		t.Errorf("a link to nothing, a broken env.json: %v %+v", read, v.Orchestrators)
	}
	if _, _, problem, readable := DiskConfig("", data); !strings.Contains(problem, "without a config dir") || !readable {
		t.Errorf("no config dir: %q", problem)
	}
}

func TestLocalZoneName(t *testing.T) {
	for tz, want := range map[string]string{":Asia/Tokyo": "Asia/Tokyo", "": "UTC"} {
		if t.Setenv("TZ", tz); localZoneName() != want {
			t.Errorf("TZ %q: %s", tz, localZoneName())
		}
	}
	if os.Unsetenv("TZ"); localZoneName() == "" { // /etc/localtime's, else its abbreviation now
		t.Error("no zone")
	}
}
