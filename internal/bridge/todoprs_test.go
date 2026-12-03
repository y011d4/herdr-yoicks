package bridge

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func TestPRURL(t *testing.T) {
	for link, want := range map[string]string{
		"https://github.com/o/r/pull/138":                       "https://github.com/o/r/pull/138",
		"https://github.com/o/r.js/pull/7/files":                "https://github.com/o/r.js/pull/7",
		"https://github.com/o/r/pull/7#issuecomment-1":          "https://github.com/o/r/pull/7",
		"https://github.com/o/r/pull/7?w=1":                     "https://github.com/o/r/pull/7",
		"https://github.com/o/r/pull/7x":                        "",
		"https://github.com/o/r/pull/0":                         "",
		"https://github.com/o/r/issues/7":                       "",
		"http://github.com/o/r/pull/7":                          "",
		"https://github.com.evil/o/r/pull/7":                    "",
		"https://gist.github.com/o/r/pull/7":                    "",
		"https://github.com/o/r/pull/7\"){x}":                   "",
		"https://github.com/o/r\"/pull/7":                       "",
		"https://github.com/o/r/pull/12345678901":               "",
		"https://example.com/?u=https://github.com/o/r/pull/7":  "",
		"https://github.com/side-Org/repo_dev.x/pull/3/commits": "https://github.com/side-Org/repo_dev.x/pull/3",
	} {
		if got := prURL(link); got != want {
			t.Errorf("%q: %q, want %q", link, got, want)
		}
	}
}

func TestPRArgsAndStates(t *testing.T) {
	urls := []string{"https://github.com/o/r/pull/1", "https://github.com/o/r/pull/2", "https://github.com/o/r/pull/3", "https://github.com/o/r/pull/4"}
	args := prArgs(urls[:2])
	const pr = "{ ... on PullRequest { state isDraft reviewDecision mergeable commits(last: 1) { nodes { commit { statusCheckRollup { state } } } } } }"
	want := []string{"api", "graphql", "-f", "u0=https://github.com/o/r/pull/1", "-f", "u1=https://github.com/o/r/pull/2", "-f",
		"query=query($u0: URI!, $u1: URI!) { p0: resource(url: $u0) " + pr + " p1: resource(url: $u1) " + pr + " }"}
	if !slices.Equal(args, want) {
		t.Errorf("%q", args)
	}
	// GitHub's answer (as seen 2026-12-03): a merged PR (its failing CI and conflicts don't count), none, an issue, an open
	// one ready to merge as far as is known (checks pending, mergeable unknown), one that isn't (all four reasons)
	urls = append(urls, "https://github.com/o/r/pull/5")
	head := func(ci string) string { return `"commits":{"nodes":[{"commit":{"statusCheckRollup":` + ci + `}}]}` }
	states, err := prStates(urls, []byte(`{"data":{"p0":{"state":"MERGED","isDraft":false,"reviewDecision":null,"mergeable":"CONFLICTING",`+head(`{"state":"FAILURE"}`)+`},`+
		`"p1":null,"p2":{},"p3":{"state":"OPEN","isDraft":false,"reviewDecision":"REVIEW_REQUIRED","mergeable":"UNKNOWN",`+head(`{"state":"PENDING"}`)+`},`+
		`"p4":{"state":"OPEN","isDraft":true,"reviewDecision":"CHANGES_REQUESTED","mergeable":"CONFLICTING",`+head(`{"state":"ERROR"}`)+`}}}`))
	want4 := []string{"draft", "changes requested", "conflicts", "CI failing"}
	if err != nil || len(states) != 5 || states[urls[0]].State != "MERGED" || states[urls[0]].NotReady != nil || states[urls[1]].State != "" ||
		states[urls[2]].State != "" || states[urls[3]].State != "OPEN" || states[urls[3]].NotReady != nil ||
		states[urls[4]].State != "OPEN" || !slices.Equal(states[urls[4]].NotReady, want4) {
		t.Errorf("%+v %v", states, err)
	}
	// no checks at all (null), CI failing alone
	if states, err := prStates(urls[:1], []byte(`{"data":{"p0":{"state":"OPEN",`+head(`null`)+`}}}`)); err != nil || states[urls[0]].NotReady != nil {
		t.Errorf("no checks: %+v %v", states, err)
	}
	if states, err := prStates(urls[:1], []byte(`{"data":{"p0":{"state":"OPEN",`+head(`{"state":"FAILURE"}`)+`}}}`)); err != nil ||
		!slices.Equal(states[urls[0]].NotReady, []string{"CI failing"}) {
		t.Errorf("CI failing: %+v %v", states, err)
	}
	for _, out := range []string{"", "{}", `{"errors":[{"type":"RATE_LIMITED"}]}`, "nope"} {
		if _, err := prStates(urls, []byte(out)); err == nil {
			t.Errorf("%q: no error", out)
		}
	}
}

