package bridge

// Schedules, the part that runs them (schedule.go is the pure part). Each minute the bridge reads
// the Desks' schedules from their desk.json (no restart: a save, from the app or by hand, counts from
// the next minute) and runs what is due: its check, a command line the bridge runs itself (no turn
// of the Desk's), and, when that finds what its Desk wasn't told yet or there is no check, a
// wake-up through the Desk's own queue, as a worker's: behind an open question, written mid-turn,
// kept across a crash. A Desk that isn't meant to run (stopped, or in error) is never started and
// gets nothing: an `at` waits for its start (scheduleCatchUp at most), an `every` goes on to its
// next time. What each schedule did is kept in its Desk's state/schedules.json: its last run, the
// lines it told, the wake-up on its way.
//
// A look decides every due run first, under sc.mu (the soonest due first, so the hour's room goes to
// the one that waited longest), then runs them each on its own goroutine, checkSlots commands at a
// time: a slow check holds up no other schedule, and a schedule runs once at a time (inflight). The
// runner is never called with sc.mu held: it calls written under its own lock.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"os"
	"os/exec"
	"runtime"
	"runtime/debug"
	"slices"
	"strings"
	"sync"
	"syscall"
	"time"
)

const (
	checkTimeout   = 30 * time.Second
	checkOutputMax = 64 << 10 // what of a check's output is read
	checkSlots     = 4        // checks running at once
	// an `at` that couldn't run at its time (the bridge down, the PC asleep, its Desk stopped) runs
	// once when it can, this late at most
	scheduleCatchUp = 12 * time.Hour
	// how many wake-ups a Desk's schedules may write in an hour: past it, a due run waits (a
	// mistaken schedule can't spend the account's turns); the user's Run now isn't held
	scheduleWakesPerHour = 6
	scheduleRetell       = 24 * time.Hour // the same failure is alerted again this much later at the soonest
	// failed runs in a row (retried 1, then 2 minutes on: about 3 minutes) that wake its Desk, once, so the failure
	// reaches the user's to-do list; its next run that works wakes it again
	scheduleFailsTold = 3
)

// after a failed check, the next try waits this long (the last one from then on)
var scheduleRetry = []time.Duration{time.Minute, 2 * time.Minute, 4 * time.Minute, 8 * time.Minute, 15 * time.Minute, 30 * time.Minute}

// ScheduleResult is what a schedule did last, as the app shows it.
type ScheduleResult struct {
	At   int64  `json:"at"` // ms
	OK   bool   `json:"ok"` // false: it failed (Text says why)
	Text string `json:"text"`
}

// ScheduleView is a schedule's state for clients (orchestrators[].schedules); what config.json says
// of it is GET /api/config's.
type ScheduleView struct {
	ID      string `json:"id"`
	Enabled bool   `json:"enabled"` // config.json's: one off has neither a next time nor a last run (its record is dropped)
	// when it runs next (ms; in the past: due, and waiting); null: it doesn't (off, a problem, a wake-up on its way)
	NextAt *int64          `json:"nextAt"`
	Last   *ScheduleResult `json:"last"`
}

// schedRun is what a schedule did, as saved.
type schedRun struct {
	When string `json:"when"` // its times as when.key() gave them: changed, they count from then
	Last int64  `json:"last"` // ms: its last run done (or when its times were set): it runs next at the first time after
	Woke int64  `json:"woke,omitempty"`
	// its check's baseline (ScheduleFields.target): another (a new schedule, another check, one back
	// after none) takes one again, so what is there already never wakes the Desk
	Check string               `json:"check,omitempty"`
	Seen  map[string]*seenLine `json:"seen,omitempty"` // new_lines; never nil (newScheduler, record): only cleared
	Told  string               `json:"told,omitempty"` // change: the output its Desk was last told (shortHash)
	// the wake-up queued and not written yet, and what it tells: marked told once written (written)
	Pending   string           `json:"pending,omitempty"`
	PendLines []string         `json:"pendLines,omitempty"`
	PendOut   string           `json:"pendOut,omitempty"`
	PendText  string           `json:"pendText,omitempty"`
	Fails     int              `json:"fails,omitempty"`
	Retry     int64            `json:"retry,omitempty"`  // ms: no try before
	Alerts    map[string]int64 `json:"alerts,omitempty"` // the failures alerted (their text) and when
	Result    *ScheduleResult  `json:"result,omitempty"`
}

