package schedule

// The runner. Each minute the bridge reads the Desks' schedules from their desk.json (no restart: a save, from the app
// or by hand, counts from the next minute) and Look runs what is due: its check, a command line the runner runs itself
// (no turn of the Desk's), and, when that finds what its Desk wasn't told yet or there is no check, a wake-up through the
// Desk's own queue, as a worker's: behind an open question, written mid-turn, kept across a crash. A Desk that isn't
// meant to run (stopped, or in error) is never started and gets nothing: an `at` waits for its start (catchUp at most),
// an `every` goes on to its next time. What each schedule did is kept in its Desk's state/schedules.json: its last run,
// the lines it told, the wake-up on its way.
//
// A look decides every due run first, under r.mu, then runs them each on its own goroutine, checkSlots commands at a
// time: a slow check holds up no other schedule, and a schedule runs once at a time (inflight). No hook is called with
// r.mu held: the Desk's queue calls Written under its own lock.

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"maps"
	"os"
	"runtime/debug"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/activity"
	"github.com/y011d4/herdr-yoicks/internal/fsx"
	"github.com/y011d4/herdr-yoicks/internal/model"
)

const (
	checkSlots = 4 // checks running at once
	// an `at` that couldn't run at its time (the bridge down, the PC asleep, its Desk stopped) runs once when it can,
	// this late at most
	catchUp = 12 * time.Hour
	// how many wake-ups a schedule may write in an hour: past it, its due run waits and the user is told (a mistaken one
	// can't spend the account's turns); the user's Run now isn't held
	wakesPerHour = 20
	retell       = 24 * time.Hour // the same failure is alerted again this much later at the soonest
	// what a failed turn was told is told again this much later at the soonest: a Desk that keeps failing (a usage limit) isn't
	// woken each minute, nor its hour's wake-ups spent at once
	retellTurn = 15 * time.Minute
	// failed runs in a row (retried 1, then 2 minutes on: about 3 minutes) that wake its Desk, once, so the failure
	// reaches the user's to-do list; its next run that works wakes it again
	failsTold = 3
)

// after a failed check, the next try waits this long (the last one from then on)
var retry = []time.Duration{time.Minute, 2 * time.Minute, 4 * time.Minute, 8 * time.Minute, 15 * time.Minute, 30 * time.Minute}

// Logf is where the package's log lines go: never a check's command or output, nor an instruction (workers read the log).
var Logf = log.Printf

// run is what a schedule did, as saved.
type run struct {
	When string `json:"when"` // its times as when.key() gave them: changed, they count from then
	Last int64  `json:"last"` // ms: its last run done (or when its times were set): it runs next at the first time after
	Woke int64  `json:"woke,omitempty"`
	// ms: the wake-ups it wrote within the last hour (an older bridge's `woke` beside runs, all of its Desk's, is ignored)
	Wakes []int64 `json:"wakes,omitempty"`
	// its check's baseline (Fields.target): another (a new schedule, another check, one back after none) takes one again,
	// so what is there already never wakes the Desk
	Check string               `json:"check,omitempty"`
	Seen  map[string]*seenLine `json:"seen,omitempty"` // new_lines; never nil (New, record): only cleared
	Told  string               `json:"told,omitempty"` // change: the output its Desk was last told (shortHash)
	Turn  string               `json:"turn,omitempty"` // change: Told's, as seenLine's
	// the wake-up queued and not written yet, and what it tells: marked told once written (Written)
	Pending   string                `json:"pending,omitempty"`
	PendLines []string              `json:"pendLines,omitempty"`
	PendOut   string                `json:"pendOut,omitempty"`
	PendText  string                `json:"pendText,omitempty"`
	Fails     int                   `json:"fails,omitempty"`
	Retry     int64                 `json:"retry,omitempty"`  // ms: no try before
	Alerts    map[string]int64      `json:"alerts,omitempty"` // the failures alerted (their text), and a hold, and when
	Result    *model.ScheduleResult `json:"result,omitempty"`
}

