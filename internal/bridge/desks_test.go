package bridge

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

// The layout of a bridge from before the Desk dirs: work with all of its files, side with its to-dos only, and a Desk
// config.json no longer has (gone), whose files stay.
func legacyLayout(t *testing.T) (data, state string) {
	t.Helper()
	root := t.TempDir()
	data, state = filepath.Join(root, "data"), filepath.Join(root, "state")
	write := func(path, text string, perm fs.FileMode) {
		os.MkdirAll(filepath.Dir(path), 0o755)
		if err := os.WriteFile(path, []byte(text), perm); err != nil {
			t.Fatal(err)
		}
	}
	work := filepath.Join(data, "orchestrators", "work")
	write(filepath.Join(work, "CLAUDE.md"), "claude\n", 0o644)
	write(filepath.Join(work, "local.md"), "work's rules\n", 0o644)
	write(filepath.Join(work, ".claude", "settings.local.json"), "{}\n", 0o600)
	os.Symlink("local.md", filepath.Join(work, "rules-link"))
	write(filepath.Join(state, "headless", "work.json"), `{"sessionId":"s"}`, 0o600)
	write(filepath.Join(state, "headless", "work.mcp.json"), `{"bearer"}`, 0o600)
	write(filepath.Join(state, "todos", "work.json"), "[]", 0o600)
	write(filepath.Join(state, "schedules", "work.json"), `{"runs":{}}`, 0o600)
	write(filepath.Join(state, "backups", "local-work.md", "20261130T000000.000Z-abcd0123"), "older rules\n", 0o600)
	write(filepath.Join(state, "todos", "side.json"), `[{"id":"a1b2c3"}]`, 0o600)
	write(filepath.Join(data, "orchestrators", "gone", "local.md"), "gone's rules\n", 0o644)
	write(filepath.Join(state, "headless", "gone.json"), `{}`, 0o600)
	write(filepath.Join(state, "backups", "config.json", "x"), "{}", 0o600)
	return data, state
}

