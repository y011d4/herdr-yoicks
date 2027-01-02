package app

// A headless orchestrator's child process: the checks before its start (billing, the orphan
// scan), its start, its stdout read into the stream model line by line, its end and restarts.
//
// The child's argv carries --mcp-config <its Desk>/state/mcp.json, which only the
// bridge writes: the marker that tells its own (orphaned) child from a `claude --resume`
// the user runs on the same session. Its environment is an allowlist (never HERDR_*, which
// would make herdr's hooks report it as a pane, nor any billing variable, but those a Desk with
// billing "any" has in its own env.json: never one of the PC's).

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/account"
	"github.com/y011d4/herdr-yoicks/internal/desk"
	"github.com/y011d4/herdr-yoicks/internal/fsx"
	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/internal/transcript"
)

// managedSettingsPath is Claude Code's managed (system-wide) settings file.
var managedSettingsPath = "/etc/claude-code/managed-settings.json"

const restartedNotice = "[yoicks] restarted while you were working; check overview."

// claudeBin is the claude the bridge runs: YOICKS_CLAUDE_BIN (tests: tools/fakeclaude),
// else claude on PATH.
func claudeBin() string { return model.FirstNonEmpty(os.Getenv("YOICKS_CLAUDE_BIN"), "claude") }

// headlessArgv is the child's arguments: a resumed or a new session, no MCP server but the
// bridge's, manual permissions through its approve, the built-in ones of tools (headlessTools', or
// the Desk's own; "": none), and the bridge's allowed unasked.
func headlessArgv(sessionID string, resume bool, mcpConfig string, tools []string) []string {
	session := "--session-id"
	if resume {
		session = "--resume"
	}
	argv := []string{"-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
		session, sessionID, "--mcp-config", mcpConfig, "--strict-mcp-config",
		"--permission-prompt-tool", "mcp__yoicks__approve", "--permission-mode", "manual"}
	var builtin, ours []string
	for _, t := range tools {
		switch {
		case strings.HasPrefix(t, "mcp__yoicks__"):
			ours = append(ours, t)
		case !strings.HasPrefix(t, "mcp__"): // (an MCP server's own: its Desk's command gives the server)
			builtin = append(builtin, t)
		}
	}
	argv = append(argv, "--tools", strings.Join(builtin, ","))
	if len(ours) > 0 {
		argv = append(argv, "--allowedTools", strings.Join(ours, ","))
	}
	return argv
}

// toolset is the exact tools its child must report at init: the Desk's own, or headlessTools.
func (r *headlessRunner) toolset() []string {
	if len(r.def.Tools) > 0 {
		return r.def.Tools
	}
	return headlessTools(r.tools)
}

// command is what runs as its claude, with args: the Desk's own command, args after its own, else claude. Every run goes
// through it, the billing check's too: what the command adds (a key in its script) is checked with it.
func (r *headlessRunner) command(args []string) []string {
	if own := r.def.Command; len(own) > 0 {
		return append(slices.Clone(own), args...)
	}
	return append([]string{claudeBin()}, args...)
}

// headlessTools is the exact tool set a child reports at init: AskUserQuestion, then the
// bridge's (approve is hidden by Claude Code itself).
func headlessTools(tools bool) []string {
	out := []string{"AskUserQuestion"}
	if tools {
		for _, t := range yoicksTools {
			out = append(out, "mcp__yoicks__"+t)
		}
	}
	return out
}

// headlessEnv is the child's environment: the allowlisted parts of the bridge's, TERM=dumb,
// then the entry's own (herdr variables never, whichever side has them, nor billing ones, but the
// entry's own with anyBilling).
func headlessEnv(parent []string, entry map[string]string, anyBilling bool) []string {
	keep := []string{"HOME", "PATH", "USER", "LOGNAME", "SHELL", "LANG", "TZ", "TMPDIR"}
	var env []string
	for _, kv := range parent {
		k, _, _ := strings.Cut(kv, "=")
		if (slices.Contains(keep, k) || strings.HasPrefix(k, "LC_")) && entry[k] == "" {
			env = append(env, kv)
		}
	}
	env = append(env, "TERM=dumb")
	for _, k := range slices.Sorted(func(yield func(string) bool) {
		for k := range entry {
			if !yield(k) {
				return
			}
		}
	}) {
		if (anyBilling || !desk.BillingVar(k)) && !strings.HasPrefix(k, "HERDR_") && k != "TERM" {
			env = append(env, k+"="+entry[k])
		}
	}
	return env
}

