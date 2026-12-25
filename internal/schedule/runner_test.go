package schedule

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
	"sync"
	"testing"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/model"
)

func init() { Logf = func(string, ...any) {} }

// desk is a runner of one Desk, h1, on stand-ins: up is whether it runs; queue the wake-ups queued and not written yet
// (write writes them), woke those written; out (or fail) each check's answer, ran the commands run.
type desk struct {
	*Runner
	t      *testing.T
	mu     sync.Mutex
	defs   map[string][]Config
	at     time.Time
	up     bool
	queue  []string
	woke   []string
	alerts []string
	out    string
	fail   error
	ran    []string
	msg    int // the messages written to it: "m1", "m2"…
}

func newDesk(t *testing.T, schedules string) *desk {
	d := &desk{t: t, Runner: &Runner{order: []string{"h1"}, files: map[string]string{"h1": filepath.Join(t.TempDir(), "schedules.json")}}}
	d.restart()
	d.set(schedules)
	return d
}

// restart reads the records back from their file, as a new bridge does.
func (d *desk) restart() {
	d.Runner = New(d.order, d.files)
	locked := func(f func()) { d.mu.Lock(); defer d.mu.Unlock(); f() }
	d.Up = func(string) (up bool) { locked(func() { up = d.up }); return }
	d.Queued = func(_, b string) (q bool) { locked(func() { q = slices.Contains(d.queue, b) }); return }
	d.Queue = func(_, b string) (ok bool) {
		locked(func() {
			if ok = d.up; ok {
				d.queue = append(d.queue, b)
			}
		})
		return
	}
	d.Drop = func(_, b string) {
		locked(func() { d.queue = slices.DeleteFunc(d.queue, func(q string) bool { return q == b }) })
	}
	d.Alert = func(_, m string) { locked(func() { d.alerts = append(d.alerts, m) }) }
	d.Go = func(f func()) { f() }
	d.run = func(_ context.Context, command string) (out []byte, err error) {
		locked(func() { d.ran, out, err = append(d.ran, command), []byte(d.out), d.fail })
		return
	}
	d.now = func() time.Time { return d.at }
}

func (d *desk) set(schedules string) {
	var list []any
	if err := json.Unmarshal([]byte(schedules), &list); err != nil {
		d.t.Fatal(err)
	}
	d.defs = map[string][]Config{"h1": Parse(list)}
}

// lookAt is the minute's look at t.
func (d *desk) lookAt(t time.Time) {
	d.at = t
	d.Look(t, d.defs)
}

func (d *desk) look(at string) { d.lookAt(utcAt(at)) }

// write writes the queue to the Desk, and gives the first lines of all it was written so far.
func (d *desk) write() []string {
	d.msg++
	d.Written("h1", fmt.Sprint("m", d.msg), d.queue, d.at)
	d.woke, d.queue = append(d.woke, d.queue...), nil
	return d.lines(`[yoicks] schedule "`)
}

// lines is the lines of what the Desk was written that start with prefix.
func (d *desk) lines(prefix string) []string {
	var out []string
	for _, b := range d.woke {
		for l := range strings.SplitSeq(b, "\n") {
			if strings.HasPrefix(l, prefix) {
				out = append(out, l)
			}
		}
	}
	return out
}

