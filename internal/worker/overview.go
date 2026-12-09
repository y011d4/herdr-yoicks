package worker

// The text overview of an account's agents, for an orchestrator to read (`yoicks overview`, its overview tool):
// Overview fetches agent.list, session.snapshot and each agent's transcript items or screen text, and formatOverview
// (pure) writes them as plain, compact, ANSI-free text.

import (
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"sort"
	"strings"

	"github.com/y011d4/herdr-yoicks/internal/account"
	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/internal/transcript"
)

// OverviewAgent is an agent.list entry.
type OverviewAgent struct {
	Name          string                 `json:"name"`
	PaneID        string                 `json:"pane_id"`
	Agent         string                 `json:"agent"`
	AgentStatus   *string                `json:"agent_status"` // nil = absent ("unknown"); "" prints nothing
	WorkspaceID   string                 `json:"workspace_id"`
	TabID         string                 `json:"tab_id"`
	Cwd           string                 `json:"cwd"`
	ForegroundCwd string                 `json:"foreground_cwd"`
	AgentSession  *model.RawAgentSession `json:"agent_session"`
}

// OverviewSnapshot is the part of session.snapshot the overview reads.
type OverviewSnapshot struct {
	Workspaces []model.RawWorkspace `json:"workspaces"`
	Tabs       []model.RawTab       `json:"tabs"`
}

// AgentDetail is per-agent detail Overview gathers: transcript items (claude)
// or screen text. The zero value is "nothing read".
type AgentDetail struct {
	Items  []model.TimelineItem
	Screen string
	// the last real user request, found further back when it has scrolled out of Items
	OlderTask string
}

// User turns Claude Code writes itself (background-task wakeups, reminders, slash
// commands and their output, `!` shell runs) — not what the agent was asked to do.
// `<pasted_content>` is the user's own paste, so it counts. (Mirrors the web
// desk chat's filter in web/src/transcript/conversation.ts; the two builds don't share code.)
var injectedUserTurn = regexp.MustCompile(`^[` + model.JSSpace + `]*<(task-notification|system-reminder|local-command-[\w-]+|command-(name|message|args)|bash-(input|stdout|stderr))>`)

// isTaskTurn: a request the user actually made (main thread, not a Claude Code
// injected turn).
func isTaskTurn(i model.TimelineItem) bool {
	return i.Kind == "user" && !i.Sidechain && !injectedUserTurn.MatchString(i.Text)
}

var statusOrder = []string{"blocked", "working", "done", "idle", "unknown"}

func statusRank(s *string) int {
	st := "unknown"
	if s != nil {
		st = *s
	}
	if i := slices.Index(statusOrder, st); i != -1 {
		return i
	}
	return len(statusOrder) - 1
}

func ago(ms int64) string {
	s := max(0, ms/1000) // floor: a negative ms ends at 0 either way
	switch {
	case s < 60:
		return fmt.Sprintf("%ds ago", s)
	case s < 3600:
		return fmt.Sprintf("%dm ago", s/60)
	case s < 172800:
		return fmt.Sprintf("%dh ago", s/3600)
	}
	return fmt.Sprintf("%dd ago", s/86400)
}

// orderAgents is the agents to report, in display order (status rank, stable),
// minus the caller's pane ("" = none).
func orderAgents(agents []OverviewAgent, selfPaneID string) []OverviewAgent {
	var out []OverviewAgent
	for _, a := range agents {
		if a.PaneID != selfPaneID {
			out = append(out, a)
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return statusRank(out[i].AgentStatus) < statusRank(out[j].AgentStatus) })
	return out
}

// joinTruthy is `[...].filter(Boolean).join(sep)` over strings.
func joinTruthy(sep string, parts ...string) string {
	return strings.Join(slices.DeleteFunc(parts, func(p string) bool { return p == "" }), sep)
}

