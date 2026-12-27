package app

import (
	"context"
	"encoding/json"
	"io/fs"
	"path"
	"sync"
	"sync/atomic"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/account"
	"github.com/y011d4/herdr-yoicks/internal/activity"
	"github.com/y011d4/herdr-yoicks/internal/desk"
	"github.com/y011d4/herdr-yoicks/internal/herdr"
	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/internal/review"
	"github.com/y011d4/herdr-yoicks/internal/schedule"
	"github.com/y011d4/herdr-yoicks/internal/todo"
	"github.com/y011d4/herdr-yoicks/internal/worker"
)

// accountRefreshInterval is how often the agents' accounts are looked at again even when nothing changes.
const accountRefreshInterval = 60 * time.Second

// server is the HTTP + WS server over one herdr client.
type server struct {
	cfg      desk.Config
	client   *herdr.Client
	state    func() *model.State // client.State (tests: States of their own)
	rpc      model.Rpc
	web      fs.FS
	rules    string // the bundled orchestrator/rules.md
	profiles *worker.PaneProfileStore
	accounts *account.PaneCache
	// each agent pane's model, paneModel's (the same cache as the accounts', "" = not known)
	models *account.PaneCache
	// the orchestrators' runners, by name: one per configured orchestrator
	headless map[string]*headlessRunner
	mcp      *mcpHost // their MCP listener (nil: it couldn't open)
	// every Desk's to-do list for the user (internal/todo), and how an item come due has its PR looked up
	// (todo.GHPRStates; tests: a stand-in)
	todos    *todo.Store
	prStates func(context.Context, []string) (map[string]todo.PRInfo, error)
	// every Desk's activity log (internal/activity)
	activity *activity.Log
	// every Desk's topics from its whole transcript, by its name (topics.go's *topicIndex)
	topics sync.Map
	// what each worker is for, as its orchestrator said (purpose.go)
	purposes *worker.PurposeStore
	// the Desks' schedules: what each did, and the look in progress (internal/schedule)
	sched *schedule.Runner
	// the diff reviews in crit running (internal/review)
	crits *review.Reviews
	// the last claude check (<state>/canary.json; nil: none), read at the start and each minute
	claudeCheck atomic.Pointer[model.ClaudeCheck]
	// the config.json keys this bridge hasn't taken up (desk.RestartKeys), looked at each minute and
	// when the app reads the config; and how it starts itself again (Serve's; nil: it can't)
	configStale atomic.Pointer[[]string]
	restart     func()
	stop        chan struct{}
	stopOnce    sync.Once
	ticked      chan struct{} // closed once the minute's tick has stopped: close waits for it
	bg          bgGroup       // what it has going on its own (a PC notification, a due to-do's check…); tests wait for it
	// the time a WS client's pane and transcript watches poll on (tests: a fakeherdr.FakeClock)
	clock clock
	// held from reading the Desks' files to taking up what is read again of them (applyDesks)
	autoMu sync.Mutex
	// each Desk's color, by name, as its files have it now (applyDesks)
	colors atomic.Pointer[map[string]string]

	// broadcast lock: the WS client set and the last state message sent (ws.go)
	bmu       sync.Mutex
	clients   map[*wsClient]struct{}
	lastState []byte
	// the named agents' names at the last push (noteEnded)
	agentNames map[string]string
	finished   map[string]time.Time // finished workers' panes, since when (worker.SweepFinished; the minute's tick only)
	leftOpen   sync.Map             // pane id → true: not closed as a finished worker's (agent_start's first task)
	answering  sync.Map             // pane id → true: an answer is being typed into it (question_answer.go, /input's press)
}

// bgGroup is the goroutines a server has going on its own (server.bg). Unlike a sync.WaitGroup's,
// its Wait may overlap a Go from none in flight: a Desk's status change or the minute's tick starts
// one whenever it comes, a test's Wait included.
type bgGroup struct {
	mu   sync.Mutex
	n    int
	idle chan struct{} // closed once n is back to 0
}

func (g *bgGroup) Go(f func()) {
	g.mu.Lock()
	if g.n++; g.n == 1 {
		g.idle = make(chan struct{})
	}
	g.mu.Unlock()
	go func() {
		defer func() {
			g.mu.Lock()
			if g.n--; g.n == 0 {
				close(g.idle)
			}
			g.mu.Unlock()
		}()
		f()
	}()
}

// Wait returns once none is in flight.
func (g *bgGroup) Wait() {
	g.mu.Lock()
	idle := g.idle
	g.mu.Unlock()
	if idle != nil {
		<-idle
	}
}

