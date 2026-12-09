package herdr

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/tools/fakeherdr"
)

func TestMain(m *testing.M) {
	Logf = func(string, ...any) {}
	os.Exit(m.Run())
}

// sockDir is a temp dir for a unix socket: its path must stay short, which t.TempDir's isn't.
func sockDir(t *testing.T) string {
	dir, err := os.MkdirTemp("", "fh")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	return dir
}

func startFake(t *testing.T, h fakeherdr.Handler) *fakeherdr.Server {
	t.Helper()
	srv, err := fakeherdr.Start(filepath.Join(sockDir(t), "h.sock"), h)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(srv.Close)
	return srv
}

func waitUntil(t *testing.T, timeout time.Duration, what string, ok func() bool) {
	t.Helper()
	for end := time.Now().Add(timeout); !ok(); time.Sleep(10 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatalf("timed out waiting until %s", what)
		}
	}
}

func clockWaiting(t *testing.T, clk *fakeherdr.FakeClock, what string, d time.Duration) {
	t.Helper()
	waitUntil(t, 10*time.Second, what+" waits "+d.String(), func() bool { return clk.Pending(d) })
}

// pass moves clk d on once something waits d from now on it.
func pass(t *testing.T, clk *fakeherdr.FakeClock, what string, d time.Duration) {
	t.Helper()
	clockWaiting(t, clk, what, d)
	clk.Advance(d)
}

// actorValue reads something the client's actor owns.
func actorValue[T any](c *Client, f func() T) T {
	ch := make(chan T, 1)
	c.post(func() { ch <- f() })
	return <-ch
}

// agentListsHandled has c report each agent.list answer it has handled (applied or not): the
// func returns waits for the next one. Set before Start.
func agentListsHandled(t *testing.T, c *Client) func(what string) {
	handled := make(chan struct{}, 8)
	c.agentListHook = func() { handled <- struct{}{} }
	return func(what string) {
		t.Helper()
		select {
		case <-handled:
		case <-time.After(5 * time.Second):
			t.Fatalf("%s never handled", what)
		}
	}
}

// connectedSnapshot waits until c has applied the snapshot after its subscription's ack, and so
// armed its agent.list debounce.
func connectedSnapshot(t *testing.T, c *Client) {
	t.Helper()
	waitUntil(t, 5*time.Second, "the ack", c.IsConnected)
	waitUntil(t, 5*time.Second, "the snapshot after the ack", func() bool {
		return actorValue(c, func() bool { return c.snapshotDepth == 0 })
	})
}

// herdrName is pane p1's herdr name in c's state, "" for none.
func herdrName(c *Client) string {
	if s := c.State(); s != nil && s.Pane("p1").Agent.HerdrName != nil {
		return *s.Pane("p1").Agent.HerdrName
	}
	return ""
}

// Every fakeherdr scenario, run against this client, must report what testdata/scenarios holds.
func TestClientMatchesRecordings(t *testing.T) {
	for _, sc := range fakeherdr.Scenarios {
		t.Run(sc.Name, func(t *testing.T) {
			t.Parallel()
			b, err := os.ReadFile(filepath.Join("..", "..", "testdata", "scenarios", sc.Name+".json"))
			if err != nil {
				t.Fatal(err)
			}
			var want fakeherdr.Recording
			if err := json.Unmarshal(b, &want); err != nil {
				t.Fatal(err)
			}
			got := runScenario(t, sc)
			for _, d := range fakeherdr.Compare(sc, want.Outputs, got) {
				t.Error(d)
			}
			if t.Failed() {
				for _, o := range got {
					j, _ := json.Marshal(o)
					t.Log(string(j))
				}
			}
		})
	}
}

type goClient struct {
	c     *Client
	clock *fakeherdr.FakeClock
}

func (g goClient) Refresh()             { go g.c.Refresh() }
func (g goClient) Jump(d time.Duration) { g.clock.Advance(d) }

