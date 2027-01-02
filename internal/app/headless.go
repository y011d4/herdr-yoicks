package app

// Orchestrators (config orchestrators): the bridge runs each itself, as `claude -p` over
// stream-json, one headlessRunner per Desk. This file is the runner, its saved state and what the
// Desk asks of it (Start, ■, the model, /compact, Stop, Clear, Reload); its other parts are
// headless_child.go (the process), headless_stream.go (what its stream says, pure),
// headless_outbox.go (the user's messages), headless_questions.go (its questions),
// headless_wakeups.go (its workers' wake-ups) and headless_tools.go (its MCP server).

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"maps"
	"os"
	"runtime/debug"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/account"
	"github.com/y011d4/herdr-yoicks/internal/activity"
	"github.com/y011d4/herdr-yoicks/internal/desk"
	"github.com/y011d4/herdr-yoicks/internal/fsx"
	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/internal/schedule"
	"github.com/y011d4/herdr-yoicks/internal/todo"
	"github.com/y011d4/herdr-yoicks/internal/transcript"
	"github.com/y011d4/herdr-yoicks/internal/worker"
)

// clock is the time the runner's own timers run on: its restarts, the coalesced wake-ups, a
// prompt's delivery window, the waits between a watch's looks, the silence and the question
// checks. Not the deadlines on a real process or pipe (stopChild's signals, write deadlines):
// those stay on the real time. Tests give it a fakeherdr.FakeClock, moved on when they say.
type clock interface {
	Now() time.Time
	After(d time.Duration) <-chan time.Time
	AfterFunc(d time.Duration, f func()) interface{ Stop() bool }
}

type realClock struct{}

func (realClock) Now() time.Time                         { return time.Now() }
func (realClock) After(d time.Duration) <-chan time.Time { return time.After(d) }
func (realClock) AfterFunc(d time.Duration, f func()) interface{ Stop() bool } {
	return time.AfterFunc(d, f)
}

type headlessRunner struct {
	def   desk.OrchestratorDef
	rules string
	// herdr: requests, ones allowing git and an agent's start time, and waits (no deadline)
	rpc, slowRPC model.Rpc
	waitRPC      func(ctx context.Context, method string, params map[string]any) (json.RawMessage, error)
	profiles     map[string]desk.LaunchProfile // agent_start's
	fenced       func() []string               // agent_start's: where no worker starts (desk.Config.Fenced)
	todos        *todo.Store                   // the to-do lists: its todo tool writes its own
	purposes     *worker.PurposeStore          // what each worker is for: agent_start and agent_prompt set it
	activity     *activity.Log                 // its Desk's activity log: what it learns of is noted there
	past         deskPast                      // what was said on its Desk, for its search tool
	leftOpen     *sync.Map                     // the server's: panes the auto-close leaves (agent_start's first task)
	onChange     func()                        // its view changed
	pages        atomic.Int64                  // moves as its HTML pages change (pages.go)
	onAlert      func(kind, message string)    // a new warning: once per kind and session
	onStatus     func(from, to string)         // it went done or blocked
	// queued wake-ups just written to its child, as message id; then how the turn given it ended (givenOver). r.mu held
	onWoke    func(id string, written []string)
	onWokeEnd func(id string, ok bool)
	log       func(format string, a ...any)
	// its schedule tool: its Desk's schedules, read or changed (server.deskSchedules)
	schedules func(schedule.Change) (string, error)

	// its MCP server (headless_tools.go): its URL, its current child's bearer ("": none, r.mu); tools
	// false: approve only (a Desk with tools of its own; YOICKS_HEADLESS_NO_TOOLS, tests)
	mcpURL, mcpBearer string
	tools             bool

	// timings: their timers run on clock (the real one; a test's moves when the test says)
	clock         clock
	restartDelays []time.Duration // before each restart after a crash; one more crash in the window: error
	crashWindow   time.Duration
	interruptWait time.Duration
	silence       time.Duration
	lineHook      func([]byte) // tests: runs on each stdout line, in the reader
	approveHook   func()       // tests: runs as an approve call begins (before its question is made) and as it answers
	startedHook   func()       // tests: runs once the child has started, before spawn goes on
	extraArgs     []string     // tests: more argv (the claudelive test's --model haiku); never set in production
	extraEnv      []string     // tests: more env, after the allowlist (claudelive's fake API); never set in production

	op   sync.Mutex    // start, stop, clear: one at a time
	turn chan struct{} // held by the one that asks the user, in a Desk with tools of its own (approve)
	// those asking or waiting for turn, by tool_use id (mu); false: its call has ended (■, or Claude Code gave it up), so it asks nothing
	inTurn map[string]bool
	// user messages (read) and a model switch (write): no turn begins between SetModel's check that
	// none runs and Claude Code's answer
	gate sync.RWMutex

	mu           sync.Mutex
	sessionID    string
	wanted       bool
	interrupted  bool // the bridge stopped it mid-turn: tell it so when it resumes
	closed       bool // the bridge is shutting down
	child        *hlChild
	model        hlModel
	warnings     []model.HeadlessWarning
	alerted      map[string]bool // kinds notified this session
	crashes      []time.Time
	restartTimer interface{ Stop() bool }
	acks         map[string]chan string // control requests awaiting their answer, by request_id: its error ("" = none); closed at the child's end
	nRequest     int
	switches     map[string]string // set_model requests awaiting their answer: request_id → the model
	modelChoice  string            // chosen here, --model at each start; "" = none: --resume keeps the session's own
	lastEvent    time.Time
	pending      *hlPending              // the question waiting for the user
	deferred     []model.HeadlessPending // the ones put off: its turn went on, their answer comes as a message (Defer)
	answering    map[string]bool         // those of them whose answer is being written (answerDeferred)
	asks         map[string]bool         // its child's AskUserQuestion tool_use ids: did each reach approve?
	served       map[string]bool         // the tool_use ids of the tool calls that reached the bridge, until their result
	watches      map[string]*hlWatch     // by pane
	saved        []hlWatch               // the watches saved by an earlier bridge, re-armed at the first start
	topicsFrom   int64                   // its last Clear with no handover, or change of account (ms): no topic from before is handed over
	ranOn        string                  // the Claude account it last started on (account; "": not known)
	wakes        []string
	wakeTimer    interface{ Stop() bool }
	given        []*hlGiven
	gen          int // its wake-ups' generation: Stop and Clear begin a new one (disown)
	// its child's epoch: each start (a restart's too), Stop and Clear begin a new one; a call
	// or a question from another child registers nothing (watch, ask)
	epoch int
	// its own rules (local.md), by rev: as its child read them at its start, and as they are at the
	// last look (a start, a save from the Rules sheet, the minute's check); they differ once the file
	// changed under a running child, until its next start (Reload)
	rulesRead, rulesNow string
	// compacting itself (autoCompact): its threshold (tokens; 0 never), the completed turn it last tried at (-1: none),
	// since when its status is done or idle (or its child started), the timer that looks again once it has been for
	// autoCompactQuiet, and whether one of its workers worked at the last look
	autoCompactAt  int
	autoTried      int64
	idleSince      time.Time
	autoTimer      interface{ Stop() bool }
	workersWorking bool
	// the user's messages from their write until Claude Code is done with them, and those it never took in, in
	// the order sent: the chat shows them before the transcript does (HeadlessView.Outbox)
	outbox []*hlOutgoing
}

