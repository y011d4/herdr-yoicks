package bridge

// A port of server/test/config.test.ts.

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestConfig(t *testing.T) {
	const home = "/home/u"
	const data = "/home/u/.local/share/herdr-yoicks"
	fromJSON := func(t *testing.T, s string) any {
		t.Helper()
		var v any
		if err := json.Unmarshal([]byte(s), &v); err != nil {
			t.Fatal(err)
		}
		return v
	}
	eq := func(t *testing.T, got, want any) {
		t.Helper()
		if !reflect.DeepEqual(got, want) {
			t.Errorf("got %#v, want %#v", got, want)
		}
	}

	t.Run("parseOrchestrators", func(t *testing.T) {
		t.Run("gives each entry its Home, <data>/homes/<name> (its cwd in it), and its env (~ expanded)", func(t *testing.T) {
			eq(t, parseOrchestrators(fromJSON(t, `[
				{"name": "personal", "label": "Personal"},
				{"name": "work", "label": " Work ", "env": {"CLAUDE_CONFIG_DIR": "~/.config/claude/work", "OTHER": "/x"}}
			]`), home, data), []OrchestratorDef{
				{Name: "personal", Label: "Personal", Home: data + "/homes/personal", Dir: data + "/homes/personal/orchestrator", Env: map[string]string{}},
				{Name: "work", Label: "Work", Home: data + "/homes/work", Dir: data + "/homes/work/orchestrator", Env: map[string]string{"CLAUDE_CONFIG_DIR": "/home/u/.config/claude/work", "OTHER": "/x"}},
			})
		})

		t.Run("labels an entry by its name, and keeps only string env vars with plain names", func(t *testing.T) {
			eq(t, parseOrchestrators(fromJSON(t, `[{"name": "w", "env": {"BAD-NAME": "x", "N": 1, "OK": "y"}}]`), home, data),
				[]OrchestratorDef{{Name: "w", Label: "w", Home: data + "/homes/w", Dir: data + "/homes/w/orchestrator", Env: map[string]string{"OK": "y"}}})
		})

		t.Run(`"mode" is no longer read: every entry runs headless, one other than "headless" told once in the log`, func(t *testing.T) {
			logged := captureLog(t)
			// what this bridge already told (another run of this test, in one process)
			modeMu.Lock()
			told := modeTold
			modeTold = map[string]bool{}
			modeMu.Unlock()
			defer func() { modeMu.Lock(); modeTold = told; modeMu.Unlock() }()
			eq(t, parseOrchestrators(fromJSON(t, `[{"name": "h", "mode": "headless"}, {"name": "t", "mode": "tui"}, {"name": "n"}]`), home, data),
				[]OrchestratorDef{
					{Name: "h", Label: "h", Home: data + "/homes/h", Dir: data + "/homes/h/orchestrator", Env: map[string]string{}},
					{Name: "t", Label: "t", Home: data + "/homes/t", Dir: data + "/homes/t/orchestrator", Env: map[string]string{}},
					{Name: "n", Label: "n", Home: data + "/homes/n", Dir: data + "/homes/n/orchestrator", Env: map[string]string{}},
				})
			told1 := `[config] orchestrator t: "mode": "tui" is no longer read: it runs headless, as every Home does` + "\n"
			eq(t, logged.String(), told1)
			// read again (the bridge reads the file each minute): told once per bridge
			parseOrchestrators(fromJSON(t, `[{"name": "t", "mode": "tui"}]`), home, data)
			eq(t, logged.String(), told1)
		})

		t.Run("drops malformed entries and repeated names", func(t *testing.T) {
			out := parseOrchestrators(fromJSON(t, `[null, "x", {"label": "no name"}, {"name": "../up"}, {"name": "a b"}, {"name": "ok"}, {"name": "ok", "label": "again"}]`),
				home, data)
			got := [][2]string{}
			for _, o := range out {
				got = append(got, [2]string{o.Name, o.Label})
			}
			eq(t, got, [][2]string{{"ok", "ok"}})
		})

		t.Run("with nothing configured or left over, is one orchestrator named default", func(t *testing.T) {
			def := []OrchestratorDef{{Name: "default", Label: "", Home: data + "/homes/default", Dir: data + "/homes/default/orchestrator", Env: map[string]string{}}}
			eq(t, parseOrchestrators(nil, home, data), def)
			eq(t, parseOrchestrators(fromJSON(t, `[{"name": "bad/name"}]`), home, data), def)
		})
	})
}