// settingsBilling is what in a Claude Code settings file could bill an API key ("" = nothing):
// an env billing variable or an apiKeyHelper. claude auth status doesn't see a settings
// file's env. A file that isn't JSON counts too (fail closed).
func settingsBilling(content []byte) string {
	var s struct {
		Env          map[string]any `json:"env"`
		APIKeyHelper any            `json:"apiKeyHelper"`
	}
	if json.Unmarshal(content, &s) != nil {
		return "unreadable JSON"
	}
	for _, k := range slices.Sorted(func(yield func(string) bool) {
		for k := range s.Env {
			if !yield(k) {
				return
			}
		}
	}) {
		if desk.BillingVar(k) {
			return "env." + k
		}
	}
	if s.APIKeyHelper != nil && s.APIKeyHelper != "" {
		return "apiKeyHelper"
	}
	return ""
}

// heldSession sorts the claudes that matter to a start: ours (with the bridge's marker, the path of its MCP config: an
// earlier bridge's child, whatever its session) and anyone else's holding sessionID (a user's `claude --resume`).
func heldSession(procs []procArgs, sessionID, marker string) (ours, others []procArgs) {
	for _, p := range procs {
		switch {
		case hasMarker(p.argv, marker):
			ours = append(ours, p)
		case sessionID != "" && slices.Contains(p.argv, sessionID):
			others = append(others, p)
		}
	}
	return ours, others
}

// orphanTarget is what kill gets for an orphan: its group (-pid) only when it leads one,
// else the process alone (a group it merely belongs to may be anyone's).
func orphanTarget(pid, pgid int) int {
	if pgid == pid {
		return -pid
	}
	return pid
}

func hasMarker(argv []string, mcpConfig string) bool {
	i := slices.Index(argv, "--mcp-config")
	return i >= 0 && i+1 < len(argv) && argv[i+1] == mcpConfig
}

type procArgs struct {
	pid  int
	argv []string
}

// claudeProcs is this host's claude processes and their argv (/proc: Linux only; none elsewhere).
func claudeProcs() []procArgs {
	entries, _ := os.ReadDir("/proc")
	var out []procArgs
	for _, e := range entries {
		pid, err := strconv.Atoi(e.Name())
		if err != nil {
			continue
		}
		b, err := os.ReadFile("/proc/" + e.Name() + "/cmdline")
		if err != nil || len(b) == 0 {
			continue
		}
		argv := strings.Split(strings.TrimSuffix(string(b), "\x00"), "\x00")
		comm, _ := os.ReadFile("/proc/" + e.Name() + "/comm")
		if filepath.Base(argv[0]) == "claude" || strings.TrimSpace(string(comm)) == "claude" {
			out = append(out, procArgs{pid, argv})
		}
	}
	return out
}

type hlChild struct {
	cmd      *exec.Cmd
	stdin    *os.File
	wlock    chan struct{} // one write at a time; a channel, so a stop can wait for it a bounded time
	stdinEnd sync.Once
	stderr   *model.TailWriter
	done     chan struct{} // closed once it has exited and its stdout is read
	expected bool          // its exit was asked for (r.mu)
	failed   bool          // it is being killed for an error: what it still says is ignored (r.mu)
	epoch    int           // the runner's epoch it began in: what it asks carries this, not a later Stop/Clear's
	// its Claude Code says what it does with a message written with a uuid (command_lifecycle: lifecycleSince on, as
	// --version said at its start): one that doesn't leaves the outbox to its turns' ends, and never tells one undelivered
	lifecycle bool
}

func (c *hlChild) write(v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	c.wlock <- struct{}{}
	defer func() { <-c.wlock }()
	c.stdin.SetWriteDeadline(time.Now().Add(5 * time.Second)) // a child that stopped reading can't hang a request
	_, err = c.stdin.Write(append(b, '\n'))
	return err
}

func (c *hlChild) closeStdin() { c.stdinEnd.Do(func() { c.stdin.Close() }) }

