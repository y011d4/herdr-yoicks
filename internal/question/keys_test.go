package question

// keys.go on the dialog as Claude Code 2.1.332 drew it, and 2.1.339 (testdata/ask-dialog's v341-* and v339-*: 2.1.341
// and 2.1.339), as tmux captures of a throwaway session, cut to the dialog, its questions made up for the capture.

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
	tags   = ask{Question: "Which tags apply?", Header: "Tags", MultiSelect: true, Options: []opt{{Label: "bug"}, {Label: "docs"}, {Label: "ui"}}}
	// Claude Code 2.1.339's tool takes no previews (testdata/ask-dialog/v341-*: 2.1.341 as captured, v339-q1.txt 2.1.339)
	qs339       = []ask{qBase, qSections, fruit}
	longAs339   = []Answer{{Pick: []string{"main"}}, {Pick: []string{"The API team"}}, {Text: "どちらでもなく「出力形式」にする。用語集の二つのページもあわせて直し、古い見出しからのリンクが切れないように、リダイレクトを置いておく"}, {Text: "Publish it the day after the release, once the export format is live for everyone, and do not announce it separately: the release notes link to it"}}
	quotedAs339 = []Answer{{Text: `ship it, then "tag" it`}, {Pick: []string{"bug"}, Text: `see "docs", later`}}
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
		{"v341-q1.txt", dialog(t, "v341-q1.txt"), &qBase, func(s *askScreen) bool {
			return s.v339 && s.hint && !s.alone && s.chat == nil && s.cursorAt() == 1 && !s.boxes && s.typed() == "" &&
				slices.Equal(labels(s), []string{"main", "docs/api", "A new branch", ""})
		}},
		{"v339-q1.txt: its hint capitalised", dialog(t, "v339-q1.txt"), &qBase, func(s *askScreen) bool { return s.v339 && s.cursorAt() == 1 }},
		{"v341-placeholder.ansi: focused, dim", dialog(t, "v341-placeholder.ansi"), &qBase, func(s *askScreen) bool { return s.cursorAt() == 4 && s.typed() == "" }},
		{"v341-placeholder-typed.ansi: its words typed, plain", dialog(t, "v341-placeholder-typed.ansi"), &fruit, func(s *askScreen) bool {
			return s.cursorAt() == 3 && s.typed() == "Type something else"
		}},
		{"v341-q1-typed.txt", dialog(t, "v341-q1-typed.txt"), &qBase, func(s *askScreen) bool { return s.cursorAt() == 4 && s.typed() == "docs/x" }},
		{"v341-q2.ansi", dialog(t, "v341-q2.ansi"), &qSections, func(s *askScreen) bool {
			return s.next.label == "Next" && slices.Equal(checked(s), []bool{false, false, false, false}) && s.typed() == ""
		}},
		{"v341-q2-checked.txt", dialog(t, "v341-q2-checked.txt"), &qSections, func(s *askScreen) bool {
			return slices.Equal(checked(s), []bool{true, false, true, false}) && s.cursorAt() == 1
		}},
		{"v341-q2-typed.txt", dialog(t, "v341-q2-typed.txt"), &qSections, func(s *askScreen) bool {
			return s.typed() == "Glossary" && s.cursorAt() == 4 && s.options[3].checked
		}},
		{"v341-q2-next.txt", dialog(t, "v341-q2-next.txt"), &qSections, func(s *askScreen) bool { return s.cursorAt() == 5 }},
		{"v341-q3-again.txt: its answer ✔", dialog(t, "v341-q3-again.txt"), &fruit, func(s *askScreen) bool {
			return s.cursorAt() == 2 && s.options[1].label == "banana"
		}},
		{"v341-one.txt: Ask · its header", dialog(t, "v341-one.txt"), &fruit, func(s *askScreen) bool { return s.alone && s.cursorAt() == 1 }},
		{"v341-one-multi-submit.txt", dialog(t, "v341-one-multi-submit.txt"), &tags, func(s *askScreen) bool {
			return s.alone && s.next.label == "Submit" && s.cursorAt() == 5
		}},
		{"v341-narrow.txt: the tabs wrap, the question after │", dialog(t, "v341-narrow.txt"), &scope, func(s *askScreen) bool { return !s.alone }},
		{"v341-narrow-field.txt: the field's own hint, wrapped", dialog(t, "v341-narrow-field.txt"), &qBase, func(s *askScreen) bool {
			return s.hint && s.cursorAt() == 4 && s.typed() == ""
		}},
		{"v341-review.txt: a pick's note read with its answer", dialog(t, "v341-review.txt"), nil, func(s *askScreen) bool {
			return s.review && !s.unanswered && s.submit == 1 &&
				slices.Equal(s.answers, []string{"docs/x", "Fields, Errors, Glossary", "banana Note: Type something else"})
		}},
		{"v341-review-unanswered.ansi: Not answered typed, and grey", dialog(t, "v341-review-unanswered.ansi"), nil, func(s *askScreen) bool {
			return s.review && s.unanswered && slices.Equal(s.answers, []string{"Not answered", ""})
		}},
		{"v341-review-long.txt: answers wrapped under their column", dialog(t, "v341-review-long.txt"), nil, func(s *askScreen) bool {
			return s.review && !s.unanswered && len(s.answers) == 4 && squash(s.answers[2]) == squash(longAs339[2].Text) &&
				squash(s.answers[3]) == squash(longAs339[3].Text)
		}},
		{"v339: a typed text reading as a review's Not answered", strings.Replace(dialog(t, "v341-q1-typed.txt"), "docs/x", "Status:  Not answered", 1), &qBase,
			func(s *askScreen) bool { return s.typed() == "Status:  Not answered" }},
		{"v339: a wrapped answer holding a header's colon", strings.Replace(dialog(t, "v341-review-long.txt"), "separately: the", "separately:  the", 1), nil,
			func(s *askScreen) bool { return len(s.answers) == 4 }},
		{"v339: a description holding the hint's words", strings.Replace(dialog(t, "v341-q1.txt"), "Keep it on its own branch", "esc to cancel", 1), &qBase,
			func(s *askScreen) bool { return s.options[1].more == "esc to cancel" }},
		{"v339: without its hint: not read whole", strings.Replace(dialog(t, "v341-q1.txt"), "↑/↓ to navigate · ←/→ to switch · enter to select · esc to cancel", "", 1), nil,
			func(s *askScreen) bool { return !s.hint && !s.shows(qBase) }},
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
	for _, name := range []string{"v341-q1.txt", "v341-q2-next.txt", "v341-review.txt", "v341-narrow.txt", "v341-narrow-field.txt"} {
		if s := dialog(t, name); askRegion(s+"\n  status bar") != askRegion(s) || !strings.Contains(askRegion(s), "esc") {
			t.Errorf("%s: the dialog's part of the screen isn't to its hint", name)
		}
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
		{"v339 single: its digit", "v341-q1.txt", qs339, []Answer{ans("docs/api"), sections, ans("banana")}, 0, false, want{key: digitKey(2), advance: true}},
		{"v339 text: down to Type something", "v341-q1.txt", qs339, three, 0, false, want{key: keyDown}},
		{"v339 text: typed, Enter", "v341-q1-typed.txt", qs339, three, 0, false, want{key: keyEnter, advance: true}},
		{"v339 single: a pick with text in the field, which would go as notes", "v341-q1-typed.txt", qs339, []Answer{ans("main"), sections, ans("banana")}, 0, false, want{err: true}},
		{"v339 multi: untick", "v341-q2-checked.txt", qs339, []Answer{three[0], ans("Fields"), ans("banana")}, 1, false, want{key: digitKey(3)}},
		{"v339 multi: all set, down to Next", "v341-q2-typed.txt", qs339, three, 1, false, want{key: keyDown}},
		{"v339 multi: Next", "v341-q2-next.txt", qs339, three, 1, false, want{key: keyEnter, advance: true}},
		{"v339 all answered, a question shows: on to the review", "v341-q3-again.txt", qs339, []Answer{three[0], sections, ans("banana")}, 3, false, want{key: keyRight}},
		{"v339 review: a note this answer didn't give", "v341-review.txt", qs339, []Answer{three[0], sections, ans("banana")}, 3, false, want{err: true}},
		{"v339 review: quoted texts, submit", "v341-review-quoted.txt", quotedQs, quotedAs339, 2, false, want{key: digitKey(1), advance: true}},
		{"v339 review: another typed text", "v341-review-quoted.txt", quotedQs, with(quotedAs339, 1, Answer{Pick: []string{"bug"}, Text: `see "docs" later`}), 2, false, want{err: true}},
		{"v339 review: long answers wrapped, submit", "v341-review-long.txt", longQs, longAs339, 4, false, want{key: digitKey(1), advance: true}},
		{"v339 review: unanswered", "v341-review-unanswered.ansi", quotedQs, []Answer{{Text: "Not answered"}, ans("bug")}, 2, false, want{err: true}},
		{"v339 one multiSelect question: its Submit", "v341-one-multi-submit.txt", []ask{tags}, []Answer{ans("docs")}, 0, false, want{key: keyEnter, advance: true}},
		{"v339 one multiSelect question, answered: done", "permission.txt", []ask{tags}, []Answer{ans("docs")}, 1, false, want{done: true}},
		{"v339 chat: Esc", "v341-q1.txt", qs339, nil, 0, true, want{key: keyEsc, advance: true}},
		{"v339 chat: Esc, Type something holding text too (the message after it clears the input)", "v341-q1-typed.txt", qs339, nil, 0, true, want{key: keyEsc, advance: true}},
		{"v339 chat: from the review, to a question", "v341-review.txt", qs339, nil, 0, true, want{key: keyLeft}},
	} {
		key, advance, done, err := askNext(parseAsk(dialog(t, c.screen)), c.qs, c.as, c.qi, c.chat)
		if (err != nil) != c.want.err || key != c.want.key || advance != c.want.advance || done != c.want.done {
			t.Errorf("%s: %q advance %v done %v err %v, want %+v", c.name, key, advance, done, err, c.want)
		}
	}
}

