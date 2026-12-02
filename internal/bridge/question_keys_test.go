package bridge

// question_keys.go on the dialog as Claude Code 2.1.332 drew it (testdata/ask-dialog: tmux captures of a throwaway
// session, cut to the dialog, its questions made up for the capture).

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

var (
	qBase = AskQuestion{Question: "Which branch should the page go on?", Header: "Base", Options: []AskOption{
		{Label: "main", Description: "Ship it with the next release"}, {Label: "docs/api", Description: "Keep it on its own branch"},
		{Label: "A new branch", Description: "From main"}}}
	qSections = AskQuestion{Question: "Which sections should the page have?", Header: "Sections", MultiSelect: true, Options: []AskOption{
		{Label: "Fields", Description: "Each field and its type"}, {Label: "Examples", Description: "A request and its answer"},
		{Label: "Errors", Description: "The error codes"}}}
	qLayout = AskQuestion{Question: "How should the fields be laid out?", Header: "Layout", Options: []AskOption{
		{Label: "Table", Description: "One row per field", Preview: "| name | type |\n| id   | text |"},
		{Label: "List", Description: "One bullet per field", Preview: "- name: type\n- id: text"}}}
	threeQs  = []AskQuestion{qBase, qSections, qLayout}
	quotedQs = []AskQuestion{{Question: "Which branch?", Header: "Base", Options: []AskOption{{Label: "main"}, {Label: "dev"}}},
		{Question: "Which tags apply?", Header: "Tags", MultiSelect: true, Options: []AskOption{{Label: "bug"}, {Label: "docs"}}}}
	// four long single-select questions (review-long.txt): the review draws each after a │; the last two answered by typing
	longQs = []AskQuestion{
		{Question: "Which branch should the new documentation page about the export format go on, given that the release branch is frozen until the end of the week?",
			Header: "Base", Options: []AskOption{{Label: "main"}, {Label: "docs"}}},
		{Question: "Who should review the page once it is written, and should the reviewer also check the examples against the API?",
			Header: "Owner", Options: []AskOption{{Label: "The docs team"}, {Label: "The API team"}}},
		{Question: "このページの見出しは「エクスポート形式」と「書き出し形式」のどちらにしますか？ Note that the glossary already uses one of them in two other pages, so changing it later means editing those pages too.",
			Header: "Wording", Options: []AskOption{{Label: "Export format"}, {Label: "Write-out format"}}},
		{Question: "When should the page be published, relative to the release that ships the export format, and should it be announced?",
			Header: "Release", Options: []AskOption{{Label: "With the release"}, {Label: "After the release"}}}}
	longAs = []askAnswer{{Pick: []string{"main"}}, {Pick: []string{"The API team"}}, {Text: "どちらでもなく「出力形式」にする"}, {Text: "リリースの翌日に公開して、告知はしない"}}
)

