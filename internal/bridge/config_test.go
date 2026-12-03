package bridge

// A port of server/test/config.test.ts.

import (
	"encoding/json"
	"errors"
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
		t.Run("gives each entry its Desk, <data>/desks/<name> (its cwd in it), and its env (~ expanded)", func(t *testing.T) {
			eq(t, parseOrchestrators(fromJSON(t, `[
				{"name": "personal", "label": "Personal"},
				{"name": "work", "label": " Work ", "env": {"CLAUDE_CONFIG_DIR": "~/.config/claude/work", "OTHER": "/x"}}
			]`), home, data), []OrchestratorDef{
				{Name: "personal", Label: "Personal", Desk: data + "/desks/personal", Dir: data + "/desks/personal/orchestrator", Env: map[string]string{}},
				{Name: "work", Label: "Work", Desk: data + "/desks/work", Dir: data + "/desks/work/orchestrator", Env: map[string]string{"CLAUDE_CONFIG_DIR": "/home/u/.config/claude/work", "OTHER": "/x"}},
			})
		})

		t.Run("labels an entry by its name, and keeps only string env vars with plain names", func(t *testing.T) {
			eq(t, parseOrchestrators(fromJSON(t, `[{"name": "w", "env": {"BAD-NAME": "x", "N": 1, "OK": "y"}}]`), home, data),
				[]OrchestratorDef{{Name: "w", Label: "w", Desk: data + "/desks/w", Dir: data + "/desks/w/orchestrator", Env: map[string]string{"OK": "y"}}})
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
					{Name: "h", Label: "h", Desk: data + "/desks/h", Dir: data + "/desks/h/orchestrator", Env: map[string]string{}},
					{Name: "t", Label: "t", Desk: data + "/desks/t", Dir: data + "/desks/t/orchestrator", Env: map[string]string{}},
					{Name: "n", Label: "n", Desk: data + "/desks/n", Dir: data + "/desks/n/orchestrator", Env: map[string]string{}},
				})
			// its lines alone: the capture is the process's log, where a test before this one may still write a line
			modeLines := func() []string {
				var out []string
				for _, l := range strings.Split(logged.String(), "\n") {
					if strings.HasPrefix(l, "[config] orchestrator ") && strings.Contains(l, `: "mode": `) {
						out = append(out, l)
					}
				}
				return out
			}
			told1 := []string{`[config] orchestrator t: "mode": "tui" is no longer read: it runs headless, as every Desk does`}
			eq(t, modeLines(), told1)
			// read again (the bridge reads the file each minute): told once per bridge
			parseOrchestrators(fromJSON(t, `[{"name": "t", "mode": "tui"}]`), home, data)
			eq(t, modeLines(), told1)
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
			def := []OrchestratorDef{{Name: "default", Label: "", Desk: data + "/desks/default", Dir: data + "/desks/default/orchestrator", Env: map[string]string{}}}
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
	dir, data := t.TempDir(), t.TempDir()
	path := filepath.Join(dir, "config.json")
	tightenConfig(path, data) // none: nothing to do
	os.WriteFile(path, []byte("{}\n"), 0o644)
	os.Chmod(path, 0o644) // whatever the umask
	tightenConfig(path, data)
	if info, _ := os.Stat(path); info.Mode().Perm() != 0o600 {
		t.Errorf("mode: %v, want 0600", info.Mode())
	}
	tightenConfig(path, data) // already tight: no second line
	if got, want := logged.String(), "[config] "+path+" was 0644: now 0600 (it may hold a Desk's secrets)\n"; got != want {
		t.Errorf("log: %q, want %q", got, want)
	}
	// a Desk's dir and its two files, the same
	desk := filepath.Join(data, "desks", "work")
	os.MkdirAll(desk, 0o755)
	os.Chmod(desk, 0o755)
	for _, f := range []string{"desk.json", "env.json"} {
		os.WriteFile(filepath.Join(desk, f), []byte("{}\n"), 0o644)
		os.Chmod(filepath.Join(desk, f), 0o644)
	}
	tightenConfig(path, data)
	for p, want := range map[string]os.FileMode{desk: 0o700, filepath.Join(desk, "desk.json"): 0o600, filepath.Join(desk, "env.json"): 0o600} {
		if info, _ := os.Stat(p); info.Mode().Perm() != want || !strings.Contains(logged.String(), p+" was 0") {
			t.Errorf("%s: %v; log %q", p, info.Mode(), logged.String())
		}
	}

	target := filepath.Join(dir, "elsewhere.json")
	os.WriteFile(target, []byte("{}\n"), 0o644)
	os.Chmod(target, 0o644)
	link := filepath.Join(dir, "linked.json")
	os.Symlink(target, link)
	tightenConfig(link, "")
	if info, _ := os.Stat(target); info.Mode().Perm() != 0o644 {
		t.Errorf("a symlink's target: %v, want it as it was", info.Mode())
	}
	if strings.Count(logged.String(), "\n") != 4 {
		t.Errorf("log after the symlink: %q", logged.String())
	}

	// a chmod that fails (a file of another user's) is told once, not each minute; again once it fails another way,
	// or after the file was made tight
	refuse := errors.New("operation not permitted")
	chmod = func(string, os.FileMode) error { return refuse }
	defer func() { chmod = os.Chmod }()
	os.Chmod(path, 0o644)
	cantLines := func() int { return strings.Count(logged.String(), path+" is readable by others (0644), and could not") }
	tightenConfig(path, data)
	tightenConfig(path, data)
	if n := cantLines(); n != 1 {
		t.Errorf("a failing chmod, each minute: told %d times, want once", n)
	}
	refuse = errors.New("read-only file system")
	tightenConfig(path, data)
	chmod = os.Chmod
	tightenConfig(path, data)
	chmod = func(string, os.FileMode) error { return refuse }
	os.Chmod(path, 0o644)
	tightenConfig(path, data)
	if n := cantLines(); n != 3 {
		t.Errorf("another error, then once it was tight: told %d times in all, want 3", n)
	}
	// another file put in its place (a script's), failing the same way: told too
	os.WriteFile(path+".new", []byte("{}\n"), 0o644) // made while the old one is there: never its inode
	os.Chmod(path+".new", 0o644)
	os.Rename(path+".new", path)
	tightenConfig(path, data)
	tightenConfig(path, data)
	if n := cantLines(); n != 4 {
		t.Errorf("another file in its place: told %d times in all, want 4", n)
	}
	// a stat that fails but for a missing file (its dir unreadable a moment) forgets nothing: the same file, not told
	if os.Getuid() != 0 { // root reads it all the same
		os.Chmod(dir, 0)
		tightenConfig(path, data)
		os.Chmod(dir, 0o700)
		tightenConfig(path, data)
		if n := cantLines(); n != 4 {
			t.Errorf("after a stat that failed: told %d times in all, want 4", n)
		}
	}
}

