package bridge

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

var tokyo = time.FixedZone("JST", 9*3600)

func TestNewTodo(t *testing.T) {
	now := time.Date(2026, 11, 27, 12, 0, 0, 0, tokyo).UnixMilli()
	ok := func(a todoAdd) todoEntry {
		t.Helper()
		e, err := newTodo(a, now, tokyo)
		if err != nil {
			t.Fatalf("%+v: %v", a, err)
		}
		return e
	}
	if e := ok(todoAdd{Text: "  merge\tPR #108\n\x1b[31m now  "}); e.Text != "merge PR #108 [31m now" || e.Agent != nil || e.URL != nil || e.Due != nil || e.CreatedAt != now {
		t.Errorf("%+v", e)
	}
	e := ok(todoAdd{Text: "x", Agent: " w-foo ", URL: "https://github.com/y011d4/herdr-yoicks/pull/108", Due: "2026-11-28"})
	if *e.Agent != "w-foo" || *e.URL != "https://github.com/y011d4/herdr-yoicks/pull/108" ||
		*e.Due != time.Date(2026, 11, 28, 9, 0, 0, 0, tokyo).UnixMilli() || e.Notified {
		t.Errorf("%+v", e)
	}
	if e := ok(todoAdd{Text: "x", URL: "http://127.0.0.1:8390/x", Due: "2026-11-27T18:30:00+09:00"}); *e.Due != time.Date(2026, 11, 27, 18, 30, 0, 0, tokyo).UnixMilli() {
		t.Errorf("%+v", e)
	}
	// already due: the chat that adds it tells the user, so no reminder
	if e := ok(todoAdd{Text: "x", Due: "2026-11-27"}); !e.Notified {
		t.Error("a due in the past is reminded")
	}
	for _, a := range []todoAdd{
		{Text: " \n "}, {Text: strings.Repeat("あ", todoMaxText+1)},
		{Text: "x", Agent: "W-Foo"}, {Text: "x", Agent: "w foo"},
		{Text: "x", URL: "javascript:alert(1)"}, {Text: "x", URL: "ftp://h/x"}, {Text: "x", URL: "https:///x"},
		{Text: "x", URL: "https://h/a b"}, {Text: "x", URL: "/relative"}, {Text: "x", URL: "https://h/" + strings.Repeat("a", todoMaxURL)},
		{Text: "x", Due: "tomorrow"}, {Text: "x", Due: "2026-13-01"}, {Text: "x", Due: "2026-11-28T09:00:00"},
	} {
		if _, err := newTodo(a, now, tokyo); err == nil {
			t.Errorf("%+v: no error", a)
		}
	}
	if _, err := newTodo(todoAdd{Text: strings.Repeat("あ", todoMaxText)}, now, tokyo); err != nil {
		t.Error(err)
	}
	// a note: on one line, none when blank, at most todoMaxNote characters
	if e := ok(todoAdd{Text: "x", Note: " why:\n  the\tdeploy waits "}); e.Note == nil || *e.Note != "why: the deploy waits" {
		t.Errorf("%+v", e)
	}
	if e := ok(todoAdd{Text: "x", Note: " \n "}); e.Note != nil {
		t.Errorf("%+v", e)
	}
	if _, err := newTodo(todoAdd{Text: "x", Note: strings.Repeat("あ", todoMaxNote+1)}, now, tokyo); err == nil || !strings.Contains(err.Error(), "note") {
		t.Error(err)
	}
}

