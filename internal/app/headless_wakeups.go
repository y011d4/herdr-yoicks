package app

// A headless orchestrator's wake-ups: each worker it prompts is watched through herdr's waits
// (agent.prompt's wait is edge, agent.wait level), and a change to done, idle or blocked comes
// back to it as a `[yoicks] <worker>: <from> → <to>` message; those, a schedule's and the to-do
// list's lines are queued, then written together.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/y011d4/herdr-yoicks/internal/activity"
	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/internal/todo"
	"github.com/y011d4/herdr-yoicks/internal/worker"
)

const (
	// herdr refuses a prompt at once; one it submitted (the text, then Enter 300 ms on) answers
	// agent_prompt_stalled when the agent shows no working or blocked within 5 s: only past
	// that is it known taken up
	deliveryWindow = 7 * time.Second
	wakeCoalesce   = 3 * time.Second
	// how long the end of a turn a worker took up on its own must hold before it is told
	resumeQuiet = 10 * time.Second
	// how often a worker after its end is looked at again (a turn may end between a look and
	// the wait after it)
	resumeRecheck = time.Minute
)

var (
	untilMoved   = []string{"working", "idle", "done"} // after blocked
	untilResumed = []string{"working", "blocked"}      // after its end (done → idle is only a look at its pane)
)

// hlWatch is a worker the orchestrator waits on (saved with its state, re-armed at start).
type hlWatch struct {
	Pane    string `json:"pane"`
	Name    string `json:"name"`
	Cwd     string `json:"cwd"`
	Status  string `json:"status"`           // the last one told (or seen at the send)
	Seq     int64  `json:"seq"`              // its state_change_seq then
	Startup bool   `json:"startup"`          // blocked at its start, its task not sent: wake when it's ready
	Unsent  bool   `json:"unsent,omitempty"` // followed on after that question with the task still unsent: its end says so
	cancel  context.CancelFunc
	seen    bool // its pane was in a state (a new worker's may not be yet)
	held    bool // quiet holds an end of a turn of its own: gone meanwhile, it ended after that end (r.mu)
	sent    bool // its text told delivered, its first status not told yet: gone meanwhile, it was in its turn (r.mu)
}

// agentState is agent.get/agent.wait's agent: status, state_change_seq, cwd.
func agentState(raw json.RawMessage) (status string, seq int64, cwd string) {
	a := model.AgentFromResult(raw)
	status, _ = a["agent_status"].(string)
	cwd, _ = a["cwd"].(string)
	return status, int64(num(a["state_change_seq"])), cwd
}

// deskSlashCommands is the slash commands a Desk may send an agent: the ones its rules name.
var deskSlashCommands = []string{"/exit"}

// deskText is text a Desk sends an agent (agent_prompt, agent_start's task), as it may go into the agent's input box:
// its control characters taken out (ESC, CR and the rest would act as keys there), its line breaks and tabs kept.
// Text that wouldn't reach the agent as a message is an error that says why, so the Desk can put it another way: a
// leading ! (Claude Code runs the line as a shell command) or a slash command but deskSlashCommands.
func deskText(text string) (string, error) {
	text = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) && r != '\n' && r != '\t' {
			return -1
		}
		return r
	}, text)
	switch t := strings.TrimSpace(text); {
	case strings.HasPrefix(t, "!"):
		return "", errors.New("refused: a text starting with ! would run as a shell command in the agent's terminal, not reach it as a message; start it with words (a command you want run goes in a sentence or a code block)")
	case strings.HasPrefix(t, "/") && !slices.Contains(deskSlashCommands, t):
		return "", fmt.Errorf("refused: a text starting with / is a slash command, and the only ones you may send an agent are %s; start a message with words (a path goes in a sentence)", strings.Join(deskSlashCommands, ", "))
	}
	return text, nil
}