// Remote access is Tailscale's job: with nothing configured the bridge listens on
// loopback only (CLAUDE.md, security invariants).
func TestTheDefaultListenAddressIsLoopback(t *testing.T) {
	t.Setenv("HERDR_PLUGIN_CONFIG_DIR", t.TempDir()) // no config.json
	t.Setenv("HERDR_YOICKS_HOST", "")
	t.Setenv("HERDR_YOICKS_PORT", "")
	if c := loadConfig(); c.Host != "127.0.0.1" || c.Port != 8390 {
		t.Errorf("default listen address %s:%d, want 127.0.0.1:8390", c.Host, c.Port)
	}
}

func TestDataDir(t *testing.T) {
	t.Setenv("XDG_DATA_HOME", "/xdg")
	if got, want := dataDir("/home/u"), "/xdg/herdr-yoicks"; got != want {
		t.Errorf("XDG_DATA_HOME: %s, want %s", got, want)
	}
	t.Setenv("XDG_DATA_HOME", "")
	if got, want := dataDir("/home/u"), "/home/u/.local/share/herdr-yoicks"; got != want {
		t.Errorf("no XDG_DATA_HOME: %s, want %s", got, want)
	}
}

// A config.json others can read (made by hand: 0644) is made 0600 at the bridge's start and each
// minute, told once in the log; a symlink is left alone, its target too.
func TestTightenConfig(t *testing.T) {
	logged := captureLog(t)
	dir := t.TempDir()
	path := filepath.Join(dir, "config.json")
	tightenConfig(path) // none: nothing to do
	os.WriteFile(path, []byte("{}\n"), 0o644)
	os.Chmod(path, 0o644) // whatever the umask
	tightenConfig(path)
	if info, _ := os.Stat(path); info.Mode().Perm() != 0o600 {
		t.Errorf("mode: %v, want 0600", info.Mode())
	}
	tightenConfig(path) // already tight: no second line
	if got, want := logged.String(), "[config] "+path+" was 0644: now 0600 (it may hold a Home's secrets)\n"; got != want {
		t.Errorf("log: %q, want %q", got, want)
	}
	// env.json beside it, the same
	envFile := filepath.Join(dir, "env.json")
	os.WriteFile(envFile, []byte("{}\n"), 0o644)
	os.Chmod(envFile, 0o644)
	tightenConfig(path)
	if info, _ := os.Stat(envFile); info.Mode().Perm() != 0o600 || !strings.HasSuffix(logged.String(), envFile+" was 0644: now 0600 (it may hold a Home's secrets)\n") {
		t.Errorf("env.json: %v; log %q", info.Mode(), logged.String())
	}

	target := filepath.Join(dir, "elsewhere.json")
	os.WriteFile(target, []byte("{}\n"), 0o644)
	os.Chmod(target, 0o644)
	link := filepath.Join(dir, "linked.json")
	os.Symlink(target, link)
	tightenConfig(link)
	if info, _ := os.Stat(target); info.Mode().Perm() != 0o644 {
		t.Errorf("a symlink's target: %v, want it as it was", info.Mode())
	}
	if strings.Count(logged.String(), "\n") != 2 {
		t.Errorf("log after the symlink: %q", logged.String())
	}
}

// The bridge starts on config.json with env.json's env laid over each Home's: env.json's value wins a variable both
// have, what only config.json has (from before env.json) is still read, and a name that is no Home is no Home.
func TestLoadConfigEnvFile(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("HERDR_PLUGIN_CONFIG_DIR", dir)
	os.WriteFile(filepath.Join(dir, "config.json"), []byte(`{"orchestrators": [{"name": "a", "env": {"CLAUDE_CONFIG_DIR": "/c/a", "TOKEN": "old"}}, {"name": "b"}]}`), 0o600)
	os.WriteFile(filepath.Join(dir, "env.json"), []byte(`{"a": {"TOKEN": "new"}, "b": {"CODEX_HOME": "/x/b", "N": 5}, "c": {"X": "1"}}`), 0o600)
	got := map[string]map[string]string{}
	for _, d := range loadConfig().Orchestrators {
		got[d.Name] = d.Env
	}
	if want := map[string]map[string]string{"a": {"CLAUDE_CONFIG_DIR": "/c/a", "TOKEN": "new"}, "b": {"CODEX_HOME": "/x/b"}}; !reflect.DeepEqual(got, want) {
		t.Errorf("env: %v, want %v", got, want)
	}
}
