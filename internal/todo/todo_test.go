package todo

import (
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/model"
)

var tokyo = time.FixedZone("JST", 9*3600)

func init() { Logf = func(string, ...any) {} }

// deskFiles is each named Desk's todos.json, in a Desk dir that is there.
func deskFiles(t *testing.T, names ...string) map[string]string {
	files, data := map[string]string{}, t.TempDir()
	for _, name := range names {
		os.MkdirAll(filepath.Join(data, name), 0o700)
		files[name] = filepath.Join(data, name, "state", "todos.json")
	}
	return files
}

func TestNewEntry(t *testing.T) {
	now := time.Date(2026, 11, 27, 12, 0, 0, 0, tokyo).UnixMilli()
	ok := func(a NewItem) entry {
		t.Helper()
		e, err := newEntry(a, now, tokyo)
		if err != nil {
			t.Fatalf("%+v: %v", a, err)
		}
		return e
	}
	if e := ok(NewItem{Text: "  merge\tPR #108\n\x1b[31m now  "}); e.Text != "merge PR #108 [31m now" || e.Agent != nil || e.URL != nil || e.Due != nil || e.CreatedAt != now {
		t.Errorf("%+v", e)
	}
	e := ok(NewItem{Text: "x", Agent: " w-foo ", URL: "https://github.com/o/r/pull/108", Due: "2026-11-28"})
	if *e.Agent != "w-foo" || *e.URL != "https://github.com/o/r/pull/108" || *e.Due != time.Date(2026, 11, 28, 9, 0, 0, 0, tokyo).UnixMilli() || e.Notified {
		t.Errorf("%+v", e)
	}
	if e := ok(NewItem{Text: "x", URL: "http://127.0.0.1:8390/x", Due: "2026-11-27T18:30:00+09:00"}); *e.Due != time.Date(2026, 11, 27, 18, 30, 0, 0, tokyo).UnixMilli() {
		t.Errorf("%+v", e)
	}
	if e := ok(NewItem{Text: "x", Due: "2026-11-27"}); !e.Notified { // already due: the chat that adds it tells the user
		t.Error("a due in the past is reminded")
	}
	if e := ok(NewItem{Text: strings.Repeat("あ", maxText), Note: " why:\n  the\tdeploy waits "}); *e.Note != "why: the deploy waits" {
		t.Errorf("%+v", e)
	}
	if e := ok(NewItem{Text: "x", Note: " \n "}); e.Note != nil {
		t.Errorf("%+v", e)
	}
	if e := ok(NewItem{Text: "x", Topic: " login-redirect "}); *e.Topic != "login-redirect" {
		t.Errorf("%+v", e)
	}
	if e := ok(NewItem{Text: "x"}); e.Topic != nil {
		t.Errorf("%+v", e)
	}
	for _, a := range []NewItem{
		{Text: " \n "}, {Text: strings.Repeat("あ", maxText+1)}, {Text: "x", Agent: "W-Foo"}, {Text: "x", Agent: "w foo"},
		{Text: "x", URL: "javascript:alert(1)"}, {Text: "x", URL: "ftp://h/x"}, {Text: "x", URL: "https:///x"},
		{Text: "x", URL: "https://h/a b"}, {Text: "x", URL: "/relative"}, {Text: "x", URL: "https://h/" + strings.Repeat("a", maxURL)},
		{Text: "x", Due: "tomorrow"}, {Text: "x", Due: "2026-13-01"}, {Text: "x", Due: "2026-11-28T09:00:00"},
		{Text: "x", Note: strings.Repeat("あ", maxNote+1)},
		{Text: "x", Topic: "Login"}, {Text: "x", Topic: "login redirect"}, {Text: "x", Topic: "1-login"}, {Text: "x", Topic: "a" + strings.Repeat("b", 48)},
	} {
		if _, err := newEntry(a, now, tokyo); err == nil {
			t.Errorf("%+v: no error", a)
		}
	}
}

