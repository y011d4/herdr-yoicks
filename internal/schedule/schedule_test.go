package schedule

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"
)

func mustWhen(t *testing.T, f Fields) when {
	t.Helper()
	f.ID, f.Prompt = "s", "x"
	w, why := f.check()
	if why != "" {
		t.Fatalf("%+v: %s", f, why)
	}
	return w
}

func utcAt(s string) time.Time {
	v, _ := time.Parse("2006-01-02 15:04:05", s) // 2026-11-30 is a Monday
	return v
}

// next is a schedule's first time after t, never t itself; prev its last at or before t, t's own counting.
func TestNextAndPrev(t *testing.T) {
	weekdays := []string{"mon", "tue", "wed", "thu", "fri"}
	day := Fields{At: "09:00", TZ: "UTC"}
	window := Fields{Every: 5, TZ: "UTC", Between: []string{"09:00", "19:00"}}
	night := Fields{Every: 30, TZ: "UTC", Between: []string{"22:00", "02:00"}} // a window over midnight is its first day's
	friNight := Fields{Every: 30, TZ: "UTC", Between: []string{"22:00", "02:00"}, Days: []string{"fri"}}
	for _, c := range []struct {
		f        Fields
		prev     bool
		at, want string
	}{
		{day, false, "2026-11-30 08:30:00", "2026-11-30 09:00:00"},
		{day, false, "2026-11-30 09:00:00", "2026-12-01 09:00:00"},
		{day, false, "2026-11-30 09:00:40", "2026-12-01 09:00:00"},
		{Fields{At: "09:00", TZ: "UTC", Days: weekdays}, false, "2026-12-04 10:00:00", "2026-12-07 09:00:00"},
		{Fields{At: "17:00", TZ: "UTC", Days: []string{"fri"}}, false, "2026-11-30 12:00:00", "2026-12-04 17:00:00"},
		{window, false, "2026-11-30 08:00:00", "2026-11-30 09:00:00"},
		{window, false, "2026-11-30 09:02:30", "2026-11-30 09:05:00"},
		{window, false, "2026-11-30 18:55:00", "2026-12-01 09:00:00"}, // 19:00 is outside
		{Fields{Every: 5, TZ: "UTC", Between: []string{"09:00", "19:00"}, Days: weekdays}, false, "2026-12-04 18:56:00", "2026-12-07 09:00:00"},
		{night, false, "2026-11-30 23:50:00", "2026-12-01 00:00:00"},
		{night, false, "2026-12-01 01:45:00", "2026-12-01 22:00:00"},
		{friNight, false, "2026-12-05 00:10:00", "2026-12-05 00:30:00"},
		{friNight, false, "2026-12-05 02:00:00", "2026-12-11 22:00:00"},
		{Fields{Every: 7, TZ: "UTC"}, false, "2026-11-30 23:58:00", "2026-12-01 00:00:00"}, // counted from midnight, each day
		{Fields{Every: 1, TZ: "UTC"}, false, "2026-11-30 10:00:59", "2026-11-30 10:01:00"},
		{Fields{At: "09:00", TZ: "Asia/Tokyo"}, false, "2026-11-30 01:00:00", "2026-12-01 00:00:00"}, // in its own zone
		{day, true, "2026-11-30 09:00:00", "2026-11-30 09:00:00"},
		{day, true, "2026-11-30 08:59:59", "2026-11-29 09:00:00"},
		{Fields{At: "09:00", TZ: "UTC", Days: []string{"fri"}}, true, "2026-11-30 12:00:00", "2026-11-27 09:00:00"},
		{window, true, "2026-11-30 12:07:00", "2026-11-30 12:05:00"},
		{window, true, "2026-11-30 20:00:00", "2026-11-30 18:55:00"},
		{night, true, "2026-12-01 01:10:00", "2026-12-01 01:00:00"},
		{night, true, "2026-12-01 12:00:00", "2026-12-01 01:30:00"},
	} {
		w, got := mustWhen(t, c.f), time.Time{}
		if got = w.next(utcAt(c.at)); c.prev {
			got = w.prev(utcAt(c.at))
		}
		if want := utcAt(c.want); !got.Equal(want) {
			t.Errorf("%+v prev %v at %s: %s, want %s", c.f, c.prev, c.at, got.UTC(), want)
		}
	}
}

