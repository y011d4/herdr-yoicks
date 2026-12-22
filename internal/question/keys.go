// Package question answers a Claude Code pane's dialog by its keys, as the user would on the PC: the AskUserQuestion
// dialog read off a screen and the next key toward an answer (keys.go, pure), the drive that sends each key only once
// a read shows what it is for (answer.go), a permission prompt's identity (prompt.go, pure, kept in step with
// web/src/questions/prompt.ts) and the prompt suggestion's ghost text taken out of a screen read (ghost.go, pure).
package question

// The AskUserQuestion dialog as Claude Code 2.1.332 draws it (CLAUDE.md's "AskUserQuestion's dialog"):
//
//	──────────────────────────────────────────          (its top rule)
//	←  ☒ Base  ☐ Sections  ☐ Layout  ✔ Submit  →        (its tabs; one single-select question: " ☐ Base")
//	Which sections should the page have?                 (a long one wraps, each line "│ …")
//	❯ 1. [✔] Fields                                      (multiSelect: [ ] boxes; an answered single: "label ✔")
//	         Each field and its type
//	  2. [ ] Type something                              (typed text in its place; no row with previews)
//	     Next                                            (multiSelect: Next, or Submit on the last question)
//	──────────────────────────────────────────
//	  3. Chat about this                                 (unnumbered with previews)
//	Enter to select · Tab/Arrow keys to navigate · Esc to cancel
//
// With previews, each option row has the preview's box at its right and "Notes: press n to add notes" under the
// box. The Submit tab is "Review your answers": "● <question>" and "→ <answer>" for each (a long question's lines
// after a │, as on its tab), then "1. Submit answers".
//
// From Claude Code 2.1.339 (v339; its tool takes no previews, so no Notes line, and it has no Chat about this):
//
//	──────────────────────────────────────────
//	  Ask  Base ✔   Sections   Submit                   (its tabs, ✔ answered; a narrow pane wraps them; one question:
//	                                                      "Ask · Base", whose answer submits it, a multiSelect one's too)
//	  Which sections should the page have?
//	  ❯ 1. [ ] Fields
//	           Each field and its type
//	    2. [ ] Type something else
//	       Next
//
//	  ↑/↓ to navigate · ←/→ to switch · space to toggle · esc to cancel
//
// The Submit tab: "<header>:  <answer>" for each (a long answer wrapped under its column, a grey "Not answered", a
// pick's "Note: <Type something's text>" under it), then "1. Submit answers", "2. Cancel".

import (
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode"

	"github.com/y011d4/herdr-yoicks/internal/model"
)

// askRow is a row of a question's list: a numbered option (the options, then Type something), Next, or Chat about this.
type askRow struct {
	label   string // as drawn, without its [ ] box, its ✔ (answered) or the preview box beside it
	more    string // the lines under it, joined: its description, or the rest of a typed text
	checked bool   // multiSelect: [✔]
	cursor  bool   // ❯
}

// askScreen is the dialog as drawn.
type askScreen struct {
	review     bool     // the Submit tab: Review your answers
	question   string   // the question's lines, joined
	options    []askRow // the numbered rows: the options, then Type something (none in the preview form)
	next       *askRow  // multiSelect: Next (Submit on the last question)
	chat       *askRow  // Chat about this
	chatNum    int      // its number, 0 when unnumbered
	boxes      bool     // the options have [ ] boxes (multiSelect)
	preview    bool     // the preview form: a box beside the options, Notes under it
	notes      string   // its Notes, "" for either placeholder
	notesOpen  bool     // the Notes field is open and empty (its placeholder says so)
	notesShown bool     // the Notes line was read
	answers    []string // the review: each question's answer, in order
	unanswered bool     // the review: "Some questions are unanswered"
	submit     int      // the review: the number of Submit answers
	alone      bool     // one question, no tabs: its answer submits it
	v339       bool     // drawn as from Claude Code 2.1.339
	hint       bool     // v339: the hint under the list was read (the dialog read whole)
}

