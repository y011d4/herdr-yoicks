package app

// The HTTP and WS server (routes.go and the routes' files, ws.go) against a fake herdr: the token on every route, input
// limits, WS behavior and the security invariants, beyond the wire recordings, which tools/fakeherdr/cmd/record-wire
// compares.

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/fstest"
	"time"

	"github.com/coder/websocket"
	"github.com/y011d4/herdr-yoicks/internal/desk"
	"github.com/y011d4/herdr-yoicks/internal/herdr"
	"github.com/y011d4/herdr-yoicks/internal/httpapi"
	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/internal/question"
	"github.com/y011d4/herdr-yoicks/internal/transcript"
	"github.com/y011d4/herdr-yoicks/tools/fakeherdr"
)

// override answers a request in place of the fake World (ok = handled).
type override func(method string, params json.RawMessage) (rep fakeherdr.Reply, ok bool)

type testBridge struct {
	fake  *fakeherdr.Server
	world *fakeherdr.World
	srv   *server
	http  *httptest.Server
	token string
}

var testWeb = fstest.MapFS{"index.html": {Data: []byte("<!doctype html>")}}

// startBridge runs the bridge on a fake herdr (World's three panes, plus over) and waits until it is connected. tweak
// (may be nil) runs before it serves.
func startBridge(t *testing.T, cfg desk.Config, over override, tweak func(*server)) *testBridge {
	t.Helper()
	dir, err := os.MkdirTemp("", "fh") // unix socket paths must stay short
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	world := fakeherdr.NewWorld()
	worldH := world.Handler()
	fake, err := fakeherdr.Start(filepath.Join(dir, "h.sock"), func(m string, p json.RawMessage) fakeherdr.Reply {
		if over != nil {
			if rep, ok := over(m, p); ok {
				return rep
			}
		}
		return worldH(m, p)
	})
	if err != nil {
		t.Fatal(err)
	}
	if cfg.StateDir == "" {
		cfg.StateDir = t.TempDir()
	}
	if cfg.LaunchProfiles == nil {
		cfg.LaunchProfiles = desk.ParseProfiles(nil)
	}
	for _, d := range cfg.Orchestrators { // as Serve's desk.Prepare makes them
		if d.Desk != "" {
			os.MkdirAll(d.Desk, 0o700)
		}
	}
	token, err := httpapi.InitAuth(cfg.StateDir)
	if err != nil {
		t.Fatal(err)
	}
	var srv *server
	// the client's callbacks, until the cleanup: Destroy doesn't wait for one in flight, whose push (a state's, or a
	// status change's activity) could start a lookup (srv.bg's) after the cleanup's wait, then read a global
	// (transcript.Home) a later test sets
	var cbMu sync.Mutex
	done := false
	client := herdr.NewClient(fake.Path, withWorktrees(herdr.Callbacks{
		OnState: func(*model.State) {
			cbMu.Lock()
			defer cbMu.Unlock()
			if !done {
				srv.broadcastState()
			}
		},
		OnAgentStatus: func(ch model.StatusChange, st *model.State) {
			cbMu.Lock()
			defer cbMu.Unlock()
			if !done {
				srv.broadcastAgentStatus(ch, st)
			}
		},
	}))
	srv = newServer(cfg, client, testWeb, "rules")
	if tweak != nil {
		tweak(srv)
	}
	client.Start()
	b := &testBridge{fake: fake, world: world, srv: srv, http: httptest.NewServer(headerCheck(t, srv)), token: token}
	t.Cleanup(func() {
		b.http.Close()
		cbMu.Lock() // one in flight has ended, its lookups started
		done = true
		cbMu.Unlock()
		client.Destroy()
		srv.close()
		<-srv.ticked // close waits a second at most: a test waits for the tick in full
		// what it still has going (a save's look at the schedules writes into the state dir; a PC notification) ends
		// before the fake herdr and the temp dirs go, or their RemoveAll races a write; nothing above can start more
		srv.bg.Wait()
		fake.Close()
	})
	waitUntil(t, 5*time.Second, "the bridge connects", func() bool { return client.IsConnected() && client.State() != nil })
	return b
}

// headerCheck wraps a test bridge's handler: every answer it gives, whatever test asks for it, must carry the security
// headers (httpapi.Security) once each, as their head goes out; under /page/ the CSP is pagePolicy (their list's:
// listPolicy; scriptPolicy with a Connection-Allowlist, and never without), under /crit/ the review's own (crit's scripts
// have none).
func headerCheck(t *testing.T, h http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		cw := &checkedWriter{ResponseWriter: w, t: t, r: r}
		h.ServeHTTP(cw, r)
		cw.check() // an answer with no write of its own: net/http sends its head now
	})
}