// Apply removes, edits and adds in one go: an item's text isn't added twice, an invalid item or a full list changes
// nothing, an id not there is gone; an added item keeps its call's tool_use id and its note, an edit gives it a new
// text or note. The list is saved (0600, in a 0700 dir) and read back by a restart; another Desk's is apart.
func TestApply(t *testing.T) {
	files := deskFiles(t, "a", "b")
	now, changes := time.Date(2026, 11, 27, 12, 0, 0, 0, tokyo).UnixMilli(), 0
	s := NewStore(maps.Clone(files))
	s.Loc, s.OnChange = tokyo, func() { changes++ }
	if items := s.Items("a"); items == nil || len(items) != 0 {
		t.Fatalf("%v", items)
	}
	items, gone, err := s.Apply("a", Change{Add: []NewItem{{Text: "merge PR #108", Due: "2026-11-28", Note: "the release waits on it"},
		{Text: "run /login"}, {Text: "merge PR #108"}}, Source: "toolu_01"}, now)
	if err != nil || gone != nil || len(items) != 2 || items[1].Text != "run /login" || !idRe.MatchString(items[0].ID) || items[0].ID == items[1].ID ||
		*items[0].Source != "toolu_01" || *items[0].Note != "the release waits on it" || items[1].Note != nil || changes != 1 {
		t.Fatalf("%+v %v %v %d", items, gone, err, changes)
	}
	for _, in := range []Change{
		{Add: []NewItem{{Text: "run /login"}}}, // there already: nothing changed
		{Add: []NewItem{{Text: ""}}, Done: []string{items[0].ID}},
		{Edit: []ItemEdit{{ID: items[0].ID, Note: strings.Repeat("x", maxNote+1)}}},
		{Edit: []ItemEdit{{ID: items[0].ID, Due: "2026-11-27T11:00:00+09:00"}}}, // an edit's due is later
		{Edit: []ItemEdit{{ID: items[0].ID, Topic: "Not a slug"}}},
	} {
		if again, _, _ := s.Apply("a", in, now); again != nil && len(again) != 2 || changes != 1 || len(s.Items("a")) != 2 {
			t.Errorf("%+v: %v %d", in, again, changes)
		}
	}
	edited, gone, err := s.Apply("a", Change{Edit: []ItemEdit{{ID: items[0].ID, Text: "merge PR #108 now"}, {ID: items[1].ID, Note: "  pick\nthe work account ", Topic: "login-redirect"},
		{ID: "0a0b0c"}}, Done: []string{"0d0e0f"}, Source: "toolu_02"}, now)
	if err != nil || !slices.Equal(gone, []string{"0d0e0f", "0a0b0c"}) || edited[0].Text != "merge PR #108 now" || *edited[0].Note != "the release waits on it" ||
		*edited[1].Note != "pick the work account" || *edited[1].Source != "toolu_01" || edited[0].Topic != nil || *edited[1].Topic != "login-redirect" {
		t.Fatalf("%+v %v %v", edited, gone, err)
	}
	if st, err := os.Stat(files["a"]); err != nil || st.Mode().Perm() != 0o600 {
		t.Errorf("%v %v", st, err)
	}
	if st, err := os.Stat(filepath.Dir(files["a"])); err != nil || st.Mode().Perm() != 0o700 || len(s.Items("b")) != 0 {
		t.Errorf("%v %v", st, err)
	}
	if got := NewStore(maps.Clone(files)).Items("a"); !reflect.DeepEqual(got, s.Items("a")) {
		t.Errorf("%+v", got)
	}
	if left, gone, err := s.Apply("a", Change{Done: []string{items[1].ID}}, now); len(left) != 1 || gone != nil || err != nil {
		t.Errorf("%+v %v %v", left, gone, err)
	}
	var many []NewItem
	for i := range maxItems {
		many = append(many, NewItem{Text: "item " + string(rune('a'+i))})
	}
	if _, _, err := s.Apply("b", Change{Add: many}, now); err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.Apply("b", Change{Add: []NewItem{{Text: "one more"}}}, now); err == nil || len(s.Items("b")) != maxItems {
		t.Errorf("%v %d", err, len(s.Items("b")))
	}
}

