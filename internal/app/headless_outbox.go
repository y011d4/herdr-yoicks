package app

// The user's messages to a headless orchestrator: written to its child (their images checked
// first), kept in its outbox from the write until Claude Code is done with them, and those it
// never took in kept as undelivered until resent or dismissed.

import (
	"bytes"
	"encoding/base64"
	"fmt"
	"image"
	_ "image/gif" // imageBlocks decodes them
	_ "image/jpeg"
	_ "image/png"
	"io"
	"os"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/internal/transcript"
)

// Send is the user's message, written also mid-turn (Claude Code takes it in at the next tool
// boundary). Images (imageBlocks') go first, then the text, if any. While a question waits (pending,
// or on its way: in the stream, not at the permission route yet), only a message naming it
// (question: its id, the web's Chat about this) is taken, not an answer (a question's own answer is
// the panel's "Type something."): once it is written, the question is refused as Claude Code's "Chat
// about this" refuses it, with the answers the panel had so far, so the model reads the two together
// at the boundary the refusal makes. Any other is refused unwritten (409 question_pending): Claude
// Code would hold it, unseen, until the question is answered.
func (r *headlessRunner) Send(text string, images []any, answers map[string]any, question string) error {
	r.mu.Lock()
	waits := asking(r.pending, r.asks, question)
	r.mu.Unlock()
	if waits {
		return errQuestionPending
	}
	// ponytail: a question the model asks after this check (its API call still running) holds the
	// message unseen, until it is answered. Telling needs a mark from Claude Code it doesn't give.
	var err error
	sent := &model.SentMessage{Text: text, Images: sentImages(images)}
	if len(images) == 0 {
		err = r.write(text, sent)
	} else {
		if model.JSTrim(text) != "" { // the API refuses an empty text block
			images = append(images, map[string]any{"type": "text", "text": text})
		}
		err = r.write(images, sent)
	}
	if err == nil && question != "" {
		r.Chat(question, answers) // answered meanwhile (a 409): the message stands on its own
	}
	return err
}

// The images a message may carry: JPEG, PNG or GIF that decode whole (a broken one in the
// session would fail every later turn), at most 2000 px a side (the API's limit once a request
// holds over 20 images) and 1 MiB in all, so the transcript line stays within a chat read
// (transcript.TailMaxBytes). The web UI scales and recompresses to fit.
const (
	maxImages     = 4
	maxImageBytes = 1 << 20
	maxImageSide  = 2000
)

var imageFormats = map[string]string{"image/jpeg": "jpeg", "image/png": "png", "image/gif": "gif"}

// imageBlocks checks a send's images ([{mediaType, data: base64}]) and returns them as image
// content blocks (nil for none).
func imageBlocks(v any) ([]any, error) {
	if v == nil {
		return nil, nil
	}
	bad := func(msg string) error {
		return &model.LifecycleError{Status: 400, Code: "invalid_params", Message: msg}
	}
	list, ok := v.([]any)
	if !ok || len(list) > maxImages {
		return nil, bad(fmt.Sprintf("images must be a list of at most %d {mediaType, data}", maxImages))
	}
	var out []any
	total := 0
	for _, it := range list {
		m, _ := it.(map[string]any)
		mt, _ := m["mediaType"].(string)
		data, _ := m["data"].(string)
		format, ok := imageFormats[mt]
		if !ok {
			return nil, bad("an image must be image/jpeg, image/png or image/gif")
		}
		raw, err := base64.StdEncoding.DecodeString(data)
		if err != nil {
			return nil, bad("an image's data isn't base64")
		}
		if total += len(raw); total > maxImageBytes {
			return nil, bad("the images are over 1 MiB in all")
		}
		cfg, got, err := image.DecodeConfig(bytes.NewReader(raw))
		if err == nil && max(cfg.Width, cfg.Height) > maxImageSide {
			return nil, bad(fmt.Sprintf("an image is over %d px a side", maxImageSide))
		}
		if err == nil && got == format { // whole: DecodeConfig reads only the header
			_, _, err = image.Decode(bytes.NewReader(raw))
		}
		if err != nil || got != format {
			return nil, bad("an image isn't a whole " + mt)
		}
		out = append(out, map[string]any{"type": "image", "source": map[string]any{
			"type": "base64", "media_type": mt, "data": base64.StdEncoding.EncodeToString(raw)}})
	}
	return out, nil
}

