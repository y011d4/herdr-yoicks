package bridge

// The checks of a Desk's to-do list, for a schedule (the app's To-do watch template runs `"$YOICKS_BIN" todo-status
// <desk>`, waking the Desk on new lines). Each reads the list as the bridge keeps it (desks/<desk>/state/todos.json)
// and asks the user's gh about all of its PRs in one `gh api graphql` call (one point of the 5000 an hour, the urls
// as GraphQL variables, never in the query's text). Neither changes anything: the Desk, once woken, edits the items.
//
//   - todo-status <desk>: each item that may be out of date (statusLines): a PR merged, closed, unreadable or no
//     longer ready to merge, or a worker that no longer runs (herdr's agent.list, the Desk's account).
//   - todo-prs <desk>: its PRs that aren't open (prLines), the check of the PR merges template there was before To-do
//     watch, kept for the schedules made from it.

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
)

const todoPRsTimeout = 20 * time.Second // within a check's 30 s

// a github.com PR link; its first group is the PR's own url (no /files, ?…, #…)
var prURLRe = regexp.MustCompile(`^(https://github\.com/[A-Za-z0-9-]+/[A-Za-z0-9._-]+/pull/[1-9][0-9]{0,9})(?:[/?#]|$)`)

// prURL is the PR url of a to-do item's link ("": not a github.com PR).
func prURL(link string) string {
	if m := prURLRe.FindStringSubmatch(link); m != nil {
		return m[1]
	}
	return ""
}

// itemPR is the PR url of an item's link ("": none).
func itemPR(it TodoItem) string {
	if it.URL == nil {
		return ""
	}
	return prURL(*it.URL)
}

