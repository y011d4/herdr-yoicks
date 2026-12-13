package app

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/account"
	"github.com/y011d4/herdr-yoicks/internal/desk"
	"github.com/y011d4/herdr-yoicks/internal/review"
	"github.com/y011d4/herdr-yoicks/internal/worker"
	"github.com/y011d4/herdr-yoicks/tools/fakecrit"
	"github.com/y011d4/herdr-yoicks/tools/fakeherdr"
)

func init() { fakecrit.Main() }

// critBridge is a bridge whose crit is the fake, with an agent pane p9 (account: the default one) in a git checkout's
// subdir; its FAKE_CRIT_DIR, and the checkout.
func critBridge(t *testing.T) (b *testBridge, dir, repo string) {
	if runtime.GOOS != "linux" {
		t.Skip("a pane's Claude account is read from /proc: Linux only")
	}
	dir, repo = t.TempDir(), t.TempDir()
	t.Setenv("YOICKS_TEST_FAKE_CRIT", "fg")
	t.Setenv("FAKE_CRIT_DIR", dir)
	if out, err := exec.Command("git", "-C", repo, "init", "-q").CombinedOutput(); err != nil {
		t.Fatalf("git init: %v %s", err, out)
	}
	repo, _ = filepath.EvalSymlinks(repo)
	os.Mkdir(filepath.Join(repo, "sub"), 0o700)
	b = startBridge(t, desk.Config{Orchestrators: []desk.OrchestratorDef{desk.OrchestratorDef{Name: "h1"}.In(t.TempDir())}}, nil, func(s *server) {
		s.crits.Bin = os.Args[0]
	})
	b.world.Add(fakeherdr.Pane{ID: "p9", Tab: "t9", Workspace: "w1", Agent: "claude", Status: "idle", Cwd: filepath.Join(repo, "sub"), Pid: defaultAgent(t)})
	b.fake.Emit("pane.created", map[string]any{"pane_id": "p9"})
	waitUntil(t, 5*time.Second, "p9 is in the state", func() bool { st := b.srv.client.State(); return st != nil && st.Pane("p9") != nil })
	return b, dir, repo
}

// noRedirect is a client that shows a redirect rather than follow it.
var noRedirect = &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}

// postCrit asks for a review (body) and opens its page as a tab does: its id.
func postCrit(t *testing.T, b *testBridge, body string) string {
	t.Helper()
	code, out, h := b.do(t, "POST", "/api/crit", b.token, []byte(body))
	if code != 200 || len((&http.Response{Header: h}).Cookies()) != 0 {
		t.Fatalf("POST /api/crit: %d %s (a cookie: %v)", code, out, h.Values("Set-Cookie"))
	}
	var res struct{ ID, Open string }
	json.Unmarshal([]byte(out), &res)
	if !strings.HasPrefix(res.Open, "/crit/"+res.ID+"/?code=") {
		t.Fatalf("open: %q", res.Open)
	}
	resp, err := noRedirect.Get(b.http.URL + res.Open)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusSeeOther || len(resp.Cookies()) != 1 {
		t.Fatalf("the code's trade: %d %v", resp.StatusCode, resp.Header.Values("Set-Cookie"))
	}
	return res.ID
}

