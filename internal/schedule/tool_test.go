package schedule

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/model"
)

// parsed is Parse of a desk.json's schedules, as JSON.
func parsed(t *testing.T, js string) []Config {
	t.Helper()
	var list []any
	if err := json.Unmarshal([]byte(js), &list); err != nil {
		t.Fatal(err)
	}
	return Parse(list)
}

// A pending mark (any value) holds a schedule with a command: its view says which command waits (its sha256), and it
// doesn't run; without a command the mark means nothing.
func TestParsePending(t *testing.T) {
	list := parsed(t, `[{"id": "a", "every": 60, "command": "gh pr list", "pending": "x", "prompt": "p"},
		{"id": "b", "every": 60, "command": "gh pr list", "prompt": "p"},
		{"id": "c", "every": 60, "pending": "x", "prompt": "p"},
		{"id": "d", "every": 60, "command": "gh pr list", "pending": "x", "approved_before": true, "prompt": "p"},
		{"id": "e", "every": 60, "command": "gh pr list", "approved_before": true, "prompt": "p"}]`)
	if list[0].Pending != CommandHash("gh pr list") || len(list[0].Pending) != 64 || list[0].Problem != "" || list[0].runs() {
		t.Errorf("%+v", list[0])
	}
	if list[1].Pending != "" || !list[1].runs() || list[2].Pending != "" || !list[2].runs() {
		t.Errorf("%+v %+v", list[1], list[2])
	}
	if list[0].Kept || !list[3].Kept || list[4].Kept { // kept only while it waits
		t.Errorf("%+v %+v %+v", list[0], list[3], list[4])
	}
}

// A saved command's mark: a Desk's new or changed command waits; one it leaves as it is keeps its state; the user's own
// command (a new one, or one they changed in Settings) never waits, and their approval clears the mark only for the very
// command it names.
func TestPending(t *testing.T) {
	h := CommandHash
	for _, c := range []struct {
		name         string
		byDesk       bool
		command, was string
		marked       bool
		approved     string
		want         string
	}{
		{"desk: none", true, "", "x", true, "", ""},
		{"desk: new", true, "x", "", false, "", h("x")},
		{"desk: changed an approved one", true, "y", "x", false, "", h("y")},
		{"desk: changed a waiting one", true, "y", "x", true, "", h("y")},
		{"desk: left an approved one", true, "x", "x", false, "", ""},
		{"desk: left a waiting one", true, "x", "x", true, "", h("x")},
		{"desk: never approves", true, "x", "x", true, h("x"), h("x")},
		{"user: new", false, "x", "", false, "", ""},
		{"user: changed a waiting one", false, "y", "x", true, "", ""},
		{"user: left a waiting one", false, "x", "x", true, "", h("x")},
		{"user: approved it", false, "x", "x", true, h("x"), ""},
		{"user: approved another text", false, "x", "x", true, h("y"), h("x")},
		{"user: left an approved one", false, "x", "x", false, "", ""},
	} {
		if got := Pending(c.byDesk, c.command, c.was, c.marked, c.approved); got != c.want {
			t.Errorf("%s: %q, want %q", c.name, got, c.want)
		}
	}
}

// A schedule stays the user's to remove once its command was theirs (approved, or written in Settings: no mark), while a
// Desk's change waits for approval; one whose only command was ever a Desk's doesn't.
func TestKept(t *testing.T) {
	for _, c := range []struct {
		name         string
		pending, was string
		marked, kept bool
		want         bool
	}{
		{"the user's changed by a Desk", "h", "x", false, false, true},
		{"kept, changed again", "h", "x", true, true, true},
		{"a Desk's, changed again", "h", "x", true, false, false},
		{"none before", "h", "", false, false, false},
		{"approved or the user's own: nothing waits", "", "x", true, true, false},
	} {
		if got := Kept(c.pending, c.was, c.marked, c.kept); got != c.want {
			t.Errorf("%s: %v", c.name, got)
		}
	}
}

