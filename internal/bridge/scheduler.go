package bridge

// Schedules, the part that runs them (schedule.go is the pure part). Each minute the bridge reads
// the Homes' schedules from config.json (no restart: a save, from the app or by hand, counts from
// the next minute) and runs what is due: its check, a command line the bridge runs itself (no turn
// of the Home's), and, when that finds what its Home wasn't told yet
// or there is no check, a wake-up through the Home's own queue, as a worker's: behind an open
// question, written mid-turn, kept across a crash. A Home that isn't meant to run (stopped, or in
// error) is never started and gets nothing: an `at` waits for its start (scheduleCatchUp at most),
// an `every` goes on to its next time. What each schedule did is kept in
// <state>/schedules/<home>.json: its last run, the lines it told, the wake-up on its way.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"syscall"
	"time"
)

const (
	checkTimeout   = 30 * time.Second
	checkOutputMax = 64 << 10 // what of a check's output is read
	// an `at` that couldn't run at its time (the bridge down, the PC asleep, its Home stopped) runs
	// once when it can, this late at most
	scheduleCatchUp = 12 * time.Hour
	// how many wake-ups a Home's schedules may write in an hour: past it, a due run waits (a
	// mistaken schedule, or one a leaked token set, can't spend the account's turns)
	scheduleWakesPerHour = 6
	scheduleRetell       = 24 * time.Hour // the same failure is alerted again this much later at the soonest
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
	ID string `json:"id"`
	// when it runs next (ms; in the past: due, and waiting); null: it doesn't (off, a problem, a wake-up on its way)
	NextAt *int64          `json:"nextAt"`
	Last   *ScheduleResult `json:"last"`
}

// schedRun is what a schedule did, as saved.
type schedRun struct {
	When string `json:"when"` // its times as when.key() gave them: changed, they count from then
	Last int64  `json:"last"` // ms: its last run done (or when its times were set): it runs next at the first time after
	Woke int64  `json:"woke,omitempty"`
	// its check's baseline (ScheduleFields.target): another (a new schedule, another check) takes
	// one again, so what is there already never wakes the Home
	Check string               `json:"check,omitempty"`
	Seen  map[string]*seenLine `json:"seen,omitempty"` // new_lines
	Told  string               `json:"told,omitempty"` // change: the output its Home was last told (shortHash)
	// the wake-up queued and not written yet, and what it tells: marked told once written (written)
	Pending   string          `json:"pending,omitempty"`
	PendLines []string        `json:"pendLines,omitempty"`
	PendOut   string          `json:"pendOut,omitempty"`
	PendText  string          `json:"pendText,omitempty"`
	Fails     int             `json:"fails,omitempty"`
	Retry     int64           `json:"retry,omitempty"` // ms: no try before
	ErrTold   string          `json:"errTold,omitempty"`
	ErrAt     int64           `json:"errAt,omitempty"`
	Result    *ScheduleResult `json:"result,omitempty"`
}

// note sets its result; a hold said again keeps its time (it is said each minute until it ends).
func (r *schedRun) note(now time.Time, ok bool, text string, hold bool) {
	if hold && r.Result != nil && r.Result.OK == ok && r.Result.Text == text {
		return
	}
	r.Result = &ScheduleResult{At: now.UnixMilli(), OK: ok, Text: text}
}

type schedHome struct {
	Runs map[string]*schedRun `json:"runs"`
	Woke []int64              `json:"woke,omitempty"` // ms: the wake-ups its schedules wrote within the last hour
}

type scheduler struct {
	dir   string // <state>/schedules
	mu    sync.Mutex
	homes map[string]*schedHome
	defs  map[string][]ConfigSchedule // config.json's at the last look, by Home
	sem   chan struct{}               // one look, or Run now, at a time
	run   func(ctx context.Context, command string) ([]byte, error)
	now   func() time.Time // its time (tests: one they set)
}

func newScheduler(stateDir string, names []string) *scheduler {
	sc := &scheduler{dir: filepath.Join(stateDir, "schedules"), homes: map[string]*schedHome{}, defs: map[string][]ConfigSchedule{},
		sem: make(chan struct{}, 1), run: runCheck, now: time.Now}
	for _, name := range names {
		h := &schedHome{}
		if b, err := os.ReadFile(filepath.Join(sc.dir, name+".json")); err == nil && json.Unmarshal(b, h) != nil {
			logf("[schedule] %s's records can't be read: its schedules count afresh", name)
			h = &schedHome{}
		}
		if h.Runs == nil {
			h.Runs = map[string]*schedRun{}
		}
		sc.homes[name] = h
	}
	return sc
}

