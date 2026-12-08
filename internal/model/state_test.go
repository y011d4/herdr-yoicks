package model

import (
	"encoding/json"
	"fmt"
	"reflect"
	"strings"
	"testing"
)

// makeSnapshot is a minimal snapshot in the shape herdr sends: p1 runs claude, p2 has no agent.
func makeSnapshot() RawSnapshot {
	return RawSnapshot{
		Version:            "0.7.3",
		Protocol:           16,
		FocusedWorkspaceID: "w0",
		FocusedTabID:       "w0:t1",
		FocusedPaneID:      "w0:p1",
		Workspaces:         []RawWorkspace{{WorkspaceID: "w0", Label: "herdr", ActiveTabID: "w0:t1"}},
		Tabs:               []RawTab{{TabID: "w0:t1", WorkspaceID: "w0", Label: json.RawMessage(`"1"`)}},
		Panes: []RawPane{
			{PaneID: "w0:p1", WorkspaceID: "w0", TabID: "w0:t1", Focused: true, Agent: "claude", AgentStatus: "working",
				Cwd: "/home/user/proj", ForegroundCwd: "/home/user/proj"},
			{PaneID: "w0:p2", WorkspaceID: "w0", TabID: "w0:t1", AgentStatus: "unknown",
				Cwd: "/home/user/proj", ForegroundCwd: "/home/user/proj"},
		},
	}
}

func checkEq[T comparable](t *testing.T, got, want T) {
	t.Helper()
	if got != want {
		t.Errorf("got %v, want %v", got, want)
	}
}

// valOf is *p, or the zero value for nil.
func valOf[T any](p *T) (v T) {
	if p != nil {
		v = *p
	}
	return v
}

