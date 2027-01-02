package desk

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
)

func fromJSON(t *testing.T, s string) any {
	t.Helper()
	var v any
	if err := json.Unmarshal([]byte(s), &v); err != nil {
		t.Fatal(err)
	}
	return v
}

// logged sends the package's log lines to a buffer for the test.
func logged(t *testing.T) *strings.Builder {
	var b strings.Builder
	was := Logf
	Logf = func(format string, args ...any) { fmt.Fprintf(&b, format+"\n", args...) }
	t.Cleanup(func() { Logf = was })
	return &b
}

func TestParseOrchestrators(t *testing.T) {
	const home, data = "/home/u", "/home/u/.local/share/herdr-yoicks"
	def := func(name, label string, env map[string]string) OrchestratorDef {
		return OrchestratorDef{Name: name, Label: label, Desk: data + "/desks/" + name, Dir: data + "/desks/" + name + "/orchestrator", Env: env, AutoCompact: DefaultAutoCompact}
	}
	broken := []any{map[string]any{"name": "c", "env": unreadable("c's env.json isn't a JSON object")}}
	for name, c := range map[string]struct {
		raw  any
		want []OrchestratorDef
	}{
		"each its Desk and env, ~ expanded": {fromJSON(t, `[{"name": "personal", "label": "Personal"},
			{"name": "work", "label": " Work ", "env": {"CLAUDE_CONFIG_DIR": "~/.config/claude/work", "OTHER": "/x"}}]`),
			[]OrchestratorDef{def("personal", "Personal", map[string]string{}), def("work", "Work", map[string]string{"CLAUDE_CONFIG_DIR": "/home/u/.config/claude/work", "OTHER": "/x"})}},
		"labelled by its name, string vars with plain names": {fromJSON(t, `[{"name": "w", "env": {"BAD-NAME": "x", "N": 1, "OK": "y"}}]`),
			[]OrchestratorDef{def("w", "w", map[string]string{"OK": "y"})}},
		"malformed entries and repeated names dropped": {fromJSON(t, `[null, "x", {"label": "no name"}, {"name": "../up"}, {"name": "a b"}, {"name": "ok"}, {"name": "ok", "label": "again"}]`),
			[]OrchestratorDef{def("ok", "ok", map[string]string{})}},
		"repos absolute, once each": {fromJSON(t, `[{"name": "r", "repos": ["~/src/app", "relative/dir", 3, "/srv/site/", "~/src/app"]}]`),
			[]OrchestratorDef{{Name: "r", Label: "r", Desk: data + "/desks/r", Dir: data + "/desks/r/orchestrator", Env: map[string]string{}, Repos: []string{"/home/u/src/app", "/srv/site"}, AutoCompact: DefaultAutoCompact}}},
		"files that can't be read: its problem": {broken,
			[]OrchestratorDef{{Name: "c", Label: "c", Desk: data + "/desks/c", Dir: data + "/desks/c/orchestrator", Env: map[string]string{}, Problem: "c's env.json isn't a JSON object", AutoCompact: DefaultAutoCompact}}},
		"auto_compact: off, its own, or the default for one it can.t take": {fromJSON(t, `[{"name": "a", "auto_compact": 0}, {"name": "b", "auto_compact": 80000},
			{"name": "c", "auto_compact": 1000}, {"name": "d", "auto_compact": 80000.5}, {"name": "e", "auto_compact": "80000"}, {"name": "f", "auto_compact": false}]`),
			[]OrchestratorDef{func() OrchestratorDef { d := def("a", "a", map[string]string{}); d.AutoCompact = 0; return d }(),
				func() OrchestratorDef { d := def("b", "b", map[string]string{}); d.AutoCompact = 80000; return d }(),
				def("c", "c", map[string]string{}), def("d", "d", map[string]string{}), def("e", "e", map[string]string{}), def("f", "f", map[string]string{})}},
		"color: one of DeskColors, else none": {fromJSON(t, `[{"name": "a", "color": "cyan"}, {"name": "b", "color": "chartreuse"}, {"name": "c", "color": 3}, {"name": "d", "color": " red"}]`),
			[]OrchestratorDef{func() OrchestratorDef { d := def("a", "a", map[string]string{}); d.Color = "cyan"; return d }(),
				def("b", "b", map[string]string{}), def("c", "c", map[string]string{}), def("d", "d", map[string]string{})}},
		"nothing: one named default": {nil, []OrchestratorDef{def("default", "", map[string]string{})}},
		"nothing usable: the same":   {fromJSON(t, `[{"name": "bad/name"}]`), []OrchestratorDef{def("default", "", map[string]string{})}},
	} {
		if got := parseOrchestrators(c.raw, home, data); !reflect.DeepEqual(got, c.want) {
			t.Errorf("%s: %#v", name, got)
		}
	}
}

