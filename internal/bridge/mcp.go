package bridge

// The MCP server a headless orchestrator's child talks to (go-sdk, streamable HTTP): its
// tools (the CLI's orchestrator commands, as functions, and the user's to-do list), the permission tool approve
// (AskUserQuestion becomes the Desk's question; anything else is denied unasked), and the
// wake-ups: each worker it prompts is watched through herdr's waits (agent.prompt's
// wait is edge, agent.wait level), and a change to done, idle or blocked comes back to it as a
// `[yoicks] <worker>: <from> → <to>` message.
//
// The listener is its own, on 127.0.0.1:0, opened at the bridge's start. Each
// orchestrator has its own bearer (in its mcp.json, 0600), which picks its server; any other
// request is a 401.

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/y011d4/herdr-yoicks/internal/account"
	"github.com/y011d4/herdr-yoicks/internal/question"
	"github.com/y011d4/herdr-yoicks/internal/transcript"
)

// the tools a headless child may use without asking (approve is the permission tool itself)
var yoicksTools = []string{"overview", "agent_get", "agent_read", "agent_prompt", "agent_start", "worktree_remove", "todo"}

const (
	// how often a held call (approve, keepAlive's) tells the client it waits: under MCP's 60 s
	// call timeout and the 300 s HTTP idle limit
	approveProgress = 20 * time.Second
	askReachWait    = 10 * time.Second // how soon an AskUserQuestion in the stream must reach approve
	// how long a question may be open before a wake-up waiting behind it puts it off (Defer): the
	// user is at it for a moment, or away, where its orchestrator would stand still for hours
	deferAfter = time.Minute
	// herdr refuses a prompt at once; one it submitted (the text, then Enter 300 ms on) answers
	// agent_prompt_stalled when the agent shows no working or blocked within 5 s: only past
	// that is it known taken up
	deliveryWindow = 7 * time.Second
	// how much of a screen a failed start tells (screenTail): a startup dialog and its options
	screenTailLines, screenTailCols = 15, 200
	// the screen's bottom ghostFree reads in ANSI: Claude Code's input line and, under it, its
	// status lines (4-6 of them seen)
	ghostReadLines = 20
	wakeCoalesce   = 3 * time.Second
	// how long the end of a turn a worker took up on its own must hold before it is told
	resumeQuiet = 10 * time.Second
	// how often a worker after its end is looked at again (a turn may end between a look and
	// the wait after it)
	resumeRecheck = time.Minute
)

// ── the listener ─────────────────────────────────────────────────────────────

type mcpHost struct {
	srv     *http.Server
	runners []*headlessRunner
	servers map[*headlessRunner]*mcp.Server
}

// startMCPHost opens the listener and gives each runner its URL and server. The bearer is
// per child: each start issues a new one, and Stop or Clear revoke it, so a child from
// before reaches nothing.
func startMCPHost(runners map[string]*headlessRunner) (*mcpHost, error) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	h := &mcpHost{servers: map[*headlessRunner]*mcp.Server{}}
	url := "http://" + ln.Addr().String() + "/mcp"
	for _, r := range runners {
		r.mcpURL = url
		h.runners = append(h.runners, r)
		h.servers[r] = r.mcpServer()
	}
	inner := mcp.NewStreamableHTTPHandler(h.serverFor, nil)
	h.srv = &http.Server{ReadHeaderTimeout: 10 * time.Second, Handler: http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if h.serverFor(req) == nil {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		inner.ServeHTTP(w, req)
	})}
	go h.srv.Serve(ln)
	return h, nil
}

// serverFor is the server of the runner whose current child's bearer the request carries
// (nil: none).
func (h *mcpHost) serverFor(req *http.Request) *mcp.Server {
	var found *mcp.Server
	for _, r := range h.runners {
		if _, ok := r.caller(req.Header); ok {
			found = h.servers[r]
		}
	}
	return found
}

// caller is whether header carries its current child's bearer, and that child's epoch (a
// call binds to it on arrival: the child replaced since, a watch or question of the call's
// registers nothing).
func (r *headlessRunner) caller(header http.Header) (epoch int, ok bool) {
	got, has := strings.CutPrefix(header.Get("Authorization"), "Bearer ")
	r.mu.Lock()
	defer r.mu.Unlock()
	ok = has && r.mcpBearer != "" && subtle.ConstantTimeCompare([]byte(got), []byte(r.mcpBearer)) == 1
	return r.epoch, ok
}

// newBearer is a fresh bearer.
func newBearer() string {
	b := make([]byte, 16)
	rand.Read(b)
	return hex.EncodeToString(b)
}

func (h *mcpHost) Close() { h.srv.Close() }

// mcpConfig is a child's --mcp-config: the bridge's server, with that child's bearer.
func (r *headlessRunner) mcpConfig(bearer string) []byte {
	b, _ := json.Marshal(map[string]any{"mcpServers": map[string]any{"yoicks": map[string]any{
		"type": "http", "url": r.mcpURL, "headers": map[string]string{"Authorization": "Bearer " + bearer}}}})
	return b
}

// ── the tools ────────────────────────────────────────────────────────────────

type nameIn struct {
	Name string `json:"name" jsonschema:"the agent's name (or pane id)"`
}

type readIn struct {
	Name   string `json:"name" jsonschema:"the agent's name (or pane id)"`
	Source string `json:"source,omitempty" jsonschema:"recent (the default), recent_unwrapped, visible or detection"`
	Lines  int    `json:"lines,omitempty" jsonschema:"how many lines (recent: from the bottom)"`
}

type promptIn struct {
	Name    string `json:"name" jsonschema:"the agent's name (or pane id)"`
	Text    string `json:"text" jsonschema:"what to send it (/exit ends it)"`
	Purpose string `json:"purpose,omitempty" jsonschema:"only when this hands it different work: its new purpose (as agent_start's); left out, it keeps the one it has"`
}

type startIn struct {
	Name     string `json:"name" jsonschema:"the new worker's name: a short english description (fix-login-redirect)"`
	Purpose  string `json:"purpose,omitempty" jsonschema:"what it is for, in the user's language: one short line (at most 60 characters) the user's agents list shows over its name"`
	Cwd      string `json:"cwd" jsonschema:"the repository its work is in (its checkout): refused outside a git checkout unless outside_repo says why"`
	Profile  string `json:"profile,omitempty" jsonschema:"a launch profile (default claude)"`
	Worktree string `json:"worktree,omitempty" jsonschema:"a branch: start it in a new worktree of the repository at cwd"`
	Base     string `json:"base,omitempty" jsonschema:"the worktree's base (e.g. origin/main)"`
	Task     string `json:"task,omitempty" jsonschema:"its first task, sent as agent_prompt does"`
	Outside  string `json:"outside_repo,omitempty" jsonschema:"only for work tied to no repository (a quick lookup, say): why, which lets cwd be outside a git checkout"`
}

type removeIn struct {
	Path string `json:"path" jsonschema:"the worktree's checkout path"`
}

