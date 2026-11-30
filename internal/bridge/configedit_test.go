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
	if read() != before {
		t.Fatal("a refused edit wrote the file")
	}
	// the file as another program left it meanwhile
	if status, out := b.patchConfig(t, `{"baseRev": "0000000000000000", "canary": false}`); status != 409 || !strings.Contains(out, `"conflict"`) || read() != before {
		t.Fatalf("an old rev: %d %s", status, out)
	}

	// the switch: its key, the rest of the file as it was (canary off is the script's `"canary": false`; an old pr_watch stays)
	status, out := b.patchConfig(t, `{"baseRev": "`+rev()+`", "canary": false}`)
	var saved configSaved
	json.Unmarshal([]byte(out), &saved)
	got := read()
	if status != 200 || saved.Rev != textRev([]byte(got)) || len(saved.RestartNeeded) != 0 {
		t.Fatalf("the switch: %d %s", status, out)
	}
	for _, kept := range []string{`"notify_url": "https://ntfy.example.net/s3cret"`, `"pr_watch": false`, `"canary": false`, `"kept"`, `"not an entry"`, `"ghp_kept"`,
		`"mode": "headless"`, `"label": "kept too"`, `"ignored by the bridge"`, `"port": 8399`} {
		if !strings.Contains(got, kept) {
			t.Errorf("the file lost %s:\n%s", kept, got)
		}
	}
	// the keys keep their order, the new one last
	var order []string
	obj, _ := parseObject([]byte(got))
	for _, m := range obj {
		order = append(order, m.Key)
	}
	if !slices.Equal(order, []string{"port", "notify_url", "pr_watch", "future_key", "orchestrators", "launch_profiles", "canary"}) {
		t.Errorf("the keys' order: %v", order)
	}
	// what it replaced is kept, private, and the PC is told which keys (never a value)
	backups, _ := os.ReadDir(filepath.Join(b.srv.cfg.StateDir, "backups", "config.json"))
	if len(backups) != 1 {
		t.Fatalf("backups: %v", backups)
	}
	if kept, _ := os.ReadFile(filepath.Join(b.srv.cfg.StateDir, "backups", "config.json", backups[0].Name())); string(kept) != before {
		t.Errorf("the backup: %s", kept)
	}
	// a Home's env may hold secrets: the file (made 0644 by configBridge) and its backup come out 0600
	for _, p := range []string{file, filepath.Join(b.srv.cfg.StateDir, "backups", "config.json", backups[0].Name())} {
		if info, err := os.Stat(p); err != nil || info.Mode().Perm() != 0o600 {
			t.Errorf("%s: %v %v, want mode 0600", filepath.Base(p), info, err)
		}
	}
	b.srv.bg.Wait()
	shown := b.world.Notifications()
	if len(shown) != 1 || shown[0]["title"] != "yoicks: config.json changed from the app" || shown[0]["body"] != "canary" {
		t.Errorf("told at the PC: %v", shown)
	}
	// canary on again is the key gone
	if status, out = b.patchConfig(t, `{"baseRev": "`+rev()+`", "canary": true}`); status != 200 || strings.Contains(read(), "canary") {
		t.Fatalf("canary on: %d %s\n%s", status, out, read())
	}

	// the Homes: reordered, relabelled, one added, an env path set, changed and cleared; the rest of each entry kept
	status, out = b.patchConfig(t, `{"baseRev": "`+rev()+`", "orchestrators": [
		{"name": "work", "label": "", "claudeConfigDir": "~/.config/claude/work", "codexHome": "~/.config/codex/work"},
		{"name": "side", "label": " Side ", "claudeConfigDir": "~/.config/claude/side", "codexHome": ""},
		{"name": "personal", "label": "Me", "claudeConfigDir": "", "codexHome": ""}]}`)
	if status != 200 {
		t.Fatalf("the Homes: %d %s", status, out)
	}
	var file2 struct {
		Orchestrators []json.RawMessage `json:"orchestrators"`
	}
	json.Unmarshal([]byte(read()), &file2)
	compact := func(raw json.RawMessage) string {
		var v any
		json.Unmarshal(raw, &v)
		out, _ := marshalRaw(v)
		return string(out)
	}
	wantEntries := []string{
		// the label gone; the env moved to env.json (below)
		`{"name":"work"}`,
		`{"label":"Side","name":"side"}`,
		`{"label":"Me","mode":"headless","name":"personal"}`,
		// what the bridge ignores stays, after the Homes
		`"not an entry"`,
		`{"label":"ignored by the bridge","name":"bad name"}`,
	}
	if len(file2.Orchestrators) != len(wantEntries) {
		t.Fatalf("entries: %s", read())
	}
	for i, w := range wantEntries {
		if got := compact(file2.Orchestrators[i]); got != w {
			t.Errorf("entry %d: %s\nwant %s", i, got, w)
		}
	}
	// env.json has each Home's env, in the order config.json had it: GH_TOKEN before the path that was there (the same
	// directory, written another way: left as it was written), the new one last; 0600, as a Home's env may hold secrets
	envFile := filepath.Join(filepath.Dir(file), "env.json")
	if got, _ := os.ReadFile(envFile); string(got) != "{\n  \"work\": {\n    \"GH_TOKEN\": \"ghp_kept\",\n    \"CLAUDE_CONFIG_DIR\": \"/home/u/.config/claude/work\",\n    \"CODEX_HOME\": \"~/.config/codex/work\"\n  },\n  \"side\": {\n    \"CLAUDE_CONFIG_DIR\": \"~/.config/claude/side\"\n  }\n}\n" {
		t.Errorf("env.json:\n%s", got)
	}
	if info, err := os.Stat(envFile); err != nil || info.Mode().Perm() != 0o600 || strings.Contains(read(), "ghp_kept") {
		t.Errorf("env.json's mode %v %v; config.json:\n%s", info, err, read())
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
	status, out := b.patchConfig(t, `{"baseRev": "", "orchestrators": [{"name": "default", "label": "`+label+`"},
		{"name": "work", "claudeConfigDir": "~/.config/claude/work", "codexHome": "~/.config/codex/work"}]}`)
	if status != 200 {
		t.Fatalf("%d %s", status, out)
	}
	got, _ := os.ReadFile(file)
	want := "{\n  \"orchestrators\": [\n    {\n      \"name\": \"default\",\n      \"label\": \"" + label + "\"\n    },\n    {\n      \"name\": \"work\"\n    }\n  ]\n}\n"
	if string(got) != want {
		t.Errorf("the new file:\n%s", got)
	}
	envFile := filepath.Join(filepath.Dir(file), "env.json")
	if got, _ := os.ReadFile(envFile); string(got) != "{\n  \"work\": {\n    \"CLAUDE_CONFIG_DIR\": \"~/.config/claude/work\",\n    \"CODEX_HOME\": \"~/.config/codex/work\"\n  }\n}\n" {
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
	b := startHeadless(t, t.TempDir(), nil, nil)
	dir := t.TempDir()
	b.srv.cfg.File = filepath.Join(dir, "config.json")
	os.WriteFile(b.srv.cfg.File, []byte(`{"orchestrators": [{"name": "h1"}, {"name": "h2"}]}`), 0o644)
	b.start(t)
	b.waitStatus(t, "idle")
	// taken out by hand while it runs: a save that doesn't take it out (the form never lists it) goes through
	os.WriteFile(b.srv.cfg.File, []byte(`{"orchestrators": [{"name": "h2"}]}`), 0o600)
	_, rev, _ := readText(b.srv.cfg.File)
	if status, out := b.patchConfig(t, `{"baseRev": "`+rev+`", "orchestrators": [{"name": "h2", "label": "H2"}]}`); status != 200 {
		t.Fatalf("another Home's save, one taken out by hand running: %d %s", status, out)
	}
	if _, err := os.Stat(b.srv.headless["h1"].def.Home); err != nil {
		t.Fatalf("its Home: %v", err)
	}
	os.WriteFile(b.srv.cfg.File, []byte(`{"orchestrators": [{"name": "h1"}, {"name": "h2"}]}`), 0o600)
	_, rev, _ = readText(b.srv.cfg.File)
	without := `{"baseRev": "` + rev + `", "orchestrators": [{"name": "h2"}]}`
	if status, out := b.patchConfig(t, without); status != 409 || !strings.Contains(out, `"running"`) {
		t.Fatalf("taking out a running Home: %d %s", status, out)
	}
	if status, out := b.post(t, "stop", ""); status != 200 {
		t.Fatalf("stop: %d %s", status, out)
	}
	b.waitStatus(t, "stopped")
	logs := captureLog(t)
	home := b.srv.headless["h1"].def.Home
	removedGlob := filepath.Join(filepath.Dir(filepath.Dir(home)), "removed", "h1-*")
	// taken out by hand (and maybe put back before the restart): another save from the app leaves its dir alone
	os.WriteFile(b.srv.cfg.File, []byte(`{"orchestrators": [{"name": "h2"}]}`), 0o600)
	_, rev, _ = readText(b.srv.cfg.File)
	if status, out := b.patchConfig(t, `{"baseRev": "`+rev+`", "orchestrators": [{"name": "h2", "label": "H2"}]}`); status != 200 {
		t.Fatalf("another Home's save: %d %s", status, out)
	}
	if removed, _ := filepath.Glob(removedGlob); len(removed) != 0 {
		t.Fatalf("one taken out by hand moved by another save: %v", removed)
	}
	os.WriteFile(b.srv.cfg.File, []byte(`{"orchestrators": [{"name": "h1"}, {"name": "h2"}]}`), 0o600)
	_, rev, _ = readText(b.srv.cfg.File)
	if status, out := b.patchConfig(t, `{"baseRev": "`+rev+`", "orchestrators": [{"name": "h2"}]}`); status != 200 {
		t.Fatalf("once stopped: %d %s", status, out)
	}
	// its dir is in removed/ now, its session with it, and nothing makes it again until the restart
	removed, _ := filepath.Glob(removedGlob)
	if _, err := os.Stat(home); len(removed) != 1 || !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("removed %v, its Home: %v", removed, err)
	}
	if _, err := os.Stat(filepath.Join(removed[0], "state", "session.json")); err != nil {
		t.Errorf("its session: %v", err)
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
	// saved again: nothing more to move
	_, rev, _ = readText(b.srv.cfg.File)
	if status, out := b.patchConfig(t, `{"baseRev": "`+rev+`", "orchestrators": [{"name": "h2", "label": "H2"}]}`); status != 200 {
		t.Fatalf("again: %d %s", status, out)
	}
	if again, _ := filepath.Glob(filepath.Join(filepath.Dir(removed[0]), "h1-*")); len(again) != 1 {
		t.Errorf("removed %v", again)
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
	readEnv := func() string {
		got, _ := os.ReadFile(filepath.Join(filepath.Dir(file), "env.json"))
		return string(got)
	}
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
	if read() != before {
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
	// in env.json, the variables config.json had moved along; none left in config.json
	if got := readEnv(); got != "{\n  \"work\": {\n    \"GH_TOKEN\": \"ghp_new\",\n    \"CLAUDE_CONFIG_DIR\": \"~/.config/claude/work\",\n    \"NEW_ONE\": \"n3w\"\n  }\n}\n" || strings.Contains(read(), `"env"`) {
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
	if last != "orchestrators (work's env: ANTHROPIC_API_KEY taken out, EDITOR taken out, GH_TOKEN set, NEW_ONE set, NOT_THERE taken out; the env of work moved from config.json to env.json) (takes effect when the bridge restarts)" {
		t.Errorf("told at the PC: %s", last)
	}
	log := logs.String()
	if !strings.Contains(log, "[config] saved from the web UI: orchestrators (work's env: ANTHROPIC_API_KEY taken out, EDITOR taken out, GH_TOKEN set, NEW_ONE set, NOT_THERE taken out; the env of work moved from config.json to env.json)") ||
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
	os.WriteFile(file, []byte(`{"orchestrators": [{"name": "personal", "env": {"KEPT": "1"}}, {"name": "work"}]}`), 0o644)
	if status, out = b.patchConfig(t, `{"baseRev": "`+rev()+`", "orchestrators": [{"name": "personal", "env": {"LD_PRELOAD": "/x.so", "PATH": "/opt/bin:/usr/bin", "https_proxy": "http://proxy.example:3128"}}, {"name": "work"}]}`); status != 200 ||
		!strings.Contains(readEnv(), `"LD_PRELOAD": "/x.so"`) || !strings.Contains(readEnv(), `"PATH": "/opt/bin:/usr/bin"`) || !strings.Contains(readEnv(), `"https_proxy"`) {
		t.Fatalf("set: %d %s\n%s", status, out, readEnv())
	}
	if status, out = b.patchConfig(t, `{"baseRev": "`+rev()+`", "orchestrators": [{"name": "personal", "env": {"LD_PRELOAD": null, "PATH": null, "https_proxy": null}}, {"name": "work", "env": {"GH_TOKEN": "t", "NEW_ONE": "n"}}]}`); status != 200 ||
		strings.Contains(readEnv(), "LD_PRELOAD") || strings.Contains(readEnv(), `"PATH"`) || !strings.Contains(readEnv(), `"KEPT": "1"`) {
		t.Fatalf("taken out: %d %s\n%s", status, out, readEnv())
	}
	if status, out = b.patchConfig(t, `{"baseRev": "`+rev()+`", "orchestrators": [{"name": "personal", "env": {"KEPT": null}}, {"name": "work"}]}`); status != 200 {
		t.Fatalf("%d %s", status, out)
	}
	// a Home's last variable taken out: no empty env left behind
	if status, out = b.patchConfig(t, `{"baseRev": "`+rev()+`", "orchestrators": [{"name": "personal", "env": {"ONLY": "1"}}, {"name": "work", "env": {"GH_TOKEN": null, "NEW_ONE": null}}]}`); status != 200 {
		t.Fatalf("%d %s", status, out)
	}
	if status, out = b.patchConfig(t, `{"baseRev": "`+rev()+`", "orchestrators": [{"name": "personal", "env": {"ONLY": null}}, {"name": "work"}]}`); status != 200 || strings.Contains(read(), `"env"`) || readEnv() != "{}\n" {
		t.Fatalf("the last ones out: %d %s\n%s\n%s", status, out, read(), readEnv())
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
	if read() != before {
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

// env.json, the Homes' env beside config.json: what config.json still has is read too, env.json's value winning
// one both have; an edit by hand waits for a restart as config.json's does, and counts in the rev; the app's next
// save of the Homes moves config.json's over (never a value in an answer, the log or a notification); a Home taken
// out takes its env along; one that isn't a JSON object is saved over by nothing.
func TestConfigEnvFile(t *testing.T) {
	logs := captureLog(t)
	b, file := configBridge(t, `{"orchestrators": [{"name": "personal", "env": {"CLAUDE_CONFIG_DIR": "/c/personal", "GH_TOKEN": "from-config", "EDITOR": "vi"}}, {"name": "work"}]}`)
	envFile := filepath.Join(filepath.Dir(file), "env.json")
	readEnv := func() string {
		got, _ := os.ReadFile(envFile)
		return string(got)
	}
	configRev := func() string { _, rev, _ := readText(file); return rev }
	v, _ := b.configOf(t)
	if v.Rev != configRev() || len(v.RestartNeeded) != 0 {
		t.Fatalf("no env.json: %+v", v)
	}

	// by hand: a value that wins config.json's, another Home's directory, and a name that is no Home
	os.WriteFile(envFile, []byte(`{"personal": {"GH_TOKEN": "from-env"}, "work": {"CLAUDE_CONFIG_DIR": "/c/work"}, "nobody": {"X": "1"}}`), 0o644)
	v, body := b.configOf(t)
	if v.Rev == configRev() || !slices.Equal(v.RestartNeeded, []string{"orchestrators"}) || v.Orchestrators[1].ClaudeConfigDir != "/c/work" ||
		!slices.Equal(v.Orchestrators[0].OtherEnv, []string{"EDITOR", "GH_TOKEN"}) || strings.Contains(body, "from-") {
		t.Fatalf("with env.json: %+v", v)
	}
	disk, _, _, _ := diskConfig(file)
	if got := configFrom(disk).Orchestrators[0].Env; !maps.Equal(got, map[string]string{"CLAUDE_CONFIG_DIR": "/c/personal", "GH_TOKEN": "from-env", "EDITOR": "vi"}) {
		t.Errorf("as the bridge reads them: %v", got)
	}
	// a save over config.json's rev alone: env.json changed since
	if status, out := b.patchConfig(t, `{"baseRev": "`+configRev()+`", "canary": false}`); status != 409 || !strings.Contains(out, `"conflict"`) {
		t.Errorf("config.json's rev: %d %s", status, out)
	}
	// a save of anything but the Homes leaves the env where it is
	status, out := b.patchConfig(t, `{"baseRev": "`+v.Rev+`", "canary": false}`)
	if status != 200 || !strings.Contains(string(must(os.ReadFile(file))), "from-config") || !strings.Contains(readEnv(), `"nobody"`) {
		t.Fatalf("canary: %d %s", status, out)
	}

	// a save of the Homes (work's label): every Home's env is in env.json now, its own value kept where both had one
	v, _ = b.configOf(t)
	status, out = b.patchConfig(t, `{"baseRev": "`+v.Rev+`", "orchestrators": [{"name": "personal", "claudeConfigDir": "/c/personal"}, {"name": "work", "label": "Work", "claudeConfigDir": "/c/work"}]}`)
	if status != 200 {
		t.Fatalf("the move: %d %s", status, out)
	}
	if got := string(must(os.ReadFile(file))); strings.Contains(got, `"env"`) || strings.Contains(got, "from-config") {
		t.Errorf("config.json after the move:\n%s", got)
	}
	if got := readEnv(); got != "{\n  \"personal\": {\n    \"GH_TOKEN\": \"from-env\",\n    \"CLAUDE_CONFIG_DIR\": \"/c/personal\",\n    \"EDITOR\": \"vi\"\n  },\n  \"work\": {\n    \"CLAUDE_CONFIG_DIR\": \"/c/work\"\n  },\n  \"nobody\": {\n    \"X\": \"1\"\n  }\n}\n" {
		t.Errorf("env.json after the move:\n%s", got)
	}
	var saved configSaved
	json.Unmarshal([]byte(out), &saved)
	if v, _ = b.configOf(t); saved.Rev != v.Rev || !slices.Equal(v.RestartNeeded, []string{"orchestrators"}) {
		t.Errorf("read back: %s, %+v", out, v)
	}
	// the hand-written one is kept, private; both files are 0600
	backups, _ := os.ReadDir(filepath.Join(b.srv.cfg.StateDir, "backups", "env.json"))
	for _, f := range []string{file, envFile, filepath.Join(b.srv.cfg.StateDir, "backups", "env.json", backups[0].Name())} {
		if info, err := os.Stat(f); err != nil || info.Mode().Perm() != 0o600 {
			t.Errorf("%s: %v %v, want mode 0600", f, info, err)
		}
	}
	b.srv.bg.Wait()
	if !strings.Contains(logs.String(), "[config] saved from the web UI: orchestrators (the env of personal moved from config.json to env.json)") {
		t.Errorf("the log:\n%s", logs.String())
	}
	for where, text := range map[string]string{"the answer": out, "the log": logs.String(), "the PC": fmt.Sprint(b.world.Notifications())} {
		if strings.Contains(text, "from-") || strings.Contains(text, "/c/") {
			t.Errorf("%s has a value: %s", where, text)
		}
	}

	// work taken out: its env with it, as its entry's was; what is no Home stays
	status, out = b.patchConfig(t, `{"baseRev": "`+v.Rev+`", "orchestrators": [{"name": "personal", "claudeConfigDir": "/c/personal"}]}`)
	if got := readEnv(); status != 200 || strings.Contains(got, `"work"`) || !strings.Contains(got, `"nobody"`) {
		t.Errorf("work taken out: %d %s\n%s", status, out, got)
	}

	// not a JSON object: the app can't save over it, and the bridge wouldn't start on it
	os.WriteFile(envFile, []byte(`{"personal": `), 0o600)
	v, _ = b.configOf(t)
	if !strings.Contains(v.Problem, "env.json isn't a JSON object") || len(v.RestartNeeded) != 0 {
		t.Errorf("a broken env.json: %+v", v)
	}
	if status, out = b.patchConfig(t, `{"baseRev": "`+v.Rev+`", "canary": false}`); status != 409 || !strings.Contains(out, "not_editable") {
		t.Errorf("a save over a broken env.json: %d %s", status, out)
	}
	if _, ok := readFileConfig(envFile); ok {
		t.Error("Serve would start on it")
	}
}

// A Home's repositories (its composer offers them): set, read back absolute and once each, kept by an edit that leaves
// them out, taken out with []; never a key the bridge needs a restart for.
func TestConfigPatchRepos(t *testing.T) {
	b, file := configBridge(t, `{"orchestrators": [{"name": "personal", "repos": ["~/src/app", "relative/dir", 3]}, {"name": "work"}]}`+"\n")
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
	if got, _ := os.ReadFile(file); !strings.Contains(string(got), "\"repos\": [\n        \"~/src/app\",\n        \"/srv/site/\",") {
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
	if got, _ := os.ReadFile(file); strings.Count(string(got), `"repos"`) != 1 {
		t.Errorf("[] left the key:\n%s", got)
	}
}
