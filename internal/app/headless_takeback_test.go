package app

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image/png"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/desk"
	"github.com/y011d4/herdr-yoicks/internal/httpapi"
	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/internal/transcript"
	"github.com/y011d4/herdr-yoicks/tools/fakeherdr"
)

// chat is the Desk's transcript, as its chat reads it.
func (b *hlBridge) chat(t *testing.T) string {
	t.Helper()
	_, body, _ := b.do(t, "GET", "/api/panes/hl:"+b.name+"/transcript", b.token, nil)
	return body
}

// outbox is the Desk's outbox, each message as text:state.
func outbox(v model.OrchestratorView) string {
	var s []string
	for _, o := range v.Headless.Outbox {
		s = append(s, o.Text+":"+o.State)
	}
	return strings.Join(s, " ")
}

// ■ gives back the last message, one still waiting for the turn it stops: in the composer again, it never reaches the
// Desk as well.
func TestInterruptTakesBackAWaitingMessage(t *testing.T) {
	b := runningHeadless(t)
	b.send(t, "hang")
	b.send(t, "first")
	b.send(t, "second")
	b.waitFor(t, "both waiting", func(v model.OrchestratorView) bool { return outbox(v) == "hang:taken first:queued second:queued" })
	if status, body := b.post(t, "interrupt", ""); status != 200 || body != `{"ok":true,"restore":{"text":"second"}}` {
		t.Fatalf("interrupt: %d %s", status, body)
	}
	b.waitFor(t, "the one before it answered", func(v model.OrchestratorView) bool {
		return v.Headless.CompletionSeq == 1 && v.Headless.Status == "done"
	})
	b.send(t, "context")
	b.waitFor(t, "what the model sees", func(v model.OrchestratorView) bool { return v.Headless.CompletionSeq == 2 })
	if tr := b.chat(t); strings.Contains(tr, "second") {
		t.Errorf("the message given back reached the Desk: %s", tr)
	}
	if got := outbox(b.view(t)); strings.Contains(got, "second") {
		t.Errorf("the message given back is still in the outbox: %s", got)
	}
}

// sendID sends text and returns the message's id, its outbox entry's.
func (b *hlBridge) sendID(t *testing.T, body map[string]any) string {
	t.Helper()
	js, _ := json.Marshal(body)
	status, out := b.post(t, "send", string(js))
	var got struct{ ID string }
	if json.Unmarshal([]byte(out), &got); status != 200 || got.ID == "" {
		t.Fatalf("send: %d %s", status, out)
	}
	return got.ID
}

// escape is the composer's Escape after a send, takeBack a waiting post's Take back: the text back ("" none).
func (b *hlBridge) escape(t *testing.T, id string) string {
	t.Helper()
	return b.back(t, `{"message":"`+id+`","unanswered":true}`)
}

func (b *hlBridge) takeBack(t *testing.T, id string) string {
	t.Helper()
	return b.back(t, `{"message":"`+id+`"}`)
}

func (b *hlBridge) back(t *testing.T, body string) string {
	t.Helper()
	status, out := b.post(t, "interrupt", body)
	var got struct{ Restore struct{ Text string } }
	if json.Unmarshal([]byte(out), &got); status != 200 {
		t.Errorf("interrupt %s: %d %s", body, status, out)
	}
	return got.Restore.Text
}

// begun waits until the message's turn has begun: its line is in the chat.
func (b *hlBridge) begun(t *testing.T, id string) {
	t.Helper()
	waitUntil(t, 5*time.Second, "its turn begins", func() bool { return strings.Contains(b.chat(t), id) })
}

// sees is what the model sees of the user's messages, those of its next turn too.
func (b *hlBridge) sees(t *testing.T) string {
	t.Helper()
	seq := b.view(t).Headless.CompletionSeq
	b.send(t, "context")
	b.waitFor(t, "the model's context", func(v model.OrchestratorView) bool { return v.Headless.CompletionSeq == seq+1 })
	tr := b.chat(t)
	_, said, _ := strings.Cut(tr[strings.LastIndex(tr, `"text":"context: `):], "context: ")
	said, _, _ = strings.Cut(said, `"`)
	return said
}

// asked is whether the bridge asked its child for a rewind.
func (b *hlBridge) asked(t *testing.T) bool {
	t.Helper()
	_, in := b.runs(t)
	return slices.ContainsFunc(in, func(l string) bool { return strings.Contains(l, "rewind_conversation") })
}

// child is the Desk's process; nextChild waits for the one after c, killed, once its restart's delay is over.
func (b *hlBridge) child() *hlChild {
	h := b.srv.headless[b.name]
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.child
}

