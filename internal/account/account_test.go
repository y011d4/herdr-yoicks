package account

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"runtime"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/model"
)

// standIn is a process running args under env, as a pane's agent: its pid, once it runs its own code (Start returns
// before the kernel has filled in its environ).
func standIn(t *testing.T, args []string, env ...string) int {
	t.Helper()
	if runtime.GOOS != "linux" {
		t.Skip("a process's environment is read from /proc: Linux only")
	}
	cmd := exec.Command("sh", append([]string{"-c", "echo; read x"}, args...)...)
	cmd.Env = append(env, "PATH="+os.Getenv("PATH"))
	in, _ := cmd.StdinPipe()
	out, _ := cmd.StdoutPipe()
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { in.Close(); cmd.Wait() })
	bufio.NewReader(out).ReadString('\n')
	return cmd.Process.Pid
}

// paneOf is herdr's pane.process_info for a pane whose agent is pid.
func paneOf(pid int) model.Rpc {
	return func(string, map[string]any) (json.RawMessage, error) {
		return json.RawMessage(fmt.Sprintf(`{"process_info":{"shell_pid":1,"foreground_process_group_id":%d}}`, pid)), nil
	}
}

func TestForConfigDir(t *testing.T) {
	t.Setenv("HOME", "/home/me")
	for _, c := range [][3]string{
		{"/home/u/.config/claude/work/", "/home/u", "/home/u/.config/claude/work/projects"},
		{"", "/home/u", "/home/u/.claude/projects"},
		{"/home/u/.claude", "/home/u", "/home/u/.claude/projects"}, // the default dir named: the same account
		{"", "", "/home/me/.claude/projects"},
	} {
		if got := ForConfigDir(c[0], c[1]); got != c[2] {
			t.Errorf("ForConfigDir(%q, %q) = %q, want %q", c[0], c[1], got, c[2])
		}
	}
}

func TestEnv(t *testing.T) {
	for account, want := range map[string]map[string]string{
		"/home/u/.config/claude/work/projects": {"CLAUDE_CONFIG_DIR": "/home/u/.config/claude/work"},
		"/home/u/.claude/projects":             nil, // the default: left unset
		"":                                     nil, // unknown
	} {
		if got := Env(account, "/home/u"); !reflect.DeepEqual(got, want) {
			t.Errorf("Env(%q) = %v, want %v", account, got, want)
		}
	}
}

func TestParseProcStat(t *testing.T) {
	type res struct {
		comm string
		ppid int
		ok   bool
	}
	for stat, want := range map[string]res{
		"4177341 (bash) S 3920697 4177341 3919750 34817": {"bash", 3920697, true},
		"12 (a (b) c) R 7 12 12 0":                       {"a (b) c", 7, true},
		"12 (a) R  5":                                    {"a", 0, true}, // an empty field is 0
		"12 (a) R x":                                     {"", 0, false},
		"12 (a)":                                         {"", 0, false},
		"garbage":                                        {"", 0, false},
	} {
		var got res
		got.comm, got.ppid, got.ok = parseProcStat(stat)
		if got != want {
			t.Errorf("parseProcStat(%q) = %+v, want %+v", stat, got, want)
		}
	}
}

// A pane with no agent in the foreground (the shell itself, or no group) is unknown.
func TestOfPaneWithoutAnAgent(t *testing.T) {
	for _, info := range []string{`{"process_info":{"foreground_process_group_id":50,"shell_pid":50}}`, `{"process_info":{"shell_pid":50}}`, `null`} {
		rpc := func(string, map[string]any) (json.RawMessage, error) { return json.RawMessage(info), nil }
		if got, err := OfPane(rpc, "p"); got != "" || err != nil {
			t.Errorf("%s: got %q, %v", info, got, err)
		}
	}
	if got, err := OfPane(func(string, map[string]any) (json.RawMessage, error) { return nil, errors.New("down") }, "p"); got != "" || err == nil {
		t.Errorf("herdr down: got %q, %v", got, err)
	}
	if got := OfPid(0); got != "" {
		t.Errorf("pid 0: got %q", got)
	}
}

