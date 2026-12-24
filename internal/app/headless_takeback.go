package app

// A message of the user's taken back (web/src/chat's Escape in the composer, a waiting post's Take back, ■): out of
// Claude Code's queue while it waits its turn (cancel_async_message), out of the session once its turn has begun with no
// answer yet (rewind_conversation). The second isn't in Claude Code's docs, and a version that doesn't announce
// rewindCapability cuts an answered turn as well (2.1.348 and 2.1.352, whatever if_unanswered says), so it is asked only
// of a child that announces it, and only for a turn that is that message's alone; in doubt nothing is removed. What
// each version does is pinned by headless_live_test.go.

import (
	"context"
	"fmt"
	"slices"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/internal/transcript"
)

// rewindCapability is what a Claude Code whose rewind_conversation heeds if_unanswered announces (from 2.1.357).
const rewindCapability = "rewind_if_unanswered_v1"

// stopWhen is which turn an interrupt stops.
type stopWhen int

const (
	stopAlways     stopWhen = iota // ■: whatever runs
	stopUnanswered                 // Escape in the composer: the message's own turn, while it has no answer
	stopNever                      // a waiting post's Take back
)

// Interrupt stops the turn (the Agent SDK's interrupt; when says which) and takes back the user's message id ("" the
// last one), for the composer of whoever asked, who most often has just sent it by mistake or with a typo. One that
// waits its turn leaves Claude Code's queue, and the turn that runs goes on unless when is stopAlways. The turn's own,
// or one it took in, is given back as the turn is stopped, and leaves the session too when rewind can take it out;
// else Claude Code keeps it, interrupted. nil: none was there to take back, its turn over, or (stopUnanswered) answered.
// One that reaches no composer, as whoever asked is gone (ctx) or the restart failed, is kept as not sent.
//
// The stop is unanswered within r.interruptWait: the child is restarted with --resume.
func (r *headlessRunner) Interrupt(ctx context.Context, id string, when stopWhen) (back *model.SentMessage, err error) {
	r.mu.Lock()
	c, err := r.running()
	mine := err == nil && r.target(c, id, when) != nil
	r.mu.Unlock()
	switch {
	case err != nil:
		return nil, err
	case !mine && when != stopAlways:
		return nil, nil
	case mine: // nothing is written to it meanwhile, and a second device's waits its turn; ■ alone waits for no write
		r.gate.Lock()
	}
	o, deaf := r.interrupt(c, id, when, mine)
	if deaf && when != stopNever {
		r.mu.Lock()
		c.givenUp = true
		r.mu.Unlock()
	}
	if mine {
		r.gate.Unlock() // before op, which SetModel takes first
	}
	if o != nil {
		back = &o.msg
		r.onChange()
		defer func() { // known only now: a restart takes seconds
			if err != nil || ctx.Err() != nil {
				r.keep(o)
				r.onChange()
			}
		}()
	}
	if !deaf {
		return back, nil
	}
	if when == stopNever {
		return nil, &model.LifecycleError{Status: 504, Code: "no_answer", Message: fmt.Sprintf("Claude Code hasn't answered within %s: the message still waits", r.interruptWait)}
	}
	r.op.Lock()
	defer r.op.Unlock()
	r.mu.Lock()
	if r.child != c { // it ended meanwhile
		r.mu.Unlock()
		return back, nil
	}
	alert := r.warn("interrupt", fmt.Sprintf("the interrupt got no answer within %s; restarted with --resume", r.interruptWait))
	r.mu.Unlock()
	alert()
	r.stopChild(c)
	return back, r.start(true)
}

// keep puts o, given back to nobody, in the outbox again as not sent, unless the chat shows it still, interrupted, and
// goes on to.
func (r *headlessRunner) keep(o *hlOutgoing) {
	inChat := r.inTranscript(o.ID)
	r.mu.Lock()
	defer r.mu.Unlock()
	if inChat && !o.asked && !slices.Contains(r.removed, o.ID) {
		return
	}
	again := outgoing(o.msg)
	again.At, again.State = o.At, "undelivered"
	r.outbox = append(r.outbox, again)
	r.persist()
}

