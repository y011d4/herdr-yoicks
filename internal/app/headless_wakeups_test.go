package app

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/internal/worker"
	"github.com/y011d4/herdr-yoicks/tools/fakeherdr"
)

// addWorker adds w1 to the fake herdr, of the orchestrator's account (a stand-in process with
// its HOME), and returns the world.
func addWorker(t *testing.T, b *hlBridge, status string, script func(w *fakeherdr.World, pane string)) *fakeherdr.World {
	t.Helper()
	standIn := exec.Command("sleep", "600")
	standIn.Env = []string{"HOME=" + b.home, "PATH=" + os.Getenv("PATH")}
	if err := fakeherdr.StartAgent(standIn); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { standIn.Process.Kill(); standIn.Wait() })
	w := b.world
	w.Add(fakeherdr.Pane{ID: "w1p", Tab: "t9", Workspace: "w1", Agent: "claude", Status: status, Name: "w1", Cwd: b.home, Pid: standIn.Process.Pid})
	if script != nil {
		w.OnPrompt(func(pane, text string) { script(w, pane) })
	}
	b.srv.client.Refresh()
	return w
}

// finishes is a worker's script: it takes the task up and ends its turn.
func finishes(w *fakeherdr.World, pane string) {
	w.Set(pane, "working")
	w.Set(pane, "done")
}

// workerBridge is a running orchestrator (startHeadless's) and its worker w1 (addWorker's).
func workerBridge(t *testing.T, status string, script func(w *fakeherdr.World, pane string)) (*hlBridge, *fakeherdr.World) {
	t.Helper()
	b := startHeadless(t, t.TempDir(), nil, nil)
	w := addWorker(t, b, status, script)
	b.start(t)
	b.waitStatus(t, "idle")
	return b, w
}

// wakes is the [yoicks] lines about w1 the orchestrator got.
func (b *hlBridge) wakes(t *testing.T) []string { return b.wakesWith(t, "[yoicks] w1") }

// wakesWith is the lines starting with prefix the orchestrator got.
func (b *hlBridge) wakesWith(t *testing.T, prefix string) []string {
	_, stdin := b.runs(t)
	var out []string
	for _, l := range stdin {
		var m struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
		}
		json.Unmarshal([]byte(l), &m)
		for _, line := range strings.Split(m.Message.Content, "\n") {
			if strings.HasPrefix(line, prefix) {
				out = append(out, line)
			}
		}
	}
	return out
}

// prompt has the orchestrator send w1 a task; once herdr has it and the worker's script has
// run (so herdr's stall, within the window, finds it working), the delivery window passes
// while it still waits (a worker still at it is told delivered then; one done sooner was told
// at once, and no other timer moves on).
func (b *hlBridge) prompt(t *testing.T) {
	t.Helper()
	n := len(b.world.Prompts())
	b.send(t, `call agent_prompt {"name":"w1","text":"do the thing"}`)
	waitUntil(t, 10*time.Second, "w1 gets the task", func() bool { return len(b.world.Prompts()) > n && b.world.Scripts() == 0 })
	b.clock.AdvancePending(deliveryWindow) // armed before the send
	b.waitStatus(t, "done")
	_, tr, _ := b.do(t, "GET", "/api/panes/hl:"+b.name+"/transcript", b.token, nil)
	if !strings.Contains(tr, "delivered to w1") || strings.Contains(tr, "not delivered") {
		t.Fatalf("the tool's result: %s", tr)
	}
}

// waitWakes: the wake-ups are written, each once its coalescing window has passed, and
// nothing more is queued, nor written once another window has passed.
func (b *hlBridge) waitWakes(t *testing.T, want ...string) {
	t.Helper()
	h := b.srv.headless[b.name]
	waitUntil(t, 10*time.Second, "the wake-ups", func() bool {
		h.mu.Lock()
		queued := h.wakeTimer != nil
		h.mu.Unlock()
		if queued {
			b.clock.Advance(wakeCoalesce)
		}
		return len(b.wakes(t)) >= len(want)
	})
	h.mu.Lock()
	left := slices.Clone(h.wakes)
	h.mu.Unlock()
	b.clock.Advance(wakeCoalesce + time.Second)
	if got := b.wakes(t); !slices.Equal(got, want) || len(left) != 0 {
		t.Errorf("wakes %q (still queued %q), want %q", got, left, want)
	}
}

// watching waits until w1's watch has seen it at status: what a next change is told from.
func (b *hlBridge) watching(t *testing.T, status string) {
	t.Helper()
	h := b.srv.headless[b.name]
	waitUntil(t, 10*time.Second, "w1 watched at "+status, func() bool {
		h.mu.Lock()
		defer h.mu.Unlock()
		return h.watches["w1p"] != nil && h.watches["w1p"].Status == status
	})
}

// watches is the number of workers the orchestrator follows.
func (b *hlBridge) watches() int {
	h := b.srv.headless[b.name]
	h.mu.Lock()
	defer h.mu.Unlock()
	return len(h.watches)
}

