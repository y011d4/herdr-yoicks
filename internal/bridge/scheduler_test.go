package bridge

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// schedBridge is a headless Home (h1, on fakeclaude) whose config.json has the schedules given, and
// whose checks are a stand-in: out (or fail) is their answer; ran, the command lines run.
type schedBridge struct {
	*hlBridge
	out  string
	fail error
	ran  []string
	env  []string     // the last check's environment
	at   atomic.Int64 // the scheduler's time (ms)
}

func startSchedules(t *testing.T, schedules string) *schedBridge {
	t.Helper()
	return startSchedulesEnv(t, schedules, nil)
}

// startSchedulesEnv is startSchedules with its Home's env.
func startSchedulesEnv(t *testing.T, schedules string, env map[string]string) *schedBridge {
	t.Helper()
	b := &schedBridge{hlBridge: startHeadless(t, t.TempDir(), env, nil)}
	b.srv.cfg.File = filepath.Join(t.TempDir(), "config.json")
	b.setSchedules(t, schedules)
	b.srv.sched.mu.Lock() // the State's pushes read it meanwhile
	b.srv.sched.now = func() time.Time { return time.UnixMilli(b.at.Load()).UTC() }
	b.srv.sched.mu.Unlock()
	b.srv.sched.run = func(_ context.Context, command string, env []string) ([]byte, error) {
		b.ran, b.env = append(b.ran, command), env
		return []byte(b.out), b.fail
	}
	return b
}

func (b *schedBridge) setSchedules(t *testing.T, schedules string) {
	t.Helper()
	if err := os.WriteFile(b.srv.cfg.File, []byte(`{"orchestrators": [{"name": "h1", "label": "H1", "schedules": `+schedules+`}]}`), 0o600); err != nil {
		t.Fatal(err)
	}
}

// lookAt is the minute's look at t.
func (b *schedBridge) lookAt(t time.Time) {
	b.at.Store(t.UnixMilli())
	b.srv.lookSchedules(t)
}

func (b *schedBridge) look(at string) { b.lookAt(utcAt(at)) }

// result is what schedule id did last ("" = nothing yet), and its next time as MM-DD HH:MM UTC ("-": none).
func (b *schedBridge) result(id string) (string, string) {
	for _, v := range b.srv.sched.views("h1") {
		if v.ID != id {
			continue
		}
		text, next := "", "-"
		if v.Last != nil {
			text = v.Last.Text
		}
		if v.NextAt != nil {
			next = time.UnixMilli(*v.NextAt).UTC().Format("01-02 15:04")
		}
		return text, next
	}
	return "gone", "-"
}

// heads is the first lines of the schedule wake-ups the Home got so far, once n have come.
func (b *schedBridge) heads(t *testing.T, n int) []string {
	t.Helper()
	var got []string
	waitUntil(t, 10*time.Second, "the schedules' wake-ups", func() bool {
		b.clock.Advance(wakeCoalesce)
		got = b.wakesWith(t, `[yoicks] schedule "`)
		return len(got) >= n
	})
	return got
}

func utcAt(s string) time.Time {
	v, _ := time.Parse("2006-01-02 15:04:05", s)
	return v
}

// turnTold waits until the turn a wake-up started has ended and been told on the PC (H1 → done): told through the
// server's bg from the child's goroutine, an Add that mustn't come while a test Waits on bg (the race detector caught
// one on a slow runner).
func (b *schedBridge) turnTold(t *testing.T) {
	t.Helper()
	waitUntil(t, 5*time.Second, "its turn's end told", func() bool {
		return slices.ContainsFunc(b.world.Notifications(), func(n map[string]any) bool { return n["title"] == "H1 → done" })
	})
}

