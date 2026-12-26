package worker

import (
	"encoding/json"
	"fmt"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/tools/fakeherdr"
)

// workerSnap is w1 (a plain checkout: tab t1 with p1 and p2), w2 (a linked worktree
// with one pane, p3) and w3 (a linked worktree with two, p4 and p5); agents in the
// panes named.
func workerSnap(withAgent ...string) *model.State {
	return model.CreateState(workerRaw(withAgent...), 0, nil)
}

func workerRaw(withAgent ...string) model.RawSnapshot {
	linked := true
	wt := &model.RawWorktree{RepoKey: "/r/.git", RepoRoot: "/r", IsLinkedWorktree: &linked}
	snap := model.RawSnapshot{
		Workspaces: []model.RawWorkspace{{WorkspaceID: "w1"}, {WorkspaceID: "w2", Worktree: wt}, {WorkspaceID: "w3", Worktree: wt}},
		Tabs:       []model.RawTab{{TabID: "t1", WorkspaceID: "w1"}, {TabID: "t2", WorkspaceID: "w2"}, {TabID: "t3", WorkspaceID: "w3"}, {TabID: "t4", WorkspaceID: "w3"}},
	}
	for _, p := range []struct{ id, tab string }{{"p1", "t1"}, {"p2", "t1"}, {"p3", "t2"}, {"p4", "t3"}, {"p5", "t4"}} {
		pane := model.RawPane{PaneID: p.id, TabID: p.tab}
		if slices.Contains(withAgent, p.id) {
			pane.Agent = "claude"
		}
		snap.Panes = append(snap.Panes, pane)
	}
	return snap
}

func TestSweepFinished(t *testing.T) {
	now := time.Unix(1_000_000, 0)
	there, gone := t.TempDir(), filepath.Join(t.TempDir(), "removed")
	idle, busy := `{"shell_pid":10,"foreground_process_group_id":10}`, `{"shell_pid":10,"foreground_process_group_id":11}`
	for _, c := range []struct {
		name, pane string
		agent      bool
		info       string        // pane.process_info's answer; "" is pane_not_found
		marked     bool          // its shell is a worker's
		age        time.Duration // how long it has been seen finished; < 0: not yet
		panes      int           // its workspace's pane count, as workspace.get says
		checkout   string        // its linked worktree's checkout
		closed     bool          // pane.close sent
		counted    bool          // in the map returned
	}{
		{"a worker's idle shell, seen first", "p1", false, idle, true, -1, 2, "", false, true},
		{"seen so for less than CloseAfter", "p1", false, idle, true, CloseAfter - time.Minute, 2, "", false, true},
		{"seen so for CloseAfter", "p1", false, idle, true, CloseAfter, 2, "", true, false},
		{"an agent in it again", "p1", true, idle, true, CloseAfter, 2, "", false, false},
		{"something else runs in the shell", "p1", false, busy, true, CloseAfter, 2, "", false, false},
		{"not a worker's", "p1", false, idle, false, CloseAfter, 2, "", false, false},
		{"no shell pid", "p1", false, `{"foreground_process_group_id":10}`, true, CloseAfter, 2, "", false, false},
		{"closed meanwhile", "p1", false, "", true, CloseAfter, 2, "", false, false},
		{"one of two in a worktree", "p4", false, idle, true, CloseAfter, 2, there, true, false},
		{"the last in a worktree's workspace", "p3", false, idle, true, CloseAfter, 1, there, false, true},
		{"the last in a worktree's workspace, its checkout gone", "p3", false, idle, true, CloseAfter, 1, gone, true, false},
		{"the last in a worktree's workspace, no checkout said", "p3", false, idle, true, CloseAfter, 1, "", false, true},
		{"one left open, its agent ended on its first task", "p5", false, idle, true, CloseAfter, 2, there, false, true},
	} {
		others := []string{} // every other pane has an agent: only c.pane is looked at
		for _, id := range []string{"p1", "p2", "p3", "p4", "p5"} {
			if id != c.pane || c.agent {
				others = append(others, id)
			}
		}
		since := map[string]time.Time{"p9": now.Add(-time.Hour)} // a pane gone from the state is dropped
		if c.age >= 0 {
			since[c.pane] = now.Add(-c.age)
		}
		var closes []any
		rpc := func(method string, params map[string]any) (json.RawMessage, error) {
			switch {
			case method == "pane.process_info" && params["pane_id"] == c.pane:
				if c.info == "" {
					return nil, &model.HerdrError{Code: "pane_not_found"}
				}
				return json.RawMessage(`{"process_info":` + c.info + `}`), nil
			case method == "workspace.get":
				linked := params["workspace_id"] != "w1"
				return json.RawMessage(fmt.Sprintf(`{"workspace":{"pane_count":%d,"worktree":{"is_linked_worktree":%v,"checkout_path":%q}}}`, c.panes, linked, c.checkout)), nil
			case method == "pane.close":
				closes = append(closes, params["pane_id"])
				return json.RawMessage(`{}`), nil
			}
			return nil, fmt.Errorf("unexpected %s %v", method, params)
		}
		next, closed, err := SweepFinished(rpc, workerSnap(others...), since, now, func(pid int) bool { return c.marked && pid == 10 }, func(id string) bool { return id == "p5" })
		first, counted := next[c.pane]
		if err != nil || (len(closes) == 1) != c.closed || len(closes) > 1 || slices.Equal(closed, []string{c.pane}) != c.closed ||
			counted != c.counted || counted && !first.Equal(now.Add(-max(c.age, 0))) || len(next) > 1 {
			t.Errorf("%s: closed %v (pane.close %v), %v, counted %v", c.name, closed, closes, err, next)
		}
	}
	// disconnected: nothing looked at, and a reconnect starts afresh
	rpc := func(method string, _ map[string]any) (json.RawMessage, error) {
		return nil, fmt.Errorf("unexpected %s", method)
	}
	if next, closed, err := SweepFinished(rpc, workerSnap().WithConnected(false), map[string]time.Time{"p1": now.Add(-time.Hour)}, now, func(int) bool { return true }, func(string) bool { return false }); next != nil || closed != nil || err != nil {
		t.Errorf("disconnected: %v %v %v", next, closed, err)
	}
	// herdr failing a look is told, and that pane isn't counted
	if next, _, err := SweepFinished(rpc, workerSnap("p2", "p3", "p4", "p5"), nil, now, func(int) bool { return true }, func(string) bool { return false }); len(next) != 0 || err == nil || !strings.Contains(err.Error(), "pane p1: unexpected pane.process_info") {
		t.Errorf("an error: %v %v", next, err)
	}
}

func TestIsWorker(t *testing.T) {
	needsAccounts(t)
	for env, want := range map[string]bool{Mark + "=1": true, Mark + "=10": false, "X" + Mark + "=1": false, "": false} {
		p := exec.Command("sleep", "30")
		p.Env = []string{env}
		if err := fakeherdr.StartAgent(p); err != nil {
			t.Fatal(err)
		}
		if got := IsWorker(p.Process.Pid); got != want {
			t.Errorf("%q: %v", env, got)
		}
		p.Process.Kill()
		p.Wait()
	}
}