// note sets its result; a hold said again keeps its time (it is said each minute until it ends).
func (r *run) note(now time.Time, ok bool, text string, hold bool) {
	if hold && r.Result != nil && r.Result.OK == ok && r.Result.Text == text {
		return
	}
	r.Result = &model.ScheduleResult{At: now.UnixMilli(), OK: ok, Text: text}
}

// ended settles what message id told ("": any whose turn isn't known to have ended well): told for good (ok), or not told, its
// Turn kept so that it is told again as such. false: nothing of its.
func (r *run) ended(id string, ok bool) (any bool) {
	out := &seenLine{Told: true, Turn: r.Turn} // change: its output, as a line
	for _, l := range append(slices.Collect(maps.Values(r.Seen)), out) {
		if l != nil && l.Turn != "" && (id == "" || l.Turn == id) {
			if any, l.Told = true, ok; ok {
				l.Turn = ""
			}
		}
	}
	if r.Turn = out.Turn; !out.Told {
		r.Told = ""
	}
	return any
}

func (r *run) unqueue() { r.Pending, r.PendLines, r.PendOut, r.PendText = "", nil, "", "" }

// alert is whether a failure is to be alerted now (not within again, retell at most, of the last time), remembering it.
func (r *run) alert(failure string, now time.Time, again time.Duration) bool {
	ms := now.UnixMilli()
	maps.DeleteFunc(r.Alerts, func(_ string, at int64) bool { return ms-at >= retell.Milliseconds() })
	if at, told := r.Alerts[failure]; told && ms-at < again.Milliseconds() {
		return false
	}
	if r.Alerts == nil {
		r.Alerts = map[string]int64{}
	}
	r.Alerts[failure] = ms
	return true
}

type deskRuns struct {
	Runs map[string]*run `json:"runs"`
}

// Runner runs the Desks' schedules.
type Runner struct {
	order    []string          // the Desks, in config.json's order
	files    map[string]string // by Desk: its records' file
	mu       sync.Mutex
	desks    map[string]*deskRuns
	defs     map[string][]Config // the files' at the last look, by Desk
	inflight map[string]string   // "<desk>/<id>" → the step of its run going on
	slots    chan struct{}       // checkSlots: the checks running
	run      func(ctx context.Context, command string) ([]byte, error)
	now      func() time.Time

	// What it asks of the bridge, by Desk: whether the Desk is meant to run, whether a wake-up is still in its queue
	// (not written yet, nor dropped by a Stop or Clear), to queue one (false: it takes none now) and to take one back; a
	// failure's or a hold's alert; what it starts on its own (a hook it calls with r.mu held). Activity is the Desks' logs.
	Up       func(desk string) bool
	Queued   func(desk, block string) bool
	Queue    func(desk, block string) bool
	Drop     func(desk, block string)
	Alert    func(desk, message string)
	Go       func(func())
	Activity *activity.Log
}

// New is a runner of desks (in config.json's order), each one's records read from its file in files.
func New(desks []string, files map[string]string) *Runner {
	r := &Runner{order: desks, files: files, desks: map[string]*deskRuns{}, defs: map[string][]Config{},
		inflight: map[string]string{}, slots: make(chan struct{}, checkSlots), run: runCheck, now: time.Now}
	for name, file := range files {
		h := &deskRuns{}
		if b, err := os.ReadFile(file); err == nil && json.Unmarshal(b, h) != nil {
			Logf("[schedule] %s's records can't be read: its schedules count afresh", name)
			h = &deskRuns{}
		}
		if h.Runs == nil {
			h.Runs = map[string]*run{}
		}
		for id, rec := range h.Runs {
			switch {
			case rec == nil: // never written so: a hand edit
				delete(h.Runs, id)
			case rec.Seen == nil: // an empty Seen isn't saved: read back, it is nil, and newLines writes into it
				rec.Seen = map[string]*seenLine{}
				fallthrough
			default:
				rec.ended("", false) // the bridge before ended first, and the turn with it
			}
		}
		r.desks[name] = h
	}
	return r
}

// Now is the runner's time.
func (r *Runner) Now() time.Time { return r.now() }