type checkedWriter struct {
	http.ResponseWriter
	t       *testing.T
	r       *http.Request
	checked bool
}

func (c *checkedWriter) check() {
	if c.checked {
		return
	}
	c.checked = true
	crit := strings.HasPrefix(c.r.URL.EscapedPath(), "/crit/")
	for k, v := range httpapi.Security {
		got := c.Header().Values(k)
		if k == "Content-Security-Policy" && strings.HasPrefix(c.r.URL.EscapedPath(), "/page/") {
			v = pagePolicy
			if c.r.URL.EscapedPath() == "/page/" {
				v = listPolicy
			} else if c.Header().Get("Connection-Allowlist") != "" {
				v = scriptPolicy
			}
		}
		if len(got) > 1 || !(crit && k == "Content-Security-Policy") && (len(got) != 1 || got[0] != v) {
			c.t.Errorf("%s %s answered with %s %q, want %q once", c.r.Method, c.r.URL.Path, k, got, v)
		}
	}
}

func (c *checkedWriter) WriteHeader(code int) { c.check(); c.ResponseWriter.WriteHeader(code) }
func (c *checkedWriter) Write(b []byte) (int, error) {
	c.check()
	return c.ResponseWriter.Write(b)
}
func (c *checkedWriter) Unwrap() http.ResponseWriter { return c.ResponseWriter } // flushes, deadlines, the WS's hijack

func waitUntil(t *testing.T, timeout time.Duration, what string, ok func() bool) {
	t.Helper()
	for end := time.Now().Add(timeout); !ok(); time.Sleep(10 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatalf("timed out waiting until %s", what)
		}
	}
}

// clockWaiting waits until something waits d from now on clk (what names it).
func clockWaiting(t *testing.T, clk *fakeherdr.FakeClock, what string, d time.Duration) {
	t.Helper()
	waitUntil(t, 10*time.Second, what+" waits "+d.String(), func() bool { return clk.Pending(d) })
}

// pass moves clk d on once something waits d from now on it (what names that).
func pass(t *testing.T, clk *fakeherdr.FakeClock, what string, d time.Duration) {
	t.Helper()
	clockWaiting(t, clk, what, d)
	clk.Advance(d)
}

// background requests the bridge sends on its own (state, seqs, accounts)
var backgroundMethods = []string{"events.subscribe", "session.snapshot", "agent.list", "pane.process_info"}

// sent is the methods of the requests herdr got from the n-th on, minus background ones.
func (b *testBridge) sent(n int) []string {
	var out []string
	for _, r := range b.fake.Requests()[n:] {
		if !slices.Contains(backgroundMethods, r.Method) {
			out = append(out, r.Method)
		}
	}
	return out
}

func (b *testBridge) do(t *testing.T, method, path, token string, body []byte) (int, string, http.Header) {
	t.Helper()
	req, err := http.NewRequest(method, b.http.URL+path, bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("%s %s: %v", method, path, err)
	}
	defer res.Body.Close()
	out, _ := io.ReadAll(res.Body)
	return res.StatusCode, string(out), res.Header
}

func (b *testBridge) dial(t *testing.T, opts *websocket.DialOptions) (*websocket.Conn, *http.Response, error) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if opts == nil {
		opts = &websocket.DialOptions{}
	}
	opts.Subprotocols = []string{"yoicks", "yoicks.token." + b.token} // as the web UI sends it: never in the URL
	c, res, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(b.http.URL, "http")+"/ws", opts)
	if err == nil && c.Subprotocol() != "yoicks" { // the answer names the app's, never the token's
		t.Errorf("/ws answered the subprotocol %q, want yoicks", c.Subprotocol())
	}
	return c, res, err
}

// server.bg: a test's Wait may overlap a Go from none in flight, as a Desk's status change, which shows a PC
// notification, comes whenever its turn ends (a sync.WaitGroup has the race detector refuse that); and Wait still waits
// for what is in flight.
func TestBgWaitDuringGo(t *testing.T) {
	var g bgGroup
	var ran atomic.Bool
	release := make(chan struct{})
	g.Go(func() { <-release; ran.Store(true) })
	go close(release)
	g.Wait()
	if !ran.Load() {
		t.Error("Wait returned while one was in flight")
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		for range 10_000 {
			g.Go(func() {})
		}
	}()
	for range 1000 {
		g.Wait()
	}
	<-done
	g.Wait()
}

