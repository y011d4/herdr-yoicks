package question

// keys.go on the dialog as Claude Code 2.1.332 drew it (testdata/ask-dialog: tmux captures of a throwaway session, cut
// to the dialog, its questions made up for the capture).

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/y011d4/herdr-yoicks/internal/model"
)

type (
	ask = model.AskQuestion
	opt = model.AskOption
)

var (
	qBase = ask{Question: "Which branch should the page go on?", Header: "Base", Options: []opt{
		{Label: "main", Description: "Ship it with the next release"}, {Label: "docs/api", Description: "Keep it on its own branch"},
		{Label: "A new branch", Description: "From main"}}}
	qSections = ask{Question: "Which sections should the page have?", Header: "Sections", MultiSelect: true, Options: []opt{
		{Label: "Fields", Description: "Each field and its type"}, {Label: "Examples", Description: "A request and its answer"},
		{Label: "Errors", Description: "The error codes"}}}
	qLayout = ask{Question: "How should the fields be laid out?", Header: "Layout", Options: []opt{
		{Label: "Table", Description: "One row per field", Preview: "| name | type |\n| id   | text |"},
		{Label: "List", Description: "One bullet per field", Preview: "- name: type\n- id: text"}}}
	threeQs  = []ask{qBase, qSections, qLayout}
	quotedQs = []ask{{Question: "Which branch?", Header: "Base", Options: []opt{{Label: "main"}, {Label: "dev"}}},
		{Question: "Which tags apply?", Header: "Tags", MultiSelect: true, Options: []opt{{Label: "bug"}, {Label: "docs"}}}}
	// four long single-select questions (review-long.txt): the review draws each after a │; the last two answered by typing
	longQs = []ask{
		{Question: "Which branch should the new documentation page about the export format go on, given that the release branch is frozen until the end of the week?",
			Header: "Base", Options: []opt{{Label: "main"}, {Label: "docs"}}},
		{Question: "Who should review the page once it is written, and should the reviewer also check the examples against the API?",
			Header: "Owner", Options: []opt{{Label: "The docs team"}, {Label: "The API team"}}},
		{Question: "このページの見出しは「エクスポート形式」と「書き出し形式」のどちらにしますか？ Note that the glossary already uses one of them in two other pages, so changing it later means editing those pages too.",
			Header: "Wording", Options: []opt{{Label: "Export format"}, {Label: "Write-out format"}}},
		{Question: "When should the page be published, relative to the release that ships the export format, and should it be announced?",
			Header: "Release", Options: []opt{{Label: "With the release"}, {Label: "After the release"}}}}
	longAs = []Answer{{Pick: []string{"main"}}, {Pick: []string{"The API team"}}, {Text: "どちらでもなく「出力形式」にする"}, {Text: "リリースの翌日に公開して、告知はしない"}}
	fruit  = ask{Question: "Which fruit should go first?", Header: "Fruit", Options: []opt{{Label: "apple"}, {Label: "banana"}}}
	shape  = ask{Question: "Which shape should the badge have?", Header: "Shape", Options: []opt{{Label: "Round", Preview: "( 3 )"}, {Label: "Square", Preview: "[ 3 ]"}}}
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
	tags := ask{Question: "Which tags apply?", Header: "Tags", MultiSelect: true, Options: []opt{{Label: "bug"}, {Label: "docs"}, {Label: "ui"}}}
	scope := ask{Question: "Should the new page also cover the older endpoints that the phone app still calls today, or only the new ones?",
		Header: "Scope", Options: []opt{{Label: "Only new"}, {Label: "Both"}}}
	format := ask{Question: "Which example format?", Header: "Format", Options: []opt{
		{Label: "JSON", Preview: `{"id": "a1", "text": "buy milk"}`}, {Label: "curl", Preview: "curl -X POST localhost:8390/api/todos -d @todo.json"}}}
	none := func(s *askScreen) bool { return true }
	for _, c := range []struct {
		name, screen string
		shows        *ask // nil: none of these
		ok           func(*askScreen) bool
	}{
		{"q1.txt", dialog(t, "q1.txt"), &qBase, func(s *askScreen) bool {
			return s.cursorAt() == 1 && s.chatNum == 5 && !s.boxes && !s.preview && s.typed() == "" &&
				slices.Equal(labels(s), []string{"main", "docs/api", "A new branch", ""})
		}},
		{"q1-typed.txt", dialog(t, "q1-typed.txt"), &qBase, func(s *askScreen) bool { return s.cursorAt() == 4 && s.typed() == "docs/x" }},
		{"q1-again.txt: its answer ✔", dialog(t, "q1-again.txt"), &qBase, func(s *askScreen) bool { return s.typed() == "docs/x" }},
		{"q2.txt", dialog(t, "q2.txt"), &qSections, func(s *askScreen) bool {
			return s.next != nil && s.next.label == "Next" && slices.Equal(checked(s), []bool{false, false, false, false})
		}},
		{"q2-fresh.ansi", dialog(t, "q2-fresh.ansi"), &qSections, func(s *askScreen) bool {
			return s.next.label == "Next" && slices.Equal(checked(s), []bool{false, false, false, false}) && s.typed() == ""
		}},
		{"placeholder.ansi: focused, dim", dialog(t, "placeholder.ansi"), &fruit, func(s *askScreen) bool { return s.cursorAt() == 3 && s.typed() == "" }},
		{"placeholder-typed.ansi: its words typed, plain", dialog(t, "placeholder-typed.ansi"), &fruit, func(s *askScreen) bool {
			return s.cursorAt() == 3 && s.typed() == "Type something."
		}},
		{"placeholder-multi.ansi: focused, dim", dialog(t, "placeholder-multi.ansi"), &quotedQs[1], func(s *askScreen) bool {
			return s.typed() == "" && slices.Equal(checked(s), []bool{false, false, false})
		}},
		{"placeholder-typed-multi.ansi", dialog(t, "placeholder-typed-multi.ansi"), &quotedQs[1], func(s *askScreen) bool {
			return s.typed() == "Type something" && slices.Equal(checked(s), []bool{false, false, true})
		}},
		{"a description reading as an option", strings.Replace(dialog(t, "q1.txt"), "     Keep it", "     2. Keep it", 1), &qBase, func(s *askScreen) bool {
			return len(s.options) == 4 && s.options[1].more == "2. Keep it on its own branch"
		}},
		{"a description reading as the Notes line", strings.Replace(dialog(t, "q1.txt"), "     Keep it", "     Notes: keep it", 1), &qBase, func(s *askScreen) bool {
			return !s.preview && s.options[1].more == "Notes: keep it on its own branch"
		}},
		{"q2-checked.txt", dialog(t, "q2-checked.txt"), &qSections, func(s *askScreen) bool {
			return slices.Equal(checked(s), []bool{true, false, true, false}) && s.cursorAt() == 1
		}},
		{"q2-typed.txt", dialog(t, "q2-typed.txt"), &qSections, func(s *askScreen) bool {
			return s.typed() == "Glossary" && s.cursorAt() == 4 && s.options[3].checked
		}},
		{"q2-next.txt", dialog(t, "q2-next.txt"), &qSections, func(s *askScreen) bool { return s.cursorAt() == 5 && s.chatAt() == 6 }},
		{"q3.txt", dialog(t, "q3.txt"), &qLayout, func(s *askScreen) bool {
			return s.preview && s.chatNum == 0 && s.notes == "" && !s.notesOpen && s.cursorAt() == 1 && s.chatAt() == 3
		}},
		{"q3-notes-open.txt", dialog(t, "q3-notes-open.txt"), &qLayout, func(s *askScreen) bool { return s.notesOpen && s.notes == "" && s.cursorAt() == 2 }},
		{"q3-notes.txt", dialog(t, "q3-notes.txt"), &qLayout, func(s *askScreen) bool { return s.notes == "keep it short 3" && !s.notesOpen }},
		{"q3-again.txt: its answer ✔", dialog(t, "q3-again.txt"), &qLayout, func(s *askScreen) bool { return s.cursorAt() == 2 }},
		{"review.txt", dialog(t, "review.txt"), nil, func(s *askScreen) bool {
			return s.review && !s.unanswered && s.submit == 1 && slices.Equal(s.answers, []string{"docs/x", "Fields, Errors, Glossary", "List"})
		}},
		{"review-unanswered.txt", dialog(t, "review-unanswered.txt"), nil, func(s *askScreen) bool { return s.review && s.unanswered && len(s.answers) == 0 }},
		{"review-long.txt: each question after a │", dialog(t, "review-long.txt"), nil, func(s *askScreen) bool {
			return s.review && !s.unanswered && s.submit == 1 && slices.Equal(s.answers, []string{"main", "The API team", longAs[2].Text, longAs[3].Text})
		}},
		{"one.txt: a header, no tabs", dialog(t, "one.txt"), &fruit, func(s *askScreen) bool { return s.chatNum == 4 }},
		{"one-multi-submit.txt", dialog(t, "one-multi-submit.txt"), &tags, func(s *askScreen) bool { return s.next.label == "Submit" && s.cursorAt() == 5 }},
		{"preview-chat.txt: the option keeps its ❯", dialog(t, "preview-chat.txt"), &shape, func(s *askScreen) bool { return s.cursorAt() == s.chatAt() }},
		{"narrow.txt: a long question after │", dialog(t, "narrow.txt"), &scope, none},
		{"narrow-preview.txt: the box wraps, the hint takes two lines", dialog(t, "narrow-preview.txt"), &format, func(s *askScreen) bool { return !s.shows(scope) }},
		{"a preview holding the hint's words", strings.Replace(dialog(t, "preview-chat.txt"), "└",
			"│ Enter to select · Esc to cancel           │\n"+strings.Repeat(" ", 34)+"└", 1), &shape, func(s *askScreen) bool { return s.cursorAt() == s.chatAt() }},
		{"notes holding the hint's words", strings.Replace(dialog(t, "q3-notes.txt"), "keep it short 3", "keep it short, esc to cancel", 1), &qLayout,
			func(s *askScreen) bool { return s.notes == "keep it short, esc to cancel" }},
		{"without its Chat about this row: not read whole", strings.Replace(dialog(t, "q3.txt"), "  Chat about this", "", 1), nil, func(s *askScreen) bool { return !s.shows(qLayout) }},
	} {
		s := parseAsk(c.screen)
		if s == nil || (c.shows != nil && !s.shows(*c.shows)) || !c.ok(s) {
			t.Errorf("%s: %+v", c.name, s)
		}
	}
	for _, screen := range []string{"", dialog(t, "permission.txt")} {
		if s := parseAsk(screen); s != nil {
			t.Errorf("a screen without the dialog read as one: %+v", s)
		}
	}
}

