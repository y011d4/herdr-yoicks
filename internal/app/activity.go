package app

// The Desks' activity logs (internal/activity): their route, what the server notes on them, and the text it gives a
// question and its answers there.

import (
	"io/fs"
	"math"
	"net/http"
	"runtime/debug"
	"slices"
	"strconv"
	"strings"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/y011d4/herdr-yoicks/internal/activity"
	"github.com/y011d4/herdr-yoicks/internal/httpapi"
	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/internal/question"
)

// buildOf is what this bridge runs: the web's BUILD (its assets/index-<hash>.js, as Settings → App version shows it; dev
// for none), and its Version, then its commit where the binary has one (a source build's).
func buildOf(web fs.FS) (build, detail string) {
	build, detail = "dev", Version
	if m, _ := fs.Glob(web, "assets/index-*.js"); len(m) > 0 {
		build = strings.TrimSuffix(strings.TrimPrefix(m[0], "assets/index-"), ".js")
	}
	if info, ok := debug.ReadBuildInfo(); ok {
		for _, s := range info.Settings {
			if s.Key == "vcs.revision" && len(s.Value) >= 12 {
				detail += " " + s.Value[:12]
			}
		}
	}
	return build, detail
}

// toolUseOf is the tool_use id of a Desk's call (Claude Code's _meta), nil when it has none.
func toolUseOf(req *mcp.CallToolRequest) *string {
	id, _ := req.Params.Meta["claudecode/toolUseId"].(string)
	return model.Strp(id)
}

// askedText is a question's questions on one line each, " / " between them.
func askedText(qs []model.AskQuestion) string {
	var asked []string
	for _, q := range qs {
		asked = append(asked, model.OneLine(q.Question))
	}
	return strings.Join(asked, " / ")
}

// answersText is what answers (question → label(s)) give qs, in their order, " / " between them.
func answersText(qs []model.AskQuestion, answers map[string]any) string {
	var given []string
	for _, q := range qs {
		if a, _ := answers[q.Question].(string); model.JSTrim(a) != "" {
			given = append(given, model.OneLine(a))
		}
	}
	return strings.Join(given, " / ")
}

// activityRoute is GET /api/orchestrators/:name/activity, its events newest first (?before=<id>: those older than that
// one), and POST …/activity/seen {id}: the user has seen them up to that one, or {read: {at, n}}: has read its chat up to
// that post.
func (s *server) activityRoute(w http.ResponseWriter, r *http.Request, m []string) {
	d, ok := s.deskNamed(m[1])
	if !ok {
		httpapi.JSONError(w, http.StatusNotFound, "not_found", "no such orchestrator")
		return
	}
	if r.Method == "GET" {
		before, err := strconv.ParseInt(model.FirstNonEmpty(r.URL.Query().Get("before"), "0"), 10, 64)
		if err != nil || before < 0 {
			httpapi.JSONError(w, http.StatusBadRequest, "invalid_params", "before: an event's id")
			return
		}
		p := s.activity.Page(d.Name, before)
		x, file := s.topicsOf(d.Name)
		x.nameTopics(file, p.Events)
		httpapi.JSONOK(w, p)
		return
	}
	body := httpapi.ReadBody(w, r)
	if body == nil {
		return
	}
	count := func(v any) int64 { // a whole number from 1; 0: none
		if n, _ := v.(float64); n == math.Trunc(n) && n >= 1 && n <= 1<<53 {
			return int64(n)
		}
		return 0
	}
	if read, ok := body["read"].(map[string]any); ok {
		to := model.ReadMark{At: count(read["at"]), N: count(read["n"])}
		if to.At == 0 || to.N == 0 {
			httpapi.JSONError(w, http.StatusBadRequest, "invalid_params", "read: a post's time and number, {at, n}")
			return
		}
		s.activity.ReadTo(d.Name, to)
	} else if id := count(body["id"]); id > 0 {
		s.activity.See(d.Name, id)
	} else {
		httpapi.JSONError(w, http.StatusBadRequest, "invalid_params", "id: an event's id")
		return
	}
	httpapi.JSONOK(w, httpapi.OKWith(struct{}{}))
}

// ── what the server notes: of the agents of a Desk's account ────────────────

// noteOnDesks notes ev on each Desk whose account is account (an agent's, as the cache has it; nil: none).
func (s *server) noteOnDesks(account *string, ev activity.Event) {
	for name, h := range s.headless {
		if account != nil && h.account() == *account {
			s.activity.Add(name, ev)
		}
	}
}

// noteEnded notes on its Desks each named agent of the last push that st no longer has (its agent exited, or its pane
// closed), accounts the panes' as they were then. st not connected: none, and none from the next either (what went
// meanwhile is unknown). s.bmu held.
func (s *server) noteEnded(st *model.State, accounts map[string]*string) {
	if !st.Connected {
		s.agentNames = nil
		return
	}
	names := map[string]string{}
	for id, p := range st.Panes() {
		if a := p.Agent; a != nil && a.HerdrName != nil {
			names[id] = *a.HerdrName
		} else if old, ok := s.agentNames[id]; ok && a != nil { // a name not fetched again yet
			names[id] = old
		}
	}
	for id, name := range s.agentNames {
		if _, still := names[id]; !still {
			s.noteOnDesks(accounts[id], activity.Event{Kind: "worker_ended", Agent: new(name)})
		}
	}
	s.agentNames = names
}

// noteBlocked notes a named agent gone blocked on its account's Desks, but on one that watches it, whose watch tells it
// (worker_status, with the line it woke its Desk with).
func (s *server) noteBlocked(change model.StatusChange, st *model.State) {
	p := st.Pane(change.PaneID)
	if change.To != "blocked" || p == nil || p.Agent == nil || p.Agent.HerdrName == nil {
		return
	}
	account := s.accounts.Accounts()[change.PaneID]
	for name, h := range s.headless {
		if account != nil && h.account() == *account && !h.watching(change.PaneID) {
			s.activity.Add(name, activity.Event{Kind: "worker_status", Text: "blocked", Agent: new(*p.Agent.HerdrName)})
		}
	}
}

// noteAnswer notes on its account's Desks that the user answered pane's agent from the app: asked, what it asked;
// given, the answer.
func (s *server) noteAnswer(paneID, asked, given string) {
	ev := activity.Event{Kind: "worker_answered", Text: asked, Detail: model.Strp(given)}
	if st := s.state(); st != nil {
		if p := st.Pane(paneID); p != nil && p.Agent != nil && p.Agent.HerdrName != nil {
			ev.Agent = new(*p.Agent.HerdrName)
		}
	}
	s.noteOnDesks(s.accounts.Accounts()[paneID], ev)
}

// notePrompt notes that the user answered pane's prompt p (as read off its screen; nil: none) with digit: its question,
// and that option's label.
func (s *server) notePrompt(paneID string, p *question.ParsedPrompt, digit string) {
	if p == nil {
		return
	}
	asked, given := "", ""
	if p.Question != nil {
		asked = model.OneLine(*p.Question)
	}
	for _, o := range p.Options {
		if o.Send == digit {
			given = o.Label
		}
	}
	s.noteAnswer(paneID, asked, given)
}

// askAnswers is what a dialog's answers give (each question's picks, then its text), " / " between them.
func askAnswers(answers []question.Answer) string {
	var given []string
	for _, a := range answers {
		parts := slices.Clone(a.Pick)
		if text := model.OneLine(a.Text); text != "" {
			parts = append(parts, text)
		}
		given = append(given, strings.Join(parts, ", "))
	}
	return strings.Join(given, " / ")
}
