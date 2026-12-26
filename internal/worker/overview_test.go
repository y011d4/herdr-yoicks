package worker

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/account"
	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/internal/transcript"
)

func TestFormatOverview(t *testing.T) {
	now := time.Date(2026, 11, 23, 12, 0, 0, 0, time.UTC).UnixMilli()
	snapshot := OverviewSnapshot{
		Workspaces: []model.RawWorkspace{{WorkspaceID: "w1", Label: "repo"}},
		Tabs:       []model.RawTab{{TabID: "t1", Label: json.RawMessage(`"fix-auth"`)}},
	}
	agent := func(paneID, status string) OverviewAgent {
		return OverviewAgent{PaneID: paneID, AgentStatus: &status, WorkspaceID: "w1", TabID: "t1"}
	}
	one := func(a OverviewAgent) []OverviewAgent { return []OverviewAgent{a} }
	items := func(items ...model.TimelineItem) map[string]AgentDetail {
		return map[string]AgentDetail{"p": {Items: items}}
	}
	user := func(text string) model.TimelineItem { return model.TimelineItem{Kind: "user", Text: text} }
	asst := func(text string) model.TimelineItem { return model.TimelineItem{Kind: "assistant", Text: text} }
	call := func(id, name string) model.TimelineItem {
		return model.TimelineItem{Kind: "tool_use", ID: id, Name: name, Summary: id}
	}
	res := func(forID string) model.TimelineItem {
		return model.TimelineItem{Kind: "tool_result", ForID: &forID, Text: "ok"}
	}
	side := func(i model.TimelineItem) model.TimelineItem { i.Sidechain = true; return i }
	ts := now - 3*60_000
	named, inDir, codex := agent("p", "blocked"), agent("p", "idle"), agent("p", "idle")
	named.Name, inDir.Cwd, codex.Agent = "w-fix-auth", "/src/repo", "codex"

	for _, c := range []struct {
		name    string
		agents  []OverviewAgent
		details map[string]AgentDetail
		self    string
		want    string // a regexp the output matches, ^ and $ at its lines; "!": one it doesn't
	}{
		{"nothing but the caller", one(agent("p0", "working")), nil, "p0", `^no other agents$`},
		{"no agents", nil, nil, "", `^no other agents$`},
		{"blocked, working, done, idle, unknown (stable), the caller left out", []OverviewAgent{agent("a", "idle"), agent("b", "unknown"),
			agent("c", "done"), agent("self", "blocked"), agent("d", "working"), agent("e", "blocked"), agent("f", "idle"), agent("g", "weird")},
			nil, "self", `\Ae  .*\nd  .*\nc  .*\na  .*\nf  .*\nb  .*\ng  .*\z`},
		{"its name, labels, pane and last activity", one(named), items(model.TimelineItem{Kind: "assistant", Text: "hi", TS: &ts}), "",
			`^w-fix-auth  blocked  repo › fix-auth  \(pane p, last activity 3m ago\)$`},
		{"its pane id, no activity known, nothing read", one(agent("p", "idle")), map[string]AgentDetail{"p": {}}, "", `\Ap  idle  repo › fix-auth  \(pane p\)\z`},
		{"its launch dir", one(inDir), nil, "", `^p  idle  repo › fix-auth  \(pane p in /src/repo\)$`},
		{"the last real task, the last main-thread reply", one(agent("p", "idle")), items(user("the real task"), asst("older reply"), asst("main reply"),
			user("<task-notification>done</task-notification>"), user("  <system-reminder>x"), side(user("sub task")), side(asst("sub reply"))),
			"", `\n  task: the real task\n  last: main reply\z`},
		{"a paste is a task, a slash command isn't", one(agent("p", "idle")), items(user("older"), user("<pasted_content>trace</pasted_content>"),
			user("<command-name>/clear</command-name>")), "", `^  task: <pasted_content>trace</pasted_content>$`},
		{"text starting with < is a task", one(agent("p", "idle")), items(user("<div> is broken")), "", `^  task: <div> is broken$`},
		{"an older task beyond the tail", one(agent("p", "working")), map[string]AgentDetail{"p": {Items: []model.TimelineItem{asst("still going")},
			OlderTask: "refactor the parser"}}, "", `^  task: refactor the parser$`},
		{"the call still open in this turn, not the last item (parallel calls)", one(agent("p", "blocked")),
			items(user("t"), call("a", "Bash"), call("b", "Edit"), res("b")), "", `^  pending: Bash a$`},
		{"an injected turn doesn't end the turn", one(agent("p", "blocked")), items(user("t"), call("a", "Bash"), call("b", "Edit"), res("b"),
			user("<task-notification>bg done</task-notification>")), "", `^  pending: Bash a$`},
		{"a working agent's open call", one(agent("p", "working")), items(user("t"), asst("looking"), call("npm test", "Bash")), "", `^  doing: Bash npm test$`},
		{"no call left open", one(agent("p", "working")), items(user("t"), call("a", "Bash"), res("a")), "", `!doing`},
		{"an earlier turn's unanswered call", one(agent("p", "working")), items(user("t"), call("old", "Bash"), user("next"), asst("hm")), "", `!doing`},
		{"an idle agent's last call", one(agent("p", "idle")), items(user("t"), call("npm test", "Bash")), "", `!doing|pending`},
		{"the last screen lines when there is no transcript", one(codex), map[string]AgentDetail{"p": {Screen: "old\nl1\n\n────\nl2  with   gaps\nl3\nl4\n   \n"}},
			"", `^  screen: l1 ⏎ l2 with gaps ⏎ l3 ⏎ l4$`},
		{"a long task and reply cut and flattened", one(agent("p", "idle")), items(user(strings.Repeat("x", 500)), asst(strings.Repeat("a\n\nb\tc ", 200))),
			"", `^  task: x{159}…\n  last: (a b c ){49}a b c…$`},
	} {
		out := formatOverview(c.agents, snapshot, c.details, c.self, now)
		re, not := strings.CutPrefix(c.want, "!")
		if regexp.MustCompile(`(?m)`+re).MatchString(out) == not {
			t.Errorf("%s: %q, want /%s/", c.name, out, c.want)
		}
	}
	for ms, want := range map[int64]string{-5: "0s ago", 59_999: "59s ago", 3 * 60_000: "3m ago", 47 * 3600_000: "47h ago", 3 * 86400_000: "3d ago"} {
		eq(t, "ago", ago(ms), want)
	}
}

