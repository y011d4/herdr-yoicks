// Package account tells which Claude account a process, a pane or a directory belongs to, so an orchestrator only
// sees and drives agents of its own account, and which Codex home a Codex worker runs on (codex.go).
//
// An account is its transcript projects root, CLAUDE_CONFIG_DIR/projects (default ~/.claude/projects). Every lookup
// answers "" when it can't tell, and callers treat that as "not yours" (fail closed). Accounts come from the
// environment: per-dir direnv .envrc files export CLAUDE_CONFIG_DIR. Nothing here holds or prints any other variable
// (an .envrc may carry secrets).
package account

import (
	"context"
	"encoding/json"
	"math"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/model"
)

// Home is the user's home: $HOME as set (even empty), else the passwd entry's.
func Home() string {
	if home, ok := os.LookupEnv("HOME"); ok {
		return home
	}
	if u, err := user.Current(); err == nil {
		return u.HomeDir
	}
	return ""
}

// ForConfigDir is CLAUDE_CONFIG_DIR/projects, else <home>/.claude/projects, resolved. home "" = Home().
func ForConfigDir(configDir, home string) string {
	if configDir != "" {
		return absPath(filepath.Join(configDir, "projects"))
	}
	if home == "" {
		home = Home()
	}
	return absPath(filepath.Join(home, ".claude", "projects"))
}

func absPath(p string) string {
	if a, err := filepath.Abs(p); err == nil {
		return a
	}
	return filepath.Clean(p)
}

// OfPid is a claude process's account, from its own environment via Linux /proc: CLAUDE_CONFIG_DIR/projects, else
// HOME/.claude/projects. "" if the process is gone, unreadable, or off-host (an ssh client: its remote claude's env
// isn't in local /proc).
//
// Least privilege: the read and filter are a `grep` subprocess's, so only the named variables ever reach this
// network-facing process; the rest of the environ (unrelated secrets) passes through grep's short-lived memory and is
// never held, logged or returned here. pid comes from herdr (not the client) and goes as an exec arg (no shell), so it
// can't inject.
func OfPid(pid int) string {
	return projectsRootOf(pid, pidEnv(pid, "CLAUDE_CONFIG_DIR", "HOME"))
}

// projectsRootOf is the account of process pid, whose environment env is: a relative path is from its cwd, as Claude
// Code takes it ("" when that can't be read).
func projectsRootOf(pid int, env map[string]string) string {
	var root string
	if configDir := env["CLAUDE_CONFIG_DIR"]; configDir != "" {
		root = filepath.Join(configDir, "projects")
	} else if home := env["HOME"]; home != "" {
		root = filepath.Join(home, ".claude", "projects")
	} else {
		return ""
	}
	if !filepath.IsAbs(root) {
		cwd, err := os.Readlink("/proc/" + strconv.Itoa(pid) + "/cwd")
		if err != nil {
			return ""
		}
		root = filepath.Join(cwd, root)
	}
	return root
}

// pidEnv is the named variables (plain names, ours) of a process's environment, read as OfPid says: grep hands over
// only those. nil when none is set or it can't be read.
func pidEnv(pid int, names ...string) map[string]string {
	if pid <= 0 {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "grep", "-z", "-a", "-E", "^("+strings.Join(names, "|")+")=", "/proc/"+strconv.Itoa(pid)+"/environ")
	out := &model.CappedBuffer{Max: 64 * 1024}
	cmd.Stdout = out
	if err := cmd.Run(); err != nil || out.Len() == 0 {
		return nil // no match / unreadable / grep absent / too big / timed out
	}
	env := map[string]string{}
	for _, rec := range strings.Split(out.String(), "\x00") {
		if k, v, ok := strings.Cut(rec, "="); ok {
			env[k] = v
		}
	}
	return env
}

// Env is the environment that starts a claude under account: CLAUDE_CONFIG_DIR for any but the default account, which
// is left unset (set, even to ~/.claude, Claude Code keeps its state elsewhere). nil for the default or an unknown
// ("") account.
func Env(account, home string) map[string]string {
	if account == "" || account == ForConfigDir("", home) {
		return nil
	}
	return map[string]string{"CLAUDE_CONFIG_DIR": filepath.Dir(account)}
}

