package app

// POST /api/panes/:id/answer's wiring on fakeherdr: the transcript's question, the keys question.Drive decides typed
// into the pane (send_text, a paste by send_input), its stops as 409s, and a message told once the turn has ended.
// question's own tests drive a model of the whole dialog.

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

	"github.com/y011d4/herdr-yoicks/internal/desk"
	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/internal/question"
	"github.com/y011d4/herdr-yoicks/internal/transcript"
	"github.com/y011d4/herdr-yoicks/internal/worker"
	"github.com/y011d4/herdr-yoicks/tools/fakeherdr"
)

// fruit is one.txt's question.
var fruit = []model.AskQuestion{{Question: "Which fruit should go first?", Header: "Fruit", Options: []model.AskOption{
	{Label: "apple", Description: "Crisp"}, {Label: "banana", Description: "Soft"}}}}

const down, enter = "\x1b[B", "\r"

func paste(s string) string { return "\x1b[200~" + s + "\x1b[201~" }

func dialog(t *testing.T, name string) string {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("..", "..", "testdata", "ask-dialog", name))
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// oneScreen draws testdata/ask-dialog/one.txt after the keys typed: ↓ moves its ❯ a row down, a paste goes into Type
// something, anything else (Enter, a digit) closes it.
func oneScreen(t *testing.T) func(typed []string) string {
	one := strings.Replace(dialog(t, "one.txt"), "❯ 1.", "  1.", 1)
	return func(typed []string) string {
		row, text := 1, "Type something."
		for _, k := range typed {
			switch {
			case k == down:
				row++
			case strings.HasPrefix(k, "\x1b[200~"):
				text = strings.TrimSuffix(strings.TrimPrefix(k, "\x1b[200~"), "\x1b[201~")
			default:
				return strings.Repeat("─", 60) + "\n❯ "
			}
		}
		return strings.Replace(strings.Replace(one, "Type something.", text, 1), fmt.Sprintf("  %d.", row), fmt.Sprintf("❯ %d.", row), 1)
	}
}

// askLine is a transcript's assistant line asking qs (tool_use id), or its answer's user line (tool_result).
func askLine(id string, qs []model.AskQuestion) string {
	b, _ := json.Marshal(map[string]any{"type": "assistant", "timestamp": "2026-12-02T09:00:00.000Z", "message": map[string]any{
		"role": "assistant", "content": []any{map[string]any{"type": "tool_use", "id": id, "name": "AskUserQuestion", "input": map[string]any{"questions": qs}}}}})
	return string(b)
}

func answerLine(id string, isError bool) string {
	b, _ := json.Marshal(map[string]any{"type": "user", "timestamp": "2026-12-02T09:01:00.000Z", "message": map[string]any{
		"role": "user", "content": []any{map[string]any{"type": "tool_result", "tool_use_id": id, "content": "The user answered", "is_error": isError}}}})
	return string(b)
}

// realHome is transcript.Home as the tests start.
var realHome = transcript.Home

// askPane is a bridge whose pane p9 (the agent docs, blocked) has the transcript lines and the screen screen draws from
// what was typed into it; its clock moves on whenever the answer waits on it.
func askPane(t *testing.T, lines []string, screen func(typed []string) string) *testBridge {
	t.Helper()
	// once per test, after its bridges' own cleanups: a second askPane (a loop's) keeps it, as the first's bridge, alive
	// until the test ends, reads it (its lookups resolve transcripts)
	if transcript.Home == realHome {
		transcript.Home = t.TempDir()
		t.Cleanup(func() { transcript.Home = realHome })
	}
	cwd := "/work/docs"
	dir := filepath.Join(transcript.Home, ".claude", "projects", transcript.Slug(cwd))
	os.MkdirAll(dir, 0o755)
	os.WriteFile(filepath.Join(dir, "5e55-1.jsonl"), []byte(strings.Join(lines, "\n")+"\n"), 0o644)
	clk := fakeherdr.NewFakeClock()
	b := startBridge(t, desk.Config{}, nil, func(s *server) { s.clock = clk })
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
			if !clk.AdvancePending(question.Steady) && !clk.AdvancePending(question.Poll) {
				time.Sleep(time.Millisecond)
			}
		}
	}()
	t.Cleanup(func() { close(stop); <-stopped })
	return b
}