func runScenario(t *testing.T, sc fakeherdr.Scenario) []fakeherdr.Output {
	world := fakeherdr.NewWorld()
	srv := startFake(t, world.Handler())
	env := &fakeherdr.Env{Srv: srv, World: world, Errorf: t.Errorf}
	if sc.Setup != nil {
		sc.Setup(env)
	}

	var mu sync.Mutex
	var outs []fakeherdr.Output
	t0 := time.Now()
	add := func(o fakeherdr.Output) {
		mu.Lock()
		o.T = time.Since(t0).Milliseconds()
		outs = append(outs, o)
		mu.Unlock()
	}
	c := NewClient(srv.Path, Callbacks{
		OnState: func(s *model.State) { add(summarize(s)) },
		OnAgentStatus: func(ch model.StatusChange, _ *model.State) {
			add(fakeherdr.Output{Kind: "status", PaneID: ch.PaneID, From: ch.From, To: ch.To})
		},
		OnConnectionChange: func(v bool) { add(fakeherdr.Output{Kind: "conn", Connected: &v}) },
	})
	// the clock keeps the real time's pace, as the recordings did, but a scenario can jump it over
	// a long wait (Client.Jump)
	clock := fakeherdr.NewFakeClock()
	c.clock = clock
	stop, stopped := make(chan struct{}), make(chan struct{})
	go func() {
		defer close(stopped)
		tick := time.NewTicker(time.Millisecond)
		defer tick.Stop()
		for last := time.Now(); ; {
			select {
			case <-stop:
				return
			case now := <-tick.C:
				clock.Advance(now.Sub(last))
				last = now
			}
		}
	}()
	c.Start()
	env.Client = goClient{c, clock}
	sc.Run(env)
	time.Sleep(fakeherdr.Settle)
	c.Destroy()
	close(stop)
	<-stopped
	mu.Lock()
	defer mu.Unlock()
	return append([]fakeherdr.Output(nil), outs...)
}

// summarize reduces a state push to what the recordings hold.
func summarize(s *model.State) fakeherdr.Output {
	m := map[string]*fakeherdr.PaneAgent{}
	for _, id := range s.PaneIDs() {
		a := s.Pane(id).Agent
		if a == nil {
			m[id] = nil
			continue
		}
		m[id] = &fakeherdr.PaneAgent{Status: a.Status, Seq: a.CompletionSeq, ChangeSeq: a.StateChangeSeq}
	}
	tabs := map[string]string{}
	for _, ws := range s.Workspaces {
		for _, t := range ws.Tabs {
			tabs[t.TabID] = t.Label
		}
	}
	val := func(p *string) string {
		if p == nil {
			return ""
		}
		return *p
	}
	f := s.Focused
	conn := s.Connected
	return fakeherdr.Output{Kind: "state", Connected: &conn, Panes: m, Tabs: tabs,
		Focused: val(f.WorkspaceID) + "/" + val(f.TabID) + "/" + val(f.PaneID)}
}

// Every lifecycle event subscribed to is rebuild-triggering or applied: anything else would be dropped silently and
// the phone view drift.
func TestSubscribedEventsAreRouted(t *testing.T) {
	for _, sub := range buildSubscriptions(nil) {
		if ev := strings.ReplaceAll(sub["type"], ".", "_"); !model.PaneSetChangingEvents[ev] && !model.AppliedEvents[ev] {
			t.Errorf("subscribed event %s would be dropped", ev)
		}
	}
}