// parseProcStat reads comm and the parent pid out of /proc/<pid>/stat ("pid (comm) state ppid …"; comm may hold
// spaces or parens).
func parseProcStat(stat string) (comm string, ppid int, ok bool) {
	lp := strings.IndexByte(stat, '(')
	rp := strings.LastIndexByte(stat, ')')
	if lp == -1 || rp < lp {
		return "", 0, false
	}
	rest := ""
	if rp+2 <= len(stat) {
		rest = stat[rp+2:]
	}
	fields := strings.Split(rest, " ")
	if len(fields) < 2 {
		return "", 0, false
	}
	if f := model.JSTrim(fields[1]); f != "" { // an empty field is 0
		n, err := strconv.Atoi(f)
		if err != nil {
			return "", 0, false
		}
		ppid = n
	}
	return stat[lp+1 : rp], ppid, true
}

func isClaude(pid int, comm string) bool {
	if comm == "claude" {
		return true
	}
	b, err := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/cmdline")
	if err != nil {
		return false
	}
	argv0, _, _ := strings.Cut(string(b), "\x00")
	return argv0 != "" && filepath.Base(argv0) == "claude"
}

// Own is the caller's account: that of the nearest `claude` ancestor (an orchestrator runs us from its Bash tool), so
// a command-line CLAUDE_CONFIG_DIR can't pose as another account. With no claude ancestor (a person in a terminal),
// our own environment.
func Own() string {
	if pid := claudeAncestor(); pid != 0 {
		return OfPid(pid)
	}
	return ForConfigDir(os.Getenv("CLAUDE_CONFIG_DIR"), "")
}

// CallerEnv is the named variables (plain names, ours; an unset or unreadable one absent) of the environment Own reads
// the account from: the nearest `claude` ancestor's. false with none (ours is the caller's then).
func CallerEnv(names ...string) (map[string]string, bool) {
	if pid := claudeAncestor(); pid != 0 {
		return pidEnv(pid, names...), true
	}
	return nil, false
}

func claudeAncestor() int {
	pid := os.Getppid()
	for hops := 0; hops < 64 && pid > 1; hops++ {
		stat, err := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/stat")
		if err != nil {
			break
		}
		comm, ppid, ok := parseProcStat(string(stat))
		if !ok {
			break
		}
		if isClaude(pid, comm) {
			return pid
		}
		pid = ppid
	}
	return 0
}

// OfPane is a pane's account: that of its foreground process group leader, the agent the shell launched. A pane whose
// shell is in the foreground (no agent) is unknown: the shell's own environ predates direnv, so it would misreport.
func OfPane(rpc model.Rpc, paneID string) (string, error) {
	fg, shell, err := ProcessInfo(rpc, paneID)
	if err != nil || fg == 0 || fg == shell {
		return "", err
	}
	return OfPid(fg), nil
}

// ProcessInfo is a pane's foreground process group id and its shell's pid (pane.process_info), 0 for one that isn't a
// pid /proc could name.
func ProcessInfo(rpc model.Rpc, paneID string) (fg, shell int, err error) {
	raw, err := rpc("pane.process_info", map[string]any{"pane_id": paneID})
	if err != nil {
		return 0, 0, err
	}
	var res struct {
		ProcessInfo struct {
			ForegroundProcessGroupID *float64 `json:"foreground_process_group_id"`
			ShellPid                 *float64 `json:"shell_pid"`
		} `json:"process_info"`
	}
	json.Unmarshal(raw, &res) // anything else: no number below, so 0
	pid := func(v *float64) int {
		if v == nil || *v != math.Trunc(*v) || *v <= 0 || *v > math.MaxInt32 {
			return 0
		}
		return int(*v)
	}
	return pid(res.ProcessInfo.ForegroundProcessGroupID), pid(res.ProcessInfo.ShellPid), nil
}

// PaneCache is each agent pane's account (or, with another lookup, its model). Refresh (with the panes that have an
// agent now) looks a pane up when it has none yet and again once ttl has passed, so an answer that couldn't tell
// ("") or one left by an agent swapped in the same pane corrects itself; panes that lost their agent are forgotten, and
// so is the answer of a lookup during which its pane lost its agent (it may describe that agent, not the next one). A
// lookup that fails is tried again on the next refresh. onChange runs when an answer changes the map or a dropped one
// leaves its pane to ask about again; the caller refreshes then, on each state change, and at least every ttl.
//
// Lookups run on their own goroutines (Go's, when set: the bridge's tracked group, which its tests wait for before
// the temp dirs and globals they set go), so Refresh never waits on one, and onChange is called with no lock held: the
// bridge calls Refresh while broadcasting, and its onChange broadcasts again.
// ponytail: a swapped agent keeps the old account for up to ttl; key on herdr's agent session if that ever matters.
type PaneCache struct {
	Go func(func()) // how a lookup is started (nil: a plain goroutine); set before the first Refresh

	lookup   func(paneID string) (string, error)
	onChange func()
	ttl      time.Duration
	now      func() time.Time

	mu        sync.Mutex
	accounts  map[string]string // "": the lookup couldn't tell
	checkedAt map[string]time.Time
	pending   map[string]bool
	dropped   map[string]bool // pending lookups whose pane lost its agent meanwhile
}

