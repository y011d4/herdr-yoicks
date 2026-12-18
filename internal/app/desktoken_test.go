package app

// A Desk-scoped token (yoicks desk-token): that Desk's slice of the state, the WS and the transcripts, and its send;
// every other route refused before it does anything. The full token is unaffected.

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/y011d4/herdr-yoicks/internal/desk"
	"github.com/y011d4/herdr-yoicks/internal/httpapi"
	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/internal/transcript"
	"github.com/y011d4/herdr-yoicks/tools/fakeherdr"
)

type deskTokenBridge struct {
	*testBridge
	defs map[string]desk.OrchestratorDef
}

// startDeskTokens runs a bridge with two Desks, h1 and h2, on two Claude accounts, and a worker of each account with a
// transcript: a1 (h1's account) and b1 (h2's). The world's p1 and p2 are agents whose account can't be told, p3 a shell.
func startDeskTokens(t *testing.T) *deskTokenBridge {
	t.Helper()
	needsAccounts(t)
	transcript.Home = t.TempDir()
	t.Cleanup(func() { transcript.Home = realHome }) // after the bridge's own cleanup, its lookups done
	data := t.TempDir()
	defs := map[string]desk.OrchestratorDef{}
	var list []desk.OrchestratorDef
	for _, n := range []string{"h1", "h2"} {
		d := desk.OrchestratorDef{Name: n, Env: map[string]string{"CLAUDE_CONFIG_DIR": t.TempDir()}}.In(data)
		defs[n] = d
		list = append(list, d)
	}
	b := startBridge(t, desk.Config{StateDir: t.TempDir(), DataDir: data, Orchestrators: list}, nil, nil)
	for id, n := range map[string]string{"a1": "h1", "b1": "h2"} {
		cfg, cwd, session := defs[n].Env["CLAUDE_CONFIG_DIR"], "/work/"+id, "5e55-"+id
		dir := filepath.Join(cfg, "projects", transcript.Slug(cwd))
		os.MkdirAll(dir, 0o700)
		os.WriteFile(filepath.Join(dir, session+".jsonl"), []byte(`{"type":"user","timestamp":"2026-11-24T00:00:00.000Z","message":{"role":"user","content":"the task of `+id+`"}}`+"\n"), 0o600)
		b.world.Add(fakeherdr.Pane{ID: id, Tab: "t" + id, Workspace: "w" + id, Agent: "claude", Status: "idle", Name: "w-" + id,
			Cwd: cwd, Session: session, Pid: standIn(t, "CLAUDE_CONFIG_DIR="+cfg)})
	}
	b.srv.client.Refresh()
	waitUntil(t, 10*time.Second, "a1's and b1's accounts", func() bool {
		a := b.srv.accounts.Accounts()
		return a["a1"] != nil && a["b1"] != nil
	})
	return &deskTokenBridge{b, defs}
}

// deskToken makes a Desk-scoped token for name as yoicks desk-token does: its value, read from the file it went to.
func (b *deskTokenBridge) deskToken(t *testing.T, name string) string {
	t.Helper()
	file := filepath.Join(t.TempDir(), "token")
	if err := httpapi.NewDeskToken(file, b.defs[name].StateFile(httpapi.DeskTokenFile)); err != nil {
		t.Fatal(err)
	}
	tok, err := os.ReadFile(file)
	if err != nil || !httpapi.TokenFormat.Match(tok) {
		t.Fatalf("the token file: %v, %d bytes", err, len(tok))
	}
	return string(tok)
}

func (b *deskTokenBridge) dialWith(t *testing.T, token string) (*websocket.Conn, error) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	c, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(b.http.URL, "http")+"/ws",
		&websocket.DialOptions{Subprotocols: []string{"yoicks", "yoicks.token." + token}})
	if err == nil {
		t.Cleanup(func() { c.CloseNow() })
	}
	return c, err
}

// sliceOf is what a state answer (or a WS state message's state) shows: its Desks, its panes, the keys of its
// purposes and models, its stale config keys and crit reviews.
func sliceOf(t *testing.T, raw []byte) (desks, panes, keyed []string, rest int) {
	t.Helper()
	var st struct {
		Orchestrators []struct{ Name string } `json:"orchestrators"`
		Workspaces    []struct {
			Tabs []struct{ Panes []struct{ PaneID string } }
		} `json:"workspaces"`
		Purposes    map[string]string `json:"purposes"`
		Models      map[string]string `json:"models"`
		ConfigStale []string          `json:"configStale"`
		CritReviews []any             `json:"critReviews"`
	}
	if err := json.Unmarshal(raw, &st); err != nil {
		t.Fatalf("%v: %s", err, raw)
	}
	for _, d := range st.Orchestrators {
		desks = append(desks, d.Name)
	}
	for _, ws := range st.Workspaces {
		for _, tab := range ws.Tabs {
			for _, p := range tab.Panes {
				panes = append(panes, p.PaneID)
			}
		}
	}
	for id := range st.Purposes {
		keyed = append(keyed, id)
	}
	for id := range st.Models {
		keyed = append(keyed, id)
	}
	return desks, panes, keyed, len(st.ConfigStale) + len(st.CritReviews)
}

