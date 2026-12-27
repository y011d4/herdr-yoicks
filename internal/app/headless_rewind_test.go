package app

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/desk"
	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/tools/fakeherdr"
)

func TestBefore(t *testing.T) {
	line := func(s string) string { return s + "\n" }
	first := line(`{"type":"user","uuid":"u1","message":{"role":"user","content":"one"}}`)
	queued := line(`{"type":"queue-operation","operation":"enqueue","content":"two"}`)
	ask := line(`{"type":"assistant","uuid":"a1","parentUuid":"u1","message":{"role":"assistant","content":[{"type":"tool_use","id":"t","name":"AskUserQuestion","input":{"questions":[{"question":"Which?","options":[]}]}}]}}`)
	into := line(`{"type":"attachment","uuid":"x","attachment":{"type":"queued_command","prompt":"two","source_uuid":"u2"}}`)
	last := line(`{"type":"user","uuid":"u3","parentUuid":"u2","message":{"role":"user","content":"three"}}`)
	all := []byte(first + queued + ask + into + last)
	for id, want := range map[string]string{"u2": first + ask, "u3": first + ask + into} {
		part, asked, err := before(all, id)
		if err != nil || string(part) != want || len(asked) != 1 || asked[0][0].Question != "Which?" {
			t.Errorf("before %s: %q %v %v", id, part, asked, err)
		}
	}
	for id, want := range map[string]string{"u1": "nothing was said", "a1": "isn't in", "gone": "isn't in"} {
		if _, _, err := before(all, id); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("before %s: %v", id, err)
		}
	}
}

// sentID is the id the chat has of the user's last message with text in it.
func (b *hlBridge) sentID(t *testing.T, text string) string {
	t.Helper()
	var chat struct{ Items []model.TimelineItem }
	_, tr, _ := b.do(t, "GET", "/api/panes/hl:"+b.name+"/transcript", b.token, nil)
	json.Unmarshal([]byte(tr), &chat)
	for _, it := range slices.Backward(chat.Items) {
		if it.Kind == "user" && it.ID != "" && strings.Contains(it.Text, text) {
			return it.ID
		}
	}
	t.Errorf("no message %q with an id: %s", text, tr)
	return ""
}

// rewind asks to go back to before the message text, its wait for quiet passed.
func (b *hlBridge) rewind(t *testing.T, text string) (int, string) {
	t.Helper()
	id := b.sentID(t, text)
	b.clock.Advance(reloadQuiet)
	return b.post(t, "rewind", `{"message":"`+id+`"}`)
}

func TestHeadlessRewind(t *testing.T) {
	needsAccounts(t)
	b, w := workerBridge(t, "idle", func(w *fakeherdr.World, pane string) { w.Set(pane, "working") })
	h := b.srv.headless[b.name]
	putOff := func(script string) string {
		p := b.ask(t, script)
		b.ok(t, "answer", `{"id":"`+p.ID+`","defer":true}`)
		b.waitFor(t, "it put off", func(v model.OrchestratorView) bool { return v.Headless.Status == "done" && v.Headless.Pending == nil })
		return p.ID
	}
	b.prompt(t) // w1 works on, whatever becomes of the conversation
	kept := putOff("ask")
	b.send(t, "/compact")
	b.waitFor(t, "compacted", func(v model.OrchestratorView) bool { return len(v.Headless.Compactions) == 1 })
	b.send(t, "the wrong turn")
	b.waitStatus(t, "done")
	putOff("ask 2")
	file, session := h.transcriptFile(), h.session()
	was, _ := os.ReadFile(file)

	if status, out := b.rewind(t, "the wrong turn"); status != 200 {
		t.Fatalf("rewind: %d %s", status, out)
	}
	if now, _ := os.ReadFile(file); !bytes.Equal(now, was) {
		t.Error("the old session's file changed")
	}
	copied := h.transcriptFile()
	part, _ := os.ReadFile(copied)
	if h.session() == session || filepath.Dir(copied) != filepath.Dir(file) || len(part) == 0 || bytes.Contains(part, []byte("the wrong turn")) || bytes.Contains(part, []byte(session)) {
		t.Errorf("session %s → %s, its file %s: %s", session, h.session(), copied, part)
	}
	v := b.waitStatus(t, "idle")
	if got := deferredIDs(v); !slices.Equal(got, []string{kept}) {
		t.Errorf("deferred %v, want %s alone", got, kept)
	}
	if len(v.Headless.Compactions) != 1 || v.Headless.Usage != nil && v.Headless.Usage.ContextPct != nil {
		t.Errorf("compactions %v, usage %+v: want the divider's kept, the old context gone", v.Headless.Compactions, v.Headless.Usage)
	}
	var runs []procArgs
	waitUntil(t, 10*time.Second, "the run on the copy", func() bool { runs, _ = b.runs(t); return len(runs) == 2 })
	if last := runs[1].argv; last[6] != "--resume" || last[7] != h.session() || alive(runs[0].pid) {
		t.Errorf("the run after it: %v", last)
	}
	b.send(t, "another way")
	b.waitStatus(t, "done")
	if part, _ = os.ReadFile(copied); !bytes.Contains(part, []byte("another way")) {
		t.Error("the new message isn't in the new session")
	}
	// the worker it had started still wakes it, and a bridge's restart resumes the new session
	w.Set("w1p", "done")
	b.waitWakes(t, "[yoicks] w1: working → done")
	if saved := newHeadlessRunner(desk.OrchestratorDef{Name: b.name}.In(b.srv.cfg.StateDir), ""); saved.sessionID != h.session() || len(saved.deferred) != 1 || !saved.wanted {
		t.Errorf("saved: session %s, deferred %v, wanted %v", saved.sessionID, saved.deferred, saved.wanted)
	}
}

