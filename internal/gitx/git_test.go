package gitx

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// The ref a review worktree takes of a branch: the local one where it has origin's, else origin's (behind, apart, or
// none here); origin's fetched whatever the clone's refspec (a single-branch clone tracks no other), no FETCH_HEAD written.
func TestNewerRef(t *testing.T) {
	tmp, _ := filepath.EvalSymlinks(t.TempDir())
	git := func(dir string, args ...string) string {
		t.Helper()
		out, err := exec.Command("git", append([]string{"-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com"}, args...)...).Output()
		if err != nil {
			t.Fatalf("git %v: %v", args, err)
		}
		return strings.TrimSpace(string(out))
	}
	origin, full, single := filepath.Join(tmp, "o.git"), filepath.Join(tmp, "full"), filepath.Join(tmp, "single")
	git(tmp, "init", "-q", "--bare", origin)
	git(tmp, "clone", "-q", origin, full)
	git(full, "commit", "-q", "--allow-empty", "-m", "base")
	main := git(full, "symbolic-ref", "--short", "HEAD")
	commit := func(dir, parent, msg string) string {
		return git(dir, "commit-tree", "-p", parent, "-m", msg, parent+"^{tree}")
	}
	c1 := commit(full, "HEAD", "c1")
	git(full, "push", "-q", "origin", "HEAD:refs/heads/"+main, c1+":refs/heads/b")
	git(tmp, "clone", "-q", "--single-branch", "-b", main, origin, single)
	want := func(name, ref, commit string) {
		t.Helper()
		gotRef, gotCommit, err := NewerRef(context.Background(), single, "b")
		if err != nil || gotRef != ref || gotCommit != commit {
			t.Errorf("%s: %s %s %v, want %s %s", name, gotRef, gotCommit, err, ref, commit)
		}
	}
	want("only on origin, a single-branch clone", "origin/b", c1)
	if _, err := os.Stat(filepath.Join(single, ".git", "FETCH_HEAD")); err == nil {
		t.Error("FETCH_HEAD written")
	}
	git(single, "branch", "b", c1)
	want("the same", "b", c1)
	c2 := commit(full, c1, "c2")
	git(full, "push", "-q", "origin", c2+":refs/heads/b")
	want("the local one behind", "origin/b", c2)
	c3 := commit(single, c2, "c3")
	git(single, "branch", "-f", "b", c3)
	want("the local one ahead (work here, unpushed)", "b", c3)
	git(single, "branch", "-f", "b", commit(single, c1, "elsewhere"))
	want("apart (a stale branch of that name)", "origin/b", c2)
	git(single, "branch", "here", c3)
	if ref, commit, err := NewerRef(context.Background(), single, "here"); ref != "here" || commit != c3 || err != nil {
		t.Errorf("only here: %s %s %v", ref, commit, err)
	}
	if _, _, err := NewerRef(context.Background(), single, "none"); err == nil {
		t.Error("a branch nowhere: no error")
	}
}

func TestTopAndOriginDefault(t *testing.T) {
	tmp, _ := filepath.EvalSymlinks(t.TempDir())
	origin, clone := filepath.Join(tmp, "o.git"), filepath.Join(tmp, "clone")
	gitT(t, "init", "-q", "--bare", "-b", "trunk", origin)
	gitT(t, "clone", "-q", origin, clone)
	os.Mkdir(filepath.Join(clone, "sub"), 0o755)
	if got := Top(filepath.Join(clone, "sub")); got != clone {
		t.Errorf("Top of a subdir: %q", got)
	}
	if got := Top(tmp); got != "" {
		t.Errorf("Top outside git: %q", got)
	}
	if got := OriginDefault(clone); got != "" {
		t.Errorf("no origin/HEAD: %q", got)
	}
	gitT(t, "-C", clone, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk")
	if got := OriginDefault(clone); got != "trunk" {
		t.Errorf("OriginDefault: %q", got)
	}
}
