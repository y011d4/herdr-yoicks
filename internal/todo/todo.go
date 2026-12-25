// Package todo is the user's to-do list, one per Desk: what only the user can do and nothing else shows (merge a PR, a
// login, a step on the PC, a later cleanup). Its orchestrator writes it (the headless child's `todo` tool); the user
// ticks items off or dismisses them and snoozes them (a later due). An item come due is looked at before the user is
// reminded of it (TakeDue): its Desk checks it is still current, for CheckWait at most. Kept in its Desk's
// state/todos.json, apart from the session: Stop, Clear and a bridge restart keep it. A blocked worker and the Desk's own
// question are not items: the web shows those from the State. prs.go is the check of its PRs.
package todo

import (
	"cmp"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"net/url"
	"os"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/y011d4/herdr-yoicks/internal/activity"
	"github.com/y011d4/herdr-yoicks/internal/fsx"
	"github.com/y011d4/herdr-yoicks/internal/model"
)

const (
	maxItems = 30
	maxText  = 200 // characters
	maxURL   = 500
	maxNote  = 300 // characters
	// MaxSnooze is the furthest the user can put an item off (ms).
	MaxSnooze = 366 * 24 * 60 * 60 * 1000
	// CheckWait is how long a Desk has to check an item come due before the user is reminded of it as it is (ms).
	CheckWait = 5 * 60 * 1000
)

// Logf is where the package's log lines go.
var Logf = log.Printf

var (
	idRe   = regexp.MustCompile(`^[0-9a-f]{6}$`)
	dateRe = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)
)

// entry is an item as saved: plus whether its due reminder went out, and while its Desk checks it, come due, when the
// user is reminded of it anyway (ms; 0: not being checked).
type entry struct {
	model.TodoItem
	Notified bool  `json:"notified,omitempty"`
	Checking int64 `json:"checking,omitempty"`
}

// NewItem is an item to add, as the orchestrator writes it.
type NewItem struct {
	Text  string `json:"text" jsonschema:"what the user should do: one short line, in the user's language"`
	Agent string `json:"agent,omitempty" jsonschema:"the worker it concerns (its name), if any"`
	URL   string `json:"url,omitempty" jsonschema:"a link for it (http or https), e.g. the PR"`
	Due   string `json:"due,omitempty" jsonschema:"when it is for, if later: RFC 3339 (2026-11-28T18:00:00+09:00) or a date (2026-11-28, meaning 09:00 local); the user is reminded once then"`
	Note  string `json:"note,omitempty" jsonschema:"why it is needed or what is to be decided, so the user recalls what it is about: a line or two, in the user's language"`
	Topic string `json:"topic,omitempty" jsonschema:"the topic of the work it belongs to: its slug, as your topic lines name it"`
}

// ItemEdit changes an item, as the orchestrator writes it: one come due is checked with it (rules.md).
type ItemEdit struct {
	ID    string `json:"id" jsonschema:"the item's id"`
	Text  string `json:"text,omitempty" jsonschema:"its new wording, if it changed: one short line, in the user's language"`
	Due   string `json:"due,omitempty" jsonschema:"a later time for it, as add's due: it comes due again then"`
	Note  string `json:"note,omitempty" jsonschema:"its new note, if it has none or it changed (as add's)"`
	Topic string `json:"topic,omitempty" jsonschema:"its topic's slug, if it has none or it changed (as add's)"`
}

// Change is the `todo` tool's call: what it adds, edits and marks done.
type Change struct {
	Add  []NewItem  `json:"add,omitempty" jsonschema:"items to add"`
	Edit []ItemEdit `json:"edit,omitempty" jsonschema:"items to reword, note, give a topic or put off, or, come due, to confirm as they are (the id alone)"`
	Done []string   `json:"done,omitempty" jsonschema:"the ids of items that are done"`
	// the call's tool_use id (Claude Code's _meta), each added item's source: never the orchestrator's to set
	Source string `json:"-"`
}

// noteOf is an item's note as written, checked (empty: none); the error says what to fix.
func noteOf(s string) (string, error) {
	note := model.OneLine(s)
	if n := len([]rune(note)); n > maxNote {
		return "", fmt.Errorf("note: at most %d characters (%d)", maxNote, n)
	}
	return note, nil
}