type todoIn struct {
	Add  []todoAdd  `json:"add,omitempty" jsonschema:"items to add"`
	Edit []todoEdit `json:"edit,omitempty" jsonschema:"items to reword, note or put off, or, come due, to confirm as they are (the id alone)"`
	Done []string   `json:"done,omitempty" jsonschema:"the ids of items that are done"`
	// the call's tool_use id (Claude Code's _meta), each added item's source: never the orchestrator's to set
	Source string `json:"-"`
}

type approveIn struct {
	ToolName  string         `json:"tool_name"`
	Input     map[string]any `json:"input"`
	ToolUseID string         `json:"tool_use_id"`
}

func textResult(text string, isErr bool) *mcp.CallToolResult {
	return &mcp.CallToolResult{Content: []mcp.Content{&mcp.TextContent{Text: text}}, IsError: isErr}
}

func errResult(err error) (*mcp.CallToolResult, any, error) {
	return textResult(err.Error(), true), nil, nil
}

// account is the Claude account its child runs under (its env's, never direnv's).
func (r *headlessRunner) account() string {
	return account.ForConfigDir(r.def.Env["CLAUDE_CONFIG_DIR"], "")
}

type epochKey struct{}

// boundCalls binds each tool call to its caller: one from a child that is no longer the
// current one (a start, Stop or Clear revoked its bearer) is refused before its tool runs;
// the others carry their child's epoch (epochOf), which what they register must still
// match (watch, ask).
func (r *headlessRunner) boundCalls(next mcp.MethodHandler) mcp.MethodHandler {
	return func(ctx context.Context, method string, req mcp.Request) (mcp.Result, error) {
		if method != "tools/call" {
			return next(ctx, method, req)
		}
		// Claude Code names the tool_use each call is for: the stream's result for
		// one never named here failed before reaching the bridge (onLine's mcp_call)
		if p, ok := req.GetParams().(*mcp.CallToolParamsRaw); ok && p.Name != "approve" {
			if id, _ := p.Meta["claudecode/toolUseId"].(string); id != "" {
				r.mu.Lock()
				r.served[id] = true
				r.mu.Unlock()
			}
		}
		epoch, ok := 0, false
		if extra := req.GetExtra(); extra != nil {
			epoch, ok = r.caller(extra.Header)
		}
		if !ok {
			return textResult("this orchestrator's session has ended (restarted, stopped or cleared)", true), nil
		}
		return next(context.WithValue(ctx, epochKey{}, epoch), method, req)
	}
}

func epochOf(ctx context.Context) int { epoch, _ := ctx.Value(epochKey{}).(int); return epoch }