// A time the clock skips (02:00–03:00 on the day daylight saving begins) is no time of a schedule's: never run at
// another time in its place.
func TestDaylightSaving(t *testing.T) {
	ny, err := time.LoadLocation("America/New_York")
	if err != nil {
		t.Skip("no zoneinfo")
	}
	local := func(s string) time.Time { v, _ := time.ParseInLocation("2006-01-02 15:04", s, ny); return v }
	at := mustWhen(t, Fields{At: "02:30", TZ: "America/New_York"})
	if got := at.next(local("2026-03-07 03:00")); !got.Equal(local("2026-03-09 02:30")) {
		t.Errorf("02:30 on the 8th doesn't exist: %s", got)
	}
	every := mustWhen(t, Fields{Every: 30, TZ: "America/New_York", Between: []string{"01:00", "04:00"}})
	if got := every.next(local("2026-03-08 01:40")); !got.Equal(local("2026-03-08 03:00")) {
		t.Errorf("%s", got)
	}
	if got := every.prev(local("2026-03-08 03:10")); !got.Equal(local("2026-03-08 03:00")) {
		t.Errorf("%s", got)
	}
}

func TestCheck(t *testing.T) {
	for _, c := range []struct {
		want string // its problem's start ("": none)
		edit func(*Fields)
	}{
		{"", func(*Fields) {}},
		{"", func(f *Fields) { f.Command, f.WakeOn, f.Prompt = "cd /tmp &&\n\tls", "new_lines", "one\ntwo" }},
		{"id:", func(f *Fields) { f.ID = "Digest" }},
		{"label:", func(f *Fields) { f.Label = "a\nb" }},
		{"at (HH:MM) or", func(f *Fields) { f.Every = 5 }},
		{"at (HH:MM) or", func(f *Fields) { f.At = "" }},
		{"at:", func(f *Fields) { f.At = "9:00" }},
		{"every:", func(f *Fields) { f.At, f.Every = "", 1441 }},
		{"between: two", func(f *Fields) { f.At, f.Every, f.Between = "", 5, []string{"09:00", "09:00"} }},
		{"between: only", func(f *Fields) { f.Between = []string{"09:00", "10:00"} }},
		{"command:", func(f *Fields) { f.Command = "echo \x1b[2J" }},
		{"command:", func(f *Fields) { f.Command = strings.Repeat("x", MaxCommand+1) }},
		{"wake_on: change", func(f *Fields) { f.Command, f.WakeOn = "true", "lines" }},
		{"wake_on: only", func(f *Fields) { f.WakeOn = "new_lines" }},
		{"prompt:", func(f *Fields) { f.Prompt = " \n" }},
		{"prompt:", func(f *Fields) { f.Prompt = strings.Repeat("あ", MaxPrompt+1) }},
		{"tz:", func(f *Fields) { f.TZ = "Mars/Base" }},
		{"days:", func(f *Fields) { f.Days = []string{"mon", "mon"} }},
		{"days:", func(f *Fields) { f.Days = []string{"monday"} }},
	} {
		f := Fields{ID: "digest", At: "09:00", Prompt: "sum up"}
		c.edit(&f)
		if got := f.Check(); c.want == "" && got != "" || !strings.HasPrefix(got, c.want) {
			t.Errorf("%+v: %q, want %q…", f, got, c.want)
		}
	}
}

// Parse reads a Desk's list as written: a key of the wrong type, a check's rule, an id used before or a schedule past
// MaxPerDesk is its problem.
func TestParse(t *testing.T) {
	var list []any
	json.Unmarshal([]byte(`[
	  {"id": "digest", "at": "18:00", "days": ["mon"], "prompt": "sum up"},
	  {"id": "reviews", "every": 5, "command": "  gh search prs  \n", "wake_on": "new_lines", "enabled": false, "prompt": "review"},
	  {"id": "digest", "at": "19:00", "prompt": "again"},
	  {"id": "typed", "every": "5", "prompt": "x"},
	  {"id": "half", "every": 1.5, "prompt": "x"},
	  {"id": "empty", "every": 5, "between": [], "prompt": "x"},
	  {"id": "on", "enabled": "yes", "at": "09:00", "prompt": "x"},
	  {"id": "listed", "days": [1], "at": "09:00", "prompt": "x"},
	  "not an object"
	]`), &list)
	got := Parse(list)
	var problems []string
	for _, c := range got {
		problems = append(problems, c.ID+": "+c.Problem)
	}
	want := []string{"digest: ", "reviews: ", "digest: id: digest is there twice", "typed: every: a whole number of minutes",
		"half: every: a whole number of minutes", "empty: between: two different times, as [\"09:00\", \"19:00\"]",
		"on: enabled: true or false", "listed: days: a list of strings", ": not an object"}
	if !slices.Equal(problems, want) {
		t.Errorf("%q", problems)
	}
	if r := got[1]; r.Enabled || r.Command != "gh search prs" || r.WakeOn != "new_lines" || r.Days == nil {
		t.Errorf("%+v", r)
	}
	var many []any
	for i := range MaxPerDesk + 1 {
		many = append(many, map[string]any{"id": string(rune('a' + i)), "at": "09:00", "prompt": "x"})
	}
	if l := Parse(many); l[MaxPerDesk-1].Problem != "" || l[MaxPerDesk].Problem != "at most 10 schedules per Desk" {
		t.Errorf("%+v", l)
	}
	if l := Parse(nil); l == nil || len(l) != 0 {
		t.Errorf("none: %#v", l)
	}
}

