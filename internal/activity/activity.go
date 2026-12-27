// Package activity is a Desk's activity log, for the app's topics list: what happened on it, noted by the bridge where it
// happens, much of it nothing its chat shows (a deploy, a snooze, a worker's end, a question answered in the app, a
// schedule's run that found nothing). Kept in its Desk's state/activity.json with the user's last look at it (seen) and the
// last post of its chat they have read (read), one of each for every device, the newest maxEvents within maxAge. Its lock
// is taken last (nothing is called under it), so a note can come from under any other lock, and the State it changes goes
// out on its own (OnChange).
package activity

import (
	"encoding/json"
	"errors"
	"io/fs"
	"log"
	"os"
	"regexp"
	"slices"
	"strings"
	"sync"

	"github.com/y011d4/herdr-yoicks/internal/fsx"
	"github.com/y011d4/herdr-yoicks/internal/model"
)

const (
	maxEvents = 500
	maxAge    = 7 * 24 * 60 * 60 * 1000 // ms
	pageSize  = 100                     // the events a GET answers with
)

// Logf is where the package's log lines go.
var Logf = log.Printf

// Event is one thing that happened on a Desk; kind says what, and which of the other fields it has (the API page lists
// them).
type Event struct {
	ID   int64  `json:"id"` // its Desk's own count: a later event has a higher one
	At   int64  `json:"at"` // ms
	Kind string `json:"kind"`
	// what it is about: a to-do item's text, a schedule's label, a question, a worker's purpose…
	Text  string  `json:"text"`
	Agent *string `json:"agent"` // the worker it is about, its herdr name
	URL   *string `json:"url"`   // its link (a PR)
	// more of it: a worker's status, the answer given, a schedule's find or failure, the bridge's version
	Detail *string `json:"detail"`
	Due    *int64  `json:"due"`   // todo_snoozed: the new due (ms)
	Count  int     `json:"count"` // how many times: past 1 only for schedule_quiet, its runs in a row
	Since  *int64  `json:"since"` // schedule_quiet: the first of them (ms)
	// the [yoicks] line its Desk was woken with for it, as its chat shows it
	Notice *string `json:"notice"`
	// the tool_use id of the Desk's call it came from: its chat's post after that call
	ToolUse *string `json:"toolUse"`
	Topic   *string `json:"topic"` // its topic: a report's post's, a to-do item's; the worker's then is added as it is read (internal/app's nameTopics)
}

// Page is GET /api/orchestrators/:name/activity's answer.
type Page struct {
	Events []Event `json:"events"` // newest first
	More   bool    `json:"more"`   // there are older ones (?before=<the last one's id>)
}

type deskLog struct {
	model.ActivityMark
	Started string  `json:"started,omitempty"` // what the last start ran (Started's build and detail)
	Events  []Event `json:"events"`            // oldest first
}

// Log is every Desk's log.
type Log struct {
	files    map[string]string // by Desk: its state/activity.json
	mu       sync.Mutex
	logs     map[string]*deskLog
	OnChange func()       // a Desk's mark changed: never called under mu, nor waited for
	now      func() int64 // ms
}

// NewLog reads the Desks' logs (name → its file). One that can't be read starts afresh: a log, unlike a to-do list, is
// nothing the user wrote.
func NewLog(files map[string]string) *Log {
	l := &Log{files: files, logs: map[string]*deskLog{}, OnChange: func() {}, now: model.NowMs}
	for name, file := range files {
		f := &deskLog{}
		b, err := os.ReadFile(file)
		if err == nil {
			err = json.Unmarshal(b, f)
		}
		if err != nil && !errors.Is(err, fs.ErrNotExist) {
			Logf("[activity] %s could not be read (%v): it starts afresh", file, err)
			f = &deskLog{}
		}
		l.logs[name] = f
	}
	return l
}

// Add notes evs on desk's log (none for a Desk it has no file for, or a nil log): its id and count are its own, its at
// now when not set.
func (l *Log) Add(desk string, evs ...Event) {
	l.update(desk, func(f *deskLog, now int64) bool {
		for _, ev := range evs {
			f.add(ev, now)
		}
		return len(evs) > 0
	})
}

// add notes ev (mu held). A schedule's run that found nothing is counted on its last one, when nothing but such runs came
// after it: in place, its id kept and no new one given, so the State doesn't change each time a schedule finds nothing
// (the count shows at the next read).
// ponytail: so a run of quiet events of several schedules isn't in the order of their `at`
func (f *deskLog) add(ev Event, now int64) {
	if ev.At == 0 {
		ev.At = now
	}
	ev.Count = 1
	if ev.Kind == "schedule_quiet" {
		for i := len(f.Events) - 1; i >= 0 && f.Events[i].Kind == ev.Kind; i-- {
			if e := &f.Events[i]; e.Text == ev.Text {
				e.Count, e.At = e.Count+1, ev.At
				return
			}
		}
		at := ev.At
		ev.Since = &at
	}
	f.Last++
	ev.ID = f.Last
	f.Events = append(f.Events, ev)
}