// How a Desk runs, as its desk.json says it by hand: what a key can't be is its problem, which its Start gives, never a
// Desk run as if the key weren't there.
func TestParseRun(t *testing.T) {
	for raw, want := range map[string]OrchestratorDef{
		`{}`:                 {},
		`{"billing": "any"}`: {AnyBilling: true},
		`{"Billing": "any"}`: {}, // another key
		`{"command": ["~/bin/wrap.sh", "-q", "--from", "~/wrap.json"]}`: {Command: []string{"/home/u/bin/wrap.sh", "-q", "--from", "/home/u/wrap.json"}},
		`{"command": ["nice", "claude"]}`:                               {Command: []string{"nice", "claude"}},
		`{"tools": ["mcp__shell__run", "WebFetch"]}`:                    {Tools: []string{"mcp__shell__run", "WebFetch"}},

		`{"billing": "subscription"}`:                  {Problem: `its desk.json's "billing" must be "any"`},
		`{"billing": true}`:                            {Problem: `"billing"`},
		`{"billing": null}`:                            {Problem: `"billing"`},
		`{"command": "claude"}`:                        {Problem: `its desk.json's "command" must be a list of words`},
		`{"command": []}`:                              {Problem: `"command"`},
		`{"command": ["claude", 1]}`:                   {Problem: `"command"`},
		`{"command": ["claude", ""]}`:                  {Problem: `"command"`},
		`{"command": ["bin/wrap.sh"]}`:                 {Problem: `a path starting with / or ~/`},
		`{"tools": "WebFetch"}`:                        {Problem: `its desk.json's "tools" must be a list of tools' names`},
		`{"tools": []}`:                                {Problem: `"tools"`},
		`{"tools": ["Bash(git *)"]}`:                   {Problem: `"tools"`},
		`{"tools": ["WebFetch,Bash"]}`:                 {Problem: `"tools"`},
		`{"tools": ["--allowedTools"]}`:                {Problem: `"tools"`},
		`{"tools": ["mcp__yoicks__agent_start"]}`:      {Problem: `none of yoicks' own`},
		`{"billing": "any", "tools": ["WebFetch", 1]}`: {AnyBilling: true, Problem: `"tools"`},
	} {
		var entry map[string]any
		if err := json.Unmarshal([]byte(raw), &entry); err != nil {
			t.Fatal(err)
		}
		entry["name"] = "side"
		got := parseOrchestrators([]any{entry}, "/home/u", "/d")[0]
		if got.AnyBilling != want.AnyBilling || !slices.Equal(got.Command, want.Command) || !slices.Equal(got.Tools, want.Tools) ||
			!strings.Contains(got.Problem, want.Problem) || (want.Problem == "") != (got.Problem == "") {
			t.Errorf("%s: %v %v %v %q", raw, got.AnyBilling, got.Command, got.Tools, got.Problem)
		}
		if _, msg := got.Refused(); msg != got.Problem {
			t.Errorf("%s: its Start says %q", raw, msg)
		}
	}
}