// topicOf is an item's topic as written, checked (empty: none); the error says what to fix.
func topicOf(s string) (string, error) {
	if s = strings.TrimSpace(s); s != "" && !model.TopicSlug.MatchString(s) {
		return "", fmt.Errorf("topic %q: a topic line's slug (at most 48 lowercase letters, digits, - and _, a letter first)", s)
	}
	return s, nil
}

// textOf is an item's text as written, checked; the error says what to fix.
func textOf(s string) (string, error) {
	text := model.OneLine(s)
	switch n := len([]rune(text)); {
	case n == 0:
		return "", fmt.Errorf("an item needs a text")
	case n > maxText:
		return "", fmt.Errorf("text: at most %d characters (%d)", maxText, n)
	}
	return text, nil
}

// parseDue is a due as written (RFC 3339, or a date: 09:00 in loc), in ms.
func parseDue(due string, loc *time.Location) (int64, error) {
	var t time.Time
	var err error
	if dateRe.MatchString(due) {
		t, err = time.ParseInLocation("2006-01-02 15:04", due+" 09:00", loc)
	} else {
		t, err = time.Parse(time.RFC3339, due)
	}
	if err != nil {
		return 0, fmt.Errorf("due %q: RFC 3339 (2026-11-28T18:00:00+09:00) or a date (2026-11-28)", due)
	}
	return t.UnixMilli(), nil
}

// newEntry checks a and makes it an item (id left empty); the error says what to fix.
func newEntry(a NewItem, now int64, loc *time.Location) (entry, error) {
	var e entry
	var err error
	if e.Text, err = textOf(a.Text); err != nil {
		return e, err
	}
	if a.Agent = strings.TrimSpace(a.Agent); a.Agent != "" {
		if !model.AgentName.MatchString(a.Agent) {
			return e, fmt.Errorf("agent %q: a worker's name, as agent_start took it", a.Agent)
		}
		e.Agent = &a.Agent
	}
	if a.URL = strings.TrimSpace(a.URL); a.URL != "" {
		u, err := url.Parse(a.URL)
		if err != nil || u.Scheme != "https" && u.Scheme != "http" || u.Host == "" || len(a.URL) > maxURL ||
			strings.ContainsFunc(a.URL, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) }) {
			return e, fmt.Errorf("url %q: an http or https link, at most %d characters", a.URL, maxURL)
		}
		e.URL = &a.URL
	}
	if a.Due = strings.TrimSpace(a.Due); a.Due != "" {
		ms, err := parseDue(a.Due, loc)
		if err != nil {
			return e, err
		}
		e.Due = &ms
		e.Notified = ms <= now // already due: the chat that adds it tells the user
	}
	if note, err := noteOf(a.Note); err != nil {
		return e, err
	} else if note != "" {
		e.Note = &note
	}
	if topic, err := topicOf(a.Topic); err != nil {
		return e, err
	} else if topic != "" {
		e.Topic = &topic
	}
	e.CreatedAt = now
	return e, nil
}

// Store holds every Desk's list.
type Store struct {
	files map[string]string // by Desk: its list's file, state/todos.json in its Desk
	mu    sync.Mutex
	lists map[string][]entry // by Desk
	// the lists whose file is there but couldn't be read: they take no change, which would replace it
	broken   map[string]error
	OnChange func()
	// the user is reminded of name's items: their check ended (never under mu)
	OnRemind func(name string, items []model.TodoItem)
	Activity *activity.Log  // where an item added, or done by its Desk, is noted
	Loc      *time.Location // a date's due is 09:00 here
}