// Done and Snooze change one item and tell it, nil for one not there; a list that can't be saved stays as it was (a restart would
// bring the old one back); a file that can't be parsed shows an empty list that takes no change, which would replace it.
func TestChange(t *testing.T) {
	files := deskFiles(t, "a", "b")
	s := NewStore(maps.Clone(files))
	changes := 0
	s.OnChange = func() { changes++ }
	items, _, _ := s.Apply("a", Change{Add: []NewItem{{Text: "one"}, {Text: "two"}}}, model.NowMs())
	if item, err := s.Snooze("a", items[0].ID, 5); err != nil || *item.Due != 5 {
		t.Errorf("%+v %v", item, err)
	}
	if item, err := s.Done("a", items[1].ID); err != nil || item.Text != "two" || len(s.Items("a")) != 1 {
		t.Errorf("%+v %v", item, err)
	}
	for _, c := range [][2]string{{"a", items[1].ID}, {"b", items[0].ID}} { // gone already, another Desk's
		if item, err := s.Done(c[0], c[1]); item != nil || err != nil {
			t.Errorf("%v: %+v %v", c, item, err)
		}
	}
	s.files["a"] = filepath.Join(files["a"], "x") // under a file: its dir can't be made
	before := s.Items("a")
	if _, _, err := s.Apply("a", Change{Add: []NewItem{{Text: "lost"}}}, model.NowMs()); err == nil || !reflect.DeepEqual(s.Items("a"), before) {
		t.Errorf("%v %v", err, s.Items("a"))
	}
	if item, err := s.Done("a", before[0].ID); item != nil || err == nil || !reflect.DeepEqual(s.Items("a"), before) {
		t.Errorf("%v %v %v", item, err, s.Items("a"))
	}
	if changes != 3 { // the add, the snooze and the done: never a miss or a failed save
		t.Errorf("%d changes told", changes)
	}
	os.WriteFile(files["a"], []byte("{"), 0o600)
	s = NewStore(maps.Clone(files))
	for _, done := range [][]string{nil, {"0a0b0c"}} { // a read or a done-only call names the file, rather than "empty"
		if _, _, err := s.Apply("a", Change{Add: []NewItem{{Text: "new"}}, Done: done}, 0); err == nil || !strings.Contains(err.Error(), files["a"]) || len(s.Items("a")) != 0 {
			t.Errorf("done %v: %v", done, err)
		}
	}
	if item, err := s.Done("a", "0a0b0c"); item != nil || err == nil {
		t.Errorf("Done: %v %v", item, err)
	}
	if got, _ := os.ReadFile(files["a"]); string(got) != "{" {
		t.Errorf("written over: %s", got)
	}
}

// An item come due is checked once (TakeDue) until CheckWait is over, then the user is reminded of it as it reads, once,
// a restart meanwhile included; Remind does so at once for the ones still checked; an edit ends a check, reminded unless
// it puts the item off (an item done, or one whose check is over, reminds nothing); the user's snooze ends one
// unreminded; an invalid edit changes nothing.
func TestTakeDue(t *testing.T) {
	files := deskFiles(t, "a")
	var reminded []string
	open := func() *Store {
		s := NewStore(files)
		s.Loc, s.OnRemind = tokyo, func(name string, items []model.TodoItem) {
			for _, it := range items {
				reminded = append(reminded, name+": "+it.Text)
			}
		}
		return s
	}
	s := open()
	now := time.Date(2026, 11, 27, 12, 0, 0, 0, tokyo).UnixMilli()
	items, _, _ := s.Apply("a", Change{Add: []NewItem{{Text: "one", Due: "2026-11-28"}, {Text: "two", Due: "2026-11-28"},
		{Text: "three", Due: "2026-11-28"}, {Text: "four", Due: "2026-11-28"}, {Text: "five", Due: "2026-11-28"}, {Text: "six", Due: "2026-11-28"}}}, now)
	due, day := *items[0].Due, int64(86_400_000)
	if got := s.TakeDue(due - 1); len(got) != 0 {
		t.Errorf("early: %v", got)
	}
	if got := s.TakeDue(due); len(got["a"]) != 6 || got["a"][0].ID != items[0].ID {
		t.Errorf("%v", got)
	}
	if got := s.TakeDue(due + 1); len(got) != 0 || reminded != nil {
		t.Errorf("twice: %v %q", got, reminded)
	}
	for _, ed := range []ItemEdit{{ID: items[0].ID, Text: strings.Repeat("あ", maxText+1)}, {ID: items[0].ID, Due: "tomorrow"}} {
		if _, _, err := s.Apply("a", Change{Edit: []ItemEdit{{ID: items[1].ID}, ed}}, due); err == nil || reminded != nil {
			t.Errorf("%+v: %v %q", ed, err, reminded)
		}
	}
	s.Apply("a", Change{Edit: []ItemEdit{{ID: items[3].ID, Text: "four, reworded"}, {ID: items[4].ID, Due: "2026-11-29"}}, Done: []string{items[5].ID}}, due)
	s.Snooze("a", items[2].ID, due+day)
	// two's Desk can't check it (stopped): reminded now; three is snoozed; two's check is over then: an edit reminds nothing
	s.Remind("a", []string{items[1].ID, items[2].ID})
	s.Apply("a", Change{Edit: []ItemEdit{{ID: items[1].ID, Text: "two, again"}}}, due)
	if !slices.Equal(reminded, []string{"a: four, reworded", "a: two"}) {
		t.Errorf("%q", reminded)
	}
	s = open() // a restart keeps one's check: reminded once it runs out, once; three and five come due again later
	for _, at := range []int64{due + CheckWait - 1, due + CheckWait, due + CheckWait + 1} {
		if got := s.TakeDue(at); len(got) != 0 {
			t.Errorf("%d: %v", at-due, got)
		}
	}
	if got := s.TakeDue(due + day); !slices.Equal(reminded, []string{"a: four, reworded", "a: two", "a: one"}) || len(got["a"]) != 2 {
		t.Errorf("%q %v", reminded, got)
	}
}

