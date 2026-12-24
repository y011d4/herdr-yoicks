package app

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"os"
	"slices"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/y011d4/herdr-yoicks/internal/desk"
	"github.com/y011d4/herdr-yoicks/internal/model"
)

// ask sends the fake a question and returns it, pending.
func (b *hlBridge) ask(t *testing.T, script string) *model.HeadlessPending {
	t.Helper()
	b.send(t, script)
	return b.waitFor(t, "the question", func(v model.OrchestratorView) bool { return v.Headless.Pending != nil }).Headless.Pending
}

// deferredIDs is the ids of the questions put off, as the State has them.
func deferredIDs(v model.OrchestratorView) []string {
	ids := []string{}
	for _, d := range v.Headless.Deferred {
		ids = append(ids, d.ID)
	}
	return ids
}

func TestHeadlessAskAndAnswer(t *testing.T) {
	b := runningHeadless(t)
	b.send(t, "ask")
	v := b.waitFor(t, "the question", func(v model.OrchestratorView) bool { return v.Headless.Pending != nil })
	p := v.Headless.Pending
	if v.Headless.Status != "blocked" || len(p.Questions) != 1 || p.Questions[0].Question != "Which fruit?" || len(p.Questions[0].Options) != 2 {
		t.Fatalf("%+v %+v", v.Headless, p)
	}
	if status, body := b.post(t, "answer", `{"id":"stale","answers":{"Which fruit?":"apple"}}`); status != 409 {
		t.Errorf("a stale id: %d %s", status, body)
	}
	b.ok(t, "answer", `{"id":"`+p.ID+`","answers":{"Which fruit?":"cherry, apple"}}`)
	b.waitFor(t, "the turn's end", func(v model.OrchestratorView) bool { return v.Headless.Status == "done" && v.Headless.Pending == nil })
	_, tr, _ := b.do(t, "GET", "/api/panes/hl:h1/transcript", b.token, nil)
	if !strings.Contains(tr, `\"behavior\":\"allow\"`) || !strings.Contains(tr, `\"answers\":{\"Which fruit?\":\"cherry, apple\"}`) {
		t.Errorf("the tool_result: %s", tr)
	}
	if status, _ := b.post(t, "answer", `{"id":"`+p.ID+`","answers":{"Which fruit?":"apple"}}`); status != 409 {
		t.Errorf("answered twice: %d", status)
	}

	// what it said before asking shows while the question waits (narration, as Claude Code writes it)
	b.send(t, "ask 2")
	v = b.waitFor(t, "the question", func(v model.OrchestratorView) bool { return v.Headless.Pending != nil })
	if q := v.Headless.Pending.Questions; len(q) != 2 || q[1].Question != "Size?" {
		t.Fatalf("questions %+v", q)
	}
	var chat struct{ Items []model.TimelineItem }
	_, tr, _ = b.do(t, "GET", "/api/panes/hl:h1/transcript", b.token, nil)
	json.Unmarshal([]byte(tr), &chat)
	if n := len(chat.Items); n < 2 || chat.Items[n-2].Kind != "assistant" || chat.Items[n-2].Text != "Before you pick: apple is sweet, cherry is sour." ||
		chat.Items[n-1].Name != "AskUserQuestion" {
		t.Errorf("the chat while it asks: %s", tr)
	}
	// Chat about this: refused with Claude Code's words, the answers so far in them
	for _, body := range []string{`{"id":"x","chat":true,"deny":"no"}`, `{"id":"x","chat":true,"answers":{"a":1}}`, `{"id":"x","chat":true,"answers":"a"}`, `{"chat":true}`, `{"id":"x"}`} {
		if status, out := b.post(t, "answer", body); status != 400 {
			t.Errorf("%s: %d %s", body, status, out)
		}
	}
	b.ok(t, "answer", `{"id":"`+v.Headless.Pending.ID+`","chat":true,"answers":{"Which fruit?":"apple"}}`)
	b.waitFor(t, "the turn's end", func(v model.OrchestratorView) bool { return v.Headless.Status == "done" && v.Headless.Pending == nil })
	_, tr, _ = b.do(t, "GET", "/api/panes/hl:h1/transcript", b.token, nil)
	chat.Items = nil
	json.Unmarshal([]byte(tr), &chat)
	refused := chat.Items[len(chat.Items)-2] // then the fake's reply
	if refused.Kind != "tool_result" || !refused.IsError || refused.Text != clarify(v.Headless.Pending.Questions, map[string]any{"Which fruit?": "apple"}) {
		t.Errorf("the tool_result: %s", tr)
	}

	// a message naming the question (the web's Chat about this) is about it, not its answer (that is
	// the panel's Type something.): it is written, then the question refused as Chat about this
	b.send(t, "ask 2")
	v = b.waitFor(t, "the question", func(v model.OrchestratorView) bool { return v.Headless.Pending != nil })
	for _, body := range []string{`{"text":"x","answers":["cherry"]}`, `{"text":"x","question":1}`} {
		if status, out := b.post(t, "send", body); status != 400 {
			t.Errorf("%s: %d %s", body, status, out)
		}
	}
	if status, out := b.post(t, "send", `{"text":"what is cherry?","question":"`+v.Headless.Pending.ID+`","answers":{"Which fruit?":"cherry"}}`); status != 200 || !strings.HasPrefix(out, `{"ok":true,"id":"`) { // the panel's so far
		t.Fatalf("send: %d %s", status, out)
	}
	b.waitStdin(t, `"content":"what is cherry?"`)
	waitUntil(t, 5*time.Second, "its reply", func() bool { // the fake takes it as the next turn, Claude Code at the refusal
		_, tr, _ = b.do(t, "GET", "/api/panes/hl:h1/transcript", b.token, nil)
		return strings.Contains(tr, `"text":"echo: what is cherry?"`)
	})
	b.waitFor(t, "no question", func(v model.OrchestratorView) bool { return v.Headless.Status == "done" && v.Headless.Pending == nil })
	if strings.Count(tr, `The user wants to clarify these questions.`) != 2 || !strings.Contains(tr, `Answer: cherry`) || strings.Contains(tr, `\"answers\":{\"Size?\"`) ||
		!strings.Contains(tr, `"text":"echo: what is cherry?"`) {
		t.Errorf("the tool_result: %s", tr)
	}
	// while a question is open, one not naming it (sent as it came) or naming another is refused,
	// unwritten: Claude Code would hold it, unseen, until the question is answered
	b.send(t, "ask")
	v = b.waitFor(t, "the question", func(v model.OrchestratorView) bool { return v.Headless.Pending != nil })
	for _, body := range []string{`{"text":"not about it"}`, `{"text":"nor this","question":"older","answers":{"Which fruit?":"cherry"}}`} {
		if status, out := b.post(t, "send", body); status != 409 || !strings.Contains(out, `"question_pending"`) {
			t.Errorf("%s: %d %s", body, status, out)
		}
	}
	b.ok(t, "answer", `{"id":"`+v.Headless.Pending.ID+`","answers":{"Which fruit?":"apple"}}`)
	b.waitStatus(t, "done")
	b.send(t, "after it") // answered: a message goes as any
	b.waitStdin(t, `"content":"after it"`)
	b.waitStatus(t, "done")
	if _, stdin := b.runs(t); strings.Contains(strings.Join(stdin, "\n"), "about it") || strings.Contains(strings.Join(stdin, "\n"), "nor this") {
		t.Errorf("a refused message was written: %q", stdin)
	}

	// an interrupt cancels the call and the question
	b.send(t, "ask")
	b.waitFor(t, "the question", func(v model.OrchestratorView) bool { return v.Headless.Pending != nil })
	var status int
	var body string
	b.gate.during(func() { status, body = b.post(t, "interrupt", "") }) // the refusal at a model's pace
	if status != 200 {
		t.Fatalf("interrupt: %d %s", status, body)
	}
	b.waitFor(t, "no question", func(v model.OrchestratorView) bool { return v.Headless.Pending == nil && v.Headless.Status == "idle" })
}

