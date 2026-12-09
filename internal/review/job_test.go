package review

import (
	"errors"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"testing"

	"github.com/y011d4/herdr-yoicks/internal/account"
	"github.com/y011d4/herdr-yoicks/internal/model"
)

// ghSays puts first on PATH a gh that runs script (sh): what the user's gh says.
func ghSays(t *testing.T, script string) {
	bin := t.TempDir()
	os.WriteFile(filepath.Join(bin, "gh"), []byte("#!/bin/sh\n"+script+"\n"), 0o755)
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
}

// A PR's review runs in the checkout on its branch (its worker's), as an agent's does (a stacked one's against its
// base); with none on it, or a fork's, in a review worktree next to its repo's first checkout. gh must say its branches.
func TestPRJob(t *testing.T) {
	r := repo(t)
	git(t, r, "remote", "add", "origin", "https://github.com/o/r")
	git(t, r, "commit", "-q", "--allow-empty", "-m", "base")
	parent, _ := filepath.EvalSymlinks(t.TempDir())
	wt := filepath.Join(parent, "r-wt-feat")
	git(t, r, "worktree", "add", "-q", "-b", "feat", wt)
	feat := "feat"
	st := &model.State{Workspaces: []*model.WorkspaceNode{
		{Worktree: &model.WorktreeInfo{RepoKey: r, CheckoutPath: wt, Branch: &feat, IsLinkedWorktree: true}},
		{Worktree: &model.WorktreeInfo{RepoKey: r, CheckoutPath: r}},
	}}
	said := filepath.Join(t.TempDir(), "said")
	ghSays(t, `cat "`+said+`" 2>/dev/null`)
	in := Job{URL: "https://github.com/o/r/pull/7", Desk: "h1", Account: account.ForConfigDir("", ""), Of: "x"}
	job := func(dir, base, wtRepo, branch string) Job {
		j := in
		j.Dir, j.Args, j.Base, j.WtRepo, j.Branch = dir, []string{"--no-open"}, base, wtRepo, branch
		if wtRepo != "" {
			j.PRNum = "7"
		}
		return j
	}
	inWorktree := reviewWorktreeDir(r, "7")
	for _, k := range []struct {
		gh   string
		want Job
		code string
	}{
		{"feat main false", job(wt, "", "", ""), ""},
		{"feat parent false", job(wt, "parent", "", ""), ""},
		{"other main false", job(inWorktree, "main", r, "other"), ""},
		{"feat main true", job(inWorktree, "main", r, ""), ""}, // a fork's: never a checkout here
		{"", Job{}, "gh_failed"},
		{"-x main false", Job{}, "gh_failed"}, // a name git would take for an option
	} {
		os.WriteFile(said, []byte(k.gh+"\n"), 0o600)
		got, err := New("").PRJob(st, in)
		var le *model.LifecycleError
		if k.code == "" && (err != nil || !reflect.DeepEqual(got, k.want)) || k.code != "" && (!errors.As(err, &le) || le.Code != k.code) {
			t.Errorf("gh says %q: %+v %v, want %+v %s", k.gh, got, err, k.want, k.code)
		}
	}
	other := in
	other.URL = "https://github.com/o/x/pull/1"
	if _, err := New("").PRJob(st, other); err == nil || err.(*model.LifecycleError).Code != "no_checkout" || err.(*model.LifecycleError).Status != http.StatusNotFound || err.Error() != "no checkout of o/x is open in herdr" {
		t.Errorf("no checkout: %v", err)
	}
}

// checkoutsOf finds a repo's checkouts by their origin, whatever its host's name.
func TestCheckoutsOf(t *testing.T) {
	mk := func(origin string) string {
		d := t.TempDir()
		exec.Command("git", "-C", d, "init", "-q").Run()
		exec.Command("git", "-C", d, "remote", "add", "origin", origin).Run()
		return d
	}
	a, b, c := mk("git@gh-alias:O/R.git"), mk("https://github.com/o/other"), mk("https://github.com/o/r")
	ws := func(dir string, linked bool) *model.WorkspaceNode {
		return &model.WorkspaceNode{Worktree: &model.WorktreeInfo{RepoKey: dir, CheckoutPath: dir, IsLinkedWorktree: linked}}
	}
	st := &model.State{Workspaces: []*model.WorkspaceNode{ws(c, true), ws(a, false), ws(b, false), ws(a, false), {}}}
	var got []string
	for _, w := range checkoutsOf(st, "o", "r") {
		got = append(got, w.CheckoutPath)
	}
	if !slices.Equal(got, []string{a, c}) {
		t.Errorf("got %v, want %v", got, []string{a, c})
	}
}

// What an Approve pushes: the checkout's branch, never origin's default (main or master while origin/HEAD isn't set), a
// detached HEAD or a name git push would read as a forced refspec; a review worktree's: its PR's branch.
func TestPushBranch(t *testing.T) {
	r := repo(t)
	git(t, r, "commit", "-q", "--allow-empty", "-m", "base")
	on := func(branch string) Job {
		t.Helper()
		git(t, r, "checkout", "-q", "-B", branch)
		return Job{Dir: r, Args: []string{"--no-open"}}
	}
	for branch, want := range map[string]string{"feat/a-1.2": "feat/a-1.2", "main": "", "master": "", "trunk": "trunk", "a$(b)+c": "a$(b)+c", "+x": ""} {
		if got := pushBranch(on(branch)); got != want {
			t.Errorf("on %s with no origin/HEAD: %q, want %q", branch, got, want)
		}
	}
	git(t, r, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk")
	for branch, want := range map[string]string{"trunk": "", "main": "main", "side": "side"} {
		if got := pushBranch(on(branch)); got != want {
			t.Errorf("on %s with origin's default trunk: %q, want %q", branch, got, want)
		}
	}
	git(t, r, "checkout", "-q", "--detach")
	if got := pushBranch(Job{Dir: r, Args: []string{"--no-open"}}); got != "" {
		t.Errorf("a detached HEAD: %q", got)
	}
	// a review worktree of the bridge's (detached): its PR's branch; none for a fork's, nor one git push would misread
	for branch, want := range map[string]string{"feat": "feat", "": "", "+x": "", "-x": ""} {
		if got := pushBranch(Job{Dir: r, Args: []string{"--no-open"}, WtRepo: r, Branch: branch}); got != want {
			t.Errorf("a review worktree's on %q: %q, want %q", branch, got, want)
		}
	}
}