// save writes a Desk's records, unless its file has them already (each look saves every Desk); r.mu held.
// Best-effort, as the Desk's own files.
func (r *Runner) save(desk string) {
	if file := r.files[desk]; file != "" {
		b, _ := json.Marshal(r.desks[desk])
		if old, err := os.ReadFile(file); err != nil || !bytes.Equal(old, b) {
			fsx.WriteIn(file, b)
		}
	}
}

// unlocked runs a hook with r.mu released, taken again after it even as a panic in it unwinds (execute's recover and
// its deferred Unlock then find it held); r.mu held.
func (r *Runner) unlocked(f func()) {
	r.mu.Unlock()
	defer r.mu.Lock()
	f()
}

// TakeDefs takes the files' schedules: the records of one gone, off or with a problem are dropped, so it begins afresh
// once it runs again (its times from then, a new baseline), and its wake-up on its way is taken back from its Desk's
// queue. A Desk defs doesn't have (its Desk can't be read, or is gone with its records' file) keeps them.
func (r *Runner) TakeDefs(defs map[string][]Config) {
	dropped := map[string][]string{}
	r.mu.Lock()
	r.defs = defs
	for name, h := range r.desks {
		if _, listed := defs[name]; !listed {
			continue
		}
		n := len(h.Runs)
		for id, rec := range h.Runs {
			if !slices.ContainsFunc(defs[name], func(c Config) bool { return c.ID == id && c.runs() }) {
				if rec.Pending != "" {
					dropped[name] = append(dropped[name], rec.Pending)
				}
				delete(h.Runs, id)
			}
		}
		if len(h.Runs) != n {
			r.save(name)
		}
	}
	r.mu.Unlock()
	for name, blocks := range dropped {
		for _, b := range blocks {
			r.Drop(name, b)
		}
	}
}

// record is a schedule's record, made or counted afresh when its times changed; r.mu held.
func (r *Runner) record(desk string, c Config, now time.Time) *run {
	h := r.desks[desk]
	rec := h.Runs[c.ID]
	if rec == nil {
		rec = &run{Seen: map[string]*seenLine{}}
		h.Runs[c.ID] = rec
	}
	if key := c.when.key(); rec.When != key {
		rec.When, rec.Last = key, now.UnixMilli()
	}
	return rec
}

func (r *Runner) pendingOf(desk, id string) string {
	r.mu.Lock()
	defer r.mu.Unlock()
	if rec := r.desks[desk].Runs[id]; rec != nil {
		return rec.Pending
	}
	return ""
}

// Views is a Desk's schedules for clients, in its file's order.
func (r *Runner) Views(desk string) []model.ScheduleView {
	out := []model.ScheduleView{}
	if r == nil {
		return out
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	now := r.now()
	for _, c := range r.defs[desk] {
		v := model.ScheduleView{ID: c.ID, Enabled: c.Enabled}
		rec := r.desks[desk].Runs[c.ID]
		if rec != nil {
			v.Last = rec.Result
		}
		if c.runs() && (rec == nil || rec.Pending == "") {
			from := now
			if rec != nil {
				from = time.UnixMilli(rec.Last)
			}
			v.NextAt = new(c.when.next(from).UnixMilli())
		}
		out = append(out, v)
	}
	return out
}

// Written marks the schedules whose wake-up is among those just written to the Desk as message id (its queue, under its
// lock), and whether any was: told, unless Ended says otherwise.
func (r *Runner) Written(desk, id string, blocks []string, at time.Time) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	h := r.desks[desk]
	if h == nil {
		return false
	}
	ms, any := at.UnixMilli(), false
	for _, rec := range h.Runs {
		if rec.Pending == "" || !slices.Contains(blocks, rec.Pending) {
			continue
		}
		for _, l := range rec.PendLines {
			if rec.Seen[l] == nil {
				rec.Seen[l] = &seenLine{At: ms}
			}
			rec.Seen[l].Told, rec.Seen[l].Turn = true, id
		}
		if rec.PendOut != "" {
			rec.Told, rec.Turn = rec.PendOut, id
		}
		rec.Last, rec.Woke, rec.Wakes = ms, ms, append(recentWakes(rec.Wakes, at), ms)
		rec.note(at, true, "woke its Desk: "+rec.PendText, false)
		rec.unqueue()
		any = true
	}
	if any {
		r.save(desk)
	}
	return any
}