// queued waits until a wake-up is queued (its window not passed yet).
func (b *hlBridge) queued(t *testing.T) {
	t.Helper()
	h := b.srv.headless[b.name]
	waitUntil(t, 10*time.Second, "a wake-up queued", func() bool { h.mu.Lock(); defer h.mu.Unlock(); return len(h.wakes) > 0 })
}

// queuedWakes is the wake-up lines the bridge still holds (not written yet): read at once, where the
// fake's stdin log lags a write.
func (b *hlBridge) queuedWakes() int {
	h := b.srv.headless[b.name]
	h.mu.Lock()
	defer h.mu.Unlock()
	return len(h.wakes)
}

// blockedAtStart: a worker blocked at its start takes no task; the orchestrator is told so and woken
// once the user has answered in its pane.
func blockedAtStart(t *testing.T, ready bool) {
	b, w := workerBridge(t, "blocked", nil)
	w.SetReady("w1p", ready)
	b.send(t, `call agent_prompt {"name":"w1","text":"do the thing"}`)
	b.waitStatus(t, "done")
	_, tr, _ := b.do(t, "GET", "/api/panes/hl:h1/transcript", b.token, nil)
	if !strings.Contains(tr, "task not sent") {
		t.Fatalf("the tool's result: %s", tr)
	}
	w.SetReady("w1p", true)
	w.Set("w1p", "idle") // the user answered the folder-trust question
	b.waitWakes(t, "[yoicks] w1: ready, task not sent")
	if n := len(w.Prompts()); n != 0 {
		t.Errorf("%d prompts", n)
	}
}

// deskText: control characters (C0, DEL, C1) out but line breaks and tabs; a leading !, after any whitespace or a
// control character, refused, and so is a slash command but /exit; ! and / later in the text are words.
func TestDeskText(t *testing.T) {
	for in, want := range map[string]string{
		"fix it":                                "fix it",
		"a\n\tb\r\nc":                           "a\n\tb\nc",
		"\u001b[201~x\u0007\u007f\u0085\u009by": "[201~xy",
		"/exit":                                 "/exit",
		"  /exit \n":                            "  /exit \n",
		"look at /api, then !important":         "look at /api, then !important",
		"ログインを直す":                               "ログインを直す",
		"\u001b":                                "",
		"!ls":                                   "!",
		"\t\n !ls":                              "!",
		"\u0000!ls":                             "!",
		"/clear":                                "/",
		"/exit now":                             "/",
		"/EXIT":                                 "/",
		"/home/x is wrong":                      "/",
	} {
		got, err := deskText(in)
		switch {
		case want == "!" || want == "/":
			if err == nil || !strings.Contains(err.Error(), map[string]string{"!": "shell command", "/": "slash command"}[want]) {
				t.Errorf("%q: %q %v", in, got, err)
			}
		case err != nil || got != want:
			t.Errorf("%q: %q %v, want %q", in, got, err, want)
		}
	}
}