// hasTranscript is whether Claude Code has its session's transcript where it looks for one: its
// account's projects/<slug of its cwd as the child sees it, links resolved>/<id>.jsonl, followed
// wherever that links (unlike the chat's read, no containment applies to what Claude Code resumes),
// else any other project dir of that account: Claude Code (2.1.322) resumes a session from there
// too, as after the orchestrator's dir moved without its project dir, where beginning again under
// the same id would be a new conversation. A loop rather than a glob: a config dir's path may hold
// glob characters.
func (r *headlessRunner) hasTranscript() bool {
	sid := r.session()
	if sid == "" || !transcript.IsSessionID(sid) {
		return false
	}
	dir := r.def.Dir
	if real, err := filepath.EvalSymlinks(dir); err == nil {
		dir = real
	}
	projects := account.ForConfigDir(r.def.Env["CLAUDE_CONFIG_DIR"], "")
	if _, err := os.Stat(filepath.Join(projects, transcript.Slug(dir), sid+".jsonl")); err == nil {
		return true // without listing projects, which may be unreadable
	}
	entries, _ := os.ReadDir(projects)
	for _, e := range entries {
		if _, err := os.Stat(filepath.Join(projects, e.Name(), sid+".jsonl")); err == nil {
			return true
		}
	}
	return false
}

// agentInDir is the pane of a herdr agent running in dir or below ("" = none).
func agentInDir(rpc model.Rpc, dir string) (string, error) {
	raw, err := rpc("agent.list", nil)
	if err != nil {
		return "", err
	}
	var list struct {
		Agents []struct {
			PaneID string `json:"pane_id"`
			Cwd    string `json:"cwd"`
		} `json:"agents"`
	}
	json.Unmarshal(raw, &list)
	for _, a := range list.Agents {
		if a.Cwd == dir || strings.HasPrefix(a.Cwd, dir+"/") {
			return a.PaneID, nil
		}
	}
	return "", nil
}

// start runs the checks, then the child; r.op held.
func (r *headlessRunner) start(resume bool) error {
	if _, err := os.Stat(r.def.Desk); err != nil { // taken out, its dir moved to removed/ (internal/desk), or deleted
		return &model.LifecycleError{Status: 409, Code: "gone", Message: "its directory " + r.def.Desk + " is gone: restart the bridge"}
	}
	others := r.reapOrphans() // first: whatever refuses this start, an earlier bridge's child stops
	if kind, msg := r.def.Refused(); msg != "" {
		return r.fail(kind, &model.LifecycleError{Status: 409, Code: kind + "_refused", Message: msg})
	}
	if r.rpc != nil {
		// best-effort: herdr down must not keep the orchestrator from coming back
		if pane, err := agentInDir(r.rpc, r.def.Dir); err != nil {
			r.log("could not check for an agent in %s: %s", r.def.Dir, err)
		} else if pane != "" { // a claude the user runs there by hand, on its session or not
			return &model.LifecycleError{Status: 409, Code: "already_running", Message: fmt.Sprintf("an agent runs in its dir (pane %s): end it first", pane)}
		}
	}
	mcpConfig := r.def.StateFile("mcp.json")
	// a session that has had no message has no transcript, and Claude Code can't resume it ("No
	// conversation found"): it begins again under the same id (nothing of it is lost)
	begin := resume && !r.hasTranscript()
	if resume && len(others) > 0 {
		return &model.LifecycleError{Status: 409, Code: "session_in_use", Message: fmt.Sprintf(
			"another claude (pid %d) runs its session %s: end it first (yoicks never stops it; only Linux, with /proc, can see it)", others[0].pid, r.session())}
	}
	if err := desk.EnsureDir(r.def, r.rules); err != nil {
		return r.fail("start", &model.LifecycleError{Status: 500, Code: "error", Message: "could not write " + r.def.Dir + ": " + err.Error()})
	}
	env := append(headlessEnv(os.Environ(), r.def.Env, r.def.AnyBilling), r.extraEnv...)
	out, err := r.check(env, "--version")
	if err != nil {
		return r.fail("start", &model.LifecycleError{Status: 500, Code: "claude_failed", Message: "claude --version failed: " + err.Error()})
	}
	version, _, _ := strings.Cut(strings.TrimSpace(string(out)), " ")
	r.mu.Lock()
	r.model.version = version
	versionAlert := func() {}
	if msg := versionWarning(version, r.model.check); msg != "" {
		versionAlert = r.warn("version", msg)
	} else { // back on a supported version (an update between restarts): no warning left over
		r.warnings = slices.DeleteFunc(r.warnings, func(w model.HeadlessWarning) bool { return w.Kind == "version" })
	}
	r.mu.Unlock()
	versionAlert()
	if r.def.AnyBilling {
		r.log("billing: any (desk.json): not checked")
	} else if err := r.checkBilling(env); err != nil {
		return err
	}
	if r.mcpURL == "" {
		return r.fail("start", &model.LifecycleError{Status: 500, Code: "error", Message: "the bridge's MCP listener isn't open (see bridge.log)"})
	}
	bearer := newBearer() // this child's own: a child from before reaches nothing
	if err := fsx.WriteIn(mcpConfig, r.mcpConfig(bearer)); err != nil {
		return r.fail("start", &model.LifecycleError{Status: 500, Code: "error", Message: "could not write " + mcpConfig + ": " + err.Error()})
	}
	// its rules as its child is about to read them (after the checks, which take seconds): a save in
	// between shows as one not read, never the other way
	rules := desk.RulesRev(r.def)
	r.mu.Lock()
	if !resume {
		r.sessionID = newUUID()
	}
	r.wanted, r.mcpBearer = true, bearer
	r.rulesRead, r.rulesNow = rules, rules
	if on := r.account(); r.ranOn != on {
		if r.ranOn != "" { // its env changed: the other account's workers, questions and topics are not this one's to hear of
			r.saved, r.wakes, r.deferred, r.topicsFrom = nil, nil, nil, model.NowMs()
		}
		r.ranOn = on
	}
	r.epoch++ // a new child: what the one before asked registers nothing
	notice := r.interrupted
	r.interrupted = false
	r.persist()
	argv := headlessArgv(r.sessionID, resume && !begin, mcpConfig, r.toolset())
	if r.modelChoice != "" {
		argv = append(argv, "--model", r.modelChoice)
	}
	r.mu.Unlock()
	if err := r.spawn(append(argv, r.extraArgs...), env); err != nil {
		return r.fail("start", &model.LifecycleError{Status: 500, Code: "claude_failed", Message: "could not start claude: " + err.Error()})
	}
	r.mu.Lock()
	c := r.child
	r.mu.Unlock()
	if c != nil { // the models the Desk offers, the one in effect, and the per-model limits
		c.write(map[string]any{"type": "control_request", "request_id": initRequest, "request": map[string]any{"subtype": "initialize"}})
		c.write(map[string]any{"type": "control_request", "request_id": settingsRequest, "request": map[string]any{"subtype": "get_settings"}})
		c.write(usageAsk)
	}
	r.rearm()
	r.mu.Lock()
	if len(r.wakes) > 0 && strings.HasPrefix(r.wakes[0], handoverHead) && (r.wakeTimer == nil || r.wakeTimer.Stop()) {
		r.wakeTimer = nil
		r.wakeIn(0) // the fresh session's first message, ahead of any the user sends
	}
	r.scheduleWakes() // the ones it missed while down
	r.mu.Unlock()
	if notice && len(r.def.Tools) == 0 { // (one with tools of its own has no overview to check)
		r.write(restartedNotice, nil)
	}
	return nil
}