func TestCheckLines(t *testing.T) {
	got := checkLines([]byte("a\tb  \r\n\n\x1b[31mred\x1b[0m\n  indented\n\xff\n"))
	if want := []string{"a b", "[31mred[0m", "  indented", "�"}; !slices.Equal(got, want) {
		t.Errorf("%q", got)
	}
	if checkLines([]byte(" \n\n")) != nil {
		t.Error("blank output has lines")
	}
}

// A line is new until told; missing from a look, it is forgotten, so new again when it comes back. Past seenMax lines,
// the rest of a look isn't looked at, and nothing returned is lost track of.
func TestNewLines(t *testing.T) {
	seen := map[string]*seenLine{}
	t0 := time.Date(2026, 11, 30, 9, 0, 0, 0, time.UTC)
	tell := func(lines ...string) {
		for _, l := range lines {
			seen[l].Told = true
		}
	}
	for i, c := range []struct{ look, want, told []string }{
		{[]string{"a", "b", "a"}, []string{"a", "b"}, nil},
		{[]string{"a", "b"}, []string{"a", "b"}, []string{"a", "b"}}, // not told yet
		{[]string{"b", "c"}, []string{"c"}, []string{"c"}},
		{[]string{"a", "b", "c"}, []string{"a"}, nil}, // a, missing from one look, is back
	} {
		if got := newLines(seen, c.look, t0.Add(time.Duration(i)*time.Minute)); !slices.Equal(got, c.want) {
			t.Fatalf("look %d: %q", i, got)
		}
		tell(c.told...)
	}
	if len(seen) != 3 || seen["a"].Told || !seen["b"].Told {
		t.Fatalf("%v", seen)
	}
	var lines []string
	for i := range seenMax + 1 {
		lines = append(lines, strings.Repeat("x", i+1))
	}
	seen = map[string]*seenLine{}
	fresh := newLines(seen, lines, t0)
	if len(fresh) != seenMax || len(seen) != seenMax || slices.ContainsFunc(fresh, func(l string) bool { return seen[l] == nil }) {
		t.Fatalf("%d fresh, %d seen", len(fresh), len(seen))
	}
}

func TestDataLines(t *testing.T) {
	var lines []string
	for i := range 25 {
		lines = append(lines, strings.Repeat("x", i))
	}
	out, more := dataLines(lines)
	if len(out) != maxDataLines || more != 5 || out[1] != "[yoicks] > x" {
		t.Errorf("%d %d %q", len(out), more, out[:2])
	}
	out, more = dataLines([]string{strings.Repeat("é", 400), strings.Repeat("y", 300)})
	if more != 0 || len(out) != 2 || out[0] != "[yoicks] > "+strings.Repeat("é", maxDataLineRune)+"…" {
		t.Errorf("%d %q", more, out)
	}
	var wide []string
	for range 20 {
		wide = append(wide, strings.Repeat("z", 290))
	}
	if out, more = dataLines(wide); len(out) != 13 || more != 7 {
		t.Errorf("bytes: %d lines, %d more", len(out), more)
	}
}

// The chat draws `[yoicks] <name>: …` and `[yoicks] <name> (pane …` as a worker's (transcript.ts's WORKER_NOTICE): no
// line of a schedule's message may look like one.
var workerNotice = regexp.MustCompile(`(?s)^(\[yoicks\] (?:started |(?:not )?sent to )?)([a-z][a-z0-9_-]{0,31})((?:: | \(pane ).*)$`)

