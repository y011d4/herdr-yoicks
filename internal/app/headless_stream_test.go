package app

import (
	"encoding/json"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/y011d4/herdr-yoicks/internal/model"
)

// Lines in the shapes Claude Code 2.1.322 sent, scrubbed:
// ids, paths, plugin lists and rate values replaced, the rest of each event cut.
const (
	lineHook      = `{"type":"system","subtype":"hook_started","hook_id":"h1","hook_name":"SessionStart:startup","hook_event":"SessionStart","session_id":"00000000-0000-4000-8000-000000000001","uuid":"u2"}`
	lineThinking  = `{"type":"system","subtype":"thinking_tokens","estimated_tokens":50,"estimated_tokens_delta":50,"session_id":"00000000-0000-4000-8000-000000000001","uuid":"u3"}`
	lineAssistant = `{"type":"assistant","message":{"model":"claude-haiku-5-5","id":"msg_1","type":"message","role":"assistant","content":[{"type":"text","text":"OK"}],"stop_reason":null,"usage":{"input_tokens":2,"cache_creation_input_tokens":22468,"cache_read_input_tokens":5165,"output_tokens":4}},"parent_tool_use_id":null,"session_id":"00000000-0000-4000-8000-000000000001","uuid":"u4"}`
	lineProgress  = `{"type":"tool_progress","tool_name":"mcp__yoicks__slow","tool_use_id":"toolu_1-heartbeat-0","parent_tool_use_id":"toolu_1","elapsed_time_seconds":30,"heartbeat":true,"session_id":"00000000-0000-4000-8000-000000000001","uuid":"u5"}`
	lineRateLimit = `{"type":"rate_limit_event","rate_limit_info":{"status":"allowed_warning","rateLimitType":"seven_day","resetsAt":1795928400,"unifiedWindows":{"five_hour":{"resetsAt":1795665000,"status":"allowed","utilization":0.35},"seven_day":{"resetsAt":1795928400,"status":"allowed_warning","surpassedThreshold":0.75,"utilization":0.79},"seven_day_overage_included":{"resetsAt":1795928400,"status":"allowed","utilization":0.04}},"utilization":0.79},"session_id":"00000000-0000-4000-8000-000000000001","uuid":"u6"}`
	lineResult    = `{"type":"result","subtype":"success","is_error":false,"terminal_reason":"completed","stop_reason":"end_turn","num_turns":1,"result":"OK","modelUsage":{"claude-haiku-5-5":{"contextWindow":1000000,"inputTokens":2,"outputTokens":4}},"session_id":"00000000-0000-4000-8000-000000000001","uuid":"u7"}`
	lineAborted   = `{"type":"result","subtype":"error_during_execution","is_error":true,"terminal_reason":"aborted_tools","stop_reason":"tool_use","errors":["[ede_diagnostic] result_type=user"],"session_id":"00000000-0000-4000-8000-000000000001","uuid":"u8"}`
	lineIntAck    = `{"type":"control_response","response":{"request_id":"yoicks-interrupt-1","response":{"still_queued":[]},"subtype":"success"}}`
	lineCanUse    = `{"type":"control_request","request_id":"c1","request":{"subtype":"can_use_tool","tool_name":"AskUserQuestion","display_name":"AskUserQuestion","input":{"questions":[]},"tool_use_id":"toolu_2","requires_user_interaction":true}}`
	// 2.1.332's, recorded at a start (its list cut to two of its own commands) and one written as its schema has it
	lineCommands = `{"type":"system","subtype":"commands_changed","commands":[{"name":"clear","description":"Start a new session with empty context; loops carry over, and the old one stays in /resume","argumentHint":"[name]","aliases":["reset","new"],"builtin":true},{"name":"compact","description":"Free up context by summarizing the conversation so far","argumentHint":"<optional custom summarization instructions>","builtin":true}],"session_id":"00000000-0000-4000-8000-000000000001","uuid":"u16"}`
	lineInfo     = `{"type":"system","subtype":"informational","content":"A hook gave no verdict","level":"warning","tag":"hook_no_verdict","hook_no_verdict":{"hook_event":"PreToolUse","tool_use_id":"toolu_3","timed_out":true},"session_id":"00000000-0000-4000-8000-000000000001","uuid":"u17"}`
)

// lineInit is an init as 2.1.322 sent it (scrubbed as those), its version the newest supported one: no version warning.
var lineInit = `{"type":"system","subtype":"init","session_id":"00000000-0000-4000-8000-000000000001","cwd":"/home/u/orch","tools":["AskUserQuestion"],"mcp_servers":[],"model":"claude-haiku-5-5","permissionMode":"default","apiKeySource":"none","claude_code_version":"` + newestSupported() + `","capabilities":["interrupt_receipt_v1"],"uuid":"u1"}`

