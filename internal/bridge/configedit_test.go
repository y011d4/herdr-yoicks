package bridge

import (
	"encoding/json"
	"fmt"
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
		`{"prWatch": true}`:                   "baseRev",
		`{"baseRev": "` + rev() + `"}`:        "nothing to change",
		`{"baseRev": "x", "host": "0.0.0.0"}`: "no other key",
		`{"baseRev": "x", "notifyUrl": "https://evil.example"}`:                                          "no other key",
		`{"baseRev": "x", "launchProfiles": {}}`:                                                         "nothing to change",
		`{"baseRev": "x", "prWatch": "yes"}`:                                                             "baseRev",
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
	// a Home's env may hold secrets: the file (made 0644 by configBridge) and its backup come out 0600
	for _, p := range []string{file, filepath.Join(b.srv.cfg.StateDir, "backups", "config.json", backups[0].Name())} {
		if info, err := os.Stat(p); err != nil || info.Mode().Perm() != 0o600 {
			t.Errorf("%s: %v %v, want mode 0600", filepath.Base(p), info, err)
		}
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
	if got := read(); !strings.Contains(got, "\"env\": {\n        \"GH_TOKEN\": \"ghp_new\",\n        \"CLAUDE_CONFIG_DIR\": \"~/.config/claude/work\",\n        \"NEW_ONE\": \"n3w\"\n      }") {
		t.Errorf("work's env:\n%s", got)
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
	os.WriteFile(file, []byte(`{"orchestrators": [{"name": "personal", "env": {"KEPT": "1"}}, {"name": "work"}]}`), 0o644)
	if status, out = b.patchConfig(t, `{"baseRev": "`+rev()+`", "orchestrators": [{"name": "personal", "env": {"LD_PRELOAD": "/x.so", "PATH": "/opt/bin:/usr/bin", "https_proxy": "http://proxy.example:3128"}}, {"name": "work"}]}`); status != 200 ||
		!strings.Contains(read(), `"LD_PRELOAD": "/x.so"`) || !strings.Contains(read(), `"PATH": "/opt/bin:/usr/bin"`) || !strings.Contains(read(), `"https_proxy"`) {
		t.Fatalf("set: %d %s\n%s", status, out, read())
	}
	if status, out = b.patchConfig(t, `{"baseRev": "`+rev()+`", "orchestrators": [{"name": "personal", "env": {"LD_PRELOAD": null, "PATH": null, "https_proxy": null}}, {"name": "work", "env": {"GH_TOKEN": "t", "NEW_ONE": "n"}}]}`); status != 200 ||
		strings.Contains(read(), "LD_PRELOAD") || strings.Contains(read(), `"PATH"`) || !strings.Contains(read(), `"KEPT": "1"`) {
		t.Fatalf("taken out: %d %s\n%s", status, out, read())
	}
	if status, out = b.patchConfig(t, `{"baseRev": "`+rev()+`", "orchestrators": [{"name": "personal", "env": {"KEPT": null}}, {"name": "work"}]}`); status != 200 {
		t.Fatalf("%d %s", status, out)
	}
	// a Home's last variable taken out: no empty env left behind
	if status, out = b.patchConfig(t, `{"baseRev": "`+rev()+`", "orchestrators": [{"name": "personal", "env": {"ONLY": "1"}}, {"name": "work", "env": {"GH_TOKEN": null, "NEW_ONE": null}}]}`); status != 200 {
		t.Fatalf("%d %s", status, out)
	}
	if status, out = b.patchConfig(t, `{"baseRev": "`+rev()+`", "orchestrators": [{"name": "personal", "env": {"ONLY": null}}, {"name": "work"}]}`); status != 200 || strings.Contains(read(), `"env"`) {
		t.Fatalf("the last ones out: %d %s\n%s", status, out, read())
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
