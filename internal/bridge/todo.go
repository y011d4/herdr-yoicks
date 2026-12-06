package bridge

// The user's to-do list, one per Desk: what only the user can do and nothing else shows (merge a
// PR, a login, a step on the PC, a later cleanup). Its orchestrator writes it (the headless child's
// `todo` tool, mcp.go); the user ticks items off or dismisses them (DELETE /api/orchestrators/:name/todos/:id) and
// snoozes them (PATCH: a later due). An item come due is looked at before the user is reminded of it
// (TakeDue, http.go's checkDue): its Desk checks it is still current, for todoCheckWait at most. Kept in
// <state>/todos/<name>.json, apart from the session: Stop, Clear and a bridge restart keep it. A
// blocked worker and the Desk's own question are not items: the web shows those from the State.

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/url"
	"os"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"
)

const (
	todoMaxItems = 30
	todoMaxText  = 200 // characters
	todoMaxURL   = 500
	todoMaxNote  = 300 // characters
	// the furthest the user can put an item off (ms)
	todoMaxSnooze = 366 * 24 * 60 * 60 * 1000
	// how long a Desk has to check an item come due before the user is reminded of it as it is (ms)
	todoCheckWait = 5 * 60 * 1000
)

var (
	todoIDRe    = regexp.MustCompile(`^[0-9a-f]{6}$`)
	todoAgentRe = regexp.MustCompile(`^[a-z][a-z0-9_-]{0,31}$`) // herdr's agent names
	todoDateRe  = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)
)

// TodoItem is one thing for the user to do, as sent to clients.
type TodoItem struct {
	ID   string `json:"id"`
	Text string `json:"text"`
	// the worker it concerns (its herdr name); null: none
	Agent *string `json:"agent"`
	// an http(s) link for it (a PR, say); null: none
	URL *string `json:"url"`
	// when it is for (ms): the user is reminded once then; null: now
	Due       *int64 `json:"due"`
	CreatedAt int64  `json:"createdAt"`
	// why it is there, or what is to be decided: a line or two, the row's second line; null: none
	Note *string `json:"note"`
	// the tool_use id of the `todo` call that added it (the chat finds the post it came from by it); null: none, an
	// item from before
	Source *string `json:"source"`
}

// todoEntry is an item as saved: plus whether its due reminder went out, and while its Desk checks
// it, come due, when the user is reminded of it anyway (ms; 0: not being checked).
type todoEntry struct {
	TodoItem
	Notified bool  `json:"notified,omitempty"`
	Checking int64 `json:"checking,omitempty"`
}

// todoAdd is an item to add, as the orchestrator writes it.
type todoAdd struct {
	Text  string `json:"text" jsonschema:"what the user should do: one short line, in the user's language"`
	Agent string `json:"agent,omitempty" jsonschema:"the worker it concerns (its name), if any"`
	URL   string `json:"url,omitempty" jsonschema:"a link for it (http or https), e.g. the PR"`
	Due   string `json:"due,omitempty" jsonschema:"when it is for, if later: RFC 3339 (2026-11-28T18:00:00+09:00) or a date (2026-11-28, meaning 09:00 local); the user is reminded once then"`
	Note  string `json:"note,omitempty" jsonschema:"why it is needed or what is to be decided, so the user recalls what it is about: a line or two, in the user's language"`
}

// todoEdit changes an item, as the orchestrator writes it: one come due is checked with it (rules.md).
type todoEdit struct {
	ID   string `json:"id" jsonschema:"the item's id"`
	Text string `json:"text,omitempty" jsonschema:"its new wording, if it changed: one short line, in the user's language"`
	Due  string `json:"due,omitempty" jsonschema:"a later time for it, as add's due: it comes due again then"`
	Note string `json:"note,omitempty" jsonschema:"its new note, if it has none or it changed (as add's)"`
}