// A Desk's token reads its Desk's slice of the state and the transcripts of its Desk and its account's agents, and
// sends its Desk text; nothing of another Desk or account, and no other route, of any method, even for its own Desk:
// those are refused (403) before they do anything.
func TestDeskTokenReachesOnlyItsDesk(t *testing.T) {
	b := startDeskTokens(t)
	tok := b.deskToken(t, "h1")
	b.deskToken(t, "h2") // another Desk's token beside it changes nothing

	status, body, _ := b.do(t, "GET", "/api/state", tok, nil)
	if desks, panes, keyed, rest := sliceOf(t, []byte(body)); status != 200 || !slices.Equal(desks, []string{"h1"}) ||
		!slices.Equal(panes, []string{"a1"}) || slices.ContainsFunc(keyed, func(id string) bool { return id != "a1" }) || rest != 0 {
		t.Errorf("its state: %d %v %v %v %d", status, desks, panes, keyed, rest)
	}

	for path, want := range map[string]int{
		"/api/panes/hl:h1/transcript": 200, "/api/panes/a1/transcript": 200, // its own, its account's worker
		"/api/panes/hl:h2/transcript": 403, "/api/panes/b1/transcript": 403, // another Desk's, another account's
		"/api/panes/p1/transcript": 403, "/api/panes/p3/transcript": 403, "/api/panes/nope/transcript": 403, // none it can tell
	} {
		status, body, _ := b.do(t, "GET", path, tok, nil)
		if status != want || want == 200 && path == "/api/panes/a1/transcript" && !strings.Contains(body, "the task of a1") ||
			want == 403 && strings.Contains(body, "the task of") {
			t.Errorf("GET %s: %d %s, want %d", path, status, body, want)
		}
	}
	// a pane its account's by its foreground process (a wrapper, say), whose transcript is in another account's
	// projects (the default one's): none served
	dir := filepath.Join(transcript.Home, ".claude", "projects", transcript.Slug("/work/x1")) // startDeskTokens' own home
	os.MkdirAll(dir, 0o700)
	os.WriteFile(filepath.Join(dir, "5e55-x1.jsonl"), []byte(`{"type":"user","timestamp":"2026-11-24T00:00:00.000Z","message":{"role":"user","content":"the task of x1"}}`+"\n"), 0o600)
	b.world.Add(fakeherdr.Pane{ID: "x1", Tab: "tx1", Workspace: "wx1", Agent: "claude", Status: "idle", Name: "w-x1", Cwd: "/work/x1",
		Session: "5e55-x1", Pid: standIn(t, "CLAUDE_CONFIG_DIR="+b.defs["h1"].Env["CLAUDE_CONFIG_DIR"])})
	if status, body, _ := b.do(t, "GET", "/api/panes/x1/transcript", b.token, nil); status != 200 || !strings.Contains(body, "the task of x1") {
		t.Fatalf("x1's transcript with the full token: %d %s", status, body)
	}
	if status, body, _ := b.do(t, "GET", "/api/panes/x1/transcript", tok, nil); status != 200 || strings.Contains(body, "the task of") {
		t.Errorf("x1's transcript: %d %s, want none", status, body)
	}

	// its Desk's send, text only, answered as the full token's is (its Desk is stopped)
	wantStatus, wantBody, _ := b.do(t, "POST", "/api/orchestrators/h1/send", b.token, []byte(`{"text":"a note"}`))
	if status, body, _ := b.do(t, "POST", "/api/orchestrators/h1/send", tok, []byte(`{"text":"a note"}`)); status != wantStatus || body != wantBody || status == 403 {
		t.Errorf("its send: %d %s, want the full token's %d %s", status, body, wantStatus, wantBody)
	}
	for _, sent := range []string{`{"text":"a note","question":"q1"}`, `{"text":"a note","answers":{}}`, `{"text":"a note","images":[]}`,
		`{"text":"/compact"}`, `{"text":" \n!ls"}`, `{"text":1}`} {
		if status, _, _ := b.do(t, "POST", "/api/orchestrators/h1/send", tok, []byte(sent)); status != 403 {
			t.Errorf("its send of %s: %d, want 403", sent, status)
		}
	}

	// every route else, of every method, refused before it does anything: herdr asked nothing; its own Desk named
	n := len(b.fake.Requests())
	allowed := func(method, path string) bool {
		return method == "GET" && (path == "/api/state" || strings.HasSuffix(path, "/transcript")) ||
			method == "POST" && path == "/api/orchestrators/h1/send"
	}
	fill := strings.NewReplacer(`([^/]+)`, "h1", `(\w+)`, "read", `([0-9a-f]{16})`, "0123456789abcdef", "^", "", "$", "")
	alt := regexp.MustCompile(`\((\w+(?:\|\w+)+)\)`)
	var paths []string
	for _, r := range routes {
		if r.pattern == nil {
			paths = append(paths, r.path)
			continue
		}
		p := fill.Replace(r.pattern.String())
		if m := alt.FindStringSubmatch(p); m != nil {
			for _, a := range strings.Split(m[1], "|") {
				paths = append(paths, strings.Replace(p, m[0], a, 1))
			}
		} else {
			paths = append(paths, p)
		}
	}
	paths = append(paths, "/api/nope", "/api/panes/p1/read", "/api/orchestrators/h2/send", "/api/orchestrators/h1/send/")
	for _, path := range paths {
		for _, method := range []string{"GET", "POST", "PUT", "PATCH", "DELETE"} {
			if allowed(method, path) {
				continue
			}
			if status, body, _ := b.do(t, method, path, tok, []byte(`{"text":"x"}`)); status != 403 || !strings.Contains(body, `"forbidden"`) {
				t.Errorf("%s %s: %d %s, want 403", method, path, status, body)
			}
		}
	}
	if got := b.sent(n); len(got) != 0 {
		t.Errorf("herdr got %v from refused requests", got)
	}
	if v, _ := b.srv.headless["h1"].view(); v.Status != "stopped" {
		t.Errorf("its Desk: %s", v.Status)
	}
}