var (
	askTabs    = regexp.MustCompile(`^\s*←.*[☐☒].*→\s*$`)
	askHeader  = regexp.MustCompile(`^\s*[☐☒]\s+\S`)
	askRule    = regexp.MustCompile(`^\s*[─━]{4,}\s*$`)
	askOption  = regexp.MustCompile(`^\s*(❯)?\s*(\d+)\.\s+(.*)$`)
	askNextRow = regexp.MustCompile(`^\s*(❯)?\s*(Next|Submit)\s*$`)
	askChatRow = regexp.MustCompile(`^\s*(❯)?\s*(?:(\d+)\.\s+)?Chat about this\s*$`)
	askBox     = regexp.MustCompile(`\s+[┌│└].*$`)
	askCheck   = regexp.MustCompile(`^\[(.)\]\s+(.*)$`)
	askNotes   = regexp.MustCompile(`^(\s*)Notes:\s*(.*)$`)
	askBar     = regexp.MustCompile(`^\s*Ask(?: · |\s{2,})\S`) // v339's tabs, or one question's header
	askAnswer  = regexp.MustCompile(`^\s*\S.*?:\s{2,}(.*)$`)   // v339's review: "<header>:  <answer>"
)

const (
	askNotesIdle = "press n to add notes"      // Notes, closed and empty
	askNotesOpen = "Add notes on this design…" // Notes, open and empty
)

// askPlaceholder is a row showing Type something's words: its number, its box, then the words (v339: "… else").
var askPlaceholder = regexp.MustCompile(`^(\s*(?:❯)?\s*\d+\.\s+(?:\[.\]\s+)?)Type something(?:\.| else)?$`)

// askNotAnswered is a line of v339's review showing a question unanswered, grey as the placeholder.
var askNotAnswered = regexp.MustCompile(`^(\s*\S.*?:\s{2,})Not answered$`)

// askLines is the screen's lines (no ANSI) and the dialog's first: the bottom-most tab line (or one question's
// header) right under a rule; -1 for none.
func askLines(screen string) ([]string, int) {
	lines := askText(screen)
	for i := len(lines) - 1; i > 0; i-- {
		if !askTabs.MatchString(lines[i]) && !askHeader.MatchString(lines[i]) && !askBar.MatchString(lines[i]) {
			continue
		}
		j := i - 1
		for j >= 0 && model.JSTrim(lines[j]) == "" {
			j--
		}
		if j >= 0 && askRule.MatchString(lines[j]) {
			return lines, i
		}
	}
	return lines, -1
}

// askText is the screen's lines without their escapes, trimmed at the end, with an empty Type something's placeholder
// left out of its row (the row then ends at its number and box: an empty field), v339's review's "Not answered" out
// of its line (an answer left empty), and without the countdown to an auto-block (prompt.go's countdown: the review
// draws it, a new text each second). Claude Code 2.1.332 draws the placeholder grey as the row's number, or dim while
// focused, and what is typed there plain (2.1.339 too, and its "Not answered" grey), so an ANSI read tells text typed
// with the same words from them; a text read can't, so there the words are the placeholder's.
func askText(screen string) []string {
	ansi := strings.Contains(screen, "\x1b[")
	var lines []string
	var line strings.Builder
	fg, dim, inverse := false, false, false
	from := -1 // where the styled run ending the line begins, spaces aside
	end := func() {
		t := model.JSTrimEnd(line.String())
		styled := func(m []string) bool { return m != nil && (!ansi || from >= 0 && from <= len(m[1])) }
		if m := askPlaceholder.FindStringSubmatch(t); styled(m) {
			t = m[1]
		}
		if m := askNotAnswered.FindStringSubmatch(t); styled(m) && !askOption.MatchString(t) { // a review's line, never a row's text
			t = m[1]
		}
		lines = append(lines, t)
		line.Reset()
		from = -1
	}
	text := func(s string) {
		for _, r := range s {
			switch {
			case r == '\n':
				end()
				continue
			case unicode.IsSpace(r):
			case !fg && !dim && !inverse:
				from = -1
			case from < 0:
				from = line.Len()
			}
			line.WriteRune(r)
		}
	}
	at := 0
	for _, m := range model.ANSIEscape.FindAllStringIndex(screen, -1) {
		text(screen[at:m[0]])
		if seq := screen[m[0]:m[1]]; strings.HasPrefix(seq, "\x1b[") && strings.HasSuffix(seq, "m") {
			params := strings.Split(seq[2:len(seq)-1], ";")
			for k := 0; k < len(params); k++ {
				n, err := strconv.Atoi(params[k])
				switch {
				case strings.HasPrefix(params[k], "38:"): // 38:5:n, 38:2::r:g:b
					fg = true
				case err != nil && params[k] != "": // "" is 0, a reset
				case n == 0:
					fg, dim, inverse = false, false, false
				case n == 2, n == 22:
					dim = n == 2
				case n == 7, n == 27:
					inverse = n == 7
				case n >= 30 && n <= 37, n >= 90 && n <= 97:
					fg = true
				case n == 38, n == 48, n == 58: // a color's own numbers follow: 5;n or 2;r;g;b
					if n == 38 {
						fg = true
					}
					if k+1 < len(params) && params[k+1] == "5" {
						k += 2
					} else if k+1 < len(params) && params[k+1] == "2" {
						k += 4
					}
				case n == 39:
					fg = false
				}
			}
		}
		at = m[1]
	}
	text(screen[at:])
	end()
	return strings.Split(countdown.ReplaceAllLiteralString(strings.Join(lines, "\n"), ""), "\n")
}