// save writes a Home's records; sc.mu held. Best-effort, as the runner's.
func (sc *scheduler) save(home string) {
	b, _ := json.Marshal(sc.homes[home])
	if os.MkdirAll(sc.dir, 0o700) == nil {
		writeFile0600(filepath.Join(sc.dir, home+".json"), b)
	}
}

// setDefs takes the file's schedules: the records of one gone, off or with a problem are dropped,
// so it begins afresh once it runs again (its times from then, a new baseline).
func (sc *scheduler) setDefs(defs map[string][]ConfigSchedule) {
	sc.mu.Lock()
	defer sc.mu.Unlock()
	sc.defs = defs
	for name, h := range sc.homes {
		n := len(h.Runs)
		for id := range h.Runs {
			if !slices.ContainsFunc(defs[name], func(c ConfigSchedule) bool { return c.ID == id && c.Enabled && c.Problem == "" }) {
				delete(h.Runs, id)
			}
		}
		if len(h.Runs) != n {
			sc.save(name)
		}
	}
}

// record is a schedule's record, made or counted afresh when its times changed; sc.mu held.
func (sc *scheduler) record(home string, c ConfigSchedule, now time.Time) *schedRun {
	h := sc.homes[home]
	rec := h.Runs[c.ID]
	if rec == nil {
		rec = &schedRun{}
		h.Runs[c.ID] = rec
	}
	if key := c.when.key(); rec.When != key {
		rec.When, rec.Last = key, now.UnixMilli()
	}
	return rec
}