// prompt sends a worker text and watches it: delivered once it works on it (the result says so,
// and delivered is true), not delivered (herdr's answer, or it never started on it), or not
// sent because it waits on a question in its pane (herdr refuses a prompt then: agent_not_ready
// while a startup question holds it, agent_blocked at a dialog, the folder-trust one included),
// with a wake-up once it is ready. epoch is the
// calling child's: that child replaced since, no watch is made. before (nil: nothing) runs
// ahead of each try at the send; gone is whether the agent wasn't there any more when it ended
// (it ended on the text, or before herdr took it).
func (r *headlessRunner) prompt(pane, name, text string, epoch int, before func()) (res *mcp.CallToolResult, delivered, gone bool) {
	text, err := deskText(text) // every text a Desk sends goes through here
	if err != nil {
		return textResult(err.Error(), true), false, false
	}
	if strings.TrimSpace(text) == "" { // nothing to send: no watch to wait on
		return textResult("text must be non-empty", true), false, false
	}
	deadline := r.clock.Now().Add(worker.ReadyTimeout)
	for {
		raw, err := r.rpc("agent.get", map[string]any{"target": pane})
		if err != nil {
			return textResult("not delivered to "+name+": "+err.Error(), true), false, worker.Gone(err)
		}
		if before != nil { // the agent is there: what it shows is what the text goes into
			before()
		}
		status, seq, cwd := agentState(raw)
		w := &hlWatch{Pane: pane, Name: name, Cwd: cwd, Status: status, Seq: seq}
		first := make(chan error, 1)
		if !r.watch(w, text, first, epoch) {
			return textResult("not delivered to "+name+": the orchestrator was restarted, stopped or cleared", true), false, false
		}
		err = <-first
		if err == nil {
			return textResult("delivered to "+name+": you are woken when it finishes or stops for an answer", false), true, false
		}
		r.unwatch(func(o *hlWatch) bool { return o == w })
		if err == worker.ErrEnded { // as /exit asks: no wake-up follows
			return textResult("delivered to "+name+": it is no longer running (it ended on it, or its pane closed)", false), true, true
		}
		if code := model.HerdrCode(err); code != "agent_not_ready" && code != "agent_blocked" || !r.clock.Now().Before(deadline) {
			return textResult("not delivered to "+name+": "+err.Error(), true), false, worker.Gone(err)
		}
		if raw, err := r.rpc("agent.get", map[string]any{"target": pane}); err == nil {
			if status, seq, cwd := agentState(raw); status == "blocked" {
				r.watch(&hlWatch{Pane: pane, Name: name, Cwd: cwd, Status: status, Seq: seq, Startup: true}, "", nil, epoch)
				return textResult("task not sent: "+name+" waits on a question in its pane (folder trust, a permission) that the user answers there; you are woken when it is ready", false), false, false
			}
		}
		<-r.clock.After(250 * time.Millisecond)
	}
}

// watch starts w's goroutine (text: first send it, reporting delivery on first) and keeps
// it among the watches (one per pane: a newer one replaces it); false (and nothing started)
// when the child epoch isn't the current one (a restart, Stop or Clear since).
func (r *headlessRunner) watch(w *hlWatch, text string, first chan<- error, epoch int) bool {
	ctx, cancel := context.WithCancel(context.Background())
	w.cancel = cancel
	r.mu.Lock()
	if r.epoch != epoch { // a call from a child since replaced (or a Stop or Clear meanwhile)
		r.mu.Unlock()
		cancel()
		return false
	}
	if old := r.watches[w.Pane]; old != nil {
		old.cancel()
	}
	r.watches[w.Pane] = w
	// it takes a saved one's place in this same save, so no later save brings that one back
	r.saved = slices.DeleteFunc(r.saved, func(s hlWatch) bool { return s.Pane == w.Pane })
	r.persist()
	r.mu.Unlock()
	go r.runWatch(ctx, w, text, first)
	return true
}

// watching is whether it watches pane (its worker).
func (r *headlessRunner) watching(pane string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	_, ok := r.watches[pane]
	return ok
}

