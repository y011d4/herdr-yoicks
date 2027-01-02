package app

// A headless orchestrator's stream (claude -p --output-format stream-json, measured on
// Claude Code 2.1.322): each stdout line → its status, completion count, usage and the
// warnings it raises. Pure (no I/O): headless_child.go feeds it the lines and acts on what
// apply reports (a reply to write, a failed init to stop on).

import (
	"encoding/json"
	"fmt"
	"maps"
	"math"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/activity"
	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/internal/transcript"
)

// knownEvents is the stream's event types (Claude Code 2.1.322 and the Agent SDK's list),
// each with its known subtypes; nil = any subtype. Seen on 2.1.332 and read by nothing:
// commands_changed (the whole slash-command list, at the start and as skills come and go) and
// informational (a notice line, a hook that gave no verdict, say); on 2.1.357, model_refusal_fallback and
// model_refusal_no_fallback (the model's safeguards stopped a reply: another model takes the turn over, or none does, and
// the result is an error).
var knownEvents = map[string][]string{
	"system": {"init", "hook_started", "hook_progress", "hook_response", "thinking_tokens", "api_retry",
		"compact_boundary", "status", "local_command_output", "files_persisted", "task_started", "task_progress", "task_notification",
		"commands_changed", "informational", "model_refusal_fallback", "model_refusal_no_fallback"},
	"result":    {"success", "error_during_execution", "error_max_turns", "error_max_budget_usd", "error_max_structured_output_retries"},
	"assistant": nil, "user": nil, "rate_limit_event": nil, "tool_progress": nil, "stream_event": nil,
	"control_request": nil, "control_response": nil, "control_cancel_request": nil, "keep_alive": nil,
	"auth_status": nil, "tool_use_summary": nil, "prompt_suggestion": nil,
	// a message written with a uuid, as Claude Code goes through it (2.1.332): queued, started (its turn, or taken in at
	// a tool boundary), then completed, or cancelled (an interrupt overtook it: started first)
	"command_lifecycle": nil,
}

// actionsFor is what the Desk offers for a kind of warning: never nil (the web reads it as an array).
func actionsFor(kind string) []string {
	if a := warningActions[kind]; a != nil {
		return a
	}
	return []string{}
}

// warningActions is what the Desk offers for each kind of warning (none for the rest).
var warningActions = map[string][]string{
	"silent": {"interrupt", "clear"}, "permission_route": {"interrupt"}, "stream_broken": {"clear"},
	"restart_limit": {"clear"}, "panic": {"clear"}, "question_route": {"interrupt"}, "mcp_call": {"clear"},
}

// maxCompactions is how many of its compactions a session keeps (HeadlessView's Compactions): older ones' dividers say no figures.
const maxCompactions = 20

// hlModel is what a headless child's stream has said so far.
type hlModel struct {
	// as the State has it, but for "failed": its last turn ended in an error and its child runs on, which the State shows
	// as error (view). "error" here is one that doesn't run: no wake-up reaches it, and it doesn't start with the bridge.
	Status        string
	CompletionSeq int64
	Usage         *model.HeadlessUsage
	// what its session's compactions did to its context (HeadlessView's), saved with the session
	Compactions   []model.HeadlessCompaction
	expectTools   []string              // the exact tools its init must report (nil: AskUserQuestion)
	expectMCP     bool                  // and the yoicks MCP server connected
	ownTools      bool                  // they are the Desk's own (desk.json's tools): each init is checked for one more
	anyBilling    bool                  // it may bill a key (desk.json's billing "any"): apiKeySource isn't checked
	checkAccount  bool                  // a command of its own runs it, billing not "any": its answer to initRequest must name the subscription
	subscribed    bool                  // and that answer did
	inited        bool                  // this child's first init was checked
	model         string                // the model of the last assistant message
	ctxTokens     float64               // its context: input + cache tokens
	unreadableRun int                   // lines in a row that couldn't be read
	unknown       map[string]bool       // event kinds already warned about this session
	yoicksUses    map[string]string     // the yoicks tool_use ids awaiting their result → the tool
	check         *model.ClaudeCheck    // the last claude check (the version warning tells it)
	version       string                // the Claude Code version it last reported (the version warning's)
	models        []model.HeadlessModel // the models Claude Code offers (its answer to initRequest)
	// the model in effect, Claude Code's id: get_settings' answer at the start, set_model's, each
	// turn's init. A resumed session keeps the model it last ran on, whatever the default says.
	active    string
	compact   *model.HeadlessCompact // its last compaction, until the next turn ends
	preTokens float64                // the context that compaction began with (compact_boundary's)
	// the context a compaction left (contextRequest): the latest request, until its answer (an older one's
	// is ignored), the compaction that asked it, and how many contexts the results had reported then
	nContext, measured, askedAt int
	contextAsk                  string
	askedFor                    *model.HeadlessCompact
	askedID                     string // the boundary that asked it: its uuid, the transcript line's
	// the next compaction is its own (headlessRunner.autoCompact): its record says so; and the one that asked its context was
	autoNext, askedAuto bool
	answered            bool // the turn has said something or used a tool (its thinking is neither)
}