func formatOverview(agents []OverviewAgent, snapshot OverviewSnapshot, details map[string]AgentDetail, selfPaneID string, now int64) string {
	ordered := orderAgents(agents, selfPaneID)
	if len(ordered) == 0 {
		return "no other agents"
	}
	wsLabel := map[string]string{}
	for _, w := range snapshot.Workspaces {
		wsLabel[w.WorkspaceID] = w.Label
	}
	tabLabel := map[string]string{}
	for _, t := range snapshot.Tabs {
		tabLabel[t.TabID] = t.LabelOr("")
	}

	out := make([]string, 0, len(ordered))
	for _, a := range ordered {
		status := "unknown"
		if a.AgentStatus != nil {
			status = *a.AgentStatus
		}
		detail := details[a.PaneID]
		items := detail.Items
		var main []model.TimelineItem
		for _, i := range items {
			if !i.Sidechain {
				main = append(main, i)
			}
		}
		newest := transcript.LastMatch(items, func(i model.TimelineItem) bool { return i.TS != nil })
		where := joinTruthy(" › ", wsLabel[a.WorkspaceID], tabLabel[a.TabID])
		// the launch dir tells the orchestrator where to start more work on the same repo
		meta := "pane " + a.PaneID
		if a.Cwd != "" {
			meta += " in " + a.Cwd
		}
		if newest != nil {
			meta += ", last activity " + ago(now-*newest.TS)
		}
		lines := []string{joinTruthy("  ", model.FirstNonEmpty(a.Name, a.PaneID), status, where, "("+meta+")")}

		taskText := detail.OlderTask
		if task := transcript.LastMatch(main, isTaskTurn); task != nil {
			taskText = task.Text
		}
		if taskText != "" {
			lines = append(lines, "  task: "+model.Clip(taskText, 160))
		}
		if last := transcript.LastMatch(main, func(i model.TimelineItem) bool { return i.Kind == "assistant" }); last != nil {
			lines = append(lines, "  last: "+model.Clip(last.Text, 300))
		}
		// The call still open in the current turn — the newest tool_use since the last
		// real user request with no result yet (parallel calls finish out of order, so
		// the final item can be another call's result). Injected turns (a background
		// task's notification, a reminder) land mid-turn and don't end it.
		turn := main
		for i := len(main) - 1; i >= 0; i-- {
			if isTaskTurn(main[i]) {
				turn = main[i+1:]
				break
			}
		}
		resolved := map[string]bool{}
		for _, i := range turn {
			if i.Kind == "tool_result" && i.ForID != nil {
				resolved[*i.ForID] = true
			}
		}
		open := transcript.LastMatch(turn, func(i model.TimelineItem) bool { return i.Kind == "tool_use" && !resolved[i.ID] })
		if open != nil && (status == "working" || status == "blocked") {
			verb := "doing"
			if status == "blocked" {
				verb = "pending"
			}
			lines = append(lines, "  "+verb+": "+model.Clip(open.Name+" "+open.Summary, 300))
		}

		if len(items) == 0 && detail.Screen != "" {
			// Keep lines with a letter/digit, dropping blank lines and box-drawing rules.
			var kept []string
			for _, l := range strings.Split(detail.Screen, "\n") {
				if letterOrDigit.MatchString(l) {
					kept = append(kept, l)
				}
			}
			kept = kept[max(0, len(kept)-4):]
			for i, l := range kept {
				kept[i] = model.JSTrim(l)
			}
			if text := strings.Join(kept, " ⏎ "); text != "" {
				lines = append(lines, "  screen: "+model.Clip(text, 300))
			}
		}
		out = append(out, strings.Join(lines, "\n"))
	}
	return strings.Join(out, "\n")
}

var letterOrDigit = regexp.MustCompile(`[\p{L}\p{N}]`)

// Overview is the overview of account own's agents but self (own "": none), as of now.
// The CLI and an orchestrator's MCP tool both show it.
func Overview(rpc model.Rpc, own, self string, now int64) (string, error) {
	var list struct {
		Agents []OverviewAgent `json:"agents"`
	}
	var snap struct {
		Snapshot OverviewSnapshot `json:"snapshot"`
	}
	for _, q := range []struct {
		method string
		into   any
	}{{"agent.list", &list}, {"session.snapshot", &snap}} {
		raw, err := rpc(q.method, nil)
		if err != nil {
			return "", errors.New("herdr unreachable: " + err.Error())
		}
		json.Unmarshal(raw, q.into)
	}
	var agents []OverviewAgent
	for _, a := range list.Agents {
		if own == "" {
			continue
		}
		if theirs, err := account.OfPane(rpc, a.PaneID); err == nil && theirs == own {
			agents = append(agents, a)
		}
	}
	details := map[string]AgentDetail{}
	for _, a := range orderAgents(agents, self) {
		var d AgentDetail
		if s := a.AgentSession; s != nil && strings.HasPrefix(s.Source, "herdr:claude") && s.Value != "" {
			// own: every listed agent runs under it, wherever its CLAUDE_CONFIG_DIR lives
			if file := transcript.Resolve(s.Value, model.FirstNonEmpty(a.ForegroundCwd, a.Cwd), []string{own}); file != "" {
				d.Items = transcript.ReadTail(file, 1000).Items
				// the request scrolled out of the tail window: look further back for it
				if !slices.ContainsFunc(d.Items, isTaskTurn) {
					if older := transcript.FindLastItem(file, isTaskTurn, transcript.FindLastItemMaxBytes); older != nil && older.Kind == "user" {
						d.OlderTask = older.Text
					}
				}
			}
		}
		if len(d.Items) == 0 {
			if raw, err := rpc("pane.read", map[string]any{"pane_id": a.PaneID, "source": "recent", "lines": 40, "format": "text"}); err == nil {
				var res struct {
					Read struct {
						Text string `json:"text"`
					} `json:"read"`
				}
				json.Unmarshal(raw, &res)
				d.Screen = GhostFree(rpc, a.PaneID, res.Read.Text)
			}
		}
		details[a.PaneID] = d
	}
	return formatOverview(agents, snap.Snapshot, details, self, now), nil
}