// unwatch ends the watches match picks (closing their held connections); match runs with r.mu held.
func (r *headlessRunner) unwatch(match func(*hlWatch) bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	n := len(r.watches)
	for pane, w := range r.watches {
		if match(w) {
			w.cancel()
			delete(r.watches, pane)
		}
	}
	if len(r.watches) != n {
		r.persist()
	}
}

// dropGone ends the watches of panes gone from the state (the agent ended, the pane closed).
func (r *headlessRunner) dropGone(st *model.State) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, w := range r.watches {
		if st.Pane(w.Pane) != nil {
			w.seen = true
		} else if w.seen {
			r.gone(w)
		}
	}
}

// gone ends w, its worker gone (its pane closed, its agent no longer running); r.mu held. One gone in a turn or at a
// question (told working or blocked last, or its text told delivered since, and no end of its own held by quiet), whose
// end won't come, wakes the orchestrator as the send's own wait does, `<name>: no longer running`, once: the watch goes
// with it.
func (r *headlessRunner) gone(w *hlWatch) {
	if r.watches[w.Pane] != w {
		return
	}
	w.cancel()
	delete(r.watches, w.Pane)
	if (w.Status == "working" || w.Status == "blocked" || w.sent) && !w.held {
		r.wakes = append(r.wakes, "[yoicks] "+w.Name+": no longer running")
		r.scheduleWakes()
	}
	r.persist()
}