// initRequest is the request_id of the initialize control request each child gets at its start:
// its answer lists the models Claude Code offers this account (and the account's email: only
// the models are read).
const initRequest = "yoicks-init"

// notSubscribed stops a Desk whose command runs its session on something else than `auth status` said.
const notSubscribed = "its command doesn't run Claude Code on a Claude subscription, and its desk.json has no \"billing\": \"any\"; stopped"

// settingsRequest is the get_settings control request each child gets at its start: its answer's
// applied.model is the model in effect, known before any turn.
const settingsRequest = "yoicks-settings"

// usageRequest is the get_usage control request each child gets at its start and at each turn's end: its
// answer is every limit as the claude.ai usage endpoint has it, with rate_limits.model_scoped, the account's
// per-model weekly limits (Fable's), which the stream's rate_limit_event has only in answers from that model
// (checked on 2.1.322). skip_behaviors: no scan of the local transcripts, which only /usage's dialog needs.
const usageRequest = "yoicks-usage"

var usageAsk = map[string]any{"type": "control_request", "request_id": usageRequest, "request": map[string]any{"subtype": "get_usage", "skip_behaviors": true}}

// contextRequest begins the request_id of the get_context_usage control request each compaction's
// boundary brings: its answer is the context left (totalTokens of maxTokens). compact_boundary's
// post_tokens is only the summary, without the system prompt and the tools (measured on 2.1.322:
// 3059 of an 11645 total).
const contextRequest = "yoicks-context"