// result is what schedule id did last ("" = nothing yet), and its next time as MM-DD HH:MM UTC ("-": none).
func (d *desk) result(id string) (string, string) {
	for _, v := range d.Views("h1") {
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

func (d *desk) want(id, text, next string) {
	d.t.Helper()
	if gotText, gotNext := d.result(id); gotText != text || next != "" && gotNext != next {
		d.t.Fatalf("%s: %q next %s, want %q next %s", id, gotText, gotNext, text, next)
	}
}

func sameSet(a, b []string) bool {
	return slices.Equal(slices.Sorted(slices.Values(a)), slices.Sorted(slices.Values(b)))
}

// A check's first look takes what is there as told; then only what is new wakes the Desk, marked told once written;
// nothing new wakes nothing; a failing check is alerted once and tried again later; another command takes a new
// baseline; a schedule without a check sends its instruction at its time.
func TestLook(t *testing.T) {
	d := newDesk(t, `[
	  {"id": "digest", "label": "Evening summary", "at": "09:00", "tz": "UTC", "prompt": "Sum up the day."},
	  {"id": "reviews", "every": 5, "between": ["09:00", "19:00"], "tz": "UTC", "command": "list prs", "wake_on": "new_lines", "prompt": "Review each."}
	]`)
	d.up, d.out = true, "https://github.com/o/r/pull/1\nhttps://github.com/o/r/pull/2"
	d.look("2026-11-30 08:58:20")
	d.want("reviews", "took its check's output as told (2 lines): only what comes after wakes its Desk", "11-30 09:00")
	d.want("digest", "", "11-30 09:00")

	d.out += "\nhttps://github.com/o/r/pull/3"
	d.look("2026-11-30 09:00:30")
	d.want("reviews", "on its way to its Desk: 1 new line", "-")
	if heads := d.write(); !sameSet(heads, []string{`[yoicks] schedule "Evening summary" at 2026-11-30 09:00 UTC`,
		`[yoicks] schedule "reviews" at 2026-11-30 09:00 UTC: its check found 1 new line`}) {
		t.Fatalf("%q", heads)
	}
	if data := d.lines("[yoicks] > "); !slices.Equal(data, []string{"[yoicks] > https://github.com/o/r/pull/3"}) {
		t.Errorf("data %q", data)
	}
	if ins := d.lines("[yoicks] the user's instruction for it: "); len(ins) != 2 || !slices.Contains(ins, "[yoicks] the user's instruction for it: Review each.") {
		t.Errorf("%q", ins)
	}
	d.want("reviews", "woke its Desk: 1 new line", "")
	d.want("digest", "woke its Desk: its instruction", "12-01 09:00")

	d.look("2026-11-30 09:05:30")
	saved, _ := os.Stat(d.files["h1"])
	d.look("2026-11-30 09:06:30") // not due: nothing changed, nothing written
	if now, _ := os.Stat(d.files["h1"]); !os.SameFile(saved, now) {
		t.Error("its records written again, unchanged")
	}
	d.want("reviews", "nothing new (3 lines, none untold)", "11-30 09:10")

	d.fail = checkError{"it exited with 1", "gh: not logged in"}
	d.look("2026-11-30 09:10:30")
	d.look("2026-11-30 09:11:00") // within its retry: not run
	d.look("2026-11-30 09:11:40")
	d.want("reviews", "its check failed: it exited with 1: gh: not logged in", "")
	if !slices.Equal(d.alerts, []string{`schedule "reviews": its check failed: it exited with 1: gh: not logged in`}) || len(d.ran) != 5 {
		t.Errorf("%q, %d runs", d.alerts, len(d.ran))
	}
	d.fail = nil
	d.look("2026-11-30 09:13:39") // its retry is 2 minutes after the second failure: not yet
	d.look("2026-11-30 09:13:40") // then, before its next slot
	d.look("2026-11-30 09:14:40")
	d.look("2026-11-30 09:15:10")
	if d.want("reviews", "nothing new (3 lines, none untold)", ""); len(d.ran) != 7 {
		t.Errorf("%d runs", len(d.ran))
	}

	d.set(`[{"id": "reviews", "every": 5, "tz": "UTC", "command": "list prs --all", "wake_on": "new_lines", "prompt": "Review each."}]`)
	d.out += "\nhttps://github.com/o/r/pull/4"
	d.look("2026-11-30 09:16:10")
	d.want("reviews", "took its check's output as told (4 lines): only what comes after wakes its Desk", "")
	d.want("digest", "gone", "")
}

// A Desk that isn't running is never started: an `at` waits for its start (12 h at most), an `every` goes on to its
// next time; a wake-up a Stop or Clear dropped is sent again.
func TestStoppedDesk(t *testing.T) {
	d := newDesk(t, `[
	  {"id": "digest", "at": "09:00", "tz": "UTC", "prompt": "Sum up."},
	  {"id": "ping", "every": 60, "tz": "UTC", "command": "status", "prompt": "Look."}
	]`)
	d.out = "fine"
	d.look("2026-11-30 08:30:00") // ping's baseline
	d.look("2026-11-30 09:00:30")
	d.look("2026-11-30 09:01:30") // said again: its time kept
	d.want("digest", "waits for its Desk to start (until Nov 30 21:00)", "11-30 09:00")
	if at := d.Views("h1")[0].Last.At; at != utcAt("2026-11-30 09:00:30").UnixMilli() {
		t.Errorf("%d", at)
	}
	if d.want("ping", "skipped: its Desk isn't running", "11-30 10:00"); len(d.ran) != 1 || len(d.queue) != 0 {
		t.Errorf("%d runs, %q queued", len(d.ran), d.queue)
	}

	d.up, d.out = true, "broken" // started at 10:30: the digest comes once, late; ping's output changed meanwhile
	d.look("2026-11-30 10:30:00")
	if heads := d.write(); !sameSet(heads, []string{`[yoicks] schedule "digest" at 2026-11-30 10:30 UTC`,
		`[yoicks] schedule "ping" at 2026-11-30 10:30 UTC: its check gave a new output (1 line)`}) {
		t.Fatalf("%q", heads)
	}

	d.look("2026-12-01 09:00:20")
	d.queue = nil // cleared before it was written: sent again
	d.look("2026-12-01 09:01:20")
	if heads := d.write(); len(heads) != 3 || heads[2] != `[yoicks] schedule "digest" at 2026-12-01 09:01 UTC (it last woke you 2026-11-30 10:30 UTC)` {
		t.Fatalf("%q", heads)
	}

	d.up = false // stopped for longer than 12 h: that day's digest is missed
	d.look("2026-12-02 21:00:40")
	d.want("digest", "missed its Dec 2 09:00: the bridge or its Desk wasn't running", "12-03 09:00")
}

// A schedule wakes its Desk wakesPerHour times an hour at most, whatever the Desk's others did: past them it waits, the
// user told once, across a restart too, and runs once the hour has room again.
func TestHourlyLimit(t *testing.T) {
	d := newDesk(t, `[{"id": "tick", "every": 1, "tz": "UTC", "prompt": "Tick."}, {"id": "other", "at": "09:30", "tz": "UTC", "prompt": "Other."}]`)
	d.up = true
	t0 := utcAt("2026-11-30 09:00:30")
	d.lookAt(t0) // its times count from now
	for i := 1; i <= 60; i++ {
		if i == 40 {
			d.restart()
		}
		d.lookAt(t0.Add(time.Duration(i) * time.Minute))
		d.write()
	}
	held := "held: it woke its Desk 20 times in the last hour"
	if d.want("tick", held, ""); len(d.lines(`[yoicks] schedule "tick"`)) != wakesPerHour || len(d.lines(`[yoicks] schedule "other"`)) != 1 {
		t.Errorf("woken by %q", d.lines("[yoicks] schedule"))
	}
	if !slices.Equal(d.alerts, []string{`schedule "tick": ` + held}) {
		t.Errorf("alerts %q", d.alerts)
	}
	d.lookAt(t0.Add(61 * time.Minute)) // an hour after the first: room again
	if d.write(); len(d.woke) != wakesPerHour+2 {
		t.Errorf("%d wake-ups", len(d.woke))
	}
}

// A schedule held and let through in turn is told to the user once an hour.
func TestHeldAlerts(t *testing.T) {
	d := newDesk(t, `[{"id": "list", "every": 1, "tz": "UTC", "command": "ls", "prompt": "Look."}]`)
	d.up = true
	t0 := utcAt("2026-11-30 09:00:30")
	for i := range 122 {
		if i%3 == 0 || i > 60 { // news every 3 minutes; the hour full, each minute: room for one in 3
			d.out = fmt.Sprint(i)
		}
		d.lookAt(t0.Add(time.Duration(i) * time.Minute))
		d.write()
		if want := map[int]int{60: 0, 61: 1, 120: 1, 121: 2}; i >= 60 && (i <= 61 || i >= 120) && len(d.alerts) != want[i] {
			t.Errorf("+%d min: alerts %q, want %d", i, d.alerts, want[i])
		}
	}
	if len(d.woke) != 2*wakesPerHour {
		t.Errorf("%d wake-ups", len(d.woke))
	}
}

// Run now: the schedule as its file has it, at once, only while its Desk runs; a check's sends all it gives, on its first
// look and again once all of it was told, while the minute's look still sends only what is new.
func TestRunNow(t *testing.T) {
	d := newDesk(t, `[
	  {"id": "digest", "at": "09:00", "prompt": "Sum up."},
	  {"id": "off", "at": "09:00", "enabled": false, "prompt": "x"},
	  {"id": "broken", "at": "9", "prompt": "x"},
	  {"id": "reviews", "every": 5, "tz": "UTC", "command": "list", "wake_on": "new_lines", "prompt": "Review."},
	  {"id": "state", "at": "23:00", "tz": "UTC", "command": "st", "prompt": "Look."}
	]`)
	d.at = utcAt("2026-11-30 12:00:00")
	run := func(id, want string) {
		t.Helper()
		res, err := d.RunNow("h1", id, d.defs)
		var le *model.LifecycleError
		if errors.As(err, &le) && le.Status/100 == 4 && le.Code == want || res != nil && res.OK && res.Text == want {
			return
		}
		t.Fatalf("%s: %+v %v, want %s", id, res, err, want)
	}
	run("digest", "not_running")
	d.up = true
	for id, want := range map[string]string{"off": "off", "broken": "problem", "nope": "not_found"} {
		run(id, want)
	}
	run("digest", "on its way to its Desk: its instruction")
	run("digest", "pending")
	if heads := d.write(); !strings.HasSuffix(heads[0], ", run now by the user") {
		t.Errorf("%q", heads)
	}
	d.out = "a\na" // a line twice is sent once
	for i := range 2 {
		run("reviews", "on its way to its Desk: 1 line")
		if h := d.write()[1+i]; !strings.HasPrefix(h, `[yoicks] schedule "reviews" at 2026-11-30 12:00 UTC, run now by the user`) || !strings.HasSuffix(h, ": its check found 1 line") {
			t.Errorf("%q", h)
		}
		d.want("reviews", "woke its Desk: 1 line", "")
	}
	if data := d.lines("[yoicks] > "); !slices.Equal(data, []string{"[yoicks] > a", "[yoicks] > a"}) {
		t.Errorf("data %q", data)
	}
	d.out = "a"
	run("state", "on its way to its Desk: gave its output (1 line)") // a changed-output check's too, on its first look
	d.write()
	d.look("2026-11-30 12:05:00")
	d.want("reviews", "nothing new (1 line, none untold)", "")
	d.out = ""
	run("state", "nothing sent: its check gave no output")
}

// The time a late run is for is the latest one: a day missed doesn't cost today's (an `at`), and an `every` whose
// window has passed waits for its next one.
func TestCatchUp(t *testing.T) {
	d := newDesk(t, `[
	  {"id": "digest", "at": "09:00", "tz": "UTC", "prompt": "Sum up."},
	  {"id": "ping", "every": 5, "between": ["09:00", "19:00"], "tz": "UTC", "command": "status", "prompt": "Look."}
	]`)
	d.up, d.out = true, "fine"
	d.look("2026-11-30 08:59:00")
	d.look("2026-11-30 09:00:30")
	d.write()
	d.look("2026-11-30 18:55:30") // ping's last time that day
	runs := len(d.ran)
	d.look("2026-12-02 10:00:00") // Wednesday, the bridge down since Monday: Wednesday's digest, and ping's window is open
	if heads := d.write(); heads[1] != `[yoicks] schedule "digest" at 2026-12-02 10:00 UTC (it last woke you 2026-11-30 09:00 UTC)` || len(d.ran) != runs+1 {
		t.Errorf("%q, ping ran %d times", heads, len(d.ran)-runs)
	}
	d.look("2026-12-02 18:58:00")
	runs = len(d.ran)
	d.look("2026-12-02 20:00:00") // after its window: no look until the next morning
	if _, next := d.result("ping"); len(d.ran) != runs || next != "12-03 09:00" {
		t.Errorf("after its window: %d runs, next %s", len(d.ran)-runs, next)
	}
}

// Past what one message holds, the rest of the new lines come at the next run, not never; a Run now's, as they were.
func TestNewLinesOverflow(t *testing.T) {
	d := newDesk(t, `[{"id": "list", "every": 1, "tz": "UTC", "command": "ls", "wake_on": "new_lines", "prompt": "Each."}]`)
	d.up = true
	d.look("2026-11-30 09:00:30") // baseline: nothing
	var lines []string
	for i := range maxDataLines + 5 {
		lines = append(lines, fmt.Sprintf("item-%02d", i))
	}
	d.out = strings.Join(lines, "\n")
	d.look("2026-11-30 09:01:30")
	d.write()
	d.look("2026-11-30 09:02:30")
	if heads := d.write(); heads[1] != `[yoicks] schedule "list" at 2026-11-30 09:02 UTC (it last woke you 2026-11-30 09:01 UTC): its check found 5 new lines` {
		t.Errorf("%q", heads)
	}
	if data := d.lines("[yoicks] > "); len(data) != maxDataLines+5 || data[maxDataLines] != "[yoicks] > item-20" {
		t.Errorf("%d: %q", len(data), data[maxDataLines:])
	}
	d.look("2026-11-30 09:03:30") // the held lines came once
	d.want("list", "nothing new (25 lines, none untold)", "")
	if res, err := d.RunNow("h1", "list", d.defs); err != nil || res.Text != "on its way to its Desk: 25 lines" {
		t.Fatalf("%+v %v", res, err)
	}
	if d.write(); !slices.Equal(d.lines("[yoicks] ("), []string{"[yoicks] (5 more new lines: at its next run)", "[yoicks] (5 more lines not shown)"}) {
		t.Errorf("%q", d.lines("[yoicks] ("))
	}
}

// What is new is what the last look that answered didn't have: a line added wakes the Desk, the same again doesn't, one
// gone from a look and back (a PR asking for a review again) does, a failed look changes nothing.
func TestLineBack(t *testing.T) {
	d := newDesk(t, `[{"id": "reviews", "every": 1, "tz": "UTC", "command": "ls", "wake_on": "new_lines", "prompt": "Review."}]`)
	const pr1, pr2 = "https://github.com/o/r/pull/1", "https://github.com/o/r/pull/2"
	d.up, d.out = true, pr1
	d.look("2026-11-30 09:00:30") // its first look: told
	d.out = pr1 + "\n" + pr2
	d.look("2026-11-30 09:01:30") // added
	d.write()
	d.look("2026-11-30 09:02:30") // the same
	d.out = pr2
	d.look("2026-11-30 09:03:30") // pr1 reviewed: gone
	d.want("reviews", "nothing new (1 line, none untold)", "")
	d.fail = checkError{"it exited with 1", ""}
	d.look("2026-11-30 09:04:30") // a failed look: no output, nothing forgotten
	d.fail, d.out = nil, pr1+"\n"+pr2
	d.look("2026-11-30 09:06:30") // pr1 asked again
	if heads := d.write(); len(heads) != 2 || !strings.HasSuffix(heads[1], ": its check found 1 new line") {
		t.Errorf("%q", heads)
	}
	if data := d.lines("[yoicks] > "); !slices.Equal(data, []string{"[yoicks] > " + pr2, "[yoicks] > " + pr1}) {
		t.Errorf("data %q", data)
	}
}

// Records read back: one with no seen lines gets an empty map, a null one (a hand edit) is dropped, a file that can't be
// read counts afresh. The wake-ups an older bridge counted for the whole Desk (its `woke`) count for none.
func TestNew(t *testing.T) {
	file := filepath.Join(t.TempDir(), "schedules.json")
	os.WriteFile(file, []byte(`{"runs": {"gone": null, "prs": {"check": "c", "woke": 6}}, "woke": [1, 2, 3, 4, 5, 6]}`), 0o600)
	if runs := New([]string{"h1"}, map[string]string{"h1": file}).desks["h1"].Runs; len(runs) != 1 || runs["prs"].Seen == nil || runs["prs"].Woke != 6 || runs["prs"].Wakes != nil {
		t.Errorf("%+v", runs)
	}
	os.WriteFile(file, []byte(`{"runs": [`), 0o600)
	if runs := New([]string{"h1"}, map[string]string{"h1": file}).desks["h1"].Runs; runs == nil || len(runs) != 0 {
		t.Errorf("%+v", runs)
	}
}

// A new_lines check that gave nothing saves no lines; read back after a restart, its first line wakes the Desk (it once
// wrote into a nil map: the bridge died, and again at each start). A bug in a run fails it, tried again later and
// alerted once; the runner goes on.
func TestRunAfterAnEmptyRestart(t *testing.T) {
	d := newDesk(t, `[{"id": "prs", "every": 1, "tz": "UTC", "command": "todo-status", "wake_on": "new_lines", "prompt": "Each."}]`)
	d.up = true
	d.look("2026-11-30 09:00:30") // baseline: nothing
	d.look("2026-11-30 09:01:30") // nothing again
	if saved, _ := os.ReadFile(d.files["h1"]); !strings.Contains(string(saved), `"check":`) || strings.Contains(string(saved), `"seen"`) {
		t.Fatalf("the record as saved: %s", saved)
	}
	d.restart()
	d.out = "https://github.com/o/r/pull/1"
	d.look("2026-11-30 09:02:30")
	d.write()
	d.want("prs", "woke its Desk: 1 new line", "")

	d.desks["h1"].Runs["prs"].Seen = nil // that nil map again, put there by hand
	d.look("2026-11-30 09:03:30")
	d.look("2026-11-30 09:04:00") // within its retry: not run
	d.look("2026-11-30 09:04:40")
	d.look("2026-11-30 09:06:00") // its second retry is 2 minutes on: not yet
	d.want("prs", "its run failed: an error in the bridge (bridge.log has it)", "")
	if !slices.Equal(d.alerts, []string{`schedule "prs": its run failed: an error in the bridge (bridge.log has it)`}) || len(d.ran) != 5 {
		t.Errorf("%q, %d runs", d.alerts, len(d.ran))
	}
}

// A Desk's queue that panics as a wake-up goes in (r.mu released around it) fails that run as any bug in a run does:
// the bridge goes on.
func TestQueuePanics(t *testing.T) {
	d := newDesk(t, `[{"id": "tick", "every": 1, "tz": "UTC", "prompt": "Tick."}]`)
	d.up = true
	d.look("2026-11-30 09:00:30")
	d.Queue = func(string, string) bool { panic("a bug in the Desk's queue") }
	d.look("2026-11-30 09:01:30")
	if d.want("tick", "its run failed: an error in the bridge (bridge.log has it)", ""); len(d.alerts) != 1 {
		t.Errorf("%q", d.alerts)
	}
}

// A schedule turned off in the instant its wake-up is being queued (a look's TakeDefs between the two, its Drop finding
// nothing yet) takes it back all the same.
func TestOffWhileQueued(t *testing.T) {
	d := newDesk(t, `[{"id": "tick", "every": 1, "tz": "UTC", "prompt": "Tick."}]`)
	d.up = true
	d.look("2026-11-30 09:00:30")
	queue := d.Queue
	d.Queue = func(desk, b string) bool {
		d.set(`[{"id": "tick", "enabled": false, "every": 1, "tz": "UTC", "prompt": "Tick."}]`)
		d.TakeDefs(d.defs)
		return queue(desk, b)
	}
	d.look("2026-11-30 09:01:30")
	if d.want("tick", "", "-"); len(d.queue) != 0 {
		t.Errorf("turned off, yet queued: %q", d.queue)
	}
}

// A schedule turned off takes its wake-up back from the queue; while config.json doesn't parse (nil defs), or a Desk's
// file can't be read (none of its), the looks run none and the records stay.
func TestTakeDefs(t *testing.T) {
	on := `[{"id": "list", "every": 1, "tz": "UTC", "command": "ls", "wake_on": "new_lines", "prompt": "Each."}]`
	d := newDesk(t, on)
	d.up, d.out = true, "a"
	d.look("2026-11-30 09:00:30")
	d.out = "a\nb"
	d.look("2026-11-30 09:01:30") // queued, not written yet
	d.look("2026-11-30 09:02:00") // still queued: nothing more
	d.set(`[{"id": "list", "enabled": false, "every": 1, "tz": "UTC", "command": "ls", "wake_on": "new_lines", "prompt": "Each."}]`)
	d.look("2026-11-30 09:02:30")
	if d.want("list", "", "-"); len(d.queue) != 0 || len(d.ran) != 2 {
		t.Errorf("turned off, yet queued: %q, %d runs", d.queue, len(d.ran))
	}
	d.set(on) // on again: a new baseline
	d.look("2026-11-30 09:03:30")
	d.Look(utcAt("2026-11-30 09:04:30"), nil)
	if views := d.Views("h1"); len(views) != 0 {
		t.Errorf("%+v", views)
	}
	d.Look(utcAt("2026-11-30 09:04:50"), map[string][]Config{})
	d.out = "a\nb\nc"
	d.look("2026-11-30 09:05:30")
	d.want("list", "on its way to its Desk: 1 new line", "") // the records kept: no new baseline
}

// A failure alerts once a day, each of two in turn too, whatever its last stderr line says (a time, an id); a check
// that keeps failing wakes its Desk once, at its failsTold-th failure in a row (the failure a data line), and once more
// as it answers again.
func TestFailures(t *testing.T) {
	d := newDesk(t, `[{"id": "prs", "label": "PR watch", "every": 60, "tz": "UTC", "command": "list", "prompt": "Look."}]`)
	d.up = true
	d.look("2026-11-30 09:00:30") // its baseline
	tick := utcAt("2026-11-30 10:00:30")
	for i, fail := range []error{checkError{"it exited with 1", "gh: not logged in"}, checkError{"no answer within 30s", ""},
		checkError{"it exited with 1", "gh: not logged in (request 3)"}, checkError{"no answer within 30s", ""}} {
		d.fail = fail
		d.lookAt(tick)
		tick = tick.Add(retry[i] + time.Second)
	}
	d.write()
	want := []string{`[yoicks] schedule "PR watch" keeps failing (3 runs in a row); its last failure:`,
		"[yoicks] > its check failed: it exited with 1: gh: not logged in (request 3)"}
	if got := append(d.lines(`[yoicks] schedule "`), d.lines("[yoicks] > ")...); !slices.Equal(got, want) || len(d.alerts) != 2 || len(d.ran) != 5 {
		t.Fatalf("%q, alerts %q, %d runs", got, d.alerts, len(d.ran))
	}
	d.fail = nil
	d.lookAt(tick)
	d.lookAt(tick.Add(time.Hour)) // answering on: nothing more
	d.write()
	if got := d.lines(`[yoicks] schedule "`); !slices.Equal(got, []string{want[0], `[yoicks] schedule "PR watch" works again`}) || len(d.ran) != 7 {
		t.Errorf("%q, %d runs", got, len(d.ran))
	}
}

// The State says which schedules are on, as the app counts those alone: one off is listed, with no next time. A Desk the
// runner doesn't know has none written.
func TestViews(t *testing.T) {
	d := newDesk(t, `[{"id": "on", "at": "09:00", "tz": "UTC", "prompt": "x"},
	  {"id": "off", "enabled": false, "at": "09:00", "tz": "UTC", "prompt": "x"}]`)
	d.look("2026-11-30 08:00:00")
	got := d.Views("h1")
	if len(got) != 2 || got[0].ID != "on" || !got[0].Enabled || got[0].NextAt == nil || got[1].ID != "off" || got[1].Enabled || got[1].NextAt != nil {
		t.Errorf("%+v", got)
	}
	if (*Runner)(nil).Views("h1") == nil || d.Written("nope", "m1", []string{"x"}, d.at) || !d.Now().Equal(d.at) {
		t.Error("a nil runner's views, a Desk it doesn't know written, or its time")
	}
}

// The command runs with sh in the home dir, the bridge's binary as $YOICKS_BIN; a failure says its exit code and its
// last stderr line; a script runs from a temp file on its #! line's interpreter; a slow one is killed with what it
// started; a long output is cut, not failed.
func TestRunCheck(t *testing.T) {
	home := filepath.Join(t.TempDir(), "home") // through a link, as macOS's temp dir is: its PWD keeps the path as given
	os.Symlink(t.TempDir(), home)
	t.Setenv("HOME", home)
	out, err := runCheck(context.Background(), `pwd; printf 'a\tb\n%s\n%s' "$PWD" "$YOICKS_BIN"`)
	if err != nil || string(out) != home+"\na\tb\n"+home+"\n"+self || self == "" {
		t.Errorf("%q %v", out, err)
	}
	tmp := t.TempDir()
	t.Setenv("TMPDIR", tmp)
	for command, want := range map[string]string{
		"echo one >&2; echo 'gh: not logged in' >&2; exit 4":            "it exited with 4: gh: not logged in",
		"no-such-command-here":                                          "it exited with 127: ",
		"# each on its own line\nfor x in a b; do\n\techo \"$x\"\ndone": "a\nb\n",
		"#!/bin/cat  -n \necho not sh":                                  "     1\t#!/bin/cat  -n \n     2\techo not sh\n",
		"#!/no/such/interpreter\ntrue":                                  "it could not run: ",
		// its file, a new one each run, as an interpreter names it: the same failure reads the same (one alert)
		"#!/bin/sh\necho \"$0: line 2: NOPE: unbound variable\" >&2; exit 1": "it exited with 1: script: line 2: NOPE: unbound variable",
	} {
		out, err := runCheck(context.Background(), command)
		got := string(out)
		if err != nil {
			got = err.Error()
		}
		if got != want && !(strings.HasSuffix(want, ": ") && strings.HasPrefix(got, want)) {
			t.Errorf("%q: %q, want %q", command, got, want)
		}
	}
	var ce checkError
	if _, err := runCheck(context.Background(), "exit 2"); !errors.As(err, &ce) || ce.what != "it exited with 2" || ce.Error() != ce.what {
		t.Errorf("%v", err)
	}
	if left, _ := os.ReadDir(tmp); len(left) != 0 {
		t.Errorf("left %v", left)
	}
	t.Setenv("TMPDIR", filepath.Join(tmp, "gone"))
	if _, err := runCheck(context.Background(), "#!/bin/sh\ntrue"); err == nil || !strings.HasPrefix(err.Error(), "it could not run: ") {
		t.Errorf("no temp dir: %v", err)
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
	out, err = runCheck(context.Background(), "sleep 30 >/dev/null 2>&1 & echo $!") // what it leaves running ends with it
	pid, _ := strconv.Atoi(strings.TrimSpace(string(out)))
	if err != nil || pid <= 0 {
		t.Fatalf("%q %v", out, err)
	}
	for deadline := time.Now().Add(5 * time.Second); ; time.Sleep(10 * time.Millisecond) {
		stat, err := os.ReadFile(fmt.Sprintf("/proc/%d/stat", pid))
		if err != nil || strings.Contains(string(stat), ") Z ") {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the background sleep runs on")
		}
	}
}

// A schedule whose command waits for the user's approval runs nothing (no check, no wake-up, no next time) and Run now
// refuses it; approved, its first look takes what is there as told, as a new check's.
func TestPendingCommandRunsNothing(t *testing.T) {
	waiting := `[{"id": "prs", "every": 60, "tz": "UTC", "command": "list prs", "pending": "x", "prompt": "Review each."}]`
	d := newDesk(t, waiting)
	d.up, d.out = true, "a"
	d.look("2026-11-30 09:00:30")
	d.look("2026-11-30 10:00:30")
	if d.want("prs", "", "-"); len(d.ran) != 0 || len(d.queue) != 0 {
		t.Fatalf("ran %q, queued %q", d.ran, d.queue)
	}
	if _, err := d.RunNow("h1", "prs", d.defs); err == nil || !strings.Contains(err.Error(), "waits for your approval") || len(d.ran) != 0 {
		t.Fatalf("%v, ran %q", err, d.ran)
	}
	d.set(strings.Replace(waiting, `"pending": "x", `, "", 1))
	d.look("2026-11-30 11:00:30")
	d.want("prs", "took its check's output as told (1 line): only what comes after wakes its Desk", "11-30 12:00")
}

const toldTwice = `[
  {"id": "list", "every": 1, "tz": "UTC", "command": "ls", "wake_on": "new_lines", "prompt": "Each."},
  {"id": "state", "every": 1, "tz": "UTC", "command": "ls", "prompt": "Look."}
]`

// What a message told whose turn failed, that message's alone, is told again if still there, saying so; so is what a bridge
// that ended before the turn did had told.
func TestToldAgain(t *testing.T) {
	d := newDesk(t, toldTwice)
	d.up = true
	d.look("2026-11-30 09:00:30")                          // the baselines: nothing
	look := func(at, out string, again int, want string) { // want: the lines both told, sorted
		t.Helper()
		d.woke, d.out = nil, out
		d.look("2026-11-30 " + at)
		d.write()
		got := strings.ReplaceAll(strings.Join(slices.Sorted(slices.Values(d.lines("[yoicks] > "))), " "), "[yoicks] > ", "")
		if notes := d.lines("[yoicks] (" + toldBefore); got != want || len(notes) != again {
			t.Fatalf("%s: %q, want %q; %d say told before, want %d", at, got, want, len(notes), again)
		}
	}
	look("09:01:30", "b", 0, "b b")
	look("09:02:30", "b\nc", 0, "b c c") // while the turn before still runs
	d.Ended("h1", "m1", false)
	d.Ended("h1", "m2", true)
	d.want("list", "its Desk's turn failed or was cut short: told again at a later check", "")
	look("09:03:30", "b\nc", 0, "")
	look("09:17:30", "b\nc", 1, "b") // state's last was told well
	d.Ended("h1", "m4", false)
	look("10:20:30", "c", 0, "c") // b is gone: nothing to tell again
	look("10:21:30", "c\nd", 0, "c d d")
	d.restart()
	look("10:22:30", "c\nd", 2, "c d d")
	d.Ended("h1", fmt.Sprint("m", d.msg), true)
	d.restart()
	look("10:23:30", "c\nd", 0, "")
	look("11:30:30", "c\nd\ne", 0, "c d e e")
	d.Ended("h1", fmt.Sprint("m", d.msg), false)
	d.set(strings.ReplaceAll(toldTwice, `"ls"`, `"ls -a"`)) // another check: its first look at once
	look("11:31:30", "c\nd\ne", 0, "")
	d.want("list", "took its check's output as told (3 lines): only what comes after wakes its Desk", "")
	look("11:32:30", "f", 0, "f f")
	d.fail = checkError{"it exited with 1", ""}
	d.look("2026-11-30 11:33:30")
	d.Ended("h1", fmt.Sprint("m", d.msg), false) // its check fails since: that stands, and its own retries
	d.want("list", "its check failed: it exited with 1", "")
}

// A Desk whose every turn fails is woken again 15 minutes on: 4 times an hour by each schedule.
func TestFailingDeskWakes(t *testing.T) {
	d := newDesk(t, toldTwice)
	d.up = true
	t0 := utcAt("2026-11-30 09:00:30")
	d.lookAt(t0)
	d.out = "a"
	for i := 1; i <= 60; i++ {
		d.lookAt(t0.Add(time.Duration(i) * time.Minute))
		d.write()
		d.Ended("h1", fmt.Sprint("m", d.msg), false)
	}
	if heads := d.lines(`[yoicks] schedule "list"`); len(d.woke) != 2*4 || !strings.Contains(heads[1], "at 2026-11-30 09:16 UTC") {
		t.Errorf("%d wake-ups: %q", len(d.woke), heads)
	}
}