// runWatch follows one worker, telling each change: its end, and after it each turn it takes
// up on its own (a background task's event, the user in its pane), until the watch is ended
// (its pane gone, its worktree removed, a newer prompt, a Stop or Clear). With text, the send
// is herdr's edge wait; a stalled one gets Enter again (worker.TakeUp) and, taken up then, goes on
// with the level agent.wait and state_change_seq, compared with != (herdr's restart resets
// it), as a late-broken one and a re-arm do.
func (r *headlessRunner) runWatch(ctx context.Context, w *hlWatch, text string, first chan<- error) {
	defer r.recoverAt("a worker's watch")
	var reported sync.Once
	once := func(err error) { // the delivery, told once (first is buffered)
		reported.Do(func() {
			if err == nil {
				r.mu.Lock()
				w.sent = true
				r.mu.Unlock()
			}
			if first != nil {
				first <- err
			}
		})
	}
	defer once(context.Canceled) // ended before any answer
	until := worker.UntilSettled
	if text != "" {
		t := r.clock.AfterFunc(deliveryWindow, func() { once(nil) })
		raw, err := r.waitRPC(ctx, "agent.prompt", map[string]any{"target": w.Pane, "text": text, "wait": map[string]any{"until": worker.UntilSettled}})
		early := t.Stop()
		stalled := model.HerdrCode(err) == "agent_prompt_stalled"
		if stalled { // submitted, never taken up (its Enter dropped): Enter again
			raw, err = nil, worker.TakeUp(func(method string, params map[string]any) (json.RawMessage, error) {
				if method == "agent.wait" {
					return r.waitRPC(ctx, method, params)
				}
				if ctx.Err() != nil {
					return nil, ctx.Err()
				}
				return r.rpc(method, params)
			}, w.Pane)
		}
		if model.HerdrCode(err) == "agent_not_running" { // (only after the submission)
			err = worker.ErrEnded
		}
		switch {
		case stalled && ctx.Err() != nil: // the watch ended meanwhile: nothing known to tell or save
			return
		case err != nil && early:
			once(err) // herdr refused it, it never started on it, or it ended on it (prompt tells which)
			return
		case err == worker.ErrEnded || stalled && err != nil: // told delivered already: told now
			r.tell(w, w.Name+": "+err.Error(), w.Status, w.Seq, true)
			return
		}
		once(nil)
		if !r.tell(w, "", "working", w.Seq, false) { // delivered: from here it works
			return
		}
		if err == nil && raw != nil {
			if !r.settle(w, raw, &until) {
				return
			}
		} else if ctx.Err() != nil {
			return
		}
		// taken up after a stall, or a late failure: on with the level wait
	} else if w.Status == "done" || w.Status == "idle" { // re-armed after its end
		until = untilResumed
	}
	resumed := false // in a turn of its own: its end is told once it holds (quiet)
	for ctx.Err() == nil {
		if w.Startup {
			raw, err := r.waitRPC(ctx, "agent.wait", map[string]any{"target": w.Pane, "until": untilMoved})
			if err != nil {
				if !r.retryWatch(ctx, w, err) {
					return
				}
				continue
			}
			if status, _, _ := agentState(raw); status != "working" {
				if line := w.Name + ": ready, task not sent"; r.tell(w, line, w.Status, w.Seq, true) {
					r.noteStatus(w, status, line, true)
				}
				return
			}
			// answered, it works on (a question in the middle of a task of its own): followed from
			// here as any watch, so its next question or its end wakes the orchestrator too
			r.mu.Lock()
			w.Startup, w.Unsent = false, true
			r.mu.Unlock()
			until = untilMoved
			if !r.settle(w, raw, &until) {
				return
			}
			continue
		}
		params := map[string]any{"target": w.Pane, "until": until}
		if slices.Equal(until, untilResumed) { // a turn of its own that ended unseen (a restart, a broken wait)
			// ponytail: done only; ended and then looked at (idle) it passes for a look, untold
			raw, err := r.rpc("agent.get", map[string]any{"target": w.Pane})
			if err != nil {
				if !r.retryWatch(ctx, w, err) {
					return
				}
				continue
			}
			if status, seq, _ := agentState(raw); status == "done" && seq != w.Seq {
				if !r.tell(w, "", "working", w.Seq, false) { // its end, told next from working
					return
				}
				until, resumed = worker.UntilSettled, true
				params["until"] = until
			} else {
				params["timeout_ms"] = resumeRecheck.Milliseconds()
			}
		}
		raw, err := r.waitRPC(ctx, "agent.wait", params)
		if model.HerdrCode(err) == "timeout" { // (only the wait for a resume has one)
			continue
		}
		if err != nil {
			if !r.retryWatch(ctx, w, err) {
				return
			}
			continue
		}
		if slices.Equal(until, untilResumed) {
			resumed = true
		}
		status, seq, _ := agentState(raw)
		if seq == w.Seq && slices.Equal(until, worker.UntilSettled) { // the state already known: wait for it to move
			if status == "blocked" {
				until = untilMoved
				continue
			}
			// a quick worker may be done again before a level wait sees it working: look again after 8 s
			r.waitRPC(ctx, "agent.wait", map[string]any{"target": w.Pane, "until": []string{"working"}, "timeout_ms": 8000})
			select {
			case <-ctx.Done():
			case <-r.clock.After(500 * time.Millisecond):
			}
			continue
		}
		if resumed {
			if raw, err = r.quiet(ctx, w, raw); err != nil { // broken: looked at again
				if !r.retryWatch(ctx, w, err) {
					return
				}
				continue
			}
		}
		if !r.settle(w, raw, &until) {
			return
		}
	}
}

// quiet holds the end (or question) of a turn the worker took up on its own until it has
// stayed so for resumeQuiet; what it moves to meanwhile takes its place. So a worker flapping
// between done and working wakes the orchestrator once, as it settles. raw is what the wait
// answered; the result is the state to tell, or the error of a wait that broke.
func (r *headlessRunner) quiet(ctx context.Context, w *hlWatch, raw json.RawMessage) (json.RawMessage, error) {
	for {
		status, _, _ := agentState(raw)
		r.mu.Lock()
		w.held = status == "done" || status == "idle"
		r.mu.Unlock()
		if status == "working" {
			return raw, nil
		}
		next := untilResumed
		if status == "blocked" {
			next = untilMoved
		}
		moved, err := r.waitRPC(ctx, "agent.wait", map[string]any{"target": w.Pane, "until": next, "timeout_ms": resumeQuiet.Milliseconds()})
		if model.HerdrCode(err) == "timeout" { // it held
			return raw, nil
		}
		if err != nil {
			return nil, err
		}
		raw = moved
	}
}

