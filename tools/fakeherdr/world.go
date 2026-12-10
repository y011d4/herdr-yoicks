package fakeherdr

import (
	"encoding/json"
	"sync"
	"time"
)

// Pane is one pane of the fake session. Agent "" is a plain shell. For the agent calls:
// Name (an agent name, also a target), Cwd, Pid (pane.process_info's foreground process,
// whose /proc the account checks read) and NotReady (agent.prompt answers agent_not_ready).
// Session is its Claude Code session (pane.get's and agent.list's agent_session, which names its transcript),
// and Screen what pane.read shows: what the app drew from the input typed into the pane so
// far (Typed's), a fake TUI.
type Pane struct {
	ID, Tab, Workspace string
	Agent, Status      string
	Name, Cwd          string
	Pid                int
	NotReady           bool
	ReadyUnknown       bool // agent.get's interactive_ready null, as herdr often has it for an agent that has run a while
	Session            string
	Screen             func(typed []string) string
	completionSeq      int64
	stateChangeSeq     int64
}

// Prompt is an agent.prompt the world got.
type Prompt struct{ Pane, Text string }

// World is the herdr session a Server answers session.snapshot and agent.list
// from. Changing it doesn't emit events; scenarios do that themselves, so they can
// also change it without an event (a change the client must catch by snapshot).
type World struct {
	mu            sync.Mutex
	panes         []Pane
	changeSeq     int64
	snapshotDelay time.Duration
	snapshotLate  bool // read the world after the delay rather than before it

	// onPrompt (when set) runs on its own goroutine for each delivered agent.prompt: the
	// worker's script (Set its status over time). stallAfter is how long an agent.prompt
	// wait sees no change before it answers agent_prompt_stalled (herdr: 5 s).
	onPrompt      func(paneID, text string)
	onKeys        func(paneID string, keys []string) // the same for each agent.send_keys
	scripts       int                                // their runs not yet returned
	stallAfter    time.Duration
	prompts       []Prompt
	typed         map[string][]string // pane id → what pane.send_text and pane.send_input wrote into it
	notifications []map[string]any
	watchers      map[*watcher]struct{} // the held waits
	clock         Clock                 // the waits' deadlines (nil: the real time)
}

// NewWorld starts with three panes in one workspace: p1 (claude, idle), p2
// (claude, working) and p3 (a shell), each in its own tab.
func NewWorld() *World {
	return &World{panes: []Pane{
		{ID: "p1", Tab: "t1", Workspace: "w1", Agent: "claude", Status: "idle"},
		{ID: "p2", Tab: "t2", Workspace: "w1", Agent: "claude", Status: "working"},
		{ID: "p3", Tab: "t3", Workspace: "w1"},
	}}
}

// Set changes a pane's agent status and returns the old one. A change to done
// counts as a completion (completion_seq goes up); every change gets the next
// state_change_seq, as herdr's agent.list reports them.
func (w *World) Set(paneID, status string) string {
	w.mu.Lock()
	defer w.mu.Unlock()
	for i := range w.panes {
		p := &w.panes[i]
		if p.ID != paneID {
			continue
		}
		from := p.Status
		if from != status {
			p.Status = status
			w.changeSeq++
			p.stateChangeSeq = w.changeSeq
			if status == "done" {
				p.completionSeq++
			}
			w.tell(change{pane: p.ID, to: status, agent: agentInfo(p)})
		}
		return from
	}
	return ""
}

// Add puts a new pane into the world.
func (w *World) Add(p Pane) {
	w.mu.Lock()
	w.panes = append(w.panes, p)
	w.mu.Unlock()
}

// Exit ends a pane's agent and leaves the pane, a plain shell from then on (an agent that
// quit): the agent calls no longer find it.
func (w *World) Exit(paneID string) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if p := w.find(paneID); p != nil {
		p.Agent, p.Status, p.Name = "", "", ""
		w.tell(change{pane: paneID})
	}
}