// update has change edit desk's log, then saves it, what is past maxAge or maxEvents dropped, and tells the change;
// change false: nothing changed.
func (l *Log) update(desk string, change func(f *deskLog, now int64) bool) {
	if l == nil {
		return
	}
	l.mu.Lock()
	f, file := l.logs[desk], l.files[desk]
	now := l.now()
	if f == nil || file == "" || !change(f, now) {
		l.mu.Unlock()
		return
	}
	f.Events = slices.DeleteFunc(f.Events, func(e Event) bool { return e.At < now-maxAge })
	f.Events = f.Events[max(0, len(f.Events)-maxEvents):]
	b, _ := json.Marshal(f)
	err := fsx.WriteIn(file, b) // unsaved, it holds while this bridge runs
	l.mu.Unlock()
	if err != nil {
		Logf("[activity] %s: could not save: %s", desk, err)
	}
	l.OnChange()
}

// Page is desk's events older than before (0: the newest), newest first, pageSize of them at most.
func (l *Log) Page(desk string, before int64) Page {
	l.mu.Lock()
	defer l.mu.Unlock()
	p := Page{Events: []Event{}}
	f := l.logs[desk]
	if f == nil {
		return p
	}
	for i := len(f.Events) - 1; i >= 0; i-- {
		if before > 0 && f.Events[i].ID >= before {
			continue
		}
		if len(p.Events) == pageSize {
			p.More = true
			break
		}
		p.Events = append(p.Events, f.Events[i])
	}
	return p
}

// Topics is the last report of each of desk's topics reported after from (ms) and within maxAge, the n last, newest first.
func (l *Log) Topics(desk string, from int64, n int) []Event {
	l.mu.Lock()
	defer l.mu.Unlock()
	var out []Event
	from = max(from, l.now()-maxAge)
	if f := l.logs[desk]; f != nil {
		for _, e := range slices.Backward(f.Events) {
			if len(out) < n && e.At > from && e.Kind == "report" && e.Topic != nil && !slices.ContainsFunc(out, func(o Event) bool { return *o.Topic == *e.Topic }) {
				out = append(out, e)
			}
		}
	}
	return out
}

// See notes that the user has seen desk's events up to id (a later one than that seen before; never past its newest).
func (l *Log) See(desk string, id int64) {
	l.update(desk, func(f *deskLog, now int64) bool {
		if id = min(id, f.Last); id <= f.Seen {
			return false
		}
		f.Seen, f.SeenAt = id, &now
		return true
	})
}

// ReadTo notes that the user has read desk's chat up to its post to (a later one than before).
func (l *Log) ReadTo(desk string, to model.ReadMark) {
	l.update(desk, func(f *deskLog, _ int64) bool {
		if r := f.Read; r != nil && (to.At < r.At || to.At == r.At && to.N <= r.N) {
			return false
		}
		f.Read = &to
		return true
	})
}

// Mark is desk's ActivityMark.
func (l *Log) Mark(desk string) model.ActivityMark {
	l.mu.Lock()
	defer l.mu.Unlock()
	if f := l.logs[desk]; f != nil {
		return f.ActivityMark
	}
	return model.ActivityMark{}
}

// Started notes this bridge's start on every Desk: deployed when build or detail isn't what the last start noted, else
// restarted.
func (l *Log) Started(build, detail string) {
	for desk := range l.files {
		l.update(desk, func(f *deskLog, now int64) bool {
			kind, runs := "deployed", build+" "+detail
			if f.Started == runs {
				kind = "restarted"
			}
			f.Started = runs
			f.add(Event{Kind: kind, Text: build, Detail: &detail}, now)
			return true
		})
	}
}

var (
	postBreakRe  = regexp.MustCompile(`^ {0,3}-{3,}[ \t]*$`)                                                      // the web's POST_BREAK
	fenceRe      = regexp.MustCompile("^([ \t]*(?:(?:[-*+]|\\d+[.)])[ \t]+)?)(`{3,}|~{3,})(.*)$")                 // the web's FENCE (its lookahead in Reports)
	threadOpenRe = regexp.MustCompile(`^[ \t]*<!--[ \t]*(thread|topic)\b`)                                        // a post's thread or topic line, up to its first -->
	topicHeadRe  = regexp.MustCompile(`^([a-z][a-z0-9_-]{0,47})(?:\s*\(([^)]*)\))?$`)                             // a topic line's `<slug>` or `<slug> (<worker>, …)`
	parentRe     = regexp.MustCompile(`^[ \t]*<!--[ \t]*parent[ \t]+([a-z][a-z0-9_-]{0,47})[ \t]*-->[ \t\r]*$`)   // the line right under a topic line, the web's PARENT_RE
	postPRRe     = regexp.MustCompile(`https://github\.com/[A-Za-z0-9-]+/[A-Za-z0-9._-]+/pull/[1-9][0-9]{0,9}\b`) // internal/todo's prURLRe, in a text
)