// watchStep is what worker w's new status tells its orchestrator, and what to wait for next. Working (answered, or a
// turn of its own) tells nothing until its end. Blocked or ended is `<name>: <from> → <to>`; an end of a task of its own
// (w.Unsent: the orchestrator's not sent) says so. After an end it is followed on: a turn it takes up on its own is told
// too.
func watchStep(w *hlWatch, status string) (line string, until []string) {
	if status == "working" {
		return "", worker.UntilSettled
	}
	line, until = fmt.Sprintf("%s: %s → %s", w.Name, w.Status, status), untilResumed
	if status == "blocked" {
		until = untilMoved
	} else if w.Unsent {
		line += ", ready, task not sent"
	}
	return line, until
}

// settle tells a change the wait answered (watchStep); false once the watch is over (ended meanwhile).
func (r *headlessRunner) settle(w *hlWatch, raw json.RawMessage, until *[]string) bool {
	status, seq, _ := agentState(raw)
	line, next := watchStep(w, status) // w.Status is only ever changed here, in its own goroutine
	*until = next
	if line == "" {
		return r.tell(w, "", "working", seq, false)
	}
	if !r.tell(w, line, status, seq, false) {
		return false
	}
	r.noteStatus(w, status, line, status != "blocked" && w.Unsent)
	return true
}

// tell is a watch's change, in one save: line (when not "") queued as a wake-up, its status
// and seq, and (end) its removal. false when w is no watch any more (ended, replaced, or its
// orchestrator stopped or cleared): then it changes nothing.
func (r *headlessRunner) tell(w *hlWatch, line, status string, seq int64, end bool) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.watches[w.Pane] != w {
		return false
	}
	if line != "" {
		r.wakes = append(r.wakes, "[yoicks] "+line)
		r.scheduleWakes()
	}
	w.Status, w.Seq = status, seq
	w.sent = false
	if end {
		w.cancel()
		delete(r.watches, w.Pane)
	}
	r.persist()
	return true
}

// noteStatus notes on its Desk's activity log a change of worker w's to status, told it with line (unsent: its task never
// went).
func (r *headlessRunner) noteStatus(w *hlWatch, status, line string, unsent bool) {
	ev := activity.Event{Kind: "worker_status", Text: status, Agent: new(w.Name), Notice: new("[yoicks] " + line)}
	if unsent {
		ev.Detail = new("task not sent")
	}
	r.activity.Add(r.def.Name, ev)
}

// retryWatch: a broken wait is re-armed (herdr restarting, say) unless the watch ended or
// its agent is gone.
func (r *headlessRunner) retryWatch(ctx context.Context, w *hlWatch, err error) bool {
	if ctx.Err() != nil {
		return false
	}
	if code := model.HerdrCode(err); code == "not_found" || code == "agent_not_found" || code == "agent_not_running" {
		r.mu.Lock()
		r.gone(w)
		r.mu.Unlock()
		return false
	}
	select {
	case <-ctx.Done():
		return false
	case <-r.clock.After(time.Second):
		return true
	}
}

// rearm restarts the saved watches (after a bridge restart): level waits from the saved
// status and seq, so a change meanwhile wakes once and a replay of the same state doesn't.
// Each leaves the saved ones as it becomes a running one (watch), in the same save.
func (r *headlessRunner) rearm() {
	r.mu.Lock()
	saved, epoch := slices.Clone(r.saved), r.epoch // (r.op held: no Stop or Clear meanwhile)
	r.mu.Unlock()
	for i := range saved {
		r.watch(&saved[i], "", nil, epoch)
	}
}