// Remove takes a pane out of the world (its agent ended, the pane closed).
func (w *World) Remove(paneID string) {
	w.mu.Lock()
	defer w.mu.Unlock()
	for i, p := range w.panes {
		if p.ID == paneID {
			w.panes = append(w.panes[:i], w.panes[i+1:]...)
			w.tell(change{pane: paneID})
			return
		}
	}
}

// OnPrompt sets the workers' script: f runs on its own goroutine for each delivered
// agent.prompt (and Sets the pane's status over time, say).
func (w *World) OnPrompt(f func(paneID, text string)) {
	w.mu.Lock()
	w.onPrompt = f
	w.mu.Unlock()
}

// Scripts is the number of OnPrompt and OnKeys runs not yet returned: counted from the call
// they answer (a prompt in Prompts has its run counted), so a test can let the worker react
// before it moves the clock.
func (w *World) Scripts() int {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.scripts
}

// script runs f, a worker's script, on its own goroutine, counted in Scripts; w.mu held.
func (w *World) script(f func()) {
	w.scripts++
	go func() {
		defer func() {
			w.mu.Lock()
			w.scripts--
			w.mu.Unlock()
		}()
		f()
	}()
}

// OnKeys is OnPrompt for agent.send_keys (an Enter pressed again, say).
func (w *World) OnKeys(f func(paneID string, keys []string)) {
	w.mu.Lock()
	w.onKeys = f
	w.mu.Unlock()
}

// StallAfter sets how long an agent.prompt wait sees no change before it answers
// agent_prompt_stalled (herdr: 5 s).
func (w *World) StallAfter(d time.Duration) {
	w.mu.Lock()
	w.stallAfter = d
	w.mu.Unlock()
}

// SetClock puts the waits' deadlines (the stall, timeout_ms) on c.
func (w *World) SetClock(c Clock) {
	w.mu.Lock()
	w.clock = c
	w.mu.Unlock()
}

// time is the waits' clock; w.mu held.
func (w *World) time() Clock {
	if w.clock == nil {
		return realClock{}
	}
	return w.clock
}

// SetReady sets whether agent.prompt finds a pane's agent ready.
func (w *World) SetReady(paneID string, ready bool) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if p := w.find(paneID); p != nil {
		p.NotReady = !ready
	}
}

// Prompts is the agent.prompts delivered so far.
func (w *World) Prompts() []Prompt {
	w.mu.Lock()
	defer w.mu.Unlock()
	return append([]Prompt(nil), w.prompts...)
}

// Typed is what pane.send_text (as is) and pane.send_input (its text bracketed-pasted, as
// herdr writes it to an app that turned paste mode on, then Enter as \r) wrote into the pane.
func (w *World) Typed(paneID string) []string {
	w.mu.Lock()
	defer w.mu.Unlock()
	return append([]string(nil), w.typed[paneID]...)
}

// Notifications is the notification.show requests' params so far.
func (w *World) Notifications() []map[string]any {
	w.mu.Lock()
	defer w.mu.Unlock()
	return append([]map[string]any(nil), w.notifications...)
}

// find is the pane a target names (its id or its agent name); w.mu held.
func (w *World) find(target string) *Pane {
	for i := range w.panes {
		if p := &w.panes[i]; p.ID == target || p.Name != "" && p.Name == target {
			return p
		}
	}
	return nil
}

// agentInfo is agent.get's agent for p; w.mu held.
func agentInfo(p *Pane) map[string]any {
	return map[string]any{"pane_id": p.ID, "name": p.Name, "agent": p.Agent, "agent_status": p.Status, "cwd": p.Cwd,
		"interactive_ready": ready(p), "state_change_seq": p.stateChangeSeq, "completion_seq": p.completionSeq}
}

// change is one status change of a pane, with its agent then and when it came; to "" is the
// pane leaving.
type change struct {
	pane, to string
	agent    map[string]any
	at       time.Time
}

// watcher is a held wait: it gets every change from its registration on, in order (w.mu).
type watcher struct {
	changes []change
	signal  chan struct{} // cap 1: new changes are there
}

