package bridge

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/y011d4/herdr-yoicks/internal/account"
	"github.com/y011d4/herdr-yoicks/internal/desk"
	"github.com/y011d4/herdr-yoicks/tools/fakeherdr"
)

// standIn is a process with env, as a pane's agent: its pid.
func standIn(t *testing.T, env ...string) int {
	t.Helper()
	cmd := exec.Command("sleep", "600")
	cmd.Env = append(env, "PATH="+os.Getenv("PATH"))
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { cmd.Process.Kill(); cmd.Wait() })
	return cmd.Process.Pid
}

func processInfo(pid int) json.RawMessage {
	return json.RawMessage(fmt.Sprintf(`{"process_info":{"shell_pid":1,"foreground_process_group_id":%d}}`, pid))
}

// A Codex pane's model reaches the State's models (herdr gives Codex panes no session, so it isn't a transcript's:
// account.PaneCodexModel); one that names none has no entry.
func TestCodexPaneModel(t *testing.T) {
	needsAccounts(t)
	codex := func(args ...string) int { // a process named as Codex with args
		cmd := exec.Command("sh", append([]string{"-c", "read x", "codex"}, args...)...)
		cmd.Env = []string{"HOME=/nowhere", "PATH=" + os.Getenv("PATH")}
		in, _ := cmd.StdinPipe()
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { in.Close(); cmd.Process.Kill(); cmd.Wait() })
		return cmd.Process.Pid
	}
	b := startBridge(t, desk.Config{}, nil, nil)
	b.world.Add(fakeherdr.Pane{ID: "c1", Tab: "t9", Workspace: "w1", Agent: "codex", Status: "idle", Pid: codex("-m", "gpt-from-arg")})
	b.world.Add(fakeherdr.Pane{ID: "c3", Tab: "t9", Workspace: "w1", Agent: "codex", Status: "idle", Pid: codex("--profile", "x")})
	b.srv.client.Refresh()
	waitUntil(t, 5*time.Second, "the codex panes looked up", func() bool {
		looked := b.srv.models.Accounts()
		_, c3 := looked["c3"]
		return looked["c1"] != nil && c3
	})
	want := map[string]string{"c1": "gpt-from-arg"}
	if got := b.srv.clientState(b.srv.client.State()).Models; !maps.Equal(got, want) {
		t.Errorf("models %v, want %v", got, want)
	}
}

