package bridge

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"testing"
	"time"
)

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

// With no Desk at all, the start makes the bridge's default one; with one there, nothing.
func TestPrepareDesksMakesTheDefault(t *testing.T) {
	data := t.TempDir()
	if err := prepareDesks(data); err != nil {
		t.Fatal(err)
	}
	def := deskDef(OrchestratorDef{Name: "default"}, data)
	if b, _ := os.ReadFile(filepath.Join(def.Desk, "desk.json")); string(b) != "{}\n" {
		t.Errorf("the default's desk.json: %q", b)
	}
	if st, err := os.Stat(def.Desk); err != nil || st.Mode().Perm() != 0o700 {
		t.Errorf("its dir: %v %v", st, err)
	}
	os.RemoveAll(def.Desk)
	os.MkdirAll(filepath.Join(data, "desks", "work"), 0o700)
	os.WriteFile(filepath.Join(data, "desks", "work", "desk.json"), []byte("{}\n"), 0o600)
	if err := prepareDesks(data); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Lstat(def.Desk); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("a default made beside work: %v", err)
	}
}
