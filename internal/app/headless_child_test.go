package app

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/desk"
	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/internal/transcript"
	"github.com/y011d4/herdr-yoicks/tools/fakeherdr"
)

func TestHeadlessArgv(t *testing.T) {
	got := headlessArgv("s-1", false, "/st/headless/h.mcp.json", true)
	want := []string{"-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
		"--session-id", "s-1", "--mcp-config", "/st/headless/h.mcp.json", "--strict-mcp-config",
		"--permission-prompt-tool", "mcp__yoicks__approve", "--permission-mode", "manual", "--tools", "AskUserQuestion",
		"--allowedTools", "mcp__yoicks__overview,mcp__yoicks__agent_get,mcp__yoicks__agent_read,mcp__yoicks__agent_prompt,mcp__yoicks__agent_start,mcp__yoicks__worktree_remove,mcp__yoicks__todo"}
	if !slices.Equal(got, want) {
		t.Errorf("new: %v", got)
	}
	if got := headlessArgv("s-1", true, "/m", true); got[6] != "--resume" || got[7] != "s-1" {
		t.Errorf("resume: %v", got)
	}
	// no tools (YOICKS_HEADLESS_NO_TOOLS): approve only
	if got := headlessArgv("s-1", false, "/st/headless/h.mcp.json", false); !slices.Equal(got, want[:len(want)-2]) || !slices.Equal(headlessTools(false), []string{"AskUserQuestion"}) {
		t.Errorf("no tools: %v", got)
	}
	for _, a := range got {
		if a == "--bare" || a == "--dangerously-skip-permissions" {
			t.Errorf("argv has %s", a)
		}
	}
	if !hasMarker(got, "/st/headless/h.mcp.json") || hasMarker(got, "/st/headless/other.mcp.json") {
		t.Error("the marker")
	}
}

func TestHeadlessEnv(t *testing.T) {
	parent := []string{"HOME=/home/u", "PATH=/bin", "USER=u", "LC_ALL=C", "LANG=ja_JP.UTF-8", "TERM=xterm",
		"HERDR_SOCKET_PATH=/s", "HERDR_PANE_ID=p1", "ANTHROPIC_API_KEY=sk", "CLAUDE_CODE_USE_BEDROCK=1", "SECRET=x", "CLAUDE_CONFIG_DIR=/bridge's"}
	got := headlessEnv(parent, map[string]string{"CLAUDE_CONFIG_DIR": "/home/u/.config/claude/work", "HERDR_X": "1", "ANTHROPIC_BASE_URL": "u"})
	want := []string{"HOME=/home/u", "PATH=/bin", "USER=u", "LC_ALL=C", "LANG=ja_JP.UTF-8", "TERM=dumb",
		"CLAUDE_CODE_DISABLE_AUTO_MEMORY=1", "CLAUDE_CONFIG_DIR=/home/u/.config/claude/work"}
	if !slices.Equal(got, want) {
		t.Errorf("got %v", got)
	}
	// the entry's own value wins
	got = headlessEnv(nil, map[string]string{"CLAUDE_CODE_DISABLE_AUTO_MEMORY": "0"})
	if want := []string{"TERM=dumb", "CLAUDE_CODE_DISABLE_AUTO_MEMORY=0"}; !slices.Equal(got, want) {
		t.Errorf("an entry's own: got %v", got)
	}
}

func TestHeadlessBillingChecks(t *testing.T) {
	for content, want := range map[string]string{
		`{"env":{"FOO":"1","ANTHROPIC_API_KEY":"sk"}}`: "env.ANTHROPIC_API_KEY",
		`{"env":{"CLAUDE_CODE_USE_BEDROCK":"1"}}`:      "env.CLAUDE_CODE_USE_BEDROCK",
		`{"apiKeyHelper":"/bin/key"}`:                  "apiKeyHelper",
		`{"apiKeyHelper":"","env":{"FOO":"1"}}`:        "",
		`{"permissions":{"defaultMode":"dontAsk"}}`:    "",
		`{"env":`: "unreadable JSON",
	} {
		if got := settingsBilling([]byte(content)); got != want {
			t.Errorf("%s: %q, want %q", content, got, want)
		}
	}
}

