package app

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/model"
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
		out = append(out, x.Slug+" "+last+" ["+strings.Join(x.Workers, ",")+"] "+x.Summary)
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
	if st := get("/api/orchestrators/"+b.name+"/topics", "wrong", &list); st != 401 {
		t.Errorf("a wrong token: %d", st)
	}
	if st := get("/api/orchestrators/nope/topics/old-research", b.token, &posts); st != 404 {
		t.Errorf("no such Desk: %d", st)
	}
}