// sentImages is imageBlocks' blocks as a send takes them again ({mediaType, data}).
func sentImages(blocks []any) []model.SentImage {
	var out []model.SentImage
	for _, b := range blocks {
		src, _ := b.(map[string]any)["source"].(map[string]any)
		mt, _ := src["media_type"].(string)
		data, _ := src["data"].(string)
		out = append(out, model.SentImage{MediaType: mt, Data: data})
	}
	return out
}

// write writes a user message (the user's: sent, what an interrupt gives back; or yoicks's own: nil): its
// content, a string or blocks.
func (r *headlessRunner) write(content any, sent *model.SentMessage) error {
	r.mu.Lock()
	c, err := r.running()
	r.mu.Unlock()
	if err != nil {
		return err
	}
	return r.writeTo(c, content, sent, nil)
}

// writeTo writes a user message to child c (never to a later one); it works on it from then. The user's
// own (sent; nil: yoicks's) is in the outbox in the same step as the status: the turn's end, however
// soon, finds it. Not written, it began no turn: the status it had is put back. given (nil:
// none) is the wake-ups it has.
func (r *headlessRunner) writeTo(c *hlChild, content any, sent *model.SentMessage, given *hlGiven) error {
	r.gate.RLock()
	defer r.gate.RUnlock()
	return r.writeGated(c, content, sent, given)
}

// writeGated is writeTo with r.gate held (Compact holds it whole).
func (r *headlessRunner) writeGated(c *hlChild, content any, sent *model.SentMessage, given *hlGiven) error {
	line := map[string]any{"type": "user", "message": map[string]any{"role": "user", "content": content}}
	var out *hlOutgoing
	r.mu.Lock()
	was := r.model.Status
	marked := r.child == c && was != "working" && was != "blocked"
	if marked {
		r.model.Status, r.lastEvent = "working", r.clock.Now()
	}
	if sent != nil {
		// in the outbox before it is written: Claude Code says it queued it, and may start it, at once
		out = &hlOutgoing{HeadlessOutgoing: model.HeadlessOutgoing{ID: newUUID(), Text: sent.Text, Images: len(sent.Images), At: model.NowMs(), State: "queued"}, msg: *sent, child: c, began: marked, settled: make(chan struct{})}
		r.outbox = append(r.outbox, out)
		line["uuid"] = out.ID
	}
	if given != nil { // before it is written, as the outbox's
		given.child, given.taken = c, !c.lifecycle
		r.given = append(r.given, given)
		line["uuid"] = given.id
	}
	r.mu.Unlock()
	if err := c.write(line); err != nil {
		r.mu.Lock()
		if marked && r.child == c && r.model.Status == "working" {
			r.model.Status = was
		}
		// the composer still has it, and the chat shows none (its child may have ended meanwhile: undelivered, saved)
		r.outbox = slices.DeleteFunc(r.outbox, func(o *hlOutgoing) bool { return o == out })
		r.given = slices.DeleteFunc(r.given, func(g *hlGiven) bool { return g == given })
		r.persist()
		r.mu.Unlock()
		r.onChange()
		return &model.LifecycleError{Status: 502, Code: "write_failed", Message: "could not write to claude: " + err.Error()}
	}
	r.onChange()
	return nil
}

// hlOutgoing is a message in the outbox (r.mu): as the view has it, what it was (a resend's), the child it was written to
// (nil: an earlier bridge's), whether an interrupt gave it back, and whether its turn is over.
type hlOutgoing struct {
	model.HeadlessOutgoing
	msg         model.SentMessage
	child       *hlChild
	given, over bool
	began       bool          // the Desk was idle: it is what made it work
	settled     chan struct{} // closed once Claude Code took it in or cancelled it (cancel)
}

// lastSent is the user's message id ("" the last one) that c still has to take in, or whose turn hasn't ended; nil:
// none, or one given back already. r.mu held.
func (r *headlessRunner) lastSent(c *hlChild, id string) *hlOutgoing {
	for _, o := range slices.Backward(r.outbox) {
		if o.child == c && c != nil && !o.over && !o.given && o.State != "undelivered" && (id == "" || o.ID == id) {
			return o
		}
	}
	return nil
}