func jsonOf(t *testing.T, v any) string {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// deepCopyState copies s and every node reachable from it, indexes included, for reflect.DeepEqual to show what a
// call modified.
func deepCopyState(t *testing.T, s *State) *State {
	t.Helper()
	var c State
	for _, f := range []struct{ from, to any }{
		{s, &c}, {s.paneByID, &c.paneByID}, {s.paneOrder, &c.paneOrder}, {s.tabByID, &c.tabByID},
	} {
		if err := json.Unmarshal([]byte(jsonOf(t, f.from)), f.to); err != nil {
			t.Fatal(err)
		}
	}
	return &c
}

// agentLine is what a test checks of an agent: name/display status@since seq/change herdrName session.
func agentLine(a *AgentInfo) string {
	if a == nil {
		return "none"
	}
	seq := func(p *int64) string {
		if p == nil {
			return "-"
		}
		return fmt.Sprint(*p)
	}
	return fmt.Sprintf("%s/%s %s@%d %s/%s %s %s", valOf(a.Name), valOf(a.DisplayName), a.Status, a.SinceUnixMs,
		seq(a.CompletionSeq), seq(a.StateChangeSeq), valOf(a.HerdrName), a.Session)
}

func TestCreateState(t *testing.T) {
	checkEq(t, jsonOf(t, CreateState(makeSnapshot(), 1000, nil)), `{"connected":true,"herdr":{"version":"0.7.3","protocol":16},`+
		`"focused":{"workspaceId":"w0","tabId":"w0:t1","paneId":"w0:p1"},`+
		`"workspaces":[{"workspaceId":"w0","label":"herdr","cwd":"/home/user/proj","worktree":null,`+
		`"tabs":[{"tabId":"w0:t1","label":"1","panes":[`+
		`{"paneId":"w0:p1","focused":true,"cwd":"/home/user/proj","launchCwd":"/home/user/proj","title":null,`+
		`"agent":{"name":"claude","displayName":"claude","status":"working",`+
		`"sinceUnixMs":1000,"completionSeq":null,"stateChangeSeq":null,"herdrName":null}},`+
		`{"paneId":"w0:p2","focused":false,"cwd":"/home/user/proj","launchCwd":"/home/user/proj","title":null,"agent":null}]}]}]}`)
	checkEq(t, jsonOf(t, CreateState(RawSnapshot{}, 1000, nil)),
		`{"connected":true,"herdr":{"version":null,"protocol":null},"focused":{"workspaceId":null,"tabId":null,"paneId":null},"workspaces":[]}`)
	s := CreateState(makeSnapshot(), 1000, nil)
	checkEq(t, fmt.Sprint(s.PaneIDs()), "[w0:p1 w0:p2]")
	var panes []string
	for id, p := range s.Panes() {
		panes = append(panes, id+"="+p.PaneID)
	}
	checkEq(t, fmt.Sprint(panes), "[w0:p1=w0:p1 w0:p2=w0:p2]")
	for range s.Panes() {
		break // an early stop ends the iteration
	}
}

func TestCreateStateWorktree(t *testing.T) {
	linked := true
	for _, c := range []struct {
		name string
		wt   *RawWorktree
		want string
	}{
		{"none", nil, `null`},
		{"no repo key", &RawWorktree{RepoName: "repo"}, `null`},
		{"the main checkout", &RawWorktree{RepoKey: "/u/repo/.git", RepoName: "repo", RepoRoot: "/u/repo", CheckoutPath: "/u/repo"},
			`{"repoKey":"/u/repo/.git","repoName":"repo","repoRoot":"/u/repo","checkoutPath":"/u/repo","isLinkedWorktree":false,"branch":null}`},
		{"a linked worktree", &RawWorktree{RepoKey: "/u/repo/.git", CheckoutPath: "/u/wt/feat", IsLinkedWorktree: &linked},
			`{"repoKey":"/u/repo/.git","repoName":"","repoRoot":"","checkoutPath":"/u/wt/feat","isLinkedWorktree":true,"branch":null}`},
	} {
		t.Run(c.name, func(t *testing.T) {
			snap := makeSnapshot()
			snap.Workspaces[0].Worktree = c.wt
			checkEq(t, jsonOf(t, CreateState(snap, 0, nil).Workspaces[0].Worktree), c.want)
		})
	}
}

// A re-snapshot keeps what herdr sends only with agent.list or events, while the agent's status is the same.
func TestCreateStateKeepsThePrevious(t *testing.T) {
	prev := ApplyCompletionSeqs(CreateState(makeSnapshot(), 1000, nil),
		[]RawAgentSeqs{{PaneID: "w0:p1", Name: "w-fix", AgentStatus: "working", CompletionSeq: new(int64(4)), StateChangeSeq: new(int64(5))}}, 2000)
	for _, c := range []struct {
		name   string
		status string
		want   string
	}{
		{"the same status", "working", "claude/claude working@1000 4/5 w-fix "},
		{"another status", "idle", "claude/claude idle@5000 -/- w-fix "},
	} {
		t.Run(c.name, func(t *testing.T) {
			snap := makeSnapshot()
			snap.Panes[0].AgentStatus = c.status
			snap.Panes = append(snap.Panes, RawPane{PaneID: "w0:p3", TabID: "w0:t1", Agent: "codex", AgentStatus: "working"})
			next := CreateState(snap, 5000, prev)
			checkEq(t, agentLine(next.Pane("w0:p1").Agent), c.want)
			checkEq(t, agentLine(next.Pane("w0:p3").Agent), "codex/codex working@5000 -/-  ")
		})
	}
}

func TestCreateStateClaudeSession(t *testing.T) {
	for source, want := range map[string]string{"herdr:claude": "s1", "herdr:codex": ""} {
		snap := makeSnapshot()
		snap.Panes[0].AgentSession = &RawAgentSession{Source: source, Value: "s1"}
		checkEq(t, CreateState(snap, 0, nil).Pane("w0:p1").Agent.Session, want)
	}
}

func TestEventRoutingIsDisjoint(t *testing.T) {
	for ev := range AppliedEvents {
		if PaneSetChangingEvents[ev] {
			t.Errorf("%s is both applied and rebuild-triggering", ev)
		}
	}
}

type event struct {
	name string
	data map[string]any
}

func status(pane, to string, more ...any) event {
	data := map[string]any{"pane_id": pane, "agent_status": to}
	for i := 0; i+1 < len(more); i += 2 {
		data[more[i].(string)] = more[i+1]
	}
	return event{"pane_agent_status_changed", data}
}

func TestApplyEvent(t *testing.T) {
	p1 := func(s *State) string { return agentLine(s.Pane("w0:p1").Agent) }
	for _, c := range []struct {
		name    string
		events  []event
		changes string // the last event's
		got     func(*State) string
		want    string
	}{
		{"a status change", []event{status("w0:p1", "idle")},
			"[w0:p1 working→idle]", p1, "claude/claude idle@2000 -/-  "},
		{"no status", []event{status("w0:p1", "")}, "[w0:p1 working→unknown]", p1, "claude/claude unknown@2000 -/-  "},
		{"the same status", []event{status("w0:p1", "working")}, "[]", p1, "claude/claude working@1000 -/-  "},
		{"an unknown pane", []event{status("w9:p9", "idle")}, "[]", p1, "claude/claude working@1000 -/-  "},
		{"a pane with no agent yet", []event{status("w0:p2", "working")}, "[w0:p2 unknown→working]",
			func(s *State) string { return agentLine(s.Workspaces[0].Tabs[0].Panes[1].Agent) }, "/ working@2000 -/-  "},
		{"the event's agent, display and title", []event{status("w0:p1", "idle", "agent", "codex", "display_agent", "Codex: auth", "title", "new")},
			"[w0:p1 working→idle]", func(s *State) string { return p1(s) + " " + valOf(s.Pane("w0:p1").Title) },
			"codex/Codex: auth idle@2000 -/-   new"},
		{"the agent as display without display_agent", []event{status("w0:p1", "idle", "agent", "codex")},
			"[w0:p1 working→idle]", p1, "codex/codex idle@2000 -/-  "},
		{"names kept when an event has none", []event{status("w0:p1", "idle", "agent", "codex", "display_agent", "Codex: auth"), status("w0:p1", "working")},
			"[w0:p1 idle→working]", p1, "codex/Codex: auth working@2000 -/-  "},
		{"the dot form", []event{{"pane.agent_status_changed", map[string]any{"pane_id": "w0:p1", "agent_status": "blocked"}}},
			"[w0:p1 working→blocked]", p1, "claude/claude blocked@2000 -/-  "},
		{"pane focus", []event{{"pane_focused", map[string]any{"pane_id": "w0:p2"}}}, "[]",
			func(s *State) string {
				panes := s.Workspaces[0].Tabs[0].Panes
				return fmt.Sprintln(valOf(s.Focused.PaneID), panes[0].Focused, panes[1].Focused)
			}, "w0:p2 false true\n"},
		{"workspace and tab focus", []event{{"workspace_focused", map[string]any{"workspace_id": "w1"}}, {"tab_focused", map[string]any{"tab_id": "w1:t2"}}}, "[]",
			func(s *State) string { return valOf(s.Focused.WorkspaceID) + " " + valOf(s.Focused.TabID) }, "w1 w1:t2"},
		{"workspace rename", []event{{"workspace_renamed", map[string]any{"workspace_id": "w0", "label": "renamed"}}}, "[]",
			func(s *State) string { return s.Workspaces[0].Label }, "renamed"},
		{"tab rename", []event{{"tab_renamed", map[string]any{"tab_id": "w0:t1", "label": "renamed"}}}, "[]",
			func(s *State) string { return s.Workspaces[0].Tabs[0].Label }, "renamed"},
		{"an unknown event", []event{{"some_future_event", map[string]any{}}}, "[]", p1, "claude/claude working@1000 -/-  "},
	} {
		t.Run(c.name, func(t *testing.T) {
			s := CreateState(makeSnapshot(), 1000, nil)
			var changes []StatusChange
			for _, e := range c.events {
				s, changes = ApplyEvent(s, e.name, e.data, 2000)
			}
			var lines []string
			for _, ch := range changes {
				lines = append(lines, ch.PaneID+" "+ch.From+"→"+ch.To)
				checkEq(t, ch.Agent, s.Pane(ch.PaneID).Agent)
			}
			checkEq(t, "["+strings.Join(lines, ", ")+"]", c.changes)
			checkEq(t, c.got(s), c.want)
		})
	}
}

func TestApplyEventKeepsWhatItDoesNotChange(t *testing.T) {
	linked := true
	snap := RawSnapshot{
		Workspaces: []RawWorkspace{{WorkspaceID: "w1", Worktree: &RawWorktree{RepoKey: "/r/.git", IsLinkedWorktree: &linked}}},
		Tabs:       []RawTab{{TabID: "t1", WorkspaceID: "w1"}, {TabID: "t2", WorkspaceID: "w1"}},
		Panes:      []RawPane{{PaneID: "p1", TabID: "t1", WorkspaceID: "w1", Agent: "claude", AgentStatus: "done"}},
	}
	s, _ := ApplyEvent(CreateState(snap, 1, nil), "workspace_renamed", map[string]any{"workspace_id": "w1", "label": "renamed"}, 2)
	checkEq(t, jsonOf(t, s.Workspaces[0].Worktree), `{"repoKey":"/r/.git","repoName":"","repoRoot":"","checkoutPath":"","isLinkedWorktree":true,"branch":null}`)
	checkEq(t, jsonOf(t, s.Workspaces[0].Tabs[1]), `{"tabId":"t2","label":"t2","panes":[]}`) // never null
}

func TestApplyEventLeavesItsInputAlone(t *testing.T) {
	s0 := CreateState(makeSnapshot(), 1000, nil)
	before := deepCopyState(t, s0)
	p1 := s0.paneByID["w0:p1"]
	s1, _ := ApplyEvent(s0, "pane_agent_status_changed", map[string]any{"pane_id": "w0:p1", "agent_status": "blocked"}, 2000)
	ApplyEvent(s0, "pane_focused", map[string]any{"pane_id": "w0:p2"}, 2000)
	ApplyEvent(s0, "tab_renamed", map[string]any{"tab_id": "w0:t1", "label": "renamed"}, 2000)
	if !reflect.DeepEqual(s0, before) || s0.paneByID["w0:p1"] != p1 {
		t.Error("ApplyEvent modified its input state")
	}
	if reflect.ValueOf(s1.paneByID).Pointer() == reflect.ValueOf(s0.paneByID).Pointer() ||
		reflect.ValueOf(s1.tabByID).Pointer() == reflect.ValueOf(s0.tabByID).Pointer() {
		t.Error("the new state shares its indexes with the old one")
	}
}

func TestApplyCompletionSeqs(t *testing.T) {
	snap := makeSnapshot()
	snap.Panes = snap.Panes[:1]
	snap.Panes[0].AgentStatus = "done"
	snap.Panes[0].AgentSession = &RawAgentSession{Source: "herdr:claude", Value: "s1"}
	s0 := CreateState(snap, 1000, nil)
	seqs := func(status string, seq int64) RawAgentSeqs {
		return RawAgentSeqs{PaneID: "w0:p1", AgentStatus: status, CompletionSeq: new(seq), StateChangeSeq: new(seq + 1)}
	}
	const later = 2000 // agent.list was asked for after the pane's last change (at 1000)
	for _, c := range []struct {
		name  string
		reply RawAgentSeqs
		at    int64
		want  string // "" = s0 itself
	}{
		{"the seqs of the same status", seqs("done", 42), later, "claude/claude done@1000 42/43  s1"},
		{"another status", seqs("working", 7), later, ""},
		{"an unknown pane", RawAgentSeqs{PaneID: "nope", AgentStatus: "done", CompletionSeq: new(int64(7))}, later, ""},
		{"asked before the last change", seqs("done", 7), 1000, ""},
		{"asked long before it", seqs("done", 7), 500, ""},
		{"the herdr name, whatever the status", RawAgentSeqs{PaneID: "w0:p1", Name: "w-fix", AgentStatus: "working"}, 500, "claude/claude done@1000 -/- w-fix s1"},
		{"a /clear's new session", RawAgentSeqs{PaneID: "w0:p1", AgentStatus: "working",
			AgentSession: &RawAgentSession{Source: "herdr:claude", Value: "s2"}}, 500, "claude/claude done@1000 -/-  s2"},
		{"no session said", RawAgentSeqs{PaneID: "w0:p1", AgentStatus: "working"}, 500, ""},
	} {
		t.Run(c.name, func(t *testing.T) {
			s1 := ApplyCompletionSeqs(s0, []RawAgentSeqs{c.reply}, c.at)
			if c.want == "" {
				checkEq(t, s1, s0)
				return
			}
			checkEq(t, agentLine(s1.Pane("w0:p1").Agent), c.want)
			checkEq(t, s1.Workspaces[0].Tabs[0].Panes[0], s1.Pane("w0:p1"))
			checkEq(t, ApplyCompletionSeqs(s1, []RawAgentSeqs{c.reply}, c.at), s1) // said again: nothing changes
		})
	}
	checkEq(t, agentLine(s0.Pane("w0:p1").Agent), "claude/claude done@1000 -/-  s1")
}

func TestApplyCompletionSeqsCopiesTheReply(t *testing.T) {
	reply := []RawAgentSeqs{{PaneID: "w0:p1", AgentStatus: "working", CompletionSeq: new(int64(4)), StateChangeSeq: new(int64(9))}}
	s := ApplyCompletionSeqs(CreateState(makeSnapshot(), 1, nil), reply, 2)
	*reply[0].CompletionSeq, *reply[0].StateChangeSeq = 99, 99
	checkEq(t, agentLine(s.Pane("w0:p1").Agent), "claude/claude working@1 4/9  ")
}

// A status change clears the seqs (agent.list fills in the new ones) and keeps the herdr name and the session.
func TestApplyEventClearsTheSeqs(t *testing.T) {
	snap := makeSnapshot()
	snap.Panes[0].AgentSession = &RawAgentSession{Source: "herdr:claude", Value: "s1"}
	s := ApplyCompletionSeqs(CreateState(snap, 1000, nil),
		[]RawAgentSeqs{{PaneID: "w0:p1", Name: "w-fix", AgentStatus: "working", CompletionSeq: new(int64(4)), StateChangeSeq: new(int64(5))}}, 2000)
	s, _ = ApplyEvent(s, "pane_agent_status_changed", map[string]any{"pane_id": "w0:p1", "agent_status": "done"}, 3000)
	checkEq(t, agentLine(s.Pane("w0:p1").Agent), "claude/claude done@3000 -/- w-fix s1")
}

// A Desk lists the agent panes of the Claude account it runs under: never null.
func TestAgentsOfAccount(t *testing.T) {
	pane := func(id, agent string) RawPane {
		return RawPane{PaneID: id, WorkspaceID: "w0", TabID: "w0:t1", Agent: agent, AgentStatus: "idle"}
	}
	snap := makeSnapshot()
	snap.Panes = []RawPane{pane("w0:p1", "claude"), pane("w0:p2", "claude"), pane("w0:p3", "claude"),
		pane("w0:p4", "codex"), pane("w0:p5", ""), pane("w0:p6", "claude")}
	state := CreateState(snap, 0, nil)
	a, b := "A", "B"
	accounts := map[string]*string{"w0:p1": &a, "w0:p2": &b, "w0:p3": &a, "w0:p4": &b, "w0:p5": &a, "w0:p6": nil}
	checkEq(t, jsonOf(t, AgentsOfAccount(state, accounts, "A")), `["w0:p1","w0:p3"]`) // p5 has no agent, p6's account unknown
	checkEq(t, jsonOf(t, AgentsOfAccount(state, accounts, "B")), `["w0:p2","w0:p4"]`)
	checkEq(t, jsonOf(t, AgentsOfAccount(state, accounts, "C")), `[]`)
}
