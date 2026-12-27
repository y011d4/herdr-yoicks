package activity

import (
	"cmp"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/y011d4/herdr-yoicks/internal/model"
)

func kinds(evs []Event) []string {
	var out []string
	for _, e := range evs {
		out = append(out, e.Kind)
	}
	return out
}

// testLog is a log of Desk d in a file of its own, on a clock the test moves (*now, ms), telling its changes in *changed.
func testLog(t *testing.T) (l *Log, now *int64, changed *int, file string) {
	file = filepath.Join(t.TempDir(), "activity.json")
	now, changed = new(int64(1795478400000)), new(0)
	l = NewLog(map[string]string{"d": file})
	l.now, l.OnChange = func() int64 { return *now }, func() { *changed++ }
	return l, now, changed, file
}

// Each event gets the next id, but a schedule's quiet runs, while nothing else comes between, count on one; nothing to
// add, or a Desk with no file, saves and tells nothing.
func TestAdd(t *testing.T) {
	l, now, changed, _ := testLog(t)
	quiet := func(label string) Event { return Event{Kind: "schedule_quiet", Text: label} }
	l.Add("d", quiet("a"))
	*now += 60_000
	l.Add("d", quiet("b"), quiet("a")) // b between: still only quiet runs since a's last
	*now += 60_000
	l.Add("d", quiet("a"))
	p := l.Page("d", 0)
	if a := p.Events[1]; len(p.Events) != 2 || a.Text != "a" || a.Count != 3 || *a.Since != *now-120_000 || a.At != *now || a.ID != 1 || l.Mark("d").Last != 2 {
		t.Errorf("%+v", p.Events)
	}
	l.Add("d", Event{Kind: "todo_added", Text: "x"})
	l.Add("d", quiet("a")) // something else came between: a run of its own
	if p := l.Page("d", 0); len(p.Events) != 4 || p.Events[0].Count != 1 || p.Events[0].ID != 4 {
		t.Errorf("%+v", p.Events)
	}
	l.Add("d")
	l.Add("other", quiet("a"))
	(*Log)(nil).Add("d", quiet("a"))
	if *changed != 5 || l.Mark("other").Last != 0 {
		t.Errorf("told %d changes", *changed)
	}
}

// What is past its age, then past its count, is dropped (the ids go on); the file is 0600 and read again; one that can't
// be read starts afresh.
func TestUpdate(t *testing.T) {
	l, now, _, file := testLog(t)
	l.Add("d", Event{Kind: "todo_added", Text: "x"})
	*now += maxAge + 1
	l.Add("d", Event{Kind: "todo_done", Text: "y"})
	if p := l.Page("d", 0); len(p.Events) != 1 || p.Events[0].ID != 2 {
		t.Errorf("%+v", p.Events)
	}
	for range maxEvents {
		l.Add("d", Event{Kind: "todo_done", Text: "z"})
	}
	var f deskLog
	b, _ := os.ReadFile(file)
	if json.Unmarshal(b, &f); len(f.Events) != maxEvents || f.Events[0].Text != "z" || f.Last != maxEvents+2 {
		t.Errorf("%d %s", len(f.Events), f.Events[0].Text)
	}
	if fi, err := os.Stat(file); err != nil || fi.Mode().Perm() != 0o600 {
		t.Errorf("%v %v", fi.Mode(), err)
	}
	l.See("d", 3)
	if m := NewLog(map[string]string{"d": file}).Mark("d"); m.Last != maxEvents+2 || m.Seen != 3 {
		t.Errorf("reread: %+v", m)
	}
	l.files["d"] = filepath.Join(file, "x") // unsaved, it holds while this bridge runs
	if l.Add("d", Event{Kind: "todo_done"}); l.Mark("d").Last != maxEvents+3 {
		t.Errorf("%+v", l.Mark("d"))
	}
	os.WriteFile(file, []byte("{"), 0o600)
	if m := NewLog(map[string]string{"d": file}).Mark("d"); m.Last != 0 {
		t.Errorf("%+v", m)
	}
}