func TestMoveLegacyFiles(t *testing.T) {
	data, state := legacyLayout(t)
	logs := captureLog(t)
	defs := []OrchestratorDef{deskDef(OrchestratorDef{Name: "work"}, data), deskDef(OrchestratorDef{Name: "side"}, data)}
	moveLegacyFiles(defs, data, state, filepath.Join(state, "backups", "pre-desks-20261130T090000Z"))
	read := func(path string) string {
		b, err := os.ReadFile(path)
		if err != nil {
			t.Errorf("%s: %v", path, err)
		}
		return string(b)
	}
	work, side := defs[0], defs[1]
	for path, want := range map[string]string{
		filepath.Join(work.Dir, "local.md"):                                              "work's rules\n",
		filepath.Join(work.Dir, ".claude", "settings.local.json"):                        "{}\n",
		work.stateFile("session.json"):                                                   `{"sessionId":"s"}`,
		work.stateFile("todos.json"):                                                     "[]",
		work.stateFile("schedules.json"):                                                 `{"runs":{}}`,
		filepath.Join(work.Desk, "backups", "local.md", "20261130T000000.000Z-abcd0123"): "older rules\n",
		side.stateFile("todos.json"):                                                     `[{"id":"a1b2c3"}]`,
	} {
		if got := read(path); got != want {
			t.Errorf("%s: %q, want %q", path, got, want)
		}
	}
	if link, err := os.Readlink(filepath.Join(work.Dir, "rules-link")); err != nil || link != "local.md" {
		t.Errorf("a link in its dir: %q %v", link, err)
	}
	for _, d := range []string{work.Desk, side.Desk, filepath.Dir(work.stateFile("x")), filepath.Join(work.Desk, "backups")} {
		if st, err := os.Stat(d); err != nil || st.Mode().Perm() != 0o700 {
			t.Errorf("%s: %v %v", d, st, err)
		}
	}
	// gone from where they were; the old MCP config gone with no copy (its bearer is dead)
	for _, p := range []string{"headless/work.json", "headless/work.mcp.json", "todos/work.json", "todos/side.json", "schedules", "backups/local-work.md"} {
		if _, err := os.Lstat(filepath.Join(state, p)); !errors.Is(err, fs.ErrNotExist) {
			t.Errorf("%s still there: %v", p, err)
		}
	}
	if _, err := os.Lstat(filepath.Join(data, "orchestrators", "work")); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("its old dir: %v", err)
	}
	// each as it was, in the backup, under its old path
	backup := filepath.Join(state, "backups", "pre-desks-20261130T090000Z")
	for path, want := range map[string]string{
		"data/orchestrators/work/local.md":                          "work's rules\n",
		"state/headless/work.json":                                  `{"sessionId":"s"}`,
		"state/todos/side.json":                                     `[{"id":"a1b2c3"}]`,
		"state/backups/local-work.md/20261130T000000.000Z-abcd0123": "older rules\n",
	} {
		if got := read(filepath.Join(backup, path)); got != want {
			t.Errorf("backup %s: %q", path, got)
		}
	}
	if _, err := os.Lstat(filepath.Join(backup, "state", "headless", "work.mcp.json")); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("the MCP config copied: %v", err)
	}
	if st, err := os.Stat(filepath.Join(backup, "state", "headless", "work.json")); err != nil || st.Mode().Perm() != 0o600 {
		t.Errorf("a copy's mode: %v %v", st, err)
	}
	// what no Desk has stays, named
	for _, p := range []string{filepath.Join(data, "orchestrators", "gone", "local.md"), filepath.Join(state, "headless", "gone.json")} {
		if _, err := os.Stat(p); err != nil {
			t.Errorf("%s: %v", p, err)
		}
	}
	log := logs.String()
	for _, want := range []string{
		"[desks] work: moved into " + work.Desk + ": orchestrators/work, headless/work.json, todos/work.json, schedules/work.json, backups/local-work.md (as they were: " + backup + ")",
		"[desks] side: moved into " + side.Desk + ": todos/side.json",
		"[desks] left where they were, as no Desk has them: " + filepath.Join(data, "orchestrators", "gone") + ", " + filepath.Join(state, "headless", "gone.json"),
	} {
		if !strings.Contains(log, want) {
			t.Errorf("log lacks %q:\n%s", want, log)
		}
	}

	// again: nothing to move, no backup, no line
	before := logs.String()
	moveLegacyFiles(defs, data, state, filepath.Join(state, "backups", "pre-desks-20261130T100000Z"))
	if logs.String() != before {
		t.Errorf("a second start: %s", logs)
	}
	if backups, _ := filepath.Glob(filepath.Join(state, "backups", "pre-desks-*")); !slices.Equal(backups, []string{backup}) {
		t.Errorf("backups %v", backups)
	}
}

// A start cut short, or a file of the old layout made again (a bridge from before run meanwhile): the rest is moved,
// and what is already there is never written over.
func TestMoveLegacyFilesNeverWritesOver(t *testing.T) {
	data, state := legacyLayout(t)
	work := deskDef(OrchestratorDef{Name: "work"}, data)
	os.MkdirAll(filepath.Dir(work.stateFile("x")), 0o700)
	os.WriteFile(work.stateFile("todos.json"), []byte("newer"), 0o600)
	logs := captureLog(t)
	moveLegacyFiles([]OrchestratorDef{work}, data, state, filepath.Join(state, "backups", "pre-desks-x"))
	if b, _ := os.ReadFile(work.stateFile("todos.json")); string(b) != "newer" {
		t.Errorf("written over: %q", b)
	}
	if b, _ := os.ReadFile(filepath.Join(state, "todos", "work.json")); string(b) != "[]" {
		t.Errorf("the old one: %q", b)
	}
	if b, _ := os.ReadFile(work.stateFile("session.json")); string(b) != `{"sessionId":"s"}` {
		t.Errorf("the rest: %q", b)
	}
	if !strings.Contains(logs.String(), filepath.Join(state, "todos", "work.json")+" stays where it is: "+work.stateFile("todos.json")+" is there already") {
		t.Errorf("log: %s", logs)
	}
}

