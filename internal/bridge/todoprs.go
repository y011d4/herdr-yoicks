package bridge

// yoicks todo-prs <desk>: the github.com PRs on a Desk's to-do list that are no longer open, a line
// each, for a schedule's check (the app's PR merges template, `"$YOICKS_BIN" todo-prs <desk>`, which
// wakes the Desk on new lines). It reads the list as the bridge keeps it (desks/<desk>/state/todos.json)
// and asks the user's gh about all of its PRs in one `gh api graphql` call (one point of the 5000 an
// hour, the urls as GraphQL variables, never in the query's text). It changes nothing: the Desk, once
// woken, marks the item done.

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

// prArgs is gh's argv asking the state of each url.
func prArgs(urls []string) []string {
	var vars, fields []string
	args := []string{"api", "graphql"}
	for i, u := range urls {
		vars = append(vars, fmt.Sprintf("$u%d: URI!", i))
		fields = append(fields, fmt.Sprintf("p%d: resource(url: $u%d) { ... on PullRequest { state } }", i, i))
		args = append(args, "-f", fmt.Sprintf("u%d=%s", i, u))
	}
	return append(args, "-f", "query=query("+strings.Join(vars, ", ")+") { "+strings.Join(fields, " ")+" }")
}

// prStates reads gh's answer: each url's state (OPEN, MERGED, CLOSED; "": no PR this login can
// read, which GitHub answers with null, or {} for an issue).
func prStates(urls []string, out []byte) (map[string]string, error) {
	var r struct {
		Data map[string]*struct{ State string }
	}
	if err := json.Unmarshal(out, &r); err != nil || r.Data == nil {
		return nil, errors.New("gh gave no answer")
	}
	states := map[string]string{}
	for i, u := range urls {
		if p := r.Data[fmt.Sprintf("p%d", i)]; p != nil {
			states[u] = p.State
		} else {
			states[u] = ""
		}
	}
	return states, nil
}

// ghPRStates asks gh (this process's env, so the bridge's login for a check) for the urls' states.
// An answer with data is read even when gh exits non-zero (an error on one PR fails only that one).
func ghPRStates(ctx context.Context, urls []string) (map[string]string, error) {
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

// prLines is what todo-prs prints of items, given each PR's state: the merged, closed and
// unreadable ones, in the list's order, as `MERGED <url> (to-do <id>, worker <agent>)`.
func prLines(items []TodoItem, states map[string]string) []string {
	var lines []string
	for _, it := range items {
		u := ""
		if it.URL != nil {
			u = prURL(*it.URL)
		}
		state := firstNonEmpty(states[u], "UNREADABLE")
		if u == "" || state == "OPEN" {
			continue
		}
		line := state + " " + u + " (to-do " + it.ID
		if it.Agent != nil {
			line += ", worker " + *it.Agent
		}
		lines = append(lines, line+")")
	}
	return lines
}

// todoPRLines is todo-prs' answer for desk (one of desks, config.json's) from its list (its Desk's todos.json);
// ask is gh's lookup (tests: a stand-in), not called when the list has no PR.
func todoPRLines(desk string, desks []OrchestratorDef, ask func(context.Context, []string) (map[string]string, error)) ([]string, error) {
	at := slices.IndexFunc(desks, func(d OrchestratorDef) bool { return d.Name == desk })
	if at < 0 {
		return nil, fmt.Errorf("no Desk named %s (no desk.json in its desks/ dir)", desk)
	}
	todos := newTodoStore(map[string]string{desk: desks[at].stateFile("todos.json")})
	if err := todos.broken[desk]; err != nil {
		return nil, err
	}
	items := todos.Items(desk)
	var urls []string
	for _, it := range items {
		if it.URL != nil {
			if u := prURL(*it.URL); u != "" && !slices.Contains(urls, u) {
				urls = append(urls, u)
			}
		}
	}
	if len(urls) == 0 {
		return nil, nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), todoPRsTimeout)
	defer cancel()
	states, err := ask(ctx, urls)
	if err != nil {
		return nil, err
	}
	return prLines(items, states), nil
}

func (c cli) todoPRs() int {
	if c.arg(0) == "" || c.arg(1) != "" {
		fmt.Fprintln(os.Stderr, "usage: yoicks todo-prs <desk>")
		return 2
	}
	lines, err := todoPRLines(c.arg(0), configFrom(readConfig()).Orchestrators, ghPRStates) // by hand too: herdr's config dir
	if err != nil {
		fmt.Fprintln(os.Stderr, "yoicks todo-prs: "+err.Error())
		return 1
	}
	for _, l := range lines {
		fmt.Println(l)
	}
	return 0
}