// note sets its result; a hold said again keeps its time (it is said each minute until it ends).
func (r *schedRun) note(now time.Time, ok bool, text string, hold bool) {
	if hold && r.Result != nil && r.Result.OK == ok && r.Result.Text == text {
		return
	}
	r.Result = &ScheduleResult{At: now.UnixMilli(), OK: ok, Text: text}
}

// unqueue forgets its wake-up on its way.
func (r *schedRun) unqueue() { r.Pending, r.PendLines, r.PendOut, r.PendText = "", nil, "", "" }

// alert is whether a failure is to be alerted now (not within scheduleRetell of the last time it
// was), remembering it.
func (r *schedRun) alert(failure string, now time.Time) bool {
	ms := now.UnixMilli()
	maps.DeleteFunc(r.Alerts, func(_ string, at int64) bool { return ms-at >= scheduleRetell.Milliseconds() })
	if _, told := r.Alerts[failure]; told {
		return false
	}
	if r.Alerts == nil {
		r.Alerts = map[string]int64{}
	}
	r.Alerts[failure] = ms
	return true
}

type schedDesk struct {
	Runs map[string]*schedRun `json:"runs"`
	Woke []int64              `json:"woke,omitempty"` // ms: the wake-ups its schedules wrote within the last hour
}

type scheduler struct {
	files    map[string]string // by Desk: its records' file, state/schedules.json in its Desk
	mu       sync.Mutex
	desks    map[string]*schedDesk
	defs     map[string][]ConfigSchedule // config.json's at the last look, by Desk
	inflight map[string]string           // "<desk>/<id>" → the step of its run going on
	slots    chan struct{}               // checkSlots: the checks running
	run      func(ctx context.Context, command string) ([]byte, error)
	now      func() time.Time // its time (tests: one they set)
}

func newScheduler(files map[string]string) *scheduler {
	sc := &scheduler{files: files, desks: map[string]*schedDesk{}, defs: map[string][]ConfigSchedule{},
		inflight: map[string]string{}, slots: make(chan struct{}, checkSlots), run: runCheck, now: time.Now}
	for name, file := range files {
		h := &schedDesk{}
		if b, err := os.ReadFile(file); err == nil && json.Unmarshal(b, h) != nil {
			logf("[schedule] %s's records can't be read: its schedules count afresh", name)
			h = &schedDesk{}
		}
		if h.Runs == nil {
			h.Runs = map[string]*schedRun{}
		}
		for id, rec := range h.Runs {
			switch {
			case rec == nil: // never written so: a hand edit
				delete(h.Runs, id)
			case rec.Seen == nil: // an empty Seen isn't saved: read back, it is nil, and newLines writes into it
				rec.Seen = map[string]*seenLine{}
			}
		}
		sc.desks[name] = h
	}
	return sc
}

// save writes a Desk's records; sc.mu held. Best-effort, as the runner's.
func (sc *scheduler) save(desk string) {
	if file := sc.files[desk]; file != "" {
		b, _ := json.Marshal(sc.desks[desk])
		writeDeskFile(file, b)
	}
}

// takeDefs takes the file's schedules: the records of one gone, off or with a problem are dropped,
// so it begins afresh once it runs again (its times from then, a new baseline), and its wake-up on
// its way is taken back from its Desk's queue. A Desk defs doesn't have (its Desk can't be read, or is gone with its
// records' file) keeps them, as all do while config.json doesn't parse.
func (s *server) takeDefs(defs map[string][]ConfigSchedule) {
	sc := s.sched
	dropped := map[string][]string{}
	sc.mu.Lock()
	sc.defs = defs
	for name, h := range sc.desks {
		if _, listed := defs[name]; !listed {
			continue
		}
		n := len(h.Runs)
		for id, rec := range h.Runs {
			if !slices.ContainsFunc(defs[name], func(c ConfigSchedule) bool { return c.ID == id && c.Enabled && c.Problem == "" }) {
				if rec.Pending != "" {
					dropped[name] = append(dropped[name], rec.Pending)
				}
				delete(h.Runs, id)
			}
		}
		if len(h.Runs) != n {
			sc.save(name)
		}
	}
	sc.mu.Unlock()
	for name, blocks := range dropped {
		for _, b := range blocks {
			s.headless[name].dropWake(b)
		}
	}
}