func post(t *testing.T, b *testBridge, body any) (int, map[string]any) {
	t.Helper()
	raw, _ := json.Marshal(body)
	status, text, _ := b.do(t, "POST", "/api/panes/p9/answer", b.token, raw)
	var out map[string]any
	json.Unmarshal([]byte(text), &out)
	return status, out
}

// The keys go in as Drive decides them: down to Type something, the text pasted, Enter.
func TestAnswerPane(t *testing.T) {
	b := askPane(t, []string{askLine("toolu_f", fruit)}, oneScreen(t))
	if status, out := post(t, b, map[string]any{"id": "toolu_f", "answers": []question.Answer{{Text: "cherry"}}}); status != 200 {
		t.Fatalf("answer: %d %v", status, out)
	}
	if got, want := b.world.Typed("p9"), []string{down, down, paste("cherry"), enter}; !slices.Equal(got, want) {
		t.Errorf("typed %q, want %q", got, want)
	}
}

// Another question on the screen after the first key (the PC answered): it stops there, a 409 at that question.
func TestAnswerStopsWhenTheScreenMovesOn(t *testing.T) {
	b := askPane(t, []string{askLine("toolu_f", fruit)}, func(typed []string) string {
		if len(typed) == 0 {
			return dialog(t, "one.txt")
		}
		return dialog(t, "q1.txt")
	})
	status, out := post(t, b, map[string]any{"id": "toolu_f", "answers": []question.Answer{{Text: "cherry"}}})
	if errBody, _ := out["error"].(map[string]any); status != 409 || errBody["code"] != "question_changed" || out["step"] != 0.0 {
		t.Fatalf("answer: %d %v, want 409 question_changed at step 0", status, out)
	}
	if got := b.world.Typed("p9"); !slices.Equal(got, []string{down}) {
		t.Errorf("typed %q, want the first key alone", got)
	}
}

