package app

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"image"
	"image/jpeg"
	"image/png"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/desk"
	"github.com/y011d4/herdr-yoicks/internal/httpapi"
	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/internal/transcript"
)

func b64Image(t *testing.T, encode func(io.Writer, image.Image) error, w, h int) string {
	t.Helper()
	var b bytes.Buffer
	if err := encode(&b, image.NewRGBA(image.Rect(0, 0, w, h))); err != nil {
		t.Fatal(err)
	}
	return base64.StdEncoding.EncodeToString(b.Bytes())
}

func TestHeadlessImageBlocks(t *testing.T) {
	img := func(mt, data string) any { return map[string]any{"mediaType": mt, "data": data} }
	small, jpg := b64Image(t, png.Encode, 8, 8), b64Image(t, func(w io.Writer, m image.Image) error { return jpeg.Encode(w, m, nil) }, 8, 8)
	blocks, err := imageBlocks([]any{img("image/png", small), img("image/jpeg", jpg)})
	if b, _ := json.Marshal(blocks); err != nil || string(b) != `[{"source":{"data":"`+small+`","media_type":"image/png","type":"base64"},"type":"image"},`+
		`{"source":{"data":"`+jpg+`","media_type":"image/jpeg","type":"base64"},"type":"image"}]` {
		t.Fatalf("%s %v", b, err)
	}
	if blocks, err := imageBlocks(nil); blocks != nil || err != nil {
		t.Errorf("none: %v %v", blocks, err)
	}
	raw, _ := base64.StdEncoding.DecodeString(small)
	for name, c := range map[string]struct {
		v    any
		want string
	}{
		"not a list":          {"x", "a list of at most 4"},
		"five":                {[]any{img("image/png", small), img("image/png", small), img("image/png", small), img("image/png", small), img("image/png", small)}, "at most 4"},
		"an svg":              {[]any{img("image/svg+xml", "PHN2Zz4=")}, "image/jpeg, image/png or image/gif"},
		"not base64":          {[]any{img("image/png", "@@")}, "isn't base64"},
		"a png called a jpeg": {[]any{img("image/jpeg", small)}, "isn't a whole image/jpeg"},
		"cut short":           {[]any{img("image/png", base64.StdEncoding.EncodeToString(raw[:len(raw)-8]))}, "isn't a whole image/png"},
		"too wide":            {[]any{img("image/png", b64Image(t, png.Encode, 2001, 1))}, "over 2000 px a side"},
		"over 1 MiB in all":   {[]any{img("image/png", base64.StdEncoding.EncodeToString(make([]byte, 1<<20+1)))}, "over 1 MiB in all"},
	} {
		var le *model.LifecycleError
		if _, err := imageBlocks(c.v); !errors.As(err, &le) || le.Status != 400 || !strings.Contains(le.Message, c.want) {
			t.Errorf("%s: %v", name, err)
		}
	}
}

// A message with images: the images then the text on its stdin, its user turn in the chat with
// them; images alone are a message, also about a question the user saw (Chat about this).
func TestHeadlessSendsImages(t *testing.T) {
	b := runningHeadless(t)
	small := b64Image(t, png.Encode, 8, 8)
	question := ""
	send := func(text string) (int, string) {
		body, _ := json.Marshal(map[string]any{"text": text, "question": question, "images": []any{map[string]any{"mediaType": "image/png", "data": small}}})
		return b.post(t, "send", string(body))
	}
	if status, out := send("what is it?"); status != 200 {
		t.Fatalf("send: %d %s", status, out)
	}
	b.waitStdin(t, `{"message":{"content":[{"source":{"data":"`+small+`","media_type":"image/png","type":"base64"},"type":"image"},{"text":"what is it?","type":"text"}],"role":"user"},"type":"user","uuid":"`) // (its uuid: the outbox's)
	waitUntil(t, 5*time.Second, "the chat", func() bool {
		_, body, _ := b.do(t, "GET", "/api/panes/hl:h1/transcript", b.token, nil)
		return strings.Contains(body, `"text":"what is it?","images":["data:image/png;base64,`+small+`"]`)
	})
	b.waitStatus(t, "done")
	if status, out := send(" "); status != 200 {
		t.Fatalf("an image alone: %d %s", status, out)
	}
	b.waitStdin(t, `"type":"image"}],"role":"user"}`)
	b.waitStatus(t, "done")
	for _, body := range []string{`{"text":" "}`, `{"text":"x","images":[{"mediaType":"image/png","data":"@@"}]}`} {
		if status, out := b.post(t, "send", body); status != 400 {
			t.Errorf("%s: %d %s", body, status, out)
		}
	}
	if status, out := send(strings.Repeat("x", httpapi.BodyLimit+1)); status != 413 { // text keeps its own limit
		t.Errorf("long text: %d %s", status, out)
	}
	b.send(t, "ask")
	question = b.waitFor(t, "the question", func(v model.OrchestratorView) bool { return v.Headless.Pending != nil }).Headless.Pending.ID
	if status, out := send("this one?"); status != 200 {
		t.Errorf("with a question: %d %s", status, out)
	}
	b.waitStdin(t, `{"text":"this one?","type":"text"}`)
	b.waitFor(t, "no question", func(v model.OrchestratorView) bool { return v.Headless.Pending == nil })
}