// NewStore reads the lists of the Desks in files (name → its list's file). One whose file is there but can't be read or
// parsed shows empty and takes no change until the file is fixed or removed and the bridge restarted: a write would
// replace it.
func NewStore(files map[string]string) *Store {
	s := &Store{files: files, lists: map[string][]entry{}, broken: map[string]error{}, OnChange: func() {},
		OnRemind: func(string, []model.TodoItem) {}, Loc: time.Local}
	for name, file := range files {
		var list []entry
		b, err := os.ReadFile(file)
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err == nil {
			err = json.Unmarshal(b, &list)
		}
		if err != nil {
			s.broken[name] = fmt.Errorf("%s could not be read (%v): fix or remove it, then restart the bridge", file, err)
			Logf("[todo] %s", s.broken[name])
			continue
		}
		s.lists[name] = slices.DeleteFunc(list, func(e entry) bool { return !idRe.MatchString(e.ID) || e.Text == "" })
	}
	return s
}

// Items is name's list, oldest first (never nil).
func (s *Store) Items(name string) []model.TodoItem {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.items(name)
}

func (s *Store) items(name string) []model.TodoItem {
	out := []model.TodoItem{}
	for _, e := range s.lists[name] {
		out = append(out, e.TodoItem)
	}
	return out
}

// Apply removes, edits and adds items of name's list in one go, in that order, and returns the list; an invalid item or
// edit, or a full list, changes nothing. An item whose text is already there isn't added twice, and an id that isn't
// there (the user ticked it off already) is reported in gone. An edit of an item being checked, come due, ends its
// check: the user is reminded of it as it now reads, unless the edit gave it a later due (it comes due again then). An item
// whose text an edit changes is as one just added (its CreatedAt), so that the user sees it; its id and the rest stay.
func (s *Store) Apply(name string, in Change, now int64) (items []model.TodoItem, gone []string, err error) {
	var added []entry
	for _, a := range in.Add {
		e, err := newEntry(a, now, s.Loc)
		if err != nil {
			return nil, nil, err
		}
		if in.Source != "" {
			e.Source = &in.Source
		}
		added = append(added, e)
	}
	edits := slices.Clone(in.Edit)
	dues := make([]int64, len(edits))
	for i := range edits {
		if strings.TrimSpace(edits[i].Text) != "" {
			if edits[i].Text, err = textOf(edits[i].Text); err != nil {
				return nil, nil, err
			}
		}
		if edits[i].Note, err = noteOf(edits[i].Note); err != nil {
			return nil, nil, err
		}
		if edits[i].Topic, err = topicOf(edits[i].Topic); err != nil {
			return nil, nil, err
		}
		if due := strings.TrimSpace(edits[i].Due); due != "" {
			if dues[i], err = parseDue(due, s.Loc); err != nil {
				return nil, nil, err
			}
			if dues[i] <= now {
				return nil, nil, fmt.Errorf("due %q: an edit's due is a later time", due)
			}
		}
	}
	s.mu.Lock()
	if err := s.broken[name]; err != nil { // a read too: "empty" would be a lie
		s.mu.Unlock()
		return nil, nil, err
	}
	list := slices.Clone(s.lists[name])
	changed := false
	var noted []activity.Event // what the Desk's activity log gets of it, once saved
	for _, id := range in.Done {
		if i := slices.IndexFunc(list, func(e entry) bool { return e.ID == id }); i >= 0 {
			noted = append(noted, Event("todo_cleared", list[i].TodoItem, in.Source))
			list, changed = slices.Delete(list, i, i+1), true
		} else {
			gone = append(gone, id)
		}
	}
	var remind []string
	for k, ed := range edits {
		i := slices.IndexFunc(list, func(e entry) bool { return e.ID == ed.ID })
		if i < 0 {
			gone = append(gone, ed.ID)
			continue
		}
		if strings.TrimSpace(ed.Text) != "" && ed.Text != list[i].Text {
			list[i].Text, list[i].CreatedAt = ed.Text, now
			if list[i].Checking != 0 && dues[k] == 0 { // reminded of below: the web plays nothing for one new as of its due
				list[i].CreatedAt = *list[i].Due
			}
		}
		if ed.Note != "" {
			list[i].Note = &ed.Note
		}
		if ed.Topic != "" {
			list[i].Topic = &ed.Topic
		}
		switch {
		case dues[k] != 0:
			list[i].Due, list[i].Notified, list[i].Checking = &dues[k], false, 0
		case list[i].Checking != 0:
			list[i].Notified, list[i].Checking = true, 0
			remind = append(remind, ed.ID)
		}
		changed = true
	}
	slices.SortStableFunc(list, func(a, b entry) int { return cmp.Compare(a.CreatedAt, b.CreatedAt) }) // the reworded last
	for _, e := range added {
		if slices.ContainsFunc(list, func(o entry) bool { return o.Text == e.Text }) {
			continue
		}
		if len(list) >= maxItems {
			s.mu.Unlock()
			return nil, nil, fmt.Errorf("the list has %d items already: mark some done first", maxItems)
		}
		for e.ID == "" || slices.ContainsFunc(list, func(o entry) bool { return o.ID == e.ID }) {
			b := make([]byte, 3)
			rand.Read(b)
			e.ID = hex.EncodeToString(b)
		}
		list, changed = append(list, e), true
		noted = append(noted, Event("todo_added", e.TodoItem, in.Source))
	}
	if changed {
		if err := s.save(name, list); err != nil {
			s.mu.Unlock()
			return nil, nil, err
		}
		s.Activity.Add(name, noted...)
	}
	items = s.items(name)
	s.mu.Unlock()
	if changed {
		s.OnChange() // the State reads the lists: never under s.mu
	}
	if remind != nil {
		s.OnRemind(name, slices.DeleteFunc(slices.Clone(items), func(it model.TodoItem) bool { return !slices.Contains(remind, it.ID) }))
	}
	return items, gone, nil
}