func TestRemoveDesk(t *testing.T) {
	data := t.TempDir()
	def := deskDef(OrchestratorDef{Name: "work"}, data)
	if to, err := removeDesk(def, time.Now()); to != "" || err != nil {
		t.Errorf("no dir: %q %v", to, err)
	}
	os.MkdirAll(def.Dir, 0o700)
	os.WriteFile(def.stateFile("todos.json"), nil, 0o600) // no state/ yet: not made
	if err := writeDeskFile(def.stateFile("todos.json"), []byte("[]")); err != nil {
		t.Fatal(err)
	}
	to, err := removeDesk(def, time.Date(2026, 11, 30, 9, 0, 0, 0, time.UTC))
	if want := filepath.Join(data, "removed", "work-20261130T090000.000Z"); to != want || err != nil {
		t.Fatalf("%q %v, want %s", to, err, want)
	}
	if b, _ := os.ReadFile(filepath.Join(to, "state", "todos.json")); string(b) != "[]" {
		t.Errorf("its to-dos: %q", b)
	}
	if st, err := os.Stat(filepath.Dir(to)); err != nil || st.Mode().Perm() != 0o700 {
		t.Errorf("removed/: %v %v", st, err)
	}
	// a write of its, until the restart: its dir isn't made again
	if err := writeDeskFile(def.stateFile("todos.json"), []byte("[]")); err == nil {
		t.Error("written")
	}
	if _, err := os.Stat(def.Desk); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("made again: %v", err)
	}
	if err := writeDeskFile(filepath.Join("state", "todos.json"), nil); err == nil {
		t.Error("a relative path written")
	}
}

