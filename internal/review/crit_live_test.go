//go:build critlive

package review

// TestCritLive runs the REAL crit (the one on PATH) through the bridge's reviews (Reviews), on a throwaway repository
// with a bare origin of its own and two stacked PRs, 7 (feat on main) and 8 (feat2 on feat), worked on in one worktree
// (the worker's, on feat2), under a throwaway HOME without ~/.crit (crit's own folders: ~/.crit, or from crit 0.25.0
// its XDG ones there) and a stub gh: nothing reaches GitHub, the user's crit data or their repositories, and nothing is
// shared or pushed by crit. The worker is the test itself, inside the bridge's handover (its "turn"). Never in the
// production binary (the critlive tag); run by hand when crit changes:
//
//	go test -tags critlive -count=1 -run TestCritLive -v ./internal/review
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
//	fresh_home       the review where crit chooses (no --output, critOutput): the bridge makes no ~/.crit (crit 0.25.0 on
//	                 keeps it in its XDG state folder, an older crit in ~/.crit)
//	dir_round        an agent's own checkout's review shows its commit at the next round
//	user_config      and is kept where the user's own config says (its output)
//	stacked_*        each stacked PR shows only its own diff: in review worktrees, and the upper one's checkout against its base
//	project_config   a checkout's .crit.config.json port and output (a PR's) are not used: crit listens on a port of its
//	                 own and keeps its reviews in the bridge's own folder (critOutput)
//	crash_restart    then its daemon killed mid-round: crit is started again as the review was (not crit's own restart,
//	                 which drops --output), a port and pid of its own, the review followed there, its comment kept, the
//	                 project's output still unused

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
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
	// crit 0.25.0 on: its folders the HOME's own (an empty variable is ignored)
	t.Setenv("XDG_CONFIG_HOME", "")
	t.Setenv("XDG_STATE_HOME", "")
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

	state := filepath.Join(tmp, "state") // the bridge's: its own folder for crit's reviews (critOutput)
	c := New(state)
	c.Bin = critBin
	var worker func(text string) bool // the agent a round's comments go to; true: its turn has ended
	c.Deliver = func(_ context.Context, _ Job, text string, _ bool) bool { return worker(text) }
	t.Cleanup(func() { c.StopAll()() })

	api := func(rv *Review, method, path string, body any, out any) {
		t.Helper()
		var rd io.Reader
		if body != nil {
			b, _ := json.Marshal(body)
			rd = bytes.NewReader(b)
		}
		port, _ := rv.daemon() // where it listens now (a restart moves it)
		req, _ := http.NewRequest(method, fmt.Sprintf("http://127.0.0.1:%d%s", port, path), rd)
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
	sess := func(rv *Review) (s session) { api(rv, "GET", "/api/session", nil, &s); return s }
	look := func(rv *Review) { api(rv, "GET", "/api/session?scope=all", nil, nil) } // as the page reads it: crit syncs the checkout
	files := func(rv *Review) (out []string) {
		for _, f := range sess(rv).Files {
			out = append(out, f.Path)
		}
		slices.Sort(out)
		return out
	}
	content := func(rv *Review, path string) string {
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
	comments := func(rv *Review, path string) map[string]comment {
		var cs []comment
		api(rv, "GET", "/api/file/comments?path="+path, nil, &cs)
		out := map[string]comment{}
		for _, c := range cs {
			out[c.ID] = c
		}
		return out
	}
	add := func(rv *Review, path string, line int, body string) string {
		var c comment
		api(rv, "POST", "/api/file/comments?path="+path, map[string]any{"start_line": line, "end_line": line, "side": "new", "body": body, "author": "user"}, &c)
		return c.ID
	}
	// Finish Review, as the page does; once the round's client listens for it (crit misses one before)
	finish := func(rv *Review) { time.Sleep(2 * time.Second); api(rv, "POST", "/api/finish", nil, nil) }
	waitFor := func(d time.Duration, cond func() bool) bool {
		for end := time.Now().Add(d); time.Now().Before(end); time.Sleep(200 * time.Millisecond) {
			if cond() {
				return true
			}
		}
		return cond()
	}
	reply := func(rv *Review, id, text string) {
		run(work, "crit", "comment", "--session", rv.session, "--author", "worker", "--reply-to", id, text)
	}
	at := func(dir string) string { return run(dir, "git", "rev-parse", "HEAD") }
	open := func(j Job) *Review {
		t.Helper()
		ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
		defer cancel()
		rv, err := c.Open(ctx, j)
		if err != nil {
			t.Fatalf("a review of %s %v: %v", j.Dir, j.Args, err)
		}
		return rv
	}
	stop := func(rv *Review) {
		rv.Stop()
		select {
		case <-rv.done:
		case <-time.After(10 * time.Second):
			t.Errorf("review %s didn't end", rv.ID)
		}
	}
	prJob := func(n, branch, base string) Job { // as PRJob makes one for a PR no checkout is on
		return Job{Dir: reviewWorktreeDir(repo, n), Args: []string{"--no-open"}, WtRepo: repo, PRNum: n, Branch: branch, Base: base,
			URL: "https://github.com/o/r/pull/" + n, Desk: "d", Of: "PR " + n}
	}

	// PR 7: no checkout on its branch (its worktree is on feat2), so a review worktree of the bridge's
	pr := open(prJob("7", "feat", "main"))
	c1, c2 := add(pr, "a.txt", 2, "rename bravo"), add(pr, "a.txt", 4, "a note on delta")
	var fixed string
	worker = func(text string) bool {
		if !strings.Contains(text, "Commit your fixes on the branch feat before you answer") {
			t.Errorf("the round's message: %s", text)
		}
		run(work, "git", "checkout", "-q", "feat") // as the worker did: one worktree, two branches
		write(filepath.Join(work, "a.txt"), "zero added\nalpha one\nbravo two renamed\ncharlie three\ndelta four\necho five\nfoxtrot six\n")
		run(work, "git", "commit", "-qam", "fix: rename bravo")
		fixed = at(work)
		run(work, "git", "checkout", "-q", "feat2")
		reply(pr, c1, "renamed in "+fixed)
		reply(pr, c2, "left as is")
		moved := waitFor(15*time.Second, func() bool { return at(pr.Dir) == fixed })
		look(pr)
		cs := comments(pr, "a.txt")
		item("pr_reply", moved && strings.HasPrefix(content(pr, "a.txt"), "zero added\n") && cs[c1].Line == 3 && cs[c2].Line == 5 && sess(pr).Round == 1,
			"worktree at %.7s (the commit %.7s, unpushed), comments at lines %d and %d, round %d", at(pr.Dir), fixed, cs[c1].Line, cs[c2].Line, sess(pr).Round)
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
	worker = func(string) bool { return true }
	finish(pr)
	roundOK = waitFor(30*time.Second, func() bool { return sess(pr).Round == 3 })
	item("pr_origin_ahead", roundOK && at(pr.Dir) == pushed && strings.Contains(content(pr, "a.txt"), "golf seven"),
		"round %d, worktree at %.7s (pushed %.7s)", sess(pr).Round, at(pr.Dir), pushed)
	// pushed again mid-round, answered by no one: its page's bar says it is older; its button moves it, and the page's
	// next read shows the new code, the comments moved with it
	write(filepath.Join(other, "a.txt"), "top line\nzero added\nalpha one\nbravo two renamed\ncharlie three\ndelta four\necho five\nfoxtrot six\ngolf seven\n")
	run(other, "git", "commit", "-qam", "pushed mid-round")
	run(other, "git", "push", "-q", "origin", "feat")
	before, newest := at(pr.Dir), at(other)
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
	_, statErr := os.Stat(pr.Dir)
	item("pr_removed", os.IsNotExist(statErr) && !strings.Contains(run(repo, "git", "worktree", "list"), pr.Dir), "%s: %v", pr.Dir, statErr)
	// a HOME without ~/.crit: the review where crit chooses, the bridge making no ~/.crit: crit 0.25.0 on keeps it in its XDG
	// state folder, an older one in ~/.crit
	exists := func(p string) bool { _, err := os.Stat(p); return err == nil }
	xdgDir, legacyDir := filepath.Join(home, ".local", "state", "crit"), filepath.Join(home, ".crit")
	inXDG, inLegacy := exists(filepath.Join(xdgDir, "reviews", pr.session, "review.json")), exists(filepath.Join(legacyDir, "reviews", pr.session, "review.json"))
	item("fresh_home", inXDG && !exists(legacyDir) || inLegacy && !exists(xdgDir), "in %s %v, in %s %v", xdgDir, inXDG, legacyDir, inLegacy)
	// the user's own output, in either config (crit reads one): where crit keeps a review of a checkout with no config
	own := filepath.Join(tmp, "user-output")
	for _, conf := range []string{filepath.Join(home, ".config", "crit", "config.json"), filepath.Join(home, ".crit.config.json")} {
		os.MkdirAll(filepath.Dir(conf), 0o700)
		write(conf, fmt.Sprintf(`{"output": %q}`, own))
	}

	// an agent's own checkout (the worktree, on feat2, against feat): its commit shows at the next round
	dir := open(Job{Dir: work, Args: []string{"--no-open"}, Base: "feat", PaneID: "p1", Desk: "d", Of: "the changes in " + work})
	d1 := add(dir, "b.txt", 1, "say more")
	worker = func(string) bool {
		write(filepath.Join(work, "b.txt"), "upper, said more\n")
		run(work, "git", "commit", "-qam", "fix: say more")
		reply(dir, d1, "done")
		return true
	}
	finish(dir)
	roundOK = waitFor(30*time.Second, func() bool { return sess(dir).Round == 2 })
	item("dir_round", roundOK && strings.Contains(content(dir, "b.txt"), "said more"), "round %d, b.txt %q", sess(dir).Round, content(dir, "b.txt"))
	_, ownErr := os.Stat(filepath.Join(own, "reviews", dir.session, "review.json"))
	item("user_config", ownErr == nil, "%s: %v", own, ownErr)
	stop(dir)

	// stacked PRs: each its own diff
	for _, k := range []struct {
		name string
		j    Job
		want string
	}{
		{"stacked_pr_lower", prJob("7", "feat", "main"), "a.txt"},
		{"stacked_pr_upper", prJob("8", "feat2", "feat"), "b.txt"},
		{"stacked_dir_upper", Job{Dir: work, Args: []string{"--no-open"}, Base: "feat", PaneID: "p2", Desk: "d"}, "b.txt"},
	} {
		rv := open(k.j)
		got := files(rv)
		item(k.name, slices.Equal(got, []string{k.want}), "files %v", got)
		stop(rv)
	}

	// a checkout's own .crit.config.json (a PR's) chooses neither where crit listens nor where it keeps its reviews
	l, _ := net.Listen("tcp", "127.0.0.1:0")
	port := l.Addr().(*net.TCPAddr).Port
	l.Close()
	out := filepath.Join(tmp, "project-output")
	write(filepath.Join(work, ".crit.config.json"), fmt.Sprintf(`{"port": %d, "output": %q}`, port, out))
	rv := open(Job{Dir: work, Args: []string{"--no-open"}, Base: "feat", PaneID: "p3", Desk: "d"})
	kw := add(rv, "b.txt", 1, "kept where?")
	kept := waitFor(10*time.Second, func() bool { // crit writes the review a moment after the comment
		b, _ := os.ReadFile(filepath.Join(state, "crit", "reviews", rv.session, "review.json"))
		return strings.Contains(string(b), "kept where?")
	})
	_, outErr := os.Stat(out)
	listens, pid := rv.daemon()
	item("project_config", pid != 0 && listens != port && kept && os.IsNotExist(outErr), "daemon %d, port %d (the project's %d), in %s %v, %s: %v",
		pid, listens, port, filepath.Join(state, "crit"), kept, out, outErr)
	// its daemon killed mid-round (a crash): crit is started again as the review first was, never by crit's own restart of
	// the session (it drops --output: the project's would be used), on a port of its own, the review and its comment kept
	syscall.Kill(pid, syscall.SIGKILL)
	restarted := waitFor(30*time.Second, func() bool { p, q := rv.daemon(); return p != listens && q != pid && q != 0 && daemonUp(rv) })
	_, commented := comments(rv, "b.txt")[kw]
	_, live := rv.live()
	_, outErr = os.Stat(out)
	now, npid := rv.daemon()
	item("crash_restart", restarted && commented && live && os.IsNotExist(outErr), "port %d → %d, pid %d → %d, comment kept %v, live %v, %s: %v",
		listens, now, pid, npid, commented, live, out, outErr)
	stop(rv)
	os.Remove(filepath.Join(work, ".crit.config.json"))
}
