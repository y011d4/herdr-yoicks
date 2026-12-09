package worker

import (
	"os"
	"path/filepath"
	"testing"
)

// The store survives a restart (a new store on its file), keeps the file 0600 even where it was looser, starts empty
// on a missing or malformed file, and never loads a "__proto__" entry.
func TestPaneProfileStore(t *testing.T) {
	file := filepath.Join(t.TempDir(), "pane-profiles.json")
	if err := os.WriteFile(file, []byte(`{"__proto__":"evil","w9:p9":"claude"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(file, 0o644); err != nil { // looser than 0600 whatever the umask
		t.Fatal(err)
	}
	get := func(s *PaneProfileStore, pane string) string { p, _ := s.Get(pane); return p }
	a := NewPaneProfileStore(file)
	eq(t, "loaded", []string{get(a, "w9:p9"), get(a, "__proto__")}, []string{"claude", ""})
	a.Set("w1:p1", "claude-yolo")
	a.Set("w2:p3", "codex")
	a.Delete("w9:p9")
	a.Delete("w9:p9") // gone already: nothing written
	b := NewPaneProfileStore(file)
	eq(t, "after a restart", []string{get(b, "w1:p1"), get(b, "w2:p3"), get(b, "w9:p9")}, []string{"claude-yolo", "codex", ""})
	got, _ := os.ReadFile(file)
	info, _ := os.Stat(file)
	eq(t, "the file", []any{string(got), info.Mode().Perm()}, []any{`{"w1:p1":"claude-yolo","w2:p3":"codex"}`, os.FileMode(0o600)})
	for _, broken := range []string{filepath.Join(t.TempDir(), "never-written.json"), file} {
		os.WriteFile(file, []byte("{not json"), 0o600)
		s := NewPaneProfileStore(broken)
		_, ok := s.Get("w1:p1")
		eq(t, "empty: "+broken, ok, false)
		s.Set("w1:p1", "claude") // still writable afterwards
		eq(t, "written: "+broken, get(NewPaneProfileStore(broken), "w1:p1"), "claude")
	}
}
