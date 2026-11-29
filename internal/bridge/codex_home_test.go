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
	"github.com/y011d4/herdr-yoicks/tools/fakeherdr"
)

func TestCodexHomeFor(t *testing.T) {
	t.Setenv("HOME", "/home/u")
	type read struct {
		value string
		ok    bool
	}
	none, unread := read{"", true}, read{"", false}
	set := func(v string) read { return read{v, true} }
	for _, c := range []struct {
		name           string
		own            string
		defaultAccount bool
		direnv         []read // one per place
		worktree       bool
		want, refused  string
	}{
		{name: "the Home's own, no direnv: given as env", own: "/c/work", direnv: []read{unread}, want: "/c/work"},
		{name: "the Home's own, direnv sets none: given as env", own: "/c/work", direnv: []read{none}, want: "/c/work"},
		{name: "the Home's own, direnv agrees", own: "/c/work", direnv: []read{set("/c/work/")}, want: "/c/work"},
		{name: "the Home's own, direnv sets another", own: "/c/work", direnv: []read{set("/c/side")}, refused: "its direnv CODEX_HOME is /c/side"},
		{name: "none of its own: the dir's direnv one", direnv: []read{set("/c/work")}, want: "/c/work"},
		{name: "another account with none anywhere", direnv: []read{none}, refused: "has no Codex home"},
		{name: "another account, direnv unreadable", direnv: []read{unread}, refused: "has no Codex home"},
		{name: "the default account with none anywhere: Codex's default", defaultAccount: true, direnv: []read{none}, want: ""},
		{name: "the default account, direnv unreadable: Codex's default", defaultAccount: true, direnv: []read{unread}, want: ""},
		{name: "the default account, the dir's direnv one", defaultAccount: true, direnv: []read{set("/c/personal")}, want: "/c/personal"},
		{name: "another account on Codex's default, said so", own: "/home/u/.codex", direnv: []read{none}, want: "/home/u/.codex"},
		{name: "a relative one", own: "codex/work", direnv: []read{none}, refused: "absolute path"},
		{name: "a relative direnv one", direnv: []read{set("codex/work")}, refused: "absolute path"},

		{name: "worktree: direnv sets it in both places", direnv: []read{set("/c/work"), set("/c/work")}, worktree: true, want: "/c/work"},
		{name: "worktree: the Home's own, direnv agrees", own: "/c/work", direnv: []read{set("/c/work"), set("/c/work")}, worktree: true, want: "/c/work"},
		{name: "worktree: the Home's own, direnv sets none (no env reaches it)", own: "/c/work", direnv: []read{none, none}, worktree: true, refused: "export CODEX_HOME=/c/work"},
		{name: "worktree: set in the repo only, not where the checkout goes", direnv: []read{set("/c/work"), none}, worktree: true, refused: "from direnv alone"},
		{name: "worktree: direnv unreadable", own: "/c/work", direnv: []read{unread, unread}, worktree: true, refused: "can't be read"},
		{name: "worktree: the default account with none anywhere", defaultAccount: true, direnv: []read{none, none}, worktree: true, want: ""},
		{name: "worktree: Codex's default said so, direnv sets none", own: "/home/u/.codex", direnv: []read{none, none}, worktree: true, want: "/home/u/.codex"},
		{name: "worktree: another account with none anywhere", direnv: []read{none, none}, worktree: true, refused: "has no Codex home"},
	} {
		t.Run(c.name, func(t *testing.T) {
			places := make([]string, len(c.direnv))
			reads := map[string]read{}
			for i, r := range c.direnv {
				places[i] = fmt.Sprintf("/place/%d", i)
				reads[places[i]] = r
			}
			got, err := codexHomeFor(c.own, c.defaultAccount, places, func(dir string) (string, bool) { return reads[dir].value, reads[dir].ok }, c.worktree)
			switch {
			case c.refused != "":
				if err == nil || !strings.HasPrefix(err.Error(), "refused: ") || !strings.Contains(err.Error(), c.refused) {
					t.Errorf("got %q, %v; want a refusal with %q", got, err, c.refused)
				}
			case err != nil || got != c.want:
				t.Errorf("got %q, %v; want %q", got, err, c.want)
			}
		})
	}
}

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

func TestPaneHomes(t *testing.T) {
	needsAccounts(t)
	for _, c := range []struct {
		name           string
		env            []string
		account, codex string
	}{
		{"both set", []string{"HOME=/h", "CLAUDE_CONFIG_DIR=/c/claude/work", "CODEX_HOME=/c/codex/work/"}, "/c/claude/work/projects", "/c/codex/work"},
		{"neither: the defaults of its HOME", []string{"HOME=/h"}, "/h/.claude/projects", "/h/.codex"},
		{"a relative CODEX_HOME can't be told", []string{"HOME=/h", "CODEX_HOME=codex"}, "/h/.claude/projects", ""},
		{"no HOME and no CODEX_HOME can't be told", []string{"CLAUDE_CONFIG_DIR=/c/claude/work"}, "/c/claude/work/projects", ""},
	} {
		t.Run(c.name, func(t *testing.T) {
			pid := standIn(t, c.env...)
			account, codex, err := paneHomes(func(string, map[string]any) (json.RawMessage, error) { return processInfo(pid), nil }, "p")
			if err != nil || account != c.account || codex != c.codex {
				t.Errorf("got %q, %q, %v; want %q, %q", account, codex, err, c.account, c.codex)
			}
		})
	}
	t.Run("the shell in the foreground: unknown", func(t *testing.T) {
		account, codex, err := paneHomes(func(string, map[string]any) (json.RawMessage, error) {
			return json.RawMessage(`{"process_info":{"shell_pid":7,"foreground_process_group_id":7}}`), nil
		}, "p")
		if account != "" || codex != "" || err != nil {
			t.Errorf("got %q, %q, %v", account, codex, err)
		}
	})
}