// A request's answer (Client.RPC, Call with the request timeout): herdr's result or error, none, or the deadline,
// which a wait (Client.Wait, Call with none) hasn't. Socket deadlines run on the real time: for the late answers the
// request timeout is shortened, and herdr answers late in real time.
func TestCall(t *testing.T) {
	late := fakeherdr.Reply{Wait: func(gone <-chan struct{}) fakeherdr.Reply {
		select {
		case <-time.After(300 * time.Millisecond):
			return fakeherdr.Reply{Result: map[string]any{"type": "agent_info"}}
		case <-gone:
			return fakeherdr.Reply{Close: true}
		}
	}}
	for _, c := range []struct {
		name  string
		reply fakeherdr.Reply
		wait  bool
		want  string // the result, or what the error is
	}{
		{"a result, its text whole", fakeherdr.Reply{Result: map[string]any{"text": "日本語"}}, false, `{"text":"日本語"}`},
		{"herdr's error", fakeherdr.Reply{Code: "agent_pane_busy", Message: "pane busy"}, false, "herdr agent_pane_busy: pane busy"},
		{"closed without an answer", fakeherdr.Reply{Close: true}, false, "no answer"},
		{"an answer past the deadline", late, false, "RPC timeout: agent.wait"},
		{"a wait's late answer", late, true, `{"type":"agent_info"}`},
	} {
		t.Run(c.name, func(t *testing.T) {
			if c.reply.Wait != nil { // late: past a request timeout of 100 ms
				old := requestTimeoutNs.Load()
				requestTimeoutNs.Store(int64(100 * time.Millisecond))
				t.Cleanup(func() { requestTimeoutNs.Store(old) })
			}
			srv := startFake(t, func(string, json.RawMessage) fakeherdr.Reply { return c.reply })
			client := NewClient(srv.Path, Callbacks{})
			t.Cleanup(client.Destroy)
			params := map[string]any{"target": "w1"}
			var res json.RawMessage
			var err error
			if c.wait {
				res, err = client.Wait(context.Background(), "agent.wait", params)
			} else {
				res, err = client.RPC("agent.wait", params)
			}
			got := string(res)
			he, isHerdr := err.(*model.HerdrError) // as it is: model.HerdrCode reads no wrapped one
			switch {
			case isHerdr:
				got = "herdr " + he.Code + ": " + he.Message
			case errors.Is(err, ErrNoAnswer):
				got = "no answer"
			case err != nil:
				got = err.Error()
			}
			if got != c.want {
				t.Errorf("got %s, want %s", got, c.want)
			}
		})
	}
}

// listen is a herdr that never answers, handing each connection to serve as it is accepted.
func listen(t *testing.T, serve func(net.Conn)) string {
	sock := filepath.Join(sockDir(t), "h.sock")
	ln, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			serve(c)
		}
	}()
	return sock
}

// tally is a herdr that reads every request and answers none, counting its connections and bytes.
type tally struct {
	mu           sync.Mutex
	conns, bytes int
}

func (h *tally) serve(c net.Conn) {
	h.mu.Lock()
	h.conns++
	h.mu.Unlock()
	go func() {
		b := make([]byte, 4096)
		for {
			n, err := c.Read(b)
			h.mu.Lock()
			h.bytes += n
			h.mu.Unlock()
			if err != nil {
				return
			}
		}
	}()
}

func (h *tally) counts() (conns, bytes int) {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.conns, h.bytes
}