func newServer(cfg desk.Config, client *herdr.Client, web fs.FS, rules string) *server {
	s := &server{
		cfg: cfg, client: client, state: client.State, rpc: client.RPC, web: web, rules: rules,
		// Remember which launch profile started each pane so `clear` can relaunch the
		// exact variant: herdr's detected agent type can't tell "claude" from a custom
		// "claude-yolo". Durable (herdr keeps the panes across a bridge restart);
		// entries are dropped on stop/clear.
		profiles: worker.NewPaneProfileStore(path.Join(cfg.StateDir, "pane-profiles.json")),
		stop:     make(chan struct{}),
		ticked:   make(chan struct{}),
		clock:    realClock{},
		clients:  map[*wsClient]struct{}{},
		headless: map[string]*headlessRunner{},
		crits:    review.New(cfg.StateDir),
	}
	todos, records, logs, desks := map[string]string{}, map[string]string{}, map[string]string{}, []string{} // each Desk's files, in its dir (desks.go)
	colors := map[string]string{}
	for _, d := range cfg.Orchestrators {
		desks = append(desks, d.Name)
		colors[d.Name] = d.Color
		todos[d.Name], records[d.Name], logs[d.Name] = d.StateFile("todos.json"), d.StateFile("schedules.json"), d.StateFile("activity.json")
	}
	s.colors.Store(&colors)
	s.activity = activity.NewLog(logs)
	s.activity.OnChange = func() { s.bg.Go(s.broadcastState) } // a note can come from under a lock the State takes
	s.todos, s.prStates = todo.NewStore(todos), todo.GHPRStates
	s.todos.OnChange, s.todos.OnRemind = s.broadcastState, s.todoAlert
	s.todos.Activity = s.activity
	s.purposes = worker.NewPurposeStore(path.Join(cfg.StateDir, "agent-purposes.json"))
	s.purposes.OnChange = s.broadcastState
	s.sched = schedule.New(desks, records)
	s.sched.Up = func(desk string) bool { return s.headless[desk].wantsToRun() }
	s.sched.Queued = func(desk, block string) bool { return s.headless[desk].hasWake(block) }
	s.sched.Queue = func(desk, block string) bool { return s.headless[desk].queueSchedule(block) }
	s.sched.Drop = func(desk, block string) { s.headless[desk].dropWake(block) }
	s.sched.Alert = func(desk, message string) { s.broadcastAlert(s.headless[desk].def, "schedule", message) }
	s.sched.Go, s.sched.Activity = s.bg.Go, s.activity
	s.crits.Deliver, s.crits.OnChange = s.deliverReview, s.broadcastState
	for _, d := range cfg.Orchestrators {
		h := newHeadlessRunner(d, rules)
		h.rpc, h.waitRPC, h.profiles, h.todos, h.purposes, h.leftOpen = s.rpc, client.Wait, cfg.LaunchProfiles, s.todos, s.purposes, &s.leftOpen
		h.activity = s.activity
		h.schedules = func(ch schedule.Change) (string, error) { return s.deskSchedules(d.Name, ch) }
		h.fenced = cfg.Fenced
		h.slowRPC = func(method string, params map[string]any) (json.RawMessage, error) {
			return herdr.Call(context.Background(), cfg.SocketPath, method, params, 60*time.Second)
		}
		h.onChange = s.broadcastState
		h.onAlert = func(kind, message string) { s.broadcastAlert(d, kind, message) }
		h.onStatus = func(from, to string) { s.headlessStatus(d, from, to) }
		h.onWoke = func(id string, written []string) {
			if s.sched.Written(d.Name, id, written, s.sched.Now()) {
				go s.broadcastState() // not here: under the runner's lock, which the State takes
			}
		}
		h.onWokeEnd = func(id string, ok bool) { s.sched.Ended(d.Name, id, ok) }
		s.headless[d.Name] = h
	}
	// the files' schedules from the start (no check runs: the minute's looks do), so the State has them before the first
	// look, a minute on
	if file, _, _, readable := desk.DiskConfig(cfg.File, cfg.DataDir); readable {
		s.sched.TakeDefs(desk.Schedules(file))
	}
	if len(s.headless) > 0 { // its MCP listener (there is always a Desk: the default one at least)
		if m, err := startMCPHost(s.headless); err != nil {
			logf("[headless] could not open the MCP listener: %s", err)
		} else {
			s.mcp = m
		}
	}
	// Each agent pane's Claude account, so an orchestrator's agents list shows just
	// its own account's agents; looked at on each push and each minute even when
	// nothing changes (an unchanged push is deduped), and a changed answer re-pushes.
	s.accounts = account.NewPaneCache(func(id string) (string, error) { return account.OfPane(s.rpc, id) },
		s.broadcastState, accountRefreshInterval, time.Now)
	// and its model, as often: a /model switch shows from its next reply on, a minute or two later
	s.models = account.NewPaneCache(s.paneModel, s.broadcastState, accountRefreshInterval, time.Now)
	s.accounts.Go, s.models.Go = s.bg.Go, s.bg.Go // tracked: a test waits for them
	s.checkClaude()
	go func() {
		defer close(s.ticked)
		t := time.NewTicker(accountRefreshInterval)
		defer t.Stop()
		for {
			select {
			case <-t.C:
				s.checkClaude()
				s.checkWorkerVersions()
				desk.Tighten(s.cfg.File, s.cfg.DataDir)
				s.stopGoneDesks()
				s.checkConfig()
				s.remindTodos(model.NowMs())
				s.closeFinished()
				for _, h := range s.headless { // a local.md edited by hand: its Desk says so
					h.noteRules()
				}
				s.lookSoon()
				s.broadcastState()
			case <-s.stop:
				return
			}
		}
	}()
	return s
}