// record is a schedule's record, made or counted afresh when its times changed; sc.mu held.
func (sc *scheduler) record(desk string, c ConfigSchedule, now time.Time) *schedRun {
	h := sc.desks[desk]
	rec := h.Runs[c.ID]
	if rec == nil {
		rec = &schedRun{Seen: map[string]*seenLine{}}
		h.Runs[c.ID] = rec
	}
	if key := c.when.key(); rec.When != key {
		rec.When, rec.Last = key, now.UnixMilli()
	}
	return rec
}

func (sc *scheduler) pendingOf(desk, id string) string {
	sc.mu.Lock()
	defer sc.mu.Unlock()
	if rec := sc.desks[desk].Runs[id]; rec != nil {
		return rec.Pending
	}
	return ""
}

// views is a Desk's schedules for clients, in config.json's order.
func (sc *scheduler) views(desk string) []ScheduleView {
	out := []ScheduleView{}
	if sc == nil {
		return out
	}
	sc.mu.Lock()
	defer sc.mu.Unlock()
	now := sc.now()
	for _, c := range sc.defs[desk] {
		v := ScheduleView{ID: c.ID, Enabled: c.Enabled}
		rec := sc.desks[desk].Runs[c.ID]
		if rec != nil {
			v.Last = rec.Result
		}
		if c.Enabled && c.Problem == "" && (rec == nil || rec.Pending == "") {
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

// written marks the schedules whose wake-up is among those just written to the Desk (the runner's
// queue, under its lock), and whether any was.
func (sc *scheduler) written(desk string, blocks []string, at time.Time) bool {
	sc.mu.Lock()
	defer sc.mu.Unlock()
	h := sc.desks[desk]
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
			rec.Seen[l].Told = true
		}
		if rec.PendOut != "" {
			rec.Told = rec.PendOut
		}
		rec.Last, rec.Woke = ms, ms
		rec.note(at, true, "woke its Desk: "+rec.PendText, false)
		rec.unqueue()
		h.Woke = append(recentWakes(h.Woke, at), ms)
		any = true
	}
	if any {
		sc.save(desk)
	}
	return any
}

// recentWakes is the wake-ups within the hour before now.
func recentWakes(woke []int64, now time.Time) []int64 {
	return slices.DeleteFunc(slices.Clone(woke), func(ms int64) bool { return now.UnixMilli()-ms >= time.Hour.Milliseconds() })
}

var (
	errScheduleQueued = &LifecycleError{Status: 409, Code: "pending", Message: "its last run's wake-up is on its way to the Desk: try again once it got it"}
	errScheduleBusy   = &LifecycleError{Status: 409, Code: "busy", Message: "its last run is still going (its check runs): try again in a moment"}
)

// schedJob is a run a look decided on.
type schedJob struct {
	d    OrchestratorDef
	c    ConfigSchedule
	step string
}

// lookSchedules is the minute's look at the Desks' schedules, config.json as it is now (one that
// doesn't parse runs none, and keeps their records: Settings says why), then a push of the State.
func (s *server) lookSchedules(now time.Time) {
	file, _, _, readable := diskConfig(s.cfg.File, s.cfg.DataDir)
	if !readable {
		s.sched.mu.Lock()
		s.sched.defs = map[string][]ConfigSchedule{}
		s.sched.mu.Unlock()
		return
	}
	defs := fileSchedules(file)
	s.takeDefs(defs)
	// what the runners say, asked with sc.mu free: whether each Desk is meant to run, and whether each
	// wake-up on its way is still queued
	ups, queued := map[string]bool{}, map[string]bool{}
	type entry struct {
		d   OrchestratorDef
		c   ConfigSchedule
		due time.Time
	}
	var due []entry
	for _, d := range s.cfg.Orchestrators {
		h := s.headless[d.Name]
		ups[d.Name] = h.wantsToRun()
		for _, c := range defs[d.Name] {
			if c.Enabled && c.Problem == "" {
				due = append(due, entry{d: d, c: c})
				if p := s.sched.pendingOf(d.Name, c.ID); p != "" {
					queued[p] = h.hasWake(p)
				}
			}
		}
	}
	sc := s.sched
	sc.mu.Lock()
	for i, e := range due {
		due[i].due = e.c.when.next(time.UnixMilli(sc.record(e.d.Name, e.c, now).Last))
	}
	slices.SortStableFunc(due, func(a, b entry) int { return a.due.Compare(b.due) })
	var jobs []schedJob
	for _, e := range due {
		rec := sc.desks[e.d.Name].Runs[e.c.ID]
		sc.settle(rec, queued, now)
		if step, _ := sc.decide(e.d.Name, e.c, rec, now, ups[e.d.Name], false); step != "" {
			jobs = append(jobs, schedJob{e.d, e.c, step})
		}
	}
	for _, d := range s.cfg.Orchestrators {
		sc.save(d.Name)
	}
	sc.mu.Unlock()
	var wg sync.WaitGroup
	for _, j := range jobs {
		wg.Go(func() { s.execute(j, now, false) })
	}
	wg.Wait()
	s.broadcastState()
}

// lookSoon is a look now, on its own goroutine (after a save from the app: a new schedule's baseline
// is taken at once, and the State shows its next time; and each minute).
func (s *server) lookSoon() {
	s.bg.Go(func() { s.lookSchedules(s.sched.now()) })
}

// settle forgets a wake-up that is no longer queued yet wasn't marked written: a Stop or Clear dropped
// it, so its run is due again (queued: what the runner said, before sc.mu was taken); sc.mu held.
func (sc *scheduler) settle(rec *schedRun, queued map[string]bool, now time.Time) {
	if q, asked := queued[rec.Pending]; rec.Pending != "" && asked && !q {
		rec.unqueue()
		rec.note(now, true, "not delivered: its Desk was stopped or cleared first", false)
	}
}

// decide is what a run of c does now, marked in flight when it does something: "" (nothing: not due,
// held, going on already; or err, for a Run now), "baseline" (its check's output taken as told) or
// "run"; sc.mu held.
func (sc *scheduler) decide(desk string, c ConfigSchedule, rec *schedRun, now time.Time, up, manual bool) (string, error) {
	target := c.target()
	if target == "" { // no check now: one that comes (back) takes its baseline
		rec.Check, rec.Told = "", ""
		clear(rec.Seen)
	}
	key := desk + "/" + c.ID
	step, err := sc.step(desk, c, rec, target, now, up, manual)
	if step != "" {
		sc.inflight[key] = step
	}
	return step, err
}

func (sc *scheduler) step(desk string, c ConfigSchedule, rec *schedRun, target string, now time.Time, up, manual bool) (string, error) {
	held := func(err error) (string, error) {
		if manual {
			return "", err
		}
		return "", nil
	}
	switch {
	case sc.inflight[desk+"/"+c.ID] != "":
		return held(errScheduleBusy)
	case rec.Pending != "":
		return held(errScheduleQueued)
	case manual && !up:
		return "", &LifecycleError{Status: 409, Code: "not_running", Message: "its Desk isn't running: start it first"}
	case manual: // its check's first look too: execute takes it, then sends what is there
		return "run", nil
	case target != "" && rec.Check != target:
		if rec.Retry > now.UnixMilli() {
			return "", nil
		}
		return "baseline", nil
	}
	if c.when.next(time.UnixMilli(rec.Last)).After(now) {
		return "", nil
	}
	// the time it is due for is the latest one: of a day missed, only today's runs (12 h at most), and
	// an `every` long past (its window over, the PC asleep through it) is gone: its next time
	latest := c.when.prev(now)
	stamp := func(t time.Time) string { return t.In(c.when.loc).Format("Jan 2 15:04") }
	switch {
	case c.At != "" && now.Sub(latest) > scheduleCatchUp:
		rec.Last = now.UnixMilli()
		rec.note(now, true, "missed its "+stamp(latest)+": the bridge or its Desk wasn't running", false)
		return "", nil
	case c.At == "" && now.Sub(latest) >= time.Duration(c.Every)*time.Minute:
		rec.Last = now.UnixMilli()
		return "", nil
	case !up && c.At != "":
		rec.note(now, true, "waits for its Desk to start (until "+stamp(latest.Add(scheduleCatchUp))+")", true)
		return "", nil
	case !up:
		rec.Last = now.UnixMilli()
		rec.note(now, true, "skipped: its Desk isn't running", true)
		return "", nil
	case rec.Retry > now.UnixMilli():
		return "", nil
	}
	h := sc.desks[desk]
	n := len(recentWakes(h.Woke, now))
	for id, r := range h.Runs {
		if r.Pending != "" || sc.inflight[desk+"/"+id] == "run" {
			n++
		}
	}
	if n >= scheduleWakesPerHour {
		rec.note(now, true, fmt.Sprintf("held: its Desk's schedules woke it %d times in the last hour", scheduleWakesPerHour), true)
		return "", nil
	}
	return "run", nil
}

// execute is a run decided on: its check, then its wake-up; what it did (nil: its schedule went
// meanwhile).
func (s *server) execute(j schedJob, now time.Time, manual bool) (res *ScheduleResult) {
	sc, h, c, desk := s.sched, s.headless[j.d.Name], j.c, j.d.Name
	key := desk + "/" + c.ID
	var out []byte
	var err error
	if c.Command != "" {
		sc.slots <- struct{}{}
		ctx, cancel := context.WithTimeout(context.Background(), checkTimeout)
		out, err = sc.run(ctx, c.Command)
		cancel()
		<-sc.slots
	}

	sc.mu.Lock()
	defer sc.mu.Unlock()
	defer delete(sc.inflight, key)
	rec := sc.desks[desk].Runs[c.ID]
	if rec == nil {
		return nil
	}
	defer sc.save(desk)
	fails := rec.Fails // a panic's retry backs off as a failed check's: the count is reset before it can come
	// a bug in what a run does with its record (sc.mu held) fails that run, retried and alerted as a check's
	// failure, and never ends the bridge (and every Desk's turn with it, at each start while the bug holds)
	defer func() {
		if p := recover(); p != nil {
			logf("[schedule] %s/%s: panic: %v\n%s", desk, c.ID, p, debug.Stack())
			rec.Fails = fails
			res = s.failed(j, rec, now, "its run failed: an error in the bridge (bridge.log has it)", "panic")
		}
	}()
	if err != nil {
		what := "its check failed"
		var ce checkError
		if errors.As(err, &ce) {
			what += ": " + ce.what // never the command's own words: workers read the log
		}
		logf("[schedule] %s/%s: %s", desk, c.ID, what)
		return s.failed(j, rec, now, "its check failed: "+err.Error(), err.Error())
	}
	if rec.Fails >= scheduleFailsTold { // told it kept failing
		line := fmt.Sprintf(`[yoicks] schedule "%s" works again`, firstNonEmpty(c.Label, c.ID))
		s.bg.Go(func() { h.queueSchedule(line) }) // (never under sc.mu)
	}
	rec.Fails, rec.Retry = 0, 0
	lines := checkLines(out)
	if rec.Check != c.target() { // its check's first look; a Run now's goes on to send what is there
		rec.Check, rec.Told = c.target(), ""
		clear(rec.Seen)
		for _, l := range newLines(rec.Seen, lines, now) {
			rec.Seen[l].Told = true
		}
		if len(lines) > 0 {
			rec.Told = shortHash(strings.Join(lines, "\n"))
		}
		if j.step == "baseline" {
			rec.note(now, true, fmt.Sprintf("took its check's output as told (%s): only what comes after wakes its Desk", plural(len(lines), "line")), false)
			logf("[schedule] %s/%s: baseline taken", desk, c.ID)
			return rec.Result
		}
	}

	// a Run now sends all its check gives, what was told before too
	var found, told, more, outHash string
	var data, fresh []string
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
			found = "found " + plural(len(fresh)+left, what)
			if left > 0 {
				more = plural(left, "more "+what) + rest
			}
		}
	case len(lines) == 0:
		rec.Told = "" // nothing now: the same output again later is news again
	case manual || shortHash(strings.Join(lines, "\n")) != rec.Told:
		outHash = shortHash(strings.Join(lines, "\n"))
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
			s.activity.Add(desk, ActivityEvent{Kind: "schedule_quiet", Text: firstNonEmpty(c.Label, c.ID)})
		}
		rec.note(now, true, text, false)
		return rec.Result
	}
	if found != "" {
		told = strings.TrimPrefix(found, "found ")
	}
	block := scheduleMessage(c, now, msTime(rec.Woke), found, data, more, manual)
	rec.Pending, rec.PendLines, rec.PendOut, rec.PendText = block, fresh, outHash, told
	rec.note(now, true, "on its way to its Desk: "+told, false)
	sc.mu.Unlock()
	queuedOK := h.queueSchedule(block)
	sc.mu.Lock()
	if !queuedOK && rec.Pending == block {
		rec.unqueue()
		rec.note(now, true, "not sent: its Desk stopped meanwhile", false)
	} else if queuedOK {
		first, _, _ := strings.Cut(block, "\n")
		s.activity.Add(desk, ActivityEvent{Kind: "schedule_woke", Text: firstNonEmpty(c.Label, c.ID), Detail: &told, Notice: &first})
	}
	logf("[schedule] %s/%s: wake-up queued", desk, c.ID)
	result := *rec.Result
	return &result
}

