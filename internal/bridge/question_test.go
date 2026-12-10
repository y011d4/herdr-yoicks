package bridge

// GET /api/panes/:id/question (question.go): the open AskUserQuestion of a blocked pane's transcript (which one is
// open: question.Open's tests).

import (
	"encoding/json"
	"reflect"
	"testing"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/model"
)

func TestPaneQuestion(t *testing.T) {
	get := func(b *testBridge, pane string) (int, string) {
		t.Helper()
		status, body, _ := b.do(t, "GET", "/api/panes/"+pane+"/question", b.token, nil)
		return status, body
	}
	b := askPane(t, []string{askLine("toolu_old", fruit), answerLine("toolu_old", false), askLine("toolu_f", fruit)}, nil)
	status, body := get(b, "p9")
	var q PaneQuestion
	if err := json.Unmarshal([]byte(body), &q); status != 200 || err != nil || q.ID != "toolu_f" || !reflect.DeepEqual(q.Questions, fruit) {
		t.Errorf("a blocked pane's question: %d %s", status, body)
	}
	// only while the State has it blocked
	b.world.Set("p9", "working")
	b.srv.client.Refresh()
	waitUntil(t, 5*time.Second, "the state has p9 working", func() bool { return b.srv.client.State().Pane("p9").Agent.Status == "working" })
	// blocked, but no transcript on this host (no session herdr knows of): none, as the chat's available: false
	b.world.Set("p1", "blocked")
	b.srv.client.Refresh()
	waitUntil(t, 5*time.Second, "the state has p1 blocked", func() bool { return b.srv.client.State().Pane("p1").Agent.Status == "blocked" })
	for _, pane := range []string{"p9", "p1"} {
		if status, body := get(b, pane); status != 200 || model.JSTrim(body) != `{"id":""}` {
			t.Errorf("%s: %d %s", pane, status, body)
		}
	}
	// a headless orchestrator has no pane: its questions are its own route's
	for _, r := range []struct{ method, path string }{{"GET", "/api/panes/hl:x/question"}, {"POST", "/api/panes/hl:x/answer"}} {
		if status, _, _ := b.do(t, r.method, r.path, b.token, []byte(`{}`)); status != 404 {
			t.Errorf("%s %s: %d", r.method, r.path, status)
		}
	}
}