func TestTodoStore(t *testing.T) {
	state := t.TempDir()
	now := time.Date(2026, 11, 27, 12, 0, 0, 0, tokyo).UnixMilli()
	changes := 0
	files := map[string]string{}
	for _, name := range []string{"a", "b"} { // each in its Desk, which is there
		def := deskDef(OrchestratorDef{Name: name}, state)
		os.MkdirAll(def.Desk, 0o700)
		files[name] = def.stateFile("todos.json")
	}
	open := func() *todoStore {
		s := newTodoStore(maps.Clone(files))
		s.loc, s.onChange = tokyo, func() { changes++ }
		return s
	}
	s := open()
	if items := s.Items("a"); items == nil || len(items) != 0 {
		t.Fatalf("%v", items)
	}
	items, gone, err := s.Apply("a", todoIn{Add: []todoAdd{{Text: "merge PR #108", Due: "2026-11-28"}, {Text: "run /login"}, {Text: "merge PR #108"}}}, now)
	if err != nil || gone != nil || len(items) != 2 || items[0].Text != "merge PR #108" || items[1].Text != "run /login" ||
		!todoIDRe.MatchString(items[0].ID) || items[0].ID == items[1].ID || changes != 1 {
		t.Fatalf("%v %v %v %d", items, gone, err, changes)
	}
	// the same text again: not added twice, nothing changed
	if again, _, _ := s.Apply("a", todoIn{Add: []todoAdd{{Text: "run /login"}}}, now); len(again) != 2 || changes != 1 {
		t.Errorf("%v %d", again, changes)
	}
	// an invalid item changes nothing, the done ones included
	if _, _, err := s.Apply("a", todoIn{Add: []todoAdd{{Text: ""}}, Done: []string{items[0].ID}}, now); err == nil || len(s.Items("a")) != 2 {
		t.Errorf("%v %v", err, s.Items("a"))
	}
	// saved 0600 in a 0700 dir; another Desk's list apart
	if st, err := os.Stat(files["a"]); err != nil || st.Mode().Perm() != 0o600 {
		t.Errorf("%v %v", st, err)
	}
	if st, err := os.Stat(filepath.Dir(files["a"])); err != nil || st.Mode().Perm() != 0o700 {
		t.Errorf("%v %v", st, err)
	}
	if len(s.Items("b")) != 0 {
		t.Error("b has a's items")
	}
	// a restart reads it back; the user ticks one off, the orchestrator's done for it is gone
	s = open()
	if !reflect.DeepEqual(s.Items("a"), items) {
		t.Fatalf("%v", s.Items("a"))
	}
	done := func(name, id string) bool {
		t.Helper()
		item, err := s.Done(name, id)
		if err != nil {
			t.Fatal(err)
		}
		return item != nil && item.ID == id
	}
	if !done("a", items[1].ID) || done("a", items[1].ID) || done("b", items[0].ID) || changes != 2 {
		t.Errorf("Done %d", changes)
	}
	left, gone, err := s.Apply("a", todoIn{Done: []string{items[1].ID}}, now)
	if err != nil || !slices.Equal(gone, []string{items[1].ID}) || len(left) != 1 || changes != 2 {
		t.Errorf("%v %v %v %d", left, gone, err, changes)
	}
	// the reminder goes out once, at its due, and stays sent across a restart
	due := *items[0].Due
	if got := s.TakeDue(due - 1); len(got) != 0 {
		t.Errorf("early: %v", got)
	}
	if got := s.TakeDue(due); len(got["a"]) != 1 || got["a"][0].ID != items[0].ID {
		t.Errorf("%v", got)
	}
	if got := open().TakeDue(due + 1); len(got) != 0 {
		t.Errorf("twice: %v", got)
	}
	// a full list takes no more
	var many []todoAdd
	for i := range todoMaxItems {
		many = append(many, todoAdd{Text: "item " + string(rune('a'+i))})
	}
	if _, _, err := s.Apply("b", todoIn{Add: many}, now); err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.Apply("b", todoIn{Add: []todoAdd{{Text: "one more"}}}, now); err == nil || len(s.Items("b")) != todoMaxItems {
		t.Errorf("%v %d", err, len(s.Items("b")))
	}
	// a list that can't be saved stays as it was: a restart would bring the old one back
	s.files["a"] = filepath.Join(files["a"], "x") // under a file: its dir can't be made
	before := s.Items("a")
	if _, _, err := s.Apply("a", todoIn{Add: []todoAdd{{Text: "lost"}}}, now); err == nil || !reflect.DeepEqual(s.Items("a"), before) {
		t.Errorf("%v %v", err, s.Items("a"))
	}
	if item, err := s.Done("a", before[0].ID); item != nil || err == nil || !reflect.DeepEqual(s.Items("a"), before) {
		t.Errorf("%v %v %v", item, err, s.Items("a"))
	}
	if changes != 3 {
		t.Errorf("%d changes", changes)
	}
	// a file that can't be parsed shows an empty list that takes no change: a write would replace it
	broken := files["a"]
	os.WriteFile(broken, []byte("{"), 0o600)
	s = open()
	if items, _, err := s.Apply("a", todoIn{Add: []todoAdd{{Text: "new"}}}, now); len(s.Items("a")) != 0 || err == nil || !strings.Contains(err.Error(), "fix or remove it") {
		t.Errorf("%v %v", items, err)
	}
	// a read or a done-only call names the file too, rather than "empty" or "already gone"
	for _, done := range [][]string{nil, {"0a0b0c"}} {
		if _, _, err := s.Apply("a", todoIn{Done: done}, now); err == nil || !strings.Contains(err.Error(), broken) {
			t.Errorf("done %v: %v", done, err)
		}
	}
	if item, err := s.Done("a", "0a0b0c"); item != nil || err == nil {
		t.Errorf("Done: %v %v", item, err)
	}
	if got, _ := os.ReadFile(broken); string(got) != "{" {
		t.Errorf("written over: %s", got)
	}
	if _, _, err := s.Apply("b", todoIn{Add: []todoAdd{{Text: "new"}}, Done: []string{s.Items("b")[0].ID}}, now); err != nil {
		t.Errorf("b: %v", err)
	}
}