// tell gives every held wait the change, stamped now; w.mu held.
func (w *World) tell(c change) {
	c.at = w.time().Now()
	for x := range w.watchers {
		x.changes = append(x.changes, c)
		select {
		case x.signal <- struct{}{}:
		default:
		}
	}
}

// await holds a wait on pane, registered now (w.mu held: no change can come between the
// caller's look at the pane and it): step judges each of its changes in order until it gives
// the answer. The pane leaving answers agent_not_running (herdr 0.9.5's held waits), the
// client leaving ends it. deadline (zero:
// none) takes its place among the changes by time, whenever the wait gets to look: changes
// before it are judged first, then onDeadline (which may answer, or let it go on without
// one), then the changes after it.
func (w *World) await(pane string, deadline time.Time, onDeadline func() (Reply, bool), step func(c change) (Reply, bool)) Reply {
	x := &watcher{signal: make(chan struct{}, 1)}
	if w.watchers == nil {
		w.watchers = map[*watcher]struct{}{}
	}
	w.watchers[x] = struct{}{}
	clock := w.time()
	return Reply{Wait: func(gone <-chan struct{}) Reply {
		defer func() {
			w.mu.Lock()
			delete(w.watchers, x)
			w.mu.Unlock()
		}()
		timing := !deadline.IsZero()
		var timer <-chan time.Time
		if timing {
			timer = clock.After(deadline.Sub(clock.Now()))
		}
		due := func() (Reply, bool) { // the deadline's turn: once
			timing = false
			return onDeadline()
		}
		for {
			w.mu.Lock() // what came so far, and whether the deadline is past, as of one moment
			cs := x.changes
			x.changes = nil
			past := timing && !clock.Now().Before(deadline)
			w.mu.Unlock()
			for _, c := range cs {
				if c.pane != pane {
					continue
				}
				if timing && c.at.After(deadline) {
					if rep, done := due(); done {
						return rep
					}
				}
				if c.to == "" {
					return Reply{Code: "agent_not_running", Message: "agent is no longer running in the target pane"}
				}
				if rep, done := step(c); done {
					return rep
				}
			}
			if past && timing {
				if rep, done := due(); done {
					return rep
				}
			}
			select {
			case <-x.signal:
			case <-gone:
				return Reply{Close: true}
			case <-timer: // the next look settles it
				timer = nil
			}
		}
	}}
}