// todo-prs reads a Desk's list as the bridge keeps it and prints its PRs that aren't open, all looked up
// at once; nothing is asked without a PR; another Desk's name, an unreadable list and gh's failure are errors.
func TestTodoPRLines(t *testing.T) {
	data := t.TempDir()
	desks := []OrchestratorDef{deskDef(OrchestratorDef{Name: "personal"}, data), deskDef(OrchestratorDef{Name: "side"}, data)}
	for _, h := range desks {
		os.MkdirAll(filepath.Join(h.Desk, "state"), 0o700)
	}
	const merged, closed, unread, open = "https://github.com/o/r/pull/1", "https://github.com/o/r/pull/2", "https://github.com/o/r/pull/3", "https://github.com/o/r/pull/4"
	todos := newTodoStore(map[string]string{"personal": desks[0].stateFile("todos.json")})
	items, _, err := todos.Apply("personal", todoIn{Add: []todoAdd{{Text: "merge #1", URL: merged + "/files", Agent: "w-one"}, {Text: "merge #2", URL: closed},
		{Text: "merge #3", URL: unread}, {Text: "merge #4", URL: open}, {Text: "read the docs", URL: "https://example.com/"}, {Text: "run /login"},
		{Text: "deploy after #1", URL: merged}}}, nowMs())
	if err != nil {
		t.Fatal(err)
	}
	var asked [][]string
	ask := func(_ context.Context, urls []string) (map[string]prInfo, error) {
		asked = append(asked, urls)
		return map[string]prInfo{merged: {State: "MERGED"}, closed: {State: "CLOSED"}, unread: {}, open: {State: "OPEN", NotReady: []string{"CI failing"}}}, nil
	}
	lines, err := todoPRLines("personal", desks, ask)
	want := []string{"MERGED " + merged + " (to-do " + items[0].ID + ", worker w-one)", "CLOSED " + closed + " (to-do " + items[1].ID + ")",
		"UNREADABLE " + unread + " (to-do " + items[2].ID + ")", "MERGED " + merged + " (to-do " + items[6].ID + ")"}
	if err != nil || !slices.Equal(lines, want) || len(asked) != 1 || !slices.Equal(asked[0], []string{merged, closed, unread, open}) {
		t.Errorf("%q %v, asked %q", lines, err, asked)
	}
	// a list with no PR (side's: none at all) asks nothing
	if lines, err := todoPRLines("side", desks, ask); err != nil || lines != nil || len(asked) != 1 {
		t.Errorf("no PR: %q %v, asked %d", lines, err, len(asked))
	}
	if _, err := todoPRLines("work", desks, ask); err == nil || err.Error() != "no Desk named work (no desk.json in its desks/ dir)" {
		t.Errorf("a Desk not configured: %v", err)
	}
	if _, err := todoPRLines("personal", desks, func(context.Context, []string) (map[string]prInfo, error) {
		return nil, errors.New("gh is not logged in")
	}); err == nil || err.Error() != "gh is not logged in" {
		t.Errorf("gh failing: %v", err)
	}
	os.WriteFile(desks[1].stateFile("todos.json"), []byte(`[{"id":`), 0o600)
	if _, err := todoPRLines("side", desks, ask); err == nil {
		t.Error("a list that can't be read: no error")
	}
	if code := CLI([]string{"todo-prs"}, nil, ""); code != 2 {
		t.Errorf("no Desk: exit %d", code)
	}
}