func (r *headlessRunner) mcpServer() *mcp.Server {
	s := mcp.NewServer(&mcp.Implementation{Name: "yoicks", Version: Version}, nil)
	s.AddReceivingMiddleware(r.boundCalls)
	mcp.AddTool(s, &mcp.Tool{Name: "approve", Description: "Permission prompt handler (yoicks: AskUserQuestion goes to the user's Desk)."}, r.approve)
	if !r.tools {
		return s
	}
	mcp.AddTool(s, &mcp.Tool{Name: "overview", Description: "A read-only summary of the other agents of your Claude account: where each runs, its status, its last request and reply, its current tool call."},
		func(ctx context.Context, req *mcp.CallToolRequest, _ struct{}) (*mcp.CallToolResult, any, error) {
			r.log("tool overview")
			text, err := overviewText(r.rpc, r.account(), "", nowMs())
			if err != nil {
				return errResult(err)
			}
			return textResult(text, false), nil, nil
		})
	mcp.AddTool(s, &mcp.Tool{Name: "agent_get", Description: "herdr's agent.get of one of your account's agents: its status, cwd and more."},
		func(ctx context.Context, req *mcp.CallToolRequest, in nameIn) (*mcp.CallToolResult, any, error) {
			r.log("tool agent_get %s", in.Name)
			pane, err := ownAgentPane(r.rpc, in.Name, r.account())
			if err != nil {
				return errResult(err)
			}
			raw, err := r.rpc("agent.get", map[string]any{"target": pane})
			if err != nil {
				return errResult(err)
			}
			return textResult(string(raw), false), nil, nil
		})
	mcp.AddTool(s, &mcp.Tool{Name: "agent_read", Description: "Read one of your account's agents' screen or recent output."},
		func(ctx context.Context, req *mcp.CallToolRequest, in readIn) (*mcp.CallToolResult, any, error) {
			r.log("tool agent_read %s", in.Name)
			source := firstNonEmpty(in.Source, "recent")
			if !slices.Contains(readSources, source) { // herdr drops the connection on a bad enum
				return textResult("invalid source: "+source, true), nil, nil
			}
			pane, err := ownAgentPane(r.rpc, in.Name, r.account())
			if err != nil {
				return errResult(err)
			}
			params := map[string]any{"target": pane, "source": source}
			if in.Lines > 0 {
				params["lines"] = in.Lines
			}
			raw, err := r.rpc("agent.read", params)
			if err != nil {
				return errResult(err)
			}
			text, _ := paneReadText(raw).(string)
			return textResult(ghostFree(r.rpc, pane, text), false), nil, nil
		})
	mcp.AddTool(s, &mcp.Tool{Name: "agent_prompt", Description: "Send one of your account's agents a message (a task, a follow-up, /exit). Don't wait for it: a [yoicks] message wakes you when it finishes or stops for an answer. " +
		"Handing a worker different work, give its new purpose too."},
		func(ctx context.Context, req *mcp.CallToolRequest, in promptIn) (*mcp.CallToolResult, any, error) {
			r.log("tool agent_prompt %s", in.Name)
			defer r.keepAlive(ctx, req, "delivering")()
			purpose, err := checkPurpose(in.Purpose)
			if err != nil {
				return errResult(err)
			}
			if strings.TrimSpace(in.Text) == "" {
				res, _, _ := r.prompt("", in.Name, in.Text, epochOf(ctx), nil) // its error, before any herdr call
				return res, nil, nil
			}
			pane, err := ownAgentPane(r.rpc, in.Name, r.account())
			if err != nil {
				return errResult(err)
			}
			res, delivered, _ := r.prompt(pane, in.Name, in.Text, epochOf(ctx), nil)
			if delivered && purpose != "" { // a task not taken leaves the work it has
				r.purposes.Set(pane, purpose, nowMs())
			}
			return res, nil, nil
		})
	mcp.AddTool(s, &mcp.Tool{Name: "agent_start", Description: "Start a worker from a launch profile in a directory of your account (a new tab where a workspace is already at it, else a new workspace), or in a new worktree of the repository there; optionally send it its first task. " +
		"Give it a purpose: the user's agents list shows it over the worker's name."},
		func(ctx context.Context, req *mcp.CallToolRequest, in startIn) (*mcp.CallToolResult, any, error) {
			r.log("tool agent_start %s", in.Name)
			defer r.keepAlive(ctx, req, "starting")()
			purpose, err := checkPurpose(in.Purpose)
			if err != nil {
				return errResult(err)
			}
			opt := map[string]string{"cwd": in.Cwd}
			for k, v := range map[string]string{"profile": in.Profile, "worktree": in.Worktree, "base": in.Base, "outside-repo": in.Outside} {
				if v != "" {
					opt[k] = v
				}
			}
			if in.Name == "" || in.Cwd == "" || in.Base != "" && in.Worktree == "" {
				return textResult("name and cwd are needed (base only with worktree)", true), nil, nil
			}
			pane, started, err := startOwnAgent(r.slowRPC, func() map[string]LaunchProfile { return r.profiles }, r.account(), r.def.Env["CODEX_HOME"], in.Name, opt)
			if err != nil {
				return errResult(err)
			}
			task, _, _ := strings.Cut(strings.TrimSpace(in.Task), "\n")
			what, _ := truncateUnits(firstNonEmpty(purpose, oneLine(task)), 200)
			r.activity.Add(r.def.Name, ActivityEvent{Kind: "worker_started", Text: what, Agent: new(in.Name), ToolUse: toolUseOf(req)})
			first := strings.TrimSpace(in.Task) != ""
			if first {
				// An agent that ends on its first task (a startup dialog herdr knows no rule for took
				// its Enter, say) is a failed start: told with the screen the task went into, and its
				// pane, where it said why, isn't closed as a finished worker's. Left open from here,
				// before anything else, as the bridge may see its end before herdr answers the prompt.
				// ponytail: a pane left open stays in the set until the bridge restarts (one id a
				// failed start), so an agent started again in it by hand isn't closed at its end either
				r.leftOpen.Store(pane, true)
			}
			r.purposes.Set(pane, purpose, nowMs()) // none: a reused pane's old one goes too
			if !first {
				return textResult(started, false), nil, nil
			}
			screen := ""
			res, delivered, gone := r.prompt(pane, in.Name, in.Task, epochOf(ctx), func() {
				if s := screenTail(r.rpc, pane); s != "" {
					screen = s
				}
			})
			if !delivered && !gone { // an error that doesn't say (takeUp's, a refusal): is it still there?
				_, err := r.rpc("agent.get", map[string]any{"target": pane})
				gone = agentGone(err)
			}
			if gone {
				why := "it exited as its first task was sent, so the task isn't done; its pane is left open for the user to see why"
				if _, err := r.rpc("pane.get", map[string]any{"pane_id": pane}); herdrCode(err) == "pane_not_found" {
					why, gone = "its pane was closed as its first task was sent", false // (by the user): nothing to leave open
				}
				if screen != "" {
					why += ". Its screen just before the task was sent:\n" + screen
				}
				res = textResult("not delivered to "+in.Name+": "+why, true)
			}
			if !gone {
				r.leftOpen.Delete(pane)
			}
			res.Content[0].(*mcp.TextContent).Text = started + "; " + res.Content[0].(*mcp.TextContent).Text
			return res, nil, nil
		})
	mcp.AddTool(s, &mcp.Tool{Name: "worktree_remove", Description: "Remove a finished worker's worktree and its merged branch (only with no agent left in it and nothing uncommitted)."},
		func(ctx context.Context, req *mcp.CallToolRequest, in removeIn) (*mcp.CallToolResult, any, error) {
			r.log("tool worktree_remove %s", in.Path)
			removed, err := removeOwnWorktree(r.rpc, r.slowRPC, r.account(), in.Path)
			if err != nil {
				return errResult(err)
			}
			dir, _ := filepath.Abs(in.Path)
			ev := ActivityEvent{Kind: "worktree_removed", Text: dir, ToolUse: toolUseOf(req)}
			r.unwatch(func(w *hlWatch) bool {
				in := w.Cwd == dir || strings.HasPrefix(w.Cwd, dir+"/")
				if in && ev.Agent == nil {
					ev.Agent = new(w.Name)
				}
				return in
			})
			r.activity.Add(r.def.Name, ev)
			return textResult(removed, false), nil, nil
		})
	mcp.AddTool(s, &mcp.Tool{Name: "todo", Description: "The user's to-do list, shown on their Desk: what only the user can do and nothing else shows them " +
		"(merge a PR, a decision outside this chat, a step on the PC, a login, a cleanup later on). Add items (each with a note on why, so the user recalls it), edit them (a new text or note, a later due), mark items done by id, " +
		"or call it with nothing to read the list; it returns the list. An item come due wakes you first ([yoicks] to-do due): check it is still current, " +
		"then edit it (its id alone if it is as it should be, a new text if not, a later due if it is for later) or mark it done; the user is reminded of it as it then reads. " +
		"A worker waiting for an approval and your own question, open or deferred, show on their own: never add those; " +
		"a decision the user owes that no pending question shows (one you asked in plain text, say) goes on. " +
		"A PR's item is for merging it now: mark it done while the PR isn't ready to merge (changes asked, a rebase, a fix, CI failing, another PR first) " +
		"and add it again, with its url, once it is. An item the user dismissed ([yoicks] to-do dismissed by the user) wasn't done and isn't needed: " +
		"take no step from it (a PR's item dismissed isn't a merge), and don't add it again unless the user asks."},
		func(ctx context.Context, req *mcp.CallToolRequest, in todoIn) (*mcp.CallToolResult, any, error) {
			r.log("tool todo +%d ~%d -%d", len(in.Add), len(in.Edit), len(in.Done))
			in.Source, _ = req.Params.Meta["claudecode/toolUseId"].(string)
			items, gone, err := r.todos.Apply(r.def.Name, in, nowMs())
			if err != nil {
				return errResult(err)
			}
			return textResult(todoText(items, gone, r.todos.loc), false), nil, nil
		})
	return s
}

// ── approve: the questions ───────────────────────────────────────────────────

// hlPending is a question waiting for the user (AskUserQuestion), answered once.
type hlPending struct {
	id        string
	toolUse   string // its AskUserQuestion's tool_use id
	questions []AskQuestion
	input     map[string]any
	at        time.Time           // when it was asked (the runner's clock)
	reply     chan map[string]any // the permission decision (buffered: the asker may be gone)
}

// approve is the child's --permission-prompt-tool: AskUserQuestion waits for the Desk's
// answer, held open with progress notifications; anything else is denied unasked.
func (r *headlessRunner) approve(ctx context.Context, req *mcp.CallToolRequest, in approveIn) (*mcp.CallToolResult, any, error) {
	if in.ToolName != "AskUserQuestion" {
		r.log("approve %s: denied", in.ToolName)
		return textResult(`{"behavior":"deny","message":"yoicks allows no tool but its own"}`, false), nil, nil
	}
	if r.approveHook != nil {
		r.approveHook()
	}
	p := r.ask(in.Input, in.ToolUseID, epochOf(ctx))
	if p == nil {
		return textResult(`{"behavior":"deny","message":"this orchestrator's session has ended"}`, false), nil, nil
	}
	defer r.dropQuestion(p)
	for n := 1.0; ; n++ {
		select {
		case res := <-p.reply:
			if r.approveHook != nil {
				r.approveHook()
			}
			b, _ := json.Marshal(res)
			return textResult(string(b), false), nil, nil
		case <-ctx.Done(): // the call was cancelled (an interrupt) or its session ended
			return nil, nil, ctx.Err()
		case <-r.clock.After(approveProgress):
			if token := req.Params.GetProgressToken(); token != nil {
				req.Session.NotifyProgress(ctx, &mcp.ProgressNotificationParams{ProgressToken: token, Progress: n, Message: "waiting for the user"})
			}
		}
	}
}

