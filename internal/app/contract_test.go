package app

// The JSON contract with the web UI: this test writes
// what the Go bridge sends, for a representative state, every WS message type and
// every timeline item kind, to testdata/contract/*.json, and the same values as
// typed TypeScript literals to web/test/contract.gen.ts, with the REST responses the
// web reads, taken from the testdata/wire recordings. `pnpm run check:contract`
// (tsc) then fails when the web's hand-written types and the Go JSON disagree:
// a missing or extra field, a wrong union member, null where an array is expected.
// Run with -update after changing either side's types, and commit the result.

import (
	"bytes"
	"encoding/json"
	"flag"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/y011d4/herdr-yoicks/internal/activity"
	"github.com/y011d4/herdr-yoicks/internal/desk"
	"github.com/y011d4/herdr-yoicks/internal/httpapi"
	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/internal/schedule"
)

var update = flag.Bool("update", false, "rewrite testdata/contract and web/test/contract.gen.ts")

func contractState() model.ClientState {
	raw := model.RawSnapshot{
		Version: "0.9.5", Protocol: 22,
		FocusedWorkspaceID: "w1", FocusedTabID: "t1", FocusedPaneID: "p1",
		Workspaces: []model.RawWorkspace{
			{WorkspaceID: "w1", Label: "repo", ActiveTabID: "t1", Worktree: &model.RawWorktree{
				RepoKey: "/home/u/repo/.git", RepoName: "repo", RepoRoot: "/home/u/repo", CheckoutPath: "/home/u/repo"}},
			{WorkspaceID: "w2", Label: "repo-wt-feat", ActiveTabID: "t3", Worktree: &model.RawWorktree{
				RepoKey: "/home/u/repo/.git", RepoName: "repo", RepoRoot: "/home/u/repo", CheckoutPath: "/home/u/repo-wt-feat",
				IsLinkedWorktree: new(true)}},
			{WorkspaceID: "w3", ActiveTabID: "t4"},
		},
		Tabs: []model.RawTab{
			{TabID: "t1", WorkspaceID: "w1", Label: json.RawMessage(`"one"`)},
			{TabID: "t2", WorkspaceID: "w1", Label: json.RawMessage(`2`)},
			{TabID: "t3", WorkspaceID: "w2", Label: json.RawMessage(`"feat"`)},
			{TabID: "t4", WorkspaceID: "w3"},
		},
		Panes: []model.RawPane{
			{PaneID: "p1", TabID: "t1", WorkspaceID: "w1", Agent: "claude", AgentStatus: "working", Focused: true,
				Cwd: "/home/u/repo", ForegroundCwd: "/home/u/repo/sub", Title: "one"},
			{PaneID: "p2", TabID: "t2", WorkspaceID: "w1", Cwd: "/home/u/repo"},
			{PaneID: "p3", TabID: "t3", WorkspaceID: "w2", Agent: "claude", DisplayAgent: "Claude Code", AgentStatus: "done",
				Cwd: "/home/u/repo-wt-feat"},
			{PaneID: "p4", TabID: "t1", WorkspaceID: "w1", Agent: "claude", AgentStatus: "idle", Cwd: "/home/u/repo"},
			{PaneID: "p5", TabID: "t4", WorkspaceID: "w3"},
			{PaneID: "p6", TabID: "t3", WorkspaceID: "w2", Agent: "claude", AgentStatus: "blocked", Cwd: "/home/u/repo-wt-feat"},
			{PaneID: "p7", TabID: "t2", WorkspaceID: "w1", Agent: "codex", Cwd: "/home/u/repo"}, // no status: unknown
		},
	}
	const now = 1795478400000
	s := model.CreateState(raw, now, nil)
	seq, change := int64(4), int64(9)
	s = model.ApplyCompletionSeqs(s, []model.RawAgentSeqs{{PaneID: "p3", Name: "w-review", AgentStatus: "done", CompletionSeq: &seq, StateChangeSeq: &change}}, now+1)
	// worktree-resolve adds the branch; the linked worktree is detached (null)
	for i, b := range []*string{model.Strp("main"), nil} {
		wt := *s.Workspaces[i].Worktree
		wt.Branch = b
		ws := *s.Workspaces[i]
		ws.Worktree = &wt
		s.Workspaces[i] = &ws
	}
	// two Desks (clientState's): personal running (idle), its account's agents p1, p3 and p4; work stopped, none
	account := "/home/u/.claude/projects"
	accounts := map[string]*string{"p1": &account, "p3": &account, "p4": &account}
	view := func(status string, seq int64) *model.HeadlessView {
		return &model.HeadlessView{Status: status, CompletionSeq: seq, Deferred: []model.HeadlessPending{}, Warnings: []model.HeadlessWarning{}, Models: []model.HeadlessModel{}, Compactions: []model.HeadlessCompaction{}, Outbox: []model.HeadlessOutgoing{}}
	}
	views := []model.OrchestratorView{
		{Name: "personal", Label: "Personal", PaneID: new("hl:personal"), Agents: model.AgentsOfAccount(s, accounts, account), Headless: view("idle", 2), Todos: []model.TodoItem{},
			Schedules: []model.ScheduleView{{ID: "digest", Enabled: true, NextAt: new(int64(now + 3_600_000)), Last: &model.ScheduleResult{At: now - 82_800_000, OK: true, Text: "woke its Desk: its instruction"}},
				{ID: "reviews", Enabled: true, Last: &model.ScheduleResult{At: now, OK: false, Text: "its check failed: it exited with 1: gh: not logged in"}}}},
		{Name: "work", Label: "", Agents: model.AgentsOfAccount(s, accounts, "/home/u/.config/claude/work/projects"), Headless: view("stopped", 0), Todos: []model.TodoItem{}, Schedules: []model.ScheduleView{}},
	}
	return model.ClientState{State: s, Orchestrators: views, Purposes: map[string]string{"p3": "レビューの指摘を直す"}, Models: map[string]string{"p1": "claude-opus-5-5"}, Version: "0.1.0", ConfigStale: []string{}, CritReviews: []model.CritReviewView{}}
}

