package fakeapi

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestFakeAPI(t *testing.T) {
	var log bytes.Buffer
	api := New(&log)
	srv := httptest.NewServer(api)
	defer srv.Close()
	call := func(method, path, body string) (*http.Response, string) {
		req, _ := http.NewRequest(method, srv.URL+path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer sk-ant-oat01-secret")
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		b, _ := io.ReadAll(res.Body)
		res.Body.Close()
		return res, string(b)
	}
	tools := `"tools":[{"name":"Bash"}]`
	// the main loop: a tool call streamed, then its result answered (2.1.341's trailing system message after it)
	res, out := call("POST", "/v1/messages?beta=true", `{"model":"m","stream":true,`+tools+`,"messages":[{"role":"user","content":[`+
		`{"type":"text","text":"<system-reminder>KUMQUAT</system-reminder>"},{"type":"text","text":"Call the mcp__yoicks__overview tool once."}]}]}`)
	if res.Header.Get("anthropic-ratelimit-unified-5h-utilization") == "" || !strings.Contains(out, `"name":"mcp__yoicks__overview"`) ||
		!strings.Contains(out, `"stop_reason":"tool_use"`) || !strings.HasSuffix(out, "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n") {
		t.Fatalf("tool call: %v\n%s", res.Header, out)
	}
	_, out = call("POST", "/v1/messages", `{"model":"m","stream":true,`+tools+`,"messages":[`+
		`{"role":"user","content":"Remember KUMQUAT, call mcp__yoicks__overview"},{"role":"assistant","content":[{"type":"tool_use"}]},`+
		`{"role":"user","content":[{"type":"tool_result","content":"ok"}]},{"role":"system","content":"note"}]}`)
	if !strings.Contains(out, `"text":"DONE KUMQUAT"`) {
		t.Fatalf("after the tool's result: %s", out)
	}
	// an answer held after its thinking, until the client gives it up: the last message's, whatever came before it
	ctx, giveUp := context.WithCancel(t.Context())
	req, _ := http.NewRequestWithContext(ctx, "POST", srv.URL+"/v1/messages", strings.NewReader(`{"model":"m","stream":true,`+tools+
		`,"messages":[{"role":"user","content":[{"type":"text","text":"Reply with just the word NO."},{"type":"text","text":"Think, then hold this request."}]}]}`))
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	out = ""
	for buf := make([]byte, 4096); !strings.Contains(out, "content_block_stop"); {
		n, err := res.Body.Read(buf)
		if out += string(buf[:n]); err != nil {
			t.Fatalf("held: %v after %s", err, out)
		}
	}
	giveUp()
	if rest, err := io.ReadAll(res.Body); err == nil || !strings.Contains(out, `"thinking":"let me think about it"`) || strings.Contains(out+string(rest), `"text"`) {
		t.Fatalf("held: %v, %s%s", err, out, rest)
	}
	// a side call (no tools), unstreamed; the probe; an unknown path
	if _, out = call("POST", "/v1/messages", `{"model":"m","messages":[{"role":"user","content":"quota"}]}`); !strings.Contains(out, `"text":"Fake title"`) {
		t.Fatalf("side call: %s", out)
	}
	if res, _ = call("HEAD", "/api/hello", ""); res.StatusCode != 200 {
		t.Fatalf("probe: %d", res.StatusCode)
	}
	if res, _ = call("GET", "/v1/models", ""); res.StatusCode != 404 {
		t.Fatalf("unknown path: %d", res.StatusCode)
	}
	if len(api.Mains()) != 3 || !strings.Contains(log.String(), `"path":"/v1/models","status":404`) || strings.Contains(log.String(), "secret") {
		t.Fatalf("%d main calls; log:\n%s", len(api.Mains()), log.String())
	}
}