// checkBilling refuses a start that could bill anything but the Claude subscription.
func (r *headlessRunner) checkBilling(env []string) error {
	// its output holds the account's email: only these two fields are ever read or logged
	var auth struct {
		AuthMethod       string `json:"authMethod"`
		SubscriptionType string `json:"subscriptionType"`
	}
	out, err := r.check(env, "auth", "status", "--json")
	json.Unmarshal(out, &auth)
	r.log("auth status: authMethod=%s subscriptionType=%s", auth.AuthMethod, auth.SubscriptionType)
	if err != nil || auth.AuthMethod != "claude.ai" || auth.SubscriptionType == "" {
		message := fmt.Sprintf("claude auth status says authMethod %q, subscription %q: headless runs only on a claude.ai subscription", auth.AuthMethod, auth.SubscriptionType)
		if err != nil && len(r.def.Command) > 0 {
			message += " (its command: " + err.Error() + ")"
		}
		return r.fail("auth", &model.LifecycleError{Status: 409, Code: "auth_refused", Message: message})
	}
	if found := r.scanSettings(); found != "" {
		return r.fail("billing", &model.LifecycleError{Status: 409, Code: "billing_refused", Message: found + ": a headless orchestrator never runs with an API key"})
	}
	return nil
}

// reapOrphans kills the children an earlier bridge left (they carry its marker) and returns
// the other claudes on its session, which it never kills; none outside Linux (no /proc).
// r.op held, with no child of its own.
func (r *headlessRunner) reapOrphans() []procArgs {
	if runtime.GOOS != "linux" {
		return nil
	}
	ours, others := heldSession(claudeProcs(), r.session(), r.def.StateFile("mcp.json"))
	for _, p := range ours {
		r.killOrphan(p.pid)
	}
	return others
}

// reap is the bridge's start for one it doesn't start: only the orphans go.
func (r *headlessRunner) reap() {
	defer r.recoverAt("the orphan scan")
	r.op.Lock()
	defer r.op.Unlock()
	r.mu.Lock()
	running := r.child != nil
	r.mu.Unlock()
	if !running {
		r.reapOrphans()
	}
}