// Its question is told by the State before the status is: the web's OS notification takes the question's words from it.
// They go nowhere else: ntfy and the PC's notification say only that it is blocked.
func TestHeadlessQuestionTold(t *testing.T) {
	type post struct{ whole, told string } // its line, headers and body; its title and body
	posts := make(chan post, 8)
	ntfy := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		whole, _ := httputil.DumpRequest(r, true)
		_, body, _ := strings.Cut(string(whole), "\r\n\r\n")
		posts <- post{string(whole), r.Header.Get("Title") + " | " + body}
	}))
	t.Cleanup(ntfy.Close)
	b := startHeadless(t, t.TempDir(), nil, nil)
	b.srv.cfg.NotifyURL = &ntfy.URL
	b.start(t)
	b.waitStatus(t, "idle")
	c, _, err := b.dial(t, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer c.CloseNow()
	readUntil(t, c, "state") // registered: Dial returns before the server adds the client
	b.send(t, "ask")
	asked := false // the last State the client has: with the question or not
	for {
		m := readMsg(t, c)
		if m["type"] == "state" {
			s, _ := json.Marshal(m)
			asked = strings.Contains(string(s), "Which fruit?")
		}
		if m["type"] == "agent_status" && m["to"] == "blocked" {
			break
		}
	}
	if !asked {
		t.Error("blocked was told before the State had the question")
	}
	// all that is told of the question and of its answer's turn: a blocked and a done, in any order (a goroutine each)
	b.ok(t, "answer", `{"id":"`+b.view(t).Headless.Pending.ID+`","answers":{"Which fruit?":"apple"}}`)
	b.waitStatus(t, "done")
	var got []string
	for wait := time.After(5 * time.Second); ; {
		select {
		case p := <-posts:
			if strings.Contains(p.whole, "fruit") {
				t.Errorf("ntfy got the question's words: %s", p.whole)
			}
			if got = append(got, p.told); len(got) == 2 {
				wait = time.After(200 * time.Millisecond) // and no third one
			}
			continue
		case <-wait:
		}
		break
	}
	slices.Sort(got)
	if want := []string{"H1 -> blocked | H1 · pane hl:h1", "H1 -> done | H1 · pane hl:h1"}; !slices.Equal(got, want) {
		t.Errorf("ntfy got %q, want %q", got, want)
	}
	waitUntil(t, 5*time.Second, "both show on the PC", func() bool { return len(b.world.Notifications()) >= 2 })
	got = nil
	for _, n := range b.world.Notifications() {
		if strings.Contains(fmt.Sprint(n), "fruit") {
			t.Errorf("the PC got the question's words: %v", n)
		}
		got = append(got, fmt.Sprint(n["title"], " | ", n["body"]))
	}
	slices.Sort(got)
	if want := []string{"H1 → blocked | headless orchestrator", "H1 → done | headless orchestrator"}; !slices.Equal(got, want) {
		t.Errorf("on the PC: %q, want %q", got, want)
	}
}

