package bridge

// GET /api/panes/:id/question (question.go): the open AskUserQuestion of a blocked pane's transcript.

import (
	"encoding/json"
	"testing"
	"time"
)

func TestPaneQuestion(t *testing.T) {
	get := func(b *testBridge) (int, PaneQuestion) {
		t.Helper()
		status, body, _ := b.do(t, "GET", "/api/panes/p9/question", b.token, nil)
		var q PaneQuestion
		json.Unmarshal([]byte(body), &q)
		return status, q
	}
	bash := `{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"toolu_b1","name":"Bash","input":{"command":"go test ./..."}}]}}`
	for _, c := range []struct {
		name  string
		lines []string
		want  string
	}{
		{"unanswered", []string{askLine("toolu_old", threeQs), answerLine("toolu_old", false), askLine("toolu_q1", threeQs)}, "toolu_q1"},
		{"answered", []string{askLine("toolu_q1", threeQs), answerLine("toolu_q1", false)}, ""},
		{"refused (Chat about this)", []string{askLine("toolu_q1", threeQs), answerLine("toolu_q1", true)}, ""},
		{"another tool waits (a permission)", []string{askLine("toolu_q1", threeQs), answerLine("toolu_q1", false), bash}, ""},
		{"no AskUserQuestion", []string{bash}, ""},
	} {
		b := askPane(t, c.lines, nil)
		status, q := get(b)
		if status != 200 || q.ID != c.want {
			t.Errorf("%s: %d %+v, want id %q", c.name, status, q, c.want)
		}
		if c.want != "" && (len(q.Questions) != 3 || q.Questions[1].Header != "Sections" || !q.Questions[1].MultiSelect ||
			q.Questions[0].Options[1].Description != "Keep it on its own branch" || q.Questions[2].Options[1].Preview != "- name: type\n- id: text") {
			t.Errorf("%s: the questions %+v", c.name, q.Questions)
		}
	}

	// only while the State has it blocked
	b := askPane(t, []string{askLine("toolu_q1", threeQs)}, nil)
	b.world.Set("p9", "working")
	b.srv.client.Refresh()
	waitUntil(t, 5*time.Second, "the state has p9 working", func() bool { return b.srv.client.State().Pane("p9").Agent.Status == "working" })
	if _, q := get(b); q.ID != "" {
		t.Errorf("a working pane's question: %+v", q)
	}
	// blocked, but no transcript on this host (no session herdr knows of): none, as the chat's available: false
	b.world.Set("p1", "blocked")
	b.srv.client.Refresh()
	waitUntil(t, 5*time.Second, "the state has p1 blocked", func() bool { return b.srv.client.State().Pane("p1").Agent.Status == "blocked" })
	if status, body, _ := b.do(t, "GET", "/api/panes/p1/question", b.token, nil); status != 200 || jsTrim(body) != `{"id":""}` {
		t.Errorf("a pane without its transcript: %d %s", status, body)
	}
	// a headless orchestrator has no pane: its questions are its own route's
	for _, r := range []struct{ method, path string }{{"GET", "/api/panes/hl:x/question"}, {"POST", "/api/panes/hl:x/answer"}} {
		if status, _, _ := b.do(t, r.method, r.path, b.token, []byte(`{}`)); status != 404 {
			t.Errorf("%s %s: %d", r.method, r.path, status)
		}
	}
}