func TestDeskChange(t *testing.T) {
	const file = `[{"id": "news", "label": "News", "at": "09:00", "days": ["mon"], "prompt": "Summarize the news."},
		{"id": "fast", "every": 5, "prompt": "Look."},
		{"id": "prs", "every": 60, "command": "gh pr list", "prompt": "Tell me."},
		{"id": "wait", "every": 60, "command": "gh run list", "pending": "x", "prompt": "Tell me."}]`
	no := false
	yes := true
	type want struct {
		err     string
		ids     []string
		check   func(map[string]Fields) bool
		removed string
	}
	for _, c := range []struct {
		name string
		ch   Change
		want want
	}{
		{"nothing", Change{}, want{ids: []string{"news", "fast", "prs", "wait"}}},
		{"add at", Change{Add: []NewSchedule{{ID: "new", Prompt: "Say hi.", Times: Times{At: "18:00", Command: "  date  "}}}},
			want{ids: []string{"news", "fast", "prs", "wait", "new"}, check: func(m map[string]Fields) bool {
				f := m["new"]
				return f.Enabled && f.At == "18:00" && f.Command == "date" && f.Days != nil && len(f.Days) == 0 && f.Prompt == "Say hi."
			}}},
		{"add hourly", Change{Add: []NewSchedule{{ID: "new", Prompt: "p", Times: Times{Every: 60, Between: []string{"09:00", "18:00"}, Days: []string{"mon"}, TZ: "UTC", Label: "L"}}}},
			want{ids: []string{"news", "fast", "prs", "wait", "new"}, check: func(m map[string]Fields) bool {
				f := m["new"]
				return f.Every == 60 && slices.Equal(f.Between, []string{"09:00", "18:00"}) && f.TZ == "UTC" && f.Label == "L"
			}}},
		{"add too often", Change{Add: []NewSchedule{{ID: "new", Prompt: "p", Times: Times{Every: 59}}}}, want{err: "add new: every: at least 60 minutes"}},
		// a command the user approves is read as it runs, and comes back from the app's editor as it is: printable ASCII,
		// tabs and line breaks only (no control, format, invisible, right-to-left or look-alike character)
		{"add a script", Change{Add: []NewSchedule{{ID: "new", Prompt: "p", Times: Times{At: "10:00", Command: "#!/bin/sh\n\tgrep -e 'retry (#1)' log | tail -n 3 # $HOME/~"}}}},
			want{ids: []string{"news", "fast", "prs", "wait", "new"}}},
		{"add Japanese", Change{Add: []NewSchedule{{ID: "new", Prompt: "p", Times: Times{At: "10:00", Command: "grep 'エラー' log"}}}}, want{err: "add new: command: U+30A8"}},
		{"add a saltillo", Change{Add: []NewSchedule{{ID: "new", Prompt: "p", Times: Times{At: "10:00", Command: "echo \ua78ca; date\ua78c"}}}}, want{err: "add new: command: U+A78C"}},
		{"add a full width hash", Change{Add: []NewSchedule{{ID: "new", Prompt: "p", Times: Times{At: "10:00", Command: "echo a \uff03; date"}}}}, want{err: "add new: command: U+FF03"}},
		{"add a CR", Change{Add: []NewSchedule{{ID: "new", Prompt: "p", Times: Times{At: "10:00", Command: "echo a\recho b"}}}},
			want{err: "add new: command: a command or script"}},
		{"add a bidi override", Change{Add: []NewSchedule{{ID: "new", Prompt: "p", Times: Times{At: "10:00", Command: "echo \u202ea"}}}},
			want{err: "add new: command: U+202E"}},
		{"add a BOM", Change{Add: []NewSchedule{{ID: "new", Prompt: "p", Times: Times{At: "10:00", Command: "date\ufeff"}}}}, want{err: "add new: command: U+FEFF"}},
		{"add a no-break space", Change{Add: []NewSchedule{{ID: "new", Prompt: "p", Times: Times{At: "10:00", Command: "rm\u00a0x"}}}}, want{err: "add new: command: U+00A0"}},
		{"add a filler", Change{Add: []NewSchedule{{ID: "new", Prompt: "p", Times: Times{At: "10:00", Command: "a\u3164b"}}}}, want{err: "add new: command: U+3164"}},
		{"add a blank symbol", Change{Add: []NewSchedule{{ID: "new", Prompt: "p", Times: Times{At: "10:00", Command: "rm\u2800x"}}}}, want{err: "add new: command: U+2800"}},
		{"add right to left", Change{Add: []NewSchedule{{ID: "new", Prompt: "p", Times: Times{At: "10:00", Command: "cat \u05d0 > \u05d1"}}}}, want{err: "add new: command: U+05D0"}},
		{"add a blank letter", Change{Add: []NewSchedule{{ID: "new", Prompt: "p", Times: Times{At: "10:00", Command: "echo a\U00013441#; date"}}}}, want{err: "add new: command: U+13441"}},
		{"add a filler letter", Change{Add: []NewSchedule{{ID: "new", Prompt: "p", Times: Times{At: "10:00", Command: "a\U00016FE4b"}}}}, want{err: "add new: command: U+16FE4"}},
		{"add a combining mark", Change{Add: []NewSchedule{{ID: "new", Prompt: "p", Times: Times{At: "10:00", Command: "rm a\u0338"}}}}, want{err: "add new: command: U+0338"}},
		{"edit to a zero width", Change{Edit: []ScheduleEdit{{ID: "prs", Times: Times{Command: "gh pr\u200b list"}}}}, want{err: "edit prs: command: U+200B"}},
		{"add twice", Change{Add: []NewSchedule{{ID: "news", Prompt: "p", Times: Times{At: "10:00"}}}}, want{err: "add news: there is one with that id"}},
		{"add bad", Change{Add: []NewSchedule{{ID: "new", Prompt: "p", Times: Times{At: "25:00"}}}}, want{err: "add new: at: a time as HH:MM"}},
		{"add neither", Change{Add: []NewSchedule{{ID: "new", Prompt: "p"}}}, want{err: "add new: at (HH:MM) or every"}},
		{"add past the limit", Change{Add: []NewSchedule{{ID: "a1", Prompt: "p", Times: Times{At: "10:00"}}, {ID: "a2", Prompt: "p", Times: Times{At: "10:00"}},
			{ID: "a3", Prompt: "p", Times: Times{At: "10:00"}}, {ID: "a4", Prompt: "p", Times: Times{At: "10:00"}}, {ID: "a5", Prompt: "p", Times: Times{At: "10:00"}},
			{ID: "a6", Prompt: "p", Times: Times{At: "10:00"}}, {ID: "a7", Prompt: "p", Times: Times{At: "10:00"}}}}, want{err: "at most 10 schedules"}},
		{"edit only what is given", Change{Edit: []ScheduleEdit{{ID: "news", Prompt: "Summarize it."}}},
			want{ids: []string{"news", "fast", "prs", "wait"}, check: func(m map[string]Fields) bool {
				f := m["news"]
				return f.Prompt == "Summarize it." && f.At == "09:00" && slices.Equal(f.Days, []string{"mon"}) && f.Label == "News" && f.Enabled
			}}},
		{"edit at to every", Change{Edit: []ScheduleEdit{{ID: "news", Times: Times{Every: 120, Between: []string{"09:00", "17:00"}, Days: []string{}}}}},
			want{ids: []string{"news", "fast", "prs", "wait"}, check: func(m map[string]Fields) bool {
				f := m["news"]
				return f.At == "" && f.Every == 120 && len(f.Between) == 2 && len(f.Days) == 0
			}}},
		{"edit every to at, all day", Change{Edit: []ScheduleEdit{{ID: "prs", Times: Times{At: "08:00"}}}},
			want{ids: []string{"news", "fast", "prs", "wait"}, check: func(m map[string]Fields) bool {
				return m["prs"].At == "08:00" && m["prs"].Every == 0 && m["prs"].Between == nil
			}}},
		{"edit between cleared", Change{Edit: []ScheduleEdit{{ID: "news", Times: Times{Every: 60, Between: []string{}}}}},
			want{ids: []string{"news", "fast", "prs", "wait"}, check: func(m map[string]Fields) bool { return m["news"].Between == nil }}},
		{"edit at and every", Change{Edit: []ScheduleEdit{{ID: "news", Times: Times{At: "08:00", Every: 60}}}}, want{err: "edit news: at (HH:MM) or every"}},
		{"turn off a fast one", Change{Edit: []ScheduleEdit{{ID: "fast", Enabled: &no}}},
			want{ids: []string{"news", "fast", "prs", "wait"}, check: func(m map[string]Fields) bool { return !m["fast"].Enabled && m["fast"].Every == 5 }}},
		{"edit a fast one", Change{Edit: []ScheduleEdit{{ID: "fast", Prompt: "Look again."}}}, want{err: "edit fast: every: at least 60 minutes"}},
		{"turn a fast one on", Change{Edit: []ScheduleEdit{{ID: "fast", Enabled: &yes, Times: Times{Every: 90}}}},
			want{ids: []string{"news", "fast", "prs", "wait"}, check: func(m map[string]Fields) bool { return m["fast"].Every == 90 }}},
		{"edit a command", Change{Edit: []ScheduleEdit{{ID: "prs", Times: Times{Command: "gh pr list --draft"}}}},
			want{ids: []string{"news", "fast", "prs", "wait"}, check: func(m map[string]Fields) bool { return m["prs"].Command == "gh pr list --draft" }}},
		{"edit none", Change{Edit: []ScheduleEdit{{ID: "gone", Prompt: "p"}}}, want{err: "edit gone: no schedule with that id"}},
		{"remove prompt-only", Change{Remove: []string{"news"}},
			want{ids: []string{"fast", "prs", "wait"}, removed: `{"id":"news","prompt":"Summarize the news.","at":"09:00","days":["mon"],"label":"News"}`}},
		{"remove one waiting", Change{Remove: []string{"wait"}},
			want{ids: []string{"news", "fast", "prs"}, removed: `{"id":"wait","prompt":"Tell me.","every":60,"command":"gh run list"}`}},
		{"remove an approved check", Change{Remove: []string{"prs"}}, want{err: "remove prs: its check command is the user's"}},
		{"remove none", Change{Remove: []string{"gone"}}, want{err: "remove gone: no schedule with that id"}},
		{"refused whole", Change{Edit: []ScheduleEdit{{ID: "news", Prompt: "x"}}, Remove: []string{"prs"}}, want{err: "remove prs"}},
	} {
		out, removed, err := c.ch.Apply(parsed(t, file))
		if c.want.err != "" {
			if err == nil || !strings.HasPrefix(err.Error(), c.want.err) {
				t.Errorf("%s: %v, want %q", c.name, err, c.want.err)
			}
			continue
		}
		if err != nil {
			t.Errorf("%s: %v", c.name, err)
			continue
		}
		var ids []string
		m := map[string]Fields{}
		for _, f := range out {
			ids, m[f.ID] = append(ids, f.ID), f
		}
		if !slices.Equal(ids, c.want.ids) || c.want.check != nil && !c.want.check(m) {
			t.Errorf("%s: %+v", c.name, out)
		}
		got := ""
		if len(removed) > 0 {
			b, _ := json.Marshal(removed[0])
			got = string(b)
		}
		if got != c.want.removed {
			t.Errorf("%s: removed %s, want %s", c.name, got, c.want.removed)
		}
	}
	// a schedule the bridge can't run stops every change: what the Desk would save back isn't what the file says
	if _, _, err := (Change{Add: []NewSchedule{{ID: "n", Prompt: "p", Times: Times{At: "10:00"}}}}).Apply(parsed(t, `[{"id": "x", "every": 1.5, "prompt": "p"}]`)); err == nil ||
		!strings.Contains(err.Error(), "x doesn't run (every: a whole number of minutes)") {
		t.Errorf("%v", err)
	}
	// a command that was the user's stays theirs to remove while a Desk's change of it waits for approval
	if _, _, err := (Change{Remove: []string{"x"}}).Apply(parsed(t, `[{"id": "x", "every": 60, "command": "date", "pending": "h", "approved_before": true, "prompt": "p"}]`)); err == nil ||
		!strings.HasPrefix(err.Error(), "remove x: its check command is the user's") {
		t.Errorf("%v", err)
	}
	// the user's own command, as they wrote it, doesn't stop a Desk's edit of something else
	if _, _, err := (Change{Edit: []ScheduleEdit{{ID: "x", Prompt: "q"}}}).Apply(parsed(t, `[{"id": "x", "every": 60, "command": "rm\u00a0x", "prompt": "p"}]`)); err != nil {
		t.Errorf("%v", err)
	}
}