// A compaction's lines as 2.1.322 sent them for /compact between turns (scrubbed; the hooks' left out):
// success, then a failure (a fresh session's, or an interrupt's).
const (
	lineCompacting = `{"type":"system","subtype":"status","status":"compacting","session_id":"00000000-0000-4000-8000-000000000001","uuid":"u9"}`
	lineCompacted  = `{"type":"system","subtype":"status","status":null,"compact_result":"success","session_id":"00000000-0000-4000-8000-000000000001","uuid":"u10"}`
	lineBoundary   = `{"type":"system","subtype":"compact_boundary","session_id":"00000000-0000-4000-8000-000000000001","uuid":"u11","compact_metadata":{"trigger":"manual","pre_tokens":640000,"post_tokens":3059,"cumulative_dropped_tokens":7338,"duration_ms":7512},"logical_parent_uuid":"u4"}`
	lineSummary    = `{"type":"user","session_id":"00000000-0000-4000-8000-000000000001","parent_tool_use_id":null,"uuid":"u12","isReplay":false,"isSynthetic":true,"message":{"role":"user","content":"This session is being continued from a previous conversation that ran out of context."}}`
	lineCompactEnd = `{"type":"result","subtype":"success","is_error":false,"duration_api_ms":0,"num_turns":0,"stop_reason":null,"result":"","local_command":"compact","modelUsage":{"claude-haiku-5-5":{"contextWindow":1000000,"inputTokens":2180}},"session_id":"00000000-0000-4000-8000-000000000001","uuid":"u13"}`
	lineContext    = `{"type":"control_response","response":{"subtype":"success","request_id":"yoicks-context-1","response":{"categories":[],"totalTokens":120000,"maxTokens":1000000,"rawMaxTokens":1000000,"percentage":12}}}`
	lineCompactBad = `{"type":"system","subtype":"status","status":null,"compact_result":"failed","compact_error":"Not enough messages to compact.","session_id":"00000000-0000-4000-8000-000000000001","uuid":"u14"}`
	lineSynthetic  = `{"type":"assistant","local_command_run":{"command":"compact","args":""},"message":{"model":"<synthetic>","role":"assistant","content":[{"type":"text","text":"Not enough messages to compact."}],"usage":{"input_tokens":0,"cache_creation_input_tokens":0,"cache_read_input_tokens":0,"output_tokens":0}},"session_id":"00000000-0000-4000-8000-000000000001","uuid":"u15"}`
)

func applyAll(m *hlModel, lines ...string) []hlStep {
	var steps []hlStep
	for _, l := range lines {
		steps = append(steps, m.apply([]byte(l), 1795478400000))
	}
	return steps
}

func warningKinds(steps []hlStep) []string {
	kinds := []string{}
	for _, s := range steps {
		for _, w := range s.Warnings {
			kinds = append(kinds, w.Kind)
		}
	}
	return kinds
}

