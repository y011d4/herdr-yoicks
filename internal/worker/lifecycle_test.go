package worker

import (
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"reflect"
	"regexp"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/desk"
	"github.com/y011d4/herdr-yoicks/internal/model"
)

type obj = map[string]any

// fakeHerdr records every call, with its params as herdr gets them (through JSON), and answers from a table: an
// error is returned, a func(params) is called, anything else is the result. Other methods answer {}.
type fakeHerdr struct {
	answers obj
	calls   []call
}

type call struct {
	method string
	params obj
}

func fake(answers ...obj) *fakeHerdr {
	f := &fakeHerdr{answers: obj{}}
	for _, a := range answers {
		maps.Copy(f.answers, a)
	}
	return f
}

func (f *fakeHerdr) rpc(method string, params map[string]any) (json.RawMessage, error) {
	var wire obj
	b, _ := json.Marshal(params)
	json.Unmarshal(b, &wire)
	f.calls = append(f.calls, call{method, wire})
	r, ok := f.answers[method]
	if !ok {
		return json.RawMessage(`{}`), nil
	}
	switch v := r.(type) {
	case error:
		return nil, v
	case func(obj) (any, error):
		var err error
		if r, err = v(wire); err != nil {
			return nil, err
		}
	}
	return json.Marshal(r)
}

func (f *fakeHerdr) methods() []string {
	out := []string{}
	for _, c := range f.calls {
		out = append(out, c.method)
	}
	return out
}

// find is the params of the first call of method, or nil.
func (f *fakeHerdr) find(method string) obj {
	for _, c := range f.calls {
		if c.method == method {
			return c.params
		}
	}
	return nil
}

func (f *fakeHerdr) count(method string) int {
	n := 0
	for _, c := range f.calls {
		if c.method == method {
			n++
		}
	}
	return n
}

// closed is the panes pane.close was asked for, in turn.
func (f *fakeHerdr) closed() []any {
	out := []any{}
	for _, c := range f.calls {
		if c.method == "pane.close" {
			out = append(out, c.params["pane_id"])
		}
	}
	return out
}

func herdrErr(code string) error { return &model.HerdrError{Code: code, Message: code} }

func eq(t *testing.T, what string, got, want any) {
	t.Helper()
	if !reflect.DeepEqual(got, want) {
		t.Errorf("%s: got %#v, want %#v", what, got, want)
	}
}

func jsonEq(t *testing.T, v any, want string) {
	t.Helper()
	if b, _ := json.Marshal(v); string(b) != want {
		t.Errorf("got %s, want %s", b, want)
	}
}

// wantErr checks err: a LifecycleError of status (0: any error), its text matching pattern ("": no error at all).
func wantErr(t *testing.T, err error, status int, pattern string) {
	t.Helper()
	var le *model.LifecycleError
	switch {
	case pattern == "" && status == 0:
		if err != nil {
			t.Errorf("unexpected error %v", err)
		}
	case err == nil || !regexp.MustCompile(pattern).MatchString(err.Error()):
		t.Errorf("want an error matching %q, got %v", pattern, err)
	case status != 0 && (!errors.As(err, &le) || le.Status != status):
		t.Errorf("want a LifecycleError with status %d, got %#v", status, err)
	}
}

// started is herdr opening a tab (paneID its root pane), launching into it and calling the agent ready.
func started(paneID, agent string) obj {
	return obj{
		"tab.create": obj{"type": "tab_created", "tab": obj{"tab_id": "w1:t1"}, "root_pane": obj{"pane_id": paneID}},
		"agent.start": func(p obj) (any, error) {
			return obj{"type": "agent_started", "agent": obj{"pane_id": p["pane_id"], "name": p["name"], "agent": agent},
				"argv": append([]any{p["kind"]}, p["args"].([]any)...)}, nil
		},
		"agent.get": obj{"type": "agent_info", "agent": obj{"pane_id": paneID, "interactive_ready": true}},
	}
}

// worktreeCreated is herdr's worktree_created as it is (the checkout dir is worktree.path; its first tab wsID:t1, that
// tab's pane rootPane), and the layout_apply of a one-pane tab put over it: its pane is wsID:p2.
func worktreeCreated(checkoutPath, wsID, branch, rootPane string) obj {
	return obj{"worktree.create": obj{
		"type":      "worktree_created",
		"worktree":  obj{"path": checkoutPath, "branch": branch, "open_workspace_id": wsID},
		"workspace": obj{"workspace_id": wsID, "worktree": obj{"checkout_path": checkoutPath}},
		"tab":       obj{"tab_id": wsID + ":t1"},
		"root_pane": obj{"pane_id": rootPane},
	}, "layout.apply": obj{"type": "layout_apply", "layout": obj{"workspace_id": wsID, "tab_id": wsID + ":t2", "zoomed": false,
		"focused_pane_id": wsID + ":p2", "root": obj{"type": "pane", "pane_id": wsID + ":p2", "cwd": checkoutPath}}}}
}