// POST /api/crit: a pane's review in its checkout, under its account, for the Desk of that account, the running one
// given back; another agent's in that checkout refused until the first one's agent is gone; what it can't review
// refused. Its rounds go to the agent; DELETE stops it. internal/review tests the review itself.
func TestCritRoutes(t *testing.T) {
	b, dir, repo := critBridge(t)
	b.world.Add(fakeherdr.Pane{ID: "p8", Tab: "t8", Workspace: "w1", Agent: "claude", Status: "idle", Cwd: t.TempDir(), Pid: os.Getpid()})
	b.world.Add(fakeherdr.Pane{ID: "p10", Tab: "t10", Workspace: "w1", Agent: "claude", Status: "idle", Cwd: repo, Pid: defaultAgent(t)})
	b.fake.Emit("pane.created", map[string]any{"pane_id": "p10"})
	waitUntil(t, 5*time.Second, "p8 and p10 are in the state", func() bool { st := b.srv.client.State(); return st.Pane("p8") != nil && st.Pane("p10") != nil })
	for _, c := range []struct {
		body string
		code int
		what string
	}{
		{`{"paneId":"nope"}`, 404, "not_found"},
		{`{"paneId":"p3"}`, 404, "not_found"}, // a shell
		{`{"paneId":"p8"}`, 400, "not_a_repo"},
		{`{"desk":"nope","url":"https://github.com/o/r/pull/1"}`, 404, "not_found"},
		{`{"desk":"h1","url":"https://example.com/o/r/pull/1"}`, 400, "invalid_params"},
		{`{"desk":"h1","url":"https://github.com/o/r/pull/1"}`, 404, "no_checkout"},
	} {
		if code, out, _ := b.do(t, "POST", "/api/crit", b.token, []byte(c.body)); code != c.code || !strings.Contains(out, `"`+c.what+`"`) {
			t.Errorf("%s: %d %s", c.body, code, out)
		}
	}
	t.Setenv("FAKE_CRIT_FAIL", "1")
	if code, out, _ := b.do(t, "POST", "/api/crit", b.token, []byte(`{"paneId":"p9"}`)); code != 502 || !strings.Contains(out, `"crit_failed"`) {
		t.Errorf("crit failing: %d %s", code, out)
	}
	t.Setenv("FAKE_CRIT_FAIL", "")

	id := postCrit(t, b, `{"paneId":"p9"}`)
	var seen map[string]any
	b0, _ := os.ReadFile(filepath.Join(dir, "seen.json"))
	json.Unmarshal(b0, &seen)
	if seen["cwd"] != repo || !strings.HasPrefix(fmt.Sprint(seen["args"]), "[--no-open --output ") || seen["CLAUDE_CONFIG_DIR"] != nil {
		t.Errorf("crit ran as %v", seen)
	}
	if again := postCrit(t, b, `{"paneId":"p9"}`); again != id {
		t.Errorf("asked again: %s, not the running %s", again, id)
	}
	// its page as the bridge serves it: crit's CSP alone (the app's beside it would block its inline scripts), and no
	// referrer; the bridge's own answers there too
	_, out, _ := b.do(t, "POST", "/api/crit", b.token, []byte(`{"paneId":"p9"}`))
	var opened struct{ Open string }
	json.Unmarshal([]byte(out), &opened)
	traded, err := noRedirect.Get(b.http.URL + opened.Open)
	if err != nil {
		t.Fatal(err)
	}
	traded.Body.Close()
	for _, p := range []string{"", ".yoicks/head"} {
		req, _ := http.NewRequest("GET", b.http.URL+"/crit/"+id+"/"+p, nil)
		req.AddCookie(traded.Cookies()[0])
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		h := res.Header
		csp, one := h.Values("Content-Security-Policy"), func(k, v string) bool { return slices.Equal(h.Values(k), []string{v}) }
		if res.StatusCode != 200 || !one("X-Content-Type-Options", "nosniff") || !one("Referrer-Policy", "no-referrer") ||
			p == "" && (len(csp) != 1 || !strings.Contains(csp[0], "script-src 'self' 'wasm-unsafe-eval' 'sha256-")) {
			t.Errorf("/crit/<id>/%s: %d, CSP %q, nosniff %q, Referrer-Policy %q", p, res.StatusCode, csp, h.Values("X-Content-Type-Options"), h.Values("Referrer-Policy"))
		}
	}
	if v := b.srv.clientState(b.srv.state()).CritReviews; len(v) != 1 || v[0].ID != id || v[0].PaneID == nil || *v[0].PaneID != "p9" || v[0].Desk != "h1" {
		t.Errorf("the State's reviews: %+v", v)
	}
	if code, out, _ := b.do(t, "POST", "/api/crit", b.token, []byte(`{"paneId":"p10"}`)); code != 409 || !strings.Contains(out, "review_open") {
		t.Errorf("another agent's in the same checkout: %d %s", code, out)
	}
	// Finish Review: its comments to the agent, back once its turn on them has ended
	b.world.OnPrompt(func(pane, _ string) { b.world.Set(pane, "working"); b.world.Set(pane, "done") })
	daemon, _ := os.ReadFile(filepath.Join(dir, "daemon"))
	port, _, _ := strings.Cut(string(daemon), " ")
	waitUntil(t, 5*time.Second, "the round waits for Finish Review", func() bool { b, _ := os.ReadFile(filepath.Join(dir, "cycles")); return len(b) == 1 })
	http.Post("http://127.0.0.1:"+port+"/api/finish", "", nil)
	waitUntil(t, 5*time.Second, "the agent is told", func() bool { return len(b.world.Prompts()) == 1 })
	if p := b.world.Prompts()[0]; p.Pane != "p9" || !strings.HasPrefix(p.Text, "My review of the changes in "+repo+" in crit") {
		t.Errorf("told %s: %s", p.Pane, p.Text)
	}
	if code, out, _ := b.do(t, "DELETE", "/api/crit/"+id, b.token, nil); code != 200 || out != `{"ok":true}` {
		t.Fatalf("Stop: %d %s", code, out)
	}
	waitUntil(t, 5*time.Second, "it is gone", func() bool { return len(b.srv.crits.Views()) == 0 })
	if code, _, _ := b.do(t, "DELETE", "/api/crit/"+id, b.token, nil); code != 404 {
		t.Errorf("Stop again: %d", code)
	}
	// its agent gone (no menu left to stop it from): it gives way
	postCrit(t, b, `{"paneId":"p9"}`)
	b.world.Remove("p9")
	b.fake.Emit("pane.closed", map[string]any{"pane_id": "p9"})
	waitUntil(t, 5*time.Second, "p9 is gone", func() bool { return b.srv.client.State().Pane("p9") == nil })
	postCrit(t, b, `{"paneId":"p10"}`)
	if v := b.srv.crits.Views(); len(v) != 1 || v[0].PaneID == nil || *v[0].PaneID != "p10" {
		t.Errorf("the State's reviews: %+v", v)
	}
	none := startBridge(t, desk.Config{}, nil, func(s *server) { s.crits.Bin = "" })
	if code, out, _ := none.do(t, "POST", "/api/crit", none.token, []byte(`{"paneId":"p9"}`)); code != 404 || !strings.Contains(out, "crit_missing") {
		t.Errorf("without crit: %d %s", code, out)
	}
}

