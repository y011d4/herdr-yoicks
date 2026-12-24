package app

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/activity"
	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/internal/todo"
)

// assistantLine is a Desk's reply as its transcript has it, at ts (RFC 3339), a subagent's if side.
func assistantLine(ts string, side bool, text string) string {
	b, _ := json.Marshal(map[string]any{"type": "assistant", "timestamp": ts, "isSidechain": side,
		"message": map[string]any{"role": "assistant", "content": []any{map[string]any{"type": "text", "text": text}}}})
	return string(b) + "\n"
}

func ms(ts string) int64 { t, _ := time.Parse(time.RFC3339, ts); return t.UnixMilli() }

func topicsOf(ts []deskTopic) string {
	var out []string
	for _, x := range ts {
		last := "-"
		if x.Last != nil {
			last = time.UnixMilli(*x.Last).UTC().Format("15:04")
		}
		s := x.Slug + " " + last + " [" + strings.Join(x.Workers, ",") + "] " + x.Summary
		if x.Parent != "" {
			s += " < " + x.Parent
		}
		out = append(out, s)
	}
	return strings.Join(out, " | ")
}

// A Desk's topics from its whole transcript: each topic line's slug, its latest summary, its last post's time and its
// workers, the first to come first, its posts as the chat shows them; read on from where it stopped as the file grows
// (a line still being written left for later), afresh once it is another file or a shorter one.
func TestTopicIndex(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "s.jsonl")
	write := func(flag int, s string) {
		t.Helper()
		f, err := os.OpenFile(file, flag|os.O_CREATE|os.O_WRONLY, 0o600)
		if err != nil {
			t.Fatal(err)
		}
		f.WriteString(s)
		f.Close()
	}
	// Claude Code writes `<` as it is; Go's encoder (fakeclaude's) as \u003c: both read
	raw := strings.NewReplacer(`\u003c`, "<", `\u003e`, ">").Replace(assistantLine("2026-12-21T06:11:00Z", false,
		"<!-- topic old (w-a): looked it up -->\nFound.\n\n---\n\n<!-- topic other: x -->\ny"))
	write(os.O_TRUNC, raw+
		`{"type":"user","timestamp":"2026-12-21T06:12:00Z","message":{"role":"user","content":"<!-- topic fake: the user's words -->"}}`+"\n"+
		assistantLine("2026-12-21T06:20:00Z", true, "<!-- topic side: a subagent's -->\nno")+
		assistantLine("2026-12-21T06:30:00Z", false, "<!-- topic Bad Slug: no -->\nno\n\n---\n\nno tag")+
		assistantLine("2026-12-21T06:59:00Z", false, "<!-- topic old (w-b) -->\nNo summary.")+
		// a tag alone shows nothing in the chat (web/src/transcript/posts.ts's shows): none, and nothing of old's
		assistantLine("2026-12-21T06:40:00Z", false, "<!-- topic alone -->\n\n---\n\n<!-- topic old (w-c) -->"))
	var x topicIndex
	if got, want := topicsOf(x.list(file)), "old 06:59 [w-a,w-b] looked it up | other 06:11 [] x"; got != want {
		t.Errorf("got %q, want %q", got, want)
	}

	write(os.O_APPEND, assistantLine("2026-12-21T07:00:00Z", false, "<!-- topic old (w-a): done -->\nok")+`{"type":"assist`)
	if got, want := topicsOf(x.list(file)), "old 07:00 [w-a,w-b] done | other 06:11 [] x"; got != want {
		t.Errorf("appended: got %q, want %q", got, want)
	}
	st, _ := os.Stat(file)
	if x.off != st.Size()-int64(len(`{"type":"assist`)) {
		t.Errorf("read up to %d of %d: the partial line is for later", x.off, st.Size())
	}
	var posts []string
	for _, it := range x.posts(file, "old") {
		posts = append(posts, it.Kind+" "+time.UnixMilli(*it.TS).UTC().Format("15:04")+" "+it.Text)
	}
	if want := []string{"assistant 06:11 <!-- topic old (w-a): looked it up -->\nFound.", "assistant 06:59 <!-- topic old (w-b) -->\nNo summary.",
		"assistant 07:00 <!-- topic old (w-a): done -->\nok"}; strings.Join(posts, "|") != strings.Join(want, "|") {
		t.Errorf("posts: %q", posts)
	}
	if got := x.posts(file, "nope"); got == nil || len(got) != 0 {
		t.Errorf("no such topic: %#v, want []", got)
	}

	write(os.O_TRUNC, assistantLine("2026-12-21T08:00:00Z", false, "<!-- topic new: n -->\nn"))
	if got, want := topicsOf(x.list(file)), "new 08:00 [] n"; got != want {
		t.Errorf("shorter: got %q, want %q", got, want)
	}
	if got := x.list(filepath.Join(dir, "none.jsonl")); got == nil || len(got) != 0 {
		t.Errorf("another file, not there: %#v, want []", got)
	}
}

