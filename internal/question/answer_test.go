package question

// Drive on fakeAsk, a model of Claude Code 2.1.332's AskUserQuestion dialog (as testdata/ask-dialog captured it), or
// 2.1.339's (its v341-* files), run over the keys typed so far.

import (
	"cmp"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/model"
)

// fakeAsk is the dialog's state after the keys typed so far.
type fakeAsk struct {
	qs        []ask
	tab       int      // len(qs): the review
	cursor    []int    // each tab's focused row: its options, Type something, Next, Chat about this
	opt       []int    // with previews: the option focused last (it keeps its ❯ while Chat about this has the focus)
	checked   [][]bool // multiSelect: its options, then Type something
	text      []string // Type something's
	notes     []string
	notesOpen bool
	answer    []string // as the review lists it, "" unanswered
	done      string   // submitted, chat (v339: Esc), cancelled
	v339      bool     // drawn and keyed as from Claude Code 2.1.339: no Chat about this, one question alone submits
}

func newFakeAsk(qs []ask) *fakeAsk {
	f := &fakeAsk{qs: qs, cursor: make([]int, len(qs)), opt: make([]int, len(qs)), checked: make([][]bool, len(qs)),
		text: make([]string, len(qs)), notes: make([]string, len(qs)), answer: make([]string, len(qs))}
	for i, q := range qs {
		f.checked[i] = make([]bool, len(q.Options)+1)
	}
	return f
}

// rows is the number of rows question i has, and its rows' places.
func (f *fakeAsk) rows(i int) (n, ts, next, chat int) {
	q := f.qs[i]
	n, ts, next = len(q.Options), -1, -1
	if !hasPreview(q) {
		ts, n = n, n+1
	}
	if q.MultiSelect {
		next, n = n, n+1
	}
	if f.v339 {
		return n, ts, next, -1
	}
	return n + 1, ts, next, n
}

// press takes a key Drive sent.
func (f *fakeAsk) press(k Key) {
	if k.Paste != "" {
		f.paste(k.Paste)
		return
	}
	f.feed(k.Raw)
}

// feed takes keys typed on the PC.
func (f *fakeAsk) feed(in string) {
	for in != "" {
		switch {
		case len(in) >= 3 && in[0] == '\x1b':
			f.key(in[:3])
			in = in[3:]
		default:
			r := []rune(in)[0]
			f.key(string(r))
			in = in[len(string(r)):]
		}
	}
}

func (f *fakeAsk) paste(t string) {
	if f.done != "" || f.tab == len(f.qs) {
		return
	}
	if _, ts, _, _ := f.rows(f.tab); f.cursor[f.tab] == ts {
		f.text[f.tab] += t
		f.checked[f.tab][ts] = f.qs[f.tab].MultiSelect // typing ticks it
	} else if f.notesOpen {
		f.notes[f.tab] += t
	}
}