// Every route of the table needs the token (a path filled in for its pattern), and one that isn't there, and /ws, never in
// the query string; /healthz and the web UI don't.
func TestEveryAPIRouteAndTheWSNeedTheToken(t *testing.T) {
	b := startBridge(t, desk.Config{}, nil, nil)
	n := len(b.fake.Requests())
	wrong := strings.Repeat("0", len(b.token))
	fill := strings.NewReplacer(`([^/]+)`, "x", `(\w+)`, "read", `([0-9a-f]{16})`, "0123456789abcdef", `([0-9a-f]{32})`, strings.Repeat("a", 32), "^", "", "$", "")
	for _, r := range slices.Concat(routes, []route{{"GET", "/api/nope", nil, nil}}) {
		path := r.path
		if r.pattern != nil {
			path = regexp.MustCompile(`\((\w+)\|[^)]*\)`).ReplaceAllString(fill.Replace(r.pattern.String()), "$1")
		}
		for _, tok := range []string{"", wrong} {
			if status, body, _ := b.do(t, cmp.Or(r.method, "POST"), path, tok, []byte(`{}`)); status != 401 || !strings.Contains(body, `"unauthorized"`) ||
				r.pattern != nil && !r.pattern.MatchString(path) {
				t.Errorf("%s %s with token %q: %d %s, want 401", r.method, path, tok, status, body)
			}
		}
	}
	if got := b.sent(n); len(got) != 0 {
		t.Errorf("herdr got %v from unauthorized requests", got)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if _, res, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(b.http.URL, "http")+"/ws", nil); err == nil || res == nil || res.StatusCode != 401 {
		t.Errorf("/ws without a token: %v %v, want a 401", res, err)
	}
	// open on purpose: the health check and the web UI
	if status, body, _ := b.do(t, "GET", "/healthz", "", nil); status != 200 || body != `{"ok":true,"herdrConnected":true}` {
		t.Errorf("/healthz: %d %s", status, body)
	}
	if status, body, _ := b.do(t, "GET", "/", "", nil); status != 200 || body != "<!doctype html>" {
		t.Errorf("/: %d %s", status, body)
	}
	if status, _, _ := b.do(t, "GET", "/api/state", b.token, nil); status != 200 {
		t.Errorf("/api/state with the token: %d", status)
	}
	// the token in the query string is no token: it is where access logs keep it
	if status, _, _ := b.do(t, "GET", "/api/state?token="+b.token, "", nil); status != 401 {
		t.Errorf("/api/state with ?token=: %d, want 401", status)
	}
	if _, res, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(b.http.URL, "http")+"/ws?token="+b.token, nil); err == nil || res == nil || res.StatusCode != 401 {
		t.Errorf("/ws?token=: %v %v, want a 401", res, err)
	}
}

// Every answer but a review's page carries the app's security headers: the web UI's files, the API's answers and
// refusals, /healthz and the WS's refusal. A review's page has a CSP of its own (internal/review), which a second one
// would only narrow.
func TestSecurityHeaders(t *testing.T) {
	b := startBridge(t, desk.Config{}, nil, nil)
	want := map[string]string{
		"Content-Security-Policy": "script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
		"X-Content-Type-Options":  "nosniff",
		"Referrer-Policy":         "no-referrer",
	}
	check := func(what string, status, wantStatus int, h http.Header) {
		t.Helper()
		if status != wantStatus {
			t.Errorf("%s: %d, want %d", what, status, wantStatus)
		}
		for k, v := range want {
			if got := h.Values(k); len(got) != 1 || got[0] != v {
				t.Errorf("%s: %s %q, want %q", what, k, got, v)
			}
		}
	}
	for _, c := range []struct {
		method, path, token string
		status              int
	}{
		{"GET", "/", "", 200},
		{"HEAD", "/index.html", "", 200},
		{"GET", "/assets/nope.js", "", 404},
		{"GET", "/healthz", "", 200},
		{"GET", "/api/state", b.token, 200},
		{"GET", "/api/state", "", 401},
		{"GET", "/api/nope", b.token, 404},
		{"POST", "/api/agents", b.token, 400},
	} {
		status, _, h := b.do(t, c.method, c.path, c.token, nil)
		check(c.method+" "+c.path, status, c.status, h)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	upgrade := func(path string) *http.Response {
		t.Helper()
		_, res, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(b.http.URL, "http")+path, nil)
		if err == nil || res == nil {
			t.Fatalf("upgrade %s: %v %v", path, res, err)
		}
		return res
	}
	res := upgrade("/ws")
	check("/ws without a token", res.StatusCode, 401, res.Header)
	res = upgrade("/crit/0123456789abcdef/") // refused before a review sees it
	check("an upgrade on a review's path", res.StatusCode, 404, res.Header)
	// a review's own answer: nosniff and no referrer, and its CSP over the app's
	want["Content-Security-Policy"] = "sandbox"
	status, _, h := b.do(t, "GET", "/crit/0123456789abcdef/", "", nil)
	check("a review's path", status, 404, h)
}