// startOwnAgent, a Codex worker in a new workspace: herdr faked, the started agent a real
// process (its env is read from /proc), direnv a script that sources the dir's .envrc.
func TestStartOwnAgentCodexHome(t *testing.T) {
	needsAccounts(t)
	tmp := t.TempDir()
	home, bin := filepath.Join(tmp, "home"), filepath.Join(tmp, "bin")
	work, codexWork, codexSide := filepath.Join(tmp, "claude-work"), filepath.Join(tmp, "codex-work"), filepath.Join(tmp, "codex-side")
	os.MkdirAll(bin, 0o755)
	os.WriteFile(filepath.Join(bin, "direnv"), []byte("#!/bin/sh\ncd \"$2\" || exit 1\n[ -f .envrc ] && . ./.envrc\nshift 2\nexec \"$@\"\n"), 0o755)
	t.Setenv("PATH", bin+":"+os.Getenv("PATH"))
	t.Setenv("HOME", home)
	t.Setenv("CODEX_HOME", codexSide) // the test's own: never the worker's
	profiles := func() map[string]desk.LaunchProfile {
		return desk.ParseProfiles(map[string]any{"codex-auto": map[string]any{"argv": []any{"codex", "--full-auto"}}})
	}
	workAccount, defaultAccount := account.ForConfigDir(work, ""), account.ForConfigDir("", "")

	for _, c := range []struct {
		name          string
		own, ownCodex string
		profile       string
		direnvCodex   string   // the CODEX_HOME the dir's .envrc sets, beside its account
		agent         []string // the started agent's env
		wantEnv       map[string]string
		refused       string // the error has it
		started       bool   // herdr was asked to start it
	}{
		{name: "the Desk's Codex home is the worker's env", own: workAccount, ownCodex: codexWork, profile: "codex",
			agent:   []string{"CLAUDE_CONFIG_DIR=" + work, "CODEX_HOME=" + codexWork},
			wantEnv: map[string]string{workerMark: "1", "CLAUDE_CONFIG_DIR": work, "CODEX_HOME": codexWork}, started: true},
		{name: "a profile of the codex kind counts", own: workAccount, ownCodex: codexWork, profile: "codex-auto",
			agent:   []string{"CLAUDE_CONFIG_DIR=" + work, "CODEX_HOME=" + codexWork},
			wantEnv: map[string]string{workerMark: "1", "CLAUDE_CONFIG_DIR": work, "CODEX_HOME": codexWork}, started: true},
		{name: "none of its own: the dir's direnv one", own: workAccount, profile: "codex",
			direnvCodex: codexWork,
			agent:       []string{"CLAUDE_CONFIG_DIR=" + work, "CODEX_HOME=" + codexWork},
			wantEnv:     map[string]string{workerMark: "1", "CLAUDE_CONFIG_DIR": work, "CODEX_HOME": codexWork}, started: true},
		{name: "it came up on another Codex home: stopped", own: workAccount, ownCodex: codexWork, profile: "codex",
			agent:   []string{"CLAUDE_CONFIG_DIR=" + work, "CODEX_HOME=" + codexSide},
			refused: "the agent came up on another Codex home (" + codexSide + ") than this account's (" + codexWork + "): it was stopped", started: true},
		{name: "it came up on Codex's default: stopped", own: workAccount, ownCodex: codexWork, profile: "codex",
			agent:   []string{"CLAUDE_CONFIG_DIR=" + work},
			refused: "the agent came up on another Codex home (" + home + "/.codex)", started: true},
		{name: "another account with no Codex home: nothing is started", own: workAccount, profile: "codex",
			refused: "refused: this Claude account has no Codex home"},
		{name: "the dir's direnv sets another: nothing is started", own: workAccount, ownCodex: codexWork, profile: "codex",
			direnvCodex: codexSide,
			refused:     "its direnv CODEX_HOME is " + codexSide},
		{name: "the default account with none: Codex's default, nothing set", own: defaultAccount, profile: "codex",
			agent: nil, wantEnv: map[string]string{workerMark: "1"}, started: true},
		{name: "the default account, but the agent has another", own: defaultAccount, profile: "codex",
			agent: []string{"CODEX_HOME=" + codexSide}, refused: "the agent came up on another Codex home", started: true},
		{name: "a Claude worker needs none", own: workAccount, profile: "claude",
			agent:   []string{"CLAUDE_CONFIG_DIR=" + work},
			wantEnv: map[string]string{workerMark: "1", "CLAUDE_CONFIG_DIR": work}, started: true},
		{name: "a Claude worker gets the Desk's too (for a codex it runs), unchecked", own: workAccount, ownCodex: codexWork, profile: "claude",
			agent:   []string{"CLAUDE_CONFIG_DIR=" + work, "CODEX_HOME=" + codexSide},
			wantEnv: map[string]string{workerMark: "1", "CLAUDE_CONFIG_DIR": work, "CODEX_HOME": codexWork}, started: true},
	} {
		t.Run(c.name, func(t *testing.T) {
			dir := gitRepo(t)
			envrc := "" // a dir with no CLAUDE_CONFIG_DIR is the default account's
			if c.own == workAccount {
				envrc = "export CLAUDE_CONFIG_DIR=" + work + "\n"
			}
			if c.direnvCodex != "" {
				envrc += "export CODEX_HOME=" + c.direnvCodex + "\n"
			}
			os.WriteFile(filepath.Join(dir, ".envrc"), []byte(envrc), 0o644)
			pid := standIn(t, append([]string{"HOME=" + home}, c.agent...)...)
			var env map[string]string
			var calls []string
			rpc := func(method string, params map[string]any) (json.RawMessage, error) {
				calls = append(calls, method)
				switch method {
				case "session.snapshot":
					return json.RawMessage(`{"snapshot":{"workspaces":[],"panes":[]}}`), nil
				case "workspace.create":
					env, _ = params["env"].(map[string]string)
					return json.RawMessage(`{"root_pane":{"pane_id":"n1"}}`), nil
				case "agent.start", "agent.get":
					return json.RawMessage(`{"agent":{"pane_id":"n1","agent":"x"}}`), nil
				case "pane.process_info":
					return processInfo(pid), nil
				}
				return json.RawMessage(`{}`), nil
			}
			pane, _, err := startOwnAgent(rpc, profiles, c.own, c.ownCodex, "w-x", map[string]string{"cwd": dir, "profile": c.profile})
			if started := len(calls) > 0; started != c.started {
				t.Errorf("herdr calls %v", calls)
			}
			if c.refused != "" {
				if err == nil || !strings.Contains(err.Error(), c.refused) {
					t.Fatalf("got %q, %v; want an error with %q", pane, err, c.refused)
				}
				if c.started && calls[len(calls)-1] != "pane.close" {
					t.Errorf("not stopped: %v", calls)
				}
				return
			}
			if err != nil || pane != "n1" || !maps.Equal(env, suggestionsOff(c.wantEnv)) {
				t.Errorf("got %q, %v, env %v; want env %v", pane, err, env, c.wantEnv)
			}
		})
	}
}