// askRegion is the dialog's part of the screen, "" for none: what a key changes. It ends at the hint under Chat about
// this (the review: at its last row; v339: the hint left of the list's text), so nothing drawn below it can pass for a
// key's change.
func askRegion(screen string) string {
	lines, top := askLines(screen)
	if top < 0 {
		return ""
	}
	v339 := askBar.MatchString(lines[top])
	end, chat, hint, last, col := len(lines), false, false, -1, -1
	for i := top; i < end; i++ {
		if m := askOption.FindStringSubmatch(lines[i]); m != nil {
			last = i
			if col < 0 {
				col = len([]rune(lines[i])) - len([]rune(m[3]))
			}
		}
		chat = chat || askChatRow.MatchString(lines[i])
		if chat && menuHint.MatchString(model.ASCIILower(lines[i])) || v339 && hint339(lines[i], col) {
			end, hint = i+1, true
		}
	}
	if !chat && !hint && last >= 0 {
		end = last + 1 // the review: to its last row
	}
	return strings.Join(lines[top:end], "\n")
}

func indentOf(l string) int { return len([]rune(l)) - len([]rune(strings.TrimLeft(l, " "))) }

// hint339: l, under v339's list whose rows' text starts at col, is its hint: the first line left of that column and no row,
// where no description or typed text goes. Its words vary (a narrow pane shortens it, a focused field has its own,
// wrapped: "enter to submit · ctrl+g to edit in Vim · esc" then "to cancel"), so where it is tells it.
func hint339(l string, col int) bool {
	return col >= 0 && model.JSTrim(l) != "" && indentOf(l) < col && !askOption.MatchString(l) && !askNextRow.MatchString(l)
}

