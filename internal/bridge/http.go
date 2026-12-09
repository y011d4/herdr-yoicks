package bridge

// The bridge's HTTP server: the REST routes under /api,
// /healthz and the web UI's static files. The /ws push channel is in ws.go.
//
// Concurrency: handlers run on their own goroutines. What they share is either
// read-only (the config), atomic (the herdr client's published State) or locked
// (the pane profile store, the account cache, the WS client set).

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"math"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"github.com/y011d4/herdr-yoicks/internal/account"
	"github.com/y011d4/herdr-yoicks/internal/activity"
	"github.com/y011d4/herdr-yoicks/internal/desk"
	"github.com/y011d4/herdr-yoicks/internal/gitx"
	"github.com/y011d4/herdr-yoicks/internal/herdr"
	"github.com/y011d4/herdr-yoicks/internal/question"
	"github.com/y011d4/herdr-yoicks/internal/review"
	"github.com/y011d4/herdr-yoicks/internal/schedule"
	"github.com/y011d4/herdr-yoicks/internal/todo"
	"github.com/y011d4/herdr-yoicks/internal/transcript"
)

const (
	bodyLimit = 64 * 1024
	// the whole request must arrive within 5 minutes
	requestTimeout5m = 5 * time.Minute
	// how often the agents' accounts are looked at again even when nothing changes
	accountRefreshInterval = 60 * time.Second
	// Ctrl+U (0x15) kills to the start of the current composer line; repeating it
	// walks up and wipes a multi-line draft. Sent before a composed message so it
	// submits on its own instead of being concatenated with text the user had already
	// typed straight into the pane (which yoicks can't see). 30 covers any realistic
	// draft; it's a no-op once the composer is empty.
	composerClearKills = 30
)

var composerClearSeq = strings.Repeat("\u0015", composerClearKills)

// An explicit table (not mime.TypeByExtension, which reads the host's
// /etc/mime.types): the same answer on every host.
var mimeTypes = map[string]string{
	".html":        "text/html; charset=utf-8",
	".js":          "application/javascript; charset=utf-8",
	".css":         "text/css; charset=utf-8",
	".webmanifest": "application/manifest+json",
	".png":         "image/png",
	".svg":         "image/svg+xml",
	".ico":         "image/x-icon",
}

// The encodings a web file can have a copy in, next to it under the suffix (the build writes
// them: vite.config.ts's precompress), best first.
var encodings = []struct{ coding, suffix string }{{"br", ".br"}, {"gzip", ".gz"}}

// pane routes: the id segment is any non-slash text (pane ids contain ':')
var (
	paneRoute   = regexp.MustCompile(`^/api/panes/([^/]+)/(\w+)$`)
	paneIDRoute = regexp.MustCompile(`^/api/panes/([^/]+)$`) // DELETE = stop the agent
	agentRoute  = regexp.MustCompile(`^/api/agents/([^/]+)/(\w+)$`)
	orchRoute   = regexp.MustCompile(`^/api/orchestrators/([^/]+)/(start|send|answer|interrupt|clear|stop|model|compact|reload|undelivered)$`)
	schedRoute  = regexp.MustCompile(`^/api/orchestrators/([^/]+)/schedules/([^/]+)/run$`) // POST = Run now
	todoRoute   = regexp.MustCompile(`^/api/orchestrators/([^/]+)/todos/([^/]+)$`)         // DELETE = the user did it (?dismiss=1: dropped it); PATCH = put it off
	actRoute    = regexp.MustCompile(`^/api/orchestrators/([^/]+)/activity(/seen)?$`)      // GET = its events; POST …/seen = the user saw them
	critIDRoute = regexp.MustCompile(`^/api/crit/([0-9a-f]{16})$`)                         // DELETE = Stop a review, or Dismiss one no one took
)

