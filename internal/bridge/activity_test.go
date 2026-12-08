package bridge

import (
	"cmp"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
)

func eventKinds(evs []ActivityEvent) []string {
	var out []string
	for _, e := range evs {
		out = append(out, e.Kind)
	}
	return out
}

// The log: ids that only grow, a schedule's quiet runs as one while nothing else comes between, pages newest first,
// seen never going back nor past the newest, what is past its age or count dropped, the file read again, and a start
// noted as deployed only when it runs another build.
func TestActivityLog(t *testing.T) {
	file := filepath.Join(t.TempDir(), "activity.json")
	now := int64(1795478400000)
	l := newActivityLog(map[string]string{"d": file})
	l.now = func() int64 { return now }
	changed := 0
	l.onChange = func() { changed++ }

	quiet := func(label string) ActivityEvent { return ActivityEvent{Kind: "schedule_quiet", Text: label} }
	l.Add("d", quiet("a"))
	now += 60_000
	l.Add("d", quiet("b"), quiet("a")) // b between: still only quiet runs since a's last
	now += 60_000
	l.Add("d", quiet("a"))
	p := l.Page("d", 0)
	if got := eventKinds(p.Events); !slices.Equal(got, []string{"schedule_quiet", "schedule_quiet"}) || p.More {
		t.Fatalf("%v %v", got, p.More)
	}
	if a := p.Events[1]; a.Text != "a" || a.Count != 3 || *a.Since != now-120_000 || a.At != now || a.ID != 1 || l.Mark("d").Last != 2 { // in place: no new id
		t.Errorf("a: %+v", a)
	}
	l.Add("d", ActivityEvent{Kind: "todo_added", Text: "x"})
	l.Add("d", quiet("a")) // something else came between: a run of its own
	if p := l.Page("d", 0); len(p.Events) != 4 || p.Events[0].Count != 1 || p.Events[0].ID != 4 {
		t.Errorf("%+v", p.Events)
	}
	l.Add("d")                 // nothing: no save, no change told
	l.Add("other", quiet("a")) // a Desk it has no file for
	if changed != 5 {
		t.Errorf("told %d changes", changed)
	}

	// seen: up to the newest, never back
	l.See("d", 3)
	l.See("d", 2)
	if m := l.Mark("d"); m.Last != 4 || m.Seen != 3 || *m.SeenAt != now {
		t.Errorf("%+v", m)
	}
	l.See("d", 99)
	if m := l.Mark("d"); m.Seen != 4 {
		t.Errorf("%+v", m)
	}

	// read again from its file
	l = newActivityLog(map[string]string{"d": file})
	l.now = func() int64 { return now }
	if m := l.Mark("d"); m.Last != 4 || m.Seen != 4 || len(l.Page("d", 0).Events) != 4 {
		t.Errorf("reread: %+v %+v", m, l.Page("d", 0))
	}
	if fi, err := os.Stat(file); err != nil || fi.Mode().Perm() != 0o600 {
		t.Errorf("%v %v", fi.Mode(), err)
	}

	// pages: activityPage at most, then ?before
	for i := range activityPage + 10 {
		l.Add("d", ActivityEvent{Kind: "todo_added", Text: strconv.Itoa(i)})
	}
	p = l.Page("d", 0)
	if len(p.Events) != activityPage || !p.More || p.Events[0].Text != strconv.Itoa(activityPage+9) {
		t.Fatalf("%d %v %s", len(p.Events), p.More, p.Events[0].Text)
	}
	if q := l.Page("d", p.Events[len(p.Events)-1].ID); len(q.Events) != 14 || q.More || q.Events[0].ID != p.Events[len(p.Events)-1].ID-1 {
		t.Errorf("%d %v", len(q.Events), q.More)
	}

	// past its age, then past its count: dropped (the ids go on)
	now += activityMaxAge + 1
	l.Add("d", ActivityEvent{Kind: "todo_done", Text: "y"})
	if p := l.Page("d", 0); len(p.Events) != 1 || p.Events[0].ID != 4+activityPage+10+1 {
		t.Errorf("%+v", p.Events)
	}
	for range activityMaxEvents {
		l.Add("d", ActivityEvent{Kind: "todo_done", Text: "z"})
	}
	var f activityFile
	b, _ := os.ReadFile(file)
	if json.Unmarshal(b, &f); len(f.Events) != activityMaxEvents || f.Events[0].Text != "z" {
		t.Errorf("%d %s", len(f.Events), f.Events[0].Text)
	}

	// a start: deployed with another build or detail than the last start's, else restarted
	for _, c := range []struct{ build, detail, want string }{
		{"Aa", "dev 0123", "deployed"}, {"Aa", "dev 0123", "restarted"}, {"Aa", "dev 4567", "deployed"}, {"Bb", "dev 4567", "deployed"},
	} {
		l.started(c.build, c.detail)
		if e := l.Page("d", 0).Events[0]; e.Kind != c.want || e.Text != c.build || *e.Detail != c.detail {
			t.Errorf("%v: %+v", c, e)
		}
	}
	now += activityMaxAge + 1 // the last start's event gone: still known
	if l.started("Bb", "dev 4567"); l.Page("d", 0).Events[0].Kind != "restarted" {
		t.Errorf("%+v", l.Page("d", 0).Events)
	}

	// a file that can't be read starts afresh
	os.WriteFile(file, []byte("{"), 0o600)
	if l := newActivityLog(map[string]string{"d": file}); l.Mark("d").Last != 0 {
		t.Errorf("%+v", l.Mark("d"))
	}
}