// An item come due is checked once (TakeDue) until todoCheckWait is over, then the user is reminded
// of it as it reads, once, a restart meanwhile included; Remind does so at once for the ones still
// checked; the user's snooze ends a check unreminded, and an invalid edit changes nothing.
func TestTodoDueCheck(t *testing.T) {
	def := deskDef(OrchestratorDef{Name: "a"}, t.TempDir())
	os.MkdirAll(def.Desk, 0o700)
	var reminded []string
	open := func() *todoStore {
		s := newTodoStore(map[string]string{"a": def.stateFile("todos.json")})
		s.loc = tokyo
		s.onRemind = func(name string, items []TodoItem) {
			for _, it := range items {
				reminded = append(reminded, name+": "+it.Text)
			}
		}
		return s
	}
	s := open()
	now := time.Date(2026, 11, 27, 12, 0, 0, 0, tokyo).UnixMilli()
	items, _, err := s.Apply("a", todoIn{Add: []todoAdd{{Text: "one", Due: "2026-11-28"}, {Text: "two", Due: "2026-11-28"}, {Text: "three", Due: "2026-11-28"}}}, now)
	if err != nil {
		t.Fatal(err)
	}
	due, day := *items[0].Due, int64(86_400_000)
	if got := s.TakeDue(due - 1); len(got) != 0 {
		t.Errorf("early: %v", got)
	}
	if got := s.TakeDue(due); len(got["a"]) != 3 || got["a"][0].ID != items[0].ID {
		t.Errorf("%v", got)
	}
	if got := s.TakeDue(due + 1); len(got) != 0 || reminded != nil {
		t.Errorf("twice: %v %q", got, reminded)
	}
	for _, ed := range []todoEdit{{ID: items[0].ID, Text: strings.Repeat("あ", todoMaxText+1)}, {ID: items[0].ID, Due: "tomorrow"}} {
		if _, _, err := s.Apply("a", todoIn{Edit: []todoEdit{{ID: items[1].ID}, ed}}, due); err == nil || reminded != nil {
			t.Errorf("%+v: %v %q", ed, err, reminded)
		}
	}
	// the user snoozes three; two's Desk can't check it (stopped): reminded now, three not
	if _, err := s.Snooze("a", items[2].ID, due+day); err != nil {
		t.Fatal(err)
	}
	s.Remind("a", []string{items[1].ID, items[2].ID})
	if !slices.Equal(reminded, []string{"a: two"}) {
		t.Errorf("%q", reminded)
	}
	// a restart keeps one's check: reminded once it runs out, once; three comes due again at its snooze
	s = open()
	for _, at := range []int64{due + todoCheckWait - 1, due + todoCheckWait, due + todoCheckWait + 1} {
		if got := s.TakeDue(at); len(got) != 0 {
			t.Errorf("%d: %v", at-due, got)
		}
	}
	if !slices.Equal(reminded, []string{"a: two", "a: one"}) {
		t.Errorf("%q", reminded)
	}
	if got := s.TakeDue(due + day); len(got["a"]) != 1 || got["a"][0].ID != items[2].ID {
		t.Errorf("%v", got)
	}
}