func (b *hlBridge) nextChild(t *testing.T, c *hlChild) {
	t.Helper()
	h := b.srv.headless[b.name]
	waitUntil(t, 10*time.Second, "the crash", func() bool { h.mu.Lock(); defer h.mu.Unlock(); return h.restartTimer != nil })
	go b.restartDue() // the clock moves on while the start goes on: it may wait on it
	waitUntil(t, 10*time.Second, "the next child", func() bool { next := b.child(); return next != nil && next != c })
}

const cut = "[Request interrupted by user]"

// Escape with no answer yet: the turn stops, the message is back whole, the chat of every device loses it and so does the
// session.
func TestEscapeTakesBackAnUnansweredMessage(t *testing.T) {
	b := runningHeadless(t)
	b.send(t, "hello")
	b.waitStatus(t, "done")
	var before struct {
		SessionID string
		Cursor    int64
	}
	json.Unmarshal([]byte(b.chat(t)), &before)
	small := b64Image(t, png.Encode, 8, 8)
	text := "> Replying to your message: The PR is ready\n\nmerge it"
	for name, first := range map[string]string{"thinking": "think", "nothing yet": "wait"} {
		id := b.sendID(t, map[string]any{"text": first + " \n" + text, "images": []any{map[string]any{"mediaType": "image/png", "data": small}}})
		b.begun(t, id)
		status, out := b.post(t, "interrupt", `{"message":"`+id+`","unanswered":true}`)
		want, _ := model.MarshalRaw(httpapi.OKWith(interrupted{&model.SentMessage{Text: first + " \n" + text, Images: []model.SentImage{{MediaType: "image/png", Data: small}}}}))
		if status != 200 || out != string(want) {
			t.Fatalf("%s: %d %s, want %s", name, status, out, want)
		}
		if v := b.view(t); v.Headless.Status != "idle" || strings.Contains(outbox(v), "merge it") || v.Headless.CompletionSeq != 1 {
			t.Errorf("%s: %+v", name, v.Headless)
		}
		if tr := b.chat(t); strings.Contains(tr, "merge it") || strings.Contains(tr, cut) || !strings.Contains(tr, "echo: hello") {
			t.Errorf("%s: the chat: %s", name, tr)
		}
	}
	// another device's chat, read on from where it was: anew, without them
	_, tr, _ := b.do(t, "GET", fmt.Sprintf("/api/panes/hl:h1/transcript?session=%s&after=%d", before.SessionID, before.Cursor), b.token, nil)
	if !strings.Contains(tr, `"reset":true`) || !strings.Contains(tr, "echo: hello") || strings.Contains(tr, "merge it") || strings.Contains(tr, before.SessionID+`"`) {
		t.Errorf("read on: %s", tr)
	}
	if got := b.sees(t); got != "hello | context" {
		t.Errorf("the model sees %q", got)
	}
}

// Escape while it waits its turn takes back that one alone, and a waiting post's Take back too: the turn goes on, and so
// do the others.
func TestTakeBackAWaitingMessage(t *testing.T) {
	b := runningHeadless(t)
	b.send(t, "hang")
	first, second, third := b.sendID(t, map[string]any{"text": "first"}), b.sendID(t, map[string]any{"text": "second"}), b.sendID(t, map[string]any{"text": "third"})
	b.waitFor(t, "all waiting", func(v model.OrchestratorView) bool {
		return outbox(v) == "hang:taken first:queued second:queued third:queued"
	})
	if got := b.escape(t, third); got != "third" {
		t.Errorf("Escape gave back %q", got)
	}
	if got := b.takeBack(t, first); got != "first" {
		t.Errorf("Take back gave back %q", got)
	}
	if got := b.takeBack(t, first); got != "" { // a second device's tap
		t.Errorf("Take back again gave back %q", got)
	}
	if v := b.view(t); v.Headless.Status != "working" || outbox(v) != "hang:taken second:queued" {
		t.Fatalf("after them: %s, %s", v.Headless.Status, outbox(v))
	}
	b.release(t)
	b.waitFor(t, "the turn and the one left", func(v model.OrchestratorView) bool {
		return v.Headless.CompletionSeq == 2 && v.Headless.Status == "done"
	})
	if got := b.takeBack(t, second); got != "" { // read by now
		t.Errorf("Take back of an answered one gave back %q", got)
	}
	if got := b.sees(t); got != "hang | second | context" {
		t.Errorf("the model sees %q", got)
	}
}

// A waiting post's Take back tapped as its turn begins stops nothing.
func TestTakeBackStopsNoTurn(t *testing.T) {
	b := runningHeadless(t)
	id := b.sendID(t, map[string]any{"text": "think"})
	b.begun(t, id)
	if got := b.takeBack(t, id); got != "" {
		t.Errorf("gave back %q", got)
	}
	b.release(t)
	b.waitFor(t, "its answer", func(v model.OrchestratorView) bool { return v.Headless.CompletionSeq == 1 })
}