// The bridge starts on config.json with the Desks as its orchestrators: each dir of desks/ with a desk.json, in desk_order and
// the rest by name, its env env.json's (over one its desk.json may still have); a dir without desk.json, or under a name
// that can't be one, is no Desk; one whose env.json doesn't parse is refused, never run without its env; and an
// orchestrators config.json still has (the start moves it into the Desks) isn't read.
func TestLoadConfigDesks(t *testing.T) {
	dir, data := t.TempDir(), t.TempDir()
	t.Setenv("HERDR_PLUGIN_CONFIG_DIR", dir)
	t.Setenv("XDG_DATA_HOME", data)
	os.WriteFile(filepath.Join(dir, "config.json"), []byte(`{"desk_order": ["b", "gone", "a"], "orchestrators": [{"name": "z"}]}`), 0o600)
	desk := func(name, deskJSON, envJSON string) {
		d := filepath.Join(data, "herdr-yoicks", "desks", name)
		os.MkdirAll(d, 0o700)
		if deskJSON != "" {
			os.WriteFile(filepath.Join(d, "desk.json"), []byte(deskJSON), 0o600)
		}
		if envJSON != "" {
			os.WriteFile(filepath.Join(d, "env.json"), []byte(envJSON), 0o600)
		}
	}
	desk("a", `{"label": "A", "env": {"CLAUDE_CONFIG_DIR": "/c/a", "TOKEN": "old"}}`, `{"TOKEN": "new"}`)
	desk("b", `{}`, `{"CODEX_HOME": "/x/b", "N": 5}`)
	desk("c", `{"label": "C"}`, `{`)
	desk("d", "", `{"X": "1"}`)
	desk("bad.name", `{}`, "")
	type got struct {
		name, label, problem string
		env                  map[string]string
	}
	var all []got
	for _, d := range loadConfig().Orchestrators {
		all = append(all, got{d.Name, d.Label, d.Problem, d.Env})
		if d.Desk != filepath.Join(data, "herdr-yoicks", "desks", d.Name) {
			t.Errorf("%s's Desk: %s", d.Name, d.Desk)
		}
	}
	want := []got{{"b", "b", "", map[string]string{"CODEX_HOME": "/x/b"}}, {"a", "A", "", map[string]string{"CLAUDE_CONFIG_DIR": "/c/a", "TOKEN": "new"}},
		{"c", "C", "c's env.json isn't a JSON object: it won't start. Fix it at the PC", map[string]string{}}}
	if !reflect.DeepEqual(all, want) {
		t.Errorf("got %+v, want %+v", all, want)
	}
	if kind, msg := (&headlessRunner{def: loadConfig().Orchestrators[2]}).refusedEnv(); kind != "env" || msg != want[2].problem {
		t.Errorf("c's start: %s %s", kind, msg)
	}
}