// withHeadless is state plus a running headless orchestrator, as clientState fills one in
// from its runner (a state message of its own, so the web tests' state stays as it is).
func withHeadless(state model.ClientState) model.ClientState {
	const now = 1795478400000
	v := model.OrchestratorView{Name: "pilot", Label: "Pilot", PaneID: new("hl:pilot"), Agents: []string{"p1", "p3", "p4"}, Schedules: []model.ScheduleView{},
		Activity: model.ActivityMark{Last: 12, Seen: 9, SeenAt: new(int64(now)), Read: &model.ReadMark{At: now, N: 2}}}
	v.Headless = &model.HeadlessView{Status: "blocked", CompletionSeq: 3, Pending: &model.HeadlessPending{ID: "1a2b3c4d", Questions: []model.AskQuestion{{
		Question: "Which fruit?", Header: "Fruit", Options: []model.AskOption{{Label: "apple", Description: "red"}, {Label: "cherry"}}}}},
		Deferred: []model.HeadlessPending{},
		Usage: &model.HeadlessUsage{
			FiveHour: &model.UsageWindow{Utilization: 0.35, ResetsAt: 1795665000000}, SevenDay: nil, Scoped: []model.ScopedWindow{{Name: "Fable", UsageWindow: model.UsageWindow{Utilization: 0.47, ResetsAt: 1795928400000}}}, ContextPct: new(12.5), At: now},
		Warnings: []model.HeadlessWarning{{Kind: "silent", Message: "no event for 3m0s while working", Since: now, Actions: []string{"interrupt", "clear"}},
			{Kind: "unknown_event", Message: "Claude Code sent an event yoicks doesn't know (mystery)", Since: now, Actions: []string{}}},
		Model: "sonnet", ActiveModel: "claude-sonnet-5-5", Models: []model.HeadlessModel{{Value: "opus", DisplayName: "Opus 5.5", Description: "For complex work and everyday tasks", ResolvedModel: "claude-opus-5-5"},
			{Value: "sonnet", DisplayName: "Sonnet 5.5", Description: "Most efficient for simpler tasks", ResolvedModel: "claude-sonnet-5-5"}},
		Compact: &model.HeadlessCompact{State: "done", From: new(64.0), To: new(12.5)}, RulesStale: true,
		Compactions: []model.HeadlessCompaction{{ID: "5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b", From: new(64.0), To: new(12.5), Auto: true}},
		Outbox: []model.HeadlessOutgoing{{ID: "0f1e2d3c-4b5a-4968-8776-655443322110", Text: "and the tests too", At: now, State: "queued"},
			{ID: "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d", Text: "look at this", Images: 1, At: now, State: "undelivered"}}}
	due := int64(now + 86_400_000)
	v.Todos = []model.TodoItem{{ID: "a1b2c3", Text: "merge PR #108", Agent: new("w-review"), URL: new("https://github.com/o/r/pull/108"), CreatedAt: now,
		Note: new("the release waits on it"), Topic: new("release"), Source: new("toolu_01")},
		{ID: "d4e5f6", Text: "delete ~/backup.tgz", Due: &due, CreatedAt: now}}
	state.Orchestrators = append(slices.Clone(state.Orchestrators), v)
	state.ClaudeCheck = &model.ClaudeCheck{At: now, Version: "2.1.330", OK: false, Failed: []string{"interrupt", "resume"}}
	state.ConfigStale = []string{"notify_url", "orchestrators"}
	// a review of the pilot's to-do PR running, and an agent's finished that no one could take
	state.CritReviews = []model.CritReviewView{{ID: "0a1b2c3d4e5f6071", URL: new("https://github.com/o/r/pull/108"), Desk: "pilot"},
		{ID: "8192a3b4c5d6e7f8", PaneID: new("p3"), Desk: "personal", Undelivered: new("My review of the changes in /home/u/repo-wt-feat in crit (yoicks sent it at Finish Review): 1 comment.\n- a.go:4: why?")}}
	return state
}