// A call is given up by its context, at once: before it is sent (nothing reaches herdr, not even a connection),
// while herdr says nothing, and while its write is blocked (no whole request line reaches herdr).
func TestCallCancel(t *testing.T) {
	wait := map[string]any{"target": "p1"}

	t.Run("before it is sent", func(t *testing.T) {
		h := &tally{}
		sock := listen(t, h.serve)
		ctx, cancel := context.WithCancel(context.Background())
		cancel()
		if _, err := Call(ctx, sock, "agent.wait", wait, 0); !errors.Is(err, context.Canceled) {
			t.Errorf("err %v", err)
		}
		// a connection of its own with one byte: by the time that byte is read, one made before it was accepted too
		sentinel, err := net.Dial("unix", sock)
		if err != nil {
			t.Fatal(err)
		}
		defer sentinel.Close()
		sentinel.Write([]byte("x"))
		waitUntil(t, 5*time.Second, "the byte", func() bool { _, n := h.counts(); return n > 0 })
		if c, n := h.counts(); c != 1 || n != 1 {
			t.Fatalf("%d connections, %d bytes besides the one", c-1, n-1)
		}
	})

	t.Run("while herdr says nothing", func(t *testing.T) {
		h := &tally{}
		sock := listen(t, h.serve)
		ctx, cancel := context.WithCancel(context.Background())
		cancelled := make(chan time.Time, 1)
		go func() {
			for end := time.Now().Add(5 * time.Second); ; time.Sleep(time.Millisecond) {
				if c, n := h.counts(); c == 1 && n > 0 {
					break
				}
				if time.Now().After(end) {
					t.Error("herdr never got the request")
					break
				}
			}
			cancelled <- time.Now()
			cancel()
		}()
		if _, err := Call(ctx, sock, "agent.wait", wait, 0); !errors.Is(err, context.Canceled) {
			t.Errorf("err %v", err)
		}
		if d := time.Since(<-cancelled); d > time.Second {
			t.Errorf("returned %s after the cancel", d)
		}
	})

	t.Run("while its write is blocked", func(t *testing.T) {
		accepted := make(chan net.Conn, 1)
		sock := listen(t, func(c net.Conn) { accepted <- c }) // and doesn't read, for now
		ctx, cancel := context.WithCancel(context.Background())
		done := make(chan error, 1)
		go func() { // a request far bigger than the socket's buffers
			_, err := Call(ctx, sock, "agent.prompt", map[string]any{"target": "p1", "text": strings.Repeat("x", 8<<20)}, 0)
			done <- err
		}()
		peer := <-accepted
		defer peer.Close()
		first := make([]byte, 1) // the write has begun
		if _, err := io.ReadFull(peer, first); err != nil {
			t.Fatal(err)
		}
		time.Sleep(100 * time.Millisecond) // and fills the buffers: blocked
		began := time.Now()
		cancel()
		select {
		case err := <-done:
			if !errors.Is(err, context.Canceled) {
				t.Errorf("err %v", err)
			}
		case <-time.After(2 * time.Second):
			t.Fatal("the call didn't return after the cancel")
		}
		if d := time.Since(began); d > time.Second {
			t.Errorf("returned %s after the cancel", d)
		}
		rest, _ := io.ReadAll(peer) // what reached herdr, now that it reads again
		if bytes.IndexByte(append(first, rest...), '\n') >= 0 {
			t.Errorf("herdr got a whole request line (%d bytes)", 1+len(rest))
		}
	})
}

// The wait before a reconnect doubles after each failure, up to 30 s, and starts over once a
// subscription is acknowledged.
func TestReconnectBackoff(t *testing.T) {
	dir := sockDir(t)
	sock := filepath.Join(dir, "h.sock") // nothing listens yet
	clock := fakeherdr.NewFakeClock()
	c := NewClient(sock, Callbacks{})
	c.clock = clock
	defer c.Destroy()
	c.post(func() { c.backoff = 5 * time.Millisecond })
	c.Start()
	for _, ms := range []time.Duration{5, 10, 20} {
		pass(t, clock, "the reconnect", ms*time.Millisecond)
	}
	clockWaiting(t, clock, "the reconnect", 40*time.Millisecond)
	srv, err := fakeherdr.Start(sock, fakeherdr.NewWorld().Handler())
	if err != nil {
		t.Fatal(err)
	}
	defer srv.Close()
	clock.Advance(40 * time.Millisecond)
	waitUntil(t, 5*time.Second, "connected", c.IsConnected)
	if b := actorValue(c, func() time.Duration { return c.backoff }); b != backoffInitial {
		t.Errorf("connected, the wait is %v, want it back at %v", b, backoffInitial)
	}

	capped := NewClient(filepath.Join(dir, "none.sock"), Callbacks{})
	cappedClock := fakeherdr.NewFakeClock()
	capped.clock = cappedClock
	defer capped.Destroy()
	capped.post(func() { capped.backoff = 20 * time.Second })
	capped.Start()
	clockWaiting(t, cappedClock, "the reconnect", 20*time.Second) // failed once
	if b := actorValue(capped, func() time.Duration { return capped.backoff }); b != backoffMax {
		t.Errorf("doubling 20 s gave %v, want the %v cap", b, backoffMax)
	}
}