// todoNoteOf is an item's note as written, checked (empty: none); the error says what to fix.
func todoNoteOf(s string) (string, error) {
	note := oneLine(s)
	if n := len([]rune(note)); n > todoMaxNote {
		return "", fmt.Errorf("note: at most %d characters (%d)", todoMaxNote, n)
	}
	return note, nil
}

// todoTextOf is an item's text as written, checked; the error says what to fix.
func todoTextOf(s string) (string, error) {
	text := oneLine(s)
	switch n := len([]rune(text)); {
	case n == 0:
		return "", fmt.Errorf("an item needs a text")
	case n > todoMaxText:
		return "", fmt.Errorf("text: at most %d characters (%d)", todoMaxText, n)
	}
	return text, nil
}

// parseDue is a due as written (RFC 3339, or a date: 09:00 in loc), in ms.
func parseDue(due string, loc *time.Location) (int64, error) {
	var t time.Time
	var err error
	if todoDateRe.MatchString(due) {
		t, err = time.ParseInLocation("2006-01-02 15:04", due+" 09:00", loc)
	} else {
		t, err = time.Parse(time.RFC3339, due)
	}
	if err != nil {
		return 0, fmt.Errorf("due %q: RFC 3339 (2026-11-28T18:00:00+09:00) or a date (2026-11-28)", due)
	}
	return t.UnixMilli(), nil
}

// newTodo checks a and makes it an item (id left empty); the error says what to fix.
func newTodo(a todoAdd, now int64, loc *time.Location) (todoEntry, error) {
	var e todoEntry
	var err error
	if e.Text, err = todoTextOf(a.Text); err != nil {
		return e, err
	}
	if a.Agent = strings.TrimSpace(a.Agent); a.Agent != "" {
		if !todoAgentRe.MatchString(a.Agent) {
			return e, fmt.Errorf("agent %q: a worker's name, as agent_start took it", a.Agent)
		}
		e.Agent = &a.Agent
	}
	if a.URL = strings.TrimSpace(a.URL); a.URL != "" {
		u, err := url.Parse(a.URL)
		if err != nil || u.Scheme != "https" && u.Scheme != "http" || u.Host == "" || len(a.URL) > todoMaxURL ||
			strings.ContainsFunc(a.URL, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) }) {
			return e, fmt.Errorf("url %q: an http or https link, at most %d characters", a.URL, todoMaxURL)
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
	if note, err := todoNoteOf(a.Note); err != nil {
		return e, err
	} else if note != "" {
		e.Note = &note
	}
	e.CreatedAt = now
	return e, nil
}

// todoStore holds every Desk's list.
type todoStore struct {
	files map[string]string // by orchestrator name: its list's file, state/todos.json in its Desk
	mu    sync.Mutex
	lists map[string][]todoEntry // by orchestrator name
	// the lists whose file is there but couldn't be read: they take no change, which would replace it
	broken   map[string]error
	onChange func()
	// the user is reminded of name's items (the server's alert): their check ended (never under mu)
	onRemind func(name string, items []TodoItem)
	// where an item added, or done by its Desk, is noted
	activity *activityLog
	loc      *time.Location // a date's due is 09:00 here (tests: a fixed one)
}

// newTodoStore reads the lists of the orchestrators in files (name → its list's file). One whose file is there but can't be
// read or parsed shows empty and takes no change until the file is fixed or removed and the bridge
// restarted: a write would replace it.
func newTodoStore(files map[string]string) *todoStore {
	s := &todoStore{files: files, lists: map[string][]todoEntry{}, broken: map[string]error{}, onChange: func() {},
		onRemind: func(string, []TodoItem) {}, loc: time.Local}
	for name, file := range files {
		var list []todoEntry
		b, err := os.ReadFile(file)
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err == nil {
			err = json.Unmarshal(b, &list)
		}
		if err != nil {
			s.broken[name] = fmt.Errorf("%s could not be read (%v): fix or remove it, then restart the bridge", file, err)
			logf("[todo] %s", s.broken[name])
			continue
		}
		s.lists[name] = slices.DeleteFunc(list, func(e todoEntry) bool { return !todoIDRe.MatchString(e.ID) || e.Text == "" })
	}
	return s
}