// The race: a message sent as a question comes, still on its way (in the stream, not at approve yet,
// so no one has seen it), is refused unwritten, as one while it is pending: the web keeps it as its
// draft. The question reaches the Desk and waits for the user.
func TestHeadlessSendBehindAQuestion(t *testing.T) {
	b := runningHeadless(t)
	h := b.srv.headless[b.name]
	b.send(t, "askhold")
	waitUntil(t, 5*time.Second, "the question in the stream", func() bool {
		h.mu.Lock()
		defer h.mu.Unlock()
		return len(h.asks) == 1
	})
	for _, body := range []string{`{"text":"and this?"}`, `{"text":"and this?","question":"an-answered-one"}`} {
		if status, out := b.post(t, "send", body); status != 409 || !strings.Contains(out, `"question_pending"`) {
			t.Fatalf("send %s: %d %s", body, status, out)
		}
	}
	h.queueSchedule("[yoicks] news") // a wake-up waits behind it too
	if b.clock.Advance(2 * wakeCoalesce); b.queuedWakes() != 1 {
		t.Fatal("a wake-up written behind a question on its way")
	}
	b.release(t)
	v := b.waitFor(t, "the question", func(v model.OrchestratorView) bool { return v.Headless.Pending != nil })
	if status, out := b.post(t, "send", `{"text":"and this?"}`); status != 409 {
		t.Fatalf("send, the question pending: %d %s", status, out)
	}
	b.ok(t, "answer", `{"id":"`+v.Headless.Pending.ID+`","answers":{"Which fruit?":"apple"}}`)
	b.waitStatus(t, "done")
	b.clock.Advance(wakeCoalesce)
	b.waitStdin(t, `"content":"[yoicks] news"`)
	b.waitStatus(t, "done")
	if held, n := b.queuedWakes(), len(b.wakesWith(t, "[yoicks] news")); held != 0 || n != 1 {
		t.Errorf("after its answer: %d held, written %d times", held, n)
	}
	if _, stdin := b.runs(t); strings.Contains(strings.Join(stdin, "\n"), "and this?") {
		t.Errorf("a refused message was written: %q", stdin)
	}
}