func TestHeadlessOrphans(t *testing.T) {
	marker := "/data/desks/h/state/mcp.json"
	procs := []procArgs{
		{1, []string{"claude", "-p", "--resume", "sid", "--mcp-config", marker}}, // ours, orphaned
		{2, []string{"claude", "--resume", "sid"}},                               // the user's own
		{3, []string{"claude", "-p", "--resume", "other", "--mcp-config", marker}},
	}
	ours, others := heldSession(procs, "sid", marker)
	// a child with the marker is ours whatever its session; another claude only when on it
	if len(ours) != 2 || ours[0].pid != 1 || ours[1].pid != 3 || len(others) != 1 || others[0].pid != 2 {
		t.Errorf("ours %v, others %v", ours, others)
	}
	if ours, others := heldSession(procs, "", marker); len(ours) != 2 || len(others) != 0 {
		t.Errorf("no session: ours %v, others %v", ours, others)
	}
	if orphanTarget(10, 10) != -10 || orphanTarget(10, 4) != 10 {
		t.Error("the group is killed only when the orphan leads it")
	}
	if !regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`).MatchString(newUUID()) {
		t.Error("newUUID")
	}
}

// otherClaude runs a fakeclaude the bridge didn't start, in its own group.
func otherClaude(t *testing.T, args ...string) *exec.Cmd {
	t.Helper()
	cmd := exec.Command(os.Getenv("YOICKS_CLAUDE_BIN"), args...)
	cmd.Dir = t.TempDir()
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	stdin, _ := cmd.StdinPipe()
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { stdin.Close(); cmd.Process.Kill(); cmd.Wait() })
	return cmd
}

// markedHeadlessChild is the pid of a claude carrying the marker of orchestrator name (its
// headless child, from this bridge or an earlier one), 0 for none. Linux only.
func markedHeadlessChild(stateDir, name string) int {
	for _, p := range claudeProcs() {
		if hasMarker(p.argv, hlFile(stateDir, name, "mcp.json")) {
			return p.pid
		}
	}
	return 0
}

func claudeProcsWith(sid string) []procArgs {
	return slices.DeleteFunc(claudeProcs(), func(p procArgs) bool { return !slices.Contains(p.argv, sid) })
}

func TestHeadlessOrphanScan(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("the orphan scan reads /proc: Linux only")
	}
	state := t.TempDir()
	b := startHeadless(t, state, nil, nil)
	b.start(t)
	b.waitStatus(t, "idle")
	b.post(t, "stop", "")
	runs, _ := b.runs(t)
	sid, mcp := runs[0].argv[7], hlFile(state, "h1", "mcp.json")
	run := func(args ...string) *exec.Cmd { return otherClaude(t, args...) }

	// the user's own claude on that session (it has had no message: no --resume of it): never
	// stopped, the start refused
	user := run("-p", "--session-id", sid)
	waitUntil(t, 5*time.Second, "it runs", func() bool { return len(claudeProcsWith(sid)) > 0 })
	if status, body := b.post(t, "start", ""); status != 409 || !strings.Contains(body, "session_in_use") {
		t.Errorf("start: %d %s", status, body)
	}
	if !alive(user.Process.Pid) {
		t.Error("the user's claude was stopped")
	}
	user.Process.Kill()
	user.Wait()

	// an earlier bridge's child (with the marker): stopped, then the start goes on
	orphan := run(headlessArgv(sid, false, mcp, true)...)
	waitUntil(t, 5*time.Second, "it runs", func() bool { return len(claudeProcsWith(sid)) > 0 })
	if pid := markedHeadlessChild(state, "h1"); pid != orphan.Process.Pid {
		t.Errorf("markedHeadlessChild %d, want %d", pid, orphan.Process.Pid)
	}
	// reaped at once, as init reaps a real orphan (the scan waits while it is a zombie)
	gone := make(chan struct{})
	go func() { orphan.Wait(); close(gone) }()
	b.start(t)
	<-gone
	if v := b.waitStatus(t, "idle"); v.PaneID == nil {
		t.Errorf("%+v", v)
	}
	if status, body := b.post(t, "start", ""); status != 409 {
		t.Errorf("a second start: %d %s", status, body)
	}
}

// An earlier bridge's child goes even when this start is refused (an env of its own), at the
// bridge's start and at a Start.
func TestHeadlessReapsOrphansBeforeARefusal(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("the orphan scan reads /proc: Linux only")
	}
	fakeClaudeEnv(t)
	state := t.TempDir()
	os.MkdirAll(filepath.Dir(hlFile(state, "h1", "session.json")), 0o700)
	sid := newUUID()
	os.WriteFile(hlFile(state, "h1", "session.json"), []byte(`{"sessionId":"`+sid+`","wanted":true}`), 0o600)
	orphan := func() chan struct{} {
		cmd := otherClaude(t, headlessArgv(sid, false, hlFile(state, "h1", "mcp.json"), true)...)
		waitUntil(t, 5*time.Second, "it runs", func() bool { return markedHeadlessChild(state, "h1") == cmd.Process.Pid })
		gone := make(chan struct{})
		go func() { cmd.Wait(); close(gone) }()
		return gone
	}
	wait := func(gone chan struct{}, when string) {
		select {
		case <-gone:
		case <-time.After(5 * time.Second):
			t.Errorf("%s: the orphan still runs", when)
		}
	}
	gone := orphan()
	b := startHeadless(t, state, map[string]string{"HOME": "/elsewhere"}, nil)
	b.srv.startHeadless()
	wait(gone, "the bridge's start")

	gone = orphan()
	if status, body := b.post(t, "start", ""); status != 409 || !strings.Contains(body, "env_refused") {
		t.Errorf("start: %d %s", status, body)
	}
	wait(gone, "a start")
}

func TestHeadlessRefusesBilling(t *testing.T) {
	t.Run("an env billing variable is an error before any start", func(t *testing.T) {
		b := startHeadless(t, t.TempDir(), map[string]string{"ANTHROPIC_API_KEY": "sk"}, nil)
		if v := b.view(t); v.Headless.Status != "error" || !hasWarning(v, "billing") {
			t.Fatalf("%+v", v.Headless)
		}
		// it offers nothing, as an array (JSON null would decode to nil): the web reads actions as one
		if w := b.view(t).Headless.Warnings; len(w) != 1 || w[0].Kind != "billing" || w[0].Actions == nil || len(w[0].Actions) != 0 {
			t.Errorf("warnings %+v", w)
		}
		if status, body := b.post(t, "start", ""); status != 409 || !strings.Contains(body, "billing_refused") {
			t.Errorf("start: %d %s", status, body)
		}
		b.srv.startHeadless()()
		if runs, _ := b.runs(t); len(runs) != 0 || b.view(t).PaneID != nil {
			t.Errorf("runs %v", runs)
		}
	})
	t.Run("a home of its own", func(t *testing.T) {
		for _, k := range []string{"HOME", "XDG_CONFIG_HOME"} {
			b := startHeadless(t, t.TempDir(), map[string]string{k: "/elsewhere"}, nil)
			if v := b.view(t); v.Headless.Status != "error" || !hasWarning(v, "env") || !strings.Contains(v.Headless.Warnings[0].Message, k) {
				t.Fatalf("%s: %+v", k, v.Headless)
			}
			if status, body := b.post(t, "start", ""); status != 409 || !strings.Contains(body, "env_refused") {
				t.Errorf("%s: start: %d %s", k, status, body)
			}
		}
		if runs, _ := (&hlBridge{log: os.Getenv("FAKECLAUDE_LOG")}).runs(t); len(runs) != 0 {
			t.Errorf("runs %v", runs)
		}
	})
	t.Run("not a claude.ai subscription", func(t *testing.T) {
		var mu sync.Mutex
		var logged []string
		fakeClaudeEnv(t)
		t.Setenv("FAKECLAUDE_AUTH", "api_key")
		b := startHeadless(t, t.TempDir(), nil, func(h *headlessRunner) {
			h.log = func(f string, a ...any) { mu.Lock(); logged = append(logged, fmt.Sprintf(f, a...)); mu.Unlock() }
		})
		if status, body := b.post(t, "start", ""); status != 409 || !strings.Contains(body, "auth_refused") {
			t.Errorf("start: %d %s", status, body)
		}
		if v := b.view(t); v.Headless.Status != "error" || !hasWarning(v, "auth") {
			t.Errorf("%+v", v.Headless)
		}
		mu.Lock()
		defer mu.Unlock()
		// auth status prints the account's email: only authMethod and subscriptionType are logged
		if all := strings.Join(logged, "\n"); !strings.Contains(all, "authMethod=api_key") || strings.Contains(all, "@") {
			t.Errorf("logged %s", all)
		}
	})
	t.Run("a settings file's env or apiKeyHelper", func(t *testing.T) {
		_, home := fakeClaudeEnv(t)
		state := t.TempDir() // the Desk the second one's file is in
		for _, c := range []struct{ path, content string }{
			{filepath.Join(home, ".claude", "settings.json"), `{"apiKeyHelper":"/bin/key"}`},
			{filepath.Join(desk.OrchestratorDef{Name: "h1"}.In(state).Dir, ".claude", "settings.local.json"), `{"env":{"ANTHROPIC_API_KEY":"sk"}}`},
			{managedSettingsPath, `{"env":{"CLAUDE_CODE_USE_BEDROCK":"1"}}`},
		} {
			os.MkdirAll(filepath.Dir(c.path), 0o700)
			os.WriteFile(c.path, []byte(c.content), 0o600)
			b := startHeadless(t, state, nil, nil)
			if status, body := b.post(t, "start", ""); status != 409 || !strings.Contains(body, c.path) {
				t.Errorf("%s: %d %s", c.path, status, body)
			}
			os.Remove(c.path)
		}
	})
	t.Run("an init that would bill an API key stops it", func(t *testing.T) {
		fakeClaudeEnv(t)
		t.Setenv("FAKECLAUDE_APIKEYSOURCE", "ANTHROPIC_API_KEY")
		b := runningHeadless(t)
		b.send(t, "hello")
		v := b.waitStatus(t, "error")
		if !hasWarning(v, "init") {
			t.Errorf("%+v", v.Headless)
		}
		h := b.srv.headless["h1"]
		waitUntil(t, 5*time.Second, "the child's end", func() bool { h.mu.Lock(); defer h.mu.Unlock(); return h.child == nil })
		h.mu.Lock() // its end and any restart are decided together: none
		restart := h.restartTimer != nil
		h.mu.Unlock()
		if runs, _ := b.runs(t); len(runs) != 1 || alive(runs[0].pid) || restart {
			t.Errorf("runs %v, a restart: %v", runs, restart)
		}
	})
}

func TestHeadlessStateDirUnwritable(t *testing.T) {
	state := t.TempDir()
	dir := filepath.Dir(hlFile(state, "h1", "mcp.json"))
	os.MkdirAll(filepath.Dir(dir), 0o700)
	os.WriteFile(dir, nil, 0o600) // a file where its Desk's state dir goes
	b := startHeadless(t, state, nil, nil)
	if status, body := b.post(t, "start", ""); status != 500 || !strings.Contains(body, "could not write") {
		t.Errorf("start: %d %s", status, body)
	}
	if runs, _ := b.runs(t); len(runs) != 0 {
		t.Errorf("runs %v", runs)
	}
}

// Whether a session can be resumed is where Claude Code looks: any project dir of its account, a
// linked one too, not only its cwd's slug (its dir moved without its project dir), and never another
// account's. The config dir's path has glob characters.
func TestHeadlessHasTranscript(t *testing.T) {
	cfg, outside := filepath.Join(t.TempDir(), "cfg-[w]*"), t.TempDir()
	def := func(dir, cfg string) desk.OrchestratorDef {
		return desk.OrchestratorDef{Name: "h1", Dir: dir, Env: map[string]string{"CLAUDE_CONFIG_DIR": cfg}}
	}
	r := newHeadlessRunner(def(filepath.Join(t.TempDir(), "moved"), cfg), "")
	r.sessionID = newUUID()
	if r.hasTranscript() {
		t.Fatal("a transcript before any")
	}
	os.MkdirAll(filepath.Join(cfg, "projects", "-some-other-dir"), 0o700)
	os.Symlink(outside, filepath.Join(cfg, "projects", "-the-old-dir"))
	os.WriteFile(filepath.Join(outside, r.sessionID+".jsonl"), []byte("{}\n"), 0o600)
	if !r.hasTranscript() {
		t.Error("the transcript in another, linked project dir of the account")
	}
	other := newHeadlessRunner(def(r.def.Dir, t.TempDir()), "")
	other.sessionID = r.sessionID
	if other.hasTranscript() {
		t.Error("a transcript of another account")
	}
	// under its own cwd's slug it needs no listing: a projects dir it may only traverse still counts
	dir, _ := filepath.EvalSymlinks(t.TempDir())
	own := filepath.Join(t.TempDir(), "projects")
	os.MkdirAll(filepath.Join(own, transcript.Slug(dir)), 0o700)
	os.WriteFile(filepath.Join(own, transcript.Slug(dir), r.sessionID+".jsonl"), []byte("{}\n"), 0o600)
	os.Chmod(own, 0o311)
	t.Cleanup(func() { os.Chmod(own, 0o700) })
	here := newHeadlessRunner(def(dir, filepath.Dir(own)), "")
	here.sessionID = r.sessionID
	if !here.hasTranscript() {
		t.Error("the transcript under its cwd's slug, in a projects dir that can't be listed")
	}
}

// A session that never got a message has no transcript, and Claude Code (as the fake) can't resume
// it: a Stop and Start, or a restart, begins it again under the same id instead of crash-looping.
func TestHeadlessRestartsASessionWithNoMessage(t *testing.T) {
	b := runningHeadless(t)
	b.ok(t, "stop", "")
	b.start(t)
	b.waitStatus(t, "idle")
	var runs []procArgs
	waitUntil(t, 5*time.Second, "the second run", func() bool { runs, _ = b.runs(t); return len(runs) == 2 })
	if runs[1].argv[6] != "--session-id" || runs[1].argv[7] != runs[0].argv[7] {
		t.Fatalf("runs %v", runs)
	}
	b.send(t, "hello")
	b.waitStatus(t, "done")
	b.ok(t, "stop", "")
	b.start(t) // now it has a transcript: resumed
	waitUntil(t, 5*time.Second, "the third run", func() bool { runs, _ = b.runs(t); return len(runs) == 3 })
	if runs[2].argv[6] != "--resume" || runs[2].argv[7] != runs[0].argv[7] {
		t.Fatalf("runs %v", runs)
	}
}

// The orchestrator's dir moved without its project dir (the data dir renamed by hand): its session
// is resumed from the old project dir, as Claude Code does, not begun again as a new conversation.
// The account's config dir has glob characters in its path.
func TestHeadlessResumesFromAnotherProjectDir(t *testing.T) {
	cfg := filepath.Join(t.TempDir(), "cfg-[w]*")
	b := startHeadless(t, t.TempDir(), map[string]string{"CLAUDE_CONFIG_DIR": cfg}, nil)
	b.start(t)
	b.waitStatus(t, "idle")
	b.send(t, "hello")
	b.waitStatus(t, "done")
	b.ok(t, "stop", "")
	projects := filepath.Join(cfg, "projects")
	dir, _ := filepath.EvalSymlinks(b.srv.headless[b.name].def.Dir) // the cwd as the child sees it (macOS: /private/var)
	slug := transcript.Slug(dir)
	if err := os.Rename(filepath.Join(projects, slug), filepath.Join(projects, slug+"-old")); err != nil {
		t.Fatal(err)
	}
	b.start(t)
	var runs []procArgs
	waitUntil(t, 5*time.Second, "the second run", func() bool { runs, _ = b.runs(t); return len(runs) == 2 })
	if runs[1].argv[6] != "--resume" || runs[1].argv[7] != runs[0].argv[7] {
		t.Fatalf("runs %v", runs)
	}
	before, _ := os.ReadFile(filepath.Join(projects, slug+"-old", runs[0].argv[7]+".jsonl"))
	b.send(t, "again")
	waitUntil(t, 5*time.Second, "the turn in the old project dir", func() bool {
		after, _ := os.ReadFile(filepath.Join(projects, slug+"-old", runs[0].argv[7]+".jsonl"))
		return len(after) > len(before)
	})
}

// The child is the running one before its first line or its exit: an init at once is
// checked, an exit at once is a crash.
func TestHeadlessChildAtOnce(t *testing.T) {
	// spawn goes on late: its first line (the refused init ends it), or its end, comes before that
	late := func(h *headlessRunner) {
		h.startedHook = func() { // (on the start's goroutine: no t.Fatal here)
			for end := time.Now().Add(10 * time.Second); time.Now().Before(end); time.Sleep(time.Millisecond) {
				h.mu.Lock()
				gone := h.child == nil
				h.mu.Unlock()
				if gone {
					return
				}
			}
			t.Error("the child never ended")
		}
	}
	t.Run("an init at once is checked", func(t *testing.T) {
		fakeClaudeEnv(t)
		t.Setenv("FAKECLAUDE_START", "init")
		t.Setenv("FAKECLAUDE_APIKEYSOURCE", "ANTHROPIC_API_KEY")
		b := startHeadless(t, t.TempDir(), nil, late)
		b.start(t)
		v := b.waitFor(t, "the init refused", func(v model.OrchestratorView) bool { return v.Headless.Status == "error" && v.PaneID == nil })
		if !hasWarning(v, "init") {
			t.Errorf("%+v", v.Headless)
		}
	})
	t.Run("an exit at once is a crash, restarted to the limit", func(t *testing.T) {
		fakeClaudeEnv(t)
		t.Setenv("FAKECLAUDE_START", "exit")
		b := startHeadless(t, t.TempDir(), nil, late)
		b.start(t)
		v := b.waitFor(t, "the restart limit", func(v model.OrchestratorView) bool { b.restartDue(); return v.Headless.Status == "error" })
		if !hasWarning(v, "restart_limit") || v.PaneID != nil {
			t.Errorf("%+v %v", v.Headless, v.PaneID)
		}
		if runs, _ := b.runs(t); len(runs) != 4 {
			t.Errorf("%d runs", len(runs))
		}
	})
}

func TestHeadlessDetectors(t *testing.T) {
	var mu sync.Mutex
	var logged []string
	b := startHeadless(t, t.TempDir(), nil, func(h *headlessRunner) {
		h.log = func(f string, a ...any) { mu.Lock(); logged = append(logged, f); mu.Unlock() }
	})
	h := b.srv.headless["h1"]
	c, _, err := b.dial(t, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer c.CloseNow()
	readUntil(t, c, "state") // registered: Dial returns before the server adds the client
	b.start(t)
	b.waitStatus(t, "idle")
	for _, script := range []string{"unknown", "garbage", "askstdio"} {
		b.send(t, script)
		if script == "askstdio" { // over stdio too, the question is the Desk's to answer
			v := b.waitFor(t, "the question", func(v model.OrchestratorView) bool { return v.Headless.Pending != nil })
			b.post(t, "answer", `{"id":"`+v.Headless.Pending.ID+`","deny":"not now"}`)
		}
		b.waitFor(t, script+" answered", func(v model.OrchestratorView) bool { return v.Headless.Status == "done" })
	}
	b.send(t, "hang")
	v := b.waitFor(t, "the silence warning", func(v model.OrchestratorView) bool {
		if b.clock.Pending(h.silence / 6) { // the silence watch's next look
			b.clock.Advance(h.silence / 6)
		}
		return hasWarning(v, "silent")
	})
	for _, w := range v.Headless.Warnings {
		if w.Kind == "silent" && !slices.Equal(w.Actions, []string{"interrupt", "clear"}) {
			t.Errorf("actions %v", w.Actions)
		}
	}
	b.release(t)
	v = b.waitStatus(t, "done")
	for _, kind := range []string{"unknown_event", "unreadable", "permission_route"} {
		if !hasWarning(v, kind) {
			t.Errorf("no %s warning: %+v", kind, v.Headless.Warnings)
		}
	}
	if hasWarning(v, "silent") {
		t.Error("the silence warning stayed after an event")
	}
	b.waitStdin(t, `"message":"not now"`) // the stdio permission request was answered

	// each kind was alerted once over WS: read up to the agent_status of one more turn's end,
	// queued to the client after every alert before it
	b.send(t, "hello")
	alerts := map[string]int{}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	for dones := 0; dones < 5; { // unknown, garbage, askstdio, hang, hello
		_, data, err := c.Read(ctx)
		if err != nil {
			t.Fatalf("after %d done: %v", dones, err)
		}
		var m struct{ Type, Name, Kind, PaneID, To string }
		json.Unmarshal(data, &m)
		if m.Type == "orchestrator_alert" && m.Name == "h1" {
			alerts[m.Kind]++
		}
		if m.Type == "agent_status" && m.PaneID == "hl:h1" && m.To == "done" {
			dones++
		}
	}
	for _, kind := range []string{"unknown_event", "unreadable", "permission_route", "silent"} {
		if alerts[kind] != 1 {
			t.Errorf("alerts %v", alerts)
			break
		}
	}
	mu.Lock()
	defer mu.Unlock()
	if !slices.ContainsFunc(logged, func(l string) bool { return strings.HasPrefix(l, "auth status") }) {
		t.Errorf("logged %v", logged)
	}
}

func TestHeadlessCrashes(t *testing.T) {
	b := runningHeadless(t)
	for i := 1; i <= 4; i++ {
		b.send(t, "crash")
		if i < 4 { // restarted, and its notice answered
			b.waitFor(t, "a restart", func(v model.OrchestratorView) bool {
				b.restartDue()
				runs, _ := b.runs(t)
				return len(runs) == i+1 && v.Headless.Status == "done"
			})
		}
	}
	v := b.waitStatus(t, "error")
	if !hasWarning(v, "restart_limit") || !strings.Contains(v.Headless.Warnings[len(v.Headless.Warnings)-1].Message, "crashing as asked") {
		t.Fatalf("warnings %+v", v.Headless.Warnings)
	}
	runs, stdin := b.runs(t)
	if len(runs) != 4 {
		t.Fatalf("runs %d", len(runs))
	}
	for _, r := range runs[1:] {
		if r.argv[6] != "--resume" || r.argv[7] != runs[0].argv[7] {
			t.Errorf("a restart without --resume of the session: %v", r.argv)
		}
	}
	// each restart after a crash mid-turn tells it so
	if n := len(slices.DeleteFunc(stdin, func(l string) bool { return !strings.Contains(l, "restarted while you were working") })); n != 3 {
		t.Errorf("%d notices", n)
	}
}

// A child that stopped reading stdin, with a send stuck on it, still stops within the budget.
func TestHeadlessShutdownPastAStuckWrite(t *testing.T) {
	b := runningHeadless(t)
	b.send(t, "deaf")
	b.waitStdin(t, `"content":"deaf"`) // read: it reads nothing more
	h := b.srv.headless["h1"]
	h.mu.Lock()
	c := h.child
	h.mu.Unlock()
	// its stdin pipe filled (the fd is non-blocking, for the poller: a write that can't go in
	// whole answers EAGAIN), so no send's write can end
	raw, err := c.stdin.SyscallConn()
	if err != nil {
		t.Fatal(err)
	}
	raw.Write(func(fd uintptr) bool {
		for chunk := make([]byte, 4096); ; {
			if _, err := syscall.Write(int(fd), chunk); err != nil {
				return true
			}
		}
	})
	sent := make(chan struct{})
	go func() {
		defer close(sent)
		for range 2 { // one stuck in its write, one waiting for the write lock
			b.do(t, "POST", "/api/orchestrators/h1/send", b.token, []byte(`{"text":"x"}`))
		}
	}()
	waitUntil(t, 10*time.Second, "a send stuck in its write", func() bool { return len(c.wlock) == 1 })
	runs, _ := b.runs(t)
	began := time.Now()
	b.srv.shutdownHeadless()
	if d := time.Since(began); d > 2500*time.Millisecond {
		t.Errorf("shutdown took %s", d)
	}
	if alive(runs[0].pid) {
		t.Error("the child outlived the shutdown")
	}
	<-sent
}

// A stop overlapping a write that finishes at once still interrupts the turn first.
func TestHeadlessStopWaitsForAWriteInProgress(t *testing.T) {
	b := runningHeadless(t)
	b.send(t, "slow 30")
	b.waitStatus(t, "working")
	h := b.srv.headless["h1"]
	h.mu.Lock()
	c := h.child
	h.mu.Unlock()
	c.wlock <- struct{}{} // a write in progress, done 50 ms later
	go func() { time.Sleep(50 * time.Millisecond); <-c.wlock }()
	b.srv.shutdownHeadless()
	b.waitStdin(t, `"request_id":"yoicks-stop"`)
}

// A child that outlived its stop (stopChild gave up on it, and a Clear, a Reload or ■ went on to start the next) is let
// go as the next one starts, and its end, seen later, leaves the next one running.
func TestHeadlessChildOutlivingItsStop(t *testing.T) {
	b := runningHeadless(t)
	h := b.srv.headless[b.name]
	b.ok(t, "stop", "")
	// still there, its model change unanswered
	old := &hlChild{cmd: &exec.Cmd{Process: &os.Process{Pid: 1}}, stderr: &model.TailWriter{}, expected: true}
	ack := make(chan string, 1)
	h.mu.Lock()
	h.child, h.acks["yoicks-model-1"], h.switches["yoicks-model-1"] = old, ack, "fake"
	h.mu.Unlock()
	h.op.Lock()
	err := h.start(true) // as a Clear goes on once stopChild has given up
	h.op.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	select {
	case _, open := <-ack:
		if open {
			t.Error("its model change answered as if it had gone through")
		}
	default:
		t.Error("its model change still waits")
	}
	h.mu.Lock()
	switches := len(h.switches)
	h.mu.Unlock()
	if switches != 0 {
		t.Errorf("%d model changes pending", switches)
	}
	h.mu.Lock()
	h.acks["yoicks-model-2"] = make(chan string, 1) // the next child's own
	h.mu.Unlock()
	h.exited(old, nil) // its end, at last
	h.mu.Lock()
	acks := len(h.acks)
	h.mu.Unlock()
	if v := b.view(t); v.PaneID == nil || v.Headless.Status != "idle" || acks != 1 {
		t.Errorf("the next child after its end: %v %+v, %d acks", v.PaneID, v.Headless, acks)
	}
}

// A shutdown between a crash and its restart: the restart never comes.
func TestHeadlessShutdownStopsARestart(t *testing.T) {
	r, clock := newHeadlessRunner(desk.OrchestratorDef{Name: "h1"}.In(t.TempDir()), ""), fakeherdr.NewFakeClock()
	restarted := make(chan struct{})
	r.restartTimer = clock.AfterFunc(time.Second, func() { close(restarted) })
	r.Shutdown()
	clock.Advance(time.Second)
	select {
	case <-restarted:
		t.Error("restarted after the shutdown")
	default:
	}
}