// An agent.list answer older than what the client knows is dropped: one to a request sent before the subscription
// dropped (coverageEpoch: it may predate changes the client never saw), and one landing after a newer one was
// applied (listApplied: a renamed agent's old name would come back).
func TestAgentListDropsStaleAnswers(t *testing.T) {
	for _, tc := range []struct {
		name string
		drop bool   // the subscription drops and comes back before the stale answer lands, else a newer one lands
		want string // p1's herdr name before and after it lands
	}{
		{"from before a drop", true, ""},
		{"older than the one applied", false, "w-new"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			world := fakeherdr.NewWorld()
			worldH := world.Handler()
			var mu sync.Mutex
			calls := 0
			stale := make(chan struct{}) // the first answer goes out when closed
			srv := startFake(t, func(m string, p json.RawMessage) fakeherdr.Reply {
				if m != "agent.list" {
					return worldH(m, p)
				}
				mu.Lock()
				calls++
				first := calls == 1
				mu.Unlock()
				list := func(name string) fakeherdr.Reply {
					return fakeherdr.Reply{Result: map[string]any{"agents": []any{
						map[string]any{"pane_id": "p1", "name": name, "agent": "claude", "agent_status": "idle"}}}}
				}
				if !first {
					return list("w-new")
				}
				return fakeherdr.Reply{Wait: func(gone <-chan struct{}) fakeherdr.Reply {
					select {
					case <-stale:
						return list("w-old")
					case <-gone:
						return fakeherdr.Reply{Close: true}
					}
				}}
			})
			clock := fakeherdr.NewFakeClock()
			c := NewClient(srv.Path, Callbacks{})
			c.clock = clock
			handled := agentListsHandled(t, c)
			defer c.Destroy()
			c.Start()
			env := &fakeherdr.Env{Srv: srv, World: world, Errorf: t.Errorf}
			connectedSnapshot(t, c)
			pass(t, clock, "agent.list's debounce", completionSeqDebounce)
			env.WaitCount("agent.list", 1, 5*time.Second)
			if tc.drop {
				if srv.DropSubscriptions() != 1 {
					t.Fatal("expected to drop one subscription")
				}
				pass(t, clock, "the reconnect", backoffInitial)
				connectedSnapshot(t, c) // its own agent.list waits for the debounce
			} else {
				env.Status("p1", "working") // a second agent.list, answered at once
				pass(t, clock, "agent.list's debounce", completionSeqDebounce)
				handled("the newer answer")
			}
			if got := herdrName(c); got != tc.want {
				t.Fatalf("before the stale answer: %q, want %q", got, tc.want)
			}
			close(stale)
			handled("the stale answer")
			if got := herdrName(c); got != tc.want {
				t.Errorf("after the stale answer: %q, want %q", got, tc.want)
			}
			if tc.drop { // the reconnect's own list still applies
				pass(t, clock, "the reconnect's agent.list debounce", completionSeqDebounce)
				handled("the reconnect's answer")
				if got := herdrName(c); got != "w-new" {
					t.Errorf("after the reconnect's answer: %q, want w-new", got)
				}
			}
		})
	}
}