// launched is what every shell Start and Clear open gets as env, with extra.
func launched(extra obj) obj {
	out := obj{"CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION": "false", "CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY": "1", "CLAUDE_CODE_DISABLE_AUTO_MEMORY": "1"}
	maps.Copy(out, extra)
	return out
}

// with is a's answers with b's over them.
func with(a, b obj) obj {
	out := maps.Clone(a)
	maps.Copy(out, b)
	return out
}

func TestAgentName(t *testing.T) {
	for in, want := range map[any]string{"My Agent!": "my-agent", "  Review_2 ": "review_2", "2nd try": "nd-try",
		strings.Repeat("a", 40): strings.Repeat("a", 32), "": "", "   ": "", "123": "", "日本": "", 5.0: "", nil: ""} {
		eq(t, fmt.Sprint(in), agentName(in), want)
	}
}

func TestStart(t *testing.T) {
	off := launched(nil)
	f := fake(started("p1", "claude"))
	for _, in := range []StartInput{{Profile: "ghost"}, {}, {Profile: "toString"}, {Profile: "constructor"}, {Profile: "__proto__"},
		{Profile: "hasOwnProperty"}, {Profile: "claude", Cwd: 5.0}, {Profile: "claude", Task: 5.0}, {Profile: "claude", Workspace: 5.0},
		{Profile: "claude", Name: 5.0}, {Profile: "claude", Cwd: ""}, {Profile: "claude", Name: "日本"}} {
		_, err := Start(f.rpc, desk.DefaultProfiles, in, StartOptions{})
		wantErr(t, err, 400, ".")
	}
	eq(t, "calls for a refused input", len(f.calls), 0)

	long := "claude-skip-permissions-mode-extra-long"
	before := time.Now().UnixMilli()
	verified := ""
	failVerify := StartOptions{Verify: func(id string) error { return fmt.Errorf("wrong account: %s", id) }}
	for _, c := range []struct {
		name     string
		profiles map[string]desk.LaunchProfile // nil: the defaults
		answers  obj                           // over started("P:new", "claude")'s
		in       StartInput
		opts     StartOptions
		status   int    // the error's, wantErr's
		err      string // ""
		check    func(t *testing.T, f *fakeHerdr, out StartResult)
	}{
		{name: "a tab at cwd in the workspace, then the profile's kind launched into it",
			profiles: desk.ParseProfiles(obj{"yolo": obj{"argv": []any{"claude", "--dangerously-skip-permissions"}}}),
			in:       StartInput{Profile: "yolo", Name: "My Agent", Cwd: "/home/u/proj", Workspace: "ws-7"},
			check: func(t *testing.T, f *fakeHerdr, out StartResult) {
				eq(t, "calls", f.methods(), []string{"tab.create", "agent.start"})
				eq(t, "tab", f.calls[0].params, obj{"label": "my-agent", "focus": false, "cwd": "/home/u/proj", "workspace_id": "ws-7", "env": off})
				eq(t, "start", f.calls[1].params, obj{"name": "my-agent", "kind": "claude", "pane_id": "P:new", "args": []any{"--dangerously-skip-permissions"}})
				jsonEq(t, out, `{"paneId":"P:new","name":"my-agent","agent":"claude"}`)
			}},
		{name: "a name from the profile, and no cwd or workspace when absent", in: StartInput{Profile: "codex", Name: "  "},
			check: func(t *testing.T, f *fakeHerdr, out StartResult) {
				eq(t, "name "+out.Name, regexp.MustCompile(`^codex-[a-z0-9]+$`).MatchString(out.Name), true)
				eq(t, "tab", f.calls[0].params, obj{"label": out.Name, "focus": false, "env": off})
				eq(t, "kind", f.calls[1].params["kind"], "codex")
			}},
		{name: "a long profile key is trimmed, never the timestamp that keeps names unique",
			profiles: desk.ParseProfiles(obj{long: obj{"argv": []any{"claude"}}}), in: StartInput{Profile: long},
			check: func(t *testing.T, f *fakeHerdr, out StartResult) {
				ts, _ := strconv.ParseInt(out.Name[strings.LastIndex(out.Name, "-")+1:], 36, 64)
				eq(t, "name "+out.Name, model.AgentName.MatchString(out.Name) && ts >= before, true)
			}},
		{name: "agent.start is retried while the new pane's shell starts",
			answers: obj{"agent.start": func() func(obj) (any, error) {
				tries, start := 0, started("P:new", "claude")["agent.start"].(func(obj) (any, error))
				return func(p obj) (any, error) {
					if tries++; tries < 3 {
						return nil, herdrErr("agent_pane_busy")
					}
					return start(p)
				}
			}()},
			in: StartInput{Profile: "claude"},
			check: func(t *testing.T, f *fakeHerdr, out StartResult) {
				eq(t, "tries", f.count("agent.start"), 3)
				eq(t, "pane", out.PaneID, "P:new")
			}},
		{name: "a failed launch closes the tab", answers: obj{"agent.start": herdrErr("unsupported_agent_kind")},
			in: StartInput{Profile: "claude"}, err: `unsupported_agent_kind`,
			check: func(t *testing.T, f *fakeHerdr, _ StartResult) {
				eq(t, "tries", f.count("agent.start"), 1)
				eq(t, "closed", f.closed(), []any{"P:new"})
			}},
		{name: "no pane from tab.create starts nothing", answers: obj{"tab.create": obj{}}, in: StartInput{Profile: "claude"}, status: 502,
			check: func(t *testing.T, f *fakeHerdr, _ StartResult) { eq(t, "starts", f.count("agent.start"), 0) }},
		{name: "with no workspace at all, a workspace instead of a tab",
			answers: obj{"tab.create": herdrErr("workspace_not_found"), "workspace.create": obj{"type": "workspace_created", "root_pane": obj{"pane_id": "wN:p1"}}},
			in:      StartInput{Profile: "claude", Name: "a", Cwd: "/p"},
			check: func(t *testing.T, f *fakeHerdr, out StartResult) {
				eq(t, "workspace", f.find("workspace.create"), obj{"label": "a", "focus": false, "cwd": "/p", "env": off})
				eq(t, "pane", out.PaneID, "wN:p1")
			}},
		{name: "an explicit workspace that is gone is an error, not a new workspace", answers: obj{"tab.create": herdrErr("workspace_not_found")},
			in: StartInput{Profile: "claude", Workspace: "gone"}, err: `workspace_not_found`,
			check: func(t *testing.T, f *fakeHerdr, _ StartResult) { eq(t, "workspaces", f.count("workspace.create"), 0) }},
		{name: "NewWorkspace opens a workspace at cwd (herdr names it), with env over suggestions off",
			answers: obj{"workspace.create": obj{"root_pane": obj{"pane_id": "wN:p1"}}},
			in:      StartInput{Profile: "claude", Name: "a", Cwd: "/p", NewWorkspace: true, Env: map[string]string{"CLAUDE_CONFIG_DIR": "/c/work"}},
			check: func(t *testing.T, f *fakeHerdr, out StartResult) {
				eq(t, "calls", f.methods(), []string{"workspace.create", "agent.start"})
				eq(t, "workspace", f.calls[0].params, obj{"cwd": "/p", "focus": false, "env": launched(obj{"CLAUDE_CONFIG_DIR": "/c/work"})})
				eq(t, "pane", out.PaneID, "wN:p1")
			}},
		{name: "env goes to the new tab, over suggestions off", in: StartInput{Profile: "claude", Name: "a", Workspace: "w1", Env: map[string]string{"CLAUDE_CONFIG_DIR": "/c/work"}},
			check: func(t *testing.T, f *fakeHerdr, _ StartResult) {
				eq(t, "env", f.calls[0].params["env"], launched(obj{"CLAUDE_CONFIG_DIR": "/c/work"}))
			}},
		{name: "the caller's settings win", in: StartInput{Profile: "claude", Name: "a",
			Env: map[string]string{"CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION": "true", "CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY": "0", "CLAUDE_CODE_DISABLE_AUTO_MEMORY": "0"}},
			check: func(t *testing.T, f *fakeHerdr, _ StartResult) {
				eq(t, "env", f.calls[0].params["env"], obj{"CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION": "true", "CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY": "0", "CLAUDE_CODE_DISABLE_AUTO_MEMORY": "0"})
			}},
		{name: "a worktree first, its first tab replaced by one whose shell has the env, the agent there",
			answers: worktreeCreated("/wt/new", "wNEW", "feat/x", "wNEW:p1"),
			in:      StartInput{Profile: "claude", Name: "a", Worktree: &CreateWorktreeInput{Repo: "/proj", Branch: "feat/x"}, Env: map[string]string{"CLAUDE_CONFIG_DIR": "/c/work"}},
			check: func(t *testing.T, f *fakeHerdr, out StartResult) {
				eq(t, "calls", f.methods(), []string{"worktree.create", "layout.apply", "agent.start"})
				eq(t, "layout", f.find("layout.apply"), obj{"tab_id": "wNEW:t1", "focus": false,
					"root": obj{"type": "pane", "cwd": "/wt/new", "env": launched(obj{"CLAUDE_CONFIG_DIR": "/c/work"})}})
				eq(t, "panes", []any{f.find("agent.start")["pane_id"], out.PaneID}, []any{"wNEW:p2", "wNEW:p2"})
			}},
		{name: "a failed launch removes the new worktree", answers: with(worktreeCreated("/wt/new", "wNEW", "feat/x", "wNEW:p1"), obj{"agent.start": errors.New("boom")}),
			in: StartInput{Profile: "claude", Worktree: &CreateWorktreeInput{Repo: "/proj"}}, err: `boom`,
			check: func(t *testing.T, f *fakeHerdr, _ StartResult) {
				eq(t, "removed", f.find("worktree.remove"), obj{"workspace_id": "wNEW", "force": true})
				eq(t, "closed", f.closed(), []any{})
			}},
		{name: "a failed layout.apply removes the new worktree, nothing launched",
			answers: with(worktreeCreated("/wt/new", "wNEW", "feat/x", "wNEW:p1"), obj{"layout.apply": herdrErr("layout_apply_failed")}),
			in:      StartInput{Profile: "claude", Worktree: &CreateWorktreeInput{Repo: "/proj"}}, err: `layout_apply_failed`,
			check: func(t *testing.T, f *fakeHerdr, _ StartResult) {
				eq(t, "calls", f.methods(), []string{"worktree.create", "layout.apply", "worktree.remove"})
				eq(t, "removed", f.find("worktree.remove"), obj{"workspace_id": "wNEW", "force": true})
			}},
		{name: "no tab from worktree.create: the new worktree removed, nothing launched",
			answers: obj{"worktree.create": obj{"worktree": obj{"path": "/wt/new"}, "workspace": obj{"workspace_id": "wNEW"}, "root_pane": obj{"pane_id": "wNEW:p1"}}},
			in:      StartInput{Profile: "claude", Worktree: &CreateWorktreeInput{Repo: "/proj"}}, status: 502, err: `no tab`,
			check: func(t *testing.T, f *fakeHerdr, _ StartResult) {
				eq(t, "calls", f.methods(), []string{"worktree.create", "worktree.remove"})
			}},
		{name: "no pane from layout.apply: the new worktree removed, nothing launched",
			answers: with(worktreeCreated("/wt/new", "wNEW", "feat/x", "wNEW:p1"), obj{"layout.apply": obj{"type": "layout_apply", "layout": obj{}}}),
			in:      StartInput{Profile: "claude", Worktree: &CreateWorktreeInput{Repo: "/proj"}}, status: 502, err: `no pane`,
			check: func(t *testing.T, f *fakeHerdr, _ StartResult) {
				eq(t, "calls", f.methods(), []string{"worktree.create", "layout.apply", "worktree.remove"})
			}},
		{name: "a failed verify stops the agent", in: StartInput{Profile: "claude", Cwd: "/p"}, opts: failVerify, err: `^wrong account: P:new: it was stopped$`,
			check: func(t *testing.T, f *fakeHerdr, _ StartResult) { eq(t, "closed", f.closed(), []any{"P:new"}) }},
		{name: "an agent a failed verify couldn't stop is told", answers: obj{"pane.close": herdrErr("pane_not_found")}, in: StartInput{Profile: "claude", Cwd: "/p"},
			opts: failVerify, err: `wrong account: P:new: its pane P:new could not be closed \(pane_not_found\), so it may still be running`},
		{name: "a failed verify keeps a new worktree, as the agent may have written to it", answers: worktreeCreated("/wt/new", "wNEW", "feat/x", "wNEW:p1"),
			in: StartInput{Profile: "claude", Worktree: &CreateWorktreeInput{Repo: "/proj"}}, opts: failVerify,
			status: 409, err: `wrong account: wNEW:p2: it was stopped; its worktree /wt/new was kept`,
			check: func(t *testing.T, f *fakeHerdr, _ StartResult) {
				eq(t, "closed", f.closed(), []any{"wNEW:p2"})
				eq(t, "removed", f.count("worktree.remove"), 0)
			}},
		{name: "a verify that passes", in: StartInput{Profile: "claude"}, opts: StartOptions{Verify: func(id string) error { verified = id; return nil }},
			check: func(t *testing.T, f *fakeHerdr, _ StartResult) {
				eq(t, "verified", verified, "P:new")
				eq(t, "closed", f.closed(), []any{})
			}},
		{name: "a task, to its pane id once it is interactive", in: StartInput{Profile: "claude", Name: "a", Task: "do the thing"},
			check: func(t *testing.T, f *fakeHerdr, out StartResult) {
				eq(t, "prompt", f.find("agent.prompt")["target"], "P:new")
				eq(t, "delivered", *out.TaskDelivered, true)
			}},
		{name: "an empty task is skipped but still told", in: StartInput{Profile: "claude", Name: "a", Task: ""},
			check: func(t *testing.T, f *fakeHerdr, out StartResult) {
				eq(t, "prompts", f.count("agent.prompt"), 0)
				jsonEq(t, out, `{"paneId":"P:new","name":"a","agent":"claude","taskDelivered":false}`)
			}},
		{name: "a task not taken doesn't fail the start", answers: obj{"agent.prompt": herdrErr("agent_not_ready")}, in: StartInput{Profile: "claude", Name: "a", Task: "hi"},
			check: func(t *testing.T, f *fakeHerdr, out StartResult) {
				eq(t, "started", out.PaneID+" "+fmt.Sprint(*out.TaskDelivered), "P:new false")
			}},
	} {
		t.Run(c.name, func(t *testing.T) {
			f := fake(started("P:new", "claude"), c.answers)
			profiles := c.profiles
			if profiles == nil {
				profiles = desk.DefaultProfiles
			}
			out, err := Start(f.rpc, profiles, c.in, c.opts)
			wantErr(t, err, c.status, c.err)
			if c.check != nil {
				c.check(t, f, out)
			}
		})
	}
}