// defaultAgent is a process of the default Claude account (no CLAUDE_CONFIG_DIR), as account.OfPane reads it: its pid.
func defaultAgent(t *testing.T) int {
	agent := exec.Command("sleep", "60")
	for _, kv := range os.Environ() {
		if !strings.HasPrefix(kv, "CLAUDE_CONFIG_DIR=") {
			agent.Env = append(agent.Env, kv)
		}
	}
	if err := agent.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { agent.Process.Kill(); agent.Wait() })
	return agent.Process.Pid
}

// A PR's review goes to the worker its to-do item names while it runs and is of the review's account, else to its Desk
// while that runs; else no one.
func TestCritDeliverPR(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("a pane's Claude account is read from /proc: Linux only")
	}
	b := startBridge(t, desk.Config{Orchestrators: []desk.OrchestratorDef{desk.OrchestratorDef{Name: "h1"}.In(t.TempDir())}}, nil, nil)
	b.world.Add(fakeherdr.Pane{ID: "w1p", Tab: "t9", Workspace: "w1", Agent: "claude", Status: "idle", Name: "w1", Pid: defaultAgent(t)})
	j := review.Job{Desk: "h1", URL: "https://github.com/o/r/pull/7", Worker: "w1", Account: account.ForConfigDir("", "")}
	if !b.srv.deliverReview(context.Background(), j, "my review", false) {
		t.Fatal("the worker didn't take it")
	}
	if p := b.world.Prompts(); len(p) != 1 || p[0].Pane != "w1p" || p[0].Text != "my review" {
		t.Errorf("told %v", p)
	}
	// a round's: back once the worker's turn on it has ended
	ended := make(chan struct{})
	b.world.OnPrompt(func(pane, _ string) { b.world.Set(pane, "working"); <-ended; b.world.Set(pane, "done") })
	back := make(chan bool)
	go func() { back <- b.srv.deliverReview(context.Background(), j, "round 2", true) }()
	waitUntil(t, 5*time.Second, "the worker is told", func() bool { return len(b.world.Prompts()) == 2 })
	select {
	case <-back:
		t.Error("back before the worker's turn ended")
	case <-time.After(100 * time.Millisecond):
	}
	close(ended)
	if !<-back {
		t.Error("the worker didn't take a round's")
	}
	for _, other := range []review.Job{{Worker: "w1", Account: "/other/.claude/projects"}, {Worker: "gone", Account: j.Account},
		{PaneID: "w1p", Account: "/other/.claude/projects"}} {
		other.Desk = "h1"
		if b.srv.deliverReview(context.Background(), other, "my review", true) {
			t.Errorf("taken by %+v: its Desk is stopped", other)
		}
	}
	if len(b.world.Prompts()) != 2 {
		t.Errorf("an agent of another account was told: %v", b.world.Prompts())
	}
}

