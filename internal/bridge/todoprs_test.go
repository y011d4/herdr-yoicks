package bridge

import (
	"context"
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
	want := []string{"api", "graphql", "-f", "u0=https://github.com/o/r/pull/1", "-f", "u1=https://github.com/o/r/pull/2", "-f",
		"query=query($u0: URI!, $u1: URI!) { p0: resource(url: $u0) { ... on PullRequest { state } } p1: resource(url: $u1) { ... on PullRequest { state } } }"}
	if !slices.Equal(args, want) {
		t.Errorf("%q", args)
	}
	// GitHub's answer (seen 2026-11-27): a merged PR, none, an issue, an open one
	states, err := prStates(urls, []byte(`{"data":{"p0":{"state":"MERGED"},"p1":null,"p2":{},"p3":{"state":"OPEN"}}}`))
	if err != nil || len(states) != 4 || states[urls[0]] != "MERGED" || states[urls[1]] != "" || states[urls[2]] != "" || states[urls[3]] != "OPEN" {
		t.Errorf("%v %v", states, err)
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
	ask := func(_ context.Context, urls []string) (map[string]string, error) {
		asked = append(asked, urls)
		return map[string]string{merged: "MERGED", closed: "CLOSED", unread: "", open: "OPEN"}, nil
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
	if _, err := todoPRLines("personal", desks, func(context.Context, []string) (map[string]string, error) {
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
		if want == "" && (err != nil || states[urls[0]] != "MERGED" || states[urls[1]] != "") || want != "" && (err == nil || err.Error() != want) {
			t.Errorf("%s: %v %v", script, states, err)
		}
	}
}
