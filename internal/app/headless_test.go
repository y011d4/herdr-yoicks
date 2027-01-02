package app

// Headless orchestrators through the bridge, against tools/fakeclaude (never a real Claude) and a
// fake herdr: the harness, then the runner's own flows. The other parts' tests are beside them
// (headless_child_test.go, headless_outbox_test.go, …).

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"image/png"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/y011d4/herdr-yoicks/internal/activity"
	"github.com/y011d4/herdr-yoicks/internal/desk"
	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/tools/fakeherdr"
)

type hlBridge struct {
	*testBridge
	log  string // FAKECLAUDE_LOG
	home string
	name string // its orchestrator
	// the runner's timers and its herdr's waits: time moves only when the test moves it
	clock *fakeherdr.FakeClock
	gate  *interruptGate // its runner's approveHook (startHeadless's)
}

// interruptGate gives an interrupt with a question pending a real model's pace (during):
// Interrupt refuses the question before it writes the interrupt, and fakeclaude, answered, would
// end its turn done before reading the interrupt, where Claude Code would be in its next API call
// when the interrupt lands. While one is in flight, an approve call waits at its start and at its
// answer: held until the interrupt is answered, the refusal comes after it.
type interruptGate struct {
	mu   sync.Mutex
	open chan struct{} // closed once the interrupt in flight has returned; nil: none in flight
}

func (g *interruptGate) wait() {
	g.mu.Lock()
	ch := g.open
	g.mu.Unlock()
	if ch != nil {
		<-ch
	}
}

func (g *interruptGate) during(f func()) {
	ch := make(chan struct{})
	g.mu.Lock()
	g.open = ch
	g.mu.Unlock()
	defer func() {
		g.mu.Lock()
		g.open = nil
		g.mu.Unlock()
		close(ch)
	}()
	f()
}

// tools/fakeclaude, built once for the package as fakeClaudeDir/claude (the orphan scan
// looks for that name); TestMain removes the dir
var (
	fakeClaudeOnce sync.Once
	fakeClaudeDir  string
	fakeClaudeErr  error
)

// fakeClaudeEnv points the bridge at fakeclaude, with a fresh HOME.
func fakeClaudeEnv(t *testing.T) (log, home string) {
	t.Helper()
	fakeClaudeOnce.Do(func() {
		if fakeClaudeDir, fakeClaudeErr = os.MkdirTemp("", "fakeclaude"); fakeClaudeErr != nil {
			return
		}
		// its default version the newest supported one: no version warning, whatever the list holds
		build := exec.Command("go", "build", "-ldflags=-X main.defaultVersion="+newestSupported(), "-o", filepath.Join(fakeClaudeDir, "claude"), "./tools/fakeclaude")
		build.Dir = filepath.Join("..", "..")
		if out, err := build.CombinedOutput(); err != nil {
			fakeClaudeErr = fmt.Errorf("%v\n%s", err, out)
		}
	})
	if fakeClaudeErr != nil {
		t.Fatalf("building fakeclaude: %v", fakeClaudeErr)
	}
	bin := filepath.Join(fakeClaudeDir, "claude")
	dir := t.TempDir()
	home = filepath.Join(dir, "home")
	os.MkdirAll(home, 0o700)
	log = filepath.Join(dir, "fakeclaude.log")
	t.Setenv("YOICKS_CLAUDE_BIN", bin)
	t.Setenv("HOME", home)
	t.Setenv("CLAUDE_CONFIG_DIR", "")
	t.Setenv("FAKECLAUDE_LOG", log)
	old := managedSettingsPath
	managedSettingsPath = filepath.Join(dir, "managed-settings.json")
	t.Cleanup(func() { managedSettingsPath = old })
	return log, home
}

// startHeadless runs a bridge with one headless orchestrator, h1 (or the name hlName says), on fakeclaude.
func startHeadless(t *testing.T, stateDir string, env map[string]string, tweak func(*headlessRunner)) *hlBridge {
	t.Helper()
	return startHeadlessAs(t, stateDir, env, desk.OrchestratorDef{}, tweak)
}

// startHeadlessAs is startHeadless with how its orchestrator runs (as: AnyBilling, Command and Tools).
func startHeadlessAs(t *testing.T, stateDir string, env map[string]string, as desk.OrchestratorDef, tweak func(*headlessRunner)) *hlBridge {
	t.Helper()
	log, home := os.Getenv("FAKECLAUDE_LOG"), os.Getenv("HOME")
	if !strings.HasSuffix(log, "fakeclaude.log") {
		log, home = fakeClaudeEnv(t)
	}
	if env == nil {
		env = map[string]string{}
	}
	// fakeclaude's settings reach it as the entry's env does (the bridge's own env is allowlisted)
	for _, kv := range os.Environ() {
		if k, v, _ := strings.Cut(kv, "="); strings.HasPrefix(k, "FAKECLAUDE_") {
			env[k] = v
		}
	}
	name := model.FirstNonEmpty(os.Getenv("HLNAME"), "h1")
	as.Name, as.Label, as.Env = name, "H1", env
	def := as.In(stateDir) // its Desk in the test's own dir
	clock, gate := fakeherdr.NewFakeClock(), &interruptGate{}
	b := startBridge(t, desk.Config{StateDir: stateDir, DataDir: stateDir, Orchestrators: []desk.OrchestratorDef{def}}, nil, func(s *server) {
		h := s.headless[name]
		h.clock = clock
		h.restartDelays = []time.Duration{50 * time.Millisecond, 50 * time.Millisecond, 50 * time.Millisecond}
		h.approveHook = gate.wait
		if tweak != nil {
			tweak(h)
		}
	})
	b.world.SetClock(clock)
	t.Cleanup(b.srv.shutdownHeadless) // before the bridge's own cleanup (LIFO)
	return &hlBridge{b, log, home, name, clock, gate}
}

// hlFile is one of orchestrator name's state files in the Desk startHeadless gives it, under stateDir.
func hlFile(stateDir, name, file string) string {
	return desk.OrchestratorDef{Name: name}.In(stateDir).StateFile(file)
}

// waiting waits until something waits d from now on the clock (what names it).
func (b *hlBridge) waiting(t *testing.T, what string, d time.Duration) {
	t.Helper()
	clockWaiting(t, b.clock, what, d)
}

// pass moves the clock d on once something waits d from now.
func (b *hlBridge) pass(t *testing.T, what string, d time.Duration) {
	t.Helper()
	pass(t, b.clock, what, d)
}

// restartDue moves the clock past a restart's delay when one is due after a crash (false: none is).
func (b *hlBridge) restartDue() bool {
	h := b.srv.headless[b.name]
	h.mu.Lock()
	var d time.Duration
	if h.restartTimer != nil {
		d = h.restartDelays[len(h.crashes)-1]
	}
	h.mu.Unlock()
	if d > 0 {
		b.clock.Advance(d)
	}
	return d > 0
}

// runningHeadless is startHeadless's bridge in a dir of its own, its orchestrator started and idle.
func runningHeadless(t *testing.T) *hlBridge {
	t.Helper()
	b := startHeadless(t, t.TempDir(), nil, nil)
	b.start(t)
	b.waitStatus(t, "idle")
	return b
}

func (b *hlBridge) post(t *testing.T, action, body string) (int, string) {
	t.Helper()
	status, out, _ := b.do(t, "POST", "/api/orchestrators/"+b.name+"/"+action, b.token, []byte(body))
	return status, out
}

// ok posts body to the orchestrator's action, which must answer 200.
func (b *hlBridge) ok(t *testing.T, action, body string) {
	t.Helper()
	if status, out := b.post(t, action, body); status != 200 {
		t.Fatalf("%s %s: %d %s", action, body, status, out)
	}
}

func (b *hlBridge) view(t *testing.T) model.OrchestratorView {
	t.Helper()
	_, body, _ := b.do(t, "GET", "/api/state", b.token, nil)
	var st struct{ Orchestrators []model.OrchestratorView }
	if err := json.Unmarshal([]byte(body), &st); err != nil || len(st.Orchestrators) != 1 {
		t.Fatalf("state %s: %v", body, err)
	}
	return st.Orchestrators[0]
}

func (b *hlBridge) waitFor(t *testing.T, what string, ok func(v model.OrchestratorView) bool) model.OrchestratorView {
	t.Helper()
	var v model.OrchestratorView
	waitUntil(t, 10*time.Second, what, func() bool { v = b.view(t); return ok(v) })
	return v
}

func (b *hlBridge) waitStatus(t *testing.T, status string) model.OrchestratorView {
	t.Helper()
	return b.waitFor(t, "status "+status, func(v model.OrchestratorView) bool { return v.Headless != nil && v.Headless.Status == status })
}

