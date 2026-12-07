package bridge

// A Desk's activity log, for the app's Recent activity: what happened on it, noted by the bridge where it happens, much
// of it nothing its chat shows (a deploy, a snooze, a worker's end, a question answered in the app, a schedule's run
// that found nothing). Kept in its Desk's state/activity.json with the user's last look at it (seen: one for every
// device), the newest activityMaxEvents within activityMaxAge; a schedule's runs that found nothing, one after another
// with nothing else between, are one event (count). GET /api/orchestrators/:name/activity reads it, newest first, and the
// State has each Desk's newest id and seen (ActivityMark), so the app reads it again when it changes. Its lock is
// taken last (nothing is called under it), so a note can come from under any other, and the State it changes goes out
// on its own (onChange).

import (
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"regexp"
	"runtime/debug"
	"slices"
	"strings"
	"sync"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

const (
	activityMaxEvents = 500
	activityMaxAge    = 7 * 24 * 60 * 60 * 1000 // ms
	activityPage      = 100                     // the events a GET answers with
)

// ActivityEvent is one thing that happened on a Desk; kind says what, and which of the other fields it has (the API
// page lists them).
type ActivityEvent struct {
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
	Topic   *string `json:"topic"` // report: its post's topic (rules.md's topic line), null for a thread line
}

// ActivityMark is where a Desk's activity log is, for the State.
type ActivityMark struct {
	Last   int64  `json:"last"`   // its newest event's id, 0 before the first: the app reads it again when it changes
	Seen   int64  `json:"seen"`   // the newest the user has seen (POST …/activity/seen)
	SeenAt *int64 `json:"seenAt"` // and when (ms); null: never
}

// ActivityPage is GET /api/orchestrators/:name/activity's answer.
type ActivityPage struct {
	Events []ActivityEvent `json:"events"` // newest first
	More   bool            `json:"more"`   // there are older ones (?before=<the last one's id>)
}

type activityFile struct {
	ActivityMark
	Started string          `json:"started,omitempty"` // what the last start ran (started's build and detail)
	Events  []ActivityEvent `json:"events"`            // oldest first
}

type activityLog struct {
	files    map[string]string // by Desk: its state/activity.json
	mu       sync.Mutex
	logs     map[string]*activityFile
	onChange func()       // a Desk's mark changed: never called under mu, nor waited for
	now      func() int64 // ms (tests: one they set)
}

// newActivityLog reads the Desks' logs (name → its file). One that can't be read starts afresh: a log, unlike a to-do
// list, is nothing the user wrote.
func newActivityLog(files map[string]string) *activityLog {
	l := &activityLog{files: files, logs: map[string]*activityFile{}, onChange: func() {}, now: nowMs}
	for name, file := range files {
		f := &activityFile{}
		b, err := os.ReadFile(file)
		if err == nil {
			err = json.Unmarshal(b, f)
		}
		if err != nil && !errors.Is(err, fs.ErrNotExist) {
			logf("[activity] %s could not be read (%v): it starts afresh", file, err)
			f = &activityFile{}
		}
		l.logs[name] = f
	}
	return l
}

// Add notes evs on desk's log (none for a Desk it has no file for, or a nil log): its id and count are its own, its at
// now when not set.
func (l *activityLog) Add(desk string, evs ...ActivityEvent) {
	l.update(desk, func(f *activityFile, now int64) bool {
		for _, ev := range evs {
			f.add(ev, now)
		}
		return len(evs) > 0
	})
}

// todoEvent is a to-do item as an event of kind; source, the Desk's `todo` call it came from ("": none).
func todoEvent(kind string, it TodoItem, source string) ActivityEvent {
	ev := ActivityEvent{Kind: kind, Text: it.Text, Agent: it.Agent, URL: it.URL}
	if source != "" {
		ev.ToolUse = &source
	}
	return ev
}

// add notes ev (mu held). A schedule's run that found nothing is counted on its last one, when nothing but such runs came
// after it: in place, its id kept and no new one given, so the State doesn't change each time a schedule finds nothing
// (the count shows at the next read).
// ponytail: so a run of quiet events of several schedules isn't in the order of their `at`
func (f *activityFile) add(ev ActivityEvent, now int64) {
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

// update has change edit desk's log, then saves it, what is past activityMaxAge or activityMaxEvents dropped, and tells
// the change; change false: nothing changed.
func (l *activityLog) update(desk string, change func(f *activityFile, now int64) bool) {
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
	f.Events = slices.DeleteFunc(f.Events, func(e ActivityEvent) bool { return e.At < now-activityMaxAge })
	f.Events = f.Events[max(0, len(f.Events)-activityMaxEvents):]
	b, _ := json.Marshal(f)
	err := writeDeskFile(file, b) // unsaved, it holds while this bridge runs
	l.mu.Unlock()
	if err != nil {
		logf("[activity] %s: could not save: %s", desk, err)
	}
	l.onChange()
}

// Page is desk's events older than before (0: the newest), newest first, activityPage of them at most.
func (l *activityLog) Page(desk string, before int64) ActivityPage {
	l.mu.Lock()
	defer l.mu.Unlock()
	p := ActivityPage{Events: []ActivityEvent{}}
	f := l.logs[desk]
	if f == nil {
		return p
	}
	for i := len(f.Events) - 1; i >= 0; i-- {
		if before > 0 && f.Events[i].ID >= before {
			continue
		}
		if len(p.Events) == activityPage {
			p.More = true
			break
		}
		p.Events = append(p.Events, f.Events[i])
	}
	return p
}

// See notes that the user has seen desk's events up to id (a later one than that seen before; never past its newest).
func (l *activityLog) See(desk string, id int64) {
	l.update(desk, func(f *activityFile, now int64) bool {
		if id = min(id, f.Last); id <= f.Seen {
			return false
		}
		f.Seen, f.SeenAt = id, &now
		return true
	})
}

// Mark is desk's ActivityMark.
func (l *activityLog) Mark(desk string) ActivityMark {
	l.mu.Lock()
	defer l.mu.Unlock()
	if f := l.logs[desk]; f != nil {
		return f.ActivityMark
	}
	return ActivityMark{}
}

// started notes this bridge's start on every Desk: deployed when build or detail (buildOf's) isn't what the last start
// noted had, else restarted.
func (l *activityLog) started(build, detail string) {
	for desk := range l.files {
		l.update(desk, func(f *activityFile, now int64) bool {
			kind, runs := "deployed", build+" "+detail
			if f.Started == runs {
				kind = "restarted"
			}
			f.Started = runs
			f.add(ActivityEvent{Kind: kind, Text: build, Detail: &detail}, now)
			return true
		})
	}
}

// buildOf is what this bridge runs: the web's BUILD (its assets/index-<hash>.js, as Settings → App version shows it; dev
// for none), and its Version, then its commit where the binary has one (a source build's).
func buildOf(web fs.FS) (build, detail string) {
	build, detail = "dev", Version
	if m, _ := fs.Glob(web, "assets/index-*.js"); len(m) > 0 {
		build = strings.TrimSuffix(strings.TrimPrefix(m[0], "assets/index-"), ".js")
	}
	if info, ok := debug.ReadBuildInfo(); ok {
		for _, s := range info.Settings {
			if s.Key == "vcs.revision" && len(s.Value) >= 12 {
				detail += " " + s.Value[:12]
			}
		}
	}
	return build, detail
}

var (
	postBreakRe  = regexp.MustCompile(`^ {0,3}-{3,}[ \t]*$`)                                                      // the web's POST_BREAK
	fenceRe      = regexp.MustCompile("^([ \t]*(?:(?:[-*+]|\\d+[.)])[ \t]+)?)(`{3,}|~{3,})(.*)$")                 // the web's FENCE (its lookahead in postReports)
	threadOpenRe = regexp.MustCompile(`^[ \t]*<!--[ \t]*(thread|topic)\b`)                                        // a post's thread or topic line, up to its first -->
	topicHeadRe  = regexp.MustCompile(`^([a-z][a-z0-9_-]{0,47})(?:\s*\(([^)]*)\))?$`)                             // a topic line's `<slug>` or `<slug> (<worker>, …)`
	postPRRe     = regexp.MustCompile(`https://github\.com/[A-Za-z0-9-]+/[A-Za-z0-9._-]+/pull/[1-9][0-9]{0,9}\b`) // todoprs.go's prURLRe, in a text
)

// postReports is what an orchestrator's message says of its work (rules.md): each of its posts whose topic line (or an
// older bridge's rules' thread line) has a summary, as a report (topic its slug, agent its first worker, detail all of
// them when several, url the post's first github.com PR).
// Posts are split as the web's splitPosts splits them: at a `---` line with a blank line on both sides, outside a code
// fence; a topic or thread line is the post's first, as splitThread reads it.
func postReports(text string) []ActivityEvent {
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
	var out []ActivityEvent
	for _, p := range append(posts, post) {
		body := strings.TrimLeft(strings.Join(p, "\n"), " \t\r\n")
		first, _, _ := strings.Cut(body, "\n")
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
		if summary = oneLine(summary); !closed || strings.Trim(after, " \t\r") != "" || summary == "" ||
			slices.ContainsFunc(names, func(n string) bool { return !todoAgentRe.MatchString(n) }) {
			continue
		}
		ev := ActivityEvent{Kind: "report", Text: summary, Topic: topic}
		if len(names) > 0 {
			ev.Agent = &names[0]
		}
		if len(names) > 1 {
			ev.Detail = new(strings.Join(names, ", "))
		}
		if u := postPRRe.FindString(body); u != "" {
			ev.URL = &u
		}
		out = append(out, ev)
	}
	return out
}

// toolUseOf is the tool_use id of a Desk's call (Claude Code's _meta), nil when it has none.
func toolUseOf(req *mcp.CallToolRequest) *string {
	id, _ := req.Params.Meta["claudecode/toolUseId"].(string)
	return strp(id)
}

// askedText is a question's questions on one line each, " / " between them.
func askedText(qs []AskQuestion) string {
	var asked []string
	for _, q := range qs {
		asked = append(asked, oneLine(q.Question))
	}
	return strings.Join(asked, " / ")
}

// answersText is what answers (question → label(s)) give qs, in their order, " / " between them.
func answersText(qs []AskQuestion, answers map[string]any) string {
	var given []string
	for _, q := range qs {
		if a, _ := answers[q.Question].(string); jsTrim(a) != "" {
			given = append(given, oneLine(a))
		}
	}
	return strings.Join(given, " / ")
}

// ── what the server notes: of the agents of a Desk's account ────────────────

// noteOnDesks notes ev on each Desk whose account is account (an agent's, as the cache has it; nil: none).
func (s *server) noteOnDesks(account *string, ev ActivityEvent) {
	for name, h := range s.headless {
		if account != nil && h.account() == *account {
			s.activity.Add(name, ev)
		}
	}
}

// noteEnded notes on its Desks each named agent of the last push that st no longer has (its agent exited, or its pane
// closed), accounts the panes' as they were then. st not connected: none, and none from the next either (what went
// meanwhile is unknown). s.bmu held.
func (s *server) noteEnded(st *State, accounts map[string]*string) {
	if !st.Connected {
		s.agentNames = nil
		return
	}
	names := map[string]string{}
	for _, id := range st.paneOrder {
		if a := st.paneByID[id].Agent; a != nil && a.HerdrName != nil {
			names[id] = *a.HerdrName
		} else if old, ok := s.agentNames[id]; ok && a != nil { // a name not fetched again yet
			names[id] = old
		}
	}
	for id, name := range s.agentNames {
		if _, still := names[id]; !still {
			s.noteOnDesks(accounts[id], ActivityEvent{Kind: "worker_ended", Agent: new(name)})
		}
	}
	s.agentNames = names
}

// noteBlocked notes a named agent gone blocked on its account's Desks, but on one that watches it, whose watch tells it
// (worker_status, with the line it woke its Desk with).
func (s *server) noteBlocked(change StatusChange, st *State) {
	p := st.Pane(change.PaneID)
	if change.To != "blocked" || p == nil || p.Agent == nil || p.Agent.HerdrName == nil {
		return
	}
	account := s.accounts.Accounts()[change.PaneID]
	for name, h := range s.headless {
		if account != nil && h.account() == *account && !h.watching(change.PaneID) {
			s.activity.Add(name, ActivityEvent{Kind: "worker_status", Text: "blocked", Agent: new(*p.Agent.HerdrName)})
		}
	}
}

// noteAnswer notes on its account's Desks that the user answered pane's agent from the app: asked, what it asked;
// given, the answer.
func (s *server) noteAnswer(paneID, asked, given string) {
	ev := ActivityEvent{Kind: "worker_answered", Text: asked, Detail: strp(given)}
	if st := s.client.State(); st != nil {
		if p := st.Pane(paneID); p != nil && p.Agent != nil && p.Agent.HerdrName != nil {
			ev.Agent = new(*p.Agent.HerdrName)
		}
	}
	s.noteOnDesks(s.accounts.Accounts()[paneID], ev)
}

// notePrompt notes that the user answered pane's prompt p (as read off its screen; nil: none) with digit: its question,
// and that option's label.
func (s *server) notePrompt(paneID string, p *ParsedPrompt, digit string) {
	if p == nil {
		return
	}
	asked, given := "", ""
	if p.Question != nil {
		asked = oneLine(*p.Question)
	}
	for _, o := range p.Options {
		if o.Send == digit {
			given = o.Label
		}
	}
	s.noteAnswer(paneID, asked, given)
}

// askAnswers is what answers (a dialog's, askAnswer's: each question's picks, then its text) give, " / " between them.
func askAnswers(answers []askAnswer) string {
	var given []string
	for _, a := range answers {
		parts := slices.Clone(a.Pick)
		if text := oneLine(a.Text); text != "" {
			parts = append(parts, text)
		}
		given = append(given, strings.Join(parts, ", "))
	}
	return strings.Join(given, " / ")
}