// An item keeps the tool_use id of the call that added it (its source, never the orchestrator's to set) and its note; an
// edit gives it a note or a new one, and one without a note keeps the one it has.
func TestTodoSourceAndNote(t *testing.T) {
	state := t.TempDir()
	def := deskDef(OrchestratorDef{Name: "a"}, state)
	os.MkdirAll(def.Desk, 0o700)
	files := map[string]string{"a": def.stateFile("todos.json")}
	s := newTodoStore(maps.Clone(files))
	now := time.Now().UnixMilli()
	items, _, err := s.Apply("a", todoIn{Add: []todoAdd{{Text: "merge PR #1", Note: "the release waits on it"}, {Text: "run /login"}}, Source: "toolu_01"}, now)
	if err != nil || len(items) != 2 || *items[0].Source != "toolu_01" || *items[1].Source != "toolu_01" ||
		*items[0].Note != "the release waits on it" || items[1].Note != nil {
		t.Fatalf("%+v %v", items, err)
	}
	if more, _, _ := s.Apply("a", todoIn{Add: []todoAdd{{Text: "from before"}}}, now); more[2].Source != nil {
		t.Errorf("%+v", more[2])
	}
	edited, _, err := s.Apply("a", todoIn{Edit: []todoEdit{{ID: items[0].ID, Text: "merge PR #1 now"}, {ID: items[1].ID, Note: "  pick\nthe work account "}}, Source: "toolu_02"}, now)
	if err != nil || *edited[0].Note != "the release waits on it" || *edited[1].Note != "pick the work account" ||
		*edited[0].Source != "toolu_01" || *edited[1].Source != "toolu_01" {
		t.Fatalf("%+v %v", edited, err)
	}
	if _, _, err := s.Apply("a", todoIn{Edit: []todoEdit{{ID: items[0].ID, Note: strings.Repeat("x", todoMaxNote+1)}}}, now); err == nil {
		t.Error("a long note edited in")
	}
	// saved: a restart reads them back
	if got := newTodoStore(maps.Clone(files)).Items("a"); !reflect.DeepEqual(got, s.Items("a")) {
		t.Errorf("%+v", got)
	}
}

func TestTodoText(t *testing.T) {
	due := time.Date(2026, 11, 28, 9, 0, 0, 0, tokyo).UnixMilli()
	items := []TodoItem{{ID: "a1b2c3", Text: "merge PR #108", Agent: new("w-foo"), URL: new("https://github.com/o/r/pull/108"), Due: &due, Note: new("the release waits on it")}, {ID: "d4e5f6", Text: "run /login"}}
	want := "already gone (the user ticked them off or dismissed them): 0a0b0c\nthe user's to-do list (2):\n" +
		"- a1b2c3: merge PR #108 (agent w-foo, https://github.com/o/r/pull/108, due 2026-11-28 09:00)\n  note: the release waits on it\n- d4e5f6: run /login"
	if got := todoText(items, []string{"0a0b0c"}, tokyo); got != want {
		t.Errorf("%q", got)
	}
	if got := todoText(nil, nil, tokyo); got != "the user's to-do list is empty" {
		t.Errorf("%q", got)
	}
}