// One sent just now, its turn not begun yet, is out of the queue before it can begin; the Desk is idle again, though no
// result says so.
func TestEscapeRightAfterTheSend(t *testing.T) {
	b := runningHeadless(t)
	id := b.sendID(t, map[string]any{"text": "hold"})
	if got := b.escape(t, id); got != "hold" {
		t.Fatalf("gave back %q", got)
	}
	if v := b.view(t); v.Headless.Status != "idle" || outbox(v) != "" {
		t.Errorf("after it: %s, %s", v.Headless.Status, outbox(v))
	}
	b.release(t)
	if got := b.sees(t); got != "context" {
		t.Errorf("the model sees %q", got)
	}
}

// Once the answer's text has begun, or a tool was used, Escape stops nothing and takes nothing back.
func TestEscapeLeavesAnAnsweredTurn(t *testing.T) {
	for _, text := range []string{"half", "hang"} {
		t.Run(text, func(t *testing.T) {
			b := runningHeadless(t)
			b.send(t, "hello")
			b.waitStatus(t, "done")
			id := b.sendID(t, map[string]any{"text": text})
			h := b.srv.headless[b.name]
			waitUntil(t, 5*time.Second, "its answer begins", func() bool { h.mu.Lock(); defer h.mu.Unlock(); return h.model.answered })
			if got := b.escape(t, id); got != "" {
				t.Errorf("gave back %q", got)
			}
			if v := b.view(t); v.Headless.Status != "working" {
				t.Errorf("the turn is %s", v.Headless.Status)
			}
			b.release(t)
			b.waitFor(t, "its answer", func(v model.OrchestratorView) bool { return v.Headless.CompletionSeq == 2 })
			if got := b.escape(t, id); got != "" { // answered whole
				t.Errorf("after its turn gave back %q", got)
			}
			if tr := b.chat(t); !strings.Contains(tr, "echo: "+text) || b.asked(t) {
				t.Errorf("asked for a rewind: %v; the chat: %s", b.asked(t), tr)
			}
		})
	}
}

// What can't be taken out of the session is given back as ■ does it: the text in the composer, the post interrupted in
// the chat, nothing removed.
func TestEscapeNeverRemovesInDoubt(t *testing.T) {
	kept := func(t *testing.T, b *hlBridge, text string) {
		t.Helper()
		if tr := b.chat(t); !strings.Contains(tr, `"text":"`+text) || !strings.Contains(tr, cut) {
			t.Errorf("the chat: %s", tr)
		}
		if got := b.sees(t); !strings.Contains(got, text+" | "+cut) {
			t.Errorf("the model sees %q", got)
		}
	}
	t.Run("the answer's first words cross the interrupt", func(t *testing.T) {
		t.Setenv("FAKECLAUDE_REWIND", "broken") // (it would cut the answer too)
		b := runningHeadless(t)
		id := b.sendID(t, map[string]any{"text": "late"})
		b.begun(t, id)
		if got := b.escape(t, id); got != "late" || b.asked(t) {
			t.Errorf("gave back %q, asked for a rewind: %v", got, b.asked(t))
		}
		if tr := b.chat(t); !strings.Contains(tr, "half a sentence") {
			t.Errorf("the chat: %s", tr)
		}
		kept(t, b, "late")
	})
	t.Run("a Claude Code that doesn't announce the guard", func(t *testing.T) {
		t.Setenv("FAKECLAUDE_REWIND", "none")
		b := runningHeadless(t)
		id := b.sendID(t, map[string]any{"text": "think"})
		b.begun(t, id)
		if got := b.escape(t, id); got != "think" || b.asked(t) {
			t.Errorf("gave back %q, asked for a rewind: %v", got, b.asked(t))
		}
		b.waitStatus(t, "idle")
		kept(t, b, "think")
	})
	t.Run("a wake-up behind it", func(t *testing.T) {
		b := runningHeadless(t)
		id := b.sendID(t, map[string]any{"text": "think"})
		b.begun(t, id)
		if err := b.srv.headless[b.name].write("[yoicks] w-api: working → done", nil); err != nil {
			t.Fatal(err)
		}
		b.waitStdin(t, "w-api")
		if got := b.escape(t, id); got != "think" {
			t.Errorf("gave back %q", got)
		}
		b.waitFor(t, "the wake-up's turn", func(v model.OrchestratorView) bool { return v.Headless.CompletionSeq == 1 })
		kept(t, b, "think")
	})
}

