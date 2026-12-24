package app

// A diff review in crit (internal/review): the routes, what a request is of (critTarget), and where a finished round's
// message goes (deliverReview).

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/account"
	"github.com/y011d4/herdr-yoicks/internal/desk"
	"github.com/y011d4/herdr-yoicks/internal/gitx"
	"github.com/y011d4/herdr-yoicks/internal/herdr"
	"github.com/y011d4/herdr-yoicks/internal/httpapi"
	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/internal/review"
	"github.com/y011d4/herdr-yoicks/internal/todo"
	"github.com/y011d4/herdr-yoicks/internal/worker"
)

// defNames is the configured Desks' names, in order.
func defNames(defs []desk.OrchestratorDef) []string {
	var names []string
	for _, d := range defs {
		names = append(names, d.Name)
	}
	return names
}

// deliverReview gives a finished round's message to whom it is for: the agent it was started on (herdr's agent.prompt,
// which refuses an agent at a dialog rather than press Enter into it); for a PR, the worker its to-do item names, else
// its Desk while it runs (as the user's message; not with a question open). With turn, an agent's comes back once its
// turn on it has ended (or ctx has), its replies in by then; a Desk's at once (it has no shell: a worker of its answers
// them). False: no one took it.
func (s *server) deliverReview(ctx context.Context, j review.Job, text string, turn bool) bool {
	// only to an agent of the review's account (the pane may run another's by now; a name may be another's worker)
	prompt := func(target string) bool {
		pane, err := worker.OwnPane(s.rpc, target, j.Account)
		if err != nil {
			return false
		}
		if turn {
			return s.promptTurn(ctx, pane, text)
		}
		_, err = s.rpc("agent.prompt", map[string]any{"target": pane, "text": text})
		return err == nil
	}
	if j.PaneID != "" {
		return prompt(j.PaneID)
	}
	if j.Worker != "" && prompt(j.Worker) { // herdr's target: the agent's name
		return true
	}
	if h := s.headless[j.Desk]; h != nil {
		if _, running := h.view(); running {
			_, err := h.Send(text, nil, nil, "")
			return err == nil
		}
	}
	return false
}

// promptTurn gives the agent in pane text, back once the turn it starts has ended (herdr's edge wait, on a connection
// with no deadline; or once ctx has ended): false when it never got it (refused; or submitted and never taken up, its
// input box then cleared: worker.TakeUp; or herdr went away, a restart, with the agent not on it).
func (s *server) promptTurn(ctx context.Context, pane, text string) bool {
	settled := []string{"done", "idle"}
	look := func() (status string, completions float64, err error) {
		raw, err := s.rpc("agent.get", map[string]any{"target": pane})
		a := model.AgentFromResult(raw)
		status, _ = a["agent_status"].(string)
		return status, num(a["completion_seq"]), err
	}
	st, before, lookErr := look() // its last turn's end so far: one on this text ends later
	idleBefore := lookErr == nil && (st == "idle" || st == "done")
	_, err := s.client.Wait(ctx, "agent.prompt", map[string]any{"target": pane, "text": text, "wait": map[string]any{"until": settled}})
	if err == nil || ctx.Err() != nil {
		return true
	}
	switch code := model.HerdrCode(err); {
	case code == "agent_prompt_stalled": // submitted, its Enter dropped: Enter again, then its turn's end
		if err := worker.TakeUp(s.rpc, pane); err != nil && err != worker.ErrEnded {
			return false
		}
	case code == "agent_not_running": // it ended on it
		return true
	case errors.Is(err, herdr.ErrNoAnswer): // it went out, and herdr went away before answering (a restart mid-turn): the
		// agent tells, once herdr is back (5 s at most)
		status, after, err := look()
		for end := time.Now().Add(5 * time.Second); err != nil && ctx.Err() == nil && time.Now().Before(end); {
			select {
			case <-ctx.Done():
				continue
			case <-time.After(500 * time.Millisecond):
			}
			status, after, err = look()
		}
		switch {
		case ctx.Err() != nil: // stopped meanwhile: as above, nothing to hand over
			return true
		// its turn on it ended while herdr was away; not one it was on already (a completion of that one says nothing)
		case err == nil && idleBefore && after > before:
			return true
		case err != nil || (status != "working" && status != "blocked"):
			return false
		}
	default: // refused, or herdr unreachable before it went out
		return false
	}
	s.client.Wait(ctx, "agent.wait", map[string]any{"target": pane, "until": settled})
	return true
}