// keepAlive tells the client every approveProgress that a call still works, as approve does,
// until the returned stop: a start (up to 30 s for the agent, 30 s for it to be ready) and a
// delivery (herdr's 5 s, then Enter again for up to 20 s) can outlast MCP's 60 s.
func (r *headlessRunner) keepAlive(ctx context.Context, req *mcp.CallToolRequest, what string) (stop func()) {
	token := req.Params.GetProgressToken()
	if token == nil {
		return func() {}
	}
	done := make(chan struct{})
	go func() {
		for n := 1.0; ; n++ {
			select {
			case <-done:
				return
			case <-ctx.Done():
				return
			case <-r.clock.After(approveProgress):
				req.Session.NotifyProgress(ctx, &mcp.ProgressNotificationParams{ProgressToken: token, Progress: n, Message: what})
			}
		}
	}()
	return func() { close(done) }
}

// ask makes input (AskUserQuestion's, tool use toolUseID) the pending question: it is blocked
// until answered. The same step notes that it reached the permission route (see watchAsk), so
// no one sees it pending and still on its way. nil, the pending one untouched: the asking
// child (epoch) has been replaced since.
func (r *headlessRunner) ask(input map[string]any, toolUseID string, epoch int) *hlPending {
	b, _ := json.Marshal(input)
	p := &hlPending{id: newUUID()[:8], toolUse: toolUseID, questions: transcript.AskQuestions(string(b)), input: input, at: r.clock.Now(), reply: make(chan map[string]any, 1)}
	r.mu.Lock()
	if r.epoch != epoch {
		r.mu.Unlock()
		return nil
	}
	if old := r.pending; old != nil {
		old.reply <- map[string]any{"behavior": "deny", "message": "another question came"}
	}
	r.pending = p
	r.asks[toolUseID] = true
	from := r.model.Status
	r.model.Status = "blocked"
	r.mu.Unlock()
	r.activity.Add(r.def.Name, ActivityEvent{Kind: "question_asked", Text: askedText(p.questions), ToolUse: strp(toolUseID)})
	r.log("question %s pending", p.id)
	r.statusChanged(from, "blocked")
	r.onChange()
	return p
}

// dropQuestion clears p when it is still the pending one (its call ended unanswered).
func (r *headlessRunner) dropQuestion(p *hlPending) {
	r.mu.Lock()
	dropped := r.pending == p
	if dropped {
		r.pending = nil
		if r.model.Status == "blocked" {
			r.model.Status = "working"
		}
	}
	r.mu.Unlock()
	if dropped {
		r.onChange()
	}
}

var errStaleQuestion = &LifecycleError{Status: 409, Code: "stale_question", Message: "that question isn't the one pending"}

// Answer answers the pending question id: answers (question → label(s), a multiSelect's
// joined by ", ") allows it, deny refuses it with that message. Answers to one put off go as a
// message (answerDeferred). A stale id is a 409.
func (r *headlessRunner) Answer(id string, answers map[string]any, deny string) error {
	r.mu.Lock()
	p := r.pending
	if p == nil || p.id != id {
		r.mu.Unlock()
		if answers != nil {
			return r.answerDeferred(id, answers)
		}
		return errStaleQuestion
	}
	r.pending = nil
	r.model.Status = "working"
	r.mu.Unlock()
	if answers == nil {
		p.reply <- map[string]any{"behavior": "deny", "message": deny}
	} else {
		in := map[string]any{}
		for k, v := range p.input {
			in[k] = v
		}
		in["answers"] = answers
		p.reply <- map[string]any{"behavior": "allow", "updatedInput": in}
		r.undefer(p.questions)
		r.activity.Add(r.def.Name, ActivityEvent{Kind: "question_answered", Text: askedText(p.questions), Detail: strp(answersText(p.questions, answers)), ToolUse: strp(p.toolUse)})
	}
	r.log("question %s answered", id)
	r.onChange()
	return nil
}

// Chat refuses the pending question id as Claude Code's "Chat about this" does, with its message:
// the questions and the answers given so far (answers: maybe some, maybe none), so the model asks
// what the user would like to clarify. A stale id is a 409.
func (r *headlessRunner) Chat(id string, answers map[string]any) error {
	var questions []AskQuestion
	r.mu.Lock()
	if p := r.pending; p != nil && p.id == id {
		questions = p.questions
	}
	r.mu.Unlock()
	return r.Answer(id, nil, clarify(questions, answers))
}

// clarify is Claude Code 2.1.322's "Chat about this" refusal, word for word (its TUI's).
func clarify(questions []AskQuestion, answers map[string]any) string {
	var b strings.Builder
	b.WriteString("The user wants to clarify these questions.\n" +
		"    This means they may have additional information, context or questions for you.\n" +
		"    Take their response into account and then reformulate the questions if appropriate.\n" +
		"    Start by asking them what they would like to clarify.\n" +
		"    Questions asked:")
	for _, q := range questions {
		b.WriteString("\n- \"" + q.Question + "\"\n")
		if a, _ := answers[q.Question].(string); a != "" {
			b.WriteString("  Answer: " + a)
		} else {
			b.WriteString("  (No answer provided)")
		}
	}
	return b.String()
}

// ── questions put off ────────────────────────────────────────────────────────

// deferredMessage is what a question put off answers its AskUserQuestion with (a refusal, as far
// as Claude Code goes). It says by itself what to do: rules.md says the same, but this is what its
// orchestrator reads at that point of a long session. The web tells such a result by its first
// words (transcript.ts).
const deferredMessage = "This question is deferred: the user hasn't answered it yet (they put it off, or news for you waited behind it). " +
	"It is neither an answer nor a refusal. yoicks keeps the question on their Desk, and their answer will come later as a message starting with `> Question:`. " +
	"Until then don't ask it again, don't assume an answer and don't wait for it: go on with whatever doesn't depend on it, " +
	"tell the user in one line what waits on their answer, and end your turn."

// undefer drops the ones put off that ask exactly questions (wording and options): asked again
// against its rules and answered this time, that decision is made. Only then: asked again and
// interrupted, the one kept stays; put off once more, one is kept (deferLocked).
func (r *headlessRunner) undefer(questions []AskQuestion) {
	r.mu.Lock()
	defer r.mu.Unlock()
	n := len(r.deferred)
	r.deferred = slices.DeleteFunc(r.deferred, func(d HeadlessPending) bool { return reflect.DeepEqual(d.Questions, questions) })
	if len(r.deferred) != n {
		r.persist()
	}
}

// Defer puts the pending question id off (the Desk's Answer later): its turn goes on without the
// answer, and the question stays on the Desk (deferred) to be answered when the user will. One
// put off already (by a wake-up, as the user reached for it) is as asked. A stale id is a 409.
func (r *headlessRunner) Defer(id string) error {
	r.mu.Lock()
	p := r.pending
	if p == nil || p.id != id {
		done := slices.ContainsFunc(r.deferred, func(d HeadlessPending) bool { return d.ID == id })
		r.mu.Unlock()
		if done {
			return nil
		}
		return errStaleQuestion
	}
	r.deferLocked(p)
	r.mu.Unlock()
	r.log("question %s deferred", id)
	r.onChange()
	return nil
}