// Ended is the end of the turn that was given message id (its queue, under its lock): ok, what it told stays told; else (it
// failed, or claude ended first) it is told again, if a check from retellTurn on still gives it.
func (r *Runner) Ended(desk, id string, ok bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, rec := range r.desks[desk].Runs {
		if rec.ended(id, ok) && !ok && rec.Fails == 0 { // (a check that fails since then has its own retries, and shows)
			rec.Retry = r.now().Add(retellTurn).UnixMilli()
			rec.note(r.now(), true, "its Desk's turn failed or was cut short: told again at a later check", false)
		}
	}
	r.save(desk)
}

// recentWakes is the wake-ups within the hour before now.
func recentWakes(woke []int64, now time.Time) []int64 {
	return slices.DeleteFunc(slices.Clone(woke), func(ms int64) bool { return now.UnixMilli()-ms >= time.Hour.Milliseconds() })
}

var (
	errQueued = &model.LifecycleError{Status: 409, Code: "pending", Message: "its last run's wake-up is on its way to the Desk: try again once it got it"}
	errBusy   = &model.LifecycleError{Status: 409, Code: "busy", Message: "its last run is still going (its check runs): try again in a moment"}
)

// job is a run a look decided on.
type job struct {
	desk string
	c    Config
	step string
}

// Look is the minute's look at the Desks' schedules, defs as their files have them now (nil: config.json doesn't parse,
// so none runs and their records are kept). It returns once the runs it started are done.
func (r *Runner) Look(now time.Time, defs map[string][]Config) {
	if defs == nil {
		r.mu.Lock()
		r.defs = map[string][]Config{}
		r.mu.Unlock()
		return
	}
	r.TakeDefs(defs)
	// what the Desks say, asked with r.mu free: whether each is meant to run, and whether each wake-up on its way is
	// still queued
	ups, queued := map[string]bool{}, map[string]bool{}
	type entry struct {
		desk string
		c    Config
	}
	var due []entry
	for _, desk := range r.order {
		ups[desk] = r.Up(desk)
		for _, c := range defs[desk] {
			if c.runs() {
				due = append(due, entry{desk: desk, c: c})
				if p := r.pendingOf(desk, c.ID); p != "" {
					queued[p] = r.Queued(desk, p)
				}
			}
		}
	}
	r.mu.Lock()
	var jobs []job
	for _, e := range due {
		rec := r.record(e.desk, e.c, now)
		r.settle(rec, queued, now)
		if step, _ := r.decide(e.desk, e.c, rec, now, ups[e.desk], false); step != "" {
			jobs = append(jobs, job{e.desk, e.c, step})
		}
	}
	for _, desk := range r.order {
		r.save(desk)
	}
	r.mu.Unlock()
	var wg sync.WaitGroup
	for _, j := range jobs {
		wg.Go(func() { r.execute(j, now, false) })
	}
	wg.Wait()
}

// RunNow is the user's Run now of desk's schedule id, as defs (its file now) has it: at once (not its time, nor the
// hourly limit), while its Desk runs. It returns once the run is done, with what it did (nil: its schedule went
// meanwhile); an error is a *model.LifecycleError.
func (r *Runner) RunNow(desk, id string, defs map[string][]Config) (*model.ScheduleResult, error) {
	i := slices.IndexFunc(defs[desk], func(c Config) bool { return c.ID == id })
	if i < 0 {
		return nil, &model.LifecycleError{Status: 404, Code: "not_found", Message: "no such schedule"}
	}
	c := defs[desk][i]
	switch {
	case c.Problem != "":
		return nil, &model.LifecycleError{Status: 409, Code: "problem", Message: c.Problem}
	case c.Pending != "":
		return nil, &model.LifecycleError{Status: 409, Code: "approval", Message: "its check command waits for your approval"}
	case !c.Enabled:
		return nil, &model.LifecycleError{Status: 409, Code: "off", Message: "it is off: turn it on first"}
	}
	r.TakeDefs(defs)
	now := r.now()
	up, pending := r.Up(desk), r.pendingOf(desk, id)
	queued := map[string]bool{pending: pending != "" && r.Queued(desk, pending)}
	r.mu.Lock()
	rec := r.record(desk, c, now)
	r.settle(rec, queued, now)
	step, err := r.decide(desk, c, rec, now, up, true)
	r.save(desk)
	r.mu.Unlock()
	if err != nil {
		return nil, err
	}
	return r.execute(job{desk, c, step}, now, true), nil
}

