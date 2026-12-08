package bridge

// POST /api/panes/:id/answer on fakeherdr: the pane's screen is fakeAsk, a model of Claude Code 2.1.332's
// AskUserQuestion dialog (as testdata/ask-dialog captured it) run over what the bridge typed into the pane.

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/transcript"
	"github.com/y011d4/herdr-yoicks/tools/fakeherdr"
)

// fakeAsk is the dialog's state after the keys typed so far.
type fakeAsk struct {
	qs        []AskQuestion
	tab       int      // len(qs): the review
	cursor    []int    // each tab's focused row: its options, Type something, Next, Chat about this
	opt       []int    // with previews: the option focused last (it keeps its ❯ while Chat about this has the focus)
	checked   [][]bool // multiSelect: its options, then Type something
	text      []string // Type something's
	notes     []string
	notesOpen bool
	answer    []string // as the review lists it, "" unanswered
	done      string   // submitted, chat, cancelled
}

func newFakeAsk(qs []AskQuestion) *fakeAsk {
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
	return n + 1, ts, next, n
}

// feed takes what one pane.send_text or pane.send_input wrote.
func (f *fakeAsk) feed(in string) {
	for in != "" {
		switch {
		case strings.HasPrefix(in, "\x1b[200~"):
			end := strings.Index(in, "\x1b[201~")
			f.paste(in[6:end])
			in = in[end+6:]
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
		if len(f.qs) == 1 && !q.MultiSelect {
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

// askLine is a transcript's assistant line asking qs (tool_use id), or its answer's user line (tool_result).
func askLine(id string, qs []AskQuestion) string {
	b, _ := json.Marshal(map[string]any{"type": "assistant", "timestamp": "2026-12-02T09:00:00.000Z", "message": map[string]any{
		"role": "assistant", "content": []any{map[string]any{"type": "tool_use", "id": id, "name": "AskUserQuestion", "input": map[string]any{"questions": qs}}}}})
	return string(b)
}

func answerLine(id string, isError bool) string {
	b, _ := json.Marshal(map[string]any{"type": "user", "timestamp": "2026-12-02T09:01:00.000Z", "message": map[string]any{
		"role": "user", "content": []any{map[string]any{"type": "tool_result", "tool_use_id": id, "content": "The user answered", "is_error": isError}}}})
	return string(b)
}

// askPane is a bridge whose pane p9 (the agent docs, blocked) has the transcript lines and the screen screen draws
// from what was typed into it; its clock moves on whenever the answer waits on it.
func askPane(t *testing.T, lines []string, screen func(typed []string) string) *testBridge {
	t.Helper()
	old := transcript.Home
	transcript.Home = t.TempDir()
	t.Cleanup(func() { transcript.Home = old }) // after the bridge's own cleanup
	cwd := "/work/docs"
	dir := filepath.Join(transcript.Home, ".claude", "projects", transcript.Slug(cwd))
	os.MkdirAll(dir, 0o755)
	os.WriteFile(filepath.Join(dir, "5e55-1.jsonl"), []byte(strings.Join(lines, "\n")+"\n"), 0o644)
	clk := fakeherdr.NewFakeClock()
	b := startBridge(t, Config{}, nil, func(s *server) { s.clock = clk })
	b.world.Add(fakeherdr.Pane{ID: "p9", Tab: "t9", Workspace: "w1", Agent: "claude", Status: "blocked", Name: "docs", Cwd: cwd,
		Session: "5e55-1", Pid: os.Getpid(), ReadyUnknown: true, Screen: screen})
	b.srv.client.Refresh()
	waitUntil(t, 5*time.Second, "the state has p9 blocked", func() bool {
		p := b.srv.client.State().Pane("p9")
		return p != nil && p.Agent != nil && p.Agent.Status == "blocked"
	})
	stop, stopped := make(chan struct{}), make(chan struct{})
	go func() {
		defer close(stopped)
		for {
			select {
			case <-stop:
				return
			default:
			}
			if !clk.AdvancePending(askSteady) && !clk.AdvancePending(askPoll) {
				time.Sleep(time.Millisecond)
			}
		}
	}()
	t.Cleanup(func() { close(stop); <-stopped })
	return b
}

// fakeScreen draws fakeAsk over qs from the keys typed, with pc's keys typed on the PC after the bridge's first after.
func fakeScreen(qs []AskQuestion, after int, pc ...string) func([]string) string {
	return func(typed []string) string {
		f := newFakeAsk(qs)
		for i, k := range typed {
			if i == after {
				for _, p := range pc {
					f.feed(p)
				}
			}
			f.feed(k)
		}
		if len(typed) == after {
			for _, p := range pc {
				f.feed(p)
			}
		}
		return f.screen()
	}
}

func post(t *testing.T, b *testBridge, body any) (int, map[string]any) {
	t.Helper()
	raw, _ := json.Marshal(body)
	status, text, _ := b.do(t, "POST", "/api/panes/p9/answer", b.token, raw)
	var out map[string]any
	json.Unmarshal([]byte(text), &out)
	return status, out
}

func TestAnswerThreeQuestions(t *testing.T) {
	b := askPane(t, []string{askLine("toolu_q1", threeQs)}, fakeScreen(threeQs, -1))
	answers := []askAnswer{{Text: "docs/x"}, {Pick: []string{"Fields", "Errors"}, Text: `Glossary, "short"`}, {Pick: []string{"List"}, Notes: "keep it short, esc to cancel"}}
	if status, out := post(t, b, map[string]any{"id": "toolu_q1", "answers": answers}); status != 200 {
		t.Fatalf("answer: %d %v", status, out)
	}
	down, up, enter := keyDown.raw, keyUp.raw, keyEnter.raw
	paste := func(s string) string { return "\x1b[200~" + s + "\x1b[201~" }
	want := []string{
		down, down, down, paste("docs/x"), enter, // Base: down to Type something, typed, Enter
		down, down, down, paste(`Glossary, "short"`), up, "1", "3", down, down, enter, // Sections: typed (which ticks it), ticked, Next
		down, "n", paste("keep it short, esc to cancel"), enter, // Layout: List, notes, Enter
		"1", // the review's Submit answers
	}
	if got := b.world.Typed("p9"); !slices.Equal(got, want) {
		t.Errorf("typed %q,\nwant %q", got, want)
	}
	f := newFakeAsk(threeQs)
	for _, k := range b.world.Typed("p9") {
		f.feed(k)
	}
	if f.done != "submitted" || !slices.Equal(f.answer, []string{"docs/x", `Fields, Errors, "Glossary, \"short\""`, "List"}) || f.notes[2] != "keep it short, esc to cancel" {
		t.Errorf("the dialog: %s %q notes %q", f.done, f.answer, f.notes)
	}
}

// Four long questions, as a worker's often are: the review draws each after a │ (review-long.txt), which it is read
// through to its Submit answers; the last two answered by typing.
func TestAnswerLongQuestions(t *testing.T) {
	b := askPane(t, []string{askLine("toolu_long", longQs)}, fakeScreen(longQs, -1))
	if status, out := post(t, b, map[string]any{"id": "toolu_long", "answers": longAs}); status != 200 {
		t.Fatalf("answer: %d %v", status, out)
	}
	down, enter := keyDown.raw, keyEnter.raw
	paste := func(s string) string { return "\x1b[200~" + s + "\x1b[201~" }
	want := []string{"1", "2", down, down, paste(longAs[2].Text), enter, down, down, paste(longAs[3].Text), enter, "1"}
	if got := b.world.Typed("p9"); !slices.Equal(got, want) {
		t.Errorf("typed %q,\nwant %q", got, want)
	}
	f := newFakeAsk(longQs)
	for _, k := range b.world.Typed("p9") {
		f.feed(k)
	}
	if f.done != "submitted" || !slices.Equal(f.answer, []string{"main", "The API team", longAs[2].Text, longAs[3].Text}) {
		t.Errorf("the dialog: %s %q", f.done, f.answer)
	}
}

func TestAnswerOneQuestionHasNoReview(t *testing.T) {
	fruit := []AskQuestion{{Question: "Which fruit should go first?", Header: "Fruit", Options: []AskOption{{Label: "apple"}, {Label: "banana"}}}}
	b := askPane(t, []string{askLine("toolu_f", fruit)}, fakeScreen(fruit, -1))
	if status, out := post(t, b, map[string]any{"id": "toolu_f", "answers": []askAnswer{{Pick: []string{"banana"}}}}); status != 200 {
		t.Fatalf("answer: %d %v", status, out)
	}
	if got := b.world.Typed("p9"); !slices.Equal(got, []string{"2"}) {
		t.Errorf("typed %q, want its digit alone", got)
	}
}

// The PC answers while the bridge types: the dialog moves on without it, and it stops there.
func TestAnswerStopsWhenThePCAnswers(t *testing.T) {
	b := askPane(t, []string{askLine("toolu_q1", threeQs)}, fakeScreen(threeQs, 1, "2")) // the PC picks docs/api after the first key
	answers := []askAnswer{{Text: "docs/x"}, {Pick: []string{"Fields"}}, {Pick: []string{"Table"}}}
	status, out := post(t, b, map[string]any{"id": "toolu_q1", "answers": answers})
	if errBody, _ := out["error"].(map[string]any); status != 409 || errBody["code"] != "question_changed" || out["step"] != 0.0 {
		t.Fatalf("answer: %d %v, want 409 question_changed at step 0", status, out)
	}
	if got := b.world.Typed("p9"); len(got) != 1 {
		t.Errorf("typed %q, want the first key alone", got)
	}
	// it answered it all and submitted before the bridge's first key: nothing is typed
	b = askPane(t, []string{askLine("toolu_q1", threeQs)}, fakeScreen(threeQs, 0, "1", "1", "\x1b[C", "1", "1"))
	if status, out := post(t, b, map[string]any{"id": "toolu_q1", "answers": answers}); status != 409 {
		t.Errorf("answered on the PC first: %d %v", status, out)
	}
	if got := b.world.Typed("p9"); len(got) != 0 {
		t.Errorf("typed %q into a dialog that's gone", got)
	}
}

// A key the screen never shows (the app hung, or ignored it) stops it: the next key is never decided on a screen
// from before the last one.
func TestAnswerStopsWhenTheScreenDoesNotMove(t *testing.T) {
	still := newFakeAsk(threeQs).screen()
	b := askPane(t, []string{askLine("toolu_q1", threeQs)}, func([]string) string { return still })
	status, out := post(t, b, map[string]any{"id": "toolu_q1", "answers": []askAnswer{{Pick: []string{"main"}}, {Pick: []string{"Fields"}}, {Pick: []string{"Table"}}}})
	if status != 409 {
		t.Fatalf("answer: %d %v", status, out)
	}
	if got := b.world.Typed("p9"); !slices.Equal(got, []string{"1"}) {
		t.Errorf("typed %q, want one key", got)
	}
}

func TestAnswerRefusals(t *testing.T) {
	b := askPane(t, []string{askLine("toolu_q1", threeQs)}, fakeScreen(threeQs, -1))
	good := []askAnswer{{Pick: []string{"main"}}, {Pick: []string{"Fields"}}, {Pick: []string{"Table"}}}
	for _, c := range []struct {
		name   string
		body   any
		status int
		code   string
	}{
		{"another id", map[string]any{"id": "toolu_old", "answers": good}, 409, "question_changed"},
		{"too few", map[string]any{"id": "toolu_q1", "answers": good[:2]}, 400, "invalid_params"},
		{"not an option", map[string]any{"id": "toolu_q1", "answers": []askAnswer{{Pick: []string{"develop"}}, good[1], good[2]}}, 400, "invalid_params"},
		{"two picks on a single-select", map[string]any{"id": "toolu_q1", "answers": []askAnswer{{Pick: []string{"main", "docs/api"}}, good[1], good[2]}}, 400, "invalid_params"},
		{"text on a preview", map[string]any{"id": "toolu_q1", "answers": []askAnswer{good[0], good[1], {Pick: []string{"Table"}, Text: "x"}}}, 400, "invalid_params"},
		{"notes without a preview", map[string]any{"id": "toolu_q1", "answers": []askAnswer{{Pick: []string{"main"}, Notes: "x"}, good[1], good[2]}}, 400, "invalid_params"},
		{"nothing on a multi-select", map[string]any{"id": "toolu_q1", "answers": []askAnswer{good[0], {}, good[2]}}, 400, "invalid_params"},
		{"answers and chat", map[string]any{"id": "toolu_q1", "answers": good, "chat": "hm"}, 400, "invalid_params"},
		{"an unknown key", map[string]any{"id": "toolu_q1", "answers": good, "force": true}, 400, "invalid_params"},
		{"an empty chat", map[string]any{"id": "toolu_q1", "chat": " "}, 400, "invalid_params"},
		{"a prompt's press not a digit", map[string]any{"prompt": "x", "press": "y"}, 400, "invalid_params"},
	} {
		status, out := post(t, b, c.body)
		if errBody, _ := out["error"].(map[string]any); status != c.status || errBody["code"] != c.code {
			t.Errorf("%s: %d %v, want %d %s", c.name, status, out, c.status, c.code)
		}
	}
	if got := b.world.Typed("p9"); len(got) != 0 {
		t.Errorf("typed %q", got)
	}
	// one answer at a time per pane, /input's press too
	b.srv.answering.Store("p9", true)
	if status, out := post(t, b, map[string]any{"id": "toolu_q1", "answers": good}); status != 409 || out["error"].(map[string]any)["code"] != "answer_in_progress" {
		t.Errorf("a second answer: %d %v", status, out)
	}
	if status, _, _ := b.do(t, "POST", "/api/panes/p9/input", b.token, []byte(`{"press":"1"}`)); status != 409 {
		t.Errorf("a press beside an answer: %d", status)
	}
	for _, r := range []struct{ path, body string }{{"input", `{"text":"hi","enter":true}`}, {"scroll", `{"direction":"up"}`}} {
		if status, _, _ := b.do(t, "POST", "/api/panes/p9/"+r.path, b.token, []byte(r.body)); status != 409 {
			t.Errorf("/%s while an answer types: %d", r.path, status)
		}
	}
	b.srv.answering.Delete("p9")
	// the question answered meanwhile (its tool_result in the transcript): nothing to answer
	b = askPane(t, []string{askLine("toolu_q1", threeQs), answerLine("toolu_q1", false)}, fakeScreen(threeQs, -1))
	if status, out := post(t, b, map[string]any{"id": "toolu_q1", "answers": good}); status != 409 {
		t.Errorf("an answered question: %d %v", status, out)
	}
}

// Chat about this refuses the questions; once the worker's turn has ended, chat goes to it as a message.
func TestAnswerChatAboutThis(t *testing.T) {
	linuxOnly(t)
	b := askPane(t, []string{askLine("toolu_q1", threeQs)}, fakeScreen(threeQs, -1))
	b.world.OnPrompt(func(pane, _ string) { b.world.Set(pane, "working"); b.world.Set(pane, "done") })
	type result struct {
		status int
		out    map[string]any
	}
	done := make(chan result, 1)
	go func() {
		status, out := post(t, b, map[string]any{"id": "toolu_q1", "chat": "Which of these ships first?"})
		done <- result{status, out}
	}()
	waitUntil(t, 5*time.Second, "Chat about this is pressed", func() bool {
		f := newFakeAsk(threeQs)
		for _, k := range b.world.Typed("p9") {
			f.feed(k)
		}
		return f.done == "chat"
	})
	if len(b.world.Prompts()) != 0 {
		t.Fatal("told it before its turn ended")
	}
	waitUntil(t, 5*time.Second, "the pane free for another answer while the message waits", func() bool {
		_, busy := b.srv.answering.Load("p9")
		return !busy
	})
	turnEnds(t, b, "working", "done") // it asks what to clarify
	select {
	case r := <-done:
		if r.status != 200 {
			t.Fatalf("chat: %d %v", r.status, r.out)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("the chat answer never returned")
	}
	if got := b.world.Prompts(); len(got) != 1 || got[0] != (fakeherdr.Prompt{Pane: "p9", Text: "Which of these ships first?"}) {
		t.Errorf("prompts %v", got)
	}
	if got := b.world.Typed("p9"); !slices.Equal(got, []string{keyDown.raw, keyDown.raw, keyDown.raw, keyDown.raw, keyEnter.raw}) {
		t.Errorf("typed %q", got)
	}
}

// A permission prompt (read off the screen, as /input's press): its digit once the screen still shows it, then the
// text as a message once the turn it ended has ended.
func TestAnswerAPermission(t *testing.T) {
	linuxOnly(t)
	screen := dialog(t, "permission.txt")
	b := askPane(t, nil, func(typed []string) string {
		if len(typed) > 0 {
			return "⏺ Bash(touch made-by-test.txt)\n  ⎿  Interrupted · What should Claude do instead?\n\n" + strings.Repeat("─", 60) + "\n❯ "
		}
		return screen
	})
	b.world.OnPrompt(func(pane, _ string) { b.world.Set(pane, "working"); b.world.Set(pane, "done") })
	prompt := promptIdentity(stripAnsi(screen))
	if status, out := post(t, b, map[string]any{"prompt": prompt + " (old)", "press": "4"}); status != 409 || out["error"].(map[string]any)["code"] != "prompt_changed" {
		t.Errorf("another prompt: %d %v", status, out)
	}
	if len(b.world.Typed("p9")) != 0 {
		t.Fatal("pressed on another prompt")
	}
	done := make(chan int, 1)
	go func() {
		status, _ := post(t, b, map[string]any{"prompt": prompt, "press": "4", "text": "use a temp dir instead"})
		done <- status
	}()
	waitUntil(t, 5*time.Second, "No is pressed", func() bool { return len(b.world.Typed("p9")) == 1 })
	turnEnds(t, b, "idle") // "No" ends the turn
	if status := <-done; status != 200 {
		t.Fatalf("permission: %d", status)
	}
	if got := b.world.Typed("p9"); !slices.Equal(got, []string{"4"}) {
		t.Errorf("typed %q", got)
	}
	if got := b.world.Prompts(); len(got) != 1 || got[0].Text != "use a temp dir instead" {
		t.Errorf("prompts %v", got)
	}
}

// Asked again (the refusal invites a new question) rather than its turn ended: the message isn't told, at once.
func TestAnswerChatNotToldWhenItAsksAgain(t *testing.T) {
	linuxOnly(t)
	b := askPane(t, []string{askLine("toolu_q1", threeQs)}, fakeScreen(threeQs, -1))
	done := make(chan int, 1)
	go func() {
		status, _ := post(t, b, map[string]any{"id": "toolu_q1", "chat": "Which of these ships first?"})
		done <- status
	}()
	waitUntil(t, 5*time.Second, "Chat about this is pressed", func() bool { return len(b.world.Typed("p9")) == 5 })
	turnEnds(t, b, "working", "blocked") // another question
	select {
	case status := <-done:
		if status != 502 {
			t.Errorf("chat: %d, want 502 not_delivered", status)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("the chat answer never returned")
	}
	if got := b.world.Prompts(); len(got) != 0 {
		t.Errorf("told it at a new question: %v", got)
	}
}

func linuxOnly(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("a pane's Claude account is read from /proc: Linux only")
	}
}

// turnEnds moves p9 through statuses once the bridge's look at its turn has seen it still at the dialog, then lets
// the look come again.
func turnEnds(t *testing.T, b *testBridge, statuses ...string) {
	t.Helper()
	clk := b.srv.clock.(*fakeherdr.FakeClock)
	clockWaiting(t, clk, "the look at its turn", askTellPoll)
	for _, st := range statuses {
		b.world.Set("p9", st)
	}
	clk.Advance(askTellPoll)
}
