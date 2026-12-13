package worker

// The agent commands an orchestrator needs (its MCP tools, the CLI's `agent` and `worktree`), refused for any agent or
// place outside its own Claude account (internal/account), so an orchestrator allowed only these (not the herdr CLI)
// can't see or drive another account's agents. Each takes the account (and the rpc) as arguments: the CLI passes
// account.Own(), an orchestrator its own.

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/account"
	"github.com/y011d4/herdr-yoicks/internal/desk"
	"github.com/y011d4/herdr-yoicks/internal/gitx"
	"github.com/y011d4/herdr-yoicks/internal/model"
)

// OwnPane is the pane of agent target (a name or a pane id) when it runs under
// account own; refused otherwise, or when its account (or own) can't be told.
func OwnPane(rpc model.Rpc, target, own string) (string, error) {
	raw, err := rpc("agent.get", map[string]any{"target": target})
	if err != nil {
		return "", fmt.Errorf("%s: %s", target, err)
	}
	var got struct {
		Agent *struct {
			PaneID string `json:"pane_id"`
		} `json:"agent"`
	}
	json.Unmarshal(raw, &got)
	paneID, theirs := "", ""
	if got.Agent != nil && got.Agent.PaneID != "" {
		paneID = got.Agent.PaneID
		theirs, _ = account.OfPane(rpc, paneID)
	}
	if own == "" || theirs != own {
		return "", fmt.Errorf("refused: %s is not an agent of this Claude account (or its account can't be told)", target)
	}
	return paneID, nil
}