// scriptError is the end of what a Desk's own command wrote to stderr, as its errors tell it: what may be a key hidden,
// and nothing at all of a script that traces itself (set -x), whose lines may have one in any form.
func scriptError(w *model.TailWriter) string {
	stderr := model.StripANSI(w.Lines()) // (of a cut line, what makes it one to hide may be gone)
	if strings.HasPrefix(stderr, "+") || strings.Contains(stderr, "\n+") {
		return "what it wrote isn't shown: it traces its commands (set -x)"
	}
	said := []rune(hideSecrets(model.OneLine(stderr)))
	return string(said[max(0, len(said)-200):])
}

// check runs its claude (command) with args under the child's env, in its dir (≤15 s).
func (r *headlessRunner) check(env []string, args ...string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	argv := r.command(args)
	cmd := exec.CommandContext(ctx, argv[0], argv[1:]...)
	cmd.Dir, cmd.Env = r.def.Dir, env
	cmd.Stdout = &model.CappedBuffer{Max: 64 * 1024}
	why := &model.TailWriter{}
	if len(r.def.Command) > 0 { // what its own script says of its failure
		cmd.Stderr = why
	}
	cmd.WaitDelay = time.Second
	err := cmd.Run()
	if tail := scriptError(why); err != nil && tail != "" {
		err = fmt.Errorf("%w: %s", err, tail)
	}
	return cmd.Stdout.(*model.CappedBuffer).Bytes(), err
}

// scanSettings is the first settings file that could bill an API key ("" = none).
func (r *headlessRunner) scanSettings() string {
	user := model.FirstNonEmpty(r.def.Env["CLAUDE_CONFIG_DIR"], filepath.Join(account.Home(), ".claude"))
	for _, p := range []string{filepath.Join(user, "settings.json"), filepath.Join(r.def.Dir, ".claude", "settings.json"),
		filepath.Join(r.def.Dir, ".claude", "settings.local.json"), managedSettingsPath} {
		if b, err := os.ReadFile(p); err == nil {
			if found := settingsBilling(b); found != "" {
				return p + " has " + found
			}
		}
	}
	return ""
}

// killOrphan ends an earlier bridge's child (it carries the marker): its process group
// when it leads one, as the bridge starts it, else only itself.
func (r *headlessRunner) killOrphan(pid int) {
	pgid, _ := syscall.Getpgid(pid)
	target := orphanTarget(pid, pgid)
	r.log("orphan: killing pid %d (group: %v)", pid, target < 0)
	syscall.Kill(target, syscall.SIGKILL)
	for end := time.Now().Add(2 * time.Second); time.Now().Before(end) && syscall.Kill(pid, 0) == nil; time.Sleep(20 * time.Millisecond) {
	}
}

// spawn starts the child; r.op held.
func (r *headlessRunner) spawn(argv, env []string) error {
	outR, outW, err := os.Pipe()
	if err != nil {
		return err
	}
	inR, inW, err := os.Pipe()
	if err != nil {
		outR.Close()
		outW.Close()
		return err
	}
	run := r.command(argv)
	cmd := exec.Command(run[0], run[1:]...)
	cmd.Dir, cmd.Env = r.def.Dir, env
	cmd.Stdin, cmd.Stdout = inR, outW
	c := &hlChild{cmd: cmd, stdin: inW, stderr: &model.TailWriter{}, done: make(chan struct{}), wlock: make(chan struct{}, 1)}
	cmd.Stderr = c.stderr
	cmd.WaitDelay = time.Second
	cmd.SysProcAttr = model.ChildSysProcAttr()
	started := make(chan error, 1)
	go func() {
		defer r.recoverAt("the child's waiter")
		// Pdeathsig fires when the thread that started the child ends, not the bridge: this
		// goroutine keeps that thread until the child has exited
		runtime.LockOSThread()
		defer runtime.UnlockOSThread()
		err := cmd.Start()
		inR.Close()
		outW.Close()
		if err != nil {
			outR.Close()
			inW.Close()
			started <- err
			return
		}
		// it is the running child before its first line is read or its exit seen: neither may
		// find another child (the init check would be skipped, a dead child left as running)
		r.mu.Lock()
		if r.child != nil { // it outlived stopChild, which gave up on it: its end, if it comes, finds this one
			r.release()
		}
		r.child, r.lastEvent, c.epoch = c, r.clock.Now(), r.epoch
		c.lifecycle = atLeast(r.model.version, lifecycleSince)
		r.model.inited, r.model.unreadableRun, r.model.yoicksUses, r.served = false, 0, nil, map[string]bool{}
		r.model.compact = nil // one the child before was in the middle of ended with it
		r.model.expectTools, r.model.expectMCP = r.toolset(), true
		r.model.ownTools, r.model.anyBilling = len(r.def.Tools) > 0, r.def.AnyBilling
		r.model.checkAccount, r.model.subscribed = len(r.def.Command) > 0 && !r.def.AnyBilling, false
		r.model.Status = "idle"
		r.idleSince = r.clock.Now() // (autoCompact's quiet: not the time it was stopped)
		r.mu.Unlock()
		started <- nil
		read := make(chan struct{})
		go r.readStdout(c, outR, read)
		werr := cmd.Wait()
		select {
		case <-read:
		case <-time.After(time.Second): // something it left running holds stdout
			outR.Close()
			<-read
		}
		r.exited(c, werr)
		close(c.done)
	}()
	if err := <-started; err != nil {
		return err
	}
	if r.startedHook != nil {
		r.startedHook()
	}
	r.mu.Lock()
	closed := r.closed
	r.mu.Unlock()
	r.log("started pid %d, session %s (%s)", cmd.Process.Pid, r.session(), argv[6])
	go r.watchSilence(c)
	r.onChange()
	if closed { // the bridge began to shut down meanwhile
		r.stopChild(c)
	}
	return nil
}