// A check's first look takes what is there as told; then only what is new wakes the Home, once
// written; nothing new wakes nothing; a schedule without a check sends its instruction at its time.
func TestSchedulesWakeTheHome(t *testing.T) {
	b := startSchedules(t, `[
	  {"id": "digest", "label": "Evening summary", "at": "09:00", "tz": "UTC", "prompt": "Sum up the day."},
	  {"id": "reviews", "every": 5, "between": ["09:00", "19:00"], "tz": "UTC", "command": "list prs", "wake_on": "new_lines", "prompt": "Review each."}
	]`)
	b.start(t)
	b.waitStatus(t, "idle")
	b.out = "https://github.com/o/r/pull/1\nhttps://github.com/o/r/pull/2"

	t0 := utcAt("2026-11-30 08:58:20")
	b.lookAt(t0)
	if text, next := b.result("reviews"); !strings.HasPrefix(text, "took its check's output as told (2 lines)") || next != "11-30 09:00" || !slices.Equal(b.ran, []string{"list prs"}) {
		t.Fatalf("baseline: %q %s %q", text, next, b.ran)
	}
	if text, next := b.result("digest"); text != "" || next != "11-30 09:00" {
		t.Fatalf("digest: %q %s", text, next)
	}

	// 09:00: both are due; one new PR
	b.out += "\nhttps://github.com/o/r/pull/3"
	t1 := utcAt("2026-11-30 09:00:30")
	b.lookAt(t1)
	if text, next := b.result("reviews"); text != "on its way to its Home: 1 new line" || next != "-" {
		t.Fatalf("queued: %q %s", text, next)
	}
	heads := b.heads(t, 2) // in one message, in either order: the two ran side by side
	if !sameSet(heads, []string{`[yoicks] schedule "Evening summary" at 2026-11-30 09:00 UTC`,
		`[yoicks] schedule "reviews" at 2026-11-30 09:00 UTC: its check found 1 new line`}) {
		t.Fatalf("%q", heads)
	}
	if data := b.wakesWith(t, "[yoicks] > "); !slices.Equal(data, []string{"[yoicks] > https://github.com/o/r/pull/3"}) {
		t.Errorf("data %q", data)
	}
	if ins := b.wakesWith(t, "[yoicks] the user's instruction for it: "); len(ins) != 2 || !slices.Contains(ins, "[yoicks] the user's instruction for it: Review each.") {
		t.Errorf("%q", ins)
	}
	waitUntil(t, 5*time.Second, "the run marked told", func() bool { text, _ := b.result("reviews"); return text == "woke its Home: 1 new line" })
	if _, next := b.result("digest"); next != "12-01 09:00" {
		t.Errorf("digest next %s", next)
	}

	// 09:05: the same PRs: nothing; 09:06: not due
	b.look("2026-11-30 09:05:30")
	b.look("2026-11-30 09:06:30")
	if text, next := b.result("reviews"); text != "nothing new (3 lines, none untold)" || next != "11-30 09:10" || len(b.ran) != 3 {
		t.Errorf("%q %s %d", text, next, len(b.ran))
	}

	// a failing check: alerted once, tried again later (1, then 2 minutes), the same failure not alerted again
	b.fail = checkError{"it exited with 1", "gh: not logged in"}
	b.look("2026-11-30 09:10:30")
	b.look("2026-11-30 09:11:00") // within its retry: not run
	b.look("2026-11-30 09:11:40")
	if text, _ := b.result("reviews"); text != "its check failed: it exited with 1: gh: not logged in" || len(b.ran) != 5 {
		t.Errorf("%q, %d runs", text, len(b.ran))
	}
	b.turnTold(t)
	b.srv.bg.Wait()
	var alerts []string
	for _, n := range b.world.Notifications() {
		if n["title"] == "H1: schedule" {
			alerts = append(alerts, n["body"].(string))
		}
	}
	if !slices.Equal(alerts, []string{`schedule "reviews": its check failed: it exited with 1: gh: not logged in`}) {
		t.Errorf("%q", alerts)
	}
	b.fail = nil
	b.look("2026-11-30 09:13:39") // its retry, 2 minutes after the second failure: not yet
	b.look("2026-11-30 09:13:40") // then, before its next slot (09:15)
	if text, _ := b.result("reviews"); text != "nothing new (3 lines, none untold)" || len(b.ran) != 6 {
		t.Errorf("the retry: %q, %d runs", text, len(b.ran))
	}
	b.look("2026-11-30 09:14:40")
	b.look("2026-11-30 09:15:10")
	if len(b.ran) != 7 {
		t.Errorf("%d runs", len(b.ran))
	}

	// another command: a new baseline, nothing woken
	b.setSchedules(t, `[{"id": "reviews", "every": 5, "tz": "UTC", "command": "list prs --all", "wake_on": "new_lines", "prompt": "Review each."}]`)
	b.out += "\nhttps://github.com/o/r/pull/4"
	b.look("2026-11-30 09:16:10")
	if text, _ := b.result("reviews"); !strings.HasPrefix(text, "took its check's output as told (4 lines)") {
		t.Errorf("%q", text)
	}
	if text, _ := b.result("digest"); text != "gone" {
		t.Errorf("digest left the file: %q", text)
	}
}