// A question on its way (in the stream, not at approve yet) when its child ends never comes: no question holds a send
// while it is down, the next child takes messages at once, and isn't warned of it.
func TestHeadlessQuestionOnItsWayWhenItsChildEnds(t *testing.T) {
	b := runningHeadless(t)
	h := b.srv.headless[b.name]
	b.send(t, "askhold")
	waitUntil(t, 5*time.Second, "the question in the stream", func() bool {
		h.mu.Lock()
		defer h.mu.Unlock()
		return len(h.asks) == 1
	})
	h.mu.Lock()
	pid := h.child.cmd.Process.Pid
	h.mu.Unlock()
	syscall.Kill(pid, syscall.SIGKILL) // it crashes before approve
	waitUntil(t, 10*time.Second, "its end", func() bool {
		h.mu.Lock()
		defer h.mu.Unlock()
		return h.restartTimer != nil
	})
	if status, out := b.post(t, "send", `{"text":"hello"}`); status != 409 || !strings.Contains(out, `"not_running"`) {
		t.Errorf("send before the restart: %d %s", status, out)
	}
	waitUntil(t, 10*time.Second, "the restart", b.restartDue)
	b.waitStatus(t, "done") // the next child, its restart's notice answered
	if status, out := b.post(t, "send", `{"text":"hello"}`); status != 200 {
		t.Fatalf("send to the next child: %d %s", status, out)
	}
	b.clock.Advance(askReachWait) // the question's check
	if v := b.view(t); hasWarning(v, "question_route") {
		t.Errorf("the next child warned of it: %+v", v.Headless.Warnings)
	}
}

func TestClarifyIsClaudeCodes(t *testing.T) {
	got := clarify([]model.AskQuestion{{Question: "Which fruit?"}, {Question: `Say "hi"?`}}, map[string]any{"Which fruit?": "apple, cherry", `Say "hi"?`: ""})
	want := "The user wants to clarify these questions.\n" +
		"    This means they may have additional information, context or questions for you.\n" +
		"    Take their response into account and then reformulate the questions if appropriate.\n" +
		"    Start by asking them what they would like to clarify.\n" +
		"    Questions asked:\n" +
		"- \"Which fruit?\"\n  Answer: apple, cherry\n" +
		"- \"Say \"hi\"?\"\n  (No answer provided)"
	if got != want {
		t.Errorf("got %q", got)
	}
}

// The approve call stays open past Claude Code's 60 s with progress.
func TestHeadlessApproveSendsProgress(t *testing.T) {
	b := runningHeadless(t)
	b.send(t, "ask")
	v := b.waitFor(t, "the question", func(v model.OrchestratorView) bool { return v.Headless.Pending != nil })
	for n := 1; n <= 5; n++ {
		b.pass(t, "the held approve", approveProgress)
		waitUntil(t, 5*time.Second, "progress", func() bool {
			f, _ := os.ReadFile(b.log)
			return strings.Count(string(f), `"progress"`) >= n
		})
	}
	b.post(t, "answer", `{"id":"`+v.Headless.Pending.ID+`","answers":{"Which fruit?":"apple"}}`)
	b.waitStatus(t, "done")
}