// modelRe is a model value fit for --model: one of Claude Code's aliases or ids (opus,
// claude-opus-4-8, opus[1m]), never a flag.
var modelRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:\[\]-]{0,99}$`)

type hlWarning struct{ Kind, Message string }

// hlStep is what one line asks of the supervisor.
type hlStep struct {
	Warnings []hlWarning
	Fatal    string // the init check failed: stop the child (status error)
	Init     string // the first init's log line
	Reply    any    // a control_response to write back
	Acked    string // the request_id a control_response answered
	AckError string // its error, when it is one
	Log      string // a line for bridge.log (keys and kinds only, never content)
	Ask      string // the tool_use id of an AskUserQuestion it asked
	CanUse   *hlCanUse
	Results  []hlToolResult // the yoicks tools' results it carries
	Ended    []string       // the tool_use ids of every tool_result it carries
	Command  *hlCommand     // a command_lifecycle: what Claude Code did with a message written with a uuid
	Persist  bool           // the model's saved part changed (Compactions): save it
	TurnEnd  bool           // a turn ended, well or not (no local command, as /compact)
	// what its message says of its workers (activity.Reports), for its Desk's activity log
	Reports []activity.Event
}

// hlToolResult is a yoicks tool's result in the stream: its tool_use id, the tool, whether it
// is an error, and then the first line of its text.
type hlToolResult struct {
	ID, Tool string
	IsError  bool
	Error    string
}

// hlCommand is a command_lifecycle event: the uuid a message was written with, and its state.
type hlCommand struct{ ID, State string }

// hlCanUse is a permission request over stdio (can_use_tool), which the supervisor answers.
type hlCanUse struct {
	RequestID any
	Tool      string
	ToolUseID string
	Input     map[string]any
}

// apply reads one stdout line. now is ms.
func (m *hlModel) apply(line []byte, now int64) (st hlStep) {
	var ev map[string]any
	if json.Unmarshal(line, &ev) != nil || ev == nil {
		return m.unreadable(fmt.Sprintf("a line that isn't a JSON object (%d bytes)", len(line)))
	}
	typ, _ := ev["type"].(string)
	sub, _ := ev["subtype"].(string)
	kind := typ
	if sub != "" {
		kind += "/" + sub
	}
	if subs, known := knownEvents[typ]; !known || subs != nil && !slices.Contains(subs, sub) {
		m.unreadableRun = 0
		if m.unknown == nil {
			m.unknown = map[string]bool{}
		}
		if !m.unknown[kind] {
			m.unknown[kind] = true
			st.Warnings = []hlWarning{{"unknown_event", "Claude Code sent an event yoicks doesn't know (" + kind + "); it keeps running"}}
			st.Log = fmt.Sprintf("unknown event %s, keys %v", kind, slices.Sorted(maps.Keys(ev)))
		}
		return st
	}
	if f := missingField(typ, sub, ev); f != "" {
		return m.unreadable("a " + kind + " event without " + f)
	}
	m.unreadableRun = 0
	switch typ {
	case "system":
		res, _ := ev["compact_result"].(string)
		switch {
		case sub == "init":
			if model, _ := ev["model"].(string); model != "" {
				m.active = model
			}
			m.Status, m.answered = "working", false                        // init opens every turn
			if m.ownTools && ev["permissionMode"] == "bypassPermissions" { // its command's doing: nothing would be asked, nor refused
				m.inited = true
				st.Fatal = "init: its command turns Claude Code's permissions off; stopped"
				return st
			}
			if !m.inited {
				m.inited = true
				return m.checkInit(ev)
			}
			if m.ownTools { // an MCP server of its command's may have added one since
				for _, t := range ev["tools"].([]any) {
					if s, _ := t.(string); !slices.Contains(m.expectTools, s) {
						st.Fatal = fmt.Sprintf("init: tool %q isn't one of %v; stopped", s, m.expectTools)
					}
				}
			}
		// a compaction (2.1.322): status compacting; then status null with compact_result (success, or
		// failed with compact_error); on success compact_boundary, whose context Claude Code is asked for
		case sub == "status" && ev["status"] == "compacting":
			m.compact = &model.HeadlessCompact{State: "running", From: m.contextPct()}
		case sub == "status" && res != "":
			if m.compact == nil {
				m.compact = &model.HeadlessCompact{From: m.contextPct()}
			}
			m.compact.State = "done"
			if res != "success" {
				m.compact.State = "failed"
				m.autoNext = false // no boundary comes
				msg, _ := ev["compact_error"].(string)
				m.compact.Error, _ = model.TruncateUnits(model.FirstNonEmpty(msg, res), 200)
			}
		case sub == "compact_boundary":
			meta, _ := ev["compact_metadata"].(map[string]any)
			m.preTokens = num(meta["pre_tokens"])
			m.ctxTokens = 0 // the context before it: the result after it must not report that one
			m.nContext++
			m.contextAsk, m.askedAt, m.askedFor = fmt.Sprintf("%s-%d", contextRequest, m.nContext), m.measured, m.compact
			m.askedID, _ = ev["uuid"].(string)
			m.askedAuto, m.autoNext = m.autoNext, false
			st.Reply = map[string]any{"type": "control_request", "request_id": m.contextAsk, "request": map[string]any{"subtype": "get_context_usage"}}
		}
	case "assistant":
		if !m.inited && (m.ownTools || m.checkAccount) { // its init, which is what is checked, couldn't be read
			st.Fatal = "a reply before an init that could be checked; stopped"
			return st
		}
		msg := ev["message"].(map[string]any)
		m.model, _ = msg["model"].(string)
		if u, ok := msg["usage"].(map[string]any); ok {
			m.ctxTokens = num(u["input_tokens"]) + num(u["cache_creation_input_tokens"]) + num(u["cache_read_input_tokens"])
		}
		content, _ := msg["content"].([]any)
		for _, b := range content {
			b, _ := b.(map[string]any)
			name, _ := b["name"].(string)
			id, _ := b["id"].(string)
			m.answered = m.answered || b["type"] != "thinking" && b["type"] != "redacted_thinking"
			switch {
			case b["type"] == "text":
				text, _ := b["text"].(string)
				st.Reports = append(st.Reports, activity.Reports(text)...)
			case b["type"] == "thinking":
				if sig, _ := b["signature"].(string); transcript.Narration(sig) { // said to the user: the chat shows it as its posts
					m.answered = true
					text, _ := b["thinking"].(string)
					st.Reports = append(st.Reports, activity.Reports(text)...)
				}
			case b["type"] != "tool_use":
			case name == "AskUserQuestion":
				st.Ask = id
			case strings.HasPrefix(name, "mcp__yoicks__") && id != "":
				if m.yoicksUses == nil {
					m.yoicksUses = map[string]string{}
				}
				m.yoicksUses[id] = strings.TrimPrefix(name, "mcp__yoicks__")
			}
		}
	case "user":
		content, _ := ev["message"].(map[string]any)["content"].([]any)
		for _, b := range content {
			b, _ := b.(map[string]any)
			id, _ := b["tool_use_id"].(string)
			if b["type"] != "tool_result" {
				continue
			}
			st.Ended = append(st.Ended, id)
			tool, ours := m.yoicksUses[id]
			if !ours {
				continue
			}
			delete(m.yoicksUses, id)
			res := hlToolResult{ID: id, Tool: tool, IsError: b["is_error"] == true}
			if res.IsError {
				text := strings.NewReplacer("<tool_use_error>", "", "</tool_use_error>", "").Replace(transcript.ToolResultText(b["content"]))
				first, _, _ := strings.Cut(strings.TrimSpace(text), "\n")
				res.Error, _ = model.TruncateUnits(model.FirstNonEmpty(strings.TrimSpace(first), "no error text"), 200)
			}
			st.Results = append(st.Results, res)
		}
	case "result":
		reason, _ := ev["terminal_reason"].(string)
		cmd, _ := ev["local_command"].(string)
		why := failure(ev)
		m.answered = false // the next message may begin before its turn's init is read
		switch {
		case cmd != "":
			m.Status = "idle"  // a local command (/compact): no turn, no completion to report
			m.autoNext = false // its compaction, if any, has had its boundary by now
		case strings.HasPrefix(reason, "aborted"):
			m.Status = "idle" // interrupted: no completion to report
		case why != "" && !m.inited: // its session couldn't start: no turn's end, and its child's comes next (exited)
		case why != "":
			m.Status = "failed"
			st.Warnings = []hlWarning{{"turn_failed", "its last turn failed: " + why}}
		default:
			m.Status = "done"
			m.CompletionSeq++
		}
		if cmd == "" {
			m.compact = nil // a turn ended: the compaction before it, or in it, has been shown
			st.Reply, st.TurnEnd = usageAsk, m.inited
		}
		usage, _ := ev["modelUsage"].(map[string]any)
		mu, _ := usage[m.model].(map[string]any)
		if len(usage) == 1 {
			for _, v := range usage {
				mu, _ = v.(map[string]any)
			}
		}
		if window := num(mu["contextWindow"]); window > 0 && m.ctxTokens > 0 {
			m.usage().ContextPct = pctOf(m.ctxTokens, window)
			m.measured++
		}
	case "command_lifecycle":
		st.Command = &hlCommand{ev["command_uuid"].(string), ev["state"].(string)}
	case "rate_limit_event":
		windows, _ := ev["rate_limit_info"].(map[string]any)["unifiedWindows"].(map[string]any)
		read := func(name string) *model.UsageWindow {
			w, ok := windows[name].(map[string]any)
			if !ok {
				return nil
			}
			return &model.UsageWindow{Utilization: num(w["utilization"]), ResetsAt: int64(num(w["resetsAt"])) * 1000}
		}
		u := m.usage()
		u.FiveHour, u.SevenDay, u.At = read("five_hour"), read("seven_day"), now
	case "control_request":
		id := ev["request_id"]
		req := ev["request"].(map[string]any)
		if req["subtype"] == "can_use_tool" {
			// the permission tool is the documented route; this one is answered as it would be
			cu := &hlCanUse{RequestID: id}
			cu.Tool, _ = req["tool_name"].(string)
			cu.ToolUseID, _ = req["tool_use_id"].(string)
			cu.Input, _ = req["input"].(map[string]any)
			st.CanUse = cu
			st.Warnings = []hlWarning{{"permission_route", "a permission request (" + cu.Tool + ") came over stdio instead of the permission tool"}}
			st.Log = "can_use_tool " + cu.Tool
		} else {
			st.Log = fmt.Sprintf("control_request %v: answered with an error", req["subtype"])
			st.Reply = controlResponse(id, map[string]any{"subtype": "error", "error": fmt.Sprintf("yoicks: unsupported control request %v", req["subtype"])})
		}
	case "control_response":
		resp := ev["response"].(map[string]any)
		st.Acked, _ = resp["request_id"].(string)
		if resp["subtype"] == "error" {
			st.AckError, _ = resp["error"].(string)
			st.AckError = model.FirstNonEmpty(st.AckError, "an error")
		}
		inner, _ := resp["response"].(map[string]any)
		if st.Acked == initRequest && m.checkAccount { // `auth status` was another run of its command
			acc, _ := inner["account"].(map[string]any)
			plan, _ := acc["subscriptionType"].(string)
			if m.subscribed = plan != "" && acc["apiProvider"] == "firstParty"; !m.subscribed {
				st.Fatal = notSubscribed
				return st
			}
		}
		applied, _ := inner["applied"].(map[string]any)
		for _, model := range []any{inner["model"], applied["model"]} { // set_model's answer, get_settings'
			if model, _ := model.(string); model != "" && st.AckError == "" {
				m.active = model
			}
		}
		// the context a compaction left: the context shown unless a result has reported a newer one since it was
		// asked (not ctxTokens, which a turn begun meanwhile has set), and that of the compaction on show if it
		// is the one that asked (a later one has a request of its own, or none: it failed)
		if total, window := num(inner["totalTokens"]), num(inner["maxTokens"]); st.Acked != "" && st.Acked == m.contextAsk && st.AckError == "" && total > 0 && window > 0 {
			m.contextAsk = ""
			if m.measured == m.askedAt {
				m.usage().ContextPct = pctOf(total, window)
			}
			if c := m.compact; c != nil && c == m.askedFor {
				c.To = pctOf(total, window)
				if m.preTokens > 0 {
					c.From = pctOf(m.preTokens, window)
				}
			}
			// and the chat's divider at its boundary, from then on (a reload, a restart)
			if m.askedID != "" {
				rec := model.HeadlessCompaction{ID: m.askedID, To: pctOf(total, window), Auto: m.askedAuto}
				if m.preTokens > 0 {
					rec.From = pctOf(m.preTokens, window)
				}
				m.Compactions = append(m.Compactions, rec)
				m.Compactions = m.Compactions[max(0, len(m.Compactions)-maxCompactions):]
				st.Persist = true
			}
		}
		rl, _ := inner["rate_limits"].(map[string]any)
		// a fresh reading of every limit; without model_scoped (an answer from Claude Code's cache) it changes nothing
		if list, ok := rl["model_scoped"].([]any); ok && st.Acked == usageRequest {
			window := func(w map[string]any) *model.UsageWindow {
				used, ok := w["utilization"].(float64) // 0–100
				if !ok {
					return nil
				}
				out := &model.UsageWindow{Utilization: used / 100}
				if at, err := time.Parse(time.RFC3339, fmt.Sprint(w["resets_at"])); err == nil {
					out.ResetsAt = at.UnixMilli()
				}
				return out
			}
			u := m.usage()
			for k, w := range map[string]**model.UsageWindow{"five_hour": &u.FiveHour, "seven_day": &u.SevenDay} {
				// null keeps the stream's figure (the endpoint may lag it); a window past its reset drops out (view)
				got, _ := rl[k].(map[string]any)
				if fresh := window(got); fresh != nil {
					*w = fresh
				}
			}
			u.Scoped, u.At = []model.ScopedWindow{}, now
			for _, it := range list {
				it, _ := it.(map[string]any)
				if name, _ := it["display_name"].(string); name != "" {
					if w := window(it); w != nil {
						u.Scoped = append(u.Scoped, model.ScopedWindow{Name: name, UsageWindow: *w})
					}
				}
			}
		}
		if list, ok := inner["models"].([]any); ok && st.Acked == initRequest {
			m.models = nil
			var def *model.HeadlessModel
			for _, it := range list {
				it, _ := it.(map[string]any)
				str := func(k string) string { s, _ := it[k].(string); return s }
				model := model.HeadlessModel{Value: str("value"), DisplayName: str("displayName"), Description: str("description"), ResolvedModel: str("resolvedModel")}
				switch {
				case model.Value == "default": // not offered as such: the Desk offers the models themselves
					def = &model
				case modelRe.MatchString(model.Value):
					m.models = append(m.models, model)
				}
			}
			// the default's model stays pickable when no other entry stands for it: as its own id,
			// named by its description's head ("Opus 5.5 · Best for …")
			if def != nil && modelRe.MatchString(def.ResolvedModel) &&
				!slices.ContainsFunc(m.models, func(x model.HeadlessModel) bool { return x.ResolvedModel == def.ResolvedModel }) {
				name, _, _ := strings.Cut(def.Description, " · ")
				m.models = append([]model.HeadlessModel{{Value: def.ResolvedModel, DisplayName: model.FirstNonEmpty(name, def.ResolvedModel), Description: def.Description, ResolvedModel: def.ResolvedModel}}, m.models...)
			}
		}
	}
	return st
}

// failure is why a result says its turn failed, in Claude Code's words on one line, at most 200 characters, no secret in
// them; "" for a turn that ended well. A failed API request (a login rejected, a usage limit, an overload) is a success by
// its subtype: is_error tells it, and its result is the words. Max turns and an error of its own are an error subtype with
// errors (2.1.357).
func failure(ev map[string]any) string {
	sub, _ := ev["subtype"].(string)
	if ev["is_error"] != true && sub == "success" {
		return ""
	}
	words, _ := ev["result"].(string)
	list, _ := ev["errors"].([]any)
	for _, e := range list {
		if e, _ := e.(string); words == "" && !strings.HasPrefix(e, "[ede_diagnostic]") { // (its own debugging line)
			words = e
		}
	}
	reason, _ := ev["terminal_reason"].(string)
	for _, w := range []string{words, reason, strings.TrimPrefix(sub, "success")} {
		if w = model.Clip(hideSecrets(model.OneLine(model.StripANSI(w))), 200); w != "" {
			return w
		}
	}
	return "no reason given"
}

// What may be a credential in a line, for hideSecrets, which hides whole words, so what overlaps in one can't leave a part.
// secretNameRe: a secret's name (a header's, a variable's, a query parameter's) given a value: all from its word on goes, as
// where the value ends can't be told. schemeRe: a word whose next is one, but for proseRe's. secretRe: a user and password
// before a host, an API key or OAuth token, a JWT. longRe: an unbroken run, taken for one with a digit in its word (not a
// variable's name). \[nrt]: a line break or a tab still escaped, in JSON within the words.
var (
	secretNameRe = regexp.MustCompile(`(?i)(?:authorization|cookie|key|token|secret|password)[\\"']* ?[:=]`)
	schemeRe     = regexp.MustCompile(`(?i)(?:\b|\\[nrt])(?:bearer|basic)$`)
	proseRe      = regexp.MustCompile(`(?i)^(?:tokens?|auth|authentication|authorization|plan)[.,;:]*$`)
	secretRe     = regexp.MustCompile(`(?::|//).*@|(?:\b|\\[nrt])(?:sk-|eyJ)[\w.-]{8,}`)
	longRe       = regexp.MustCompile(`[\w+/=~-]{32,}`)
)