func TestParseProfiles(t *testing.T) {
	for raw, want := range map[string]map[string]LaunchProfile{
		`null`: DefaultProfiles, `"nope"`: DefaultProfiles, `[1, 2]`: DefaultProfiles,
		// added (its label ignored) and overriding a default; malformed ones and prototype names never a profile
		`{"claude-danger": {"argv": ["claude", "--dangerously-skip-permissions"], "label": "yolo"}, "codex": {"argv": ["codex", "--full-auto"]},
		  "a": {"argv": "claude"}, "b": {"argv": []}, "c": {"argv": ["ok", 1]}, "d": {}, "e": "string", "__proto__": {"argv": ["evil"]}}`: {
			"claude": DefaultProfiles["claude"], "opencode": DefaultProfiles["opencode"], "codex": {Argv: []string{"codex", "--full-auto"}},
			"claude-danger": {Argv: []string{"claude", "--dangerously-skip-permissions"}}},
	} {
		if got := ParseProfiles(fromJSON(t, raw)); !reflect.DeepEqual(got, want) {
			t.Errorf("%s: %v", raw, got)
		}
	}
}

func TestRefused(t *testing.T) {
	for k, want := range map[string]bool{"ANTHROPIC_API_KEY": true, "ANTHROPIC_AUTH_TOKEN": true, "CLAUDE_CODE_USE_VERTEX": true,
		"CLAUDE_CODE_USE_FOUNDRY": true, "AWS_BEARER_TOKEN_BEDROCK": true, "CLAUDE_CONFIG_DIR": false, "AWS_REGION": false} {
		if BillingVar(k) != want {
			t.Errorf("BillingVar(%s) != %v", k, want)
		}
	}
	for _, c := range []struct {
		def            OrchestratorDef
		kind, contains string
	}{
		{OrchestratorDef{Env: map[string]string{"CLAUDE_CONFIG_DIR": "/c", "GH_TOKEN": "t"}}, "", ""},
		{OrchestratorDef{Env: map[string]string{"CLAUDE_CODE_USE_BEDROCK": "1", "ANTHROPIC_API_KEY": "sk", "HOME": "/h"}}, "billing", "its env sets ANTHROPIC_API_KEY, CLAUDE_CODE_USE_BEDROCK: "},
		{OrchestratorDef{Env: map[string]string{"XDG_CONFIG_HOME": "/x", "HOME": "/h"}}, "env", "its env sets HOME, XDG_CONFIG_HOME: a headless orchestrator runs in the bridge's home"},
		{OrchestratorDef{Problem: "its env.json can't be read", Env: map[string]string{"ANTHROPIC_API_KEY": "sk"}}, "env", "its env.json can't be read"},
		// billing "any": its own key passes, and nothing else it refuses; a command or tools alone change none of it
		{OrchestratorDef{AnyBilling: true, Env: map[string]string{"ANTHROPIC_API_KEY": "sk"}}, "", ""},
		{OrchestratorDef{AnyBilling: true, Env: map[string]string{"ANTHROPIC_API_KEY": "sk", "HOME": "/h"}}, "env", "its env sets HOME: "},
		{OrchestratorDef{AnyBilling: true, Env: map[string]string{"CLAUDE_CONFIG_DIR": "claude/work"}}, "env", "a relative path"},
		{OrchestratorDef{Command: []string{"/bin/wrap"}, Tools: []string{"WebFetch"}, Env: map[string]string{"ANTHROPIC_API_KEY": "sk"}}, "billing", "its env sets ANTHROPIC_API_KEY: "},
		// Claude Code would take it from the Desk's dir, the bridge (its account, transcript, checks) from its own cwd
		{OrchestratorDef{Env: map[string]string{"CLAUDE_CONFIG_DIR": "claude/work"}}, "env", "its CLAUDE_CONFIG_DIR is a relative path: "},
	} {
		if kind, msg := c.def.Refused(); kind != c.kind || !strings.Contains(msg, c.contains) || (c.contains == "") != (msg == "") {
			t.Errorf("%v: %s %q", c.def, kind, msg)
		}
	}
}