// A wake-up that comes as the turn ends waits until the message is out: it is the next turn's, its news kept.
func TestEscapeHoldsAWakeUp(t *testing.T) {
	written := make(chan struct{})
	b := startHeadless(t, t.TempDir(), nil, func(h *headlessRunner) {
		h.lineHook = func(line []byte) {
			if strings.Contains(string(line), `"terminal_reason":"aborted`) {
				go func() { h.write("[yoicks] w-api: working → done", nil); close(written) }()
				select {
				case <-written:
					t.Error("written before the message was out")
				case <-time.After(100 * time.Millisecond):
				}
			}
		}
	})
	b.start(t)
	b.waitStatus(t, "idle")
	id := b.sendID(t, map[string]any{"text": "think"})
	b.begun(t, id)
	if got := b.escape(t, id); got != "think" {
		t.Errorf("gave back %q", got)
	}
	<-written
	b.waitFor(t, "the wake-up's turn", func(v model.OrchestratorView) bool { return v.Headless.CompletionSeq == 1 })
	if got := b.sees(t); got != "[yoicks] w-api: working → done | context" {
		t.Errorf("the model sees %q", got)
	}
}

// Escape is for the newest message only: with another sent since, from wherever, nothing comes back nor stops.
func TestEscapeTakesOnlyTheNewest(t *testing.T) {
	b := runningHeadless(t)
	first := b.sendID(t, map[string]any{"text": "think"})
	b.begun(t, first)
	second, third := b.sendID(t, map[string]any{"text": "second"}), b.sendID(t, map[string]any{"text": "third"})
	for _, id := range []string{first, second} {
		if got := b.escape(t, id); got != "" {
			t.Errorf("gave back %q", got)
		}
	}
	if v := b.view(t); v.Headless.Status != "working" || !strings.HasSuffix(outbox(v), "think:taken second:queued third:queued") {
		t.Errorf("%s, %s", v.Headless.Status, outbox(v))
	}
	if got := b.escape(t, third); got != "third" {
		t.Errorf("the newest: gave back %q", got)
	}
}

// Two devices at once: one gets the text, and nothing else is stopped or removed.
func TestEscapeOnTwoDevicesAtOnce(t *testing.T) {
	b := runningHeadless(t)
	b.send(t, "hello")
	b.waitStatus(t, "done")
	for i, text := range []string{"think", "hold"} {
		id := b.sendID(t, map[string]any{"text": text})
		if text == "think" {
			b.begun(t, id)
		}
		got := make(chan string, 3)
		for _, body := range []string{`{"message":"` + id + `","unanswered":true}`, `{"message":"` + id + `","unanswered":true}`, `{}`} {
			go func() { got <- b.back(t, body) }()
		}
		if all := <-got + <-got + <-got; all != text {
			t.Errorf("%s: gave back %q in all", text, all)
		}
		if text == "hold" {
			b.release(t)
		}
		if got, want := b.sees(t), "hello"+strings.Repeat(" | context", i+1); got != want {
			t.Errorf("%s: the model sees %q, want %q", text, got, want)
		}
	}
}

// A child killed before anything is written after a take-back has it again as it resumes: it is taken out once more,
// before anything else reaches the session; a bridge started later still hides it.
func TestTakenBackStaysOutAfterACrash(t *testing.T) {
	state := t.TempDir()
	b := startHeadless(t, state, nil, nil)
	b.start(t)
	b.waitStatus(t, "idle")
	b.send(t, "hello")
	b.waitStatus(t, "done")
	id := b.sendID(t, map[string]any{"text": "think"})
	b.begun(t, id)
	if got := b.escape(t, id); got != "think" {
		t.Fatalf("gave back %q", got)
	}
	c := b.child()
	c.cmd.Process.Kill()
	b.nextChild(t, c)
	if got := b.sees(t); got != "hello | context" {
		t.Errorf("the model sees %q", got)
	}
	if r := newHeadlessRunner(desk.OrchestratorDef{Name: b.name}.In(state), ""); len(r.removed) == 0 || r.removed[0] != id || len(r.rewound) != 0 {
		t.Errorf("saved: %q, %q", r.removed, r.rewound)
	}
	b.ok(t, "clear", "")
	if r := newHeadlessRunner(desk.OrchestratorDef{Name: b.name}.In(state), ""); len(r.removed) != 0 {
		t.Errorf("after a Clear: %q", r.removed)
	}
}