// contractConfig is GET /api/config: a file with two Desks, one on another account with an env the form doesn't know.
func contractConfig() desk.ConfigView {
	return desk.ConfigView{Rev: "3f2a9c0d1b7e4a56", RestartNeeded: []string{"notify_url", "orchestrators"},
		Listen:    desk.ConfigListen{Host: "127.0.0.1", Port: 8390, HostFrom: "default", PortFrom: "env"},
		PublicURL: "https://pc.example.ts.net", NotifyURL: &desk.ConfigURL{Origin: "https://ntfy.example.net"}, Canary: true,
		Orchestrators: []desk.ConfigDesk{{Name: "personal", Label: "Personal", OtherEnv: []string{}, Repos: []string{"/home/me/src/app", "/home/me/src/site"}, Schedules: []schedule.Config{
			{Fields: schedule.Fields{ID: "digest", Label: "Evening summary", Enabled: true, At: "18:00", Days: []string{"mon", "tue", "wed", "thu", "fri"},
				Prompt: "Summarize what was done today, briefly."}},
			{Fields: schedule.Fields{ID: "reviews", Label: "Review requests", Enabled: true, Every: 5, Days: []string{}, Between: []string{"09:00", "19:00"}, TZ: "Asia/Tokyo",
				Command: "gh search prs user-review-requested:@me --state=open --json url --jq '.[].url'", WakeOn: "new_lines", Prompt: "Start a reviewer for each new PR."},
				Pending: schedule.CommandHash("gh search prs user-review-requested:@me --state=open --json url --jq '.[].url'")},
			{Fields: schedule.Fields{ID: "old", Enabled: false, Days: []string{}, Prompt: "x"}, Problem: "at (HH:MM) or every (minutes): one of the two"}},
			Templates: schedule.Templates("personal", nil), AutoCompact: desk.DefaultAutoCompact},
			{Name: "work", Label: "work", ClaudeConfigDir: "~/.config/claude/work", CodexHome: "~/.config/codex/work", OtherEnv: []string{"GH_HOST"},
				Problem: "its CLAUDE_CONFIG_DIR isn't a directory (yet)", Schedules: []schedule.Config{}, Repos: []string{}, Templates: schedule.Templates("work", nil)}},
		Timezone: "Asia/Tokyo", HomeDir: "/home/me",
		LaunchProfiles: []desk.ConfigProfile{{Name: "claude", Argv: []string{"claude"}, Builtin: true}, {Name: "claude-sonnet", Argv: []string{"claude", "--model", "sonnet"}}}}
}