func TestHeadlessWakeUps(t *testing.T) {
	needsAccounts(t)
	// (that herdr's wait outlasts the request timeout: internal/herdr's TestCall)
	t.Run("a worker that finishes after 10 s wakes it once", func(t *testing.T) {
		b, w := workerBridge(t, "idle", func(w *fakeherdr.World, pane string) { w.Set(pane, "working") })
		b.prompt(t) // it takes the task up: delivered as the window ends
		b.clock.Advance(10 * time.Second)
		w.Set("w1p", "done")
		b.waitWakes(t, "[yoicks] w1: working → done")
		if n := len(w.Prompts()); n != 1 || b.watches() != 1 {
			t.Errorf("%d prompts, %d watches", n, b.watches())
		}
	})
	t.Run("at once, and blocked then done", func(t *testing.T) {
		b, w := workerBridge(t, "idle", finishes)
		b.prompt(t)
		b.waitWakes(t, "[yoicks] w1: working → done")

		w.OnPrompt(func(pane, text string) {
			w.Set(pane, "working")
			w.Set(pane, "blocked")
		})
		b.prompt(t)
		b.waitWakes(t, "[yoicks] w1: working → done", "[yoicks] w1: working → blocked")
		w.Set("w1p", "working") // the user answers in its pane
		b.watching(t, "working")
		w.Set("w1p", "done")
		b.waitWakes(t, "[yoicks] w1: working → done", "[yoicks] w1: working → blocked", "[yoicks] w1: working → done")
		var told []string // its Desk's activity: each change told, once (a watched worker's blocked isn't noted again)
		for _, e := range b.srv.activity.Page(b.name, 0).Events {
			if e.Kind == "worker_status" {
				told = append(told, *e.Agent+" "+e.Text+" "+*e.Notice)
			}
		}
		if want := []string{"w1 done [yoicks] w1: working → done", "w1 blocked [yoicks] w1: working → blocked", "w1 done [yoicks] w1: working → done"}; !slices.Equal(told, want) {
			t.Errorf("activity %q", told)
		}
		if b.watches() != 1 {
			t.Errorf("%d watches", b.watches())
		}
	})
	for _, ready := range []bool{false, true} {
		// herdr answers agent_not_ready while a startup question holds it, agent_blocked at a dialog
		// (the folder-trust one of a worker in a new dir)
		t.Run(fmt.Sprintf("a worker blocked at its start (interactive %v) wakes it once ready", ready), func(t *testing.T) {
			blockedAtStart(t, ready)
		})
	}
	t.Run("a worker blocked in a task of its own is followed once answered", func(t *testing.T) {
		b, w := workerBridge(t, "blocked", nil)
		b.send(t, `call agent_prompt {"name":"w1","text":"do the thing"}`)
		b.waitStatus(t, "done")
		w.Set("w1p", "working") // the user answered its permission question: it works on
		b.watching(t, "working")
		w.Set("w1p", "blocked") // and asks another
		b.waitWakes(t, "[yoicks] w1: working → blocked")
		w.Set("w1p", "working")
		b.watching(t, "working")
		w.Set("w1p", "done")
		// its own task's end: the orchestrator's task still waits to be sent
		b.waitWakes(t, "[yoicks] w1: working → blocked", "[yoicks] w1: working → done, ready, task not sent")
		if n := len(w.Prompts()); n != 0 || b.watches() != 1 {
			t.Errorf("%d prompts, %d watches", n, b.watches())
		}
	})
	t.Run("a turn of its own after its end wakes it once it holds", func(t *testing.T) {
		b, w := workerBridge(t, "idle", finishes)
		b.prompt(t)
		b.waitWakes(t, "[yoicks] w1: working → done") // its turn ends, a background task (CI) still running
		w.Set("w1p", "idle")                          // the user looks at its pane: no turn
		w.Set("w1p", "working")                       // the task's event: it goes on with no prompt
		b.watching(t, "working")
		w.Set("w1p", "done")
		b.waiting(t, "the quiet time", resumeQuiet)
		w.Set("w1p", "working")      // back at it within the quiet time: not told
		b.clock.Advance(time.Second) // (so the next quiet wait is told from the one it left behind)
		w.Set("w1p", "done")
		b.pass(t, "the quiet time", resumeQuiet)
		b.waitWakes(t, "[yoicks] w1: working → done", "[yoicks] w1: working → done")
		if n := len(w.Prompts()); n != 1 || b.watches() != 1 { // still followed, for its next turn
			t.Errorf("%d prompts, %d watches", n, b.watches())
		}
	})
	t.Run("a watch re-armed at its end tells a turn that ended meanwhile", func(t *testing.T) {
		b, w := workerBridge(t, "idle", finishes)
		b.prompt(t)
		b.waitWakes(t, "[yoicks] w1: working → done")
		raw, _ := b.srv.rpc("agent.get", map[string]any{"target": "w1p"})
		_, seq, _ := agentState(raw)
		h := b.srv.headless["h1"]
		h.mu.Lock()
		epoch := h.epoch
		h.mu.Unlock()
		// saved at an earlier end (seq-1): it has ended a turn since, unseen
		if !h.watch(&hlWatch{Pane: "w1p", Name: "w1", Status: "done", Seq: seq - 1}, "", nil, epoch) {
			t.Fatal("not watched")
		}
		b.pass(t, "the quiet time", resumeQuiet)
		b.waitWakes(t, "[yoicks] w1: working → done", "[yoicks] w1: working → done")

		w.Set("w1p", "working") // another turn of its own
		b.watching(t, "working")
		w.Set("w1p", "done")
		b.waiting(t, "the quiet time", resumeQuiet)
		w.Remove("w1p") // its pane closed before the end held: not told
		waitUntil(t, 10*time.Second, "the watch ended", func() bool { return b.watches() == 0 })
		b.waitWakes(t, "[yoicks] w1: working → done", "[yoicks] w1: working → done")
	})
	t.Run("a turn between a look and its wait is told", func(t *testing.T) {
		var mu sync.Mutex
		atLook := map[string]func() error{} // by pane: runs once, at its next agent.get, after herdr has answered it
		b := startHeadless(t, t.TempDir(), nil, func(h *headlessRunner) {
			rpc := h.rpc
			h.rpc = func(method string, params map[string]any) (json.RawMessage, error) {
				raw, err := rpc(method, params)
				pane, _ := params["target"].(string)
				mu.Lock()
				f := atLook[pane]
				if method == "agent.get" {
					delete(atLook, pane)
				}
				mu.Unlock()
				if method == "agent.get" && f != nil && err == nil {
					err = f()
				}
				return raw, err
			}
		})
		w := b.world
		for _, p := range []string{"w1", "w1b"} {
			w.Add(fakeherdr.Pane{ID: p + "p", Tab: "t9", Workspace: "w1", Agent: "claude", Status: "done", Name: p})
		}
		b.start(t)
		b.waitStatus(t, "idle")
		h := b.srv.headless["h1"]
		h.mu.Lock()
		epoch := h.epoch
		h.mu.Unlock()
		// a watch saved at its end (as a re-arm makes it), its first look running f: each case on
		// a pane of its own, so no other watch's look takes it
		watch := func(pane, name string, f func() error) {
			raw, _ := b.srv.rpc("agent.get", map[string]any{"target": pane})
			_, seq, _ := agentState(raw)
			mu.Lock()
			atLook[pane] = f
			mu.Unlock()
			if !h.watch(&hlWatch{Pane: pane, Name: name, Status: "done", Seq: seq}, "", nil, epoch) {
				t.Fatal("not watched")
			}
		}
		turn := func(pane string) { w.Set(pane, "working"); w.Set(pane, "done") }
		watch("w1p", "w1", func() error { turn("w1p"); return nil }) // a whole turn between the look's answer and the wait
		b.pass(t, "the look again", resumeRecheck)
		b.pass(t, "the quiet time", resumeQuiet)
		b.waitWakes(t, "[yoicks] w1: working → done")

		watch("w1bp", "w1b", func() error { turn("w1bp"); return fmt.Errorf("connection refused") }) // a turn, then a look that fails
		b.pass(t, "the retry", time.Second)
		b.pass(t, "the quiet time", resumeQuiet)
		b.waitWakes(t, "[yoicks] w1: working → done", "[yoicks] w1b: working → done")
	})
	// a Claude Code still starting up takes the text into its input box and drops the Enter:
	// herdr answers agent_prompt_stalled, and yoicks presses Enter again
	t.Run("a stalled prompt taken up at Enter again is delivered", func(t *testing.T) {
		b, w := workerBridge(t, "idle", nil)
		var enters atomic.Int32
		w.OnKeys(func(pane string, keys []string) { // the second Enter takes
			if slices.Equal(keys, []string{"enter"}) && enters.Add(1) == 2 {
				w.Set(pane, "working")
			}
		})
		b.send(t, `call agent_prompt {"name":"w1","text":"do the thing"}`)
		b.pass(t, "herdr's stall", 5*time.Second)
		b.pass(t, "a press's wait", worker.TakeUpWait)
		b.waitStatus(t, "done")
		if _, tr, _ := b.do(t, "GET", "/api/panes/hl:h1/transcript", b.token, nil); !strings.Contains(tr, "delivered to w1") || strings.Contains(tr, "not delivered") {
			t.Fatalf("the tool's result: %s", tr)
		}
		w.Set("w1p", "done")
		b.waitWakes(t, "[yoicks] w1: working → done")
		if n := enters.Load(); n != 2 || len(w.Prompts()) != 1 {
			t.Errorf("%d Enters, %d prompts", n, len(w.Prompts()))
		}
	})
	t.Run("a stalled prompt it never starts on is not delivered", func(t *testing.T) {
		b, _ := workerBridge(t, "idle", nil)
		n := len(b.fake.Requests())
		b.send(t, `call agent_prompt {"name":"w1","text":"do the thing"}`)
		b.pass(t, "herdr's stall", 5*time.Second)
		for range worker.TakeUpTries {
			b.pass(t, "a press's wait", worker.TakeUpWait)
		}
		b.waitStatus(t, "done")
		if _, tr, _ := b.do(t, "GET", "/api/panes/hl:h1/transcript", b.token, nil); !strings.Contains(tr, "not delivered to w1: it never started on the text") {
			t.Fatalf("the tool's result: %s", tr)
		}
		var keys, cleared int
		for _, r := range b.fake.Requests()[n:] {
			keys += strings.Count(r.Method, "agent.send_keys")
			if r.Method == "pane.send_text" && strings.Contains(string(r.Params), `"text":"`+strings.Repeat(`\u0015`, len(worker.ComposerClear))+`"`) {
				cleared++
			}
		}
		if keys != worker.TakeUpTries || cleared != 1 || b.watches() != 0 {
			t.Errorf("%d Enters, cleared %d times, %d watches", keys, cleared, b.watches())
		}
		// the call lasted 25 s of its clock: kept alive past MCP's 60 s as approve is
		if f, _ := os.ReadFile(b.log); !strings.Contains(string(f), `"progress"`) {
			t.Error("no progress sent")
		}
	})
	t.Run("a stall after the window wakes it", func(t *testing.T) {
		b, w := workerBridge(t, "idle", nil)
		w.StallAfter(deliveryWindow + time.Second) // herdr slower than the window allows for
		b.prompt(t)                                // delivered as the window ends
		b.clock.Advance(time.Second)
		for range worker.TakeUpTries {
			b.pass(t, "a press's wait", worker.TakeUpWait)
		}
		b.waitWakes(t, "[yoicks] w1: it never started on the text (Enter pressed again 4 times); its input box is cleared, so send it again")
		if b.watches() != 0 {
			t.Errorf("%d watches", b.watches())
		}
	})
	t.Run("a prompt it ends on is delivered", func(t *testing.T) {
		b, _ := workerBridge(t, "idle", func(w *fakeherdr.World, pane string) { w.Remove(pane) })
		b.send(t, `call agent_prompt {"name":"w1","text":"/exit"}`)
		b.waitStatus(t, "done")
		if _, tr, _ := b.do(t, "GET", "/api/panes/hl:h1/transcript", b.token, nil); !strings.Contains(tr, "delivered to w1: it is no longer running") {
			t.Fatalf("the tool's result: %s", tr)
		}
		if b.watches() != 0 {
			t.Errorf("%d watches", b.watches())
		}
	})
	t.Run("a worker gone in its turn wakes it", func(t *testing.T) {
		b, w := workerBridge(t, "idle", func(w *fakeherdr.World, pane string) { w.Set(pane, "working") })
		b.prompt(t)
		w.Remove("w1p") // it crashed, or its pane was closed
		b.waitWakes(t, "[yoicks] w1: no longer running")
		if b.watches() != 0 {
			t.Errorf("%d watches", b.watches())
		}
	})
	t.Run("a worker gone from the State first in its turn wakes it once", func(t *testing.T) {
		b, w := workerBridge(t, "idle", func(w *fakeherdr.World, pane string) { w.Set(pane, "working") })
		b.prompt(t)            // told delivered as the window ends, herdr's wait still held
		b.srv.broadcastState() // a State with its pane: seen
		b.srv.headless["h1"].dropGone(&model.State{})
		w.Remove("w1p") // herdr's answer to a wait that is gone
		b.waitWakes(t, "[yoicks] w1: no longer running")
	})
	// past its first turn, herdr's level waits tell it (agent_not_running), or the State first (its pane gone): once
	blocked := func(t *testing.T) (*hlBridge, *fakeherdr.World) {
		b, w := workerBridge(t, "idle", func(w *fakeherdr.World, pane string) {
			w.Set(pane, "working")
			w.Set(pane, "blocked")
		})
		b.prompt(t)
		b.waitWakes(t, "[yoicks] w1: working → blocked")
		return b, w
	}
	t.Run("a worker gone at a question wakes it once", func(t *testing.T) {
		b, w := blocked(t)
		w.Remove("w1p") // its pane closed while it waited on the user
		b.waitWakes(t, "[yoicks] w1: working → blocked", "[yoicks] w1: no longer running")
		if b.watches() != 0 {
			t.Errorf("%d watches", b.watches())
		}
	})
	t.Run("a worker gone in a later turn wakes it once", func(t *testing.T) {
		b, w := blocked(t)
		w.Set("w1p", "working") // answered in its pane
		b.watching(t, "working")
		w.Exit("w1p") // its agent crashed, its pane left a shell
		b.waitWakes(t, "[yoicks] w1: working → blocked", "[yoicks] w1: no longer running")
		if b.watches() != 0 {
			t.Errorf("%d watches", b.watches())
		}
	})
	t.Run("a worker gone from the State first at a question wakes it once", func(t *testing.T) {
		b, w := blocked(t)
		b.srv.broadcastState() // a State with its pane: seen
		b.srv.headless["h1"].dropGone(&model.State{})
		w.Remove("w1p") // herdr's answer to a wait that is gone
		b.waitWakes(t, "[yoicks] w1: working → blocked", "[yoicks] w1: no longer running")
	})
	t.Run("a worker gone after its end wakes nothing", func(t *testing.T) {
		b, w := workerBridge(t, "idle", finishes)
		b.prompt(t)
		b.waitWakes(t, "[yoicks] w1: working → done")
		w.Remove("w1p") // it ended (an /exit typed in its pane)
		waitUntil(t, 10*time.Second, "the watch ended", func() bool { return b.watches() == 0 })
		b.waitWakes(t, "[yoicks] w1: working → done")
	})
	t.Run("a watch re-armed after a bridge restart tells a change meanwhile", func(t *testing.T) {
		state := t.TempDir()
		b := startHeadless(t, state, nil, nil)
		w := addWorker(t, b, "idle", func(w *fakeherdr.World, pane string) { w.Set(pane, "working") })
		b.start(t)
		b.waitStatus(t, "idle")
		b.prompt(t)
		b.srv.shutdownHeadless()
		// the watch, cancelled, notes the delivered task's working as its wait ends, after
		// Shutdown has saved the status from before the send: b2 reads that last save
		waitUntil(t, 10*time.Second, "the watch saved at working", func() bool {
			saved, _ := os.ReadFile(hlFile(state, "h1", "session.json"))
			var st struct{ Watches []hlWatch }
			json.Unmarshal(saved, &st)
			return len(st.Watches) == 1 && st.Watches[0].Pane == "w1p" && st.Watches[0].Status == "working"
		})
		w.Set("w1p", "done") // while no bridge runs

		b2 := startHeadless(t, state, nil, nil) // another herdr world: the worker there, done
		b2.world.Add(fakeherdr.Pane{ID: "w1p", Tab: "t9", Workspace: "w1", Agent: "claude", Status: "working", Name: "w1"})
		b2.world.Set("w1p", "done") // a state_change_seq of its own (herdr counts again from its start)
		b2.srv.startHeadless()
		b2.waitWakes(t, "[yoicks] w1: working → done")
	})
	t.Run("no wake-up for a replay of the state already told (a reconnect, a re-arm)", func(t *testing.T) {
		b, w := workerBridge(t, "idle", finishes)
		b.prompt(t)
		b.waitWakes(t, "[yoicks] w1: working → done")
		// a watch saved at that done, re-armed: it waits, quiet, for a turn of its own
		raw, _ := b.srv.rpc("agent.get", map[string]any{"target": "w1p"})
		status, seq, _ := agentState(raw)
		h := b.srv.headless["h1"]
		h.mu.Lock()
		epoch := h.epoch
		h.mu.Unlock()
		if !h.watch(&hlWatch{Pane: "w1p", Name: "w1", Status: status, Seq: seq}, "", nil, epoch) {
			t.Fatal("not watched")
		}
		b.srv.client.Refresh() // a reconnect's fresh snapshot
		w.Set("w1p", "idle")   // a look at its pane
		for range 2 {          // each look again finds no turn ended: it waits on, quiet
			b.pass(t, "the look again", resumeRecheck)
		}
		b.waiting(t, "the look again", resumeRecheck) // again
		b.waitWakes(t, "[yoicks] w1: working → done")
		w.Set("w1p", "working") // a turn of its own
		b.watching(t, "working")
		w.Set("w1p", "done")
		b.pass(t, "the quiet time", resumeQuiet)
		b.waitWakes(t, "[yoicks] w1: working → done", "[yoicks] w1: working → done")
		if b.watches() != 1 {
			t.Errorf("%d watches", b.watches())
		}
	})
}

