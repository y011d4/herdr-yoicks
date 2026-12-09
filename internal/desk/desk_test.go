package desk

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/fsx"
)

func TestRemove(t *testing.T) {
	data := t.TempDir()
	def := OrchestratorDef{Name: "work"}.In(data)
	if to, err := remove(def, time.Now()); to != "" || err != nil {
		t.Errorf("no dir: %q %v", to, err)
	}
	os.MkdirAll(def.Dir, 0o700)
	if err := fsx.WriteIn(def.StateFile("todos.json"), []byte("[]")); err != nil {
		t.Fatal(err)
	}
	to, err := remove(def, time.Date(2026, 11, 30, 9, 0, 0, 0, time.UTC))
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
	if err := fsx.WriteIn(def.StateFile("todos.json"), []byte("[]")); err == nil {
		t.Error("written")
	}
	if _, err := os.Stat(def.Desk); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("made again: %v", err)
	}
}

// With no Desk at all, the start makes the bridge's default one; with one there, nothing.
func TestPrepare(t *testing.T) {
	data := t.TempDir()
	if err := Prepare(data); err != nil {
		t.Fatal(err)
	}
	def := OrchestratorDef{Name: "default"}.In(data)
	if b, _ := os.ReadFile(filepath.Join(def.Desk, "desk.json")); string(b) != "{}\n" {
		t.Errorf("the default's desk.json: %q", b)
	}
	if st, err := os.Stat(def.Desk); err != nil || st.Mode().Perm() != 0o700 {
		t.Errorf("its dir: %v %v", st, err)
	}
	os.RemoveAll(def.Desk)
	writeDesk(t, data, "work", "{}\n", "")
	if err := Prepare(data); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Lstat(def.Desk); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("a default made beside work: %v", err)
	}
	os.RemoveAll(filepath.Join(data, "desks"))
	os.WriteFile(filepath.Join(data, "desks"), nil, 0o600)
	if err := Prepare(data); err == nil {
		t.Error("no error where desks/ can't be made")
	}
}

// Schedules reads each usable Desk name's first entry (internal/schedule parses its list); a Desk whose files can't be
// read has none.
func TestSchedules(t *testing.T) {
	file := fromJSON(t, `{"orchestrators": [
	  {"name": "work", "schedules": [{"id": "digest", "at": "18:00", "prompt": "sum up"}]},
	  {"name": "work", "schedules": [{"id": "shadowed", "at": "09:00", "prompt": "x"}]},
	  {"name": "side"},
	  {"name": "bad name", "schedules": [{"id": "x", "at": "09:00", "prompt": "x"}]},
	  "not an entry"
	]}`).(map[string]any)
	file["orchestrators"] = append(file["orchestrators"].([]any), map[string]any{"name": "broken", "env": unreadable("unreadable")})
	if got := Schedules(file); len(got) != 2 || len(got["work"]) != 1 || got["work"][0].ID != "digest" || got["side"] == nil || len(got["side"]) != 0 {
		t.Errorf("%+v", got)
	}
}
