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

// The layout of a bridge from before the Home dirs: work with all of its files, side with its to-dos only, and a Home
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

func TestPrepareHomesMovesTheOldLayoutIn(t *testing.T) {
	data, state := legacyLayout(t)
	logs := captureLog(t)
	defs := []OrchestratorDef{homeDef(OrchestratorDef{Name: "work"}, data), homeDef(OrchestratorDef{Name: "side"}, data)}
	at := time.Date(2026, 11, 30, 9, 0, 0, 0, time.UTC)
	prepareHomes(defs, data, state, at)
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
		filepath.Join(work.Home, "backups", "local.md", "20261130T000000.000Z-abcd0123"): "older rules\n",
		side.stateFile("todos.json"):                                                     `[{"id":"a1b2c3"}]`,
	} {
		if got := read(path); got != want {
			t.Errorf("%s: %q, want %q", path, got, want)
		}
	}
	if link, err := os.Readlink(filepath.Join(work.Dir, "rules-link")); err != nil || link != "local.md" {
		t.Errorf("a link in its dir: %q %v", link, err)
	}
	for _, d := range []string{work.Home, side.Home, filepath.Dir(work.stateFile("x")), filepath.Join(work.Home, "backups")} {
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
	backup := filepath.Join(state, "backups", "pre-homes-20261130T090000Z")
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
	// what no Home has stays, named
	for _, p := range []string{filepath.Join(data, "orchestrators", "gone", "local.md"), filepath.Join(state, "headless", "gone.json")} {
		if _, err := os.Stat(p); err != nil {
			t.Errorf("%s: %v", p, err)
		}
	}
	log := logs.String()
	for _, want := range []string{
		"[homes] work: moved into " + work.Home + ": orchestrators/work, headless/work.json, todos/work.json, schedules/work.json, backups/local-work.md (as they were: " + backup + ")",
		"[homes] side: moved into " + side.Home + ": todos/side.json",
		"[homes] left where they were, as no Home of config.json has them: " + filepath.Join(data, "orchestrators", "gone") + ", " + filepath.Join(state, "headless", "gone.json"),
	} {
		if !strings.Contains(log, want) {
			t.Errorf("log lacks %q:\n%s", want, log)
		}
	}

	// again: nothing to move, no backup, no line
	before := logs.String()
	prepareHomes(defs, data, state, at.Add(time.Hour))
	if logs.String() != before {
		t.Errorf("a second start: %s", logs)
	}
	if backups, _ := filepath.Glob(filepath.Join(state, "backups", "pre-homes-*")); !slices.Equal(backups, []string{backup}) {
		t.Errorf("backups %v", backups)
	}
}

// A start cut short, or a file of the old layout made again (a bridge from before run meanwhile): the rest is moved,
// and what is already there is never written over.
func TestPrepareHomesNeverWritesOver(t *testing.T) {
	data, state := legacyLayout(t)
	work := homeDef(OrchestratorDef{Name: "work"}, data)
	os.MkdirAll(filepath.Dir(work.stateFile("x")), 0o700)
	os.WriteFile(work.stateFile("todos.json"), []byte("newer"), 0o600)
	logs := captureLog(t)
	prepareHomes([]OrchestratorDef{work}, data, state, time.Now())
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

func TestRemoveHome(t *testing.T) {
	data := t.TempDir()
	def := homeDef(OrchestratorDef{Name: "work"}, data)
	if to, err := removeHome(def, time.Now()); to != "" || err != nil {
		t.Errorf("no dir: %q %v", to, err)
	}
	os.MkdirAll(def.Dir, 0o700)
	os.WriteFile(def.stateFile("todos.json"), nil, 0o600) // no state/ yet: not made
	if err := writeHomeFile(def.stateFile("todos.json"), []byte("[]")); err != nil {
		t.Fatal(err)
	}
	to, err := removeHome(def, time.Date(2026, 11, 30, 9, 0, 0, 0, time.UTC))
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
	if err := writeHomeFile(def.stateFile("todos.json"), []byte("[]")); err == nil {
		t.Error("written")
	}
	if _, err := os.Stat(def.Home); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("made again: %v", err)
	}
	if err := writeHomeFile(filepath.Join("state", "todos.json"), nil); err == nil {
		t.Error("a relative path written")
	}
}