// The start moves an older bridge's configuration into the Desks: homes/ is desks/, each entry of config.json's
// orchestrators its Desk's desk.json (but its name, env and mode) and its env (env.json's over it) its env.json, then
// config.json without them, with their order; what held their env set aside with config.json as it was; a dir no entry
// names that is no Desk to removed/. A second start does nothing.
func TestPrepareDesksMovesTheConfigIn(t *testing.T) {
	root := t.TempDir()
	data, state, dir := filepath.Join(root, "data"), filepath.Join(root, "state"), filepath.Join(root, "config")
	write := func(path, text string) {
		os.MkdirAll(filepath.Dir(path), 0o755)
		if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	read := func(path string) string {
		b, _ := os.ReadFile(path)
		return string(b)
	}
	config, envFile := filepath.Join(dir, "config.json"), filepath.Join(dir, "env.json")
	const configText = `{"port": 8399, "orchestrators": [{"name": "work", "label": "Work", "mode": "headless", "env": {"TOKEN": "tok-was-9f2", "CLAUDE_CONFIG_DIR": "~/w"}, "schedules": [{"id": "a"}], "x": 1},
  "not an entry", {"name": "side"}, {"name": "work", "label": "twice"}], "launch_profiles": {}}`
	const envText = `{"work": {"TOKEN": "tok-now-9f2"}, "side": {"S": "s-val-9f2"}, "nobody": {"N": "n-val-9f2"}}`
	write(config, configText)
	write(envFile, envText)
	write(filepath.Join(data, "homes", "work", "state", "session.json"), `{"sessionId":"s"}`)
	write(filepath.Join(data, "homes", "gone", "state", "todos.json"), "[]")
	write(filepath.Join(data, "orchestrators", "side", "local.md"), "side's rules\n")
	write(filepath.Join(state, "backups", "config.json", "1"), "an old config.json")
	write(filepath.Join(state, "backups", "env.json", "1"), "an old env.json")
	logs := captureLog(t)
	at := time.Date(2026, 11, 30, 9, 0, 0, 0, time.UTC)
	if err := prepareDesks(config, data, state, at); err != nil {
		t.Fatal(err)
	}
	desks := filepath.Join(data, "desks")
	for path, want := range map[string]string{
		filepath.Join(desks, "work", "desk.json"):                "{\n  \"label\": \"Work\",\n  \"schedules\": [\n    {\n      \"id\": \"a\"\n    }\n  ],\n  \"x\": 1\n}\n",
		filepath.Join(desks, "work", "env.json"):                 "{\n  \"TOKEN\": \"tok-now-9f2\",\n  \"CLAUDE_CONFIG_DIR\": \"~/w\"\n}\n",
		filepath.Join(desks, "work", "state", "session.json"):    `{"sessionId":"s"}`,
		filepath.Join(desks, "side", "desk.json"):                "{}\n",
		filepath.Join(desks, "side", "env.json"):                 "{\n  \"S\": \"s-val-9f2\"\n}\n",
		filepath.Join(desks, "side", "orchestrator", "local.md"): "side's rules\n",
		config: "{\n  \"port\": 8399,\n  \"launch_profiles\": {},\n  \"desk_order\": [\n    \"work\",\n    \"side\"\n  ]\n}\n",
	} {
		if got := read(path); got != want {
			t.Errorf("%s:\n%s\nwant\n%s", path, got, want)
		}
	}
	for path, want := range map[string]os.FileMode{filepath.Join(desks, "side"): 0o700, filepath.Join(desks, "side", "env.json"): 0o600,
		filepath.Join(desks, "side", "desk.json"): 0o600, config: 0o600} {
		if info, err := os.Stat(path); err != nil || info.Mode().Perm() != want {
			t.Errorf("%s: %v %v, want %04o", path, info, err, want)
		}
	}
	// set aside, as they were: config.json and env.json, and the backups of both (they hold the Desks' env)
	backup := filepath.Join(state, "backups", "pre-desks-20261130T090000Z")
	for path, want := range map[string]string{
		filepath.Join(backup, "config.json"):                 configText,
		filepath.Join(backup, "env.json"):                    envText,
		filepath.Join(backup, "backups", "config.json", "1"): "an old config.json",
		filepath.Join(backup, "backups", "env.json", "1"):    "an old env.json",
	} {
		if got := read(path); got != want {
			t.Errorf("%s: %q", path, got)
		}
	}
	for _, gone := range []string{envFile, filepath.Join(state, "backups", "config.json"), filepath.Join(state, "backups", "env.json"), filepath.Join(data, "homes"), filepath.Join(desks, "gone")} {
		if _, err := os.Lstat(gone); !errors.Is(err, fs.ErrNotExist) {
			t.Errorf("%s still there: %v", gone, err)
		}
	}
	if removed, _ := filepath.Glob(filepath.Join(data, "removed", "gone-*", "state", "todos.json")); len(removed) != 1 {
		t.Errorf("the dir no entry names: %v", removed)
	}
	log := logs.String()
	for _, want := range []string{
		"[desks] " + filepath.Join(data, "homes") + " is " + desks + " now",
		"[desks] config.json's orchestrators are in desks/ now: work, side (config.json as it was: " + backup + ")",
		"[desks] " + envFile + " is read no more (each Desk's env is in its dir): moved to " + backup,
		"[desks] " + filepath.Join(desks, "gone") + ", which config.json doesn't name, is in " + filepath.Join(data, "removed", "gone-"),
		"[desks] side: moved into " + filepath.Join(desks, "side") + ": orchestrators/side",
	} {
		if !strings.Contains(log, want) {
			t.Errorf("the log lacks %q:\n%s", want, log)
		}
	}
	for _, secret := range []string{"tok-now-9f2", "tok-was-9f2", "s-val-9f2", "n-val-9f2"} {
		if strings.Contains(log, secret) {
			t.Errorf("the log has %s", secret)
		}
	}

	// again: nothing to do
	before := logs.String()
	if err := prepareDesks(config, data, state, at.Add(time.Hour)); err != nil || logs.String() != before || read(config) != "{\n  \"port\": 8399,\n  \"launch_profiles\": {},\n  \"desk_order\": [\n    \"work\",\n    \"side\"\n  ]\n}\n" {
		t.Errorf("a second start: %v\n%s", err, logs.String()[len(before):])
	}
	if backups, _ := filepath.Glob(filepath.Join(state, "backups", "pre-desks-*")); !slices.Equal(backups, []string{backup}) {
		t.Errorf("backups %v", backups)
	}

	// orchestrators written into config.json again (by hand, or an old copy put back): its entries win, the Desk's files
	// they replace set aside first
	write(config, `{"orchestrators": [{"name": "work", "label": "Again"}]}`)
	if err := prepareDesks(config, data, state, at.Add(2*time.Hour)); err != nil {
		t.Fatal(err)
	}
	again := filepath.Join(state, "backups", "pre-desks-20261130T110000Z")
	if read(filepath.Join(desks, "work", "desk.json")) != "{\n  \"label\": \"Again\"\n}\n" || !strings.Contains(read(filepath.Join(again, "desks", "work", "desk.json")), `"Work"`) ||
		read(filepath.Join(desks, "work", "env.json")) != "{\n  \"TOKEN\": \"tok-now-9f2\",\n  \"CLAUDE_CONFIG_DIR\": \"~/w\"\n}\n" {
		t.Errorf("again: %s", read(filepath.Join(desks, "work", "desk.json")))
	}
}

// An env.json that can't be read stops the start, with nothing moved: a Desk never starts without its env.
func TestPrepareDesksNeverWithoutTheEnv(t *testing.T) {
	root := t.TempDir()
	config := filepath.Join(root, "config.json")
	text := `{"orchestrators": [{"name": "work"}]}`
	os.WriteFile(config, []byte(text), 0o600)
	os.WriteFile(filepath.Join(root, "env.json"), []byte(`{"work": `), 0o600)
	err := prepareDesks(config, filepath.Join(root, "data"), filepath.Join(root, "state"), time.Now())
	if b, _ := os.ReadFile(config); err == nil || !strings.Contains(err.Error(), "env.json can't be read, isn't a regular file or isn't a JSON object") || string(b) != text {
		t.Errorf("%v; config.json %s", err, b)
	}
	if _, err := os.Lstat(filepath.Join(root, "data", "desks", "work")); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("its Desk: %v", err)
	}
}