func dialog(t *testing.T, name string) string {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("..", "..", "testdata", "ask-dialog", name))
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestParseAsk(t *testing.T) {
	labels := func(s *askScreen) (out []string) {
		for _, r := range s.options {
			out = append(out, r.label)
		}
		return out
	}
	checked := func(s *askScreen) (out []bool) {
		for _, r := range s.options {
			out = append(out, r.checked)
		}
		return out
	}

	s := parseAsk(dialog(t, "q1.txt"))
	if s == nil || !s.shows(qBase) || s.cursorAt() != 1 || s.chatNum != 5 || s.boxes || s.preview || s.typed() != "" {
		t.Fatalf("q1: %+v", s)
	}
	if want := []string{"main", "docs/api", "A new branch", "Type something."}; !slices.Equal(labels(s), want) {
		t.Errorf("q1 labels: %q", labels(s))
	}
	if s := parseAsk(dialog(t, "q1-typed.txt")); !s.shows(qBase) || s.cursorAt() != 4 || s.typed() != "docs/x" {
		t.Errorf("q1-typed: %+v", s)
	}
	if s := parseAsk(dialog(t, "q1-again.txt")); !s.shows(qBase) || s.typed() != "docs/x" { // "docs/x ✔"
		t.Errorf("q1-again: %+v", s)
	}
	for _, name := range []string{"q2.txt", "q2-fresh.ansi"} {
		if s := parseAsk(dialog(t, name)); !s.shows(qSections) || s.next == nil || s.next.label != "Next" || !slices.Equal(checked(s), []bool{false, false, false, false}) {
			t.Errorf("%s: %+v", name, s)
		}
	}
	if s := parseAsk(dialog(t, "q2-checked.txt")); !slices.Equal(checked(s), []bool{true, false, true, false}) || s.cursorAt() != 1 {
		t.Errorf("q2-checked: %+v", s)
	}
	if s := parseAsk(dialog(t, "q2-typed.txt")); !s.shows(qSections) || s.typed() != "Glossary" || s.cursorAt() != 4 || !s.options[3].checked {
		t.Errorf("q2-typed: %+v", s)
	}
	if s := parseAsk(dialog(t, "q2-next.txt")); s.cursorAt() != 5 || s.chatAt() != 6 {
		t.Errorf("q2-next: %+v", s)
	}
	s = parseAsk(dialog(t, "q3.txt"))
	if !s.shows(qLayout) || !s.preview || s.chatNum != 0 || s.notes != "" || s.notesOpen || s.cursorAt() != 1 || s.chatAt() != 3 {
		t.Errorf("q3: %+v", s)
	}
	if s := parseAsk(dialog(t, "q3-notes-open.txt")); !s.notesOpen || s.notes != "" || s.cursorAt() != 2 {
		t.Errorf("q3-notes-open: %+v", s)
	}
	if s := parseAsk(dialog(t, "q3-notes.txt")); s.notes != "keep it short 3" || s.notesOpen {
		t.Errorf("q3-notes: %+v", s)
	}
	if s := parseAsk(dialog(t, "q3-again.txt")); !s.shows(qLayout) || s.cursorAt() != 2 { // "List ✔"
		t.Errorf("q3-again: %+v", s)
	}
	s = parseAsk(dialog(t, "review.txt"))
	if !s.review || s.unanswered || s.submit != 1 || !slices.Equal(s.answers, []string{"docs/x", "Fields, Errors, Glossary", "List"}) {
		t.Errorf("review: %+v", s)
	}
	if s := parseAsk(dialog(t, "review-unanswered.txt")); !s.review || !s.unanswered || len(s.answers) != 0 {
		t.Errorf("review-unanswered: %+v", s)
	}
	// long questions: each after a │, wrapped onto a line of its own after one too
	s = parseAsk(dialog(t, "review-long.txt"))
	if !s.review || s.unanswered || s.submit != 1 || !slices.Equal(s.answers, []string{"main", "The API team", longAs[2].Text, longAs[3].Text}) {
		t.Errorf("review-long: %+v", s)
	}
	// one single-select question: a header, no tabs
	fruit := AskQuestion{Question: "Which fruit should go first?", Header: "Fruit", Options: []AskOption{{Label: "apple"}, {Label: "banana"}}}
	if s := parseAsk(dialog(t, "one.txt")); !s.shows(fruit) || s.chatNum != 4 {
		t.Errorf("one: %+v", s)
	}
	tags := AskQuestion{Question: "Which tags apply?", Header: "Tags", MultiSelect: true, Options: []AskOption{{Label: "bug"}, {Label: "docs"}, {Label: "ui"}}}
	if s := parseAsk(dialog(t, "one-multi-submit.txt")); !s.shows(tags) || s.next.label != "Submit" || s.cursorAt() != 5 {
		t.Errorf("one-multi-submit: %+v", s)
	}
	// with previews, the option keeps its ❯ while Chat about this has the focus
	shape := AskQuestion{Question: "Which shape should the badge have?", Header: "Shape", Options: []AskOption{
		{Label: "Round", Preview: "( 3 )"}, {Label: "Square", Preview: "[ 3 ]"}}}
	if s := parseAsk(dialog(t, "preview-chat.txt")); !s.shows(shape) || s.cursorAt() != s.chatAt() {
		t.Errorf("preview-chat: %+v", s)
	}
	// a narrow pane: a long question's lines start with │, a preview's box wraps, the hint takes two lines
	scope := AskQuestion{Question: "Should the new page also cover the older endpoints that the phone app still calls today, or only the new ones?",
		Header: "Scope", Options: []AskOption{{Label: "Only new"}, {Label: "Both"}}}
	format := AskQuestion{Question: "Which example format?", Header: "Format", Options: []AskOption{
		{Label: "JSON", Preview: `{"id": "a1", "text": "buy milk"}`}, {Label: "curl", Preview: "curl -X POST localhost:8390/api/todos -d @todo.json"}}}
	if s := parseAsk(dialog(t, "narrow.txt")); !s.shows(scope) {
		t.Errorf("narrow: %+v", s)
	}
	if s := parseAsk(dialog(t, "narrow-preview.txt")); !s.shows(format) || s.shows(scope) {
		t.Errorf("narrow-preview: %+v", s)
	}
	// a preview or notes holding the hint's words: still read to Chat about this
	boxed := strings.Replace(dialog(t, "preview-chat.txt"), "└", "│ Enter to select · Esc to cancel           │\n"+strings.Repeat(" ", 34)+"└", 1)
	if s := parseAsk(boxed); !s.shows(shape) || s.cursorAt() != s.chatAt() {
		t.Errorf("a preview with the hint's words: %+v", s)
	}
	noted := strings.Replace(dialog(t, "q3-notes.txt"), "keep it short 3", "keep it short, esc to cancel", 1)
	if s := parseAsk(noted); !s.shows(qLayout) || s.notes != "keep it short, esc to cancel" {
		t.Errorf("notes with the hint's words: %+v", s)
	}
	if s := parseAsk(strings.Replace(dialog(t, "q3.txt"), "  Chat about this", "", 1)); s.shows(qLayout) {
		t.Error("a dialog without its Chat about this row read as whole")
	}
	// not this dialog
	if s := parseAsk(dialog(t, "permission.txt")); s != nil {
		t.Errorf("a permission prompt read as a question: %+v", s)
	}
	if review := dialog(t, "review.txt"); askRegion(review+"\n\n  a line drawn under it") != askRegion(review) {
		t.Error("the review's part of the screen runs past its last row")
	}
	if parseAsk("") != nil || askRegion(dialog(t, "permission.txt")) != "" {
		t.Error("a screen without the dialog has one")
	}
}