// contractActivity is a Desk's activity log (GET …/activity): a page of its events, newest first, older ones left.
func contractActivity() activity.Page {
	const now = 1795478400000
	line := "[yoicks] w-review: working → done"
	return activity.Page{More: true, Events: []activity.Event{
		{ID: 12, At: now, Kind: "worker_status", Text: "done", Agent: new("w-review"), Count: 1, Notice: &line},
		{ID: 11, At: now - 60_000, Kind: "report", Text: "opened PR #108, CI green", Agent: new("w-review"), URL: new("https://github.com/o/r/pull/108"), Count: 1, Topic: new("review-fix")},
		{ID: 10, At: now - 120_000, Kind: "todo_snoozed", Text: "delete ~/backup.tgz", Due: new(int64(now + 86_400_000)), Count: 1},
		{ID: 9, At: now - 180_000, Kind: "schedule_quiet", Text: "Review requests", Count: 4, Since: new(int64(now - 1_080_000))},
		{ID: 8, At: now - 240_000, Kind: "todo_added", Text: "merge PR #108", Agent: new("w-review"), URL: new("https://github.com/o/r/pull/108"), Count: 1, ToolUse: new("toolu_01")},
		{ID: 7, At: now - 300_000, Kind: "deployed", Text: "Cq7xT0bA", Detail: new("dev 0123456789ab"), Count: 1},
	}}
}

// contractRules is a Desk's rules (GET …/rules), and a save's conflict.
func contractRules() desk.RulesView {
	return desk.RulesView{Local: "Answer in Japanese.\n", Rev: "9f86d081884c7d65", Editable: true, Builtin: "# Orchestrator rules\n"}
}

func contractRulesConflict() rulesConflict {
	var c rulesConflict
	c.Error.Code, c.Error.Message = "conflict", "local.md changed on disk since it was read"
	c.Local, c.Rev = "Answer in English.\n", "60303ae22b998861"
	return c
}

func contractItems() []model.TimelineItem {
	ts := int64(1795478400000)
	forID := "toolu_01"
	return []model.TimelineItem{
		{Kind: "user", Text: "fix the bug", ID: "9e8d7c6b-5a4f-4e3d-8c2b-1a0f9e8d7c6b", TS: &ts},
		{Kind: "user", Text: "what is it?", Images: []string{"data:image/png;base64,iVBORw0KGgo="}},
		{Kind: "assistant", Text: "Done: **fixed** <it> & more.", Sidechain: true},
		{Kind: "thinking", Text: "let me look", Truncated: true, TS: &ts},
		{Kind: "tool_use", ID: "toolu_01", Name: "Bash", Summary: "npm test", TS: &ts},
		{Kind: "tool_use", ID: "toolu_02", Name: "TodoWrite", Summary: "2 todos",
			Todos: []model.TodoEntry{{Content: "port state", Status: "completed"}, {Content: "port http", Status: "pending"}}},
		{Kind: "tool_use", ID: "toolu_03", Name: "AskUserQuestion", Summary: "Which fruit?",
			Ask: []model.AskQuestion{{Question: "Which fruit?", Header: "Fruit", MultiSelect: false,
				Options: []model.AskOption{{Label: "apple", Description: "red", Preview: "<apple> & \"core\"\n  seeds"}, {Label: "cherry", Description: ""}}}}},
		{Kind: "tool_result", ForID: &forID, Text: "ok", TS: &ts},
		{Kind: "tool_result", Text: "boom", Truncated: true, IsError: true},
		{Kind: "assistant", Text: "API Error: the safeguards flagged this message.", Refused: true, TS: &ts},
	}
}