// A failed agent.list is asked again once, without waiting for another status change; a later
// trigger gets its own retry, also merged with a retry.
func TestAgentListRetry(t *testing.T) {
	world := fakeherdr.NewWorld()
	worldH := world.Handler()
	var mu sync.Mutex
	calls := 0
	srv := startFake(t, func(m string, p json.RawMessage) fakeherdr.Reply {
		if m != "agent.list" {
			return worldH(m, p)
		}
		mu.Lock()
		calls++
		n := calls
		mu.Unlock()
		if n <= 3 { // the first and its retry fail (no third without a trigger), then a trigger's first
			return fakeherdr.Reply{Code: "internal", Message: "busy"}
		}
		return fakeherdr.Reply{Result: map[string]any{"agents": []any{map[string]any{"pane_id": "p1", "name": "w-x", "agent": "claude", "agent_status": "idle"}}}}
	})
	clock := fakeherdr.NewFakeClock()
	c := NewClient(srv.Path, Callbacks{})
	c.clock = clock
	handled := agentListsHandled(t, c)
	defer c.Destroy()
	c.Start()
	env := &fakeherdr.Env{Srv: srv, World: world, Errorf: t.Errorf}
	// fetch lets one agent.list out (its debounce) and waits for its answer
	fetch := func(what string) {
		t.Helper()
		pass(t, clock, what+"'s debounce", completionSeqDebounce)
		handled(what)
	}
	connectedSnapshot(t, c)
	fetch("the first")
	pass(t, clock, "the retry", agentListRetry)
	fetch("the retry")
	if n := env.Count("agent.list"); n != 2 || clock.Pending(agentListRetry) {
		t.Errorf("agent.list asked %d times (a retry pending: %v): want the one retry only", n, clock.Pending(agentListRetry))
	}
	// a trigger merged in one debounce with a retry (the retry last) keeps its own retry: the
	// request fails, and its retry answers
	actorValue(c, func() bool { c.refreshAgentList(false); c.refreshAgentList(true); return true })
	fetch("the trigger's")
	pass(t, clock, "its retry", agentListRetry)
	fetch("its retry")
	if got := herdrName(c); got != "w-x" {
		t.Errorf("p1's herdr name: %q, want w-x", got)
	}
}

// A Refresh (as after a rename) whose snapshot is applied while the subscription is down, asked then or answered after
// the drop, tells the status change no event delivered, once, and its state says disconnected until the reconnect. A
// pane with a change held during that snapshot is told as its events say, and the reconnect tells the rest.
func TestRefreshWhileDisconnected(t *testing.T) {
	for _, tc := range []struct {
		name           string
		inFlight, held bool   // the snapshot is asked before the drop; p1 goes working, held, before the drop
		want, then     string // the changes told by the Refresh, and then by the reconnect too
	}{
		{"asked while down", false, false, "p1 idle→blocked", "p1 idle→blocked"},
		{"answered after the drop", true, false, "p1 idle→blocked", "p1 idle→blocked"},
		{"answered after the drop, a change held", true, true, "p1 idle→working", "p1 idle→working, p1 working→blocked"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			world := fakeherdr.NewWorld()
			worldH := world.Handler()
			var hold atomic.Bool // the next snapshot is answered once release is closed, from the world then
			release := make(chan struct{})
			srv := startFake(t, func(m string, p json.RawMessage) fakeherdr.Reply {
				if m == "session.snapshot" && hold.CompareAndSwap(true, false) {
					return fakeherdr.Reply{Wait: func(gone <-chan struct{}) fakeherdr.Reply {
						select {
						case <-release:
							return worldH(m, p)
						case <-gone:
							return fakeherdr.Reply{Close: true}
						}
					}}
				}
				return worldH(m, p)
			})
			var mu sync.Mutex
			var changes []string
			clock := fakeherdr.NewFakeClock()
			c := NewClient(srv.Path, Callbacks{OnAgentStatus: func(ch model.StatusChange, _ *model.State) {
				mu.Lock()
				changes = append(changes, ch.PaneID+" "+ch.From+"→"+ch.To)
				mu.Unlock()
			}})
			c.clock = clock
			defer c.Destroy()
			c.Start()
			env := &fakeherdr.Env{Srv: srv, World: world, Errorf: t.Errorf}
			connectedSnapshot(t, c)
			refreshed := make(chan error, 1)
			refresh := func() { go func() { refreshed <- c.Refresh() }() }
			if tc.inFlight {
				hold.Store(true)
				n := env.Count("session.snapshot")
				refresh()
				env.WaitCount("session.snapshot", n+1, 5*time.Second)
			}
			if tc.held {
				env.Status("p1", "working")
				waitUntil(t, 5*time.Second, "the change held", func() bool {
					return actorValue(c, func() bool { return len(c.eventBuffer) == 1 })
				})
			}
			if srv.DropSubscriptions() != 1 {
				t.Fatal("expected to drop one subscription")
			}
			waitUntil(t, 5*time.Second, "the drop", func() bool { return !c.IsConnected() })
			world.Set("p1", "blocked") // no subscription, no event
			if tc.inFlight {
				close(release)
			} else {
				refresh()
			}
			if err := <-refreshed; err != nil {
				t.Fatal(err)
			}
			check := func(when, want string, connected bool) {
				t.Helper()
				mu.Lock()
				got := strings.Join(changes, ", ")
				mu.Unlock()
				if got != want {
					t.Errorf("%s: status changes %q, want %q", when, got, want)
				}
				if s := c.State(); s.Connected != connected {
					t.Errorf("%s: the state says connected=%v, want %v", when, s.Connected, connected)
				}
			}
			check("refreshed", tc.want, false)
			pass(t, clock, "the reconnect", backoffInitial)
			connectedSnapshot(t, c)
			check("reconnected", tc.then, true)
		})
	}
}

