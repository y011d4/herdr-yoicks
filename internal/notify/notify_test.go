package notify

import (
	"fmt"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/y011d4/herdr-yoicks/internal/model"
)

var state = &model.State{Workspaces: []*model.WorkspaceNode{{
	WorkspaceID: "w0", Label: "proj",
	Tabs: []*model.TabNode{{TabID: "w0:t1", Label: "main", Panes: []*model.PaneNode{{PaneID: "w0:p1"}}}},
}}}

// agent is the agent's display name, else its name, else null; the labels are its pane's, or a Desk's label.
func TestStatusMessage(t *testing.T) {
	for _, c := range []struct {
		change          model.StatusChange
		agent, ws, tab  string
		noAgent, noTabs bool
	}{
		{model.StatusChange{PaneID: "w0:p1", Agent: &model.AgentInfo{Name: new("claude"), DisplayName: new("Claude: auth")}}, "Claude: auth", "proj", "main", false, false},
		{model.StatusChange{PaneID: "x", Agent: &model.AgentInfo{Name: new("codex")}}, "codex", "", "", false, true},
		{model.StatusChange{PaneID: "x"}, "", "", "", true, true},
		{model.StatusChange{PaneID: "hl:o", Agent: &model.AgentInfo{Name: new("o"), DisplayName: new("Personal")}}, "Personal", "Personal", "", false, false},
	} {
		c.change.From, c.change.To = "working", "blocked"
		m := StatusMessage(c.change, state)
		if m.Type != "agent_status" || m.PaneID != c.change.PaneID || m.From != "working" || m.To != "blocked" ||
			(m.Agent == nil) != c.noAgent || m.Agent != nil && *m.Agent != c.agent ||
			(m.WorkspaceLabel == nil) != c.noTabs || m.WorkspaceLabel != nil && *m.WorkspaceLabel != c.ws ||
			m.TabLabel != nil && *m.TabLabel != c.tab {
			t.Errorf("%+v: %+v", c.change, m)
		}
	}
}

// The ntfy POST, against a local httptest server: only blocked and done, only with a notify_url; a non-2xx answer is a
// failure, logged once until a success.
func TestAgentStatus(t *testing.T) {
	type post struct{ title, contentType, body string }
	posts := make(chan post, 8)
	var status atomic.Int32
	status.Store(http.StatusOK)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		posts <- post{r.Header.Get("Title"), r.Header.Get("Content-Type"), string(b)}
		w.WriteHeader(int(status.Load()))
	}))
	defer srv.Close()
	change := model.StatusChange{PaneID: "w0:p1", From: "working", To: "blocked",
		Agent: &model.AgentInfo{Name: new("claude"), DisplayName: new("Claude 😀 é")}}

	AgentStatus(change, state, &srv.URL)
	if got, want := <-posts, (post{"Claude ?? ? -> blocked", "text/plain", "proj/main · pane w0:p1"}); got != want {
		t.Errorf("got %+v, want %+v", got, want)
	}
	// a Desk's: its label, no tab
	AgentStatus(model.StatusChange{PaneID: "hl:personal", From: "working", To: "done",
		Agent: &model.AgentInfo{Name: new("personal"), DisplayName: new("Personal")}}, state, &srv.URL)
	if got, want := <-posts, (post{"Personal -> done", "text/plain", "Personal · pane hl:personal"}); got != want {
		t.Errorf("a Desk's: got %+v, want %+v", got, want)
	}
	AgentStatus(model.StatusChange{PaneID: "w0:p1", To: "working"}, state, &srv.URL)
	AgentStatus(change, state, nil)
	AgentStatus(change, state, new(""))
	if len(posts) != 0 {
		t.Errorf("%d unexpected posts", len(posts))
	}
	status.Store(http.StatusInternalServerError)
	AgentStatus(model.StatusChange{PaneID: "zz", To: "done", Agent: &model.AgentInfo{Name: new("codex")}}, state, &srv.URL)
	if got := <-posts; got != (post{"codex -> done", "text/plain", "pane zz"}) || !ntfyErrorLogged.Load() {
		t.Errorf("got %+v, failure logged %v", got, ntfyErrorLogged.Load())
	}
	status.Store(http.StatusOK)
	AgentStatus(change, state, &srv.URL)
	<-posts
	if ntfyErrorLogged.Load() {
		t.Error("a success should re-arm the failure log")
	}
}

// A notification runs on a goroutine of its own: a bug in it (here a State it can't read) ends it with a log line,
// never the bridge.
func TestNotifyRecovers(t *testing.T) {
	var logged []string
	Logf = func(f string, a ...any) { logged = append(logged, fmt.Sprintf(f, a...)) }
	defer func() { Logf = log.Printf }()
	AgentStatus(model.StatusChange{PaneID: "w0:p1", To: "done"}, nil, new("http://127.0.0.1:1"))
	if len(logged) != 1 || !strings.HasPrefix(logged[0], "[notify] panic: ") {
		t.Errorf("logged %q", logged)
	}
}
