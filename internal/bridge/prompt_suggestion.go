package bridge

// Claude Code's prompt suggestions, all of what the bridge knows of them. Claude Code greys a
// suggested next prompt (or, in a new session, an example) into its empty input line, and
// herdr's text read shows it as if it had been typed there: an orchestrator reading a worker's
// screen took one for the user's instruction. So the agents the bridge starts have them off
// (suggestionsOff), and what an orchestrator reads of a screen goes without them
// (dropPromptGhost). Pure; ghostFree (mcp.go) does the read.

import (
	"maps"
	"strconv"
	"strings"
	"unicode"
)

// Claude Code's switch for its prompt suggestions: "false" turns them off, over its
// promptSuggestionEnabled setting (code.claude.com/docs/en/env-vars). Should Claude Code drop
// it, it is ignored and dropPromptGhost still keeps them out of reads.
const promptSuggestionVar = "CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION"

// suggestionsOff is env with promptSuggestionVar=false under it, for every shell the bridge
// opens for an agent (startAgent's tab or workspace, clearAgent's split); env's own value wins.
// herdr's worktree.create takes no env, so a new worktree's agent has them until a Clear.
func suggestionsOff(env map[string]string) map[string]string {
	out := map[string]string{promptSuggestionVar: "false"}
	maps.Copy(out, env)
	return out
}

// Only an ANSI read tells a suggestion from typed text: it is dim (SGR 2), typed text isn't.

// dropPromptGhost is text, a read of a pane, without Claude Code's ghost text, found in ansi, an
// ANSI read of that pane's bottom. Its input line is the last line starting with ❯ right under a
// rule (the input box's top border; a past message's ❯ has none), and the ghost the dim run that
// ends it. The last line of text that is that whole line (trailing blanks aside), right under a
// rule too, loses the ghost: a past message with the same words stays, where text hasn't the
// input line (a read of the desktop's scrolled-up view, or one from before the suggestion came).
// Anything else, dim or not, stays; with no ghost (or no such line in text), text as is.
// ponytail: one line only; a ghost wrapped onto the next line would leave that part. Claude
// Code's suggestions are short, so none was seen.
func dropPromptGhost(text, ansi string) string {
	lines := strings.Split(strings.ReplaceAll(ansi, "\r", ""), "\n")
	for i := len(lines) - 1; i > 0; i-- {
		plain, ghostAt := dimTail(lines[i])
		if !strings.HasPrefix(plain, "❯") || !underRule(stripAnsi(lines[i-1])) {
			continue
		}
		if ghostAt < 0 {
			return text
		}
		full := strings.TrimRightFunc(plain, unicode.IsSpace)
		out := strings.Split(text, "\n")
		for j := len(out) - 1; j > 0; j-- {
			if strings.TrimRightFunc(out[j], unicode.IsSpace) == full && underRule(out[j-1]) {
				out[j] = strings.TrimRightFunc(plain[:ghostAt], unicode.IsSpace)
				return strings.Join(out, "\n")
			}
		}
		return text
	}
	return text
}

// underRule is whether above, the line over another, is a rule: the input box's top border.
func underRule(above string) bool {
	return strings.HasPrefix(strings.TrimSpace(above), "──")
}

// dimTail is line without its escapes, and where in it the dim run that ends it begins: the
// first dim character after the last one that isn't dim, spaces aside, past the ❯ (-1: none).
func dimTail(line string) (string, int) {
	var plain strings.Builder
	dim, ghostAt := false, -1
	text := func(s string) {
		for _, r := range s {
			if plain.Len() >= len("❯") && !unicode.IsSpace(r) {
				if !dim {
					ghostAt = -1
				} else if ghostAt < 0 {
					ghostAt = plain.Len()
				}
			}
			plain.WriteRune(r)
		}
	}
	at := 0
	for _, m := range ansiEscape.FindAllStringIndex(line, -1) {
		text(line[at:m[0]])
		if seq := line[m[0]:m[1]]; strings.HasPrefix(seq, "\x1b[") && strings.HasSuffix(seq, "m") {
			params := strings.Split(seq[2:len(seq)-1], ";")
			for k := 0; k < len(params); k++ {
				n, err := strconv.Atoi(params[k])
				if err != nil && params[k] != "" { // "" is 0, a reset; 38:2::r:g:b is one color
					continue
				}
				switch n {
				case 0, 22:
					dim = false
				case 2:
					dim = true
				case 38, 48, 58: // a color's own numbers: 5;n or 2;r;g;b
					if k+1 < len(params) && params[k+1] == "5" {
						k += 2
					} else if k+1 < len(params) && params[k+1] == "2" {
						k += 4
					}
				}
			}
		}
		at = m[1]
	}
	text(line[at:])
	return plain.String(), ghostAt
}