func TestAnswerRefusals(t *testing.T) {
	b := askPane(t, []string{askLine("toolu_f", fruit)}, oneScreen(t))
	good := []question.Answer{{Pick: []string{"apple"}}}
	for _, c := range []struct {
		name   string
		body   any
		status int
		code   string
	}{
		{"another id", map[string]any{"id": "toolu_old", "answers": good}, 409, "question_changed"},
		{"not an option", map[string]any{"id": "toolu_f", "answers": []question.Answer{{Pick: []string{"cherry"}}}}, 400, "invalid_params"},
		{"answers and chat", map[string]any{"id": "toolu_f", "answers": good, "chat": "hm"}, 400, "invalid_params"},
		{"an unknown key", map[string]any{"id": "toolu_f", "answers": good, "force": true}, 400, "invalid_params"},
		{"an empty chat", map[string]any{"id": "toolu_f", "chat": " "}, 400, "invalid_params"},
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
	if status, out := post(t, b, map[string]any{"id": "toolu_f", "answers": good}); status != 409 || out["error"].(map[string]any)["code"] != "answer_in_progress" {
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
	b = askPane(t, []string{askLine("toolu_f", fruit), answerLine("toolu_f", false)}, oneScreen(t))
	if status, out := post(t, b, map[string]any{"id": "toolu_f", "answers": good}); status != 409 {
		t.Errorf("an answered question: %d %v", status, out)
	}
}

// Chat about this refuses the questions; once the worker's turn has ended, chat goes to it as a message (its input box
// cleared first: 2.1.339's Esc leaves the dialog's typed texts there), unless it asks
// again (the refusal invites a new question), which takes none.
func TestAnswerChatAboutThis(t *testing.T) {
	linuxOnly(t)
	for _, c := range []struct {
		turn    []string
		status  int
		told    []fakeherdr.Prompt
		cleared bool // its input box emptied before the message
	}{
		{[]string{"working", "done"}, 200, []fakeherdr.Prompt{{Pane: "p9", Text: "Which of these ships first?"}}, true}, // it asks what to clarify
		{[]string{"working", "blocked"}, 502, nil, false},                                                               // another question
	} {
		b := askPane(t, []string{askLine("toolu_f", fruit)}, oneScreen(t))
		b.world.OnPrompt(func(pane, _ string) { b.world.Set(pane, "working"); b.world.Set(pane, "done") })
		done := make(chan int, 1)
		go func() {
			status, _ := post(t, b, map[string]any{"id": "toolu_f", "chat": "Which of these ships first?"})
			done <- status
		}()
		waitUntil(t, 5*time.Second, "the pane free for another answer while the message waits", func() bool {
			_, busy := b.srv.answering.Load("p9")
			return len(b.world.Typed("p9")) == 4 && !busy
		})
		if len(b.world.Prompts()) != 0 {
			t.Fatal("told it before its turn ended")
		}
		turnEnds(t, b, c.turn...)
		select {
		case status := <-done:
			if status != c.status {
				t.Errorf("%v: %d, want %d", c.turn, status, c.status)
			}
		case <-time.After(10 * time.Second):
			t.Fatal("the chat answer never returned")
		}
		if got := b.world.Prompts(); !slices.Equal(got, c.told) {
			t.Errorf("%v: prompts %v", c.turn, got)
		}
		want := []string{down, down, down, enter}
		if c.cleared {
			want = append(want, worker.ComposerClear)
		}
		if got := b.world.Typed("p9"); !slices.Equal(got, want) {
			t.Errorf("%v: typed %q", c.turn, got)
		}
	}
}

// A permission prompt (read off the screen, as /input's press): its digit once the screen still shows it, then the text
// as a message once the turn it ended has ended.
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
	prompt := question.PromptIdentity(model.StripANSI(screen))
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
	if got := b.world.Typed("p9"); !slices.Equal(got, []string{"4", worker.ComposerClear}) {
		t.Errorf("typed %q", got)
	}
	if got := b.world.Prompts(); len(got) != 1 || got[0].Text != "use a temp dir instead" {
		t.Errorf("prompts %v", got)
	}
}

// A permission counting down to its auto-block (testdata/ask-dialog/permission-countdown.txt): the screen a second on
// from the card's read still takes its digit; once the countdown has blocked the request, the dialog gone, the answer is
// a 409 at once, nothing pressed.
func TestAnswerAPermissionCountingDown(t *testing.T) {
	linuxOnly(t)
	screen := dialog(t, "permission-countdown.txt")
	prompt := question.PromptIdentity(model.StripANSI(screen)) // as the card read it
	for _, c := range []struct {
		name, screen string
		status       int
		typed        []string
	}{
		{"a second on", strings.Replace(screen, "in 1:54,", "in 1:53,", 1), 200, []string{"1"}},
		{"blocked", "● Bash(rm -rf /tmp/made-up/build-output)\n  ⎿  Blocked: no answer in time\n\n" + strings.Repeat("─", 60) + "\n❯ ", 409, nil},
	} {
		b := askPane(t, nil, func([]string) string { return c.screen })
		status, out := post(t, b, map[string]any{"prompt": prompt, "press": "1"})
		if e, _ := out["error"].(map[string]any); status != c.status || status == 409 && e["code"] != "prompt_changed" {
			t.Errorf("%s: %d %v", c.name, status, out)
		}
		if got := b.world.Typed("p9"); !slices.Equal(got, c.typed) {
			t.Errorf("%s: typed %q", c.name, got)
		}
	}
}

func linuxOnly(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("a pane's Claude account is read from /proc: Linux only")
	}
}

// turnEnds moves p9 through statuses once the bridge's look at its turn has seen it still at the dialog, then lets the
// look come again.
func turnEnds(t *testing.T, b *testBridge, statuses ...string) {
	t.Helper()
	clk := b.srv.clock.(*fakeherdr.FakeClock)
	clockWaiting(t, clk, "the look at its turn", askTellPoll)
	for _, st := range statuses {
		b.world.Set("p9", st)
	}
	clk.Advance(askTellPoll)
}