// An AskUserQuestion that never reaches approve: the Desk is told.
func TestHeadlessQuestionNotReachingTheDesk(t *testing.T) {
	b := runningHeadless(t)
	b.send(t, "ask") // through approve: no warning
	v := b.waitFor(t, "the question", func(v model.OrchestratorView) bool { return v.Headless.Pending != nil })
	b.pass(t, "the question check", askReachWait) // it runs before Advance returns
	if v := b.view(t); hasWarning(v, "question_route") {
		t.Fatalf("a question that reached approve: %+v", v.Headless.Warnings)
	}
	b.post(t, "answer", `{"id":"`+v.Headless.Pending.ID+`","answers":{"Which fruit?":"apple"}}`)
	b.waitStatus(t, "done")
	b.send(t, "asknoroute")
	b.waitStatus(t, "done")
	if v := b.view(t); hasWarning(v, "question_route") {
		t.Fatalf("before its check: %+v", v.Headless.Warnings)
	}
	b.pass(t, "the question check", askReachWait)
	v = b.view(t)
	if !hasWarning(v, "question_route") {
		t.Fatalf("no warning: %+v", v.Headless.Warnings)
	}
	for _, w := range v.Headless.Warnings {
		if w.Kind == "question_route" && !slices.Equal(w.Actions, []string{"interrupt"}) {
			t.Errorf("actions %v", w.Actions)
		}
	}
}

// An interrupt (the warning's ■, the composer's) ends the questions on their way: the warning of one
// goes, and one interrupted before its check holds no message and is never warned of.
func TestHeadlessInterruptEndsAQuestionNotReachingTheDesk(t *testing.T) {
	b := runningHeadless(t)
	h := b.srv.headless[b.name]
	onItsWay := func() bool {
		h.mu.Lock()
		defer h.mu.Unlock()
		return len(h.asks) == 1
	}
	b.send(t, "asknoroute")
	waitUntil(t, 5*time.Second, "the question in the stream", onItsWay)
	b.pass(t, "the question check", askReachWait)
	if v := b.view(t); !hasWarning(v, "question_route") {
		t.Fatalf("no warning: %+v", v.Headless.Warnings)
	}
	b.ok(t, "interrupt", "")
	if v := b.view(t); hasWarning(v, "question_route") {
		t.Errorf("the warning stayed after the interrupt: %+v", v.Headless.Warnings)
	}
	b.send(t, "asknoroute")
	waitUntil(t, 5*time.Second, "the question in the stream", onItsWay)
	b.ok(t, "interrupt", "")
	b.send(t, "hello")            // not held by it (409 question_pending)
	b.clock.Advance(askReachWait) // its check
	if v := b.view(t); hasWarning(v, "question_route") {
		t.Errorf("warned of a question interrupted before its check: %+v", v.Headless.Warnings)
	}
}

// Claude Code can give up a question's permission call on its own (its MCP idle limit, a machine
// waking from a sleep longer than it) without the bridge hearing of it: the AskUserQuestion's
// tool_result in the stream ends the Desk's question and the call, so a late answer is a 409, not
// an answer gone nowhere with the Desk working and no turn.
func TestHeadlessQuestionAbandonedByClaudeCode(t *testing.T) {
	b := runningHeadless(t)
	p := b.ask(t, "askabort")
	b.release(t) // Claude Code's idle limit: the error as the tool_result, the turn goes on
	v := b.waitStatus(t, "done")
	if v.Headless.Pending != nil {
		t.Fatalf("the question outlived its call: %+v", v.Headless.Pending)
	}
	if status, body := b.post(t, "answer", `{"id":"`+p.ID+`","answers":{"Which fruit?":"apple"}}`); status != 409 {
		t.Errorf("a late answer: %d %s", status, body)
	}
	if v := b.view(t); v.Headless.Status != "done" || len(v.Headless.Deferred) != 0 {
		t.Errorf("after the late answer: %+v", v.Headless)
	}
	waitUntil(t, 10*time.Second, "the abandoned call's end", func() bool {
		log, _ := os.ReadFile(b.log)
		return strings.Contains(string(log), `"abandoned":`)
	})
}