// hideSecrets is a line (model.OneLine's) with [hidden] for each word that may be a credential.
func hideSecrets(line string) string {
	name := secretNameRe.FindStringIndex(line)
	if name != nil {
		line = line[:strings.LastIndexByte(line[:name[0]], ' ')+1]
	}
	words, before := strings.Fields(line), ""
	for i, w := range words {
		if schemeRe.MatchString(before) && !proseRe.MatchString(w) || secretRe.MatchString(w) ||
			longRe.MatchString(w) && strings.ContainsAny(w, "0123456789") {
			words[i] = "[hidden]"
		}
		before = w
	}
	if name != nil {
		words = append(words, "[hidden]")
	}
	return strings.Join(words, " ")
}

// checkInit checks a child's first init: never billed by an API key (but with anyBilling), and
// exactly the tools it was given.
func (m *hlModel) checkInit(ev map[string]any) (st hlStep) {
	source, _ := ev["apiKeySource"].(string)
	var tools []string
	for _, t := range ev["tools"].([]any) {
		s, _ := t.(string)
		tools = append(tools, s)
	}
	version, _ := ev["claude_code_version"].(string)
	m.version = version
	want := m.expectTools
	if want == nil {
		want = []string{"AskUserQuestion"}
	}
	connected := false
	servers, _ := ev["mcp_servers"].([]any)
	for _, s := range servers {
		if s, _ := s.(map[string]any); s["name"] == "yoicks" && s["status"] == "connected" {
			connected = true
		}
	}
	st.Init = fmt.Sprintf("init session=%v version=%s apiKeySource=%s tools=%v mcp=%v", ev["session_id"], version, source, tools, connected)
	switch {
	case source != "none" && !m.anyBilling:
		st.Fatal = "init: apiKeySource is " + source + ", not none (it would bill an API key); stopped"
	case m.checkAccount && !m.subscribed: // (its answer to initRequest comes first: none came)
		st.Fatal = notSubscribed
	case !slices.Equal(slices.Sorted(slices.Values(tools)), slices.Sorted(slices.Values(want))):
		st.Fatal = fmt.Sprintf("init: tools %v, not %v; stopped", tools, want)
	case m.expectMCP && !connected:
		st.Fatal = "init: the yoicks MCP server isn't connected; stopped"
	}
	if msg := versionWarning(version, m.check); msg != "" {
		st.Warnings = []hlWarning{{"version", msg}}
	}
	return st
}