// parseAsk reads the dialog off a screen (ANSI or text); nil when it shows none.
func parseAsk(screen string) *askScreen {
	lines, top := askLines(screen)
	if top < 0 {
		return nil
	}
	s := &askScreen{alone: askHeader.MatchString(lines[top]), v339: askBar.MatchString(lines[top])}
	rest := lines[top+1:]
	if s.v339 {
		s.alone = strings.HasPrefix(model.JSTrim(lines[top]), "Ask · ")
		if !s.alone && !strings.HasSuffix(lines[top], "Submit") { // a narrow pane's tabs wrap, to Submit
			if i := slices.IndexFunc(rest, func(l string) bool { return strings.HasSuffix(l, "Submit") }); i >= 0 && i < 3 {
				rest = rest[i+1:]
			}
		}
	}
	for len(rest) > 0 && model.JSTrim(rest[0]) == "" {
		rest = rest[1:]
	}
	if len(rest) > 0 && model.JSTrim(rest[0]) == "Review your answers" {
		s.review = true
		s.parseReview(rest[1:])
		return s
	}
	head := rest // v339's review: its answers, as a question's lines are read
	var question []string
	for len(rest) > 0 && !askOption.MatchString(rest[0]) && !askChatRow.MatchString(rest[0]) {
		if t := model.JSTrim(strings.TrimLeft(model.JSTrim(rest[0]), "│")); t != "" {
			question = append(question, t)
		}
		rest = rest[1:]
	}
	head = head[:len(head)-len(rest)]
	s.question = strings.Join(question, " ")
	notesCol := -1 // the Notes line's column: lines under it at that column go on with its text
	optCol := -1   // the last option's text column: a line indented to it goes on with it, even one reading "2. …"
	// rows under its hint are another menu's, which a dialog drawn as text above it (a command a permission prompt shows)
	// would take their digits for: that is no dialog this reads
	below := func(i int) bool { return slices.ContainsFunc(rest[i+1:], askOption.MatchString) }
list:
	for i, l := range rest {
		t := model.JSTrim(l)
		indent := indentOf(l)
		switch {
		case s.chat != nil && menuHint.MatchString(model.ASCIILower(l)) && below(i):
			return nil
		case s.chat != nil && menuHint.MatchString(model.ASCIILower(l)):
			return s // the hint: only under Chat about this, as a preview or notes may hold its words
		case s.v339 && hint339(l, optCol) && below(i):
			return nil
		case s.v339 && hint339(l, optCol):
			s.hint = true
			break list
		case t == "" || askRule.MatchString(l):
			notesCol = -1
		case askChatRow.MatchString(l):
			m := askChatRow.FindStringSubmatch(l)
			s.chat = &askRow{label: "Chat about this", cursor: m[1] != ""}
			s.chatNum, _ = strconv.Atoi(m[2])
		case askNextRow.MatchString(l):
			m := askNextRow.FindStringSubmatch(l)
			s.next = &askRow{label: m[2], cursor: m[1] != ""}
		case askOption.MatchString(l) && (optCol < 0 || indent < optCol):
			m := askOption.FindStringSubmatch(l)
			if n, _ := strconv.Atoi(m[2]); n != len(s.options)+1 {
				return nil // not a list this reads
			}
			optCol = len([]rune(l)) - len([]rune(m[3]))
			row := askRow{label: m[3], cursor: m[1] != ""}
			if cut := askBox.ReplaceAllLiteralString(row.label, ""); cut != row.label {
				row.label, s.preview = cut, true
			}
			if c := askCheck.FindStringSubmatch(row.label); c != nil {
				row.label, row.checked, s.boxes = c[2], c[1] != " ", true
			}
			row.label = model.JSTrim(strings.TrimSuffix(row.label, " ✔"))
			s.options = append(s.options, row)
		case s.preview && askNotes.MatchString(l): // under the preview's box: without one, a description's words
			m := askNotes.FindStringSubmatch(l)
			s.preview, s.notesShown, notesCol = true, true, len([]rune(m[1]))
			switch m[2] {
			case askNotesOpen:
				s.notesOpen = true
			case askNotesIdle:
			default:
				s.notes = m[2]
			}
		case strings.IndexAny(t, "┌│└") == 0:
			// a line of the preview's box
		case notesCol >= 0 && indent >= notesCol:
			s.notes += " " + t // its notes, wrapped
		case len(s.options) > 0 && s.next == nil && s.chat == nil:
			last := &s.options[len(s.options)-1]
			last.more = model.JSTrim(last.more + " " + t)
		}
	}
	// v339's Submit tab: these two rows alone (a question's tab has at least two options and Type something)
	if s.v339 && s.hint && len(s.options) == 2 && s.next == nil && s.options[0].label == "Submit answers" && s.options[1].label == "Cancel" {
		as := answers339(head)
		return &askScreen{v339: true, review: true, submit: 1, answers: as, unanswered: slices.Contains(as, "")}
	}
	return s
}