// A question from a child replaced since (a call admitted before a restart that reaches
// approve after it) is denied, and the current child's pending question stays as it was.
func TestHeadlessQuestionFromAReplacedChild(t *testing.T) {
	b := startHeadless(t, t.TempDir(), nil, func(h *headlessRunner) { h.restartDelays = []time.Duration{100 * time.Millisecond} })
	h := b.srv.headless["h1"]
	b.start(t)
	b.waitStatus(t, "idle")
	h.mu.Lock()
	old := h.epoch // the first child's, as the middleware gave its calls
	h.mu.Unlock()
	b.restarted(t)
	b.send(t, "ask") // the new child's question
	p := b.waitFor(t, "the question", func(v model.OrchestratorView) bool { return v.Headless.Pending != nil }).Headless.Pending
	ctx, cancel := context.WithTimeout(context.WithValue(context.Background(), epochKey{}, old), 2*time.Second)
	defer cancel() // (taken as the pending question, it would wait for an answer)
	res, _, err := h.approve(ctx, &mcp.CallToolRequest{Params: &mcp.CallToolParamsRaw{}}, approveIn{ToolName: "AskUserQuestion", ToolUseID: "t-old", Input: map[string]any{"questions": []any{}}})
	if err != nil || res == nil || !strings.Contains(res.Content[0].(*mcp.TextContent).Text, `"behavior":"deny"`) {
		t.Fatalf("the old child's question: %v %+v", err, res)
	}
	if v := b.view(t); v.Headless.Pending == nil || v.Headless.Pending.ID != p.ID || v.Headless.Status != "blocked" {
		t.Fatalf("the pending question touched: %+v", v.Headless)
	}
	b.ok(t, "answer", `{"id":"`+p.ID+`","answers":{"Which fruit?":"apple"}}`)
	b.waitFor(t, "the turn's end", func(v model.OrchestratorView) bool { return v.Headless.Status == "done" && v.Headless.Pending == nil })
}

// A turn's question (an MCP call) can be handled before its system/init (a stdout line) is
// read: the late init leaves the orchestrator blocked on that question, not working.
func TestHeadlessQuestionBeforeItsInit(t *testing.T) {
	var hold atomic.Bool
	release, applied := make(chan struct{}), make(chan struct{})
	b := startHeadless(t, t.TempDir(), nil, func(h *headlessRunner) {
		h.lineHook = func(line []byte) {
			switch {
			case !hold.Load():
			case strings.Contains(string(line), `"subtype":"init"`):
				<-release // read only once the question is pending
			case strings.Contains(string(line), `"AskUserQuestion"`):
				hold.Store(false)
				close(applied) // the line after it: the init is applied
			}
		}
	})
	b.start(t)
	b.waitStatus(t, "idle")
	hold.Store(true)
	b.send(t, "ask")
	p := b.waitFor(t, "the question", func(v model.OrchestratorView) bool { return v.Headless.Pending != nil }).Headless.Pending
	close(release)
	<-applied
	if v := b.view(t); v.Headless.Pending == nil || v.Headless.Pending.ID != p.ID || v.Headless.Status != "blocked" {
		t.Fatalf("after the late init: %+v", v.Headless)
	}
	b.ok(t, "answer", `{"id":"`+p.ID+`","answers":{"Which fruit?":"apple"}}`)
	b.waitFor(t, "the turn's end", func(v model.OrchestratorView) bool { return v.Headless.Status == "done" && v.Headless.Pending == nil })
}

// A child still talking after a Stop or Clear began the next epoch (it hasn't exited yet) asks
// with its own epoch: its stdio question is denied and never becomes the pending one.
func TestHeadlessStdioQuestionFromAChildBeingReplaced(t *testing.T) {
	b := startHeadless(t, t.TempDir(), nil, nil)
	h := b.srv.headless["h1"]
	b.start(t)
	b.waitStatus(t, "idle")
	h.mu.Lock()
	h.epoch++ // as a Stop or Clear does before the old child has exited
	h.mu.Unlock()
	b.send(t, "askstdio") // its question comes as a can_use_tool on stdout
	b.waitStdin(t, `this orchestrator's session has ended`)
	if v := b.view(t); v.Headless.Pending != nil || v.Headless.Status == "blocked" {
		t.Fatalf("a question from the child being replaced became pending: %+v", v.Headless)
	}
}

