package main

// The MCP side, as Claude Code does it: the server from --mcp-config (its headers), its tools
// listed at start (the --permission-prompt-tool one hidden), calls with a
// progressToken, and an interrupt cancelling a call.

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type headerRT struct{ headers map[string]string }

func (h headerRT) RoundTrip(r *http.Request) (*http.Response, error) {
	r = r.Clone(r.Context())
	for k, v := range h.headers {
		r.Header.Set(k, v)
	}
	return http.DefaultTransport.RoundTrip(r)
}

var progress atomic.Int64

// connectMCP connects to the config's yoicks server; its tool names as Claude Code reports
// them, nil when it couldn't connect.
func (f *fake) connectMCP(configPath, permissionTool string) []string {
	b, err := os.ReadFile(configPath)
	if err != nil {
		return nil
	}
	var cfg struct {
		MCPServers map[string]struct {
			URL     string            `json:"url"`
			Headers map[string]string `json:"headers"`
		} `json:"mcpServers"`
	}
	json.Unmarshal(b, &cfg)
	srv, ok := cfg.MCPServers["yoicks"]
	if !ok {
		return nil
	}
	c := mcp.NewClient(&mcp.Implementation{Name: "fakeclaude", Version: "0"}, &mcp.ClientOptions{
		ProgressNotificationHandler: func(context.Context, *mcp.ProgressNotificationClientRequest) {
			logLine(map[string]any{"progress": progress.Add(1)})
		}})
	cs, err := c.Connect(context.Background(), &mcp.StreamableClientTransport{Endpoint: srv.URL, HTTPClient: &http.Client{Transport: headerRT{srv.Headers}}}, nil)
	if err != nil {
		logLine(map[string]any{"mcp": "connect failed: " + err.Error()})
		return nil
	}
	tools, err := cs.ListTools(context.Background(), nil)
	if err != nil {
		return nil
	}
	f.mcp = cs
	var names []string
	for _, t := range tools.Tools {
		if name := "mcp__yoicks__" + t.Name; name != permissionTool {
			names = append(names, name)
		}
	}
	return names
}

// call calls a yoicks tool for the tool_use id (with a progress token and the id in _meta, as
// Claude Code does); its text, or the error's, and whether it is an error.
func (f *fake) call(ctx context.Context, tool, id string, args map[string]any) (string, bool, error) {
	if f.mcp == nil {
		return "", true, context.Canceled
	}
	params := &mcp.CallToolParams{Name: tool, Arguments: args, Meta: mcp.Meta{"claudecode/toolUseId": id}}
	params.SetProgressToken("fake-" + tool)
	res, err := f.mcp.CallTool(ctx, params)
	if err != nil {
		return "", true, err
	}
	var text []string
	for _, c := range res.Content {
		if t, ok := c.(*mcp.TextContent); ok {
			text = append(text, t.Text)
		}
	}
	return strings.Join(text, "\n"), res.IsError, nil
}

// askQuestions: `ask N`'s first n (1 to 4) questions; the third is a multiSelect one. long (`asklong`): all four,
// each header at AskUserQuestion's twelve characters, full-width.
func askQuestions(n int, long bool) map[string]any {
	opt := func(label, desc string) any { return map[string]any{"label": label, "description": desc} }
	all := []any{
		map[string]any{"question": "Which fruit?", "header": "Fruit", "multiSelect": false, "options": []any{opt("apple", "red"), opt("cherry", "")}},
		map[string]any{"question": "Size?", "header": "Size", "multiSelect": false, "options": []any{opt("S", ""), opt("L", "")}},
		map[string]any{"question": "Toppings?", "header": "Toppings", "multiSelect": true, "options": []any{opt("cream", ""), opt("nuts", "")}},
		map[string]any{"question": "When?", "header": "When", "multiSelect": false, "options": []any{opt("now", ""), opt("later", "")}},
	}
	if long {
		n = len(all)
		for i, h := range []string{"どの果物にするかを決める", "サイズをどれにするか選ぶ", "上にのせるトッピング選び", "いつ届けるかを決める質問"} {
			all[i].(map[string]any)["header"] = h
		}
	}
	return map[string]any{"questions": all[:min(max(n, 1), len(all))]}
}

// narrationSig: a thinking block's signature as the API tags narration (the words the model says to
// the user between its tool calls): field 2 → 1 → 8 = "narration", which Claude Code 2.1.322 reads
// to tell it from thinking ("thinking" there).
const narrationSig = "CAQSEwoRCBQYAjgBQgluYXJyYXRpb24="