func TestHeadlessCompactStream(t *testing.T) {
	pct := func(p *float64) any {
		if p == nil {
			return nil
		}
		return *p
	}
	t.Run("a compaction reports its context and counts no completion", func(t *testing.T) {
		m := hlModel{}
		applyAll(&m, lineInit, lineAssistant, lineResult) // ctx 2.8%
		m.Status = "working"                              // as Compact's write makes it
		applyAll(&m, lineCompacting)
		if c := m.compact; c == nil || c.State != "running" || pct(c.From) != 2.8 || c.To != nil {
			t.Fatalf("compacting: %+v", c)
		}
		steps := applyAll(&m, lineCompacted, lineInit, lineBoundary, lineSummary, lineCompactEnd)
		req, _ := json.Marshal(steps[2].Reply)
		if string(req) != `{"request":{"subtype":"get_context_usage"},"request_id":"yoicks-context-1","type":"control_request"}` {
			t.Errorf("the boundary asks %s", req)
		}
		// the result after it: the old context, never recomputed from it, until Claude Code says the new one
		if m.Status != "idle" || m.CompletionSeq != 1 || m.compact.State != "done" || pct(m.Usage.ContextPct) != 2.8 || m.ctxTokens != 0 {
			t.Fatalf("ended: %s %d %+v %v", m.Status, m.CompletionSeq, m.compact, pct(m.Usage.ContextPct))
		}
		applyAll(&m, lineContext)
		if c := m.compact; pct(c.From) != 64.0 || pct(c.To) != 12.0 || pct(m.Usage.ContextPct) != 12.0 || c.Error != "" {
			t.Fatalf("its context: %+v %v→%v, ctx %v", c, pct(c.From), pct(c.To), pct(m.Usage.ContextPct))
		}
		// kept while idle; the next turn's end drops it
		applyAll(&m, lineInit)
		if m.compact == nil {
			t.Fatal("dropped at the next turn's start")
		}
		applyAll(&m, lineAssistant, lineResult)
		if m.compact != nil || m.CompletionSeq != 2 || m.Status != "done" {
			t.Errorf("after the next turn: %+v %d %s", m.compact, m.CompletionSeq, m.Status)
		}
	})

	t.Run("an answer late for its compaction sets nothing", func(t *testing.T) {
		m := hlModel{Status: "working"}
		applyAll(&m, lineCompacting, lineCompacted, lineInit, lineBoundary, lineCompactEnd, lineInit, lineAssistant)
		applyAll(&m, lineContext) // mid-turn: the compaction's context, until the turn ends
		applyAll(&m, lineResult)
		if pct(m.Usage.ContextPct) != 2.8 || m.compact != nil {
			t.Fatalf("the turn's end: %v %+v", pct(m.Usage.ContextPct), m.compact)
		}
		m2 := hlModel{Status: "working"}
		applyAll(&m2, lineCompacting, lineCompacted, lineInit, lineBoundary, lineCompactEnd, lineInit, lineAssistant, lineResult, lineContext)
		if pct(m2.Usage.ContextPct) != 2.8 {
			t.Errorf("after the turn: %v", pct(m2.Usage.ContextPct))
		}
		// a turn that reported no context of its own (interrupted: its result has none) leaves it shown
		for _, turn := range [][]string{{lineInit, lineAborted}, {lineInit, lineAssistant, lineAborted}} {
			m := hlModel{Status: "working"}
			applyAll(&m, append(append([]string{lineCompacting, lineCompacted, lineInit, lineBoundary, lineCompactEnd}, turn...), lineContext)...)
			if m.Usage == nil || pct(m.Usage.ContextPct) != 12.0 {
				t.Errorf("after an interrupted turn (%d lines): %+v", len(turn), m.Usage)
			}
		}
		// a later compaction, running or failed, isn't given the one before's context; the Desk is
		m4 := hlModel{Status: "working"}
		applyAll(&m4, lineCompacting, lineCompacted, lineInit, lineBoundary, lineCompactEnd, lineCompacting, lineContext)
		if c := m4.compact; c.State != "running" || c.To != nil || pct(m4.Usage.ContextPct) != 12.0 {
			t.Errorf("the next compaction: %+v %v", c, pct(m4.Usage.ContextPct))
		}
		applyAll(&m4, lineCompactBad)
		if c := m4.compact; c.State != "failed" || c.To != nil {
			t.Errorf("the next compaction failed: %+v", c)
		}
		m5 := hlModel{Status: "working"} // the answer between the next one's success and its boundary
		applyAll(&m5, lineCompacting, lineCompacted, lineInit, lineBoundary, lineCompactEnd, lineCompacting, lineCompacted, lineContext)
		if c := m5.compact; c.State != "done" || c.To != nil {
			t.Errorf("the next compaction done: %+v", c)
		}
	})

	t.Run("the last maxCompactions are kept by their boundary's uuid", func(t *testing.T) {
		m := hlModel{Status: "working"}
		if steps := applyAll(&m, lineCompacting, lineCompactBad, lineInit, lineSynthetic, lineCompactEnd); m.Compactions != nil || slices.ContainsFunc(steps, func(s hlStep) bool { return s.Persist }) {
			t.Fatalf("a failed one has no context to keep: %+v", m.Compactions)
		}
		for i := 1; i <= maxCompactions+1; i++ {
			boundary := strings.Replace(lineBoundary, `"uuid":"u11"`, `"uuid":"b`+strconv.Itoa(i)+`"`, 1)
			answer := strings.Replace(lineContext, "yoicks-context-1", "yoicks-context-"+strconv.Itoa(i), 1)
			if steps := applyAll(&m, lineCompacting, lineCompacted, lineInit, boundary, lineCompactEnd, answer); steps[3].Persist || !steps[5].Persist {
				t.Fatalf("compaction %d: saved at its boundary %v, at its context %v", i, steps[3].Persist, steps[5].Persist)
			}
		}
		first, last := m.Compactions[0], m.Compactions[len(m.Compactions)-1]
		if len(m.Compactions) != maxCompactions || first.ID != "b2" || last.ID != "b21" || pct(last.From) != 64.0 || pct(last.To) != 12.0 {
			t.Errorf("%d kept, %+v … %s %v→%v", len(m.Compactions), first, last.ID, pct(last.From), pct(last.To))
		}
	})

	t.Run("a failed one says why, and changes nothing else", func(t *testing.T) {
		m := hlModel{Status: "working"}
		steps := applyAll(&m, lineCompacting, lineCompactBad, lineInit, lineSynthetic, lineCompactEnd)
		if c := m.compact; c == nil || c.State != "failed" || c.Error != "Not enough messages to compact." || c.From != nil || c.To != nil {
			t.Fatalf("%+v", c)
		}
		if m.Status != "idle" || m.CompletionSeq != 0 || m.Usage != nil {
			t.Errorf("%s %d %+v", m.Status, m.CompletionSeq, m.Usage)
		}
		for _, s := range steps {
			if s.Reply != nil || len(s.Warnings) != 0 {
				t.Errorf("a step %+v", s)
			}
		}
	})
}