// interrupt is Interrupt on child c; mine: it has a message to take back, r.gate held. deaf: c didn't answer in time.
func (r *headlessRunner) interrupt(c *hlChild, id string, when stopWhen, mine bool) (back *hlOutgoing, deaf bool) {
	r.mu.Lock()
	var o *hlOutgoing
	if mine {
		o = r.target(c, id, when)
	}
	waits := o != nil && o.State == "queued" && c.lifecycle
	r.mu.Unlock()
	if waits {
		cancelled, deaf := r.cancel(c, o)
		if deaf && when == stopAlways { // its queue ends with it, as the restart stops it
			r.mu.Lock()
			o.given = true
			r.mu.Unlock()
			return o, true
		} else if deaf {
			return nil, when == stopNever
		} else if cancelled {
			back = o
		}
	}
	r.mu.Lock()
	own := back == nil && o != nil && !o.over && (o.State == "taken" || !c.lifecycle) // the turn's (or not told which)
	if when == stopNever || when == stopUnanswered && (!own || o.State != "taken" || o.answered) {
		r.mu.Unlock()
		return back, false
	}
	r.denyPending("interrupted") // an approve call ends with its cancellation; a stdio request with this
	// its questions on their way never come either: none is warned of, nor holds a message, and the warning goes
	clear(r.asks)
	r.warnings = slices.DeleteFunc(r.warnings, func(w model.HeadlessWarning) bool { return w.Kind == "question_route" })
	if own {
		o.given, back = true, o // in the composer again: not undelivered, whatever comes of it
	}
	r.mu.Unlock()
	if _, answered := r.request(c, map[string]any{"subtype": "interrupt"}); !answered {
		return back, true
	}
	r.log("interrupt answered")
	if own && r.rewind(c, o) == "completed" && when == stopUnanswered {
		return nil, false // answered whole as the interrupt came
	}
	return back, false
}

// target is the message an Interrupt takes back. Escape's is the newest or none: one sent since, from another device too,
// waits for the turn it would stop. r.mu held.
func (r *headlessRunner) target(c *hlChild, id string, when stopWhen) *hlOutgoing {
	o := r.lastSent(c, id)
	if when == stopUnanswered && o != r.lastSent(c, "") {
		return nil
	}
	return o
}

// lastSent is the user's message id ("" the last one) that c still has to take in, or whose turn hasn't ended; nil:
// none, or an interrupt gave it back already. r.mu held.
func (r *headlessRunner) lastSent(c *hlChild, id string) *hlOutgoing {
	for _, o := range slices.Backward(r.outbox) {
		if o.child == c && !o.over && !o.given && o.State != "undelivered" && (id == "" || o.ID == id) {
			return o
		}
	}
	return nil
}