// A child slow to come up after the crash is asked too; one that never says it can take the message out has it still, so
// the chat shows it again.
func TestTakenBackWhileTheNextChildIsSlow(t *testing.T) {
	for name, late := range map[string]time.Duration{"slow": startWait - time.Second, "never": startWait} {
		t.Run(name, func(t *testing.T) {
			held, answer := make(chan struct{}), make(chan struct{})
			answers := sync.OnceFunc(func() { close(answer) })
			killed := false
			b := startHeadless(t, t.TempDir(), nil, func(h *headlessRunner) {
				h.lineHook = func(line []byte) { // the reader waits, so the bridge has no answer to initialize yet
					h.mu.Lock()
					hold := killed && strings.Contains(string(line), `"request_id":"`+initRequest+`"`)
					h.mu.Unlock()
					if hold {
						close(held)
						<-answer
					}
				}
			})
			t.Cleanup(answers) // before the bridge's own
			b.start(t)
			b.waitStatus(t, "idle")
			b.send(t, "hello")
			b.waitStatus(t, "done")
			id := b.sendID(t, map[string]any{"text": "think"})
			b.begun(t, id)
			if got := b.escape(t, id); got != "think" || strings.Contains(b.chat(t), id) {
				t.Fatalf("gave back %q, the chat: %s", got, b.chat(t))
			}
			hidden := b.chat(t)
			c, h := b.child(), b.srv.headless[b.name]
			h.mu.Lock()
			killed = true
			h.mu.Unlock()
			c.cmd.Process.Kill()
			b.nextChild(t, c)
			<-held
			clockWaiting(t, b.clock, "its start", startWait)
			b.clock.Advance(late)
			if name == "never" {
				waitUntil(t, 5*time.Second, "the message in the chat again", func() bool { return strings.Contains(b.chat(t), id) })
			}
			answers()
			if got := b.sees(t); strings.Contains(got, "think") != (name == "never") {
				t.Errorf("the model sees %q", got)
			}
			if strings.Contains(b.chat(t), id) != (name == "never") {
				t.Errorf("the chat: %s", b.chat(t))
			}
			if name == "never" { // a client away since reads the chat afresh: no id comes twice
				was, _, _ := strings.Cut(hidden, `","items"`)
				again := b.sendID(t, map[string]any{"text": "think"})
				b.begun(t, again)
				b.escape(t, again)
				if strings.Contains(b.chat(t), was) {
					t.Errorf("%s again", was)
				}
			}
		})
	}
}

// A message sent since that the child never read is no line after the removal: the next child is asked again.
func TestTakenBackThenAWriteNeverRead(t *testing.T) {
	b := runningHeadless(t)
	b.send(t, "hello")
	b.waitStatus(t, "done")
	id := b.sendID(t, map[string]any{"text": "think"})
	b.begun(t, id)
	b.escape(t, id)
	c := b.child()
	c.cmd.Process.Signal(syscall.SIGSTOP)
	b.send(t, "next")
	c.cmd.Process.Kill()
	b.nextChild(t, c)
	b.waitFor(t, "its turn on the restart", func(v model.OrchestratorView) bool {
		return outbox(v) == "next:undelivered" && v.Headless.CompletionSeq == 2
	})
	if got := b.sees(t); !strings.HasPrefix(got, "hello | [yoicks] restarted") {
		t.Errorf("the model sees %q", got)
	}
}