// forgetWorkers ends what it follows of its workers, the watches (and the saved ones) and the
// queued wake-ups, and disowns its child; r.mu held, the caller saves.
func (r *headlessRunner) forgetWorkers() {
	r.disown()
	for _, w := range r.watches {
		w.cancel()
	}
	r.watches, r.saved, r.wakes = map[string]*hlWatch{}, nil, nil
}

// disown cuts off its child, about to be stopped for good: its bearer and epoch go (its calls are refused, and register
// nothing), and the queued wake-ups wait for the next one, with a new generation that a write of them on its way to it
// finds changed (it takes off only what it wrote, never a handover); r.mu held.
func (r *headlessRunner) disown() {
	r.gen++
	r.mcpBearer = ""
	r.epoch++
	if r.wakeTimer != nil {
		r.wakeTimer.Stop()
		r.wakeTimer = nil
	}
}

// queueSchedule queues a schedule's wake-up (internal/schedule: a whole message, each line [yoicks] …),
// or a to-do's line, while it is meant to run: a Desk stopped, or in error, gets none, not even at its
// next start (the schedule runs again then). false when it isn't. Once written, onWoke gets it.
func (r *headlessRunner) queueSchedule(block string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	if !r.wanted || r.model.Status == "error" {
		return false
	}
	r.wakes = append(r.wakes, block)
	r.scheduleWakes()
	r.persist()
	return true
}

// takesWakes is whether a wake-up queued now would go to it, as queueSchedule decides.
func (r *headlessRunner) takesWakes() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.wanted && r.model.Status != "error"
}

// hasWake is whether block is still queued: not written yet, nor dropped by a Stop or Clear.
func (r *headlessRunner) hasWake(block string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return slices.Contains(r.wakes, block)
}

// dropWake takes block out of the queue (its schedule was turned off or taken out): blanked, as a
// write on its way trims the queue by how many it took.
func (r *headlessRunner) dropWake(block string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if i := slices.Index(r.wakes, block); i >= 0 {
		r.wakes[i] = ""
		r.persist()
	}
}

// tickedOff wakes it with an item the user ticked off its to-do list, so it can take up what
// follows, or dismissed (not done and not needed: rules.md has it take no step from that, nor
// add it again); several within wakeCoalesce come in one message. A Desk the user stopped,
// or its crashes did (error), isn't told, not even at its next start: the user did it themselves,
// and the list it reads shows it gone. One between a crash and its restart (wanted, stopped for
// 2–30 s) is told once it is back, as a worker's wake-ups are: nobody stopped it.
func (r *headlessRunner) tickedOff(it model.TodoItem, dismissed bool) {
	how := "done"
	if dismissed {
		how = "dismissed"
	}
	line := "[yoicks] to-do " + how + " by the user: " + todo.Line(it, false)
	ev := todo.Event("todo_"+how, it, "")
	if r.queueSchedule(line) {
		ev.Notice = &line
	}
	r.activity.Add(r.def.Name, ev)
}

// wakeHold is whether due wake-ups wait behind a question (held: one open, p, or on its way): written, Claude Code
// would hold them unseen until its answer. They wait while it is on its way (written now, they would be behind it with
// none left here to put it off) or open less than deferAfter, looked at again each wakeCoalesce: answered, they go. Open
// that long, it is put off (putOff) as the Desk's Answer later does, so news never stands behind a question the user
// isn't at; not sooner, so someone answering is spared a turn that went on without them. A permission is never put off:
// they wait for the user, however long.
func wakeHold(held bool, p *hlPending, now time.Time) (wait, putOff bool) {
	if !held {
		return false, false
	}
	if p == nil || p.permission || now.Sub(p.at) < deferAfter {
		return true, false
	}
	return false, true
}

// wakeText is the one message queued wake-ups go in: theirs, a line each (a schedule's, its block), but the blanks
// dropWake leaves.
func wakeText(lines []string) string {
	return strings.Join(slices.DeleteFunc(slices.Clone(lines), func(l string) bool { return l == "" }), "\n")
}