// A question put off (the Desk's Answer later): its turn goes on without the answer, the question
// stays on the Desk, the composer is free, and its answer goes later as a message quoting it.
func TestHeadlessDeferQuestion(t *testing.T) {
	stateDir := t.TempDir()
	b := startHeadless(t, stateDir, nil, nil)
	b.start(t)
	if v := b.waitStatus(t, "idle"); v.Headless.Deferred == nil || len(v.Headless.Deferred) != 0 {
		t.Fatalf("deferred, none yet: %#v", v.Headless.Deferred)
	}
	p := b.ask(t, "ask 2")
	for _, body := range []string{`{"id":"x","defer":true,"dismiss":true}`, `{"id":"x","defer":true,"answers":{"a":"b"}}`, `{"id":"x","dismiss":true,"deny":"no"}`, `{"id":"x","defer":true,"chat":true}`, `{"defer":true}`} {
		if status, out := b.post(t, "answer", body); status != 400 {
			t.Errorf("%s: %d %s", body, status, out)
		}
	}
	for _, body := range []string{`{"id":"stale","defer":true}`, `{"id":"` + p.ID + `","dismiss":true}`} { // dismiss: only one put off
		if status, out := b.post(t, "answer", body); status != 409 || !strings.Contains(out, `"stale_question"`) {
			t.Errorf("%s: %d %s", body, status, out)
		}
	}
	b.ok(t, "answer", `{"id":"`+p.ID+`","defer":true}`)
	v := b.waitFor(t, "the turn's end", func(v model.OrchestratorView) bool { return v.Headless.Status == "done" && v.Headless.Pending == nil })
	if d := v.Headless.Deferred; len(d) != 1 || d[0].ID != p.ID || len(d[0].Questions) != 2 || d[0].Questions[1].Question != "Size?" {
		t.Fatalf("deferred %+v", d)
	}
	var chat struct{ Items []model.TimelineItem }
	_, tr, _ := b.do(t, "GET", "/api/panes/hl:h1/transcript", b.token, nil)
	json.Unmarshal([]byte(tr), &chat)
	if told := chat.Items[len(chat.Items)-2]; told.Kind != "tool_result" || !told.IsError || told.Text != deferredMessage { // then the fake's reply
		t.Errorf("the tool_result: %s", tr)
	}
	if status, _ := b.post(t, "answer", `{"id":"`+p.ID+`","defer":true}`); status != 200 || len(b.view(t).Headless.Deferred) != 1 {
		t.Errorf("deferred twice (a wake-up put it off as the user reached for it): %d, %d kept", status, len(b.view(t).Headless.Deferred))
	}
	// the Desk goes on: a message is taken as any
	b.send(t, "meanwhile")
	b.waitStdin(t, `"content":"meanwhile"`)
	b.waitStatus(t, "done")

	// it survives a bridge's restart (its session does)
	if saved := newHeadlessRunner(desk.OrchestratorDef{Name: b.name}.In(stateDir), ""); len(saved.deferred) != 1 || saved.deferred[0].ID != p.ID {
		t.Errorf("saved %+v", saved.deferred)
	}

	// while another question is open its answer waits (Claude Code would hold the message behind that one)
	open := b.ask(t, "ask")
	if status, out := b.post(t, "answer", `{"id":"`+p.ID+`","answers":{"Which fruit?":"apple","Size?":"L"}}`); status != 409 || !strings.Contains(out, `"question_pending"`) {
		t.Errorf("answered behind an open question: %d %s", status, out)
	}
	if got := deferredIDs(b.view(t)); !slices.Equal(got, []string{p.ID}) {
		t.Errorf("deferred %v, want it kept", got)
	}
	if saved := newHeadlessRunner(desk.OrchestratorDef{Name: b.name}.In(stateDir), ""); len(saved.deferred) != 1 {
		t.Errorf("saved %+v, want it kept until its answer is written", saved.deferred)
	}
	b.post(t, "answer", `{"id":"`+open.ID+`","answers":{"Which fruit?":"apple"}}`)
	b.waitStatus(t, "done")

	// answered later: a message, each question quoted with its answer under it; then it is gone
	if status, out := b.post(t, "answer", `{"id":"`+p.ID+`","answers":{"nothing it asked":"x"}}`); status != 400 {
		t.Errorf("answers to none of its questions: %d %s", status, out)
	}
	b.ok(t, "answer", `{"id":"`+p.ID+`","answers":{"Which fruit?":"cherry, apple","Size?":"a big\none"}}`)
	b.waitStdin(t, stdinContent("> Question: Which fruit?\n\ncherry, apple\n\n> Question: Size?\n\na big\none"))
	if v := b.waitStatus(t, "done"); len(v.Headless.Deferred) != 0 {
		t.Errorf("deferred %+v, want none", v.Headless.Deferred)
	}
	if status, _ := b.post(t, "answer", `{"id":"`+p.ID+`","answers":{"Which fruit?":"apple"}}`); status != 409 {
		t.Errorf("answered twice: %d", status)
	}

	// dismissed: gone, and its orchestrator told, so it stops waiting for the answer
	p = b.ask(t, "ask")
	b.post(t, "answer", `{"id":"`+p.ID+`","defer":true}`)
	b.waitFor(t, "it put off", func(v model.OrchestratorView) bool {
		return v.Headless.Status == "done" && len(v.Headless.Deferred) == 1
	})
	b.ok(t, "answer", `{"id":"`+p.ID+`","dismiss":true}`)
	if got := deferredIDs(b.view(t)); len(got) != 0 {
		t.Errorf("deferred %v, want none", got)
	}
	b.pass(t, "the wake-up", wakeCoalesce)
	b.waitStdin(t, `"content":"[yoicks] deferred question dismissed by the user, no answer will come: Which fruit?"`)
	b.waitStatus(t, "done")

	// asked again against its rules: put off again, it is kept once, as the latest; answered, the decision is made
	putOff := func(script string) string {
		p := b.ask(t, script)
		b.ok(t, "answer", `{"id":"`+p.ID+`","defer":true}`)
		b.waitFor(t, "it put off", func(v model.OrchestratorView) bool { return v.Headless.Status == "done" && v.Headless.Pending == nil })
		return p.ID
	}
	putOff("ask")
	again, other := putOff("ask"), putOff("ask 2")
	if got := deferredIDs(b.view(t)); !slices.Equal(got, []string{again, other}) {
		t.Errorf("put off again: deferred %v, want %s %s", got, again, other)
	}
	p = b.ask(t, "ask")
	b.ok(t, "answer", `{"id":"`+p.ID+`","answers":{"Which fruit?":"apple"}}`)
	if v := b.waitStatus(t, "done"); !slices.Equal(deferredIDs(v), []string{other}) {
		t.Errorf("asked again and answered: deferred %v, want %s", deferredIDs(v), other)
	}
	// a Clear's fresh session never asked any
	b.ok(t, "clear", "")
	if v := b.waitStatus(t, "idle"); len(v.Headless.Deferred) != 0 {
		t.Errorf("after Clear: deferred %+v", v.Headless.Deferred)
	}
}