// Items is name's list, oldest first (never nil).
func (s *todoStore) Items(name string) []TodoItem {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.items(name)
}

func (s *todoStore) items(name string) []TodoItem {
	out := []TodoItem{}
	for _, e := range s.lists[name] {
		out = append(out, e.TodoItem)
	}
	return out
}

// Apply removes, edits and adds items of name's list in one go, in that order, and returns the
// list; an invalid item or edit, or a full list, changes nothing. An item whose text is already
// there isn't added twice, and an id that isn't there (the user ticked it off already) is reported
// in gone. An edit of an item being checked, come due, ends its check: the user is reminded of it as
// it now reads, unless the edit gave it a later due (it comes due again then).
func (s *todoStore) Apply(name string, in todoIn, now int64) (items []TodoItem, gone []string, err error) {
	var added []todoEntry
	for _, a := range in.Add {
		e, err := newTodo(a, now, s.loc)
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
			if edits[i].Text, err = todoTextOf(edits[i].Text); err != nil {
				return nil, nil, err
			}
		}
		if edits[i].Note, err = todoNoteOf(edits[i].Note); err != nil {
			return nil, nil, err
		}
		if due := strings.TrimSpace(edits[i].Due); due != "" {
			if dues[i], err = parseDue(due, s.loc); err != nil {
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
	var noted []ActivityEvent // what the user's Recent activity gets of it, once saved
	for _, id := range in.Done {
		if i := slices.IndexFunc(list, func(e todoEntry) bool { return e.ID == id }); i >= 0 {
			noted = append(noted, todoEvent("todo_cleared", list[i].TodoItem, in.Source))
			list, changed = slices.Delete(list, i, i+1), true
		} else {
			gone = append(gone, id)
		}
	}
	var remind []string
	for k, ed := range edits {
		i := slices.IndexFunc(list, func(e todoEntry) bool { return e.ID == ed.ID })
		if i < 0 {
			gone = append(gone, ed.ID)
			continue
		}
		if strings.TrimSpace(ed.Text) != "" {
			list[i].Text = ed.Text
		}
		if ed.Note != "" {
			list[i].Note = &ed.Note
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
	for _, e := range added {
		if slices.ContainsFunc(list, func(o todoEntry) bool { return o.Text == e.Text }) {
			continue
		}
		if len(list) >= todoMaxItems {
			s.mu.Unlock()
			return nil, nil, fmt.Errorf("the list has %d items already: mark some done first", todoMaxItems)
		}
		for e.ID == "" || slices.ContainsFunc(list, func(o todoEntry) bool { return o.ID == e.ID }) {
			b := make([]byte, 3)
			rand.Read(b)
			e.ID = hex.EncodeToString(b)
		}
		list, changed = append(list, e), true
		noted = append(noted, todoEvent("todo_added", e.TodoItem, in.Source))
	}
	if changed {
		if err := s.save(name, list); err != nil {
			s.mu.Unlock()
			return nil, nil, err
		}
		s.activity.Add(name, noted...)
	}
	items = s.items(name)
	s.mu.Unlock()
	if changed {
		s.onChange() // broadcastState reads the lists: never under s.mu
	}
	if remind != nil {
		s.onRemind(name, slices.DeleteFunc(slices.Clone(items), func(it TodoItem) bool { return !slices.Contains(remind, it.ID) }))
	}
	return items, gone, nil
}

// Done removes name's item id (the user ticked it off or dismissed it, or its PR is over) and returns it; nil:
// there is none. An error (it couldn't be saved, or its file read) leaves the item there.
func (s *todoStore) Done(name, id string) (*TodoItem, error) {
	return s.change(name, id, func(list []todoEntry, i int) []todoEntry { return slices.Delete(list, i, i+1) })
}

// Snooze puts name's item id off to due (the user did): due then, and so under Later until then and
// checked and reminded once again then (a check of it now ends unreminded). It returns the item;
// nil: there is none.
func (s *todoStore) Snooze(name, id string, due int64) (*TodoItem, error) {
	return s.change(name, id, func(list []todoEntry, i int) []todoEntry {
		list[i].Due, list[i].Notified, list[i].Checking = &due, false, 0
		return list
	})
}

// change saves f's change to (a copy of) name's list at item id's index i, and returns that item as
// f left it (as it was, once removed); nil: there is none. An error leaves the list as it was.
func (s *todoStore) change(name, id string, f func(list []todoEntry, i int) []todoEntry) (*TodoItem, error) {
	s.mu.Lock()
	if err := s.broken[name]; err != nil {
		s.mu.Unlock()
		return nil, err
	}
	list := s.lists[name]
	i := slices.IndexFunc(list, func(e todoEntry) bool { return e.ID == id })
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
	s.onChange()
	return &item, nil
}

// TakeDue starts the check of each item come due by now, once per due: it is being checked until
// todoCheckWait from now, and returned by name, for its Desk to check (http.go's checkDue). The user is
// reminded of each whose check ran out by now, as it reads then. The clients see no change: neither
// is sent.
func (s *todoStore) TakeDue(now int64) map[string][]TodoItem {
	s.mu.Lock()
	check, remind := map[string][]TodoItem{}, map[string][]TodoItem{}
	for name := range s.lists {
		if r := s.endCheck(name, func(e todoEntry) bool { return e.Checking <= now }); r != nil {
			remind[name] = r
		}
		if c := s.mark(name, func(e *todoEntry) bool {
			if e.Due == nil || e.Notified || e.Checking != 0 || *e.Due > now {
				return false
			}
			e.Checking = now + todoCheckWait
			return true
		}); c != nil {
			check[name] = c
		}
	}
	s.mu.Unlock()
	for name, items := range remind {
		s.onRemind(name, items)
	}
	return check
}

// Remind ends the check of name's items ids still being checked: the user is reminded of them now,
// as they read (their Desk can't check them: stopped, say).
func (s *todoStore) Remind(name string, ids []string) {
	s.mu.Lock()
	r := s.endCheck(name, func(e todoEntry) bool { return slices.Contains(ids, e.ID) })
	s.mu.Unlock()
	if r != nil {
		s.onRemind(name, r)
	}
}

// endCheck ends the check of each item of name's list being checked that f picks, as reminded, and
// returns them (s.mu held): the caller reminds the user of them.
func (s *todoStore) endCheck(name string, f func(todoEntry) bool) []TodoItem {
	return s.mark(name, func(e *todoEntry) bool {
		if e.Checking == 0 || !f(*e) {
			return false
		}
		e.Checking, e.Notified = 0, true
		return true
	})
}

// mark has f change name's items (s.mu held), returns those it did, as they were, and saves the list
// if any: unsaved, the change holds while this bridge runs (so each is still reminded once).
func (s *todoStore) mark(name string, f func(e *todoEntry) bool) []TodoItem {
	list := slices.Clone(s.lists[name])
	var marked []TodoItem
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

// save writes list as name's and only then makes it name's list (s.mu held): a list that couldn't
// be saved (a full disk, say) would come back otherwise, after a restart.
func (s *todoStore) save(name string, list []todoEntry) error {
	b, _ := json.Marshal(list)
	err := errors.New("no such Desk")
	if file := s.files[name]; file != "" {
		err = writeDeskFile(file, b)
	}
	if err != nil {
		return fmt.Errorf("could not save the to-do list: %w", err)
	}
	s.lists[name] = list
	return nil
}

// todoText is the list as the orchestrator reads it.
func todoText(items []TodoItem, gone []string, loc *time.Location) string {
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

// todoLine is an item as a [yoicks] line names it: its text, then its id (with id), worker and link,
// as it has them.
func todoLine(it TodoItem, id bool) string {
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