// A Home that isn't running is never started: an `at` waits for its start (12 h at most), an
// `every` goes on to its next time; a wake-up a Stop or Clear dropped is sent again.
func TestSchedulesAndAStoppedHome(t *testing.T) {
	b := startSchedules(t, `[
	  {"id": "digest", "at": "09:00", "tz": "UTC", "prompt": "Sum up."},
	  {"id": "ping", "every": 60, "tz": "UTC", "command": "status", "prompt": "Look."}
	]`)
	b.out = "fine"
	b.look("2026-11-30 08:30:00") // ping's baseline, the Home stopped
	b.look("2026-11-30 09:00:30")
	if text, next := b.result("digest"); text != "waits for its Home to start (until Nov 30 21:00)" || next != "11-30 09:00" {
		t.Errorf("digest: %q %s", text, next)
	}
	if text, next := b.result("ping"); text != "skipped: its Home isn't running" || next != "11-30 10:00" || len(b.ran) != 1 {
		t.Errorf("ping: %q %s %d", text, next, len(b.ran))
	}
	h := b.srv.headless["h1"]
	h.mu.Lock()
	queued := len(h.wakes)
	h.mu.Unlock()
	if queued != 0 {
		t.Errorf("a stopped Home got %d wake-up(s)", queued)
	}

	// started at 10:30: the digest comes once, late; ping's output changed while it was stopped
	b.start(t)
	b.waitStatus(t, "idle")
	b.out = "broken"
	b.look("2026-11-30 10:30:00")
	if heads := b.heads(t, 2); !sameSet(heads, []string{`[yoicks] schedule "digest" at 2026-11-30 10:30 UTC`,
		`[yoicks] schedule "ping" at 2026-11-30 10:30 UTC: its check gave a new output (1 line)`}) {
		t.Fatalf("%q", heads)
	}
	waitUntil(t, 5*time.Second, "the digest marked", func() bool { text, _ := b.result("digest"); return text == "woke its Home: its instruction" })

	// queued, then cleared before it was written: sent again, to the new session
	b.look("2026-12-01 09:00:20")
	if status, body := b.post(t, "clear", ""); status != 200 {
		t.Fatalf("clear: %d %s", status, body)
	}
	b.waitStatus(t, "idle")
	b.look("2026-12-01 09:01:20")
	heads := b.heads(t, 3)
	if heads[2] != `[yoicks] schedule "digest" at 2026-12-01 09:01 UTC (it last woke you 2026-11-30 10:30 UTC)` {
		t.Fatalf("%q", heads)
	}

	// stopped again for longer than 12 h: that day's digest is missed
	if status, body := b.post(t, "stop", ""); status != 200 {
		t.Fatalf("stop: %d %s", status, body)
	}
	b.look("2026-12-02 21:00:40")
	if text, next := b.result("digest"); text != "missed its Dec 2 09:00: the bridge or its Home wasn't running" || next != "12-03 09:00" {
		t.Errorf("%q %s", text, next)
	}
}