// An item whose text an edit changes is as one just added: the list's newest, all else kept, a restart included. One
// reworded as its due is checked is new as of its due (its reminder tells of it: the web plays nothing). No other edit
// moves an item.
func TestReword(t *testing.T) {
	files, reminded := deskFiles(t, "a"), 0
	s := NewStore(files)
	s.Loc, s.OnRemind = tokyo, func(_ string, items []model.TodoItem) { reminded += len(items) }
	now := time.Date(2026, 11, 27, 12, 0, 0, 0, tokyo).UnixMilli()
	was, _, _ := s.Apply("a", Change{Add: []NewItem{{Text: "one", Agent: "w-one", URL: "https://github.com/o/r/pull/1", Note: "why", Topic: "release", Due: "2026-11-28"},
		{Text: "two", Due: "2026-11-28"}, {Text: "three"}}, Source: "toolu_01"}, now)
	one, two, due := was[0].ID, was[1].ID, *was[0].Due
	edit := func(at int64, ed ItemEdit) string {
		items, _, err := s.Apply("a", Change{Edit: []ItemEdit{ed}}, at)
		if err != nil {
			t.Fatal(err)
		}
		var got []string
		for _, it := range items {
			got = append(got, fmt.Sprintf("%s %d", it.Text, it.CreatedAt-now))
		}
		return strings.Join(got, ", ")
	}
	for _, ed := range []ItemEdit{{ID: one}, {ID: one, Text: " one\n"}, {ID: one, Note: "why"}, {ID: one, Topic: "release"}, {ID: one, Due: "2026-11-28"}} {
		if got := edit(now+1, ed); got != "one 0, two 0, three 0" {
			t.Errorf("%+v: %s", ed, got)
		}
	}
	if got := edit(now+2, ItemEdit{ID: one, Text: "one, now"}); got != "two 0, three 0, one, now 2" {
		t.Error(got)
	}
	want := was[0]
	want.Text, want.CreatedAt = "one, now", now+2
	if got := NewStore(files).Items("a")[2]; !reflect.DeepEqual(got, want) {
		t.Errorf("%+v", got)
	}
	s.TakeDue(due)
	if got := edit(due+9, ItemEdit{ID: two, Text: "two, now"}); got != fmt.Sprintf("three 0, one, now 2, two, now %d", due-now) || reminded != 1 {
		t.Errorf("%s, reminded %d", got, reminded)
	}
	if got := edit(due+10, ItemEdit{ID: two, Text: "two, again"}); got != fmt.Sprintf("three 0, one, now 2, two, again %d", due+10-now) || reminded != 1 {
		t.Errorf("%s, reminded %d", got, reminded)
	}
}

func TestText(t *testing.T) {
	due := time.Date(2026, 11, 28, 9, 0, 0, 0, tokyo).UnixMilli()
	items := []model.TodoItem{{ID: "a1b2c3", Text: "merge PR #108", Agent: new("w-foo"), URL: new("https://github.com/o/r/pull/108"), Due: &due,
		Note: new("the release waits on it"), Topic: new("release")}, {ID: "d4e5f6", Text: "run /login"}}
	want := "already gone (the user ticked them off or dismissed them): 0a0b0c\nthe user's to-do list (2):\n" +
		"- a1b2c3: merge PR #108 (agent w-foo, topic release, https://github.com/o/r/pull/108, due 2026-11-28 09:00)\n  note: the release waits on it\n- d4e5f6: run /login"
	if got := Text(items, []string{"0a0b0c"}, tokyo); got != want {
		t.Errorf("%q", got)
	}
	if got := Text(nil, nil, tokyo); got != "the user's to-do list is empty" {
		t.Errorf("%q", got)
	}
	if a, b := Line(items[0], true), Line(items[1], false); a != "merge PR #108 (id a1b2c3, w-foo, https://github.com/o/r/pull/108)" || b != "run /login" {
		t.Errorf("%q %q", a, b)
	}
	if ev := Event("todo_done", items[1], "toolu_01"); ev.Kind != "todo_done" || ev.Text != "run /login" || *ev.ToolUse != "toolu_01" || Event("k", items[1], "").ToolUse != nil {
		t.Errorf("%+v", ev)
	}
}
