package bridge

// Claude Code's prompt suggestions: a greyed next prompt in an empty input line, which herdr's text read shows as
// typed. The agents the bridge starts have them off (suggestionsOff), and what an orchestrator reads of a screen goes
// without them (question.DropPromptGhost, through ghostFree in mcp.go).

import "maps"

// Claude Code's switch for its prompt suggestions: "false" turns them off, over its
// promptSuggestionEnabled setting (code.claude.com/docs/en/env-vars). Should Claude Code drop
// it, it is ignored and question.DropPromptGhost still keeps them out of reads.
const promptSuggestionVar = "CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION"

// suggestionsOff is env with promptSuggestionVar=false under it, for every shell the bridge
// opens for an agent (startAgent's tab or workspace, clearAgent's split); env's own value wins.
// herdr's worktree.create takes no env, so a new worktree's agent has them until a Clear.
func suggestionsOff(env map[string]string) map[string]string {
	out := map[string]string{promptSuggestionVar: "false"}
	maps.Copy(out, env)
	return out
}