// A rebuild whose snapshot fails reconnects while its subscription is still up, and the reconnect closes that one: a
// change before the new one's ack reached neither, so the new one's reconcile tells it.
func TestReconnectAfterFailedRebuild(t *testing.T) {
	world := fakeherdr.NewWorld()
	worldH := world.Handler()
	var snapshots, failing atomic.Int32 // failing: the snapshot that fails, the one two on is the new ack's reconcile
	srv := startFake(t, func(m string, p json.RawMessage) fakeherdr.Reply {
		if m == "session.snapshot" {
			switch k := snapshots.Add(1); {
			case k == failing.Load():
				return fakeherdr.Reply{Code: "internal", Message: "down"}
			case failing.Load() > 0 && k == failing.Load()+2:
				world.Set("p1", "blocked") // no event: as in the gap before the new ack, which no subscription covers
			}
		}
		return worldH(m, p)
	})
	var mu sync.Mutex
	var changes []string
	clock := fakeherdr.NewFakeClock()
	c := NewClient(srv.Path, Callbacks{OnAgentStatus: func(ch model.StatusChange, _ *model.State) {
		mu.Lock()
		changes = append(changes, ch.PaneID+" "+ch.From+"→"+ch.To)
		mu.Unlock()
	}})
	c.clock = clock
	defer c.Destroy()
	c.Start()
	env := &fakeherdr.Env{Srv: srv, World: world, Errorf: t.Errorf}
	connectedSnapshot(t, c)
	n := snapshots.Load()
	failing.Store(n + 1)
	srv.Emit("pane.created", map[string]any{"pane_id": "p3", "workspace_id": "w1"})
	pass(t, clock, "the rebuild", paneRebuildDebounce)
	env.WaitCount("session.snapshot", int(n)+1, 5*time.Second)
	pass(t, clock, "the reconnect", backoffInitial)
	env.WaitCount("session.snapshot", int(n)+3, 5*time.Second) // the connect's, then the new one's reconcile
	waitUntil(t, 5*time.Second, "the reconcile", func() bool { return actorValue(c, func() bool { return c.snapshotDepth == 0 }) })
	mu.Lock()
	defer mu.Unlock()
	if got := strings.Join(changes, ", "); got != "p1 idle→blocked" {
		t.Errorf("status changes %q, want %q", got, "p1 idle→blocked")
	}
}

