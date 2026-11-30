package bridge

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestJSONObjectKeepsWhatItDoesNotTouch(t *testing.T) {
	const src = `{"b": 1, "a": {"y": [1, 2], "x": "é<>"}, "c": null, "b": 2}`
	obj, err := parseObject([]byte(src))
	if err != nil {
		t.Fatal(err)
	}
	// a key written twice: its last value, at its first place
	if got, _ := obj.MarshalJSON(); string(got) != `{"b":2,"a":{"y": [1, 2], "x": "é<>"},"c":null}` {
		t.Errorf("as read: %s", got)
	}
	obj.set("a", "new")
	obj.set("d", []string{"<"})
	obj.del("c")
	obj.del("nope")
	if got, _ := obj.MarshalJSON(); string(got) != `{"b":2,"a":"new","d":["<"]}` {
		t.Errorf("edited: %s", got)
	}
	for _, bad := range []string{``, `null`, `[]`, `"x"`, `{"a": 1`, `{"a": 1} {"b": 2}`, `{"a": 1} x`} {
		if _, err := parseObject([]byte(bad)); err == nil {
			t.Errorf("%q parsed", bad)
		}
	}
}

func (b *testBridge) patchConfig(t *testing.T, body string) (int, string) {
	t.Helper()
	status, out, _ := b.do(t, "PATCH", "/api/config", b.token, []byte(body))
	return status, out
}

