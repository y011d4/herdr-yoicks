//go:build critlive

package bridge

// TestCritLive runs the REAL crit (the one on PATH) through the bridge's reviews (critReviews), on a throwaway repository
// with a bare origin of its own and two stacked PRs, 7 (feat on main) and 8 (feat2 on feat), worked on in one worktree
// (the worker's, on feat2), under a throwaway HOME (crit's ~/.crit) and a stub gh: nothing reaches GitHub, the user's crit
// data or their repositories, and nothing is shared or pushed by crit. The worker is the test itself, inside the bridge's
// handover (its "turn"). Never in the production binary (the critlive tag); run by hand when crit changes:
//
//	go test -tags critlive -count=1 -run TestCritLive -v ./internal/bridge
//
// It prints one `PASS|FAIL <item> <detail>` line per item:
//
//	pr_reply         a PR's review worktree (no checkout on its branch) moves to the worker's commit, unpushed, as it
//	                 replies in crit; the page then shows the new code, the comments moved by its diff, the round the same
//	pr_round         the next round keeps them there (one on a line that moved, one on a line rewritten), with the replies
//	pr_origin_ahead  pushed past the local branch by someone else: the next round is on origin's commit
//	pr_head          pushed again mid-round: its page's bar (heads) says it is older; its button (moveReview) moves it, the
//	                 page's next read shows the new code with the comments moved
//	pr_removed       the review worktree goes with the review
//	dir_round        an agent's own checkout's review shows its commit at the next round
//	stacked_*        each stacked PR shows only its own diff: in review worktrees, and the upper one's checkout against its base

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestCritLive(t *testing.T) {
	critBin, err := exec.LookPath("crit")
	if err != nil {
		t.Skip("crit isn't on PATH")
	}
	tmp, _ := filepath.EvalSymlinks(t.TempDir())
	home, bin := filepath.Join(tmp, "home"), filepath.Join(tmp, "bin")
	os.MkdirAll(home, 0o700)
	os.MkdirAll(bin, 0o700)
	os.WriteFile(filepath.Join(home, ".gitconfig"), []byte("[user]\n\tname = t\n\temail = t@example.invalid\n[init]\n\tdefaultBranch = main\n"), 0o600)
	t.Setenv("HOME", home)
	// gh, as crit may ask it: authenticated, no PR for a checkout's branch
	os.WriteFile(filepath.Join(bin, "gh"), []byte("#!/bin/sh\ncase \"$1 $2\" in \"auth status\") exit 0;; \"pr list\") echo '[]'; exit 0;; esac\nexit 1\n"), 0o755)
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))

	run := func(dir string, name string, args ...string) string {
		t.Helper()
		cmd := exec.Command(name, args...)
		cmd.Dir = dir
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("%s %v in %s: %v %s", name, args, dir, err, out)
		}
		return strings.TrimSpace(string(out))
	}
	write := func(path, text string) { os.WriteFile(path, []byte(text), 0o600) }
	origin := filepath.Join(tmp, "origin.git")
	run(tmp, "git", "init", "-q", "--bare", origin)
	run(origin, "git", "config", "uploadpack.allowAnySHA1InWant", "true")
	url := "file://" + origin
	repo, work := filepath.Join(tmp, "r"), filepath.Join(tmp, "r-wt-work")
	run(tmp, "git", "clone", "-q", url, repo)
	write(filepath.Join(repo, "a.txt"), "alpha one\nbravo two\ncharlie three\ndelta four\necho five\nfoxtrot six\n")
	run(repo, "git", "add", "a.txt")
	run(repo, "git", "commit", "-qm", "base")
	run(repo, "git", "push", "-q", "origin", "main")
	run(repo, "git", "checkout", "-qb", "feat")
	write(filepath.Join(repo, "a.txt"), "alpha one\nbravo two changed\ncharlie three\ndelta four\necho five\nfoxtrot six\n")
	run(repo, "git", "commit", "-qam", "feat: change bravo")
	run(repo, "git", "checkout", "-qb", "feat2")
	write(filepath.Join(repo, "b.txt"), "upper\n")
	run(repo, "git", "add", "b.txt")
	run(repo, "git", "commit", "-qm", "feat2: add b")
	run(repo, "git", "push", "-q", "origin", "feat", "feat2")
	run(repo, "git", "checkout", "-q", "main")
	run(repo, "git", "worktree", "add", "-q", work, "feat2") // both PRs worked on here, on the upper one's branch now

	var failed []string
	item := func(name string, ok bool, detail string, a ...any) {
		verdict := "PASS"
		if !ok {
			verdict, failed = "FAIL", append(failed, name)
		}
		fmt.Printf("%s %s %s\n", verdict, name, fmt.Sprintf(detail, a...))
	}
	defer func() {
		if len(failed) > 0 {
			t.Errorf("failed: %v", failed)
		}
	}()

	c := newCritReviews("")
	c.bin = critBin
	var worker func(rv *critReview, text string) bool // the agent a round's comments go to; true: its turn has ended
	c.deliver = func(_ context.Context, rv *critReview, text string, _ bool) bool { return worker(rv, text) }
	t.Cleanup(func() { c.stopAll()() })

	api := func(rv *critReview, method, path string, body any, out any) {
		t.Helper()
		var rd io.Reader
		if body != nil {
			b, _ := json.Marshal(body)
			rd = bytes.NewReader(b)
		}
		req, _ := http.NewRequest(method, fmt.Sprintf("http://127.0.0.1:%d%s", rv.port, path), rd)
		req.Header.Set("Content-Type", "application/json")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("%s %s: %v", method, path, err)
		}
		defer resp.Body.Close()
		if out != nil {
			json.NewDecoder(resp.Body).Decode(out)
		}
	}
	type session struct {
		Round int `json:"review_round"`
		Files []struct {
			Path string `json:"path"`
		} `json:"files"`
	}
	sess := func(rv *critReview) (s session) { api(rv, "GET", "/api/session", nil, &s); return s }
	look := func(rv *critReview) { api(rv, "GET", "/api/session?scope=all", nil, nil) } // as the page reads it: crit syncs the checkout
	files := func(rv *critReview) (out []string) {
		for _, f := range sess(rv).Files {
			out = append(out, f.Path)
		}
		slices.Sort(out)
		return out
	}
	content := func(rv *critReview, path string) string {
		var f struct{ Content string }
		api(rv, "GET", "/api/file?path="+path, nil, &f)
		return f.Content
	}
	type comment struct {
		ID      string `json:"id"`
		Line    int    `json:"start_line"`
		Drifted bool   `json:"drifted"`
		Replies []struct {
			Body string `json:"body"`
		} `json:"replies"`
	}
	comments := func(rv *critReview, path string) map[string]comment {
		var cs []comment
		api(rv, "GET", "/api/file/comments?path="+path, nil, &cs)
		out := map[string]comment{}
		for _, c := range cs {
			out[c.ID] = c
		}
		return out
	}
	add := func(rv *critReview, path string, line int, body string) string {
		var c comment
		api(rv, "POST", "/api/file/comments?path="+path, map[string]any{"start_line": line, "end_line": line, "side": "new", "body": body, "author": "user"}, &c)
		return c.ID
	}
	// Finish Review, as the page does; once the round's client listens for it (crit misses one before)
	finish := func(rv *critReview) { time.Sleep(2 * time.Second); api(rv, "POST", "/api/finish", nil, nil) }
	waitFor := func(d time.Duration, cond func() bool) bool {
		for end := time.Now().Add(d); time.Now().Before(end); time.Sleep(200 * time.Millisecond) {
			if cond() {
				return true
			}
		}
		return cond()
	}
	reply := func(rv *critReview, id, text string) {
		run(work, "crit", "comment", "--session", rv.session, "--author", "worker", "--reply-to", id, text)
	}
	at := func(dir string) string { return run(dir, "git", "rev-parse", "HEAD") }
	open := func(j critJob) *critReview {
		t.Helper()
		ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
		defer cancel()
		rv, err := c.open(ctx, j)
		if err != nil {
			t.Fatalf("a review of %s %v: %v", j.dir, j.args, err)
		}
		return rv
	}
	stop := func(rv *critReview) {
		rv.stop()
		select {
		case <-rv.done:
		case <-time.After(10 * time.Second):
			t.Errorf("review %s didn't end", rv.id)
		}
	}
	prJob := func(n, branch, base string) critJob { // as critTarget makes one for a PR no checkout is on
		return critJob{dir: reviewWorktreeDir(repo, n), args: []string{"--no-open"}, wtRepo: repo, prNum: n, branch: branch, base: base,
			url: "https://github.com/o/r/pull/" + n, desk: "d", of: "PR " + n}
	}

	// PR 7: no checkout on its branch (its worktree is on feat2), so a review worktree of the bridge's
	pr := open(prJob("7", "feat", "main"))
	c1, c2 := add(pr, "a.txt", 2, "rename bravo"), add(pr, "a.txt", 4, "a note on delta")
	var fixed string
	worker = func(rv *critReview, text string) bool {
		if !strings.Contains(text, "Commit your fixes on the branch feat before you answer") {
			t.Errorf("the round's message: %s", text)
		}
		run(work, "git", "checkout", "-q", "feat") // as the worker did: one worktree, two branches
		write(filepath.Join(work, "a.txt"), "zero added\nalpha one\nbravo two renamed\ncharlie three\ndelta four\necho five\nfoxtrot six\n")
		run(work, "git", "commit", "-qam", "fix: rename bravo")
		fixed = at(work)
		run(work, "git", "checkout", "-q", "feat2")
		reply(rv, c1, "renamed in "+fixed)
		reply(rv, c2, "left as is")
		moved := waitFor(15*time.Second, func() bool { return at(rv.dir) == fixed })
		look(rv)
		cs := comments(rv, "a.txt")
		item("pr_reply", moved && strings.HasPrefix(content(rv, "a.txt"), "zero added\n") && cs[c1].Line == 3 && cs[c2].Line == 5 && sess(rv).Round == 1,
			"worktree at %.7s (the commit %.7s, unpushed), comments at lines %d and %d, round %d", at(rv.dir), fixed, cs[c1].Line, cs[c2].Line, sess(rv).Round)
		return true
	}
	finish(pr)
	roundOK := waitFor(30*time.Second, func() bool { return sess(pr).Round == 2 })
	cs := comments(pr, "a.txt")
	item("pr_round", roundOK && cs[c1].Line == 3 && cs[c2].Line == 5 && len(cs[c1].Replies) == 1 && len(cs[c2].Replies) == 1,
		"round %d, %q at line %d (drifted %v, %d replies), %q at line %d (%d replies)", sess(pr).Round,
		"rename bravo", cs[c1].Line, cs[c1].Drifted, len(cs[c1].Replies), "a note on delta", cs[c2].Line, len(cs[c2].Replies))
	// someone pushes past the local branch: the next round is on origin's
	other := filepath.Join(tmp, "other")
	run(tmp, "git", "clone", "-q", url, other)
	run(other, "git", "fetch", "-q", repo, "feat")
	run(other, "git", "checkout", "-q", "-B", "feat", "FETCH_HEAD")
	write(filepath.Join(other, "a.txt"), "zero added\nalpha one\nbravo two renamed\ncharlie three\ndelta four\necho five\nfoxtrot six\ngolf seven\n")
	run(other, "git", "commit", "-qam", "pushed by someone")
	run(other, "git", "push", "-q", "-f", "origin", "feat")
	pushed := at(other)
	add(pr, "a.txt", 1, "one more")
	worker = func(*critReview, string) bool { return true }
	finish(pr)
	roundOK = waitFor(30*time.Second, func() bool { return sess(pr).Round == 3 })
	item("pr_origin_ahead", roundOK && at(pr.dir) == pushed && strings.Contains(content(pr, "a.txt"), "golf seven"),
		"round %d, worktree at %.7s (pushed %.7s)", sess(pr).Round, at(pr.dir), pushed)
	// pushed again mid-round, answered by no one: its page's bar says it is older; its button moves it, and the page's
	// next read shows the new code, the comments moved with it
	write(filepath.Join(other, "a.txt"), "top line\nzero added\nalpha one\nbravo two renamed\ncharlie three\ndelta four\necho five\nfoxtrot six\ngolf seven\n")
	run(other, "git", "commit", "-qam", "pushed mid-round")
	run(other, "git", "push", "-q", "origin", "feat")
	before, newest := at(pr.dir), at(other)
	c.look = 0
	shown, latest := c.heads(pr)
	c.moveReview(pr)
	pr.noteServed() // the page reloads (through the proxy: its GET /)
	moved, _ := c.heads(pr)
	look(pr)
	cs = comments(pr, "a.txt")
	item("pr_head", shown == before && latest == newest && moved == newest && cs[c1].Line == 4 && cs[c2].Line == 6,
		"shown %.7s, the PR %.7s; after the button %.7s, comments at lines %d and %d", shown, latest, moved, cs[c1].Line, cs[c2].Line)
	stop(pr)
	_, statErr := os.Stat(pr.dir)
	item("pr_removed", os.IsNotExist(statErr) && !strings.Contains(run(repo, "git", "worktree", "list"), pr.dir), "%s: %v", pr.dir, statErr)

	// an agent's own checkout (the worktree, on feat2, against feat): its commit shows at the next round
	dir := open(critJob{dir: work, args: []string{"--no-open"}, base: "feat", paneID: "p1", desk: "d", of: "the changes in " + work})
	d1 := add(dir, "b.txt", 1, "say more")
	worker = func(rv *critReview, _ string) bool {
		write(filepath.Join(work, "b.txt"), "upper, said more\n")
		run(work, "git", "commit", "-qam", "fix: say more")
		reply(rv, d1, "done")
		return true
	}
	finish(dir)
	roundOK = waitFor(30*time.Second, func() bool { return sess(dir).Round == 2 })
	item("dir_round", roundOK && strings.Contains(content(dir, "b.txt"), "said more"), "round %d, b.txt %q", sess(dir).Round, content(dir, "b.txt"))
	stop(dir)

	// stacked PRs: each its own diff
	for _, k := range []struct {
		name string
		j    critJob
		want string
	}{
		{"stacked_pr_lower", prJob("7", "feat", "main"), "a.txt"},
		{"stacked_pr_upper", prJob("8", "feat2", "feat"), "b.txt"},
		{"stacked_dir_upper", critJob{dir: work, args: []string{"--no-open"}, base: "feat", paneID: "p2", desk: "d"}, "b.txt"},
	} {
		rv := open(k.j)
		got := files(rv)
		item(k.name, slices.Equal(got, []string{k.want}), "files %v", got)
		stop(rv)
	}
}