// failed is a run that failed: tried again after scheduleRetry, the same failure (key) alerted once a day, and its
// Desk woken once it has failed scheduleFailsTold times in a row (the failure a data line: its words may be the
// command's); sc.mu held.
func (s *server) failed(j schedJob, rec *schedRun, now time.Time, text, key string) *ScheduleResult {
	rec.Fails++
	rec.Retry = now.Add(scheduleRetry[min(rec.Fails, len(scheduleRetry))-1]).UnixMilli()
	rec.note(now, false, text, false)
	if rec.Fails == scheduleFailsTold {
		block := fmt.Sprintf("[yoicks] schedule \"%s\" keeps failing (%d runs in a row); its last failure:\n[yoicks] > %s",
			firstNonEmpty(j.c.Label, j.c.ID), rec.Fails, clip(text, 300))
		s.bg.Go(func() { s.headless[j.d.Name].queueSchedule(block) }) // (never under sc.mu)
	}
	if rec.alert(key, now) {
		s.activity.Add(j.d.Name, ActivityEvent{Kind: "schedule_failed", Text: firstNonEmpty(j.c.Label, j.c.ID), Detail: &text})
		msg := fmt.Sprintf("schedule %q: %s", firstNonEmpty(j.c.Label, j.c.ID), text)
		s.bg.Go(func() { s.broadcastAlert(j.d, "schedule", msg) })
	}
	return rec.Result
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

// runScheduleRoute is POST /api/orchestrators/:name/schedules/:id/run, the app's Run now: the schedule
// as config.json has it now, at once (not its time, nor the hourly limit), while its Desk runs. It
// answers once the run is done: {result}.
func (s *server) runScheduleRoute(w http.ResponseWriter, name, id string) {
	h := s.headless[name]
	if h == nil {
		jsonError(w, http.StatusNotFound, "not_found", "no such orchestrator")
		return
	}
	file, _, problem, readable := diskConfig(s.cfg.File, s.cfg.DataDir)
	if !readable {
		jsonError(w, http.StatusConflict, "config_unreadable", problem)
		return
	}
	defs := fileSchedules(file)
	i := slices.IndexFunc(defs[name], func(c ConfigSchedule) bool { return c.ID == id })
	if i < 0 {
		jsonError(w, http.StatusNotFound, "not_found", "no such schedule")
		return
	}
	c := defs[name][i]
	switch {
	case c.Problem != "":
		jsonError(w, http.StatusConflict, "problem", c.Problem)
		return
	case !c.Enabled:
		jsonError(w, http.StatusConflict, "off", "it is off: turn it on first")
		return
	}
	s.takeDefs(defs)
	sc, now := s.sched, s.sched.now()
	up, pending := h.wantsToRun(), sc.pendingOf(name, id)
	queued := map[string]bool{pending: pending != "" && h.hasWake(pending)}
	sc.mu.Lock()
	rec := sc.record(name, c, now)
	sc.settle(rec, queued, now)
	step, err := sc.decide(name, c, rec, now, up, true)
	sc.save(name)
	sc.mu.Unlock()
	if err != nil {
		sendError(w, err)
		return
	}
	result := s.execute(schedJob{h.def, c, step}, now, true)
	s.broadcastState()
	jsonOK(w, struct {
		OK     bool            `json:"ok"`
		Result *ScheduleResult `json:"result"`
	}{true, result})
}

// checkError is a check that didn't give an answer: what went wrong, and (detail, the app's only:
// the command's own words may hold anything) what it said.
type checkError struct{ what, detail string }

func (e checkError) Error() string {
	if e.detail == "" {
		return e.what
	}
	return e.what + ": " + e.detail
}

// headBuffer keeps the first max bytes written, taking the rest without keeping it (cappedBuffer's
// failed write would end the command early).
type headBuffer struct {
	b   []byte
	max int
}

func (c *headBuffer) Write(p []byte) (int, error) {
	if room := c.max - len(c.b); room > 0 {
		c.b = append(c.b, p[:min(room, len(p))]...)
	}
	return len(p), nil
}

// runCheck runs a check's command, one line or a script, with /bin/sh -c, the command alone (nothing
// of the schedule is put into it); one starting with #! on that line's interpreter (checkScript). As
// the bridge's user, with its environment, in the home dir, no input; in a process
// group of its own, killed whole at checkTimeout and once the command is done (what it left running
// in the background goes with it), and, on Linux, when the bridge ends. The answer is its output (the
// first checkOutputMax bytes) when it exits 0.
func runCheck(ctx context.Context, command string) ([]byte, error) {
	argv, file := []string{"/bin/sh", "-c", command}, ""
	if strings.HasPrefix(command, "#!") {
		var err error
		if file, err = checkScript(command); err != nil {
			return nil, checkError{"it could not run", err.Error()}
		}
		defer os.Remove(file)
		// as Linux reads a #! line: the interpreter, the rest of the line as one argument, then the script's file (so
		// the file needs no exec bit, nor a temp dir that allows one)
		line, _, _ := strings.Cut(command[2:], "\n")
		line = strings.TrimSpace(line)
		argv = []string{line, file}
		if i := strings.IndexAny(line, " \t"); i >= 0 {
			argv = []string{line[:i], strings.TrimSpace(line[i:]), file}
		}
	}
	cmd := exec.CommandContext(ctx, argv[0], argv[1:]...)
	cmd.Dir = osHomedir()
	cmd.Env = append(cmd.Environ(), "YOICKS_BIN="+selfExe) // Environ: with PWD, as Dir; YOICKS_BIN: `"$YOICKS_BIN" todo-status <desk>`
	cmd.SysProcAttr = childSysProcAttr()
	cmd.Cancel = func() error { return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL) }
	cmd.WaitDelay = time.Second
	out, stderr := &headBuffer{max: checkOutputMax}, &tailWriter{}
	cmd.Stdout, cmd.Stderr = out, stderr
	// Pdeathsig fires when the thread that started the command ends: this one is kept until it has
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	err := cmd.Run()
	if cmd.Process != nil {
		syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
	}
	var ee *exec.ExitError
	switch {
	case ctx.Err() != nil:
		return nil, checkError{fmt.Sprintf("no answer within %s", checkTimeout), ""}
	case errors.As(err, &ee):
		lines := checkLines([]byte(stderr.String()))
		detail := ""
		if len(lines) > 0 {
			detail = lines[len(lines)-1]
			if file != "" { // its interpreter may name the file, a new one each run: the same failure reads the same (one alert)
				detail = strings.ReplaceAll(detail, file, "script")
			}
			if r := []rune(detail); len(r) > 200 {
				detail = string(r[:200]) + "…"
			}
		}
		return nil, checkError{fmt.Sprintf("it exited with %d", ee.ExitCode()), detail}
	case err != nil:
		return nil, checkError{"it could not run", err.Error()}
	}
	return out.b, nil
}

// checkScript writes a #! check to a temp file of its own (0600, the bridge's TMPDIR), its last line ended, for its
// interpreter to read; the caller removes it.
func checkScript(command string) (string, error) {
	f, err := os.CreateTemp("", "yoicks-check-*")
	if err != nil {
		return "", err
	}
	_, err = f.WriteString(command + "\n")
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		os.Remove(f.Name())
		return "", err
	}
	return f.Name(), nil
}