// readStdout feeds each stdout line to the model; closes read at the end.
func (r *headlessRunner) readStdout(c *hlChild, out *os.File, read chan struct{}) {
	defer close(read)
	defer out.Close()
	defer r.recoverAt("the stdout reader")
	const maxLine = 16 << 20
	br := bufio.NewReaderSize(out, 64<<10)
	var line []byte
	tooLong := false
	for {
		chunk, err := br.ReadSlice('\n')
		if len(line)+len(chunk) <= maxLine {
			line = append(line, chunk...)
		} else {
			tooLong = true
		}
		if err == bufio.ErrBufferFull {
			continue
		}
		if tooLong {
			line = []byte("(a line over 16 MB)")
		}
		if l := strings.TrimSpace(string(line)); l != "" {
			r.onLine(c, []byte(l))
		}
		line, tooLong = line[:0], false
		if err != nil {
			return
		}
	}
}

func (r *headlessRunner) onLine(c *hlChild, line []byte) {
	if r.lineHook != nil {
		r.lineHook(line)
	}
	var alerts []func()
	r.mu.Lock()
	if r.child != c || c.failed {
		r.mu.Unlock()
		return
	}
	epoch := c.epoch // its own: a Stop or Clear may already have begun the next epoch while it still talks
	r.lastEvent = r.clock.Now()
	r.warnings = slices.DeleteFunc(r.warnings, func(w model.HeadlessWarning) bool { return w.Kind == "silent" })
	from, seq := r.model.Status, r.model.CompletionSeq
	step := r.model.apply(line, model.NowMs())
	// the pending question's tool_result: Claude Code gave its call up on its own (its MCP idle limit, a
	// machine waking from a sleep past it), never telling the bridge. Its question ends with it, approve's
	// wait too, so a late answer is refused rather than lost.
	abandoned := ""
	for _, id := range step.Ended {
		if r.inTurn[id] {
			r.inTurn[id] = false
		}
	}
	if p := r.pending; p != nil && slices.Contains(step.Ended, p.toolUse) {
		abandoned = p.id
		r.denyPending("Claude Code ended this call")
		if r.model.Status == "blocked" {
			r.model.Status = "working"
		}
	}
	// a pending question keeps it blocked: its turn's init (stdout) can be read after the
	// question itself came (over MCP)
	if r.pending != nil && r.model.Status == "working" {
		r.model.Status = "blocked"
	}
	to := r.model.Status
	if r.model.CompletionSeq != seq || step.Persist {
		r.persist()
	}
	if step.TurnEnd {
		if to == "done" || !c.expected { // (stopChild's interrupt is no ■: exited tells)
			r.givenOver(c, to != "failed", false)
		}
		// the failure of the turn before (this one's, if it failed too, is in step.Warnings): told again only once one ends well
		r.warnings = slices.DeleteFunc(r.warnings, func(w model.HeadlessWarning) bool { return w.Kind == "turn_failed" })
		switch to {
		case "done":
			delete(r.alerted, "turn_failed")
		case "failed":
			r.autoTried = -1 // no completed turn (CompletionSeq), but autoCompact may try again after it as after one
		}
	}
	if to != from && (to == "done" || to == "idle" || to == "failed") {
		r.idleSince = r.clock.Now()  // (autoCompact's quiet)
		for _, o := range r.outbox { // a turn ended, or a local command typed as a message (/compact): no longer an interrupt's to give back
			o.over = o.over || o.child == c && o.State == "taken"
		}
		// one that says nothing of its messages has taken them in by now, or takes them next
		if !c.lifecycle {
			r.outbox = slices.DeleteFunc(r.outbox, func(o *hlOutgoing) bool { return o.child == c })
		}
	}
	var cancelled *hlOutgoing // taken in, then cancelled: in its transcript, or never (an interrupt overtook it)
	if cmd := step.Command; cmd != nil {
		cancelled = r.lifecycle(cmd)
		for _, g := range r.given {
			g.taken = g.taken || g.id == cmd.ID && cmd.State == "started"
		}
	}
	for _, w := range step.Warnings {
		alerts = append(alerts, r.warn(w.Kind, w.Message))
	}
	if value, ok := r.switches[step.Acked]; ok { // before its ack: SetModel answers with the choice kept
		delete(r.switches, step.Acked)
		if step.AckError == "" {
			r.chooseModel(value)
		}
	}
	if ch := r.acks[step.Acked]; ch != nil {
		ch <- step.AckError
		delete(r.acks, step.Acked)
	}
	for _, res := range step.Results {
		// an error for a call the bridge never served failed on the way (the MCP session, its
		// bearer, the transport), whatever Claude Code's words for it
		if res.IsError && !r.served[res.ID] {
			alerts = append(alerts, r.warn("mcp_call", res.Tool+" failed before reaching the bridge ("+res.Error+"); Clear to reconnect"))
		}
		delete(r.served, res.ID)
	}
	if step.Fatal != "" {
		c.expected, c.failed = true, true
		r.denyPending("the orchestrator was stopped")
		r.endTurns()
		r.model.Status = "error"
		alerts = append(alerts, r.warn("init", step.Fatal))
	}
	r.mu.Unlock()
	for _, l := range []string{step.Init, step.Log} {
		if l != "" {
			r.log("%s", l)
		}
	}
	if abandoned != "" {
		r.log("question %s ended by Claude Code, unanswered", abandoned)
	}
	if step.Reply != nil {
		c.write(step.Reply)
	}
	if step.Fatal != "" {
		syscall.Kill(-c.cmd.Process.Pid, syscall.SIGKILL)
	}
	if step.Ask != "" {
		r.watchAsk(step.Ask)
	}
	r.activity.Add(r.def.Name, step.Reports...)
	if cu := step.CanUse; cu != nil {
		r.canUse(c, cu, epoch)
	}
	for _, a := range alerts {
		a()
	}
	if o := cancelled; o != nil {
		in := r.inTranscript(o.ID) // (its file read without r.mu; nothing else settles an entry of a child still read)
		r.mu.Lock()
		if !in {
			o.State = "undelivered"
			r.persist()
			r.log("message %s cancelled before its turn began", o.ID)
		} else if i := slices.Index(r.outbox, o); i >= 0 {
			r.outbox = slices.Delete(r.outbox, i, i+1)
		}
		r.mu.Unlock()
	}
	r.statusChanged(from, to)
	r.onChange()
}