// views is a Home's schedules for clients, in config.json's order.
func (sc *scheduler) views(home string) []ScheduleView {
	out := []ScheduleView{}
	if sc == nil {
		return out
	}
	sc.mu.Lock()
	defer sc.mu.Unlock()
	now := sc.now()
	for _, c := range sc.defs[home] {
		v := ScheduleView{ID: c.ID}
		rec := sc.homes[home].Runs[c.ID]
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

// written marks the schedules whose wake-up is among those just written to the Home (the runner's
// queue, under its lock: a look never holds sc.mu while it calls the runner), and whether any was.
func (sc *scheduler) written(home string, blocks []string, at time.Time) bool {
	sc.mu.Lock()
	defer sc.mu.Unlock()
	h := sc.homes[home]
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
		rec.note(at, true, "woke its Home: "+rec.PendText, false)
		rec.Pending, rec.PendLines, rec.PendOut, rec.PendText = "", nil, "", ""
		h.Woke = append(recentWakes(h.Woke, at), ms)
		any = true
	}
	if any {
		sc.save(home)
	}
	return any
}

// recentWakes is the wake-ups within the hour before now.
func recentWakes(woke []int64, now time.Time) []int64 {
	return slices.DeleteFunc(slices.Clone(woke), func(ms int64) bool { return now.UnixMilli()-ms >= time.Hour.Milliseconds() })
}

var (
	errScheduleQueued = &LifecycleError{Status: 409, Code: "pending", Message: "its last run's wake-up is on its way to the Home: try again once it got it"}
	errScheduleBusy   = &LifecycleError{Status: 409, Code: "busy", Message: "another schedule's check is running: try again in a moment"}
)

// lookSchedules is the minute's look: each Home's schedules, from config.json as it is now.
// A file that doesn't parse runs none (Settings says why).
func (s *server) lookSchedules(now time.Time) {
	file, _, _, readable := diskConfig(s.cfg.File)
	if !readable {
		s.sched.setDefs(map[string][]ConfigSchedule{})
		return
	}
	defs := fileSchedules(file)
	s.sched.setDefs(defs)
	for _, d := range s.cfg.Orchestrators {
		for _, c := range defs[d.Name] {
			if c.Enabled && c.Problem == "" {
				s.runSchedule(d, c, now, false)
			}
		}
	}
}

// lookSoon is a look now when none runs (after a save from the app: a new schedule's baseline is
// taken at once, and the State shows its next time).
func (s *server) lookSoon() {
	select {
	case s.sched.sem <- struct{}{}:
		s.bg.Go(func() { defer func() { <-s.sched.sem }(); s.lookSchedules(s.sched.now()) })
	default:
	}
}

// runSchedule runs c of d's Home when it is due (manual: now, the user's Run now; its errors are
// for that one): its check, then its wake-up. The answer is what it did (nil: nothing was due).
// Never with sc.mu held across a call to the runner, which calls written under its own lock.
func (s *server) runSchedule(d OrchestratorDef, c ConfigSchedule, now time.Time, manual bool) (*ScheduleResult, error) {
	sc, h := s.sched, s.headless[d.Name]
	target := c.target()
	// a wake-up queued earlier is still queued, written (written has marked it) or gone with the queue
	// (a Stop or Clear): then this run is due again
	sc.mu.Lock()
	pending := sc.record(d.Name, c, now).Pending
	sc.mu.Unlock()
	queued := pending != "" && h.hasWake(pending)
	up := h.wantsToRun()

	sc.mu.Lock()
	rec := sc.record(d.Name, c, now)
	if rec.Pending == pending && pending != "" && !queued {
		rec.Pending, rec.PendLines, rec.PendOut = "", nil, ""
		rec.note(now, true, "not delivered: its Home was stopped or cleared first", false)
	}
	step, err := s.scheduleStep(d.Name, c, rec, target, now, up, manual)
	if step == "" {
		sc.save(d.Name)
		sc.mu.Unlock()
		return rec.Result, err
	}
	sc.mu.Unlock()

	var out []byte
	if c.Command != "" {
		ctx, cancel := context.WithTimeout(context.Background(), checkTimeout)
		out, err = sc.run(ctx, c.Command)
		cancel()
	}

	sc.mu.Lock()
	defer sc.mu.Unlock()
	defer sc.save(d.Name)
	if err != nil {
		rec.Fails++
		rec.Retry = now.Add(scheduleRetry[min(rec.Fails, len(scheduleRetry))-1]).UnixMilli()
		rec.note(now, false, "its check failed: "+err.Error(), false)
		var ce checkError
		what := "its check failed"
		if errors.As(err, &ce) {
			what += ": " + ce.what // the log never gets the command's own words: workers read it
		}
		logf("[schedule] %s/%s: %s", d.Name, c.ID, what)
		if err.Error() != rec.ErrTold || now.UnixMilli()-rec.ErrAt >= scheduleRetell.Milliseconds() {
			rec.ErrTold, rec.ErrAt = err.Error(), now.UnixMilli()
			msg := fmt.Sprintf("schedule %q: %s", firstNonEmpty(c.Label, c.ID), rec.Result.Text)
			s.bg.Go(func() { s.broadcastAlert(d, "schedule", msg) })
		}
		return rec.Result, nil
	}
	rec.Fails, rec.Retry = 0, 0
	lines := checkLines(out)
	if step == "baseline" {
		rec.Check, rec.Seen, rec.Told = target, map[string]*seenLine{}, ""
		for _, l := range newLines(rec.Seen, lines, now) {
			rec.Seen[l].Told = true
		}
		if len(lines) > 0 {
			rec.Told = shortHash(strings.Join(lines, "\n"))
		}
		rec.note(now, true, fmt.Sprintf("took its check's output as told (%s): only what comes after wakes its Home", plural(len(lines), "line")), false)
		logf("[schedule] %s/%s: baseline taken", d.Name, c.ID)
		return rec.Result, nil
	}

	var found, told string
	var data, fresh []string
	var more int
	var outHash string
	switch {
	case c.Command == "":
		told = "its instruction"
	case c.WakeOn == "new_lines":
		if fresh = newLines(rec.Seen, lines, now); len(fresh) > 0 {
			data, more = dataLines(fresh)
			found = "found " + plural(len(fresh), "new line")
		}
	case len(lines) == 0:
		rec.Told = "" // nothing now: the same output again later is news again
	case shortHash(strings.Join(lines, "\n")) != rec.Told:
		outHash = shortHash(strings.Join(lines, "\n"))
		data, more = dataLines(lines)
		found = "gave a new output (" + plural(len(lines), "line") + ")"
	}
	if c.Command != "" && found == "" {
		if !manual {
			rec.Last = now.UnixMilli()
		}
		rec.note(now, true, "nothing new ("+plural(len(lines), "line")+", none untold)", false)
		return rec.Result, nil
	}
	if found != "" {
		told = strings.TrimPrefix(found, "found ")
	}
	block := scheduleMessage(c, now, msTime(rec.Woke), found, data, more, manual)
	rec.Pending, rec.PendLines, rec.PendOut, rec.PendText = block, fresh, outHash, told
	rec.note(now, true, "on its way to its Home: "+told, false)
	sc.mu.Unlock()
	queuedOK := h.queueSchedule(block)
	sc.mu.Lock()
	if !queuedOK && rec.Pending == block {
		rec.Pending, rec.PendLines, rec.PendOut = "", nil, ""
		rec.note(now, true, "not sent: its Home stopped meanwhile", false)
	}
	logf("[schedule] %s/%s: wake-up queued", d.Name, c.ID)
	return rec.Result, nil
}

// scheduleStep is what a run of c does now: "" (nothing: not due, held, or err for a Run now),
// "baseline" (its check's output taken as told) or "run"; sc.mu held.
func (s *server) scheduleStep(home string, c ConfigSchedule, rec *schedRun, target string, now time.Time, up, manual bool) (string, error) {
	switch {
	case rec.Pending != "":
		if manual {
			return "", errScheduleQueued
		}
		return "", nil
	case manual && !up:
		return "", &LifecycleError{Status: 409, Code: "not_running", Message: "its Home isn't running: start it first"}
	case target != "" && rec.Check != target:
		if !manual && rec.Retry > now.UnixMilli() {
			return "", nil
		}
		return "baseline", nil
	case manual:
		return "run", nil
	}
	due := c.when.next(time.UnixMilli(rec.Last))
	stamp := func(t time.Time) string { return t.In(c.when.loc).Format("Jan 2 15:04") }
	switch {
	case due.After(now):
		return "", nil
	case c.At != "" && now.Sub(due) > scheduleCatchUp:
		rec.Last = now.UnixMilli()
		rec.note(now, true, "missed its "+stamp(due)+": the bridge or its Home wasn't running", false)
		return "", nil
	case !up && c.At != "":
		rec.note(now, true, "waits for its Home to start (until "+stamp(due.Add(scheduleCatchUp))+")", true)
		return "", nil
	case !up:
		rec.Last = now.UnixMilli()
		rec.note(now, true, "skipped: its Home isn't running", true)
		return "", nil
	case rec.Retry > now.UnixMilli():
		return "", nil
	}
	h := s.sched.homes[home]
	n := len(recentWakes(h.Woke, now))
	for _, r := range h.Runs {
		if r.Pending != "" {
			n++
		}
	}
	if n >= scheduleWakesPerHour {
		rec.note(now, true, fmt.Sprintf("held: its Home's schedules woke it %d times in the last hour", scheduleWakesPerHour), true)
		return "", nil
	}
	return "run", nil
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
// as config.json has it now, at once (not its time, nor the hourly limit), while its Home runs. It
// answers once the run is done: {result}.
func (s *server) runScheduleRoute(w http.ResponseWriter, name, id string) {
	h := s.headless[name]
	if h == nil {
		jsonError(w, http.StatusNotFound, "not_found", "no such orchestrator")
		return
	}
	select {
	case s.sched.sem <- struct{}{}:
		defer func() { <-s.sched.sem }()
	case <-time.After(checkTimeout + 5*time.Second):
		sendError(w, errScheduleBusy)
		return
	}
	file, _, problem, readable := diskConfig(s.cfg.File)
	if !readable {
		jsonError(w, http.StatusConflict, "config_unreadable", problem)
		return
	}
	defs := fileSchedules(file)
	i := slices.IndexFunc(defs[name], func(c ConfigSchedule) bool { return c.ID == id })
	if i < 0 {
		jsonError(w, http.StatusNotFound, "not_found", "no such schedule in config.json")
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
	s.sched.setDefs(defs)
	result, err := s.runSchedule(h.def, c, s.sched.now(), true)
	if err != nil {
		sendError(w, err)
		return
	}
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

// runCheck runs a check's command line with /bin/sh -c, the line alone (nothing of the schedule is
// put into it): as the bridge's user, with its environment, in the home dir, no input; its own
// process group, killed whole at checkTimeout (and, on Linux, when the bridge ends). The answer is
// its output (the first checkOutputMax bytes) when it exits 0.
func runCheck(ctx context.Context, command string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, "/bin/sh", "-c", command)
	cmd.Dir = osHomedir()
	cmd.SysProcAttr = childSysProcAttr()
	cmd.Cancel = func() error { return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL) }
	cmd.WaitDelay = time.Second
	out, stderr := &headBuffer{max: checkOutputMax}, &tailWriter{}
	cmd.Stdout, cmd.Stderr = out, stderr
	// Pdeathsig fires when the thread that started the command ends: this one is kept until it has
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	err := cmd.Run()
	var ee *exec.ExitError
	switch {
	case ctx.Err() != nil:
		return nil, checkError{fmt.Sprintf("no answer within %s", checkTimeout), ""}
	case errors.As(err, &ee):
		lines := checkLines([]byte(stderr.String()))
		detail := ""
		if len(lines) > 0 {
			detail = lines[len(lines)-1]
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