func TestAskNext(t *testing.T) {
	type want struct {
		key           askKey
		advance, done bool
		err           bool
	}
	ans := func(pick ...string) askAnswer { return askAnswer{Pick: pick} }
	sections := askAnswer{Pick: []string{"Fields", "Errors"}, Text: "Glossary"}
	listNotes := askAnswer{Pick: []string{"List"}, Notes: "keep it short 3"}
	three := []askAnswer{{Text: "docs/x"}, sections, listNotes}
	for _, c := range []struct {
		name, screen string
		qs           []AskQuestion
		as           []askAnswer
		qi           int
		chat         bool
		want         want
	}{
		{"single: its digit", "q1.txt", threeQs, []askAnswer{ans("docs/api"), sections, listNotes}, 0, false, want{key: digitKey(2), advance: true}},
		{"text: down to Type something", "q1.txt", threeQs, three, 0, false, want{key: keyDown}},
		{"text: typed, Enter", "q1-typed.txt", threeQs, three, 0, false, want{key: keyEnter, advance: true}},
		{"text: other text there", "q1-typed.txt", threeQs, []askAnswer{{Text: "docs/y"}, sections, listNotes}, 0, false, want{err: true}},
		{"single: out of the field before a digit", "q1-typed.txt", threeQs, []askAnswer{ans("main"), sections, listNotes}, 0, false, want{key: keyUp}},
		{"multi: to Type something first", "q2.txt", threeQs, three, 1, false, want{key: keyDown}},
		{"multi: out of the field before a tick", "q2-typed.txt", threeQs, []askAnswer{three[0], {Pick: []string{"Fields"}, Text: "Glossary"}, listNotes}, 1, false, want{key: keyUp}},
		{"multi: Type something holds text the answer hasn't", "q2-typed.txt", threeQs, []askAnswer{three[0], ans("Fields", "Errors"), listNotes}, 1, false, want{err: true}},
		{"multi: refused before any tick", "q2-typed.txt", threeQs, []askAnswer{three[0], ans("Examples"), listNotes}, 1, false, want{err: true}},
		{"multi: untick", "q2-checked.txt", threeQs, []askAnswer{three[0], ans("Fields"), listNotes}, 1, false, want{key: digitKey(3)}},
		{"multi: all set, down to Next", "q2-typed.txt", threeQs, three, 1, false, want{key: keyDown}},
		{"multi: Next", "q2-next.txt", threeQs, three, 1, false, want{key: keyEnter, advance: true}},
		{"preview: to its option", "q3.txt", threeQs, three, 2, false, want{key: keyDown}},
		{"preview: open the notes", "q3-list.txt", threeQs, three, 2, false, want{key: askKey{raw: "n"}}},
		{"preview: type the notes", "q3-notes-open.txt", threeQs, three, 2, false, want{key: askKey{paste: "keep it short 3"}}},
		{"preview: notes typed, Enter", "q3-notes.txt", threeQs, three, 2, false, want{key: keyEnter, advance: true}},
		{"preview: other notes there", "q3-notes.txt", threeQs, []askAnswer{three[0], sections, ans("List")}, 2, false, want{err: true}},
		{"preview: no notes, Enter", "q3-list.txt", threeQs, []askAnswer{three[0], sections, ans("List")}, 2, false, want{key: keyEnter, advance: true}},
		{"another tab: move", "q1.txt", threeQs, three, 1, false, want{key: keyRight}},
		{"another tab: out of the field first", "q1-typed.txt", threeQs, three, 1, false, want{key: keyUp}},
		{"all answered, a question shows: on to the review", "q3-notes.txt", threeQs, three, 3, false, want{key: keyRight}},
		{"review: submit", "review.txt", threeQs, three, 3, false, want{key: digitKey(1), advance: true}},
		{"review: another answer", "review.txt", threeQs, []askAnswer{ans("main"), sections, listNotes}, 3, false, want{err: true}},
		{"review: a quoted typed text", "review-quoted.txt", quotedQs, []askAnswer{{Text: `ship it, then "tag" it`}, {Pick: []string{"bug"}, Text: `see "docs", later`}}, 2, false, want{key: digitKey(1), advance: true}},
		{"review: another typed text", "review-quoted.txt", quotedQs, []askAnswer{{Text: `ship it, then "tag" it`}, {Pick: []string{"bug"}, Text: `see "docs" later`}}, 2, false, want{err: true}},
		{"review: unanswered", "review-unanswered.txt", threeQs, three, 3, false, want{err: true}},
		{"review: long questions, each after a │", "review-long.txt", longQs, longAs, 4, false, want{key: digitKey(1), advance: true}},
		{"review: long questions, another typed text", "review-long.txt", longQs, []askAnswer{longAs[0], longAs[1], longAs[2], {Text: "リリースと同時に公開する"}}, 4, false, want{err: true}},
		{"submitted", "permission.txt", threeQs, three, 4, false, want{done: true}},
		{"gone", "permission.txt", threeQs, three, 1, false, want{err: true}},
		{"another question", "one.txt", threeQs, three, 0, false, want{err: true}},
		{"chat: down to it", "q1.txt", threeQs, nil, 0, true, want{key: keyDown}},
		{"chat: from the review", "review.txt", threeQs, nil, 0, true, want{key: keyLeft}},
		{"chat: refused", "permission.txt", threeQs, nil, 1, true, want{done: true}},
		{"chat: still open after its Enter", "q1.txt", threeQs, nil, 1, true, want{err: true}},
		{"chat: a review after its Enter", "review.txt", threeQs, nil, 3, true, want{err: true}},
		{"submitted, but a question shows", "q1.txt", threeQs, three, 4, false, want{err: true}},
	} {
		key, advance, done, err := askNext(parseAsk(dialog(t, c.screen)), c.qs, c.as, c.qi, c.chat)
		if (err != nil) != c.want.err || key != c.want.key || advance != c.want.advance || done != c.want.done {
			t.Errorf("%s: %q advance %v done %v err %v, want %+v", c.name, key, advance, done, err, c.want)
		}
	}
	// one single-select question: its digit submits it, no review
	fruit := []AskQuestion{{Question: "Which fruit should go first?", Header: "Fruit", Options: []AskOption{{Label: "apple"}, {Label: "banana"}}}}
	if key, advance, _, err := askNext(parseAsk(dialog(t, "one.txt")), fruit, []askAnswer{ans("banana")}, 0, false); key != digitKey(2) || !advance || err != nil {
		t.Errorf("one: %q %v %v", key, advance, err)
	}
	if _, _, done, err := askNext(nil, fruit, []askAnswer{ans("banana")}, 1, false); !done || err != nil {
		t.Errorf("one, answered: done %v err %v", done, err)
	}
	// with previews, Chat about this focused: Enter there
	shape := []AskQuestion{{Question: "Which shape should the badge have?", Header: "Shape", Options: []AskOption{{Label: "Round", Preview: "( 3 )"}, {Label: "Square", Preview: "[ 3 ]"}}}}
	if key, advance, _, err := askNext(parseAsk(dialog(t, "preview-chat.txt")), shape, nil, 0, true); key != keyEnter || !advance || err != nil {
		t.Errorf("chat with previews: %q %v %v", key, advance, err)
	}
}