// A wake-up the child can't take (down, or the bridge restarting, before the coalesced
// write) waits, saved, for its next start.
func TestHeadlessWakeWaitsForTheChild(t *testing.T) {
	needsAccounts(t)
	t.Run("a child down when the timer fires gets it once restarted", func(t *testing.T) {
		b := startHeadless(t, t.TempDir(), nil, func(h *headlessRunner) { h.restartDelays = []time.Duration{6 * time.Second} })
		addWorker(t, b, "idle", finishes)
		b.start(t)
		b.waitStatus(t, "idle")
		b.prompt(t)
		b.queued(t) // the worker is done: its wake-up queued, not written yet
		if q := b.view(t).Headless.Queued; q != 1 {
			t.Errorf("state queued %d, want 1", q)
		}
		b.send(t, "crash")
		b.waitFor(t, "the child down", func(v model.OrchestratorView) bool { return v.PaneID == nil })
		if q := b.view(t).Headless.Queued; q != 0 {
			t.Errorf("state queued %d with no child, want 0", q)
		}
		b.clock.Advance(wakeCoalesce + time.Second) // past the 3 s timer, within the 6 s down
		if got := b.wakes(t); len(got) != 0 {
			t.Fatalf("written with no child: %q", got)
		}
		b.restartDue()
		b.waitWakes(t, "[yoicks] w1: working → done")
	})
	t.Run("a Stop drops the queue", func(t *testing.T) {
		b, _ := workerBridge(t, "idle", finishes)
		b.prompt(t)
		b.queued(t)
		b.post(t, "stop", "")
		b.start(t)
		b.waitStatus(t, "idle")
		b.clock.Advance(wakeCoalesce + time.Second)
		if got := b.wakes(t); len(got) != 0 {
			t.Errorf("wakes %q", got)
		}
		if v := b.view(t); v.Headless.Status != "idle" {
			t.Errorf("status %s: something was written", v.Headless.Status)
		}
	})
	t.Run("one coming due as the bridge shuts down isn't written to the child it stops", func(t *testing.T) {
		b, _ := workerBridge(t, "idle", finishes)
		b.prompt(t)
		b.queued(t)
		h := b.srv.headless[b.name]
		h.mu.Lock()
		h.closed = true // Shutdown's first step: its child is still up
		h.mu.Unlock()
		b.clock.Advance(wakeCoalesce + time.Second)
		if got := b.wakes(t); len(got) != 0 {
			t.Errorf("written during the shutdown: %q", got)
		}
		if b.queuedWakes() != 1 {
			t.Error("dropped: it should wait, saved, for the restart")
		}
	})
	t.Run("across a bridge restart", func(t *testing.T) {
		state := t.TempDir()
		b := startHeadless(t, state, nil, nil)
		addWorker(t, b, "idle", finishes)
		b.start(t)
		b.waitStatus(t, "idle")
		b.prompt(t)
		b.queued(t)
		b.srv.shutdownHeadless()
		b.clock.Advance(wakeCoalesce + time.Second) // its timer finds no child
		if saved, _ := os.ReadFile(hlFile(state, "h1", "session.json")); !strings.Contains(string(saved), `"wakes":["[yoicks] w1: working → done"]`) {
			t.Fatalf("saved %s", saved)
		}
		b2 := startHeadless(t, state, nil, nil)
		b2.srv.startHeadless()
		b2.waitWakes(t, "[yoicks] w1: working → done")
		if saved, _ := os.ReadFile(hlFile(state, "h1", "session.json")); strings.Contains(string(saved), "wakes") {
			t.Errorf("still saved after the write: %s", saved)
		}
	})
}