func TestConfigPatch(t *testing.T) {
	const before = `{
  "port": 8399,
  "notify_url": "https://ntfy.example.net/s3cret",
  "pr_watch": false,
  "future_key": {"kept": [1, 2]},
  "orchestrators": [
    {"name": "personal", "label": "Personal", "mode": "headless"},
    "not an entry",
    {"name": "work", "env": {"GH_TOKEN": "ghp_kept", "CLAUDE_CONFIG_DIR": "/home/u/.config/claude/work"}, "label": "Work"},
    {"name": "bad name", "label": "ignored by the bridge"}
  ],
  "launch_profiles": {"claude-sonnet": {"argv": ["claude", "--model", "sonnet"], "label": "kept too"}}
}
`
	b, file := configBridge(t, before)
	t.Setenv("HOME", "/home/u")
	read := func() string {
		got, _ := os.ReadFile(file)
		return string(got)
	}
	rev := func() string { v, _ := b.configOf(t); return v.Rev }
	keys := func(text string) []string {
		var order []string
		obj, _ := parseObject([]byte(text))
		for _, m := range obj {
			order = append(order, m.Key)
		}
		return order
	}
	// as the start left it (prepareDesks): the Homes in their dirs (a mode is no longer read; what the bridge read no
	// Home of stays in the backup), the rest of config.json as it was, desk_order last
	migrated := read()
	if got := keys(migrated); !slices.Equal(got, []string{"port", "notify_url", "pr_watch", "future_key", "launch_profiles", "desk_order"}) ||
		!strings.Contains(migrated, "\"desk_order\": [\n    \"personal\",\n    \"work\"\n  ]") {
		t.Fatalf("config.json after the start: %s", migrated)
	}
	if got := b.deskFile(t, "personal", "desk.json") + b.deskFile(t, "work", "desk.json") + b.deskFile(t, "work", "env.json"); got != "{\n  \"label\": \"Personal\"\n}\n"+
		"{\n  \"label\": \"Work\"\n}\n{\n  \"GH_TOKEN\": \"ghp_kept\",\n  \"CLAUDE_CONFIG_DIR\": \"/home/u/.config/claude/work\"\n}\n" || b.deskFile(t, "personal", "env.json") != "" {
		t.Fatalf("the Desks after the start:\n%s", got)
	}

	// what can't be an edit: nothing is written
	for body, want := range map[string]string{
		`{}`:                                  "baseRev",
		`{"canary": true}`:                    "baseRev",
		`{"baseRev": "` + rev() + `"}`:        "nothing to change",
		`{"baseRev": "x", "host": "0.0.0.0"}`: "no other key",
		`{"baseRev": "x", "notifyUrl": "https://evil.example"}`:                                          "no other key",
		`{"baseRev": "x", "launchProfiles": {}}`:                                                         "nothing to change",
		`{"baseRev": "x", "canary": "yes"}`:                                                              "baseRev",
		`{"baseRev": "x", "prWatch": true}`:                                                              "no other key",
		`{"baseRev": "x", "orchestrators": []}`:                                                          "between 1 and",
		`{"baseRev": "x", "orchestrators": [{"name": "a b"}]}`:                                           "orchestrators[0].name",
		`{"baseRev": "x", "orchestrators": [{"name": "../up"}]}`:                                         "orchestrators[0].name",
		`{"baseRev": "x", "orchestrators": [{"name": "a"}, {"name": "a"}]}`:                              "there twice",
		`{"baseRev": "x", "orchestrators": [{"name": "a", "label": "two\nlines"}]}`:                      "label",
		`{"baseRev": "x", "orchestrators": [{"name": "a", "label": "` + strings.Repeat("あ", 41) + `"}]}`: "label",
		`{"baseRev": "x", "orchestrators": [{"name": "a", "claudeConfigDir": "relative/dir"}]}`:          "claudeConfigDir",
		`{"baseRev": "x", "orchestrators": [{"name": "a", "codexHome": "~"}]}`:                           "codexHome",
		`{"baseRev": "x", "orchestrators": [{"name": "a", "path": "/etc"}]}`:                             "no other key",
	} {
		if status, out := b.patchConfig(t, body); status != 400 || !strings.Contains(out, want) {
			t.Errorf("%s: %d %s", body, status, out)
		}
	}
	if status, _, _ := b.do(t, "PATCH", "/api/config", "", []byte(`{}`)); status != 401 {
		t.Errorf("without the token: %d", status)
	}
	if read() != migrated {
		t.Fatal("a refused edit wrote the file")
	}
	// the file as another program left it meanwhile
	if status, out := b.patchConfig(t, `{"baseRev": "0000000000000000", "canary": false}`); status != 409 || !strings.Contains(out, `"conflict"`) || read() != migrated {
		t.Fatalf("an old rev: %d %s", status, out)
	}

	// the switch: its key, the rest of the file as it was (canary off is the script's `"canary": false`; an old pr_watch stays)
	status, out := b.patchConfig(t, `{"baseRev": "`+rev()+`", "canary": false}`)
	var saved configSaved
	json.Unmarshal([]byte(out), &saved)
	got := read()
	if status != 200 || saved.Rev != rev() || len(saved.RestartNeeded) != 0 {
		t.Fatalf("the switch: %d %s", status, out)
	}
	for _, kept := range []string{`"notify_url": "https://ntfy.example.net/s3cret"`, `"pr_watch": false`, `"canary": false`, `"kept"`, `"label": "kept too"`, `"port": 8399`} {
		if !strings.Contains(got, kept) {
			t.Errorf("the file lost %s:\n%s", kept, got)
		}
	}
	// the keys keep their order, the new one last
	if order := keys(got); !slices.Equal(order, []string{"port", "notify_url", "pr_watch", "future_key", "launch_profiles", "desk_order", "canary"}) {
		t.Errorf("the keys' order: %v", order)
	}
	// what it replaced is kept, private, and the PC is told which keys (never a value)
	backups, _ := os.ReadDir(filepath.Join(b.srv.cfg.StateDir, "backups", "config.json"))
	if len(backups) != 1 {
		t.Fatalf("backups: %v", backups)
	}
	if kept, _ := os.ReadFile(filepath.Join(b.srv.cfg.StateDir, "backups", "config.json", backups[0].Name())); string(kept) != migrated {
		t.Errorf("the backup: %s", kept)
	}
	for _, p := range []string{file, filepath.Join(b.srv.cfg.StateDir, "backups", "config.json", backups[0].Name())} {
		if info, err := os.Stat(p); err != nil || info.Mode().Perm() != 0o600 {
			t.Errorf("%s: %v %v, want mode 0600", filepath.Base(p), info, err)
		}
	}
	b.srv.bg.Wait()
	shown := b.world.Notifications()
	if len(shown) != 1 || shown[0]["title"] != "yoicks: settings changed from the app" || shown[0]["body"] != "canary" {
		t.Errorf("told at the PC: %v", shown)
	}
	// canary on again is the key gone
	if status, out = b.patchConfig(t, `{"baseRev": "`+rev()+`", "canary": true}`); status != 200 || strings.Contains(read(), "canary") {
		t.Fatalf("canary on: %d %s\n%s", status, out, read())
	}

	// the Homes: reordered, relabelled, one added, an env path set, changed and cleared; the rest of each Desk's files kept
	status, out = b.patchConfig(t, `{"baseRev": "`+rev()+`", "orchestrators": [
		{"name": "work", "label": "", "claudeConfigDir": "~/.config/claude/work", "codexHome": "~/.config/codex/work"},
		{"name": "side", "label": " Side ", "claudeConfigDir": "~/.config/claude/side", "codexHome": ""},
		{"name": "personal", "label": "Me", "claudeConfigDir": "", "codexHome": ""}]}`)
	if status != 200 {
		t.Fatalf("the Homes: %d %s", status, out)
	}
	for _, c := range []struct{ name, file, want string }{
		{"work", "desk.json", "{}\n"}, // the label gone
		{"side", "desk.json", "{\n  \"label\": \"Side\"\n}\n"},
		{"personal", "desk.json", "{\n  \"label\": \"Me\"\n}\n"},
		{"personal", "env.json", ""}, // none, as before
		// in the order it had: GH_TOKEN before the path that was there (the same directory, written another way: left as
		// it was written), the new one last
		{"work", "env.json", "{\n  \"GH_TOKEN\": \"ghp_kept\",\n  \"CLAUDE_CONFIG_DIR\": \"/home/u/.config/claude/work\",\n  \"CODEX_HOME\": \"~/.config/codex/work\"\n}\n"},
		{"side", "env.json", "{\n  \"CLAUDE_CONFIG_DIR\": \"~/.config/claude/side\"\n}\n"},
	} {
		if got := b.deskFile(t, c.name, c.file); got != c.want {
			t.Errorf("%s's %s:\n%s", c.name, c.file, got)
		}
	}
	// the new Desk's dir and its env private, as a Home's env may hold secrets; the order in config.json, no env there
	side := filepath.Join(b.srv.cfg.DataDir, "desks", "side")
	for p, want := range map[string]os.FileMode{side: 0o700, filepath.Join(side, "env.json"): 0o600, filepath.Join(side, "desk.json"): 0o600} {
		if info, err := os.Stat(p); err != nil || info.Mode().Perm() != want {
			t.Errorf("%s: %v %v", p, info, err)
		}
	}
	if !strings.Contains(read(), "\"desk_order\": [\n    \"work\",\n    \"side\",\n    \"personal\"\n  ]") || strings.Contains(read(), "ghp_kept") {
		t.Errorf("config.json:\n%s", read())
	}
	// the bridge reads it as the form meant it
	v, _ := b.configOf(t)
	names := []string{}
	for _, o := range v.Orchestrators {
		names = append(names, o.Name+"="+o.Label+"="+o.ClaudeConfigDir)
	}
	if !slices.Equal(names, []string{"work=work=~/.config/claude/work", "side=Side=~/.config/claude/side", "personal=Me="}) || !slices.Contains(v.RestartNeeded, "orchestrators") {
		t.Errorf("as read back: %v %v", names, v.RestartNeeded)
	}

	// a file that is a symlink is the user's to edit where it lives
	target := filepath.Join(t.TempDir(), "dotfiles.json")
	os.WriteFile(target, []byte(read()), 0o644)
	os.Remove(file)
	os.Symlink(target, file)
	if status, out = b.patchConfig(t, `{"baseRev": "", "canary": false}`); status != 409 || !strings.Contains(out, "not_editable") {
		t.Errorf("a symlink: %d %s", status, out)
	}
	// one that isn't JSON: nothing to edit into
	os.Remove(file)
	os.WriteFile(file, []byte(`{"port": 8399,`), 0o644)
	if status, out = b.patchConfig(t, `{"baseRev": "`+textRev([]byte(`{"port": 8399,`))+`", "canary": false}`); status != 409 || !strings.Contains(out, "not_editable") {
		t.Errorf("a broken file: %d %s", status, out)
	}
	// a Desk's file that isn't JSON: the same, and its Home is refused (never run without its env)
	os.WriteFile(file, []byte(migrated), 0o600)
	os.WriteFile(filepath.Join(side, "env.json"), []byte(`{`), 0o600)
	if status, out = b.patchConfig(t, `{"baseRev": "`+rev()+`", "canary": false}`); status != 409 || !strings.Contains(out, "side's env.json isn't a JSON object") {
		t.Errorf("a broken env.json: %d %s", status, out)
	}
	if v, _ := b.configOf(t); len(v.Orchestrators) != 3 || v.Orchestrators[2].Name != "side" || !strings.Contains(v.Orchestrators[2].Problem, "it won't start") { // after desk_order's two
		t.Errorf("a broken env.json, as read: %+v", v.Orchestrators)
	}
}