// Over the WS, a Desk's token gets its slice of the state, the status changes and alerts of its Desk and its
// account's agents, and the transcript watches of those; no pane's screen, and nothing of the rest.
func TestDeskTokenWS(t *testing.T) {
	b := startDeskTokens(t)
	c, err := b.dialWith(t, b.deskToken(t, "h1"))
	if err != nil {
		t.Fatal(err)
	}
	m := readUntil(t, c, "state")
	raw, _ := json.Marshal(m["state"])
	if desks, panes, keyed, rest := sliceOf(t, raw); !slices.Equal(desks, []string{"h1"}) || !slices.Equal(panes, []string{"a1"}) ||
		slices.ContainsFunc(keyed, func(id string) bool { return id != "a1" }) || rest != 0 {
		t.Errorf("its state: %v %v %v %d", desks, panes, keyed, rest)
	}

	// another's status change and alert first, then its own: the first that comes is its own
	st := b.srv.state()
	for _, id := range []string{"b1", "hl:h2", "p1", "a1"} {
		b.srv.broadcastAgentStatus(model.StatusChange{PaneID: id, From: "idle", To: "working"}, st)
	}
	if m := readUntil(t, c, "agent_status"); m["paneId"] != "a1" {
		t.Errorf("first status change: %v", m)
	}
	b.srv.broadcastAgentStatus(model.StatusChange{PaneID: "hl:h1", From: "working", To: "done"}, st)
	if m := readUntil(t, c, "agent_status"); m["paneId"] != "hl:h1" {
		t.Errorf("its Desk's status change: %v", m)
	}
	b.srv.broadcastAlert(b.defs["h2"], "env", "h2's")
	b.srv.broadcastAlert(b.defs["h1"], "env", "h1's")
	if m := readUntil(t, c, "orchestrator_alert"); m["name"] != "h1" {
		t.Errorf("first alert: %v", m)
	}

	// a transcript it may read, and one it may not: told unavailable, nothing of it sent
	write(t, c, `{"type":"watch_transcript","paneId":"b1"}`)
	if m := readUntil(t, c, "transcript_items"); m["paneId"] != "b1" || m["available"] != false || len(m["items"].([]any)) != 0 {
		t.Errorf("b1's transcript: %v", m)
	}
	write(t, c, `{"type":"watch_transcript","paneId":"a1"}`)
	if m := readUntil(t, c, "transcript_items"); m["paneId"] != "a1" || m["available"] != true || !strings.Contains(func() string { r, _ := json.Marshal(m); return string(r) }(), "the task of a1") {
		t.Errorf("a1's transcript: %v", m)
	}

	// a pane's screen: no watch, even of its own worker (the pong comes once the watch_pane before it is handled)
	write(t, c, `{"type":"watch_pane","paneId":"a1"}`)
	write(t, c, `{"type":"ping"}`)
	readUntil(t, c, "pong")
	b.srv.bmu.Lock()
	for cl := range b.srv.clients {
		cl.mu.Lock()
		if cl.paneStop != nil {
			t.Error("a pane watch started")
		}
		cl.mu.Unlock()
	}
	b.srv.bmu.Unlock()
}