// A wake-up never stands behind a question the user isn't at: it waits in the bridge while the
// question is young (answered meanwhile, it goes after the answer), and once the question has been
// open deferAfter it is put off, as Answer later does, and the wake-up written.
func TestHeadlessWakeDefersAQuestion(t *testing.T) {
	b := runningHeadless(t)
	h := b.srv.headless[b.name]
	written := func() int { return len(b.wakesWith(t, "[yoicks] news")) }

	p := b.ask(t, "ask")
	h.queueSchedule("[yoicks] news 1")
	b.clock.Advance(deferAfter - time.Second) // looked at each wakeCoalesce: still held
	if v := b.view(t); v.Headless.Pending == nil || len(v.Headless.Deferred) != 0 || b.queuedWakes() != 1 || written() != 0 {
		t.Fatalf("within the grace: pending %v, deferred %v, %d held, %d written", v.Headless.Pending, v.Headless.Deferred, b.queuedWakes(), written())
	}
	b.ok(t, "answer", `{"id":"`+p.ID+`","answers":{"Which fruit?":"apple"}}`)
	b.waitStatus(t, "done")
	b.clock.Advance(wakeCoalesce) // the next look: answered, so it goes
	b.waitStdin(t, `"content":"[yoicks] news 1"`)
	b.waitStatus(t, "done")
	if got := deferredIDs(b.view(t)); len(got) != 0 {
		t.Errorf("answered in time: deferred %v", got)
	}

	p = b.ask(t, "ask")
	b.clock.Advance(deferAfter) // nothing waits behind it: it stays open
	if v := b.view(t); v.Headless.Pending == nil || v.Headless.Status != "blocked" {
		t.Fatalf("no wake-up, no deferral: %+v", v.Headless)
	}
	h.queueSchedule("[yoicks] news 2")
	b.pass(t, "the wake-up", wakeCoalesce) // open that long already: put off at the first look
	v := b.waitFor(t, "it put off", func(v model.OrchestratorView) bool { return v.Headless.Pending == nil && len(v.Headless.Deferred) == 1 })
	if v.Headless.Deferred[0].ID != p.ID {
		t.Errorf("deferred %+v, want %s", v.Headless.Deferred, p.ID)
	}
	b.waitStdin(t, `"content":"[yoicks] news 2"`)
	b.waitStatus(t, "done")
	_, tr, _ := b.do(t, "GET", "/api/panes/hl:h1/transcript", b.token, nil)
	if !strings.Contains(tr, `"text":"This question is deferred: `) || !strings.Contains(tr, `"text":"echo: [yoicks] news 2"`) {
		t.Errorf("the transcript: %s", tr)
	}
	// its answer still reaches it
	b.ok(t, "answer", `{"id":"`+p.ID+`","answers":{"Which fruit?":"cherry"}}`)
	b.waitStdin(t, stdinContent("> Question: Which fruit?\n\ncherry"))
	b.waitStatus(t, "done")

}