func TestConfigPatchMakesTheFile(t *testing.T) {
	b, file := configBridge(t, "")
	// its directory isn't there yet either (a bridge run by hand)
	os.Remove(filepath.Dir(file))
	b.srv.cfg.File = filepath.Join(filepath.Dir(file), "made", "config.json")
	t.Setenv("HERDR_PLUGIN_CONFIG_DIR", filepath.Dir(b.srv.cfg.File))
	file = b.srv.cfg.File
	// a label counts by its characters (40 of them here, 120 bytes), and a new Home's two paths go in the same order each time
	label := strings.Repeat("あ", 40)
	// the start made the bridge's default a Desk (prepareDesks): the form reads its rev
	v, _ := b.configOf(t)
	status, out := b.patchConfig(t, `{"baseRev": "`+v.Rev+`", "orchestrators": [{"name": "default", "label": "`+label+`"},
		{"name": "work", "claudeConfigDir": "~/.config/claude/work", "codexHome": "~/.config/codex/work"}]}`)
	if status != 200 {
		t.Fatalf("%d %s", status, out)
	}
	got, _ := os.ReadFile(file)
	want := "{\n  \"desk_order\": [\n    \"default\",\n    \"work\"\n  ]\n}\n"
	if string(got) != want {
		t.Errorf("the new file:\n%s", got)
	}
	if got := b.deskFile(t, "default", "desk.json") + b.deskFile(t, "work", "desk.json"); got != "{\n  \"label\": \""+label+"\"\n}\n{}\n" {
		t.Errorf("their desk.json:\n%s", got)
	}
	envFile := filepath.Join(b.srv.cfg.DataDir, "desks", "work", "env.json")
	if got, _ := os.ReadFile(envFile); string(got) != "{\n  \"CLAUDE_CONFIG_DIR\": \"~/.config/claude/work\",\n  \"CODEX_HOME\": \"~/.config/codex/work\"\n}\n" {
		t.Errorf("the new env.json:\n%s", got)
	}
	// the same again changes nothing: no second backup, no second word at the PC
	b.srv.bg.Wait()
	told := len(b.world.Notifications())
	var saved configSaved
	json.Unmarshal([]byte(out), &saved)
	status, out = b.patchConfig(t, `{"baseRev": "`+saved.Rev+`", "orchestrators": [{"name": "default", "label": "`+label+`"},
		{"name": "work", "claudeConfigDir": "~/.config/claude/work", "codexHome": "~/.config/codex/work"}]}`)
	b.srv.bg.Wait()
	if again, _ := os.ReadFile(file); status != 200 || !strings.Contains(out, `"rev":"`+saved.Rev+`"`) || string(again) != want || len(b.world.Notifications()) != told {
		t.Errorf("a save of nothing: %d %s, told %d → %d", status, out, told, len(b.world.Notifications()))
	}
	if backups, _ := os.ReadDir(filepath.Join(b.srv.cfg.StateDir, "backups", "config.json")); len(backups) != 0 {
		t.Errorf("backups after a save of nothing: %v", backups)
	}
	for _, f := range []string{file, envFile} {
		if info, _ := os.Stat(f); info.Mode().Perm() != 0o600 {
			t.Errorf("%s's mode: %v", filepath.Base(f), info.Mode())
		}
	}
	// made meanwhile by another program: the form read none
	if status, out = b.patchConfig(t, `{"baseRev": "", "canary": false}`); status != 409 || !strings.Contains(out, `"conflict"`) {
		t.Errorf("a file made meanwhile: %d %s", status, out)
	}
}

func TestConfigPatchKeepsARunningHome(t *testing.T) {
	state := t.TempDir()
	b := startHeadless(t, state, nil, nil)
	b.srv.cfg.File = filepath.Join(t.TempDir(), "config.json")
	// h1 (the bridge's) and h2, each a Desk of its desk.json
	for _, name := range []string{"h1", "h2"} {
		os.MkdirAll(filepath.Join(state, "desks", name), 0o700)
		os.WriteFile(filepath.Join(state, "desks", name, "desk.json"), []byte("{}\n"), 0o600)
	}
	rev := func() string { v, _ := b.configOf(t); return v.Rev }
	b.start(t)
	b.waitStatus(t, "idle")
	if status, out := b.patchConfig(t, `{"baseRev": "`+rev()+`", "orchestrators": [{"name": "h2"}]}`); status != 409 || !strings.Contains(out, `"running"`) {
		t.Fatalf("taking out a running Home: %d %s", status, out)
	}
	// another Home's save goes through while it runs
	if status, out := b.patchConfig(t, `{"baseRev": "`+rev()+`", "orchestrators": [{"name": "h1"}, {"name": "h2", "label": "H2"}]}`); status != 200 {
		t.Fatalf("another Home's save: %d %s", status, out)
	}
	if status, out := b.post(t, "stop", ""); status != 200 {
		t.Fatalf("stop: %d %s", status, out)
	}
	b.waitStatus(t, "stopped")
	logs := captureLog(t)
	home := b.srv.headless["h1"].def.Desk
	if status, out := b.patchConfig(t, `{"baseRev": "`+rev()+`", "orchestrators": [{"name": "h2", "label": "H2"}]}`); status != 200 {
		t.Fatalf("once stopped: %d %s", status, out)
	}
	// its dir is in removed/ now, its session with it, and nothing makes it again until the restart
	removed, _ := filepath.Glob(filepath.Join(state, "removed", "h1-*"))
	if _, err := os.Stat(home); len(removed) != 1 || !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("removed %v, its Home: %v", removed, err)
	}
	for _, f := range []string{"desk.json", "state/session.json"} {
		if _, err := os.Stat(filepath.Join(removed[0], f)); err != nil {
			t.Errorf("its %s: %v", f, err)
		}
	}
	if !strings.Contains(logs.String(), "h1's files moved to "+removed[0]) {
		t.Errorf("log: %s", logs)
	}
	if status, out := b.saveRules(t, "its rules\n", ""); status != 409 || !strings.Contains(out, `"gone"`) {
		t.Errorf("a save of its rules: %d %s", status, out)
	}
	if status, out := b.post(t, "start", ""); status != 409 || !strings.Contains(out, `"gone"`) {
		t.Errorf("a start of it: %d %s", status, out)
	}
	if _, err := os.Stat(home); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("made again: %v", err)
	}
	// saved again: nothing more to move, and the Homes are what is on disk
	if status, out := b.patchConfig(t, `{"baseRev": "`+rev()+`", "orchestrators": [{"name": "h2", "label": "Two"}]}`); status != 200 {
		t.Fatalf("again: %d %s", status, out)
	}
	if again, _ := filepath.Glob(filepath.Join(state, "removed", "h1-*")); len(again) != 1 {
		t.Errorf("removed %v", again)
	}
	if v, _ := b.configOf(t); len(v.Orchestrators) != 1 || v.Orchestrators[0].Label != "Two" {
		t.Errorf("the Homes: %+v", v.Orchestrators)
	}
	// added again before the restart: its runner, which holds its session and to-dos, would bring them back
	if status, out := b.patchConfig(t, `{"baseRev": "`+rev()+`", "orchestrators": [{"name": "h2", "label": "Two"}, {"name": "h1"}]}`); status != 409 || !strings.Contains(out, `"restart_first"`) {
		t.Errorf("added again: %d %s", status, out)
	}
	if _, err := os.Stat(home); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("made again: %v", err)
	}
}