// answers339 reads v339's review: "<header>:  <answer>" at the tabs' indent, a long answer wrapped under its column and
// a pick's "Note: …" under it read with it (a note this answer didn't give then differs), "Not answered" left out of
// its line by askText.
func answers339(lines []string) (answers []string) {
	col := -1
	for _, l := range lines {
		switch m := askAnswer.FindStringSubmatch(l); {
		case model.JSTrim(l) == "":
		case m != nil && (col < 0 || indentOf(l) == col):
			col = indentOf(l)
			answers = append(answers, model.JSTrim(m[1]))
		case len(answers) > 0:
			answers[len(answers)-1] += " " + model.JSTrim(l)
		}
	}
	return answers
}

// parseReview reads the Submit tab's answers and its Submit answers. A long question's lines start with │ there too
// (" │ ● <question>", " │   <its next line>": testdata/ask-dialog/review-long.txt), as on its own tab. Its two rows
// are the screen's last (others under them are another menu's: parseAsk's below), or there is no Submit answers.
func (s *askScreen) parseReview(lines []string) {
	inAnswer, rows := false, 0
	for _, l := range lines {
		t := model.JSTrim(strings.TrimLeft(model.JSTrim(l), "│"))
		switch {
		case strings.HasPrefix(t, "●"):
			s.answers, inAnswer = append(s.answers, ""), false
		case strings.HasPrefix(t, "→") && len(s.answers) > 0:
			s.answers[len(s.answers)-1], inAnswer = model.JSTrim(strings.TrimPrefix(t, "→")), true
		case strings.HasPrefix(t, "⚠") && strings.Contains(t, "unanswered"):
			s.unanswered = true
		case askOption.MatchString(l):
			m := askOption.FindStringSubmatch(l)
			if model.JSTrim(m[3]) == "Submit answers" {
				s.submit, _ = strconv.Atoi(m[2])
			}
			inAnswer, rows = false, rows+1
		case inAnswer && t != "":
			s.answers[len(s.answers)-1] += " " + t
		}
	}
	if rows != 2 {
		s.submit = 0
	}
}

// squash is s without its whitespace or the │ a long question's lines start with: what a wrap at any width keeps.
func squash(s string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsSpace(r) || r == '│' {
			return -1
		}
		return r
	}, s)
}

// labelShows: the label drawn is want's (its start: a long one wraps, and the preview form cuts one short with …).
func labelShows(drawn, want string) bool {
	d := squash(strings.TrimSuffix(model.JSTrim(drawn), "…"))
	return d != "" && strings.HasPrefix(squash(want), d)
}

// hasPreview: the question is drawn in the preview form.
func hasPreview(q model.AskQuestion) bool {
	return slices.ContainsFunc(q.Options, func(o model.AskOption) bool { return o.Preview != "" })
}

// shows: s draws q (its text, and its options by number).
func (s *askScreen) shows(q model.AskQuestion) bool {
	n := len(q.Options)
	if !hasPreview(q) {
		n++ // Type something
	}
	// read whole: Chat about this, and with previews the Notes line, are drawn under the options (v339: the hint)
	whole := s.chat != nil
	if s.v339 {
		whole = s.hint
	}
	if s.review || !whole || squash(s.question) != squash(q.Question) || len(s.options) != n || s.boxes != q.MultiSelect ||
		s.preview != hasPreview(q) || s.notesShown != hasPreview(q) {
		return false
	}
	for i, o := range q.Options {
		if !labelShows(s.options[i].label, o.Label) {
			return false
		}
	}
	return true
}

// askTab is the tab s shows: a question's index, len(qs) for the review, -1 for none (or a question not of qs).
func askTab(s *askScreen, qs []model.AskQuestion) int {
	switch {
	case s == nil:
		return -1
	case s.review:
		return len(qs)
	}
	return slices.IndexFunc(qs, s.shows)
}

// cursorAt is the focused row: 1… an option (Type something last), then Next, then Chat about this; 0 none. With
// previews the option keeps its ❯ while Chat about this has the focus.
func (s *askScreen) cursorAt() int {
	if s.chat != nil && s.chat.cursor {
		return s.chatAt()
	}
	for i, r := range s.options {
		if r.cursor {
			return i + 1
		}
	}
	if s.next != nil && s.next.cursor {
		return len(s.options) + 1
	}
	return 0
}