func TestWithCodexHome(t *testing.T) {
	t.Setenv("HOME", "/home/u")
	account := map[string]string{"CLAUDE_CONFIG_DIR": "/c/claude/work"}
	for _, c := range []struct {
		name, home string
		env, want  map[string]string
	}{
		{"its own home joins the env", "/c/codex/work", account, map[string]string{"CLAUDE_CONFIG_DIR": "/c/claude/work", "CODEX_HOME": "/c/codex/work"}},
		{"with no env yet", "/c/codex/work", nil, map[string]string{"CODEX_HOME": "/c/codex/work"}},
		{"Codex's default stays unset", "/home/u/.codex", account, account},
		{"unknown: nothing added", "", nil, nil},
		{"one the env sets itself stays", "/c/codex/work", map[string]string{"CODEX_HOME": "/c/codex/side"}, map[string]string{"CODEX_HOME": "/c/codex/side"}},
	} {
		t.Run(c.name, func(t *testing.T) {
			home := ""
			before := maps.Clone(c.env)
			got, err := withCodexHome(&home, func(string) (map[string]string, error) { home = c.home; return c.env, nil })("p")
			if err != nil || !maps.Equal(got, c.want) || !maps.Equal(c.env, before) {
				t.Errorf("got %v, %v (the env given: %v); want %v", got, err, c.env, c.want)
			}
		})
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
	profiles := func() map[string]LaunchProfile {
		return parseLaunchProfiles(map[string]any{"codex-auto": map[string]any{"argv": []any{"codex", "--full-auto"}}})
	}
	workAccount, defaultAccount := accountForConfigDir(work, ""), accountForConfigDir("", "")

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
		{name: "the Home's Codex home is the worker's env", own: workAccount, ownCodex: codexWork, profile: "codex",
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
		{name: "a Claude worker gets the Home's too (for a codex it runs), unchecked", own: workAccount, ownCodex: codexWork, profile: "claude",
			agent:   []string{"CLAUDE_CONFIG_DIR=" + work, "CODEX_HOME=" + codexSide},
			wantEnv: map[string]string{workerMark: "1", "CLAUDE_CONFIG_DIR": work, "CODEX_HOME": codexWork}, started: true},
	} {
		t.Run(c.name, func(t *testing.T) {
			dir := t.TempDir()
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
			if err != nil || pane != "n1" || !maps.Equal(env, c.wantEnv) {
				t.Errorf("got %q, %v, env %v; want env %v", pane, err, env, c.wantEnv)
			}
		})
	}
}

// A Home's CODEX_HOME (its config env) is what its agent_start gives a Codex worker, and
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
		res, err := cs.CallTool(ctx, &mcp.CallToolParams{Name: "agent_start", Arguments: map[string]any{"name": "w-x", "cwd": t.TempDir(), "profile": "codex"}})
		if err != nil {
			t.Fatal(err)
		}
		return res.Content[0].(*mcp.TextContent).Text, res.IsError
	}
	if text, isErr := start(); isErr || !strings.Contains(text, "started w-x") || env["CODEX_HOME"] != codexHome || closed {
		t.Fatalf("%q %v, env %v, closed %v", text, isErr, env, closed)
	}
	mu.Lock()
	agentEnv = []string{"HOME=" + b.home} // Codex's default: not this Home's
	mu.Unlock()
	if text, isErr := start(); !isErr || !strings.Contains(text, "another Codex home") || !closed {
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
		replacement []string // its env, past HOME
		status      int
		closed      string // the pane closed last
	}{
		{"it came up on that home: the old pane goes", []string{"CODEX_HOME=" + codexHome}, 200, "p1"},
		{"it came up on Codex's default: stopped, the old one kept", nil, 409, "p2"},
	} {
		t.Run(c.name, func(t *testing.T) {
			old, fresh := standIn(t, "HOME="+home, "CODEX_HOME="+codexHome), standIn(t, append([]string{"HOME=" + home}, c.replacement...)...)
			var mu sync.Mutex
			var splitEnv map[string]any
			closed := ""
			b := startBridge(t, Config{}, func(m string, raw json.RawMessage) (fakeherdr.Reply, bool) {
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
					splitEnv = p.Env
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
			if status != c.status || closed != c.closed || splitEnv["CODEX_HOME"] != codexHome {
				t.Errorf("%d %s; closed %q, the split's env %v", status, body, closed, splitEnv)
			}
			if c.status == 409 && !strings.Contains(body, "another Codex home") {
				t.Errorf("%s", body)
			}
		})
	}
}