// A Desk's CODEX_HOME (its config env) is what its agent_start gives a Codex worker, and
// one that came up on another is stopped.
func TestHeadlessStartsCodexOnItsHome(t *testing.T) {
	needsAccounts(t)
	codexHome := t.TempDir()
	b := startHeadless(t, t.TempDir(), map[string]string{"CODEX_HOME": codexHome}, nil)
	agentEnv := []string{"HOME=" + b.home, "CODEX_HOME=" + codexHome}
	var mu sync.Mutex
	var env map[string]string
	closed := false
	h := b.srv.headless["h1"]
	h.slowRPC = func(method string, params map[string]any) (json.RawMessage, error) { // herdr for the start
		mu.Lock()
		defer mu.Unlock()
		switch method {
		case "session.snapshot":
			return json.RawMessage(`{"snapshot":{"workspaces":[],"panes":[]}}`), nil
		case "workspace.create":
			env, _ = params["env"].(map[string]string)
			return json.RawMessage(`{"root_pane":{"pane_id":"n1"}}`), nil
		case "agent.start", "agent.get":
			return json.RawMessage(`{"agent":{"pane_id":"n1","agent":"codex"}}`), nil
		case "pane.process_info":
			return processInfo(standIn(t, agentEnv...)), nil
		case "pane.close":
			closed = true
		}
		return json.RawMessage(`{}`), nil
	}
	b.start(t)
	b.waitStatus(t, "idle")
	cs, err := mcpClient(t, h.mcpURL, bearer(h))
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	start := func() (string, bool) {
		res, err := cs.CallTool(ctx, &mcp.CallToolParams{Name: "agent_start", Arguments: map[string]any{"name": "w-x", "cwd": gitRepo(t), "profile": "codex"}})
		if err != nil {
			t.Fatal(err)
		}
		return res.Content[0].(*mcp.TextContent).Text, res.IsError
	}
	seen := func() (map[string]string, bool) { // what herdr was asked, read as the callback writes it
		mu.Lock()
		defer mu.Unlock()
		return maps.Clone(env), closed
	}
	text, isErr := start()
	if env, closed := seen(); isErr || !strings.Contains(text, "started w-x") || env["CODEX_HOME"] != codexHome || closed {
		t.Fatalf("%q %v, env %v, closed %v", text, isErr, env, closed)
	}
	mu.Lock()
	agentEnv = []string{"HOME=" + b.home} // Codex's default: not this Desk's
	mu.Unlock()
	text, isErr = start()
	if _, closed := seen(); !isErr || !strings.Contains(text, "another Codex home") || !closed {
		t.Fatalf("%q %v, closed %v", text, isErr, closed)
	}
}

// Clear: the replacement starts on the Codex home the old agent ran on, and is stopped
// (the old one kept) when it came up on another.
func TestClearKeepsTheCodexHome(t *testing.T) {
	needsAccounts(t)
	home, codexHome := t.TempDir(), t.TempDir()
	for _, c := range []struct {
		name        string
		oldHome     string
		replacement []string // its env, past HOME
		status      int
		closed      string // the pane closed last
	}{
		{"it came up on that home: the old pane goes", codexHome, []string{"CODEX_HOME=" + codexHome}, 200, "p1"},
		{"it came up on Codex's default: stopped, the old one kept", codexHome, nil, 409, "p2"},
		{"a relative one: left as it is, nothing opened", "codex/work", nil, 409, ""},
	} {
		t.Run(c.name, func(t *testing.T) {
			old, fresh := standIn(t, "HOME="+home, "CODEX_HOME="+c.oldHome), standIn(t, append([]string{"HOME=" + home}, c.replacement...)...)
			var mu sync.Mutex
			var splitEnv map[string]any
			closed, split := "", false
			b := startBridge(t, desk.Config{}, func(m string, raw json.RawMessage) (fakeherdr.Reply, bool) {
				var p struct {
					Target string         `json:"target"`
					PaneID string         `json:"pane_id"`
					Env    map[string]any `json:"env"`
				}
				json.Unmarshal(raw, &p)
				mu.Lock()
				defer mu.Unlock()
				switch m {
				case "agent.get":
					return fakeherdr.Reply{Result: map[string]any{"agent": map[string]any{"pane_id": p.Target, "agent": "codex", "cwd": "/tmp"}}}, true
				case "pane.process_info":
					return fakeherdr.Reply{Result: processInfo(map[string]int{"p1": old, "p2": fresh}[p.PaneID])}, true
				case "pane.split":
					split, splitEnv = true, p.Env
					return fakeherdr.Reply{Result: map[string]any{"pane": map[string]any{"pane_id": "p2"}}}, true
				case "agent.start":
					return fakeherdr.Reply{Result: map[string]any{"agent": map[string]any{"pane_id": "p2", "agent": "codex"}}}, true
				case "pane.close":
					closed = p.PaneID
					return fakeherdr.Reply{Result: map[string]any{}}, true
				}
				return fakeherdr.Reply{}, false
			}, nil)
			status, body, _ := b.do(t, "POST", "/api/agents/p1/clear", b.token, nil)
			mu.Lock()
			defer mu.Unlock()
			if c.closed == "" {
				if status != 409 || !strings.Contains(body, "relative path") || closed != "" || split {
					t.Errorf("%d %s; closed %q, split %v", status, body, closed, split)
				}
				return
			}
			if status != c.status || closed != c.closed || splitEnv["CODEX_HOME"] != c.oldHome {
				t.Errorf("%d %s; closed %q, the split's env %v", status, body, closed, splitEnv)
			}
			if c.status == 409 && !strings.Contains(body, "another Codex home") {
				t.Errorf("%s", body)
			}
		})
	}
}