// What refuses it leaves the Desk as it is, no copy left behind.
func TestHeadlessRewindRefused(t *testing.T) {
	b := runningHeadless(t)
	h := b.srv.headless[b.name]
	b.send(t, "first")
	b.waitStatus(t, "done")
	b.send(t, "second")
	b.waitFor(t, "two turns", func(v model.OrchestratorView) bool { return v.Headless.CompletionSeq == 2 })
	session, second := h.session(), b.sentID(t, "second")
	refused := func(status int, body, want string) {
		t.Helper()
		if got, out := b.post(t, "rewind", body); got != status || !strings.Contains(out, want) {
			t.Errorf("%s: %d %s, want %d %s", body, got, out, status, want)
		}
	}
	b.clock.Advance(reloadQuiet)
	refused(400, `{}`, "invalid_params")
	refused(409, `{"message":"gone"}`, "isn't in the Desk's conversation")
	refused(409, `{"message":"`+b.sentID(t, "first")+`"}`, "Clear begins")
	b.send(t, "hang")
	b.waitStatus(t, "working")
	refused(409, `{"message":"`+second+`"}`, "busy")
	b.release(t)
	b.waitStatus(t, "done")
	if runs, _ := b.runs(t); len(runs) != 1 || !alive(runs[0].pid) {
		t.Errorf("the child was ended: %v", runs)
	}

	// Claude Code ends on the copy: the old session goes on, as it was
	h.def.Env["FAKECLAUDE_START"] = "exit"
	h.startedHook = func() { delete(h.def.Env, "FAKECLAUDE_START"); h.startedHook = nil }
	if status, out := b.rewind(t, "second"); status != 409 || !strings.Contains(out, "rewind_failed") {
		t.Fatalf("a copy not resumed: %d %s", status, out)
	}
	v := b.waitStatus(t, "idle")
	var runs []procArgs
	waitUntil(t, 10*time.Second, "the run after the copy's", func() bool { runs, _ = b.runs(t); return len(runs) == 3 })
	if last := runs[2]; h.session() != session || last.argv[7] != session || !alive(last.pid) || v.Headless.Usage == nil {
		t.Errorf("after it: session %s, want %s; runs %v", h.session(), session, runs)
	}
	b.send(t, "still here")
	b.waitStatus(t, "done")
	b.sentID(t, "first")
	b.sentID(t, "still here")
	if files, _ := os.ReadDir(filepath.Dir(h.transcriptFile())); len(files) != 1 {
		t.Errorf("files left: %v", files)
	}

	// a worker's news waits until the copy has answered: one taken away would take it along
	waits := func() int { h.mu.Lock(); defer h.mu.Unlock(); return len(h.wakes) }
	h.mu.Lock()
	h.acks[settingsRequest] = make(chan string, 1)
	h.mu.Unlock()
	h.queueSchedule("[yoicks] news")
	b.clock.Advance(wakeCoalesce)
	waitUntil(t, 5*time.Second, "the wake-up's next look", func() bool { h.mu.Lock(); defer h.mu.Unlock(); return h.wakeTimer != nil })
	if waits() != 1 {
		t.Error("the news went to a copy yet to answer")
	}
	h.mu.Lock()
	delete(h.acks, settingsRequest)
	h.mu.Unlock()
	b.clock.Advance(wakeCoalesce)
	waitUntil(t, 5*time.Second, "the news", func() bool { return waits() == 0 })
	b.waitStatus(t, "done")

	b.ok(t, "stop", "")
	refused(409, fmt.Sprintf(`{"message":%q}`, second), "not_running")
	if files, _ := os.ReadDir(filepath.Dir(h.transcriptFile())); len(files) != 1 {
		t.Errorf("files left: %v", files)
	}
}