func TestDirs(t *testing.T) {
	t.Setenv("HOME", "/home/u")
	t.Setenv("XDG_DATA_HOME", "")
	t.Setenv("XDG_STATE_HOME", "")
	if got := DataDir("/home/u") + " " + DefaultStateDir(); got != "/home/u/.local/share/herdr-yoicks /home/u/.local/state/herdr/plugins/y011d4.yoicks" {
		t.Error(got)
	}
	t.Setenv("XDG_DATA_HOME", "/xdg")
	t.Setenv("XDG_STATE_HOME", "/xdg")
	if got := DataDir("/home/u") + " " + DefaultStateDir(); got != "/xdg/herdr-yoicks /xdg/herdr/plugins/y011d4.yoicks" {
		t.Error(got)
	}
	def := OrchestratorDef{Name: "work"}.In("/d")
	if def.Desk != "/d/desks/work" || def.Dir != "/d/desks/work/orchestrator" || def.StateFile("todos.json") != "/d/desks/work/state/todos.json" {
		t.Errorf("%+v", def)
	}
}

// Fenced is every Desk's account and Codex home, the running ones' and those on disk now (one added since the start),
// and the plugin's own dirs; no other variable, nor an empty dir.
func TestFenced(t *testing.T) {
	data := t.TempDir()
	writeDesk(t, data, "side", `{}`, `{"CLAUDE_CONFIG_DIR": "/acc/side", "TOKEN": "/not/a/dir"}`)
	c := Config{File: "/cfg/config.json", StateDir: "/state", DataDir: data, Orchestrators: []OrchestratorDef{
		{Name: "work", Env: map[string]string{"CLAUDE_CONFIG_DIR": "/acc/work", "CODEX_HOME": "/codex/work", "OTHER": "/x"}},
		{Name: "default", Env: map[string]string{}},
	}}
	got := c.Fenced()
	slices.Sort(got)
	if want := []string{"/acc/side", "/acc/work", "/cfg", "/codex/work", "/state", data}; !reflect.DeepEqual(got, slices.Sorted(slices.Values(want))) {
		t.Errorf("got %v, want %v", got, want)
	}
	if got := (Config{}).Fenced(); len(got) != 0 { // a test's Config: nothing of a disk, no empty dir
		t.Errorf("an empty Config: %q", got)
	}
}

// writeDesk makes a Desk in data: its desk.json and env.json as given ("" = none).
func writeDesk(t *testing.T, data, name, deskJSON, envJSON string) string {
	t.Helper()
	dir := filepath.Join(data, "desks", name)
	os.MkdirAll(dir, 0o700)
	for f, text := range map[string]string{"desk.json": deskJSON, "env.json": envJSON} {
		if text != "" {
			if err := os.WriteFile(filepath.Join(dir, f), []byte(text), 0o600); err != nil {
				t.Fatal(err)
			}
		}
	}
	return dir
}