// A new worktree's Codex home is what direnv sets where its checkout goes (next to the
// repo), whatever the repo's own dir sets: nothing here, as with an .envrc of its own.
func TestStartOwnAgentCodexHomeInAWorktree(t *testing.T) {
	needsAccounts(t)
	tmp := t.TempDir()
	home, bin, org, codexWork := filepath.Join(tmp, "home"), filepath.Join(tmp, "bin"), filepath.Join(tmp, "org"), filepath.Join(tmp, "codex-work")
	os.MkdirAll(bin, 0o755)
	os.WriteFile(filepath.Join(bin, "direnv"), []byte("#!/bin/sh\ncd \"$2\" || exit 1\n[ -f .envrc ] && . ./.envrc\nshift 2\nexec \"$@\"\n"), 0o755)
	t.Setenv("PATH", bin+":"+os.Getenv("PATH"))
	t.Setenv("HOME", home)
	repo := filepath.Join(org, "repo")
	gitT(t, "init", "-q", "-b", "main", repo)
	gitT(t, "-C", repo, "commit", "-q", "--allow-empty", "-m", "init")
	os.WriteFile(filepath.Join(org, ".envrc"), []byte("export CODEX_HOME="+codexWork+"\n"), 0o644)

	for _, c := range []struct {
		name    string
		agent   []string // the started agent's env: what its shell's direnv gave it
		refused string
	}{
		{"it came up on that home", []string{"CODEX_HOME=" + codexWork}, ""},
		{"its shell loaded no .envrc: stopped, the worktree kept", nil, "the agent came up on another Codex home (" + home + "/.codex)"},
	} {
		t.Run(c.name, func(t *testing.T) {
			pid := standIn(t, append([]string{"HOME=" + home}, c.agent...)...)
			var created map[string]any
			rpc := func(method string, params map[string]any) (json.RawMessage, error) {
				switch method {
				case "worktree.create":
					created = params
					return json.RawMessage(`{"worktree":{"path":"` + repo + `-wt-feat"},"workspace":{"workspace_id":"w9"},"root_pane":{"pane_id":"n1"}}`), nil
				case "agent.start", "agent.get":
					return json.RawMessage(`{"agent":{"pane_id":"n1","agent":"codex"}}`), nil
				case "pane.process_info":
					return processInfo(pid), nil
				}
				return json.RawMessage(`{}`), nil
			}
			pane, _, err := startOwnAgent(rpc, func() map[string]desk.LaunchProfile { return desk.ParseProfiles(nil) }, account.ForConfigDir("", ""), "",
				"w-x", map[string]string{"cwd": repo, "profile": "codex", "worktree": "feat"})
			if created["path"] != repo+"-wt-feat" || created["env"] != nil {
				t.Errorf("worktree.create %v", created)
			}
			if c.refused == "" && (err != nil || pane != "n1") || c.refused != "" && (err == nil || !strings.Contains(err.Error(), c.refused) || !strings.Contains(err.Error(), "was kept")) {
				t.Errorf("got %q, %v; want %q", pane, err, c.refused)
			}
		})
	}
}