// headlessState is the persisted part (its Desk's state/session.json).
type headlessState struct {
	SessionID   string    `json:"sessionId"`
	Wanted      bool      `json:"wanted"`
	Interrupted bool      `json:"interrupted,omitempty"`
	Watches     []hlWatch `json:"watches,omitempty"`
	Wakes       []string  `json:"wakes,omitempty"` // wake-ups not written to it yet
	// the questions put off, which the user may still answer: its session knows them, so they go with it (Clear)
	Deferred []model.HeadlessPending `json:"deferred,omitempty"`
	// its completed turns so far, kept across bridge restarts: a phone's seen-done record is
	// keyed on it, so a count starting over would pass a new completion off as one seen
	CompletionSeq int64  `json:"completionSeq,omitempty"`
	Model         string `json:"model,omitempty"` // its model (SetModel); "" = none chosen
	// the usage Claude Code last reported, so the Desk shows it again from a bridge's start: a
	// rate_limit_event comes only once a limit's figure changes, or at a child's first answer
	Usage *model.HeadlessUsage `json:"usage,omitempty"`
	// the user's messages its children never took in, until resent or dismissed: not lost to a restart
	Undelivered []hlUndelivered `json:"undelivered,omitempty"`
	// what its session's compactions did to its context: the chat's dividers say it again from a bridge's start
	Compactions []model.HeadlessCompaction `json:"compactions,omitempty"`
	TopicsFrom  int64                      `json:"topicsFrom,omitempty"`
	Account     string                     `json:"account,omitempty"` // ranOn
}

func newUUID() string {
	b := make([]byte, 16)
	rand.Read(b)
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:])
}