// A page is pageSize events at most, newest first; ?before gives the older ones.
func TestPage(t *testing.T) {
	l, _, _, _ := testLog(t)
	for i := range pageSize + 14 {
		l.Add("d", Event{Kind: "todo_added", Text: strconv.Itoa(i)})
	}
	p := l.Page("d", 0)
	if len(p.Events) != pageSize || !p.More || p.Events[0].Text != strconv.Itoa(pageSize+13) {
		t.Fatalf("%d %v %s", len(p.Events), p.More, p.Events[0].Text)
	}
	if q := l.Page("d", p.Events[len(p.Events)-1].ID); len(q.Events) != 14 || q.More || q.Events[0].ID != p.Events[len(p.Events)-1].ID-1 {
		t.Errorf("%d %v", len(q.Events), q.More)
	}
	if q := l.Page("nope", 0); q.Events == nil || len(q.Events) != 0 {
		t.Errorf("%+v", q)
	}
}

// Seen goes up to the newest, never back.
func TestSee(t *testing.T) {
	l, now, _, _ := testLog(t)
	for range 4 {
		l.Add("d", Event{Kind: "todo_added"})
	}
	l.See("d", 3)
	l.See("d", 2)
	if m := l.Mark("d"); m.Last != 4 || m.Seen != 3 || *m.SeenAt != *now {
		t.Errorf("%+v", m)
	}
	if l.See("d", 99); l.Mark("d").Seen != 4 {
		t.Errorf("%+v", l.Mark("d"))
	}
}

// How far its chat is read goes up only, a reply's posts one by one, and is kept beside what the log had: a file from before it too.
func TestReadTo(t *testing.T) {
	_, _, _, file := testLog(t)
	os.WriteFile(file, []byte(`{"last":2,"seen":1,"seenAt":5,"events":[]}`), 0o600)
	l := NewLog(map[string]string{"d": file})
	if m := l.Mark("d"); m.Read != nil {
		t.Errorf("%+v", m)
	}
	told := 0
	l.OnChange = func() { told++ }
	for _, to := range []model.ReadMark{{At: 7, N: 2}, {At: 7, N: 1}, {At: 6, N: 9}, {At: 7, N: 2}, {At: 7, N: 3}, {At: 8, N: 1}} {
		l.ReadTo("d", to)
	}
	if m := NewLog(map[string]string{"d": file}).Mark("d"); told != 3 || m.Last != 2 || m.Seen != 1 || *m.Read != (model.ReadMark{At: 8, N: 1}) {
		t.Errorf("told %d: %+v", told, m)
	}
}

// A start is deployed with another build or detail than the last start's, else restarted; the last start is known after
// its event is gone.
func TestStarted(t *testing.T) {
	l, now, _, _ := testLog(t)
	for _, c := range []struct{ build, detail, want string }{
		{"Aa", "dev 0123", "deployed"}, {"Aa", "dev 0123", "restarted"}, {"Aa", "dev 4567", "deployed"}, {"Bb", "dev 4567", "deployed"},
	} {
		l.Started(c.build, c.detail)
		if e := l.Page("d", 0).Events[0]; e.Kind != c.want || e.Text != c.build || *e.Detail != c.detail {
			t.Errorf("%v: %+v", c, e)
		}
	}
	*now += maxAge + 1
	if l.Started("Bb", "dev 4567"); !slices.Equal(kinds(l.Page("d", 0).Events), []string{"restarted"}) {
		t.Errorf("%+v", l.Page("d", 0).Events)
	}
}