// The token is in a 0600 file, its SHA-256 in the Desk's state/ (0600 too); a new one makes the old one stop working (a
// rotation), the hash file gone none works (a revocation), and an open WS of a token no longer valid is closed at the
// minute's look.
func TestDeskTokenRotateAndRevoke(t *testing.T) {
	b := startDeskTokens(t)
	hash := b.defs["h1"].StateFile(httpapi.DeskTokenFile)
	file := filepath.Join(t.TempDir(), "token")
	if err := httpapi.NewDeskToken(file, hash); err != nil {
		t.Fatal(err)
	}
	for _, f := range []string{file, hash} {
		if info, err := os.Stat(f); err != nil || info.Mode().Perm() != 0o600 {
			t.Errorf("%s: %v %v, want 0600", filepath.Base(f), info.Mode(), err)
		}
	}
	if h, _ := os.ReadFile(hash); strings.Contains(string(h), func() string { s, _ := os.ReadFile(file); return string(s) }()) {
		t.Error("the hash file holds the token")
	}
	old, _ := os.ReadFile(file)
	c, err := b.dialWith(t, string(old))
	if err != nil {
		t.Fatal(err)
	}
	readUntil(t, c, "state")
	if err := httpapi.NewDeskToken(file, hash); err != nil {
		t.Fatal(err)
	}
	fresh, _ := os.ReadFile(file)
	if status, _, _ := b.do(t, "GET", "/api/state", string(old), nil); status != 401 {
		t.Errorf("the old token after a rotation: %d", status)
	}
	if status, _, _ := b.do(t, "GET", "/api/state", string(fresh), nil); status != 200 {
		t.Errorf("the new token: %d", status)
	}
	b.srv.dropRevoked() // the minute's look
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for {
		if _, _, err := c.Read(ctx); err != nil {
			if ctx.Err() != nil {
				t.Fatal("the old token's WS is still open")
			}
			break
		}
	}
	os.Remove(hash)
	if status, _, _ := b.do(t, "GET", "/api/state", string(fresh), nil); status != 401 {
		t.Errorf("a revoked token: %d", status)
	}
	if _, err := b.dialWith(t, string(fresh)); err == nil {
		t.Error("a revoked token opened the WS")
	}
}

// The full token, with Desk tokens made, still reaches everything: every Desk and pane in the state, any transcript,
// any route, and every status change over the WS.
func TestFullTokenUnaffectedByDeskTokens(t *testing.T) {
	b := startDeskTokens(t)
	b.deskToken(t, "h1")
	b.deskToken(t, "h2")
	status, body, _ := b.do(t, "GET", "/api/state", b.token, nil)
	if desks, panes, _, _ := sliceOf(t, []byte(body)); status != 200 || !slices.Equal(desks, []string{"h1", "h2"}) ||
		!slices.Equal(panes, []string{"p1", "p2", "p3", "a1", "b1"}) && !slices.Equal(panes, []string{"p1", "p2", "p3", "b1", "a1"}) {
		t.Errorf("its state: %d %v %v", status, desks, panes)
	}
	for _, path := range []string{"/api/panes/a1/transcript", "/api/panes/b1/transcript"} {
		if status, body, _ := b.do(t, "GET", path, b.token, nil); status != 200 || !strings.Contains(body, "the task of") {
			t.Errorf("GET %s: %d %s", path, status, body)
		}
	}
	for _, path := range []string{"/api/config", "/api/orchestrators/h2/activity", "/api/orchestrators/h1/rules"} {
		if status, body, _ := b.do(t, "GET", path, b.token, nil); status != 200 {
			t.Errorf("GET %s: %d %s", path, status, body)
		}
	}
	if status, body, _ := b.do(t, "POST", "/api/orchestrators/h2/compact", b.token, []byte(`{}`)); status == 401 || status == 403 {
		t.Errorf("POST h2's compact: %d %s", status, body)
	}
	c, _, err := b.dial(t, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer c.CloseNow()
	readUntil(t, c, "state")
	b.srv.broadcastAgentStatus(model.StatusChange{PaneID: "b1", From: "idle", To: "working"}, b.srv.state())
	if m := readUntil(t, c, "agent_status"); m["paneId"] != "b1" {
		t.Errorf("status change: %v", m)
	}
	write(t, c, `{"type":"watch_pane","paneId":"b1"}`)
	readUntil(t, c, "pane_output")
}