func TestHeadlessStream(t *testing.T) {
	t.Run("a turn's result counts a completion", func(t *testing.T) {
		m := hlModel{Status: "idle"}
		steps := applyAll(&m, lineInit, lineHook, lineCommands, lineThinking, lineAssistant, lineInfo, lineProgress)
		if m.Status != "working" || m.CompletionSeq != 0 || steps[0].Fatal != "" || !strings.Contains(steps[0].Init, "apiKeySource=none") {
			t.Fatalf("after init: %+v %+v", m, steps[0])
		}
		applyAll(&m, lineRateLimit, lineResult)
		if m.Status != "done" || m.CompletionSeq != 1 {
			t.Fatalf("after result: %+v", m)
		}
		applyAll(&m, lineInit, lineAssistant, lineResult)
		if m.CompletionSeq != 2 {
			t.Errorf("second turn: seq %d", m.CompletionSeq)
		}
		if k := warningKinds(steps); len(k) != 0 {
			t.Errorf("warnings %v", k)
		}
	})

	t.Run("an interrupted turn ends idle, with no completion", func(t *testing.T) {
		m := hlModel{}
		applyAll(&m, lineInit, lineAssistant, lineAborted)
		if m.Status != "idle" || m.CompletionSeq != 0 {
			t.Errorf("%+v", m)
		}
	})

	t.Run("the usage is the rate limits and the last message's context", func(t *testing.T) {
		m := hlModel{}
		applyAll(&m, lineInit, lineAssistant, lineRateLimit, lineResult)
		u := m.Usage
		if u == nil || u.FiveHour == nil || u.FiveHour.Utilization != 0.35 || u.FiveHour.ResetsAt != 1795665000000 ||
			u.SevenDay == nil || u.SevenDay.Utilization != 0.79 || u.Scoped != nil || u.At != 1795478400000 {
			t.Fatalf("usage %+v", u)
		}
		// (2 + 22468 + 5165) / 1,000,000
		if u.ContextPct == nil || *u.ContextPct != 2.8 {
			t.Errorf("contextPct %v", u.ContextPct)
		}
	})

	t.Run("the per-model limits come from get_usage", func(t *testing.T) {
		m := hlModel{}
		if st := applyAll(&m, lineInit, lineAssistant, lineResult)[2]; !reflect.DeepEqual(st.Reply, usageAsk) {
			t.Fatalf("a turn's end asks get_usage: %v", st.Reply)
		}
		m.Usage = &model.HeadlessUsage{FiveHour: &model.UsageWindow{Utilization: 0.2, ResetsAt: 1796000000000}} // the stream's, before the answer
		answer := func(rateLimits string, now int64) {
			m.apply([]byte(`{"type":"control_response","response":{"subtype":"success","request_id":"yoicks-usage","response":{"rate_limits_available":true,"rate_limits":`+rateLimits+`}}}`), now)
		}
		// as 2.1.322 answers (trimmed): utilization 0–100, resets_at ISO; a row without a name or a figure is skipped
		answer(`{"five_hour":null,"seven_day":{"utilization":33,"resets_at":"2026-12-06T05:00:00.923075+00:00"},"model_scoped":[`+
			`{"display_name":"Fable","utilization":47,"resets_at":"2026-12-06T04:59:59.923288+00:00"},{"display_name":"Other","utilization":5,"resets_at":null},`+
			`{"display_name":"","utilization":1},{"display_name":"NoFigure","utilization":null}]}`, 1795478500000)
		want := []model.ScopedWindow{{Name: "Fable", UsageWindow: model.UsageWindow{Utilization: 0.47, ResetsAt: 1796533199923}}, {Name: "Other", UsageWindow: model.UsageWindow{Utilization: 0.05, ResetsAt: 0}}}
		if u := m.Usage; u == nil || !reflect.DeepEqual(u.Scoped, want) || *u.FiveHour != (model.UsageWindow{Utilization: 0.2, ResetsAt: 1796000000000}) || u.SevenDay == nil ||
			*u.SevenDay != (model.UsageWindow{Utilization: 0.33, ResetsAt: 1796533200923}) || u.At != 1795478500000 {
			t.Fatalf("usage %+v", u)
		}
		answer(`{"five_hour":{"utilization":90,"resets_at":null}}`, 1795478600000) // no model_scoped (a cached answer): nothing changes
		if u := m.Usage; !reflect.DeepEqual(u.Scoped, want) || *u.FiveHour != (model.UsageWindow{Utilization: 0.2, ResetsAt: 1796000000000}) || u.At != 1795478500000 {
			t.Errorf("kept %+v", u)
		}
		answer(`{"model_scoped":[]}`, 1795478700000) // the endpoint lists none
		if m.Usage.Scoped == nil || len(m.Usage.Scoped) != 0 {
			t.Errorf("none %+v", m.Usage.Scoped)
		}
	})

	t.Run("the first init must be unbilled and have exactly its tools", func(t *testing.T) {
		for _, c := range []struct{ name, from, to, fatal string }{
			{"api key", `"apiKeySource":"none"`, `"apiKeySource":"ANTHROPIC_API_KEY"`, "apiKeySource is ANTHROPIC_API_KEY"},
			{"more tools", `"tools":["AskUserQuestion"]`, `"tools":["AskUserQuestion","Bash"]`, "tools [AskUserQuestion Bash]"},
			{"no tools", `"tools":["AskUserQuestion"]`, `"tools":[]`, "tools []"},
		} {
			m := hlModel{}
			st := m.apply([]byte(strings.Replace(lineInit, c.from, c.to, 1)), 0)
			if !strings.Contains(st.Fatal, c.fatal) {
				t.Errorf("%s: fatal %q", c.name, st.Fatal)
			}
		}
		m := hlModel{}
		st := m.apply([]byte(strings.Replace(lineInit, `"`+newestSupported()+`"`, `"99.0.0"`, 1)), 0)
		if st.Fatal != "" || warningKinds([]hlStep{st})[0] != "version" || !strings.HasPrefix(st.Warnings[0].Message, "Claude Code 99.0.0 is newer than the supported versions") {
			t.Errorf("version: %+v", st)
		}
		// later inits (each turn has one) aren't checked again
		if st := m.apply([]byte(strings.Replace(lineInit, `"apiKeySource":"none"`, `"apiKeySource":"x"`, 1)), 0); st.Fatal != "" {
			t.Errorf("second init: %+v", st)
		}
	})

	t.Run("an unknown type or subtype warns once per kind, and the stream goes on", func(t *testing.T) {
		m := hlModel{}
		steps := applyAll(&m, `{"type":"mystery"}`, `{"type":"mystery"}`, `{"type":"system","subtype":"brand_new"}`, lineInit)
		if k := warningKinds(steps); !slices.Equal(k, []string{"unknown_event", "unknown_event"}) {
			t.Errorf("warnings %v", k)
		}
		if !strings.Contains(steps[2].Warnings[0].Message, "system/brand_new") || !strings.Contains(steps[0].Log, "keys [type]") {
			t.Errorf("%+v", steps)
		}
		if m.Status != "working" {
			t.Errorf("status %s", m.Status)
		}
	})

	t.Run("unreadable lines warn, three in a row escalate, then it's quiet until a good line", func(t *testing.T) {
		m := hlModel{}
		steps := applyAll(&m, "not json", `[1]`, `{"type":"assistant"}`, "again", lineHook, "once more")
		if k := warningKinds(steps); !slices.Equal(k, []string{"unreadable", "unreadable", "unreadable", "stream_broken", "unreadable"}) {
			t.Errorf("warnings %v", k)
		}
		if !strings.Contains(steps[2].Warnings[0].Message, "assistant event without message") || strings.Contains(steps[0].Log, "not json") {
			t.Errorf("%+v", steps[:3])
		}
	})

	t.Run("a can_use_tool over stdio goes to the supervisor", func(t *testing.T) {
		m := hlModel{}
		st := m.apply([]byte(lineCanUse), 0)
		if cu := st.CanUse; cu == nil || cu.RequestID != "c1" || cu.Tool != "AskUserQuestion" || cu.ToolUseID != "toolu_2" || cu.Input == nil ||
			st.Reply != nil || warningKinds([]hlStep{st})[0] != "permission_route" {
			t.Errorf("%+v", st)
		}
		st = m.apply([]byte(`{"type":"control_request","request_id":"c2","request":{"subtype":"mcp_message"}}`), 0)
		reply, _ := json.Marshal(st.Reply)
		if !strings.Contains(string(reply), `"subtype":"error"`) || !strings.Contains(string(reply), `"request_id":"c2"`) {
			t.Errorf("%s", reply)
		}
	})

	t.Run("an AskUserQuestion in the stream is reported (to check it reaches the Desk)", func(t *testing.T) {
		m := hlModel{}
		st := m.apply([]byte(`{"type":"assistant","message":{"model":"m","content":[{"type":"text","text":"let me ask"},{"type":"tool_use","id":"toolu_9","name":"AskUserQuestion","input":{}}]}}`), 0)
		if st.Ask != "toolu_9" {
			t.Errorf("%+v", st)
		}
	})

	t.Run("an init must list the bridge's tools and have yoicks connected", func(t *testing.T) {
		tools := headlessTools(true)
		good := strings.Replace(strings.Replace(lineInit, `"tools":["AskUserQuestion"]`, `"tools":["mcp__yoicks__overview","mcp__yoicks__agent_get","mcp__yoicks__agent_read","mcp__yoicks__agent_prompt","mcp__yoicks__agent_start","mcp__yoicks__worktree_remove","mcp__yoicks__todo","mcp__yoicks__schedule","mcp__yoicks__page","mcp__yoicks__search","AskUserQuestion"]`, 1),
			`"mcp_servers":[]`, `"mcp_servers":[{"name":"yoicks","source":"dynamic","status":"connected"}]`, 1)
		for line, fatal := range map[string]string{
			good: "",
			strings.Replace(good, `"status":"connected"`, `"status":"failed"`, 1): "isn't connected",
			strings.Replace(good, `"mcp__yoicks__overview",`, ``, 1):              "tools",
			lineInit: "tools",
		} {
			m := hlModel{expectTools: tools, expectMCP: true}
			if st := m.apply([]byte(line), 0); !strings.Contains(st.Fatal, fatal) || fatal == "" && st.Fatal != "" {
				t.Errorf("%s: fatal %q", line, st.Fatal)
			}
		}
	})

	t.Run("a Desk's own tools: exactly them at first, and none more later", func(t *testing.T) {
		init := func(tools string) []byte {
			return []byte(strings.Replace(lineInit, `"tools":["AskUserQuestion"]`, `"tools":[`+tools+`]`, 1))
		}
		for first, fatal := range map[string]string{`"mcp__shell__run","Read"`: "", `"Read"`: "tools [Read], not", `"mcp__shell__run","Read","Bash"`: "tools [mcp__shell__run Read Bash]", `"AskUserQuestion"`: "tools", `"mcp__shell__run","Write"`: "tools [mcp__shell__run Write], not"} {
			m := hlModel{expectTools: []string{"Read", "mcp__shell__run"}, ownTools: true}
			if st := m.apply(init(first), 0); !strings.Contains(st.Fatal, fatal) || fatal == "" && st.Fatal != "" {
				t.Errorf("first %s: fatal %q", first, st.Fatal)
			}
		}
		m := hlModel{expectTools: []string{"Read", "mcp__shell__run"}, ownTools: true}
		m.apply(init(`"mcp__shell__run","Read"`), 0)
		if st := m.apply(init(`"Read"`), 0); st.Fatal != "" { // its server went: nothing it may not use
			t.Errorf("one fewer: %q", st.Fatal)
		}
		if st := m.apply(init(`"mcp__shell__run","Read","mcp__shell__rm"`), 0); !strings.Contains(st.Fatal, `"mcp__shell__rm" isn't one of`) {
			t.Errorf("one more: %q", st.Fatal)
		}
	})

	t.Run("a command's session says it is on the subscription, before its init", func(t *testing.T) {
		answer := func(account string) string {
			return `{"type":"control_response","response":{"subtype":"success","request_id":"` + initRequest + `","response":{"models":[],"account":` + account + `}}}`
		}
		const plan = `{"subscriptionType":"Claude Max","apiProvider":"firstParty"}`
		for name, c := range map[string]struct {
			lines []string
			fatal string // the last line's
		}{
			"it does":      {[]string{answer(plan), lineInit}, ""},
			"a token":      {[]string{answer(`{"tokenSource":"ANTHROPIC_AUTH_TOKEN","apiProvider":"firstParty"}`)}, notSubscribed},
			"a cloud":      {[]string{answer(`{"subscriptionType":"Claude Max","apiProvider":"bedrock"}`)}, notSubscribed},
			"no account":   {[]string{answer(`null`)}, notSubscribed},
			"an error":     {[]string{`{"type":"control_response","response":{"subtype":"error","request_id":"` + initRequest + `","error":"no"}}`}, notSubscribed},
			"no answer":    {[]string{lineInit}, notSubscribed},
			"another's":    {[]string{strings.Replace(answer(plan), initRequest, usageRequest, 1), lineInit}, notSubscribed},
			"no init read": {[]string{answer(plan), `{"type":"assistant","message":{"role":"assistant","model":"m","content":[]}}`}, "before an init"},
		} {
			m, last := hlModel{checkAccount: true}, hlStep{}
			for _, l := range c.lines {
				last = m.apply([]byte(l), 0)
			}
			if !strings.Contains(last.Fatal, c.fatal) || c.fatal == "" && last.Fatal != "" {
				t.Errorf("%s: fatal %q", name, last.Fatal)
			}
			m = hlModel{} // any other Desk: as it was
			for _, l := range c.lines {
				if st := m.apply([]byte(l), 0); st.Fatal != "" {
					t.Errorf("%s, an ordinary Desk: fatal %q", name, st.Fatal)
				}
			}
		}
	})

	t.Run("a control_response names the request it answers", func(t *testing.T) {
		m := hlModel{}
		if st := m.apply([]byte(lineIntAck), 0); st.Acked != "yoicks-interrupt-1" || st.AckError != "" {
			t.Errorf("%+v", st)
		}
		// set_model's refusal, as 2.1.322 answers an unknown model
		if st := m.apply([]byte(`{"type":"control_response","response":{"subtype":"error","request_id":"yoicks-model-2","error":"Model 'x' not found","error_code":"not_found","model":"claude-haiku-5-5"}}`), 0); st.Acked != "yoicks-model-2" || st.AckError != "Model 'x' not found" {
			t.Errorf("%+v", st)
		}
	})

	t.Run("the initialize answer lists the models fit for --model", func(t *testing.T) {
		m := hlModel{}
		models := `"models":[{"value":"default","resolvedModel":"claude-opus-5-5","displayName":"Default (recommended)","description":"Opus 5.5 · Best for everyday, complex tasks","supportsEffort":true},` +
			`{"value":"--dangerously-skip-permissions","displayName":"x"},{"value":"claude-haiku-4-5-20251001","resolvedModel":"claude-haiku-4-5-20251001","displayName":"Haiku 4.5","description":"Fastest"}]`
		m.apply([]byte(`{"type":"control_response","response":{"subtype":"success","request_id":"other","response":{`+models+`}}}`), 0)
		if m.models != nil {
			t.Errorf("another answer: %+v", m.models)
		}
		m.apply([]byte(`{"type":"control_response","response":{"subtype":"success","request_id":"yoicks-init","response":{"commands":[],`+models+`,"account":{"email":"someone@example.com"}}}}`), 0)
		want := []model.HeadlessModel{{Value: "claude-opus-5-5", DisplayName: "Opus 5.5", Description: "Opus 5.5 · Best for everyday, complex tasks", ResolvedModel: "claude-opus-5-5"},
			{Value: "claude-haiku-4-5-20251001", DisplayName: "Haiku 4.5", Description: "Fastest", ResolvedModel: "claude-haiku-4-5-20251001"}}
		if !slices.Equal(m.models, want) {
			t.Errorf("models %+v", m.models)
		}
		// with an entry for the default's model, the default adds nothing
		opus := `{"value":"opus","resolvedModel":"claude-opus-5-5","displayName":"Opus","description":"Opus 5.5 · Best for everyday, complex tasks"}`
		m.apply([]byte(`{"type":"control_response","response":{"subtype":"success","request_id":"yoicks-init","response":{`+strings.Replace(models, `[`, `[`+opus+`,`, 1)+`}}}`), 0)
		if want := append([]model.HeadlessModel{{Value: "opus", DisplayName: "Opus", Description: "Opus 5.5 · Best for everyday, complex tasks", ResolvedModel: "claude-opus-5-5"}}, want[1]); !slices.Equal(m.models, want) {
			t.Errorf("with opus: %+v", m.models)
		}
	})

	t.Run("the model in effect comes from Claude Code's answers and inits", func(t *testing.T) {
		m := hlModel{}
		active := func(line, want string) {
			t.Helper()
			m.apply([]byte(line), 0)
			if m.active != want {
				t.Errorf("%s: active %q, want %q", line, m.active, want)
			}
		}
		active(`{"type":"control_response","response":{"subtype":"success","request_id":"yoicks-settings","response":{"effective":{},"sources":[],"applied":{"model":"claude-fable-5-2","effort":"medium"}}}}`, "claude-fable-5-2")
		active(`{"type":"assistant","message":{"model":"<synthetic>","content":[{"type":"text","text":"You've reached your Fable limit."}]}}`, "claude-fable-5-2")
		active(`{"type":"control_response","response":{"subtype":"error","request_id":"yoicks-model-1","error":"Model 'x' not found","model":"claude-fable-5-2"}}`, "claude-fable-5-2")
		active(`{"type":"control_response","response":{"subtype":"success","request_id":"yoicks-model-2","response":{"model":"claude-opus-5-5"}}}`, "claude-opus-5-5")
		active(lineInit, "claude-haiku-5-5")
	})

	t.Run("a yoicks tool's result is reported with its tool_use, an error's first line with it (or that it has none)", func(t *testing.T) {
		m := hlModel{}
		use := `{"type":"assistant","message":{"model":"m","content":[{"type":"tool_use","id":"toolu_y1","name":"mcp__yoicks__overview","input":{}},` +
			`{"type":"tool_use","id":"toolu_y2","name":"mcp__yoicks__agent_get","input":{}},{"type":"tool_use","id":"toolu_y3","name":"mcp__yoicks__agent_read","input":{}},` +
			`{"type":"tool_use","id":"toolu_b1","name":"Bash","input":{}}]}}`
		results := `{"type":"user","message":{"role":"user","content":[` +
			`{"type":"tool_result","tool_use_id":"toolu_y1","is_error":true,"content":"<tool_use_error>Error calling tool (overview): HTTP 401\nmore</tool_use_error>"},` +
			`{"type":"tool_result","tool_use_id":"toolu_y2","content":[{"type":"text","text":"{}"}]},` +
			`{"type":"tool_result","tool_use_id":"toolu_y3","is_error":true,"content":"  \n"},` +
			`{"type":"tool_result","tool_use_id":"toolu_b1","is_error":true,"content":"no"}]}}`
		steps := applyAll(&m, lineInit, use, results, results)
		want := []hlToolResult{{ID: "toolu_y1", Tool: "overview", IsError: true, Error: "Error calling tool (overview): HTTP 401"},
			{ID: "toolu_y2", Tool: "agent_get"}, {ID: "toolu_y3", Tool: "agent_read", IsError: true, Error: "no error text"}}
		if !slices.Equal(steps[2].Results, want) || len(steps[3].Results) != 0 || len(m.yoicksUses) != 0 {
			t.Errorf("results %+v, then %+v; left %v", steps[2].Results, steps[3].Results, m.yoicksUses)
		}
	})
}