// The bridge starts on config.json with the Desks as its orchestrators: each dir of desks/ with a desk.json, in desk_order and
// the rest by name, its env env.json's; a dir without desk.json, or under a name that can't be one, is no Desk; one whose
// env.json doesn't parse is refused, never run without its env; and an orchestrators config.json has itself isn't read.
// The listen address is loopback by default (remote access is Tailscale's job), and the environment overrides the file.
func TestLoad(t *testing.T) {
	dir, data := t.TempDir(), t.TempDir()
	for k, v := range map[string]string{"HERDR_PLUGIN_CONFIG_DIR": dir, "XDG_DATA_HOME": data, "HERDR_YOICKS_HOST": "", "HERDR_YOICKS_PORT": "",
		"HERDR_PLUGIN_STATE_DIR": "/st", "HERDR_SOCKET_PATH": "/s.sock"} {
		t.Setenv(k, v)
	}
	if c := Load(); c.Host != "127.0.0.1" || c.Port != 8390 || c.File != filepath.Join(dir, "config.json") || c.StateDir != "/st" || c.SocketPath != "/s.sock" ||
		len(c.Orchestrators) != 1 || c.Orchestrators[0].Name != "default" {
		t.Errorf("no file: %+v", c)
	}
	os.WriteFile(filepath.Join(dir, "config.json"), []byte(`{"desk_order": ["b", "gone", "a"], "orchestrators": [{"name": "z"}], "host": "0.0.0.0", "port": 8391.5,
		"notify_url": "https://n.example/t", "public_url": " https://pc.example/ "}`), 0o600)
	data = filepath.Join(data, "herdr-yoicks")
	writeDesk(t, data, "a", `{"label": "A"}`, `{"CLAUDE_CONFIG_DIR": "/c/a", "TOKEN": "new"}`)
	writeDesk(t, data, "b", `{}`, `{"CODEX_HOME": "/x/b", "N": 5}`)
	writeDesk(t, data, "c", `{"label": "C"}`, `{`)
	writeDesk(t, data, "d", "", `{"X": "1"}`)
	writeDesk(t, data, "bad.name", `{}`, "")
	type got struct {
		name, label, problem string
		env                  map[string]string
	}
	var all []got
	c := Load()
	for _, d := range c.Orchestrators {
		all = append(all, got{d.Name, d.Label, d.Problem, d.Env})
		if d.Desk != filepath.Join(data, "desks", d.Name) {
			t.Errorf("%s's Desk: %s", d.Name, d.Desk)
		}
	}
	want := []got{{"b", "b", "", map[string]string{"CODEX_HOME": "/x/b"}}, {"a", "A", "", map[string]string{"CLAUDE_CONFIG_DIR": "/c/a", "TOKEN": "new"}},
		{"c", "C", "c's env.json isn't a JSON object: it won't start. Fix it at the PC", map[string]string{}}}
	if !reflect.DeepEqual(all, want) || c.Host != "0.0.0.0" || c.Port != -1 || *c.NotifyURL != "https://n.example/t" || *c.PublicURL != "https://pc.example" {
		t.Errorf("got %+v %+v", all, c)
	}
	if kind, msg := c.Orchestrators[2].Refused(); kind != "env" || msg != want[2].problem {
		t.Errorf("c's start: %s %s", kind, msg)
	}
	t.Setenv("HERDR_YOICKS_HOST", "::1")
	t.Setenv("HERDR_YOICKS_PORT", " 8400x")
	if c := Load(); c.Host != "::1" || c.Port != 8400 {
		t.Errorf("the environment's: %s %d", c.Host, c.Port)
	}
	os.WriteFile(filepath.Join(dir, "config.json"), []byte(`{`), 0o600)
	if file, ok := readFileConfig(filepath.Join(dir, "config.json")); ok || file != nil {
		t.Errorf("a broken file: %v %v", file, ok)
	}
}