func (f *fakeAsk) key(k string) {
	if f.done != "" {
		return
	}
	if k == "\x1b" && f.v339 {
		f.done = "chat" // the questions refused
		return
	}
	if f.tab == len(f.qs) { // the review
		switch k {
		case "1":
			f.done = "submitted"
		case "2":
			f.done = "cancelled"
		case "\x1b[D":
			f.tab--
		}
		return
	}
	i, q := f.tab, f.qs[f.tab]
	rows, ts, next, chat := f.rows(i)
	cur := &f.cursor[i]
	editing := *cur == ts
	label := func(r int) string {
		if r == ts {
			return f.text[i]
		}
		return q.Options[r].Label
	}
	advance := func(a string) {
		f.answer[i], f.notesOpen = a, false
		if len(f.qs) == 1 && (!q.MultiSelect || f.v339) {
			f.done = "submitted"
			return
		}
		f.tab++
	}
	digit := -1
	if len(k) == 1 && k[0] >= '1' && k[0] <= '9' {
		digit = int(k[0] - '1')
	}
	switch {
	case k == "\x1b[A" && *cur > 0:
		*cur--
	case k == "\x1b[B" && *cur < rows-1:
		*cur++
	case k == "\x1b[A" || k == "\x1b[B":
	case k == "\x1b[C" || k == "\x1b[D":
		if !editing && !f.notesOpen { // in a field, an arrow moves in its text
			f.tab = max(0, min(len(f.qs), f.tab+map[string]int{"\x1b[C": 1, "\x1b[D": -1}[k]))
		}
	case k == "\r":
		switch {
		case *cur == chat:
			f.done = "chat"
		case hasPreview(q):
			advance(label(*cur))
		case *cur == next:
			var picked []string
			for r, on := range f.checked[i] {
				if item := label(r); on && strings.Contains(item, ",") { // quoted, as the review shows it
					picked = append(picked, `"`+strings.ReplaceAll(strings.ReplaceAll(item, `\`, `\\`), `"`, `\"`)+`"`)
				} else if on {
					picked = append(picked, item)
				}
			}
			advance(strings.Join(picked, ", "))
		case q.MultiSelect:
			f.checked[i][*cur] = !f.checked[i][*cur]
		case editing && f.text[i] != "":
			advance(f.text[i])
		case !editing:
			advance(label(*cur))
		}
	case editing:
		f.text[i] += k
		f.checked[i][ts] = q.MultiSelect
	case f.notesOpen:
		f.notes[i] += k
	case k == "n" && hasPreview(q):
		f.notesOpen = true
	case digit >= 0 && !hasPreview(q) && digit == len(q.Options)+1:
		f.done = "chat"
	case digit >= 0 && digit < len(q.Options) && q.MultiSelect, digit == ts && q.MultiSelect:
		f.checked[i][digit] = !f.checked[i][digit]
	case digit >= 0 && digit < len(q.Options):
		*cur = digit
		advance(label(digit))
	case digit == ts:
		*cur = ts
	}
	if *cur < len(q.Options) {
		f.opt[i] = *cur
	}
}

// asked is a question as Claude Code 2.1.332 draws it, after indent (and bullet: the review's "● "): on a line, or one
// longer than the dialog wrapped, each line after a "│ " (testdata/ask-dialog/review-long.txt; narrow.txt its tab).
func asked(indent, bullet, text string) []string {
	const width = 60
	r := []rune(text)
	if len(r) <= width {
		return []string{indent + bullet + text}
	}
	var out []string
	for pad := strings.Repeat(" ", len([]rune(bullet))); len(r) > 0; bullet = pad {
		n := min(width, len(r))
		out, r = append(out, indent+"│ "+bullet+string(r[:n])), r[n:]
	}
	return out
}

// screen draws it as Claude Code does (testdata/ask-dialog), under some output of the agent's.
func (f *fakeAsk) screen() string {
	rule := strings.Repeat("─", 60)
	out := []string{"⏺ I'll ask before writing the page.", "", rule}
	if f.done != "" {
		return strings.Join(append(out, "❯ ", rule), "\n")
	}
	if f.v339 {
		return f.screen339(out)
	}
	if len(f.qs) == 1 && !f.qs[0].MultiSelect {
		out = append(out, " ☐ "+f.qs[0].Header)
	} else {
		tabs := "←  "
		for i, q := range f.qs {
			box := "☐"
			if f.answer[i] != "" {
				box = "☒"
			}
			tabs += box + " " + q.Header + "  "
		}
		out = append(out, tabs+"✔ Submit  →")
	}
	out = append(out, "")
	if f.tab == len(f.qs) {
		out = append(out, "Review your answers", "")
		for i, q := range f.qs {
			if f.answer[i] != "" {
				out = append(append(out, asked(" ", "● ", q.Question)...), "   → "+f.answer[i])
			}
		}
		if slices.Contains(f.answer, "") {
			out = append(out, "", "⚠ Some questions are unanswered")
		}
		return strings.Join(append(out, "", "❯ 1. Submit answers", "  2. Cancel"), "\n")
	}
	i, q := f.tab, f.qs[f.tab]
	_, ts, next, chat := f.rows(i)
	mark := func(r int) string {
		if f.cursor[i] == r || hasPreview(q) && f.cursor[i] == chat && f.opt[i] == r {
			return "❯ "
		}
		return "  "
	}
	out = append(append(out, asked("", "", q.Question)...), "")
	for r, o := range q.Options {
		line := fmt.Sprintf("%s%d. ", mark(r), r+1)
		switch {
		case hasPreview(q):
			line = fmt.Sprintf("%-34s", line+o.Label)
			if r == 0 {
				line += "┌" + strings.Repeat("─", 20) + "┐"
			} else {
				line += "│ " + fmt.Sprintf("%-19s", strings.Split(q.Options[f.opt[i]].Preview, "\n")[0]) + "│"
			}
			out = append(out, line)
			continue
		case q.MultiSelect && f.checked[i][r]:
			line += "[✔] " + o.Label
		case q.MultiSelect:
			line += "[ ] " + o.Label
		case f.answer[i] == o.Label:
			line += o.Label + " ✔"
		default:
			line += o.Label
		}
		out = append(out, line, strings.Repeat(" ", 5)+o.Description)
	}
	if hasPreview(q) {
		notes := askNotesIdle
		switch {
		case f.notes[i] != "":
			notes = f.notes[i]
		case f.notesOpen:
			notes = askNotesOpen
		}
		out = append(out, strings.Repeat(" ", 34)+"└"+strings.Repeat("─", 20)+"┘", strings.Repeat(" ", 34)+"Notes: "+notes)
	} else {
		typed := f.text[i]
		switch {
		case q.MultiSelect && typed == "":
			typed = "Type something"
		case typed == "":
			typed = "Type something."
		}
		if q.MultiSelect {
			box := "[ ] "
			if f.checked[i][ts] {
				box = "[✔] "
			}
			typed = box + typed
		}
		out = append(out, fmt.Sprintf("%s%d. %s", mark(ts), ts+1, typed))
	}
	if next >= 0 {
		word := "Next"
		if i == len(f.qs)-1 {
			word = "Submit"
		}
		out = append(out, mark(next)+"   "+word)
	}
	out = append(out, rule)
	if hasPreview(q) {
		out = append(out, mark(chat)+"Chat about this", "", "Enter to select · ↑/↓ to navigate · n to add notes · Tab to switch questions · Esc to cancel")
	} else {
		out = append(out, fmt.Sprintf("%s%d. Chat about this", mark(chat), chat+1), "", "Enter to select · Tab/Arrow keys to navigate · Esc to cancel")
	}
	return strings.Join(out, "\n")
}

// screen339 draws it, below out, as Claude Code 2.1.339 does (testdata/ask-dialog/v341-*).
func (f *fakeAsk) screen339(out []string) string {
	const hint = "  ↑/↓ to navigate · ←/→ to switch · enter to select · esc to cancel"
	if len(f.qs) == 1 {
		out = append(out, "  Ask · "+f.qs[0].Header, "")
	} else {
		bar, w := "  Ask ", 0
		for i, q := range f.qs {
			if bar += "  " + q.Header + " "; f.answer[i] != "" {
				bar += "✔ "
			}
			w = max(w, len(q.Header))
		}
		out = append(out, bar+"  Submit", "")
		if f.tab == len(f.qs) {
			for i, q := range f.qs {
				a := cmp.Or(f.answer[i], "Not answered")
				out = append(out, fmt.Sprintf("  %-*s  %s", w+1, q.Header+":", a))
			}
			return strings.Join(append(out, "", "  ❯ 1. Submit answers", "    2. Cancel", "", hint), "\n")
		}
	}
	i, q := f.tab, f.qs[f.tab]
	_, ts, next, _ := f.rows(i)
	mark := func(r int) string {
		if f.cursor[i] == r {
			return "  ❯ "
		}
		return "    "
	}
	out = append(out, asked("  ", "", q.Question)...)
	box := func(r int) string {
		switch {
		case !q.MultiSelect:
			return ""
		case f.checked[i][r]:
			return "[✔] "
		}
		return "[ ] "
	}
	for r, o := range q.Options {
		label := o.Label
		if f.answer[i] == o.Label && !q.MultiSelect {
			label += " ✔"
		}
		out = append(out, fmt.Sprintf("%s%d. %s%s", mark(r), r+1, box(r), label), strings.Repeat(" ", 7+len(box(r)))+o.Description)
	}
	out = append(out, fmt.Sprintf("%s%d. %s%s", mark(ts), ts+1, box(ts), cmp.Or(f.text[i], "Type something else")))
	if next >= 0 {
		word := "Next"
		if len(f.qs) == 1 {
			word = "Submit"
		}
		out = append(out, mark(next)+"   "+word)
	}
	return strings.Join(append(out, "", hint), "\n")
}

// fakeScreen draws fakeAsk over qs from the keys Drive typed, pc typed on the PC after Drive's first after.
func fakeScreen(qs []ask, after int, pc ...string) func([]Key) string {
	return fakeDrawn(false, qs, after, pc...)
}

// fakeScreen339 is fakeScreen as 2.1.339 draws it.
func fakeScreen339(qs []ask, after int, pc ...string) func([]Key) string {
	return fakeDrawn(true, qs, after, pc...)
}

func fakeDrawn(v339 bool, qs []ask, after int, pc ...string) func([]Key) string {
	return func(typed []Key) string {
		f := newFakeAsk(qs)
		f.v339 = v339
		for i := 0; i <= len(typed); i++ {
			if i == after {
				for _, p := range pc {
					f.feed(p)
				}
			}
			if i < len(typed) {
				f.press(typed[i])
			}
		}
		return f.screen()
	}
}

// stepClock is a Clock whose waits pass at once, moving it on.
type stepClock struct{ now time.Time }

func (c *stepClock) Now() time.Time { return c.now }

func (c *stepClock) After(d time.Duration) <-chan time.Time {
	c.now = c.now.Add(d)
	ch := make(chan time.Time, 1)
	ch <- c.now
	return ch
}

func TestDrive(t *testing.T) {
	paste := func(s string) Key { return Key{Paste: s} }
	down, up, enter, one := keyDown, keyUp, keyEnter, digitKey(1)
	three := []Answer{{Text: "docs/x"}, {Pick: []string{"Fields", "Errors"}, Text: `Glossary, "short"`}, {Pick: []string{"List"}, Notes: "keep it short, esc to cancel"}}
	picks := []Answer{{Pick: []string{"main"}}, {Pick: []string{"Fields"}}, {Pick: []string{"Table"}}}
	q1 := dialog(t, "q1.txt")
	errHerdr := errors.New("herdr is gone")
	three339 := []Answer{three[0], three[1], {Pick: []string{"banana"}}}
	inField := []string{"\x1b[B", "\x1b[B", "\x1b[B", "x"} // the PC types into Base's Type something
	for _, c := range []struct {
		name               string
		v339               bool // the screen is fakeScreen339's
		qs                 []ask
		as                 []Answer
		chat               bool
		screen             func([]Key) string
		failRead, failSend int // the read or send that fails (1…), 0 none
		typed              []Key
		step               int
		fails              error // nil, errHerdr, or any *Error (errChanged)
		done               string
		answer             []string // as the review lists them; nil: not looked at
		notes              []string // each question's notes; nil: not looked at
	}{
		{name: "three questions: typed, ticked, notes, the review's submit", qs: threeQs, as: three, screen: fakeScreen(threeQs, -1),
			typed: []Key{down, down, down, paste("docs/x"), enter, // Base: down to Type something, typed, Enter
				down, down, down, paste(`Glossary, "short"`), up, one, digitKey(3), down, down, enter, // Sections: typed (which ticks it), ticked, Next
				down, {Raw: "n"}, paste("keep it short, esc to cancel"), enter, // Layout: List, notes, Enter
				one}, // the review's Submit answers
			step: 3, done: "submitted", answer: []string{"docs/x", `Fields, Errors, "Glossary, \"short\""`, "List"}, notes: []string{"", "", "keep it short, esc to cancel"}},
		{name: "long questions, the review reads each after a │", qs: longQs, as: longAs, screen: fakeScreen(longQs, -1),
			typed: []Key{one, digitKey(2), down, down, paste(longAs[2].Text), enter, down, down, paste(longAs[3].Text), enter, one},
			step:  4, done: "submitted", answer: []string{"main", "The API team", longAs[2].Text, longAs[3].Text}},
		{name: "one single-select question: its digit, no review", qs: []ask{fruit}, as: []Answer{{Pick: []string{"banana"}}},
			screen: fakeScreen([]ask{fruit}, -1), typed: []Key{digitKey(2)}, step: 1, done: "submitted"},
		{name: "chat: down to Chat about this, Enter", qs: threeQs, chat: true, screen: fakeScreen(threeQs, -1),
			typed: []Key{down, down, down, down, enter}, step: 3, done: "chat"},
		{name: "v339: three questions: typed, ticked, picked, the review's submit", v339: true, qs: qs339, as: three339,
			screen: fakeScreen339(qs339, -1),
			typed: []Key{down, down, down, paste("docs/x"), enter,
				down, down, down, paste(`Glossary, "short"`), up, one, digitKey(3), down, down, enter,
				digitKey(2), // Fruit: its digit, then the review
				one},
			step: 3, done: "submitted", answer: []string{"docs/x", `Fields, Errors, "Glossary, \"short\""`, "banana"}},
		{name: "v339: one multiSelect question: its Submit, no review", v339: true, qs: []ask{tags}, as: []Answer{{Pick: []string{"docs"}}},
			screen: fakeScreen339([]ask{tags}, -1), typed: []Key{digitKey(2), down, down, down, down, enter}, step: 1, done: "submitted",
			answer: []string{"docs"}},
		{name: "v339: chat: Esc", v339: true, qs: qs339, chat: true, screen: fakeScreen339(qs339, -1), typed: []Key{keyEsc}, step: 3, done: "chat"},
		{name: "v339: chat while Type something holds text: Esc all the same", v339: true, qs: qs339, chat: true,
			screen: fakeScreen339(qs339, 0, inField...), typed: []Key{keyEsc}, step: 3, done: "chat"},
		{name: "v339: a pick while Type something holds text: no key", v339: true, qs: qs339, as: with(three339, 0, Answer{Pick: []string{"main"}}),
			screen: fakeScreen339(qs339, 0, inField...), fails: errChanged},
		{name: "the PC answers after the first key: it stops there", qs: threeQs, as: with(three, 1, Answer{Pick: []string{"Fields"}}),
			screen: fakeScreen(threeQs, 1, "2"), typed: []Key{down}, fails: errChanged},
		{name: "the PC answered it all first: no key", qs: threeQs, as: picks, screen: fakeScreen(threeQs, 0, "1", "1", "\x1b[C", "1", "1"),
			fails: errChanged},
		{name: "a key the screen never shows: no next key", qs: threeQs, as: picks, screen: func([]Key) string { return q1 },
			typed: []Key{one}, step: 1, fails: errChanged},
		{name: "keys that move the screen, never the dialog: it gives up", qs: threeQs, as: three, screen: func(typed []Key) string {
			if len(typed)%2 == 1 {
				return strings.Replace(q1, "From main", "From main.", 1)
			}
			return q1
		}, typed: slices.Repeat([]Key{down}, maxKeys), fails: errChanged},
		{name: "the first read fails", qs: threeQs, as: picks, screen: fakeScreen(threeQs, -1), failRead: 1, fails: errHerdr},
		{name: "a send fails", qs: threeQs, as: picks, screen: fakeScreen(threeQs, -1), failSend: 1, fails: errHerdr},
		{name: "a read after a key fails", qs: threeQs, as: picks, screen: fakeScreen(threeQs, -1), failRead: 2, typed: []Key{one}, step: 1, fails: errHerdr},
		{name: "the second read of a changed screen fails", qs: threeQs, as: picks, screen: fakeScreen(threeQs, -1), failRead: 3, typed: []Key{one}, step: 1, fails: errHerdr},
	} {
		var typed []Key
		reads, sends := 0, 0
		read := func() (string, error) {
			if reads++; reads == c.failRead {
				return "", errHerdr
			}
			return c.screen(typed), nil
		}
		send := func(k Key) error {
			if sends++; sends == c.failSend {
				return errHerdr
			}
			typed = append(typed, k)
			return nil
		}
		keys, step, err := Drive(&stepClock{}, read, send, c.qs, c.as, c.chat)
		var qe *Error
		if ok := errors.Is(err, c.fails) || c.fails == errChanged && errors.As(err, &qe) && qe.Error() != ""; !ok {
			t.Errorf("%s: err %v, want %v", c.name, err, c.fails)
		}
		if keys != len(typed) || step != c.step || !slices.Equal(typed, c.typed) {
			t.Errorf("%s: %d keys at step %d: %q,\nwant step %d: %q", c.name, keys, step, typed, c.step, c.typed)
		}
		f := newFakeAsk(c.qs)
		f.v339 = c.v339
		for _, k := range typed {
			f.press(k)
		}
		if f.done != c.done || c.answer != nil && !slices.Equal(f.answer, c.answer) || c.notes != nil && !slices.Equal(f.notes, c.notes) {
			t.Errorf("%s: the dialog %q %q notes %q", c.name, f.done, f.answer, f.notes)
		}
	}
}

// errChanged stands for any *Error in TestDrive's table.
var errChanged = errors.New("an *Error")

// with is as, its i-th answer a.
func with(as []Answer, i int, a Answer) []Answer {
	as = slices.Clone(as)
	as[i] = a
	return as
}

func TestCheckAnswers(t *testing.T) {
	good := []Answer{{Pick: []string{"main"}}, {Pick: []string{"Fields"}}, {Pick: []string{"Table"}}}
	nine := ask{Question: "Which one?", Header: "Nine", Options: slices.Repeat([]opt{{Label: "x"}}, 9)}
	for _, c := range []struct {
		name string
		qs   []ask
		as   []Answer
		ok   bool
	}{
		{"one per question", threeQs, good, true},
		{"too few", threeQs, good[:2], false},
		{"not an option", threeQs, with(good, 0, Answer{Pick: []string{"develop"}}), false},
		{"an option twice", threeQs, with(good, 1, Answer{Pick: []string{"Fields", "Fields"}}), false},
		{"two picks on a single-select", threeQs, with(good, 0, Answer{Pick: []string{"main", "docs/api"}}), false},
		{"a pick and a text on a single-select", threeQs, with(good, 0, Answer{Pick: []string{"main"}, Text: "x"}), false},
		{"a text on a preview", threeQs, with(good, 2, Answer{Pick: []string{"Table"}, Text: "x"}), false},
		{"notes without a preview", threeQs, with(good, 0, Answer{Pick: []string{"main"}, Notes: "x"}), false},
		{"nothing on a multi-select", threeQs, with(good, 1, Answer{}), false},
		{"a text too long", threeQs, with(good, 0, Answer{Text: strings.Repeat("a", textMax+1)}), false},
		{"more than 8 options", []ask{nine}, []Answer{{Pick: []string{"x"}}}, false},
	} {
		if err := CheckAnswers(c.qs, c.as); (err == nil) != c.ok {
			t.Errorf("%s: %v", c.name, err)
		}
	}
	// a field takes Enter as done, and a paste's end marker would turn the rest into keys
	as := []Answer{{Text: " docs/\nx\t"}, {Pick: []string{"Fields"}, Text: "a\x1b[201~b"}, {Pick: []string{"List"}, Notes: "keep\r\nit "}}
	if err := CheckAnswers(threeQs, as); err != nil || as[0].Text != "docs/ x" || as[1].Text != "a [201~b" || as[2].Notes != "keep it" {
		t.Errorf("one line: %v %q", err, as)
	}
}

func TestOpen(t *testing.T) {
	askItem := func(id string) model.TimelineItem {
		return model.TimelineItem{Kind: "tool_use", Name: "AskUserQuestion", ID: id, Ask: threeQs}
	}
	resultItem := func(id string) model.TimelineItem { return model.TimelineItem{Kind: "tool_result", ForID: &id} }
	bash := model.TimelineItem{Kind: "tool_use", Name: "Bash", ID: "toolu_b1"}
	for _, c := range []struct {
		name  string
		items []model.TimelineItem
		want  string
	}{
		{"unanswered, after one answered", []model.TimelineItem{askItem("toolu_old"), resultItem("toolu_old"), askItem("toolu_q1")}, "toolu_q1"},
		{"answered, or refused (Chat about this)", []model.TimelineItem{askItem("toolu_q1"), resultItem("toolu_q1")}, ""},
		{"another tool after it", []model.TimelineItem{askItem("toolu_q1"), resultItem("toolu_q1"), bash}, ""},
		{"another tool's result", []model.TimelineItem{askItem("toolu_q1"), bash, resultItem("toolu_b1")}, "toolu_q1"},
		{"no questions read", []model.TimelineItem{{Kind: "tool_use", Name: "AskUserQuestion", ID: "toolu_q2"}}, ""},
		{"no AskUserQuestion", []model.TimelineItem{bash}, ""},
	} {
		got := ""
		if open := Open(c.items); open != nil {
			got = open.ID
		}
		if got != c.want {
			t.Errorf("%s: %q, want %q", c.name, got, c.want)
		}
	}
}
