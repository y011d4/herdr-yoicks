package bridge

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"os"
	"os/exec"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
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
