package review

import (
	"bufio"
	"context"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/gitx"
)

// reviewWorktreeDir is where a PR's review worktree goes: next to the checkout it is of (as every new worktree is,
// gitx.PlaceWorktree, so a parent dir's .envrc covers it), `<repo>-wt-review-<n>`.
func reviewWorktreeDir(checkout, prNum string) string {
	return filepath.Join(filepath.Dir(checkout), filepath.Base(checkout)+"-wt-review-"+prNum)
}

// reviewWorktree makes j's worktree (j.Dir) of j.WtRepo's repository, detached at the PR branch's latest commit and
// locked with owner as its reason (the bridge's mark), or moves the one there that has that mark (a review's before, left
// by a bridge that died) to it. Anything else there, a symlink, another bridge's or the user's worktree, is never
// touched: the review is refused. baseRef is the PR's base branch as a ref (gitx.NewerRef).
func reviewWorktree(ctx context.Context, j Job, owner string) (baseRef string, err error) {
	tip, err := reviewTip(ctx, j)
	if err != nil {
		return "", fmt.Errorf("the PR's latest commit can't be read: %w", err)
	}
	if j.Base != "" {
		if baseRef, _, err = gitx.NewerRef(ctx, j.WtRepo, j.Base); err != nil {
			return "", fmt.Errorf("the PR's base branch can't be read: %w", err)
		}
	}
	fi, err := os.Lstat(j.Dir)
	if err != nil {
		// a review's worktree whose dir was deleted by hand: git still has it, locked with owner, and refuses an add there
		// until its entry is cleared (never one locked for another reason: the user's)
		list, _ := gitx.Run(ctx, j.WtRepo, "worktree", "list", "--porcelain", "-z")
		for _, wt := range strings.Split(list, "\x00\x00") {
			if f := strings.Split(wt, "\x00"); slices.Contains(f, "worktree "+j.Dir) && slices.Contains(f, "locked "+owner) {
				gitx.Run(ctx, j.WtRepo, "worktree", "remove", "-f", "-f", j.Dir)
			}
		}
		_, err = gitx.Run(ctx, j.WtRepo, "worktree", "add", "--quiet", "--lock", "--reason", owner, "--detach", j.Dir, tip)
		return baseRef, err
	}
	dirty, err := gitx.Run(ctx, j.Dir, "status", "--porcelain")
	_, onBranch := gitx.Run(ctx, j.Dir, "symbolic-ref", "-q", "HEAD")
	if fi.Mode()&os.ModeSymlink != 0 || err != nil || dirty != "" || onBranch == nil || !ownWorktree(ctx, j, owner) {
		return "", fmt.Errorf("%s is in the way: it isn't a review worktree this bridge made of %s", j.Dir, j.WtRepo)
	}
	_, err = gitx.Run(ctx, j.Dir, "checkout", "--quiet", "--detach", tip)
	return baseRef, err
}

// ownWorktree is whether j.Dir is a worktree of j.WtRepo's repository at its top, locked with owner as its reason.
func ownWorktree(ctx context.Context, j Job, owner string) bool {
	common := func(dir string) string {
		s, _ := gitx.Run(ctx, dir, "rev-parse", "--path-format=absolute", "--git-common-dir")
		return s
	}
	top, _ := gitx.Run(ctx, j.Dir, "rev-parse", "--show-toplevel")
	gitDir, err := gitx.Run(ctx, j.Dir, "rev-parse", "--absolute-git-dir")
	lock, _ := os.ReadFile(filepath.Join(gitDir, "locked"))
	return err == nil && top == j.Dir && common(j.Dir) != "" && common(j.Dir) == common(j.WtRepo) && strings.TrimSpace(string(lock)) == owner
}

// releaseWorktree is a review worktree done with: removed (never with changes in it, nor one the review only joined the
// daemon of: that one's review is another's), and free for the next review of its PR.
func (c *Reviews) releaseWorktree(rv *Review) {
	if rv.WtRepo == "" {
		return
	}
	if port, pid := rv.daemon(); port == 0 || pid != 0 {
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		if ownWorktree(ctx, rv.Job, c.owner) {
			gitx.Run(ctx, rv.WtRepo, "worktree", "unlock", rv.Dir)
			if _, err := gitx.Run(ctx, rv.WtRepo, "worktree", "remove", rv.Dir); err != nil {
				gitx.Run(ctx, rv.WtRepo, "worktree", "lock", "--reason", c.owner, rv.Dir) // still the bridge's
				critLogf("the review worktree %s can't be removed: %s", rv.Dir, err)
			}
		}
	}
	c.mu.Lock()
	delete(c.wtBusy, rv.Dir)
	c.mu.Unlock()
}