// server is the HTTP + WS server over one herdr client.
type server struct {
	cfg      desk.Config
	client   *herdr.Client
	state    func() *State // client.State (tests: States of their own)
	rpc      Rpc
	web      fs.FS
	rules    string // the bundled orchestrator/rules.md
	profiles *PaneProfileStore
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
	// what each worker is for, as its orchestrator said (purpose.go)
	purposes *purposeStore
	// the Desks' schedules: what each did, and the look in progress (internal/schedule)
	sched *schedule.Runner
	// the diff reviews in crit running (internal/review)
	crits *review.Reviews
	// the last claude check (<state>/canary.json; nil: none), read at the start and each minute
	claudeCheck atomic.Pointer[ClaudeCheck]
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

	// broadcast lock: the WS client set and the last state message sent (ws.go)
	bmu       sync.Mutex
	clients   map[*wsClient]struct{}
	lastState []byte
	// the panes with an agent at the last push (agentsGone), and the named ones' names (noteEnded)
	agentPanes map[string]bool
	agentNames map[string]string
	closeMu    sync.Mutex // closing finished workers' panes
	leftOpen   sync.Map   // pane id → true: not closed as a finished worker's (agent_start's first task)
	answering  sync.Map   // pane id → true: an answer is being typed into it (question_answer.go, /input's press)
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
		profiles: createPaneProfileStore(path.Join(cfg.StateDir, "pane-profiles.json")),
		stop:     make(chan struct{}),
		ticked:   make(chan struct{}),
		clock:    realClock{},
		clients:  map[*wsClient]struct{}{},
		headless: map[string]*headlessRunner{},
		crits:    review.New(cfg.StateDir),
	}
	todos, records, logs, desks := map[string]string{}, map[string]string{}, map[string]string{}, []string{} // each Desk's files, in its dir (desks.go)
	for _, d := range cfg.Orchestrators {
		desks = append(desks, d.Name)
		todos[d.Name], records[d.Name], logs[d.Name] = d.StateFile("todos.json"), d.StateFile("schedules.json"), d.StateFile("activity.json")
	}
	s.activity = activity.NewLog(logs)
	s.activity.OnChange = func() { s.bg.Go(s.broadcastState) } // a note can come from under a lock the State takes
	s.todos, s.prStates = todo.NewStore(todos), todo.GHPRStates
	s.todos.OnChange, s.todos.OnRemind = s.broadcastState, s.todoAlert
	s.todos.Activity = s.activity
	s.purposes = newPurposeStore(path.Join(cfg.StateDir, "agent-purposes.json"))
	s.purposes.onChange = s.broadcastState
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
		h.slowRPC = func(method string, params map[string]any) (json.RawMessage, error) {
			return herdr.Call(context.Background(), cfg.SocketPath, method, params, 60*time.Second)
		}
		h.onChange = s.broadcastState
		h.onAlert = func(kind, message string) { s.broadcastAlert(d, kind, message) }
		h.onStatus = func(from, to string) { s.headlessStatus(d, from, to) }
		h.onWoke = func(written []string) {
			if s.sched.Written(d.Name, written, s.sched.Now()) {
				go s.broadcastState() // not here: under the runner's lock, which the State takes
			}
		}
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
	s.checkClaude()
	go func() {
		defer close(s.ticked)
		t := time.NewTicker(accountRefreshInterval)
		defer t.Stop()
		for {
			select {
			case <-t.C:
				s.checkClaude()
				desk.Tighten(s.cfg.File, s.cfg.DataDir)
				s.stopGoneDesks()
				s.checkConfig()
				s.remindTodos(nowMs())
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
func (s *server) clientState(st *State) ClientState {
	accounts := s.accounts.Accounts()
	views := make([]OrchestratorView, len(s.cfg.Orchestrators))
	for i, d := range s.cfg.Orchestrators {
		r := s.headless[d.Name]
		v, running := r.view()
		views[i] = OrchestratorView{Name: d.Name, Label: d.Label, Headless: &v, Todos: s.todos.Items(d.Name),
			Agents: agentsOfAccount(st, accounts, r.account()), Schedules: s.sched.Views(d.Name), Activity: s.activity.Mark(d.Name)}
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
	return ClientState{State: st, Orchestrators: views, ClaudeCheck: s.claudeCheck.Load(), Purposes: s.purposes.Purposes(), Models: models, Version: Version, ConfigStale: stale, Crit: s.crits.Bin != "", CritReviews: s.crits.Views(defNames(s.cfg.Orchestrators)...)}
}

func (s *server) workspaces() []*WorkspaceNode {
	if st := s.state(); st != nil {
		return st.Workspaces
	}
	return nil
}

// ── responses ────────────────────────────────────────────────────────────────

func writeJSON(w http.ResponseWriter, status int, body any) {
	b, err := marshalRaw(body)
	if err != nil {
		status, b = http.StatusInternalServerError, []byte(`{"error":{"code":"error","message":"encoding failed"}}`)
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	w.Write(b)
}

func jsonOK(w http.ResponseWriter, body any) { writeJSON(w, http.StatusOK, body) }

type errorBody struct {
	Error struct {
		Code    string `json:"code"`
		Message string `json:"message"`
	} `json:"error"`
}

func jsonError(w http.ResponseWriter, status int, code, message string) {
	var b errorBody
	b.Error.Code, b.Error.Message = code, message
	writeJSON(w, status, b)
}

// mapHerdrError is the HTTP status for a herdr RPC error. herdr answers an unsupported
// key name in pane.send_input with a clean error (not a dropped connection): a client
// error, not a 502.
func mapHerdrError(err error) int {
	switch herdrCode(err) {
	case "not_found":
		return http.StatusNotFound
	case "invalid_params", "invalid_request", "invalid_key":
		return http.StatusBadRequest
	}
	return http.StatusBadGateway
}

// herdrFailure answers a herdr RPC error (or a transport one).
func herdrFailure(w http.ResponseWriter, err error) {
	jsonError(w, mapHerdrError(err), firstNonEmpty(herdrCode(err), "error"), err.Error())
}

// sendError answers a caught error: a LifecycleError carries its own status and code
// (validation, no profile); anything else is a herdr RPC error.
func sendError(w http.ResponseWriter, err error) {
	var le *LifecycleError
	if errors.As(err, &le) {
		jsonError(w, le.Status, le.Code, le.Message)
		return
	}
	herdrFailure(w, err)
}

// interrupted is POST …/interrupt's answer: the user's last message, back for the composer (Interrupt), when there is one.
type interrupted struct {
	Restore *SentMessage `json:"restore,omitempty"`
}

// okWith is {ok: true, ...out}, out being a struct.
func okWith(out any) json.Marshaler { return okResponse{out} }

type okResponse struct{ out any }

func (o okResponse) MarshalJSON() ([]byte, error) {
	b, err := marshalRaw(o.out)
	if err != nil {
		return nil, err
	}
	if string(b) == "{}" {
		return []byte(`{"ok":true}`), nil
	}
	return append([]byte(`{"ok":true,`), b[1:]...), nil
}

// decodePathSegment is decodeURIComponent: false on a malformed escape or one that
// isn't UTF-8, so the route answers a clean 400.
func decodePathSegment(seg string) (string, bool) {
	s, err := url.PathUnescape(seg)
	if err != nil || !utf8.ValidString(s) {
		return "", false
	}
	return s, true
}

// readBody reads a JSON object body of at most 64 KB. On failure it has answered
// (413 too large, else 400) and returns nil.
func readBody(w http.ResponseWriter, r *http.Request) map[string]any {
	return readBodyMax(w, r, bodyLimit)
}

// readBodyRaw is a body of at most 64 KB as sent, for a handler that decodes it itself (an
// empty one is `{}`). On failure it has answered and returns nil.
func readBodyRaw(w http.ResponseWriter, r *http.Request) []byte {
	return readBodyBytes(w, r, bodyLimit)
}

// readBodyBytes reads a body of at most limit bytes; an empty one is `{}`. On failure it has
// answered (413 too large, else 400) and returns nil.
func readBodyBytes(w http.ResponseWriter, r *http.Request, limit int64) []byte {
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
	if err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			jsonError(w, http.StatusRequestEntityTooLarge, "bad_request", "request body too large")
		} else {
			jsonError(w, http.StatusBadRequest, "bad_request", err.Error())
		}
		return nil
	}
	if len(data) == 0 {
		return []byte("{}")
	}
	return data
}

// readBodyMax is readBody with its own size limit.
func readBodyMax(w http.ResponseWriter, r *http.Request, limit int64) map[string]any {
	data := readBodyBytes(w, r, limit)
	if data == nil {
		return nil
	}
	// a non-object (null, an array, a primitive) is refused too, so handlers can read
	// fields without checking
	var body map[string]any
	if json.Unmarshal(data, &body) != nil || body == nil {
		jsonError(w, http.StatusBadRequest, "bad_request", "invalid JSON body")
		return nil
	}
	return body
}

// ── routing ──────────────────────────────────────────────────────────────────

// isUpgrade is whether the request asks for an upgrade: an Upgrade header with a
// Connection header that lists it.
func isUpgrade(r *http.Request) bool {
	if r.Header.Get("Upgrade") == "" {
		return false
	}
	for _, v := range r.Header.Values("Connection") {
		for _, tok := range strings.Split(v, ",") {
			if strings.EqualFold(strings.TrimSpace(tok), "upgrade") {
				return true
			}
		}
	}
	return false
}

func (s *server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	// the path as sent, still percent-encoded (WHATWG URL's pathname): pane ids are
	// matched as one segment, then decoded
	pathname := r.URL.EscapedPath()
	if isUpgrade(r) {
		s.serveUpgrade(w, r, pathname)
		return
	}
	_ = http.NewResponseController(w).SetReadDeadline(time.Now().Add(requestTimeout5m))

	if pathname == "/healthz" { // no auth
		jsonOK(w, struct {
			OK             bool `json:"ok"`
			HerdrConnected bool `json:"herdrConnected"`
		}{true, s.client.IsConnected()})
		return
	}
	if strings.HasPrefix(pathname, "/crit/") { // a review's page: its cookie, not the token (internal/review)
		s.crits.Serve(w, r, pathname)
		return
	}
	if !strings.HasPrefix(pathname, "/api") && !strings.HasPrefix(pathname, "/ws") { // no auth
		s.serveStatic(w, r, pathname)
		return
	}
	if strings.HasPrefix(pathname, "/api") && !verifyToken(extractToken(r)) {
		jsonError(w, http.StatusUnauthorized, "unauthorized", "missing or invalid token")
		return
	}
	s.route(w, r, pathname)
}

func (s *server) route(w http.ResponseWriter, r *http.Request, pathname string) {
	method := r.Method

	if pathname == "/api/state" && method == "GET" {
		st := s.state()
		if st == nil {
			jsonError(w, http.StatusBadGateway, "unavailable", "herdr not connected")
			return
		}
		jsonOK(w, s.clientState(st))
		return
	}

	// A Desk's schedule run now (the app's Run now: scheduler.go)
	if m := schedRoute.FindStringSubmatch(pathname); m != nil && method == "POST" {
		name, ok := decodePathSegment(m[1])
		id, idOK := decodePathSegment(m[2])
		if !ok || !idOK {
			jsonError(w, http.StatusNotFound, "not_found", "no such schedule")
			return
		}
		s.runScheduleRoute(w, name, id)
		return
	}
	// The user ticked an item of a Desk's to-do list off, or dismissed it (?dismiss=1): removed
	// without being done, so its orchestrator takes no step from it. PATCH {due}: snoozed, put off
	// to due (ms): under Later until then, and reminded once again then; its orchestrator isn't told
	// (nothing for it to do; the list it reads shows the due).
	if m := todoRoute.FindStringSubmatch(pathname); m != nil && (method == "DELETE" || method == "PATCH") {
		name, ok := decodePathSegment(m[1])
		id, idOK := decodePathSegment(m[2])
		if !ok || !idOK || !slices.ContainsFunc(s.cfg.Orchestrators, func(d desk.OrchestratorDef) bool { return d.Name == name }) {
			jsonError(w, http.StatusNotFound, "not_found", "no such orchestrator")
			return
		}
		if method == "PATCH" {
			body := readBody(w, r)
			if body == nil {
				return
			}
			due, ok := body["due"].(float64)
			now := nowMs()
			if !ok || due != math.Trunc(due) || due <= float64(now) || due > float64(now+todo.MaxSnooze) {
				jsonError(w, http.StatusBadRequest, "invalid_params", "due: a time ahead, in ms, at most a year away")
				return
			}
			if item, err := s.todos.Snooze(name, id, int64(due)); err != nil {
				jsonError(w, http.StatusInternalServerError, "error", err.Error())
			} else if item == nil {
				jsonError(w, http.StatusNotFound, "not_found", "no item "+id+" on "+name+"'s list")
			} else {
				s.activity.Add(name, activity.Event{Kind: "todo_snoozed", Text: item.Text, Agent: item.Agent, URL: item.URL, Due: item.Due})
				jsonOK(w, okWith(struct{}{}))
			}
			return
		}
		q, err := url.ParseQuery(r.URL.RawQuery) // Query() would drop a malformed pair, a dismiss in it too
		vals, dismiss := q["dismiss"]
		if err != nil || dismiss && !slices.Equal(vals, []string{"1"}) { // never read as done: that wakes its next step
			jsonError(w, http.StatusBadRequest, "bad_request", "dismiss: 1 or absent")
			return
		}
		item, err := s.todos.Done(name, id)
		if err != nil {
			jsonError(w, http.StatusInternalServerError, "error", err.Error())
			return
		}
		if item == nil {
			jsonError(w, http.StatusNotFound, "not_found", "no item "+id+" on "+name+"'s list")
			return
		}
		if h := s.headless[name]; h != nil {
			h.tickedOff(*item, dismiss)
		}
		jsonOK(w, okWith(struct{}{}))
		return
	}

	// A Desk's activity log (internal/activity): GET its events, newest first (?before=<id>: those older than that one); POST
	// …/seen {id}: the user has seen them up to that one.
	if m := actRoute.FindStringSubmatch(pathname); m != nil && (method == "GET") == (m[2] == "") && (method == "GET" || method == "POST") {
		name, ok := decodePathSegment(m[1])
		if !ok || !slices.ContainsFunc(s.cfg.Orchestrators, func(d desk.OrchestratorDef) bool { return d.Name == name }) {
			jsonError(w, http.StatusNotFound, "not_found", "no such orchestrator")
			return
		}
		if method == "GET" {
			before, err := strconv.ParseInt(firstNonEmpty(r.URL.Query().Get("before"), "0"), 10, 64)
			if err != nil || before < 0 {
				jsonError(w, http.StatusBadRequest, "invalid_params", "before: an event's id")
				return
			}
			jsonOK(w, s.activity.Page(name, before))
			return
		}
		body := readBody(w, r)
		if body == nil {
			return
		}
		if id, ok := body["id"].(float64); !ok || id != math.Trunc(id) || id < 1 || id > 1<<53 {
			jsonError(w, http.StatusBadRequest, "invalid_params", "id: an event's id")
		} else {
			s.activity.See(name, int64(id))
			jsonOK(w, okWith(struct{}{}))
		}
		return
	}

	// The bridge's configuration for Settings, and a restart that takes config.json up.
	if pathname == "/api/config" && method == "GET" {
		v := s.configView()
		jsonOK(w, v)
		s.broadcastState() // the look it took may have found keys to take up
		return
	}
	if pathname == "/api/config" && method == "PATCH" {
		s.configPatch(w, r)
		return
	}
	if pathname == "/api/bridge/restart" && method == "POST" {
		s.restartRoute(w)
		return
	}

	// A Desk's rules: its own local.md (GET, and PUT from its Rules sheet) and the bundled ones.
	if m := rulesRoute.FindStringSubmatch(pathname); m != nil && (method == "GET" || method == "PUT") {
		name, ok := decodePathSegment(m[1])
		i := slices.IndexFunc(s.cfg.Orchestrators, func(d desk.OrchestratorDef) bool { return ok && d.Name == name })
		if i == -1 {
			jsonError(w, http.StatusNotFound, "not_found", "no such orchestrator")
			return
		}
		s.rulesRouteHandler(w, r, s.cfg.Orchestrators[i])
		return
	}

	// A configured orchestrator by name (its dir and env come from config, never from the
	// request), the bridge's own child: start, send, interrupt, clear, stop and the rest.
	if m := orchRoute.FindStringSubmatch(pathname); m != nil && method == "POST" {
		name, ok := decodePathSegment(m[1])
		i := -1
		if ok {
			i = slices.IndexFunc(s.cfg.Orchestrators, func(d desk.OrchestratorDef) bool { return d.Name == name })
		} else {
			name = "null"
		}
		if i == -1 {
			jsonError(w, http.StatusNotFound, "not_found", "no orchestrator named "+name)
			return
		}
		s.headlessRoute(w, r, s.headless[name], m[2])
		return
	}

	// A diff review in crit (crit.go): {paneId} or {desk, url}; its page is /crit/<id>/.
	if pathname == "/api/crit" && method == "POST" {
		s.critRoute(w, r)
		return
	}
	if m := critIDRoute.FindStringSubmatch(pathname); m != nil && method == "DELETE" {
		s.critDeleteRoute(w, m[1])
		return
	}

	// Start a new agent from a named launch profile (fixed argv allowlist: a caller
	// never supplies a raw command). Optional cwd/name/workspace/task.
	if pathname == "/api/agents" && method == "POST" {
		s.startAgentRoute(w, r)
		return
	}

	// Stop an agent by closing its pane.
	if m := paneIDRoute.FindStringSubmatch(pathname); m != nil && method == "DELETE" {
		paneID, ok := decodePathSegment(m[1])
		if !ok {
			jsonError(w, http.StatusBadRequest, "invalid_params", "malformed pane id")
			return
		}
		if noHeadlessPane(w, paneID) {
			return
		}
		out, err := stopAgent(s.rpc, paneID)
		if err != nil {
			sendError(w, err)
			return
		}
		s.profiles.Delete(paneID)
		jsonOK(w, okWith(out))
		return
	}

	if m := paneRoute.FindStringSubmatch(pathname); m != nil {
		paneID, ok := decodePathSegment(m[1])
		if !ok {
			jsonError(w, http.StatusBadRequest, "invalid_params", "malformed pane id")
			return
		}
		if m[2] != "transcript" && noHeadlessPane(w, paneID) {
			return
		}
		s.paneRoute(w, r, paneID, m[2])
		return
	}

	if m := agentRoute.FindStringSubmatch(pathname); m != nil {
		target, ok := decodePathSegment(m[1])
		if !ok {
			jsonError(w, http.StatusBadRequest, "invalid_params", "malformed agent id")
			return
		}
		if noHeadlessPane(w, target) {
			return
		}
		s.agentRoute(w, r, target, m[2])
		return
	}

	jsonError(w, http.StatusNotFound, "not_found", "not found")
}

// noHeadlessPane answers 404 for a headless orchestrator's id (hl:<name>): it has no herdr
// pane, only a transcript; true when it answered.
func noHeadlessPane(w http.ResponseWriter, id string) bool {
	if !strings.HasPrefix(id, "hl:") {
		return false
	}
	jsonError(w, http.StatusNotFound, "not_found", id+" is a headless orchestrator: use /api/orchestrators/<name>/…")
	return true
}

// stringMap is a body's answers: an object of strings, or nil when absent; false for anything else.
func stringMap(v any) (map[string]any, bool) {
	if v == nil {
		return nil, true
	}
	m, ok := v.(map[string]any)
	for _, s := range m {
		if _, isText := s.(string); !isText {
			return nil, false
		}
	}
	return m, ok
}

// headlessRoute is POST /api/orchestrators/:name/<action> for a headless orchestrator.
func (s *server) headlessRoute(w http.ResponseWriter, r *http.Request, h *headlessRunner, action string) {
	var err error
	switch action {
	case "start":
		err = h.Start()
	case "clear":
		err = h.Clear()
	case "send":
		body := readBodyMax(w, r, bodyLimit+2*maxImageBytes) // base64 is 4/3 of the images
		if body == nil {
			return
		}
		text, _ := body["text"].(string)
		if len(text) > bodyLimit { // text keeps its own limit: the line must fit a chat read
			jsonError(w, http.StatusRequestEntityTooLarge, "bad_request", "text too large")
			return
		}
		images, ierr := imageBlocks(body["images"])
		if ierr != nil {
			sendError(w, ierr)
			return
		}
		// with question (the one open: its Chat about this), with answers (its panel's so far); without, 409 while one is open
		question, isText := body["question"].(string)
		answers, ok := stringMap(body["answers"])
		if jsTrim(text) == "" && len(images) == 0 || !ok || body["question"] != nil && !isText {
			jsonError(w, http.StatusBadRequest, "invalid_params", "text must be a non-empty string, or images given; question, if any, an id; answers, if any, question → label")
			return
		}
		err = h.Send(text, images, answers, question)
	case "answer":
		// {id, answers: {question: label(s)}} answers the pending question; {id, deny: message} refuses
		// it; {id, chat: true, answers?: those given so far} is Claude Code's "Chat about this"; {id,
		// defer: true} puts it off (headless.deferred), where {id, answers} still answers it (as a
		// message) and {id, dismiss: true} drops it
		body := readBody(w, r)
		if body == nil {
			return
		}
		id, _ := body["id"].(string)
		answers, ok := stringMap(body["answers"])
		deny, isText := body["deny"].(string)
		chat, later, dismiss := body["chat"] == true, body["defer"] == true, body["dismiss"] == true
		said := 0 // one of them
		for _, is := range []bool{answers != nil && !chat, isText, chat, later, dismiss} {
			if is {
				said++
			}
		}
		switch {
		case id == "" || !ok || said != 1:
			jsonError(w, http.StatusBadRequest, "invalid_params", "an id, and one of answers (question → label), deny (a message), chat: true, defer: true or dismiss: true")
			return
		case chat:
			err = h.Chat(id, answers)
		case later:
			err = h.Defer(id)
		case dismiss:
			err = h.Dismiss(id)
		default:
			err = h.Answer(id, answers, deny)
		}
	case "interrupt": // its answer: {restore?: the user's last message, back for the composer (Interrupt)}
		var back *SentMessage
		if back, err = h.Interrupt(); err == nil {
			jsonOK(w, okWith(interrupted{back}))
			return
		}
	case "model": // {model: one of headless.models' values}
		body := readBody(w, r)
		if body == nil {
			return
		}
		model, _ := body["model"].(string)
		err = h.SetModel(model)
	case "compact": // {focus?: its instructions}
		body := readBody(w, r)
		if body == nil {
			return
		}
		focus, ok := body["focus"].(string)
		if !ok && body["focus"] != nil {
			jsonError(w, http.StatusBadRequest, "invalid_params", "focus, if any, must be a string")
			return
		}
		err = h.Compact(focus)
	case "stop":
		err = h.Stop()
	case "reload":
		err = h.Reload()
	case "undelivered": // {id, resend: true} sends a message its child never took in again; {id, dismiss: true} drops it
		body := readBody(w, r)
		if body == nil {
			return
		}
		id, _ := body["id"].(string)
		resend, dismiss := body["resend"] == true, body["dismiss"] == true
		if id == "" || resend == dismiss {
			jsonError(w, http.StatusBadRequest, "invalid_params", "an id, and resend: true or dismiss: true")
			return
		}
		err = h.Undelivered(id, resend)
	}
	if err != nil {
		sendError(w, err)
		return
	}
	if action == "start" || action == "clear" { // the pane to follow (its name too, as for an agent start)
		jsonOK(w, struct {
			OK     bool   `json:"ok"`
			PaneID string `json:"paneId"`
			Name   string `json:"name"`
		}{true, "hl:" + h.def.Name, h.def.Name})
		return
	}
	jsonOK(w, okWith(struct{}{}))
}

// broadcastAlert sends a headless orchestrator's new warning (or its to-do reminder) to every client, to
// ntfy and to the PC, and logs that it went out and how many clients' queues took it (not its text): a
// phone gets one only over its connection or ntfy, so this is what tells a missed one.
func (s *server) broadcastAlert(def desk.OrchestratorDef, kind, message string) {
	queued := 0
	if msg, err := marshalRaw(WsOrchestratorAlertMessage{Type: "orchestrator_alert", Name: def.Name, Kind: kind, Message: message}); err == nil {
		s.bmu.Lock()
		for c := range s.clients {
			if c.queueMsg(msg) {
				queued++
			}
		}
		s.bmu.Unlock()
	}
	logf("[alert] %s %s: queued for %d client(s)", def.Name, kind, queued)
	if s.cfg.NotifyURL != nil && *s.cfg.NotifyURL != "" {
		go postNtfy(*s.cfg.NotifyURL, "yoicks "+def.Name+": "+kind, message)
	}
	s.showOnPC(def, firstNonEmpty(def.Label, def.Name)+": "+kind, message, "request")
}

// remindTodos looks at the to-do items (each minute): each come due is checked before the user is
// reminded of it (checkDue), and the user is reminded of each whose check ran out (TakeDue).
func (s *server) remindTodos(now int64) {
	for name, items := range s.todos.TakeDue(now) {
		s.bg.Go(func() { s.checkDue(name, items) }) // gh may take seconds: not on the minute's tick
	}
}

// checkDue checks name's items come due before the user is reminded of them, once per due. A PR's
// item whose PR is merged or closed is taken off unreminded, and its Desk told so it can follow up;
// the others wake the Desk ([yoicks] to-do due, rules.md), which confirms, rewords, puts off or ticks
// off each within todo.CheckWait, else the user is reminded of it as it is. A Desk that can't be
// woken (stopped) checks nothing: the user is reminded of them now, as they are, and none is taken
// off unseen. gh failing, a PR is looked at as an open one.
func (s *server) checkDue(name string, items []TodoItem) {
	h := s.headless[name]
	if h == nil || !h.takesWakes() {
		var ids []string
		for _, it := range items {
			ids = append(ids, it.ID)
		}
		s.todos.Remind(name, ids)
		return
	}
	var urls []string
	for _, it := range items {
		if u := todo.ItemPR(it); u != "" && !slices.Contains(urls, u) {
			urls = append(urls, u)
		}
	}
	var states map[string]todo.PRInfo
	if len(urls) > 0 {
		ctx, cancel := context.WithTimeout(context.Background(), todo.PRsTimeout)
		var err error
		if states, err = s.prStates(ctx, urls); err != nil {
			logf("[todo] %s: the PRs come due not looked up: %s", name, err)
		}
		cancel()
	}
	var remind []string
	for _, it := range items {
		state := states[todo.ItemPR(it)].State
		if state == "MERGED" || state == "CLOSED" {
			// (an error saving: it stays, and its check runs out; a Stop during gh's look: off, untold)
			if gone, err := s.todos.Done(name, it.ID); err == nil && gone != nil {
				how := map[string]string{"MERGED": "merged", "CLOSED": "closed unmerged"}[state]
				line := "[yoicks] to-do taken off, its PR was " + how + ": " + todo.Line(*gone, false)
				ev := activity.Event{Kind: "pr_" + strings.ToLower(state), Text: gone.Text, Agent: gone.Agent, URL: gone.URL}
				if h.queueSchedule(line) {
					ev.Notice = &line
				}
				s.activity.Add(name, ev)
			}
			continue
		}
		if !h.queueSchedule("[yoicks] to-do due: " + todo.Line(it, true)) {
			remind = append(remind, it.ID)
		}
	}
	s.todos.Remind(name, remind)
}

// todoAlert reminds the user of name's to-do items: to every client (orchestrator_alert, kind todo),
// ntfy and the PC. One alert naming them all: a phone's notifications are tagged by Desk, so a second
// would replace the first.
func (s *server) todoAlert(name string, items []TodoItem) {
	i := slices.IndexFunc(s.cfg.Orchestrators, func(d desk.OrchestratorDef) bool { return d.Name == name })
	if i < 0 || len(items) == 0 {
		return
	}
	message := items[0].Text
	if len(items) > 1 {
		var texts []string
		for _, it := range items {
			texts = append(texts, it.Text)
		}
		message = fmt.Sprintf("%d items: %s", len(items), strings.Join(texts, " · "))
	}
	s.broadcastAlert(s.cfg.Orchestrators[i], "todo", message)
}

// checkClaude reads the last claude check (scripts/claude-canary.sh's <state>/canary.json):
// it goes into the state and to the headless orchestrators, and a failed one not seen before
// alerts once, to every client (orchestrator_alert, no name), ntfy and the PC. Only with a
// headless entry: without one the check concerns nothing here.
func (s *server) checkClaude() {
	if len(s.headless) == 0 {
		return
	}
	var c *ClaudeCheck
	if b, err := os.ReadFile(filepath.Join(s.cfg.StateDir, "canary.json")); err == nil && json.Unmarshal(b, &c) != nil {
		c = nil // not a whole check
	}
	if c != nil && c.Failed == nil {
		c.Failed = []string{}
	}
	old := s.claudeCheck.Swap(c)
	for _, h := range s.headless {
		h.setClaudeCheck(c)
	}
	if c == nil || c.OK || old != nil && old.At == c.At {
		return
	}
	message := "the Claude Code check " + describeCheck(c) + ": a headless orchestrator may not work"
	if msg, err := marshalRaw(WsOrchestratorAlertMessage{Type: "orchestrator_alert", Kind: "canary", Message: message}); err == nil {
		s.bmu.Lock()
		for cl := range s.clients {
			cl.queueMsg(msg)
		}
		s.bmu.Unlock()
	}
	if s.cfg.NotifyURL != nil && *s.cfg.NotifyURL != "" {
		go postNtfy(*s.cfg.NotifyURL, "yoicks: claude check failed", message)
	}
	s.bg.Go(func() {
		s.rpc("notification.show", map[string]any{"title": "yoicks: claude check failed", "body": message, "sound": "request"})
	})
}

// deployFailed takes the line scripts/redeploy.sh leaves in <state>/deploy-failed when a deploy fails after it stopped
// the bridge (it then starts the previous build again: this one) and wakes the first Desk meant to run with it, once:
// the file goes either way.
func (s *server) deployFailed() {
	file := filepath.Join(s.cfg.StateDir, "deploy-failed")
	b, err := os.ReadFile(file)
	if err != nil {
		return
	}
	os.Remove(file)
	line := "[yoicks] " + clip(string(b), 400)
	for _, d := range s.cfg.Orchestrators {
		if s.headless[d.Name].queueSchedule(line) {
			logf("[yoicks] a failed deploy told to %s", d.Name)
			return
		}
	}
	logf("[yoicks] a failed deploy told to no Desk: none runs")
}

// headlessStatus tells a headless orchestrator's change to done or blocked like an agent's
// (WS agent_status, ntfy), and on the PC.
func (s *server) headlessStatus(def desk.OrchestratorDef, from, to string) {
	label := firstNonEmpty(def.Label, def.Name)
	change := StatusChange{PaneID: "hl:" + def.Name, From: from, To: to, Agent: &AgentInfo{Name: &def.Name, DisplayName: &label, Status: to}}
	if st := s.state(); st != nil {
		s.broadcastAgentStatus(change, st)
		go sendNtfyNotification(change, st, s.cfg.NotifyURL)
	}
	sound := map[string]string{"done": "done", "blocked": "request"}[to]
	s.showOnPC(def, label+" → "+to, "headless orchestrator", sound)
}

// showOnPC is herdr's notification.show, never for e2e's wc- orchestrators.
func (s *server) showOnPC(def desk.OrchestratorDef, title, body, sound string) {
	if strings.HasPrefix(def.Name, "wc-") {
		return
	}
	s.bg.Go(func() { s.rpc("notification.show", map[string]any{"title": title, "body": body, "sound": sound}) })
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

// worktreeInput is a placed worktree spec (decoded JSON) as createWorktree's input.
func worktreeInput(m map[string]any) CreateWorktreeInput {
	return CreateWorktreeInput{Repo: jsField(m, "repo"), Workspace: jsField(m, "workspace"),
		Branch: jsField(m, "branch"), Base: jsField(m, "base"), Path: jsField(m, "path")}
}

func (s *server) startAgentRoute(w http.ResponseWriter, r *http.Request) {
	body := readBody(w, r)
	if body == nil {
		return
	}
	// A `worktree` object means: create a worktree first, then start the agent in it
	// (atomic, with rollback). A present-but-malformed one is refused rather than
	// ignored, which would start in the default location.
	wt, hasWorktree := body["worktree"]
	if _, isObject := wt.(map[string]any); hasWorktree && !isObject {
		jsonError(w, http.StatusBadRequest, "invalid_params", "worktree must be an object")
		return
	}
	in := StartAgentInput{Profile: jsField(body, "profile"), Cwd: jsField(body, "cwd"), Name: jsField(body, "name"),
		Workspace: jsField(body, "workspace"), Task: jsField(body, "task")}
	if hasWorktree {
		placed, err := gitx.PlaceWorktree(wt.(map[string]any), s.workspaces(), nil)
		if err != nil {
			sendError(w, err)
			return
		}
		spec := worktreeInput(placed)
		in.Worktree = &spec
	}
	out, err := startAgent(s.rpc, s.cfg.LaunchProfiles, in, StartAgentOptions{})
	if err != nil {
		sendError(w, err)
		return
	}
	if profile, ok := body["profile"].(string); ok {
		s.profiles.Set(out.PaneID, profile)
	}
	jsonOK(w, okWith(out))
}

// ── /api/panes/:id/:action ───────────────────────────────────────────────────

func (s *server) paneRoute(w http.ResponseWriter, r *http.Request, paneID, action string) {
	method := r.Method
	switch {
	case action == "read" && method == "GET":
		s.readPane(w, r, paneID)
	case action == "input" && method == "POST":
		s.inputPane(w, r, paneID)
	case action == "focus" && method == "POST":
		if _, err := s.rpc("pane.focus", map[string]any{"pane_id": paneID}); err != nil {
			herdrFailure(w, err)
			return
		}
		jsonOK(w, okWith(struct{}{}))
	case action == "scroll" && method == "POST":
		s.scrollPane(w, r, paneID)
	case action == "transcript" && method == "GET":
		s.paneTranscript(w, r, paneID)
	case action == "question" && method == "GET":
		s.paneQuestion(w, paneID)
	case action == "answer" && method == "POST":
		s.answerPane(w, r, paneID)
	case action == "rename" && method == "POST":
		// rename the agent running in this pane (herdr agent.rename; target = pane id)
		body := readBody(w, r)
		if body == nil {
			return
		}
		out, err := renameAgent(s.rpc, paneID, jsField(body, "name"))
		if err != nil {
			sendError(w, err)
			return
		}
		// herdr emits no rename event the bridge subscribes to, so re-snapshot to push
		// the new name to /api/state + WS clients (best-effort)
		_ = s.client.Refresh()
		jsonOK(w, okWith(out))
	default:
		jsonError(w, http.StatusNotFound, "not_found", "unknown pane endpoint")
	}
}

var readSources = []string{"visible", "recent", "recent_unwrapped", "detection"}

// paneReadText is a pane.read result's text: herdr wraps it as {type, read: {text}}
// (format=ansi means the text holds ANSI escapes). nil when there is none.
func paneReadText(raw json.RawMessage) any {
	var res map[string]any
	json.Unmarshal(raw, &res)
	inner := res
	if v, ok := res["read"]; ok && v != nil {
		inner, _ = v.(map[string]any)
	}
	return inner["text"]
}

func (s *server) readPane(w http.ResponseWriter, r *http.Request, paneID string) {
	q := r.URL.RawQuery
	source := firstNonEmpty(queryParam(q, "source"), "visible")
	linesParam := queryParam(q, "lines")
	format := firstNonEmpty(queryParam(q, "format"), "text")
	// enums are checked here: herdr drops the connection without a response on an
	// invalid request variant (an opaque "connection closed"), so answer a clear 400
	if !slices.Contains(readSources, source) {
		jsonError(w, http.StatusBadRequest, "invalid_params", "invalid source: "+source)
		return
	}
	if format != "text" && format != "ansi" {
		jsonError(w, http.StatusBadRequest, "invalid_params", "invalid format: "+format)
		return
	}
	params := map[string]any{"pane_id": paneID, "source": source, "format": format}
	if linesParam != "" {
		lines := jsParseInt(linesParam) // NaN reads as -1
		if lines < 0 {
			jsonError(w, http.StatusBadRequest, "invalid_params", "invalid lines: "+linesParam)
			return
		}
		params["lines"] = lines
	}
	if queryParam(q, "strip_ansi") == "true" {
		params["strip_ansi"] = true
	}
	var info *rawPaneInfo
	if source == "visible" {
		info, _ = s.paneInfo(paneID) // best-effort
		screenRead(params, info)
	}
	raw, err := s.rpc("pane.read", params)
	if err != nil {
		herdrFailure(w, err)
		return
	}
	text := paneReadText(raw)
	out := map[string]any{}
	if format == "ansi" {
		out["ansi"] = text
	} else {
		out["text"] = text
	}
	// The live screen carries the same app-scroll decision the WS watch pushes, so the
	// HTTP fallback (used while the socket is down) keeps wheel forwarding right.
	if info != nil {
		str, _ := text.(string)
		out["appScroll"] = computeAppScroll(info, str)
	}
	jsonOK(w, out)
}

// rawPaneInfo is what the bridge reads of a pane.get answer. Decoding keeps the
// fields that have the expected type.
type rawPaneInfo struct {
	Agent  string `json:"agent"`
	Scroll *struct {
		MaxOffsetFromBottom *float64 `json:"max_offset_from_bottom"`
		ViewportRows        *float64 `json:"viewport_rows"`
	} `json:"scroll"`
	// the claude session identity and cwd, which locate the transcript
	AgentSession *struct {
		Value  any `json:"value"`
		Source any `json:"source"`
	} `json:"agent_session"`
	Cwd           string `json:"cwd"`
	ForegroundCwd string `json:"foreground_cwd"`
}

// screenRead makes a visible read (params) read the pane's live screen. herdr's
// visible is the desktop's viewport: scrolled up there (to read a long reply, say), it
// keeps returning that old text while a new prompt waits at the bottom, so the phone
// found no prompt at all. The bottom is read whatever the scroll, not only when
// pane.get says scrolled, which leaves no gap for a scroll between the two calls.
// Text: detection, herdr's own bottom screen. ANSI (detection has none): the bottom
// viewport_rows rows of recent. A recent *text* read for more rows than an idle
// alt-screen agent's screen makes herdr scroll the app to capture history, and the
// screen can shrink after pane.get; ANSI reads never do that. info nil (pane.get
// failed): an ANSI read is left as visible.
func screenRead(params map[string]any, info *rawPaneInfo) {
	if params["format"] != "ansi" {
		params["source"] = "detection"
		return
	}
	if info == nil || info.Scroll == nil || info.Scroll.ViewportRows == nil || *info.Scroll.ViewportRows < 1 {
		return
	}
	rows := *info.Scroll.ViewportRows
	params["source"] = "recent"
	if lines, ok := params["lines"].(int); !ok || float64(lines) > rows {
		params["lines"] = int(rows)
	}
}

func (s *server) paneInfo(paneID string) (*rawPaneInfo, error) {
	raw, err := s.rpc("pane.get", map[string]any{"pane_id": paneID})
	if err != nil {
		return nil, err
	}
	var res struct {
		Pane *rawPaneInfo `json:"pane"`
	}
	json.Unmarshal(raw, &res)
	return res.Pane, nil
}

// computeAppScroll is whether a pane should get forwarded SGR wheel events: it runs
// an agent, has no terminal scrollback (a full-screen alt-screen app keeps none),
// and actually paints most of the viewport. A normal pane whose output merely fits
// the screen has few filled rows and keeps local scrolling, so wheel bytes aren't
// injected as unexpected mouse sequences.
func computeAppScroll(p *rawPaneInfo, ansi string) bool {
	if p == nil || p.Agent == "" || p.Scroll == nil {
		return false
	}
	max, rows := p.Scroll.MaxOffsetFromBottom, p.Scroll.ViewportRows
	if max == nil || *max != 0 || rows == nil || *rows <= 0 {
		return false
	}
	nonEmpty := 0
	for _, l := range strings.Split(ansi, "\n") {
		if jsTrim(l) != "" {
			nonEmpty++
		}
	}
	return float64(nonEmpty) >= *rows*0.6
}

func (s *server) inputPane(w http.ResponseWriter, r *http.Request, paneID string) {
	body := readBody(w, r)
	if body == nil {
		return
	}
	keysV, hasKeys := body["keys"]
	var keys []string
	if hasKeys {
		arr, ok := keysV.([]any)
		for _, k := range arr {
			if k, isString := k.(string); isString {
				keys = append(keys, k)
			} else {
				ok = false
			}
		}
		if !ok {
			jsonError(w, http.StatusBadRequest, "invalid_params", "keys must be an array of strings")
			return
		}
	}
	text, hasText := body["text"]
	if _, ok := text.(string); text != nil && !ok {
		jsonError(w, http.StatusBadRequest, "invalid_params", "text must be a string")
		return
	}
	for _, f := range []string{"enter", "clear"} {
		if v, ok := body[f]; ok {
			if _, isBool := v.(bool); !isBool {
				jsonError(w, http.StatusBadRequest, "invalid_params", f+" must be a boolean")
				return
			}
		}
	}
	// A single digit goes as a raw keystroke (pane.send_text, NOT send_input): a
	// numbered menu selects that option directly, while send_input would wrap it in
	// bracketed paste, which the menu ignores. Only ever one digit.
	if press, ok := body["press"]; ok {
		digit, _ := press.(string)
		if len(digit) != 1 || digit[0] < '0' || digit[0] > '9' {
			jsonError(w, http.StatusBadRequest, "invalid_params", "press must be a single digit")
			return
		}
		expect, hasExpect := body["expect_prompt"]
		expected, isString := expect.(string)
		if hasExpect && !isString {
			jsonError(w, http.StatusBadRequest, "invalid_params", "expect_prompt must be a string")
			return
		}
		if _, busy := s.answering.LoadOrStore(paneID, true); busy {
			jsonError(w, http.StatusConflict, "answer_in_progress", "another answer is being typed into this pane")
			return
		}
		defer s.answering.Delete(paneID)
		// Verify-and-send: read the live screen and confirm its prompt identity still
		// matches what the client last rendered, THEN press, back to back. herdr has no
		// conditional input (and is never modified), so this is a pane.get (to find the
		// live screen), then the read and the press back to back; the window left is
		// the local compute between those two.
		var shown *question.ParsedPrompt
		if hasExpect {
			live, p, err := s.promptLive(paneID)
			if err != nil {
				herdrFailure(w, err)
				return
			}
			if live != expected {
				jsonError(w, http.StatusConflict, "prompt_changed", "the prompt changed before the answer was sent")
				return
			}
			shown = p
		}
		if _, err := s.rpc("pane.send_text", map[string]any{"pane_id": paneID, "text": digit}); err != nil {
			herdrFailure(w, err)
			return
		}
		s.notePrompt(paneID, shown, digit) // (none without the prompt it answers)
		jsonOK(w, okWith(struct{}{}))
		return
	}
	if s.answerTyping(w, paneID) {
		return
	}
	if body["enter"] == true { // strict: a string like "false" must not submit
		keys = append(keys, "enter")
	}
	params := map[string]any{"pane_id": paneID}
	if hasText && text != nil {
		params["text"] = text
	}
	if len(keys) > 0 {
		params["keys"] = keys
	}
	// `clear` wipes the composer (raw Ctrl+U bytes, not a bracketed-paste send_input)
	// before the text lands, so a message composed in yoicks submits alone instead
	// of appended to a draft left in the pane. The clear is answered before send_input
	// goes out, and the app consumes pty input in order.
	if body["clear"] == true {
		if _, err := s.rpc("pane.send_text", map[string]any{"pane_id": paneID, "text": composerClearSeq}); err != nil {
			herdrFailure(w, err)
			return
		}
	}
	if _, err := s.rpc("pane.send_input", params); err != nil {
		herdrFailure(w, err)
		return
	}
	jsonOK(w, okWith(struct{}{}))
}

// scrollPane scrolls a full-screen app's own view (claude etc.) with real SGR mouse
// wheel events. They go through pane.send_text as raw bytes: send_input wraps text
// in bracketed paste when the app enables it, and the app then discards them.
func (s *server) scrollPane(w http.ResponseWriter, r *http.Request, paneID string) {
	body := readBody(w, r)
	if body == nil {
		return
	}
	direction := jsField(body, "direction")
	d, _ := direction.(string)
	wheel := map[string]string{"up": "\u001b[<64;10;5M", "down": "\u001b[<65;10;5M"}[d]
	if wheel == "" {
		jsonError(w, http.StatusBadRequest, "invalid_params", "invalid direction: "+jsString(direction))
		return
	}
	steps := 1.0
	if n, ok := body["steps"].(float64); ok {
		steps = n
	}
	steps = max(1, min(30, math.Floor(steps)))
	if s.answerTyping(w, paneID) {
		return
	}
	if _, err := s.rpc("pane.send_text", map[string]any{"pane_id": paneID, "text": strings.Repeat(wheel, int(steps))}); err != nil {
		herdrFailure(w, err)
		return
	}
	jsonOK(w, okWith(struct{}{}))
}

// ── transcript ───────────────────────────────────────────────────────────────

const transcriptInitialItems = 300 // last-N items sent on an initial chat load

// resolvePaneTranscript locates a pane's Claude Code transcript from its session id
// and cwd (pane.get). "" for both only when the lookup worked and proves the pane
// isn't a claude session or its transcript isn't on this host (chat unavailable); a
// herdr RPC failure is an error instead, so callers retry and keep their view rather
// than mistake a flaky pane.get for "no transcript".
func (s *server) resolvePaneTranscript(paneID string) (sessionID, file string, err error) {
	// a headless orchestrator's: its session, in its account's projects, from its dir
	if name, ok := strings.CutPrefix(paneID, "hl:"); ok {
		h := s.headless[name]
		if h == nil || h.session() == "" {
			return "", "", nil
		}
		return h.session(), h.transcriptFile(), nil
	}
	p, err := s.paneInfo(paneID)
	if err != nil {
		return "", "", err
	}
	if p == nil || p.AgentSession == nil {
		return "", "", nil
	}
	source, _ := p.AgentSession.Source.(string)
	sessionID, _ = p.AgentSession.Value.(string)
	if !strings.HasPrefix(source, "herdr:claude") || sessionID == "" {
		return "", "", nil
	}
	cwd := firstNonEmpty(p.ForegroundCwd, p.Cwd)
	// the safe filesystem roots first (default + ~/.config/claude/*): no process
	// environment read in the common case
	file = transcript.Resolve(sessionID, cwd, nil)
	// last resort: follow the pane's claude to a non-standard CLAUDE_CONFIG_DIR via /proc
	if file == "" {
		roots, err := s.claudeConfigRoots(paneID)
		if err != nil {
			return "", "", err
		}
		if len(roots) > 0 {
			file = transcript.Resolve(sessionID, cwd, roots)
		}
	}
	return sessionID, file, nil
}

// claudeConfigRoots finds the pane's local claude processes and derives their
// transcript roots from /proc. A pane.process_info failure is an error (transient:
// the caller retries); a pid /proc can't answer for just adds no root.
func (s *server) claudeConfigRoots(paneID string) ([]string, error) {
	raw, err := s.rpc("pane.process_info", map[string]any{"pane_id": paneID})
	if err != nil {
		return nil, err
	}
	var res struct {
		ProcessInfo *struct {
			ForegroundProcesses []struct {
				Pid  *float64 `json:"pid"`
				Name string   `json:"name"`
				Argv []any    `json:"argv"`
			} `json:"foreground_processes"`
		} `json:"process_info"`
	}
	json.Unmarshal(raw, &res)
	var roots []string
	if res.ProcessInfo == nil {
		return nil, nil
	}
	for _, p := range res.ProcessInfo.ForegroundProcesses {
		claude := p.Name == "claude" || len(p.Argv) > 0 && p.Argv[0] == "claude"
		if !claude || p.Pid == nil || *p.Pid != math.Trunc(*p.Pid) || math.Abs(*p.Pid) > math.MaxInt32 {
			continue
		}
		if root := account.OfPid(int(*p.Pid)); root != "" {
			roots = append(roots, root)
		}
	}
	return roots, nil
}

// paneTranscript is the structured chat view: the pane's Claude Code JSONL transcript
// as TimelineItems. ?session=<id>&after=<cursor> fetches only the items past a byte
// cursor of the same session (HTTP-fallback polling); otherwise the recent tail, with
// reset. available=false: not a claude pane, or its transcript isn't on this host.
func (s *server) paneTranscript(w http.ResponseWriter, r *http.Request, paneID string) {
	sessionID, file, err := s.resolvePaneTranscript(paneID)
	if err != nil {
		// transient: an error, NOT available:false, so the client retries and keeps its view
		herdrFailure(w, err)
		return
	}
	if sessionID == "" || file == "" {
		jsonOK(w, struct {
			Available bool `json:"available"`
		}{false})
		return
	}
	q := r.URL.RawQuery
	after := int64(-1) // NaN
	if a := queryParam(q, "after"); a != "" {
		after = int64(jsParseInt(a))
	}
	if queryParam(q, "session") == sessionID && after >= 0 {
		// reset when `after` is too far behind: a rebuilt tail the client replaces
		c := transcript.ReadFrom(file, after, transcriptInitialItems)
		jsonOK(w, struct {
			Available bool           `json:"available"`
			SessionID string         `json:"sessionId"`
			Items     []TimelineItem `json:"items"`
			Cursor    int64          `json:"cursor"`
			Reset     bool           `json:"reset"`
		}{true, sessionID, c.Items, c.Cursor, c.Reset})
		return
	}
	t := transcript.ReadTail(file, transcriptInitialItems)
	jsonOK(w, struct {
		Available bool           `json:"available"`
		SessionID string         `json:"sessionId"`
		Items     []TimelineItem `json:"items"`
		Cursor    int64          `json:"cursor"`
		Reset     bool           `json:"reset"`
		Truncated bool           `json:"truncated"`
	}{true, sessionID, t.Items, t.Cursor, true, t.Truncated})
}

// ── /api/agents/:target/:action ──────────────────────────────────────────────

func (s *server) agentRoute(w http.ResponseWriter, r *http.Request, target, action string) {
	switch {
	case action == "send" && r.Method == "POST":
		body := readBody(w, r)
		if body == nil {
			return
		}
		// agent.prompt submits the text (with Enter) and refuses an empty one
		text, _ := body["text"].(string)
		if text == "" {
			jsonError(w, http.StatusBadRequest, "invalid_params", "text must be a non-empty string")
			return
		}
		if _, err := s.rpc("agent.prompt", map[string]any{"target": target, "text": text}); err != nil {
			herdrFailure(w, err)
			return
		}
		jsonOK(w, okWith(struct{}{}))
	case action == "clear" && r.Method == "POST":
		s.clearAgentRoute(w, target)
	default:
		jsonError(w, http.StatusNotFound, "not_found", "unknown agent endpoint")
	}
}

// clearAgentRoute launches a fresh replacement (same profile + cwd) and closes the old
// pane. The pane id changes: the client re-follows the new pane.
//
// The replacement keeps the old agent's Claude account, which a plain new pane
// wouldn't have. Accounts are read from /proc (Linux): unknown, the clear is refused;
// not what came up, the old agent is kept.
func (s *server) clearAgentRoute(w http.ResponseWriter, target string) {
	readable := runtime.GOOS == "linux"
	acct := ""
	codexHome := "" // the old agent's, kept as its account is (account.WithCodexHome)
	// the store is keyed by pane id but target may be an agent name, so clearAgent
	// resolves the pane id and reports it (out.OldPaneID)
	out, err := clearAgent(s.rpc, s.cfg.LaunchProfiles, target, func(id string) string {
		p, _ := s.profiles.Get(id)
		return p
	}, ClearAgentOptions{
		EnvFor: account.WithCodexHome(&codexHome, func(oldPaneID string) (map[string]string, error) {
			if readable {
				acct, codexHome, _ = account.PaneHomes(s.rpc, oldPaneID)
				if acct == "" {
					return nil, &LifecycleError{Status: 409, Code: "account_unknown", Message: "can't tell this agent's Claude account, so it was left as is"}
				}
			}
			return account.Env(acct, ""), nil
		}),
		Verify: func(paneID string) error {
			if acct == "" {
				return nil
			}
			if err := waitForDetectedAgent(s.rpc, paneID); err != nil {
				return err
			}
			got, onCodex, err := account.PaneHomes(s.rpc, paneID)
			if err != nil {
				return err
			}
			if got != acct {
				return &LifecycleError{Status: 409, Code: "account_mismatch", Message: "the fresh session came up under another Claude account"}
			}
			if codexHome != "" && onCodex != codexHome {
				return &LifecycleError{Status: 409, Code: "account_mismatch", Message: "the fresh session came up on another Codex home"}
			}
			return nil
		},
	})
	if err != nil {
		sendError(w, err)
		return
	}
	// the old mapping goes only once the old pane is gone: if the close failed it
	// still exists and keeps its recorded profile
	if out.ClosedOld {
		s.profiles.Delete(out.OldPaneID)
	}
	s.profiles.Set(out.PaneID, out.Profile)
	jsonOK(w, okWith(out))
}

// ── static files ─────────────────────────────────────────────────────────────

// serveStatic serves the web UI (no auth). urlPath is still percent-encoded: files
// are looked up by the encoded name. A file with an encoded copy (the
// build's .br and .gz) goes in the best one the client accepts, under its own ETag;
// http.ServeContent does HEAD, ranges and If-None-Match on whichever body is sent.
func (s *server) serveStatic(w http.ResponseWriter, r *http.Request, urlPath string) {
	rel := urlPath
	if rel == "/" {
		rel = "/index.html"
	}
	// path traversal guard: the resolved path must stay inside the web root
	full := path.Join("/web", rel)
	if full != "/web" && !strings.HasPrefix(full, "/web/") {
		jsonError(w, http.StatusForbidden, "forbidden", "forbidden")
		return
	}
	name := strings.TrimPrefix(strings.TrimPrefix(full, "/web"), "/")
	if name == "" {
		name = "."
	}
	f, err := s.web.Open(name)
	if err != nil {
		jsonError(w, http.StatusNotFound, "not_found", "not found")
		return
	}
	defer f.Close()
	// directories (and other non-files) are not found
	if st, err := f.Stat(); err != nil || !st.Mode().IsRegular() {
		jsonError(w, http.StatusNotFound, "not_found", "not found")
		return
	}
	ext := path.Ext(name)
	if mime, ok := mimeTypes[ext]; ok {
		w.Header().Set("Content-Type", mime)
	} else {
		w.Header().Set("Content-Type", "application/octet-stream")
	}
	// Always revalidate the service worker and the HTML shell so a new build is
	// detected without a manual cache clear (the SW versions the other assets).
	if path.Base(name) == "sw.js" || ext == ".html" {
		w.Header().Set("Cache-Control", "no-cache")
	}
	// The build names everything under assets/ by its content hash: a new build has new names.
	if strings.HasPrefix(name, "assets/") {
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	}
	data, err := io.ReadAll(f)
	if err != nil {
		jsonError(w, http.StatusInternalServerError, "internal", err.Error())
		return
	}
	sum := sha256.Sum256(data)
	body, etag := data, fmt.Sprintf("%x", sum[:8])
	accept, best, bestQ := r.Header.Get("Accept-Encoding"), -1, 0.0
	for i, enc := range encodings {
		if _, err := fs.Stat(s.web, name+enc.suffix); err != nil {
			continue
		}
		w.Header().Set("Vary", "Accept-Encoding")
		if q := quality(accept, enc.coding); q > bestQ { // a tie keeps the earlier, better one
			best, bestQ = i, q
		}
	}
	if best >= 0 {
		enc := encodings[best]
		if encoded, err := fs.ReadFile(s.web, name+enc.suffix); err == nil {
			body, etag = encoded, etag+"-"+enc.coding
			w.Header().Set("Content-Encoding", enc.coding)
		}
	}
	w.Header().Set("ETag", `"`+etag+`"`)
	http.ServeContent(w, r, "", time.Time{}, bytes.NewReader(body))
}

// quality is the q an Accept-Encoding value gives coding: 1 when listed without one, 0 when
// not listed or unreadable. A bare * doesn't count: identity is always acceptable, so that
// client gets the plain file.
func quality(header, coding string) float64 {
	for _, part := range strings.Split(header, ",") {
		c, params, _ := strings.Cut(part, ";")
		if !strings.EqualFold(strings.TrimSpace(c), coding) {
			continue
		}
		for _, p := range strings.Split(params, ";") {
			if k, v, _ := strings.Cut(strings.TrimSpace(p), "="); strings.EqualFold(k, "q") {
				if q, err := strconv.ParseFloat(strings.TrimSpace(v), 64); err == nil {
					return q
				}
				return 0
			}
		}
		return 1
	}
	return 0
}

// paneModel is an agent pane's model ("" when not known). A Claude pane's is its transcript's last
// reply's ("" when it has no transcript here or no reply yet): its session and cwd are the State's
// and its account's projects root the accounts cache's, so it asks herdr nothing. A Codex pane's is
// what it was started on (account.PaneCodexModel). Any other agent has none.
func (s *server) paneModel(paneID string) (string, error) {
	st := s.state()
	if st == nil {
		return "", nil
	}
	p := st.Pane(paneID)
	if p == nil || p.Agent == nil {
		return "", nil
	}
	if account.IsCodex(p.Agent) {
		return account.PaneCodexModel(s.rpc, paneID)
	}
	if p.Agent.Session == "" {
		return "", nil
	}
	var roots []string
	if a := s.accounts.Accounts()[paneID]; a != nil {
		roots = []string{*a}
	}
	cwd := "" // none: the session is looked for in every project dir
	if p.Cwd != nil {
		cwd = *p.Cwd
	}
	if file := transcript.Resolve(p.Agent.Session, cwd, roots); file != "" {
		return transcript.LastModel(file), nil
	}
	return "", nil
}