// What an orchestrator's message says of its workers: each post whose thread or topic line has a summary.
func TestReports(t *testing.T) {
	text := "<!-- thread w-a: opened PR #12, CI green -->\nSee https://github.com/o/r/pull/12/files for it.\n\n---\n\n" +
		"<!-- thread w-a -->\nA follow-up without a summary.\n\n---\n\n" +
		"  <!-- thread w-a, w-b: merge #12 first -->\nboth\n\n---\n\n" +
		"<!-- thread Not A Name: x -->\nno\n\n---\n\n" +
		"<!-- thread w-c: a --> trailing -->\nno\n\n---\n\n" +
		"no tag here\n<!-- thread w-d: not the first line -->\n\n---\n\n" +
		"<!-- thread w-f: did X -->\n1. ```sh\n   make\n   ```\n\n---\n\n<!-- thread w-g: did Y -->\n\n---\n\n" + // a list item's fence
		"````\n```\n\n---\n\n<!-- thread w-h: still in the fence -->\n````\n\n---\n\n" +
		"```\n\n---\n\n<!-- thread w-e: in a fence -->\n```\n"
	got := Reports(text)
	if len(got) != 4 || *got[2].Agent != "w-f" || *got[3].Agent != "w-g" || got[0].Topic != nil {
		t.Fatalf("%+v", got)
	}
	if e := got[0]; e.Kind != "report" || e.Text != "opened PR #12, CI green" || *e.Agent != "w-a" || e.Detail != nil || *e.URL != "https://github.com/o/r/pull/12" {
		t.Errorf("%+v", e)
	}
	if e := got[1]; e.Text != "merge #12 first" || *e.Agent != "w-a" || *e.Detail != "w-a, w-b" || e.URL != nil {
		t.Errorf("%+v", e)
	}
	if got := Reports("plain words, no posts"); got != nil {
		t.Errorf("%+v", got)
	}
	// a topic line: its slug, its workers in ( ) or none (a plan)
	got = Reports("<!-- topic img-paste: mock, then API, then UI -->\nplan\n\n---\n\n" +
		"<!-- topic img-paste (w-api, w-ui): UI waits for #14 -->\nboth\n\n---\n\n" +
		"<!-- topic img-paste (w-api) -->\nno summary\n\n---\n\n" +
		"<!-- topic Img Paste: x -->\nno\n\n---\n\n<!-- topic img-paste (Not A Name): x -->\nno\n\n---\n\n<!-- topics img: x -->\nno")
	if len(got) != 2 || *got[0].Topic != "img-paste" || got[0].Agent != nil || got[0].Text != "mock, then API, then UI" {
		t.Fatalf("%+v", got)
	}
	if e := got[1]; *e.Topic != "img-paste" || *e.Agent != "w-api" || *e.Detail != "w-api, w-ui" || e.Text != "UI waits for #14" {
		t.Errorf("%+v", e)
	}
	// every post whose line reads, a summary or not, the post itself with it (the topics' index reads them all)
	tags := Tags("<!-- topic img-paste (w-api): did X -->\nplan\n\n---\n\n<!-- topic img-paste (w-api, w-ui) -->\nno summary\n\n---\n\n" +
		"<!-- thread w-a -->\nolder\n\n---\n\n<!-- topic Img: x -->\nno")
	if len(tags) != 3 || tags[0].Post != "<!-- topic img-paste (w-api): did X -->\nplan" || tags[0].Summary != "did X" ||
		*tags[1].Topic != "img-paste" || tags[1].Summary != "" || !slices.Equal(tags[1].Names, []string{"w-api", "w-ui"}) || tags[2].Topic != nil {
		t.Errorf("%+v", tags)
	}
	// the parent line, right under a topic line and nowhere else: the post keeps it, and its topic with or without it
	for post, want := range map[string]string{
		"<!-- topic a (w-a): s -->\n<!-- parent b -->\nx":  "a b words",
		"<!-- topic a: s -->\r\n \t<!--parent b-->\t\r\nx": "a b words",
		"<!-- topic a: s -->\n<!-- parent a -->":           "a a", // its own slug, as written: the web takes it out
		"<!-- topic a -->\n<!-- parent b -->\n\n":          "a b",
		"<!-- topic a: s -->\n\n<!-- parent b -->\nx":      "a - words",
		"<!-- topic a: s -->\nx\n<!-- parent b -->":        "a - words",
		"<!-- topic a: s -->\n<!-- parent Bad Slug -->\nx": "a - words",
		"<!-- topic a: s -->\n<!-- parent b --> c":         "a - words",
		"<!-- topic a: s -->\n<!-- parents b -->\nx":       "a - words",
		"<!-- topic a: s -->":                              "a -",
		"<!-- thread w-a: s -->\n<!-- parent b -->\nx":     "- - words",
	} {
		tags := Tags(post)
		if len(tags) != 1 || tags[0].Post != strings.TrimRight(post, "\n") {
			t.Fatalf("%q: %+v", post, tags)
		}
		got := *cmp.Or(tags[0].Topic, new("-")) + " " + cmp.Or(tags[0].Parent, "-")
		if tags[0].Words {
			got += " words"
		}
		if got != want {
			t.Errorf("%q: %s, want %s", post, got, want)
		}
	}
	// each topic line rules.md shows the orchestrator, as meant: topic, first worker, all of them, summary ("-": no
	// report), and the parent named right under it
	rules, err := os.ReadFile("../../orchestrator/rules.md")
	if err != nil {
		t.Fatal(err)
	}
	var read []string
	lines := strings.Split(string(rules), "\n")
	for i, l := range lines {
		if l = strings.TrimSpace(l); strings.HasPrefix(l, "<!-- topic") {
			r, post := "-", l+"\n"+strings.TrimSpace(lines[i+1])+"\nwords"
			if e := Reports(post); len(e) == 1 {
				r = fmt.Sprintf("%s %s %s %s", *e[0].Topic, *cmp.Or(e[0].Agent, new("")), *cmp.Or(e[0].Detail, new("")), e[0].Text)
			}
			if tags := Tags(post); len(tags) == 1 && tags[0].Parent != "" {
				r += " < " + tags[0].Parent
			}
			read = append(read, r)
		}
	}
	want := []string{"login-redirect   mock を作り、API、UI の順に進める", "login-redirect login-api  PR #12 を開いた、CI は緑",
		"login-redirect login-api  ログを確認、原因は設定漏れ",
		"login-redirect login-api login-api, login-ui #12 を先にマージ", "update-deps   PR #13 を開いた",
		"login-audit audit-fix  ログの抜けは別の PR で直す < login-redirect"}
	if !slices.Equal(read, want) {
		t.Errorf("%q", read)
	}
}