// reviewTip is the commit a PR's review worktree shows: its branch's latest (gitx.NewerRef: a worker's commits, pushed or not,
// unless origin's has gone past or apart from them); a fork's PR's as origin has it, refs/pull/<n>/head.
func reviewTip(ctx context.Context, j Job) (string, error) {
	if j.Branch == "" {
		ref := "refs/pull/" + j.PRNum + "/head"
		out, err := gitx.Run(ctx, j.WtRepo, "ls-remote", "origin", ref)
		tip, _, _ := strings.Cut(out, "\t")
		if err != nil || !oidRe.MatchString(tip) {
			return "", fmt.Errorf("origin has no %s", ref)
		}
		if _, err := gitx.Run(ctx, j.WtRepo, "cat-file", "-e", tip+"^{commit}"); err != nil {
			if _, err := gitx.Run(ctx, j.WtRepo, "fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "origin", tip); err != nil {
				return "", err
			}
		}
		return tip, nil
	}
	_, tip, err := gitx.NewerRef(ctx, j.WtRepo, j.Branch)
	return tip, err
}

// a commit's id, as git gives it (sha1 or sha256)
var oidRe = regexp.MustCompile(`^[0-9a-f]{40}([0-9a-f]{24})?$`)

// followComments moves a review worktree (moveReview) once a change to its review's comments has settled for c.settle:
// above all an agent's replies in crit, which come once its fixes are committed (critNext), so they show over the code
// they answer and not at the next round. crit's event stream says when (a reply from any dir is one, checked live on
// 0.23.2), and from a daemon started again after a crash; it ends with the review.
func (c *Reviews) followComments(rv *Review) {
	changed := make(chan struct{}, 1)
	listen := func(port int) {
		req, _ := http.NewRequestWithContext(rv.ctx, http.MethodGet, fmt.Sprintf("http://127.0.0.1:%d/api/events", port), nil)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			return
		}
		defer resp.Body.Close()
		sc := bufio.NewScanner(resp.Body)
		sc.Buffer(nil, 16<<20) // an event's data can be long (a Finish's comments)
		for sc.Scan() {
			if sc.Text() == "event: comments-changed" {
				select {
				case changed <- struct{}{}:
				default:
				}
			}
		}
	}
	go func() {
		for rv.ctx.Err() == nil {
			if port, ok := rv.live(); ok {
				listen(port)
			}
			select { // its daemon gone: listened to again once crit has started again
			case <-rv.ctx.Done():
			case <-time.After(time.Second):
			}
		}
	}()
	for {
		select {
		case <-rv.ctx.Done():
			return
		case <-changed:
		}
		select { // several replies at once: one look
		case <-rv.ctx.Done():
			return
		case <-time.After(c.settle):
		}
		select {
		case <-changed:
		default:
		}
		c.moveReview(rv)
	}
}

// moveReview moves a review worktree of the bridge's to its PR branch's latest commit (reviewTip). crit re-reads a
// checkout at each round and as its page loads, and moves the comments with the change by its diff (checked live on
// 0.23.2: one on a line that moved follows it, one on a line rewritten in place too), which a `crit --pr` review never
// does; an open page shows it from its next round or reload (crit redraws a page's code only then). Nothing for a review
// of an agent's own checkout, nor once the review has ended; a checkout begun is never cut short (ended waits for it).
func (c *Reviews) moveReview(rv *Review) {
	if rv.WtRepo == "" {
		return
	}
	rv.moveMu.Lock()
	defer rv.moveMu.Unlock()
	if rv.ctx.Err() != nil {
		return
	}
	tip, err := reviewTip(rv.ctx, rv.Job)
	if err != nil {
		critLogf("review %s: its branch's latest commit can't be read: %s", rv.ID, err)
		return
	}
	rv.noteHead(tip)
	head, err := gitx.Run(rv.ctx, rv.Dir, "rev-parse", "HEAD")
	if err != nil || head == tip || rv.ctx.Err() != nil {
		return
	}
	if _, err := gitx.Run(context.Background(), rv.Dir, "checkout", "--quiet", "--detach", tip); err != nil {
		critLogf("review %s: its worktree can't move to %s: %s", rv.ID, tip, err)
		return
	}
	critLogf("review %s: now at %s (was %s)", rv.ID, tip, head)
}

// noteHead keeps a review worktree's branch's latest commit as last looked up, for its page's bar.
func (rv *Review) noteHead(tip string) {
	rv.headMu.Lock()
	rv.head, rv.headAt = tip, time.Now()
	rv.headMu.Unlock()
}

// noteServed keeps the commit a review worktree is at as the one crit reads now (its start, a round, its page loading),
// for its page's bar: what the page shows.
func (rv *Review) noteServed() {
	if rv.WtRepo == "" {
		return
	}
	head, _ := gitx.Run(rv.ctx, rv.Dir, "rev-parse", "HEAD")
	rv.headMu.Lock()
	rv.served = head
	rv.headMu.Unlock()
}

// heads is the commit a review worktree's page shows (the one crit last read, noteServed) and its branch's latest
// (reviewTip), looked up again once c.look old: its page's bar, critHeadBar. Both "" for a review of an agent's own
// checkout (it shows its working tree).
func (c *Reviews) heads(rv *Review) (shown, latest string) {
	if rv.WtRepo == "" {
		return "", ""
	}
	rv.headMu.Lock()
	stale := time.Since(rv.headAt) >= c.look
	rv.headMu.Unlock()
	if stale {
		tip, _ := reviewTip(rv.ctx, rv.Job)
		rv.noteHead(tip)
	}
	rv.headMu.Lock()
	defer rv.headMu.Unlock()
	return rv.served, rv.head
}