// Each snapshot's state goes through Enrich before it is pushed; Resolve looks at it then and every 30 s (not before
// there is one), and once it says changed, the state is enriched again and pushed.
func TestEnrichAndResolve(t *testing.T) {
	// before any state, the ticker's look has nothing to resolve
	early := NewClient(filepath.Join(sockDir(t), "none.sock"), Callbacks{Resolve: func(*model.State, func()) { t.Error("Resolve without a state") }})
	earlyClock := fakeherdr.NewFakeClock()
	early.clock = earlyClock
	defer early.Destroy()
	early.Start()
	pass(t, earlyClock, "the resolve ticker", resolveInterval)
	clockWaiting(t, earlyClock, "the next look, the one before posted", resolveInterval)
	actorValue(early, func() bool { return true })

	srv := startFake(t, fakeherdr.NewWorld().Handler())
	var mu sync.Mutex
	mark, resolves, seen := "one", 0, "" // seen: the mark of the state Resolve last got
	var changed func()
	pushed := make(chan string, 64)
	c := NewClient(srv.Path, Callbacks{
		OnState: func(s *model.State) { pushed <- *s.Herdr.Version },
		Enrich: func(s *model.State) *model.State {
			mu.Lock()
			defer mu.Unlock()
			n := *s
			n.Herdr.Version = model.Strp(mark)
			return &n
		},
		Resolve: func(s *model.State, ch func()) {
			mu.Lock()
			defer mu.Unlock()
			resolves++
			seen = *s.Herdr.Version
			changed = ch
		},
	})
	clock := fakeherdr.NewFakeClock()
	c.clock = clock
	defer c.Destroy()
	c.Start()
	next := func(want string) {
		t.Helper()
		select {
		case got := <-pushed:
			if got != want {
				t.Fatalf("pushed %q, want %q", got, want)
			}
		case <-time.After(5 * time.Second):
			t.Fatalf("no push of %q", want)
		}
	}
	next("one")
	connectedSnapshot(t, c)
	for len(pushed) > 0 {
		next("one")
	}
	mu.Lock()
	n, ch, first := resolves, changed, seen
	mark = "two"
	mu.Unlock()
	if n == 0 || first != "one" {
		t.Fatalf("Resolve ran %d times, last on a state marked %q: want an enriched one", n, first)
	}
	ch()
	next("two")
	pass(t, clock, "the resolve ticker", resolveInterval)
	waitUntil(t, 5*time.Second, "Resolve again", func() bool { mu.Lock(); defer mu.Unlock(); return resolves > n })
	mu.Lock()
	last := seen
	mu.Unlock()
	if last != "two" {
		t.Errorf("Resolve on the tick got a state marked %q, want the latest, two", last)
	}
}

// drainEvents replays the status changes held during a snapshot from each pane's status before the hold, each
// change once, even when the snapshot shows the last already; not for a pane the snapshot's own replay emitted for,
// nor for one with no status from before the hold.
func TestDrainEvents(t *testing.T) {
	world := fakeherdr.NewWorld()
	world.Set("p1", "working") // the snapshot shows it
	snap, err := json.Marshal(world.Handler()("session.snapshot", nil).Result)
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name     string
		pre      map[string]string // the statuses before the hold
		replayed bool              // the snapshot's replay emitted p1's change
		held     []string          // p1's changes held
		want     string            // what is emitted
	}{
		{"from the status before the hold", map[string]string{"p1": "idle"}, false, []string{"working"}, "idle→working"},
		{"each change once", map[string]string{"p1": "idle"}, false, []string{"blocked", "working"}, "idle→blocked blocked→working"},
		{"none after the snapshot's own replay", map[string]string{"p1": "idle"}, true, []string{"working"}, ""},
		{"none without a status from before", map[string]string{}, false, []string{"working"}, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var got []string // the actor's
			c := NewClient("", Callbacks{OnAgentStatus: func(ch model.StatusChange, _ *model.State) {
				got = append(got, ch.From+"→"+ch.To)
			}})
			c.clock = fakeherdr.NewFakeClock() // the debounced agent.list and push never go
			t.Cleanup(c.Destroy)
			emitted := actorValue(c, func() string {
				if err := c.applySnapshot(snap, nil); err != nil {
					t.Error(err)
				}
				c.preBufferStatus, c.replayedPanes = tc.pre, map[string]bool{"p1": tc.replayed}
				for _, to := range tc.held {
					c.eventBuffer = append(c.eventBuffer, event{"pane_agent_status_changed", map[string]any{"pane_id": "p1", "agent_status": to}})
				}
				c.drainEvents()
				return strings.Join(got, " ")
			})
			if emitted != tc.want {
				t.Errorf("emitted %q, want %q", emitted, tc.want)
			}
		})
	}
}
