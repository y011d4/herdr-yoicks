package app

import (
	"context"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"slices"
	"strings"

	"github.com/y011d4/herdr-yoicks/internal/activity"
	"github.com/y011d4/herdr-yoicks/internal/desk"
	"github.com/y011d4/herdr-yoicks/internal/httpapi"
	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/internal/todo"
)

// todoRoute is DELETE /api/orchestrators/:name/todos/:id, the user ticked the item off, or dismissed it (?dismiss=1):
// removed without being done, so its orchestrator takes no step from it; and PATCH {due}, snoozed: put off to due (ms),
// under Later until then and reminded once again then, its orchestrator not told (the list it reads shows the due).
func (s *server) todoRoute(w http.ResponseWriter, r *http.Request, m []string) {
	d, ok := s.deskNamed(m[1])
	name := d.Name
	id, idOK := httpapi.DecodePathSegment(m[2])
	if !ok || !idOK {
		httpapi.JSONError(w, http.StatusNotFound, "not_found", "no such orchestrator")
		return
	}
	if r.Method == "PATCH" {
		body := httpapi.ReadBody(w, r)
		if body == nil {
			return
		}
		due, ok := body["due"].(float64)
		now := model.NowMs()
		if !ok || due != math.Trunc(due) || due <= float64(now) || due > float64(now+todo.MaxSnooze) {
			httpapi.JSONError(w, http.StatusBadRequest, "invalid_params", "due: a time ahead, in ms, at most a year away")
			return
		}
		if item, err := s.todos.Snooze(name, id, int64(due)); err != nil {
			httpapi.JSONError(w, http.StatusInternalServerError, "error", err.Error())
		} else if item == nil {
			httpapi.JSONError(w, http.StatusNotFound, "not_found", "no item "+id+" on "+name+"'s list")
		} else {
			s.activity.Add(name, activity.Event{Kind: "todo_snoozed", Text: item.Text, Agent: item.Agent, URL: item.URL, Due: item.Due})
			httpapi.JSONOK(w, httpapi.OKWith(struct{}{}))
		}
		return
	}
	q, err := url.ParseQuery(r.URL.RawQuery) // Query() would drop a malformed pair, a dismiss in it too
	vals, dismiss := q["dismiss"]
	if err != nil || dismiss && !slices.Equal(vals, []string{"1"}) { // never read as done: that wakes its next step
		httpapi.JSONError(w, http.StatusBadRequest, "bad_request", "dismiss: 1 or absent")
		return
	}
	item, err := s.todos.Done(name, id)
	if err != nil {
		httpapi.JSONError(w, http.StatusInternalServerError, "error", err.Error())
		return
	}
	if item == nil {
		httpapi.JSONError(w, http.StatusNotFound, "not_found", "no item "+id+" on "+name+"'s list")
		return
	}
	if h := s.headless[name]; h != nil {
		h.tickedOff(*item, dismiss)
	}
	httpapi.JSONOK(w, httpapi.OKWith(struct{}{}))
}

// remindTodos looks at the to-do items (each minute): each come due is checked before the user is
// reminded of it (checkDue), and the user is reminded of each whose check ran out (TakeDue).
func (s *server) remindTodos(now int64) {
	for name, items := range s.todos.TakeDue(now) {
		s.bg.Go(func() { s.checkDue(name, items) }) // gh may take seconds: not on the minute's tick
	}
}

// checkDue checks name's items come due before the user is reminded of them, once per due. A PR's
// item whose PR is merged or closed is taken off unreminded, and its Desk told so it can follow up;
// the others wake the Desk ([yoicks] to-do due, rules.md), which confirms, rewords, puts off or ticks
// off each within todo.CheckWait, else the user is reminded of it as it is. A Desk that can't be
// woken (stopped) checks nothing: the user is reminded of them now, as they are, and none is taken
// off unseen. gh failing, a PR is looked at as an open one.
func (s *server) checkDue(name string, items []model.TodoItem) {
	h := s.headless[name]
	if h == nil || !h.takesWakes() {
		var ids []string
		for _, it := range items {
			ids = append(ids, it.ID)
		}
		s.todos.Remind(name, ids)
		return
	}
	var urls []string
	for _, it := range items {
		if u := todo.ItemPR(it); u != "" && !slices.Contains(urls, u) {
			urls = append(urls, u)
		}
	}
	var states map[string]todo.PRInfo
	if len(urls) > 0 {
		ctx, cancel := context.WithTimeout(context.Background(), todo.PRsTimeout)
		var err error
		if states, err = s.prStates(ctx, urls); err != nil {
			logf("[todo] %s: the PRs come due not looked up: %s", name, err)
		}
		cancel()
	}
	var remind []string
	for _, it := range items {
		state := states[todo.ItemPR(it)].State
		if state == "MERGED" || state == "CLOSED" {
			// (an error saving: it stays, and its check runs out; a Stop during gh's look: off, untold)
			if gone, err := s.todos.Done(name, it.ID); err == nil && gone != nil {
				how := map[string]string{"MERGED": "merged", "CLOSED": "closed unmerged"}[state]
				line := "[yoicks] to-do taken off, its PR was " + how + ": " + todo.Line(*gone, false)
				ev := activity.Event{Kind: "pr_" + strings.ToLower(state), Text: gone.Text, Agent: gone.Agent, URL: gone.URL}
				if h.queueSchedule(line) {
					ev.Notice = &line
				}
				s.activity.Add(name, ev)
			}
			continue
		}
		if !h.queueSchedule("[yoicks] to-do due: " + todo.Line(it, true)) {
			remind = append(remind, it.ID)
		}
	}
	s.todos.Remind(name, remind)
}

// todoAlert reminds the user of name's to-do items: to every client (orchestrator_alert, kind todo),
// ntfy and the PC. One alert naming them all: a phone's notifications are tagged by Desk, so a second
// would replace the first.
func (s *server) todoAlert(name string, items []model.TodoItem) {
	i := slices.IndexFunc(s.cfg.Orchestrators, func(d desk.OrchestratorDef) bool { return d.Name == name })
	if i < 0 || len(items) == 0 {
		return
	}
	message := items[0].Text
	if len(items) > 1 {
		var texts []string
		for _, it := range items {
			texts = append(texts, it.Text)
		}
		message = fmt.Sprintf("%d items: %s", len(items), strings.Join(texts, " · "))
	}
	s.broadcastAlert(s.cfg.Orchestrators[i], "todo", message)
}