// A topic's last report, the newest topics first: only this Desk's, only n, none from before the time given, and none of
// an event that is no report or has no topic.
func TestTopics(t *testing.T) {
	l, now, _, _ := testLog(t)
	add := func(kind, topic, text string) {
		*now += 1000
		l.Add("d", Event{Kind: kind, Topic: &topic, Text: text})
	}
	add("report", "a", "a1")
	add("report", "b", "b1")
	from := *now
	add("report", "c", "c1")
	add("report", "a", "a2")
	add("agent_started", "d", "w")
	l.Add("d", Event{Kind: "report", Text: "no topic"})
	for _, c := range []struct {
		desk string
		from int64
		n    int
		want string
	}{{"d", 0, 9, "a2 c1 b1"}, {"d", 0, 2, "a2 c1"}, {"d", from, 9, "a2 c1"}, {"other", 0, 9, ""}} {
		var got []string
		for _, e := range l.Topics(c.desk, c.from, c.n) {
			got = append(got, e.Text)
		}
		if s := strings.Join(got, " "); s != c.want {
			t.Errorf("%s from %d, %d: %q, want %q", c.desk, c.from, c.n, s, c.want)
		}
	}
	*now += maxAge - 2500 // a1 and b1 have aged out, though nothing was added since
	if got := l.Topics("d", 0, 9); len(got) != 2 {
		t.Errorf("after a week: %+v", got)
	}
}