// A Desk's dir deleted by hand takes the Desk out: the minute's look stops its child, and nothing makes the dir again.
func TestDeskDeletedByHand(t *testing.T) {
	b := startHeadless(t, t.TempDir(), nil, nil)
	home := b.srv.headless["h1"].def.Desk
	b.start(t)
	b.waitStatus(t, "idle")
	os.RemoveAll(home)
	logs := captureLog(t)
	b.srv.stopGoneDesks()
	b.waitStatus(t, "stopped")
	b.srv.bg.Wait()
	if _, err := os.Stat(home); !errors.Is(err, fs.ErrNotExist) || !strings.Contains(logs.String(), "its directory "+home+" is gone: its orchestrator stops") {
		t.Errorf("its dir: %v; log %s", err, logs)
	}
}

// The connect QR's address and a Home's other env variables, from the app: what is set is checked as the
// bridge would read or refuse it, and a variable's value goes in but never comes out (not in an answer, the
// log or the PC's notification).
func TestConfigPatchPublicURLAndEnv(t *testing.T) {
	const before = `{
  "public_url": "https://old.example.ts.net",
  "orchestrators": [
    {"name": "personal"},
    {"name": "work", "env": {"GH_TOKEN": "ghp_old", "CLAUDE_CONFIG_DIR": "~/.config/claude/work", "ANTHROPIC_API_KEY": "sk-refused", "EDITOR": "vi"}}
  ]
}
`
	logs := captureLog(t)
	b, file := configBridge(t, before)
	read := func() string {
		got, _ := os.ReadFile(file)
		return string(got)
	}
	readEnv := func(name string) string { return b.deskFile(t, name, "env.json") }
	migrated := read()
	rev := func() string { v, _ := b.configOf(t); return v.Rev }
	home := func(env string) string {
		return `{"baseRev": "x", "orchestrators": [{"name": "personal"}, {"name": "work", "claudeConfigDir": "~/.config/claude/work", "env": ` + env + `}]}`
	}

	for body, want := range map[string]string{
		`{"baseRev": "x", "publicUrl": "pc.example.ts.net"}`:          "publicUrl: an http(s) address",
		`{"baseRev": "x", "publicUrl": "ftp://pc.example.ts.net"}`:    "publicUrl: an http(s) address",
		`{"baseRev": "x", "publicUrl": "https://"}`:                   "publicUrl: an http(s) address",
		`{"baseRev": "x", "publicUrl": "https://pc.example/a b"}`:     "publicUrl: an http(s) address",
		`{"baseRev": "x", "publicUrl": "https://pc.example\nx"}`:      "publicUrl: an http(s) address",
		`{"baseRev": "x", "publicUrl": "https://u:pw@pc.example"}`:    "no user or password",
		`{"baseRev": "x", "publicUrl": "https://pc.example/?next=1"}`: "no ? or #",
		`{"baseRev": "x", "publicUrl": "https://pc.example/#frag"}`:   "no ? or #",
		`{"baseRev": "x", "publicUrl": "https://pc.example/?"}`:       "no ? or #",
		`{"baseRev": "x", "publicUrl": 5}`:                            "baseRev",
		home(`{"ANTHROPIC_API_KEY": "sk"}`):                           "orchestrators[1].env: ANTHROPIC_API_KEY: a headless orchestrator never runs with billing",
		home(`{"CLAUDE_CODE_USE_BEDROCK": "1"}`):                      "billing",
		home(`{"HOME": "/elsewhere"}`):                                "HOME: a headless orchestrator runs in the bridge's home",
		home(`{"XDG_CONFIG_HOME": "/elsewhere"}`):                     "XDG_CONFIG_HOME",
		home(`{"HERDR_SOCKET_PATH": "/x"}`):                           "never reaches the orchestrator",
		home(`{"TERM": "xterm"}`):                                     "never reaches the orchestrator",
		home(`{"CLAUDE_CONFIG_DIR": "/x"}`):                           "CLAUDE_CONFIG_DIR has its own field",
		home(`{"CODEX_HOME": null}`):                                  "CODEX_HOME has its own field",
		home(`{"1ST": "x"}`):                                          "a variable's name",
		home(`{"A B": "x"}`):                                          "a variable's name",
		home(`{"` + strings.Repeat("N", 65) + `": "x"}`):              "a variable's name",
		home(`{"FOO": ""}`):                                           "FOO: a value",
		home(`{"FOO": "two\nlines"}`):                                 "on one line",
		home(`{"FOO": "` + strings.Repeat("v", 4097) + `"}`):          "at most 4096",
		home(`{"FOO": 5}`):                                            "baseRev",
		home(`["FOO"]`):                                               "baseRev",
	} {
		if status, out := b.patchConfig(t, body); status != 400 || !strings.Contains(out, want) {
			t.Errorf("%.90s: %d %s", body, status, out)
		}
	}
	if read() != migrated {
		t.Fatal("a refused edit wrote the file")
	}

	// the address: as the bridge reads it (trimmed, no slash at its end), no restart to wait for, and said at the PC
	// with the address itself, so a change nobody there made is seen
	status, out := b.patchConfig(t, `{"baseRev": "`+rev()+`", "publicUrl": " https://pc.example.ts.net:8443/yoicks/ "}`)
	var saved configSaved
	json.Unmarshal([]byte(out), &saved)
	if status != 200 || len(saved.RestartNeeded) != 0 || !strings.Contains(read(), `"public_url": "https://pc.example.ts.net:8443/yoicks"`) {
		t.Fatalf("the public URL: %d %s\n%s", status, out, read())
	}
	if v, _ := b.configOf(t); v.PublicURL != "https://pc.example.ts.net:8443/yoicks" || len(v.RestartNeeded) != 0 {
		t.Errorf("as read back: %q %v", v.PublicURL, v.RestartNeeded)
	}
	b.srv.bg.Wait()
	if shown := b.world.Notifications(); len(shown) != 1 || shown[0]["body"] != "public_url. The connect QR now points at https://pc.example.ts.net:8443/yoicks" {
		t.Errorf("told at the PC: %v", shown)
	}
	// …and none: the key is gone
	if status, out = b.patchConfig(t, `{"baseRev": "`+rev()+`", "publicUrl": ""}`); status != 200 || strings.Contains(read(), "public_url") {
		t.Fatalf("no public URL: %d %s\n%s", status, out, read())
	}
	b.srv.bg.Wait()
	if shown := b.world.Notifications(); len(shown) != 2 || shown[1]["body"] != "public_url. The connect QR no longer has a public URL" {
		t.Errorf("told at the PC: %v", shown)
	}

	// work's env: one replaced where it stands, one taken out, one new (after what is there), and the one a start
	// refuses taken out; a variable not named, and the account's directory, stay as they were
	if v, _ := b.configOf(t); !strings.Contains(v.Orchestrators[1].Problem, "ANTHROPIC_API_KEY") {
		t.Fatalf("before: %+v", v.Orchestrators[1])
	}
	status, out = b.patchConfig(t, `{"baseRev": "`+rev()+`", "orchestrators": [{"name": "personal"},
		{"name": "work", "claudeConfigDir": "~/.config/claude/work", "env": {"GH_TOKEN": "ghp_new", "EDITOR": null, "NEW_ONE": "n3w", "ANTHROPIC_API_KEY": null, "NOT_THERE": null}}]}`)
	if status != 200 {
		t.Fatalf("the env: %d %s", status, out)
	}
	// in its env.json (which the start made from config.json's), in its order; none in its desk.json or config.json
	if got := readEnv("work"); got != "{\n  \"GH_TOKEN\": \"ghp_new\",\n  \"CLAUDE_CONFIG_DIR\": \"~/.config/claude/work\",\n  \"NEW_ONE\": \"n3w\"\n}\n" ||
		strings.Contains(read(), `"env"`) || strings.Contains(b.deskFile(t, "work", "desk.json"), `"env"`) {
		t.Errorf("work's env:\n%s\nconfig.json:\n%s", got, read())
	}
	v, body := b.configOf(t)
	// (what is left to say about it is its account's directory, which this test's home doesn't have)
	if work := v.Orchestrators[1]; !slices.Equal(work.OtherEnv, []string{"GH_TOKEN", "NEW_ONE"}) || strings.Contains(work.Problem, "its env sets") || !slices.Contains(v.RestartNeeded, "orchestrators") {
		t.Errorf("as read back: %+v %v", work, v.RestartNeeded)
	}
	// a value went in and never comes out: not in the save's answer, the config's, the log or the notification
	b.srv.bg.Wait()
	shown := b.world.Notifications()
	last := fmt.Sprint(shown[len(shown)-1]["body"])
	if last != "orchestrators (work's env: ANTHROPIC_API_KEY taken out, EDITOR taken out, GH_TOKEN set, NEW_ONE set, NOT_THERE taken out) (takes effect when the bridge restarts)" {
		t.Errorf("told at the PC: %s", last)
	}
	log := logs.String()
	if !strings.Contains(log, "[config] saved from the web UI: orchestrators (work's env: ANTHROPIC_API_KEY taken out, EDITOR taken out, GH_TOKEN set, NEW_ONE set, NOT_THERE taken out)") ||
		!strings.Contains(log, "[config] saved from the web UI: public_url\n") {
		t.Errorf("the log:\n%s", log)
	}
	for _, secret := range []string{"ghp_new", "ghp_old", "n3w", "sk-refused", "pc.example.ts.net"} {
		for where, text := range map[string]string{"the save's answer": out, "the log": log} {
			if strings.Contains(text, secret) {
				t.Errorf("%s has %s", where, secret)
			}
		}
		if secret != "pc.example.ts.net" && (strings.Contains(body, secret) || strings.Contains(fmt.Sprint(shown), secret)) {
			t.Errorf("the config or a notification has %s", secret)
		}
	}

	// what changes what the orchestrator runs or where its traffic goes is no more than the token already reaches (a
	// pane's input): set from the app as any other variable, and taken out again
	os.WriteFile(filepath.Join(b.srv.cfg.DataDir, "desks", "personal", "env.json"), []byte(`{"KEPT": "1"}`), 0o600)
	os.Remove(filepath.Join(b.srv.cfg.DataDir, "desks", "work", "env.json"))
	if status, out = b.patchConfig(t, `{"baseRev": "`+rev()+`", "orchestrators": [{"name": "personal", "env": {"LD_PRELOAD": "/x.so", "PATH": "/opt/bin:/usr/bin", "https_proxy": "http://proxy.example:3128"}}, {"name": "work"}]}`); status != 200 ||
		!strings.Contains(readEnv("personal"), `"LD_PRELOAD": "/x.so"`) || !strings.Contains(readEnv("personal"), `"PATH": "/opt/bin:/usr/bin"`) || !strings.Contains(readEnv("personal"), `"https_proxy"`) {
		t.Fatalf("set: %d %s\n%s", status, out, readEnv("personal"))
	}
	if status, out = b.patchConfig(t, `{"baseRev": "`+rev()+`", "orchestrators": [{"name": "personal", "env": {"LD_PRELOAD": null, "PATH": null, "https_proxy": null}}, {"name": "work", "env": {"GH_TOKEN": "t", "NEW_ONE": "n"}}]}`); status != 200 ||
		strings.Contains(readEnv("personal"), "LD_PRELOAD") || strings.Contains(readEnv("personal"), `"PATH"`) || !strings.Contains(readEnv("personal"), `"KEPT": "1"`) {
		t.Fatalf("taken out: %d %s\n%s", status, out, readEnv("personal"))
	}
	if status, out = b.patchConfig(t, `{"baseRev": "`+rev()+`", "orchestrators": [{"name": "personal", "env": {"KEPT": null}}, {"name": "work"}]}`); status != 200 {
		t.Fatalf("%d %s", status, out)
	}
	// a Home's last variable taken out: an empty env.json (a save never deletes a file), and no env elsewhere
	if status, out = b.patchConfig(t, `{"baseRev": "`+rev()+`", "orchestrators": [{"name": "personal", "env": {"ONLY": "1"}}, {"name": "work", "env": {"GH_TOKEN": null, "NEW_ONE": null}}]}`); status != 200 {
		t.Fatalf("%d %s", status, out)
	}
	if status, out = b.patchConfig(t, `{"baseRev": "`+rev()+`", "orchestrators": [{"name": "personal", "env": {"ONLY": null}}, {"name": "work"}]}`); status != 200 ||
		strings.Contains(read()+b.deskFile(t, "personal", "desk.json"), `"env"`) || readEnv("personal") != "{}\n" || readEnv("work") != "{}\n" {
		t.Fatalf("the last ones out: %d %s\n%s\n%s", status, out, read(), readEnv("personal"))
	}
}