func (b *hlBridge) start(t *testing.T) {
	t.Helper()
	if status, body := b.post(t, "start", ""); status != 200 || body != `{"ok":true,"paneId":"hl:`+b.name+`","name":"`+b.name+`"}` {
		t.Fatalf("start: %d %s", status, body)
	}
}

func (b *hlBridge) send(t *testing.T, text string) {
	t.Helper()
	body, _ := json.Marshal(map[string]string{"text": text})
	b.ok(t, "send", string(body))
}

// runs is fakeclaude's -p runs (pid, argv), in order; stdin its stdin lines.
func (b *hlBridge) runs(t *testing.T) (runs []procArgs, stdin []string) {
	t.Helper()
	f, err := os.Open(b.log)
	if err != nil {
		return nil, nil
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	sc.Buffer(nil, 1<<20)
	for sc.Scan() {
		var l struct {
			Pid   int
			Argv  []string
			Stdin *string
		}
		json.Unmarshal(sc.Bytes(), &l)
		if l.Stdin != nil {
			stdin = append(stdin, *l.Stdin)
		} else if slices.Contains(l.Argv, "-p") {
			runs = append(runs, procArgs{l.Pid, l.Argv})
		}
	}
	return runs, stdin
}

func (b *hlBridge) waitStdin(t *testing.T, substr string) {
	t.Helper()
	waitUntil(t, 10*time.Second, "stdin gets "+substr, func() bool {
		_, in := b.runs(t)
		return slices.ContainsFunc(in, func(l string) bool { return strings.Contains(l, substr) })
	})
}

// release lets the running child's held turn (hang, hold) go on.
func (b *hlBridge) release(t *testing.T) {
	t.Helper()
	h := b.srv.headless[b.name]
	h.mu.Lock()
	c := h.child
	h.mu.Unlock()
	if c == nil {
		t.Fatal("no child to release")
	}
	// it catches the signal from its first log line on
	pid := c.cmd.Process.Pid
	waitUntil(t, 10*time.Second, "the child's first log line", func() bool {
		runs, _ := b.runs(t)
		return slices.ContainsFunc(runs, func(r procArgs) bool { return r.pid == pid })
	})
	if err := c.cmd.Process.Signal(syscall.SIGUSR1); err != nil {
		t.Fatal(err)
	}
}

// restarted crashes the child and waits for its automatic restart to come up.
func (b *hlBridge) restarted(t *testing.T) {
	t.Helper()
	b.send(t, "crash")
	waitUntil(t, 10*time.Second, "the restart", b.restartDue) // the crash seen, its delay passed: started again
	b.waitFor(t, "the new child up", func(v model.OrchestratorView) bool { return v.Headless.Status == "idle" || v.Headless.Status == "done" })
}

func alive(pid int) bool { return syscall.Kill(pid, 0) == nil }

func hasWarning(v model.OrchestratorView, kind string) bool {
	return v.Headless != nil && slices.ContainsFunc(v.Headless.Warnings, func(w model.HeadlessWarning) bool { return w.Kind == kind })
}

// needsAccounts skips a test whose worker must pass the account check: a pane's Claude account
// is read from /proc (Linux only; macOS's needs sysctl, a CLAUDE.md follow-up).
func needsAccounts(t *testing.T) {
	t.Helper()
	if runtime.GOOS != "linux" {
		t.Skip("a worker's Claude account is read from /proc: Linux only")
	}
}

// stdinContent is a message of that text as the bridge writes it to its child (JSON: > is escaped).
func stdinContent(text string) string {
	b, _ := json.Marshal(text)
	return `"content":` + string(b)
}

func TestHeadlessTurn(t *testing.T) {
	b := startHeadless(t, t.TempDir(), nil, nil)
	// its agents: its account's, stopped or not
	if v := b.waitFor(t, "its agents", func(v model.OrchestratorView) bool { return v.Agents != nil }); v.PaneID != nil || v.Headless.Status != "stopped" {
		t.Fatalf("before the start: %+v", v)
	}
	b.start(t)
	v := b.waitStatus(t, "idle")
	if v.PaneID == nil || *v.PaneID != "hl:h1" || v.Headless.CompletionSeq != 0 || v.Headless.Pending != nil {
		t.Fatalf("started: %+v", v)
	}
	b.send(t, "hang")
	if v := b.view(t); v.Headless.Status != "working" {
		t.Errorf("after the send: %s", v.Headless.Status)
	}
	b.release(t)
	v = b.waitStatus(t, "done")
	if v.Headless.CompletionSeq != 1 || v.Headless.Usage == nil || v.Headless.Usage.FiveHour.Utilization != 0.25 ||
		v.Headless.Usage.ContextPct == nil || *v.Headless.Usage.ContextPct != 1 || len(v.Headless.Warnings) != 0 {
		t.Fatalf("done: %+v %+v", v.Headless, v.Headless.Usage)
	}

	// the chat: the transcript fakeclaude wrote, through the pane transcript route
	waitUntil(t, 5*time.Second, "the transcript", func() bool {
		_, body, _ := b.do(t, "GET", "/api/panes/hl:h1/transcript", b.token, nil)
		return strings.Contains(body, `"available":true`) && strings.Contains(body, `"text":"echo: hang"`)
	})

	// a message sent mid-turn is written at once, and answered
	b.send(t, "hang")
	b.waitStatus(t, "working")
	b.send(t, "while working")
	b.waitStdin(t, "while working")
	b.release(t)
	v = b.waitFor(t, "both turns", func(v model.OrchestratorView) bool { return v.Headless.CompletionSeq == 3 })
	if v.Headless.Status != "done" {
		t.Errorf("status %s", v.Headless.Status)
	}
	runs, _ := b.runs(t)
	if len(runs) != 1 || !slices.Contains(runs[0].argv, "--session-id") {
		t.Fatalf("runs %v", runs)
	}
	// the env allowlist reached it: no herdr variable, no billing one
	f, _ := os.ReadFile(b.log)
	if strings.Contains(string(f), `"HERDR_`) || strings.Contains(string(f), `"ANTHROPIC_`) {
		t.Errorf("env: %s", f)
	}
}

func TestHeadlessInterruptAndStop(t *testing.T) {
	b := runningHeadless(t)
	b.send(t, "slow 30")
	b.waitStatus(t, "working")
	began := time.Now()
	if status, body := b.post(t, "interrupt", ""); status != 200 || time.Since(began) > time.Second {
		t.Fatalf("interrupt: %d %s after %s", status, body, time.Since(began))
	}
	if v := b.waitStatus(t, "idle"); v.Headless.CompletionSeq != 0 {
		t.Errorf("an interrupted turn counted: %+v", v.Headless)
	}

	// Stop while working: within the budget, and nothing left running
	b.send(t, "slow 30")
	b.waitStatus(t, "working")
	began = time.Now()
	b.ok(t, "stop", "")
	if d := time.Since(began); d > 2500*time.Millisecond {
		t.Errorf("stop took %s", d)
	}
	runs, _ := b.runs(t)
	for _, r := range runs {
		if alive(r.pid) {
			t.Errorf("pid %d still runs", r.pid)
		}
	}
	if v := b.view(t); v.PaneID != nil || v.Headless.Status != "stopped" {
		t.Errorf("stopped: %+v", v)
	}
	if status, _ := b.post(t, "send", `{"text":"x"}`); status != 409 {
		t.Errorf("send while stopped: %d", status)
	}
}

// ■ gives back the user's last message while no turn has ended since it was sent: the one that began
// the turn (its images too) or one written into it, once; never a turn yoicks began, nor an ended one's.
func TestHeadlessInterruptGivesBack(t *testing.T) {
	b := runningHeadless(t)
	interrupt := func(what, want string) {
		t.Helper()
		if status, body := b.post(t, "interrupt", ""); status != 200 || body != want {
			t.Errorf("%s: %d %s, want %s", what, status, body, want)
		}
	}
	small := b64Image(t, png.Encode, 8, 8)
	body, _ := json.Marshal(map[string]any{"text": "slow 30", "images": []any{map[string]any{"mediaType": "image/png", "data": small}}})
	b.ok(t, "send", string(body))
	b.waitStatus(t, "working")
	interrupt("the turn's own message", `{"ok":true,"restore":{"text":"slow 30","images":[{"mediaType":"image/png","data":"`+small+`"}]}}`)
	b.waitStatus(t, "idle")
	interrupt("a second one", `{"ok":true}`)

	// a turn that ended keeps its message
	b.send(t, "hello")
	b.waitStatus(t, "done")
	interrupt("after the turn", `{"ok":true}`)

	// nor does a local command typed as a message, which ends without a completion
	b.send(t, "/compact")
	b.waitFor(t, "the compaction", func(v model.OrchestratorView) bool {
		return v.Headless.Status == "idle" && v.Headless.Compact != nil && v.Headless.Compact.State == "done"
	})

	// a turn yoicks began (a wake-up): nothing of the user's
	wake := func() {
		t.Helper()
		if err := b.srv.headless[b.name].write("slow 30", nil); err != nil {
			t.Fatal(err)
		}
		b.waitStatus(t, "working")
	}
	wake()
	interrupt("yoicks's own turn", `{"ok":true}`)
	b.waitStatus(t, "idle")

	// one written into a turn (yoicks's, here) is the last: it comes back, and never runs
	wake()
	b.send(t, "second thoughts")
	interrupt("a message written mid-turn", `{"ok":true,"restore":{"text":"second thoughts"}}`)
	b.waitStatus(t, "idle")
	interrupt("after its turn", `{"ok":true}`)

	// a deferred question's answer goes as the user's message: it is the last, not the send before it
	p := b.ask(t, "ask")
	b.ok(t, "answer", `{"id":"`+p.ID+`","defer":true}`)
	b.waitFor(t, "it put off", func(v model.OrchestratorView) bool {
		return v.Headless.Status == "done" && len(v.Headless.Deferred) == 1
	})
	b.send(t, "slow 300") // the bridge says working as it writes it: its turn is under way once the transcript has it, and stays
	waitUntil(t, 5*time.Second, "the turn begins", func() bool {
		_, tr, _ := b.do(t, "GET", "/api/panes/hl:"+b.name+"/transcript", b.token, nil)
		return strings.Contains(tr, `"text":"slow 300"`)
	})
	b.ok(t, "answer", `{"id":"`+p.ID+`","answers":{"Which fruit?":"cherry"}}`)
	interrupt("a deferred question's answer", `{"ok":true,"restore":{"text":"> Question: Which fruit?\n\ncherry"}}`)
}

// A message queued behind an interrupted turn runs next; with no turn running, an interrupt
// ends only the message it overtook (as Claude Code does).
func TestHeadlessInterruptKeepsQueuedMessages(t *testing.T) {
	transcript := func(b *hlBridge) string {
		_, body, _ := b.do(t, "GET", "/api/panes/hl:h1/transcript", b.token, nil)
		return body
	}
	t.Run("the message an interrupt overtook ends and the one after it runs", func(t *testing.T) {
		b := runningHeadless(t)
		b.send(t, "hold") // its turn begins only once released
		b.ok(t, "interrupt", "")
		b.send(t, "after")
		b.release(t)
		b.waitFor(t, "after answered", func(v model.OrchestratorView) bool {
			return v.Headless.CompletionSeq == 1 && v.Headless.Status == "done"
		})
		if tr := transcript(b); !strings.Contains(tr, "echo: after") || strings.Contains(tr, "echo: hold") {
			t.Errorf("transcript %s", tr)
		}
	})
	t.Run("a message queued behind a turn survives its interrupt", func(t *testing.T) {
		b := runningHeadless(t)
		b.send(t, "slow 30")
		waitUntil(t, 5*time.Second, "the turn begins", func() bool { return strings.Contains(transcript(b), `"text":"slow 30"`) })
		b.send(t, "queued")
		b.send(t, "last") // (the one the interrupt gives back)
		b.waitStdin(t, "last")
		b.ok(t, "interrupt", "")
		b.waitFor(t, "queued answered", func(v model.OrchestratorView) bool {
			return v.Headless.CompletionSeq == 1 && v.Headless.Status == "done"
		})
		if tr := transcript(b); !strings.Contains(tr, "echo: queued") || strings.Contains(tr, "echo: slow 30") {
			t.Errorf("transcript %s", tr)
		}
	})
	t.Run("an interrupt between a reply and its result leaves the queued message to run", func(t *testing.T) {
		b := runningHeadless(t)
		b.send(t, "replyhold") // replies, then waits 2 s before its result
		waitUntil(t, 5*time.Second, "the reply is out", func() bool { return strings.Contains(transcript(b), "echo: replyhold") })
		b.send(t, "queued")
		b.send(t, "last") // (the one the interrupt gives back)
		b.waitStdin(t, "last")
		b.ok(t, "interrupt", "")
		// the interrupted turn ends aborted (no completion); the queued message is the one that completes
		b.waitFor(t, "queued answered", func(v model.OrchestratorView) bool {
			return v.Headless.CompletionSeq == 1 && v.Headless.Status == "done"
		})
		if tr := transcript(b); !strings.Contains(tr, "echo: queued") {
			t.Errorf("the queued message never ran: %s", tr)
		}
	})
}

func TestHeadlessCompact(t *testing.T) {
	var mu sync.Mutex
	var changes []string // its done and blocked changes, as the notifications get them
	b := startHeadless(t, t.TempDir(), nil, func(h *headlessRunner) {
		next := h.onStatus
		h.onStatus = func(from, to string) {
			mu.Lock()
			changes = append(changes, from+"→"+to)
			mu.Unlock()
			next(from, to)
		}
	})
	told := func() []string { mu.Lock(); defer mu.Unlock(); return slices.Clone(changes) }
	compact := func(body string) (int, string) { return b.post(t, "compact", body) }
	compactOf := func(v model.OrchestratorView) *model.HeadlessCompact { return v.Headless.Compact }
	if status, body := compact(""); status != 409 || !strings.Contains(body, "not_running") {
		t.Errorf("stopped: %d %s", status, body)
	}
	b.start(t)
	b.waitStatus(t, "idle")

	// a fresh session has nothing to compact: Claude Code says so
	if status, body := compact(""); status != 200 {
		t.Fatalf("compact: %d %s", status, body)
	}
	b.waitStdin(t, `"content":"/compact"`)
	// its end: the result after it (compact_result comes first, then an init, which reads working)
	v := b.waitFor(t, "the failure", func(v model.OrchestratorView) bool {
		return compactOf(v) != nil && compactOf(v).State == "failed" && v.Headless.Status == "idle"
	})
	if c := compactOf(v); c.Error != "Not enough messages to compact." || v.Headless.CompletionSeq != 0 {
		t.Fatalf("%+v %+v", c, v.Headless)
	}

	b.send(t, "hello")
	// and told: the notifications get it once the state shows it (onLine's statusChanged)
	v = b.waitFor(t, "done, told", func(v model.OrchestratorView) bool { return v.Headless.Status == "done" && len(told()) > 0 })
	if *v.Headless.Usage.ContextPct != 1 || compactOf(v) != nil || !slices.Equal(told(), []string{"working→done"}) {
		t.Fatalf("a turn: %+v, %v", v.Headless, told())
	}

	// with focus, on one line; refused while it runs, as a model change is; then the context it left
	for body, want := range map[string]int{`{"focus":7}`: 400, `{"focus":"` + strings.Repeat("x", 2001) + `"}`: 400} {
		if status, out := compact(body); status != want {
			t.Errorf("%.40s: %d %s", body, status, out)
		}
	}
	if status, body := compact(`{"focus":" hold\n "}`); status != 200 {
		t.Fatalf("compact: %d %s", status, body)
	}
	b.waitStdin(t, `"content":"/compact hold"`)
	v = b.waitFor(t, "compacting", func(v model.OrchestratorView) bool { return compactOf(v) != nil && compactOf(v).State == "running" })
	if c := compactOf(v); v.Headless.Status != "working" || c.From == nil || *c.From != 1 || c.To != nil {
		t.Fatalf("running: %+v %+v", c, v.Headless)
	}
	if status, body := compact(""); status != 409 || !strings.Contains(body, "busy") {
		t.Errorf("a second one: %d %s", status, body)
	}
	if status, _ := b.post(t, "model", `{"model":"fake-big"}`); status != 409 {
		t.Errorf("a model change while compacting: %d", status)
	}
	b.release(t)
	v = b.waitFor(t, "its context", func(v model.OrchestratorView) bool { return compactOf(v) != nil && compactOf(v).To != nil })
	if c := compactOf(v); c.State != "done" || *c.From != 1 || *c.To != 0.5 || *v.Headless.Usage.ContextPct != 0.5 {
		t.Fatalf("done: %+v %+v", c, v.Headless.Usage)
	}
	v = b.waitStatus(t, "idle")
	runs, _ := b.runs(t)
	if v.Headless.CompletionSeq != 1 || len(runs) != 1 || !slices.Equal(told(), []string{"working→done"}) {
		t.Fatalf("no completion, the same session: %+v, %d runs, %v", v.Headless, len(runs), told())
	}
	// the chat: a notice where it cut (its context kept by its line's uuid), never the summary; and where the first one failed
	cs := v.Headless.Compactions
	if len(cs) != 1 || *cs[0].From != 1 || *cs[0].To != 0.5 {
		t.Fatalf("its context, for the chat: %+v", cs)
	}
	transcript := func(what string, want ...string) {
		t.Helper()
		waitUntil(t, 5*time.Second, what, func() bool {
			_, body, _ := b.do(t, "GET", "/api/panes/hl:h1/transcript", b.token, nil)
			return !strings.Contains(body, "being continued") && !slices.ContainsFunc(want, func(w string) bool { return !strings.Contains(body, w) })
		})
	}
	transcript("the notices", `"text":"[yoicks] compaction failed: Not enough messages to compact."`, `"text":"[yoicks] compacted","id":"`+cs[0].ID+`"`)

	// ■ while it compacts fails it, as Claude Code's interrupt does
	compact(`{"focus":"hold"}`)
	b.waitFor(t, "compacting again", func(v model.OrchestratorView) bool { return compactOf(v) != nil && compactOf(v).State == "running" })
	b.ok(t, "interrupt", "")
	v = b.waitFor(t, "the interrupt", func(v model.OrchestratorView) bool { return compactOf(v).State == "failed" })
	if compactOf(v).Error != "API Error: Request was aborted." {
		t.Errorf("%+v", compactOf(v))
	}
	transcript("the interrupted one's notice", `"text":"[yoicks] compaction failed: API Error: Request was aborted."`)

	// the next turn's end drops it
	b.send(t, "next")
	v = b.waitFor(t, "the next turn", func(v model.OrchestratorView) bool { return v.Headless.CompletionSeq == 2 })
	if compactOf(v) != nil {
		t.Errorf("kept past the next turn: %+v", compactOf(v))
	}
}

// A Desk compacts itself past its threshold only between turns, with nothing waiting for it or of it and none of its
// workers working, once it has been quiet autoCompactQuiet; each of those alone holds it back.
func TestAutoCompactDue(t *testing.T) {
	for _, c := range []struct {
		name string
		edit func(*autoLook)
		due  bool
		wait time.Duration
	}{
		{"at its threshold, quiet long enough", func(*autoLook) {}, true, 0},
		{"past it, after a local command (idle)", func(l *autoLook) { l.tokens, l.status = 900_000, "idle" }, true, 0},
		{"past it, its last turn failed", func(l *autoLook) { l.status = "failed" }, true, 0},
		{"one that doesn't run", func(l *autoLook) { l.status = "error" }, false, 0},
		{"under it", func(l *autoLook) { l.tokens = 149_999 }, false, 0},
		{"off", func(l *autoLook) { l.at = 0 }, false, 0},
		{"tried since its last completed turn", func(l *autoLook) { l.tried = true }, false, 0},
		{"a turn running", func(l *autoLook) { l.status = "working" }, false, 0},
		{"its question open (blocked)", func(l *autoLook) { l.status = "blocked" }, false, 0},
		{"stopped", func(l *autoLook) { l.status = "stopped" }, false, 0},
		{"a compaction running", func(l *autoLook) { l.compacting = true }, false, 0},
		{"a question on its way", func(l *autoLook) { l.asking = true }, false, 0},
		{"a wake-up or a message not taken in yet", func(l *autoLook) { l.queued = 1 }, false, 0},
		{"a worker working", func(l *autoLook) { l.working = true }, false, 0},
		{"quiet 20 s: looked at again in 40 s", func(l *autoLook) { l.quiet = 20 * time.Second }, false, 40 * time.Second},
		{"its turn just ended", func(l *autoLook) { l.quiet = 0 }, false, autoCompactQuiet},
		{"just ended, a worker working: nothing to wait for", func(l *autoLook) { l.quiet, l.working = 0, true }, false, 0},
	} {
		l := autoLook{at: 150_000, tokens: 150_000, status: "done", quiet: autoCompactQuiet}
		c.edit(&l)
		if due, wait := autoCompactDue(l); due != c.due || wait != c.wait {
			t.Errorf("%s: due %v, wait %v; want %v, %v", c.name, due, wait, c.due, c.wait)
		}
	}
}

// Only a working worker holds a Desk's compaction back: blocked, idle and done don't.
func TestDeskWorking(t *testing.T) {
	pane := func(id, status string) model.RawPane {
		return model.RawPane{PaneID: id, WorkspaceID: "w0", TabID: "w0:t1", Agent: "claude", AgentStatus: status}
	}
	st := model.CreateState(model.RawSnapshot{Workspaces: []model.RawWorkspace{{WorkspaceID: "w0", ActiveTabID: "w0:t1"}},
		Tabs: []model.RawTab{{TabID: "w0:t1", WorkspaceID: "w0"}},
		Panes: []model.RawPane{pane("w0:p1", "working"), pane("w0:p2", "blocked"), pane("w0:p3", "idle"), pane("w0:p4", "done"),
			{PaneID: "w0:p5", WorkspaceID: "w0", TabID: "w0:t1"}}}, 0, nil)
	mine, other := new("/a/mine"), new("/a/other")
	all := func(a *string) map[string]*string {
		return map[string]*string{"w0:p1": a, "w0:p2": mine, "w0:p3": mine, "w0:p4": mine, "w0:p5": mine}
	}
	for i, c := range []struct {
		accounts map[string]*string
		watched  []string
		want     bool
	}{
		{all(other), nil, false},                 // the one working is another account's; its own are blocked, idle, done
		{all(mine), nil, true},                   // its own works
		{all(nil), nil, false},                   // whose it couldn't tell
		{all(nil), []string{"w0:p1"}, true},      // but it watches it
		{map[string]*string{}, nil, true},        // not looked up yet: it may be its own
		{all(other), []string{"w0:p5"}, false},   // one with no agent
		{all(other), []string{"w0:gone"}, false}, // a pane gone
	} {
		if got := deskWorking(st, c.accounts, "/a/mine", c.watched); got != c.want {
			t.Errorf("%d: %v", i, got)
		}
	}
}

// What a compaction of its own keeps: one line, as Compact would send it, within its limit, naming what the Desk goes on
// from.
func TestAutoCompactFocus(t *testing.T) {
	if f := autoCompactFocus; f != strings.Join(strings.Fields(f), " ") || len(f) > maxCompactFocus/2 {
		t.Errorf("not one short line (%d bytes): %q", len(f), f)
	}
	for _, w := range []string{"worker", "task", "worktree", "branch", "PR", "to-do", "decisions", "questions", "topic", "deploy", "brief"} {
		if !strings.Contains(autoCompactFocus, w) {
			t.Errorf("no %q in %q", w, autoCompactFocus)
		}
	}
}

// A Desk past its threshold compacts itself once its worker no longer works and it has been quiet, with the focus of its
// own; the chat's record and the activity log say it was automatic; once per completed turn. Its threshold is its Desk's
// files', read at the minute's look.
func TestHeadlessAutoCompact(t *testing.T) {
	needsAccounts(t)
	dir := t.TempDir()
	b := startHeadless(t, dir, nil, nil)
	h := b.srv.headless[b.name]
	look := func() (at int, tried int64, timer bool) {
		h.mu.Lock()
		defer h.mu.Unlock()
		return h.autoCompactAt, h.autoTried, h.autoTimer != nil
	}
	deskJSON := desk.OrchestratorDef{Name: b.name}.In(dir).Desk + "/desk.json"
	for text, want := range map[string]int{`{"auto_compact": 0}`: 0, `{}`: desk.DefaultAutoCompact, `{"auto_compact": 80000}`: 80000} {
		os.WriteFile(deskJSON, []byte(text), 0o600)
		b.srv.lookSchedules(b.clock.Now())
		if at, _, _ := look(); at != want {
			t.Errorf("%s: %d", text, at)
		}
	}
	h.setAutoCompact(1500) // fakeclaude's turn says 2000 tokens, 1000 once compacted
	w := addWorker(t, b, "working", nil)
	b.start(t)
	b.waitStatus(t, "idle")
	waitUntil(t, 10*time.Second, "w1's account", func() bool { return b.srv.accounts.Accounts()["w1p"] != nil })

	b.send(t, "hello")
	b.waitStatus(t, "done")
	b.srv.broadcastState() // its worker works: nothing, nor a timer
	if _, tried, timer := look(); tried != -1 || timer {
		t.Fatalf("with its worker working: tried %d, timer %v", tried, timer)
	}
	w.Set("w1p", "blocked") // a change of the State: blocked isn't working, so its quiet is waited for
	b.srv.client.Refresh()
	b.pass(t, "its quiet", autoCompactQuiet)
	b.waitStdin(t, `"content":"/compact `+autoCompactFocus+`"`)
	v := b.waitFor(t, "its compaction", func(v model.OrchestratorView) bool {
		return len(v.Headless.Compactions) == 1 && v.Headless.Compactions[0].To != nil && v.Headless.Status == "idle"
	})
	if c := v.Headless.Compactions[0]; !c.Auto || v.Headless.CompletionSeq != 1 {
		t.Fatalf("not marked automatic: %+v %+v", c, v.Headless)
	}
	waitUntil(t, 5*time.Second, "the activity log", func() bool {
		page := b.srv.activity.Page(b.name, 0)
		return slices.ContainsFunc(page.Events, func(e activity.Event) bool {
			return e.Kind == "auto_compact" && e.Text == "2000 tokens" && *e.Detail == "past 1500"
		})
	})

	// the next turn's context is what the compaction left: under the threshold, so no other, nor a wait for one
	b.send(t, "next")
	b.waitFor(t, "the next turn", func(v model.OrchestratorView) bool {
		return v.Headless.CompletionSeq == 2 && v.Headless.Status == "done"
	})
	b.srv.broadcastState()
	if _, tried, timer := look(); tried != 1 || timer {
		t.Errorf("tried again at %d, timer %v", tried, timer)
	}
	b.clock.Advance(autoCompactQuiet)
	b.srv.broadcastState()
	compacts := func() int {
		_, stdin := b.runs(t)
		return len(slices.DeleteFunc(stdin, func(l string) bool { return !strings.Contains(l, "/compact") }))
	}
	if n := compacts(); n != 1 {
		t.Fatalf("%d compactions", n)
	}

	// due again (a lower threshold), then turned off while it waits for the write gate: nothing written, its try given back
	h.gate.Lock()
	h.setAutoCompact(500)
	b.srv.broadcastState()
	if _, tried, _ := look(); tried != 2 {
		h.gate.Unlock()
		t.Fatalf("not let through: tried %d", tried)
	}
	h.setAutoCompact(0)
	h.gate.Unlock()
	waitUntil(t, 5*time.Second, "its try given back", func() bool { _, tried, _ := look(); return tried == -1 })
	if n := compacts(); n != 1 {
		t.Fatalf("written though off: %d compactions", n)
	}
	// on again: the same turn compacts, once
	h.setAutoCompact(500)
	b.srv.broadcastState()
	waitUntil(t, 5*time.Second, "its second compaction", func() bool { return compacts() == 2 })
	b.srv.broadcastState()
	if _, tried, _ := look(); tried != 2 {
		t.Errorf("tried %d", tried)
	}

	// a turn that fails with its context past the threshold (an error of Claude Code's own: a failed request's says none) is
	// a turn too: another
	b.waitStatus(t, "idle")
	h.mu.Lock()
	c := h.child
	h.mu.Unlock()
	for _, line := range []string{lineInit, lineAssistant, `{"type":"result","subtype":"error_during_execution","is_error":true,"errors":["Error: boom"]}`} {
		h.onLine(c, []byte(line))
	}
	b.srv.broadcastState()
	b.pass(t, "its quiet", autoCompactQuiet)
	waitUntil(t, 5*time.Second, "its third compaction", func() bool { return compacts() == 3 })
}

func TestHeadlessResumesAcrossBridgeRestarts(t *testing.T) {
	state := t.TempDir()
	b := startHeadless(t, state, nil, nil)
	b.start(t)
	b.waitStatus(t, "idle")
	b.send(t, "hello")
	b.waitStatus(t, "done")
	b.send(t, "slow 30")
	b.waitStatus(t, "working")
	began := time.Now()
	b.srv.shutdownHeadless() // the bridge's shutdown
	if d := time.Since(began); d > 2500*time.Millisecond {
		t.Errorf("shutdown took %s", d)
	}
	runs, _ := b.runs(t)
	if alive(runs[0].pid) {
		t.Fatal("the child outlived the shutdown")
	}

	b2 := startHeadless(t, state, nil, nil)
	b2.srv.startHeadless()
	// the notice was answered: the count goes on from the first bridge's (a phone's seen-done
	// record is keyed on it)
	if v := b2.waitStatus(t, "done"); v.Headless.CompletionSeq != 2 {
		t.Errorf("completionSeq after the restart: %d, want 2", v.Headless.CompletionSeq)
	}
	runs, _ = b2.runs(t)
	if len(runs) != 2 || runs[1].argv[6] != "--resume" || runs[1].argv[7] != runs[0].argv[7] {
		t.Fatalf("runs %v", runs)
	}
	b2.waitStdin(t, "restarted while you were working")

	// Clear: a fresh session
	b2.ok(t, "clear", "")
	waitUntil(t, 5*time.Second, "the fresh run", func() bool { runs, _ = b2.runs(t); return len(runs) == 3 })
	if len(runs) != 3 || runs[2].argv[6] != "--session-id" || runs[2].argv[7] == runs[0].argv[7] {
		t.Fatalf("after clear %v", runs)
	}
}

// The per-model limits (Fable's) come from Claude Code's get_usage, asked at the start, before any turn (as an
// Opus Desk's stream never has them), and again at a turn's end.
func TestHeadlessUsageScoped(t *testing.T) {
	reset := time.Now().Add(72 * time.Hour).UTC().Truncate(time.Second)
	t.Setenv("FAKECLAUDE_USAGE", fmt.Sprintf(`{"five_hour":null,"seven_day":{"utilization":33,"resets_at":%q},"model_scoped":[{"display_name":"Fable","utilization":47,"resets_at":%[1]q}]}`,
		reset.Format(time.RFC3339)))
	b := startHeadless(t, t.TempDir(), nil, nil)
	b.start(t)
	b.waitFor(t, "the limits at the start", func(v model.OrchestratorView) bool {
		u := v.Headless.Usage
		return u != nil && u.At > 0 && u.SevenDay != nil && u.SevenDay.Utilization == 0.33 &&
			slices.Equal(u.Scoped, []model.ScopedWindow{{Name: "Fable", UsageWindow: model.UsageWindow{Utilization: 0.47, ResetsAt: reset.UnixMilli()}}})
	})
	b.waitStatus(t, "idle")
	asks := func() int {
		_, stdin := b.runs(t)
		return len(slices.DeleteFunc(stdin, func(l string) bool { return !strings.Contains(l, `"get_usage"`) }))
	}
	if n := asks(); n != 1 {
		t.Fatalf("asked %d times at the start", n)
	}
	b.send(t, "hi")
	b.waitStatus(t, "done")
	b.waitFor(t, "the ask at the turn's end", func(model.OrchestratorView) bool { return asks() == 2 })
}

// The usage Claude Code reported is saved with the rest (a rate_limit_event comes only once a figure changes,
// or at a child's first answer), so a bridge's start shows it at once, a restart mid-turn too; Clear keeps the
// account's limits and drops the old session's context; a limit drops out once its window has reset.
func TestHeadlessUsageKept(t *testing.T) {
	state := t.TempDir()
	b := startHeadless(t, state, nil, nil)
	b.start(t)
	b.waitStatus(t, "idle")
	b.send(t, "replyhold") // its rate_limit_event, then held before its result
	u := b.waitFor(t, "the limits", func(v model.OrchestratorView) bool {
		return v.Headless.Usage != nil && v.Headless.Usage.FiveHour != nil
	}).Headless.Usage
	b.srv.shutdownHeadless() // its interrupt: one more reading comes as it stops (5h 0.3)

	same := func(got *model.HeadlessUsage) bool {
		return got != nil && got.FiveHour != nil && got.SevenDay != nil && *got.FiveHour == *u.FiveHour && *got.SevenDay == *u.SevenDay && got.At == u.At
	}
	b2 := startHeadless(t, state, nil, nil)
	if v := b2.view(t).Headless; v.Status != "stopped" || v.Usage == nil || v.Usage.FiveHour == nil || v.Usage.FiveHour.Utilization != 0.3 ||
		v.Usage.At < u.At || v.Usage.ContextPct != nil {
		t.Fatalf("after a restart mid-turn, before a start: %+v %+v", v, v.Usage)
	} else {
		u = v.Usage
	}
	b2.srv.startHeadless() // it resumes, is told, and answers: a newer reading, and a result with its context
	if v := b2.waitStatus(t, "done").Headless; v.Usage == nil || v.Usage.At <= u.At || v.Usage.ContextPct == nil || *v.Usage.ContextPct != 1 {
		t.Fatalf("done: %+v", v.Usage)
	} else {
		u = v.Usage
	}
	b2.srv.shutdownHeadless()

	b3 := startHeadless(t, state, nil, nil)
	if v := b3.view(t).Headless; !same(v.Usage) || v.Usage.ContextPct == nil || *v.Usage.ContextPct != 1 {
		t.Fatalf("after a restart: %+v", v.Usage)
	}
	b3.start(t)
	b3.waitStatus(t, "idle")
	// a compaction's context comes with no turn's end: saved at the shutdown, idle as it is
	b3.ok(t, "compact", "")
	b3.waitFor(t, "the compacted context", func(v model.OrchestratorView) bool {
		return v.Headless.Status == "idle" && v.Headless.Usage.ContextPct != nil && *v.Headless.Usage.ContextPct == 0.5
	})
	b3.srv.shutdownHeadless()

	b4 := startHeadless(t, state, nil, nil)
	if v := b4.view(t).Headless; !same(v.Usage) || v.Usage.ContextPct == nil || *v.Usage.ContextPct != 0.5 || len(v.Compactions) != 1 {
		t.Fatalf("after a restart past a compaction: %+v %+v", v.Usage, v.Compactions)
	}
	b4.start(t)
	b4.waitStatus(t, "idle")
	b4.ok(t, "clear", "")
	if v := b4.view(t).Headless; !same(v.Usage) || v.Usage.ContextPct != nil || len(v.Compactions) != 0 {
		t.Fatalf("after clear: %+v %+v", v.Usage, v.Compactions)
	}
	b4.ok(t, "stop", "")
	b4.clock.Advance(2 * time.Hour) // the 5h window (2 h ahead in fakeclaude) has reset; the 7d one hasn't
	if v := b4.view(t).Headless; v.Usage == nil || v.Usage.FiveHour != nil || v.Usage.SevenDay == nil || *v.Usage.SevenDay != *u.SevenDay {
		t.Fatalf("past the 5h reset: %+v", v.Usage)
	}
}

// The model: the models come from the child's initialize answer; a running child switches in place
// between turns (refused mid-turn), a stopped one starts on it (--model), and the choice is kept
// across Clear and a bridge restart.
func TestHeadlessModel(t *testing.T) {
	state := t.TempDir()
	b := startHeadless(t, state, nil, nil)
	pick := func(m string) (int, string) { return b.post(t, "model", `{"model":"`+m+`"}`) }
	if status, _ := pick("fake-big"); status != 400 { // no list yet: nothing to pick from
		t.Errorf("before any child: %d", status)
	}
	b.start(t)
	v := b.waitFor(t, "the models", func(v model.OrchestratorView) bool { return len(v.Headless.Models) == 3 }) // the fake's default left out
	if v.Headless.Model != "" || v.Headless.Models[1] != (model.HeadlessModel{Value: "fake-big", DisplayName: "Fake Big", Description: "For hard work", ResolvedModel: "fake-big-1"}) {
		t.Fatalf("%+v", v.Headless)
	}
	b.waitFor(t, "the model in effect", func(v model.OrchestratorView) bool { return v.Headless.ActiveModel == "fake" })
	if status, body := pick("fake-big"); status != 200 || b.view(t).Headless.Model != "fake-big" || b.view(t).Headless.ActiveModel != "fake-big-1" {
		t.Fatalf("switch: %d %s, %+v", status, body, b.view(t).Headless)
	}
	b.waitStdin(t, `"request":{"model":"fake-big","subtype":"set_model"}`)
	for m, want := range map[string]int{"opus": 400, "": 400, "default": 400} {
		if status, _ := pick(m); status != want {
			t.Errorf("%q: %d, want %d", m, status, want)
		}
	}
	b.send(t, "hang")
	b.waitStatus(t, "working")
	if status, body := pick("fake"); status != 409 || !strings.Contains(body, "once its turn has ended") {
		t.Errorf("mid-turn: %d %s", status, body)
	}
	b.release(t)
	b.waitStatus(t, "done")

	// a switch waiting for its answer holds a message back, and a second switch; unanswered within
	// 10 s it is a 504 and the message goes; the late answer is kept
	held := make(chan int, 1)
	go func() { status, _ := pick("fake-held"); held <- status }()
	b.waitStdin(t, `"model":"fake-held"`)
	b.waiting(t, "the switch's answer", 10*time.Second)
	sent := make(chan int, 1)
	go func() { status, _ := b.post(t, "send", `{"text":"held back"}`); sent <- status }()
	select {
	case <-sent:
		t.Fatal("a message went out while a switch waited for its answer")
	case <-time.After(200 * time.Millisecond):
	}
	if status, body := pick("fake"); status != 409 || !strings.Contains(body, "still waiting") {
		t.Errorf("a second switch: %d %s", status, body)
	}
	b.pass(t, "the switch's answer", 10*time.Second)
	if status := <-held; status != 504 {
		t.Errorf("unanswered: %d", status)
	}
	if status := <-sent; status != 200 {
		t.Errorf("the message held back: %d", status)
	}
	b.waitStatus(t, "done")
	b.release(t)
	b.waitFor(t, "the late answer kept", func(v model.OrchestratorView) bool { return v.Headless.Model == "fake-held" })
	if status, body := pick("fake-big"); status != 200 {
		t.Fatalf("back: %d %s", status, body)
	}

	// Clear: the fresh session starts on it; then the bridge restarts
	b.ok(t, "clear", "")
	var runs []procArgs
	waitUntil(t, 5*time.Second, "the fresh run", func() bool { runs, _ = b.runs(t); return len(runs) == 2 })
	if slices.Contains(runs[0].argv, "--model") || !slices.Equal(runs[1].argv[len(runs[1].argv)-2:], []string{"--model", "fake-big"}) {
		t.Fatalf("runs %v", runs)
	}
	b.waitFor(t, "the models again", func(v model.OrchestratorView) bool { return len(v.Headless.Models) == 3 })
	b.srv.shutdownHeadless()
	b2 := startHeadless(t, state, nil, nil)
	if v := b2.view(t); v.Headless.Model != "fake-big" {
		t.Errorf("after the restart: %q", v.Headless.Model)
	}
	b2.srv.startHeadless()
	b2.waitStatus(t, "idle")
	b2.ok(t, "stop", "")
	// stopped: kept for its next start; the selector shows the pick until that child says
	if status, body := b2.post(t, "model", `{"model":"fake"}`); status != 200 || b2.view(t).Headless.ActiveModel != "" {
		t.Fatalf("stopped: %d %s, %+v", status, body, b2.view(t).Headless)
	}
	b2.start(t)
	waitUntil(t, 5*time.Second, "the run after", func() bool { runs, _ = b2.runs(t); return len(runs) == 4 })
	if !slices.Equal(runs[3].argv[len(runs[3].argv)-2:], []string{"--model", "fake"}) || !slices.Contains(runs[2].argv, "fake-big") {
		t.Errorf("runs %v", runs)
	}
	b2.waitFor(t, "the pick in effect", func(v model.OrchestratorView) bool { return v.Headless.ActiveModel == "fake" })
}

// A resumed session keeps the model it last ran on (Claude Code 2.1.322), not the default: with none
// chosen here it starts without --model, and the model in effect is that one; a pick switches it.
func TestHeadlessModelCarriedByTheSession(t *testing.T) {
	t.Setenv("FAKECLAUDE_MODEL", "fake-big-1") // the fake's stand-in for a session resumed from Fable
	b := startHeadless(t, t.TempDir(), nil, nil)
	b.start(t)
	v := b.waitFor(t, "the model in effect", func(v model.OrchestratorView) bool { return v.Headless.ActiveModel != "" && len(v.Headless.Models) > 0 })
	if runs, _ := b.runs(t); v.Headless.Model != "" || v.Headless.ActiveModel != "fake-big-1" || slices.Contains(runs[0].argv, "--model") {
		t.Fatalf("%+v, %v", v.Headless, runs)
	}
	if status, body := b.post(t, "model", `{"model":"fake"}`); status != 200 || b.view(t).Headless.ActiveModel != "fake" {
		t.Fatalf("a pick: %d %s, %+v", status, body, b.view(t).Headless)
	}
	b.send(t, "hello")
	b.waitStatus(t, "done")
	if v := b.view(t); v.Headless.ActiveModel != "fake" {
		t.Errorf("after a turn: %q", v.Headless.ActiveModel)
	}
}

// set_model's answer keeps the choice whenever it comes (after SetModel gave up waiting too); a
// refusal keeps nothing.
func TestHeadlessModelAnswer(t *testing.T) {
	r := newHeadlessRunner(desk.OrchestratorDef{Name: "h1", Dir: t.TempDir()}, "")
	c := &hlChild{}
	r.child, r.switches["yoicks-model-1"], r.switches["yoicks-model-2"] = c, "fake-big", "other"
	r.model.models = []model.HeadlessModel{{Value: "fake-big"}}
	if err, _ := r.SetModel("fake-big").(*model.LifecycleError); err == nil || err.Code != "model_pending" { // never a wait holding op
		t.Errorf("a second switch: %v", err)
	}
	r.onLine(c, []byte(`{"type":"control_response","response":{"subtype":"error","request_id":"yoicks-model-2","error":"Model 'other' not found"}}`))
	if v, _ := r.view(); v.Model != "" {
		t.Errorf("after the refusal: %q", v.Model)
	}
	r.onLine(c, []byte(`{"type":"control_response","response":{"subtype":"success","request_id":"yoicks-model-1","response":{"model":"fake-big-1"}}}`))
	if v, _ := r.view(); v.Model != "fake-big" || len(r.switches) != 0 {
		t.Errorf("after the answer: %q, %v", v.Model, r.switches)
	}
}

// A headless orchestrator's done and blocked go out like an agent's: WS agent_status for
// hl:<name>; the blocked alone is a notification on the PC too (never for wc- names).
func TestHeadlessNotifications(t *testing.T) {
	for _, name := range []string{"h1", "wc-h1"} {
		t.Setenv("HLNAME", name)
		b := startHeadless(t, t.TempDir(), nil, nil)
		// the server's own callback, then a word that it has returned (any notification begun)
		h := b.srv.headless[name]
		told, onStatus := make(chan string, 4), h.onStatus
		h.onStatus = func(from, to string) { onStatus(from, to); told <- from + " → " + to }
		c, _, err := b.dial(t, nil)
		if err != nil {
			t.Fatal(err)
		}
		readUntil(t, c, "state") // registered: Dial returns before the server adds the client
		b.start(t)
		b.waitStatus(t, "idle")
		b.send(t, "hello")
		b.waitStatus(t, "done")
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		got := false
		for !got {
			_, data, err := c.Read(ctx)
			if err != nil {
				break
			}
			var m model.WsAgentStatusMessage
			got = json.Unmarshal(data, &m) == nil && m.Type == "agent_status" && m.PaneID == "hl:"+name && m.From == "working" && m.To == "done" &&
				m.WorkspaceLabel != nil && *m.WorkspaceLabel == "H1"
		}
		cancel()
		c.Close(websocket.StatusNormalClosure, "")
		if !got {
			t.Errorf("%s: no agent_status", name)
		}
		callback := func(want string) {
			t.Helper()
			select {
			case s := <-told:
				if s != want {
					t.Errorf("%s: told %q, want %q", name, s, want)
				}
			case <-time.After(5 * time.Second):
				t.Fatalf("%s: the status callback never ran", name)
			}
			b.srv.bg.Wait() // the PC notifications it began, shown
		}
		callback("working → done")
		if n := b.world.Notifications(); len(n) != 0 {
			t.Errorf("%s: a done told on the PC: %v", name, n)
		}
		b.send(t, "ask")
		callback("working → blocked")
		if shown := len(b.world.Notifications()); (shown > 0) != (name == "h1") {
			t.Errorf("%s: %d notifications", name, shown)
		}
	}
}

// A reply the model's safeguards stopped is marked in the chat's items, another API error isn't; its events are known ones.
func TestHeadlessRefused(t *testing.T) {
	b := startHeadless(t, t.TempDir(), nil, nil)
	b.start(t)
	b.waitStatus(t, "idle")
	for i, text := range []string{"refuse", "fail API Error: 529, a safeguards flagged page"} {
		b.send(t, text)
		b.waitFor(t, "its failure", func(v model.OrchestratorView) bool {
			return v.Headless.Status == "error" && len(v.Headless.Outbox) == 0 && len(v.Headless.Warnings) == 1 && v.Headless.Warnings[0].Kind == "turn_failed"
		})
		_, body, _ := b.do(t, "GET", "/api/panes/hl:"+b.name+"/transcript", b.token, nil)
		var tr struct{ Items []map[string]any }
		json.Unmarshal([]byte(body), &tr)
		if len(tr.Items) != 2*i+2 || (tr.Items[2*i+1]["refused"] == true) != (text == "refuse") {
			t.Errorf("%s: %s", text, body)
		}
	}
}

// A turn that failed shows as an error with Claude Code's words, told once until a turn ends well, never as done; and
// nothing waits on it: its child runs on, so its messages, its wake-ups and its schedules go as after any turn.
func TestHeadlessTurnFails(t *testing.T) {
	b := startHeadless(t, t.TempDir(), nil, nil)
	h := b.srv.headless[b.name]
	var mu sync.Mutex
	var told []string
	onStatus, onAlert := h.onStatus, h.onAlert
	h.onStatus = func(from, to string) { onStatus(from, to); mu.Lock(); defer mu.Unlock(); told = append(told, to) }
	h.onAlert = func(kind, message string) {
		onAlert(kind, message)
		mu.Lock()
		defer mu.Unlock()
		told = append(told, kind+": "+message)
	}
	b.start(t)
	b.waitStatus(t, "idle")
	limit := "its last turn failed: You've hit your 5-hour limit · resets 12pm (Asia/Tokyo)"
	failing := func(v model.OrchestratorView) bool {
		return v.Headless.Status == "error" && v.PaneID != nil && len(v.Headless.Warnings) == 1 && v.Headless.Warnings[0].Kind == "turn_failed"
	}
	fail := func() { t.Helper(); b.send(t, "fail You've hit your 5-hour limit · resets 12pm (Asia/Tokyo)") }
	fail()
	if v := b.waitFor(t, "the failure", failing); v.Headless.Warnings[0].Message != limit || v.Headless.CompletionSeq != 0 {
		t.Errorf("%+v", v.Headless)
	}
	waitUntil(t, 5*time.Second, "the failure on the PC, with herdr's sound for what needs the user", func() bool {
		return slices.ContainsFunc(b.world.Notifications(), func(n map[string]any) bool {
			return n["title"] == "H1: turn_failed" && n["sound"] == "request"
		})
	})
	// its message was taken in (its transcript has it), though Claude Code calls it cancelled: not undelivered
	b.waitFor(t, "its message done with", func(v model.OrchestratorView) bool { return len(v.Headless.Outbox) == 0 })
	// a schedule's or a to-do's wake-up goes to it, as to any Desk between turns
	if !h.wantsToRun() || !h.takesWakes() || !h.queueSchedule("[yoicks] schedule news") {
		t.Fatal("a failed turn holds the wake-ups back")
	}
	b.pass(t, "the wake-up", wakeCoalesce)
	b.waitFor(t, "a turn on the wake-up", func(v model.OrchestratorView) bool {
		return v.Headless.CompletionSeq == 1 && v.Headless.Status == "done"
	})
	if v := b.view(t); hasWarning(v, "turn_failed") {
		t.Errorf("the line stayed after a turn that ended well: %+v", v.Headless.Warnings)
	}
	// a turn that fails with a message queued behind it: that one runs, and ends well
	b.send(t, "hang")
	b.waitStatus(t, "working")
	fail()
	fail()
	b.send(t, "hello")
	b.release(t)
	b.waitFor(t, "the queued ones", func(v model.OrchestratorView) bool {
		return v.Headless.CompletionSeq == 3 && v.Headless.Status == "done" && len(v.Headless.Warnings) == 0
	})
	want := []string{"turn_failed: " + limit, "done", "done", "turn_failed: " + limit, "done"}
	waitUntil(t, 5*time.Second, fmt.Sprintf("told %q", want), func() bool { mu.Lock(); defer mu.Unlock(); return slices.Equal(told, want) })
	// what else works on one between turns: a compaction (no turn: the line stays, or one of its own would take it away
	// before the user saw it), Stop
	fail()
	b.waitFor(t, "the failure", failing)
	b.ok(t, "compact", "")
	if v := b.waitFor(t, "the compaction", func(v model.OrchestratorView) bool {
		return v.Headless.Status == "idle" && v.Headless.Compact != nil && v.Headless.Compact.State == "done"
	}); !hasWarning(v, "turn_failed") {
		t.Errorf("a compaction took the line away: %+v", v.Headless.Warnings)
	}
	fail()
	b.waitFor(t, "the failure", failing)
	b.ok(t, "stop", "")
	if v := b.view(t); v.Headless.Status != "stopped" || v.PaneID != nil {
		t.Errorf("stopped: %+v", v.Headless)
	}
	b.start(t)
	if v := b.waitStatus(t, "idle"); len(v.Headless.Warnings) != 0 {
		t.Errorf("started: %+v", v.Headless.Warnings)
	}
}

func TestHeadlessPanicStopsOnlyThatOrchestrator(t *testing.T) {
	b := startHeadless(t, t.TempDir(), nil, func(h *headlessRunner) {
		h.lineHook = func(line []byte) {
			if strings.Contains(string(line), "echo: boom") {
				panic("boom")
			}
		}
	})
	b.start(t)
	b.waitStatus(t, "idle")
	b.send(t, "boom")
	v := b.waitFor(t, "an error, the child gone", func(v model.OrchestratorView) bool { return v.Headless.Status == "error" && v.PaneID == nil })
	if !hasWarning(v, "panic") || v.PaneID != nil {
		t.Errorf("%+v", v)
	}
	if status, _, _ := b.do(t, "GET", "/api/state", b.token, nil); status != 200 {
		t.Errorf("the bridge stopped serving: %d", status)
	}
	runs, _ := b.runs(t)
	waitUntil(t, 3*time.Second, "the child ends", func() bool { return !alive(runs[0].pid) })
}

func TestHeadlessHasNoPane(t *testing.T) {
	b := runningHeadless(t)
	n := len(b.fake.Requests())
	for _, r := range []struct{ method, path string }{
		{"POST", "/api/panes/hl:h1/input"}, {"GET", "/api/panes/hl:h1/read"}, {"POST", "/api/panes/hl%3Ah1/focus"},
		{"DELETE", "/api/panes/hl:h1"}, {"POST", "/api/agents/hl:h1/send"}, {"POST", "/api/agents/hl:h1/clear"},
	} {
		if status, body, _ := b.do(t, r.method, r.path, b.token, []byte(`{"text":"x"}`)); status != 404 {
			t.Errorf("%s %s: %d %s", r.method, r.path, status, body)
		}
	}
	c, _, err := b.dial(t, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer c.CloseNow()
	for _, m := range []string{`{"type":"watch_pane","paneId":"hl:h1"}`, `{"type":"ping"}`} {
		if err := c.Write(context.Background(), websocket.MessageText, []byte(m)); err != nil {
			t.Fatal(err)
		}
	}
	// a client's messages are handled in order: by the pong, the watch_pane was, and no watch
	// (whose first poll reads herdr) was started
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	for {
		_, data, err := c.Read(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(data), `"type":"pong"`) {
			break
		}
	}
	b.srv.bmu.Lock()
	for cl := range b.srv.clients {
		cl.mu.Lock()
		if cl.paneStop != nil {
			t.Error("a pane watch for hl:h1")
		}
		cl.mu.Unlock()
	}
	b.srv.bmu.Unlock()
	if got := b.sent(n); len(got) != 0 {
		t.Errorf("herdr got %v for hl:h1", got)
	}
}

// Every entry is headless, with no "mode": it has a runner, which starts nothing until asked
// (its Start), so its Desk is stopped.
func TestEveryOrchestratorIsHeadless(t *testing.T) {
	log, _ := fakeClaudeEnv(t)
	def := desk.OrchestratorDef{Name: "t1", Env: map[string]string{}}.In(t.TempDir())
	b := startBridge(t, desk.Config{Orchestrators: []desk.OrchestratorDef{def}}, nil, nil)
	b.srv.startHeadless()
	defer b.srv.shutdownHeadless()
	if b.srv.headless["t1"] == nil {
		t.Fatalf("runners %v", b.srv.headless)
	}
	if _, err := os.Stat(log); err == nil {
		t.Error("fakeclaude ran")
	}
	_, body, _ := b.do(t, "GET", "/api/state", b.token, nil)
	if !strings.Contains(body, `"name":"t1","label":"","color":"","paneId":null,"agents":[],"headless":{"status":"stopped"`) || strings.Contains(body, `"mode"`) {
		t.Errorf("state %s", body)
	}
}

// The last claude check (<state>/canary.json) reaches the state and the headless ones: a
// failed one is a canary warning, and the version warning tells it; a failed one alerts once
// (the PC's notification here), a passing one ends the warning.
func TestHeadlessClaudeCheck(t *testing.T) {
	log, home := fakeClaudeEnv(t)
	state := t.TempDir()
	write := func(at time.Time, ok bool, failed string) {
		os.WriteFile(filepath.Join(state, "canary.json"), fmt.Appendf(nil, `{"at":%d,"version":"2.1.330","ok":%v,"failed":[%s]}`, at.UnixMilli(), ok, failed), 0o600)
	}
	first := time.Date(2026, 11, 26, 9, 0, 0, 0, time.Local)
	write(first, false, `"resume"`)
	clock := fakeherdr.NewFakeClock()
	var shown sync.Mutex
	var alerts []string
	def := desk.OrchestratorDef{Name: "h1",
		Env: map[string]string{"FAKECLAUDE_LOG": log, "FAKECLAUDE_VERSION": "2.1.330"}}.In(state)
	tb := startBridge(t, desk.Config{StateDir: state, Orchestrators: []desk.OrchestratorDef{def}}, func(m string, p json.RawMessage) (fakeherdr.Reply, bool) {
		if m == "notification.show" && strings.Contains(string(p), "claude check failed") {
			shown.Lock()
			alerts = append(alerts, string(p))
			shown.Unlock()
		}
		return fakeherdr.Reply{}, false
	}, func(s *server) { s.headless["h1"].clock = clock })
	t.Cleanup(tb.srv.shutdownHeadless)
	b := &hlBridge{tb, log, home, "h1", clock, &interruptGate{}}
	nAlerts := func() int { shown.Lock(); defer shown.Unlock(); return len(alerts) }
	warning := func(v model.OrchestratorView, kind string) string {
		for _, w := range v.Headless.Warnings {
			if w.Kind == kind {
				return w.Message + " " + strings.Join(w.Actions, ",")
			}
		}
		return ""
	}
	failedFirst := "failed on " + first.Format("2006-01-02 15:04") + " (2.1.330: resume)"

	_, body, _ := b.do(t, "GET", "/api/state", b.token, nil)
	if !strings.Contains(body, fmt.Sprintf(`"claudeCheck":{"at":%d,"version":"2.1.330","ok":false,"failed":["resume"]}`, first.UnixMilli())) {
		t.Fatalf("state: %s", body)
	}
	if w := warning(b.view(t), "canary"); !strings.Contains(w, failedFirst) || !strings.HasSuffix(w, "until a check passes ") { // no fix offered
		t.Errorf("canary warning %q", w)
	}
	waitUntil(t, 5*time.Second, "the alert", func() bool { return nAlerts() == 1 })
	// a start and a Clear keep the check: its warnings stand at once, no tick needed
	for _, action := range []string{"start", "clear"} {
		if code, body := b.post(t, action, ""); code != 200 {
			t.Fatalf("%s: %d %s", action, code, body)
		}
		v := b.waitStatus(t, "idle")
		if w := warning(v, "canary"); !strings.Contains(w, failedFirst) {
			t.Errorf("after %s: canary %q", action, w)
		}
		if w := warning(v, "version"); !strings.Contains(w, "Claude Code 2.1.330 is older than the supported versions ("+supportedRange()+"): update it") ||
			!strings.Contains(w, "the last check "+failedFirst) {
			t.Errorf("after %s: version %q", action, w)
		}
	}
	// a passing check ends the canary warning, and the version warning says so
	write(first.Add(time.Hour), true, "")
	b.srv.checkClaude()
	if v := b.view(t); warning(v, "canary") != "" || !strings.Contains(warning(v, "version"), "the last check passed on "+first.Add(time.Hour).Format("2006-01-02 15:04")) {
		t.Errorf("after a passing check: %+v", v.Headless.Warnings)
	}
	write(first.Add(2*time.Hour), false, `"interrupt"`)
	b.srv.checkClaude()
	b.srv.bg.Wait() // its notification (and any other in flight) shown
	if n := nAlerts(); n != 2 {
		t.Errorf("%d alerts: %q", n, alerts)
	}
	// Claude Code on a supported version, updated before an automatic restart: the version warning goes. The
	// update is the claude binary, as on a PC: a runner's def (its Env too) is read unlocked, never written once it runs
	updated := filepath.Join(t.TempDir(), "claude")
	os.WriteFile(updated, []byte("#!/bin/sh\nexport FAKECLAUDE_VERSION="+newestSupported()+"\nexec '"+os.Getenv("YOICKS_CLAUDE_BIN")+"' \"$@\"\n"), 0o700)
	t.Setenv("YOICKS_CLAUDE_BIN", updated)
	b.restarted(t) // a crash, then the automatic restart (not a Clear, which drops every warning)
	if w := warning(b.view(t), "version"); w != "" {
		t.Errorf("a supported version still warned: %q", w)
	}
	b.srv.checkClaude()
	if w := warning(b.view(t), "version"); w != "" {
		t.Errorf("a check brought the version warning back: %q", w)
	}
	// the same version once the list drops it (an update of claude-versions.txt): its next start warns, as newer
	dropped := newestSupported()
	withVersions(t, "1.0.0", "2.0.0")
	b.restarted(t)
	if w := warning(b.view(t), "version"); !strings.HasPrefix(w, "Claude Code "+dropped+" is newer than the supported versions (1.0.0–2.0.0): not in the list yet") {
		t.Errorf("a version dropped from the list: %q", w)
	}
	// a file that isn't a whole check is none; and without a headless entry it isn't read at all
	os.WriteFile(filepath.Join(state, "canary.json"), []byte(`{"at":1,"ok":fal`), 0o600)
	b.srv.checkClaude()
	if _, body, _ := b.do(t, "GET", "/api/state", b.token, nil); !strings.Contains(body, `"claudeCheck":null`) {
		t.Errorf("half a file: %s", body)
	}
	write(first, false, `"resume"`)
	plain := startBridge(t, desk.Config{StateDir: state}, nil, nil)
	if _, body, _ := plain.do(t, "GET", "/api/state", plain.token, nil); !strings.Contains(body, `"claudeCheck":null`) {
		t.Errorf("read without a headless entry: %s", body)
	}
}