// Tag is a post's topic line (rules.md) or an older bridge's rules' thread line, as the web's splitThread reads it.
type Tag struct {
	Post    string   // the post, its line first
	Topic   *string  // a topic line's slug, nil for a thread line
	Names   []string // its workers
	Summary string   // "" for none
	Parent  string   // the topic its parent line says it branched from (its own slug: from none), "" for no such line
	Words   bool     // the post has more than these lines
}

// Posts is an orchestrator's message's posts, each its lines, split as the web's splitPosts splits them: at a `---` line
// with a blank line on both sides, outside a code fence.
func Posts(text string) [][]string {
	lines := strings.Split(text, "\n")
	blank := func(i int) bool { return i < 0 || i >= len(lines) || strings.TrimSpace(lines[i]) == "" }
	var posts [][]string
	post, fence := []string{}, []string(nil) // a fence open: its indent and its run of ` or ~ (fenceRe's)
	for i, line := range lines {
		switch m := fenceRe.FindStringSubmatch(line); {
		case fence != nil:
			t := strings.TrimSpace(line) // the web's closes: a line of the fence's own character, as many or more, indented 3 more at most
			if len(t) >= len(fence[2]) && t == strings.Repeat(fence[2][:1], len(t)) && len(line)-len(strings.TrimLeft(line, " \t")) <= len(fence[1])+3 {
				fence = nil
			}
		case m != nil && (m[2][0] == '~' || !strings.Contains(m[3], "`")):
			fence = m
		case postBreakRe.MatchString(line) && blank(i-1) && blank(i+1):
			posts, post = append(posts, post), []string{}
			continue
		}
		post = append(post, line)
	}
	return append(posts, post)
}

// Tags is each of a message's posts that begins with a topic or thread line that reads, as the web's splitThread reads it.
func Tags(text string) []Tag {
	var out []Tag
	for _, p := range Posts(text) {
		body := strings.TrimLeft(strings.Join(p, "\n"), " \t\r\n")
		first, rest, _ := strings.Cut(body, "\n")
		loc := threadOpenRe.FindStringSubmatchIndex(first)
		if loc == nil {
			continue
		}
		inner, after, closed := strings.Cut(first[loc[1]:], "-->")
		list, summary, _ := strings.Cut(inner, ":")
		var topic *string // a topic line's slug, its workers in ( ), none at all for a plan
		if first[loc[2]:loc[3]] == "topic" {
			m := topicHeadRe.FindStringSubmatch(strings.TrimSpace(list))
			if m == nil {
				continue
			}
			topic, list = &m[1], m[2]
		}
		var names []string
		for n := range strings.SplitSeq(list, ",") {
			if n = strings.TrimSpace(n); (n != "" || topic == nil) && !slices.Contains(names, n) {
				names = append(names, n)
			}
		}
		if !closed || strings.Trim(after, " \t\r") != "" || slices.ContainsFunc(names, func(n string) bool { return !model.AgentName.MatchString(n) }) {
			continue
		}
		parent := ""
		if second, under, _ := strings.Cut(rest, "\n"); topic != nil {
			if m := parentRe.FindStringSubmatch(second); m != nil {
				parent, rest = m[1], under
			}
		}
		out = append(out, Tag{Post: strings.TrimRight(body, " \t\r\n"), Topic: topic, Names: names, Summary: model.OneLine(summary),
			Parent: parent, Words: strings.Trim(rest, " \t\r\n") != ""})
	}
	return out
}

// Reports is what an orchestrator's message says of its work (rules.md): each of its posts whose topic or thread line
// (Tags) has a summary, as a report (topic its slug, agent its first worker, detail all of them when several, url the
// post's first github.com PR).
func Reports(text string) []Event {
	var out []Event
	for _, t := range Tags(text) {
		if t.Summary == "" {
			continue
		}
		ev := Event{Kind: "report", Text: t.Summary, Topic: t.Topic}
		if len(t.Names) > 0 {
			ev.Agent = &t.Names[0]
		}
		if len(t.Names) > 1 {
			ev.Detail = new(strings.Join(t.Names, ", "))
		}
		if u := postPRRe.FindString(t.Post); u != "" {
			ev.URL = &u
		}
		out = append(out, ev)
	}
	return out
}