// The launch profiles, from the app: an argv set or replaced where it stands (the entry's other keys kept), a new one
// after them, one taken out (a built-in one is its own again), whatever program it names: the token already reaches a
// shell. What is checked keeps each entry one the bridge reads.
func TestConfigPatchLaunchProfiles(t *testing.T) {
	const before = `{
  "launch_profiles": {"claude-sonnet": {"argv": ["claude", "--model", "sonnet"], "label": "kept"}, "codex": {"argv": ["codex", "--full-auto"]}},
  "orchestrators": [{"name": "personal"}]
}
`
	logs := captureLog(t)
	b, file := configBridge(t, before)
	read := func() string {
		got, _ := os.ReadFile(file)
		return string(got)
	}
	migrated := read() // its Home in its dir, as the start leaves it
	rev := func() string { v, _ := b.configOf(t); return v.Rev }
	set := func(changes string) string { return `{"baseRev": "x", "launchProfiles": ` + changes + `}` }

	for body, want := range map[string]string{
		set(`{"two\nlines": ["claude"]}`):                           "launchProfiles: a profile's name: one line",
		set(`{"constructor": ["claude"]}`):                          `constructor\" is never read`,
		set(`{"x": []}`):                                            "x: a command",
		set(`{"x": ["claude"` + strings.Repeat(`, "a"`, 64) + `]}`): "at most 64 arguments",
		set(`{"x": [""]}`):                                          "not empty",
		set(`{"x": ["claude", ""]}`):                                "not empty",
		set(`{"x": ["claude", null]}`):                              "not empty",
		set(`{"x": ["my claude"]}`):                                 "the program, one word",
		set(`{"x": ["claude", "two\nlines"]}`):                      "on one line",
		set(`{"x": "claude"}`):                                      "baseRev",
		set(`{"x": [1]}`):                                           "baseRev",
	} {
		if status, out := b.patchConfig(t, body); status != 400 || !strings.Contains(out, want) {
			t.Errorf("%.90s: %d %s", body, status, out)
		}
	}
	if read() != migrated {
		t.Fatal("a refused edit wrote the file")
	}

	status, out := b.patchConfig(t, `{"baseRev": "`+rev()+`", "launchProfiles": {"claude-sonnet": ["claude", "--model", "sonnet[1m]"], "codex": null,
		"my-tool": ["gemini", "--yolo"], "not.there": null, "tab\tname": null, "claude": ["claude"], "a long name with spaces, as a file may have": ["claude"]}}`)
	if status != 200 {
		t.Fatalf("the profiles: %d %s", status, out)
	}
	top, _ := parseObject([]byte(read()))
	raw, _ := top.get("launch_profiles")
	profiles, _ := parseObject(raw)
	var names, members []string
	for _, m := range profiles {
		names = append(names, m.Key)
	}
	sonnet, _ := profiles.get("claude-sonnet")
	entry, _ := parseObject(sonnet)
	for _, m := range entry {
		members = append(members, m.Key+"="+string(must(json.Marshal(json.RawMessage(m.Value)))))
	}
	if !slices.Equal(names, []string{"claude-sonnet", "a long name with spaces, as a file may have", "claude", "my-tool"}) || !slices.Equal(members, []string{`argv=["claude","--model","sonnet[1m]"]`, `label="kept"`}) {
		t.Errorf("the file: %v %v\n%s", names, members, read())
	}
	// the bridge reads it as the form meant it: codex is the built-in one again, claude set by the file (as the default:
	// still the file's, to put back), and the change waits for a restart
	v, _ := b.configOf(t)
	got := map[string]string{}
	for _, p := range v.LaunchProfiles {
		got[p.Name] = fmt.Sprint(p.Argv, p.Builtin)
	}
	if want := map[string]string{"claude": "[claude] false", "a long name with spaces, as a file may have": "[claude] false", "codex": "[codex] true", "opencode": "[opencode] true",
		"claude-sonnet": "[claude --model sonnet[1m]] false", "my-tool": "[gemini --yolo] false"}; !maps.Equal(got, want) || !slices.Contains(v.RestartNeeded, "launch_profiles") {
		t.Errorf("as read back: %v %v", got, v.RestartNeeded)
	}
	// said at the PC and in the log by the profiles' names
	b.srv.bg.Wait()
	const note = "launch_profiles (launch profiles: a long name with spaces, as a file may have set, claude set, claude-sonnet set, codex taken out, my-tool set, not.there taken out, \"tab\\tname\" taken out)"
	if shown := b.world.Notifications(); len(shown) != 1 || shown[0]["body"] != note+" (takes effect when the bridge restarts)" {
		t.Errorf("told at the PC: %v", shown)
	}
	if !strings.Contains(logs.String(), "[config] saved from the web UI: "+note+"\n") {
		t.Errorf("the log:\n%s", logs.String())
	}
	// the last ones out: no empty launch_profiles left behind
	if status, out = b.patchConfig(t, `{"baseRev": "`+rev()+`", "launchProfiles": {"claude-sonnet": null, "my-tool": null, "claude": null, "a long name with spaces, as a file may have": null}}`); status != 200 || strings.Contains(read(), "launch_profiles") {
		t.Fatalf("the last ones out: %d %s\n%s", status, out, read())
	}
}