// deferLocked puts the pending question p off; r.mu held, the caller tells the change.
func (r *headlessRunner) deferLocked(p *hlPending) {
	r.pending = nil
	r.model.Status = "working"
	// (asked again against its rules, and put off again: kept once, as this one, whose panel is the one open)
	r.deferred = append(slices.DeleteFunc(r.deferred, func(d HeadlessPending) bool { return reflect.DeepEqual(d.Questions, p.questions) }),
		HeadlessPending{ID: p.id, Questions: p.questions})
	r.persist()
	r.activity.Add(r.def.Name, ActivityEvent{Kind: "question_deferred", Text: askedText(p.questions), ToolUse: strp(p.toolUse)})
	p.reply <- map[string]any{"behavior": "deny", "message": deferredMessage}
}

// answerDeferred answers question id, put off earlier: its turn is long over, so the answers go
// as the user's message, each under its question quoted (deferredAnswer), refused as a send is
// (no child; another question open or on its way, which Claude Code would hold it behind,
// unseen). The question stays, shown and saved, until that message is written (a bridge ending
// mid-write shows it again, never loses it), and is written to the child it was asked from: a
// second answer or a dismissal meanwhile is a 409, and a Clear meanwhile gets neither the message
// nor the question back.
func (r *headlessRunner) answerDeferred(id string, answers map[string]any) error {
	is := func(d HeadlessPending) bool { return d.ID == id }
	r.mu.Lock()
	i := slices.IndexFunc(r.deferred, is)
	if i < 0 || r.answering[id] {
		r.mu.Unlock()
		return errStaleQuestion
	}
	text := deferredAnswer(r.deferred[i].Questions, answers)
	asked := r.deferred[i].Questions
	c, err := r.running()
	switch {
	case text == "":
		err = &LifecycleError{Status: 400, Code: "invalid_params", Message: "answers names none of its questions"}
	case err == nil && r.asking(""):
		err = errQuestionPending
	}
	if err != nil {
		r.mu.Unlock()
		return err
	}
	sid := r.sessionID
	r.answering[id] = true
	r.mu.Unlock()
	err = r.writeTo(c, text, &SentMessage{Text: text}) // the user's message, as a send's: an interrupt gives it back
	r.mu.Lock()
	delete(r.answering, id)
	if err == nil && r.sessionID == sid {
		r.deferred = slices.DeleteFunc(r.deferred, is)
		r.persist()
	}
	r.mu.Unlock()
	if err == nil {
		r.log("deferred question %s answered", id)
		r.activity.Add(r.def.Name, ActivityEvent{Kind: "question_answered", Text: askedText(asked), Detail: strp(answersText(asked, answers))})
		r.onChange()
	}
	return err
}

// deferredAnswer is the message a deferred question's answers go as: each question on one line
// as a Markdown quote (as the web's replies quote what they are about), its answer under it.
func deferredAnswer(questions []AskQuestion, answers map[string]any) string {
	var blocks []string
	for _, q := range questions {
		if a, _ := answers[q.Question].(string); jsTrim(a) != "" {
			blocks = append(blocks, "> Question: "+strings.Join(strings.Fields(q.Question), " ")+"\n\n"+a)
		}
	}
	return strings.Join(blocks, "\n\n")
}

// Dismiss drops question id, put off earlier, unanswered (the user told it another way, or it no
// longer matters), and tells its orchestrator, which would keep waiting for the answer: at once,
// or once it is back (as a worker's wake-ups; a Stop before that drops them all, this one too). A
// stale id is a 409.
func (r *headlessRunner) Dismiss(id string) error {
	r.mu.Lock()
	i := slices.IndexFunc(r.deferred, func(d HeadlessPending) bool { return d.ID == id })
	if i < 0 || r.answering[id] { // (being answered: no "no answer will come" after it)
		r.mu.Unlock()
		return errStaleQuestion
	}
	var asked []string
	for _, q := range r.deferred[i].Questions {
		asked = append(asked, strings.Join(strings.Fields(q.Question), " "))
	}
	r.deferred = slices.Delete(r.deferred, i, i+1)
	r.wakes = append(r.wakes, "[yoicks] deferred question dismissed by the user, no answer will come: "+strings.Join(asked, " / "))
	r.activity.Add(r.def.Name, ActivityEvent{Kind: "question_dismissed", Text: strings.Join(asked, " / ")})
	r.scheduleWakes()
	r.persist() // gone and its notice queued, in one save
	r.mu.Unlock()
	r.log("deferred question %s dismissed", id)
	r.onChange()
	return nil
}

// watchAsk: an AskUserQuestion in the stream must reach approve within askReachWait, else
// the Desk would never show it.
func (r *headlessRunner) watchAsk(toolUseID string) {
	r.mu.Lock()
	if _, seen := r.asks[toolUseID]; !seen {
		r.asks[toolUseID] = false
	}
	r.mu.Unlock()
	r.clock.AfterFunc(askReachWait, func() {
		defer r.recoverAt("the question check")
		r.mu.Lock()
		alert := func() {}
		if !r.asks[toolUseID] && r.child != nil {
			alert = r.warn("question_route", "a question (AskUserQuestion) never reached the Desk: interrupt and ask again")
		}
		delete(r.asks, toolUseID)
		r.mu.Unlock()
		alert()
		r.onChange()
	})
}

// ── wake-ups ─────────────────────────────────────────────────────────────────

var (
	untilSettled = []string{"done", "idle", "blocked"}
	untilMoved   = []string{"working", "idle", "done"} // after blocked
	untilResumed = []string{"working", "blocked"}      // after its end (done → idle is only a look at its pane)
)

// hlWatch is a worker the orchestrator waits on (saved with its state, re-armed at start).
type hlWatch struct {
	Pane    string `json:"pane"`
	Name    string `json:"name"`
	Cwd     string `json:"cwd"`
	Status  string `json:"status"`           // the last one told (or seen at the send)
	Seq     int64  `json:"seq"`              // its state_change_seq then
	Startup bool   `json:"startup"`          // blocked at its start, its task not sent: wake when it's ready
	Unsent  bool   `json:"unsent,omitempty"` // followed on after that question with the task still unsent: its end says so
	cancel  context.CancelFunc
	seen    bool // its pane was in a state (a new worker's may not be yet)
	held    bool // quiet holds an end of a turn of its own: gone meanwhile, it ended after that end (r.mu)
	sent    bool // its text told delivered, its first status not told yet: gone meanwhile, it was in its turn (r.mu)
}

// agentState is agent.get/agent.wait's agent: status, state_change_seq, cwd.
func agentState(raw json.RawMessage) (status string, seq int64, cwd string) {
	a := agentFromResult(raw)
	status, _ = a["agent_status"].(string)
	cwd, _ = a["cwd"].(string)
	return status, int64(num(a["state_change_seq"])), cwd
}

