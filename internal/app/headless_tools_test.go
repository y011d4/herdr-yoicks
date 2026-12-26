package app

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"os"
	"os/exec"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/y011d4/herdr-yoicks/internal/desk"
	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/tools/fakeherdr"
)

// mcpClient connects to an orchestrator's server with bearer, as its child would.
func mcpClient(t *testing.T, url, bearer string) (*mcp.ClientSession, error) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	c := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "0"}, nil)
	cs, err := c.Connect(ctx, &mcp.StreamableClientTransport{Endpoint: url,
		HTTPClient: &http.Client{Transport: headerRoundTripper{"Authorization": "Bearer " + bearer}}}, nil)
	if err == nil {
		t.Cleanup(func() { cs.Close() })
	}
	return cs, err
}

type headerRoundTripper map[string]string

func (h headerRoundTripper) RoundTrip(r *http.Request) (*http.Response, error) {
	r = r.Clone(r.Context())
	for k, v := range h {
		r.Header.Set(k, v)
	}
	return http.DefaultTransport.RoundTrip(r)
}

// bearer is h's current child's bearer.
func bearer(h *headlessRunner) string {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.mcpBearer
}

func TestMCPListener(t *testing.T) {
	b := startHeadless(t, t.TempDir(), nil, nil)
	h := b.srv.headless["h1"]
	if !strings.HasPrefix(h.mcpURL, "http://127.0.0.1:") {
		t.Fatalf("url %s", h.mcpURL)
	}
	if bearer(h) != "" {
		t.Fatal("a bearer before any child")
	}
	b.start(t)
	b.waitStatus(t, "idle")
	for _, bearer := range []string{"", "wrong", strings.Repeat("0", len(bearer(h)))} {
		req, _ := http.NewRequest("POST", h.mcpURL, strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}`))
		if bearer != "" {
			req.Header.Set("Authorization", "Bearer "+bearer)
		}
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if res.StatusCode != 401 {
			t.Errorf("bearer %q: %d", bearer, res.StatusCode)
		}
	}
	// its six tools and approve; a second session (Claude Code initializes again every ~18
	// min) is served the same
	for range 2 {
		cs, err := mcpClient(t, h.mcpURL, bearer(h))
		if err != nil {
			t.Fatal(err)
		}
		tools, err := cs.ListTools(context.Background(), nil)
		if err != nil {
			t.Fatal(err)
		}
		var names []string
		for _, tool := range tools.Tools {
			names = append(names, tool.Name)
		}
		if want := append([]string{"approve"}, yoicksTools...); !slices.Equal(slices.Sorted(slices.Values(names)), slices.Sorted(slices.Values(want))) {
			t.Errorf("tools %v", names)
		}
	}
	// the child's mcp.json: 0600, the bridge's server and that child's bearer
	path := hlFile(b.srv.cfg.StateDir, "h1", "mcp.json")
	if st, err := os.Stat(path); err != nil || st.Mode().Perm() != 0o600 {
		t.Fatalf("%s: %v %v", path, st, err)
	}
	if got, _ := os.ReadFile(path); !strings.Contains(string(got), bearer(h)) || !strings.Contains(string(got), h.mcpURL) {
		t.Errorf("mcp.json %s", got)
	}
	// no headless entry, no listener
	if nb := startBridge(t, desk.Config{}, nil, nil); nb.srv.mcp != nil {
		t.Error("a listener without a headless entry")
	}
}

func TestHeadlessToolOverview(t *testing.T) {
	b := runningHeadless(t)
	b.send(t, "tool")
	b.waitStatus(t, "done")
	_, tr, _ := b.do(t, "GET", "/api/panes/hl:h1/transcript", b.token, nil)
	if !strings.Contains(tr, "tool: ") || strings.Contains(tr, "the call failed") {
		t.Errorf("transcript %s", tr)
	}
}

// Without tools (YOICKS_HEADLESS_NO_TOOLS), only approve: its init has only AskUserQuestion.
func TestHeadlessNoTools(t *testing.T) {
	t.Setenv("YOICKS_HEADLESS_NO_TOOLS", "1")
	b := runningHeadless(t)
	b.send(t, "hello")
	b.waitStatus(t, "done")
	runs, _ := b.runs(t)
	if slices.Contains(runs[0].argv, "--allowedTools") || !slices.Contains(runs[0].argv, "--permission-prompt-tool") {
		t.Errorf("argv %v", runs[0].argv)
	}
}

// agent_prompt with nothing to send answers an error at once (and watches nothing).
func TestHeadlessPromptNeedsText(t *testing.T) {
	b := runningHeadless(t)
	cs, err := mcpClient(t, b.srv.headless["h1"].mcpURL, bearer(b.srv.headless["h1"]))
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for _, text := range []string{"", "  \n"} {
		res, err := cs.CallTool(ctx, &mcp.CallToolParams{Name: "agent_prompt", Arguments: map[string]any{"name": "w1", "text": text}})
		if err != nil || !res.IsError || !strings.Contains(res.Content[0].(*mcp.TextContent).Text, "non-empty") {
			t.Errorf("%q: %v %+v", text, err, res)
		}
	}
	h := b.srv.headless["h1"]
	h.mu.Lock()
	defer h.mu.Unlock()
	if n := len(h.watches); n != 0 {
		t.Errorf("%d watches", n)
	}
}

// agent_prompt sets a re-tasked worker's purpose (a bad one is refused before anything is sent),
// and the state carries it.
func TestHeadlessPromptPurpose(t *testing.T) {
	needsAccounts(t)
	b, _ := workerBridge(t, "idle", func(w *fakeherdr.World, pane string) { w.Set(pane, "working") }) // it takes each one up
	h := b.srv.headless["h1"]
	cs, err := mcpClient(t, h.mcpURL, bearer(h))
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	call := func(args map[string]any) *mcp.CallToolResult { // its answer waits for the delivery window
		n := len(b.world.Prompts())
		done := make(chan *mcp.CallToolResult, 1)
		go func() {
			res, _ := cs.CallTool(ctx, &mcp.CallToolParams{Name: "agent_prompt", Arguments: args})
			done <- res
		}()
		for {
			select {
			case res := <-done:
				if res == nil {
					t.Fatal("no answer")
				}
				return res
			case <-time.After(10 * time.Millisecond):
				if len(b.world.Prompts()) > n && b.world.Scripts() == 0 { // it took it up
					b.clock.Advance(deliveryWindow)
				}
			}
		}
	}
	if res := call(map[string]any{"name": "w1", "text": "do it", "purpose": strings.Repeat("x", 61)}); !res.IsError || len(b.world.Prompts()) != 0 {
		t.Fatalf("a long purpose: %+v, %d prompts", res, len(b.world.Prompts()))
	}
	// a text that wouldn't reach it as a message is refused, saying why, before anything is sent (deskText)
	for text, why := range map[string]string{"!ls": "shell command", " \n\t!ls": "shell command", "\u001b!ls": "shell command",
		"/clear": "slash command", "/exit now": "slash command", "/": "slash command"} {
		if res := call(map[string]any{"name": "w1", "text": text}); !res.IsError || !strings.Contains(res.Content[0].(*mcp.TextContent).Text, why) || len(b.world.Prompts()) != 0 {
			t.Fatalf("%q: %+v, %d prompts", text, res, len(b.world.Prompts()))
		}
	}
	// what goes out has its control characters but line breaks and tabs taken out
	call(map[string]any{"name": "w1", "text": "fix /api\n\tthen\u001b[201~ \r\u0007tell\u009b me"})
	call(map[string]any{"name": "w1", "text": " /exit\n"})
	if got := b.world.Prompts(); len(got) != 2 || got[0].Text != "fix /api\n\tthen[201~ tell me" || got[1].Text != " /exit\n" {
		t.Fatalf("prompts %q", got)
	}
	call(map[string]any{"name": "w1", "text": "do it", "purpose": "READMEを\n直す"})
	call(map[string]any{"name": "w1", "text": "and this"}) // none: it keeps its purpose
	b.world.Set("w1p", "blocked")
	if res := call(map[string]any{"name": "w1", "text": "other work", "purpose": "別の仕事"}); !strings.Contains(res.Content[0].(*mcp.TextContent).Text, "task not sent") {
		t.Fatalf("a blocked worker: %+v", res)
	} // not taken: it keeps the work it has
	if got := b.srv.clientState(b.srv.client.State()).Purposes; !maps.Equal(got, map[string]string{"w1p": "READMEを 直す"}) {
		t.Errorf("purposes %v", got)
	}
}

// agent_start's first task to a worker that exits on it (a startup dialog herdr knows no rule
// for took its Enter: Codex's "incompatible feature settings") is a failure with the
// screen from before the send, and its pane is left open; a task it takes up is delivered as
// before, with its pane closed again once it ends.
func TestHeadlessStartEndsOnItsFirstTask(t *testing.T) {
	needsAccounts(t)
	// start has agent_start start w1 with a task: set (may be nil) prepares the bridge before its
	// child starts, drive (may be nil) runs while the call is held
	start := func(t *testing.T, script func(w *fakeherdr.World, pane string), set, drive func(b *hlBridge)) (*hlBridge, *mcp.CallToolResult, string) {
		b := startHeadless(t, t.TempDir(), nil, nil)
		addWorker(t, b, "idle", script)
		h := b.srv.headless["h1"]
		h.slowRPC = func(method string, params map[string]any) (json.RawMessage, error) { // herdr for the start
			switch method {
			case "session.snapshot":
				return json.RawMessage(`{"snapshot":{"workspaces":[],"panes":[]}}`), nil
			case "workspace.create":
				return json.RawMessage(`{"root_pane":{"pane_id":"w1p"}}`), nil
			case "agent.start":
				return json.RawMessage(`{"agent":{"pane_id":"w1p","agent":"claude"}}`), nil
			}
			return b.srv.rpc(method, params) // the world's w1p
		}
		if set != nil {
			set(b)
		}
		b.start(t)
		b.waitStatus(t, "idle")
		cs, err := mcpClient(t, h.mcpURL, bearer(h))
		if err != nil {
			t.Fatal(err)
		}
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		type answer struct {
			res *mcp.CallToolResult
			err error
		}
		got := make(chan answer, 1)
		repo := gitRepo(t)
		go func() {
			res, err := cs.CallTool(ctx, &mcp.CallToolParams{Name: "agent_start", Arguments: map[string]any{"name": "w1", "cwd": repo, "task": "do the thing"}})
			got <- answer{res, err}
		}()
		if drive != nil {
			drive(b)
		}
		a := <-got
		if a.err != nil {
			t.Fatal(a.err)
		}
		return b, a.res, a.res.Content[0].(*mcp.TextContent).Text
	}
	left := func(b *hlBridge) bool {
		_, ok := b.srv.leftOpen.Load("w1p")
		return ok
	}
	// failed checks a start whose agent went: an error with its screen (not its shell's, read
	// after it went), its pane left open
	failed := func(t *testing.T, b *hlBridge, res *mcp.CallToolResult, text string) {
		t.Helper()
		if !res.IsError || !strings.HasPrefix(text, "started w1 (pane w1p) in ") || strings.Contains(text, "; delivered") ||
			!strings.Contains(text, "; not delivered to w1: it exited as its first task was sent, so the task isn't done; its pane is left open") ||
			!strings.HasSuffix(text, ":\nthe screen of w1p") {
			t.Errorf("the result: %v %q", res.IsError, text)
		}
		if !left(b) || b.watches() != 0 {
			t.Errorf("left open %v, %d watches", left(b), b.watches())
		}
	}
	t.Run("it exits on it", func(t *testing.T) {
		b, res, text := start(t, func(w *fakeherdr.World, pane string) { w.Exit(pane) }, nil, nil)
		failed(t, b, res, text)
	})
	t.Run("it exits before herdr takes the text", func(t *testing.T) {
		b, res, text := start(t, nil, func(b *hlBridge) { b.world.SetReady("w1p", false) }, func(b *hlBridge) {
			b.waiting(t, "the next try", 250*time.Millisecond)
			b.world.Exit("w1p")
			b.clock.Advance(250 * time.Millisecond)
		})
		failed(t, b, res, text)
	})
	t.Run("it goes as Enter is pressed again", func(t *testing.T) {
		b, res, text := start(t, nil, func(b *hlBridge) {
			h := b.srv.headless["h1"]
			rpc := h.rpc
			h.rpc = func(method string, params map[string]any) (json.RawMessage, error) {
				if method == "agent.send_keys" {
					b.world.Exit("w1p")
					return nil, fmt.Errorf("connection closed")
				}
				return rpc(method, params)
			}
		}, func(b *hlBridge) { b.pass(t, "herdr's stall", 5*time.Second) })
		failed(t, b, res, text)
	})
	t.Run("its pane is closed on it", func(t *testing.T) {
		b, res, text := start(t, func(w *fakeherdr.World, pane string) { w.Remove(pane) }, nil, nil)
		if !res.IsError || !strings.HasSuffix(text, "; not delivered to w1: its pane was closed as its first task was sent. Its screen just before the task was sent:\nthe screen of w1p") || left(b) {
			t.Errorf("the result: %v %q, left open %v", res.IsError, text, left(b))
		}
	})
	t.Run("it takes it up", func(t *testing.T) {
		b, res, text := start(t, finishes, nil, nil)
		if res.IsError || !strings.Contains(text, "; delivered to w1: ") || strings.Contains(text, "screen") || left(b) {
			t.Errorf("the result: %v %q, left open %v", res.IsError, text, left(b))
		}
	})
}

// agent_start with a blank task starts the worker and sends it nothing.
func TestHeadlessStartWithABlankTask(t *testing.T) {
	needsAccounts(t)
	var calls []string
	var mu sync.Mutex
	b := startHeadless(t, t.TempDir(), nil, nil)
	standIn := exec.Command("sleep", "600")
	standIn.Env = []string{"HOME=" + b.home, "PATH=" + os.Getenv("PATH")}
	if err := fakeherdr.StartAgent(standIn); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { standIn.Process.Kill(); standIn.Wait() })
	h := b.srv.headless["h1"]
	h.slowRPC = func(method string, params map[string]any) (json.RawMessage, error) { // herdr for the start
		mu.Lock()
		calls = append(calls, method)
		mu.Unlock()
		switch method {
		case "session.snapshot":
			return json.RawMessage(`{"snapshot":{"workspaces":[],"panes":[]}}`), nil
		case "workspace.create":
			return json.RawMessage(`{"root_pane":{"pane_id":"n1"}}`), nil
		case "agent.start", "agent.get":
			return json.RawMessage(`{"agent":{"pane_id":"n1","agent":"claude"}}`), nil
		case "pane.process_info":
			return json.RawMessage(fmt.Sprintf(`{"process_info":{"shell_pid":1,"foreground_process_group_id":%d}}`, standIn.Process.Pid)), nil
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
	// a purpose too long is refused before anything starts
	res, err := cs.CallTool(ctx, &mcp.CallToolParams{Name: "agent_start", Arguments: map[string]any{"name": "w-x", "cwd": t.TempDir(), "purpose": strings.Repeat("x", 61)}})
	if err != nil || !res.IsError || len(calls) != 0 {
		t.Fatalf("%v %+v %v", err, res, calls)
	}
	// and a task that wouldn't reach it as a message (deskText)
	res, err = cs.CallTool(ctx, &mcp.CallToolParams{Name: "agent_start", Arguments: map[string]any{"name": "w-x", "cwd": t.TempDir(), "outside_repo": "a quick lookup", "task": "!ls"}})
	if err != nil || !res.IsError || !strings.Contains(res.Content[0].(*mcp.TextContent).Text, "shell command") || len(calls) != 0 {
		t.Fatalf("%v %+v %v", err, res, calls)
	}
	// so is a dir outside a git checkout (an organisation's folder above its repositories, say)
	res, err = cs.CallTool(ctx, &mcp.CallToolParams{Name: "agent_start", Arguments: map[string]any{"name": "w-x", "cwd": t.TempDir(), "outside_repo": " "}})
	if err != nil || !res.IsError || !strings.Contains(res.Content[0].(*mcp.TextContent).Text, "is not in a git checkout") || len(calls) != 0 {
		t.Fatalf("%v %+v %v", err, res, calls)
	}
	// and, whatever outside_repo says, one in the plugin's own data (its own Desk's dir; worker.StartOwn has the rest)
	res, err = cs.CallTool(ctx, &mcp.CallToolParams{Name: "agent_start", Arguments: map[string]any{"name": "w-x", "cwd": h.def.Dir, "outside_repo": "a quick lookup"}})
	if err != nil || !res.IsError || !strings.Contains(res.Content[0].(*mcp.TextContent).Text, "is in or above a Claude account's config dir") || len(calls) != 0 {
		t.Fatalf("%v %+v %v", err, res, calls)
	}
	// unless outside_repo says why
	res, err = cs.CallTool(ctx, &mcp.CallToolParams{Name: "agent_start", Arguments: map[string]any{"name": "w-x", "cwd": t.TempDir(), "outside_repo": "a quick lookup", "task": "  \n", "purpose": " ログインを直す "}})
	if err != nil || res.IsError || !strings.Contains(res.Content[0].(*mcp.TextContent).Text, "started w-x") || strings.Contains(res.Content[0].(*mcp.TextContent).Text, "deliver") {
		t.Fatalf("%v %+v", err, res)
	}
	if got := b.srv.purposes.Purposes(); got["n1"] != "ログインを直す" {
		t.Errorf("purposes %v", got)
	}
	mu.Lock()
	defer mu.Unlock()
	if slices.Contains(calls, "agent.prompt") || !slices.Contains(calls, "agent.start") || slices.ContainsFunc(b.fake.Requests(), func(r fakeherdr.Request) bool { return r.Method == "agent.prompt" }) {
		t.Errorf("calls %v", calls)
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if len(h.watches) != 0 {
		t.Errorf("%d watches", len(h.watches))
	}
}

// A tool call is bound to the child it came from: one in flight across a Clear makes no
// watch (its worker gets nothing), and that child's bearer reaches nothing after.
func TestHeadlessCallAcrossAClear(t *testing.T) {
	needsAccounts(t)
	b := startHeadless(t, t.TempDir(), nil, nil)
	h := b.srv.headless["h1"]
	addWorker(t, b, "idle", nil)
	entered, release := make(chan struct{}), make(chan struct{})
	var gate sync.Once
	rpc := h.rpc
	h.rpc = func(method string, params map[string]any) (json.RawMessage, error) {
		if method == "agent.get" && params["target"] == "w1" {
			gate.Do(func() { close(entered); <-release }) // the tool's agent lookup, held
		}
		return rpc(method, params)
	}
	b.start(t)
	b.waitStatus(t, "idle")
	old := bearer(h)
	cs, err := mcpClient(t, h.mcpURL, old)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	result := make(chan *mcp.CallToolResult, 1)
	go func() {
		res, _ := cs.CallTool(ctx, &mcp.CallToolParams{Name: "agent_prompt", Arguments: map[string]any{"name": "w1", "text": "do the thing"}})
		result <- res
	}()
	<-entered
	b.ok(t, "clear", "")
	b.waitStatus(t, "idle")
	close(release)
	res := <-result
	if res == nil || !res.IsError || !strings.Contains(res.Content[0].(*mcp.TextContent).Text, "stopped or cleared") {
		t.Fatalf("the call from before the Clear: %+v", res)
	}
	// a watch is registered before its worker is sent anything, and herdr counts a prompt as it
	// takes it: none of either by the call's answer, none ever
	if watches, prompts := b.watches(), len(b.world.Prompts()); watches != 0 || prompts != 0 {
		t.Errorf("a watch survived the Clear (%d), the worker prompted %d times", watches, prompts)
	}
	if now := bearer(h); now == "" || now == old {
		t.Errorf("the fresh child's bearer: %q", now)
	}
	if _, err := cs.CallTool(ctx, &mcp.CallToolParams{Name: "overview"}); err == nil {
		t.Error("the old child's session still answered")
	}
	if _, err := mcpClient(t, h.mcpURL, old); err == nil {
		t.Error("the old bearer still connects")
	}
}

// A call from a child replaced by an automatic restart registers nothing: its agent_prompt,
// held in its agent lookup across the restart, makes no watch and sends the worker nothing,
// while the watch from before the crash lives on.
func TestHeadlessCallAcrossARestart(t *testing.T) {
	needsAccounts(t)
	b := startHeadless(t, t.TempDir(), nil, func(h *headlessRunner) { h.restartDelays = []time.Duration{100 * time.Millisecond} })
	h := b.srv.headless["h1"]
	w := addWorker(t, b, "idle", func(w *fakeherdr.World, pane string) { w.Set(pane, "working") })
	var armed atomic.Bool
	entered, release := make(chan struct{}), make(chan struct{})
	var gate sync.Once
	rpc := h.rpc
	h.rpc = func(method string, params map[string]any) (json.RawMessage, error) {
		if method == "agent.get" && params["target"] == "w1" && armed.Load() {
			gate.Do(func() { close(entered); <-release }) // the tool's agent lookup, held
		}
		return rpc(method, params)
	}
	b.start(t)
	b.waitStatus(t, "idle")
	cs, err := mcpClient(t, h.mcpURL, bearer(h))
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	call := func() *mcp.CallToolResult {
		res, _ := cs.CallTool(ctx, &mcp.CallToolParams{Name: "agent_prompt", Arguments: map[string]any{"name": "w1", "text": "do the thing"}})
		return res
	}
	first := make(chan *mcp.CallToolResult, 1)
	go func() { first <- call() }()
	waitUntil(t, 10*time.Second, "w1 gets the task", func() bool { return len(w.Prompts()) == 1 && w.Scripts() == 0 })
	b.clock.Advance(deliveryWindow)                // delivered, the worker at it
	if res := <-first; res == nil || res.IsError { // the watch from before: it keeps working
		t.Fatalf("the first prompt: %+v", res)
	}
	h.mu.Lock()
	before := h.watches["w1p"]
	h.mu.Unlock()
	armed.Store(true)
	result := make(chan *mcp.CallToolResult, 1)
	go func() { result <- call() }()
	<-entered
	b.restarted(t)
	close(release)
	res := <-result
	if res == nil || !res.IsError || !strings.Contains(res.Content[0].(*mcp.TextContent).Text, "restarted") {
		t.Fatalf("the call from before the restart: %+v", res)
	}
	// (a watch is registered before its worker is sent anything, and herdr counts a prompt as
	// it takes it: by the call's answer, any would show)
	h.mu.Lock()
	after := h.watches["w1p"]
	h.mu.Unlock()
	if after == nil || after != before || len(w.Prompts()) != 1 {
		t.Errorf("the watch from before replaced (%v), the worker prompted %d times", after != before, len(w.Prompts()))
	}
}

// A yoicks tool's error result whose call never reached the bridge (it failed in Claude Code:
// its MCP session, the bearer, the transport) warns mcp_call; a call the bridge served and
// answered with an error doesn't.
func TestHeadlessMCPCallFailure(t *testing.T) {
	b := runningHeadless(t)
	b.send(t, `call agent_get {"name":"nobody"}`)
	b.waitStatus(t, "done")
	if _, tr, _ := b.do(t, "GET", "/api/panes/hl:h1/transcript", b.token, nil); !strings.Contains(tr, `"isError":true`) {
		t.Fatalf("not an error result: %s", tr)
	}
	if v := b.view(t); hasWarning(v, "mcp_call") {
		t.Fatalf("a served call warned: %+v", v.Headless.Warnings)
	}
	b.send(t, "mcpfail")
	v := b.waitFor(t, "the warning", func(v model.OrchestratorView) bool { return hasWarning(v, "mcp_call") })
	for _, w := range v.Headless.Warnings {
		if w.Kind == "mcp_call" && (w.Message != "overview failed before reaching the bridge (Error calling tool (overview): fake transport failure); Clear to reconnect" ||
			!slices.Equal(w.Actions, []string{"clear"})) {
			t.Errorf("%+v", w)
		}
	}
}
