package bridge

import (
	"encoding/json"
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
		`{"prWatch": true}`:                   "baseRev",
		`{"baseRev": "` + rev() + `"}`:        "nothing to change",
		`{"baseRev": "x", "host": "0.0.0.0"}`: "no other key",
		`{"baseRev": "x", "notifyUrl": "https://evil.example"}`:                                          "no other key",
		`{"baseRev": "x", "launchProfiles": {}}`:                                                         "no other key",
		`{"baseRev": "x", "prWatch": "yes"}`:                                                             "baseRev",
		`{"baseRev": "x", "orchestrators": []}`:                                                          "between 1 and",
		`{"baseRev": "x", "orchestrators": [{"name": "a b"}]}`:                                           "orchestrators[0].name",
		`{"baseRev": "x", "orchestrators": [{"name": "../up"}]}`:                                         "orchestrators[0].name",
		`{"baseRev": "x", "orchestrators": [{"name": "a"}, {"name": "a"}]}`:                              "there twice",
		`{"baseRev": "x", "orchestrators": [{"name": "a", "label": "two\nlines"}]}`:                      "label",
		`{"baseRev": "x", "orchestrators": [{"name": "a", "label": "` + strings.Repeat("あ", 41) + `"}]}`: "label",
		`{"baseRev": "x", "orchestrators": [{"name": "a", "claudeConfigDir": "relative/dir"}]}`:          "claudeConfigDir",
		`{"baseRev": "x", "orchestrators": [{"name": "a", "codexHome": "~"}]}`:                           "codexHome",
		`{"baseRev": "x", "orchestrators": [{"name": "a", "env": {"ANTHROPIC_API_KEY": "sk"}}]}`:         "no other key",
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
	if status, out := b.patchConfig(t, `{"baseRev": "0000000000000000", "prWatch": true}`); status != 409 || !strings.Contains(out, `"conflict"`) || read() != before {
		t.Fatalf("an old rev: %d %s", status, out)
	}

	// the two switches: one key each, the rest of the file as it was (canary off is the script's `"canary": false`)
	status, out := b.patchConfig(t, `{"baseRev": "`+rev()+`", "prWatch": true, "canary": false}`)
	var saved configSaved
	json.Unmarshal([]byte(out), &saved)
	got := read()
	if status != 200 || saved.Rev != textRev([]byte(got)) || !slices.Equal(saved.RestartNeeded, []string{"pr_watch"}) {
		t.Fatalf("the switches: %d %s", status, out)
	}
	for _, kept := range []string{`"notify_url": "https://ntfy.example.net/s3cret"`, `"pr_watch": true`, `"canary": false`, `"kept"`, `"not an entry"`, `"ghp_kept"`,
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
	b.srv.bg.Wait()
	shown := b.world.Notifications()
	if len(shown) != 1 || shown[0]["title"] != "yoicks: config.json changed from the app" || shown[0]["body"] != "pr_watch, canary (takes effect when the bridge restarts)" {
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
		// the same directory, written another way: left as it was written; the label gone; the other env kept, in place
		`{"env":{"CLAUDE_CONFIG_DIR":"/home/u/.config/claude/work","CODEX_HOME":"~/.config/codex/work","GH_TOKEN":"ghp_kept"},"name":"work"}`,
		`{"env":{"CLAUDE_CONFIG_DIR":"~/.config/claude/side"},"label":"Side","name":"side"}`,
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
	// the member order inside an entry it kept: env's GH_TOKEN before the path that was there, the new one last
	if !strings.Contains(read(), "\"GH_TOKEN\": \"ghp_kept\",\n        \"CLAUDE_CONFIG_DIR\": \"/home/u/.config/claude/work\",\n        \"CODEX_HOME\": \"~/.config/codex/work\"") {
		t.Errorf("work's env:\n%s", read())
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
	if status, out = b.patchConfig(t, `{"baseRev": "", "prWatch": false}`); status != 409 || !strings.Contains(out, "not_editable") {
		t.Errorf("a symlink: %d %s", status, out)
	}
	// one that isn't JSON: nothing to edit into
	os.Remove(file)
	os.WriteFile(file, []byte(`{"port": 8399,`), 0o644)
	if status, out = b.patchConfig(t, `{"baseRev": "`+textRev([]byte(`{"port": 8399,`))+`", "prWatch": false}`); status != 409 || !strings.Contains(out, "not_editable") {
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
	want := "{\n  \"orchestrators\": [\n    {\n      \"name\": \"default\",\n      \"label\": \"" + label + "\"\n    },\n    {\n      \"name\": \"work\",\n      \"env\": {\n        \"CLAUDE_CONFIG_DIR\": \"~/.config/claude/work\",\n        \"CODEX_HOME\": \"~/.config/codex/work\"\n      }\n    }\n  ]\n}\n"
	if string(got) != want {
		t.Errorf("the new file:\n%s", got)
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
	if info, _ := os.Stat(file); info.Mode().Perm() != 0o600 {
		t.Errorf("its mode: %v", info.Mode())
	}
	// made meanwhile by another program: the form read none
	if status, out = b.patchConfig(t, `{"baseRev": "", "prWatch": true}`); status != 409 || !strings.Contains(out, `"conflict"`) {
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
	_, rev, _ := readText(b.srv.cfg.File)
	without := `{"baseRev": "` + rev + `", "orchestrators": [{"name": "h2"}]}`
	if status, out := b.patchConfig(t, without); status != 409 || !strings.Contains(out, `"running"`) {
		t.Fatalf("taking out a running Home: %d %s", status, out)
	}
	if status, out := b.post(t, "stop", ""); status != 200 {
		t.Fatalf("stop: %d %s", status, out)
	}
	b.waitStatus(t, "stopped")
	if status, out := b.patchConfig(t, without); status != 200 {
		t.Fatalf("once stopped: %d %s", status, out)
	}
}