// prompt sends a worker text and watches it: delivered once it works on it (the result says so,
// and delivered is true), not delivered (herdr's answer, or it never started on it), or not
// sent because it waits on a question in its pane (herdr refuses a prompt then: agent_not_ready
// while a startup question holds it, agent_blocked at a dialog, the folder-trust one included),
// with a wake-up once it is ready. epoch is the
// calling child's: that child replaced since, no watch is made. before (nil: nothing) runs
// ahead of each try at the send; gone is whether the agent wasn't there any more when it ended
// (it ended on the text, or before herdr took it).
func (r *headlessRunner) prompt(pane, name, text string, epoch int, before func()) (res *mcp.CallToolResult, delivered, gone bool) {
	if strings.TrimSpace(text) == "" { // nothing to send: no watch to wait on
		return textResult("text must be non-empty", true), false, false
	}
	deadline := r.clock.Now().Add(agentReadyTimeout)
	for {
		raw, err := r.rpc("agent.get", map[string]any{"target": pane})
		if err != nil {
			return textResult("not delivered to "+name+": "+err.Error(), true), false, agentGone(err)
		}
		if before != nil { // the agent is there: what it shows is what the text goes into
			before()
		}
		status, seq, cwd := agentState(raw)
		w := &hlWatch{Pane: pane, Name: name, Cwd: cwd, Status: status, Seq: seq}
		first := make(chan error, 1)
		if !r.watch(w, text, first, epoch) {
			return textResult("not delivered to "+name+": the orchestrator was restarted, stopped or cleared", true), false, false
		}
		err = <-first
		if err == nil {
			return textResult("delivered to "+name+": you are woken when it finishes or stops for an answer", false), true, false
		}
		r.unwatch(func(o *hlWatch) bool { return o == w })
		if err == errEnded { // as /exit asks: no wake-up follows
			return textResult("delivered to "+name+": it is no longer running (it ended on it, or its pane closed)", false), true, true
		}
		if code := herdrCode(err); code != "agent_not_ready" && code != "agent_blocked" || !r.clock.Now().Before(deadline) {
			return textResult("not delivered to "+name+": "+err.Error(), true), false, agentGone(err)
		}
		if raw, err := r.rpc("agent.get", map[string]any{"target": pane}); err == nil {
			if status, seq, cwd := agentState(raw); status == "blocked" {
				r.watch(&hlWatch{Pane: pane, Name: name, Cwd: cwd, Status: status, Seq: seq, Startup: true}, "", nil, epoch)
				return textResult("task not sent: "+name+" waits on a question in its pane (folder trust, a permission) that the user answers there; you are woken when it is ready", false), false, false
			}
		}
		<-r.clock.After(250 * time.Millisecond)
	}
}

// ghostFree is text, a read of pane's screen, without Claude Code's greyed prompt suggestion
// (question.DropPromptGhost), which only an ANSI read of the screen's bottom shows: one more small read,
// only where text has an input line's ❯. text as is when that read fails.
func ghostFree(rpc Rpc, pane, text string) string {
	if !strings.Contains(text, "❯") {
		return text
	}
	raw, err := rpc("pane.read", map[string]any{"pane_id": pane, "source": "recent", "lines": ghostReadLines, "format": "ansi"})
	if err != nil {
		return text
	}
	ansi, _ := paneReadText(raw).(string)
	return question.DropPromptGhost(text, ansi)
}

// screenTail is the end of pane's screen as text (herdr's detection read: its bottom, whatever
// the scroll), without its blank lines; "" when it can't be read.
func screenTail(rpc Rpc, pane string) string {
	raw, err := rpc("pane.read", map[string]any{"pane_id": pane, "source": "detection", "format": "text"})
	if err != nil {
		return ""
	}
	var res struct {
		Read struct {
			Text string `json:"text"`
		} `json:"read"`
	}
	json.Unmarshal(raw, &res)
	var lines []string
	for _, l := range strings.Split(ghostFree(rpc, pane, res.Read.Text), "\n") {
		if l = clip(l, screenTailCols); l != "" {
			lines = append(lines, l)
		}
	}
	return strings.Join(lines[max(0, len(lines)-screenTailLines):], "\n")
}

// watch starts w's goroutine (text: first send it, reporting delivery on first) and keeps
// it among the watches (one per pane: a newer one replaces it); false (and nothing started)
// when the child epoch isn't the current one (a restart, Stop or Clear since).
func (r *headlessRunner) watch(w *hlWatch, text string, first chan<- error, epoch int) bool {
	ctx, cancel := context.WithCancel(context.Background())
	w.cancel = cancel
	r.mu.Lock()
	if r.epoch != epoch { // a call from a child since replaced (or a Stop or Clear meanwhile)
		r.mu.Unlock()
		cancel()
		return false
	}
	if old := r.watches[w.Pane]; old != nil {
		old.cancel()
	}
	r.watches[w.Pane] = w
	// it takes a saved one's place in this same save, so no later save brings that one back
	r.saved = slices.DeleteFunc(r.saved, func(s hlWatch) bool { return s.Pane == w.Pane })
	r.persist()
	r.mu.Unlock()
	go r.runWatch(ctx, w, text, first)
	return true
}

// watching is whether it watches pane (its worker).
func (r *headlessRunner) watching(pane string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	_, ok := r.watches[pane]
	return ok
}

// unwatch ends the watches match picks (closing their held connections); match runs with r.mu held.
func (r *headlessRunner) unwatch(match func(*hlWatch) bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	n := len(r.watches)
	for pane, w := range r.watches {
		if match(w) {
			w.cancel()
			delete(r.watches, pane)
		}
	}
	if len(r.watches) != n {
		r.persist()
	}
}

// dropGone ends the watches of panes gone from the state (the agent ended, the pane closed).
func (r *headlessRunner) dropGone(st *State) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, w := range r.watches {
		if st.Pane(w.Pane) != nil {
			w.seen = true
		} else if w.seen {
			r.gone(w)
		}
	}
}

// gone ends w, its worker gone (its pane closed, its agent no longer running); r.mu held. One gone in a turn or at a
// question (told working or blocked last, or its text told delivered since, and no end of its own held by quiet), whose
// end won't come, wakes the orchestrator as the send's own wait does, `<name>: no longer running`, once: the watch goes
// with it.
func (r *headlessRunner) gone(w *hlWatch) {
	if r.watches[w.Pane] != w {
		return
	}
	w.cancel()
	delete(r.watches, w.Pane)
	if (w.Status == "working" || w.Status == "blocked" || w.sent) && !w.held {
		r.wakes = append(r.wakes, "[yoicks] "+w.Name+": no longer running")
		r.scheduleWakes()
	}
	r.persist()
}