// newHeadlessRunner is def's runner; the server fills in its herdr calls, profiles and
// callbacks, the MCP host its server.
func newHeadlessRunner(def desk.OrchestratorDef, rules string) *headlessRunner {
	r := &headlessRunner{def: def, rules: rules,
		onChange: func() {}, onAlert: func(string, string) {}, onStatus: func(string, string) {},
		onWoke: func(string, []string) {}, onWokeEnd: func(string, bool) {},
		fenced: func() []string { return nil },
		log:    func(f string, a ...any) { logf("[headless "+def.Name+"] "+f, a...) },
		tools:  os.Getenv("YOICKS_HEADLESS_NO_TOOLS") != "1" && len(def.Tools) == 0,
		turn:   make(chan struct{}, 1), inTurn: map[string]bool{},
		clock:         realClock{},
		restartDelays: []time.Duration{2 * time.Second, 10 * time.Second, 30 * time.Second},
		crashWindow:   10 * time.Minute, interruptWait: 2 * time.Second, silence: 3 * time.Minute,
		alerted: map[string]bool{}, acks: map[string]chan string{}, switches: map[string]string{}, asks: map[string]bool{}, served: map[string]bool{}, answering: map[string]bool{},
		watches: map[string]*hlWatch{}, autoCompactAt: def.AutoCompact, autoTried: -1}
	r.model.Status = "stopped"
	var saved headlessState
	if b, err := os.ReadFile(def.StateFile("session.json")); err == nil && json.Unmarshal(b, &saved) == nil && (saved.SessionID == "" || transcript.IsSessionID(saved.SessionID)) {
		r.sessionID, r.wanted, r.interrupted, r.saved, r.wakes = saved.SessionID, saved.Wanted, saved.Interrupted, saved.Watches, saved.Wakes
		r.deferred, r.topicsFrom, r.ranOn = saved.Deferred, saved.TopicsFrom, saved.Account
		r.model.CompletionSeq, r.model.Usage, r.model.Compactions = saved.CompletionSeq, saved.Usage, saved.Compactions
		r.outbox = outboxFrom(saved.Undelivered)
		if modelRe.MatchString(saved.Model) {
			r.modelChoice = saved.Model
		}
	}
	if kind, msg := r.def.Refused(); msg != "" {
		r.model.Status = "error"
		r.warnings = []model.HeadlessWarning{{Kind: kind, Message: msg, Since: model.NowMs(), Actions: actionsFor(kind)}}
	}
	return r
}

// view is its state for clients, and whether its child runs.
func (r *headlessRunner) view() (model.HeadlessView, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	v := model.HeadlessView{Status: r.model.Status, CompletionSeq: r.model.CompletionSeq, Warnings: slices.Clone(r.warnings),
		Model: r.modelChoice, ActiveModel: r.model.active, Models: slices.Clone(r.model.models)}
	if v.Status == "failed" { // (hlModel.Status)
		v.Status = "error"
	}
	if v.Models == nil {
		v.Models = []model.HeadlessModel{}
	}
	if v.Warnings == nil {
		v.Warnings = []model.HeadlessWarning{}
	}
	if u := r.model.Usage; u != nil {
		c := *u
		// a limit whose window has reset since: its figure is the old window's (a saved one, say)
		now := r.clock.Now().UnixMilli()
		past := func(w *model.UsageWindow) bool { return w != nil && w.ResetsAt != 0 && w.ResetsAt <= now }
		for _, w := range []**model.UsageWindow{&c.FiveHour, &c.SevenDay} {
			if past(*w) {
				*w = nil
			}
		}
		c.Scoped = slices.DeleteFunc(slices.Clone(c.Scoped), func(w model.ScopedWindow) bool { return past(&w.UsageWindow) })
		v.Usage = &c
	}
	if p := r.pending; p != nil {
		v.Pending = &model.HeadlessPending{ID: p.id, Questions: p.questions, Permission: p.permission}
	}
	v.Deferred = append([]model.HeadlessPending{}, r.deferred...)
	v.Compactions = append([]model.HeadlessCompaction{}, r.model.Compactions...)
	if c := r.model.compact; c != nil {
		cc := *c
		v.Compact = &cc
	}
	v.RulesStale = r.child != nil && r.rulesNow != r.rulesRead
	if r.child != nil {
		for _, l := range r.wakes {
			if l != "" { // (a blank: dropWake's)
				v.Queued++
			}
		}
	}
	v.Outbox = []model.HeadlessOutgoing{}
	for _, o := range r.outbox {
		v.Outbox = append(v.Outbox, o.HeadlessOutgoing)
	}
	return v, r.child != nil
}

func (r *headlessRunner) session() string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.sessionID
}

// account is the Claude account its child runs under (its env's, never direnv's).
func (r *headlessRunner) account() string {
	return account.ForConfigDir(r.def.Env["CLAUDE_CONFIG_DIR"], "")
}

// transcriptFile is its session's transcript in its account's projects ("" when there is none
// yet: Claude Code writes it at the session's first message).
func (r *headlessRunner) transcriptFile() string {
	sid := r.session()
	if sid == "" {
		return ""
	}
	return transcript.Resolve(sid, r.def.Dir, []string{account.ForConfigDir(r.def.Env["CLAUDE_CONFIG_DIR"], "")})
}

func (r *headlessRunner) wantsToRun() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.wanted && r.model.Status != "error"
}

// persist writes the saved state; r.mu held. Best-effort, like the pane profile store.
func (r *headlessRunner) persist() {
	var watches []hlWatch
	for _, w := range r.watches {
		watches = append(watches, *w)
	}
	for _, w := range r.saved { // not re-armed yet
		if r.watches[w.Pane] == nil {
			watches = append(watches, w)
		}
	}
	slices.SortFunc(watches, func(a, b hlWatch) int { return strings.Compare(a.Pane, b.Pane) })
	b, _ := json.Marshal(headlessState{r.sessionID, r.wanted, r.interrupted, watches, r.wakes, r.deferred, r.model.CompletionSeq, r.modelChoice, r.model.Usage, savedOutbox(r.outbox), r.model.Compactions, r.topicsFrom, r.ranOn})
	fsx.WriteIn(r.def.StateFile("session.json"), b)
}

