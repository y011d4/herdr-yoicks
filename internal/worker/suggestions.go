package worker

// Claude Code's prompt suggestions: a greyed next prompt in an empty input line, which herdr's text read shows as
// typed. The agents the bridge starts have them off (suggestionsOff), and what an orchestrator reads of a screen goes
// without them (GhostFree).

import (
	"maps"
	"strings"

	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/internal/question"
)

// Claude Code's switch for its prompt suggestions: "false" turns them off, over its
// promptSuggestionEnabled setting (code.claude.com/docs/en/env-vars). Should Claude Code drop
// it, it is ignored and question.DropPromptGhost still keeps them out of reads.
const promptSuggestionVar = "CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION"

// the screen's bottom GhostFree reads in ANSI: Claude Code's input line and, under it, its
// status lines (4-6 of them seen)
const ghostReadLines = 20

// suggestionsOff is env with promptSuggestionVar=false under it, for every shell the bridge
// opens for an agent (Start's tab or workspace, Clear's split); env's own value wins.
// herdr's worktree.create takes no env, so a new worktree's agent has them until a Clear.
func suggestionsOff(env map[string]string) map[string]string {
	out := map[string]string{promptSuggestionVar: "false"}
	maps.Copy(out, env)
	return out
}

// GhostFree is text, a read of pane's screen, without Claude Code's greyed prompt suggestion
// (question.DropPromptGhost), which only an ANSI read of the screen's bottom shows: one more small read,
// only where text has an input line's ❯. text as is when that read fails.
func GhostFree(rpc model.Rpc, pane, text string) string {
	if !strings.Contains(text, "❯") {
		return text
	}
	raw, err := rpc("pane.read", map[string]any{"pane_id": pane, "source": "recent", "lines": ghostReadLines, "format": "ansi"})
	if err != nil {
		return text
	}
	ansi, _ := model.PaneReadText(raw).(string)
	return question.DropPromptGhost(text, ansi)
}