// runWatch follows one worker, telling each change: its end, and after it each turn it takes
// up on its own (a background task's event, the user in its pane), until the watch is ended
// (its pane gone, its worktree removed, a newer prompt, a Stop or Clear). With text, the send
// is herdr's edge wait; a stalled one gets Enter again (takeUp) and, taken up then, goes on
// with the level agent.wait and state_change_seq, compared with != (herdr's restart resets
// it), as a late-broken one and a re-arm do.
func (r *headlessRunner) runWatch(ctx context.Context, w *hlWatch, text string, first chan<- error) {
	defer r.recoverAt("a worker's watch")
	var reported sync.Once
	once := func(err error) { // the delivery, told once (first is buffered)
		reported.Do(func() {
			if err == nil {
				r.mu.Lock()
				w.sent = true
				r.mu.Unlock()
			}
			if first != nil {
				first <- err
			}
		})
	}
	defer once(context.Canceled) // ended before any answer
	until := untilSettled
	if text != "" {
		t := r.clock.AfterFunc(deliveryWindow, func() { once(nil) })
		raw, err := r.waitRPC(ctx, "agent.prompt", map[string]any{"target": w.Pane, "text": text, "wait": map[string]any{"until": untilSettled}})
		early := t.Stop()
		stalled := herdrCode(err) == "agent_prompt_stalled"
		if stalled { // submitted, never taken up (its Enter dropped): Enter again
			raw, err = nil, takeUp(func(method string, params map[string]any) (json.RawMessage, error) {
				if method == "agent.wait" {
					return r.waitRPC(ctx, method, params)
				}
				if ctx.Err() != nil {
					return nil, ctx.Err()
				}
				return r.rpc(method, params)
			}, w.Pane)
		}
		if herdrCode(err) == "agent_not_running" { // (only after the submission)
			err = errEnded
		}
		switch {
		case stalled && ctx.Err() != nil: // the watch ended meanwhile: nothing known to tell or save
			return
		case err != nil && early:
			once(err) // herdr refused it, it never started on it, or it ended on it (prompt tells which)
			return
		case err == errEnded || stalled && err != nil: // told delivered already: told now
			r.tell(w, w.Name+": "+err.Error(), w.Status, w.Seq, true)
			return
		}
		once(nil)
		if !r.tell(w, "", "working", w.Seq, false) { // delivered: from here it works
			return
		}
		if err == nil && raw != nil {
			if !r.settle(w, raw, &until) {
				return
			}
		} else if ctx.Err() != nil {
			return
		}
		// taken up after a stall, or a late failure: on with the level wait
	} else if w.Status == "done" || w.Status == "idle" { // re-armed after its end
		until = untilResumed
	}
	resumed := false // in a turn of its own: its end is told once it holds (quiet)
	for ctx.Err() == nil {
		if w.Startup {
			raw, err := r.waitRPC(ctx, "agent.wait", map[string]any{"target": w.Pane, "until": untilMoved})
			if err != nil {
				if !r.retryWatch(ctx, w, err) {
					return
				}
				continue
			}
			if status, _, _ := agentState(raw); status != "working" {
				if line := w.Name + ": ready, task not sent"; r.tell(w, line, w.Status, w.Seq, true) {
					r.noteStatus(w, status, line, true)
				}
				return
			}
			// answered, it works on (a question in the middle of a task of its own): followed from
			// here as any watch, so its next question or its end wakes the orchestrator too
			r.mu.Lock()
			w.Startup, w.Unsent = false, true
			r.mu.Unlock()
			until = untilMoved
			if !r.settle(w, raw, &until) {
				return
			}
			continue
		}
		params := map[string]any{"target": w.Pane, "until": until}
		if slices.Equal(until, untilResumed) { // a turn of its own that ended unseen (a restart, a broken wait)
			// ponytail: done only; ended and then looked at (idle) it passes for a look, untold
			raw, err := r.rpc("agent.get", map[string]any{"target": w.Pane})
			if err != nil {
				if !r.retryWatch(ctx, w, err) {
					return
				}
				continue
			}
			if status, seq, _ := agentState(raw); status == "done" && seq != w.Seq {
				if !r.tell(w, "", "working", w.Seq, false) { // its end, told next from working
					return
				}
				until, resumed = untilSettled, true
				params["until"] = until
			} else {
				params["timeout_ms"] = resumeRecheck.Milliseconds() // then looked at again
			}
		}
		raw, err := r.waitRPC(ctx, "agent.wait", params)
		if herdrCode(err) == "timeout" { // (only the wait for a resume has one)
			continue
		}
		if err != nil {
			if !r.retryWatch(ctx, w, err) {
				return
			}
			continue
		}
		if slices.Equal(until, untilResumed) {
			resumed = true
		}
		status, seq, _ := agentState(raw)
		if seq == w.Seq && slices.Equal(until, untilSettled) { // the state already known: wait for it to move
			if status == "blocked" {
				until = untilMoved
				continue
			}
			// a quick worker may be done again before a level wait sees it working: look again after 8 s
			r.waitRPC(ctx, "agent.wait", map[string]any{"target": w.Pane, "until": []string{"working"}, "timeout_ms": 8000})
			select {
			case <-ctx.Done():
			case <-r.clock.After(500 * time.Millisecond):
			}
			continue
		}
		if resumed {
			if raw, err = r.quiet(ctx, w, raw); err != nil { // broken: looked at again
				if !r.retryWatch(ctx, w, err) {
					return
				}
				continue
			}
		}
		if !r.settle(w, raw, &until) {
			return
		}
	}
}

// quiet holds the end (or question) of a turn the worker took up on its own until it has
// stayed so for resumeQuiet; what it moves to meanwhile takes its place. So a worker flapping
// between done and working wakes the orchestrator once, as it settles. raw is what the wait
// answered; the result is the state to tell, or the error of a wait that broke.
func (r *headlessRunner) quiet(ctx context.Context, w *hlWatch, raw json.RawMessage) (json.RawMessage, error) {
	for {
		status, _, _ := agentState(raw)
		r.mu.Lock()
		w.held = status == "done" || status == "idle"
		r.mu.Unlock()
		if status == "working" {
			return raw, nil
		}
		next := untilResumed
		if status == "blocked" {
			next = untilMoved
		}
		moved, err := r.waitRPC(ctx, "agent.wait", map[string]any{"target": w.Pane, "until": next, "timeout_ms": resumeQuiet.Milliseconds()})
		if herdrCode(err) == "timeout" { // it held
			return raw, nil
		}
		if err != nil {
			return nil, err
		}
		raw = moved
	}
}

// settle tells a change the wait answered; false once the watch is over (ended meanwhile).
// After an end it is followed on: a turn it takes up on its own is told too.
func (r *headlessRunner) settle(w *hlWatch, raw json.RawMessage, until *[]string) bool {
	status, seq, _ := agentState(raw)
	if status == "working" { // answered, or a turn of its own: back to waiting for its end
		*until = untilSettled
		return r.tell(w, "", "working", seq, false)
	}
	*until = untilResumed
	if status == "blocked" {
		*until = untilMoved
	}
	// w.Status is only ever changed here, in its own goroutine
	line := fmt.Sprintf("%s: %s → %s", w.Name, w.Status, status)
	if status != "blocked" && w.Unsent { // the end of a task of its own, not of the orchestrator's
		line += ", ready, task not sent"
	}
	if !r.tell(w, line, status, seq, false) {
		return false
	}
	r.noteStatus(w, status, line, status != "blocked" && w.Unsent)
	return true
}