// warn adds (or renews) a warning; r.mu held. The returned func, called with r.mu released,
// sends the alert when this kind is new this session.
func (r *headlessRunner) warn(kind, message string) func() {
	r.log("warning %s: %s", kind, message)
	w := model.HeadlessWarning{Kind: kind, Message: message, Since: model.NowMs(), Actions: actionsFor(kind)}
	if i := slices.IndexFunc(r.warnings, func(o model.HeadlessWarning) bool { return o.Kind == kind }); i >= 0 {
		w.Since = r.warnings[i].Since
		r.warnings[i] = w
	} else {
		r.warnings = append(r.warnings, w)
	}
	if r.alerted[kind] {
		return func() {}
	}
	r.alerted[kind] = true
	return func() { r.onAlert(kind, message) }
}

// setClaudeCheck takes the last claude check (the bridge's minute tick): see syncCheckLocked.
func (r *headlessRunner) setClaudeCheck(c *model.ClaudeCheck) {
	r.mu.Lock()
	r.model.check = c
	changed := r.syncCheckLocked()
	r.mu.Unlock()
	if changed {
		r.onChange()
	}
}

// setWorkerVersions puts message (workerVersionWarning's) as its worker_version warning, or takes that away (""): shown on
// the Desk, never alerted, as it stands for as long as those workers run, across the bridge's restarts.
func (r *headlessRunner) setWorkerVersions(message string) {
	r.mu.Lock()
	i := slices.IndexFunc(r.warnings, func(w model.HeadlessWarning) bool { return w.Kind == "worker_version" })
	changed := true
	switch {
	case i >= 0 && message == "":
		r.warnings = slices.Delete(r.warnings, i, i+1)
	case i >= 0 && r.warnings[i].Message != message:
		r.warnings[i].Message = message
	case i < 0 && message != "":
		r.warnings = append(r.warnings, model.HeadlessWarning{Kind: "worker_version", Message: message, Since: model.NowMs(), Actions: actionsFor("worker_version")})
	default:
		changed = false
	}
	r.mu.Unlock()
	if changed {
		r.log("worker versions: %s", model.FirstNonEmpty(message, "all supported"))
		r.onChange()
	}
}

// syncCheckLocked keeps the warnings in line with the last claude check: a canary warning while
// it is a failed one (alerted by the bridge, once for all orchestrators), and a version warning
// telling it; r.mu held. Whether they changed.
func (r *headlessRunner) syncCheckLocked() bool {
	c, changed := r.model.check, false
	i := slices.IndexFunc(r.warnings, func(w model.HeadlessWarning) bool { return w.Kind == "canary" })
	if c != nil && !c.OK {
		msg := "the last Claude Code check " + describeCheck(c) + ": the Desks may not work until a check passes"
		if changed = i < 0 || r.warnings[i].Message != msg; changed {
			r.warn("canary", msg)
		}
	} else if changed = i >= 0; changed {
		r.warnings = slices.Delete(r.warnings, i, i+1)
	}
	if i := slices.IndexFunc(r.warnings, func(w model.HeadlessWarning) bool { return w.Kind == "version" }); i >= 0 {
		if msg := versionWarning(r.model.version, c); msg == "" { // supported now (an updated claude restarted): stale
			r.warnings, changed = slices.Delete(r.warnings, i, i+1), true
		} else if r.warnings[i].Message != msg {
			r.warnings[i].Message, changed = msg, true
		}
	}
	return changed
}

// fail makes it an error with a warning, and returns err.
func (r *headlessRunner) fail(kind string, err *model.LifecycleError) error {
	r.mu.Lock()
	r.model.Status = "error"
	alert := r.warn(kind, err.Message)
	r.mu.Unlock()
	alert()
	r.onChange()
	return err
}

// recoverAt ends a panic in one of the runner's own goroutines: that orchestrator is an
// error and its child stops; the bridge goes on.
func (r *headlessRunner) recoverAt(where string) {
	p := recover()
	if p == nil {
		return
	}
	r.log("panic in %s: %v\n%s", where, p, debug.Stack())
	r.mu.Lock()
	c := r.child
	if c != nil {
		c.expected, c.failed = true, true
	}
	r.model.Status = "error"
	alert := r.warn("panic", fmt.Sprintf("internal error in %s: %v; stopped", where, p))
	r.mu.Unlock()
	if c != nil {
		syscall.Kill(-c.cmd.Process.Pid, syscall.SIGKILL)
	}
	alert()
	r.onChange()
}

// statusChanged tells the notifications of a change to done or blocked.
func (r *headlessRunner) statusChanged(from, to string) {
	if from != to && (to == "done" || to == "blocked") {
		r.onStatus(from, to)
	}
}

func (r *headlessRunner) running() (*hlChild, error) {
	if c := r.child; c != nil {
		return c, nil
	}
	return nil, &model.LifecycleError{Status: 409, Code: "not_running", Message: "orchestrator " + r.def.Name + " isn't running"}
}