func contractMessages(state model.ClientState, items []model.TimelineItem) []any {
	session := "0b9f3c1e-2d4a-4e8b-9c7d-5f6a7b8c9d0e"
	return []any{
		model.WsStateMessage{Type: "state", State: state},
		model.WsStateMessage{Type: "state", State: withHeadless(state)},
		model.WsAgentStatusMessage{Type: "agent_status", PaneID: "p3", Agent: model.Strp("Claude Code"), From: "working", To: "done",
			WorkspaceLabel: model.Strp("repo-wt-feat"), TabLabel: model.Strp("feat")},
		model.WsAgentStatusMessage{Type: "agent_status", PaneID: "p9", From: "unknown", To: "blocked"},
		model.WsOrchestratorAlertMessage{Type: "orchestrator_alert", Name: "pilot", Kind: "silent", Message: "no event for 3m0s while working"},
		model.WsOrchestratorAlertMessage{Type: "orchestrator_alert", Kind: "canary", Message: "the Claude Code check failed on 2026-11-26 09:00 (2.1.330: resume)"},
		model.WsPongMessage{Type: "pong"},
		model.WsPaneOutputMessage{Type: "pane_output", PaneID: "p1", Ansi: "\u001b[1m❯\u001b[0m hi <b>&", AppScroll: true},
		model.WsPaneGoneMessage{Type: "pane_gone", PaneID: "p2"},
		model.WsTranscriptItemsMessage{Type: "transcript_items", PaneID: "p1", Available: true, SessionID: &session,
			Items: items, Cursor: 249, Reset: true},
		model.WsTranscriptItemsMessage{Type: "transcript_items", PaneID: "p2", Available: false, Items: []model.TimelineItem{}, Reset: true},
	}
}