// prInfo is what is read of a PR.
type prInfo struct {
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

// prStates reads gh's answer: each url's PR (State "": none this login can read, which GitHub answers with null, or
// {} for an issue).
func prStates(urls []string, out []byte) (map[string]prInfo, error) {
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
	prs := map[string]prInfo{}
	for i, u := range urls {
		p := r.Data[fmt.Sprintf("p%d", i)]
		if p == nil {
			prs[u] = prInfo{}
			continue
		}
		info := prInfo{State: p.State}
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

// ghPRStates asks gh (this process's env, so the bridge's login for a check) about the urls' PRs.
// An answer with data is read even when gh exits non-zero (an error on one PR fails only that one).
func ghPRStates(ctx context.Context, urls []string) (map[string]prInfo, error) {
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
		return nil, fmt.Errorf("gh gave no answer within %s", todoPRsTimeout)
	case errors.Is(err, exec.ErrNotFound):
		return nil, errors.New("gh is not on the PATH: install GitHub's gh (for a schedule's check: on the bridge's PATH)")
	case errors.As(err, &ee) && ee.ExitCode() == 4:
		return nil, errors.New("gh is not logged in: run `gh auth login` on the PC")
	case errors.As(err, &ee):
		line, _, _ := strings.Cut(strings.TrimSpace(string(ee.Stderr)), "\n")
		return nil, fmt.Errorf("gh failed: %s", firstNonEmpty(line, err.Error()))
	case err != nil:
		return nil, fmt.Errorf("gh failed: %w", err)
	}
	return nil, perr
}

// itemRef ends a check's line about it: its id and its worker. Never its text, which its Desk may reword: a line
// changes only with what it says of the item, so it wakes the Desk once.
func itemRef(it TodoItem) string {
	ref := " (to-do " + it.ID
	if it.Agent != nil {
		ref += ", worker " + *it.Agent
	}
	return ref + ")"
}

// prLines is what todo-prs prints of items, given each PR: the merged, closed and unreadable ones, in the list's
// order, as `MERGED <url> (to-do <id>, worker <agent>)`.
func prLines(items []TodoItem, prs map[string]prInfo) []string {
	var lines []string
	for _, it := range items {
		u := itemPR(it)
		state := firstNonEmpty(prs[u].State, "UNREADABLE")
		if u == "" || state == "OPEN" {
			continue
		}
		lines = append(lines, state+" "+u+itemRef(it))
	}
	return lines
}

// statusLines is what todo-status prints of items, in the list's order: a PR's item as todo-prs prints it, or, open
// but not ready to merge, `OPEN <url>: <why> (to-do <id>, …)`; an item with a worker and no PR, `ENDED (to-do <id>,
// worker <name>)` once no agent of that name runs (running: those that do). An item fine as it is prints nothing,
// so adding one wakes nobody unless it is out of date already.
func statusLines(items []TodoItem, prs map[string]prInfo, running map[string]bool) []string {
	var lines []string
	for _, it := range items {
		u, line := itemPR(it), ""
		switch p := prs[u]; {
		case u != "" && p.State != "OPEN":
			line = firstNonEmpty(p.State, "UNREADABLE") + " " + u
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

// runningAgents is which of names an agent of account runs under now (herdr's agent.list, and the account of each
// pane so named: another account's agent of the same name isn't the item's worker). One whose account can't be told (its
// shell in the foreground for a moment, no /proc on macOS) counts as running: never ENDED for what wasn't seen.
func runningAgents(rpc Rpc, account string, names []string) (map[string]bool, error) {
	raw, err := rpc("agent.list", nil)
	if err != nil {
		return nil, errors.New("herdr unreachable: " + err.Error())
	}
	var list struct {
		Agents []OverviewAgent `json:"agents"`
	}
	json.Unmarshal(raw, &list)
	running := map[string]bool{}
	for _, a := range list.Agents {
		if running[a.Name] || !slices.Contains(names, a.Name) {
			continue
		}
		theirs, err := paneAccount(rpc, a.PaneID)
		if err != nil { // never ENDED for an agent herdr couldn't tell about
			return nil, errors.New("herdr unreachable: " + err.Error())
		}
		running[a.Name] = theirs == account || theirs == ""
	}
	return running, nil
}

// deskTodos is desk's to-do list (desk: one of desks, config.json's), as its Desk's todos.json has it, and its PRs.
func deskTodos(desk string, desks []OrchestratorDef) (OrchestratorDef, []TodoItem, []string, error) {
	at := slices.IndexFunc(desks, func(d OrchestratorDef) bool { return d.Name == desk })
	if at < 0 {
		return OrchestratorDef{}, nil, nil, fmt.Errorf("no Desk named %s (no desk.json in its desks/ dir)", desk)
	}
	todos := newTodoStore(map[string]string{desk: desks[at].stateFile("todos.json")})
	if err := todos.broken[desk]; err != nil {
		return desks[at], nil, nil, err
	}
	items := todos.Items(desk)
	var urls []string
	for _, it := range items {
		if u := itemPR(it); u != "" && !slices.Contains(urls, u) {
			urls = append(urls, u)
		}
	}
	return desks[at], items, urls, nil
}

// askPRs is ask (gh's lookup; tests: a stand-in) about urls, not called for none.
func askPRs(urls []string, ask func(context.Context, []string) (map[string]prInfo, error)) (map[string]prInfo, error) {
	if len(urls) == 0 {
		return nil, nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), todoPRsTimeout)
	defer cancel()
	return ask(ctx, urls)
}

// todoPRLines is todo-prs' answer for desk (one of desks, config.json's) from its list.
func todoPRLines(desk string, desks []OrchestratorDef, ask func(context.Context, []string) (map[string]prInfo, error)) ([]string, error) {
	_, items, urls, err := deskTodos(desk, desks)
	if err != nil || len(urls) == 0 {
		return nil, err
	}
	prs, err := askPRs(urls, ask)
	if err != nil {
		return nil, err
	}
	return prLines(items, prs), nil
}

// todoStatusLines is todo-status' answer for desk from its list: ask is gh's lookup, running herdr's (by the Desk's
// account, its env's CLAUDE_CONFIG_DIR as its child runs under), each called only for an item it is about.
func todoStatusLines(desk string, desks []OrchestratorDef, ask func(context.Context, []string) (map[string]prInfo, error),
	running func(account string, names []string) (map[string]bool, error)) ([]string, error) {
	def, items, urls, err := deskTodos(desk, desks)
	if err != nil {
		return nil, err
	}
	var names []string
	for _, it := range items {
		if it.Agent != nil && itemPR(it) == "" && !slices.Contains(names, *it.Agent) {
			names = append(names, *it.Agent)
		}
	}
	prs, err := askPRs(urls, ask)
	if err != nil {
		return nil, err
	}
	var up map[string]bool
	if len(names) > 0 {
		if up, err = running(accountForConfigDir(def.Env["CLAUDE_CONFIG_DIR"], ""), names); err != nil {
			return nil, err
		}
	}
	return statusLines(items, prs, up), nil
}

// deskCheck runs a check of a Desk's to-do list as `yoicks <name> <desk>`, its lines on stdout.
func (c cli) deskCheck(name string, lines func(string, []OrchestratorDef) ([]string, error)) int {
	if c.arg(0) == "" || c.arg(1) != "" {
		fmt.Fprintln(os.Stderr, "usage: yoicks "+name+" <desk>")
		return 2
	}
	out, err := lines(c.arg(0), configFrom(readConfig()).Orchestrators) // by hand too: herdr's config dir
	if err != nil {
		fmt.Fprintln(os.Stderr, "yoicks "+name+": "+err.Error())
		return 1
	}
	for _, l := range out {
		fmt.Println(l)
	}
	return 0
}

func (c cli) todoPRs() int {
	return c.deskCheck("todo-prs", func(desk string, desks []OrchestratorDef) ([]string, error) {
		return todoPRLines(desk, desks, ghPRStates)
	})
}

func (c cli) todoStatus() int {
	return c.deskCheck("todo-status", func(desk string, desks []OrchestratorDef) ([]string, error) {
		return todoStatusLines(desk, desks, ghPRStates, func(account string, names []string) (map[string]bool, error) {
			return runningAgents(rpc5s, account, names)
		})
	})
}