// Overview of an account's agents: one with its transcript (the task further back than the tail), one with only a
// screen, one of another account left out.
func TestOverview(t *testing.T) {
	needsAccounts(t)
	work := t.TempDir()
	own := account.ForConfigDir(work, "")
	file := filepath.Join(own, transcript.Slug("/src/repo"), "s1.jsonl")
	os.MkdirAll(filepath.Dir(file), 0o700)
	lines := `{"type":"user","message":{"role":"user","content":"fix the parser"}}` + "\n" +
		strings.Repeat(`{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"on it"}]}}`+"\n", 1000)
	os.WriteFile(file, []byte(lines), 0o600)
	pids := map[string]int{"p1": standIn(t, "CLAUDE_CONFIG_DIR="+work), "p2": standIn(t, "CLAUDE_CONFIG_DIR="+work), "p3": standIn(t, "HOME=/nowhere")}
	rpc := func(method string, params map[string]any) (json.RawMessage, error) {
		switch method {
		case "agent.list":
			return json.Marshal(obj{"agents": []obj{
				{"name": "w-other", "pane_id": "p3", "agent_status": "working"},
				{"name": "w-codex", "pane_id": "p2", "agent_status": "idle"},
				{"name": "w-parser", "pane_id": "p1", "agent_status": "working", "cwd": "/src/repo", "agent_session": obj{"source": "herdr:claude", "value": "s1"}}}})
		case "pane.process_info":
			return processInfo(pids[params["pane_id"].(string)]), nil
		case "pane.read":
			return json.RawMessage(`{"read":{"text":"codex says hi"}}`), nil
		}
		return json.RawMessage(`{}`), nil
	}
	out, err := Overview(rpc, own, "", 0)
	eq(t, "overview", []any{out, err}, []any{"w-parser  working  (pane p1 in /src/repo)\n  task: fix the parser\n  last: on it\nw-codex  idle  (pane p2)\n  screen: codex says hi", nil})
	out, err = Overview(rpc, "", "", 0)
	eq(t, "no account", []any{out, err}, []any{"no other agents", nil})
	_, err = Overview(func(string, map[string]any) (json.RawMessage, error) { return nil, errors.New("connection refused") }, own, "", 0)
	eq(t, "herdr down", err.Error(), "herdr unreachable: connection refused")
}

// testdata/vectors/injected-turns.json (tools/vectors/injected-turns.ts) is the web home
// chat's rule for which user turns Claude Code writes itself; isTaskTurn must agree.
func TestInjectedTurnVectors(t *testing.T) {
	b, err := os.ReadFile(filepath.Join("..", "..", "testdata", "vectors", "injected-turns.json"))
	if err != nil {
		t.Fatal(err)
	}
	var vectors []struct {
		Text     string `json:"text"`
		Injected bool   `json:"injected"`
	}
	if err := json.Unmarshal(b, &vectors); err != nil || len(vectors) == 0 {
		t.Fatalf("vectors: %v (%d)", err, len(vectors))
	}
	for _, v := range vectors {
		if got := isTaskTurn(model.TimelineItem{Kind: "user", Text: v.Text}); got == v.Injected {
			t.Errorf("isTaskTurn(%q) = %v, want %v", v.Text, got, !v.Injected)
		}
	}
}