// Start starts it (Desk's Start, or the bridge's own start of one that was running):
// resuming its session when it has one.
func (r *headlessRunner) Start() error {
	r.op.Lock()
	defer r.op.Unlock()
	r.mu.Lock()
	if r.child != nil {
		r.mu.Unlock()
		return &model.LifecycleError{Status: 409, Code: "already_running", Message: "orchestrator " + r.def.Name + " already runs"}
	}
	r.resetLocked()
	resume := r.sessionID != ""
	r.mu.Unlock()
	return r.start(resume)
}

// resetLocked forgets the last run's warnings and crashes (a person asked for a start); r.mu held.
func (r *headlessRunner) resetLocked() {
	if r.restartTimer != nil {
		r.restartTimer.Stop()
		r.restartTimer = nil
	}
	// the session's warnings go; the workers' versions are none of its own (and the next minute would bring them back)
	r.warnings = slices.DeleteFunc(r.warnings, func(w model.HeadlessWarning) bool { return w.Kind != "worker_version" })
	r.crashes = nil
	r.syncCheckLocked() // the last claude check's warning stands across a start
	if r.model.Status == "error" {
		r.model.Status = "stopped"
	}
}

// Interrupt stops the turn (the Agent SDK's interrupt). Unanswered within r.interruptWait,
// the child is restarted with --resume. It gives back the user's last message when no turn has ended
// since it was sent (nil otherwise): the one that began the turn it stops, or one written into it (a
// question's Chat about this), for the composer of whoever interrupted, who most often has just sent it
// by mistake or with a typo. Once: Claude Code keeps a message whose turn has begun in the session, interrupted;
// one that waits its turn leaves the queue first (cancel), and never reaches it.
//
// The composer's Escape (unanswered) stops no turn that has answered (hlModel.answered), nor the one that runs before a
// message that waits; a waiting post's Take back (id) stops none, and takes back that message alone.
func (r *headlessRunner) Interrupt(id string, unanswered bool) (*model.SentMessage, error) {
	r.mu.Lock()
	c, err := r.running()
	o := r.lastSent(c, id)
	cancelled := false
	if o != nil && o.State == "queued" && c.lifecycle {
		cancelled = r.cancel(c, o)
		c, err = r.running()
	}
	if cancelled && (id != "" || unanswered || err != nil) { // (its child ended meanwhile: no turn to stop)
		r.mu.Unlock()
		return &o.msg, nil
	}
	if err == nil && (id != "" || unanswered && (o == nil || o.State == "queued" || r.model.answered)) {
		r.mu.Unlock()
		return nil, nil
	}
	r.nRequest++
	id = fmt.Sprintf("yoicks-interrupt-%d", r.nRequest)
	acked := make(chan string, 1)
	var back *model.SentMessage
	if err == nil {
		r.acks[id] = acked
		r.denyPending("interrupted") // an approve call ends with its cancellation; a stdio request with this
		// its questions on their way never come either: none is warned of, nor holds a message, and the warning goes
		clear(r.asks)
		for id := range r.inTurn {
			r.inTurn[id] = false
		}
		r.warnings = slices.DeleteFunc(r.warnings, func(w model.HeadlessWarning) bool { return w.Kind == "question_route" })
		if o != nil && (cancelled || !o.given && !o.over) {
			o.given, back = true, &o.msg // in the composer again: not undelivered, whatever comes of it
		}
	}
	r.mu.Unlock()
	if err != nil {
		return nil, err
	}
	c.write(map[string]any{"type": "control_request", "request_id": id, "request": map[string]any{"subtype": "interrupt"}})
	select {
	case <-acked:
		r.log("interrupt answered")
		return back, nil
	case <-r.clock.After(r.interruptWait):
	}
	r.op.Lock()
	defer r.op.Unlock()
	r.mu.Lock()
	delete(r.acks, id)
	alert := r.warn("interrupt", fmt.Sprintf("the interrupt got no answer within %s; restarted with --resume", r.interruptWait))
	same := r.child == c
	r.givenOver(c, true, false) // the user stopped it, not its child's end
	r.mu.Unlock()
	alert()
	if !same {
		return back, nil
	}
	r.stopChild(c)
	return back, r.start(true)
}