// hlGiven is a message of wake-ups (lines) written to child, until its turn has ended; taken: Claude Code took it in, so the
// turn that runs is its (one that never says, before lifecycleSince: at once).
type hlGiven struct {
	id    string
	lines []string
	child *hlChild
	taken bool
}

// givenOver tells how it ended for the wake-ups c took in, its turn over (all: every one c was given, as it has ended): ok, it
// ended well or the user stopped it. r.mu held.
func (r *headlessRunner) givenOver(c *hlChild, ok, all bool) {
	r.given = slices.DeleteFunc(r.given, func(g *hlGiven) bool {
		over := g.child == c && (g.taken || all)
		if over {
			r.onWoke(g.id, g.lines) // the turn may end before the write has returned (scheduleWakes tells it again, to no effect)
			r.onWokeEnd(g.id, ok)
		}
		return over
	})
}

// scheduleWakes writes the queued wake-ups in wakeCoalesce, as one message (wakeText; a handover alone, before the rest), to
// the child of the moment, unless a question holds them (wakeHold); r.mu held. They stay queued (and saved) until a write succeeds, so a child
// down gets them once it (re)starts. The timer carries the generation: after a Stop or Clear (disown) it
// does nothing; once the bridge is shutting down, neither (they are written after its restart, rather than start a turn
// the shutdown would cut short).
func (r *headlessRunner) scheduleWakes() { r.wakeIn(wakeCoalesce) }

func (r *headlessRunner) wakeIn(d time.Duration) {
	if r.wakeTimer != nil || len(r.wakes) == 0 {
		return
	}
	gen := r.gen
	r.wakeTimer = r.clock.AfterFunc(d, func() {
		defer r.recoverAt("the wake-up")
		r.mu.Lock()
		if r.gen != gen || r.closed {
			r.mu.Unlock()
			return
		}
		if wait, putOff := wakeHold(r.child != nil && asking(r.pending, r.asks, ""), r.pending, r.clock.Now()); wait {
			r.wakeTimer = nil
			r.scheduleWakes()
			r.mu.Unlock()
			return
		} else if putOff {
			p := r.pending
			r.deferLocked(p)
			r.log("question %s deferred: %d wake-up line(s) waited behind it", p.id, len(r.wakes))
			defer r.onChange()
		}
		lines, c := slices.Clone(r.wakes), r.child
		if len(lines) > 0 && strings.HasPrefix(lines[0], handoverHead) {
			lines = lines[:1]
		}
		r.mu.Unlock()
		err := errors.New("no child")
		text, g := wakeText(lines), &hlGiven{id: newUUID(), lines: lines}
		switch {
		case c != nil && text != "":
			err = r.writeTo(c, text, nil, g)
		case len(lines) > 0 && text == "":
			err = nil // all of them taken back: nothing to write
		}
		r.mu.Lock()
		defer r.mu.Unlock()
		if r.gen != gen { // stopped or cleared meanwhile: that queue is gone, or a handover's
			if err == nil { // the old child got these: the handover says how its workers are, and a schedule goes again
				r.wakes = slices.DeleteFunc(r.wakes, func(l string) bool { return slices.Contains(lines, l) && !strings.HasPrefix(l, handoverHead) })
				r.onWoke(g.id, lines)
				r.persist()
			}
			return
		}
		r.wakeTimer = nil
		if err != nil {
			r.log("wake (%d line(s)) not sent yet: %s", len(lines), err)
			if r.child != nil { // a failed write to a live child: try again
				r.scheduleWakes()
			}
			return
		}
		r.log("wake: %d line(s)", len(lines))
		r.wakes = r.wakes[len(lines):] // the same generation: only appended to since
		r.onWoke(g.id, lines)          // under r.mu, so a schedule's look never finds its wake-up gone and unmarked
		r.persist()
		r.scheduleWakes() // ones queued meanwhile
	})
}