// Done removes name's item id (the user ticked it off or dismissed it, or its PR is over) and returns it; nil: there is
// none. An error (it couldn't be saved, or its file read) leaves the item there.
func (s *Store) Done(name, id string) (*model.TodoItem, error) {
	return s.change(name, id, func(list []entry, i int) []entry { return slices.Delete(list, i, i+1) })
}

// Snooze puts name's item id off to due (the user did): due then, and so under Later until then and checked and reminded
// once again then (a check of it now ends unreminded). It returns the item; nil: there is none.
func (s *Store) Snooze(name, id string, due int64) (*model.TodoItem, error) {
	return s.change(name, id, func(list []entry, i int) []entry {
		list[i].Due, list[i].Notified, list[i].Checking = &due, false, 0
		return list
	})
}

// change saves f's change to (a copy of) name's list at item id's index i, and returns that item as f left it (as it
// was, once removed); nil: there is none. An error leaves the list as it was.
func (s *Store) change(name, id string, f func(list []entry, i int) []entry) (*model.TodoItem, error) {
	s.mu.Lock()
	if err := s.broken[name]; err != nil {
		s.mu.Unlock()
		return nil, err
	}
	list := s.lists[name]
	i := slices.IndexFunc(list, func(e entry) bool { return e.ID == id })
	if i < 0 {
		s.mu.Unlock()
		return nil, nil
	}
	item := list[i].TodoItem
	next := f(slices.Clone(list), i)
	if i < len(next) && next[i].ID == id {
		item = next[i].TodoItem
	}
	err := s.save(name, next)
	s.mu.Unlock()
	if err != nil {
		return nil, err
	}
	s.OnChange()
	return &item, nil
}

// TakeDue starts the check of each item come due by now, once per due: it is being checked until CheckWait from now, and
// returned by name, for its Desk to check. The user is reminded of each whose check ran out by now, as it reads then.
// The clients see no change: neither is sent.
func (s *Store) TakeDue(now int64) map[string][]model.TodoItem {
	s.mu.Lock()
	check, remind := map[string][]model.TodoItem{}, map[string][]model.TodoItem{}
	for name := range s.lists {
		if r := s.endCheck(name, func(e entry) bool { return e.Checking <= now }); r != nil {
			remind[name] = r
		}
		if c := s.mark(name, func(e *entry) bool {
			if e.Due == nil || e.Notified || e.Checking != 0 || *e.Due > now {
				return false
			}
			e.Checking = now + CheckWait
			return true
		}); c != nil {
			check[name] = c
		}
	}
	s.mu.Unlock()
	for name, items := range remind {
		s.OnRemind(name, items)
	}
	return check
}