// The review's answer against the answer sent (testdata/ask-dialog/review-quoted.txt shows the quoting).
func TestSameAnswer(t *testing.T) {
	for _, c := range []struct {
		shown     string
		want      []string
		multi, ok bool
	}{
		{`bug, "see \"docs\", later"`, []string{"bug", `see "docs", later`}, true, true},
		{`Fields, Errors, Glossary`, []string{"Errors", "Fields", "Glossary"}, true, true},
		{`bug, 5" screen`, []string{"bug", `5" screen`}, true, true}, // quotes that don't pair
		{`5" screen, 6" monitor`, []string{`5" screen`, `6" monitor`}, true, true},
		{`5" screen, "see \"docs\", later"`, []string{`5" screen`, `see "docs", later`}, true, true},
		{`"a\\b, c"`, []string{`a\b, c`}, true, true},
		{`bug, \\server\share`, []string{"bug", `\\server\share`}, true, true}, // unquoted: as typed
		{`bug, a\"b`, []string{"bug", `a\"b`}, true, true},
		{`bug, docs`, []string{"bug"}, true, false},
		{`bug, "see \"docs\", later"`, []string{"bug", `see "docs" later`}, true, false},
		{`ship it, then "tag" it`, []string{`ship it, then "tag" it`}, false, true},
		{`ship it`, []string{`ship it, then`}, false, false},
	} {
		if got := sameAnswer(c.shown, slices.Clone(c.want), c.multi); got != c.ok {
			t.Errorf("sameAnswer(%q, %q): %v", c.shown, c.want, got)
		}
	}
}