func TestAskRegion(t *testing.T) {
	if review := dialog(t, "review.txt"); askRegion(review+"\n\n  a line drawn under it") != askRegion(review) || askRegion(review) == "" {
		t.Error("the review's part of the screen isn't to its last row")
	}
	if q1 := dialog(t, "q1.txt"); askRegion(q1+"\n  status bar") != askRegion(q1) || !strings.HasSuffix(askRegion(q1), "Esc to cancel") {
		t.Error("a question's part of the screen isn't to its hint")
	}
	if askRegion(dialog(t, "placeholder.ansi")) == askRegion(dialog(t, "placeholder-typed.ansi")) {
		t.Error("typing the placeholder's words doesn't change the dialog's part of the screen")
	}
	if askRegion(dialog(t, "permission.txt")) != "" {
		t.Error("a screen without the dialog has a part of it")
	}
}

// The review draws the permission's countdown to its auto-block too (prompt_test.go's
// TestPromptIdentityIgnoresTheCountdown), between the answers and Submit answers: its ticking is no key's change, and
// it is no answer's text.
func TestReviewCountdown(t *testing.T) {
	review := dialog(t, "review.txt")
	at := func(time string) string {
		return strings.Replace(review, "\n\n❯ 1. Submit", "\n\n⚠ Claude Code will automatically block this request in "+time+
			", to avoid holding up an unattended session\n\n❯ 1. Submit", 1)
	}
	if askRegion(at("1:54")) != askRegion(at("1:53")) {
		t.Error("a second on, the review's part of the screen changed")
	}
	if got, want := parseAsk(at("1:54")), parseAsk(review); !slices.Equal(got.answers, want.answers) || got.submit != want.submit || got.unanswered {
		t.Errorf("answers %q, submit %d, unanswered %v", got.answers, got.submit, got.unanswered)
	}
}