// With no Desk anywhere, the bridge's default gets a dir of its own (its files from before the dirs moved in); a start cut short
// right after config.json was written leaves env.json beside it, which the next one sets aside.
func TestPrepareDesksDefaultAndALeftEnvFile(t *testing.T) {
	root := t.TempDir()
	data, state := filepath.Join(root, "data"), filepath.Join(root, "state")
	os.MkdirAll(filepath.Join(data, "orchestrators", "default"), 0o755)
	os.WriteFile(filepath.Join(data, "orchestrators", "default", "local.md"), []byte("mine\n"), 0o644)
	config, envFile := filepath.Join(root, "config.json"), filepath.Join(root, "env.json")
	os.WriteFile(envFile, []byte(`{"default": {"A": "1"}}`), 0o644)
	if err := prepareDesks(config, data, state, time.Date(2026, 11, 30, 9, 0, 0, 0, time.UTC)); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(filepath.Join(data, "desks", "default", "desk.json")); string(b) != "{}\n" {
		t.Errorf("the default's desk.json: %q", b)
	}
	if b, _ := os.ReadFile(filepath.Join(data, "desks", "default", "orchestrator", "local.md")); string(b) != "mine\n" {
		t.Errorf("its local.md: %q", b)
	}
	if b, _ := os.ReadFile(filepath.Join(state, "backups", "pre-desks-20261130T090000Z", "env.json")); string(b) != `{"default": {"A": "1"}}` {
		t.Errorf("env.json set aside: %q", b)
	}
	if _, err := os.Lstat(envFile); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("env.json: %v", err)
	}
	if _, err := os.Lstat(config); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("config.json made: %v", err)
	}
}

// A config.json that is a symlink is never replaced, so Desks it still has can't be moved out of it: the start stops,
// saying so, with nothing made (no default Desk in their place).
func TestPrepareDesksSymlinkedConfig(t *testing.T) {
	root := t.TempDir()
	target, config := filepath.Join(root, "dotfiles.json"), filepath.Join(root, "config.json")
	os.WriteFile(target, []byte(`{"orchestrators": [{"name": "work"}]}`), 0o600)
	os.Symlink(target, config)
	data := filepath.Join(root, "data")
	err := prepareDesks(config, data, filepath.Join(root, "state"), time.Now())
	if err == nil || !strings.Contains(err.Error(), `isn't a regular file (a symlink?) and still has "orchestrators"`) {
		t.Errorf("%v", err)
	}
	if _, err := os.Lstat(filepath.Join(data, "desks")); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("desks made: %v", err)
	}
	// one with no Desks left in it is read as it is
	os.WriteFile(target, []byte(`{"port": 8399}`), 0o600)
	if err := prepareDesks(config, data, filepath.Join(root, "state"), time.Now()); err != nil {
		t.Error(err)
	}
}