// A dialog drawn as text above another menu's rows (a command a permission prompt shows, as 2.1.341 draws one) is no
// dialog: an answer's digit would press the prompt's.
func TestAskAbovePromptRows(t *testing.T) {
	const rows = "\n Do you want to proceed?\n ❯ 1. Yes\n   2. Yes, and always allow access to /tmp\n   3. No\n tab to amend · esc to cancel"
	for _, c := range []struct {
		screen string
		qs     []ask
		as     []Answer
		qi     int
	}{
		{"q1.txt", threeQs, []Answer{{Pick: []string{"main"}}, {Pick: []string{"Fields"}}, {Pick: []string{"Table"}}}, 0},
		{"review.txt", threeQs, []Answer{{Text: "docs/x"}, {Pick: []string{"Fields", "Errors"}, Text: "Glossary"}, {Pick: []string{"List"}}}, 3},
		{"v341-q1.txt", qs339, []Answer{{Pick: []string{"main"}}, {Pick: []string{"Fields"}}, {Pick: []string{"apple"}}}, 0},
		{"v341-review-quoted.txt", quotedQs, quotedAs339, 2},
	} {
		if key, _, _, err := askNext(parseAsk(dialog(t, c.screen)), c.qs, c.as, c.qi, false); err != nil || key == (Key{}) {
			t.Fatalf("%s alone: %q %v", c.screen, key, err)
		}
		if key, _, _, err := askNext(parseAsk(dialog(t, c.screen)+rows), c.qs, c.as, c.qi, false); err == nil {
			t.Errorf("%s above a prompt's rows: %q", c.screen, key)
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