func TestAskNext(t *testing.T) {
	type want struct {
		key           Key
		advance, done bool
		err           bool
	}
	ans := func(pick ...string) Answer { return Answer{Pick: pick} }
	sections := Answer{Pick: []string{"Fields", "Errors"}, Text: "Glossary"}
	listNotes := Answer{Pick: []string{"List"}, Notes: "keep it short 3"}
	three := []Answer{{Text: "docs/x"}, sections, listNotes}
	fruitTags, placeholderAs := []ask{fruit, quotedQs[1]}, []Answer{{Text: "Type something."}, {Text: "Type something"}}
	for _, c := range []struct {
		name, screen string
		qs           []ask
		as           []Answer
		qi           int
		chat         bool
		want         want
	}{
		{"single: its digit", "q1.txt", threeQs, []Answer{ans("docs/api"), sections, listNotes}, 0, false, want{key: digitKey(2), advance: true}},
		{"text: down to Type something", "q1.txt", threeQs, three, 0, false, want{key: keyDown}},
		{"text: typed, Enter", "q1-typed.txt", threeQs, three, 0, false, want{key: keyEnter, advance: true}},
		{"text: other text there", "q1-typed.txt", threeQs, []Answer{{Text: "docs/y"}, sections, listNotes}, 0, false, want{err: true}},
		{"single: out of the field before a digit", "q1-typed.txt", threeQs, []Answer{ans("main"), sections, listNotes}, 0, false, want{key: keyUp}},
		{"multi: to Type something first", "q2.txt", threeQs, three, 1, false, want{key: keyDown}},
		{"multi: out of the field before a tick", "q2-typed.txt", threeQs, []Answer{three[0], {Pick: []string{"Fields"}, Text: "Glossary"}, listNotes}, 1, false, want{key: keyUp}},
		{"multi: Type something holds text the answer hasn't", "q2-typed.txt", threeQs, []Answer{three[0], ans("Fields", "Errors"), listNotes}, 1, false, want{err: true}},
		{"multi: refused before any tick", "q2-typed.txt", threeQs, []Answer{three[0], ans("Examples"), listNotes}, 1, false, want{err: true}},
		{"multi: untick", "q2-checked.txt", threeQs, []Answer{three[0], ans("Fields"), listNotes}, 1, false, want{key: digitKey(3)}},
		{"multi: all set, down to Next", "q2-typed.txt", threeQs, three, 1, false, want{key: keyDown}},
		{"multi: Next", "q2-next.txt", threeQs, three, 1, false, want{key: keyEnter, advance: true}},
		{"text: the placeholder's words, into the empty field", "placeholder.ansi", fruitTags, placeholderAs, 0, false, want{key: Key{Paste: "Type something."}}},
		{"text: the placeholder's words typed, Enter", "placeholder-typed.ansi", fruitTags, placeholderAs, 0, false, want{key: keyEnter, advance: true}},
		{"multi: the placeholder's words typed, down to Submit", "placeholder-typed-multi.ansi", fruitTags, placeholderAs, 1, false, want{key: keyDown}},
		{"preview: to its option", "q3.txt", threeQs, three, 2, false, want{key: keyDown}},
		{"preview: open the notes", "q3-list.txt", threeQs, three, 2, false, want{key: Key{Raw: "n"}}},
		{"preview: type the notes", "q3-notes-open.txt", threeQs, three, 2, false, want{key: Key{Paste: "keep it short 3"}}},
		{"preview: notes typed, Enter", "q3-notes.txt", threeQs, three, 2, false, want{key: keyEnter, advance: true}},
		{"preview: other notes there", "q3-notes.txt", threeQs, []Answer{three[0], sections, ans("List")}, 2, false, want{err: true}},
		{"preview: no notes, Enter", "q3-list.txt", threeQs, []Answer{three[0], sections, ans("List")}, 2, false, want{key: keyEnter, advance: true}},
		{"another tab: move", "q1.txt", threeQs, three, 1, false, want{key: keyRight}},
		{"another tab: out of the field first", "q1-typed.txt", threeQs, three, 1, false, want{key: keyUp}},
		{"all answered, a question shows: on to the review", "q3-notes.txt", threeQs, three, 3, false, want{key: keyRight}},
		{"review: submit", "review.txt", threeQs, three, 3, false, want{key: digitKey(1), advance: true}},
		{"review: another answer", "review.txt", threeQs, []Answer{ans("main"), sections, listNotes}, 3, false, want{err: true}},
		{"review: a quoted typed text", "review-quoted.txt", quotedQs, []Answer{{Text: `ship it, then "tag" it`}, {Pick: []string{"bug"}, Text: `see "docs", later`}}, 2, false, want{key: digitKey(1), advance: true}},
		{"review: another typed text", "review-quoted.txt", quotedQs, []Answer{{Text: `ship it, then "tag" it`}, {Pick: []string{"bug"}, Text: `see "docs" later`}}, 2, false, want{err: true}},
		{"review: unanswered", "review-unanswered.txt", threeQs, three, 3, false, want{err: true}},
		{"review: long questions, each after a │", "review-long.txt", longQs, longAs, 4, false, want{key: digitKey(1), advance: true}},
		{"review: long questions, another typed text", "review-long.txt", longQs, []Answer{longAs[0], longAs[1], longAs[2], {Text: "リリースと同時に公開する"}}, 4, false, want{err: true}},
		{"submitted", "permission.txt", threeQs, three, 4, false, want{done: true}},
		{"gone", "permission.txt", threeQs, three, 1, false, want{err: true}},
		{"another question", "one.txt", threeQs, three, 0, false, want{err: true}},
		{"submitted, but a question shows", "q1.txt", threeQs, three, 4, false, want{err: true}},
		{"one single-select question: its digit submits it", "one.txt", []ask{fruit}, []Answer{ans("banana")}, 0, false, want{key: digitKey(2), advance: true}},
		{"one single-select question, answered: done", "permission.txt", []ask{fruit}, []Answer{ans("banana")}, 1, false, want{done: true}},
		{"chat: down to it", "q1.txt", threeQs, nil, 0, true, want{key: keyDown}},
		{"chat: from the review", "review.txt", threeQs, nil, 0, true, want{key: keyLeft}},
		{"chat: with previews, Chat about this focused", "preview-chat.txt", []ask{shape}, nil, 0, true, want{key: keyEnter, advance: true}},
		{"chat: refused", "permission.txt", threeQs, nil, 1, true, want{done: true}},
		{"chat: still open after its Enter", "q1.txt", threeQs, nil, 1, true, want{err: true}},
		{"chat: a review after its Enter", "review.txt", threeQs, nil, 3, true, want{err: true}},
	} {
		key, advance, done, err := askNext(parseAsk(dialog(t, c.screen)), c.qs, c.as, c.qi, c.chat)
		if (err != nil) != c.want.err || key != c.want.key || advance != c.want.advance || done != c.want.done {
			t.Errorf("%s: %q advance %v done %v err %v, want %+v", c.name, key, advance, done, err, c.want)
		}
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