// deliverTask and PromptTaken: what tells a task delivered.
func TestDeliverTask(t *testing.T) {
	ready := obj{"agent": obj{"interactive_ready": true, "agent_status": "idle"}}
	for _, c := range []struct {
		name               string
		answers            obj
		delivered          bool
		polls, keys, clear int // agent.get calls, Enters, box clears
	}{
		{name: "taken, its turn ended", answers: obj{}, delivered: true, polls: 1},
		{name: "working past the wait", answers: obj{"agent.prompt": herdrErr("timeout")}, delivered: true, polls: 1},
		{name: "it ended on it", answers: obj{"agent.prompt": herdrErr("agent_not_running")}, delivered: true, polls: 1},
		{name: "refused", answers: obj{"agent.prompt": herdrErr("agent_not_ready")}, polls: 1},
		{name: "herdr unreachable at the prompt", answers: obj{"agent.prompt": errors.New("connection refused")}, polls: 1},
		{name: "herdr unreachable at the first look", answers: obj{"agent.get": errors.New("connection refused")}, polls: 1},
		{name: "blocked on a startup dialog, not sent nor waited out", answers: obj{"agent.get": obj{"agent": obj{"agent_status": "blocked", "interactive_ready": false}}}, polls: 1},
		{name: "a stall gets Enter again until it works", delivered: true, polls: 3, keys: 2, answers: obj{"agent.prompt": herdrErr("agent_prompt_stalled"),
			"agent.wait": func() func(obj) (any, error) {
				waits := 0
				return func(obj) (any, error) {
					if waits++; waits < 2 {
						return nil, herdrErr("timeout")
					}
					return obj{"agent": obj{"agent_status": "working"}}, nil
				}
			}()}},
		{name: "a stall never taken up has its box cleared", answers: obj{"agent.prompt": herdrErr("agent_prompt_stalled"), "agent.wait": herdrErr("timeout")},
			polls: TakeUpTries + 2, keys: TakeUpTries, clear: 1},
		{name: "a stall then blocked is taken up, no Enter into the dialog", delivered: true, polls: 2, answers: obj{"agent.prompt": herdrErr("agent_prompt_stalled"),
			"agent.get": func() func(obj) (any, error) {
				looks := 0
				return func(obj) (any, error) {
					status := "blocked" // a permission question of the task's
					if looks++; looks == 1 {
						status = "idle" // deliverTask's own look, before the prompt
					}
					return obj{"agent": obj{"interactive_ready": true, "agent_status": status}}, nil
				}
			}()}},
		{name: "a stalled /exit it ended on", delivered: true, polls: 2, keys: 1,
			answers: obj{"agent.prompt": herdrErr("agent_prompt_stalled"), "agent.wait": herdrErr("agent_not_running")}},
	} {
		t.Run(c.name, func(t *testing.T) {
			f := fake(obj{"agent.get": ready}, c.answers)
			eq(t, "delivered", deliverTask(f.rpc, "p1", "hi"), c.delivered)
			eq(t, "looks, Enters, clears", []int{f.count("agent.get"), f.count("agent.send_keys"), f.count("pane.send_text")}, []int{c.polls, c.keys, c.clear})
			if c.keys > 0 {
				eq(t, "Enter", f.find("agent.send_keys"), obj{"target": "p1", "keys": []any{"enter"}})
				eq(t, "wait", f.find("agent.wait"), obj{"target": "p1", "until": []any{"working", "blocked"}, "timeout_ms": 5000.0})
			}
			if c.clear > 0 {
				eq(t, "clear", f.find("pane.send_text"), obj{"pane_id": "p1", "text": ComposerClear})
			}
		})
	}
	polls := 0
	f := fake(obj{"agent.get": func(obj) (any, error) {
		polls++
		return obj{"agent": obj{"interactive_ready": polls >= 2}}, nil
	}})
	eq(t, "delivered once interactive", deliverTask(f.rpc, "p5", "do the thing"), true)
	eq(t, "polls", polls, 2)
	// past herdr's 5 s for it to start: a stall told apart from a turn going on
	eq(t, "prompt", f.find("agent.prompt"), obj{"target": "p5", "text": "do the thing", "wait": obj{"until": []any{"done", "idle", "blocked"}, "timeout_ms": 8000.0}})
}

