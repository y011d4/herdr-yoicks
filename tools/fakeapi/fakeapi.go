// Package fakeapi is a fake Anthropic API for running the real Claude Code with no account and no network:
// claudelive's tests (internal/app's TestClaudeLive in its fake mode, internal/question's TestClaudeTUI,
// scripts/claude-matrix.sh) serve it on loopback (httptest) and point Claude Code at it with ANTHROPIC_BASE_URL, the
// login a made-up credentials file (Credentials) in a temp HOME.
//
// It answers as a model would, by the messages' content, the prompts TestClaudeLive sends (as fakeclaude's
// scripts do): a call with tools is the main loop's, one without a side call (a title, the quota probe), answered
// with a short text. POST /v1/messages streams (SSE) or answers JSON, with the rate-limit headers Claude Code reads
// its usage from; HEAD /api/hello (the reachability probe) is a 200 and count_tokens a number. Anything else is a 404,
// so a new endpoint shows in the log: one JSON line per request (never a header, so never the made-up token).
package fakeapi

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"
)

// Credentials is a claude.ai login as Claude Code keeps it (<config dir>/.credentials.json), made up: a Max
// subscription, valid until 2100. With it, `claude auth status` says claude.ai and the init's apiKeySource none.
const Credentials = `{"claudeAiOauth":{"accessToken":"sk-ant-oat01-fake","refreshToken":"sk-ant-ort01-fake","expiresAt":4102444800000,` +
	`"scopes":["user:inference","user:profile","user:sessions:claude_code"],"subscriptionType":"max","rateLimitTier":"default_claude_max_20x"}}`

// Server is the fake API, an http.Handler.
type Server struct {
	mu    sync.Mutex
	log   io.Writer
	mains [][]byte // the main loop's request bodies, as received
	ids   int
}

// New is a fake API writing its request log to log.
func New(log io.Writer) *Server { return &Server{log: log} }

// Mains is the bodies of the main loop's requests so far.
func (s *Server) Mains() [][]byte {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([][]byte(nil), s.mains...)
}

func (s *Server) note(rec map[string]any) {
	b, _ := json.Marshal(rec)
	s.mu.Lock()
	defer s.mu.Unlock()
	fmt.Fprintf(s.log, "%s\n", b)
}

func (s *Server) id(prefix string) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.ids++
	return fmt.Sprintf("%s_fake%d", prefix, s.ids)
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	switch {
	case r.Method == "HEAD" && r.URL.Path == "/api/hello":
		s.note(map[string]any{"m": r.Method, "path": r.URL.Path})
	case r.Method == "POST" && r.URL.Path == "/v1/messages/count_tokens":
		s.note(map[string]any{"m": r.Method, "path": r.URL.Path})
		writeJSON(w, 200, map[string]any{"input_tokens": 1234})
	case r.Method == "POST" && r.URL.Path == "/v1/messages":
		s.messages(w, r)
	default:
		s.note(map[string]any{"m": r.Method, "path": r.URL.Path, "status": 404})
		writeJSON(w, 404, map[string]any{"type": "error", "error": map[string]any{"type": "not_found_error", "message": "fakeapi: no " + r.URL.Path}})
	}
}

type request struct {
	Model    string            `json:"model"`
	Stream   bool              `json:"stream"`
	Tools    []json.RawMessage `json:"tools"`
	Messages []message         `json:"messages"`
}

type message struct {
	Role    string          `json:"role"`
	Content json.RawMessage `json:"content"`
}

type block struct {
	Type    string          `json:"type"`
	Text    string          `json:"text"`
	Content json.RawMessage `json:"content"` // a tool_result's: a string or blocks
}

// blocks is content as blocks (a string is one text block).
func blocks(content json.RawMessage) []block {
	var s string
	if json.Unmarshal(content, &s) == nil {
		return []block{{Type: "text", Text: s}}
	}
	var bs []block
	json.Unmarshal(content, &bs)
	return bs
}

// texts is a user message's own text blocks (system reminders left out, and where Claude Code says it keeps an image).
func texts(m message) (out []string) {
	for _, b := range blocks(m.Content) {
		if b.Type == "text" && !strings.HasPrefix(strings.TrimSpace(b.Text), "<system-reminder>") && !strings.HasPrefix(b.Text, "[Image: source: ") {
			out = append(out, b.Text)
		}
	}
	return out
}

// part is a content block of an answer: a text, or a tool_use (tool set); or in its place the request refused, a 400 (fail
// its message), which Claude Code doesn't try again; or (hold) nothing more, until Claude Code gives the request up.
type part struct {
	text, thinking, tool, fail string
	input                      any
	hold                       bool
}

