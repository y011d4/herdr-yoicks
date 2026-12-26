package cli

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"testing"

	"github.com/y011d4/herdr-yoicks/internal/desk"
	"github.com/y011d4/herdr-yoicks/tools/fakeherdr"
)

// todo-status reads its Desk's list, one of config.json's, and asks herdr under that Desk's account (internal/todo has
// the lines); a Desk not configured is an error, and no Desk is the CLI's usage.
func TestTodoStatusLines(t *testing.T) {
	desks := []desk.OrchestratorDef{desk.OrchestratorDef{Name: "work", Env: map[string]string{"CLAUDE_CONFIG_DIR": "/c/claude/work"}}.In(t.TempDir())}
	os.MkdirAll(filepath.Join(desks[0].Desk, "state"), 0o700)
	os.WriteFile(desks[0].StateFile("todos.json"), []byte(`[{"id": "a1b2c3", "text": "pick a plan", "agent": "w-gone"}]`), 0o600)
	var under string
	running := func(account string, names []string) (map[string]bool, error) { under = account; return nil, nil }
	if lines, err := todoStatusLines("work", desks, nil, running); err != nil || !slices.Equal(lines, []string{"ENDED (to-do a1b2c3, worker w-gone)"}) ||
		under != "/c/claude/work/projects" {
		t.Errorf("%q %v under %q", lines, err, under)
	}
	if _, err := todoStatusLines("side", desks, nil, running); err == nil {
		t.Error("a Desk not configured: no error")
	}
	if code := Main([]string{"todo-status"}, nil, ""); code != 2 {
		t.Errorf("no Desk: exit %d", code)
	}
}

// A worker runs while herdr lists an agent of that name in a pane of the Desk's account: another account's of the same
// name isn't it; one whose account can't be told (its shell in the foreground, no /proc) counts as running, and herdr
// failing is an error: never an ended worker for what wasn't seen.
func TestRunningAgents(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("a worker's Claude account is read from /proc: Linux only")
	}
	ours, theirs := standIn(t, "CLAUDE_CONFIG_DIR=/c/claude/work"), standIn(t, "CLAUDE_CONFIG_DIR=/c/claude/side")
	panes := map[string]json.RawMessage{"p1": processInfo(theirs), "p2": processInfo(ours), "p3": processInfo(ours),
		"p4": json.RawMessage(`{"process_info":{"shell_pid":7,"foreground_process_group_id":7}}`)}
	list := `{"agents":[{"name":"w-one","pane_id":"p1"},{"name":"w-one","pane_id":"p2"},{"name":"w-other","pane_id":"p3"},{"name":"w-shell","pane_id":"p4"},{"name":"","pane_id":"p5"}]}`
	var asked []string
	rpc := func(method string, params map[string]any) (json.RawMessage, error) {
		if method == "agent.list" {
			return json.RawMessage(list), nil
		}
		asked = append(asked, params["pane_id"].(string))
		return panes[params["pane_id"].(string)], nil
	}
	up, err := runningAgents(rpc, "/c/claude/work/projects", []string{"w-one", "w-shell", "w-two"})
	if err != nil || !up["w-one"] || !up["w-shell"] || up["w-two"] || !slices.Equal(asked, []string{"p1", "p2", "p4"}) {
		t.Errorf("%v %v, asked %q", up, err, asked)
	}
	for _, failing := range []string{"agent.list", "pane.process_info"} {
		_, err := runningAgents(func(method string, params map[string]any) (json.RawMessage, error) {
			if method == failing {
				return nil, errors.New("connection refused")
			}
			return rpc(method, params)
		}, "/c/claude/work/projects", []string{"w-one"})
		if err == nil || err.Error() != "herdr unreachable: connection refused" {
			t.Errorf("%s failing: %v", failing, err)
		}
	}
}

// standIn is a process with env, as a pane's agent: its pid.
func standIn(t *testing.T, env ...string) int {
	cmd := exec.Command("sleep", "600")
	cmd.Env = append(env, "PATH="+os.Getenv("PATH"))
	if err := fakeherdr.StartAgent(cmd); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { cmd.Process.Kill(); cmd.Wait() })
	return cmd.Process.Pid
}

func processInfo(pid int) json.RawMessage {
	return json.RawMessage(fmt.Sprintf(`{"process_info":{"shell_pid":1,"foreground_process_group_id":%d}}`, pid))
}