// The saved watches stay saved until the child has started and each is re-armed: a start
// refused on the way keeps them.
func TestHeadlessSavedWatchesOutliveARefusedStart(t *testing.T) {
	fakeClaudeEnv(t)
	state := t.TempDir()
	os.MkdirAll(filepath.Dir(hlFile(state, "h1", "session.json")), 0o700)
	saved := `{"sessionId":"` + newUUID() + `","wanted":true,"watches":[{"pane":"w1p","name":"w1","cwd":"","status":"working","seq":7,"startup":false}]}`
	os.WriteFile(hlFile(state, "h1", "session.json"), []byte(saved), 0o600)
	t.Setenv("FAKECLAUDE_AUTH", "api_key")
	b := startHeadless(t, state, nil, nil)
	if status, _ := b.post(t, "start", ""); status != 409 {
		t.Fatalf("start: %d", status)
	}
	h0 := b.srv.headless["h1"] // anything saved meanwhile (a spawn failing, the bridge ending) keeps them
	h0.mu.Lock()
	h0.persist()
	h0.mu.Unlock()
	if got, _ := os.ReadFile(hlFile(state, "h1", "session.json")); !strings.Contains(string(got), `"pane":"w1p"`) {
		t.Fatalf("lost: %s", got)
	}
	t.Setenv("FAKECLAUDE_AUTH", "claude.ai/max")
	b2 := startHeadless(t, state, nil, nil)
	b2.world.Add(fakeherdr.Pane{ID: "w1p", Tab: "t9", Workspace: "w1", Agent: "claude", Status: "working", Name: "w1"})
	b2.start(t)
	h := b2.srv.headless["h1"]
	waitUntil(t, 5*time.Second, "re-armed", func() bool { h.mu.Lock(); defer h.mu.Unlock(); return h.watches["w1p"] != nil && len(h.saved) == 0 })
	if got, _ := os.ReadFile(hlFile(state, "h1", "session.json")); !strings.Contains(string(got), `"pane":"w1p"`) {
		t.Errorf("not saved once running: %s", got)
	}
}