// settle forgets a wake-up that is no longer queued yet wasn't marked written: a Stop or Clear dropped it, so its run is
// due again (queued: what the Desk said, before r.mu was taken); r.mu held.
func (r *Runner) settle(rec *run, queued map[string]bool, now time.Time) {
	if q, asked := queued[rec.Pending]; rec.Pending != "" && asked && !q {
		rec.unqueue()
		rec.note(now, true, "not delivered: its Desk was stopped or cleared first", false)
	}
}

// decide is what a run of c does now, marked in flight when it does something: "" (nothing: not due, held, going on
// already; or err, for a Run now), "baseline" (its check's output taken as told) or "run"; r.mu held.
func (r *Runner) decide(desk string, c Config, rec *run, now time.Time, up, manual bool) (string, error) {
	target := c.target()
	if target == "" { // no check now: one that comes (back) takes its baseline
		rec.Check, rec.Told, rec.Turn = "", "", ""
		clear(rec.Seen)
	}
	step, err := r.step(desk, c, rec, target, now, up, manual)
	if step != "" {
		r.inflight[desk+"/"+c.ID] = step
	}
	return step, err
}

func (r *Runner) step(desk string, c Config, rec *run, target string, now time.Time, up, manual bool) (string, error) {
	held := func(err error) (string, error) {
		if manual {
			return "", err
		}
		return "", nil
	}
	switch {
	case r.inflight[desk+"/"+c.ID] != "":
		return held(errBusy)
	case rec.Pending != "":
		return held(errQueued)
	case manual && !up:
		return "", &model.LifecycleError{Status: 409, Code: "not_running", Message: "its Desk isn't running: start it first"}
	case manual: // its check's first look too: execute takes it, then sends what is there
		return "run", nil
	case target != "" && rec.Check != target:
		if rec.Fails > 0 && rec.Retry > now.UnixMilli() { // (not a failed turn's wait: what comes in it would be taken as told)
			return "", nil
		}
		return "baseline", nil
	}
	if c.when.next(time.UnixMilli(rec.Last)).After(now) {
		return "", nil
	}
	// the time it is due for is the latest one: of a day missed, only today's runs (12 h at most), and an `every` long
	// past (its window over, the PC asleep through it) is gone: its next time
	latest := c.when.prev(now)
	stamp := func(t time.Time) string { return t.In(c.when.loc).Format("Jan 2 15:04") }
	switch {
	case c.At != "" && now.Sub(latest) > catchUp:
		rec.Last = now.UnixMilli()
		rec.note(now, true, "missed its "+stamp(latest)+": the bridge or its Desk wasn't running", false)
		return "", nil
	case c.At == "" && now.Sub(latest) >= time.Duration(c.Every)*time.Minute:
		rec.Last = now.UnixMilli()
		return "", nil
	case !up && c.At != "":
		rec.note(now, true, "waits for its Desk to start (until "+stamp(latest.Add(catchUp))+")", true)
		return "", nil
	case !up:
		rec.Last = now.UnixMilli()
		rec.note(now, true, "skipped: its Desk isn't running", true)
		return "", nil
	case rec.Retry > now.UnixMilli():
		return "", nil
	}
	if len(recentWakes(rec.Wakes, now)) >= wakesPerHour { // (none of its own is on its way here)
		text := fmt.Sprintf("held: it woke its Desk %d times in the last hour", wakesPerHour)
		rec.note(now, true, text, true)
		if rec.alert("held", now, time.Hour) {
			r.tellUser(desk, c, text)
		}
		return "", nil
	}
	return "run", nil
}