func TestTakeUp(t *testing.T) {
	goneAtTheNextLook := func() func(obj) (any, error) {
		looks := 0
		return func(obj) (any, error) {
			if looks++; looks > 1 {
				return nil, herdrErr("agent_not_found")
			}
			return obj{"agent": obj{"agent_status": "idle"}}, nil
		}
	}
	for _, c := range []struct {
		name       string
		answers    obj
		err        string // a regexp; "ended": ErrEnded
		keys, wait int
	}{
		{name: "a turn too quick for the wait, by its completion_seq", keys: 1, wait: 1, answers: obj{"agent.wait": herdrErr("timeout"),
			"agent.get": func() func(obj) (any, error) {
				looks := 0
				return func(obj) (any, error) {
					looks++
					return obj{"agent": obj{"agent_status": "idle", "completion_seq": float64(3 + looks/2)}}, nil // 3, then 4
				}
			}()}},
		{name: "no Enter at a status herdr can't tell (a menu)", answers: obj{"agent.get": obj{"agent": obj{"agent_status": "unknown"}}, "agent.wait": herdrErr("timeout")},
			err: `never started on the text \(Enter pressed again 0 times\); its input box is cleared`, wait: TakeUpTries},
		{name: "gone after an Enter is ended", answers: obj{"agent.get": obj{"agent": obj{"agent_status": "idle"}}, "agent.wait": herdrErr("agent_not_running")}, err: "ended", keys: 1, wait: 1},
		{name: "gone at the next look is ended", answers: obj{"agent.get": goneAtTheNextLook(), "agent.wait": herdrErr("timeout")}, err: "ended", keys: 1, wait: 1},
		{name: "a clear that fails says the text may still be there", keys: TakeUpTries, wait: TakeUpTries,
			answers: obj{"agent.get": obj{"agent": obj{"agent_status": "idle"}}, "agent.wait": herdrErr("timeout"), "pane.send_text": errors.New("connection refused")},
			err:     `Enter pressed again 4 times\); its input box may still hold the text \(connection refused\)`},
		{name: "herdr failing at the first look", answers: obj{"agent.get": errors.New("down")}, err: `never started on the text \(down\)`},
		{name: "herdr failing at the wait", answers: obj{"agent.get": obj{"agent": obj{"agent_status": "idle"}}, "agent.wait": errors.New("down")}, err: `\(down\)`, keys: 1, wait: 1},
	} {
		t.Run(c.name, func(t *testing.T) {
			f := fake(c.answers)
			err := TakeUp(f.rpc, "p1")
			if c.err == "ended" {
				eq(t, "err", err, ErrEnded)
			} else {
				wantErr(t, err, 0, c.err)
			}
			eq(t, "Enters, waits", []int{f.count("agent.send_keys"), f.count("agent.wait")}, []int{c.keys, c.wait})
		})
	}
}