// Through the bridge: the orchestrator's tool writes its Desk's list, the state shows it, the
// user ticks an item off, and an item come due is reminded once (WS, the PC).
func TestHeadlessTodo(t *testing.T) {
	state := t.TempDir()
	b := startHeadless(t, state, nil, nil)
	b.start(t)
	b.waitStatus(t, "idle")
	cs, err := mcpClient(t, b.srv.headless["h1"].mcpURL, bearer(b.srv.headless["h1"]))
	if err != nil {
		t.Fatal(err)
	}
	call := func(args map[string]any) (string, bool) {
		t.Helper()
		res, err := cs.CallTool(context.Background(), &mcp.CallToolParams{Name: "todo", Arguments: args, Meta: mcp.Meta{"claudecode/toolUseId": "toolu_add"}})
		if err != nil {
			t.Fatal(err)
		}
		return res.Content[0].(*mcp.TextContent).Text, res.IsError
	}
	due := time.Now().Add(time.Hour).Format(time.RFC3339)
	text, isErr := call(map[string]any{"add": []any{
		map[string]any{"text": "merge PR #108", "url": "https://github.com/o/r/pull/108", "agent": "w-foo", "note": "the release waits on it"},
		map[string]any{"text": "delete ~/backup.tgz", "due": due},
		map[string]any{"text": "rotate the key", "due": due}}})
	ids := regexp.MustCompile(`(?m)^- ([0-9a-f]{6}): `).FindAllStringSubmatch(text, -1)
	if isErr || len(ids) != 3 || !strings.Contains(text, "agent w-foo, https://github.com/o/r/pull/108") {
		t.Fatalf("%v %q", isErr, text)
	}
	if text, isErr := call(map[string]any{"add": []any{map[string]any{"text": "x", "url": "javascript:alert(1)"}}}); !isErr || !strings.Contains(text, "url") {
		t.Errorf("%v %q", isErr, text)
	}
	v := b.waitFor(t, "the items", func(v OrchestratorView) bool { return len(v.Todos) == 3 })
	if v.Todos[0].ID != ids[0][1] || v.Todos[0].Agent == nil || *v.Todos[0].Agent != "w-foo" || v.Todos[1].Due == nil ||
		v.Todos[0].Note == nil || *v.Todos[0].Note != "the release waits on it" || v.Todos[1].Note != nil ||
		v.Todos[0].Source == nil || *v.Todos[0].Source != "toolu_add" {
		t.Errorf("%+v", v.Todos)
	}
	if !strings.Contains(text, "\n  note: the release waits on it\n") {
		t.Errorf("%q", text)
	}

	// the user ticks the first off; again, or another Desk's, is a 404
	path := "/api/orchestrators/h1/todos/" + ids[0][1]
	if status, body, _ := b.do(t, "DELETE", path, b.token, nil); status != 200 || body != `{"ok":true}` {
		t.Errorf("%d %s", status, body)
	}
	for _, p := range []string{path, "/api/orchestrators/nope/todos/" + ids[1][1]} {
		if status, _, _ := b.do(t, "DELETE", p, b.token, nil); status != 404 {
			t.Errorf("%s: %d", p, status)
		}
	}
	if text, _ := call(map[string]any{"done": []any{ids[0][1]}}); !strings.HasPrefix(text, "already gone (the user ticked them off or dismissed them): "+ids[0][1]+"\n") {
		t.Errorf("%q", text)
	}

	// come due: its Desk checks them first; left as they are, the user is reminded of them once that
	// check runs out, in one alert, to the clients and the PC
	c, _, err := b.dial(t, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer c.CloseNow()
	readUntil(t, c, "state") // registered: Dial returns before the server adds the client
	at := time.Now().Add(2 * time.Hour).UnixMilli()
	b.srv.remindTodos(at)
	b.wokenLines(t, "[yoicks] to-do due: ", 2)
	b.srv.remindTodos(at + todoCheckWait)
	b.srv.remindTodos(at + todoCheckWait)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for {
		_, data, err := c.Read(ctx)
		if err != nil {
			t.Fatal("no todo alert:", err)
		}
		var m WsOrchestratorAlertMessage
		if json.Unmarshal(data, &m) == nil && m.Type == "orchestrator_alert" && m.Kind == "todo" {
			if m.Name != "h1" || m.Message != "2 items: delete ~/backup.tgz · rotate the key" {
				t.Errorf("%+v", m)
			}
			break
		}
	}
	b.srv.bg.Wait()
	var shown []string
	for _, n := range b.world.Notifications() {
		if n["title"] == "H1: todo" {
			shown = append(shown, n["body"].(string))
		}
	}
	if !slices.Equal(shown, []string{"2 items: delete ~/backup.tgz · rotate the key"}) {
		t.Errorf("%v", shown)
	}

	// Stop and a restart of the bridge keep the list
	b.post(t, "stop", "")
	b = startHeadless(t, state, nil, nil)
	if v := b.view(t); len(v.Todos) != 2 || v.Todos[0].ID != ids[1][1] {
		t.Errorf("%+v", v.Todos)
	}
}

// The user ticking items off or dismissing them wakes the Desk: those within wakeCoalesce in one
// message, one line each, a dismissed one's its own (no next step follows it); while it is stopped,
// never (not at its next start either). The orchestrator's own done wakes nothing of this
// kind; a dismiss that isn't 1 removes nothing.
func TestHeadlessTodoTickWake(t *testing.T) {
	b := startHeadless(t, t.TempDir(), nil, nil)
	b.start(t)
	b.waitStatus(t, "idle")
	items, _, err := b.srv.todos.Apply(b.name, todoIn{Add: []todoAdd{
		{Text: "add the ui-change label to #157", Agent: "w-vrt", URL: "https://github.com/o/r/pull/157"},
		{Text: "run /login"}, {Text: "while stopped"}, {Text: "after the start"}, {Text: "done by the orchestrator"},
		{Text: "merge #158", Agent: "w-vrt", URL: "https://github.com/o/r/pull/158"},
	}}, nowMs())
	if err != nil {
		t.Fatal(err)
	}
	del := func(i int, query string, want int) {
		t.Helper()
		if status, body, _ := b.do(t, "DELETE", "/api/orchestrators/"+b.name+"/todos/"+items[i].ID+query, b.token, nil); status != want {
			t.Fatalf("%s: %d %s", query, status, body)
		}
	}
	tick := func(i int) { t.Helper(); del(i, "", 200) }
	const prefix, dismissed = "[yoicks] to-do done by the user: ", "[yoicks] to-do dismissed by the user: "
	// the messages written to the child that carry such a line
	tickMessages := func() []string {
		_, stdin := b.runs(t)
		var out []string
		for _, l := range stdin {
			var m struct{ Message struct{ Content string } }
			json.Unmarshal([]byte(l), &m)
			if strings.Contains(m.Message.Content, "[yoicks] to-do ") {
				out = append(out, m.Message.Content)
			}
		}
		return out
	}
	waitTicks := func(n int) []string {
		t.Helper()
		var got []string
		waitUntil(t, 10*time.Second, "the tick wake-ups", func() bool {
			b.clock.Advance(wakeCoalesce)
			got = tickMessages()
			return len(got) >= n
		})
		return got
	}

	for _, q := range []string{"?dismiss=yes", "?dismiss=", "?dismiss", "?dismiss=1&dismiss=1", "?dismiss=1;x=1", "?dismiss=%zz"} {
		del(5, q, 400)
	}
	tick(0)
	del(5, "?dismiss=1", 200)
	tick(1)
	want := prefix + "add the ui-change label to #157 (w-vrt, https://github.com/o/r/pull/157)\n" +
		dismissed + "merge #158 (w-vrt, https://github.com/o/r/pull/158)\n" + prefix + "run /login"
	if got := waitTicks(1); !slices.Equal(got, []string{want}) {
		t.Errorf("%q", got)
	}
	if _, _, err := b.srv.todos.Apply(b.name, todoIn{Done: []string{items[4].ID}}, nowMs()); err != nil {
		t.Fatal(err)
	}

	b.post(t, "stop", "")
	b.waitStatus(t, "stopped")
	tick(2)
	b.start(t)
	b.waitStatus(t, "idle")
	tick(3)
	if got := waitTicks(2); len(got) != 2 || got[1] != prefix+"after the start" {
		t.Errorf("%q", got)
	}
	b.clock.Advance(wakeCoalesce + time.Second)
	if got := tickMessages(); len(got) != 2 {
		t.Errorf("%q", got)
	}
}

// The user snoozing an item: its due moves there (the web shows it under Later until then), it is
// reminded once again then, and its Desk isn't woken. A due that isn't a whole ms ahead and within
// a year is a 400 that changes nothing; an item that isn't there, a 404.
func TestHeadlessTodoSnooze(t *testing.T) {
	b := startHeadless(t, t.TempDir(), nil, nil)
	b.start(t)
	b.waitStatus(t, "idle")
	now := nowMs()
	// come due already: reminded (or told in the chat that added it)
	items, _, err := b.srv.todos.Apply(b.name, todoIn{Add: []todoAdd{{Text: "rotate the key", Due: time.UnixMilli(now - 60_000).Format(time.RFC3339)}}}, now)
	if err != nil {
		t.Fatal(err)
	}
	path := "/api/orchestrators/" + b.name + "/todos/" + items[0].ID
	patch := func(p, body string) int {
		t.Helper()
		status, _, _ := b.do(t, "PATCH", p, b.token, []byte(body))
		return status
	}
	for _, body := range []string{`{}`, `{"due":"tomorrow"}`, `{"due":null}`, `{"due":` + strconv.FormatInt(now-1000, 10) + `}`,
		`{"due":` + strconv.FormatInt(now+3_600_000, 10) + `.5}`, `{"due":` + strconv.FormatInt(now+400*86_400_000, 10) + `}`, `{"due":1e300}`} {
		if status := patch(path, body); status != 400 {
			t.Errorf("%s: %d", body, status)
		}
	}
	due := now + 3_600_000
	if status := patch("/api/orchestrators/"+b.name+"/todos/ffffff", `{"due":`+strconv.FormatInt(due, 10)+`}`); status != 404 {
		t.Errorf("unknown: %d", status)
	}
	if status := patch(path, `{"due":`+strconv.FormatInt(due, 10)+`}`); status != 200 {
		t.Fatalf("%d", status)
	}
	b.waitFor(t, "the new due", func(v OrchestratorView) bool {
		return len(v.Todos) == 1 && v.Todos[0].Due != nil && *v.Todos[0].Due == due
	})
	// the snooze wakes nothing; the minute tick, before, at and after its new time: it comes due at it,
	// checked by its Desk first, and the reminder goes out once that check runs out, once
	b.clock.Advance(wakeCoalesce + time.Second)
	if _, stdin := b.runs(t); slices.ContainsFunc(stdin, func(l string) bool { return strings.Contains(l, "rotate the key") }) {
		t.Errorf("woken: %q", stdin)
	}
	reminded := func() (bodies []string) {
		b.srv.bg.Wait()
		for _, n := range b.world.Notifications() {
			if strings.HasSuffix(n["title"].(string), ": todo") {
				bodies = append(bodies, n["body"].(string))
			}
		}
		return bodies
	}
	for _, c := range []struct {
		at   int64
		want int
	}{{due - 1, 0}, {due, 0}, {due + todoCheckWait, 1}, {due + todoCheckWait + 60_000, 1}} {
		b.srv.remindTodos(c.at)
		if got := reminded(); len(got) != c.want || c.want == 1 && got[0] != "rotate the key" {
			t.Errorf("at due%+d ms: %v", c.at-due, got)
		}
	}
	if got := b.wokenLines(t, "[yoicks] to-do due: ", 1); !slices.Equal(got, []string{"[yoicks] to-do due: rotate the key (id " + items[0].ID + ")"}) {
		t.Errorf("%q", got)
	}
}

// wokenLines is the lines of the messages written to the child that start with prefix, the clock moved
// on past each wake-up's coalescing until there are n.
func (b *hlBridge) wokenLines(t *testing.T, prefix string, n int) []string {
	t.Helper()
	var got []string
	waitUntil(t, 10*time.Second, fmt.Sprintf("%d %q line(s)", n, prefix), func() bool {
		b.clock.Advance(wakeCoalesce)
		_, stdin := b.runs(t)
		got = nil
		for _, l := range stdin {
			var m struct{ Message struct{ Content string } }
			json.Unmarshal([]byte(l), &m)
			for line := range strings.SplitSeq(m.Message.Content, "\n") {
				if strings.HasPrefix(line, prefix) {
					got = append(got, line)
				}
			}
		}
		return len(got) >= n
	})
	return got
}

// An item come due is checked before the user is reminded of it, once per due. A PR's merged or closed
// takes it off unreminded and tells the Desk. Any other wakes the Desk ([yoicks] to-do due), whose
// edit has the user reminded of it as it then reads (its id alone: as it was; a later due: not now,
// checked again then), whose done reminds of nothing, and whose silence has the user reminded of it as
// it was once todoCheckWait is over. gh failing, a PR's item is checked as an open one's; a stopped
// Desk's are reminded at once.
func TestHeadlessTodoDue(t *testing.T) {
	b := startHeadless(t, t.TempDir(), nil, nil)
	b.start(t)
	b.waitStatus(t, "idle")
	const pr1, pr2, pr3, pr4 = "https://github.com/o/r/pull/1", "https://github.com/o/r/pull/2", "https://github.com/o/r/pull/3", "https://github.com/o/r/pull/4"
	var asked [][]string
	b.srv.prStates = func(_ context.Context, urls []string) (map[string]prInfo, error) {
		asked = append(asked, urls)
		return map[string]prInfo{pr1: {State: "MERGED"}, pr2: {State: "CLOSED"}, pr3: {State: "OPEN"}}, nil
	}
	reminded := func() (bodies []string) {
		b.srv.bg.Wait()
		for _, n := range b.world.Notifications() {
			if n["title"] == "H1: todo" {
				bodies = append(bodies, n["body"].(string))
			}
		}
		return bodies
	}
	cs, err := mcpClient(t, b.srv.headless[b.name].mcpURL, bearer(b.srv.headless[b.name]))
	if err != nil {
		t.Fatal(err)
	}
	call := func(args map[string]any) (string, bool) {
		t.Helper()
		res, err := cs.CallTool(context.Background(), &mcp.CallToolParams{Name: "todo", Arguments: args})
		if err != nil {
			t.Fatal(err)
		}
		return res.Content[0].(*mcp.TextContent).Text, res.IsError
	}
	due := time.Now().Add(time.Hour).Format(time.RFC3339)
	items, _, err := b.srv.todos.Apply(b.name, todoIn{Add: []todoAdd{
		{Text: "merge #1", Agent: "w-one", URL: pr1, Due: due}, {Text: "merge #2", URL: pr2 + "/files", Due: due},
		{Text: "merge #3", URL: pr3, Due: due}, {Text: "rotate the key", Due: due}, {Text: "delete ~/backup.tgz", Due: due},
		{Text: "reply to the review", Due: due}, {Text: "renew the cert", Due: due}, {Text: "not due"},
	}}, nowMs())
	if err != nil {
		t.Fatal(err)
	}
	at := *items[0].Due
	b.srv.remindTodos(at)
	b.srv.remindTodos(at) // once per due
	b.srv.bg.Wait()
	if len(asked) != 1 || !slices.Equal(asked[0], []string{pr1, pr2, pr3}) {
		t.Errorf("asked %q", asked)
	}
	want := []string{
		"[yoicks] to-do taken off, its PR was merged: merge #1 (w-one, " + pr1 + ")",
		"[yoicks] to-do taken off, its PR was closed unmerged: merge #2 (" + pr2 + "/files)",
		"[yoicks] to-do due: merge #3 (id " + items[2].ID + ", " + pr3 + ")",
		"[yoicks] to-do due: rotate the key (id " + items[3].ID + ")",
		"[yoicks] to-do due: delete ~/backup.tgz (id " + items[4].ID + ")",
		"[yoicks] to-do due: reply to the review (id " + items[5].ID + ")",
		"[yoicks] to-do due: renew the cert (id " + items[6].ID + ")",
	}
	if got := b.wokenLines(t, "[yoicks] to-do ", len(want)); !slices.Equal(got, want) {
		t.Errorf("%q", got)
	}
	if v := b.view(t); len(v.Todos) != 6 || v.Todos[0].ID != items[2].ID {
		t.Errorf("%+v", v.Todos)
	}
	if got := reminded(); got != nil {
		t.Errorf("reminded before the Desk's check: %q", got)
	}

	// the Desk's check: #3 as it is, the key reworded, the backup put off a day, the review done; the
	// user is reminded of the first two, as they now read, at once
	later := time.UnixMilli(at + 86_400_000).Format(time.RFC3339)
	if text, isErr := call(map[string]any{"edit": []any{map[string]any{"id": "ffffff"}, map[string]any{"id": items[2].ID, "due": time.Now().Add(-time.Minute).Format(time.RFC3339)}}}); !isErr || !strings.Contains(text, "a later time") {
		t.Errorf("a due gone by: %v %q", isErr, text)
	}
	text, isErr := call(map[string]any{"edit": []any{map[string]any{"id": "ffffff"}, map[string]any{"id": items[2].ID},
		map[string]any{"id": items[3].ID, "text": "rotate the API key"}, map[string]any{"id": items[4].ID, "due": later}},
		"done": []any{items[5].ID}})
	if isErr || !strings.HasPrefix(text, "already gone (the user ticked them off or dismissed them): ffffff\n") || !strings.Contains(text, items[3].ID+": rotate the API key (due ") {
		t.Errorf("%v %q", isErr, text)
	}
	if got := reminded(); !slices.Equal(got, []string{"2 items: merge #3 · rotate the API key"}) {
		t.Errorf("%q", got)
	}
	// an edit of an item no longer checked reminds of nothing; the one left alone, as it was, once its
	// check runs out
	call(map[string]any{"edit": []any{map[string]any{"id": items[2].ID, "text": "merge #3 now"}}})
	for _, ms := range []int64{at + todoCheckWait - 1, at + todoCheckWait, at + todoCheckWait + 60_000} {
		b.srv.remindTodos(ms)
	}
	if got := reminded(); !slices.Equal(got, []string{"2 items: merge #3 · rotate the API key", "renew the cert"}) {
		t.Errorf("%q", got)
	}

	// at the backup's later due, gh failing: it and a PR's item come due then are checked
	b.srv.prStates = func(context.Context, []string) (map[string]prInfo, error) { return nil, errors.New("gh is not logged in") }
	pr, _, err := b.srv.todos.Apply(b.name, todoIn{Add: []todoAdd{{Text: "merge #4", URL: pr4, Due: later}}}, nowMs())
	if err != nil {
		t.Fatal(err)
	}
	b.srv.remindTodos(at + 86_400_000)
	if got := b.wokenLines(t, "[yoicks] to-do due: ", 7); !slices.Equal(got[5:], []string{
		"[yoicks] to-do due: delete ~/backup.tgz (id " + items[4].ID + ")", "[yoicks] to-do due: merge #4 (id " + pr[len(pr)-1].ID + ", " + pr4 + ")"}) {
		t.Errorf("%q", got)
	}

	// a stopped Desk checks nothing: the user is reminded at once, of a merged PR's item too, which
	// stays (no one would be told it went), gh unasked
	b.post(t, "stop", "")
	b.waitStatus(t, "stopped")
	asked = nil
	b.srv.prStates = func(_ context.Context, urls []string) (map[string]prInfo, error) {
		asked = append(asked, urls)
		return map[string]prInfo{pr1: {State: "MERGED"}}, nil
	}
	if _, _, err := b.srv.todos.Apply(b.name, todoIn{Add: []todoAdd{{Text: "while stopped", Due: later}, {Text: "deploy #1", URL: pr1, Due: later}}}, nowMs()); err != nil {
		t.Fatal(err)
	}
	b.srv.remindTodos(at + 86_400_000 + 60_000)
	if got := reminded(); len(got) != 3 || got[2] != "2 items: while stopped · deploy #1" || asked != nil {
		t.Errorf("%q, asked %q", got, asked)
	}
	if v := b.view(t); !slices.ContainsFunc(v.Todos, func(it TodoItem) bool { return it.Text == "deploy #1" }) {
		t.Errorf("%+v", v.Todos)
	}
}