// The results of turns that failed, as 2.1.357 sent them (its real binary on a loopback fake API; scrubbed, each cut to
// what tells it): a failed API request's subtype is success.
// What a failed turn's words lose before they are shown, logged and sent out: each word that may hold a credential, and
// all from a secret's name on.
func TestHideSecrets(t *testing.T) {
	for in, want := range map[string]string{
		"401 bad token sk-ant-oat01-Ab_c-9 given":                             "401 bad token [hidden] given",
		"bad credential=sk-abcdefghijklmnopqrstuvwxyzabcdef given":            "bad [hidden] given",
		"bad eyJhbGciOiJI.eyJzdWIiOiJt.c2ln given":                            "bad [hidden] given",
		"refused AbCdEfGhIjKlMnOp/qRsTuVwXyZ0123456789+/abc= given":           "refused [hidden] given",
		"refused 0123456789abcdef/eyJhbGciOiJI+abcdefghijk given":             "refused [hidden] given",
		"401 for Authorization: Bearer 0123456789abcdef":                      "401 for [hidden]",
		`401 for {"authorization": "Digest a, b=\"c\""} given`:                "401 for [hidden]",
		`bad {"error":"config {\"password\":\"hunter2\"}"}`:                   `bad {"error":"config [hidden]`,
		`Cookie: session="secret"; b=c`:                                       "[hidden]",
		`refused {"cookie":"a=b@c; sid=x"}`:                                   "refused [hidden]",
		`its "password" : "correct horse battery staple"`:                     "its [hidden]",
		"refused password=a:b@c given":                                        "refused [hidden]",
		"GET /cb?access_token=abc&n=1 refused":                                "GET [hidden]",
		"refused Bearer abcdefghijkl, then bearer ab.c1":                      "refused Bearer [hidden] then bearer [hidden]",
		"its proxy_authentication_scheme=Bearer abcdefghijkl given":           "its proxy_authentication_scheme=Bearer [hidden] given",
		"refused Basic djpw":                                                  "refused Basic [hidden]",
		"your proxy http://me:p@s's/w@proxy.example, or me:pw@proxy.example;": "your proxy [hidden] or [hidden]",
		"your proxy http://me:monkey=1@proxy.example refused":                 "your proxy [hidden]",
		`{"error":"refused\nBasic djpw"} given`:                               `{"error":"refused\nBasic [hidden] given`,
		`{"error":"refused\tsk-abcdefghijkl"} given`:                          "[hidden] given",
		// what is no secret stays
		"Failed to authenticate: OAuth token revoked. Log in again.":                              "",
		"Invalid bearer token; Bearer authentication, your Basic plan":                            "",
		"max_tokens: 64000 is over; raise CLAUDE_STREAM_FIRST_BYTE_TIMEOUT_MS, task-notification": "",
		"404 from https://gateway.example.com/anthropic/v1/messages for haiku5":                   "",
		"ask me@example.com": "",
	} {
		if want == "" {
			want = in
		}
		if got := hideSecrets(in); got != want {
			t.Errorf("%q: %q, want %q", in, got, want)
		}
	}
}