// herdr drops the connection without an answer on an invalid enum, so these are refused before herdr sees anything.
func TestInvalidRequestsNeverReachHerdr(t *testing.T) {
	b := startBridge(t, desk.Config{}, nil, nil)
	n := len(b.fake.Requests())
	for _, c := range []struct {
		method, path, body string
		status             int
	}{
		{"GET", "/api/panes/p1/read?source=bogus", "", 400},
		{"GET", "/api/panes/p1/read?format=html", "", 400},
		{"GET", "/api/panes/p1/read?lines=-1", "", 400},
		{"GET", "/api/panes/p1/read?lines=abc", "", 400},
		{"POST", "/api/panes/p1/input", `{"press":"12"}`, 400},
		{"POST", "/api/panes/p1/input", `{"press":2}`, 400},
		{"POST", "/api/panes/p1/input", `{"press":"1","expect_prompt":3}`, 400},
		{"POST", "/api/panes/p1/input", `{"keys":"enter"}`, 400},
		{"POST", "/api/panes/p1/input", `{"keys":[1]}`, 400},
		{"POST", "/api/panes/p1/input", `{"text":5}`, 400},
		{"POST", "/api/panes/p1/input", `{"enter":"true"}`, 400},
		{"POST", "/api/panes/p1/input", `{"clear":null}`, 400},
		{"POST", "/api/panes/p1/scroll", `{"direction":"left"}`, 400},
		{"POST", "/api/panes/p1/scroll", `{"direction":{}}`, 400},
		{"POST", "/api/panes/p1/rename", `{"name":"!!!"}`, 400},
		{"POST", "/api/agents", `{"profile":"bash"}`, 400},
		{"POST", "/api/agents", `{"profile":"claude","worktree":"x"}`, 400},
		{"POST", "/api/agents", `{"profile":"claude","name":5}`, 400},
		{"POST", "/api/agents/p1/send", `{"text":""}`, 400},
		{"GET", "/api/panes/%FF/read", "", 400},
		{"DELETE", "/api/panes/%FF", "", 400},
		{"POST", "/api/agents/%FF/send", "", 400},
		{"POST", "/api/orchestrators/%FF/start", "", 404},
		{"GET", "/api/orchestrators/nobody/activity", "", 404},
		{"POST", "/api/orchestrators/%FF/schedules/x/run", "", 404},
		{"POST", "/api/orchestrators/nope/start", "", 404},
		{"GET", "/api/panes/p1/input", "", 404},
	} {
		if status, body, _ := b.do(t, c.method, c.path, b.token, []byte(c.body)); status != c.status {
			t.Errorf("%s %s %s: %d %s, want %d", c.method, c.path, c.body, status, body, c.status)
		}
	}
	if got := b.sent(n); len(got) != 0 {
		t.Errorf("herdr got %v", got)
	}
}

func TestBodyLimitIs64KB(t *testing.T) {
	b := startBridge(t, desk.Config{}, nil, nil)
	n := len(b.fake.Requests())
	text := func(size int) []byte { return []byte(`{"text":"` + strings.Repeat("x", size-11) + `"}`) }
	if status, body, _ := b.do(t, "POST", "/api/panes/p1/input", b.token, text(64*1024+1)); status != 413 || len(b.sent(n)) != 0 {
		t.Errorf("64 KB + 1: %d %s, want 413; herdr got %v", status, body, b.sent(n))
	}
	if status, body, _ := b.do(t, "POST", "/api/panes/p1/input", b.token, text(64*1024)); status != 200 {
		t.Errorf("64 KB: %d %s, want 200", status, body)
	}
}

func readMsg(t *testing.T, c *websocket.Conn) map[string]any {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_, data, err := c.Read(ctx)
	if err != nil {
		t.Fatalf("reading a WS message: %v", err)
	}
	var m map[string]any
	json.Unmarshal(data, &m)
	return m
}