// unreadable counts a line that couldn't be read: a warning for each of the first three in
// a row, the third escalated.
func (m *hlModel) unreadable(what string) (st hlStep) {
	m.unreadableRun++
	if m.unreadableRun > 3 {
		return st
	}
	st.Log = "unreadable: " + what
	st.Warnings = []hlWarning{{"unreadable", "Claude Code sent " + what + "; it keeps running"}}
	if m.unreadableRun == 3 {
		st.Warnings = append(st.Warnings, hlWarning{"stream_broken", "3 lines in a row couldn't be read: reading the headless stream is broken (did Claude Code change?)"})
	}
	return st
}

// missingField is a required field a known event lacks ("" = none).
func missingField(typ, sub string, ev map[string]any) string {
	isObj := func(v any) bool { _, ok := v.(map[string]any); return ok }
	isStr := func(v any) bool { _, ok := v.(string); return ok }
	switch {
	case typ == "system" && sub == "init":
		if _, ok := ev["tools"].([]any); !ok {
			return "tools"
		}
		if !isStr(ev["apiKeySource"]) {
			return "apiKeySource"
		}
	case typ == "assistant" || typ == "user":
		if !isObj(ev["message"]) {
			return "message"
		}
	case typ == "rate_limit_event":
		if !isObj(ev["rate_limit_info"]) {
			return "rate_limit_info"
		}
	case typ == "control_request":
		if !isStr(ev["request_id"]) || !isObj(ev["request"]) {
			return "request_id/request"
		}
	case typ == "control_response":
		if !isObj(ev["response"]) {
			return "response"
		}
	case typ == "command_lifecycle":
		if !isStr(ev["command_uuid"]) || !isStr(ev["state"]) {
			return "command_uuid/state"
		}
	}
	return ""
}

func (m *hlModel) usage() *model.HeadlessUsage {
	if m.Usage == nil {
		m.Usage = &model.HeadlessUsage{}
	}
	return m.Usage
}

func num(v any) float64 { f, _ := v.(float64); return f }

// pctOf is tokens as a percent of window, to a tenth.
func pctOf(tokens, window float64) *float64 { return new(math.Round(1000*tokens/window) / 10) }

// contextPct is a copy of the context's percent (nil: unknown).
func (m *hlModel) contextPct() *float64 {
	if m.Usage == nil || m.Usage.ContextPct == nil {
		return nil
	}
	return new(*m.Usage.ContextPct)
}

func controlResponse(id any, response map[string]any) map[string]any {
	response["request_id"] = id
	return map[string]any{"type": "control_response", "response": response}
}

// describeCheck is how the check went, when, and on which version.
func describeCheck(c *model.ClaudeCheck) string {
	when := time.UnixMilli(c.At).Format("2006-01-02 15:04")
	if c.OK {
		return "passed on " + when + " (" + c.Version + ")"
	}
	return "failed on " + when + " (" + c.Version + ": " + strings.Join(c.Failed, ", ") + ")"
}