// agentCall answers the agent calls: agent.get, agent.read, agent.prompt (its wait is edge:
// it needs a working or blocked after the delivery, within stallAfter, else
// agent_prompt_stalled, then ends on an until status), agent.wait (level: the state as it
// is, matched exactly; timeout_ms) and agent.send_keys (onKeys). Waits see every change, held until they match.
func (w *World) agentCall(method string, raw json.RawMessage) Reply {
	var params struct {
		Target    string   `json:"target"`
		TimeoutMs int      `json:"timeout_ms"`
		Text      string   `json:"text"`
		Keys      []string `json:"keys"`
		Until     []string `json:"until"`
		Wait      *struct {
			Until []string `json:"until"`
		} `json:"wait"`
	}
	json.Unmarshal(raw, &params)
	has := func(list []string, s string) bool {
		for _, x := range list {
			if x == s {
				return true
			}
		}
		return false
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	p := w.find(params.Target)
	if p == nil || p.Agent == "" {
		return Reply{Code: "not_found", Message: "no agent " + params.Target}
	}
	info := func(kind string, agent map[string]any) Reply {
		return Reply{Result: map[string]any{"type": kind, "agent": agent}}
	}
	switch method {
	case "agent.get":
		return info("agent_info", agentInfo(p))
	case "agent.read":
		return Reply{Result: map[string]any{"type": "pane_read", "read": map[string]any{"text": "the screen of " + p.ID}}}
	case "agent.wait":
		if has(params.Until, p.Status) {
			return info("agent_info", agentInfo(p))
		}
		var deadline time.Time
		if params.TimeoutMs > 0 {
			deadline = w.time().Now().Add(time.Duration(params.TimeoutMs) * time.Millisecond)
		}
		return w.await(p.ID, deadline, func() (Reply, bool) { return Reply{Code: "timeout", Message: "agent.wait timed out"}, true },
			func(c change) (Reply, bool) { return info("agent_info", c.agent), has(params.Until, c.to) })
	case "agent.send_keys":
		if hook := w.onKeys; hook != nil {
			id := p.ID
			w.script(func() { hook(id, params.Keys) })
		}
		return Reply{Result: map[string]any{"type": "ok"}}
	}
	// agent.prompt
	if p.NotReady {
		return Reply{Code: "agent_not_ready", Message: "agent is not ready"}
	}
	if p.Status == "blocked" { // herdr 0.9.5: an agent at a dialog takes no prompt
		return Reply{Code: "agent_blocked", Message: "agent " + p.ID + " is blocked and requires interactive input"}
	}
	w.prompts = append(w.prompts, Prompt{p.ID, params.Text})
	if hook := w.onPrompt; hook != nil {
		id := p.ID
		w.scripts++    // counted with the prompt
		defer func() { // after the wait is registered
			w.scripts--
			w.script(func() { hook(id, params.Text) })
		}()
	}
	if params.Wait == nil {
		return info("agent_prompted", agentInfo(p))
	}
	stall := w.stallAfter
	if stall == 0 {
		stall = 5 * time.Second
	}
	seen := p.Status == "working" || p.Status == "blocked" // the prompt was taken up
	return w.await(p.ID, w.time().Now().Add(stall),
		func() (Reply, bool) {
			return Reply{Code: "agent_prompt_stalled", Message: "no working or blocked state within the stall time"}, !seen
		},
		func(c change) (Reply, bool) {
			if c.to == "working" || c.to == "blocked" {
				seen = true
			}
			return info("agent_prompted", c.agent), seen && has(params.Wait.Until, c.to)
		})
}

// SetSnapshotDelay delays every session.snapshot answer by d. With late, the
// answer reflects the world after the delay (changes made meanwhile included);
// otherwise it reflects the world when the request arrived.
func (w *World) SetSnapshotDelay(d time.Duration, late bool) {
	w.mu.Lock()
	w.snapshotDelay, w.snapshotLate = d, late
	w.mu.Unlock()
}

// Handler answers session.snapshot, agent.list, the agent calls (agentCall), pane.process_info
// (a pane's Pid), pane.read (its Screen, else as agent.read), pane.get (pane_not_found for a pane
// it hasn't; its agent, cwd and session for one with a Session), pane.send_text and
// pane.send_input (Typed) and notification.show (recorded) from the world, and everything else
// with an empty result.
func (w *World) Handler() Handler {
	return func(method string, params json.RawMessage) Reply {
		switch method {
		case "session.snapshot":
			w.mu.Lock()
			d, late := w.snapshotDelay, w.snapshotLate
			w.mu.Unlock()
			if late {
				time.Sleep(d)
				return Reply{Result: w.snapshot()}
			}
			return Reply{Result: w.snapshot(), Delay: d}
		case "agent.list":
			return Reply{Result: w.agentList()}
		case "agent.get", "agent.read", "agent.prompt", "agent.wait", "agent.send_keys":
			return w.agentCall(method, params)
		case "pane.send_text", "pane.send_input":
			var q struct {
				PaneID string   `json:"pane_id"`
				Text   string   `json:"text"`
				Keys   []string `json:"keys"`
			}
			json.Unmarshal(params, &q)
			if method == "pane.send_input" && q.Text != "" {
				q.Text = "\x1b[200~" + q.Text + "\x1b[201~"
			}
			for _, k := range q.Keys {
				if k == "enter" {
					q.Text += "\r"
				}
			}
			w.mu.Lock()
			if w.typed == nil {
				w.typed = map[string][]string{}
			}
			w.typed[q.PaneID] = append(w.typed[q.PaneID], q.Text)
			w.mu.Unlock()
		case "pane.process_info", "pane.read", "pane.get":
			var q struct {
				PaneID string `json:"pane_id"`
			}
			json.Unmarshal(params, &q)
			w.mu.Lock()
			defer w.mu.Unlock()
			if p := w.find(q.PaneID); p == nil && method == "pane.get" {
				return Reply{Code: "pane_not_found", Message: "pane " + q.PaneID + " not found"}
			} else if p != nil && method == "pane.get" && p.Session != "" {
				return Reply{Result: map[string]any{"pane": map[string]any{"pane_id": p.ID, "agent": p.Agent, "cwd": p.Cwd,
					"agent_session": map[string]any{"source": "herdr:claude", "value": p.Session}}}}
			} else if p != nil && method == "pane.read" && p.Screen != nil {
				return Reply{Result: map[string]any{"type": "pane_read", "read": map[string]any{"text": p.Screen(append([]string(nil), w.typed[p.ID]...))}}}
			} else if p != nil && method == "pane.read" {
				what := "the screen of "
				if p.Agent == "" {
					what = "the shell of "
				}
				return Reply{Result: map[string]any{"type": "pane_read", "read": map[string]any{"text": what + p.ID}}}
			} else if p != nil && p.Pid > 0 {
				return Reply{Result: map[string]any{"process_info": map[string]any{"shell_pid": 1, "foreground_process_group_id": p.Pid,
					"foreground_processes": []any{map[string]any{"pid": p.Pid, "name": "claude", "argv": []string{"claude"}}}}}}
			}
		case "notification.show":
			var n map[string]any
			json.Unmarshal(params, &n)
			w.mu.Lock()
			w.notifications = append(w.notifications, n)
			w.mu.Unlock()
			return Reply{Result: map[string]any{"type": "notification_show", "shown": true}}
		}
		return Reply{}
	}
}

func (w *World) snapshot() map[string]any {
	w.mu.Lock()
	defer w.mu.Unlock()
	var workspaces, tabs, panes []map[string]any
	seenWS := map[string]bool{}
	for _, p := range w.panes {
		if !seenWS[p.Workspace] {
			seenWS[p.Workspace] = true
			workspaces = append(workspaces, map[string]any{"workspace_id": p.Workspace, "label": p.Workspace, "active_tab_id": p.Tab})
		}
		tabs = append(tabs, map[string]any{"tab_id": p.Tab, "workspace_id": p.Workspace, "label": p.Tab})
		pane := map[string]any{"pane_id": p.ID, "tab_id": p.Tab, "workspace_id": p.Workspace, "focused": false}
		if p.Cwd != "" {
			pane["cwd"] = p.Cwd
		}
		if p.Agent != "" {
			pane["agent"] = p.Agent
			pane["agent_status"] = p.Status
		}
		panes = append(panes, pane)
	}
	return map[string]any{"snapshot": map[string]any{
		"version": "0.9.5", "protocol": 22,
		"workspaces": workspaces, "tabs": tabs, "panes": panes,
	}}
}

func (w *World) agentList() map[string]any {
	w.mu.Lock()
	defer w.mu.Unlock()
	agents := []map[string]any{}
	for _, p := range w.panes {
		if p.Agent == "" {
			continue
		}
		a := map[string]any{"pane_id": p.ID, "agent": p.Agent, "agent_status": p.Status}
		if p.completionSeq > 0 {
			a["completion_seq"] = p.completionSeq
		}
		if p.stateChangeSeq > 0 {
			a["state_change_seq"] = p.stateChangeSeq
		}
		if p.Name != "" { // herdr's name, as agent.list gives it
			a["name"] = p.Name
		}
		if p.Session != "" { // as agent.list gives a Claude agent's
			a["agent_session"] = map[string]any{"source": "herdr:claude", "value": p.Session}
		}
		agents = append(agents, a)
	}
	return map[string]any{"agents": agents}
}

// ready is agent.get's interactive_ready for p: nil (null) when ReadyUnknown.
func ready(p *Pane) any {
	if p.ReadyUnknown {
		return nil
	}
	return !p.NotReady
}