// askMCP: an AskUserQuestion of n questions through the permission tool, its decision the
// tool_result. As Claude Code writes them, the transcript has the words before it (narration) and
// the tool_use before the permission call.
func (f *fake) askMCP(ctx context.Context, n int, hold, long bool) {
	input := askQuestions(n, long)
	said := []any{map[string]any{"type": "thinking", "thinking": "Before you pick: apple is sweet, cherry is sour.", "signature": narrationSig}}
	f.emit(assistant(said))
	f.record(map[string]any{"type": "assistant", "message": map[string]any{"role": "assistant", "model": "fake", "content": said}})
	use := []any{map[string]any{"type": "tool_use", "id": "toolu_ask", "name": "AskUserQuestion", "input": input}}
	f.emit(assistant(use))
	f.record(map[string]any{"type": "assistant", "message": map[string]any{"role": "assistant", "model": "fake", "content": use}})
	if hold {
		<-release
	}
	result, _, err := f.call(ctx, "approve", "toolu_ask", map[string]any{"tool_name": "AskUserQuestion", "input": input, "tool_use_id": "toolu_ask"})
	if err != nil {
		result = "the permission call failed: " + err.Error()
	}
	var d struct{ Behavior, Message string }
	if json.Unmarshal([]byte(result), &d) == nil && d.Behavior == "deny" { // as Claude Code records a refusal: its message, an error
		f.toolResult("toolu_ask", d.Message, true)
		return
	}
	f.toolResult("toolu_ask", result, false)
}

// askAbandoned (`askabort`): an AskUserQuestion whose permission call Claude Code gives up on its own, as its
// MCP idle limit does once a machine wakes from a sleep longer than it: on a SIGUSR1 the tool_result is that
// error and the turn goes on, while the call itself stays open, as the bridge never hears of it. Its end, once
// the bridge answers it all the same, is logged ("abandoned").
func (f *fake) askAbandoned(ctx context.Context) {
	input := askQuestions(1, false)
	use := []any{map[string]any{"type": "tool_use", "id": "toolu_ask", "name": "AskUserQuestion", "input": input}}
	f.emit(assistant(use))
	f.record(map[string]any{"type": "assistant", "message": map[string]any{"role": "assistant", "model": "fake", "content": use}})
	go func() {
		res, _, err := f.call(context.WithoutCancel(ctx), "approve", "toolu_ask", map[string]any{"tool_name": "AskUserQuestion", "input": input, "tool_use_id": "toolu_ask"})
		if err != nil {
			res = err.Error()
		}
		logLine(map[string]any{"abandoned": res})
	}()
	<-release
	f.toolResult("toolu_ask", `<tool_use_error>Error calling tool (AskUserQuestion): MCP server "yoicks" tool "approve" sent no response or progress for 39063s; aborting.</tool_use_error>`, true)
}

// use: uses of a tool, one per JSON object of inputs, all at once, each through the permission tool; its result is what
// ran (the input it was allowed with), or the refusal, as Claude Code records one.
func (f *fake) use(ctx context.Context, tool, inputs string) {
	var uses []any
	for dec := json.NewDecoder(strings.NewReader(inputs)); ; {
		var in map[string]any
		if dec.Decode(&in) != nil {
			break
		}
		uses = append(uses, map[string]any{"type": "tool_use", "id": "toolu_use" + strconv.Itoa(len(uses)), "name": tool, "input": in})
	}
	f.emit(assistant(uses))
	f.record(map[string]any{"type": "assistant", "message": map[string]any{"role": "assistant", "model": "fake", "content": uses}})
	var wg sync.WaitGroup
	for _, u := range uses {
		u := u.(map[string]any)
		id := u["id"].(string)
		wg.Go(func() {
			res, _, err := f.call(ctx, "approve", id, map[string]any{"tool_name": tool, "input": u["input"], "tool_use_id": id})
			var d struct {
				Behavior, Message string
				UpdatedInput      json.RawMessage
			}
			if err != nil || json.Unmarshal([]byte(res), &d) != nil || d.Behavior != "allow" {
				f.toolResult(id, firstNonEmpty(d.Message, "the permission call failed"), true)
				return
			}
			f.toolResult(id, "ran "+string(d.UpdatedInput), false)
		})
	}
	wg.Wait()
}

// toolResult emits a tool_result and writes it to the transcript.
func (f *fake) toolResult(id, text string, isError bool) {
	msg := map[string]any{"role": "user", "content": []any{map[string]any{"type": "tool_result", "tool_use_id": id, "content": text, "is_error": isError}}}
	f.emit(map[string]any{"type": "user", "message": msg})
	f.record(map[string]any{"type": "user", "message": msg})
}
