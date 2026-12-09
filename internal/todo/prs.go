package todo

// The check of a Desk's to-do list, for a schedule (the To-do watch template runs `"$YOICKS_BIN" todo-status <desk>`,
// waking the Desk on new lines). It reads the list as the bridge keeps it and asks the user's gh about all of its PRs in
// one `gh api graphql` call (one point of the 5000 an hour, the urls as GraphQL variables, never in the query's text),
// and prints each item that may be out of date (statusLines). It changes nothing: the Desk, once woken, edits the items.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/model"
)

// PRsTimeout is how long gh has to answer: within a check's 30 s.
const PRsTimeout = 20 * time.Second

// a github.com PR link; its first group is the PR's own url (no /files, ?…, #…)
var prURLRe = regexp.MustCompile(`^(https://github\.com/[A-Za-z0-9-]+/[A-Za-z0-9._-]+/pull/[1-9][0-9]{0,9})(?:[/?#]|$)`)

// PRURL is the PR url of a to-do item's link ("": not a github.com PR).
func PRURL(link string) string {
	if m := prURLRe.FindStringSubmatch(link); m != nil {
		return m[1]
	}
	return ""
}

// ItemPR is the PR url of an item's link ("": none).
func ItemPR(it model.TodoItem) string {
	if it.URL == nil {
		return ""
	}
	return PRURL(*it.URL)
}

// PRInfo is what is read of a PR.
type PRInfo struct {
	State string // OPEN, MERGED, CLOSED; "": no PR this login can read
	// why an open one can't be merged now, in this order: draft, changes requested, conflicts, CI failing (none while
	// GitHub hasn't worked out the conflicts or CI is still running)
	NotReady []string
}

// prArgs is gh's argv asking about each url.
func prArgs(urls []string) []string {
	var vars, fields []string
	args := []string{"api", "graphql"}
	for i, u := range urls {
		vars = append(vars, fmt.Sprintf("$u%d: URI!", i))
		fields = append(fields, fmt.Sprintf("p%d: resource(url: $u%d) { ... on PullRequest { state isDraft reviewDecision mergeable "+
			"commits(last: 1) { nodes { commit { statusCheckRollup { state } } } } } }", i, i))
		args = append(args, "-f", fmt.Sprintf("u%d=%s", i, u))
	}
	return append(args, "-f", "query=query("+strings.Join(vars, ", ")+") { "+strings.Join(fields, " ")+" }")
}

// prStates reads gh's answer: each url's PR (State "": none this login can read, which GitHub answers with null, or {}
// for an issue).
func prStates(urls []string, out []byte) (map[string]PRInfo, error) {
	var r struct {
		Data map[string]*struct {
			State, ReviewDecision, Mergeable string
			IsDraft                          bool
			Commits                          struct {
				Nodes []struct {
					Commit struct{ StatusCheckRollup *struct{ State string } }
				}
			}
		}
	}
	if err := json.Unmarshal(out, &r); err != nil || r.Data == nil {
		return nil, errors.New("gh gave no answer")
	}
	prs := map[string]PRInfo{}
	for i, u := range urls {
		p := r.Data[fmt.Sprintf("p%d", i)]
		if p == nil {
			prs[u] = PRInfo{}
			continue
		}
		info := PRInfo{State: p.State}
		add := func(is bool, why string) {
			if is && p.State == "OPEN" {
				info.NotReady = append(info.NotReady, why)
			}
		}
		add(p.IsDraft, "draft")
		add(p.ReviewDecision == "CHANGES_REQUESTED", "changes requested")
		add(p.Mergeable == "CONFLICTING", "conflicts")
		for _, n := range p.Commits.Nodes { // the head commit's checks (last: 1)
			c := n.Commit.StatusCheckRollup
			add(c != nil && (c.State == "FAILURE" || c.State == "ERROR"), "CI failing")
		}
		prs[u] = info
	}
	return prs, nil
}

