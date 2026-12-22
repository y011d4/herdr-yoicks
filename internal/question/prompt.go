package question

// A permission prompt's identity, read off the screen. It MUST behave exactly like stripAnsi(), parsePrompt() and
// promptIdentity() in web/src/questions/prompt.ts: the client sends the identity it computed as `expect_prompt`, and
// the bridge recomputes it from a fresh read, gated on ParsePrompt as the client gates it, before pressing the answer
// digit (closing the read → POST gap). If the two diverge, an answer would 409 or, worse, a stale menu could verify.
// testdata/vectors/prompt.json (written from the web copy by tools/vectors/prompt.ts) is run by both sides' tests. Only
// the web shows the options, so only it joins a wrapped label and reads the descriptions; this copy matches it on
// everything else (labels up to their first line break).
//
// The regexps keep JavaScript's meaning: \s is model.JSSpace, `.` excludes \r and the Unicode line separators, and
// the /i ones match an ASCII-lowercased line instead of using (?i), which would also fold ſ (U+017F) onto s.

import (
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/y011d4/herdr-yoicks/internal/model"
)

// PromptOption is a menu option: the digit that picks it and its label.
type PromptOption struct {
	Send  string `json:"send"`
	Label string `json:"label"`
}

// ParsedPrompt is the menu a screen shows: its question (nil: none read), its options and the selected one (1…).
type ParsedPrompt struct {
	Question *string        `json:"question"`
	Options  []PromptOption `json:"options"`
	Selected int            `json:"selected"`
}

const (
	reSpace    = `[` + model.JSSpace + `]`
	reNonSpace = `[^` + model.JSSpace + `]`
)

var (
	// A menu's navigation hint line. Menu-specific on purpose — NOT "Tab to"/"Space to",
	// which appear in the composer/status bar ("shift+tab to cycle") and would sweep the
	// volatile status bar into the identity. Matched against an ASCII-lowercased line.
	menuHint         = regexp.MustCompile(`(enter to (select|confirm)|↑/↓|↑ ↓|esc to (cancel|close))`)
	boxDrawing       = regexp.MustCompile(`[│┃╭╮╰╯─━┌┐└┘├┤┬┴┼]`)
	boxDrawingOrMark = regexp.MustCompile(`[│┃╭╮╰╯─━┌┐└┘├┤┬┴┼❯➤▶►]`)
	identityOption   = regexp.MustCompile(`^` + reSpace + `*\d+[.)]` + reSpace + `+` + reNonSpace)
	menuOption       = regexp.MustCompile(`^` + reSpace + `*([❯➤▶►])?` + reSpace + `*(\d+)[.)]` + reSpace + `+(` + reNonSpace + `[^\n\r\x{2028}\x{2029}]*)$`)
	boxRule          = regexp.MustCompile(`[─━]{4,}`)
	boxTop           = regexp.MustCompile(`^` + reSpace + `*[╭┌]?[─━]{4,}[╮┐]?` + reSpace + `*$`)
	indentedLine     = regexp.MustCompile(`^` + reSpace + `+` + reNonSpace)
	checkbox         = regexp.MustCompile(`^\[[^\n\r\x{2028}\x{2029}]\] `) // a multi-select option's box
	boxTitle         = regexp.MustCompile(`^` + reSpace + `*[←☐☑✓]`)
	questionNoise    = regexp.MustCompile(`^(enter to select|press|type something|chat about this|↑|↓|esc|tab)`) // matched against an ASCII-lowercased line
	questionBullet   = regexp.MustCompile(`^[•·]+` + reSpace + `*`)
	blankLines       = regexp.MustCompile(`\n{2,}`)
	// What Claude Code 2.1.332 draws in a dialog (a permission's, an AskUserQuestion's review) while an unattended
	// session waits on it, a new text each second: "⚠ Claude Code will automatically block this request in 1:54, to
	// avoid holding up an unattended session" ("in about 2 minutes" with reduced motion), wrapped at another space on a
	// narrow pane as the time gets shorter. The dialog's identity and its reads leave it out.
	countdown = regexp.MustCompile(words("⚠ Claude Code will automatically block") + `[^,⚠]*,[^,⚠]*?session`)
)

// words matches these words with any whitespace between them, a line break too.
func words(s string) string { return strings.ReplaceAll(s, " ", reSpace+"+") }

// PromptIdentity is the identity of the visible prompt region: the menu's box (from
// parseMenu's top: its rule or title line, the screen's top for a menu with no box)
// down through the last navigation hint or last numbered option (a ❯-only menu has no
// hint), with box-drawing and ❯ selection markers stripped. What is above the box, the
// conversation, moves on its own while the dialog waits (Claude Code blinks the ● of a
// running tool: an MCP call's, a subagent's), and the status bar below it ticks, so
// both stay out, and so does the countdown to its auto-block, ticking in the box. Captures the literal on-screen question
// text (even when parsing yields no question), so two distinct prompts that share a parsed signature
// still get different identities, while cursor moves and status-bar ticks don't churn it.
func PromptIdentity(text string) string {
	text = countdown.ReplaceAllLiteralString(text, "")
	lines := strings.Split(text, "\n")
	for i, l := range lines {
		lines[i] = model.JSTrimEnd(boxDrawingOrMark.ReplaceAllLiteralString(l, " "))
	}
	end := len(lines)
	for i, l := range lines {
		if menuHint.MatchString(model.ASCIILower(l)) || identityOption.MatchString(l) {
			end = i + 1
		}
	}
	_, top := parseMenu(text)
	return model.JSTrim(blankLines.ReplaceAllLiteralString(strings.Join(lines[top:end], "\n"), "\n"))
}