// A message given back to nobody, the device gone before the answer or the Desk not started again, is one not sent.
func TestTakeBackToNobody(t *testing.T) {
	t.Run("the device gone", func(t *testing.T) {
		held, answer := make(chan struct{}), make(chan struct{})
		b := startHeadless(t, t.TempDir(), nil, func(h *headlessRunner) {
			h.lineHook = func(line []byte) {
				if strings.Contains(string(line), "yoicks-cancel_async_message") {
					close(held)
					<-answer
				}
			}
		})
		b.start(t)
		b.waitStatus(t, "idle")
		b.send(t, "hang")
		id := b.sendID(t, map[string]any{"text": "second"})
		ctx, leave := context.WithCancel(t.Context())
		gone := make(chan struct{})
		h := b.srv.headless[b.name]
		go func() { h.Interrupt(ctx, id, stopNever); close(gone) }()
		<-held
		leave()
		close(answer)
		<-gone
		if got := outbox(b.view(t)); got != "hang:taken second:undelivered" {
			t.Errorf("the outbox: %s", got)
		}
	})
	t.Run("the device gone, and the rewind answered late", func(t *testing.T) {
		held, answer := make(chan struct{}), make(chan struct{})
		answers := sync.OnceFunc(func() { close(answer) })
		b := startHeadless(t, t.TempDir(), nil, func(h *headlessRunner) {
			h.lineHook = func(line []byte) {
				if strings.Contains(string(line), "yoicks-rewind_conversation") {
					close(held)
					<-answer
				}
			}
		})
		t.Cleanup(answers) // before the bridge's own
		b.start(t)
		b.waitStatus(t, "idle")
		id := b.sendID(t, map[string]any{"text": "think"})
		b.begun(t, id)
		ctx, leave := context.WithCancel(t.Context())
		gone := make(chan struct{})
		h := b.srv.headless[b.name]
		go func() { h.Interrupt(ctx, id, stopUnanswered); close(gone) }()
		<-held
		leave()
		waitUntil(t, 5*time.Second, "no answer in time", func() bool {
			b.clock.Advance(2 * time.Second) // more than once: a wait before it left its own 2 s behind
			select {
			case <-gone:
				return true
			default:
				return false
			}
		})
		answers()
		waitUntil(t, 5*time.Second, "it leaves the chat", func() bool { return !strings.Contains(b.chat(t), id) })
		if got := outbox(b.view(t)); got != "think:undelivered" {
			t.Errorf("the outbox: %s", got)
		}
	})
	t.Run("the device gone during the restart", func(t *testing.T) {
		b := runningHeadless(t)
		b.send(t, "deaf")
		b.waitStdin(t, `"content":"deaf"`)
		b.send(t, "second")
		ctx, leave := context.WithCancel(t.Context())
		gone := make(chan struct{})
		c, h := b.child(), b.srv.headless[b.name]
		go func() { h.Interrupt(ctx, "", stopAlways); close(gone) }()
		b.pass(t, "the answer", 2*time.Second)
		<-c.done
		leave()
		<-gone
		if got := outbox(b.view(t)); got != "deaf:undelivered second:undelivered" {
			t.Errorf("the outbox: %s", got)
		}
	})
	t.Run("the restart failed", func(t *testing.T) {
		b := runningHeadless(t)
		b.send(t, "deaf")
		b.waitStdin(t, `"content":"deaf"`)
		b.send(t, "second")
		t.Setenv("YOICKS_CLAUDE_BIN", filepath.Join(t.TempDir(), "gone"))
		done := make(chan int, 1)
		go func() { status, _ := b.post(t, "interrupt", "{}"); done <- status }()
		b.pass(t, "the answer", 2*time.Second)
		if status := <-done; status != 500 {
			t.Errorf("status %d", status)
		}
		if got := outbox(b.view(t)); got != "deaf:undelivered second:undelivered" {
			t.Errorf("the outbox: %s", got)
		}
	})
}

// What waits to be written while a deaf child is given up isn't written to it: a wake-up would be lost with it.
func TestInterruptGivesADeafChildNothingMore(t *testing.T) {
	b := runningHeadless(t)
	b.send(t, "deaf")
	b.waitStdin(t, `"content":"deaf"`)
	b.send(t, "second")
	c, h := b.child(), b.srv.headless[b.name]
	done, wrote := make(chan struct{}), make(chan error, 1)
	go func() { b.post(t, "interrupt", "{}"); close(done) }()
	clockWaiting(t, b.clock, "the answer", 2*time.Second)
	go func() { wrote <- h.writeTo(c, "[yoicks] w-api: working → done", nil) }()
	time.Sleep(50 * time.Millisecond) // at the gate
	b.clock.Advance(2 * time.Second)
	<-done
	if err := <-wrote; err == nil {
		t.Error("written to the child given up")
	}
}

// A wake-up queued behind the message runs as Escape stops its turn: no rewind is asked, which might cut it too.
func TestEscapeBeforeAWakeUp(t *testing.T) {
	b := runningHeadless(t)
	id := b.sendID(t, map[string]any{"text": "think"})
	b.begun(t, id)
	b.srv.headless[b.name].write("[yoicks] w-api: working → done", nil)
	if got := b.escape(t, id); got != "think" {
		t.Errorf("gave back %q", got)
	}
	b.waitFor(t, "the wake-up's turn", func(v model.OrchestratorView) bool { return v.Headless.CompletionSeq == 1 })
	if tr := b.chat(t); b.asked(t) || !strings.Contains(tr, "w-api") || !strings.Contains(tr, cut) {
		t.Errorf("asked for a rewind: %v; the chat: %s", b.asked(t), tr)
	}
}

// Take back on a message behind a compaction, which says nothing of a turn: the Desk is still at work.
func TestTakeBackBehindTheBridgesOwn(t *testing.T) {
	b := runningHeadless(t)
	b.send(t, "hello")
	b.waitStatus(t, "done")
	b.ok(t, "compact", `{"focus":"hold"}`)
	b.waitFor(t, "compacting", func(v model.OrchestratorView) bool { return v.Headless.Compact != nil })
	id := b.sendID(t, map[string]any{"text": "second"})
	if got := b.takeBack(t, id); got != "second" {
		t.Fatalf("gave back %q", got)
	}
	if v := b.view(t); v.Headless.Status != "working" {
		t.Errorf("compacting, and %s", v.Headless.Status)
	}
	b.release(t)
	b.waitStatus(t, "idle")
}