var (
	justWord = regexp.MustCompile(`just the word (\w[\w-]*)`)
	codeWord = regexp.MustCompile(`ZEBRA-\d+`)
)

// decide is the main loop's answer to msgs, and whether to stream it slowly (an interrupt's turn).
func decide(msgs []message) ([]part, bool) {
	var said []string // every user text of the conversation
	prompt := ""      // the last one: the turn's
	last := ""        // its last block: what was sent last (what an interrupt left unanswered comes with it, before it)
	for _, m := range msgs {
		if m.Role == "user" {
			if t := texts(m); len(t) > 0 {
				said, prompt, last = append(said, t...), strings.Join(t, " "), t[len(t)-1]
			}
		}
	}
	kumquat := ""
	if strings.Contains(strings.Join(said, "\n"), "KUMQUAT") {
		kumquat = " KUMQUAT"
	}
	// a tool's result since the last answer (after it, from 2.1.341, may come more user or system messages)
	result, got := "", false
	for i := len(msgs) - 1; i >= 0 && msgs[i].Role != "assistant"; i-- {
		for _, b := range blocks(msgs[i].Content) {
			if b.Type == "tool_result" {
				result, got = resultText(b.Content), true
			}
		}
	}
	text := func(s string) []part { return []part{{text: s}} }
	switch {
	case strings.Contains(last, "Hold this request"):
		return []part{{hold: true}}, false
	case strings.Contains(last, "Think, then hold"):
		return []part{{thinking: "let me think about it"}, {hold: true}}, false
	case got && strings.Contains(prompt, "AskUserQuestion"):
		return text("Answers received: " + result), false
	case got && strings.Contains(prompt, "FINISHED"):
		return text("FINISHED"), false
	case got:
		return text("DONE" + kumquat), false
	case strings.Contains(prompt, "AskUserQuestion"):
		opts := func(labels ...string) (out []map[string]string) {
			for _, l := range labels {
				out = append(out, map[string]string{"label": l, "description": "the " + l + " one"})
			}
			return out
		}
		return []part{{tool: "AskUserQuestion", input: map[string]any{"questions": []map[string]any{
			{"question": "Which fruits do you like?", "header": "Fruits", "multiSelect": true, "options": opts("apple", "banana", "cherry")},
			{"question": "What size?", "header": "Size", "multiSelect": false, "options": opts("small", "large")},
		}}}}, false
	case strings.Contains(prompt, "mcp__yoicks__overview"):
		return []part{{tool: "mcp__yoicks__overview", input: map[string]any{}}}, false
	case strings.Contains(prompt, "Fail this request"): // (and any after it: Claude Code sends them in one message)
		return []part{{fail: "fakeapi: failed as asked"}}, false
	case strings.Contains(prompt, "1 to 2000"):
		var b strings.Builder
		for i := 1; i <= 2000; i++ {
			fmt.Fprintf(&b, "number %d\n", i)
		}
		return text(b.String()), true
	case strings.Contains(prompt, "What was the code word"):
		if w := codeWord.FindString(strings.Join(said, "\n")); w != "" {
			return text(w), false
		}
		return text("I don't know"), false
	case justWord.MatchString(prompt):
		return text(justWord.FindStringSubmatch(prompt)[1] + kumquat), false
	case strings.Contains(prompt, "KUMQUAT"):
		return text("KUMQUAT"), false
	}
	return text("OK"), false
}

func resultText(content json.RawMessage) string {
	var parts []string
	for _, b := range blocks(content) {
		parts = append(parts, b.Text)
	}
	return strings.Join(parts, " ")
}

