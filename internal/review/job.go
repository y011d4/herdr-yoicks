package review

import (
	"cmp"
	"context"
	"net/http"
	"os/exec"
	"regexp"
	"strings"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/account"
	"github.com/y011d4/herdr-yoicks/internal/gitx"
	"github.com/y011d4/herdr-yoicks/internal/model"
)

// Job is what a review is of and for: crit's dir and args, the account it runs under, and whom its comments go to
// (the agent's pane; else, a PR's, the worker its to-do item names and its Desk). Desk is also where the app shows a
// review no one could take.
type Job struct {
	Dir, Account              string
	Args                      []string
	PaneID, Desk, URL, Worker string
	Of                        string // what the message says it reviewed
	// a stacked PR's base, for its branch's checkout: crit's --base-branch, not in what the review is keyed by (one per
	// checkout, as crit's daemon is, whatever it diffs against)
	Base string
	// a PR's review in a worktree of the bridge's (reviewWorktree, Dir): the checkout whose repository it is of, the PR's
	// number, and its branch ("": a fork's PR); Base is then the PR's base branch, which its start makes a ref
	WtRepo, PRNum, Branch string
}

// a remote's owner/repo, whatever its host (an ssh alias of github.com too)
var remoteRepoRe = regexp.MustCompile(`[:/]([^/:]+)/([^/]+?)(?:\.git)?/?$`)

// PRJob is j, a review of the github.com PR j.URL (as todo.PRURL gives it) for j.Desk and j.Account: the one running
// (wherever it was started), else one in a checkout of its repository among st's workspaces: the one on its branch (its
// worker's) first, reviewed as it is, as an agent's; else a worktree of the bridge's (reviewWorktree) next to the first
// checkout of its repo, on the branch's latest commit: crit re-reads a checkout each round, where `crit --pr` keeps the
// head it fetched at its start. Its refusals are *model.LifecycleErrors.
func (c *Reviews) PRJob(st *model.State, j Job) (Job, error) {
	if rv := c.running(j.Desk, j.URL); rv != nil {
		return rv.Job, nil
	}
	parts := strings.Split(strings.TrimPrefix(j.URL, "https://github.com/"), "/") // owner, repo, pull, n
	cs := checkoutsOf(st, parts[0], parts[1])
	var branch, base string
	var fork, told bool
	if len(cs) > 0 {
		branch, base, fork, told = prRefs(j.URL)
	}
	mismatch := false
	for _, local := range []bool{true, false} {
		for _, w := range cs {
			if (!fork && branch != "" && w.Branch != nil && *w.Branch == branch) != local {
				continue
			}
			if a := account.OfDir(w.CheckoutPath); a != "" && a != j.Account {
				mismatch = true
				continue
			}
			if !told {
				return j, &model.LifecycleError{Status: http.StatusBadGateway, Code: "gh_failed", Message: "gh can't say the branches of " + j.URL}
			}
			j.Args = []string{"--no-open"}
			if !local {
				j.Dir, j.WtRepo, j.PRNum, j.Base = reviewWorktreeDir(w.CheckoutPath, parts[3]), w.CheckoutPath, parts[3], base
				if !fork {
					j.Branch = branch
				}
				return j, nil
			}
			j.Dir = w.CheckoutPath
			// against the PR's base where crit would take another (origin's default branch, else main): a stacked PR's
			if base != cmp.Or(gitx.OriginDefault(w.CheckoutPath), "main") {
				j.Base = base
			}
			return j, nil
		}
	}
	if mismatch {
		return j, &model.LifecycleError{Status: http.StatusForbidden, Code: "account_mismatch",
			Message: "the checkouts of " + parts[0] + "/" + parts[1] + " belong to another Claude account"}
	}
	return j, &model.LifecycleError{Status: http.StatusNotFound, Code: "no_checkout", Message: "no checkout of " + parts[0] + "/" + parts[1] + " is open in herdr"}
}

// prRefs is a PR's head and base branches as the user's gh says, and whether it is a fork's (whose branch no checkout here
// is on); told: gh said, branch names git can't take for an option.
func prRefs(pr string) (head, base string, fork, told bool) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "gh", "pr", "view", pr, "--json", "headRefName,baseRefName,isCrossRepository",
		"--jq", `.headRefName + " " + .baseRefName + " " + (.isCrossRepository | tostring)`).Output()
	f := strings.Fields(string(out)) // a branch's name has no space
	if err != nil || len(f) != 3 || strings.HasPrefix(f[0], "-") || strings.HasPrefix(f[1], "-") {
		return "", "", false, false
	}
	return f[0], f[1], f[2] == "true", true
}

// checkoutsOf is the checkouts of owner/repo among herdr's workspaces (by their origin's last two parts: an ssh
// alias for github.com names it too), each once, the main ones first.
func checkoutsOf(st *model.State, owner, repo string) []model.WorktreeInfo {
	origin := map[string]bool{} // by repo key: whether its origin is owner/repo
	var main, linked []model.WorktreeInfo
	seen := map[string]bool{}
	for _, ws := range st.Workspaces {
		wt := ws.Worktree
		if wt == nil || wt.CheckoutPath == "" || seen[wt.CheckoutPath] {
			continue
		}
		seen[wt.CheckoutPath] = true
		is, known := origin[wt.RepoKey]
		if !known {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			out, err := exec.CommandContext(ctx, "git", "-C", wt.CheckoutPath, "remote", "get-url", "origin").Output()
			cancel()
			m := remoteRepoRe.FindStringSubmatch(strings.TrimSpace(string(out)))
			is = err == nil && m != nil && strings.EqualFold(m[1], owner) && strings.EqualFold(m[2], repo)
			origin[wt.RepoKey] = is
		}
		if !is {
			continue
		}
		if wt.IsLinkedWorktree {
			linked = append(linked, *wt)
		} else {
			main = append(main, *wt)
		}
	}
	return append(main, linked...)
}

// pushBranch is the branch an Approve has the agent push to origin: the reviewed checkout's own (a review worktree's: its PR's),
// when it is on a branch, not origin's default (main or master, where origin/HEAD isn't set); "" for none (a detached
// HEAD too, and a name git push would take for an option or a forced refspec: a leading - or +).
func pushBranch(j Job) string {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "git", "-C", j.Dir, "symbolic-ref", "--short", "-q", "HEAD").Output()
	b := strings.TrimSpace(string(out))
	if j.WtRepo != "" { // a review worktree of the bridge's (detached): the PR's branch (none: a fork's)
		b, err = j.Branch, nil
	}
	if err != nil || b == "" || strings.ContainsAny(b[:1], "-+") { // an option, a forced refspec
		return ""
	}
	if def := gitx.OriginDefault(j.Dir); b == def || def == "" && (b == "main" || b == "master") {
		return ""
	}
	return b
}