// cancel takes o, which waits its turn, out of c's queue (the Agent SDK's cancel_async_message): the turn that runs goes
// on, and the model never sees it. false: c had taken it in, or said nothing in time. Its lifecycle tells, not the
// answer: 2.1.357 says too late of one whose turn is about to begin, then cancels it all the same. r.mu held, but not as it
// waits.
func (r *headlessRunner) cancel(c *hlChild, o *hlOutgoing) bool {
	o.given = true
	r.nRequest++
	id := fmt.Sprintf("yoicks-cancel-%d", r.nRequest)
	r.mu.Unlock()
	c.write(map[string]any{"type": "control_request", "request_id": id, "request": map[string]any{"subtype": "cancel_async_message", "message_uuid": o.ID}})
	select {
	case <-o.settled:
	case <-c.done:
	case <-r.clock.After(r.interruptWait):
	}
	r.mu.Lock()
	o.given = !slices.Contains(r.outbox, o)
	return o.given
}

// hlUndelivered is an undelivered message as saved.
type hlUndelivered struct {
	ID string `json:"id"`
	At int64  `json:"at"`
	model.SentMessage
}

// lifecycleSince is the first Claude Code version seen to report command_lifecycle (checked live on 2.1.332).
const lifecycleSince = "2.1.332"

// atLeast is whether Claude Code version v (its --version's, "2.1.332") is min or later; false for one it can't read.
func atLeast(v, min string) bool {
	a, b := strings.Split(v, "."), strings.Split(min, ".")
	for i := range b {
		if i >= len(a) {
			return false
		}
		x, err := strconv.Atoi(a[i])
		y, _ := strconv.Atoi(b[i])
		if err != nil {
			return false
		}
		if x != y {
			return x > y
		}
	}
	return true
}

// outboxLinger is how long a message Claude Code is done with stays in the outbox: the chat's transcript watch may
// not have its line yet (a fresh session's file is looked for every 5 s), and drops the entry once it has.
const outboxLinger = 10 * time.Second

// outboxAct is what Claude Code's word on a message of the outbox asks of the runner (outboxStep).
type outboxAct int

const (
	outboxKept outboxAct = iota // nothing more
	outboxDone                  // Claude Code is done with it: it lingers, then goes
	outboxCut                   // cancelled once taken in: its transcript tells whether it ever was
	outboxLost                  // cancelled before it began: undelivered
	outboxBack                  // cancelled before it began, as it was taken back (cancel): it goes at once
)

// outboxStep is a message of the outbox in state after command_lifecycle's event (checked live on 2.1.332): queued as
// Claude Code reads it, started as it takes it in (its turn's, or mid-turn at a tool boundary: the transcript has its
// line from then), then completed (a local command's too: its hidden line has the uuid). Cancelled after started is where
// an interrupt cut its turn short (its line is there) or overtook it before its turn began (no line); unstarted, it never
// will be. One the interrupt gave back (given) is done with either way.
func outboxStep(state, event string, given bool) (string, outboxAct) {
	switch {
	case event == "queued":
		return state, outboxKept
	case event == "started":
		return "taken", outboxKept
	case given && state == "queued" && event == "cancelled":
		return state, outboxBack
	case event == "completed" || given:
		if state == "undelivered" { // (taken in after all)
			state = "taken"
		}
		return state, outboxDone
	case state == "taken":
		return state, outboxCut
	}
	return "undelivered", outboxLost
}

// lifecycle follows what Claude Code says of a message of the outbox (outboxStep): one cancelled once taken in is
// returned for its transcript to tell. r.mu held.
func (r *headlessRunner) lifecycle(cmd *hlCommand) (cancelled *hlOutgoing) {
	i := slices.IndexFunc(r.outbox, func(o *hlOutgoing) bool { return o.ID == cmd.ID })
	if i < 0 {
		return nil
	}
	o := r.outbox[i]
	was := o.State
	var act outboxAct
	o.State, act = outboxStep(was, cmd.State, o.given)
	if act == outboxBack || was == "queued" && o.State != was { // out of the queue, once
		defer close(o.settled)
	}
	if was == "queued" && cmd.State == "cancelled" && o.began && r.model.Status == "working" { // its turn, that never began, brings no result
		r.model.Status, r.idleSince = "idle", r.clock.Now()
	}
	switch act {
	case outboxBack:
		r.outbox = slices.Delete(r.outbox, i, i+1)
	case outboxDone:
		r.linger(o)
	case outboxCut:
		return o
	case outboxLost:
		r.log("message %s %s before it began", o.ID, cmd.State)
	}
	if was == "undelivered" || o.State == "undelivered" {
		r.persist()
	}
	return nil
}