// GHPRStates asks gh (this process's env, so the bridge's login for a check) about the urls' PRs. An answer with data is
// read even when gh exits non-zero (an error on one PR fails only that one).
func GHPRStates(ctx context.Context, urls []string) (map[string]PRInfo, error) {
	cmd := exec.CommandContext(ctx, "gh", prArgs(urls)...)
	cmd.Env = append(os.Environ(), "GH_PROMPT_DISABLED=1", "GH_NO_UPDATE_NOTIFIER=1")
	out, err := cmd.Output()
	states, perr := prStates(urls, out)
	if perr == nil {
		return states, nil
	}
	var ee *exec.ExitError
	switch {
	case ctx.Err() != nil:
		return nil, fmt.Errorf("gh gave no answer within %s", PRsTimeout)
	case errors.Is(err, exec.ErrNotFound):
		return nil, errors.New("gh is not on the PATH: install GitHub's gh (for a schedule's check: on the bridge's PATH)")
	case errors.As(err, &ee) && ee.ExitCode() == 4:
		return nil, errors.New("gh is not logged in: run `gh auth login` on the PC")
	case errors.As(err, &ee):
		line, _, _ := strings.Cut(strings.TrimSpace(string(ee.Stderr)), "\n")
		return nil, fmt.Errorf("gh failed: %s", model.FirstNonEmpty(line, err.Error()))
	case err != nil:
		return nil, fmt.Errorf("gh failed: %w", err)
	}
	return nil, perr
}

// itemRef ends a check's line about it: its id and its worker. Never its text, which its Desk may reword: a line changes
// only with what it says of the item, so it wakes the Desk once.
func itemRef(it model.TodoItem) string {
	ref := " (to-do " + it.ID
	if it.Agent != nil {
		ref += ", worker " + *it.Agent
	}
	return ref + ")"
}

// statusLines is what todo-status prints of items, in the list's order: a PR's item that isn't open as
// `MERGED|CLOSED|UNREADABLE <url> (to-do <id>, worker <agent>)`, or, open but not ready to merge, `OPEN <url>: <why>
// (to-do <id>, …)`; an item with a worker and no PR, `ENDED (to-do <id>, worker <name>)` once no agent of that name runs
// (running: those that do). An item fine as it is prints nothing, so adding one wakes nobody unless it is out of date
// already.
func statusLines(items []model.TodoItem, prs map[string]PRInfo, running map[string]bool) []string {
	var lines []string
	for _, it := range items {
		u, line := ItemPR(it), ""
		switch p := prs[u]; {
		case u != "" && p.State != "OPEN":
			line = model.FirstNonEmpty(p.State, "UNREADABLE") + " " + u
		case u != "" && len(p.NotReady) > 0:
			line = "OPEN " + u + ": " + strings.Join(p.NotReady, ", ")
		case u == "" && it.Agent != nil && !running[*it.Agent]:
			line = "ENDED"
		default:
			continue
		}
		lines = append(lines, line+itemRef(it))
	}
	return lines
}

// askPRs is ask (gh's lookup; tests: a stand-in) about urls, not called for none.
func askPRs(urls []string, ask func(context.Context, []string) (map[string]PRInfo, error)) (map[string]PRInfo, error) {
	if len(urls) == 0 {
		return nil, nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), PRsTimeout)
	defer cancel()
	return ask(ctx, urls)
}

// StatusLines is todo-status' answer from a Desk's list (file, its todos.json): ask is gh's lookup, running herdr's
// (under account, the Desk's), each called only for an item it is about.
func StatusLines(file, account string, ask func(context.Context, []string) (map[string]PRInfo, error),
	running func(account string, names []string) (map[string]bool, error)) ([]string, error) {
	todos := NewStore(map[string]string{"": file})
	if err := todos.broken[""]; err != nil {
		return nil, err
	}
	items := todos.Items("")
	var urls, names []string
	for _, it := range items {
		u := ItemPR(it)
		if u != "" && !slices.Contains(urls, u) {
			urls = append(urls, u)
		}
		if u == "" && it.Agent != nil && !slices.Contains(names, *it.Agent) {
			names = append(names, *it.Agent)
		}
	}
	prs, err := askPRs(urls, ask)
	if err != nil {
		return nil, err
	}
	var up map[string]bool
	if len(names) > 0 {
		if up, err = running(account, names); err != nil {
			return nil, err
		}
	}
	return statusLines(items, prs, up), nil
}