func (s *Server) messages(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	var req request
	if err := json.Unmarshal(body, &req); err != nil {
		s.note(map[string]any{"m": r.Method, "path": r.URL.Path, "status": 400})
		writeJSON(w, 400, map[string]any{"type": "error", "error": map[string]any{"type": "invalid_request_error", "message": "fakeapi: " + err.Error()}})
		return
	}
	main := len(req.Tools) > 0
	parts, slow := []part{{text: "Fake title"}}, false
	if main {
		s.mu.Lock()
		s.mains = append(s.mains, body)
		s.mu.Unlock()
		parts, slow = decide(req.Messages)
	}
	if fail := parts[0].fail; fail != "" {
		s.note(map[string]any{"m": r.Method, "path": r.URL.Path, "main": main, "status": 400})
		writeJSON(w, 400, map[string]any{"type": "error", "error": map[string]any{"type": "invalid_request_error", "message": fail}})
		return
	}
	stop := "end_turn"
	var reply []string
	for _, p := range parts {
		if p.tool != "" {
			stop = "tool_use"
			reply = append(reply, p.tool)
		} else if p.hold {
			reply = append(reply, "(held)")
		} else {
			reply = append(reply, p.text[:min(len(p.text), 60)])
		}
	}
	s.note(map[string]any{"m": r.Method, "path": r.URL.Path, "model": req.Model, "main": main, "stream": req.Stream,
		"messages": len(req.Messages), "tools": len(req.Tools), "reply": reply})
	h := w.Header()
	h.Set("anthropic-ratelimit-unified-status", "allowed")
	h.Set("anthropic-ratelimit-unified-5h-utilization", "0.12")
	h.Set("anthropic-ratelimit-unified-5h-reset", fmt.Sprint(time.Now().Add(time.Hour).Unix()))
	h.Set("anthropic-ratelimit-unified-7d-utilization", "0.34")
	h.Set("anthropic-ratelimit-unified-7d-reset", fmt.Sprint(time.Now().Add(24*time.Hour).Unix()))
	usage := map[string]any{"input_tokens": 1200, "output_tokens": 15, "cache_creation_input_tokens": 0, "cache_read_input_tokens": 0}
	if !req.Stream {
		var content []map[string]any
		for _, p := range parts {
			if p.tool != "" {
				content = append(content, map[string]any{"type": "tool_use", "id": s.id("toolu"), "name": p.tool, "input": p.input})
			} else {
				content = append(content, map[string]any{"type": "text", "text": p.text})
			}
		}
		writeJSON(w, 200, map[string]any{"id": s.id("msg"), "type": "message", "role": "assistant", "model": req.Model,
			"content": content, "stop_reason": stop, "stop_sequence": nil, "usage": usage})
		return
	}
	// chunked, so the response's end is the stream's: Claude Code waits for it to end the turn
	h.Set("content-type", "text/event-stream")
	h.Set("cache-control", "no-cache")
	w.WriteHeader(200)
	flusher, _ := w.(http.Flusher)
	event := func(name string, data map[string]any) bool {
		data["type"] = name
		b, _ := json.Marshal(data)
		_, err := fmt.Fprintf(w, "event: %s\ndata: %s\n\n", name, b)
		if flusher != nil {
			flusher.Flush()
		}
		return err == nil && r.Context().Err() == nil
	}
	ok := event("message_start", map[string]any{"message": map[string]any{"id": s.id("msg"), "type": "message", "role": "assistant",
		"model": req.Model, "content": []any{}, "stop_reason": nil, "stop_sequence": nil, "usage": usage}})
	for i, p := range parts {
		if !ok {
			break
		}
		if p.hold {
			<-r.Context().Done()
			ok = false
			break
		}
		if p.thinking != "" {
			ok = event("content_block_start", map[string]any{"index": i, "content_block": map[string]any{"type": "thinking", "thinking": "", "signature": ""}}) &&
				event("content_block_delta", map[string]any{"index": i, "delta": map[string]any{"type": "thinking_delta", "thinking": p.thinking}}) &&
				event("content_block_delta", map[string]any{"index": i, "delta": map[string]any{"type": "signature_delta", "signature": "c2ln"}})
		} else if p.tool != "" {
			input, _ := json.Marshal(p.input)
			ok = event("content_block_start", map[string]any{"index": i, "content_block": map[string]any{"type": "tool_use", "id": s.id("toolu"), "name": p.tool, "input": map[string]any{}}}) &&
				event("content_block_delta", map[string]any{"index": i, "delta": map[string]any{"type": "input_json_delta", "partial_json": string(input)}})
		} else {
			ok = event("content_block_start", map[string]any{"index": i, "content_block": map[string]any{"type": "text", "text": ""}})
			chunks := []string{p.text}
			if slow {
				chunks = strings.SplitAfter(p.text, "\n")
			}
			for _, c := range chunks {
				if ok = ok && event("content_block_delta", map[string]any{"index": i, "delta": map[string]any{"type": "text_delta", "text": c}}); ok && slow {
					time.Sleep(50 * time.Millisecond) // 2000 lines in 100 s: the interrupt comes long before the end
				}
			}
		}
		ok = ok && event("content_block_stop", map[string]any{"index": i})
	}
	ok = ok && event("message_delta", map[string]any{"delta": map[string]any{"stop_reason": stop, "stop_sequence": nil}, "usage": map[string]any{"output_tokens": 15}}) &&
		event("message_stop", map[string]any{})
	if !ok {
		s.note(map[string]any{"m": r.Method, "path": r.URL.Path, "aborted_by_client": true})
	}
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	b, _ := json.Marshal(v)
	w.Header().Set("content-type", "application/json")
	w.WriteHeader(code)
	w.Write(b)
}