// critRoute is POST /api/crit: {paneId} or {desk, url}; answers {id, open}: open is the review's page with a one-time
// code, for a tab of its own (review's Serve trades it for the cookie).
func (s *server) critRoute(w http.ResponseWriter, r *http.Request, _ []string) {
	if s.crits.Bin == "" {
		httpapi.JSONError(w, http.StatusNotFound, "crit_missing", "crit isn't installed on this PC (github.com/tomasz-tomczyk/crit)")
		return
	}
	body := httpapi.ReadBody(w, r)
	if body == nil {
		return
	}
	j, err := s.critTarget(body)
	if err != nil {
		httpapi.SendError(w, err)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), s.crits.StartTimeout+5*time.Second)
	defer cancel()
	rv, err := s.crits.Open(ctx, j)
	if err == review.ErrBusy && s.critOrphaned(rv) {
		rv.GiveWay()
		rv, err = s.crits.Open(ctx, j)
	}
	if err == review.ErrBusy {
		httpapi.JSONError(w, http.StatusConflict, "review_open", err.Error())
		return
	}
	if err != nil {
		httpapi.JSONError(w, http.StatusBadGateway, "crit_failed", err.Error())
		return
	}
	httpapi.JSONOK(w, httpapi.OKWith(struct {
		ID   string `json:"id"`
		Open string `json:"open"`
	}{rv.ID, "/crit/" + rv.ID + "/?code=" + rv.Code()}))
}

// critOrphaned is whether the app has nothing left to stop rv from: its agent's pane has no agent now, or its PR is on its
// Desk's to-do list no more.
func (s *server) critOrphaned(rv *review.Review) bool {
	if !rv.Started() {
		return false
	}
	if rv.PaneID != "" {
		st := s.state()
		p := (*model.PaneNode)(nil)
		if st != nil {
			p = st.Pane(rv.PaneID)
		}
		return p == nil || p.Agent == nil
	}
	return !slices.ContainsFunc(s.todos.Items(rv.Desk), func(it model.TodoItem) bool { return it.URL != nil && todo.PRURL(*it.URL) == rv.URL })
}

// critDeleteRoute is DELETE /api/crit/<id>: Stop on a review running (nothing is handed over), Dismiss on one no one took.
func (s *server) critDeleteRoute(w http.ResponseWriter, _ *http.Request, m []string) {
	id := m[1]
	if !s.crits.Dismiss(id) {
		httpapi.JSONError(w, http.StatusNotFound, "not_found", "no review "+id)
		return
	}
	httpapi.JSONOK(w, httpapi.OKWith(struct{}{}))
}

// critTarget is what a review request is of and for, or why there is none (a *LifecycleError).
func (s *server) critTarget(body map[string]any) (j review.Job, err error) {
	refuse := func(status int, code, msg string) (review.Job, error) {
		return j, &model.LifecycleError{Status: status, Code: code, Message: msg}
	}
	st := s.state()
	if st == nil {
		return refuse(http.StatusBadGateway, "unavailable", "herdr not connected")
	}
	if id, ok := body["paneId"].(string); ok {
		p := st.Pane(id)
		if p == nil || p.Agent == nil {
			return refuse(http.StatusNotFound, "not_found", "no agent in pane "+id)
		}
		where := p.LaunchCwd
		if where == nil {
			where = p.Cwd
		}
		if where != nil {
			j.Dir = gitx.Top(*where)
		}
		if j.Dir == "" {
			return refuse(http.StatusBadRequest, "not_a_repo", "the agent isn't in a git checkout")
		}
		j.Account, _ = account.OfPane(s.rpc, id)
		if j.Account == "" {
			return refuse(http.StatusForbidden, "account_unknown", "the agent's Claude account can't be read")
		}
		if d := account.OfDir(j.Dir); d != "" && d != j.Account {
			return refuse(http.StatusForbidden, "account_mismatch", "its directory belongs to another Claude account")
		}
		j.Args, j.PaneID, j.Of = []string{"--no-open"}, id, "the changes in "+j.Dir
		for _, d := range s.cfg.Orchestrators { // the Desk of its account: where the app shows it if no one takes it
			if s.headless[d.Name].account() == j.Account {
				j.Desk = d.Name
				break
			}
		}
		return j, nil
	}
	desk, _ := body["desk"].(string)
	link, _ := body["url"].(string)
	h := s.headless[desk]
	if h == nil {
		return refuse(http.StatusNotFound, "not_found", "no Desk named "+desk)
	}
	pr := todo.PRURL(link)
	if pr == "" {
		return refuse(http.StatusBadRequest, "invalid_params", "paneId, or desk and a github.com PR url")
	}
	j.Account, j.Desk, j.URL, j.Of = h.account(), desk, pr, pr
	for _, it := range s.todos.Items(desk) { // its worker: the one its to-do item names
		if it.URL != nil && todo.PRURL(*it.URL) == pr && it.Agent != nil {
			j.Worker = *it.Agent
		}
	}
	return s.crits.PRJob(st, j)
}