func (s *askScreen) chatAt() int {
	if s.next != nil {
		return len(s.options) + 2
	}
	return len(s.options) + 1
}

// typed is what the Type something row holds ("" for its placeholder, which askText leaves out).
func (s *askScreen) typed() string {
	r := s.options[len(s.options)-1]
	return model.JSTrim(r.label + " " + r.more)
}

// Key is one input: a raw keystroke (pane.send_text) or text pasted into an open field (pane.send_input: bracketed,
// so none of it reads as a key).
type Key struct{ Raw, Paste string }

var (
	keyUp    = Key{Raw: "\u001b[A"}
	keyDown  = Key{Raw: "\u001b[B"}
	keyRight = Key{Raw: "\u001b[C"}
	keyLeft  = Key{Raw: "\u001b[D"}
	keyEnter = Key{Raw: "\r"}
	keyEsc   = Key{Raw: "\u001b"}
)

func digitKey(n int) Key { return Key{Raw: strconv.Itoa(n)} }

// toward is the arrow from row at to row to.
func toward(at, to int) Key {
	if to < at {
		return keyUp
	}
	return keyDown
}

// Answer is one question's answer: the options picked (their labels), the text for Type something, the notes on a
// preview's choice.
type Answer struct {
	Pick  []string `json:"pick"`
	Text  string   `json:"text"`
	Notes string   `json:"notes"`
}

// Error: the screen isn't what the next key is for. No key goes then.
type Error struct{ msg string }

func (e *Error) Error() string { return e.msg }

func askErr(format string, a ...any) error { return &Error{fmt.Sprintf(format, a...)} }

// askNext is the next key for the dialog s shows, having sent the keys of questions before qi (qi == len(qs): all,
// so the review's submit is next; past it, done). chat: refuse them all with Chat about this (done once qi > 0).
// advance: the key finishes question qi (it moves the dialog on).
func askNext(s *askScreen, qs []model.AskQuestion, as []Answer, qi int, chat bool) (key Key, advance, done bool, err error) {
	n := len(qs)
	switch {
	case !chat && qi == n && s != nil && s.review:
		key, err = s.reviewKey(qs, as)
		return key, err == nil, false, err
	case chat && qi > 0, qi > n, qi == n && n == 1: // one question alone: its answer submits it (2.1.332 reviews a multiSelect one: above)
		if s != nil { // a key from the PC may have taken the last one's place
			return key, false, false, askErr("the dialog is still open after the answer")
		}
		return key, false, true, nil
	case s == nil:
		return key, false, false, askErr("the question is no longer on the screen")
	case s.review:
		return keyLeft, false, false, nil // back to a question
	}
	k := slices.IndexFunc(qs, s.shows)
	if k < 0 {
		return key, false, false, askErr("the screen shows a question this answer isn't for")
	}
	cur := s.cursorAt()
	if cur == 0 {
		return key, false, false, askErr("no row of %q is focused", qs[k].Header)
	}
	if chat {
		switch {
		case s.v339:
			// no Chat about this from 2.1.339: Esc refuses them all, ending the turn (and leaves every tab's typed text in
			// the agent's input, which the message after it clears)
			return keyEsc, true, false, nil
		case cur == s.chatAt():
			return keyEnter, true, false, nil
		}
		return keyDown, false, false, nil
	}
	if k != qi {
		if !s.preview && cur == len(s.options) {
			return keyUp, false, false, nil // out of Type something first: there an arrow moves in its text
		}
		if k < qi {
			return keyRight, false, false, nil
		}
		return keyLeft, false, false, nil
	}
	key, advance, err = s.answerKey(qs[qi], as[qi], cur)
	return key, advance, false, err
}