// StartOwn starts agent name from launch profile opt["profile"] (default claude; never a raw command) in dir
// opt["cwd"] (a new tab in the workspace already at that dir, else a new workspace), or in a new worktree
// opt["worktree"] (from opt["base"] when set) of the repo there, when that place is under account own: its pane, and
// where it started. The dir's account is checked before anything is created, the started agent's after; a mismatch
// closes it. A dir outside a git checkout is refused unless opt["outside-repo"] says why.
// profiles is read only once the checks pass (the CLI reads config.json for it). A Codex one
// runs on the account's Codex home (ownCodex: the caller's CODEX_HOME; internal/account).
func StartOwn(rpc model.Rpc, profiles func() map[string]desk.LaunchProfile, own, ownCodex string, fenced []string, name string, opt map[string]string) (paneID, started string, err error) {
	dir, _ := filepath.Abs(opt["cwd"])
	// What is checked below is what herdr is given: the dir as this process reads it, symlinks resolved, so never a
	// path herdr's own process reads another way (/proc/self/…), and only a dir: herdr's shell opens in $HOME for one
	// that isn't
	real, err := filepath.EvalSymlinks(dir)
	if info, serr := os.Stat(real); err != nil || serr != nil || !info.IsDir() {
		return "", "", fmt.Errorf("refused: %s is not a directory: start the worker in its repository's checkout", dir)
	}
	dir = real
	profile, ok := opt["profile"]
	if !ok {
		profile = "claude"
	}
	in := StartInput{Profile: profile, Name: name, Cwd: dir}
	places := []string{dir}
	where := dir
	if opt["worktree"] != "" {
		// next to the repo, so an .envrc above it (e.g. one per org dir) sets the checkout's account too
		spec := map[string]any{"repo": dir, "branch": opt["worktree"]}
		if base, ok := opt["base"]; ok {
			spec["base"] = base
		}
		placed, err := gitx.PlaceWorktree(spec, nil, nil)
		if err != nil {
			return "", "", err
		}
		wt := WorktreeInput(placed)
		in.Worktree = &wt
		where, _ = placed["path"].(string)
		places = append(places, filepath.Dir(where))
	}
	// Never in or above an account's config dir (its login, its sessions), a Codex home or the plugin's own files,
	// whatever brought it there (outside_repo's reason included): its shell, and the folder trust its agent asks for,
	// would reach them. A new worktree's repository neither (its checkout goes beside it, so it is fenced only where the
	// repository is). Checked before direnv runs there; which dir it hit isn't said, so another account's path stays
	// out of this one's answers.
	fence := append([]string{filepath.Dir(account.ForConfigDir("", "")), ownCodex, account.CodexHomeDir("", "")}, fenced...)
	if own != "" {
		fence = append(fence, filepath.Dir(own))
	}
	checked := []string{dir}
	if in.Worktree != nil {
		checked = append(checked, gitx.Top(dir))
	}
	for _, p := range checked {
		if p != "" && fencedIn(p, fence) {
			return "", "", fmt.Errorf("refused: %s is in or above a Claude account's config dir, a Codex home or yoicks' own files, "+
				"where no worker starts: start it in the repository its work is in (its checkout, or a new worktree of it)", p)
		}
	}
	// A new tab, workspace or worktree starts with the caller's account (CLAUDE_CONFIG_DIR),
	// so it needs no direnv; it is refused only where direnv says another account applies.
	// A worktree is refused where direnv can't tell too: RemoveWorktree has only its dir to
	// go by. Mark lets the bridge close the pane once the agent exits (exit.go).
	in.Env = map[string]string{Mark: "1"}
	maps.Copy(in.Env, account.Env(own, ""))
	for _, p := range places {
		theirs := account.OfDir(p)
		if own == "" || theirs != own && (theirs != "" || in.Worktree != nil) {
			why := ""
			if in.Worktree != nil {
				why = ", or can't be read"
			}
			return "", "", fmt.Errorf("refused: %s is not under this Claude account (its direnv CLAUDE_CONFIG_DIR differs%s)", p, why)
		}
	}
	// A worker's work is in a repository (a new worktree's was checked above): one started in a folder
	// above them has no checkout for its diff's review, nor a PR's. Only a stated reason lets it out.
	// Without git (optional) nothing can tell, nor review it: not checked.
	if _, err := exec.LookPath("git"); err == nil && in.Worktree == nil && strings.TrimSpace(opt["outside-repo"]) == "" && gitx.Top(dir) == "" {
		return "", "", fmt.Errorf("refused: %s is not in a git checkout: start the worker in the repository its work is in "+
			"(its checkout, or a new worktree of it); for work tied to no repository, say why (outside_repo, the CLI's --outside-repo)", dir)
	}
	launch := profiles()
	codexHome := "" // the Codex home a Codex worker must come up on
	if argv := launch[profile].Argv; len(argv) > 0 && argv[0] == "codex" {
		place := places[len(places)-1] // where its shell opens: the dir, or the one a new checkout goes into
		set, read := account.DirenvVar(place, "CODEX_HOME")
		if ownCodex, err = account.CodexHomeFor(ownCodex, own == account.ForConfigDir("", ""), place, set, read); err != nil {
			return "", "", err
		}
		codexHome = account.CodexHomeDir(ownCodex, "")
	}
	// any worker's new tab gets it: a codex it runs itself (a review tool's, say) is on that login too
	if ownCodex != "" {
		in.Env["CODEX_HOME"] = ownCodex
	}

	if in.Worktree == nil {
		// the workspace already at this dir (a worktree checkout, or any pane launched there)
		raw, err := rpc("session.snapshot", nil)
		if err != nil {
			return "", "", errors.New("start failed: " + err.Error())
		}
		var snap struct {
			Snapshot model.RawSnapshot `json:"snapshot"`
		}
		json.Unmarshal(raw, &snap)
		ws := ""
		for _, w := range snap.Snapshot.Workspaces {
			if w.Worktree != nil && w.Worktree.CheckoutPath == dir {
				ws = w.WorkspaceID
				break
			}
		}
		for _, p := range snap.Snapshot.Panes {
			if ws == "" && p.Cwd == dir {
				ws = p.WorkspaceID
			}
		}
		if ws != "" {
			in.Workspace = ws
		} else {
			in.NewWorkspace = true
		}
	}
	out, err := Start(rpc, launch, in, StartOptions{
		Verify: func(paneID string) error {
			if err := WaitForDetected(rpc, paneID); err != nil {
				return err
			}
			theirs, onCodex, err := account.PaneHomes(rpc, paneID)
			if err != nil {
				return err
			}
			if theirs != own {
				return errors.New("the agent came up under another Claude account")
			}
			if codexHome != "" && onCodex != codexHome {
				return fmt.Errorf("the agent came up on another Codex home (%s) than this account's (%s)", model.FirstNonEmpty(onCodex, "unknown"), codexHome)
			}
			return nil
		},
	})
	if err != nil {
		return "", "", errors.New("start failed: " + err.Error())
	}
	return out.PaneID, fmt.Sprintf("started %s (pane %s) in %s", out.Name, out.PaneID, where), nil
}