func TestPaneCache(t *testing.T) {
	t.Run("looks each agent pane up again after the ttl, retries failures, and forgets panes without an agent", func(t *testing.T) {
		var mu sync.Mutex
		clock := int64(0)
		answers := map[string]string{"p1": "A", "p2": ""} // p3: no answer
		var asked []string
		changes := 0
		cache := NewPaneCache(func(id string) (string, error) {
			mu.Lock()
			defer mu.Unlock()
			asked = append(asked, id)
			if a, ok := answers[id]; ok {
				return a, nil
			}
			return "", errors.New("no answer")
		}, func() {
			mu.Lock()
			changes++
			mu.Unlock()
		}, 100*time.Millisecond, func() time.Time {
			mu.Lock()
			defer mu.Unlock()
			return time.UnixMilli(clock)
		})
		// onChange for an answer runs before its lookup leaves pending, so this is all of them
		settle := func() {
			waitFor(t, func() bool { cache.mu.Lock(); defer cache.mu.Unlock(); return len(cache.pending) == 0 })
		}
		step := func(now int64, panes []string, wantAsked []string, wantChanges int) { // wantAsked nil: not checked
			t.Helper()
			mu.Lock()
			clock = now
			mu.Unlock()
			cache.Refresh(panes)
			settle()
			mu.Lock()
			defer mu.Unlock()
			slices.Sort(asked) // lookups run on goroutines: their order isn't the panes' order
			if wantAsked != nil && !slices.Equal(asked, wantAsked) {
				t.Errorf("at %d: asked %v, want %v", now, asked, wantAsked)
			}
			if changes != wantChanges {
				t.Errorf("at %d: changes = %d, want %d", now, changes, wantChanges)
			}
			asked = nil
		}
		a := func(s string) *string { return &s }

		step(0, []string{"p1", "p2", "p3"}, nil, 2)
		if got := cache.Accounts(); !reflect.DeepEqual(got, map[string]*string{"p1": a("A"), "p2": nil}) { // p3 failed: not stored
			t.Errorf("accounts %v", got)
		}
		step(50, []string{"p1", "p2", "p3"}, []string{"p3"}, 2) // within the ttl: only the failed one is asked again
		mu.Lock()
		answers["p1"], answers["p2"] = "B", "A" // p2 can now be told, and p1 was swapped for another account's agent
		mu.Unlock()
		step(200, []string{"p1", "p2"}, []string{"p1", "p2"}, 4) // past the ttl; p3 lost its agent
		if got := cache.Accounts(); !reflect.DeepEqual(got, map[string]*string{"p1": a("B"), "p2": a("A")}) {
			t.Errorf("accounts %v", got)
		}
		step(400, []string{"p1"}, nil, 4) // p1 the same again: no change pushed; p2 lost its agent: forgotten
		if got := cache.Accounts(); !reflect.DeepEqual(got, map[string]*string{"p1": a("B")}) {
			t.Errorf("accounts %v", got)
		}
	})

	t.Run("drops a lookup's answer when its pane lost the agent meanwhile, and asks right away for the next one", func(t *testing.T) {
		answer := make(chan string)
		var mu sync.Mutex
		var asked, live []string
		var cache *PaneCache
		setLive := func(panes ...string) []string { mu.Lock(); defer mu.Unlock(); live = panes; return panes }
		// as the bridge's, onChange leads to a refresh with the panes that have an agent now
		cache = NewPaneCache(func(id string) (string, error) {
			mu.Lock()
			asked = append(asked, id)
			first := len(asked) == 1
			mu.Unlock()
			if first {
				return <-answer, nil
			}
			return "B", nil
		}, func() {
			mu.Lock()
			panes := live
			mu.Unlock()
			cache.Refresh(panes)
		}, 100*time.Millisecond, func() time.Time { return time.UnixMilli(0) })

		cache.Refresh(setLive("p1")) // lookup for the first agent, in flight
		cache.Refresh(setLive())     // its agent exits
		cache.Refresh(setLive("p1")) // a replacement starts in the pane: its lookup waits for the first
		answer <- "A"                // the first agent's account arrives late
		waitFor(t, func() bool { got := cache.Accounts()["p1"]; return got != nil && *got == "B" })
		mu.Lock()
		defer mu.Unlock()
		if !reflect.DeepEqual(asked, []string{"p1", "p1"}) {
			t.Errorf("asked %v", asked)
		}
	})
}

func waitFor(t *testing.T, cond func() bool) {
	t.Helper()
	for end := time.Now().Add(5 * time.Second); !cond(); time.Sleep(time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("timed out")
		}
	}
}

// OfDir is what direnv exports in a dir (here a script that sources its .envrc), from our environment without our own
// account; "" where direnv can't tell.
func TestOfDir(t *testing.T) {
	tmp, _ := filepath.EvalSymlinks(t.TempDir())
	bin, with, without, broken, rel := filepath.Join(tmp, "bin"), filepath.Join(tmp, "with"), filepath.Join(tmp, "without"), filepath.Join(tmp, "broken"), filepath.Join(tmp, "rel")
	for _, d := range []string{bin, with, without, broken, rel} {
		os.Mkdir(d, 0o755)
	}
	os.WriteFile(filepath.Join(bin, "direnv"), []byte("#!/bin/sh\ncd \"$2\" || exit 1\n[ -f .envrc ] && . ./.envrc\nshift 2\nexec \"$@\"\n"), 0o755)
	os.WriteFile(filepath.Join(with, ".envrc"), []byte("echo loading\nexport CLAUDE_CONFIG_DIR=/c/work\n"), 0o644)
	os.WriteFile(filepath.Join(broken, ".envrc"), []byte("exit 1\n"), 0o644)
	os.WriteFile(filepath.Join(rel, ".envrc"), []byte("export CLAUDE_CONFIG_DIR=.claude-x\n"), 0o644)
	os.Symlink(rel, filepath.Join(tmp, "link"))
	t.Setenv("HOME", "/home/me")
	t.Setenv("CLAUDE_CONFIG_DIR", "/c/mine") // ours: never what a dir runs under
	t.Setenv("PATH", bin+":"+os.Getenv("PATH"))
	for dir, want := range map[string]string{with: "/c/work/projects", without: "/home/me/.claude/projects", broken: "", filepath.Join(tmp, "gone"): "",
		rel: filepath.Join(rel, ".claude-x", "projects"), filepath.Join(tmp, "link"): filepath.Join(rel, ".claude-x", "projects")} { // from the dir, not ours
		if got := OfDir(dir); got != want {
			t.Errorf("%s: got %q, want %q", filepath.Base(dir), got, want)
		}
	}
	if v, ok := DirenvVar(with, "CODEX_HOME"); v != "" || !ok {
		t.Errorf("a variable it doesn't set: %q, %v", v, ok)
	}
}