func TestStop(t *testing.T) {
	f := fake()
	out, err := Stop(f.rpc, "w:t:p")
	wantErr(t, err, 0, "")
	eq(t, "calls", f.calls, []call{{"pane.close", obj{"pane_id": "w:t:p"}}})
	jsonEq(t, out, `{"paneId":"w:t:p"}`)
	_, err = Stop(fake(obj{"pane.close": herdrErr("pane_not_found")}).rpc, "w:t:p")
	wantErr(t, err, 0, "pane_not_found")
}

func TestRename(t *testing.T) {
	f := fake()
	for _, bad := range []any{"", "   ", 5.0, nil, "日本"} {
		_, err := Rename(f.rpc, "w:t:p", bad)
		wantErr(t, err, 400, "letter a-z")
	}
	out, err := Rename(f.rpc, "w:t:p", "  New name  ")
	wantErr(t, err, 0, "")
	eq(t, "calls", f.calls, []call{{"agent.rename", obj{"target": "w:t:p", "name": "new-name"}}})
	jsonEq(t, out, `{"name":"new-name"}`)
}

func TestClear(t *testing.T) {
	old := func(agent string) obj {
		return obj{"agent.get": obj{"agent": obj{"pane_id": "old:pane", "name": "orig", "agent": agent, "cwd": "/home/u/proj", "foreground_cwd": "/home/u/proj"}}}
	}
	replacement := obj{
		"pane.split": obj{"type": "pane_info", "pane": obj{"pane_id": "new:pane"}},
		"agent.start": func(p obj) (any, error) {
			return obj{"type": "agent_started", "agent": obj{"pane_id": p["pane_id"], "name": p["name"], "agent": p["kind"]}}, nil
		},
	}
	yolo := desk.ParseProfiles(obj{"claude-yolo": obj{"argv": []any{"claude", "--danger"}, "label": "y"}})
	var asked []string
	lookup := func(id string) string {
		asked = append(asked, id)
		return map[string]string{"old:pane": "claude-yolo", "resolved:pane": "claude-yolo"}[id]
	}
	wrongAccount := ClearOptions{Verify: func(string) error { return errors.New("wrong account") }}
	for _, c := range []struct {
		name     string
		profiles map[string]desk.LaunchProfile // nil: the defaults
		answers  obj                           // over old("claude") and replacement
		target   string                        // "": old:pane
		lookup   func(string) string
		opts     ClearOptions
		status   int
		err      string
		check    func(t *testing.T, f *fakeHerdr, out ClearResult)
	}{
		{name: "a split of the old pane at its cwd, the replacement launched, then the old pane closed",
			check: func(t *testing.T, f *fakeHerdr, out ClearResult) {
				eq(t, "calls", f.methods(), []string{"agent.get", "pane.split", "agent.start", "pane.close"})
				eq(t, "split", f.calls[1].params, obj{"target_pane_id": "old:pane", "direction": "right", "focus": false, "cwd": "/home/u/proj", "env": launched(nil)})
				eq(t, "start", []any{f.calls[2].params["kind"], f.calls[2].params["pane_id"]}, []any{"claude", "new:pane"})
				eq(t, "closed", f.closed(), []any{"old:pane"})
				eq(t, "out", []any{out.PaneID, out.ClosedOld, out.Profile, out.OldPaneID}, []any{"new:pane", true, "claude", "old:pane"})
			}},
		{name: "the replacement gets EnvFor's env for the old pane, over suggestions off",
			opts: ClearOptions{EnvFor: func(p string) (map[string]string, error) {
				return map[string]string{"CLAUDE_CONFIG_DIR": "/c/" + p}, nil
			}},
			check: func(t *testing.T, f *fakeHerdr, _ ClearResult) {
				eq(t, "env", f.find("pane.split")["env"], launched(obj{"CLAUDE_CONFIG_DIR": "/c/old:pane"}))
			}},
		{name: "EnvFor's error refuses it before anything opens", err: `^account unknown$`,
			opts:  ClearOptions{EnvFor: func(string) (map[string]string, error) { return nil, errors.New("account unknown") }},
			check: func(t *testing.T, f *fakeHerdr, _ ClearResult) { eq(t, "calls", f.methods(), []string{"agent.get"}) }},
		{name: "a failed verify stops the replacement and keeps the old agent", opts: wrongAccount, status: 409,
			err:   `wrong account; the old agent was kept \(the new one: it was stopped\)`,
			check: func(t *testing.T, f *fakeHerdr, _ ClearResult) { eq(t, "closed", f.closed(), []any{"new:pane"}) }},
		{name: "a replacement that can't be stopped is told", answers: obj{"pane.close": herdrErr("pane_not_found")}, opts: wrongAccount,
			err: `its pane new:pane could not be closed \(pane_not_found\), so it may still be running`},
		{name: "relaunched in the launch cwd, not a wandered foreground cwd",
			answers: obj{"agent.get": obj{"agent": obj{"pane_id": "old:pane", "agent": "claude", "cwd": "/home/u/orch", "foreground_cwd": "/tmp"}}},
			check: func(t *testing.T, f *fakeHerdr, _ ClearResult) {
				eq(t, "cwd", f.find("pane.split")["cwd"], "/home/u/orch")
			}},
		{name: "a type no profile matches opens nothing", answers: old("some-unknown-agent"), status: 422, err: `no launch profile matches agent type: some-unknown-agent`,
			check: func(t *testing.T, f *fakeHerdr, _ ClearResult) { eq(t, "calls", f.methods(), []string{"agent.get"}) }},
		{name: "no agent there", answers: obj{"agent.get": obj{}}, status: 404, err: `agent not found`},
		{name: "a failed launch closes the split and keeps the old pane", answers: obj{"agent.start": errors.New("boom")}, err: `^boom$`,
			check: func(t *testing.T, f *fakeHerdr, _ ClearResult) { eq(t, "closed", f.closed(), []any{"new:pane"}) }},
		{name: "a failed close of the old pane is told, not an error", answers: obj{"pane.close": errors.New("gone")},
			check: func(t *testing.T, f *fakeHerdr, out ClearResult) {
				eq(t, "out", []any{out.PaneID, out.ClosedOld}, []any{"new:pane", false})
			}},
		{name: "the profile it was started with, over the type (a custom variant's args)", profiles: yolo, lookup: lookup,
			check: func(t *testing.T, f *fakeHerdr, out ClearResult) {
				eq(t, "start", []any{f.find("agent.start")["kind"], f.find("agent.start")["args"]}, []any{"claude", []any{"--danger"}})
				eq(t, "profile", out.Profile, "claude-yolo")
			}},
		{name: "an unknown recorded profile falls back to the type's", lookup: func(string) string { return "ghost-profile" },
			check: func(t *testing.T, f *fakeHerdr, out ClearResult) { eq(t, "profile", out.Profile, "claude") }},
		{name: "a name as the target is looked up and closed by the pane id herdr resolves it to", profiles: yolo, lookup: lookup, target: "myagent",
			answers: obj{"agent.get": obj{"agent": obj{"pane_id": "resolved:pane", "name": "myagent", "agent": "claude", "cwd": "/w"}}},
			check: func(t *testing.T, f *fakeHerdr, out ClearResult) {
				eq(t, "looked up", asked, []string{"resolved:pane"})
				eq(t, "split", f.find("pane.split")["target_pane_id"], "resolved:pane")
				eq(t, "closed", f.closed(), []any{"resolved:pane"})
				eq(t, "old", out.OldPaneID, "resolved:pane")
			}},
	} {
		t.Run(c.name, func(t *testing.T) {
			asked = nil
			f := fake(old("claude"), replacement, c.answers)
			profiles, target := c.profiles, c.target
			if profiles == nil {
				profiles = desk.DefaultProfiles
			}
			if target == "" {
				target = "old:pane"
			}
			out, err := Clear(f.rpc, profiles, target, c.lookup, c.opts)
			wantErr(t, err, c.status, c.err)
			if c.check != nil {
				c.check(t, f, out)
			}
		})
	}
}

