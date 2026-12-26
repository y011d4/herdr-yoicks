package app

// A Desk's topics from its whole transcript, for the app's topics list, whose chat has only the transcript's tail
// (ReadTail's TailMaxBytes, transcriptInitialItems): GET /api/orchestrators/:name/topics, each topic's slug, latest
// summary, last post's time, workers and parent, the first to come first, and GET …/topics/:slug[,:slug…], those topics' posts
// (one, or a topic and its branches: which those are is the web's to say, underParents), the newest topicPostsMax lines' worth
// together, oldest first, each one assistant item as the chat shows the Desk's posts. Also the topic each
// event of GET …/activity about a worker belongs to (nameTopics). Each Desk has an index (topicIndex) read on from the byte
// offset it stopped at, so a request reads only what was appended since the last; afresh once the Desk's transcript is
// another file (a Clear's new session) or a shorter one.

import (
	"bufio"
	"bytes"
	"io"
	"net/http"
	"os"
	"slices"
	"strings"
	"sync"

	"github.com/y011d4/herdr-yoicks/internal/activity"
	"github.com/y011d4/herdr-yoicks/internal/httpapi"
	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/internal/transcript"
)

// topicPostsMax is how many of its topics' lines …/topics/:slug reads, the newest.
const topicPostsMax = transcriptInitialItems

// deskTopic is a topic of a Desk's transcript, as GET …/topics answers it.
type deskTopic struct {
	Slug    string   `json:"slug"`
	Summary string   `json:"summary"` // its latest that has one, "" for none
	Last    *int64   `json:"last"`    // its last post's time (ms)
	Workers []string `json:"workers"` // the first named first
	Parent  string   `json:"parent"`  // the topic its posts last named as its parent (activity.Tag's), "" for none
	lines   []int64  // where the lines of its posts begin in the file
}

type topicIndex struct {
	mu sync.Mutex
	lineReader
	topics []*deskTopic // the first to come first
	puts   []topicPut   // in the file's order
}

// topicPut is a topic line putting a worker under its topic, at its post's time (ms).
type topicPut struct {
	worker, topic string
	at            int64
}

// postTag is a topic line of a Desk's post (activity.Tags'), at its line's time.
type postTag struct {
	activity.Tag
	ts *int64
}

// lineTags is the topic lines of a transcript line's posts: the Desk's own (its assistant items, not a subagent's).
func lineTags(line []byte) []postTag {
	// Claude Code writes `<` as it is, Go's encoder (fakeclaude's) as \u003c
	if !bytes.Contains(line, []byte(`"assistant"`)) || !bytes.Contains(line, []byte("<!--")) && !bytes.Contains(line, []byte(`\u003c!--`)) {
		return nil
	}
	var out []postTag
	for _, it := range transcript.NormalizeLine(string(line)) {
		if it.Kind != "assistant" || it.Sidechain {
			continue
		}
		for _, t := range activity.Tags(it.Text) {
			// one the chat shows (web/src/transcript/posts.ts's shows): not a tag alone, without a summary
			if t.Topic != nil && (t.Words || t.Summary != "" || len(t.Names) > 1) {
				out = append(out, postTag{t, it.TS})
			}
		}
	}
	return out
}

// lineReader reads a transcript as it grows, each time on from where it stopped.
type lineReader struct {
	file string
	off  int64 // where the next read begins: past the last complete line read
}

// lines gives each the lines of file since the last read, with where each begins, but for one still being written; of
// another file, or one now shorter, all of them, after a call of afresh.
func (x *lineReader) lines(file string, afresh func(), each func(line []byte, at int64)) error {
	if file != x.file {
		x.file, x.off = file, 0
		afresh()
	}
	f, err := os.Open(file)
	if err != nil {
		return err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return err
	}
	if st.Size() < x.off {
		x.off = 0
		afresh()
	}
	rd := bufio.NewReaderSize(io.NewSectionReader(f, x.off, st.Size()-x.off), 1<<20)
	for {
		line, err := rd.ReadBytes('\n')
		if err == io.EOF {
			return nil
		} else if err != nil {
			return err
		}
		at := x.off
		x.off += int64(len(line))
		each(line, at)
	}
}

// read reads file on from where it stopped (x.mu held).
func (x *topicIndex) read(file string) {
	x.lines(file, func() { x.topics, x.puts = nil, nil }, func(line []byte, at int64) {
		for _, t := range lineTags(line) {
			x.add(t, at)
		}
	})
}