// ParsePrompt is parsePrompt() of web/src/questions/prompt.ts (keep in sync). The bridge gates
// the verify identity on it so a screen the client would NOT treat as an active
// answerable menu (e.g. a stale menu above a different active prompt) yields an empty
// id that won't match the client's expect_prompt → the answer is refused. nil = null.
func ParsePrompt(text string) *ParsedPrompt {
	p, _ := parseMenu(text)
	return p
}

// parseMenu is ParsePrompt, and the line its box begins on (its top rule or title line), 0 when it has none.
func parseMenu(text string) (*ParsedPrompt, int) {
	raw := strings.Split(text, "\n") // kept un-stripped so the menu box border (│) is visible
	lines := make([]string, len(raw))
	for i, l := range raw {
		lines[i] = model.JSTrimEnd(boxDrawing.ReplaceAllLiteralString(l, " "))
	}
	type block struct {
		options               []PromptOption
		selected, first, last int
	}
	var best *block // the bottom-most block
	var cur []PromptOption
	sel, first, last, gap := 0, -1, -1, 0
	col, cont := 0, false // the column of the current option's text; still on lines continuing it
	commit := func() {
		if len(cur) >= 2 {
			best = &block{cur, sel, first, last}
		}
		cur, sel, first, last, gap = nil, 0, -1, -1, 0
	}
	for i, l := range lines {
		// A line indented to the current option's text continues it (a wrapped label or
		// its description), even one that reads like an option ("2. …"), and is no gap.
		if len(cur) > 0 && cont && model.JSTrim(l) != "" &&
			utf8.RuneCountInString(l)-utf8.RuneCountInString(strings.TrimLeftFunc(l, model.IsJSSpace)) >= col {
			continue
		}
		at := menuOption.FindStringSubmatchIndex(l)
		if at == nil {
			if len(cur) > 0 {
				cont = false
				if gap++; gap > 4 {
					commit()
				}
			}
			continue
		}
		m := []string{"", "", l[at[4]:at[5]], l[at[6]:]}
		if at[2] >= 0 {
			m[1] = l[at[2]:at[3]]
		}
		gap = 0
		col, cont = utf8.RuneCountInString(l[:at[6]]), true
		if checkbox.MatchString(m[3]) {
			col += 4
		}
		// Number(): a digit run too long for an int is a huge float, never a match
		num, _ := strconv.ParseFloat(m[2], 64)
		if num == float64(len(cur)+1) {
			if first < 0 {
				first = i
			}
			last = i
			if m[1] != "" {
				sel = len(cur) + 1
			}
			cur = append(cur, PromptOption{Send: m[2], Label: model.JSTrim(m[3])})
		} else {
			commit()
			if num == 1 {
				cur = []PromptOption{{Send: "1", Label: model.JSTrim(m[3])}}
				first, last = i, i
				if m[1] != "" {
					sel = 1
				}
			}
		}
	}
	commit()
	if best == nil || best.selected == 0 {
		return nil, 0
	}
	sawForeign := false
	for i := best.last + 1; i < len(lines); i++ {
		t := lines[i]
		if menuHint.MatchString(model.ASCIILower(t)) {
			break // the menu's own hint (nothing foreign preceded it) — end of the menu
		}
		if boxRule.MatchString(raw[i]) {
			sawForeign = true // a new box's top rule below = a different prompt
			continue
		}
		if model.JSTrim(t) == "" || indentedLine.MatchString(t) {
			continue // blank, or an indented option description (e.g. "     ✓ recommended")
		}
		sawForeign = true // left-aligned content below the options → a different prompt
	}
	if sawForeign {
		return nil, 0 // a different prompt sits below this block → it is stale, hint or not
	}
	// The rule is a line of its own (one in a command or a diff has text beside it), and however far up: a permission's
	// box holds the whole command. A title line is one as drawn (a box's content line starts with its │ or a diff's line
	// number), and an edge only within 12 lines (a ✓ further up is output, not a box).
	var qLines []string // bottom up
	boxed := false
	top := 0
	for i := best.first - 1; i >= 0; i-- {
		t := model.JSTrim(lines[i])
		if boxTop.MatchString(raw[i]) || i >= best.first-12 && boxTitle.MatchString(raw[i]) {
			boxed, top = true, i // box top rule or category/title line — edge reached
			break
		}
		if t == "" || questionNoise.MatchString(model.ASCIILower(t)) {
			continue // padding blank — keep looking for the box edge
		}
		qLines = append(qLines, questionBullet.ReplaceAllLiteralString(t, ""))
	}
	var question *string
	if boxed && len(qLines) > 0 {
		slices.Reverse(qLines)
		question = new(strings.Join(qLines, " "))
	}
	return &ParsedPrompt{Question: question, Options: best.options, Selected: best.selected}, top
}