// What the tool answers: a line per schedule (on or off, when, next run, last result, its check, its instruction's
// start), the ones removed as add takes them, and what waits for the user's approval.
func TestDeskText(t *testing.T) {
	list := parsed(t, `[{"id": "news", "label": "News", "at": "09:00", "days": ["mon", "fri"], "tz": "Asia/Tokyo", "prompt": "Summarize the news of the day for me, in three lines at most, and say which one matters most."},
		{"id": "prs", "enabled": false, "every": 60, "between": ["09:00", "18:00"], "command": "gh pr list", "prompt": "Tell me."},
		{"id": "wait", "every": 120, "command": "gh run list", "pending": "x", "prompt": "Tell me\nmore."}]`)
	utc := time.UTC
	at := time.Date(2026, 12, 21, 0, 0, 0, 0, utc).UnixMilli()
	views := []model.ScheduleView{{ID: "news", Enabled: true, NextAt: new(at), Last: &model.ScheduleResult{At: at - 86_400_000, OK: true, Text: "woke its Desk: its instruction"}},
		{ID: "prs"}, {ID: "wait", Enabled: true}}
	got := Text(list, views, []NewSchedule{{ID: "old", Prompt: "p", Times: Times{At: "10:00"}}}, utc)
	want := `- news: on, at 09:00 on mon,fri (Asia/Tokyo), next 2026-12-21 00:00, last 2026-12-20 00:00 ok: "woke its Desk: its instruction", no check, "Summarize the news of the day for me, in three lines at most…"
- prs: off, every 60 min 09:00-18:00, check approved, "Tell me."
- wait: on, every 120 min, not run yet, check waiting for the user's approval, "Tell me more."
removed old, to add again: {"id":"old","prompt":"p","at":"10:00"}
A check waiting for approval doesn't run: tell the user to approve it in Settings → the Desk's Schedules, and add a to-do item for it.`
	if got != want {
		t.Errorf("got\n%s\nwant\n%s", got, want)
	}
	if got := Text(nil, nil, nil, utc); got != "no schedules" {
		t.Errorf("%q", got)
	}
}