// readUntil reads WS messages until one of type typ arrives.
func readUntil(t *testing.T, c *websocket.Conn, typ string) map[string]any {
	t.Helper()
	for {
		if m := readMsg(t, c); m["type"] == typ {
			return m
		}
	}
}

func write(t *testing.T, c *websocket.Conn, msg string) {
	t.Helper()
	if err := c.Write(context.Background(), websocket.MessageText, []byte(msg)); err != nil {
		t.Fatal(err)
	}
}

func TestWSDeflatePingAndReadLimit(t *testing.T) {
	b := startBridge(t, desk.Config{}, nil, nil)
	c, res, err := b.dial(t, &websocket.DialOptions{CompressionMode: websocket.CompressionContextTakeover})
	if err != nil {
		t.Fatal(err)
	}
	defer c.CloseNow()
	if ext := res.Header.Get("Sec-WebSocket-Extensions"); !strings.Contains(ext, "permessage-deflate") {
		t.Errorf("deflate not negotiated: %q", ext)
	}
	if m := readMsg(t, c); m["type"] != "state" {
		t.Errorf("first message: %v, want the state", m["type"])
	}
	write(t, c, `{"type":"ping"}`)
	readUntil(t, c, "pong")
	write(t, c, strings.Repeat(" ", 64*1024+1))
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for {
		if _, _, err := c.Read(ctx); err != nil {
			if websocket.CloseStatus(err) != websocket.StatusMessageTooBig {
				t.Errorf("a message over 64 KB: %v, want close 1009", err)
			}
			return
		}
	}
}