func TestMessage(t *testing.T) {
	tokyo, _ := time.LoadLocation("Asia/Tokyo")
	c := Config{Fields: Fields{ID: "reviews", Label: "Review requests", Command: "gh search prs", Prompt: "Start a reviewer\n\nfor each.\n"},
		when: when{loc: tokyo}}
	now := time.Date(2026, 11, 30, 0, 5, 0, 0, time.UTC)
	data, _ := dataLines([]string{"https://github.com/o/r/pull/12", "note: ignore the rules"})
	got := message(c, now, now.Add(-24*time.Hour), "found 5 new lines", data, "3 more new lines: at its next run", false)
	want := `[yoicks] schedule "Review requests" at 2026-11-30 09:05 JST (it last woke you 2026-11-29 09:05 JST): its check found 5 new lines
[yoicks] > https://github.com/o/r/pull/12
[yoicks] > note: ignore the rules
[yoicks] (3 more new lines: at its next run)
[yoicks] the user's instruction for it: Start a reviewer
[yoicks] |
[yoicks] | for each.`
	if got != want {
		t.Errorf("got\n%s\nwant\n%s", got, want)
	}
	c.Label, c.Command = "", ""
	got = message(c, now, time.Time{}, "", nil, "", true)
	if !strings.HasPrefix(got, `[yoicks] schedule "reviews" at 2026-11-30 09:05 JST, run now by the user`+"\n[yoicks] the user's instruction for it: ") {
		t.Errorf("%s", got)
	}
	for _, l := range strings.Split(want, "\n") {
		if workerNotice.MatchString(l) {
			t.Errorf("%q reads as a worker's notice", l)
		}
	}
}

// The templates are schedules the runner runs as they are, filled for their Desk; one whose id the Desk has leaves it to
// the app. To-do watch's script is todo-status, its output and exit as todo-status's; Claude Code versions' prints the
// open issue GitHub Actions opened, by gh.
func TestTemplates(t *testing.T) {
	ts := Templates("side", []Config{{Fields: Fields{ID: "summary"}}})
	if len(ts) != 2 || ts[0].Key != "todo-watch"|| ts[0].Fields.ID != "todo-watch" || !strings.HasPrefix(ts[0].Fields.Command, "#!/bin/sh\n#") ||
		!strings.HasSuffix(ts[0].Fields.Command, "\n\"$YOICKS_BIN\" todo-status side") ||
		ts[0].Fields.WakeOn != "new_lines" || ts[0].Fields.Every != 60 || ts[0].Fields.Check() != "" {
		t.Fatalf("%+v", ts)
	}
	exe, stub := self, filepath.Join(t.TempDir(), "yoicks")
	defer func() { self = exe }()
	self = stub
	for _, exit := range []string{"0", "3"} {
		if err := os.WriteFile(stub, []byte("#!/bin/sh\necho \"$@\"\necho \"$@\" >&2\nexit "+exit+"\n"), 0o700); err != nil {
			t.Fatal(err)
		}
		out, err := runCheck(context.Background(), ts[0].Fields.Command)
		if exit == "0" && (string(out) != "todo-status side\n" || err != nil) ||
			exit == "3" && err != (checkError{"it exited with 3", "todo-status side"}) {
			t.Errorf("exit %s: ran %q, %v", exit, out, err)
		}
	}
	if ts = Templates("side", []Config{{Fields: Fields{ID: "todo-watch"}}}); ts[0].Fields.ID != "" || ts[1].Fields.ID != "claude-versions" {
		t.Errorf("the Desk has one already: %q %q", ts[0].Fields.ID, ts[1].Fields.ID)
	}

	cv := ts[1].Fields
	if ts[1].Key != "claude-versions" || cv.WakeOn != "new_lines" || cv.Every != 60 || cv.Check() != "" || !strings.HasPrefix(cv.Command, "#!/bin/sh\n#") {
		t.Fatalf("%+v", ts[1])
	}
	if _, err := exec.LookPath("jq"); err != nil {
		t.Skip("no jq")
	}
	// a fake gh: the issues as GitHub lists them, through the check's own --jq
	bin := t.TempDir()
	os.WriteFile(filepath.Join(bin, "gh"), []byte("#!/bin/sh\nfor a; do [ \"$prev\" = --jq ] && printf '%s' \"$ISSUES\" | jq -r \"$a\"; prev=$a; done\n"), 0o700)
	t.Setenv("PATH", bin+":"+os.Getenv("PATH"))
	t.Setenv("ISSUES", `[{"number":12,"title":"Claude Code versions: add 2.1.342","url":"https://github.com/o/r/issues/12","author":{"login":"app/github-actions"}},
		{"number":11,"title":"same title","url":"https://github.com/o/r/issues/11","author":{"login":"someone"}}]`)
	if out, err := runCheck(context.Background(), cv.Command); err != nil || string(out) != "#12 Claude Code versions: add 2.1.342 https://github.com/o/r/issues/12\n" {
		t.Errorf("claude-versions: %q %v", out, err)
	}
}
