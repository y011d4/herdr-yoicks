package app

import (
	"bytes"
	"io"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"testing/fstest"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/activity"
	"github.com/y011d4/herdr-yoicks/internal/desk"
	"github.com/y011d4/herdr-yoicks/internal/herdr"
	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/internal/notify"
	"github.com/y011d4/herdr-yoicks/internal/review"
	"github.com/y011d4/herdr-yoicks/internal/schedule"
	"github.com/y011d4/herdr-yoicks/internal/todo"
)

// testLog is where logf and the packages' Logf go in tests (one log, as in production), and none is assigned again
// after TestMain: a goroutine still logging as a test ends (an agent.list in flight when the fake herdr closes)
// would race the swap and its restore. A test reads the log with captureLog, whose SetOutput is synchronized
// with the logging.
var testLog = log.New(io.Discard, "", 0)

type logCapture struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (c *logCapture) Write(p []byte) (int, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.buf.Write(p)
}

// String is the log so far, a line to each message.
func (c *logCapture) String() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.buf.String()
}

// captureLog collects the log until the test ends.
func captureLog(t *testing.T) *logCapture {
	t.Helper()
	c := &logCapture{}
	testLog.SetOutput(c)
	t.Cleanup(func() { testLog.SetOutput(io.Discard) })
	return c
}

func TestMain(m *testing.M) {
	logf = testLog.Printf
	herdr.Logf, activity.Logf, schedule.Logf, todo.Logf, desk.Logf, review.Logf = testLog.Printf, testLog.Printf, testLog.Printf, testLog.Printf, testLog.Printf, testLog.Printf
	notify.Logf = testLog.Printf
	code := m.Run()
	if fakeClaudeDir != "" {
		os.RemoveAll(fakeClaudeDir)
	}
	os.Exit(code)
}

// waitFor polls cond.
func waitFor(t *testing.T, cond func() bool) {
	t.Helper()
	for end := time.Now().Add(5 * time.Second); !cond(); time.Sleep(time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("timed out")
		}
	}
}

// gitT runs git for a test fixture, independent of the machine's git config.
func gitT(t *testing.T, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Env = append(os.Environ(), "GIT_CONFIG_NOSYSTEM=1", "GIT_CONFIG_GLOBAL=/dev/null",
		"GIT_AUTHOR_NAME=t", "GIT_AUTHOR_EMAIL=t@t", "GIT_COMMITTER_NAME=t", "GIT_COMMITTER_EMAIL=t@t")
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %v: %v\n%s", args, err, out)
	}
	return string(out)
}

// gitRepo is a new git checkout (no commit), where agent_start may start a worker.
func gitRepo(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	gitT(t, "init", "-q", dir)
	return dir
}

// withWorktrees' Resolve looks up each workspace's path (a herdr-tagged one's checkout path, not its cwd) and calls
// changed once the cache has it; its Enrich then gives the state the branch.
func TestWithWorktrees(t *testing.T) {
	dir := t.TempDir()
	for _, r := range []string{"a", "b"} {
		gitT(t, "init", "-q", "-b", "topic", filepath.Join(dir, r))
		gitT(t, "-C", filepath.Join(dir, r), "commit", "-q", "--allow-empty", "-m", "i")
	}
	tagged := &model.WorktreeInfo{RepoKey: "k", RepoName: "b", RepoRoot: "/b", CheckoutPath: filepath.Join(dir, "b")}
	st := &model.State{Workspaces: []*model.WorkspaceNode{
		{WorkspaceID: "w1", Cwd: model.Strp(filepath.Join(dir, "a"))},
		{WorkspaceID: "w2", Cwd: model.Strp(filepath.Join(dir, "gone")), Worktree: tagged},
	}}
	cb := withWorktrees(herdr.Callbacks{})
	changed := make(chan struct{}, 1)
	cb.Resolve(st, func() { changed <- struct{}{} })
	select {
	case <-changed:
	case <-time.After(10 * time.Second):
		t.Fatal("changed never called")
	}
	for _, ws := range cb.Enrich(st).Workspaces {
		if ws.Worktree == nil || ws.Worktree.Branch == nil || *ws.Worktree.Branch != "topic" {
			t.Errorf("%s: worktree %+v, want branch topic", ws.WorkspaceID, ws.Worktree)
		}
	}
}

// A binary built before the web UI (embed.go's placeholder only) doesn't start a bridge; nor does a dev web dir without
// the build (Vite between its emptying and its writes), which is named.
func TestServeNeedsTheWebUI(t *testing.T) {
	t.Setenv("YOICKS_WEB_DIR", "")
	if err := Serve(fstest.MapFS{"dist-placeholder.txt": {}}, ""); err == nil || !strings.Contains(err.Error(), "this binary has no web UI") {
		t.Fatalf("Serve without index.html: %v, want the no web UI error", err)
	}
	t.Setenv("YOICKS_WEB_DIR", "/w/dist")
	if err := Serve(fstest.MapFS{}, ""); err == nil || !strings.Contains(err.Error(), "no web UI in YOICKS_WEB_DIR (/w/dist)") {
		t.Fatalf("Serve with an empty YOICKS_WEB_DIR: %v", err)
	}
}