// A saved watch that settles as soon as it is re-armed leaves no saved copy for a later
// save to write back (a bridge stop then would bring back the watch from before its wake-up).
func TestHeadlessRearmedWatchLeavesNoSavedCopy(t *testing.T) {
	state := t.TempDir()
	b := startHeadless(t, state, nil, nil)
	b.world.Add(fakeherdr.Pane{ID: "w1p", Tab: "t9", Workspace: "w1", Agent: "claude", Status: "done", Name: "w1"})
	h := b.srv.headless["h1"]
	saved := hlWatch{Pane: "w1p", Name: "w1", Status: "working", Seq: 7}
	h.mu.Lock()
	h.saved, h.wanted = []hlWatch{saved}, true
	gen := h.gen
	h.mu.Unlock()
	h.watch(&saved, "", nil, gen) // as rearm does
	waitUntil(t, 5*time.Second, "settled", func() bool { h.mu.Lock(); defer h.mu.Unlock(); return len(h.wakes) == 1 })
	h.mu.Lock()
	h.persist() // any later save, a bridge stop's say
	h.mu.Unlock()
	got, _ := os.ReadFile(hlFile(state, "h1", "session.json"))
	if !strings.Contains(string(got), "w1: working → done") || strings.Count(string(got), `"pane":"w1p"`) != 1 || strings.Contains(string(got), `"status":"working"`) {
		t.Errorf("saved: %s", got)
	}
}