// Remind ends the check of name's items ids still being checked: the user is reminded of them now, as they read (their
// Desk can't check them: stopped, say).
func (s *Store) Remind(name string, ids []string) {
	s.mu.Lock()
	r := s.endCheck(name, func(e entry) bool { return slices.Contains(ids, e.ID) })
	s.mu.Unlock()
	if r != nil {
		s.OnRemind(name, r)
	}
}

// endCheck ends the check of each item of name's list being checked that f picks, as reminded, and returns them (s.mu
// held): the caller reminds the user of them.
func (s *Store) endCheck(name string, f func(entry) bool) []model.TodoItem {
	return s.mark(name, func(e *entry) bool {
		if e.Checking == 0 || !f(*e) {
			return false
		}
		e.Checking, e.Notified = 0, true
		return true
	})
}

// mark has f change name's items (s.mu held), returns those it did, as they were, and saves the list if any: unsaved,
// the change holds while this bridge runs (so each is still reminded once).
func (s *Store) mark(name string, f func(e *entry) bool) []model.TodoItem {
	list := slices.Clone(s.lists[name])
	var marked []model.TodoItem
	for i := range list {
		if f(&list[i]) {
			marked = append(marked, s.lists[name][i].TodoItem)
		}
	}
	if marked != nil && s.save(name, list) != nil {
		s.lists[name] = list
	}
	return marked
}

// save writes list as name's and only then makes it name's list (s.mu held): a list that couldn't be saved (a full
// disk, say) would come back otherwise, after a restart.
func (s *Store) save(name string, list []entry) error {
	b, _ := json.Marshal(list)
	err := errors.New("no such Desk")
	if file := s.files[name]; file != "" {
		err = fsx.WriteIn(file, b)
	}
	if err != nil {
		return fmt.Errorf("could not save the to-do list: %w", err)
	}
	s.lists[name] = list
	return nil
}

// Text is the list as the orchestrator reads it.
func Text(items []model.TodoItem, gone []string, loc *time.Location) string {
	var b strings.Builder
	if len(gone) > 0 {
		fmt.Fprintf(&b, "already gone (the user ticked them off or dismissed them): %s\n", strings.Join(gone, ", "))
	}
	if len(items) == 0 {
		b.WriteString("the user's to-do list is empty")
		return b.String()
	}
	fmt.Fprintf(&b, "the user's to-do list (%d):", len(items))
	for _, it := range items {
		var extra []string
		if it.Agent != nil {
			extra = append(extra, "agent "+*it.Agent)
		}
		if it.Topic != nil {
			extra = append(extra, "topic "+*it.Topic)
		}
		if it.URL != nil {
			extra = append(extra, *it.URL)
		}
		if it.Due != nil {
			extra = append(extra, "due "+time.UnixMilli(*it.Due).In(loc).Format("2006-01-02 15:04"))
		}
		fmt.Fprintf(&b, "\n- %s: %s", it.ID, it.Text)
		if len(extra) > 0 {
			fmt.Fprintf(&b, " (%s)", strings.Join(extra, ", "))
		}
		if it.Note != nil {
			fmt.Fprintf(&b, "\n  note: %s", *it.Note)
		}
	}
	return b.String()
}

// Line is an item as a [yoicks] line names it: its text, then its id (with id), worker and link, as it has them.
func Line(it model.TodoItem, id bool) string {
	var extra []string
	if id {
		extra = append(extra, "id "+it.ID)
	}
	if it.Agent != nil {
		extra = append(extra, *it.Agent)
	}
	if it.URL != nil {
		extra = append(extra, *it.URL)
	}
	if len(extra) == 0 {
		return it.Text
	}
	return it.Text + " (" + strings.Join(extra, ", ") + ")"
}

// Event is an item as an activity event of kind; source, the Desk's `todo` call it came from ("": none).
func Event(kind string, it model.TodoItem, source string) activity.Event {
	ev := activity.Event{Kind: kind, Text: it.Text, Agent: it.Agent, URL: it.URL, Topic: it.Topic}
	if source != "" {
		ev.ToolUse = &source
	}
	return ev
}