// cancel takes o, which waits its turn, out of c's queue: the turn that runs goes on, and the model never sees it. Not
// cancelled: c had taken it in, or (deaf) said nothing in time; a cancel it goes through with later leaves o undelivered.
func (r *headlessRunner) cancel(c *hlChild, o *hlOutgoing) (cancelled, deaf bool) {
	r.mu.Lock()
	o.given = true // cancelled, it leaves the outbox (outboxStep)
	r.mu.Unlock()
	a, answered := r.request(c, map[string]any{"subtype": "cancel_async_message", "message_uuid": o.ID})
	gone := func() bool { return !slices.Contains(r.outbox, o) }
	if answered && a.Error == "" {
		// too late, for one whose turn is about to begin, is said before it is cancelled all the same, or begins (2.1.357);
		// and an interrupt that came before it began would leave it to run (its still_queued)
		r.await(c, r.interruptWait, func() bool { return gone() || o.State == "taken" })
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if o.given = gone(); !o.given {
		return false, !answered
	}
	// its own turn, that never began, brings no result
	if r.child == c && r.model.Status == "working" && !r.model.inTurn && r.lastSent(c, "") == nil {
		r.model.Status, r.idleSince = "idle", r.clock.Now()
	}
	return true, false
}

// rewind takes o, whose turn was just interrupted, and that turn out of the session, if it is unanswered and o's alone,
// with nothing of yoicks's own queued after it (its turn begins now: Claude Code refuses a rewind then, turn_running):
// onLine hides what Claude Code removed. The result is its last word on o so far.
func (r *headlessRunner) rewind(c *hlChild, o *hlOutgoing) string {
	unanswered := func() bool { return r.model.rewinds && !o.answered && !o.followed } // r.mu held
	r.mu.Lock()
	try, said := unanswered(), o.said
	r.mu.Unlock()
	if !try {
		return said
	}
	r.await(c, r.interruptWait, func() bool { return o.said == "cancelled" || o.said == "completed" })
	r.mu.Lock()
	try, said = unanswered() && o.said == "cancelled", o.said // (the answer's first words may have crossed the interrupt)
	r.mu.Unlock()
	if !try || !r.alone(o) {
		return said
	}
	a, answered := r.request(c, rewindAsk(o.ID))
	r.mu.Lock()
	o.asked = !answered
	r.mu.Unlock()
	if a.Answer["rewound"] != true {
		r.log("message %s not taken out of the session: %v", o.ID, model.FirstNonEmpty(a.Error, fmt.Sprint(a.Answer["reason"])))
	}
	return said
}

func rewindAsk(id string) map[string]any {
	return map[string]any{"subtype": "rewind_conversation", "target_message_uuid": id, "if_unanswered": true}
}

// alone is whether the transcript's line with o's uuid, what a rewind to it removes, is o and nothing else: messages that
// waited together run as one turn, in one line with the last uuid written, and a wake-up in it (written with none, so
// nothing else tells) would go with o, its news lost.
func (r *headlessRunner) alone(o *hlOutgoing) bool {
	items := transcript.ReadTail(r.transcriptFile(), transcriptInitialItems).Items
	items = slices.DeleteFunc(items, func(it model.TimelineItem) bool { return it.Kind != "user" || it.ID != o.ID })
	return len(items) == 1 && model.JSTrim(items[0].Text) == model.JSTrim(o.msg.Text) && len(items[0].Images) == len(o.msg.Images)
}

// startWait is how long a child just started may take to answer: it loads its session first.
const startWait = 15 * time.Second

// rewindAgain asks c, just started on its resumed session, to take out the last message taken back once more (ids: its
// lines, its own first): a child killed before it went on after a rewind forgets it (2.1.357;
// target_not_found when it didn't). Not taken out, it is in the session, so the chat shows it again. r.gate held since
// before c started, so it is the first thing it does.
func (r *headlessRunner) rewindAgain(c *hlChild, ids []string) {
	r.await(c, startWait, func() bool { return r.model.announced })
	r.mu.Lock()
	rewinds := r.model.rewinds
	r.mu.Unlock()
	var a hlAck
	if rewinds {
		a, _ = r.request(c, rewindAsk(ids[0]))
	}
	out := a.Answer["rewound"] == true || a.Answer["reason"] == "target_not_found"
	r.log("message %s, taken back before the restart: out of the session: %v (%v)", ids[0], out, a.Answer["reason"])
	if out {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.child != c || !slices.Equal(r.rewound, ids) { // it ended: the next one is asked; or a Clear
		return
	}
	r.removed = slices.DeleteFunc(slices.Clone(r.removed), func(id string) bool { return slices.Contains(ids, id) })
	r.rewound = nil
	r.persist()
}

// hlAck is a control request's answer: its error, or what it answered.
type hlAck struct {
	Error  string
	Answer map[string]any
}

// request sends c a control request and waits for its answer; false: none within r.interruptWait, or c ended first.
func (r *headlessRunner) request(c *hlChild, req map[string]any) (hlAck, bool) {
	r.mu.Lock()
	if r.child != c {
		r.mu.Unlock()
		return hlAck{}, false
	}
	r.nRequest++
	id := fmt.Sprintf("yoicks-%s-%d", req["subtype"], r.nRequest)
	acked := make(chan hlAck, 1)
	r.acks[id] = acked
	r.mu.Unlock()
	c.write(map[string]any{"type": "control_request", "request_id": id, "request": req})
	select {
	case a, ok := <-acked:
		return a, ok
	case <-r.clock.After(r.interruptWait):
	}
	r.mu.Lock()
	delete(r.acks, id)
	r.mu.Unlock()
	return hlAck{}, false
}

// await waits until ok (r.mu held), looked at after each of c's lines: at most d, or until c ends.
func (r *headlessRunner) await(c *hlChild, d time.Duration, ok func() bool) {
	var timeout <-chan time.Time
	for {
		r.mu.Lock()
		if ok() {
			r.mu.Unlock()
			return
		}
		if r.nextLine == nil {
			r.nextLine = make(chan struct{})
		}
		next := r.nextLine
		r.mu.Unlock()
		if timeout == nil {
			timeout = r.clock.After(d)
		}
		select {
		case <-next:
		case <-c.done:
			return
		case <-timeout:
			return
		}
	}
}