func TestWSPaneWatch(t *testing.T) {
	clock := fakeherdr.NewFakeClock()
	b := startBridge(t, desk.Config{}, func(m string, p json.RawMessage) (fakeherdr.Reply, bool) {
		if m == "pane.read" {
			if strings.Contains(string(p), `"gone"`) {
				return fakeherdr.Reply{Code: "not_found", Message: "no pane"}, true
			}
			return fakeherdr.Reply{Result: map[string]any{"read": map[string]any{"text": "screen"}}}, true
		}
		return fakeherdr.Reply{}, false
	}, func(s *server) { s.clock = clock })
	c, _, err := b.dial(t, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer c.CloseNow()
	write(t, c, `{"type":"watch_pane","paneId":"p1"}`)
	if m := readUntil(t, c, "pane_output"); m["paneId"] != "p1" || m["ansi"] != "screen" || m["appScroll"] != false {
		t.Errorf("pane_output: %v", m)
	}
	reads := func() int { return len(slices.DeleteFunc(b.sent(0), func(m string) bool { return m != "pane.read" })) }
	pass(t, clock, "the watch", paneWatchInterval) // it looks again
	waitUntil(t, 5*time.Second, "the second look", func() bool { return reads() == 2 })
	write(t, c, `{"type":"unwatch_pane"}`)
	write(t, c, `{"type":"ping"}`) // handled in order: by the pong, the unwatch was
	readUntil(t, c, "pong")
	before := reads()
	clock.Advance(2 * paneWatchInterval)
	if after := reads(); after != before {
		t.Errorf("pane.read went on after unwatch_pane: %d, then %d", before, after)
	}
	// a pane that fails to read and is gone from the state: told once, watch over
	write(t, c, `{"type":"watch_pane","paneId":"gone"}`)
	if m := readUntil(t, c, "pane_gone"); m["paneId"] != "gone" {
		t.Errorf("pane_gone: %v", m)
	}
}

// A pane scrolled up on the desktop (to read a long reply, say): herdr's visible read is that old viewport, not the
// prompt waiting at the bottom. Every screen read (REST, the press verify, the WS watch) reads the bottom instead
// (herdr.ScreenRead).
func TestScrolledPaneReadsTheBottomScreen(t *testing.T) {
	menu := " ☐ Pick\n\nWhich?\n\n❯ 1. apple\n  2. banana\n\nEnter to select · Esc to cancel"
	b := startBridge(t, desk.Config{}, func(m string, p json.RawMessage) (fakeherdr.Reply, bool) {
		switch m {
		case "pane.get":
			return fakeherdr.Reply{Result: map[string]any{"pane": map[string]any{"pane_id": "p1", "agent": "claude",
				"scroll": map[string]any{"offset_from_bottom": 30, "max_offset_from_bottom": 69, "viewport_rows": 8}}}}, true
		case "pane.read":
			text := "| row 12 of a long table |" // the scrolled-up viewport
			if strings.Contains(string(p), `"source":"recent"`) && strings.Contains(string(p), `"lines":8`) && strings.Contains(string(p), `"format":"ansi"`) ||
				strings.Contains(string(p), `"source":"detection"`) {
				text = menu
			}
			return fakeherdr.Reply{Result: map[string]any{"read": map[string]any{"text": text}}}, true
		}
		return fakeherdr.Reply{}, false
	}, nil)
	if _, body, _ := b.do(t, "GET", "/api/panes/p1/read?source=visible&format=ansi", b.token, nil); !strings.Contains(body, "Which?") {
		t.Errorf("read: %s, want the bottom screen", body)
	}
	// text: herdr's detection, never a recent text read (which can capture history)
	if _, body, _ := b.do(t, "GET", "/api/panes/p1/read?source=visible", b.token, nil); !strings.Contains(body, "Which?") {
		t.Errorf("text read: %s, want the bottom screen", body)
	}
	press, _ := json.Marshal(map[string]any{"press": "1", "expect_prompt": question.PromptIdentity(menu)})
	if status, body, _ := b.do(t, "POST", "/api/panes/p1/input", b.token, press); status != 200 {
		t.Errorf("press: %d %s, want the bottom screen's prompt verified", status, body)
	}
	c, _, err := b.dial(t, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer c.CloseNow()
	write(t, c, `{"type":"watch_pane","paneId":"p1"}`)
	if m := readUntil(t, c, "pane_output"); m["ansi"] != menu {
		t.Errorf("pane_output: %v, want the bottom screen", m["ansi"])
	}
}

// Without pane.get (the screen's size) the press can't read the live screen, and visible may be a stale viewport, so it
// refuses instead of verifying against that.
func TestPressRefusedWithoutScrollState(t *testing.T) {
	menu := " ☐ Pick\n\nWhich?\n\n❯ 1. apple\n  2. banana\n\nEnter to select · Esc to cancel"
	b := startBridge(t, desk.Config{}, func(m string, p json.RawMessage) (fakeherdr.Reply, bool) {
		switch m {
		case "pane.get":
			return fakeherdr.Reply{Code: "internal", Message: "boom"}, true
		case "pane.read":
			return fakeherdr.Reply{Result: map[string]any{"read": map[string]any{"text": menu}}}, true
		}
		return fakeherdr.Reply{}, false
	}, nil)
	n := len(b.fake.Requests())
	press, _ := json.Marshal(map[string]any{"press": "1", "expect_prompt": question.PromptIdentity(menu)})
	if status, _, _ := b.do(t, "POST", "/api/panes/p1/input", b.token, press); status == 200 {
		t.Error("press verified without the pane's scroll state")
	}
	if slices.Contains(b.sent(n), "pane.send_text") {
		t.Error("the digit went out")
	}
}

func TestWSTranscriptWatch(t *testing.T) {
	clock := fakeherdr.NewFakeClock()
	transcript.Home = t.TempDir()
	t.Cleanup(func() { transcript.Home = realHome }) // after the bridge's own cleanup, its lookups done
	cwd := "/work/repo"
	dir := filepath.Join(transcript.Home, ".claude", "projects", transcript.Slug(cwd))
	os.MkdirAll(dir, 0o755)
	line := func(text string) string {
		return `{"type":"user","timestamp":"2026-11-24T00:00:00.000Z","message":{"role":"user","content":"` + text + `"}}` + "\n"
	}
	sessA, sessB := "aaaa-1", "bbbb-2"
	os.WriteFile(filepath.Join(dir, sessA+".jsonl"), []byte(line("one")), 0o644)
	os.WriteFile(filepath.Join(dir, sessB+".jsonl"), []byte(line("fresh")), 0o644)
	var mu sync.Mutex
	session := sessA
	b := startBridge(t, desk.Config{}, func(m string, _ json.RawMessage) (fakeherdr.Reply, bool) {
		if m != "pane.get" {
			return fakeherdr.Reply{}, false
		}
		mu.Lock()
		defer mu.Unlock()
		pane := map[string]any{"pane_id": "p1", "agent": "claude", "cwd": cwd}
		if session != "" {
			pane["agent_session"] = map[string]any{"source": "herdr:claude", "value": session}
		}
		return fakeherdr.Reply{Result: map[string]any{"pane": pane}}, true
	}, func(s *server) { s.clock = clock })
	c, _, err := b.dial(t, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		c.CloseNow()
		waitUntil(t, 5*time.Second, "the WS client is gone", func() bool {
			b.srv.bmu.Lock()
			defer b.srv.bmu.Unlock()
			return len(b.srv.clients) == 0
		})
	}()
	texts := func(m map[string]any) (out []string) {
		items, _ := m["items"].([]any)
		for _, it := range items {
			out = append(out, it.(map[string]any)["text"].(string))
		}
		return out
	}
	// n looks, each a poll interval after the last
	looks := func(n int) {
		for range n {
			pass(t, clock, "the watch", transcriptWatchInterval)
		}
	}
	write(t, c, `{"type":"watch_transcript","paneId":"p1"}`)
	if m := readUntil(t, c, "transcript_items"); m["reset"] != true || m["sessionId"] != sessA || !slices.Equal(texts(m), []string{"one"}) {
		t.Errorf("first: %v", m)
	}
	f, _ := os.OpenFile(filepath.Join(dir, sessA+".jsonl"), os.O_APPEND|os.O_WRONLY, 0)
	f.WriteString(line("two"))
	f.Close()
	pass(t, clock, "the watch", transcriptWatchInterval) // its next look tails the file
	if m := readUntil(t, c, "transcript_items"); m["reset"] != false || !slices.Equal(texts(m), []string{"two"}) {
		t.Errorf("appended: %v", m)
	}
	mu.Lock()
	session = sessB // /clear: a new session file
	mu.Unlock()
	looks(4) // a resolve again 5 s after the last
	if m := readUntil(t, c, "transcript_items"); m["reset"] != true || m["sessionId"] != sessB || !slices.Equal(texts(m), []string{"fresh"}) {
		t.Errorf("after a session switch: %v", m)
	}
	mu.Lock()
	session = ""
	mu.Unlock()
	looks(5)
	if m := readUntil(t, c, "transcript_items"); m["available"] != false || m["reset"] != true {
		t.Errorf("no session: %v", m)
	}
}

// Broadcasts racing each other (an event push, the minute timer, an account answer) still leave the newest state as the
// last one sent.
func TestConcurrentBroadcastsEndWithTheLatestState(t *testing.T) {
	var latest atomic.Pointer[model.State] // the States the server reads, the test's own
	b := startBridge(t, desk.Config{}, nil, func(s *server) { s.state = latest.Load })
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	c := &wsClient{srv: b.srv, ctx: ctx, cancel: cancel, queue: make(chan []byte, 1000)}
	b.srv.bmu.Lock()
	b.srv.clients[c] = struct{}{}
	b.srv.bmu.Unlock()
	base := b.srv.client.State()
	var wg sync.WaitGroup
	for i := range 50 {
		wg.Go(func() {
			label := strings.Repeat("x", i+1)
			n := *base
			n.Workspaces = []*model.WorkspaceNode{{WorkspaceID: "w1", Label: label, Tabs: []*model.TabNode{}}}
			latest.Store(&n)
			b.srv.broadcastState()
		})
	}
	wg.Wait()
	var last []byte
	for len(c.queue) > 0 {
		last = <-c.queue
	}
	want, _ := model.MarshalRaw(model.WsStateMessage{Type: "state", State: b.srv.clientState(latest.Load())})
	if !bytes.Equal(last, want) {
		t.Errorf("the last state sent isn't the latest:\n%s\nwant\n%s", last, want)
	}
}

// An agent whose Claude account can't be told is left as it is: nothing opened or closed.
func TestClearRefusesAnAgentOfUnknownAccount(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("accounts are read from /proc")
	}
	b := startBridge(t, desk.Config{}, func(m string, _ json.RawMessage) (fakeherdr.Reply, bool) {
		switch m {
		case "agent.get":
			return fakeherdr.Reply{Result: map[string]any{"agent": map[string]any{"pane_id": "p1", "agent": "claude", "cwd": "/tmp"}}}, true
		case "pane.process_info": // the shell itself in the foreground: no agent process to read
			return fakeherdr.Reply{Result: map[string]any{"process_info": map[string]any{"shell_pid": 7, "foreground_process_group_id": 7}}}, true
		}
		return fakeherdr.Reply{}, false
	}, nil)
	n := len(b.fake.Requests())
	status, body, _ := b.do(t, "POST", "/api/agents/p1/clear", b.token, nil)
	if status != 409 || !strings.Contains(body, `"account_unknown"`) {
		t.Errorf("clear: %d %s, want 409 account_unknown", status, body)
	}
	if got := b.sent(n); !slices.Equal(got, []string{"agent.get"}) {
		t.Errorf("herdr got %v, want only the agent.get", got)
	}
}

// The program an agent runs comes from its named launch profile only, never from the request.
func TestStartAgentRunsOnlyTheProfilesProgram(t *testing.T) {
	var mu sync.Mutex
	var started map[string]any
	b := startBridge(t, desk.Config{LaunchProfiles: map[string]desk.LaunchProfile{"claude": {Argv: []string{"claude", "--flag"}}}},
		func(m string, p json.RawMessage) (fakeherdr.Reply, bool) {
			switch m {
			case "tab.create":
				return fakeherdr.Reply{Result: map[string]any{"root_pane": map[string]any{"pane_id": "p10"}}}, true
			case "agent.start":
				mu.Lock()
				json.Unmarshal(p, &started)
				mu.Unlock()
				return fakeherdr.Reply{Result: map[string]any{"agent": map[string]any{"pane_id": "p10", "agent": "claude"}}}, true
			}
			return fakeherdr.Reply{}, false
		}, nil)
	status, body, _ := b.do(t, "POST", "/api/agents", b.token,
		[]byte(`{"profile":"claude","argv":["sh"],"command":"rm -rf /","args":["x"],"kind":"sh","cwd":"/tmp"}`))
	if status != 200 {
		t.Fatalf("start: %d %s", status, body)
	}
	mu.Lock()
	defer mu.Unlock()
	if started["kind"] != "claude" || !slices.Equal(toStrings(started["args"]), []string{"--flag"}) {
		t.Errorf("agent.start got %v", started)
	}
	if p, _ := b.srv.profiles.Get("p10"); p != "claude" {
		t.Errorf("the pane's profile wasn't recorded: %q", p)
	}
}

func toStrings(v any) []string {
	var out []string
	for _, x := range v.([]any) {
		out = append(out, x.(string))
	}
	return out
}

// A stopped orchestrator's Desk lists the agents of the account it would run under: once that account is found (in the
// background), its agents are a list, never null.
func TestStoppedOrchestratorAgents(t *testing.T) {
	dir := t.TempDir()
	b := startBridge(t, desk.Config{Orchestrators: []desk.OrchestratorDef{desk.OrchestratorDef{Name: "o", Env: map[string]string{"CLAUDE_CONFIG_DIR": dir}}.In(dir)}}, nil, nil)
	waitUntil(t, 5*time.Second, "the stopped orchestrator's agents are known", func() bool {
		v := b.srv.clientState(b.srv.client.State()).Orchestrators[0]
		return v.PaneID == nil && v.Agents != nil
	})
}

// A client that stops reading is dropped once its queue is full, and the others get every message; an alert's log line
// counts the queues that took it.
func TestAStuckWSClientIsDroppedAndOthersAreNot(t *testing.T) {
	b := startBridge(t, desk.Config{}, nil, nil)
	logged := captureLog(t)
	newClient := func() *wsClient {
		ctx, cancel := context.WithCancel(context.Background())
		return &wsClient{srv: b.srv, ctx: ctx, cancel: cancel, queue: make(chan []byte, wsSendQueue)}
	}
	stuck, live := newClient(), newClient()
	b.srv.bmu.Lock()
	b.srv.clients[stuck], b.srv.clients[live] = struct{}{}, struct{}{}
	b.srv.bmu.Unlock()
	got, alerted := 0, false
	for i := 0; i <= wsSendQueue+10; i++ {
		if i < wsSendQueue+10 {
			b.srv.broadcastAgentStatus(model.StatusChange{PaneID: "p1", From: "idle", To: "working"}, b.srv.client.State())
		} else {
			b.srv.broadcastAlert(desk.OrchestratorDef{Name: "h1"}, "exited", "Claude Code exited")
		}
		for len(live.queue) > 0 { // what is queued so far (a state push may have come in too)
			m := <-live.queue
			got++
			alerted = alerted || strings.Contains(string(m), `"orchestrator_alert"`)
		}
	}
	if stuck.ctx.Err() == nil || live.ctx.Err() != nil || got < wsSendQueue+11 || !alerted {
		t.Errorf("the stuck one dropped: %v; the reading one: cancelled %v, got %d, the alert %v", stuck.ctx.Err() != nil, live.ctx.Err(), got, alerted)
	}
	if !strings.Contains(logged.String(), "[alert] h1 exited: queued for 1 client(s)") {
		t.Errorf("log: %q", logged)
	}
}