// Clear forgets its workers for good: the wake-up queued for the old session never reaches the
// fresh one (its timer finds a new generation), and the cleared state is saved before the
// start, so a refused start (and a bridge restart then) can't bring the old watches back.
func TestHeadlessClearForgetsWorkers(t *testing.T) {
	needsAccounts(t)
	state := t.TempDir()
	b := startHeadless(t, state, nil, nil)
	addWorker(t, b, "idle", finishes)
	b.start(t)
	b.waitStatus(t, "idle")
	b.prompt(t)
	b.queued(t) // not written yet
	saved, _ := os.ReadFile(hlFile(state, "h1", "session.json"))
	if !strings.Contains(string(saved), `"wakes":["[yoicks] w1: working → done"]`) || !strings.Contains(string(saved), `"status":"done"`) {
		t.Fatalf("the wake-up and the watch at its end, saved together: %s", saved)
	}
	// a Clear whose start is refused (a settings file with an API key helper)
	settings := filepath.Join(b.home, ".claude", "settings.json")
	os.MkdirAll(filepath.Dir(settings), 0o700)
	os.WriteFile(settings, []byte(`{"apiKeyHelper":"/bin/key"}`), 0o600)
	if status, body := b.post(t, "clear", ""); status != 409 {
		t.Fatalf("clear: %d %s", status, body)
	}
	saved, _ = os.ReadFile(hlFile(state, "h1", "session.json"))
	if !strings.Contains(string(saved), `"sessionId":""`) || strings.Contains(string(saved), "wakes") || strings.Contains(string(saved), "w1p") {
		t.Fatalf("after the refused clear: %s", saved)
	}
	os.Remove(settings)
	b.start(t)
	b.waitStatus(t, "idle")
	b.clock.Advance(wakeCoalesce + time.Second)
	if got := b.wakes(t); len(got) != 0 {
		t.Errorf("the old session's wake-up reached the fresh one: %q", got)
	}
	if v := b.view(t); v.Headless.Status != "idle" {
		t.Errorf("status %s: something was written to the fresh child", v.Headless.Status)
	}
	// idle comes at the spawn, before the child has logged its argv
	var runs []procArgs
	waitUntil(t, 5*time.Second, "the second run", func() bool { runs, _ = b.runs(t); return len(runs) == 2 })
	if last := runs[len(runs)-1].argv; last[6] != "--session-id" || last[7] == runs[0].argv[7] {
		t.Errorf("not a fresh session: %v", last)
	}
}

func TestWakeHold(t *testing.T) {
	now := time.Unix(1000, 0)
	young, old := &hlPending{at: now.Add(time.Second - deferAfter)}, &hlPending{at: now.Add(-deferAfter)}
	for _, c := range []struct {
		held         bool
		p            *hlPending
		wait, putOff bool
	}{
		{false, old, false, false},
		{true, nil, true, false}, // one on its way
		{true, young, true, false},
		{true, old, false, true},
		{true, &hlPending{at: old.at, permission: true}, true, false}, // never put off
	} {
		if wait, putOff := wakeHold(c.held, c.p, now); wait != c.wait || putOff != c.putOff {
			t.Errorf("held %v, %+v: wait %v, put off %v", c.held, c.p, wait, putOff)
		}
	}
}

func TestWakeText(t *testing.T) {
	if got := wakeText([]string{"[yoicks] a", "", "[yoicks] b\n[yoicks] | c"}); got != "[yoicks] a\n[yoicks] b\n[yoicks] | c" {
		t.Errorf("%q", got)
	}
	if got := wakeText([]string{""}); got != "" { // all taken back
		t.Errorf("%q", got)
	}
}

func TestWatchStep(t *testing.T) {
	for _, c := range []struct {
		from, to string
		unsent   bool
		line     string
		until    []string
	}{
		{"done", "working", true, "", worker.UntilSettled},
		{"working", "blocked", true, "w1: working → blocked", untilMoved},
		{"working", "done", false, "w1: working → done", untilResumed},
		{"blocked", "idle", true, "w1: blocked → idle, ready, task not sent", untilResumed},
	} {
		if line, until := watchStep(&hlWatch{Name: "w1", Status: c.from, Unsent: c.unsent}, c.to); line != c.line || !slices.Equal(until, c.until) {
			t.Errorf("%s → %s (unsent %v): %q %v", c.from, c.to, c.unsent, line, until)
		}
	}
}
