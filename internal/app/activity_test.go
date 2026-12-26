package app

import (
	"encoding/json"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/activity"
	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/internal/todo"
)

func eventKinds(evs []activity.Event) []string {
	var out []string
	for _, e := range evs {
		out = append(out, e.Kind)
	}
	return out
}

// A Desk's reports are read off its stream: a text block, and a thinking block its signature tags as narration
// (internal/transcript's tests).
func TestStreamReports(t *testing.T) {
	var m hlModel
	for b, want := range map[string]int{`{"type":"text","text":"T"}`: 1, `{"type":"thinking","thinking":"T","signature":"CAQSIQoRCBQYAjgBQgluYXJyYXRpb24SDAABAgMEBQYHCAkKCxoC//8="}`: 1,
		`{"type":"thinking","thinking":"T","signature":"CAQSIAoQCBQYAjgBQgh0aGlua2luZxIMAAECAwQFBgcICQoLGgL//w=="}`: 0} {
		b = strings.Replace(b, `"T"`, `"<!-- thread w-a: done -->\nok"`, 1)
		if st := m.apply([]byte(`{"type":"assistant","message":{"role":"assistant","content":[`+b+`]}}`), 0); len(st.Reports) != want {
			t.Errorf("%s: %+v", b, st.Reports)
		}
	}
}

// A Desk's activity through the bridge: its reports, its question, the to-do list's changes (the user's with the line
// its Desk was woken with), the API's pages and seen, as the State's mark shows them.
func TestHeadlessActivity(t *testing.T) {
	b := startHeadless(t, t.TempDir(), nil, nil)
	b.start(t)
	b.waitStatus(t, "idle")
	page := func(query string) activity.Page {
		t.Helper()
		status, body, _ := b.do(t, "GET", "/api/orchestrators/"+b.name+"/activity"+query, b.token, nil)
		var p activity.Page
		if status != 200 || json.Unmarshal([]byte(body), &p) != nil {
			t.Fatalf("%d %s", status, body)
		}
		return p
	}
	waitKinds := func(n int) []activity.Event {
		t.Helper()
		var evs []activity.Event
		waitUntil(t, 10*time.Second, strconv.Itoa(n)+" events", func() bool { evs = page("").Events; return len(evs) >= n })
		return evs
	}

	b.send(t, "thread w-a")
	if e := waitKinds(1)[0]; e.Kind != "report" || e.Text != "opened PR #1, CI green" || *e.Agent != "w-a" {
		t.Errorf("%+v", e)
	}
	b.waitStatus(t, "done")
	b.send(t, "ask")
	q := b.waitFor(t, "the question", func(v model.OrchestratorView) bool { return v.Headless.Pending != nil }).Headless.Pending
	answer, _ := json.Marshal(map[string]any{"id": q.ID, "answers": map[string]string{q.Questions[0].Question: q.Questions[0].Options[0].Label}})
	if status, body := b.post(t, "answer", string(answer)); status != 200 {
		t.Fatalf("%d %s", status, body)
	}
	evs := waitKinds(3)
	if e := evs[1]; e.Kind != "question_asked" || e.Text != q.Questions[0].Question || e.ToolUse == nil {
		t.Errorf("%+v", e)
	}
	if e := evs[0]; e.Kind != "question_answered" || *e.Detail != q.Questions[0].Options[0].Label || e.ToolUse == nil || *e.ToolUse != *evs[1].ToolUse {
		t.Errorf("%+v", e)
	}

	items, _, err := b.srv.todos.Apply(b.name, todo.Change{Add: []todo.NewItem{{Text: "merge #12", Agent: "w-a", URL: "https://github.com/o/r/pull/12"},
		{Text: "rotate the key"}, {Text: "look at the cache"}}, Source: "toolu_todo"}, model.NowMs())
	if err != nil {
		t.Fatal(err)
	}
	path := "/api/orchestrators/" + b.name + "/todos/"
	due := model.NowMs() + 3_600_000
	for _, r := range []struct{ method, path, body string }{{"DELETE", path + items[0].ID, ""}, {"DELETE", path + items[1].ID + "?dismiss=1", ""},
		{"PATCH", path + items[2].ID, `{"due":` + strconv.FormatInt(due, 10) + `}`}} {
		if status, body, _ := b.do(t, r.method, r.path, b.token, []byte(r.body)); status != 200 {
			t.Fatalf("%s %s: %d %s", r.method, r.path, status, body)
		}
	}
	evs = waitKinds(9)
	if got := eventKinds(evs[:6]); !slices.Equal(got, []string{"todo_snoozed", "todo_dismissed", "todo_done", "todo_added", "todo_added", "todo_added"}) {
		t.Errorf("%v", got)
	}
	if e := evs[0]; *e.Due != due || e.Text != "look at the cache" || e.Notice != nil {
		t.Errorf("%+v", e)
	}
	if e := evs[2]; *e.Notice != "[yoicks] to-do done by the user: merge #12 (w-a, https://github.com/o/r/pull/12)" || *e.Agent != "w-a" {
		t.Errorf("%+v", e)
	}
	if e := evs[5]; e.Text != "merge #12" || *e.ToolUse != "toolu_todo" {
		t.Errorf("%+v", e)
	}
	if p := page("?before=" + strconv.FormatInt(evs[1].ID, 10)); len(p.Events) != len(evs)-2 || p.Events[0].ID != evs[2].ID {
		t.Errorf("%+v", p)
	}

	// seen: the State has it, up to the newest
	last := evs[0].ID
	if status, body := b.post(t, "activity/seen", `{"id":`+strconv.FormatInt(last+5, 10)+`}`); status != 200 {
		t.Fatalf("%d %s", status, body)
	}
	v := b.waitFor(t, "seen", func(v model.OrchestratorView) bool { return v.Activity.Seen == last })
	if v.Activity.Last != last || v.Activity.SeenAt == nil {
		t.Errorf("%+v", v.Activity)
	}
	// how far its chat is read: the State has it, the events seen as they were
	if status, body := b.post(t, "activity/seen", `{"read":{"at":1795478400000,"n":2}}`); status != 200 {
		t.Fatalf("%d %s", status, body)
	}
	b.waitFor(t, "read", func(v model.OrchestratorView) bool {
		return v.Activity.Read != nil && *v.Activity.Read == model.ReadMark{At: 1795478400000, N: 2} && v.Activity.Seen == last
	})
	for _, c := range []struct {
		method, path, body string
		want               int
	}{{"POST", "activity/seen", `{"id":0}`, 400}, {"POST", "activity/seen", `{"id":1.5}`, 400}, {"POST", "activity/seen", `{}`, 400},
		{"POST", "activity/seen", `{"read":{"at":1.5,"n":1}}`, 400}, {"POST", "activity/seen", `{"read":{"at":1}}`, 400},
		{"GET", "activity?before=x", "", 400}, {"GET", "activity/seen", "", 404}, {"POST", "activity", "{}", 404}} {
		if status, body, _ := b.do(t, c.method, "/api/orchestrators/"+b.name+"/"+c.path, b.token, []byte(c.body)); status != c.want {
			t.Errorf("%s %s %s: %d %s", c.method, c.path, c.body, status, body)
		}
	}
}

