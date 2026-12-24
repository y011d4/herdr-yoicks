package app

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/model"
)

// takeBack posts an interrupt and returns the text it gave back ("" none).
func (b *hlBridge) takeBack(t *testing.T, body string) string {
	t.Helper()
	status, out := b.post(t, "interrupt", body)
	var got struct{ Restore struct{ Text string } }
	if json.Unmarshal([]byte(out), &got); status != 200 {
		t.Errorf("interrupt %s: %d %s", body, status, out)
	}
	return got.Restore.Text
}

const escape = `{"unanswered":true}`

// queue sends texts and waits until the outbox is want; it returns the messages' ids.
func (b *hlBridge) queue(t *testing.T, want string, texts ...string) (ids []string) {
	t.Helper()
	for _, s := range texts {
		b.send(t, s)
	}
	v := b.waitFor(t, want, func(v model.OrchestratorView) bool { return outbox(v) == want })
	for _, o := range v.Headless.Outbox {
		ids = append(ids, o.ID)
	}
	return ids
}

// A waiting message taken back never reaches the Desk: ■'s (the turn stops too), Escape's (the newest) and Take back's
// (the one named), whose turn goes on.
func TestTakeBackAWaitingMessage(t *testing.T) {
	b := runningHeadless(t)
	ids := b.queue(t, "hang:taken first:queued second:queued third:queued", "hang", "first", "second", "third")
	if got := b.takeBack(t, escape); got != "third" {
		t.Errorf("Escape gave back %q", got)
	}
	if got := b.takeBack(t, `{"message":"`+ids[1]+`"}`) + b.takeBack(t, `{"message":"`+ids[1]+`"}`); got != "first" { // a second tap: nothing
		t.Errorf("Take back gave back %q", got)
	}
	if v := b.view(t); v.Headless.Status != "working" || outbox(v) != "hang:taken second:queued" {
		t.Fatalf("after them: %s, %s", v.Headless.Status, outbox(v))
	}
	if got := b.takeBack(t, "{}"); got != "second" {
		t.Errorf("■ gave back %q", got)
	}
	b.waitStatus(t, "idle")
	b.send(t, "hello")
	b.waitStatus(t, "done")
	tr := b.transcript(t)
	for _, s := range []string{"first", "second", "third"} {
		if strings.Contains(tr, `"text":"`+s) {
			t.Errorf("%s reached the Desk: %s", s, tr)
		}
	}
}

// Escape with no answer yet stops the turn, the message back and in the chat as interrupted; right after the send, before
// its turn begins, it never begins, and the Desk is idle.
func TestEscapeUnanswered(t *testing.T) {
	b := runningHeadless(t)
	b.queue(t, "think:taken", "think")
	if got := b.takeBack(t, escape); got != "think" {
		t.Errorf("gave back %q", got)
	}
	b.waitStatus(t, "idle")
	b.pass(t, "the outbox's linger", outboxLinger)
	b.queue(t, "hold:queued", "hold")
	if got := b.takeBack(t, escape); got != "hold" {
		t.Errorf("right after the send: gave back %q", got)
	}
	if v := b.view(t); v.Headless.Status != "idle" || outbox(v) != "" {
		t.Errorf("after it: %s, %s", v.Headless.Status, outbox(v))
	}
	b.release(t)
	if tr := b.transcript(t); !strings.Contains(tr, "[Request interrupted by user]") || strings.Contains(tr, `"text":"hold"`) {
		t.Errorf("the chat: %s", tr)
	}
}

// Once a tool was used Escape stops nothing, nor does Take back on a message whose turn has begun.
func TestEscapeLeavesAnAnsweredTurn(t *testing.T) {
	b := runningHeadless(t)
	ids := b.queue(t, "hang:taken", "hang")
	h := b.srv.headless[b.name]
	waitUntil(t, 5*time.Second, "the tool", func() bool { h.mu.Lock(); defer h.mu.Unlock(); return h.model.answered })
	if got := b.takeBack(t, escape) + b.takeBack(t, `{"message":"`+ids[0]+`"}`); got != "" {
		t.Errorf("gave back %q", got)
	}
	b.release(t)
	b.waitFor(t, "its answer", func(v model.OrchestratorView) bool { return v.Headless.CompletionSeq == 1 })
	if status, _ := b.post(t, "interrupt", `{"message":1}`); status != 400 {
		t.Errorf("a message that is no id: %d", status)
	}
}