func NewPaneCache(lookup func(paneID string) (string, error), onChange func(), ttl time.Duration, now func() time.Time) *PaneCache {
	return &PaneCache{
		lookup: lookup, onChange: onChange, ttl: ttl, now: now,
		accounts: map[string]string{}, checkedAt: map[string]time.Time{},
		pending: map[string]bool{}, dropped: map[string]bool{},
	}
}

// Accounts is a copy of the pane → answer map (nil: couldn't tell).
func (c *PaneCache) Accounts() map[string]*string {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := make(map[string]*string, len(c.accounts))
	for k, v := range c.accounts {
		if v == "" {
			out[k] = nil
		} else {
			out[k] = &v
		}
	}
	return out
}

func (c *PaneCache) Refresh(agentPanes []string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	live := make(map[string]bool, len(agentPanes))
	for _, id := range agentPanes {
		live[id] = true
	}
	for id := range c.checkedAt {
		if !live[id] {
			delete(c.checkedAt, id)
			delete(c.accounts, id)
		}
	}
	for id := range c.pending {
		if !live[id] {
			c.dropped[id] = true
		}
	}
	for _, id := range agentPanes {
		if t, ok := c.checkedAt[id]; c.pending[id] || ok && c.now().Sub(t) < c.ttl {
			continue
		}
		c.pending[id] = true
		if c.Go != nil {
			c.Go(func() { c.check(id) })
		} else {
			go c.check(id)
		}
	}
}

// check is one lookup, in two steps: its answer, then the cleanup.
func (c *PaneCache) check(id string) {
	account, err := c.lookup(id)
	c.mu.Lock()
	changed := false
	if err == nil && !c.dropped[id] { // dropped: the pane's agent changed, a later refresh asks again
		c.checkedAt[id] = c.now()
		if prev, ok := c.accounts[id]; !ok || prev != account {
			c.accounts[id] = account
			changed = true
		}
	}
	c.mu.Unlock()
	if changed {
		c.onChange()
	}
	c.mu.Lock()
	delete(c.pending, id)
	wasDropped := c.dropped[id]
	delete(c.dropped, id)
	c.mu.Unlock()
	if wasDropped {
		c.onChange() // the caller refreshes: its pane may hold the next agent already
	}
}

// the marker ends the output (an .envrc may print lines of its own before it)
var dirAccountMarker = regexp.MustCompile(`(?:^|\n)ok:([^\n]*)$`)

// OfDir is the account a fresh shell in dir would run under: what direnv exports there, starting from our environment
// minus any account and direnv state of our own. "" when direnv is missing, the dir doesn't exist, or its .envrc is
// blocked.
func OfDir(dir string) string {
	configDir, ok := DirenvVar(dir, "CLAUDE_CONFIG_DIR")
	if !ok {
		return ""
	}
	if configDir != "" && !filepath.IsAbs(configDir) {
		// from dir, where that shell's claude starts, as its /proc cwd will say it (OfPid): symlinks resolved
		if d, err := filepath.EvalSymlinks(dir); err == nil {
			dir = d
		}
		configDir = filepath.Join(dir, configDir)
	}
	return ForConfigDir(configDir, "")
}

// DirenvVar is what direnv exports as name (one of ours: a plain name) in dir, "" when it sets none; false when it
// can't tell (OfDir's cases).
func DirenvVar(dir, name string) (string, bool) {
	var env []string
	for _, kv := range os.Environ() {
		if k, _, _ := strings.Cut(kv, "="); k != "CLAUDE_CONFIG_DIR" && k != "CODEX_HOME" && !strings.HasPrefix(k, "DIRENV_") {
			env = append(env, kv)
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	// only the one variable, behind a marker that proves the .envrc loaded (direnv itself fails before running the
	// command when it can't)
	cmd := exec.CommandContext(ctx, "direnv", "exec", dir, "sh", "-c", `printf "ok:%s" "${`+name+`-}"`)
	cmd.Env = env
	stdout := &model.CappedBuffer{Max: 64 * 1024}
	cmd.Stdout = stdout
	cmd.Stderr = &model.CappedBuffer{Max: 64 * 1024}
	cmd.WaitDelay = time.Second // something the .envrc left running can't hold the pipes past the timeout
	if cmd.Run() != nil {
		return "", false
	}
	m := dirAccountMarker.FindStringSubmatch(stdout.String())
	if m == nil {
		return "", false
	}
	return m[1], true
}