// A resumed child that can't open its session ends no turn: the next one is still asked.
func TestTakenBackThenASessionThatDoesNotStart(t *testing.T) {
	b := runningHeadless(t)
	h := b.srv.headless[b.name]
	c := b.child()
	h.mu.Lock()
	h.model.inited, h.rewound = false, []string{"a"}
	h.mu.Unlock()
	h.onLine(c, []byte(`{"type":"result","subtype":"error_during_execution","is_error":true,"errors":["no session"]}`))
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.rewound == nil {
		t.Error("not to be asked again")
	}
}

// An answer whole before the interrupt came is nothing to give back.
func TestRewindTellsAWholeAnswer(t *testing.T) {
	r := &headlessRunner{model: hlModel{rewinds: true}}
	if got := r.rewind(nil, &hlOutgoing{said: "completed", answered: true}); got != "completed" {
		t.Errorf("said %q", got)
	}
}

// A child that answers nothing: a waiting message's Take back says so and leaves it waiting; ■ restarts it, the message
// given back once.
func TestTakeBackFromADeafChild(t *testing.T) {
	b := runningHeadless(t)
	b.send(t, "deaf")
	b.waitStdin(t, `"content":"deaf"`) // read: it reads nothing more
	id := b.sendID(t, map[string]any{"text": "second"})
	done := make(chan string, 1)
	press := func(body string) {
		go func() { _, out := b.post(t, "interrupt", body); done <- out }()
		b.pass(t, "the answer", 2*time.Second)
	}
	press(`{"message":"` + id + `"}`)
	if out := <-done; !strings.Contains(out, `"no_answer"`) {
		t.Errorf("Take back: %s", out)
	}
	if got := outbox(b.view(t)); got != "deaf:queued second:queued" {
		t.Errorf("after it: %s", got)
	}
	press(`{}`)
	if out := <-done; out != `{"ok":true,"restore":{"text":"second"}}` {
		t.Errorf("■: %s", out)
	}
	if got := outbox(b.view(t)); got != "deaf:undelivered" {
		t.Errorf("after ■: %s", got)
	}
}