// execute is a run decided on: its check, then its wake-up; what it did (nil: its schedule went meanwhile).
func (r *Runner) execute(j job, now time.Time, manual bool) (res *model.ScheduleResult) {
	c, desk := j.c, j.desk
	key := desk + "/" + c.ID
	var out []byte
	var err error
	if c.Command != "" {
		r.slots <- struct{}{}
		ctx, cancel := context.WithTimeout(context.Background(), checkTimeout)
		out, err = r.run(ctx, c.Command)
		cancel()
		<-r.slots
	}

	r.mu.Lock()
	defer r.mu.Unlock()
	defer delete(r.inflight, key)
	rec := r.desks[desk].Runs[c.ID]
	if rec == nil {
		return nil
	}
	defer r.save(desk)
	fails := rec.Fails // a panic's retry backs off as a failed check's: the count is reset before it can come
	// a bug in what a run does with its record (r.mu held) fails that run, retried and alerted as a check's failure, and
	// never ends the bridge (and every Desk's turn with it, at each start while the bug holds)
	defer func() {
		if p := recover(); p != nil {
			Logf("[schedule] %s/%s: panic: %v\n%s", desk, c.ID, p, debug.Stack())
			rec.Fails = fails
			res = r.failed(j, rec, now, "its run failed: an error in the bridge (bridge.log has it)", "panic")
		}
	}()
	if err != nil {
		what := "its check failed"
		var ce checkError
		if errors.As(err, &ce) {
			what += ": " + ce.what // never the command's own words: workers read the log
		}
		Logf("[schedule] %s/%s: %s", desk, c.ID, what)
		return r.failed(j, rec, now, "its check failed: "+err.Error(), what) // the same failure whatever the command said
	}
	if rec.Fails >= failsTold { // told it kept failing
		line := fmt.Sprintf(`[yoicks] schedule "%s" works again`, model.FirstNonEmpty(c.Label, c.ID))
		r.Go(func() { r.Queue(desk, line) })
	}
	rec.Fails, rec.Retry = 0, 0
	lines := checkLines(out)
	if rec.Check != c.target() { // its check's first look; a Run now's goes on to send what is there
		rec.Check, rec.Told, rec.Turn = c.target(), "", ""
		clear(rec.Seen)
		for _, l := range newLines(rec.Seen, lines, now) {
			rec.Seen[l].Told = true
		}
		if len(lines) > 0 {
			rec.Told = shortHash(strings.Join(lines, "\n"))
		}
		if j.step == "baseline" {
			rec.note(now, true, fmt.Sprintf("took its check's output as told (%s): only what comes after wakes its Desk", plural(len(lines), "line")), false)
			Logf("[schedule] %s/%s: baseline taken", desk, c.ID)
			return rec.Result
		}
	}

	// a Run now sends all its check gives, what was told before too
	var found, told, more, outHash string
	var data, fresh []string
	var again bool // some of it was told before, in a turn that failed
	switch {
	case c.Command == "":
		told = "its instruction"
	case c.WakeOn == "new_lines":
		what, rest := "new line", ": at its next run"
		if fresh = newLines(rec.Seen, lines, now); manual {
			fresh, what, rest = distinct(lines), "line", " not shown"
		}
		if len(fresh) > 0 {
			var left int
			data, left = dataLines(fresh)
			fresh = fresh[:len(data)] // the rest are told at its next run (a Run now's: as they were)
			again = slices.ContainsFunc(fresh, func(l string) bool { return !rec.Seen[l].Told && rec.Seen[l].Turn != "" })
			found = "found " + plural(len(fresh)+left, what)
			if left > 0 {
				more = plural(left, "more "+what) + rest
			}
		}
	case len(lines) == 0:
		rec.Told, rec.Turn = "", "" // nothing now: the same output again later is news again
	case manual || shortHash(strings.Join(lines, "\n")) != rec.Told:
		outHash, again = shortHash(strings.Join(lines, "\n")), rec.Told == "" && rec.Turn != ""
		var left int
		data, left = dataLines(lines)
		kind := "a new output"
		if manual {
			kind = "its output" // new or not
		}
		found = "gave " + kind + " (" + plural(len(lines), "line") + ")"
		if left > 0 {
			more = plural(left, "more line") + " not shown"
		}
	}
	if c.Command != "" && found == "" {
		text := "nothing new (" + plural(len(lines), "line") + ", none untold)"
		if manual {
			text = "nothing sent: its check gave no output"
		} else {
			rec.Last = now.UnixMilli()
			r.Activity.Add(desk, activity.Event{Kind: "schedule_quiet", Text: model.FirstNonEmpty(c.Label, c.ID)})
		}
		rec.note(now, true, text, false)
		return rec.Result
	}
	if found != "" {
		told = strings.TrimPrefix(found, "found ")
	}
	if again {
		more = strings.TrimPrefix(more+"; "+toldBefore, "; ")
	}
	block := message(c, now, msTime(rec.Woke), found, data, more, manual)
	rec.Pending, rec.PendLines, rec.PendOut, rec.PendText = block, fresh, outHash, told
	rec.note(now, true, "on its way to its Desk: "+told, false)
	var queuedOK bool
	r.unlocked(func() { queuedOK = r.Queue(desk, block) })
	if queuedOK && r.desks[desk].Runs[c.ID] != rec { // turned off meanwhile, its Drop before this Queue: taken back
		r.unlocked(func() { r.Drop(desk, block) })
		return nil
	}
	if !queuedOK && rec.Pending == block {
		rec.unqueue()
		rec.note(now, true, "not sent: its Desk stopped meanwhile", false)
	} else if queuedOK {
		first, _, _ := strings.Cut(block, "\n")
		r.Activity.Add(desk, activity.Event{Kind: "schedule_woke", Text: model.FirstNonEmpty(c.Label, c.ID), Detail: &told, Notice: &first})
	}
	Logf("[schedule] %s/%s: wake-up queued", desk, c.ID)
	result := *rec.Result
	return &result
}