// closeFinished closes the panes of workers finished for worker.CloseAfter, at the minute's tick
func (s *server) closeFinished() {
	st := s.state()
	if st == nil {
		return
	}
	left := func(id string) bool {
		_, ok := s.leftOpen.Load(id)
		return ok
	}
	var closed []string
	var err error
	s.finished, closed, err = worker.SweepFinished(s.rpc, st, s.finished, s.clock.Now(), worker.IsWorker, left)
	for _, id := range closed {
		logf("[yoicks] closed pane %s: its worker's agent had ended", id)
	}
	if err != nil {
		logf("[yoicks] finished workers' panes: %s", err)
	}
}

// close ends the server's own work: the minute's tick (a tick under way is waited for), the MCP listener, the reviews.
func (s *server) close() {
	s.stopOnce.Do(func() {
		close(s.stop)
		// a tick under way ends first, none running once close is back (its look at the schedules writes files); one stuck
		// (a read of a config.json made a pipe) holds the stop no longer than this: yoicks stop waits 5 s in all
		select {
		case <-s.ticked:
		case <-time.After(time.Second):
		}
		if s.mcp != nil {
			s.mcp.Close()
		}
		s.crits.StopAll()()
	})
}

// clientState is the JSON state sent to clients (REST + WS): the normalized tree plus each
// orchestrator: its child's state (hl:<name> while it runs), to-do list, and the agents of
// the Claude account it runs under, running or not (its Desk lists them).
func (s *server) clientState(st *model.State) model.ClientState {
	accounts := s.accounts.Accounts()
	views := make([]model.OrchestratorView, len(s.cfg.Orchestrators))
	for i, d := range s.cfg.Orchestrators {
		r := s.headless[d.Name]
		v, running := r.view()
		views[i] = model.OrchestratorView{Name: d.Name, Label: d.Label, Color: (*s.colors.Load())[d.Name], Headless: &v, Todos: s.todos.Items(d.Name),
			Agents: model.AgentsOfAccount(st, accounts, r.account()), Schedules: s.sched.Views(d.Name), Activity: s.activity.Mark(d.Name), Pages: r.pages.Load()}
		if running {
			views[i].PaneID = new("hl:" + d.Name)
		}
	}
	stale := []string{}
	if p := s.configStale.Load(); p != nil {
		stale = *p
	}
	models := map[string]string{}
	for id, m := range s.models.Accounts() { // the cache's values: each pane's model
		if m != nil {
			models[id] = *m
		}
	}
	return model.ClientState{State: st, Orchestrators: views, ClaudeCheck: s.claudeCheck.Load(), Purposes: s.purposes.Purposes(), Models: models, Version: Version, ConfigStale: stale, Crit: s.crits.Bin != "", CritReviews: s.crits.Views(defNames(s.cfg.Orchestrators)...)}
}

func (s *server) workspaces() []*model.WorkspaceNode {
	if st := s.state(); st != nil {
		return st.Workspaces
	}
	return nil
}

// startHeadless starts the headless orchestrators that ran when the bridge last stopped; for
// the rest it only stops the children an earlier bridge left. wait (for tests) returns once
// each has started, been refused or been reaped.
func (s *server) startHeadless() (wait func()) {
	var wg sync.WaitGroup
	for _, h := range s.headless {
		if !h.wantsToRun() {
			wg.Go(h.reap)
			continue
		}
		wg.Go(func() {
			if err := h.Start(); err != nil {
				h.failed(err)
			}
		})
	}
	return wg.Wait
}

// shutdownHeadless ends every headless child, in parallel (yoicks stop waits 5 s in all).
func (s *server) shutdownHeadless() {
	var wg sync.WaitGroup
	for _, h := range s.headless {
		wg.Go(h.Shutdown)
	}
	wg.Wait()
}
