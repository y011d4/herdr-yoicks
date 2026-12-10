package bridge

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/internal/todo"
)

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
	v := b.waitFor(t, "the items", func(v model.OrchestratorView) bool { return len(v.Todos) == 3 })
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
	b.srv.remindTodos(at + todo.CheckWait)
	b.srv.remindTodos(at + todo.CheckWait)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for {
		_, data, err := c.Read(ctx)
		if err != nil {
			t.Fatal("no todo alert:", err)
		}
		var m model.WsOrchestratorAlertMessage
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
	items, _, err := b.srv.todos.Apply(b.name, todo.Change{Add: []todo.NewItem{
		{Text: "add the ui-change label to #157", Agent: "w-vrt", URL: "https://github.com/o/r/pull/157"},
		{Text: "run /login"}, {Text: "while stopped"}, {Text: "after the start"}, {Text: "done by the orchestrator"},
		{Text: "merge #158", Agent: "w-vrt", URL: "https://github.com/o/r/pull/158"},
	}}, model.NowMs())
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
	if _, _, err := b.srv.todos.Apply(b.name, todo.Change{Done: []string{items[4].ID}}, model.NowMs()); err != nil {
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
	now := model.NowMs()
	// come due already: reminded (or told in the chat that added it)
	items, _, err := b.srv.todos.Apply(b.name, todo.Change{Add: []todo.NewItem{{Text: "rotate the key", Due: time.UnixMilli(now - 60_000).Format(time.RFC3339)}}}, now)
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
	b.waitFor(t, "the new due", func(v model.OrchestratorView) bool {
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
	}{{due - 1, 0}, {due, 0}, {due + todo.CheckWait, 1}, {due + todo.CheckWait + 60_000, 1}} {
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

// An item come due is checked before the user is reminded of it, once per due (internal/todo's TakeDue): a PR's merged
// or closed takes it off unreminded and tells the Desk; any other wakes the Desk ([yoicks] to-do due), and the user is
// reminded of those it left as they were once todo.CheckWait is over. gh failing, a PR's item is checked as an open
// one's; a stopped Desk's are reminded at once.
func TestHeadlessTodoDue(t *testing.T) {
	b := startHeadless(t, t.TempDir(), nil, nil)
	b.start(t)
	b.waitStatus(t, "idle")
	const pr1, pr2, pr3, pr4 = "https://github.com/o/r/pull/1", "https://github.com/o/r/pull/2", "https://github.com/o/r/pull/3", "https://github.com/o/r/pull/4"
	var asked [][]string
	b.srv.prStates = func(_ context.Context, urls []string) (map[string]todo.PRInfo, error) {
		asked = append(asked, urls)
		return map[string]todo.PRInfo{pr1: {State: "MERGED"}, pr2: {State: "CLOSED"}, pr3: {State: "OPEN"}}, nil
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
	due := time.Now().Add(time.Hour).Format(time.RFC3339)
	items, _, err := b.srv.todos.Apply(b.name, todo.Change{Add: []todo.NewItem{{Text: "merge #1", Agent: "w-one", URL: pr1, Due: due},
		{Text: "merge #2", URL: pr2 + "/files", Due: due}, {Text: "merge #3", URL: pr3, Due: due}, {Text: "rotate the key", Due: due}, {Text: "not due"}}}, model.NowMs())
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
	}
	if got := b.wokenLines(t, "[yoicks] to-do ", len(want)); !slices.Equal(got, want) {
		t.Errorf("%q", got)
	}
	if v := b.view(t); len(v.Todos) != 3 || v.Todos[0].ID != items[2].ID || reminded() != nil {
		t.Errorf("%+v, reminded %q before the Desk's check", v.Todos, reminded())
	}
	b.srv.remindTodos(at + todo.CheckWait) // the Desk left them as they were
	if got := reminded(); !slices.Equal(got, []string{"2 items: merge #3 · rotate the key"}) {
		t.Errorf("%q", got)
	}

	later := time.UnixMilli(at + 86_400_000).Format(time.RFC3339)
	b.srv.prStates = func(context.Context, []string) (map[string]todo.PRInfo, error) {
		return nil, errors.New("gh is not logged in")
	}
	pr, _, err := b.srv.todos.Apply(b.name, todo.Change{Add: []todo.NewItem{{Text: "merge #4", URL: pr4, Due: later}}}, model.NowMs())
	if err != nil {
		t.Fatal(err)
	}
	b.srv.remindTodos(at + 86_400_000)
	if got := b.wokenLines(t, "[yoicks] to-do due: ", 3); !slices.Equal(got[2:], []string{"[yoicks] to-do due: merge #4 (id " + pr[len(pr)-1].ID + ", " + pr4 + ")"}) {
		t.Errorf("%q", got)
	}

	// a stopped Desk checks nothing: the user is reminded at once, of a merged PR's item too, which stays (no one would be
	// told it went), gh unasked
	b.post(t, "stop", "")
	b.waitStatus(t, "stopped")
	asked = nil
	b.srv.prStates = func(_ context.Context, urls []string) (map[string]todo.PRInfo, error) {
		asked = append(asked, urls)
		return map[string]todo.PRInfo{pr1: {State: "MERGED"}}, nil
	}
	if _, _, err := b.srv.todos.Apply(b.name, todo.Change{Add: []todo.NewItem{{Text: "while stopped", Due: later}, {Text: "deploy #1", URL: pr1, Due: later}}}, model.NowMs()); err != nil {
		t.Fatal(err)
	}
	b.srv.remindTodos(at + 86_400_000 + 60_000)
	if got := reminded(); len(got) != 2 || got[1] != "2 items: while stopped · deploy #1" || asked != nil {
		t.Errorf("%q, asked %q", got, asked)
	}
	if v := b.view(t); !slices.ContainsFunc(v.Todos, func(it model.TodoItem) bool { return it.Text == "deploy #1" }) {
		t.Errorf("%+v", v.Todos)
	}
}