// watchSilence warns when it has been working without a single event (heartbeats included)
// for r.silence.
func (r *headlessRunner) watchSilence(c *hlChild) {
	defer r.recoverAt("the silence watch")
	for {
		select {
		case <-c.done:
			return
		case <-r.clock.After(r.silence / 6):
		}
		r.mu.Lock()
		alert := func() {}
		silent := r.child == c && r.model.Status == "working" && r.clock.Now().Sub(r.lastEvent) >= r.silence &&
			!slices.ContainsFunc(r.warnings, func(w model.HeadlessWarning) bool { return w.Kind == "silent" })
		if silent {
			alert = r.warn("silent", fmt.Sprintf("no event for %s while working", r.silence.Round(time.Second)))
		}
		r.mu.Unlock()
		if silent {
			alert()
			r.onChange()
		}
	}
}

// release lets the running child go (r.mu held): at its end or, where it outlived stopChild, as the next one begins
// (spawn). Its requests are answered (closed), its question denied, and its questions on their way never come. Its
// messages are its end's (exited), once its stdout is read whole: its reader may still be settling one.
func (r *headlessRunner) release() {
	r.child = nil
	for id, ch := range r.acks {
		close(ch)
		delete(r.acks, id)
	}
	clear(r.switches)
	r.denyPending("the orchestrator ended")
	clear(r.asks)
	r.endTurns()
}