// What an orchestrator's message says of its workers: each post whose thread line has a summary.
func TestPostReports(t *testing.T) {
	text := "<!-- thread w-a: opened PR #12, CI green -->\nSee https://github.com/o/r/pull/12/files for it.\n\n---\n\n" +
		"<!-- thread w-a -->\nA follow-up without a summary.\n\n---\n\n" +
		"  <!-- thread w-a, w-b: merge #12 first -->\nboth\n\n---\n\n" +
		"<!-- thread Not A Name: x -->\nno\n\n---\n\n" +
		"<!-- thread w-c: a --> trailing -->\nno\n\n---\n\n" +
		"no tag here\n<!-- thread w-d: not the first line -->\n\n---\n\n" +
		"<!-- thread w-f: did X -->\n1. ```sh\n   make\n   ```\n\n---\n\n<!-- thread w-g: did Y -->\n\n---\n\n" + // a list item's fence
		"````\n```\n\n---\n\n<!-- thread w-h: still in the fence -->\n````\n\n---\n\n" +
		"```\n\n---\n\n<!-- thread w-e: in a fence -->\n```\n"
	got := postReports(text)
	if len(got) != 4 || *got[2].Agent != "w-f" || *got[3].Agent != "w-g" {
		t.Fatalf("%+v", got)
	}
	if e := got[0]; e.Kind != "report" || e.Text != "opened PR #12, CI green" || *e.Agent != "w-a" || e.Detail != nil || *e.URL != "https://github.com/o/r/pull/12" {
		t.Errorf("%+v", e)
	}
	if e := got[1]; e.Text != "merge #12 first" || *e.Agent != "w-a" || *e.Detail != "w-a, w-b" || e.URL != nil {
		t.Errorf("%+v", e)
	}
	if got := postReports("plain words, no posts"); got != nil {
		t.Errorf("%+v", got)
	}
	// a topic line: its slug, its workers in ( ) or none (a plan)
	got = postReports("<!-- topic img-paste: mock, then API, then UI -->\nplan\n\n---\n\n" +
		"<!-- topic img-paste (w-api, w-ui): UI waits for #14 -->\nboth\n\n---\n\n" +
		"<!-- topic img-paste (w-api) -->\nno summary\n\n---\n\n" +
		"<!-- topic Img Paste: x -->\nno\n\n---\n\n<!-- topic img-paste (Not A Name): x -->\nno\n\n---\n\n<!-- topics img: x -->\nno")
	if len(got) != 2 || *got[0].Topic != "img-paste" || got[0].Agent != nil || got[0].Text != "mock, then API, then UI" {
		t.Fatalf("%+v", got)
	}
	if e := got[1]; *e.Topic != "img-paste" || *e.Agent != "w-api" || *e.Detail != "w-api, w-ui" || e.Text != "UI waits for #14" {
		t.Errorf("%+v", e)
	}
	if postReports("<!-- thread w-a: x -->")[0].Topic != nil {
		t.Error("a thread line has no topic")
	}
	// each topic line rules.md shows the orchestrator, as meant: topic, first worker, all of them, summary ("-": no report)
	rules, err := os.ReadFile("../../orchestrator/rules.md")
	if err != nil {
		t.Fatal(err)
	}
	var read []string
	for l := range strings.SplitSeq(string(rules), "\n") {
		if l = strings.TrimSpace(l); strings.HasPrefix(l, "<!-- topic") {
			r := "-"
			if e := postReports(l + "\nwords"); len(e) == 1 {
				r = fmt.Sprintf("%s %s %s %s", *e[0].Topic, *cmp.Or(e[0].Agent, new("")), *cmp.Or(e[0].Detail, new("")), e[0].Text)
			}
			read = append(read, r)
		}
	}
	want := []string{"login-redirect   mock を作り、API、UI の順に進める", "login-redirect login-api  PR #12 を開いた、CI は緑", "-",
		"login-redirect login-api login-api, login-ui #12 を先にマージ", "update-deps   PR #13 を開いた"}
	if !slices.Equal(read, want) {
		t.Errorf("%q", read)
	}
	// read off the stream: a text block, and a thinking block its signature tags as narration (internal/transcript's tests)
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
	page := func(query string) ActivityPage {
		t.Helper()
		status, body, _ := b.do(t, "GET", "/api/orchestrators/"+b.name+"/activity"+query, b.token, nil)
		var p ActivityPage
		if status != 200 || json.Unmarshal([]byte(body), &p) != nil {
			t.Fatalf("%d %s", status, body)
		}
		return p
	}
	waitKinds := func(n int) []ActivityEvent {
		t.Helper()
		var evs []ActivityEvent
		waitUntil(t, 10*time.Second, strconv.Itoa(n)+" events", func() bool { evs = page("").Events; return len(evs) >= n })
		return evs
	}

	b.send(t, "thread w-a")
	if e := waitKinds(1)[0]; e.Kind != "report" || e.Text != "opened PR #1, CI green" || *e.Agent != "w-a" {
		t.Errorf("%+v", e)
	}
	b.waitStatus(t, "done")
	b.send(t, "ask")
	q := b.waitFor(t, "the question", func(v OrchestratorView) bool { return v.Headless.Pending != nil }).Headless.Pending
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

	items, _, err := b.srv.todos.Apply(b.name, todoIn{Add: []todoAdd{{Text: "merge #12", Agent: "w-a", URL: "https://github.com/o/r/pull/12"},
		{Text: "rotate the key"}, {Text: "look at the cache"}}, Source: "toolu_todo"}, nowMs())
	if err != nil {
		t.Fatal(err)
	}
	path := "/api/orchestrators/" + b.name + "/todos/"
	due := nowMs() + 3_600_000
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
	v := b.waitFor(t, "seen", func(v OrchestratorView) bool { return v.Activity.Seen == last })
	if v.Activity.Last != last || v.Activity.SeenAt == nil {
		t.Errorf("%+v", v.Activity)
	}
	for _, c := range []struct {
		method, path, body string
		want               int
	}{{"POST", "activity/seen", `{"id":0}`, 400}, {"POST", "activity/seen", `{"id":1.5}`, 400}, {"POST", "activity/seen", `{}`, 400},
		{"GET", "activity?before=x", "", 400}, {"GET", "activity/seen", "", 404}, {"POST", "activity", "{}", 404}} {
		if status, body, _ := b.do(t, c.method, "/api/orchestrators/"+b.name+"/"+c.path, b.token, []byte(c.body)); status != c.want {
			t.Errorf("%s %s %s: %d %s", c.method, c.path, c.body, status, body)
		}
	}
	if status, _, _ := b.do(t, "GET", "/api/orchestrators/nobody/activity", b.token, nil); status != 404 {
		t.Errorf("%d", status)
	}
}

// An agent of a Desk's account that the Desk doesn't watch: its blocked is noted (no line woke the Desk), and its end.
func TestHeadlessActivityOfAgents(t *testing.T) {
	needsAccounts(t)
	b := startHeadless(t, t.TempDir(), nil, nil)
	w := worker(t, b, "idle", nil)
	b.start(t)
	b.waitStatus(t, "idle")
	b.waitFor(t, "w1 on the Desk", func(v OrchestratorView) bool { return slices.Contains(v.Agents, "w1p") })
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
