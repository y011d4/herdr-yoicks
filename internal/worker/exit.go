package worker

// Closing the panes of finished workers. herdr can't close a pane when its agent
// exits (agent.start types the agent's command into an idle shell, and no API takes a
// close-on-exit), so a worker that ended (an orchestrator's /exit, or one that exited
// on its own) left its tab behind with an idle shell.
//
// StartOwn marks the shell of each tab, workspace or worktree it opens for a worker with
// Mark in its env (Start: herdr's tab.create/workspace.create/layout.apply). Each minute the bridge looks at the
// panes without an agent and closes one whose shell carries the mark and has been back in the foreground, nothing
// running in it, at every look for CloseAfter: the agent's process is gone, not just its hooks' report, and one that
// ended while the bridge was down (a redeploy) goes too. Nothing else is marked: panes the user opens and
// POST /api/agents' agents. The last pane of a linked worktree's workspace stays even when marked (a worker's in
// its new worktree, say): closing it would close the workspace, and worktree_remove, which closes it with the
// worktree, needs that open; once that checkout is gone (removed outside herdr), nothing does, and it goes too.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"strconv"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/account"
	"github.com/y011d4/herdr-yoicks/internal/model"
)

const Mark = "YOICKS_WORKER"

// CloseAfter is how long a worker's pane is seen finished before it is closed: far past a start's moment between its
// tab and its agent
const CloseAfter = 10 * time.Minute

// SweepFinished closes the panes of st that have been a finished worker's for CloseAfter: no agent, and a shell that
// is a worker's (marked) and in the foreground, nothing running in it, at each look since. since is when each was
// first seen so; this look's are returned with theirs, so one seen otherwise starts again (none while st isn't
// connected: what went on meanwhile is unknown). A due pane is closed right after its look, unless it is left open
// (left: agent_start's first task) or its linked worktree workspace's last pane while that checkout is there. One at a
// time, so two closing in one workspace can't both see the other's pane.
func SweepFinished(rpc model.Rpc, st *model.State, since map[string]time.Time, now time.Time, marked func(pid int) bool, left func(paneID string) bool) (map[string]time.Time, []string, error) {
	if !st.Connected {
		return nil, nil, nil
	}
	seen := map[string]time.Time{}
	var closed []string
	var errs []error
	for _, w := range st.Workspaces {
		for _, t := range w.Tabs {
			for _, p := range t.Panes {
				if p.Agent != nil {
					continue
				}
				fg, shell, err := account.ProcessInfo(rpc, p.PaneID)
				if err == nil && shell != 0 && fg == shell && marked(shell) {
					first, ok := since[p.PaneID]
					if !ok {
						first = now
					}
					seen[p.PaneID] = first
					if now.Sub(first) < CloseAfter || left(p.PaneID) {
						continue
					}
					var keep bool
					if keep, err = lastOfWorktree(rpc, w.WorkspaceID); err == nil && !keep {
						if _, err = rpc("pane.close", map[string]any{"pane_id": p.PaneID}); err == nil {
							closed = append(closed, p.PaneID)
							delete(seen, p.PaneID)
						}
					}
				}
				if err != nil && model.HerdrCode(err) != "pane_not_found" {
					errs = append(errs, fmt.Errorf("pane %s: %w", p.PaneID, err))
				}
			}
		}
	}
	return seen, closed, errors.Join(errs...)
}

// lastOfWorktree is whether workspace ws has one pane left and is a linked worktree's whose checkout is there
// (herdr's path for it, when it gives none, is taken as there)
func lastOfWorktree(rpc model.Rpc, ws string) (bool, error) {
	raw, err := rpc("workspace.get", map[string]any{"workspace_id": ws})
	if err != nil {
		return false, err
	}
	var got struct {
		Workspace struct {
			PaneCount int `json:"pane_count"`
			Worktree  *struct {
				IsLinkedWorktree bool   `json:"is_linked_worktree"`
				CheckoutPath     string `json:"checkout_path"`
			} `json:"worktree"`
		} `json:"workspace"`
	}
	json.Unmarshal(raw, &got)
	w := got.Workspace
	if w.Worktree == nil || !w.Worktree.IsLinkedWorktree || w.PaneCount > 1 {
		return false, nil
	}
	_, err = os.Stat(w.Worktree.CheckoutPath)
	return w.Worktree.CheckoutPath == "" || !errors.Is(err, fs.ErrNotExist), nil
}

// IsWorker is whether process pid started with Mark set, read by grep like
// account.OfPid, so no other variable is held.
func IsWorker(pid int) bool {
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	return exec.CommandContext(ctx, "grep", "-qzxF", Mark+"=1", "/proc/"+strconv.Itoa(pid)+"/environ").Run() == nil
}
