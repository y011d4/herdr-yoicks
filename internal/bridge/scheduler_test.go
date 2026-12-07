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

// schedBridge is a headless Desk (h1, on fakeclaude) whose desk.json has the schedules given, and
// whose checks are a stand-in: out (or fail) is their answer; ran, the command lines run.
type schedBridge struct {
	*hlBridge
	out  string
	fail error
	ran  []string
	at   atomic.Int64 // the scheduler's time (ms)
}

func startSchedules(t *testing.T, schedules string) *schedBridge {
	t.Helper()
	b := &schedBridge{hlBridge: startHeadless(t, t.TempDir(), nil, nil)}
	b.srv.cfg.File = filepath.Join(t.TempDir(), "config.json")
	b.setSchedules(t, schedules)
	b.srv.sched.mu.Lock() // the State's pushes read it meanwhile
	b.srv.sched.now = func() time.Time { return time.UnixMilli(b.at.Load()).UTC() }
	b.srv.sched.mu.Unlock()
	b.srv.sched.run = func(_ context.Context, command string) ([]byte, error) {
		b.ran = append(b.ran, command)
		return []byte(b.out), b.fail
	}
	return b
}

func (b *schedBridge) setSchedules(t *testing.T, schedules string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(b.srv.headless["h1"].def.Desk, "desk.json"), []byte(`{"label": "H1", "schedules": `+schedules+`}`), 0o600); err != nil {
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

// heads is the first lines of the schedule wake-ups the Desk got so far, once n have come.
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

// A check's first look takes what is there as told; then only what is new wakes the Desk, once
// written; nothing new wakes nothing; a schedule without a check sends its instruction at its time.
func TestSchedulesWakeTheDesk(t *testing.T) {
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
	if text, next := b.result("reviews"); text != "on its way to its Desk: 1 new line" || next != "-" {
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
	waitUntil(t, 5*time.Second, "the run marked told", func() bool { text, _ := b.result("reviews"); return text == "woke its Desk: 1 new line" })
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

// A Desk that isn't running is never started: an `at` waits for its start (12 h at most), an
// `every` goes on to its next time; a wake-up a Stop or Clear dropped is sent again.
func TestSchedulesAndAStoppedDesk(t *testing.T) {
	b := startSchedules(t, `[
	  {"id": "digest", "at": "09:00", "tz": "UTC", "prompt": "Sum up."},
	  {"id": "ping", "every": 60, "tz": "UTC", "command": "status", "prompt": "Look."}
	]`)
	b.out = "fine"
	b.look("2026-11-30 08:30:00") // ping's baseline, the Desk stopped
	b.look("2026-11-30 09:00:30")
	if text, next := b.result("digest"); text != "waits for its Desk to start (until Nov 30 21:00)" || next != "11-30 09:00" {
		t.Errorf("digest: %q %s", text, next)
	}
	if text, next := b.result("ping"); text != "skipped: its Desk isn't running" || next != "11-30 10:00" || len(b.ran) != 1 {
		t.Errorf("ping: %q %s %d", text, next, len(b.ran))
	}
	h := b.srv.headless["h1"]
	h.mu.Lock()
	queued := len(h.wakes)
	h.mu.Unlock()
	if queued != 0 {
		t.Errorf("a stopped Desk got %d wake-up(s)", queued)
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
	waitUntil(t, 5*time.Second, "the digest marked", func() bool { text, _ := b.result("digest"); return text == "woke its Desk: its instruction" })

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
	if text, next := b.result("digest"); text != "missed its Dec 2 09:00: the bridge or its Desk wasn't running" || next != "12-03 09:00" {
		t.Errorf("%q %s", text, next)
	}
}

// At most scheduleWakesPerHour wake-ups an hour: past them a due run waits, and runs once the hour
// has room again; the user's Run now isn't held.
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
	if text, _ := b.result("tick"); text != "held: its Desk's schedules woke it 6 times in the last hour" {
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

// Run now, from the app: the schedule as config.json has it, at once, only while its Desk runs.
func TestScheduleRunNow(t *testing.T) {
	b := startSchedules(t, `[
	  {"id": "digest", "at": "09:00", "prompt": "Sum up."},
	  {"id": "off", "at": "09:00", "enabled": false, "prompt": "x"},
	  {"id": "broken", "at": "9", "prompt": "x"},
	  {"id": "reviews", "every": 5, "tz": "UTC", "command": "list", "wake_on": "new_lines", "prompt": "Review."},
	  {"id": "state", "at": "23:00", "tz": "UTC", "command": "st", "prompt": "Look."}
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
	if status, body := run("digest"); status != 200 || body != `{"ok":true,"result":{"at":`+body[len(`{"ok":true,"result":{"at":`):strings.Index(body, `,"ok"`)]+`,"ok":true,"text":"on its way to its Desk: its instruction"}}` {
		t.Errorf("%d %s", status, body)
	}
	if status, body := run("digest"); status != 409 || !strings.Contains(body, `"pending"`) {
		t.Errorf("twice: %d %s", status, body)
	}
	if heads := b.heads(t, 1); !strings.HasSuffix(heads[0], ", run now by the user") {
		t.Errorf("%q", heads)
	}
	// a check's Run now sends all it gives: on its first look, and again once all of it was told; the minute's look
	// still sends only what is new
	b.out = "a\na" // a line twice is sent once
	told := func(id, text string) {
		t.Helper()
		waitUntil(t, 5*time.Second, id+" told", func() bool { got, _ := b.result(id); return got == text })
	}
	for i := range 2 {
		if _, body := run("reviews"); !strings.Contains(body, `"on its way to its Desk: 1 line"`) {
			t.Fatalf("run %d: %s", i, body)
		}
		if h := b.heads(t, 2+i)[1+i]; !strings.HasPrefix(h, `[yoicks] schedule "reviews" at 2026-11-30 12:00 UTC, run now by the user`) || !strings.HasSuffix(h, ": its check found 1 line") {
			t.Errorf("%q", h)
		}
		told("reviews", "woke its Desk: 1 line")
	}
	b.out = "a"
	if data := b.wakesWith(t, "[yoicks] > "); !slices.Equal(data, []string{"[yoicks] > a", "[yoicks] > a"}) {
		t.Errorf("data %q", data)
	}
	// a changed-output check's too, on its first look (before the look below: two checks there would race on b.ran)
	if _, body := run("state"); !strings.Contains(body, `"on its way to its Desk: gave its output (1 line)"`) {
		t.Errorf("%s", body)
	}
	b.heads(t, 4)
	told("state", "woke its Desk: gave its output (1 line)")
	b.look("2026-11-30 12:05:00")
	if text, _ := b.result("reviews"); text != "nothing new (1 line, none untold)" {
		t.Errorf("the look after: %q", text)
	}
	b.out = ""
	if _, body := run("state"); !strings.Contains(body, `"nothing sent: its check gave no output"`) {
		t.Errorf("empty: %s", body)
	}
	if status, body, _ := b.do(t, "GET", "/api/orchestrators/h1/schedules/digest/run", b.token, nil); status != 404 {
		t.Errorf("GET: %d %s", status, body)
	}
}

// The command runs with sh in the home dir, the bridge's binary as $YOICKS_BIN; a failure says its exit code and its
// last stderr line; a slow one is killed with what it started; a long output is cut, not failed.
func TestRunCheck(t *testing.T) {
	home := filepath.Join(t.TempDir(), "home") // through a link, as macOS's temp dir is: its PWD keeps the path as given
	os.Symlink(t.TempDir(), home)
	t.Setenv("HOME", home)
	out, err := runCheck(context.Background(), `pwd; printf 'a\tb\n%s\n%s' "$PWD" "$YOICKS_BIN"`)
	if err != nil || string(out) != home+"\na\tb\n"+home+"\n"+selfExe || selfExe == "" {
		t.Errorf("%q %v", out, err)
	}
	_, err = runCheck(context.Background(), "echo one >&2; echo 'gh: not logged in' >&2; exit 4")
	var ce checkError
	if !errors.As(err, &ce) || err.Error() != "it exited with 4: gh: not logged in" || ce.what != "it exited with 4" {
		t.Errorf("%v", err)
	}
	if _, err = runCheck(context.Background(), "no-such-command-here"); err == nil || !strings.HasPrefix(err.Error(), "it exited with 127: ") {
		t.Errorf("%v", err)
	}
	// a script: sh's, comments and all, or one on its #! line's interpreter, with the line's argument, from a temp file
	// removed once it is done
	if out, err = runCheck(context.Background(), "# each on its own line\nfor x in a b; do\n\techo \"$x\"\ndone"); err != nil || string(out) != "a\nb\n" {
		t.Errorf("%q %v", out, err)
	}
	tmp := t.TempDir()
	t.Setenv("TMPDIR", tmp)
	if out, err = runCheck(context.Background(), "#!/bin/cat  -n \necho not sh"); err != nil || string(out) != "     1\t#!/bin/cat  -n \n     2\techo not sh\n" {
		t.Errorf("%q %v", out, err)
	}
	if _, err = runCheck(context.Background(), "#!/no/such/interpreter\ntrue"); err == nil || !strings.HasPrefix(err.Error(), "it could not run: ") {
		t.Errorf("%v", err)
	}
	// its file, a new one each run, as an interpreter names it in an error: the same failure reads the same (one alert)
	if _, err = runCheck(context.Background(), "#!/bin/sh\necho \"$0: line 2: NOPE: unbound variable\" >&2; exit 1"); err == nil ||
		err.Error() != "it exited with 1: script: line 2: NOPE: unbound variable" {
		t.Errorf("%v", err)
	}
	if left, _ := os.ReadDir(tmp); len(left) != 0 {
		t.Errorf("left %v", left)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	begun := time.Now()
	if _, err = runCheck(ctx, "sleep 30 & sleep 30; wait"); err == nil || !strings.HasPrefix(err.Error(), "no answer within") || time.Since(begun) > 5*time.Second {
		t.Errorf("%v after %s", err, time.Since(begun))
	}
	if out, err = runCheck(context.Background(), "head -c 100000 /dev/zero | tr '\\0' x"); err != nil || len(out) != checkOutputMax {
		t.Errorf("%d %v", len(out), err)
	}
	// what it leaves running in the background is ended with it
	out, err = runCheck(context.Background(), "sleep 30 >/dev/null 2>&1 & echo $!")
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
	// the held lines came once: the next look has nothing new
	waitUntil(t, 5*time.Second, "marked", func() bool { text, _ := b.result("list"); return text == "woke its Desk: 5 new lines" })
	b.look("2026-11-30 09:03:30")
	if text, _ := b.result("list"); text != "nothing new (25 lines, none untold)" {
		t.Errorf("%q", text)
	}
	// a Run now, all of it told: the first 20 again, the rest not shown
	if status, body, _ := b.do(t, "POST", "/api/orchestrators/h1/schedules/list/run", b.token, nil); status != 200 || !strings.Contains(body, `"on its way to its Desk: 25 lines"`) {
		t.Fatalf("%d %s", status, body)
	}
	b.heads(t, 3)
	if notes := b.wakesWith(t, "[yoicks] ("); !slices.Equal(notes, []string{"[yoicks] (5 more new lines: at its next run)", "[yoicks] (5 more lines not shown)"}) {
		t.Errorf("%q", notes)
	}
}

// What is new is what the last look that answered didn't have: a line added wakes the Desk, the same again doesn't,
// one gone from a look and back (a PR asking for a review again) does, a failed look changes nothing.
func TestScheduleLineBack(t *testing.T) {
	b := startSchedules(t, `[{"id": "reviews", "every": 1, "tz": "UTC", "command": "ls", "wake_on": "new_lines", "prompt": "Review."}]`)
	b.start(t)
	b.waitStatus(t, "idle")
	const pr1, pr2 = "https://github.com/o/r/pull/1", "https://github.com/o/r/pull/2"
	b.out = pr1
	b.look("2026-11-30 09:00:30") // its first look: told
	woke := func(n int, at, found string) {
		t.Helper()
		if h := b.heads(t, n)[n-1]; !strings.HasPrefix(h, `[yoicks] schedule "reviews" at 2026-11-30 `+at) || !strings.HasSuffix(h, ": its check found "+found) {
			t.Fatalf("%q", h)
		}
		waitUntil(t, 5*time.Second, "marked", func() bool { text, _ := b.result("reviews"); return strings.HasPrefix(text, "woke") })
	}
	b.out = pr1 + "\n" + pr2
	b.look("2026-11-30 09:01:30") // added
	woke(1, "09:01", "1 new line")
	b.look("2026-11-30 09:02:30") // the same
	b.out = pr2
	b.look("2026-11-30 09:03:30") // pr1 reviewed: gone
	if text, _ := b.result("reviews"); text != "nothing new (1 line, none untold)" {
		t.Fatalf("%q", text)
	}
	b.fail = checkError{"it exited with 1", ""}
	b.look("2026-11-30 09:04:30") // a failed look: no output, nothing forgotten
	b.fail, b.out = nil, pr1+"\n"+pr2
	b.look("2026-11-30 09:06:30") // pr1 asked again
	woke(2, "09:06", "1 new line")
	if data := b.wakesWith(t, "[yoicks] > "); !slices.Equal(data, []string{"[yoicks] > " + pr2, "[yoicks] > " + pr1}) {
		t.Errorf("data %q", data)
	}
}

// restart reads the Desk's records back from its file, as a new bridge does.
func (b *schedBridge) restart() {
	sc := b.srv.sched
	desks := newScheduler(sc.files).desks
	sc.mu.Lock()
	sc.desks = desks
	sc.mu.Unlock()
}

// A new_lines check that gave nothing saves no lines (an empty map isn't written); read back after a restart, its
// first line wakes the Desk (it once wrote into a nil map: the bridge died, and again at each start).
func TestScheduleNewLinesAfterAnEmptyRestart(t *testing.T) {
	b := startSchedules(t, `[{"id": "prs", "every": 1, "tz": "UTC", "command": "todo-prs", "wake_on": "new_lines", "prompt": "Each."}]`)
	b.start(t)
	b.waitStatus(t, "idle")
	b.look("2026-11-30 09:00:30") // baseline: nothing
	b.look("2026-11-30 09:01:30") // nothing again
	if saved, _ := os.ReadFile(b.srv.sched.files["h1"]); !strings.Contains(string(saved), `"check":`) || strings.Contains(string(saved), `"seen"`) {
		t.Fatalf("the record as saved: %s", saved)
	}
	b.restart()
	b.out = "https://github.com/o/r/pull/1"
	b.look("2026-11-30 09:02:30")
	if text, _ := b.result("prs"); text != "on its way to its Desk: 1 new line" {
		t.Fatalf("%q", text)
	}
	b.heads(t, 1)
	waitUntil(t, 5*time.Second, "marked", func() bool { text, _ := b.result("prs"); return text == "woke its Desk: 1 new line" })

	// a bug in a run (that nil map again, put there by hand) fails it, tried again later and alerted once; the bridge
	// goes on
	b.srv.sched.mu.Lock()
	b.srv.sched.desks["h1"].Runs["prs"].Seen = nil
	b.srv.sched.mu.Unlock()
	b.look("2026-11-30 09:03:30")
	b.look("2026-11-30 09:04:00") // within its retry: not run
	b.look("2026-11-30 09:04:40")
	b.look("2026-11-30 09:06:00") // its second retry is 2 minutes on: not yet
	if text, _ := b.result("prs"); text != "its run failed: an error in the bridge (bridge.log has it)" || len(b.ran) != 5 {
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
	if !slices.Equal(alerts, []string{`schedule "prs": its run failed: an error in the bridge (bridge.log has it)`}) {
		t.Errorf("%q", alerts)
	}
}

// Records read back: one with no seen lines gets an empty map, a null one (a hand edit) is dropped.
func TestScheduleRecordsReadBack(t *testing.T) {
	file := filepath.Join(t.TempDir(), "schedules.json")
	os.WriteFile(file, []byte(`{"runs": {"gone": null, "prs": {"check": "c"}}}`), 0o600)
	runs := newScheduler(map[string]string{"h1": file}).desks["h1"].Runs
	if _, ok := runs["gone"]; ok || runs["prs"].Seen == nil {
		t.Errorf("%+v", runs)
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
	os.Remove(b.srv.cfg.File) // config.json back as it was (none)
	// its desk.json that doesn't parse: the same for its schedules, records kept
	os.WriteFile(filepath.Join(b.srv.headless["h1"].def.Desk, "desk.json"), []byte(`{"schedules": [`), 0o600)
	b.look("2026-11-30 09:04:50")
	if views := b.srv.sched.views("h1"); len(views) != 0 {
		t.Errorf("a broken desk.json: %+v", views)
	}
	b.setSchedules(t, on)
	b.out = "a\nb\nc"
	b.look("2026-11-30 09:05:30")
	if text, _ := b.result("list"); text != "on its way to its Desk: 1 new line" {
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

// A check that keeps failing wakes its Desk once, at its scheduleFailsTold-th failure in a row (the failure a data
// line), and once more as it answers again.
func TestScheduleKeepsFailing(t *testing.T) {
	b := startSchedules(t, `[{"id": "prs", "label": "PR watch", "every": 60, "tz": "UTC", "command": "list", "prompt": "Look."}]`)
	b.start(t)
	b.waitStatus(t, "idle")
	told := func(n int) []string {
		t.Helper()
		var got []string
		waitUntil(t, 10*time.Second, "the wake-ups", func() bool {
			b.clock.Advance(wakeCoalesce)
			got = append(b.wakesWith(t, `[yoicks] schedule "PR watch"`), b.wakesWith(t, "[yoicks] > ")...)
			return len(got) >= n
		})
		return got
	}
	b.look("2026-11-30 09:00:30") // its baseline
	b.fail = checkError{"it exited with 1", "gh: not logged in"}
	tick := utcAt("2026-11-30 10:00:30")
	for i := range scheduleFailsTold + 1 { // its retries, then one more failure: told once
		b.lookAt(tick)
		tick = tick.Add(scheduleRetry[i] + time.Second)
	}
	want := []string{`[yoicks] schedule "PR watch" keeps failing (3 runs in a row); its last failure:`,
		"[yoicks] > its check failed: it exited with 1: gh: not logged in"}
	if got := told(2); !slices.Equal(got, want) || len(b.ran) != 5 {
		t.Fatalf("%q, %d runs", got, len(b.ran))
	}
	b.fail = nil
	b.lookAt(tick)
	b.lookAt(tick.Add(time.Hour)) // answering on: nothing more
	want = append(want[:1], `[yoicks] schedule "PR watch" works again`, want[1])
	if got := told(3); !slices.Equal(got, want) || len(b.ran) != 7 {
		t.Errorf("%q, %d runs", got, len(b.ran))
	}
}

// A deploy that failed after redeploy.sh stopped the bridge left a line in its state dir: the bridge, started on its
// previous build, wakes its first running Desk with it, once (none running: nobody, the line taken all the same).
func TestDeployFailedWakesADesk(t *testing.T) {
	state := t.TempDir()
	b := startHeadless(t, state, nil, nil)
	file := filepath.Join(state, "deploy-failed")
	line := "deploy of abc1234 (main) failed after the bridge was stopped: no healthz; the bridge was started on its previous build again"
	os.WriteFile(file, []byte(line+"\n"), 0o600)
	b.srv.deployFailed() // its Desk stopped
	if _, err := os.Stat(file); err == nil || b.queuedWakes() != 0 {
		t.Fatalf("a stopped Desk: file kept %v, %d queued", err == nil, b.queuedWakes())
	}
	os.WriteFile(file, []byte(line+"\n"), 0o600)
	b.start(t)
	b.waitStatus(t, "idle")
	b.srv.deployFailed()
	b.srv.deployFailed() // taken already
	var got []string
	waitUntil(t, 10*time.Second, "the wake-up", func() bool {
		b.clock.Advance(wakeCoalesce)
		got = b.wakesWith(t, "[yoicks] deploy of ")
		return len(got) > 0
	})
	if _, err := os.Stat(file); err == nil || !slices.Equal(got, []string{"[yoicks] " + line}) || b.queuedWakes() != 0 {
		t.Errorf("file kept %v, %q, %d queued", err == nil, got, b.queuedWakes())
	}
}

// PATCH /api/config's schedules: one Desk's, all of them, by id (what the app doesn't know of one
// stays); never all of them by leaving the list out; a Desk not in the file has none.
func TestSchedulesPatch(t *testing.T) {
	b, _ := configBridge(t, `{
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
		`{"baseRev": "REV", "schedules": {"desk": "personal"}}`:                                                                      "schedules.list",
		`{"baseRev": "REV", "schedules": {"desk": "personal", "list": null}}`:                                                        "schedules.list",
		`{"baseRev": "REV", "schedules": {"desk": "personal", "list": [{"id": "x"}]}}`:                                               "schedules.list[0].at",
		`{"baseRev": "REV", "schedules": {"desk": "personal", "list": [{"id": "x", "at": "09:00", "prompt": "x", "argv": ["sh"]}]}}`: "baseRev",
		`{"baseRev": "REV", "schedules": {"desk": "nope", "list": []}}`:                                                              "isn't a Desk",
	} {
		if status, out := patch(body); status/100 != 4 || !strings.Contains(out, want) {
			t.Errorf("%s: %d %s", body, status, out)
		}
	}
	if got := b.deskFile(t, "personal", "desk.json"); !strings.Contains(got, `"old"`) {
		t.Fatalf("a refused save wrote: %s", got)
	}
	status, out := patch(`{"baseRev": "REV", "schedules": {"desk": "personal", "list": [
	  {"id": "digest", "label": "", "enabled": false, "at": "18:30", "every": 0, "days": ["mon"], "between": null, "tz": "", "command": "", "wakeOn": "", "prompt": "Sum up."},
	  {"id": "reviews", "label": "Reviews", "enabled": true, "at": "", "every": 5, "days": [], "between": ["09:00", "19:00"], "tz": "UTC",
	   "command": "  gh search prs  ", "wakeOn": "new_lines", "prompt": "Review."}]}}`)
	if status != 200 {
		t.Fatalf("%d %s", status, out)
	}
	got := b.deskFile(t, "personal", "desk.json")
	want := `{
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
`
	if got != want {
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
	// none: the list empty (named `home`, as an app from before Homes were Desks sends it)
	if status, out := patch(`{"baseRev": "REV", "schedules": {"home": "personal", "list": []}}`); status != 200 {
		t.Fatalf("%d %s", status, out)
	}
	if got := b.deskFile(t, "personal", "desk.json"); strings.Contains(got, "schedules") {
		t.Errorf("%s", got)
	}
}

// The app sends a Desk's whole list with each save (a switch too): ten schedules at every limit fit in one PATCH.
func TestSchedulesPatchLargestList(t *testing.T) {
	b, _ := configBridge(t, `{"orchestrators": [{"name": "personal"}]}`)
	v, _ := b.configOf(t)
	list := make([]ScheduleFields, maxSchedules)
	for i := range list {
		list[i] = ScheduleFields{ID: fmt.Sprintf("s%d", i), Label: strings.Repeat("😀", maxScheduleLabel), Enabled: true, Every: 5,
			Days: []string{"mon", "tue"}, Between: []string{"09:00", "19:00"}, TZ: "Asia/Tokyo", WakeOn: "new_lines",
			Command: strings.Repeat(`"`, maxScheduleCommand), Prompt: strings.Repeat("😀", maxSchedulePrompt)}
	}
	body, _ := json.Marshal(map[string]any{"baseRev": v.Rev, "schedules": SchedulesEdit{Desk: "personal", List: list}})
	if len(body) <= bodyLimit {
		t.Fatalf("only %d bytes", len(body))
	}
	if status, out := b.patchConfig(t, string(body)); status != 200 {
		t.Fatalf("%d bytes: %d %s", len(body), status, out)
	}
}

// With no Desk in config.json, the bridge's default one (a Desk the start made) gets them in its desk.json, and no restart is asked for.
func TestSchedulesPatchDefaultDesk(t *testing.T) {
	b, _ := configBridge(t, `{"canary": false}`)
	v, _ := b.configOf(t)
	status, out := b.patchConfig(t, `{"baseRev": "`+v.Rev+`", "schedules": {"desk": "default", "list": [
	  {"id": "digest", "label": "", "enabled": true, "at": "18:00", "every": 0, "days": [], "between": null, "tz": "", "command": "", "wakeOn": "", "prompt": "Sum up."}]}}`)
	if status != 200 || !strings.Contains(out, `"restartNeeded":[]`) {
		t.Fatalf("%d %s", status, out)
	}
	if got := b.deskFile(t, "default", "desk.json"); !strings.Contains(got, `"id": "digest"`) {
		t.Errorf("%s", got)
	}
}

func sameSet(a, b []string) bool {
	return slices.Equal(slices.Sorted(slices.Values(a)), slices.Sorted(slices.Values(b)))
}

// The State says which schedules are on, as the app counts those alone (Settings' Schedules row): one off is listed,
// with no next time.
func TestScheduleViewsSayWhichAreOn(t *testing.T) {
	b := startSchedules(t, `[{"id": "on", "at": "09:00", "tz": "UTC", "prompt": "x"},
	  {"id": "off", "enabled": false, "at": "09:00", "tz": "UTC", "prompt": "x"}]`)
	b.look("2026-11-30 08:00:00")
	got := b.srv.sched.views("h1")
	if len(got) != 2 || got[0].ID != "on" || !got[0].Enabled || got[0].NextAt == nil || got[1].ID != "off" || got[1].Enabled || got[1].NextAt != nil {
		t.Errorf("%+v", got)
	}
}

// The State has the Desks' schedules from the bridge's start, as their desk.json has them, not only from the minute's
// first look (Settings' Schedules row said "none" for that minute after each restart): one on (no "enabled": on), one off.
func TestScheduleViewsFromTheStart(t *testing.T) {
	data := t.TempDir()
	def := deskDef(OrchestratorDef{Name: "h1", Label: "H1"}, data)
	os.MkdirAll(def.Desk, 0o700)
	if err := os.WriteFile(filepath.Join(def.Desk, "desk.json"), []byte(`{"label": "H1", "schedules": [
	  {"id": "on", "at": "09:00", "tz": "UTC", "prompt": "x"},
	  {"id": "off", "enabled": false, "at": "09:00", "tz": "UTC", "prompt": "x"}]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	b := startBridge(t, Config{StateDir: data, DataDir: data, Orchestrators: []OrchestratorDef{def}}, nil, nil)
	code, body, _ := b.do(t, "GET", "/api/state", b.token, nil)
	var st ClientState
	if err := json.Unmarshal([]byte(body), &st); code != 200 || err != nil || len(st.Orchestrators) != 1 {
		t.Fatalf("%d %s", code, body)
	}
	var on []string
	for _, v := range st.Orchestrators[0].Schedules {
		if v.Enabled {
			on = append(on, v.ID)
		}
	}
	if got := st.Orchestrators[0].Schedules; len(got) != 2 || !slices.Equal(on, []string{"on"}) { // "1 of 2"
		t.Errorf("%+v", got)
	}
}
