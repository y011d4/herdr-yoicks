package app

import (
	"net/http"
	"runtime"

	"github.com/y011d4/herdr-yoicks/internal/account"
	"github.com/y011d4/herdr-yoicks/internal/gitx"
	"github.com/y011d4/herdr-yoicks/internal/httpapi"
	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/internal/worker"
)

// startAgentRoute is POST /api/agents: a new agent from a named launch profile (its argv only: a caller never gives a
// command), cwd, name, workspace and task optional.
func (s *server) startAgentRoute(w http.ResponseWriter, r *http.Request, _ []string) {
	body := httpapi.ReadBody(w, r)
	if body == nil {
		return
	}
	// A `worktree` object means: create a worktree first, then start the agent in it
	// (atomic, with rollback). A present-but-malformed one is refused rather than
	// ignored, which would start in the default location.
	wt, hasWorktree := body["worktree"]
	if _, isObject := wt.(map[string]any); hasWorktree && !isObject {
		httpapi.JSONError(w, http.StatusBadRequest, "invalid_params", "worktree must be an object")
		return
	}
	in := worker.StartInput{Profile: model.JSField(body, "profile"), Cwd: model.JSField(body, "cwd"), Name: model.JSField(body, "name"),
		Workspace: model.JSField(body, "workspace"), Task: model.JSField(body, "task")}
	if hasWorktree {
		placed, err := gitx.PlaceWorktree(wt.(map[string]any), s.workspaces(), nil)
		if err != nil {
			httpapi.SendError(w, err)
			return
		}
		spec := worker.WorktreeInput(placed)
		in.Worktree = &spec
	}
	out, err := worker.Start(s.rpc, s.cfg.LaunchProfiles, in, worker.StartOptions{})
	if err != nil {
		httpapi.SendError(w, err)
		return
	}
	if profile, ok := body["profile"].(string); ok {
		s.profiles.Set(out.PaneID, profile)
	}
	httpapi.JSONOK(w, httpapi.OKWith(out))
}

// stopPaneRoute is DELETE /api/panes/:id: its agent stopped, its pane closed.
func (s *server) stopPaneRoute(w http.ResponseWriter, _ *http.Request, m []string) {
	paneID, ok := httpapi.DecodePathSegment(m[1])
	if !ok {
		httpapi.JSONError(w, http.StatusBadRequest, "invalid_params", "malformed pane id")
		return
	}
	if noHeadlessPane(w, paneID) {
		return
	}
	out, err := worker.Stop(s.rpc, paneID)
	if err != nil {
		httpapi.SendError(w, err)
		return
	}
	s.profiles.Delete(paneID)
	httpapi.JSONOK(w, httpapi.OKWith(out))
}

// agentRoute is /api/agents/:target/:action, target an agent's pane id or name.
func (s *server) agentRoute(w http.ResponseWriter, r *http.Request, m []string) {
	target, ok := httpapi.DecodePathSegment(m[1])
	if !ok {
		httpapi.JSONError(w, http.StatusBadRequest, "invalid_params", "malformed agent id")
		return
	}
	if noHeadlessPane(w, target) {
		return
	}
	action := m[2]
	switch {
	case action == "send" && r.Method == "POST":
		body := httpapi.ReadBody(w, r)
		if body == nil {
			return
		}
		// agent.prompt submits the text (with Enter) and refuses an empty one
		text, _ := body["text"].(string)
		if text == "" {
			httpapi.JSONError(w, http.StatusBadRequest, "invalid_params", "text must be a non-empty string")
			return
		}
		if _, err := s.rpc("agent.prompt", map[string]any{"target": target, "text": text}); err != nil {
			httpapi.HerdrFailure(w, err)
			return
		}
		httpapi.JSONOK(w, httpapi.OKWith(struct{}{}))
	case action == "clear" && r.Method == "POST":
		s.clearAgentRoute(w, target)
	default:
		httpapi.JSONError(w, http.StatusNotFound, "not_found", "unknown agent endpoint")
	}
}

// clearAgentRoute launches a fresh replacement (same profile + cwd) and closes the old
// pane. The pane id changes: the client re-follows the new pane.
//
// The replacement keeps the old agent's Claude account, which a plain new pane
// wouldn't have. Accounts are read from /proc (Linux): unknown, the clear is refused;
// not what came up, the old agent is kept.
func (s *server) clearAgentRoute(w http.ResponseWriter, target string) {
	readable := runtime.GOOS == "linux"
	acct := ""
	codexHome := "" // the old agent's, kept as its account is (account.WithCodexHome)
	// the store is keyed by pane id but target may be an agent name, so clearAgent
	// resolves the pane id and reports it (out.OldPaneID)
	out, err := worker.Clear(s.rpc, s.cfg.LaunchProfiles, target, func(id string) string {
		p, _ := s.profiles.Get(id)
		return p
	}, worker.ClearOptions{
		EnvFor: account.WithCodexHome(&codexHome, func(oldPaneID string) (map[string]string, error) {
			if readable {
				acct, codexHome, _ = account.PaneHomes(s.rpc, oldPaneID)
				if acct == "" {
					return nil, &model.LifecycleError{Status: 409, Code: "account_unknown", Message: "can't tell this agent's Claude account, so it was left as is"}
				}
			}
			return account.Env(acct, ""), nil
		}),
		Verify: func(paneID string) error {
			if acct == "" {
				return nil
			}
			if err := worker.WaitForDetected(s.rpc, paneID); err != nil {
				return err
			}
			got, onCodex, err := account.PaneHomes(s.rpc, paneID)
			if err != nil {
				return err
			}
			if got != acct {
				return &model.LifecycleError{Status: 409, Code: "account_mismatch", Message: "the fresh session came up under another Claude account"}
			}
			if codexHome != "" && onCodex != codexHome {
				return &model.LifecycleError{Status: 409, Code: "account_mismatch", Message: "the fresh session came up on another Codex home"}
			}
			return nil
		},
	})
	if err != nil {
		httpapi.SendError(w, err)
		return
	}
	// the old mapping goes only once the old pane is gone: if the close failed it
	// still exists and keeps its recorded profile
	if out.ClosedOld {
		s.profiles.Delete(out.OldPaneID)
	}
	s.profiles.Set(out.PaneID, out.Profile)
	httpapi.JSONOK(w, httpapi.OKWith(out))
}