// At most scheduleWakesPerHour wake-ups an hour: past them a due run waits, and runs once the hour
// has room again; the user's Run now isn't held.
// A check runs with the bridge's env and its Home's over it, but for what never reaches the Home either (herdr's).
func TestScheduleCheckGetsItsHomesEnv(t *testing.T) {
	b := startSchedulesEnv(t, `[{"id": "c", "every": 5, "tz": "UTC", "command": "list", "wake_on": "new_lines", "prompt": "x"}]`,
		map[string]string{"SLACK_API_KEY": "made-up-key", "HERDR_X": "1"})
	b.start(t)
	b.waitStatus(t, "idle")
	b.look("2026-11-30 09:00:00")
	path := slices.ContainsFunc(b.env, func(kv string) bool { return strings.HasPrefix(kv, "PATH=") })
	if len(b.ran) != 1 || !slices.Contains(b.env, "SLACK_API_KEY=made-up-key") || slices.Contains(b.env, "HERDR_X=1") || !path {
		t.Errorf("ran %v; its Home's variable %v, herdr's %v, the bridge's PATH %v", b.ran,
			slices.Contains(b.env, "SLACK_API_KEY=made-up-key"), slices.Contains(b.env, "HERDR_X=1"), path) // never the env itself: the machine's
	}
}

func TestScheduleHourlyLimit(t *testing.T) {
	b := startSchedules(t, `[{"id": "tick", "every": 1, "tz": "UTC", "prompt": "Tick."}]`)
	b.start(t)
	b.waitStatus(t, "idle")
	t0 := utcAt("2026-11-30 09:00:30")
	b.lookAt(t0) // its times count from now
	for i := 1; i <= scheduleWakesPerHour+1; i++ {
		b.lookAt(t0.Add(time.Duration(i) * time.Minute))
		b.clock.Advance(wakeCoalesce)
		waitUntil(t, 5*time.Second, "the run settled", func() bool {
			text, _ := b.result("tick")
			return strings.HasPrefix(text, "woke") || strings.HasPrefix(text, "held")
		})
	}
	if text, _ := b.result("tick"); text != "held: its Home's schedules woke it 6 times in the last hour" {
		t.Errorf("%q", text)
	}
	if got := len(b.heads(t, scheduleWakesPerHour)); got != scheduleWakesPerHour {
		t.Errorf("%d wake-ups", got)
	}
	// an hour after the first: room again
	b.lookAt(t0.Add(61*time.Minute + 10*time.Second))
	if got := len(b.heads(t, scheduleWakesPerHour+1)); got != scheduleWakesPerHour+1 {
		t.Errorf("%d wake-ups", got)
	}
}

// Run now, from the app: the schedule as config.json has it, at once, only while its Home runs.
func TestScheduleRunNow(t *testing.T) {
	b := startSchedules(t, `[
	  {"id": "digest", "at": "09:00", "prompt": "Sum up."},
	  {"id": "off", "at": "09:00", "enabled": false, "prompt": "x"},
	  {"id": "broken", "at": "9", "prompt": "x"},
	  {"id": "reviews", "every": 5, "command": "list", "wake_on": "new_lines", "prompt": "Review."}
	]`)
	b.at.Store(utcAt("2026-11-30 12:00:00").UnixMilli())
	run := func(id string) (int, string) {
		status, body, _ := b.do(t, "POST", "/api/orchestrators/h1/schedules/"+id+"/run", b.token, nil)
		return status, body
	}
	if status, body := run("digest"); status != 409 || !strings.Contains(body, "not_running") {
		t.Errorf("stopped: %d %s", status, body)
	}
	b.start(t)
	b.waitStatus(t, "idle")
	for id, want := range map[string]string{"off": `"off"`, "broken": `"problem"`, "nope": `"not_found"`} {
		if status, body := run(id); status/100 != 4 || !strings.Contains(body, want) {
			t.Errorf("%s: %d %s", id, status, body)
		}
	}
	if status, body, _ := b.do(t, "POST", "/api/orchestrators/nope/schedules/digest/run", b.token, nil); status != 404 {
		t.Errorf("%d %s", status, body)
	}
	if status, body := run("digest"); status != 200 || body != `{"ok":true,"result":{"at":`+body[len(`{"ok":true,"result":{"at":`):strings.Index(body, `,"ok"`)]+`,"ok":true,"text":"on its way to its Home: its instruction"}}` {
		t.Errorf("%d %s", status, body)
	}
	if status, body := run("digest"); status != 409 || !strings.Contains(body, `"pending"`) {
		t.Errorf("twice: %d %s", status, body)
	}
	if heads := b.heads(t, 1); !strings.HasSuffix(heads[0], ", run now by the user") {
		t.Errorf("%q", heads)
	}
	// a check's Run now: its baseline first, then what is new
	b.out = "a"
	if _, body := run("reviews"); !strings.Contains(body, "took its check") {
		t.Errorf("%s", body)
	}
	b.out = "a\nb"
	if _, body := run("reviews"); !strings.Contains(body, "on its way to its Home: 1 new line") {
		t.Errorf("%s", body)
	}
	if status, body, _ := b.do(t, "GET", "/api/orchestrators/h1/schedules/digest/run", b.token, nil); status != 404 {
		t.Errorf("GET: %d %s", status, body)
	}
}