// exited follows the child's end: asked for, or a crash to restart after. One that outlived stopChild was let go as the
// next one began: only its messages are left to it.
func (r *headlessRunner) exited(c *hlChild, werr error) {
	r.mu.Lock()
	r.outboxEnded(c)
	r.givenOver(c, false, true)
	if r.child != c {
		r.mu.Unlock()
		r.log("pid %d ended, replaced already", c.cmd.Process.Pid)
		r.onChange()
		return
	}
	r.release()
	busy := r.model.Status == "working" || r.model.Status == "blocked"
	how := "exit 0"
	if werr != nil {
		how = werr.Error()
	}
	tail := c.stderr.String()
	if len(r.def.Command) > 0 {
		tail = scriptError(c.stderr)
	}
	if tail != "" {
		how += ": " + tail
	}
	r.log("pid %d ended (%s)", c.cmd.Process.Pid, how)
	if c.expected || r.closed {
		if r.model.Status != "error" {
			r.model.Status = "stopped"
		}
		r.mu.Unlock()
		r.onChange()
		return
	}
	now := r.clock.Now()
	r.crashes = append(slices.DeleteFunc(r.crashes, func(t time.Time) bool { return now.Sub(t) > r.crashWindow }), now)
	var alert func()
	if n := len(r.crashes); n > len(r.restartDelays) {
		r.model.Status = "error"
		alert = r.warn("restart_limit", fmt.Sprintf("Claude Code exited %d times within %s; stopped (%s)", n, r.crashWindow, how))
	} else {
		delay := r.restartDelays[n-1]
		r.model.Status = "stopped"
		alert = r.warn("exited", fmt.Sprintf("Claude Code exited unexpectedly (%s); restarting in %s", how, delay))
		r.restartTimer = r.clock.AfterFunc(delay, func() { r.restart(busy) })
	}
	r.mu.Unlock()
	alert()
	r.onChange()
}

// restart resumes the session after a crash; tells it when the crash cut a turn.
func (r *headlessRunner) restart(busy bool) {
	defer r.recoverAt("the restart")
	r.op.Lock()
	defer r.op.Unlock()
	r.mu.Lock()
	r.restartTimer = nil
	skip := r.child != nil || !r.wanted || r.closed
	if !skip && busy {
		r.interrupted = true // start sends the notice
	}
	r.mu.Unlock()
	if skip {
		return
	}
	r.log("restarting with --resume")
	if err := r.start(true); err != nil {
		r.failed(err)
	}
}

// failed shows a start the bridge made by itself (at its own start, after a crash) that
// failed: the refusals have their own warning, anything else gets one.
func (r *headlessRunner) failed(err error) {
	r.log("start failed: %s", err)
	r.mu.Lock()
	shown := r.model.Status == "error" || r.child != nil // (a child: someone else started it)
	r.mu.Unlock()
	if !shown {
		r.fail("start", &model.LifecycleError{Status: 500, Code: "start_failed", Message: "could not start: " + err.Error()})
	}
}

// stopChild ends a child, on one clock from its call: interrupt (after a write in progress,
// waited for up to 200 ms; skipped when one is stuck on a child that stopped reading), close
// stdin (alone it lets a turn run to its end; it also fails that stuck write), SIGTERM to its
// group at 1.5 s, SIGKILL at 2 s, given up at 4 s.
func (r *headlessRunner) stopChild(c *hlChild) {
	began := time.Now()
	r.mu.Lock()
	c.expected = true
	r.mu.Unlock()
	select {
	case c.wlock <- struct{}{}:
		c.stdin.SetWriteDeadline(began.Add(500 * time.Millisecond))
		c.stdin.Write([]byte(`{"type":"control_request","request_id":"yoicks-stop","request":{"subtype":"interrupt"}}` + "\n"))
		<-c.wlock
	case <-time.After(200 * time.Millisecond):
	}
	c.closeStdin()
	pid := c.cmd.Process.Pid
	for _, step := range []struct {
		at  time.Duration
		sig syscall.Signal
	}{{1500 * time.Millisecond, syscall.SIGTERM}, {2 * time.Second, syscall.SIGKILL}, {4 * time.Second, 0}} {
		select {
		case <-c.done:
			return
		case <-time.After(time.Until(began.Add(step.at))):
		}
		if step.sig != 0 {
			syscall.Kill(-pid, step.sig)
		}
	}
}