// linger takes o out of the outbox once outboxLinger has passed (the chat has its line by then): until then it stays as
// it was, which the chat draws only while its transcript hasn't the line. r.mu held.
func (r *headlessRunner) linger(o *hlOutgoing) {
	r.clock.AfterFunc(outboxLinger, func() {
		defer r.recoverAt("the outbox")
		r.mu.Lock()
		n := len(r.outbox)
		r.outbox = slices.DeleteFunc(r.outbox, func(x *hlOutgoing) bool { return x == o && x.State == "taken" })
		gone := len(r.outbox) < n
		r.mu.Unlock()
		if gone {
			r.onChange()
		}
	})
}

// inTranscript is whether its session's transcript has id, the uuid a message was written with, in its last
// transcript.TailMaxBytes: the message's line (a turn's user line, or a queued_command's source_uuid) is there once Claude
// Code took it in.
func (r *headlessRunner) inTranscript(id string) bool {
	f, err := os.Open(r.transcriptFile())
	if err != nil {
		return false
	}
	defer f.Close()
	if end, err := f.Seek(0, io.SeekEnd); err == nil {
		f.Seek(max(0, end-transcript.TailMaxBytes), io.SeekStart)
	}
	b, _ := io.ReadAll(io.LimitReader(f, transcript.TailMaxBytes))
	return bytes.Contains(b, []byte(`"`+id+`"`))
}

// outboxEnd is out once child c has ended, and how many of its messages it lost: those it held unstarted are
// undelivered (its queue ends with it; a resumed session never takes them), unless an interrupt gave them back; its
// others are done with. One whose Claude Code never says what it does with them (before lifecycleSince) took them in
// or not: none told.
func outboxEnd(out []*hlOutgoing, c *hlChild) ([]*hlOutgoing, int) {
	lost := 0
	out = slices.DeleteFunc(out, func(o *hlOutgoing) bool {
		switch {
		case o.child != c || o.State == "undelivered":
			return false
		case o.State == "queued" && c.lifecycle && !o.given:
			o.State = "undelivered"
			lost++
			return false
		}
		return true
	})
	return out, lost
}

// savedOutbox is the messages of out no child took in, as session.json keeps them; outboxFrom makes them an outbox again.
func savedOutbox(out []*hlOutgoing) []hlUndelivered {
	var lost []hlUndelivered
	for _, o := range out {
		if o.State == "undelivered" {
			lost = append(lost, hlUndelivered{o.ID, o.At, o.msg})
		}
	}
	return lost
}

func outboxFrom(saved []hlUndelivered) []*hlOutgoing {
	var out []*hlOutgoing
	for _, u := range saved {
		out = append(out, &hlOutgoing{HeadlessOutgoing: model.HeadlessOutgoing{ID: u.ID, Text: u.Text, Images: len(u.Images), At: u.At, State: "undelivered"}, msg: u.SentMessage})
	}
	return out
}

// outboxEnded settles child c's messages as it ends (outboxEnd). r.mu held.
func (r *headlessRunner) outboxEnded(c *hlChild) {
	var lost int
	if r.outbox, lost = outboxEnd(r.outbox, c); lost > 0 {
		r.persist()
		r.log("%d message(s) not taken in before it ended", lost)
	}
}

// Undelivered resends (resend) or dismisses the user's message id that a child never took in. Resent, it goes as a send
// (its refusals: a 409 while a question is open), a new message of the outbox, and leaves the list once written.
func (r *headlessRunner) Undelivered(id string, resend bool) error {
	r.mu.Lock()
	i := slices.IndexFunc(r.outbox, func(o *hlOutgoing) bool { return o.ID == id && o.State == "undelivered" })
	if i < 0 {
		r.mu.Unlock()
		return &model.LifecycleError{Status: 404, Code: "not_found", Message: "no undelivered message " + id}
	}
	o := r.outbox[i]
	r.outbox = slices.Delete(r.outbox, i, i+1) // out first: a second tap finds none
	r.mu.Unlock()
	var err error
	if resend {
		var images []any
		for _, im := range o.msg.Images {
			images = append(images, map[string]any{"type": "image", "source": map[string]any{"type": "base64", "media_type": im.MediaType, "data": im.Data}})
		}
		err = r.Send(o.msg.Text, images, nil, "")
	}
	r.mu.Lock()
	if err != nil {
		r.outbox = slices.Insert(r.outbox, min(i, len(r.outbox)), o) // not sent: as it was
	}
	r.persist()
	r.mu.Unlock()
	r.onChange()
	return err
}