// The command runs with sh in the home dir; a failure says its exit code and its last stderr line;
// a slow one is killed with what it started; a long output is cut, not failed.
func TestRunCheck(t *testing.T) {
	// the env it is given (its Home's over the bridge's)
	if out, err := runCheck(context.Background(), `printf %s "$YOICKS_T"`, withVars(os.Environ(), map[string]string{"YOICKS_T": "v"})); err != nil || string(out) != "v" {
		t.Errorf("env: %q %v", out, err)
	}
	home := t.TempDir()
	t.Setenv("HOME", home)
	out, err := runCheck(context.Background(), `pwd; printf 'a\tb\n'`, nil)
	if err != nil || string(out) != home+"\na\tb\n" {
		t.Errorf("%q %v", out, err)
	}
	_, err = runCheck(context.Background(), "echo one >&2; echo 'gh: not logged in' >&2; exit 4", nil)
	var ce checkError
	if !errors.As(err, &ce) || err.Error() != "it exited with 4: gh: not logged in" || ce.what != "it exited with 4" {
		t.Errorf("%v", err)
	}
	if _, err = runCheck(context.Background(), "no-such-command-here", nil); err == nil || !strings.HasPrefix(err.Error(), "it exited with 127: ") {
		t.Errorf("%v", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	begun := time.Now()
	if _, err = runCheck(ctx, "sleep 30 & sleep 30; wait", nil); err == nil || !strings.HasPrefix(err.Error(), "no answer within") || time.Since(begun) > 5*time.Second {
		t.Errorf("%v after %s", err, time.Since(begun))
	}
	if out, err = runCheck(context.Background(), "head -c 100000 /dev/zero | tr '\\0' x", nil); err != nil || len(out) != checkOutputMax {
		t.Errorf("%d %v", len(out), err)
	}
	// what it leaves running in the background is ended with it
	out, err = runCheck(context.Background(), "sleep 30 >/dev/null 2>&1 & echo $!", nil)
	pid, _ := strconv.Atoi(strings.TrimSpace(string(out)))
	if err != nil || pid <= 0 {
		t.Fatalf("%q %v", out, err)
	}
	waitUntil(t, 5*time.Second, "the background sleep ended", func() bool {
		stat, err := os.ReadFile(fmt.Sprintf("/proc/%d/stat", pid))
		return err != nil || strings.Contains(string(stat), ") Z ")
	})
}

// The time a late run is for is the latest one: a day missed doesn't cost today's (an `at`), and an
// `every` whose window has passed waits for its next one.
func TestScheduleCatchUp(t *testing.T) {
	b := startSchedules(t, `[
	  {"id": "digest", "at": "09:00", "tz": "UTC", "prompt": "Sum up."},
	  {"id": "ping", "every": 5, "between": ["09:00", "19:00"], "tz": "UTC", "command": "status", "prompt": "Look."}
	]`)
	b.start(t)
	b.waitStatus(t, "idle")
	b.out = "fine"
	b.look("2026-11-30 08:59:00")
	b.look("2026-11-30 09:00:30")
	b.heads(t, 1)
	waitUntil(t, 5*time.Second, "the digest marked", func() bool { text, _ := b.result("digest"); return strings.HasPrefix(text, "woke") })
	b.look("2026-11-30 18:55:30") // ping's last time that day
	runs := len(b.ran)
	// Wednesday 10:00, the bridge down since Monday: Wednesday's digest, not "missed"; ping's window is
	// open again, so it looks
	b.look("2026-12-02 10:00:00")
	if heads := b.heads(t, 2); heads[1] != `[yoicks] schedule "digest" at 2026-12-02 10:00 UTC (it last woke you 2026-11-30 09:00 UTC)` {
		t.Errorf("%q", heads)
	}
	if len(b.ran) != runs+1 {
		t.Errorf("ping ran %d times", len(b.ran)-runs)
	}
	// that evening, after its window: no look until the next morning
	b.look("2026-12-02 18:58:00")
	runs = len(b.ran)
	b.look("2026-12-02 20:00:00")
	if _, next := b.result("ping"); len(b.ran) != runs+0 || next != "12-03 09:00" {
		t.Errorf("after its window: %d runs, next %s", len(b.ran)-runs, next)
	}
}

// Past what one message holds, the rest of the new lines come at the next run, not never.
func TestScheduleNewLinesOverflow(t *testing.T) {
	b := startSchedules(t, `[{"id": "list", "every": 1, "tz": "UTC", "command": "ls", "wake_on": "new_lines", "prompt": "Each."}]`)
	b.start(t)
	b.waitStatus(t, "idle")
	b.look("2026-11-30 09:00:30") // baseline: nothing
	var lines []string
	for i := range maxDataLines + 5 {
		lines = append(lines, fmt.Sprintf("item-%02d", i))
	}
	b.out = strings.Join(lines, "\n")
	b.look("2026-11-30 09:01:30")
	b.heads(t, 1)
	if notes := b.wakesWith(t, "[yoicks] ("); !slices.Equal(notes, []string{"[yoicks] (5 more new lines: at its next run)"}) {
		t.Errorf("%q", notes)
	}
	waitUntil(t, 5*time.Second, "marked", func() bool { text, _ := b.result("list"); return strings.HasPrefix(text, "woke") })
	b.look("2026-11-30 09:02:30")
	if heads := b.heads(t, 2); heads[1] != `[yoicks] schedule "list" at 2026-11-30 09:02 UTC (it last woke you 2026-11-30 09:01 UTC): its check found 5 new lines` {
		t.Errorf("%q", heads)
	}
	if data := b.wakesWith(t, "[yoicks] > "); len(data) != maxDataLines+5 || data[maxDataLines] != "[yoicks] > item-20" {
		t.Errorf("%d: %q", len(data), data[maxDataLines:])
	}
}

// A schedule turned off takes its wake-up back from the queue; a config.json that doesn't parse for a
// minute stops the looks and keeps what they knew; a failure alerts once a day, each of two in turn too.
func TestScheduleOffUnreadableAndAlerts(t *testing.T) {
	on := `[{"id": "list", "every": 1, "tz": "UTC", "command": "ls", "wake_on": "new_lines", "prompt": "Each."}]`
	b := startSchedules(t, on)
	b.start(t)
	b.waitStatus(t, "idle")
	b.out = "a"
	b.look("2026-11-30 09:00:30")
	b.out = "a\nb"
	b.look("2026-11-30 09:01:30") // queued, not written yet (the clock hasn't moved)
	b.setSchedules(t, `[{"id": "list", "enabled": false, "every": 1, "tz": "UTC", "command": "ls", "wake_on": "new_lines", "prompt": "Each."}]`)
	b.look("2026-11-30 09:02:30")
	b.clock.Advance(wakeCoalesce)
	b.clock.Advance(wakeCoalesce)
	if got := b.wakesWith(t, `[yoicks] schedule "`); len(got) != 0 {
		t.Errorf("turned off, yet told: %q", got)
	}
	if text, next := b.result("list"); text != "" || next != "-" {
		t.Errorf("off: %q %s", text, next)
	}

	b.setSchedules(t, on) // on again: a new baseline
	b.look("2026-11-30 09:03:30")
	os.WriteFile(b.srv.cfg.File, []byte(`{"orchestrators": [`), 0o600)
	b.look("2026-11-30 09:04:30")
	if views := b.srv.sched.views("h1"); len(views) != 0 {
		t.Errorf("%+v", views)
	}
	b.setSchedules(t, on)
	b.out = "a\nb\nc"
	b.look("2026-11-30 09:05:30")
	if text, _ := b.result("list"); text != "on its way to its Home: 1 new line" {
		t.Errorf("after the file came back: %q (the records kept: no new baseline)", text)
	}

	b.clock.Advance(wakeCoalesce)
	waitUntil(t, 5*time.Second, "marked", func() bool { text, _ := b.result("list"); return strings.HasPrefix(text, "woke") })
	tick := utcAt("2026-11-30 09:06:30")
	for i, fail := range []error{checkError{"it exited with 1", ""}, checkError{"no answer within 30s", ""}, checkError{"it exited with 1", ""}, checkError{"no answer within 30s", ""}} {
		b.fail = fail
		b.lookAt(tick)
		tick = tick.Add(scheduleRetry[min(i+1, len(scheduleRetry))-1] + time.Second)
	}
	b.turnTold(t)
	b.srv.bg.Wait()
	var alerts []string
	for _, n := range b.world.Notifications() {
		if n["title"] == "H1: schedule" {
			alerts = append(alerts, n["body"].(string))
		}
	}
	if len(alerts) != 2 || len(b.ran) < 7 {
		t.Errorf("%d runs, alerts %q", len(b.ran), alerts)
	}
}

// PATCH /api/config's schedules: one Home's, all of them, by id (what the app doesn't know of one
// stays); never all of them by leaving the list out; a Home not in the file has none.
func TestSchedulesPatch(t *testing.T) {
	b, file := configBridge(t, `{
  "orchestrators": [
    {"name": "personal", "schedules": [
      {"id": "digest", "at": "18:00", "prompt": "Sum up.", "note": "kept"},
      {"id": "old", "at": "09:00", "prompt": "x"}
    ]}
  ]
}
`)
	rev := func() string { v, _ := b.configOf(t); return v.Rev }
	patch := func(body string) (int, string) { return b.patchConfig(t, strings.Replace(body, "REV", rev(), 1)) }
	for body, want := range map[string]string{
		`{"baseRev": "REV", "schedules": {"home": "personal"}}`:                                                                      "schedules.list",
		`{"baseRev": "REV", "schedules": {"home": "personal", "list": null}}`:                                                        "schedules.list",
		`{"baseRev": "REV", "schedules": {"home": "personal", "list": [{"id": "x"}]}}`:                                               "schedules.list[0].at",
		`{"baseRev": "REV", "schedules": {"home": "personal", "list": [{"id": "x", "at": "09:00", "prompt": "x", "argv": ["sh"]}]}}`: "baseRev",
		`{"baseRev": "REV", "schedules": {"home": "nope", "list": []}}`:                                                              "isn't in config.json",
	} {
		if status, out := patch(body); status/100 != 4 || !strings.Contains(out, want) {
			t.Errorf("%s: %d %s", body, status, out)
		}
	}
	if got, _ := os.ReadFile(file); !strings.Contains(string(got), `"old"`) {
		t.Fatalf("a refused save wrote: %s", got)
	}
	status, out := patch(`{"baseRev": "REV", "schedules": {"home": "personal", "list": [
	  {"id": "digest", "label": "", "enabled": false, "at": "18:30", "every": 0, "days": ["mon"], "between": null, "tz": "", "command": "", "wakeOn": "", "prompt": "Sum up."},
	  {"id": "reviews", "label": "Reviews", "enabled": true, "at": "", "every": 5, "days": [], "between": ["09:00", "19:00"], "tz": "UTC",
	   "command": "  gh search prs  ", "wakeOn": "new_lines", "prompt": "Review."}]}}`)
	if status != 200 {
		t.Fatalf("%d %s", status, out)
	}
	got, _ := os.ReadFile(file)
	want := `{
  "orchestrators": [
    {
      "name": "personal",
      "schedules": [
        {
          "id": "digest",
          "at": "18:30",
          "prompt": "Sum up.",
          "note": "kept",
          "enabled": false,
          "days": [
            "mon"
          ]
        },
        {
          "id": "reviews",
          "label": "Reviews",
          "every": 5,
          "between": [
            "09:00",
            "19:00"
          ],
          "tz": "UTC",
          "command": "gh search prs",
          "wake_on": "new_lines",
          "prompt": "Review."
        }
      ]
    }
  ]
}
`
	if string(got) != want {
		t.Errorf("got\n%s", got)
	}
	b.srv.bg.Wait()
	var told []string
	for _, n := range b.world.Notifications() {
		told = append(told, n["body"].(string))
	}
	if !slices.Contains(told, "schedules (personal's schedules: digest, reviews (its command set))") {
		t.Errorf("%q", told)
	}
	v, _ := b.configOf(t)
	if s := v.Orchestrators[0].Schedules; len(s) != 2 || s[1].Command != "gh search prs" || s[1].WakeOn != "new_lines" || s[0].Enabled {
		t.Errorf("%+v", s)
	}
	// none: the list empty
	if status, out := patch(`{"baseRev": "REV", "schedules": {"home": "personal", "list": []}}`); status != 200 {
		t.Fatalf("%d %s", status, out)
	}
	if got, _ := os.ReadFile(file); strings.Contains(string(got), "schedules") {
		t.Errorf("%s", got)
	}
}

// The app sends a Home's whole list with each save (a switch too): ten schedules at every limit fit in one PATCH.
func TestSchedulesPatchLargestList(t *testing.T) {
	b, _ := configBridge(t, `{"orchestrators": [{"name": "personal"}]}`)
	v, _ := b.configOf(t)
	list := make([]ScheduleFields, maxSchedules)
	for i := range list {
		list[i] = ScheduleFields{ID: fmt.Sprintf("s%d", i), Label: strings.Repeat("😀", maxScheduleLabel), Enabled: true, Every: 5,
			Days: []string{"mon", "tue"}, Between: []string{"09:00", "19:00"}, TZ: "Asia/Tokyo", WakeOn: "new_lines",
			Command: strings.Repeat(`"`, maxScheduleCommand), Prompt: strings.Repeat("😀", maxSchedulePrompt)}
	}
	body, _ := json.Marshal(map[string]any{"baseRev": v.Rev, "schedules": SchedulesEdit{Home: "personal", List: list}})
	if len(body) <= bodyLimit {
		t.Fatalf("only %d bytes", len(body))
	}
	if status, out := b.patchConfig(t, string(body)); status != 200 {
		t.Fatalf("%d bytes: %d %s", len(body), status, out)
	}
}

// With no Home in the file, the bridge's default one gets its entry, and no restart is asked for.
func TestSchedulesPatchDefaultHome(t *testing.T) {
	b, file := configBridge(t, `{"pr_watch": false}`)
	v, _ := b.configOf(t)
	status, out := b.patchConfig(t, `{"baseRev": "`+v.Rev+`", "schedules": {"home": "default", "list": [
	  {"id": "digest", "label": "", "enabled": true, "at": "18:00", "every": 0, "days": [], "between": null, "tz": "", "command": "", "wakeOn": "", "prompt": "Sum up."}]}}`)
	if status != 200 || !strings.Contains(out, `"restartNeeded":[]`) {
		t.Fatalf("%d %s", status, out)
	}
	if got, _ := os.ReadFile(file); !strings.Contains(string(got), `"name": "default"`) {
		t.Errorf("%s", got)
	}
}