func (x *topicIndex) add(t postTag, at int64) {
	i := slices.IndexFunc(x.topics, func(d *deskTopic) bool { return d.Slug == *t.Topic })
	if i < 0 {
		i = len(x.topics)
		x.topics = append(x.topics, &deskTopic{Slug: *t.Topic, Workers: []string{}})
	}
	d := x.topics[i]
	if t.Summary != "" {
		d.Summary = t.Summary
	}
	if t.Parent != "" {
		d.Parent = t.Parent
	}
	if t.ts != nil {
		d.Last = t.ts
	}
	for _, n := range t.Names {
		if !slices.Contains(d.Workers, n) {
			d.Workers = append(d.Workers, n)
		}
		if t.ts != nil {
			x.puts = append(x.puts, topicPut{n, d.Slug, *t.ts})
		}
	}
	if len(d.lines) == 0 || d.lines[len(d.lines)-1] != at { // two posts of a message: one line
		d.lines = append(d.lines, at)
	}
}

// list is file's topics, the first to come first.
func (x *topicIndex) list(file string) []deskTopic {
	x.mu.Lock()
	defer x.mu.Unlock()
	x.read(file)
	out := []deskTopic{}
	for _, d := range x.topics {
		out = append(out, deskTopic{Slug: d.Slug, Summary: d.Summary, Last: d.Last, Workers: slices.Clone(d.Workers), Parent: d.Parent})
	}
	return out
}

// nameTopics gives each of evs about a worker, with no topic of its own, the topic a topic line of file last put that
// worker under by then (none yet: the first one after), as the web's topicItems files a notice: a worker may have been
// under several (a parent and its branch), so which topics name it doesn't say. From its start on (evs are newest first) it
// is the next line's: the post that names the work comes after it, and the name may have been used before, for other work.
// ponytail: a running worker given other work is under its last topic until the Desk's post names the new one, seconds later
func (x *topicIndex) nameTopics(file string, evs []activity.Event) {
	x.mu.Lock()
	defer x.mu.Unlock()
	x.read(file)
	started := map[string]int64{} // by worker: its last start by then
	for i := len(evs) - 1; i >= 0; i-- {
		ev := &evs[i]
		if ev.Topic != nil || ev.Agent == nil {
			continue
		}
		if ev.Kind == "worker_started" {
			started[*ev.Agent] = ev.At
		}
		var last topicPut
		for _, p := range x.puts {
			if p.worker != *ev.Agent {
				continue
			}
			after := p.at > ev.At
			if after && last.at > started[*ev.Agent] {
				break
			}
			if last = p; after {
				break
			}
		}
		ev.Topic = model.Strp(last.topic)
	}
}

// posts is the posts of topics slugs in file, in the file's order: those of their newest topicPostsMax lines together, each an
// assistant item.
func (x *topicIndex) posts(file string, slugs ...string) []model.TimelineItem {
	x.mu.Lock()
	x.read(file)
	var lines []int64
	for _, d := range x.topics {
		if slices.Contains(slugs, d.Slug) {
			lines = append(lines, d.lines[max(0, len(d.lines)-topicPostsMax):]...)
		}
	}
	x.mu.Unlock()
	slices.Sort(lines)
	lines = slices.Compact(lines) // a message with posts of two of them: one line
	lines = lines[max(0, len(lines)-topicPostsMax):]
	items := []model.TimelineItem{}
	f, err := os.Open(file)
	if err != nil {
		return items
	}
	defer f.Close()
	for _, at := range lines {
		line, err := bufio.NewReader(io.NewSectionReader(f, at, 1<<62)).ReadBytes('\n')
		if err != nil {
			continue
		}
		for _, t := range lineTags(line) {
			if slices.Contains(slugs, *t.Topic) {
				items = append(items, model.TimelineItem{Kind: "assistant", Text: t.Post, TS: t.ts})
			}
		}
	}
	return items
}

// topicsOf is Desk name's topicIndex, and the transcript to read with it ("" for none yet).
func (s *server) topicsOf(name string) (*topicIndex, string) {
	file := ""
	if h := s.headless[name]; h != nil {
		file = h.transcriptFile()
	}
	v, _ := s.topics.LoadOrStore(name, &topicIndex{})
	return v.(*topicIndex), file
}

// topicsRoute is GET /api/orchestrators/:name/topics and GET …/topics/:slug[,:slug…] (m[2]): the file's head.
func (s *server) topicsRoute(w http.ResponseWriter, _ *http.Request, m []string) {
	d, ok := s.deskNamed(m[1])
	if !ok {
		httpapi.JSONError(w, http.StatusNotFound, "not_found", "no such orchestrator")
		return
	}
	x, file := s.topicsOf(d.Name)
	if len(m) < 3 {
		httpapi.JSONOK(w, struct {
			Topics []deskTopic `json:"topics"`
		}{x.list(file)})
		return
	}
	slugs, ok := httpapi.DecodePathSegment(m[2])
	if !ok {
		httpapi.JSONError(w, http.StatusBadRequest, "invalid_params", "a topic's slug")
		return
	}
	httpapi.JSONOK(w, struct {
		Items []model.TimelineItem `json:"items"`
	}{x.posts(file, strings.Split(slugs, ",")...)})
}