// A config.json others can read (made by hand: 0644) is made 0600 at the bridge's start and each minute, told once in the
// log, and a Desk's dir and files the same; a symlink is left alone, its target too. A chmod that fails is told once, not
// each minute: again once it fails another way, once the file was tight, or for another file in its place.
func TestTighten(t *testing.T) {
	log := logged(t)
	dir, data := t.TempDir(), t.TempDir()
	os.Chmod(data, 0o700) // t.TempDir's is 0755 under the usual umask
	path := filepath.Join(dir, "config.json")
	Tighten(path, data) // none: nothing to do
	os.WriteFile(path, []byte("{}\n"), 0o644)
	os.Chmod(path, 0o644) // whatever the umask
	desk := writeDesk(t, data, "work", "{}\n", "{}\n")
	os.Chmod(desk, 0o755)
	for _, f := range []string{"desk.json", "env.json"} {
		os.Chmod(filepath.Join(desk, f), 0o644)
	}
	removed := filepath.Join(data, "removed")
	os.Mkdir(removed, 0o755)
	for _, d := range []string{data, filepath.Join(data, "desks"), removed} { // made before the bridge made them 0700
		os.Chmod(d, 0o755)
	}
	Tighten(path, data)
	Tighten(path, data) // already tight: no second line
	for p, want := range map[string]os.FileMode{path: 0o600, desk: 0o700, filepath.Join(desk, "desk.json"): 0o600, filepath.Join(desk, "env.json"): 0o600,
		data: 0o700, filepath.Join(data, "desks"): 0o700, removed: 0o700} {
		if info, _ := os.Stat(p); info.Mode().Perm() != want {
			t.Errorf("%s: %v", p, info.Mode())
		}
	}
	if !strings.HasPrefix(log.String(), "[config] "+path+" was 0644: now 0600 (it may hold a Desk's secrets)\n") || strings.Count(log.String(), "\n") != 7 {
		t.Errorf("log: %q", log.String())
	}
	target, link := filepath.Join(dir, "elsewhere.json"), filepath.Join(dir, "linked.json")
	os.WriteFile(target, []byte("{}\n"), 0o644)
	os.Chmod(target, 0o644)
	os.Symlink(target, link)
	if Tighten(link, ""); strings.Count(log.String(), "\n") != 7 {
		t.Errorf("a symlink: %q", log.String())
	}

	refuse := errors.New("operation not permitted")
	chmod = func(string, os.FileMode) error { return refuse }
	defer func() { chmod = os.Chmod }()
	cant := func() int { return strings.Count(log.String(), path+" is readable by others (0644), and could not") }
	os.Chmod(path, 0o644)
	Tighten(path, data)
	Tighten(path, data)
	if cant() != 1 {
		t.Errorf("a failing chmod, each minute: told %d times", cant())
	}
	refuse = errors.New("read-only file system")
	Tighten(path, data)
	chmod = os.Chmod
	Tighten(path, data)
	chmod = func(string, os.FileMode) error { return refuse }
	os.Chmod(path, 0o644)
	Tighten(path, data)
	if cant() != 3 {
		t.Errorf("another error, then once it was tight: told %d times", cant())
	}
	os.WriteFile(path+".new", []byte("{}\n"), 0o644) // made while the old one is there: never its inode
	os.Chmod(path+".new", 0o644)
	os.Rename(path+".new", path)
	Tighten(path, data)
	Tighten(path, data)
	if n := cant(); n != 4 {
		t.Errorf("told %d times, want 4", n)
	}
	// a stat that fails but for a missing file (its dir unreadable a moment) forgets nothing: the same file, not told
	if os.Getuid() != 0 { // root reads it all the same
		os.Chmod(dir, 0)
		Tighten(path, data)
		os.Chmod(dir, 0o700)
		if Tighten(path, data); cant() != 4 {
			t.Errorf("after a stat that failed: told %d times", cant())
		}
	}
}

// The web has the same palette (Settings' picker, settings/DeskSettings.tsx's DESK_COLORS, in the same order) and a
// shade for each (style.css's [data-desk-color=…] rules, whose contrast web/src/theme.test.ts checks).
func TestDeskColorsInTheWeb(t *testing.T) {
	read := func(name string) string {
		b, err := os.ReadFile(filepath.Join("..", "..", "web", name))
		if err != nil {
			t.Fatal(err)
		}
		return string(b)
	}
	quoted := make([]string, len(DeskColors))
	for i, c := range DeskColors {
		quoted[i] = "'" + c + "'"
	}
	if list := "DESK_COLORS = [" + strings.Join(quoted, ", ") + "]"; !strings.Contains(read("src/settings/DeskSettings.tsx"), list) {
		t.Errorf("DeskSettings.tsx has no %s", list)
	}
	css := read("style.css")
	for _, c := range DeskColors {
		if !strings.Contains(css, "[data-desk-color="+c+"]") {
			t.Errorf("style.css has no shade for %s", c)
		}
	}
}