// A Desk's env.json: an edit by hand waits for a restart as config.json's does, and counts in the rev; a value never
// reaches an answer, the log or a notification; an env its desk.json still has (written by hand, as config.json's entry
// once had) moves into env.json at the next save of the Homes, env.json's value winning one both have, as the bridge
// reads them; a Home taken out takes its env.json along (to removed/); one that isn't a JSON object is saved over by
// nothing and refuses its Home's start.
func TestConfigDeskEnv(t *testing.T) {
	logs := captureLog(t)
	b, file := configBridge(t, `{"orchestrators": [{"name": "personal", "env": {"CLAUDE_CONFIG_DIR": "/c/personal", "GH_TOKEN": "from-config", "EDITOR": "vi"}}, {"name": "work"}]}`)
	desk := func(name, f string) string { return filepath.Join(b.srv.cfg.DataDir, "desks", name, f) }
	v, _ := b.configOf(t)
	if len(v.RestartNeeded) != 0 {
		t.Fatalf("after the start: %+v", v)
	}

	// by hand: work's env, and an env in personal's desk.json
	os.WriteFile(desk("work", "env.json"), []byte(`{"CLAUDE_CONFIG_DIR": "/c/work"}`), 0o644)
	os.WriteFile(desk("personal", "desk.json"), []byte(`{"env": {"GH_TOKEN": "from-desk", "OLD": "1"}}`), 0o644)
	byHand, body := b.configOf(t)
	if byHand.Rev == v.Rev || !slices.Equal(byHand.RestartNeeded, []string{"orchestrators"}) || byHand.Orchestrators[1].ClaudeConfigDir != "/c/work" ||
		!slices.Equal(byHand.Orchestrators[0].OtherEnv, []string{"EDITOR", "GH_TOKEN", "OLD"}) || strings.Contains(body, "from-") {
		t.Fatalf("by hand: %+v", byHand)
	}
	disk, _, _, _ := diskConfig(file, b.srv.cfg.DataDir)
	if got := configFrom(disk).Orchestrators[0].Env; !maps.Equal(got, map[string]string{"CLAUDE_CONFIG_DIR": "/c/personal", "GH_TOKEN": "from-config", "EDITOR": "vi", "OLD": "1"}) {
		t.Errorf("as the bridge reads them: %v", got)
	}
	if status, out := b.patchConfig(t, `{"baseRev": "`+v.Rev+`", "canary": false}`); status != 409 || !strings.Contains(out, `"conflict"`) {
		t.Errorf("a save over the rev from before: %d %s", status, out)
	}

	// a save of the Homes (work's label): personal's desk.json env is in its env.json now, env.json's value kept
	status, out := b.patchConfig(t, `{"baseRev": "`+byHand.Rev+`", "orchestrators": [{"name": "personal", "claudeConfigDir": "/c/personal"}, {"name": "work", "label": "Work", "claudeConfigDir": "/c/work"}]}`)
	if status != 200 {
		t.Fatalf("the move: %d %s", status, out)
	}
	if got := b.deskFile(t, "personal", "desk.json"); got != "{}\n" {
		t.Errorf("personal's desk.json after the move:\n%s", got)
	}
	if got := b.deskFile(t, "personal", "env.json"); got != "{\n  \"CLAUDE_CONFIG_DIR\": \"/c/personal\",\n  \"GH_TOKEN\": \"from-config\",\n  \"EDITOR\": \"vi\",\n  \"OLD\": \"1\"\n}\n" {
		t.Errorf("personal's env.json after the move:\n%s", got)
	}
	var saved configSaved
	json.Unmarshal([]byte(out), &saved)
	if v, _ = b.configOf(t); saved.Rev != v.Rev || !slices.Equal(v.RestartNeeded, []string{"orchestrators"}) {
		t.Errorf("read back: %s, %+v", out, v)
	}
	// what it replaced is kept in the Desk's backups, private, as the files are
	backups, _ := os.ReadDir(desk("personal", filepath.Join("backups", "env.json")))
	if len(backups) != 1 {
		t.Fatalf("backups: %v", backups)
	}
	for _, f := range []string{desk("personal", "env.json"), desk("personal", "desk.json"), desk("personal", filepath.Join("backups", "env.json", backups[0].Name()))} {
		if info, err := os.Stat(f); err != nil || info.Mode().Perm() != 0o600 {
			t.Errorf("%s: %v %v, want mode 0600", f, info, err)
		}
	}
	b.srv.bg.Wait()
	if !strings.Contains(logs.String(), "[config] saved from the web UI: orchestrators (the env of personal moved from desk.json to env.json)") {
		t.Errorf("the log:\n%s", logs.String())
	}
	for where, text := range map[string]string{"the answer": out, "the log": logs.String(), "the PC": fmt.Sprint(b.world.Notifications())} {
		if strings.Contains(text, "from-") || strings.Contains(text, "/c/") {
			t.Errorf("%s has a value: %s", where, text)
		}
	}

	// work taken out: its dir, its env.json with it, to removed/
	status, out = b.patchConfig(t, `{"baseRev": "`+v.Rev+`", "orchestrators": [{"name": "personal", "claudeConfigDir": "/c/personal"}]}`)
	removed, _ := filepath.Glob(filepath.Join(b.srv.cfg.DataDir, "removed", "work-*", "env.json"))
	if _, err := os.Stat(desk("work", "")); status != 200 || len(removed) != 1 || !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("work taken out: %d %s, %v %v", status, out, removed, err)
	}

	// not a JSON object: the app can't save over it, and its Home won't start on it
	os.WriteFile(desk("personal", "env.json"), []byte(`{"GH_TOKEN": `), 0o600)
	v, _ = b.configOf(t)
	if !strings.Contains(v.Problem, "personal's env.json isn't a JSON object") || !strings.Contains(v.Orchestrators[0].Problem, "it won't start") {
		t.Errorf("a broken env.json: %+v", v)
	}
	if status, out = b.patchConfig(t, `{"baseRev": "`+v.Rev+`", "canary": false}`); status != 409 || !strings.Contains(out, "not_editable") {
		t.Errorf("a save over a broken env.json: %d %s", status, out)
	}
	disk, _, _, readable := diskConfig(file, b.srv.cfg.DataDir)
	if def := configFrom(disk).Orchestrators[0]; !readable || def.Problem == "" || len(def.Env) != 0 {
		t.Errorf("as the bridge reads it: %+v", def)
	}
}