// RemoveWorktree removes a finished worker's worktree, checkout path: the checkout (herdr's worktree.remove, which
// itself refuses uncommitted or untracked files) and its branch, only for a linked worktree of account own with no
// agent left in it, whose branch is merged upstream (an ancestor of origin's default branch, or the head of a merged
// PR, for squash merges). A detached HEAD's checkout goes when its commit is upstream, the branch named in its dir only
// when merged. Anything else is refused and left as is. It says what it removed. rpc reads herdr's state; slow
// (allowing git time) removes the worktree.
func RemoveWorktree(rpc, slow model.Rpc, own, path string) (string, error) {
	dir, _ := filepath.Abs(path)
	refuse := func(why string) (string, error) {
		return "", fmt.Errorf("refused: %s; %s was left as it is", why, dir)
	}
	raw, err := rpc("session.snapshot", nil)
	if err != nil {
		return "", err
	}
	var snap struct {
		Snapshot model.RawSnapshot `json:"snapshot"`
	}
	json.Unmarshal(raw, &snap)
	var ws *model.RawWorkspace
	for i, w := range snap.Snapshot.Workspaces {
		if w.Worktree != nil && w.Worktree.CheckoutPath == dir && w.Worktree.IsLinkedWorktree != nil && *w.Worktree.IsLinkedWorktree {
			ws = &snap.Snapshot.Workspaces[i]
			break
		}
	}
	if ws == nil || ws.Worktree.RepoRoot == "" {
		return refuse("not a linked worktree open in herdr")
	}
	if own == "" || account.OfDir(dir) != own {
		return refuse("it is not under this Claude account")
	}
	if checkoutInUse(snap.Snapshot.Panes, ws.WorkspaceID, dir) {
		return refuse("an agent still runs in it (end it with /exit first)")
	}

	git := func(args ...string) (string, bool) {
		ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
		defer cancel()
		out, err := exec.CommandContext(ctx, "git", append([]string{"-C", dir}, args...)...).Output()
		return string(out), err == nil
	}
	head, _ := git("symbolic-ref", "--short", "HEAD")
	branch := model.JSTrim(head)
	tipOut, _ := git("rev-parse", "HEAD")
	tip := model.JSTrim(tipOut)
	git("fetch", "--quiet", "origin") // best effort: judge against what's upstream now
	up, _ := git("rev-parse", "--abbrev-ref", "origin/HEAD")
	upstream := model.FirstNonEmpty(model.JSTrim(up), "origin/main")
	inUpstream := func(rev string) bool {
		_, ok := git("merge-base", "--is-ancestor", rev, upstream)
		return ok
	}
	// branch at rev is merged: rev is upstream, or the head of a merged PR (a squash merge)
	merged := func(branch, rev string) bool {
		if inUpstream(rev) {
			return true
		}
		ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
		defer cancel()
		gh := exec.CommandContext(ctx, "gh", "pr", "list", "--head", branch, "--state", "merged", "--json", "headRefOid", "--jq", ".[].headRefOid")
		gh.Dir = dir
		out, _ := gh.Output()
		return rev != "" && slices.Contains(strings.Split(string(out), "\n"), rev)
	}
	kept := "" // why a detached HEAD's branch stays
	if branch != "" {
		if !merged(branch, tip) {
			return refuse(branch + " has commits not merged into " + upstream + " (nor the head of a merged PR)")
		}
	} else {
		// detached (a worker that deployed checks out the commit it deployed): the checkout
		// goes once that commit is upstream, the branch it was made for only when that is
		// merged too. That branch is the one its first checkout moved away from, per its
		// HEAD's reflog (git's own record of this worktree), and its dir (<repo>-wt-<branch>)
		// must be named after it (the name alone can't tell feat/x from feat-x)
		if !inUpstream(tip) {
			return refuse("its HEAD is detached at a commit not in " + upstream)
		}
		lp, _ := git("rev-parse", "--path-format=absolute", "--git-path", "logs/HEAD")
		log, _ := os.ReadFile(model.JSTrim(lp))
		lines := strings.Split(string(log), "\n") // oldest first: "<old id> <new id> <who> <when>\t<message>"
		first := ""
		// only a reflog from HEAD's creation (`git worktree add`'s entry, from the null id):
		// with older entries expired (gc keeps the ids), the oldest checkout left needn't be the first
		if old, _, _ := strings.Cut(lines[0], " "); old != "" && strings.Trim(old, "0") == "" {
			for _, l := range lines {
				_, msg, _ := strings.Cut(l, "\t")
				if from, ok := strings.CutPrefix(msg, "checkout: moving from "); ok {
					first, _, _ = strings.Cut(from, " ")
					break
				}
			}
		}
		name, named := strings.CutPrefix(filepath.Base(dir), filepath.Base(ws.Worktree.RepoRoot)+"-wt-")
		btip, isBranch := git("rev-parse", "-q", "--verify", "refs/heads/"+first)
		switch {
		case first == "" || !isBranch || !named || gitx.UnsafePathChars.ReplaceAllString(first, "-") != name:
			kept = "no branch deleted: its reflog and name show no local branch it was made for"
		case !merged(first, model.JSTrim(btip)):
			kept = "branch " + first + " kept: git can't tell it is merged into " + upstream + " (nor gh that it is a merged PR's head)"
		default:
			branch = first
		}
	}

	// herdr closes the worktree's workspace with it, so a shell left there (a worker's pane
	// after /exit) goes too; a shell elsewhere in the dir only loses its cwd
	if _, err := slow("worktree.remove", map[string]any{"workspace_id": ws.WorkspaceID}); err != nil {
		if model.HerdrCode(err) == "dirty_worktree_requires_force" {
			return refuse("it has uncommitted or untracked files")
		}
		return refuse(err.Error())
	}
	if kept != "" {
		return fmt.Sprintf("removed %s (%s)", dir, kept), nil
	}
	// merge verified above (a squash merge isn't an ancestor, so -d would balk)
	del := exec.Command("git", "-C", ws.Worktree.RepoRoot, "branch", "-D", branch)
	var stderr bytes.Buffer
	del.Stderr = &stderr
	if del.Run() != nil {
		return fmt.Sprintf("removed %s (branch %s kept: %s)", dir, branch, model.JSTrim(stderr.String())), nil
	}
	return fmt.Sprintf("removed %s and branch %s", dir, branch), nil
}

// fencedIn is whether dir is in, at or above one of fence's dirs ("" ones skipped), each side as written and as the
// kernel reaches it (realForms).
func fencedIn(dir string, fence []string) bool {
	within := func(p, d string) bool { return p == d || strings.HasPrefix(p, strings.TrimSuffix(d, "/")+"/") }
	for _, f := range fence {
		if f == "" {
			continue
		}
		for _, a := range realForms(dir) {
			for _, b := range realForms(f) {
				if within(a, b) || within(b, a) {
					return true
				}
			}
		}
	}
	return false
}

// realForms is p absolute, and as the kernel reaches it: symlinks resolved, a `..` after one from where it points;
// one that doesn't exist (yet) from the deepest dir above it that does.
func realForms(p string) []string {
	abs, _ := filepath.Abs(p)
	if r, err := filepath.EvalSymlinks(p); err == nil {
		r, _ = filepath.Abs(r)
		return []string{abs, r}
	}
	for d := filepath.Dir(abs); d != filepath.Dir(d); d = filepath.Dir(d) {
		if r, err := filepath.EvalSymlinks(d); err == nil {
			rest, _ := filepath.Rel(d, abs)
			return []string{abs, filepath.Join(r, rest)}
		}
	}
	return []string{abs}
}