func TestHeadlessTurnFailed(t *testing.T) {
	long := strings.Repeat("x ", 300)
	for _, c := range []struct{ name, result, want string }{
		{"a login rejected", `"subtype":"success","is_error":true,"terminal_reason":"api_error","api_error_status":401,"result":"Failed to authenticate. API Error: 401 OAuth token has expired. Please obtain a new token or refresh your existing token."`,
			"Failed to authenticate. API Error: 401 OAuth token has expired. Please obtain a new token or refresh your existing token."},
		{"no login", `"subtype":"success","is_error":true,"terminal_reason":"api_error","api_error_status":null,"api_error":"no_credential","result":"Not logged in · Please run /login"`,
			"Not logged in · Please run /login"},
		{"a usage limit", `"subtype":"success","is_error":true,"terminal_reason":"api_error","api_error_status":429,"api_error":"usage_limit_reached","result":"You've hit your 5-hour limit · resets 12pm (Asia/Tokyo)"`,
			"You've hit your 5-hour limit · resets 12pm (Asia/Tokyo)"},
		{"an overload", `"subtype":"success","is_error":true,"terminal_reason":"api_error","api_error_status":529,"result":"API Error: 529 Overloaded. This is a server-side issue, usually temporary — try again in a moment."`,
			"API Error: 529 Overloaded. This is a server-side issue, usually temporary — try again in a moment."},
		{"max turns", `"subtype":"error_max_turns","is_error":true,"terminal_reason":"max_turns","errors":["Reached maximum number of turns (1)"]`,
			"Reached maximum number of turns (1)"},
		{"an error during the execution", `"subtype":"error_during_execution","is_error":true,"errors":["[ede_diagnostic] result_type=user last_content_type=n/a stop_reason=null","Error: boom"]`, "Error: boom"},
		{"only a diagnostic", `"subtype":"error_during_execution","is_error":true,"errors":["[ede_diagnostic] result_type=user"]`, "error_during_execution"},
		{"no words", `"subtype":"success","is_error":true,"terminal_reason":"api_error","result":""`, "api_error"},
		{"words of control characters only", `"subtype":"success","is_error":true,"terminal_reason":"api_error","result":"\u0000\ufeff"`, "api_error"},
		{"nothing at all", `"subtype":"success","is_error":true`, "no reason given"},
		{"several lines", `"subtype":"success","is_error":true,"result":"API Error: it can't help with this.\n\nLearn more: https://www.anthropic.com/legal/aup"`,
			"API Error: it can't help with this. Learn more: https://www.anthropic.com/legal/aup"},
		{"long words", `"subtype":"success","is_error":true,"result":"` + long + `"`, long[:199] + "…"},
		{"a secret on the next line", `"subtype":"success","is_error":true,"result":"password:\n  hunter2"`, "[hidden]"},
		{"one whose name is in bold", `"subtype":"success","is_error":true,"result":"\u001b[1mpassword\u001b[0m: hunter2"`, "[hidden]"},
		{"one after another", `"subtype":"success","is_error":true,"result":"bad Bearer\u0085abcdefghijkl"`, "bad Bearer [hidden]"},
		{"one after an odd space", `"subtype":"success","is_error":true,"result":"bad Bearer\u00a0abcdefghijkl\u00a0expired"`, "bad Bearer [hidden] expired"},
		{"a secret in the reason", `"subtype":"success","is_error":true,"terminal_reason":"bad sk-ant-oat01-Ab_c-9","result":""`, "bad [hidden]"},
	} {
		m := hlModel{}
		steps := applyAll(&m, lineInit, lineAssistant, `{"type":"result",`+c.result+`}`)
		if w := steps[2].Warnings; m.Status != "failed" || m.CompletionSeq != 0 || len(w) != 1 || w[0] != (hlWarning{"turn_failed", "its last turn failed: " + c.want}) {
			t.Errorf("%s: %s, seq %d, %+v", c.name, m.Status, m.CompletionSeq, w)
		}
		if applyAll(&m, lineInit, lineAssistant, lineResult); m.Status != "done" || m.CompletionSeq != 1 {
			t.Errorf("%s: the next turn: %s, seq %d", c.name, m.Status, m.CompletionSeq)
		}
	}
	// what is no failed turn: an interrupt's end, a local command's, a turn that went on past a tool's error, and a
	// session that couldn't start (no init: its child ends right after, which says so)
	toolError := `{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t1","is_error":true,"content":"File does not exist."}]}}`
	for _, c := range []struct {
		name, status string
		ends         bool
		lines        []string
	}{
		{"an interrupt", "idle", true, []string{lineInit, lineAssistant, lineAborted}},
		{"a compaction that failed", "idle", false, []string{lineCompacting, lineCompactBad, lineInit, lineSynthetic, lineCompactEnd}},
		{"a tool's error", "done", true, []string{lineInit, lineAssistant, toolError, lineAssistant, lineResult}},
		{"no session to resume", "idle", false, []string{`{"type":"result","subtype":"error_during_execution","is_error":true,"num_turns":0,"errors":["No conversation found with session ID: 0"]}`}},
	} {
		m := hlModel{Status: "idle"}
		steps := applyAll(&m, c.lines...)
		if k := warningKinds(steps); m.Status != c.status || len(k) != 0 {
			t.Errorf("%s: %s, warnings %v", c.name, m.Status, k)
		}
		if end := steps[len(steps)-1].TurnEnd; end != c.ends { // (an earlier failure's line goes with it)
			t.Errorf("%s: a turn's end: %v", c.name, end)
		}
	}
}