// A round's comments go to the agent once it works on them: after herdr's stall, Enter again (worker.TakeUp); after
// herdr went away mid-turn (a restart: no answer on the wait), a look at the agent. Not taken up: false, so they are
// kept as undelivered and the next round starts.
func TestCritRoundTakenUp(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("a pane's Claude account is read from /proc: Linux only")
	}
	setup := func(t *testing.T) (b *testBridge, clk *fakeherdr.FakeClock, deliver func() <-chan bool) {
		b = startBridge(t, desk.Config{}, nil, nil)
		clk = fakeherdr.NewFakeClock()
		b.world.SetClock(clk)
		b.world.Add(fakeherdr.Pane{ID: "w1p", Tab: "t9", Workspace: "w1", Agent: "claude", Status: "idle", Name: "w1", Pid: defaultAgent(t)})
		j := review.Job{PaneID: "w1p", Account: account.ForConfigDir("", "")}
		return b, clk, func() <-chan bool {
			back := make(chan bool, 1)
			go func() { back <- b.srv.deliverReview(context.Background(), j, "round 2", true) }()
			return back
		}
	}
	endsWithTurn := func(t *testing.T, b *testBridge, back <-chan bool) {
		t.Helper()
		select {
		case <-back:
			t.Fatal("back before its turn ended")
		case <-time.After(100 * time.Millisecond):
		}
		b.world.Set("w1p", "done")
		if !<-back {
			t.Error("not taken")
		}
	}

	t.Run("stalled, then taken up on Enter again: back once its turn ends", func(t *testing.T) {
		b, clk, deliver := setup(t)
		b.world.OnKeys(func(pane string, keys []string) { b.world.Set(pane, "working") })
		back := deliver()
		pass(t, clk, "herdr's stall", 5*time.Second)
		endsWithTurn(t, b, back)
	})
	t.Run("stalled, never taken up: not delivered", func(t *testing.T) {
		_, clk, deliver := setup(t)
		back := deliver()
		pass(t, clk, "herdr's stall", 5*time.Second)
		for range worker.TakeUpTries {
			pass(t, clk, "a press's wait", worker.TakeUpWait)
		}
		if <-back {
			t.Error("taken, though it never started on it")
		}
	})
	// herdr gone while it holds the prompt's wait (its clock never reaches the stall): the worker's script for the text
	// has run, then the connection drops
	gone := func(t *testing.T, script func(w *fakeherdr.World, pane string)) (*testBridge, <-chan bool) {
		b, _, deliver := setup(t)
		ran := make(chan struct{})
		b.world.OnPrompt(func(pane, _ string) { script(b.world, pane); close(ran) })
		back := deliver()
		select {
		case <-ran:
		case ok := <-back:
			t.Fatalf("back (%v) before the worker was told", ok)
		case <-time.After(5 * time.Second):
			t.Fatal("the worker was never told")
		}
		waitUntil(t, 5*time.Second, "the wait dropped", func() bool { return b.fake.DropRequests() > 0 })
		return b, back
	}
	t.Run("herdr gone mid-turn, the agent on it: back once its turn ends", func(t *testing.T) {
		b, back := gone(t, func(w *fakeherdr.World, pane string) { w.Set(pane, "working") })
		endsWithTurn(t, b, back)
	})
	t.Run("herdr gone, the agent's turn on it over by then: taken", func(t *testing.T) {
		_, back := gone(t, func(w *fakeherdr.World, pane string) { w.Set(pane, "done") }) // a completion, no working seen
		if !<-back {
			t.Error("not taken, though its completion went up")
		}
	})
	t.Run("herdr gone, the agent not on it: not taken", func(t *testing.T) {
		_, back := gone(t, func(*fakeherdr.World, string) {})
		if <-back {
			t.Error("taken by an agent that isn't on it")
		}
	})
}