// tell is a watch's change, in one save: line (when not "") queued as a wake-up, its status
// and seq, and (end) its removal. false when w is no watch any more (ended, replaced, or its
// orchestrator stopped or cleared): then it changes nothing.
func (r *headlessRunner) tell(w *hlWatch, line, status string, seq int64, end bool) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.watches[w.Pane] != w {
		return false
	}
	if line != "" {
		r.wakes = append(r.wakes, "[yoicks] "+line)
		r.scheduleWakes()
	}
	w.Status, w.Seq = status, seq
	w.sent = false
	if end {
		w.cancel()
		delete(r.watches, w.Pane)
	}
	r.persist()
	return true
}

// noteStatus notes on its Desk's activity log a change of worker w's to status, told it with line (unsent: its task never
// went).
func (r *headlessRunner) noteStatus(w *hlWatch, status, line string, unsent bool) {
	ev := ActivityEvent{Kind: "worker_status", Text: status, Agent: new(w.Name), Notice: new("[yoicks] " + line)}
	if unsent {
		ev.Detail = new("task not sent")
	}
	r.activity.Add(r.def.Name, ev)
}

// queueSchedule queues a schedule's wake-up (scheduler.go: a whole message, each line [yoicks] …),
// or a to-do's line, while it is meant to run: a Desk stopped, or in error, gets none, not even at its
// next start (the schedule runs again then). false when it isn't. Once written, onWoke gets it.
func (r *headlessRunner) queueSchedule(block string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	if !r.wanted || r.model.Status == "error" {
		return false
	}
	r.wakes = append(r.wakes, block)
	r.scheduleWakes()
	r.persist()
	return true
}

// takesWakes is whether a wake-up queued now would go to it, as queueSchedule decides.
func (r *headlessRunner) takesWakes() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.wanted && r.model.Status != "error"
}

// hasWake is whether block is still queued: not written yet, nor dropped by a Stop or Clear.
func (r *headlessRunner) hasWake(block string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return slices.Contains(r.wakes, block)
}

// dropWake takes block out of the queue (its schedule was turned off or taken out): blanked, as a
// write on its way trims the queue by how many it took.
func (r *headlessRunner) dropWake(block string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if i := slices.Index(r.wakes, block); i >= 0 {
		r.wakes[i] = ""
		r.persist()
	}
}

// tickedOff wakes it with an item the user ticked off its to-do list, so it can take up what
// follows, or dismissed (not done and not needed: rules.md has it take no step from that, nor
// add it again); several within wakeCoalesce come in one message. A Desk the user stopped,
// or its crashes did (error), isn't told, not even at its next start: the user did it themselves,
// and the list it reads shows it gone. One between a crash and its restart (wanted, stopped for
// 2–30 s) is told once it is back, as a worker's wake-ups are: nobody stopped it.
func (r *headlessRunner) tickedOff(it TodoItem, dismissed bool) {
	how := "done"
	if dismissed {
		how = "dismissed"
	}
	line := "[yoicks] to-do " + how + " by the user: " + todoLine(it, false)
	ev := todoEvent("todo_"+how, it, "")
	if r.queueSchedule(line) {
		ev.Notice = &line
	}
	r.activity.Add(r.def.Name, ev)
}

// retryWatch: a broken wait is re-armed (herdr restarting, say) unless the watch ended or
// its agent is gone.
func (r *headlessRunner) retryWatch(ctx context.Context, w *hlWatch, err error) bool {
	if ctx.Err() != nil {
		return false
	}
	if code := herdrCode(err); code == "not_found" || code == "agent_not_found" || code == "agent_not_running" {
		r.mu.Lock()
		r.gone(w)
		r.mu.Unlock()
		return false
	}
	select {
	case <-ctx.Done():
		return false
	case <-r.clock.After(time.Second):
		return true
	}
}

// scheduleWakes writes the queued wake-ups in wakeCoalesce, as one message, to the child of
// the moment; r.mu held. They stay queued (and saved) until a write succeeds, so a child down
// gets them once it (re)starts. The timer carries the generation: after a Stop or Clear
// (which drop the queue) it does nothing; once the bridge is shutting down, neither (they are
// written after its restart, rather than start a turn the shutdown would cut short).
//
// Behind an open question (or one on its way) they wait here (written, Claude Code would hold them
// unseen until its answer), looked at again each wakeCoalesce: answered, they go; open for deferAfter, it is put
// off as the Desk's Answer later does (deferLocked), so news never stands behind a question the
// user isn't at. Not sooner: someone answering is spared a turn that went on without them.
func (r *headlessRunner) scheduleWakes() {
	if r.wakeTimer != nil || len(r.wakes) == 0 {
		return
	}
	gen := r.gen
	r.wakeTimer = r.clock.AfterFunc(wakeCoalesce, func() {
		defer r.recoverAt("the wake-up")
		r.mu.Lock()
		if r.gen != gen || r.closed {
			r.mu.Unlock()
			return
		}
		// (one on its way too: written now, they would be behind it with none left here to put it off)
		if p := r.pending; r.child != nil && r.asking("") {
			if p == nil || r.clock.Now().Sub(p.at) < deferAfter {
				r.wakeTimer = nil
				r.scheduleWakes()
				r.mu.Unlock()
				return
			}
			r.deferLocked(p)
			r.log("question %s deferred: %d wake-up line(s) waited behind it", p.id, len(r.wakes))
			defer r.onChange()
		}
		lines, c := slices.Clone(r.wakes), r.child
		r.mu.Unlock()
		err := errors.New("no child")
		text := strings.Join(slices.DeleteFunc(slices.Clone(lines), func(l string) bool { return l == "" }), "\n") // a blank: dropWake's
		switch {
		case c != nil && text != "":
			err = r.writeTo(c, text, nil)
		case len(lines) > 0 && text == "":
			err = nil // all of them taken back: nothing to write
		}
		r.mu.Lock()
		defer r.mu.Unlock()
		if r.gen != gen { // stopped or cleared meanwhile: that queue is gone
			return
		}
		r.wakeTimer = nil
		if err != nil {
			r.log("wake (%d line(s)) not sent yet: %s", len(lines), err)
			if r.child != nil { // a failed write to a live child: try again
				r.scheduleWakes()
			}
			return
		}
		r.log("wake: %d line(s)", len(lines))
		r.wakes = r.wakes[len(lines):] // the same generation: only appended to since
		if r.onWoke != nil {           // under r.mu, so a schedule's look never finds its wake-up gone and unmarked
			r.onWoke(lines)
		}
		r.persist()
		r.scheduleWakes() // ones queued meanwhile
	})
}

// rearm restarts the saved watches (after a bridge restart): level waits from the saved
// status and seq, so a change meanwhile wakes once and a replay of the same state doesn't.
// Each leaves the saved ones as it becomes a running one (watch), in the same save.
func (r *headlessRunner) rearm() {
	r.mu.Lock()
	saved, epoch := slices.Clone(r.saved), r.epoch // (r.op held: no Stop or Clear meanwhile)
	r.mu.Unlock()
	for i := range saved {
		r.watch(&saved[i], "", nil, epoch)
	}
}