// A Home's repositories (its composer offers them): set, read back absolute and once each, kept by an edit that leaves
// them out, taken out with []; never a key the bridge needs a restart for.
func TestConfigPatchRepos(t *testing.T) {
	b, _ := configBridge(t, `{"orchestrators": [{"name": "personal", "repos": ["~/src/app", "relative/dir", 3]}, {"name": "work"}]}`+"\n")
	home := os.Getenv("HOME")
	rev := func() string { v, _ := b.configOf(t); return v.Rev }
	repos := func() map[string][]string {
		v, _ := b.configOf(t)
		out := map[string][]string{}
		for _, o := range v.Orchestrators {
			out[o.Name] = o.Repos
		}
		return out
	}
	// as read: absolute, what isn't a path dropped; never null
	if got := repos(); !slices.Equal(got["personal"], []string{home + "/src/app"}) || got["work"] == nil || len(got["work"]) != 0 {
		t.Fatalf("as read: %v", got)
	}
	for body, want := range map[string]string{
		`{"baseRev": "x", "orchestrators": [{"name": "a", "repos": ["src/app"]}]}`:                                                         "orchestrators[0].repos",
		`{"baseRev": "x", "orchestrators": [{"name": "a", "repos": [""]}]}`:                                                                "orchestrators[0].repos",
		`{"baseRev": "x", "orchestrators": [{"name": "a", "repos": ["/a\nb"]}]}`:                                                           "orchestrators[0].repos",
		`{"baseRev": "x", "orchestrators": [{"name": "a", "repos": ` + string(must(marshalRaw(slices.Repeat([]string{"/a"}, 31)))) + `}]}`: "at most 30",
	} {
		if status, out := b.patchConfig(t, body); status != 400 || !strings.Contains(out, want) {
			t.Errorf("%s: %d %s", body, status, out)
		}
	}
	// set as typed (a directory the file names already: as the file writes it), the same directory twice read once
	status, out := b.patchConfig(t, `{"baseRev": "`+rev()+`", "orchestrators": [
		{"name": "personal", "label": "", "claudeConfigDir": "", "codexHome": "", "repos": ["`+home+`/src/app", "/srv/site/", "~/src/app"]},
		{"name": "work", "label": "", "claudeConfigDir": "", "codexHome": ""}]}`)
	var saved configSaved
	json.Unmarshal([]byte(out), &saved)
	if status != 200 || len(saved.RestartNeeded) != 0 {
		t.Fatalf("set: %d %s", status, out)
	}
	if got := b.deskFile(t, "personal", "desk.json"); !strings.Contains(got, "\"repos\": [\n    \"~/src/app\",\n    \"/srv/site/\",") {
		t.Errorf("the file:\n%s", got)
	}
	if got := repos(); !slices.Equal(got["personal"], []string{home + "/src/app", "/srv/site"}) {
		t.Errorf("read back: %v", got)
	}
	// left out: as they are; [] takes the key out
	if status, out = b.patchConfig(t, `{"baseRev": "`+rev()+`", "orchestrators": [{"name": "personal", "label": "Me"}, {"name": "work", "repos": ["/srv/w"]}]}`); status != 200 {
		t.Fatalf("left out: %d %s", status, out)
	}
	if got := repos(); len(got["personal"]) != 2 || !slices.Equal(got["work"], []string{"/srv/w"}) {
		t.Errorf("left out: %v", got)
	}
	if status, out = b.patchConfig(t, `{"baseRev": "`+rev()+`", "orchestrators": [{"name": "personal", "label": "Me", "repos": []}, {"name": "work"}]}`); status != 200 {
		t.Fatalf("none: %d %s", status, out)
	}
	if got := b.deskFile(t, "personal", "desk.json") + b.deskFile(t, "work", "desk.json"); strings.Count(got, `"repos"`) != 1 {
		t.Errorf("[] left the key:\n%s", got)
	}
}

