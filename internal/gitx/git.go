package gitx

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"syscall"
	"time"
)

// Run runs git in dir, no prompt: its output, trimmed. Its error is git's exit, never its words (a remote's url may
// carry a credential). Cut short (ctx), it gets a SIGTERM, on which git removes its lock files and a worktree half made.
func Run(ctx context.Context, dir string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "git", append([]string{"-C", dir}, args...)...)
	cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0")
	cmd.Cancel = func() error { return cmd.Process.Signal(syscall.SIGTERM) }
	cmd.WaitDelay = 5 * time.Second
	out, err := cmd.Output()
	if err != nil {
		return "", fmt.Errorf("git %s: %w", args[0], err)
	}
	return strings.TrimSpace(string(out)), nil
}

// Top is the top of the checkout dir is in ("": none).
func Top(dir string) string {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "git", "-C", dir, "rev-parse", "--show-toplevel").Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

// OriginDefault is origin's default branch in dir's checkout, as its origin/HEAD says ("": not set).
func OriginDefault(dir string) string {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	out, _ := exec.CommandContext(ctx, "git", "-C", dir, "symbolic-ref", "--short", "-q", "refs/remotes/origin/HEAD").Output()
	return strings.TrimPrefix(strings.TrimSpace(string(out)), "origin/")
}

// NewerRef is a branch's ref in repo that a review takes, once origin's has been fetched (into origin/<branch>,
// whatever the clone's refspec, a single-branch one's too; no FETCH_HEAD written, the user's own): the local one where
// it has origin's (work done here, pushed or not) or origin's is missing, else origin's (the local one behind, or apart
// from it: a stale branch of that name, a PR rebased elsewhere). Its name as crit takes it (`b` or `origin/b`), and its
// commit.
func NewerRef(ctx context.Context, repo, branch string) (ref, commit string, err error) {
	Run(ctx, repo, "fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "origin", "+refs/heads/"+branch+":refs/remotes/origin/"+branch)
	local, _ := Run(ctx, repo, "rev-parse", "--verify", "--quiet", "refs/heads/"+branch+"^{commit}")
	remote, _ := Run(ctx, repo, "rev-parse", "--verify", "--quiet", "refs/remotes/origin/"+branch+"^{commit}")
	switch {
	case local == "" && remote == "":
		return "", "", fmt.Errorf("no branch %s, here or on origin", branch)
	case remote == "":
		return branch, local, nil
	case local == "":
		return "origin/" + branch, remote, nil
	}
	if _, err := Run(ctx, repo, "merge-base", "--is-ancestor", remote, local); err == nil {
		return branch, local, nil
	}
	return "origin/" + branch, remote, nil
}