// gh's answer is read even when it exits non-zero; its failures are told as the schedule's alert shows them.
func TestGHPRStates(t *testing.T) {
	bin := t.TempDir()
	t.Setenv("PATH", bin)
	urls := []string{"https://github.com/o/r/pull/1", "https://github.com/o/r/pull/2"}
	if _, err := ghPRStates(context.Background(), urls); err == nil || err.Error() != "gh is not on the PATH: install GitHub's gh (for a schedule's check: on the bridge's PATH)" {
		t.Errorf("no gh: %v", err)
	}
	for script, want := range map[string]string{
		`echo '{"data":{"p0":{"state":"MERGED"},"p1":null}}'; echo 'one PR failed' >&2; exit 1`: "",
		`echo 'To get started with GitHub CLI, please run:  gh auth login' >&2; exit 4`:         "gh is not logged in: run `gh auth login` on the PC",
		`printf 'gh: Bad credentials (HTTP 401)\nmore\n' >&2; exit 1`:                           "gh failed: gh: Bad credentials (HTTP 401)",
		`echo nope`: "gh gave no answer",
	} {
		os.WriteFile(filepath.Join(bin, "gh"), []byte("#!/bin/sh\n"+script+"\n"), 0o755)
		states, err := ghPRStates(context.Background(), urls)
		if want == "" && (err != nil || states[urls[0]].State != "MERGED" || states[urls[1]].State != "") || want != "" && (err == nil || err.Error() != want) {
			t.Errorf("%s: %v %v", script, states, err)
		}
	}
}

// todo-status prints an item only once it may be out of date: a PR merged, closed, unreadable or open and not ready
// to merge, a worker (of an item with no PR) that no longer runs. Each line names the item by its id, never its text,
// so a reworded item doesn't wake its Desk again. gh is asked only about PRs, herdr only about workers of items
// without one, under the Desk's account; either failing fails the check.
func TestTodoStatusLines(t *testing.T) {
	data := t.TempDir()
	desks := []OrchestratorDef{deskDef(OrchestratorDef{Name: "personal"}, data),
		deskDef(OrchestratorDef{Name: "work", Env: map[string]string{"CLAUDE_CONFIG_DIR": "/c/claude/work"}}, data)}
	for _, h := range desks {
		os.MkdirAll(filepath.Join(h.Desk, "state"), 0o700)
	}
	const merged, closed, unread, ready, notReady = "https://github.com/o/r/pull/1", "https://github.com/o/r/pull/2", "https://github.com/o/r/pull/3",
		"https://github.com/o/r/pull/4", "https://github.com/o/r/pull/5"
	todos := newTodoStore(map[string]string{"work": desks[1].stateFile("todos.json")})
	items, _, err := todos.Apply("work", todoIn{Add: []todoAdd{{Text: "merge #1", URL: merged, Agent: "w-one"}, {Text: "merge #2", URL: closed},
		{Text: "merge #3", URL: unread}, {Text: "merge #4", URL: ready, Agent: "w-gone"}, {Text: "merge #5", URL: notReady + "/files", Agent: "w-two"},
		{Text: "pick a plan", Agent: "w-gone"}, {Text: "answer the doc", URL: "https://example.com/", Agent: "w-up"}, {Text: "run /login"}}}, nowMs())
	if err != nil {
		t.Fatal(err)
	}
	var asked, named [][]string
	var accounts []string
	ask := func(_ context.Context, urls []string) (map[string]prInfo, error) {
		asked = append(asked, urls)
		return map[string]prInfo{merged: {State: "MERGED"}, closed: {State: "CLOSED"}, unread: {}, ready: {State: "OPEN"},
			notReady: {State: "OPEN", NotReady: []string{"changes requested", "CI failing"}}}, nil
	}
	running := func(account string, names []string) (map[string]bool, error) {
		accounts, named = append(accounts, account), append(named, names)
		return map[string]bool{"w-up": true}, nil
	}
	lines, err := todoStatusLines("work", desks, ask, running)
	want := []string{"MERGED " + merged + " (to-do " + items[0].ID + ", worker w-one)", "CLOSED " + closed + " (to-do " + items[1].ID + ")",
		"UNREADABLE " + unread + " (to-do " + items[2].ID + ")", "OPEN " + notReady + ": changes requested, CI failing (to-do " + items[4].ID + ", worker w-two)",
		"ENDED (to-do " + items[5].ID + ", worker w-gone)"}
	if err != nil || !slices.Equal(lines, want) {
		t.Errorf("%q %v", lines, err)
	}
	// one lookup each: the PRs, and the workers of the items without one, by the Desk's account
	if len(asked) != 1 || !slices.Equal(asked[0], []string{merged, closed, unread, ready, notReady}) ||
		len(named) != 1 || !slices.Equal(named[0], []string{"w-gone", "w-up"}) || accounts[0] != "/c/claude/work/projects" {
		t.Errorf("asked %q, named %q under %q", asked, named, accounts)
	}
	// reworded, an item says the same
	if _, _, err := todos.Apply("work", todoIn{Edit: []todoEdit{{ID: items[5].ID, Text: "pick a plan, or drop it"}}}, nowMs()); err != nil {
		t.Fatal(err)
	}
	if again, err := todoStatusLines("work", desks, ask, running); err != nil || !slices.Equal(again, want) {
		t.Errorf("reworded: %q %v", again, err)
	}
	// nothing to ask: an empty list, or one with nothing to look up
	asked, named = nil, nil
	if lines, err := todoStatusLines("personal", desks, ask, running); err != nil || lines != nil || asked != nil || named != nil {
		t.Errorf("empty: %q %v, asked %q, named %q", lines, err, asked, named)
	}
	for _, fail := range []struct {
		ask     func(context.Context, []string) (map[string]prInfo, error)
		running func(string, []string) (map[string]bool, error)
		want    string
	}{
		{func(context.Context, []string) (map[string]prInfo, error) { return nil, errors.New("gh is not logged in") }, running, "gh is not logged in"},
		{ask, func(string, []string) (map[string]bool, error) { return nil, errors.New("herdr unreachable") }, "herdr unreachable"},
	} {
		if _, err := todoStatusLines("work", desks, fail.ask, fail.running); err == nil || err.Error() != fail.want {
			t.Errorf("%s: %v", fail.want, err)
		}
	}
	if _, err := todoStatusLines("side", desks, ask, running); err == nil {
		t.Error("a Desk not configured: no error")
	}
	if code := CLI([]string{"todo-status"}, nil, ""); code != 2 {
		t.Errorf("no Desk: exit %d", code)
	}
}