// failed is a run that failed: tried again after retry, the same failure (key) alerted once a day, and its Desk woken
// once it has failed failsTold times in a row (the failure a data line: its words may be the command's); r.mu held.
func (r *Runner) failed(j job, rec *run, now time.Time, text, key string) *model.ScheduleResult {
	rec.Fails++
	rec.Retry = now.Add(retry[min(rec.Fails, len(retry))-1]).UnixMilli()
	rec.note(now, false, text, false)
	if rec.Fails == failsTold {
		block := fmt.Sprintf("[yoicks] schedule \"%s\" keeps failing (%d runs in a row); its last failure:\n[yoicks] > %s",
			model.FirstNonEmpty(j.c.Label, j.c.ID), rec.Fails, model.Clip(text, 300))
		r.Go(func() { r.Queue(j.desk, block) })
	}
	if rec.alert(key, now, retell) {
		r.Activity.Add(j.desk, activity.Event{Kind: "schedule_failed", Text: model.FirstNonEmpty(j.c.Label, j.c.ID), Detail: &text})
		r.tellUser(j.desk, j.c, text)
	}
	return rec.Result
}

// tellUser alerts the user, never the Desk, to what c did; r.mu held.
func (r *Runner) tellUser(desk string, c Config, text string) {
	msg := fmt.Sprintf("schedule %q: %s", model.FirstNonEmpty(c.Label, c.ID), text)
	r.Go(func() { r.Alert(desk, msg) })
}

func plural(n int, what string) string {
	if n == 1 {
		return "1 " + what
	}
	return fmt.Sprintf("%d %ss", n, what)
}

func msTime(ms int64) time.Time {
	if ms == 0 {
		return time.Time{}
	}
	return time.UnixMilli(ms)
}