// What a rewind would remove must be the message's own words alone: Claude Code joins the messages that waited together
// into one line, with the uuid of the last one written with any.
func TestAlone(t *testing.T) {
	cfg, dir := t.TempDir(), t.TempDir()
	r := &headlessRunner{def: desk.OrchestratorDef{Dir: dir, Env: map[string]string{"CLAUDE_CONFIG_DIR": cfg}}, sessionID: "s1"}
	file := filepath.Join(cfg, "projects", transcript.Slug(dir), "s1.jsonl")
	if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
		t.Fatal(err)
	}
	image := `{"type":"image","source":{"type":"base64","media_type":"image/png","data":"AA=="}}`
	for name, c := range map[string]struct {
		uuid, content string
		want          bool
	}{
		"its own words":           {"m", `"merge it"`, true},
		"trimmed":                 {"m", `[{"type":"text","text":"merge it \n"}]`, true},
		"a wake-up after it":      {"m", `"merge it\n[yoicks] w-api: working → done"`, false},
		"a wake-up before it":     {"m", `[{"type":"text","text":"[yoicks] w-api: working → done"},{"type":"text","text":"merge it"}]`, false},
		"a message before it":     {"m", `"wait\nmerge it"`, false},
		"with an image not its":   {"m", `[` + image + `,{"type":"text","text":"merge it"}]`, false},
		"another message's line":  {"m2", `"merge it"`, false},
		"a line not written yet":  {"", `"merge it"`, false},
		"a command it was run as": {"m", `"<command-name>/merge</command-name>"`, false},
	} {
		if err := os.WriteFile(file, []byte(`{"type":"user","uuid":"`+c.uuid+`","message":{"role":"user","content":`+c.content+"}}\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		o := outgoing(model.SentMessage{Text: "merge it "})
		o.ID = "m"
		if got := r.alone(o); got != c.want {
			t.Errorf("%s: %v", name, got)
		}
	}
}

// A chat being watched is drawn anew at the next look once something of its session was taken back.
func TestWatchedChatLosesATakenBackMessage(t *testing.T) {
	cfg, dir, clock := t.TempDir(), t.TempDir(), fakeherdr.NewFakeClock()
	def := desk.OrchestratorDef{Name: "h1", Env: map[string]string{"CLAUDE_CONFIG_DIR": cfg}}.In(dir)
	b := startBridge(t, desk.Config{StateDir: dir, DataDir: dir, Orchestrators: []desk.OrchestratorDef{def}}, nil, func(s *server) { s.clock = clock })
	file := filepath.Join(cfg, "projects", transcript.Slug(def.Dir), "s1.jsonl")
	if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
		t.Fatal(err)
	}
	line := func(uuid, text string) string {
		return `{"type":"user","uuid":"` + uuid + `","message":{"role":"user","content":"` + text + "\"}}\n"
	}
	if err := os.WriteFile(file, []byte(line("a", "kept")+line("m", "merge it")), 0o644); err != nil {
		t.Fatal(err)
	}
	h := b.srv.headless["h1"]
	set := func(removed ...string) { h.mu.Lock(); defer h.mu.Unlock(); h.sessionID, h.removed = "s1", removed }
	set()
	c, _, err := b.dial(t, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer c.CloseNow()
	items := func(m map[string]any) string {
		var s []string
		for _, it := range m["items"].([]any) {
			s = append(s, it.(map[string]any)["text"].(string))
		}
		return strings.Join(s, " ")
	}
	write(t, c, `{"type":"watch_transcript","paneId":"hl:h1"}`)
	if m := readUntil(t, c, "transcript_items"); m["sessionId"] != "s1" || items(m) != "kept merge it" {
		t.Fatalf("at first: %v", m)
	}
	set("m")
	pass(t, clock, "the watch", transcriptWatchInterval)
	if m := readUntil(t, c, "transcript_items"); m["reset"] != true || m["sessionId"] != "s1~m" || items(m) != "kept" {
		t.Errorf("once taken back: %v", m)
	}
}

// What of the stream begins an answer: its text or a tool, from its first word (the parts, --include-partial-messages),
// a narration, a compaction; never its thinking.
func TestAnswerBegins(t *testing.T) {
	part := func(block string) string {
		return `{"type":"stream_event","event":{"type":"content_block_start","index":0,"content_block":` + block + `}}`
	}
	said := func(block string) string {
		return `{"type":"assistant","message":{"model":"m","content":[` + block + `]}}`
	}
	const thought, text, tool = `{"type":"thinking","thinking":"hm","signature":"c2ln"}`, `{"type":"text","text":""}`, `{"type":"tool_use","id":"t","name":"x"}`
	for name, c := range map[string]struct {
		line string
		want bool
	}{
		"the init":              {lineInit, false},
		"a part of thinking":    {part(thought), false},
		"thinking redacted":     {part(`{"type":"redacted_thinking","data":"x"}`), false},
		"a thinking's words":    {`{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"hm"}}}`, false},
		"a thought":             {said(thought), false},
		"a part of text":        {part(text), true},
		"a part of a tool call": {part(tool), true},
		"a text":                {said(text), true},
		"a tool call":           {said(thought + "," + tool), true},
		"a narration":           {said(`{"type":"thinking","thinking":"On it.","signature":"` + base64.RawStdEncoding.EncodeToString([]byte("\x12\x0d\x0a\x0b\x42\x09narration")) + `"}`), true},
		"a compaction":          {lineCompacting, true},
	} {
		m := &hlModel{Status: "working"}
		st := m.apply([]byte(c.line), 0)
		if m.answered != c.want || st.Partial != strings.Contains(c.line, "stream_event") || len(st.Warnings) != 0 && name != "the init" {
			t.Errorf("%s: answered %v, %+v", name, m.answered, st)
		}
	}
	// the capability, from this child's answer to initialize alone
	for line, want := range map[string]bool{
		`{"type":"control_response","response":{"subtype":"success","request_id":"yoicks-init","response":{"capabilities":["interrupt_receipt_v1","rewind_if_unanswered_v1"],"models":[]}}}`: true,
		`{"type":"control_response","response":{"subtype":"success","request_id":"yoicks-init","response":{"capabilities":["interrupt_receipt_v1"],"models":[]}}}`:                           false,
		`{"type":"control_response","response":{"subtype":"success","request_id":"yoicks-init","response":{"models":[]}}}`:                                                                   false,
	} {
		m := &hlModel{}
		if m.apply([]byte(line), 0); m.rewinds != want || !m.announced {
			t.Errorf("%s: rewinds %v, announced %v", line, m.rewinds, m.announced)
		}
	}
}

func TestInterruptBody(t *testing.T) {
	b := startHeadless(t, t.TempDir(), nil, nil)
	for _, body := range []string{`{"message":1}`, `{"message":""}`, `{"unanswered":true}`, `{"message":"m","unanswered":"yes"}`} {
		if status, out := b.post(t, "interrupt", body); status != 400 {
			t.Errorf("%s: %d %s", body, status, out)
		}
	}
}