// A save that changes nothing writes nothing, desk_order included where config.json has none (the Desks were in name
// order); a Home that can't be moved out stops the save before anything is written, its dir still a Home.
func TestConfigPatchDesksWriteOnlyWhatChanged(t *testing.T) {
	b, file := configBridge(t, "")
	rev := func() string { v, _ := b.configOf(t); return v.Rev }
	if status, out := b.patchConfig(t, `{"baseRev": "`+rev()+`", "orchestrators": [{"name": "default"}]}`); status != 200 {
		t.Fatalf("%d %s", status, out)
	}
	if _, err := os.Lstat(file); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("config.json made by a save of nothing: %v", err)
	}
	if status, out := b.patchConfig(t, `{"baseRev": "`+rev()+`", "orchestrators": [{"name": "default"}, {"name": "work"}]}`); status != 200 {
		t.Fatalf("one more: %d %s", status, out)
	}
	written, _ := os.ReadFile(file)
	// a new name whose dir is there and is no Home's: refused, before work's dir would move
	os.MkdirAll(filepath.Join(b.srv.cfg.DataDir, "desks", "odd"), 0o700)
	if status, out := b.patchConfig(t, `{"baseRev": "`+rev()+`", "orchestrators": [{"name": "default"}, {"name": "odd"}]}`); status != 409 || !strings.Contains(out, `"exists"`) || b.deskFile(t, "work", "desk.json") == "" {
		t.Errorf("a dir that is no Home's: %d %s", status, out)
	}
	// removed/ can't be made (a file in its place): taking work out stops there
	os.WriteFile(filepath.Join(b.srv.cfg.DataDir, "removed"), nil, 0o600)
	status, out := b.patchConfig(t, `{"baseRev": "`+rev()+`", "orchestrators": [{"name": "default", "label": "Changed"}]}`)
	after, _ := os.ReadFile(file)
	if status != 500 || !strings.Contains(out, "could not move") || string(after) != string(written) || b.deskFile(t, "default", "desk.json") != "{}\n" || b.deskFile(t, "work", "desk.json") == "" {
		t.Errorf("a take-out that can't move its dir: %d %s\n%s", status, out, after)
	}
}