// An agent of a Desk's account that the Desk doesn't watch: its blocked is noted (no line woke the Desk), and its end.
func TestHeadlessActivityOfAgents(t *testing.T) {
	needsAccounts(t)
	b := startHeadless(t, t.TempDir(), nil, nil)
	w := addWorker(t, b, "idle", nil)
	b.start(t)
	b.waitStatus(t, "idle")
	b.waitFor(t, "w1 on the Desk", func(v model.OrchestratorView) bool { return slices.Contains(v.Agents, "w1p") })
	newest := func(kind string) func() bool {
		return func() bool {
			evs := b.srv.activity.Page(b.name, 0).Events
			return len(evs) > 0 && evs[0].Kind == kind && *evs[0].Agent == "w1" && evs[0].Notice == nil
		}
	}
	b.fake.Emit("pane.agent_detected", map[string]any{"pane_id": "w1p"}) // a rebuild, whose agent.list names it
	waitUntil(t, 10*time.Second, "w1 named", func() bool { return b.srv.client.State().Pane("w1p").Agent.HerdrName != nil })
	w.Set("w1p", "blocked")
	b.fake.Emit("pane.agent_status_changed", map[string]any{"pane_id": "w1p", "agent_status": "blocked"})
	waitUntil(t, 10*time.Second, "w1 blocked", newest("worker_status"))
	w.Exit("w1p")
	b.fake.Emit("pane.agent_detected", map[string]any{"pane_id": "w1p"})
	waitUntil(t, 10*time.Second, "w1 ended", newest("worker_ended"))
	if got := eventKinds(b.srv.activity.Page(b.name, 0).Events); !slices.Equal(got, []string{"worker_ended", "worker_status"}) {
		t.Errorf("%v", got)
	}
}