func TestAsking(t *testing.T) {
	p := &hlPending{id: "q1"}
	for _, c := range []struct {
		p        *hlPending
		asks     map[string]bool
		question string
		want     bool
	}{
		{nil, map[string]bool{"t1": true}, "", false},
		{p, nil, "", true},
		{p, nil, "q1", false},
		{p, nil, "q0", true},
		{nil, map[string]bool{"t2": false}, "q1", true}, // on its way: no one has seen it to name it
		{p, map[string]bool{"t2": false}, "q1", false},
	} {
		if got := asking(c.p, c.asks, c.question); got != c.want {
			t.Errorf("%+v %v naming %q: %v", c.p, c.asks, c.question, got)
		}
	}
}

func TestUndeferred(t *testing.T) {
	fruit := []model.AskQuestion{{Question: "Which fruit?", Options: []model.AskOption{{Label: "apple"}}}}
	other := []model.AskQuestion{{Question: "Which fruit?", Options: []model.AskOption{{Label: "cherry"}}}}
	got := undeferred([]model.HeadlessPending{{ID: "a", Questions: fruit}, {ID: "b", Questions: other}, {ID: "c", Questions: fruit}}, slices.Clone(fruit))
	if len(got) != 1 || got[0].ID != "b" {
		t.Errorf("%+v", got)
	}
}