// SetModel sets the model it runs on: one of the models its child listed. A running child switches in place (Claude Code's set_model, which applies from the
// next turn), never mid-turn: refused while one runs; the choice is kept once Claude Code says yes,
// however late (onLine). A stopped one starts on it. Kept across restarts and Clear (--model at
// each start).
func (r *headlessRunner) SetModel(value string) error {
	r.op.Lock() // a start in progress has its child before this goes on
	opHeld := true
	defer func() {
		if opHeld {
			r.op.Unlock()
		}
	}()
	r.mu.Lock()
	pending := len(r.switches) > 0 // one waits for its answer, holding the gate: this would wait holding op
	r.mu.Unlock()
	if pending {
		return &model.LifecycleError{Status: 409, Code: "model_pending", Message: "a model change is still waiting for Claude Code's answer"}
	}
	r.gate.Lock()
	defer r.gate.Unlock()
	r.mu.Lock()
	if !slices.ContainsFunc(r.model.models, func(m model.HeadlessModel) bool { return m.Value == value }) {
		r.mu.Unlock()
		return &model.LifecycleError{Status: 400, Code: "invalid_params", Message: fmt.Sprintf("%q isn't one of the models Claude Code offers here", value)}
	}
	c := r.child
	if c == nil {
		r.chooseModel(value)
		r.model.active = "" // the next child says what it runs on
		r.mu.Unlock()
		r.onChange()
		return nil
	}
	if r.model.Status == "working" || r.model.Status == "blocked" {
		r.mu.Unlock()
		return &model.LifecycleError{Status: 409, Code: "busy", Message: "it is working: change the model once its turn has ended"}
	}
	r.nRequest++
	id := fmt.Sprintf("yoicks-model-%d", r.nRequest)
	acked := make(chan string, 1)
	r.acks[id], r.switches[id] = acked, value
	r.mu.Unlock()
	req := map[string]any{"subtype": "set_model", "model": value}
	failed := func(msg string) error {
		return &model.LifecycleError{Status: 502, Code: "model_failed", Message: "could not switch the model: " + msg}
	}
	if err := c.write(map[string]any{"type": "control_request", "request_id": id, "request": req}); err != nil {
		r.mu.Lock()
		delete(r.acks, id)
		delete(r.switches, id)
		r.mu.Unlock()
		return failed(err.Error())
	}
	r.op.Unlock() // Stop, Clear, ■ needn't wait for the answer: the child's end ends the wait
	opHeld = false
	select {
	case e, ok := <-acked:
		if !ok {
			return failed("it ended before Claude Code answered")
		} else if e != "" {
			return failed("Claude Code refused it: " + e)
		}
		return nil
	case <-r.clock.After(10 * time.Second):
		return &model.LifecycleError{Status: 504, Code: "model_pending", Message: "Claude Code hasn't answered within 10s: the Desk shows the new model once it does"}
	}
}

// chooseModel keeps value as its model; r.mu held.
func (r *headlessRunner) chooseModel(value string) {
	r.modelChoice = value
	r.persist()
	r.log("model %s", value)
}

// maxCompactFocus is how long Compact's instructions may be (bytes).
const maxCompactFocus = 2000

// Compact compacts its conversation in place (Claude Code's /compact; focus, if any, its
// instructions, on one line), keeping the session: only between turns, refused while one runs or a
// question waits, so it never queues behind one. The stream tells how it goes (hlModel's compact)
// and the context it leaves; no completion is counted.
func (r *headlessRunner) Compact(focus string) error { return r.compact(focus, false) }

// compact is Compact, the user's (auto false) or its own (autoCompact): the stream marks the compaction an auto one made.
func (r *headlessRunner) compact(focus string, auto bool) error {
	focus = strings.Join(strings.Fields(focus), " ")
	if len(focus) > maxCompactFocus {
		return &model.LifecycleError{Status: 400, Code: "invalid_params", Message: fmt.Sprintf("focus is over %d bytes", maxCompactFocus)}
	}
	r.gate.Lock() // no message goes out between the check and the write
	defer r.gate.Unlock()
	r.mu.Lock()
	c, err := r.running()
	if err == nil && (r.model.Status == "working" || r.model.Status == "blocked" || r.pending != nil) { // a question comes mid-turn
		err = &model.LifecycleError{Status: 409, Code: "busy", Message: "it is working: compact once its turn has ended"}
	}
	// its own, looked at before the gate: still so now (a worker started, a wake-up queued, a turn ended, the threshold
	// changed, a Reload's new child not quiet yet meanwhile)
	if err == nil && auto && (r.workersWorking || r.queued() > 0 || r.autoTried != r.model.CompletionSeq ||
		r.autoCompactAt <= 0 || r.model.ctxTokens < float64(r.autoCompactAt) || r.clock.Now().Sub(r.idleSince) < autoCompactQuiet) {
		err = errNoLongerDue
	}
	if err == nil {
		r.model.autoNext = auto // before the write: its boundary may be read before the write returns
	}
	r.mu.Unlock()
	if err == nil {
		err = r.writeGated(c, strings.TrimSpace("/compact "+focus), nil, nil)
		if err != nil {
			r.mu.Lock()
			r.model.autoNext = false
			r.mu.Unlock()
		}
	}
	if err != nil {
		return err
	}
	r.log("compact")
	return nil
}

// errNoLongerDue refuses a compaction of its own that autoCompact let through but that, once it had the write gate, was no
// longer due (its turn's try is given back, as for any refusal).
var errNoLongerDue = &model.LifecycleError{Status: 409, Code: "busy", Message: "no longer due"}

// autoCompactQuiet is how long a Desk stays between turns before it compacts itself: a message queued behind a turn
// starts its own right as that one ends, and the user, reading its answer, may well write again within it.
const autoCompactQuiet = time.Minute

