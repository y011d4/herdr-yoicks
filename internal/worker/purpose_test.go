package worker

import (
	"maps"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/y011d4/herdr-yoicks/internal/model"
)

func TestCheckPurpose(t *testing.T) {
	for in, want := range map[string]string{
		"  ログイン後の\nリダイレクトを直す\t": "ログイン後の リダイレクトを直す",
		"a\x00b":                "a b",
		"":                      "",
		" \n ":                  "",
		strings.Repeat("あ", 60): strings.Repeat("あ", 60),
	} {
		if got, err := CheckPurpose(in); err != nil || got != want {
			t.Errorf("%q: %q %v, want %q", in, got, err, want)
		}
	}
	if _, err := CheckPurpose(strings.Repeat("あ", 61)); err == nil || !strings.Contains(err.Error(), "at most 60") {
		t.Errorf("61 characters: %v", err)
	}
}

// A purpose stays while its pane hasn't been seen with an agent (the State lags the start), and
// goes once a pane seen with one has none, or is gone; a restart keeps the rest.
func TestPurposeStore(t *testing.T) {
	path := filepath.Join(t.TempDir(), "agent-purposes.json")
	s := NewPurposeStore(path)
	changes := 0
	s.OnChange = func() { changes++ }
	state := func(connected bool, panes ...model.RawPane) *model.State {
		return model.CreateState(model.RawSnapshot{Workspaces: []model.RawWorkspace{{WorkspaceID: "w1"}}, Tabs: []model.RawTab{{TabID: "t1", WorkspaceID: "w1"}}, Panes: panes}, 0, nil).WithConnected(connected)
	}
	agent := func(id string) model.RawPane {
		return model.RawPane{PaneID: id, TabID: "t1", WorkspaceID: "w1", Agent: "claude", AgentStatus: "idle"}
	}
	shell := func(id string) model.RawPane { return model.RawPane{PaneID: id, TabID: "t1", WorkspaceID: "w1"} }

	const t0 = 1_000_000
	s.Set("p1", "テストを直す", t0)
	s.Set("p2", "docs", t0)
	s.Set("p3", "gone", t0)
	s.Set("p3", "", t0)           // none: removed
	s.Set("p4", "exits fast", t0) // its agent goes before the State ever shows it
	if changes != 5 {
		t.Errorf("%d changes", changes)
	}
	s.Prune(state(true), t0+1000) // nothing seen yet: all kept
	s.Prune(state(true, agent("p1"), agent("p2")), t0+2000)
	s.Prune(state(false), t0+purposeGrace+1) // disconnected: tells nothing
	if got := s.Purposes(); !maps.Equal(got, map[string]string{"p1": "テストを直す", "p2": "docs", "p4": "exits fast"}) {
		t.Fatalf("%v", got)
	}
	if info, err := os.Stat(path); err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("the file: %v %v", info, err)
	}
	s.Prune(state(true, shell("p1"), agent("p2")), t0+3000) // p1's agent exited
	if got := s.Purposes(); !maps.Equal(got, map[string]string{"p2": "docs", "p4": "exits fast"}) {
		t.Fatalf("p1 exited: %v", got)
	}
	s.Prune(state(true, agent("p2")), t0+purposeGrace+1) // never seen, and the grace is over
	if got := NewPurposeStore(path).Purposes(); !maps.Equal(got, map[string]string{"p2": "docs"}) {
		t.Fatalf("after a restart: %v", got)
	}
	s.Set("p2", "retask", t0+purposeGrace+2) // unseen again, its agent there
	s.Prune(state(true, agent("p2")), t0+3*purposeGrace)
	s.Prune(state(true), t0+3*purposeGrace)
	if got := s.Purposes(); len(got) != 0 {
		t.Errorf("p2's pane is gone: %v", got)
	}
	os.WriteFile(path, []byte("{oops"), 0o600)
	if got := NewPurposeStore(path).Purposes(); got == nil || len(got) != 0 {
		t.Errorf("a malformed file: %v", got)
	}
}

// The state dir the store writes in is 0700 where it was looser.
func TestPurposeStoreDirPrivate(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "state")
	os.Mkdir(dir, 0o755)
	os.Chmod(dir, 0o755)
	s := NewPurposeStore(filepath.Join(dir, "agent-purposes.json"))
	s.Set("p1", "docs", 1_000_000)
	if info, _ := os.Stat(dir); info.Mode().Perm() != 0o700 {
		t.Errorf("state dir: %v", info.Mode())
	}
}