// answerKey is the next key toward answer a of question q, which s shows with row cur focused.
func (s *askScreen) answerKey(q model.AskQuestion, a Answer, cur int) (Key, bool, error) {
	pick := func(label string) int {
		return slices.IndexFunc(q.Options, func(o model.AskOption) bool { return o.Label == label }) + 1
	}
	ts := len(s.options) // Type something's row
	switch {
	case s.preview:
		p := pick(a.Pick[0])
		switch {
		case cur != p:
			return toward(cur, p), false, nil
		case squash(s.notes) == squash(a.Notes):
			return keyEnter, true, nil // picks it, its notes with it, and moves on
		case s.notes != "":
			return Key{}, false, askErr("the notes on %q hold other text", q.Header)
		case s.notesOpen:
			return Key{Paste: a.Notes}, false, nil
		}
		return Key{Raw: "n"}, false, nil
	case a.Text != "" && squash(s.typed()) != squash(a.Text):
		switch {
		case cur != ts:
			return toward(cur, ts), false, nil
		case s.typed() != "":
			return Key{}, false, askErr("Type something on %q holds other text", q.Header)
		}
		return Key{Paste: a.Text}, false, nil
	case !q.MultiSelect && a.Text != "":
		if cur != ts {
			return toward(cur, ts), false, nil
		}
		return keyEnter, true, nil
	case !q.MultiSelect:
		if s.v339 && s.typed() != "" {
			return Key{}, false, askErr("Type something on %q holds text, which 2.1.339 sends as notes on the pick", q.Header)
		}
		if cur >= ts {
			return keyUp, false, nil // a digit there would go into the text
		}
		return digitKey(pick(a.Pick[0])), true, nil
	}
	// typing ticks Type something; its digit was only seen ticking it empty: one holding text whose tick is wrong is
	// refused before any key
	if s.typed() != "" && s.options[ts-1].checked != (a.Text != "") {
		return Key{}, false, askErr("Type something on %q holds text this answer doesn't tick", q.Header)
	}
	for i, r := range s.options {
		want := a.Text != "" // Type something's
		if i < len(q.Options) {
			want = slices.Contains(a.Pick, q.Options[i].Label)
		}
		switch {
		case r.checked == want:
			continue
		case cur >= ts:
			return keyUp, false, nil
		}
		return digitKey(i + 1), false, nil // ticks or unticks it; the focus stays
	}
	switch at := ts + 1; {
	case s.next == nil:
		return Key{}, false, askErr("%q has no Next row", q.Header)
	case cur != at:
		return toward(cur, at), false, nil
	}
	return keyEnter, true, nil
}

// reviewKey checks the review lists each question with its answer, then submits.
func (s *askScreen) reviewKey(qs []model.AskQuestion, as []Answer) (Key, error) {
	if s.unanswered || len(s.answers) != len(qs) || s.submit == 0 {
		return Key{}, askErr("the review doesn't list every question answered")
	}
	for i, q := range qs {
		var want []string
		for _, o := range q.Options { // in the options' order, the text last
			if slices.Contains(as[i].Pick, o.Label) {
				want = append(want, o.Label)
			}
		}
		if as[i].Text != "" {
			want = append(want, as[i].Text)
		}
		if !sameAnswer(s.answers[i], want, q.MultiSelect) {
			return Key{}, askErr("the review lists another answer to %q", q.Header)
		}
	}
	return digitKey(s.submit), nil
}

// sameAnswer: the review's answer is want's: a single-select question's as typed; a multi-select one's items in any
// order, ", "-joined, one holding a comma quoted with its quotes and backslashes escaped (`bug, "see \"docs\", later"`;
// one holding a quote alone wasn't seen), compared as comma-separated parts with every quote and backslash left out of
// both.
func sameAnswer(shown string, want []string, multi bool) bool {
	if !multi {
		return len(want) == 1 && squash(shown) == squash(want[0])
	}
	parts := func(s string) []string {
		p := strings.Split(strings.NewReplacer(`\`, "", `"`, "").Replace(s), ",")
		for i := range p {
			p[i] = squash(p[i])
		}
		slices.Sort(p)
		return p
	}
	return slices.Equal(parts(shown), parts(strings.Join(want, ",")))
}