// autoCompactFocus is what the summary of a compaction it makes itself keeps (Compact's focus: one line, at most
// maxCompactFocus): what the Desk goes on from, in a few lines, as its next wake-up may come any time.
const autoCompactFocus = "Keep, in brief, only what you need to go on orchestrating: each worker in flight (its name, its task, " +
	"its worktree and branch) and what you wait on from it; each open PR (number, state) and the to-do items tied to it; " +
	"the decisions and questions still waiting on the user; the topic slugs in use, a line each, with its parent; the deploy rules and " +
	"anything the user asked you to keep. Drop finished work, tool output and what you can read again (overview, the to-do list)."

// autoLook is what autoCompactDue weighs, read under r.mu.
type autoLook struct {
	at         int           // its threshold, tokens (0: never)
	tokens     float64       // its context at its last turn's end (0 once compacted, until its next turn)
	status     string        // its status
	quiet      time.Duration // since its status became done, idle or failed
	compacting bool          // a compaction runs
	asking     bool          // a question of its own is open, or on its way
	queued     int           // wake-ups not written yet, and the user's messages Claude Code hasn't taken in, or never did
	tried      bool          // it compacted itself, or tried to, since its last completed turn
	working    bool          // one of its workers is working
}

// autoCompactDue is whether a Desk compacts itself now (its context past its threshold, between turns, nothing waiting
// for it or of it, none of its workers working), and when it would but for quiet, how long until it may.
func autoCompactDue(l autoLook) (due bool, wait time.Duration) {
	switch {
	case l.at <= 0 || l.tokens < float64(l.at) || l.tried:
		return false, 0
	case l.status != "done" && l.status != "idle" && l.status != "failed" || l.compacting || l.asking || l.queued > 0 || l.working:
		return false, 0
	case l.quiet < autoCompactQuiet:
		return false, autoCompactQuiet - l.quiet
	}
	return true, 0
}

// autoCompact compacts its conversation itself (autoCompactFocus) as autoCompactDue says; working: one of its workers is
// working. The server calls it at each change of the State (its own stream's lines, a worker's status, a question
// answered…), so one not due waits for the next; one held only for quiet is looked at again once it has had it (a
// timer). Once per completed turn: a failed one is tried again after the next.
func (r *headlessRunner) autoCompact(working bool) {
	r.mu.Lock()
	r.workersWorking = working
	l := autoLook{at: r.autoCompactAt, tokens: r.model.ctxTokens, status: r.model.Status, quiet: r.clock.Now().Sub(r.idleSince),
		compacting: r.model.compact != nil && r.model.compact.State == "running", asking: asking(r.pending, r.asks, ""),
		queued: r.queued(), tried: r.autoTried == r.model.CompletionSeq, working: working}
	due, wait := autoCompactDue(l)
	due = due && r.child != nil && !r.closed
	if wait > 0 && r.autoTimer == nil && r.child != nil {
		r.autoTimer = r.clock.AfterFunc(wait, func() {
			r.mu.Lock()
			r.autoTimer = nil
			r.mu.Unlock()
			r.onChange() // the State again: this look with it
		})
	}
	seq := r.model.CompletionSeq
	if due {
		r.autoTried = seq
	}
	r.mu.Unlock()
	if !due {
		return
	}
	go func() {
		defer r.recoverAt("its compaction")
		if err := r.compact(autoCompactFocus, true); err != nil {
			r.log("auto-compact at %.0f tokens: not written (%s)", l.tokens, err)
			r.mu.Lock()
			if r.autoTried == seq { // nothing written: once due again, it tries again (a look, never a loop)
				r.autoTried = -1
			}
			r.mu.Unlock()
			return
		}
		r.log("auto-compact: its context %.0f tokens, past %d", l.tokens, l.at)
		r.activity.Add(r.def.Name, activity.Event{Kind: "auto_compact", Text: fmt.Sprintf("%.0f tokens", l.tokens), Detail: new(fmt.Sprintf("past %d", l.at))})
	}()
}

// queued is its wake-ups not written yet and the user's messages Claude Code hasn't taken in, or never did (r.mu held).
func (r *headlessRunner) queued() int {
	n := len(r.wakes)
	for _, o := range r.outbox {
		if o.State != "taken" {
			n++
		}
	}
	return n
}

// setAutoCompact takes its threshold as its Desk's files have it now (the minute's look, a save from the app).
func (r *headlessRunner) setAutoCompact(at int) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.autoCompactAt = at
}

// watched is the panes of the workers it watches.
func (r *headlessRunner) watched() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return slices.Collect(maps.Keys(r.watches))
}

// Stop ends it until the next Start.
func (r *headlessRunner) Stop() error {
	r.op.Lock()
	defer r.op.Unlock()
	r.mu.Lock()
	if r.restartTimer != nil {
		r.restartTimer.Stop()
		r.restartTimer = nil
	}
	r.wanted = false
	r.forgetWorkers()
	r.persist()
	c := r.child
	r.mu.Unlock()
	if c != nil {
		r.stopChild(c)
	}
	r.mu.Lock()
	if r.model.Status != "error" {
		r.model.Status = "stopped"
	}
	r.mu.Unlock()
	r.log("stopped")
	r.onChange()
	return nil
}