// A message an interrupt cancelled after Claude Code wrote its line is in the transcript, whatever its size.
func TestInTranscript(t *testing.T) {
	cfg, dir := t.TempDir(), t.TempDir()
	r := &headlessRunner{def: desk.OrchestratorDef{Dir: dir, Env: map[string]string{"CLAUDE_CONFIG_DIR": cfg}}, sessionID: "s1"}
	file := filepath.Join(cfg, "projects", transcript.Slug(dir), "s1.jsonl")
	if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, []byte(`{"type":"user","uuid":"u1"}`+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if !r.inTranscript("u1") || r.inTranscript("u2") {
		t.Errorf("u1 %v, u2 %v: want true, false", r.inTranscript("u1"), r.inTranscript("u2"))
	}
}

// outbox is the Desk's outbox, each message as text:state.
func outbox(v model.OrchestratorView) string {
	var s []string
	for _, o := range v.Headless.Outbox {
		s = append(s, o.Text+":"+o.State)
	}
	return strings.Join(s, " ")
}

// transcript is the Desk's, as its chat reads it.
func (b *hlBridge) transcript(t *testing.T) string {
	t.Helper()
	_, body, _ := b.do(t, "GET", "/api/panes/hl:"+b.name+"/transcript", b.token, nil)
	return body
}

// The user's messages are in the state from their write (the outbox), so the chat shows a second one sent mid-turn at
// once, not only once Claude Code takes it in; one a child never took in is undelivered, kept until resent or dismissed.
func TestHeadlessOutbox(t *testing.T) {
	transcript := func(b *hlBridge) string { return b.transcript(t) }
	t.Run("a message sent mid-turn is queued until taken in", func(t *testing.T) {
		b := runningHeadless(t)
		b.send(t, "hang")
		b.send(t, "second")
		v := b.waitFor(t, "second queued", func(v model.OrchestratorView) bool { return outbox(v) == "hang:taken second:queued" })
		id := v.Headless.Outbox[1].ID
		b.waitStdin(t, `"uuid":"`+id+`"`) // written with it
		if tr := transcript(b); strings.Contains(tr, id) {
			t.Fatalf("the transcript has the queued message already: %s", tr)
		}
		b.release(t)
		b.waitFor(t, "both done, still there", func(v model.OrchestratorView) bool {
			return v.Headless.CompletionSeq == 2 && outbox(v) == "hang:taken second:taken"
		})
		// for the chat's transcript watch to have their lines, then gone
		b.waitFor(t, "gone", func(v model.OrchestratorView) bool { b.clock.Advance(outboxLinger); return outbox(v) == "" })
		if tr := transcript(b); !strings.Contains(tr, `"text":"second","id":"`+id+`"`) {
			t.Fatalf("the transcript's item lacks the id %s: %s", id, tr)
		}
	})
	// Claude Code (2.1.332): one an interrupt overtook before its turn began is started then cancelled, with no line
	t.Run("a message an interrupt overtook is given back or undelivered", func(t *testing.T) {
		b := runningHeadless(t)
		b.send(t, "hold") // its turn begins only once released: the interrupt overtakes it
		b.send(t, "after")
		if status, body := b.post(t, "interrupt", ""); status != 200 || !strings.Contains(body, `"restore":{"text":"after"}`) {
			t.Fatalf("interrupt: %d %s", status, body)
		}
		b.release(t)
		// "after" is in the composer again, out of the queue; "hold" is nowhere but here
		v := b.waitFor(t, "hold undelivered", func(v model.OrchestratorView) bool {
			return outbox(v) == "hold:undelivered" && v.Headless.Status == "idle"
		})
		if tr := transcript(b); strings.Contains(tr, v.Headless.Outbox[0].ID) {
			t.Fatalf("the transcript has it: %s", tr)
		}
		b.send(t, "hold") // one given back: in the composer again, never undelivered
		if status, body := b.post(t, "interrupt", ""); status != 200 || !strings.Contains(body, `"restore":{"text":"hold"}`) {
			t.Fatalf("interrupt: %d %s", status, body)
		}
		if v := b.view(t); v.Headless.Status != "idle" || outbox(v) != "hold:undelivered" {
			t.Fatalf("given back: %s, %s", v.Headless.Status, outbox(v))
		}
	})
	t.Run("a message a crash lost is resent or dismissed", func(t *testing.T) {
		state := t.TempDir()
		b := startHeadless(t, state, nil, nil)
		b.start(t)
		b.waitStatus(t, "idle")
		b.send(t, "hang")
		b.send(t, "second")
		b.send(t, "third")
		v := b.waitFor(t, "two queued", func(v model.OrchestratorView) bool { return outbox(v) == "hang:taken second:queued third:queued" })
		second, third := v.Headless.Outbox[1].ID, v.Headless.Outbox[2].ID
		h := b.srv.headless[b.name]
		h.mu.Lock()
		c := h.child
		h.mu.Unlock()
		c.cmd.Process.Kill()
		b.waitFor(t, "undelivered", func(v model.OrchestratorView) bool { return outbox(v) == "second:undelivered third:undelivered" })
		b.waitFor(t, "restarted", func(v model.OrchestratorView) bool { b.restartDue(); return v.Headless.Status == "done" })
		if tr := transcript(b); strings.Contains(tr, "echo: second") {
			t.Fatalf("the resumed session took it in after all: %s", tr)
		}
		for body, want := range map[string]int{`{"id":"` + second + `"}`: 400, `{"id":"nope","dismiss":true}`: 404, `{"id":"` + second + `","resend":true,"dismiss":true}`: 400} {
			if status, out := b.post(t, "undelivered", body); status != want {
				t.Errorf("%s: %d %s, want %d", body, status, out, want)
			}
		}
		b.ok(t, "undelivered", `{"id":"`+second+`","resend":true}`)
		b.waitFor(t, "resent and answered", func(v model.OrchestratorView) bool {
			b.clock.Advance(outboxLinger)
			return outbox(v) == "third:undelivered" && strings.Contains(transcript(b), "echo: second")
		})
		if status, _ := b.post(t, "undelivered", `{"id":"`+second+`","resend":true}`); status != 404 {
			t.Errorf("a second resend of %s: %d", second, status)
		}
		saved, _ := os.ReadFile(hlFile(state, b.name, "session.json"))
		if !strings.Contains(string(saved), `"undelivered":[{"id":"`+third+`"`) || strings.Contains(string(saved), second) {
			t.Fatalf("saved %s", saved)
		}
		if r := newHeadlessRunner(desk.OrchestratorDef{Name: b.name}.In(state), ""); len(r.outbox) != 1 || r.outbox[0].ID != third || r.outbox[0].Text != "third" { // a bridge's restart
			t.Fatalf("restored %+v", r.outbox)
		}

		b.ok(t, "undelivered", `{"id":"`+third+`","dismiss":true}`)
		if v := b.view(t); outbox(v) != "" {
			t.Fatalf("after its dismissal: %+v", v.Headless.Outbox)
		}
		if saved, _ := os.ReadFile(hlFile(state, b.name, "session.json")); strings.Contains(string(saved), "undelivered") {
			t.Fatalf("saved %s", saved)
		}
	})
}

// A write that fails (a child that stopped reading stdin, or is ending) begins no turn: the status stays as it was.
func TestHeadlessFailedWriteBeginsNoTurn(t *testing.T) {
	for name, write := range map[string]func(r *headlessRunner, c *hlChild) error{
		"a message": func(r *headlessRunner, c *hlChild) error {
			return r.writeTo(c, "hello", &model.SentMessage{Text: "hello"}, nil)
		},
		"compact": func(r *headlessRunner, c *hlChild) error { return r.Compact("") },
	} {
		t.Run(name, func(t *testing.T) {
			r := newHeadlessRunner(desk.OrchestratorDef{Name: "h1"}.In(t.TempDir()), "")
			in, stdin, err := os.Pipe()
			if err != nil {
				t.Fatal(err)
			}
			in.Close()
			stdin.Close() // its stdin gone: every write fails
			c := &hlChild{stdin: stdin, wlock: make(chan struct{}, 1)}
			r.child, r.model.Status = c, "idle"
			if err := write(r, c); err == nil || r.model.Status != "idle" {
				t.Errorf("after a failed write: %v, status %s", err, r.model.Status)
			}
		})
	}
}

func TestOutboxStep(t *testing.T) {
	for _, c := range []struct {
		state, event string
		given        bool
		want         string
		act          outboxAct
	}{
		{"queued", "queued", false, "queued", outboxKept},
		{"queued", "started", false, "taken", outboxKept},
		{"taken", "completed", false, "taken", outboxDone},
		{"undelivered", "completed", false, "taken", outboxDone}, // taken in after all
		{"taken", "cancelled", true, "taken", outboxDone},        // the interrupt gave it back
		{"taken", "cancelled", false, "taken", outboxCut},
		{"queued", "cancelled", false, "undelivered", outboxLost},
		{"queued", "cancelled", true, "queued", outboxBack}, // taken back before it began
	} {
		if got, act := outboxStep(c.state, c.event, c.given); got != c.want || act != c.act {
			t.Errorf("%s, %s (given %v): %s %d, want %s %d", c.state, c.event, c.given, got, act, c.want, c.act)
		}
	}
}

func TestOutboxEnd(t *testing.T) {
	c, quiet := &hlChild{lifecycle: true}, &hlChild{}
	msg := func(state string, child *hlChild, given bool) *hlOutgoing {
		return &hlOutgoing{HeadlessOutgoing: model.HeadlessOutgoing{State: state}, child: child, given: given}
	}
	held, taken, given, earlier, other := msg("queued", c, false), msg("taken", c, false), msg("queued", c, true), msg("undelivered", nil, false), msg("queued", quiet, false)
	if out, lost := outboxEnd([]*hlOutgoing{held, taken, given, earlier, other}, c); !slices.Equal(out, []*hlOutgoing{held, earlier, other}) || lost != 1 || held.State != "undelivered" {
		t.Errorf("%d kept, %d lost, held %s", len(out), lost, held.State)
	}
	if out, lost := outboxEnd([]*hlOutgoing{other}, quiet); len(out) != 0 || lost != 0 { // no command_lifecycle: none told
		t.Errorf("%d kept, %d lost", len(out), lost)
	}
}

func TestSavedOutbox(t *testing.T) {
	lost := &hlOutgoing{HeadlessOutgoing: model.HeadlessOutgoing{ID: "a", Text: "x", Images: 1, At: 5, State: "undelivered"},
		msg: model.SentMessage{Text: "x", Images: []model.SentImage{{MediaType: "image/png", Data: "AA=="}}}}
	saved := savedOutbox([]*hlOutgoing{lost, {HeadlessOutgoing: model.HeadlessOutgoing{ID: "b", State: "queued"}}})
	if back := outboxFrom(saved); len(back) != 1 || back[0].HeadlessOutgoing != lost.HeadlessOutgoing || !reflect.DeepEqual(back[0].msg, lost.msg) {
		t.Errorf("saved %+v, restored %+v", saved, back)
	}
}