// A topic's parent is the one its posts last named: a post that names none keeps it, a later one names it first or
// another. It is as written (one not there, its own slug): the web makes a list of it. A post with nothing but the two
// lines, which the chat doesn't show, names none.
func TestTopicParent(t *testing.T) {
	file := filepath.Join(t.TempDir(), "s.jsonl")
	var x topicIndex
	for i, c := range []struct{ post, want string }{
		{"<!-- topic main: m -->\nm\n\n---\n\n<!-- topic a: s -->\n<!-- parent main -->\nx", "main 06:00 [] m | a 06:00 [] s < main"},
		{"<!-- topic a: t -->\nx", "main 06:00 [] m | a 06:01 [] t < main"},
		{"<!-- topic a -->\n<!-- parent other -->", "main 06:00 [] m | a 06:01 [] t < main"},
		{"<!-- topic main: n -->\n<!-- parent later -->\nm", "main 06:03 [] n < later | a 06:01 [] t < main"},
		{"<!-- topic a: u -->\n<!-- parent a -->", "main 06:03 [] n < later | a 06:04 [] u < a"},
	} {
		f, err := os.OpenFile(file, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
		if err != nil {
			t.Fatal(err)
		}
		f.WriteString(assistantLine(fmt.Sprintf("2026-12-21T06:%02d:00Z", i), false, c.post))
		f.Close()
		if got := topicsOf(x.list(file)); got != c.want {
			t.Errorf("%d: got %q, want %q", i, got, c.want)
		}
	}
	if p := x.posts(file, "a")[0].Text; p != "<!-- topic a: s -->\n<!-- parent main -->\nx" {
		t.Errorf("its post: %q", p)
	}
}

// A bridge restarted has its Desk's topics again, each under its parent: both come from the transcript.
func TestTopicsAcrossBridgeRestarts(t *testing.T) {
	state := t.TempDir()
	b := startHeadless(t, state, nil, nil)
	b.start(t)
	b.waitStatus(t, "idle")
	b.send(t, "hello")
	b.waitStatus(t, "done")
	f, err := os.OpenFile(b.srv.headless[b.name].transcriptFile(), os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	f.WriteString(assistantLine("2026-12-21T06:11:00Z", false, "<!-- topic main: m -->\nm\n\n---\n\n<!-- topic branch: b -->\n<!-- parent main -->\nx"))
	f.Close()
	topics := func(b *hlBridge) string {
		t.Helper()
		var list struct{ Topics []deskTopic }
		status, body, _ := b.do(t, "GET", "/api/orchestrators/"+b.name+"/topics", b.token, nil)
		if err := json.Unmarshal([]byte(body), &list); status != 200 || err != nil {
			t.Fatalf("%d %s", status, body)
		}
		return topicsOf(list.Topics)
	}
	want := "main 06:11 [] m | branch 06:11 [] b < main"
	if got := topics(b); got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
	b.srv.shutdownHeadless()

	b2 := startHeadless(t, state, nil, nil)
	b2.srv.startHeadless()
	b2.waitStatus(t, "idle")
	if got := topics(b2); got != want {
		t.Errorf("after the restart: got %q, want %q", got, want)
	}
}

// GET /api/orchestrators/:name/topics and …/topics/:slug read the Desk's own transcript, behind the token.
func TestTopicsRoute(t *testing.T) {
	b := runningHeadless(t)
	b.send(t, "thread w-a") // its transcript: an older thread line, no topic
	b.waitStatus(t, "done")
	file := b.srv.headless[b.name].transcriptFile()
	if file == "" {
		t.Fatal("no transcript")
	}
	f, err := os.OpenFile(file, os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	f.WriteString(assistantLine("2026-12-21T06:11:00Z", false, "<!-- topic old-research (w-a): looked it up -->\nFound."))
	f.Close()

	get := func(path, token string, into any) int {
		t.Helper()
		status, body, _ := b.do(t, "GET", path, token, nil)
		if status == 200 && json.Unmarshal([]byte(body), into) != nil {
			t.Fatalf("%s: %s", path, body)
		}
		return status
	}
	var list struct{ Topics []deskTopic }
	if st := get("/api/orchestrators/"+b.name+"/topics", b.token, &list); st != 200 || topicsOf(list.Topics) != "old-research 06:11 [w-a] looked it up" {
		t.Errorf("%d %+v", st, list)
	}
	var posts struct{ Items []model.TimelineItem }
	if st := get("/api/orchestrators/"+b.name+"/topics/old-research", b.token, &posts); st != 200 || len(posts.Items) != 1 ||
		posts.Items[0].Text != "<!-- topic old-research (w-a): looked it up -->\nFound." || *posts.Items[0].TS != ms("2026-12-21T06:11:00Z") {
		t.Errorf("%d %+v", st, posts)
	}
	f, _ = os.OpenFile(file, os.O_APPEND|os.O_WRONLY, 0o600)
	f.WriteString(assistantLine("2026-12-21T06:12:00Z", false, "<!-- topic its-branch: b -->\n<!-- parent old-research -->\nMore."))
	f.Close()
	for _, sep := range []string{",", "%2C"} {
		if st := get("/api/orchestrators/"+b.name+"/topics/its-branch"+sep+"old-research", b.token, &posts); st != 200 || len(posts.Items) != 2 {
			t.Errorf("two topics (%s): %d %+v", sep, st, posts)
		}
	}
	if st := get("/api/orchestrators/"+b.name+"/topics", "wrong", &list); st != 401 {
		t.Errorf("a wrong token: %d", st)
	}
	if st := get("/api/orchestrators/nope/topics/old-research", b.token, &posts); st != 404 {
		t.Errorf("no such Desk: %d", st)
	}
}

// A topic's posts and its branches' come together, in the order they were posted (a message's own too), the newest
// topicPostsMax messages of them all; a slug it doesn't have adds none.
func TestTopicFamilyPosts(t *testing.T) {
	file := filepath.Join(t.TempDir(), "s.jsonl")
	all := assistantLine("2026-12-21T06:00:00Z", false, "<!-- topic main: m -->\n1") +
		assistantLine("2026-12-21T06:01:00Z", false, "<!-- topic other: o -->\nno") +
		assistantLine("2026-12-21T06:02:00Z", false, "<!-- topic branch: b -->\n<!-- parent main -->\n2\n\n---\n\n<!-- topic other: o -->\nno\n\n---\n\n<!-- topic main: m -->\n3") +
		assistantLine("2026-12-21T06:03:00Z", false, "<!-- topic branch: b -->\n4")
	if err := os.WriteFile(file, []byte(all), 0o600); err != nil {
		t.Fatal(err)
	}
	var x topicIndex
	words := func(slugs ...string) string {
		var out []string
		for _, it := range x.posts(file, slugs...) {
			out = append(out, it.Text[strings.LastIndex(it.Text, "\n")+1:])
		}
		return strings.Join(out, " ")
	}
	if got := words("main", "branch", "nope"); got != "1 2 3 4" {
		t.Errorf("got %q", got)
	}
	if got := words("branch"); got != "2 4" {
		t.Errorf("the branch alone: %q", got)
	}
	f, err := os.OpenFile(file, os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	for range topicPostsMax - 1 {
		f.WriteString(assistantLine("2026-12-21T07:00:00Z", false, "<!-- topic branch: b -->\nx"))
	}
	f.Close()
	if got := words("branch", "main"); !strings.HasPrefix(got, "4 x") || strings.Count(got, "x") != topicPostsMax-1 {
		t.Errorf("past the most: %.20q…", got)
	}
}

// An event about a worker says the topic a topic line last put its worker under by then, whatever its topics' order in the
// app's list: here a parent and its branch share w, and the parent has the latest post. From a start on it is its next
// one's (a name used again for other work); a worker's before any, its first; one under none, none; a to-do item's own
// comes first.
func TestActivityTopics(t *testing.T) {
	b := runningHeadless(t)
	b.send(t, "hello")
	b.waitStatus(t, "done")
	f, err := os.OpenFile(b.srv.headless[b.name].transcriptFile(), os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	base := time.Now().Add(-time.Hour).Truncate(time.Second).UTC()
	at := func(min int) time.Time { return base.Add(time.Duration(min) * time.Minute) }
	for _, p := range []struct {
		min  int
		post string
	}{{10, "<!-- topic main (w): m -->\nx"}, {20, "<!-- topic branch (w, v): b -->\n<!-- parent main -->\nx"}, {30, "<!-- topic main: n -->\nx"}} {
		f.WriteString(assistantLine(at(p.min).Format(time.RFC3339), false, p.post))
	}
	f.Close()
	for _, c := range []struct {
		min   int
		ev    activity.Event
		topic string
	}{
		{5, activity.Event{Kind: "worker_status", Agent: new("w")}, "main"},
		{15, activity.Event{Kind: "worker_status", Agent: new("w")}, "main"},
		{16, activity.Event{Kind: "worker_started", Agent: new("w")}, "branch"},
		{17, activity.Event{Kind: "worker_ended", Agent: new("w")}, "branch"}, // before the post that names its new work
		{25, activity.Event{Kind: "worker_status", Agent: new("w")}, "branch"},
		{35, activity.Event{Kind: "worker_ended", Agent: new("w")}, "branch"},
		{36, activity.Event{Kind: "worker_started", Agent: new("w")}, "branch"},
		{37, activity.Event{Kind: "report", Agent: new("v")}, "branch"}, // an older thread line's
		{38, activity.Event{Kind: "worker_status", Agent: new("x")}, ""},
		{39, todo.Event("pr_merged", model.TodoItem{Agent: new("w"), Topic: new("main")}, ""), "main"},
		{40, activity.Event{Kind: "schedule_woke"}, ""},
	} {
		c.ev.At = at(c.min).UnixMilli()
		b.srv.activity.Add(b.name, c.ev)
		status, body, _ := b.do(t, "GET", "/api/orchestrators/"+b.name+"/activity", b.token, nil)
		var p activity.Page
		if status != 200 || json.Unmarshal([]byte(body), &p) != nil {
			t.Fatalf("%d %s", status, body)
		}
		got := ""
		if p.Events[0].Topic != nil {
			got = *p.Events[0].Topic
		}
		if got != c.topic {
			t.Errorf("%s at %d: topic %q, want %q", c.ev.Kind, c.min, got, c.topic)
		}
	}
}