// Clear starts it again in a fresh session: one that knows nothing of the old one, nor hears of its workers again; or, with
// handover, one told in its first message what they and its topics were (handOver), which their news still wakes.
func (r *headlessRunner) Clear(handover bool) error {
	r.op.Lock()
	defer r.op.Unlock()
	r.mu.Lock()
	c := r.child
	if handover {
		r.disown()
	} else {
		r.forgetWorkers() // the fresh session knows none of them
	}
	r.mu.Unlock()
	if c != nil {
		r.stopChild(c)
	}
	r.mu.Lock()
	r.resetLocked()
	r.sessionID, r.interrupted = "", false // saved now: a refused start leaves a fresh session to come
	r.deferred = nil                       // the questions the old session put off: the fresh one never asked them
	r.alerted = map[string]bool{}
	// the account's limits stay (its next rate_limit_event may be a while); the old session's context goes
	var limits *model.HeadlessUsage
	if u := r.model.Usage; u != nil && u.At != 0 {
		limits = &model.HeadlessUsage{FiveHour: u.FiveHour, SevenDay: u.SevenDay, Scoped: u.Scoped, At: u.At}
	}
	r.model = hlModel{Status: r.model.Status, CompletionSeq: r.model.CompletionSeq, check: r.model.check, models: r.model.models, Usage: limits}
	if handover {
		r.handOver()
	} else {
		r.topicsFrom = model.NowMs()
	}
	r.persist()
	r.mu.Unlock()
	return r.start(false)
}

// reloadQuiet is how long its child must have said nothing before a Reload ends it: a message
// queued behind a turn starts its own turn right as that one ends, and for that instant the
// status reads done. A Reload asked for sooner waits the rest of it out, then looks again.
// ponytail: a Claude Code that took longer than this between a turn's result and the next one's
// init would lose that queued message to a Reload asked for in between; telling for sure needs a
// mark from Claude Code of what it still holds, which the stream doesn't give.
const reloadQuiet = 500 * time.Millisecond

// Reload starts its child again on the same session (--resume; one with no message yet begins
// again under its id), so it reads its rules as they are now (Claude Code reads CLAUDE.md and what
// it imports, local.md among them, at a start; a resumed session too: checked live on 2.1.322). As
// a crash's restart, and unlike Stop and Start, its conversation and what it follows of its workers
// go on. Only between turns.
func (r *headlessRunner) Reload() error {
	r.op.Lock()
	defer r.op.Unlock()
	// its child between turns (r.mu held)
	idle := func() (*hlChild, error) {
		c, err := r.running()
		if err == nil && (r.model.Status == "working" || r.model.Status == "blocked" || r.pending != nil) {
			err = &model.LifecycleError{Status: 409, Code: "busy", Message: "it is working: reload its rules once its turn has ended"}
		}
		return c, err
	}
	r.mu.Lock()
	_, err := idle()
	wait := reloadQuiet - r.clock.Now().Sub(r.lastEvent)
	r.mu.Unlock()
	if err != nil {
		return err
	}
	if wait > 0 { // asked for right as a turn ended (a tap is rarely that fast; a script is)
		<-r.clock.After(wait)
	}
	r.gate.Lock() // no message goes out between the check and its end: it would go to the child that ends
	r.mu.Lock()
	c, err := idle()
	if err == nil && r.clock.Now().Sub(r.lastEvent) < reloadQuiet {
		err = &model.LifecycleError{Status: 409, Code: "busy", Message: "its turn has only just ended: reload its rules in a moment"}
	}
	r.mu.Unlock()
	if err == nil {
		r.stopChild(c)
	}
	r.gate.Unlock()
	if err != nil {
		return err
	}
	r.log("reloading its rules")
	return r.start(true)
}

// noteRules looks at its own rules (local.md) again: view tells when they aren't the ones its
// child read.
func (r *headlessRunner) noteRules() {
	rev := desk.RulesRev(r.def)
	r.mu.Lock()
	r.rulesNow = rev
	r.mu.Unlock()
}

// Shutdown ends the child for the bridge's exit (it resumes at the next bridge start). It
// doesn't wait for a start in progress: that one stops its child itself.
func (r *headlessRunner) Shutdown() {
	r.mu.Lock()
	r.closed = true
	if r.restartTimer != nil {
		r.restartTimer.Stop()
	}
	c := r.child
	if c != nil && (r.model.Status == "working" || r.model.Status == "blocked") {
		r.interrupted = true
		r.persist()
	}
	for _, w := range r.watches { // their connections close; they stay saved, re-armed at the next start
		w.cancel()
	}
	r.mu.Unlock()
	if c != nil {
		r.stopChild(c)
	}
	// saved again once its last lines are read, idle too: what changed with no turn's end (a
	// compaction's context, an interrupted turn's limits)
	r.mu.Lock()
	r.persist()
	r.mu.Unlock()
}