func TestProfileForAgentType(t *testing.T) {
	profiles := desk.ParseProfiles(obj{"zeta-codex": obj{"argv": []any{"codex"}}, "alpha-x": obj{"argv": []any{"x"}}})
	for detected, want := range map[string]string{"": "", "claude": "claude", "Codex CLI": "codex", "alpha": "alpha-x", "nothing": ""} {
		eq(t, detected, profileForAgentType(profiles, detected), want)
	}
}

func TestCreateWorktree(t *testing.T) {
	f := fake()
	for _, bad := range []CreateWorktreeInput{{}, {Repo: 5.0}, {Repo: "/r", Branch: 5.0}, {Repo: "/r", Path: ""}, {Repo: "/r", Path: 5.0}} {
		_, err := CreateWorktree(f.rpc, bad)
		wantErr(t, err, 400, ".")
	}
	eq(t, "calls for a refused input", len(f.calls), 0)
	for _, c := range []struct {
		name   string
		in     CreateWorktreeInput
		answer obj // worktree.create's; nil: worktreeCreated's
		params obj
		out    string // as JSON; "": the error is a 502
	}{
		{name: "cwd, branch and base", in: CreateWorktreeInput{Repo: "/home/u/proj", Branch: "  feat/task  ", Base: "origin/main"},
			params: obj{"focus": false, "cwd": "/home/u/proj", "branch": "feat/task", "base": "origin/main"},
			out:    `{"workspaceId":"wNEW","checkoutPath":"/wt/x","branch":"feat/x","paneId":"wNEW:p1"}`},
		{name: "a checkout path passed through", in: CreateWorktreeInput{Repo: "/src/org/repo", Path: "/src/org/repo-wt-feat-x"},
			params: obj{"focus": false, "cwd": "/src/org/repo", "path": "/src/org/repo-wt-feat-x"},
			out:    `{"workspaceId":"wNEW","checkoutPath":"/wt/x","branch":"feat/x","paneId":"wNEW:p1"}`},
		{name: "a blank branch and base are left to herdr", in: CreateWorktreeInput{Workspace: "w7", Branch: "   ", Base: ""},
			answer: obj{"worktree": obj{"path": "/wt/x", "open_workspace_id": "w7"}},
			params: obj{"focus": false, "workspace_id": "w7"}, out: `{"workspaceId":"w7","checkoutPath":"/wt/x","branch":null,"paneId":null}`},
		{name: "no checkout path from herdr", in: CreateWorktreeInput{Repo: "/r"}, answer: obj{"worktree": obj{}, "workspace": obj{"workspace_id": "w9"}},
			params: obj{"focus": false, "cwd": "/r"}},
	} {
		t.Run(c.name, func(t *testing.T) {
			f := fake(worktreeCreated("/wt/x", "wNEW", "feat/x", "wNEW:p1"))
			if c.answer != nil {
				f.answers["worktree.create"] = c.answer
			}
			out, err := CreateWorktree(f.rpc, c.in)
			eq(t, "params", f.find("worktree.create"), c.params)
			if c.out == "" {
				wantErr(t, err, 502, "no checkout path")
				return
			}
			wantErr(t, err, 0, "")
			jsonEq(t, out, c.out)
		})
	}
	// a null is model.JSField's JSON null
	eq(t, "a placed spec", WorktreeInput(obj{"repo": "/r", "branch": nil, "path": "/r-wt-x"}),
		CreateWorktreeInput{Repo: "/r", Branch: model.JSField(obj{"b": nil}, "b"), Path: "/r-wt-x"})
}

func TestCheckoutInUse(t *testing.T) {
	dir := "/src/repo-wt-x"
	pane := func(workspaceID, cwd, agent, foregroundCwd string) model.RawPane {
		return model.RawPane{WorkspaceID: workspaceID, Cwd: cwd, Agent: agent, ForegroundCwd: foregroundCwd}
	}
	for _, c := range []struct {
		name  string
		panes []model.RawPane
		want  bool
	}{
		{"an agent in its own workspace, whatever the cwd", []model.RawPane{pane("wWT", "/elsewhere", "claude", "")}, true},
		{"launched in it from another workspace", []model.RawPane{pane("wO", dir, "claude", "")}, true},
		{"wandered into it", []model.RawPane{pane("wO", "/src/repo", "claude", dir+"/sub")}, true},
		{"shells only", []model.RawPane{pane("wO", dir, "", ""), pane("wWT", dir, "", "")}, false},
		{"a sibling sharing the prefix, the main checkout", []model.RawPane{pane("wO", "/src/repo-wt-xy", "claude", ""), pane("wO", "/src/repo", "claude", "")}, false},
	} {
		eq(t, c.name, checkoutInUse(c.panes, "wWT", dir), c.want)
	}
}