// A worker runs while herdr lists an agent of that name in a pane of the Desk's account: another account's of the same
// name isn't it; one whose account can't be told (its shell in the foreground, no /proc) counts as running, and herdr
// failing is an error: never an ended worker for what wasn't seen.
func TestRunningAgents(t *testing.T) {
	needsAccounts(t)
	ours, theirs := standIn(t, "CLAUDE_CONFIG_DIR=/c/claude/work"), standIn(t, "CLAUDE_CONFIG_DIR=/c/claude/side")
	panes := map[string]json.RawMessage{"p1": processInfo(theirs), "p2": processInfo(ours), "p3": processInfo(ours),
		"p4": json.RawMessage(`{"process_info":{"shell_pid":7,"foreground_process_group_id":7}}`)}
	list := `{"agents":[{"name":"w-one","pane_id":"p1"},{"name":"w-one","pane_id":"p2"},{"name":"w-other","pane_id":"p3"},{"name":"w-shell","pane_id":"p4"},{"name":"","pane_id":"p5"}]}`
	var asked []string
	rpc := func(method string, params map[string]any) (json.RawMessage, error) {
		if method == "agent.list" {
			return json.RawMessage(list), nil
		}
		asked = append(asked, params["pane_id"].(string))
		return panes[params["pane_id"].(string)], nil
	}
	up, err := runningAgents(rpc, "/c/claude/work/projects", []string{"w-one", "w-shell", "w-two"})
	if err != nil || !up["w-one"] || !up["w-shell"] || up["w-two"] || !slices.Equal(asked, []string{"p1", "p2", "p4"}) {
		t.Errorf("%v %v, asked %q", up, err, asked)
	}
	for _, failing := range []string{"agent.list", "pane.process_info"} {
		_, err := runningAgents(func(method string, params map[string]any) (json.RawMessage, error) {
			if method == failing {
				return nil, errors.New("connection refused")
			}
			return rpc(method, params)
		}, "/c/claude/work/projects", []string{"w-one"})
		if err == nil || err.Error() != "herdr unreachable: connection refused" {
			t.Errorf("%s failing: %v", failing, err)
		}
	}
}