// contractJSON is the bridge's wire encoding: no HTML escaping (TypeScript's
// JSON.stringify doesn't escape <, > or &), indented for review.
func contractJSON(t *testing.T, v any) []byte {
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", " ")
	if err := enc.Encode(v); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

// contractREST is the REST responses the web reads, from the testdata/wire recordings
// (TestGoMatchesWireRecordings checks those against the bridge), as typed literals: a
// success as its type, an error as the {error:{code,message}} envelope.
func contractREST(t *testing.T, root string) string {
	var out strings.Builder
	var errs []json.RawMessage
	for _, c := range []struct{ name, typ, glob string }{
		{"rename", "RenameResponse", "rename"},
		{"clear", "ClearResponse", "clear"},
		{"read", "ReadResponse", "read-*"},
		{"transcript", "TranscriptResponse", "transcript"},
		{"scroll", "OkResponse", "scroll-*"},
		{"", "", "unauthorized"},               // only the error envelope
		{"", "", "input-press-prompt-changed"}, // only the error envelope
	} {
		paths, _ := filepath.Glob(filepath.Join(root, "testdata", "wire", c.glob+".json"))
		if len(paths) == 0 {
			t.Fatalf("no testdata/wire/%s.json", c.glob)
		}
		var ok []json.RawMessage
		for _, p := range paths {
			b, err := os.ReadFile(p)
			if err != nil {
				t.Fatal(err)
			}
			var rec struct {
				HTTP struct {
					Status   int             `json:"status"`
					Response json.RawMessage `json:"response"`
				} `json:"http"`
			}
			if err := json.Unmarshal(b, &rec); err != nil {
				t.Fatalf("%s: %v", p, err)
			}
			if rec.HTTP.Status >= 400 {
				errs = append(errs, rec.HTTP.Response)
			} else {
				ok = append(ok, rec.HTTP.Response)
			}
		}
		if c.name != "" {
			out.WriteString("export const " + c.name + ": " + c.typ + "[] = " + string(bytes.TrimSpace(contractJSON(t, ok))) + ";\n\n")
		}
	}
	out.WriteString("export const errors: ApiErrorResponse[] = " + string(bytes.TrimSpace(contractJSON(t, errs))) + ";\n\n")
	return out.String()
}

func TestContract(t *testing.T) {
	state := contractState()
	items := contractItems()
	msgs := contractMessages(state, items)
	stateJSON, itemsJSON, msgsJSON := contractJSON(t, state), contractJSON(t, items), contractJSON(t, msgs)

	var ts bytes.Buffer
	ts.WriteString(`// Generated by internal/app/contract_test.go (go test ./internal/app -run TestContract -update).
// Don't edit: it is the Go bridge's JSON as typed literals, so that tsc (pnpm run
// check:contract) fails when web/src's types and the Go bridge disagree.
import type { ActivityResponse, AnswerConflict, ApiErrorResponse, AppState, ClearResponse, ConfigResponse, ConfigSaved, HeadlessView, InterruptResponse, OkResponse, QuestionResponse, ReadResponse, RenameResponse, RulesConflict, RulesResponse, RulesSaved, PagesResponse, TopicPostsResponse, TopicsResponse, TranscriptResponse, WsMessage } from '../src/types.ts';
import type { TimelineItem } from '../src/transcript.ts';

`)
	for _, c := range []struct {
		name, typ string
		json      []byte
	}{{"state", "AppState", stateJSON}, {"messages", "WsMessage[]", msgsJSON}, {"items", "TimelineItem[]", itemsJSON},
		{"rules", "RulesResponse", contractJSON(t, contractRules())}, {"rulesSaved", "RulesSaved", contractJSON(t, httpapi.OKWith(rulesSaved{Rev: "9f86d081884c7d65"}))},
		{"rulesConflict", "RulesConflict", contractJSON(t, contractRulesConflict())}, {"config", "ConfigResponse", contractJSON(t, contractConfig())},
		{"configSaved", "ConfigSaved", contractJSON(t, httpapi.OKWith(configSaved{Rev: "7c1d0e2f3a4b5c6d", RestartNeeded: []string{"orchestrators"}}))},
		{"activity", "ActivityResponse", contractJSON(t, contractActivity())},
		{"permission", "HeadlessView['pending']", contractJSON(t, model.HeadlessPending{ID: "5e6f7a8b", Permission: true, Questions: []model.AskQuestion{{
			Question: "make test", Header: "mcp__shell__run", Options: []model.AskOption{{Label: allowTool}, {Label: denyTool}}}}})},
		{"topics", "TopicsResponse", contractJSON(t, struct {
			Topics []deskTopic `json:"topics"`
		}{[]deskTopic{{Slug: "img-paste", Summary: "PR #14 is open", Last: new(int64(1795478400000)), Workers: []string{"w-api", "w-ui"}}, {Slug: "img-resize", Workers: []string{}, Parent: "img-paste"}}})},
		{"topicPosts", "TopicPostsResponse", contractJSON(t, struct {
			Items []model.TimelineItem `json:"items"`
		}{[]model.TimelineItem{{Kind: "assistant", Text: "<!-- topic img-paste (w-api): PR #14 is open -->\nIt waits for CI.", TS: new(int64(1795478400000))}}})},
		{"pages", "PagesResponse", contractJSON(t, struct {
			Pages []deskPage `json:"pages"`
		}{[]deskPage{{ID: "0123456789abcdef0123456789abcdef", Title: "Three layouts compared", At: 1795478400000, Until: 1798070400000,
			Versions: []deskPageVersion{{N: 2, At: 1795478400000}, {N: 1, At: 1795392000000}}}}})},
		{"question", "QuestionResponse", contractJSON(t, PaneQuestion{ID: "toolu_03", Questions: contractItems()[6].Ask})},
		{"noQuestion", "QuestionResponse", contractJSON(t, PaneQuestion{})},
		{"answerConflict", "AnswerConflict", contractJSON(t, askConflictBody(2, "the dialog moved on without this answer (answered on the PC?)"))},
		{"interrupt", "InterruptResponse", contractJSON(t, httpapi.OKWith(interrupted{&model.SentMessage{Text: "> Replying to your message: The PR is ready\n\nmerge it",
			Images: []model.SentImage{{MediaType: "image/png", Data: "iVBORw0KGgo="}}}}))}} {
		ts.WriteString("export const " + c.name + ": " + c.typ + " = " + string(bytes.TrimSpace(c.json)) + ";\n\n")
	}
	root := filepath.Join("..", "..")
	ts.WriteString(contractREST(t, root))
	files := map[string][]byte{
		filepath.Join(root, "testdata", "contract", "client-state.json"):   stateJSON,
		filepath.Join(root, "testdata", "contract", "ws-messages.json"):    msgsJSON,
		filepath.Join(root, "testdata", "contract", "timeline-items.json"): itemsJSON,
		filepath.Join(root, "web", "test", "contract.gen.ts"):              bytes.TrimRight(ts.Bytes(), "\n"),
	}
	for path, want := range files {
		if *update {
			if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(path, append(bytes.TrimRight(want, "\n"), '\n'), 0o644); err != nil {
				t.Fatal(err)
			}
			continue
		}
		got, err := os.ReadFile(path)
		if err != nil {
			t.Fatalf("%v (run with -update to create it)", err)
		}
		if !bytes.Equal(got, append(bytes.TrimRight(want, "\n"), '\n')) {
			t.Errorf("%s is out of date: the Go JSON changed; run with -update, then pnpm run check:contract", path)
		}
	}
}
